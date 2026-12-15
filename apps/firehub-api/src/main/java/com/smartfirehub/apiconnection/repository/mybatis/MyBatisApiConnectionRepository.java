package com.smartfirehub.apiconnection.repository.mybatis;

import com.smartfirehub.apiconnection.repository.ApiConnectionRepository;
import com.smartfirehub.apiconnection.repository.mybatis.ApiConnectionRows.ApiConnectionInsert;
import com.smartfirehub.apiconnection.repository.mybatis.ApiConnectionRows.PreviousStatus;
import com.smartfirehub.global.naming.ResourceNameGuard;
import com.smartfirehub.global.platformdb.mybatis.MyBatisPlatformConfig;
import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.global.platformdb.mybatis.PlatformText;
import com.smartfirehub.global.validation.TextRules;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import org.apache.ibatis.session.SqlSessionFactory;
import org.springframework.transaction.annotation.Transactional;

/**
 * ApiConnectionRepository 의 MyBatis 구현(WD-708) — {@code JooqApiConnectionRepository} 와 같은 의미.
 *
 * <p>트랜잭션 속성은 jOOQ 구현 그대로 클래스 단위 plain {@code @Transactional} 이다 — 배경 잡(주기 헬스체크)은 앰비언트 트랜잭션이 없고,
 * 트랜잭션이 없으면 테넌트 컨텍스트가 심기지 않아 정책이 0행이 된다. {@link #updateHealthStatus} 의 잠금 조회 + 갱신 두 문장도 이 트랜잭션이
 * 묶는다.
 */
@PlatformMyBatisRepository
@Transactional
public class MyBatisApiConnectionRepository implements ApiConnectionRepository {

  private final ApiConnectionMapper mapper;

  /**
   * postgresql databaseId 면 SQL 이름 비교, 그 밖(Tibero)은 이름 목록 + Java 비교(WD-1172). 스마트 작업 저장소와 같은 방식으로 한
   * 번 읽는다.
   */
  private final boolean postgres;

  public MyBatisApiConnectionRepository(
      ApiConnectionMapper mapper, SqlSessionFactory sqlSessionFactory) {
    this.mapper = mapper;
    this.postgres =
        MyBatisPlatformConfig.POSTGRESQL.equals(
            sqlSessionFactory.getConfiguration().getDatabaseId());
  }

  @Override
  public List<ApiConnectionRow> findAll() {
    return mapper.selectAll();
  }

  /** 목록 한 쪽(WD-1557) — 빈 검색어는 패턴 null 로 바뀌어 XML 이 검색 조건을 뺀다. */
  @Override
  public List<ApiConnectionRow> findPage(String search, int limit, long offset) {
    return mapper.selectPage(PlatformText.searchPattern(search), limit, offset);
  }

  /** 검색 조건에 맞는 전체 건수(WD-1557). */
  @Override
  public long count(String search) {
    return mapper.countBySearch(PlatformText.searchPattern(search));
  }

  @Override
  public Optional<ApiConnectionRow> findById(Long id) {
    return Optional.ofNullable(mapper.selectById(id));
  }

  @Override
  public List<ApiConnectionRow> findByCreatedBy(Long userId) {
    return mapper.selectByCreatedBy(userId);
  }

  /**
   * baseUrl 이 null 이면 jOOQ 판처럼 빈 문자열로 넣는다 — PG 에서만 뜻이 있다. Tibero 는 빈 문자열을 NULL 로 저장해 NOT NULL
   * 열(base_url)이 거절하지만 이 경로에는 오지 않는다: 서비스(ApiConnectionService.validateAndNormalizeBaseUrl)가 생성 시
   * null·공백 baseUrl 을 400 으로 막아 저장소에는 늘 비어 있지 않은 값이 온다.
   */
  @Override
  public Long save(
      String name,
      String description,
      String authType,
      String encryptedAuthConfig,
      Long createdBy,
      String baseUrl,
      String healthCheckPath) {
    ApiConnectionInsert row =
        new ApiConnectionInsert(
            name,
            description,
            authType,
            encryptedAuthConfig,
            createdBy,
            baseUrl != null ? baseUrl : "",
            healthCheckPath);
    mapper.insert(row);
    return row.getId();
  }

  @Override
  public void update(
      Long id,
      String name,
      String description,
      String authType,
      String encryptedAuthConfig,
      String baseUrl,
      String healthCheckPath) {
    // 수정 시각은 jOOQ 판처럼 자바 시각이다. baseUrl 은 null(바꾸지 않음)이거나 비어 있지 않은 값이다 — 서비스가 공백 요청을 null 로 바꾸고
    // 바꿀 값은 validateAndNormalizeBaseUrl 로 검사하므로 빈 문자열(Tibero 에서 NULL → NOT NULL 위반)은 오지 않는다.
    mapper.update(
        id,
        name,
        description,
        authType,
        encryptedAuthConfig,
        baseUrl,
        healthCheckPath,
        LocalDateTime.now());
  }

  /**
   * 행을 잠그고 직전 상태를 읽은 뒤 갱신한다 — 같은 연결을 동시에 바꾸는 호출은 첫 호출이 커밋할 때까지 잠금에서 기다렸다가 커밋된 새 값을 읽는다(WD-189). 행이
   * 없으면 null(알릴 전환 없음).
   */
  @Override
  public String updateHealthStatus(Long id, String status, Long latencyMs, String errorMessage) {
    PreviousStatus previous = mapper.selectPreviousStatusForUpdate(id);
    if (previous == null) {
      return null;
    }
    mapper.updateHealth(id, status, LocalDateTime.now(), latencyMs, errorMessage);
    return previous.lastStatus();
  }

  /** 마지막 헬스체크 결과 네 열을 NULL 로 지운다(WD-753) — jOOQ 판과 같은 의미. 상태 전환이 아니므로 잠금 조회 없이 한 문장이다. */
  @Override
  public void clearHealthStatus(Long id) {
    mapper.clearHealth(id);
  }

  @Override
  public List<HealthCheckTarget> findHealthCheckable() {
    return mapper.selectHealthCheckable();
  }

  // WD-1162: MyBatis 는 Tibero·시험 전용 — 운영 PG 경로(jOOQ)의 인코딩별 공백 집합은 PgEdgeSpaceChars 참고.
  @Override
  public boolean existsByName(String name) {
    if (postgres) {
      return mapper.countByName(name, TextRules.EDGE_SPACE_CHARS, TextRules.EDGE_SPACE_AS_ASCII)
          > 0;
    }
    return existsByNameInJava(name, null);
  }

  @Override
  public boolean existsByNameExcludingId(String name, Long excludeId) {
    if (postgres) {
      return mapper.countByNameExcludingId(
              name, excludeId, TextRules.EDGE_SPACE_CHARS, TextRules.EDGE_SPACE_AS_ASCII)
          > 0;
    }
    return existsByNameInJava(name, excludeId);
  }

  /**
   * 비 PG 이름 중복 — 이름 목록을 읽어 PG SQL 과 같은 UNICODE_TRIM 비교값으로 Java 에서 비교한다(WD-1172). SQL 에 유니코드를 바인딩하지
   * 않으므로 비 UTF-8 Tibero 에서 '?' 가 공백으로 오인되지 않는다. name 이 null 이면 false(서비스가 먼저 검증한다).
   */
  private boolean existsByNameInJava(String name, Long excludeId) {
    // 이름을 전부 읽는다(O(n)) — 테넌트별 API 연결 수가 적어 감수한다(WD-1172).
    return name != null
        && ResourceNameGuard.containsName(mapper.selectNamesExcludingId(excludeId), name);
  }

  /** 행 잠금으로 저장된 이름을 그대로 읽는다(WD-1107) — 없으면 빈 값. */
  @Override
  public Optional<String> findNameForUpdate(Long id) {
    return Optional.ofNullable(mapper.selectNameForUpdate(id));
  }

  @Override
  public boolean existsById(Long id) {
    return mapper.countById(id) > 0;
  }

  @Override
  public int deleteById(Long id) {
    return mapper.deleteById(id);
  }

  @Override
  public List<ReferencingPipeline> findReferencingPipelines(Long apiConnectionId) {
    return mapper.selectReferencingPipelines(apiConnectionId);
  }
}
