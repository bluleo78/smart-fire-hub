package com.smartfirehub.apiconnection.repository.jooq;

import static org.jooq.impl.DSL.*;

import com.smartfirehub.apiconnection.repository.ApiConnectionRepository;
import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.global.util.LikePatternUtils;
import com.smartfirehub.global.validation.PgEdgeSpaceChars;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.Table;
import org.jooq.UpdateSetMoreStep;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * ApiConnectionRepository 의 jOOQ(PostgreSQL) 구현 — WD-485.
 *
 * <p>API 연결 정보 저장소. Phase 9 리디자인: baseUrl, 헬스체크 경로, 헬스체크 상태 필드 추가.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@RequiredArgsConstructor
@lombok.extern.slf4j.Slf4j
// 배경 잡(JobRunr/@Async/@Scheduled)은 앰비언트 트랜잭션이 없다. RLS GUC 는 트랜잭션 시작
// 시점에만 주입되므로, 트랜잭션이 없으면 TenantContext 를 세워도 정책이 전 행을 차단한다.
// REQUIRED 라 서비스가 이미 연 트랜잭션에는 합류한다(기존 경로 동작 불변).
@Transactional
public class JooqApiConnectionRepository implements ApiConnectionRepository {

  private final DSLContext dsl;
  private final PgEdgeSpaceChars edgeSpaceChars;

  private static final Table<?> API_CONNECTION = table(name("api_connection"));
  private static final Field<Long> AC_ID = field(name("api_connection", "id"), Long.class);
  private static final Field<String> AC_NAME = field(name("api_connection", "name"), String.class);
  private static final Field<String> AC_AUTH_TYPE =
      field(name("api_connection", "auth_type"), String.class);
  private static final Field<String> AC_AUTH_CONFIG =
      field(name("api_connection", "auth_config"), String.class);
  private static final Field<String> AC_DESCRIPTION =
      field(name("api_connection", "description"), String.class);
  private static final Field<Long> AC_CREATED_BY =
      field(name("api_connection", "created_by"), Long.class);
  private static final Field<LocalDateTime> AC_CREATED_AT =
      field(name("api_connection", "created_at"), LocalDateTime.class);
  private static final Field<LocalDateTime> AC_UPDATED_AT =
      field(name("api_connection", "updated_at"), LocalDateTime.class);

  // Phase 9: 신규 컬럼 필드
  private static final Field<String> AC_BASE_URL =
      field(name("api_connection", "base_url"), String.class);
  private static final Field<String> AC_HEALTH_CHECK_PATH =
      field(name("api_connection", "health_check_path"), String.class);
  private static final Field<String> AC_LAST_STATUS =
      field(name("api_connection", "last_status"), String.class);
  private static final Field<LocalDateTime> AC_LAST_CHECKED_AT =
      field(name("api_connection", "last_checked_at"), LocalDateTime.class);
  private static final Field<Long> AC_LAST_LATENCY_MS =
      field(name("api_connection", "last_latency_ms"), Long.class);
  private static final Field<String> AC_LAST_ERROR_MESSAGE =
      field(name("api_connection", "last_error_message"), String.class);

  /** 전체 열 조회의 select 목록 — {@link #toRow} 가 읽는 열과 같은 14개를 한곳에서 정의해 조회 메서드끼리 어긋나지 않게 한다. */
  private static final List<Field<?>> ROW_FIELDS =
      List.of(
          AC_ID,
          AC_NAME,
          AC_AUTH_TYPE,
          AC_AUTH_CONFIG,
          AC_DESCRIPTION,
          AC_CREATED_BY,
          AC_CREATED_AT,
          AC_UPDATED_AT,
          AC_BASE_URL,
          AC_HEALTH_CHECK_PATH,
          AC_LAST_STATUS,
          AC_LAST_CHECKED_AT,
          AC_LAST_LATENCY_MS,
          AC_LAST_ERROR_MESSAGE);

  /** 전체 열 조회 결과 한 행을 도메인 값으로 옮긴다. */
  private static ApiConnectionRow toRow(Record r) {
    return new ApiConnectionRow(
        r.get(AC_ID),
        r.get(AC_NAME),
        r.get(AC_AUTH_TYPE),
        r.get(AC_AUTH_CONFIG),
        r.get(AC_DESCRIPTION),
        r.get(AC_CREATED_BY),
        r.get(AC_CREATED_AT),
        r.get(AC_UPDATED_AT),
        r.get(AC_BASE_URL),
        r.get(AC_HEALTH_CHECK_PATH),
        r.get(AC_LAST_STATUS),
        r.get(AC_LAST_CHECKED_AT),
        r.get(AC_LAST_LATENCY_MS),
        r.get(AC_LAST_ERROR_MESSAGE));
  }

  @Override
  public List<ApiConnectionRow> findAll() {
    return dsl.select(ROW_FIELDS)
        .from(API_CONNECTION)
        .orderBy(AC_CREATED_AT.desc(), AC_ID.desc())
        .fetch(JooqApiConnectionRepository::toRow);
  }

  /** 이름 검색 조건 — 검색어가 비었으면 조건 없음(항상 참). 이스케이프 문자는 {@code \} 로 {@code %}·{@code _} 를 글자 그대로 찾는다. */
  private static Condition nameSearchCondition(String search) {
    if (search == null || search.isBlank()) {
      return noCondition();
    }
    return AC_NAME.likeIgnoreCase(LikePatternUtils.containsPattern(search), '\\');
  }

  /** 목록 한 쪽 — {@link #findAll} 과 같은 열·정렬에 검색 조건과 limit·offset 을 더한다(WD-1557). */
  @Override
  public List<ApiConnectionRow> findPage(String search, int limit, long offset) {
    return dsl.select(ROW_FIELDS)
        .from(API_CONNECTION)
        .where(nameSearchCondition(search))
        .orderBy(AC_CREATED_AT.desc(), AC_ID.desc())
        .limit(limit)
        .offset(offset)
        .fetch(JooqApiConnectionRepository::toRow);
  }

  /** 검색 조건에 맞는 전체 건수(WD-1557). */
  @Override
  public long count(String search) {
    Long total =
        dsl.selectCount()
            .from(API_CONNECTION)
            .where(nameSearchCondition(search))
            .fetchOne(0, Long.class);
    return total == null ? 0L : total;
  }

  @Override
  public Optional<ApiConnectionRow> findById(Long id) {
    return dsl.select(ROW_FIELDS)
        .from(API_CONNECTION)
        .where(AC_ID.eq(id))
        .fetchOptional()
        .map(JooqApiConnectionRepository::toRow);
  }

  @Override
  public List<ApiConnectionRow> findByCreatedBy(Long userId) {
    return dsl.select(ROW_FIELDS)
        .from(API_CONNECTION)
        .where(AC_CREATED_BY.eq(userId))
        .fetch(JooqApiConnectionRepository::toRow);
  }

  /** API 연결을 저장한다. baseUrl은 필수, healthCheckPath는 선택. */
  @Override
  public Long save(
      String name,
      String description,
      String authType,
      String encryptedAuthConfig,
      Long createdBy,
      String baseUrl,
      String healthCheckPath) {
    return dsl.insertInto(API_CONNECTION)
        .set(AC_NAME, name)
        .set(AC_DESCRIPTION, description)
        .set(AC_AUTH_TYPE, authType)
        .set(AC_AUTH_CONFIG, encryptedAuthConfig)
        .set(AC_CREATED_BY, createdBy)
        .set(AC_BASE_URL, baseUrl != null ? baseUrl : "")
        .set(AC_HEALTH_CHECK_PATH, healthCheckPath)
        .returning(AC_ID)
        .fetchOne(r -> r.get(AC_ID));
  }

  /**
   * API 연결을 갱신한다. null인 항목은 Map에서 제외하여 기존 값을 보존한다.
   *
   * @param baseUrl 변경할 Base URL (null이면 미변경)
   * @param healthCheckPath 변경할 헬스체크 경로 (null이면 미변경)
   */
  @Override
  public void update(
      Long id,
      String name,
      String description,
      String authType,
      String encryptedAuthConfig,
      String baseUrl,
      String healthCheckPath) {
    // null인 항목은 스킵하여 기존 DB 값을 보존한다 (부분 수정 지원).
    // raw Map 캐스트 대신 명시적 체인으로 null 필드 누락 방지.
    // Base URL·헬스체크 경로에는 쿼리 토큰·사용자 정보가 들 수 있어 값 대신 이번 수정에 들었는지만 남긴다(WD-1999 리뷰 후속).
    log.info(
        "[ApiConnection.update] id={} name={} description={} authType={} hasAuthConfig={}"
            + " hasBaseUrl={} hasHealthCheckPath={}",
        id,
        name,
        description,
        authType,
        encryptedAuthConfig != null,
        baseUrl != null,
        healthCheckPath != null);
    UpdateSetMoreStep<?> step = dsl.update(API_CONNECTION).set(AC_UPDATED_AT, LocalDateTime.now());

    if (name != null) step = step.set(AC_NAME, name);
    if (description != null) step = step.set(AC_DESCRIPTION, description);
    if (authType != null) step = step.set(AC_AUTH_TYPE, authType);
    if (encryptedAuthConfig != null) step = step.set(AC_AUTH_CONFIG, encryptedAuthConfig);
    if (baseUrl != null) step = step.set(AC_BASE_URL, baseUrl);
    // healthCheckPath: null=미변경, ""=명시적 clear(SQL NULL), 그 외=값 설정 (#115)
    if (healthCheckPath != null) {
      step =
          healthCheckPath.isEmpty()
              ? step.setNull(AC_HEALTH_CHECK_PATH)
              : step.set(AC_HEALTH_CHECK_PATH, healthCheckPath);
    }

    step.where(AC_ID.eq(id)).execute();
  }

  /**
   * 헬스체크 결과를 DB에 반영하고 <b>바꾸기 직전의 상태</b>를 돌려준다. last_checked_at은 현재 시각으로 자동 설정된다.
   *
   * <p><b>왜 직전 상태를 여기서 돌려주나(WD-189)</b>: 상태 전환 알림은 "직전 상태 ≠ 새 상태"로 판단한다. 예전에는 주기 점검이 순회 시작 때 읽어 둔
   * 값과 비교해, 그 사이 「테스트」가 상태를 먼저 바꿔 두면 전환이 알림 없이 사라졌다. 읽기와 쓰기를 같은 트랜잭션에서 행 잠금({@code FOR UPDATE})으로
   * 묶어야, 점검·테스트·새로고침이 같은 연결을 동시에 바꿔도 각 전환을 정확히 한 호출만 본다(잠금 없이 읽으면 두 호출이 같은 커밋된 값을 읽어 알림이 두 번 난다).
   * PostgreSQL 16 에는 {@code RETURNING OLD} 가 없어 잠금 조회 + 갱신 두 문장으로 한다. 클래스 레벨 {@code @Transactional}
   * 이 두 문장을 한 트랜잭션으로 묶는다.
   *
   * @param id API 연결 ID
   * @param status 헬스체크 상태 (예: "UP", "DOWN")
   * @param latencyMs 응답 지연 ms (오류 시 null)
   * @param errorMessage 오류 메시지 (정상 시 null)
   * @return 갱신 직전의 last_status. 첫 점검이었거나(null) 그 사이 연결이 지워져 갱신할 행이 없으면 null — 둘 다 알릴 전환이 아니다.
   */
  @Override
  public String updateHealthStatus(Long id, String status, Long latencyMs, String errorMessage) {
    // 행 잠금으로 직전 상태를 읽는다 — 같은 연결을 갱신하려는 다른 호출은 이 트랜잭션이 끝날 때까지 여기서 기다렸다가 커밋된 새 값을 읽는다.
    Record previous =
        dsl.select(AC_LAST_STATUS).from(API_CONNECTION).where(AC_ID.eq(id)).forUpdate().fetchOne();
    if (previous == null) {
      return null;
    }
    dsl.update(API_CONNECTION)
        .set(AC_LAST_STATUS, status)
        .set(AC_LAST_CHECKED_AT, LocalDateTime.now())
        .set(AC_LAST_LATENCY_MS, latencyMs)
        .set(AC_LAST_ERROR_MESSAGE, errorMessage)
        .where(AC_ID.eq(id))
        .execute();
    return previous.get(AC_LAST_STATUS);
  }

  /**
   * 마지막 헬스체크 결과 네 열을 NULL 로 지운다(WD-753) — 헬스체크 경로를 비운 연결에 옛 결과가 남지 않게. 상태 전환이 아니므로 직전 상태를 읽지 않는다.
   */
  @Override
  public void clearHealthStatus(Long id) {
    dsl.update(API_CONNECTION)
        .setNull(AC_LAST_STATUS)
        .setNull(AC_LAST_CHECKED_AT)
        .setNull(AC_LAST_LATENCY_MS)
        .setNull(AC_LAST_ERROR_MESSAGE)
        .where(AC_ID.eq(id))
        .execute();
  }

  /**
   * 헬스체크 대상 API 연결 목록을 반환한다. health_check_path가 설정된 레코드만 포함한다. 조회 열은 예전 그대로 두고(SQL 불변) 호출자가 읽는
   * id·이름만 돌려준다.
   */
  @Override
  public List<HealthCheckTarget> findHealthCheckable() {
    return dsl.select(
            AC_ID,
            AC_NAME,
            AC_BASE_URL,
            AC_HEALTH_CHECK_PATH,
            AC_LAST_STATUS,
            AC_LAST_CHECKED_AT,
            AC_LAST_LATENCY_MS,
            AC_LAST_ERROR_MESSAGE)
        .from(API_CONNECTION)
        .where(AC_HEALTH_CHECK_PATH.isNotNull().and(AC_HEALTH_CHECK_PATH.ne("")))
        .fetch(r -> new HealthCheckTarget(r.get(AC_ID), r.get(AC_NAME)));
  }

  /** {@inheritDoc} */
  @Override
  public boolean existsByName(String name) {
    return dsl.fetchExists(
        dsl.selectOne().from(API_CONNECTION).where(normalize(AC_NAME).eq(normalizedName(name))));
  }

  /** {@inheritDoc} */
  @Override
  public boolean existsByNameExcludingId(String name, Long excludeId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(API_CONNECTION)
            .where(normalize(AC_NAME).eq(normalizedName(name)))
            .and(AC_ID.ne(excludeId)));
  }

  /** 행 잠금으로 저장된 이름을 그대로 읽는다(WD-1107) — 없으면 빈 값. */
  @Override
  public Optional<String> findNameForUpdate(Long id) {
    return dsl.select(AC_NAME)
        .from(API_CONNECTION)
        .where(AC_ID.eq(id))
        .forUpdate()
        .fetchOptional(AC_NAME);
  }

  /** lower(trim) 비교의 값 쪽(WD-1107) — 열 쪽과 같은 꼴로 정규화한다(WD-1129). */
  private Field<String> normalizedName(String name) {
    return normalize(val(name, String.class));
  }

  /** 유니코드 공백 → ASCII 공백 → trim → lower (WD-1129, 비 UTF8 폴백은 PgEdgeSpaceChars 참고 WD-1162). */
  private Field<String> normalize(Field<String> name) {
    return edgeSpaceChars.normalize(name);
  }

  /**
   * 이 id 의 API 연결이 현재 워크스페이스에서 보이는지 확인한다(WD-176). {@link #existsByName} 과 같이 RLS(V96) 정책이 {@code
   * app.tenant_id} GUC 로 걸러 주므로, 다른 워크스페이스의 연결과 없는 연결은 똑같이 {@code false} 다. 외래키 검사는 RLS 를 우회해 다른
   * 워크스페이스 행도 통과시키므로, 참조를 저장하기 전에는 반드시 이 조회로 확인해야 한다.
   */
  @Override
  public boolean existsById(Long id) {
    return dsl.fetchExists(dsl.selectOne().from(API_CONNECTION).where(AC_ID.eq(id)));
  }

  @Override
  public int deleteById(Long id) {
    return dsl.deleteFrom(API_CONNECTION).where(AC_ID.eq(id)).execute();
  }

  /**
   * 이 API 연결을 사용하는(pipeline_step.api_connection_id로 참조하는) 파이프라인 목록을 조회한다. 삭제 전 영향 범위 확인용(#605).
   * DISTINCT로 같은 파이프라인의 여러 API_CALL 스텝이 동일 연결을 참조하는 경우 중복을 제거한다.
   */
  @Override
  public List<ReferencingPipeline> findReferencingPipelines(Long apiConnectionId) {
    Table<?> pipelineStep = table(name("pipeline_step"));
    Table<?> pipeline = table(name("pipeline"));
    Field<Long> psApiConnectionId = field(name("pipeline_step", "api_connection_id"), Long.class);
    Field<Long> psPipelineId = field(name("pipeline_step", "pipeline_id"), Long.class);
    Field<Long> pId = field(name("pipeline", "id"), Long.class);
    Field<String> pName = field(name("pipeline", "name"), String.class);

    return dsl.selectDistinct(pId, pName)
        .from(pipeline)
        .where(
            pId.in(
                dsl.select(psPipelineId)
                    .from(pipelineStep)
                    .where(psApiConnectionId.eq(apiConnectionId))))
        .fetch(r -> new ReferencingPipeline(r.get(pId), r.get(pName)));
  }
}
