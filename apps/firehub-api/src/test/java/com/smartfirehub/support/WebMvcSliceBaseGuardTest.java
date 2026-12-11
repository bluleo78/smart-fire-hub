package com.smartfirehub.support;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.core.type.filter.AssignableTypeFilter;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.BootstrapUtils;
import org.springframework.test.context.MergedContextConfiguration;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * {@link WebMvcSliceTestBase} 공통 슬라이스 기반이 깨지지 않도록 지키는 가드 시험(WD-1428).
 *
 * <p>무엇을: 클래스패스를 훑어 (1) {@code @WebMvcTest} 를 직접 단 클래스가 기반을 상속하는지, (2) 기반 하위가 컨텍스트 캐시 키를 가르는 선언을 다시
 * 하지 않는지, (3) 기반의 실제 빈 {@code @Import} 와 목 필드 타입이 겹치지 않는지 검사한다.
 *
 * <p>왜: 새 컨트롤러 시험이 제 {@code @WebMvcTest}·{@code @MockitoBean} 조합을 달고 들어오면 컨텍스트가 다시 갈려 기동 비용이 되살아난다.
 * 규칙을 사람의 기억에 맡기지 않고 시험으로 막는다.
 */
class WebMvcSliceBaseGuardTest {

  /** 기반을 상속하지 않는 {@code @WebMvcTest} 예외(FQCN). 기반의 목/실제 빈 구성과 충돌하거나 슬라이스 설정이 달라 따로 띄워야 하는 것만 둔다. */
  static final Set<String> EXCEPTIONS =
      Set.of(
          // 기반 기본 구성 밖의 stub 컨트롤러를 쓰는 예외 처리 시험
          "com.smartfirehub.global.exception.GlobalExceptionHandlerTest",
          "com.smartfirehub.global.exception.GlobalExceptionHandlerExtendedTest",
          "com.smartfirehub.global.exception.SpringMvcStandardErrorHandlingTest",
          // stub 컨트롤러로 검증 오류 응답 모양을 본다
          "com.smartfirehub.global.exception.ValidationErrorShapeTest",
          // @ActiveProfiles·@AutoConfigureMockMvc 를 써서 슬라이스 키가 다르다
          "com.smartfirehub.global.json.JacksonGoldenHttpTest",
          // RowSearchBackendGuard 를 실제 빈으로 써야 해서 기반의 목과 충돌한다
          "com.smartfirehub.dataset.rowsearch.RowSearchTiberoTest",
          // VectorStoreFeatures 를 목으로 쓰는데 기반은 실제 PgVectorStoreFeatures 를 가져온다
          "com.smartfirehub.global.platformdb.PlatformDbCapabilitiesControllerTest");

  @Test
  void everyWebMvcTestExtendsSliceBase() throws Exception {
    List<String> violations = new ArrayList<>();
    for (Class<?> c : TestClassScanner.scan(new AnnotationTypeFilter(WebMvcTest.class, false))) {
      // 메타 애너테이션이 아닌 클래스에 직접 단 경우만 본다.
      if (c.getDeclaredAnnotation(WebMvcTest.class) == null) {
        continue;
      }
      if (c == WebMvcSliceTestBase.class || EXCEPTIONS.contains(c.getName())) {
        continue;
      }
      violations.add(c.getName());
    }
    assertThat(violations)
        .as("@WebMvcTest 를 직접 단 클래스는 WebMvcSliceTestBase 를 상속하거나 EXCEPTIONS 에 이유와 함께 넣어야 한다")
        .isEmpty();
  }

  @Test
  void sliceSubclassesDoNotSplitContext() throws Exception {
    List<String> violations = new ArrayList<>();
    for (Class<?> c : TestClassScanner.scan(new AssignableTypeFilter(WebMvcSliceTestBase.class))) {
      if (c == WebMvcSliceTestBase.class) {
        continue;
      }
      if (c.getDeclaredAnnotation(Import.class) != null
          || c.getDeclaredAnnotation(TestPropertySource.class) != null
          || c.getDeclaredAnnotation(ActiveProfiles.class) != null) {
        violations.add(c.getName() + " : @Import/@TestPropertySource/@ActiveProfiles");
      }
      for (Field f : c.getDeclaredFields()) {
        if (f.isAnnotationPresent(MockitoBean.class)
            || f.isAnnotationPresent(MockitoSpyBean.class)) {
          violations.add(c.getName() + "." + f.getName() + " : @MockitoBean/@MockitoSpyBean");
        }
      }
    }
    assertThat(violations).as("기반 하위는 컨텍스트 키를 가르는 선언을 하면 안 된다").isEmpty();
  }

  /**
   * 기반 하위(그 안의 {@code @Nested} 포함)가 모두 같은 {@link MergedContextConfiguration} 을 내는지 본다(WD-1428 후속).
   *
   * <p>왜 이 비교인가: Spring 테스트 컨텍스트 캐시의 키가 바로 이 값이다. 위 {@link #sliceSubclassesDoNotSplitContext} 는 아는
   * 꼴 몇 가지만 어노테이션으로 보지만, 클래스 레벨 {@code @MockitoBean(types = ...)}, 중첩 {@code @TestConfiguration},
   * {@code @ContextConfiguration}, 속성을 단 {@code @AutoConfigureMockMvc},
   * {@code @DynamicPropertySource} 처럼 키를 가르는 꼴은 계속 늘어난다. 키 자체를 비교하면 꼴을 하나하나 나열하지 않아도 갈라짐을 모두 잡는다.
   * 키를 만드는 것은 클래스 메타데이터만 읽어 컨텍스트를 띄우지 않으므로 가볍다.
   */
  @Test
  void sliceSubclassesShareOneMergedContextConfiguration() throws Exception {
    Map<MergedContextConfiguration, List<String>> groups = new LinkedHashMap<>();
    for (Class<?> c : TestClassScanner.scan(new AssignableTypeFilter(WebMvcSliceTestBase.class))) {
      if (Modifier.isAbstract(c.getModifiers())) {
        continue;
      }
      for (Class<?> target : TestClassScanner.withNested(c)) {
        MergedContextConfiguration key =
            BootstrapUtils.resolveTestContextBootstrapper(target).buildMergedContextConfiguration();
        groups.computeIfAbsent(key, k -> new ArrayList<>()).add(target.getName());
      }
    }
    // 하위가 하나도 안 잡히면 공허하게 통과하므로 먼저 막는다.
    assertThat(groups).as("WebMvcSliceTestBase 하위를 찾지 못했다").isNotEmpty();
    if (groups.size() > 1) {
      // 가장 큰 무리를 기준으로 보고, 나머지 무리의 클래스와 그 키를 실패 문구에 싣는다 — 무엇이 달라 갈렸는지 바로 보이게.
      MergedContextConfiguration majority =
          groups.entrySet().stream()
              .max((a, b) -> Integer.compare(a.getValue().size(), b.getValue().size()))
              .orElseThrow()
              .getKey();
      StringBuilder detail = new StringBuilder();
      detail.append("기준 키(").append(groups.get(majority).size()).append("개): ").append(majority);
      groups.forEach(
          (key, classes) -> {
            if (key != majority) {
              detail.append("\n갈라진 클래스 ").append(classes).append("\n  키: ").append(key);
            }
          });
      throw new AssertionError(
          "WebMvcSliceTestBase 하위는 모두 한 컨텍스트 키를 써야 한다 — 클래스 레벨 @MockitoBean(types),"
              + " 중첩 @TestConfiguration, @ContextConfiguration, @AutoConfigureMockMvc(속성),"
              + " @DynamicPropertySource 같은 선언을 하위에서 빼거나, 따로 띄워야 하면 기반을 상속하지 말고 EXCEPTIONS 에 이유와 함께 넣는다\n"
              + detail);
    }
  }

  @Test
  void baseImportsAreNotMocked() {
    Set<Class<?>> imported =
        new HashSet<>(Arrays.asList(WebMvcSliceTestBase.class.getAnnotation(Import.class).value()));
    Set<Class<?>> mocked = new HashSet<>();
    for (Field f : WebMvcSliceTestBase.class.getDeclaredFields()) {
      if (f.isAnnotationPresent(MockitoBean.class) && !Modifier.isStatic(f.getModifiers())) {
        mocked.add(f.getType());
      }
    }
    imported.retainAll(mocked);
    assertThat(imported).as("기반이 실제 빈으로 import 한 타입을 목으로도 두면 목이 실제 빈을 가린다").isEmpty();
  }

  @Test
  void exceptionsStillExist() {
    // 이름이 바뀐 예외가 목록에 조용히 남지 않게, 모든 항목이 실제 클래스로 풀리는지 본다.
    List<String> missing = new ArrayList<>();
    for (String name : EXCEPTIONS) {
      try {
        Class.forName(name);
      } catch (ClassNotFoundException e) {
        missing.add(name);
      }
    }
    assertThat(missing).as("EXCEPTIONS 에 있지만 더는 존재하지 않는 클래스").isEmpty();
  }
}
