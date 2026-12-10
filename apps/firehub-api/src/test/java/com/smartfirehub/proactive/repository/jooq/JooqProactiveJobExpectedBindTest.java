package com.smartfirehub.proactive.repository.jooq;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;

import java.time.LocalDateTime;
import org.jooq.Field;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 다음 실행 기대값 비교가 null 에서도 바인드 비교로 그려지는지 고정한다(WD-1323 리뷰 후속).
 *
 * <p>{@link JooqProactiveJobRepository} 는 {@code PJ_NEXT_EXECUTE_AT.eq(expectedNextExecuteAt)} 로
 * 기대값을 비교하고, MyBatis 매퍼는 {@code next_execute_at = #{expectedNextExecuteAt}} 로 비교한다. 이 jOOQ 버전은
 * {@code eq((T) null)} 을 {@code IS NULL} 로 바꾸지 않고 {@code = cast(? as timestamp)} 바인드로 그리므로, 기대값이
 * null 이면 두 구현 모두 {@code = NULL}(늘 거짓)이 돼 다음 실행 시각을 바꾸지 않는다 — 인터페이스 JavaDoc 의 「같음 비교가 늘 거짓」이 두 구현에
 * 똑같이 맞다. jOOQ 를 올려 이 그리기가 {@code IS NULL} 로 바뀌면 두 구현의 뜻이 갈라지므로 여기서 먼저 깨지게 한다.
 */
class JooqProactiveJobExpectedBindTest {

  /** 저장소와 같은 모양의 열 — 저장소의 상수는 private 이라 같은 정의로 만든다 */
  private static final Field<LocalDateTime> NEXT =
      field(name("proactive_job", "next_execute_at"), LocalDateTime.class);

  @Test
  @DisplayName("기대값이 null 인 eq 는 IS NULL 이 아니라 바인드 비교로 그려진다(MyBatis 의 = NULL 과 같은 뜻)")
  void nullExpected_rendersBindComparison_notIsNull() {
    String sql = DSL.using(SQLDialect.POSTGRES).render(NEXT.eq((LocalDateTime) null));
    assertThat(sql.toLowerCase()).doesNotContain("is null").contains("= cast(? as timestamp)");
  }
}
