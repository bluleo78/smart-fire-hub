package com.smartfirehub.securitylevel.repository;

import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 데이터셋 접근 판정에 필요한 사실(dataset·security_level·dataset_access_grant)과 사용자 자격 원자료(user_role·role·user)를
 * 읽는 리포지토리. 판정 자체는 하지 않는다.
 *
 * <p>구현은 {@code JooqDatasetAccessRepository}(jOOQ/PostgreSQL, WD-485)·{@code
 * MyBatisDatasetAccessRepository}(MyBatis — Tibero 플랫폼 DB, WD-711) 이다.
 */
public interface DatasetAccessRepository {

  /**
   * 가시성을 바인드 값 인라인 SQL 문자열 술어로 렌더한다 — <b>문자열 SQL 을 조립하는 리포지토리 구현</b>(시맨틱·키워드 검색의 Jooq 구현이 자기 별칭으로
   * 부른다) 전용이다 — 스키마 조회는 WD-711(스펙 D3)부터 {@link DatasetVisibility} 값을 받는 {@code
   * DatasetRepository#findSchemaMetas} 로 옮겨 이 문자열을 쓰지 않는다. 그 소비자(벡터·트라이그램)는 Tibero 에서 꺼져 있어 MyBatis
   * 구현은 꺼진 기능 예외(VECTOR_SEARCH)를 던진다. 서비스가 이 문자열을 만들어 다른 플랫폼 리포지토리 인터페이스로 넘기지 않는다(WD-485 T10 —
   * 인터페이스는 {@link DatasetVisibility} 를 받는다). 값이 모두 long/boolean 이라 인라인 렌더링이 안전하다. 술어는 {@code
   * JooqDatasetVisibility#condition} 그대로라 jOOQ 목록 경로와 같은 규칙이다.
   *
   * <p>쿼리를 실행하지 않는 렌더 전용이다. 클래스 단위 readOnly 트랜잭션을 상속하면 트랜잭션 없는 호출부에서 불필요한 트랜잭션·GUC 주입이 새로 생기므로
   * {@code SUPPORTS} 로 둔다(있으면 합류, 없으면 만들지 않음).
   *
   * @param datasetAlias 호출부 SQL 에서 dataset 테이블의 별칭(예: "d")
   */
  String visibleSql(DatasetVisibility v, String datasetAlias);

  /** 데이터셋 1개에 대한 판정 사실. */
  record AccessFacts(long datasetId, String tableName, LevelPolicy level, boolean onAllowlist) {}

  /** 자격 계산 원자료. maxRank 가 null 이면 역할이 없다. */
  record ClearanceRow(Integer maxRank, Set<Long> roleIds, boolean tenantAdmin) {}

  /**
   * 자격 계산 공통 조인 한 행 — (사용자, 역할, 역할 이름·시스템 여부, 역할 최대 등급 rank). 허용 목록 열람자 판정(WD-1410)이 사용자별 역할·등급을 한
   * 번에 읽는 데 쓴다.
   */
  record ClearanceRoleRow(long userId, long roleId, String roleName, boolean isSystem, int rank) {}

  /** 지워진 데이터셋 테이블 하나의 기록. level 이 null 이면 그 등급이 뒤에 지워진 것이다. */
  record DeletedTable(String tableName, LevelPolicy level) {}

  /**
   * 데이터셋의 현재 테이블 이름·등급을 삭제 기록으로 남긴다(WD-2043) — 데이터셋 행을 지우기 전에, 같은 트랜잭션에서 부른다. 지운 뒤에는 그 테이블을 읽는 SQL
   * 을 판정할 근거가 이 기록뿐이다.
   */
  void recordDeletedTable(long datasetId);

  /** 이름별 삭제 기록 전부(같은 이름이 여러 번 지워졌으면 여러 개). 기록이 없는 이름은 키가 없다. */
  Map<String, List<DeletedTable>> findDeletedTables(Collection<String> tableNames);

  /**
   * 스텝 실행이 다룬 데이터셋 하나의 기록. level 이 null 이면 그 등급이 뒤에 지워진 것이다. superseded 면 그 데이터셋이 뒤에 다시 채워지며 열람 범위가
   * 넓어진 것이다({@link #supersedeStepDatasets}).
   */
  record StepDataset(long datasetId, String tableName, LevelPolicy level, boolean superseded) {}

  /**
   * {@link #recordStepDatasets} 가 없는 데이터셋을 만났을 때의 예외 문구. 스텝 오류로 저장돼 사용자에게 보이므로 내부 id 를 싣지 않는다(id 는
   * 구현이 로그에만 남긴다).
   */
  String STEP_DATASET_MISSING_MESSAGE = "사용하는 데이터셋이 실행 중 삭제되었습니다. 다시 실행해 주세요.";

  /**
   * 스텝 실행이 다룬 데이터셋의 현재 이름·등급을 남긴다(WD-2065). 다시 부르면 그 id 의 행을 최신 값으로 바꾼다(다른 id 의 행은 그대로). 같은 id 가 여러
   * 번 와도 한 행이고, 빈 입력은 아무것도 하지 않는다.
   *
   * <p>바깥 트랜잭션 없이 부른다(러너는 {@code @Transactional} 이 아니다) — 자기 트랜잭션이 바로 커밋돼야 스텝 본문이 실패하거나 프로세스가 죽어도
   * 기록이 남는다.
   *
   * @throws IllegalStateException 없는(다른 테넌트 포함) 데이터셋이 섞인 경우 — 아무것도 남기거나 바꾸지 않는다. 일부만 남으면 옛 오류를 실제보다
   *     넓게 보여 주게 된다
   */
  void recordStepDatasets(long stepExecutionId, Collection<Long> datasetIds);

  /**
   * 그 데이터셋의 스텝 실행 기록을 superseded 로 바꾼다(WD-2065). 러너 TEMP 는 id 를 유지한 채 시스템이 열람 범위를 넓히는데(다시 만들며 등급
   * 낮춤, 허용 목록에 새 대상 추가), 옛 기록이 다룬 내용은 지금 내용이 아니므로 지금 등급만으로 판정하면 옛 오류가 새 사람에게 보인다. 넓히는 트랜잭션 안에서 부른다.
   * 그 스텝 실행이 다시 기록하면({@link #recordStepDatasets}) 새 행이라 표시가 풀린다.
   *
   * @param exceptStepExecutionId 지금 그 TEMP 를 쓰고 있어 표시하지 않을 스텝 실행. 없으면 null
   * @return 새로 표시한 행 수(이미 표시된 행은 세지 않는다)
   */
  int supersedeStepDatasets(long datasetId, Long exceptStepExecutionId);

  /** 그 데이터셋의 스텝 실행 기록에 남은 등급 id(중복 없음). 등급이 뒤에 지워진 기록은 빠진다. */
  Set<Long> findStepDatasetLevelIds(long datasetId);

  /**
   * 그 데이터셋의 스텝 실행 기록 중 등급이 fromLevelId 인 것을 toLevelId 로 바꾼다(WD-2065). 데이터셋이 사라진 뒤에는 기록 등급으로만 판정하므로,
   * 뒤에 올린 등급을 남길 때 쓴다. 어느 쪽이 더 엄한지는 호출자가 판단한다.
   */
  void replaceStepDatasetLevel(long datasetId, long fromLevelId, long toLevelId);

  /** 실행 하나의 기록 전부 — 키는 스텝 실행 id, 기록 없는 스텝 실행은 키가 없다. */
  Map<Long, List<StepDataset>> findStepDatasets(long executionId);

  Map<Long, AccessFacts> findFactsByDatasetIds(Collection<Long> ids, Clearance c);

  /** SQL 경로용 — data 스키마 테이블 이름(소문자 폴딩 결과)으로 데이터셋을 찾는다. */
  Map<String, AccessFacts> findFactsByTableNames(Collection<String> tableNames, Clearance c);

  /**
   * 주어진 역할들의 허용 항목 중, 허용 목록 필요 등급 데이터셋이면서 호출자 {@code c} 가 열람 시점에 <b>볼 수 없는</b> 데이터셋을 가진 역할
   * id(WD-140 역할 부여 범위 검사용).
   *
   * <p>"볼 수 있는가" 는 열람 판정({@link com.smartfirehub.securitylevel.access.DatasetAccessPolicy#decide})의
   * VIEW 와 같은 식이다 — 등급 rank ≤ 호출자 rank 이고, (허용 목록에 있음({@code
   * JooqDatasetAccessRepository#onAllowlistCondition}) 또는 admin_bypass 등급 ∧ 시스템 ADMIN). 이것의 부정(rank
   * 초과 또는 허용 목록 미충족)이면 그 역할을 돌려준다. 허용 목록 필요가 아닌 등급의 허용 항목은 열람 때 아예 참조되지 않으므로 제외한다 — 그런 데이터셋의 열람은 허용
   * 항목이 아니라 등급만으로 정해지고, 등급은 가드가 역할 등급 상한으로 따로 본다.
   *
   * <p>한 번의 조회로 끝난다(데이터셋마다 묻지 않는다). dataset.security_level_id 는 NOT NULL + FK 라 내부 조인이 행을 흘리지 않는다.
   */
  Set<Long> findRoleIdsWithAllowlistNotViewable(Collection<Long> roleIds, Clearance c);

  /**
   * 자격 원자료. ACTIVE 멤버십 + 활성 계정의 역할만 센다(권한 조회 {@code findPermissionCodesByUserId} 와 같은 조인 — 정지 멤버는
   * 자격 0). membership 은 전역 테이블이라 tenant_id 를 명시한다.
   */
  ClearanceRow findClearanceRow(long userId, long tenantId);

  /**
   * 여러 사용자의 유효 열람 rank(보유 역할 등급의 최댓값)를 한 번에 읽는다(WD-292 — 허용 목록 후보·항목에 대상 등급을 싣기 위해).
   *
   * <p>왜 따로 계산하지 않고 이 메서드인가: {@link #findClearanceRow} 와 같은 조인({@code #clearanceRoleRows})을 써야 화면에
   * 보이는 등급이 실제 판정({@code ClearanceResolver.resolve})과 어긋나지 않는다. 사용자마다 resolve 를 부르면 권한 조회까지 N 번 돈다.
   *
   * @return userId → 최대 rank. 역할이 없는(정지·비활성 포함) 사용자는 키가 없다 — 어떤 등급도 못 보는 자격(NO_RANK)
   */
  Map<Long, Integer> findMaxRanksByUser(Collection<Long> userIds, long tenantId);

  /**
   * 여러 사용자의 (사용자, 역할, rank) 행을 그대로 읽는다(WD-1410). {@link #findClearanceRow}·{@link
   * #findMaxRanksByUser} 와 같은 조인 — ACTIVE 멤버십 + 활성 계정의 이 테넌트 역할만 남긴다. 역할이 여럿이면 행도 여럿이고, 자격 없는 사용자는
   * 행이 없다. 빈 입력은 빈 목록.
   */
  List<ClearanceRoleRow> findClearanceRoleRows(Collection<Long> userIds, long tenantId);

  /**
   * 주어진 역할 중 하나라도 가진 사용자 id(WD-1410). {@link #findClearanceRow} 와 같은 기준 — ACTIVE 멤버십 + 활성 계정 + 이
   * 테넌트 역할만 센다(정지 멤버·비활성 계정은 열람자가 아니다). 빈 입력은 빈 집합.
   */
  Set<Long> findActiveMemberUserIdsByRoleIds(Collection<Long> roleIds, long tenantId);

  /**
   * 시스템 ADMIN 역할({@link SystemAdminRole#matches})을 가진 사용자 id(WD-1410). {@link #findClearanceRow} 와
   * 같은 기준 — ACTIVE 멤버십 + 활성 계정 + 이 테넌트 역할.
   */
  Set<Long> findActiveSystemAdminUserIds(long tenantId);
}
