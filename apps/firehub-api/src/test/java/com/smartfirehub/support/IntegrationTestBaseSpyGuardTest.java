package com.smartfirehub.support;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.type.filter.AssignableTypeFilter;
import org.springframework.test.context.bean.override.BeanOverrideHandler;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.util.StringUtils;

/**
 * {@link IntegrationTestBase} 의 공통 spy 한 벌이 하위에서 다시 목·spy 로 덮이지 않도록 지키는 가드 시험(WD-1428).
 *
 * <p>무엇을: 클래스패스를 훑어 {@code IntegrationTestBase} 하위(그 안의 {@code @Nested} 포함)가 기반이
 * {@code @MockitoSpyBean} 으로 둔 타입을 다시 {@code @MockitoBean}·{@code @MockitoSpyBean} 으로 선언하지 않는지 본다.
 * 필드 선언은 Spring 이 실제로 쓰는 {@link BeanOverrideHandler#forTestClass} 로 얻는다(메타 어노테이션까지 Spring 과 같은 규칙).
 * 다만 이 공개 API 는 필드만 돌려주므로(클래스 레벨은 패키지 전용 findAllHandlers 몫), 클래스 레벨 {@code @MockitoBean(types =
 * ...)}·{@code @MockitoSpyBean(types = ...)} 는 하위 계층의 각 클래스에서 병합된 반복 어노테이션을 따로 읽는다 — 결함 주입에서 필드
 * 검사만으로는 클래스 레벨 선언을 놓치는 것을 확인했다.
 *
 * <p>이름 덮어쓰기({@code @MockitoBean(name = ...)}): 타입이 겹치면 위 타입 비교로 이미 잡힌다. 타입은 달라도 이름이 기반 spy 빈의 기본 빈
 * 이름(클래스 단순 이름의 첫 글자를 소문자로 — {@code AnnotationBeanNameGenerator} 규칙)과 같으면 같은 빈을 덮으므로 그것도 위반으로
 * 본다(WD-1428 자체 리뷰). {@code @Bean} 메서드 이름처럼 기본 규칙과 다른 이름으로 등록된 spy 빈의 이름 덮어쓰기는 범위 밖이다.
 *
 * <p>왜: 하위가 같은 타입을 목으로 다시 두면 기반의 {@code *Spy} 필드가 조용히 목을 쥐어(spy 라고 믿고 쓴 시험이 목을 만진다) 뜻이 흐려지고, 덮어쓰기
 * 조합이 달라져 그 클래스만 따로 컨텍스트를 띄운다. 규칙을 사람의 기억에 맡기지 않고 시험으로 막는다.
 */
class IntegrationTestBaseSpyGuardTest {

  /**
   * 정말 목이어야 해 남긴 예외. 키는 {@code "<하위 FQCN>#<겹치는 spy 타입 FQCN>"}, 값은 이유다. 지금은 없다 — 공통 spy 에
   * doReturn·doNothing 으로 스텁하면 목과 같은 뜻을 지킬 수 있어서다. 새로 넣을 때는 그 시험 자리에도 이유를 한국어 주석으로 적는다.
   */
  static final Map<String, String> EXCEPTIONS = Map.of();

  /** 기반이 {@code @MockitoSpyBean} 으로 둔 타입들. 기반 필드에서 바로 읽어 목록이 기반과 어긋나지 않게 한다. */
  private static Set<Class<?>> baseSpiedTypes() {
    Set<Class<?>> types = new LinkedHashSet<>();
    for (Field f : IntegrationTestBase.class.getDeclaredFields()) {
      if (f.isAnnotationPresent(MockitoSpyBean.class)) {
        types.add(f.getType());
      }
    }
    return types;
  }

  /**
   * 덮어쓰기 대상 타입이 기반 spy 타입과 같은 빈을 가리킬 수 있는지 — 같은 타입이거나, 한쪽이 다른 쪽의 상위 타입이면 by-type 덮어쓰기가 같은 빈을 잡는다.
   * {@link Object} 는 모든 타입의 상위라 뜻이 없으니 뺀다.
   */
  private static boolean overlaps(Class<?> overridden, Class<?> spied) {
    if (overridden == Object.class) {
      return false;
    }
    return spied.isAssignableFrom(overridden) || overridden.isAssignableFrom(spied);
  }

  /**
   * 한 시험 클래스가 기반 밖에서 선언한 덮어쓰기 대상 타입과 그 위치(실패 문구용). 필드는 {@link BeanOverrideHandler#forTestClass}(상위
   * 계층 포함)로, 클래스 레벨 {@code types} 는 기반 아래 계층의 각 클래스에서 병합된 반복 어노테이션으로 읽는다.
   */
  private static List<OverrideDecl> overridesOf(Class<?> target) {
    List<OverrideDecl> result = new ArrayList<>();
    for (BeanOverrideHandler h : BeanOverrideHandler.forTestClass(target)) {
      Field f = h.getField();
      // 기반 자신이 둔 spy 는 검사 대상이 아니다.
      if (f == null || f.getDeclaringClass() == IntegrationTestBase.class) {
        continue;
      }
      result.add(
          new OverrideDecl(
              h.getBeanType().toClass(),
              h.getBeanName(),
              f.getDeclaringClass().getName() + "." + f.getName()));
    }
    for (Class<?> k = target;
        k != null && k != IntegrationTestBase.class && k != Object.class;
        k = k.getSuperclass()) {
      for (MockitoBean a :
          AnnotatedElementUtils.getMergedRepeatableAnnotations(k, MockitoBean.class)) {
        for (Class<?> t : a.types()) {
          result.add(new OverrideDecl(t, null, k.getName() + " 클래스 레벨 @MockitoBean(types)"));
        }
        if (!a.name().isEmpty()) {
          result.add(new OverrideDecl(null, a.name(), k.getName() + " 클래스 레벨 @MockitoBean(name)"));
        }
      }
      for (MockitoSpyBean a :
          AnnotatedElementUtils.getMergedRepeatableAnnotations(k, MockitoSpyBean.class)) {
        for (Class<?> t : a.types()) {
          result.add(new OverrideDecl(t, null, k.getName() + " 클래스 레벨 @MockitoSpyBean(types)"));
        }
        if (!a.name().isEmpty()) {
          result.add(
              new OverrideDecl(null, a.name(), k.getName() + " 클래스 레벨 @MockitoSpyBean(name)"));
        }
      }
    }
    return result;
  }

  /** 덮어쓰기 하나 — 대상 타입(클래스 레벨 이름 덮어쓰기면 null), 이름(by-type 이면 null), 실패 문구용 위치. */
  private record OverrideDecl(Class<?> type, String beanName, String where) {}

  /** 이 덮어쓰기가 기반 spy 타입의 빈을 잡을 수 있는지 — 타입 겹침 또는 기본 빈 이름 일치. */
  private static boolean hits(OverrideDecl o, Class<?> spied) {
    if (o.type() != null && overlaps(o.type(), spied)) {
      return true;
    }
    return o.beanName() != null
        && o.beanName().equals(StringUtils.uncapitalizeAsProperty(spied.getSimpleName()));
  }

  @Test
  void subclassesDoNotRedeclareBaseSpiedTypes() throws Exception {
    Set<Class<?>> spied = baseSpiedTypes();
    // 기반에서 spy 를 하나도 못 읽으면 아래 검사가 공허하게 통과하므로 먼저 막는다.
    assertThat(spied).as("IntegrationTestBase 의 @MockitoSpyBean 필드를 읽지 못했다").isNotEmpty();

    Set<String> violations = new LinkedHashSet<>();
    Set<String> usedExceptions = new LinkedHashSet<>();
    for (Class<?> c : TestClassScanner.scan(new AssignableTypeFilter(IntegrationTestBase.class))) {
      if (c == IntegrationTestBase.class) {
        continue;
      }
      for (Class<?> target : TestClassScanner.withNested(c)) {
        for (OverrideDecl override : overridesOf(target)) {
          for (Class<?> s : spied) {
            if (!hits(override, s)) {
              continue;
            }
            String key = c.getName() + "#" + s.getName();
            if (EXCEPTIONS.containsKey(key)) {
              usedExceptions.add(key);
              continue;
            }
            violations.add(key + " : " + override.where());
          }
        }
      }
    }
    assertThat(violations)
        .as(
            "IntegrationTestBase 하위는 기반이 spy 하는 타입을 다시 @MockitoBean/@MockitoSpyBean 으로 두면 안 된다 —"
                + " 기반의 *Spy 필드를 doReturn/doNothing/doAnswer 로 스텁하거나, 정말 목이어야 하면 EXCEPTIONS 에 이유와 함께 넣는다")
        .isEmpty();
    assertThat(usedExceptions)
        .as("EXCEPTIONS 에 있지만 더는 겹치지 않는 항목 — 목록에서 빼야 한다")
        .containsExactlyInAnyOrderElementsOf(EXCEPTIONS.keySet());
  }
}
