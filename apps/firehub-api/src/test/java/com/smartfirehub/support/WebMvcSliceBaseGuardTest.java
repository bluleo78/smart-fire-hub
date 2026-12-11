package com.smartfirehub.support;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.AnnotatedBeanDefinition;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.context.annotation.Import;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.core.type.filter.AssignableTypeFilter;
import org.springframework.core.type.filter.TypeFilter;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * {@link WebMvcSliceTestBase} 공통 슬라이스 기반이 깨지지 않도록 지키는 가드 시험(WD-1428).
 *
 * <p>무엇을: 클래스패스를 훑어 (1) {@code @WebMvcTest} 를 직접 단 클래스가 기반을 상속하는지, (2) 기반 하위가 컨텍스트 캐시 키를 가르는
 * 선언을 다시 하지 않는지, (3) 기반의 실제 빈 {@code @Import} 와 목 필드 타입이 겹치지 않는지 검사한다.
 *
 * <p>왜: 새 컨트롤러 시험이 제 {@code @WebMvcTest}·{@code @MockitoBean} 조합을 달고 들어오면 컨텍스트가 다시 갈려 기동 비용이 되살아난다. 규칙을
 * 사람의 기억에 맡기지 않고 시험으로 막는다.
 */
class WebMvcSliceBaseGuardTest {

  /**
   * 기반을 상속하지 않는 {@code @WebMvcTest} 예외(FQCN). 기반의 목/실제 빈 구성과 충돌하거나 슬라이스 설정이 달라 따로 띄워야 하는 것만 둔다.
   */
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

  /** {@code com.smartfirehub} 아래에서 주어진 필터에 맞는 클래스(중첩·추상 포함)를 찾는다. */
  private static List<Class<?>> scan(TypeFilter filter) throws ClassNotFoundException {
    // 기본 필터는 끄고, 중첩·추상 클래스도 후보로 받도록 isCandidateComponent 를 연다.
    ClassPathScanningCandidateComponentProvider provider =
        new ClassPathScanningCandidateComponentProvider(false) {
          @Override
          protected boolean isCandidateComponent(AnnotatedBeanDefinition beanDefinition) {
            return true;
          }
        };
    provider.addIncludeFilter(filter);
    List<Class<?>> result = new ArrayList<>();
    for (BeanDefinition bd : provider.findCandidateComponents("com.smartfirehub")) {
      result.add(Class.forName(bd.getBeanClassName()));
    }
    return result;
  }

  @Test
  void everyWebMvcTestExtendsSliceBase() throws Exception {
    List<String> violations = new ArrayList<>();
    for (Class<?> c : scan(new AnnotationTypeFilter(WebMvcTest.class, false))) {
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
    for (Class<?> c : scan(new AssignableTypeFilter(WebMvcSliceTestBase.class))) {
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

  @Test
  void baseImportsAreNotMocked() {
    Set<Class<?>> imported =
        new HashSet<>(
            Arrays.asList(WebMvcSliceTestBase.class.getAnnotation(Import.class).value()));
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
