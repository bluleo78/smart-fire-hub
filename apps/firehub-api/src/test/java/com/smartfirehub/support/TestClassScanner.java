package com.smartfirehub.support;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Nested;
import org.springframework.beans.factory.annotation.AnnotatedBeanDefinition;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.type.filter.TypeFilter;

/**
 * 시험 구성 가드(WebMvcSliceBaseGuardTest·IntegrationTestBaseSpyGuardTest)가 함께 쓰는 시험 클래스 찾기 도우미(WD-1428).
 *
 * <p>왜 따로 두는가: 두 가드가 서로의 도우미를 부르면 한쪽을 고칠 때 다른 쪽이 함께 깨지는 엇갈린 의존이 생긴다. 클래스패스 훑기와 {@code @Nested} 펼치기를
 * 이 한 곳에 두고 두 가드가 모두 여기를 부른다.
 */
final class TestClassScanner {

  private TestClassScanner() {}

  /** {@code com.smartfirehub} 아래에서 주어진 필터에 맞는 클래스(중첩·추상 포함)를 찾는다. */
  static List<Class<?>> scan(TypeFilter filter) throws ClassNotFoundException {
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

  /** 시험 클래스와 그 안의 {@code @Nested} 클래스들(재귀). 중첩 시험도 바깥 설정을 이어받아 같은 컨텍스트 키를 쓴다. */
  static List<Class<?>> withNested(Class<?> testClass) {
    List<Class<?>> result = new ArrayList<>();
    result.add(testClass);
    for (Class<?> inner : testClass.getDeclaredClasses()) {
      if (inner.isAnnotationPresent(Nested.class)) {
        result.addAll(withNested(inner));
      }
    }
    return result;
  }
}
