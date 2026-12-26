package com.smartfirehub.securitylevel.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.AccessFacts;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.ClearanceRoleRow;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.ClearanceRow;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.DeletedTable;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.StepDataset;
import com.smartfirehub.user.repository.TenantPairContractBase;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * DatasetAccessRepository 계약 테스트 — 구현마다 하위 클래스로 실행한다(WD-711).
 *
 * <p>dataset·security_level·dataset_access_grant·role·user_role 은 테넌트 정책(RLS) 아래 있어 리포지토리 호출은 늘 테넌트
 * 컨텍스트({@code inA}/{@code inB})로 감싼다. membership·사용자는 정책 없는 전역 테이블이라 자격 원자료는 명시
 * 조건(user_role.tenant_id + ACTIVE 멤버십 + 활성 계정)으로만 걸러진다(Review Focus 1). 테넌트 생성 때 기본 등급 하나(rank 2,
 * is_default)가 심겨 있으므로 시험이 만드는 등급은 rank 3 이상을 쓴다.
 */
public abstract class DatasetAccessRepositoryContractTest extends TenantPairContractBase {

  protected abstract DatasetAccessRepository repository();

  /**
   * 문자열 술어 렌더({@code visibleSql})를 구현하는가 — jOOQ 참, MyBatis 거짓(소비자가 Tibero 에서 꺼진 벡터·트라이그램 경로뿐이라
   * VECTOR_SEARCH 꺼진 기능 예외, 스펙 D3).
   */
  protected boolean supportsRenderedSql() {
    return true;
  }

  /** 데이터셋을 만든 사람(dataset.created_by FK) — 시험마다 하나. */
  private long creator;

  @BeforeEach
  void createCreator() {
    creator = fx.createUser(prefix + "-creator", null);
  }

  /** 테넌트 A 의 등급(rank·허용 목록 필요·ADMIN 우회 지정). */
  private long level(long tenantId, String suffix, int rank, boolean allowlist, boolean bypass) {
    long id = fx.createSecurityLevel(tenantId, rank, prefix + "-" + suffix);
    fx.setSecurityLevelFlags(id, allowlist, bypass);
    return id;
  }

  /** 테이블 이름을 정해 데이터셋 하나를 만든다(levelId null 이면 테넌트 기본 등급). */
  private long dataset(long tenantId, String table, Long levelId) {
    return fx.createDataset(tenantId, creator, table, levelId);
  }

  /** 시험마다 겹치지 않는 소문자 테이블 이름. */
  private String table(String suffix) {
    return "t_" + prefix + "_" + suffix;
  }

  /** 자격 — 권한 코드는 이 리포지토리와 무관하다. */
  private Clearance clearance(long userId, int rank, Set<Long> roleIds, boolean admin) {
    return new Clearance(userId, tenantA, rank, roleIds, admin, Set.of());
  }

  /** 테넌트 A 의 ACTIVE 멤버 사용자. */
  private long member(String suffix) {
    long u = fx.createUser(prefix + "-" + suffix, null);
    fx.createMembership(u, tenantA, "ACTIVE");
    return u;
  }

  /** 테넌트 A 역할 하나(최대 등급 지정)를 만들어 사용자에게 준다. */
  private long roleFor(long userId, String suffix, long levelId) {
    long r = fx.createRole(tenantA, prefix + "-" + suffix, null);
    fx.setRoleMaxLevel(r, levelId);
    fx.grantRole(tenantA, userId, r);
    return r;
  }

  // ------------------------------------------------------------------ visibleSql

  @Test
  @DisplayName("visibleSql — 렌더하는 구현은 별칭으로 술어를 만들고, 꺼진 구현은 VECTOR_SEARCH 꺼진 기능 예외를 던진다")
  void visibleSql_rendersOrIsOff() {
    DatasetVisibility v = new DatasetVisibility(clearance(1L, 3, Set.of(), false), null);
    if (supportsRenderedSql()) {
      assertThat(inA(() -> repository().visibleSql(v, "d"))).contains("\"d\".\"id\"");
      return;
    }
    assertThatThrownBy(() -> inA(() -> repository().visibleSql(v, "d")))
        .isInstanceOf(UnsupportedOperationException.class)
        .hasMessageContaining("VECTOR_SEARCH");
  }

  // ------------------------------------------------------------------ 접근 사실

  @Test
  @DisplayName("findFactsByDatasetIds — 테이블 이름·등급 정책·허용 목록(본인 직접·보유 역할)을 담고 없는 id·다른 테넌트 id 는 빠진다")
  void findFactsByDatasetIds() {
    long hi = level(tenantA, "hi", 5, true, true);
    fx.setSecurityLevelAiPolicy(hi, "DENY");
    long u = member("u");
    long role = fx.createRole(tenantA, prefix + "-r", null);
    long direct = dataset(tenantA, table("direct"), hi);
    long byRole = dataset(tenantA, table("byrole"), null);
    long none = dataset(tenantA, table("none"), null);
    long others = dataset(tenantB, table("others"), null);
    fx.grantDatasetAccess(tenantA, direct, null, u);
    fx.grantDatasetAccess(tenantA, byRole, role, null);
    // 다른 사용자 직접 허용은 이 자격의 허용 목록이 아니다.
    fx.grantDatasetAccess(tenantA, none, null, creator);

    Clearance withRole = clearance(u, 5, Set.of(role), false);
    Map<Long, AccessFacts> facts =
        inA(
            () ->
                repository()
                    .findFactsByDatasetIds(List.of(direct, byRole, none, others, -1L), withRole));

    assertThat(facts).containsOnlyKeys(direct, byRole, none);
    AccessFacts d = facts.get(direct);
    assertThat(d.datasetId()).isEqualTo(direct);
    assertThat(d.tableName()).isEqualTo(table("direct"));
    assertThat(d.onAllowlist()).isTrue();
    LevelPolicy lp = d.level();
    assertThat(lp.id()).isEqualTo(hi);
    assertThat(lp.name()).isEqualTo(prefix + "-hi");
    assertThat(lp.rank()).isEqualTo(5);
    assertThat(lp.isDefault()).isFalse();
    assertThat(lp.allowlistRequired()).isTrue();
    assertThat(lp.adminBypass()).isTrue();
    assertThat(lp.aiPolicy()).isEqualTo(LevelPolicy.AiPolicy.DENY);
    assertThat(facts.get(byRole).onAllowlist()).isTrue();
    assertThat(facts.get(byRole).level().isDefault()).isTrue();
    assertThat(facts.get(byRole).level().rank()).isEqualTo(2);
    assertThat(facts.get(none).onAllowlist()).isFalse();

    // 역할이 없는 자격이면 역할 허용은 허용 목록이 아니다.
    Clearance noRole = clearance(u, 5, Set.of(), false);
    Map<Long, AccessFacts> plain =
        inA(() -> repository().findFactsByDatasetIds(List.of(direct, byRole), noRole));
    assertThat(plain.get(direct).onAllowlist()).isTrue();
    assertThat(plain.get(byRole).onAllowlist()).isFalse();

    assertThat(inA(() -> repository().findFactsByDatasetIds(List.of(), withRole))).isEmpty();
    // B 컨텍스트에서는 A 의 데이터셋이 보이지 않는다.
    assertThat(inB(() -> repository().findFactsByDatasetIds(List.of(direct), withRole))).isEmpty();
  }

  @Test
  @DisplayName("findFactsByDatasetIds — id 1001 개(Tibero IN 1000 개 상한)도 조각을 넘나들며 돌려준다")
  void findFactsByDatasetIds_1001Ids() {
    long first = dataset(tenantA, table("first"), null);
    long late = dataset(tenantA, table("late"), null);
    List<Long> ids = new ArrayList<>();
    ids.add(first);
    for (long i = 1; ids.size() < 700; i++) {
      ids.add(-i);
    }
    ids.add(late);
    for (long i = 1000; ids.size() < 1001; i++) {
      ids.add(-i);
    }

    Map<Long, AccessFacts> facts =
        inA(() -> repository().findFactsByDatasetIds(ids, clearance(1L, 2, Set.of(), false)));

    assertThat(facts).containsOnlyKeys(first, late);
  }

  @Test
  @DisplayName("findFactsByTableNames — 테이블 이름으로 사실을 찾고 다른 테넌트의 같은 이름 테이블은 섞이지 않는다")
  void findFactsByTableNames() {
    long u = member("u");
    long a = dataset(tenantA, table("a"), null);
    long b = dataset(tenantA, table("b"), null);
    // 테이블 이름은 테넌트 안에서만 유일하다 — B 의 같은 이름 테이블이 A 의 결과를 덮으면 안 된다.
    dataset(tenantB, table("a"), null);
    fx.grantDatasetAccess(tenantA, a, null, u);

    Map<String, AccessFacts> facts =
        inA(
            () ->
                repository()
                    .findFactsByTableNames(
                        List.of(table("a"), table("b"), table("missing")),
                        clearance(u, 2, Set.of(), false)));

    assertThat(facts).containsOnlyKeys(table("a"), table("b"));
    assertThat(facts.get(table("a")).datasetId()).isEqualTo(a);
    assertThat(facts.get(table("a")).onAllowlist()).isTrue();
    assertThat(facts.get(table("b")).datasetId()).isEqualTo(b);
    assertThat(facts.get(table("b")).onAllowlist()).isFalse();
    assertThat(
            inA(
                () ->
                    repository()
                        .findFactsByTableNames(List.of(), clearance(u, 2, Set.of(), false))))
        .isEmpty();
  }

  @Test
  @DisplayName("findFactsByTableNames — 이름 1001 개(Tibero IN 1000 개 상한)도 조각을 넘나들며 돌려준다")
  void findFactsByTableNames_1001Names() {
    dataset(tenantA, table("first"), null);
    dataset(tenantA, table("late"), null);
    List<String> names = new ArrayList<>();
    names.add(table("first"));
    for (int i = 1; names.size() < 700; i++) {
      names.add(table("x" + i));
    }
    names.add(table("late"));
    for (int i = 1000; names.size() < 1001; i++) {
      names.add(table("x" + i));
    }

    Map<String, AccessFacts> facts =
        inA(() -> repository().findFactsByTableNames(names, clearance(1L, 2, Set.of(), false)));

    assertThat(facts).containsOnlyKeys(table("first"), table("late"));
  }

  // ------------------------------------------------------------------ 지운 데이터셋 기록(WD-2043)

  /** 테넌트 A 에서 데이터셋의 테이블 이름·등급을 기록하고 데이터셋 행을 지운다 — 서비스의 삭제 순서와 같다. */
  private void recordAndDelete(long datasetId) {
    runA(() -> repository().recordDeletedTable(datasetId));
    fx.deleteDataset(datasetId);
  }

  @Test
  @DisplayName("recordDeletedTable — 지운 뒤에도 테이블 이름으로 당시 등급을 찾고 다른 테넌트에는 보이지 않는다")
  void recordDeletedTable_thenFind_returnsNameAndLevel() {
    long hi = level(tenantA, "hi", 5, true, true);
    recordAndDelete(dataset(tenantA, table("gone"), hi));

    Map<String, List<DeletedTable>> found =
        inA(() -> repository().findDeletedTables(List.of(table("gone"))));

    assertThat(found).containsOnlyKeys(table("gone"));
    assertThat(found.get(table("gone"))).hasSize(1);
    DeletedTable deleted = found.get(table("gone")).get(0);
    assertThat(deleted.tableName()).isEqualTo(table("gone"));
    assertThat(deleted.level().id()).isEqualTo(hi);
    assertThat(deleted.level().name()).isEqualTo(prefix + "-hi");
    assertThat(deleted.level().rank()).isEqualTo(5);
    assertThat(deleted.level().allowlistRequired()).isTrue();
    assertThat(deleted.level().adminBypass()).isTrue();
    assertThat(inB(() -> repository().findDeletedTables(List.of(table("gone"))))).isEmpty();
  }

  @Test
  @DisplayName("findDeletedTables — 같은 이름이 두 번 지워졌으면 기록을 모두 돌려준다")
  void findDeletedTables_sameNameTwice_returnsBoth() {
    long hi = level(tenantA, "hi", 5, false, false);
    recordAndDelete(dataset(tenantA, table("twice"), hi));
    recordAndDelete(dataset(tenantA, table("twice"), null));

    Map<String, List<DeletedTable>> found =
        inA(() -> repository().findDeletedTables(List.of(table("twice"))));

    assertThat(found.get(table("twice")))
        .extracting(d -> d.level().rank())
        .containsExactlyInAnyOrder(5, 2);
  }

  @Test
  @DisplayName("findDeletedTables — 기록한 등급이 뒤에 지워지면(삭제는 막히지 않는다) 등급이 null 이다")
  void findDeletedTables_levelDeleted_levelIsNull() {
    long hi = level(tenantA, "hi", 5, false, false);
    recordAndDelete(dataset(tenantA, table("lvl"), hi));

    fx.deleteSecurityLevel(hi);

    Map<String, List<DeletedTable>> found =
        inA(() -> repository().findDeletedTables(List.of(table("lvl"))));
    assertThat(found.get(table("lvl"))).containsExactly(new DeletedTable(table("lvl"), null));
  }

  @Test
  @DisplayName("findDeletedTables — 기록이 없는 이름은 키가 없다(살아 있는 데이터셋 포함)")
  void findDeletedTables_unknownName_noKey() {
    dataset(tenantA, table("alive"), null);
    recordAndDelete(dataset(tenantA, table("gone"), null));

    Map<String, List<DeletedTable>> found =
        inA(
            () ->
                repository()
                    .findDeletedTables(List.of(table("gone"), table("alive"), table("never"))));

    assertThat(found).containsOnlyKeys(table("gone"));
  }

  @Test
  @DisplayName("findDeletedTables — 빈 입력은 빈 결과")
  void findDeletedTables_empty_returnsEmpty() {
    assertThat(inA(() -> repository().findDeletedTables(List.of()))).isEmpty();
  }

  // ------------------------------------------------------------------ 스텝 실행이 다룬 데이터셋(WD-2065)

  /** 스텝 실행 한 건의 (실행 id, 스텝 실행 id) — 기록은 스텝 실행에, 조회는 실행 단위로 한다. */
  private record StepRun(long executionId, long stepExecutionId) {}

  /** 테넌트 A 에 파이프라인·실행·스텝 실행 하나를 만든다. 파이프라인은 테넌트 정리 때 함께 지워진다. */
  private StepRun stepRun(String suffix) {
    long pipeline = fx.createPipeline(tenantA, prefix + "-p-" + suffix, true);
    long execution = fx.createExecution(pipeline, creator, "COMPLETED", null, null);
    return new StepRun(
        execution, fx.createStepExecution(execution, null, "s", "COMPLETED", null, null));
  }

  private void record(StepRun run, List<Long> datasetIds) {
    runA(() -> repository().recordStepDatasets(run.stepExecutionId(), datasetIds));
  }

  private Map<Long, List<StepDataset>> find(StepRun run) {
    return inA(() -> repository().findStepDatasets(run.executionId()));
  }

  @Test
  @DisplayName("recordStepDatasets — 테이블 이름과 지금 등급을 남기고 다른 테넌트에는 보이지 않는다")
  void recordStepDatasets_thenFind_returnsNameAndLevel() {
    long hi = level(tenantA, "hi", 5, true, true);
    long a = dataset(tenantA, table("a"), hi);
    long b = dataset(tenantA, table("b"), null);
    StepRun run = stepRun("r");

    record(run, List.of(a, b));

    Map<Long, List<StepDataset>> found = find(run);
    assertThat(found).containsOnlyKeys(run.stepExecutionId());
    List<StepDataset> rows = found.get(run.stepExecutionId());
    assertThat(rows)
        .extracting(
            StepDataset::datasetId,
            StepDataset::tableName,
            d -> d.level().rank(),
            d -> d.level().allowlistRequired())
        .containsExactlyInAnyOrder(tuple(a, table("a"), 5, true), tuple(b, table("b"), 2, false));
    assertThat(inB(() -> repository().findStepDatasets(run.executionId()))).isEmpty();
  }

  @Test
  @DisplayName("recordStepDatasets — 같은 데이터셋이 두 번 들어와도(입력이자 출력) 한 행이다")
  void recordStepDatasets_duplicateIds_oneRow() {
    long a = dataset(tenantA, table("a"), null);
    StepRun run = stepRun("r");

    record(run, List.of(a, a));

    assertThat(find(run).get(run.stepExecutionId())).hasSize(1);
  }

  @Test
  @DisplayName("recordStepDatasets — 다시 부르면 그 데이터셋의 행이 최신 등급으로 바뀐다(출력 등급 자동 상향)")
  void recordStepDatasets_again_updatesLevel() {
    long hi = level(tenantA, "hi", 5, false, false);
    long a = dataset(tenantA, table("a"), null);
    long b = dataset(tenantA, table("b"), null);
    StepRun run = stepRun("r");
    record(run, List.of(a, b));

    fx.setDatasetField(a, "security_level_id", hi);
    record(run, List.of(a));

    // 다시 부르지 않은 b 의 행은 남는다.
    assertThat(find(run).get(run.stepExecutionId()))
        .extracting(StepDataset::datasetId, d -> d.level().rank())
        .containsExactlyInAnyOrder(tuple(a, 5), tuple(b, 2));
  }

  @Test
  @DisplayName("recordStepDatasets — 없는(다른 테넌트 포함) 데이터셋이 섞이면 예외이고 앞 기록은 그대로다")
  void recordStepDatasets_missingDataset_throwsAndKeepsEarlier() {
    long hi = level(tenantA, "hi", 5, false, false);
    long a = dataset(tenantA, table("a"), null);
    long others = dataset(tenantB, table("others"), null);
    StepRun run = stepRun("r");
    record(run, List.of(a));
    // 실패한 호출이 일부만 반영됐다면 이 등급이 남는다.
    fx.setDatasetField(a, "security_level_id", hi);

    for (long missing : List.of(-1L, others)) {
      // 스텝 오류로 사용자에게 보이는 문구라 내부 id 를 싣지 않는다.
      assertThatThrownBy(() -> record(run, List.of(a, missing)))
          .isInstanceOf(IllegalStateException.class)
          .hasMessage("사용하는 데이터셋이 실행 중 삭제되었습니다. 다시 실행해 주세요.");
    }

    assertThat(find(run).get(run.stepExecutionId()))
        .extracting(StepDataset::datasetId, d -> d.level().rank())
        .containsExactly(tuple(a, 2));
  }

  @Test
  @DisplayName("findStepDatasets — 데이터셋이 지워진 뒤에도 기록은 남는다")
  void findStepDatasets_afterDatasetDeleted_keepsRow() {
    long a = dataset(tenantA, table("a"), null);
    StepRun run = stepRun("r");
    record(run, List.of(a));

    fx.deleteDataset(a);

    assertThat(find(run).get(run.stepExecutionId()))
        .extracting(StepDataset::datasetId, StepDataset::tableName, d -> d.level().rank())
        .containsExactly(tuple(a, table("a"), 2));
  }

  @Test
  @DisplayName("findStepDatasets — 기록한 등급이 뒤에 지워지면(삭제는 막히지 않는다) 등급이 null 이다")
  void findStepDatasets_levelDeleted_levelIsNull() {
    long hi = level(tenantA, "hi", 5, false, false);
    long a = dataset(tenantA, table("a"), hi);
    StepRun run = stepRun("r");
    record(run, List.of(a));
    fx.deleteDataset(a);

    fx.deleteSecurityLevel(hi);

    assertThat(find(run).get(run.stepExecutionId()))
        .containsExactly(new StepDataset(a, table("a"), null, false));
  }

  @Test
  @DisplayName("recordStepDatasets — 빈 입력은 아무것도 남기지 않고, 기록 없는 스텝 실행은 키가 없다")
  void recordStepDatasets_empty_noop() {
    StepRun run = stepRun("r");

    record(run, List.of());

    assertThat(find(run)).isEmpty();
  }

  @Test
  @DisplayName("supersedeStepDatasets — 그 데이터셋의 모든 스텝 실행 기록을 바꾸고 예외 실행·다른 데이터셋·다른 테넌트는 그대로다")
  void supersedeStepDatasets_marksAllButExcept() {
    long a = dataset(tenantA, table("a"), null);
    long b = dataset(tenantA, table("b"), null);
    StepRun first = stepRun("r1");
    StepRun second = stepRun("r2");
    StepRun current = stepRun("r3");
    record(first, List.of(a, b));
    record(second, List.of(a));
    record(current, List.of(a));

    // 다른 테넌트의 컨텍스트에서는 A 의 행에 닿지 않는다.
    assertThat(inB(() -> repository().supersedeStepDatasets(a, null))).isZero();
    assertThat(superseded(first)).containsExactlyInAnyOrder(tuple(a, false), tuple(b, false));

    int changed = inA(() -> repository().supersedeStepDatasets(a, current.stepExecutionId()));

    assertThat(changed).isEqualTo(2);
    assertThat(superseded(first)).containsExactlyInAnyOrder(tuple(a, true), tuple(b, false));
    assertThat(superseded(second)).containsExactly(tuple(a, true));
    assertThat(superseded(current)).containsExactly(tuple(a, false));

    // 예외가 없으면 남은 실행까지 바꾼다.
    inA(() -> repository().supersedeStepDatasets(a, null));
    assertThat(superseded(current)).containsExactly(tuple(a, true));
  }

  @Test
  @DisplayName("supersedeStepDatasets — 다시 기록하면 표시가 풀린다")
  void supersedeStepDatasets_recordAgain_clears() {
    long a = dataset(tenantA, table("a"), null);
    StepRun run = stepRun("r");
    record(run, List.of(a));
    inA(() -> repository().supersedeStepDatasets(a, null));

    record(run, List.of(a));

    assertThat(superseded(run)).containsExactly(tuple(a, false));
  }

  @Test
  @DisplayName("replaceStepDatasetLevel — 그 데이터셋의 기록 중 지정한 등급만 바꾸고 다른 데이터셋·다른 테넌트는 그대로다")
  void replaceStepDatasetLevel_changesOnlyMatching() {
    long a = dataset(tenantA, table("a"), null);
    long b = dataset(tenantA, table("b"), null);
    StepRun run = stepRun("r");
    record(run, List.of(a, b));
    long from = levelOf(run, a);
    long to = level(tenantA, "hi", 5, false, false);

    assertThat(inB(() -> repository().findStepDatasetLevelIds(a))).isEmpty();
    assertThat(inA(() -> repository().findStepDatasetLevelIds(a))).containsExactly(from);
    replaceLevel(a, to, from);
    assertThat(levelOf(run, a)).as("등급이 다른 기록은 그대로").isEqualTo(from);

    replaceLevel(a, from, to);

    assertThat(levelOf(run, a)).isEqualTo(to);
    assertThat(levelOf(run, b)).isEqualTo(from);
    assertThat(inA(() -> repository().findStepDatasetLevelIds(a))).containsExactly(to);
  }

  private void replaceLevel(long datasetId, long from, long to) {
    inA(
        () -> {
          repository().replaceStepDatasetLevel(datasetId, from, to);
          return null;
        });
  }

  private long levelOf(StepRun run, long datasetId) {
    return find(run).get(run.stepExecutionId()).stream()
        .filter(d -> d.datasetId() == datasetId)
        .findFirst()
        .orElseThrow()
        .level()
        .id();
  }

  private List<org.assertj.core.groups.Tuple> superseded(StepRun run) {
    return find(run).get(run.stepExecutionId()).stream()
        .map(d -> tuple(d.datasetId(), d.superseded()))
        .toList();
  }

  // ------------------------------------------------------------------ 역할 부여 범위

  @Test
  @DisplayName(
      "findRoleIdsWithAllowlistNotViewable — 허용 목록 필요 등급에서 rank 초과·허용 목록 미충족 역할만 돌려주고 ADMIN 우회·직접 허용·일반 등급은 뺀다")
  void findRoleIdsWithAllowlistNotViewable() {
    // rank 는 테넌트 안에서 유일하다 — 호출자 rank 4 를 기준으로 hi 만 넘는다.
    long hi = level(tenantA, "hi", 5, true, false);
    long lo = level(tenantA, "lo", 3, true, false);
    long bypass = level(tenantA, "bp", 4, true, true);
    long plain = level(tenantA, "pl", 6, false, false);
    long u = member("u");

    long rHi = fx.createRole(tenantA, prefix + "-rhi", null);
    long rLo = fx.createRole(tenantA, prefix + "-rlo", null);
    long rListed = fx.createRole(tenantA, prefix + "-rlisted", null);
    long rBypass = fx.createRole(tenantA, prefix + "-rbp", null);
    long rPlain = fx.createRole(tenantA, prefix + "-rpl", null);
    long rNone = fx.createRole(tenantA, prefix + "-rnone", null);

    long dsHi = dataset(tenantA, table("hi"), hi);
    long dsLo = dataset(tenantA, table("lo"), lo);
    long dsListed = dataset(tenantA, table("listed"), lo);
    long dsBypass = dataset(tenantA, table("bp"), bypass);
    long dsPlain = dataset(tenantA, table("pl"), plain);
    fx.grantDatasetAccess(tenantA, dsHi, rHi, null);
    fx.grantDatasetAccess(tenantA, dsLo, rLo, null);
    fx.grantDatasetAccess(tenantA, dsListed, rListed, null);
    // 호출자 본인이 직접 허용 목록에 있으면 볼 수 있다.
    fx.grantDatasetAccess(tenantA, dsListed, null, u);
    fx.grantDatasetAccess(tenantA, dsBypass, rBypass, null);
    fx.grantDatasetAccess(tenantA, dsPlain, rPlain, null);

    List<Long> asked = List.of(rHi, rLo, rListed, rBypass, rPlain, rNone);

    Set<Long> nonAdmin =
        inA(
            () ->
                repository()
                    .findRoleIdsWithAllowlistNotViewable(asked, clearance(u, 4, Set.of(), false)));
    assertThat(nonAdmin).containsExactlyInAnyOrder(rHi, rLo, rBypass);

    Set<Long> admin =
        inA(
            () ->
                repository()
                    .findRoleIdsWithAllowlistNotViewable(asked, clearance(u, 4, Set.of(), true)));
    assertThat(admin).containsExactlyInAnyOrder(rHi, rLo);

    // 호출자의 보유 역할이 허용 목록에 있으면 그 데이터셋도 볼 수 있다(역할 rLo 를 가진 호출자).
    Set<Long> holdsLo =
        inA(
            () ->
                repository()
                    .findRoleIdsWithAllowlistNotViewable(
                        asked, clearance(u, 4, Set.of(rLo), false)));
    assertThat(holdsLo).containsExactlyInAnyOrder(rHi, rBypass);

    assertThat(
            inA(
                () ->
                    repository()
                        .findRoleIdsWithAllowlistNotViewable(
                            List.of(), clearance(u, 4, Set.of(), false))))
        .isEmpty();
    // B 컨텍스트에서는 A 의 허용 항목이 보이지 않는다.
    assertThat(
            inB(
                () ->
                    repository()
                        .findRoleIdsWithAllowlistNotViewable(
                            asked, clearance(u, 4, Set.of(), false))))
        .isEmpty();
  }

  // ------------------------------------------------------------------ 자격 원자료

  @Test
  @DisplayName("findClearanceRow — 이 테넌트 ACTIVE 멤버·활성 계정의 역할 rank 최댓값과 역할 id 를 돌려준다")
  void findClearanceRow_activeMember() {
    long l3 = level(tenantA, "l3", 3, false, false);
    long l5 = level(tenantA, "l5", 5, false, false);
    long u = member("u");
    long r3 = roleFor(u, "r3", l3);
    long r5 = roleFor(u, "r5", l5);

    ClearanceRow row = inA(() -> repository().findClearanceRow(u, tenantA));

    assertThat(row.maxRank()).isEqualTo(5);
    assertThat(row.roleIds()).containsExactlyInAnyOrder(r3, r5);
    assertThat(row.tenantAdmin()).isFalse();
  }

  @Test
  @DisplayName(
      "findClearanceRow — 다른 테넌트에만 ACTIVE 멤버십이 있는 사용자·정지 멤버·비활성 계정·역할 없는 사용자는 자격이 없다(Review Focus 1)")
  void findClearanceRow_excludesNonMembers() {
    long l5 = level(tenantA, "l5", 5, false, false);

    long onlyB = fx.createUser(prefix + "-onlyb", null);
    fx.createMembership(onlyB, tenantB, "ACTIVE");
    roleFor(onlyB, "rb", l5);

    long suspended = fx.createUser(prefix + "-susp", null);
    fx.createMembership(suspended, tenantA, "SUSPENDED");
    roleFor(suspended, "rs", l5);

    long inactive = member("inact");
    roleFor(inactive, "ri", l5);
    fx.setUserActive(inactive, false);

    long noRole = member("norole");

    for (long user : List.of(onlyB, suspended, inactive, noRole)) {
      ClearanceRow row = inA(() -> repository().findClearanceRow(user, tenantA));
      assertThat(row.maxRank()).as("user %d", user).isNull();
      assertThat(row.roleIds()).as("user %d", user).isEmpty();
      assertThat(row.tenantAdmin()).as("user %d", user).isFalse();
    }
  }

  @Test
  @DisplayName("findClearanceRow — 인자 테넌트의 역할만 센다(A 컨텍스트에서 B 를 물으면 A 의 역할이 섞이지 않는다)")
  void findClearanceRow_explicitTenant() {
    long l5 = level(tenantA, "l5", 5, false, false);
    long u = member("u");
    fx.createMembership(u, tenantB, "ACTIVE");
    roleFor(u, "r", l5);

    ClearanceRow row = inA(() -> repository().findClearanceRow(u, tenantB));

    assertThat(row.maxRank()).isNull();
    assertThat(row.roleIds()).isEmpty();
  }

  @Test
  @DisplayName("findClearanceRow — 시스템 ADMIN 역할을 가지면 tenantAdmin 이 참이다")
  void findClearanceRow_systemAdmin() {
    fx.provisionDefaults(tenantA);
    long admin = fx.roleIdByName(tenantA, SystemAdminRole.NAME);
    long u = member("adm");
    fx.grantRole(tenantA, u, admin);
    // 이름만 ADMIN 인 비시스템 역할은 ADMIN 이 아니다 — 다른 사용자로 확인한다.
    long fake = member("fake");
    long fakeRole = fx.createRole(tenantB, SystemAdminRole.NAME, null);
    fx.createMembership(fake, tenantB, "ACTIVE");
    fx.grantRole(tenantB, fake, fakeRole);

    ClearanceRow row = inA(() -> repository().findClearanceRow(u, tenantA));
    assertThat(row.tenantAdmin()).isTrue();
    assertThat(row.roleIds()).containsExactly(admin);
    assertThat(row.maxRank()).isNotNull();

    ClearanceRow fakeRow = inB(() -> repository().findClearanceRow(fake, tenantB));
    assertThat(fakeRow.tenantAdmin()).isFalse();
    assertThat(fakeRow.roleIds()).containsExactly(fakeRole);
  }

  @Test
  @DisplayName("findMaxRanksByUser — 사용자별 최대 rank, 자격 없는 사용자는 키가 없고 id 1001 개도 조각을 넘나든다")
  void findMaxRanksByUser() {
    long l3 = level(tenantA, "l3", 3, false, false);
    long l5 = level(tenantA, "l5", 5, false, false);
    long u1 = member("u1");
    roleFor(u1, "r13", l3);
    roleFor(u1, "r15", l5);
    long u2 = member("u2");
    roleFor(u2, "r23", l3);
    long suspended = fx.createUser(prefix + "-susp", null);
    fx.createMembership(suspended, tenantA, "SUSPENDED");
    roleFor(suspended, "rs", l5);
    long onlyB = fx.createUser(prefix + "-onlyb", null);
    fx.createMembership(onlyB, tenantB, "ACTIVE");
    roleFor(onlyB, "rb", l5);

    assertThat(
            inA(
                () ->
                    repository()
                        .findMaxRanksByUser(List.of(u1, u2, suspended, onlyB, -1L), tenantA)))
        .isEqualTo(Map.of(u1, 5, u2, 3));
    assertThat(inA(() -> repository().findMaxRanksByUser(List.of(), tenantA))).isEmpty();
    // 인자 테넌트가 다르면 A 의 역할을 세지 않는다.
    assertThat(inA(() -> repository().findMaxRanksByUser(List.of(u1, u2), tenantB))).isEmpty();

    // Review Focus 3 — 실제 사용자 하나는 첫 조각(500) 밖에 둔다.
    List<Long> ids = new ArrayList<>();
    ids.add(u1);
    for (long i = 1; ids.size() < 700; i++) {
      ids.add(-i);
    }
    ids.add(u2);
    for (long i = 1000; ids.size() < 1001; i++) {
      ids.add(-i);
    }
    assertThat(inA(() -> repository().findMaxRanksByUser(ids, tenantA)))
        .isEqualTo(Map.of(u1, 5, u2, 3));
  }

  // ------------------------------------------------------------------ 자격 원자료 단순 조회(WD-1410)

  @Test
  @DisplayName(
      "findClearanceRoleRows — ACTIVE 멤버·활성 계정의 이 테넌트 역할만 (사용자, 역할, rank) 행으로 돌려주고 역할이 여럿이면 행도 여럿이다")
  void findClearanceRoleRows_activeOnly() {
    long l3 = level(tenantA, "l3", 3, false, false);
    long l5 = level(tenantA, "l5", 5, false, false);
    long u1 = member("u1");
    long r3 = roleFor(u1, "r3", l3);
    long r5 = roleFor(u1, "r5", l5);
    long u2 = member("u2");
    long r23 = roleFor(u2, "r23", l3);
    // 걸러져야 하는 사용자 — 정지 멤버, 비활성 계정, 다른 테넌트에만 멤버.
    long suspended = fx.createUser(prefix + "-susp", null);
    fx.createMembership(suspended, tenantA, "SUSPENDED");
    roleFor(suspended, "rs", l5);
    long inactive = member("inact");
    roleFor(inactive, "ri", l5);
    fx.setUserActive(inactive, false);
    long onlyB = fx.createUser(prefix + "-onlyb", null);
    fx.createMembership(onlyB, tenantB, "ACTIVE");
    roleFor(onlyB, "rb", l5);

    List<ClearanceRoleRow> rows =
        inA(
            () ->
                repository()
                    .findClearanceRoleRows(List.of(u1, u2, suspended, inactive, onlyB), tenantA));

    assertThat(rows)
        .containsExactlyInAnyOrder(
            new ClearanceRoleRow(u1, r3, prefix + "-r3", false, 3),
            new ClearanceRoleRow(u1, r5, prefix + "-r5", false, 5),
            new ClearanceRoleRow(u2, r23, prefix + "-r23", false, 3));
    assertThat(inA(() -> repository().findClearanceRoleRows(List.of(), tenantA))).isEmpty();
    // 인자 테넌트가 다르면 A 의 역할을 세지 않는다.
    assertThat(inA(() -> repository().findClearanceRoleRows(List.of(u1, u2), tenantB))).isEmpty();
  }

  @Test
  @DisplayName("findClearanceRoleRows — 사용자 id 1001 개(Tibero IN 1000 개 상한)도 조각을 넘나들며 돌려준다")
  void findClearanceRoleRows_1001Ids() {
    long l3 = level(tenantA, "l3", 3, false, false);
    long u1 = member("u1");
    roleFor(u1, "r1", l3);
    long u2 = member("u2");
    roleFor(u2, "r2", l3);
    List<Long> ids = new ArrayList<>();
    ids.add(u1);
    for (long i = 1; ids.size() < 700; i++) {
      ids.add(-i);
    }
    ids.add(u2);
    for (long i = 1000; ids.size() < 1001; i++) {
      ids.add(-i);
    }

    assertThat(inA(() -> repository().findClearanceRoleRows(ids, tenantA)))
        .extracting(ClearanceRoleRow::userId)
        .containsExactlyInAnyOrder(u1, u2);
  }

  @Test
  @DisplayName(
      "findActiveMemberUserIdsByRoleIds — 그 역할을 가진 ACTIVE 멤버·활성 계정의 사용자 id 만 돌려주고 정지 멤버·비활성 계정·다른 역할은 뺀다")
  void findActiveMemberUserIdsByRoleIds() {
    long l3 = level(tenantA, "l3", 3, false, false);
    long u1 = member("u1");
    long r1 = roleFor(u1, "r1", l3);
    long u2 = member("u2");
    long r2 = roleFor(u2, "r2", l3);
    fx.grantRole(tenantA, u1, r2);
    long suspended = fx.createUser(prefix + "-susp", null);
    fx.createMembership(suspended, tenantA, "SUSPENDED");
    fx.grantRole(tenantA, suspended, r1);
    long inactive = member("inact");
    fx.grantRole(tenantA, inactive, r1);
    fx.setUserActive(inactive, false);
    long otherRoleUser = member("other");
    long rOther = roleFor(otherRoleUser, "rother", l3);

    assertThat(inA(() -> repository().findActiveMemberUserIdsByRoleIds(List.of(r1), tenantA)))
        .containsExactly(u1);
    assertThat(inA(() -> repository().findActiveMemberUserIdsByRoleIds(List.of(r1, r2), tenantA)))
        .containsExactlyInAnyOrder(u1, u2);
    assertThat(inA(() -> repository().findActiveMemberUserIdsByRoleIds(List.of(rOther), tenantA)))
        .containsExactly(otherRoleUser);
    assertThat(inA(() -> repository().findActiveMemberUserIdsByRoleIds(List.of(), tenantA)))
        .isEmpty();
    assertThat(inA(() -> repository().findActiveMemberUserIdsByRoleIds(List.of(r1, r2), tenantB)))
        .isEmpty();
  }

  @Test
  @DisplayName(
      "findActiveSystemAdminUserIds — 시스템 ADMIN 역할을 가진 ACTIVE 멤버·활성 계정만 돌려주고 정지 멤버·비활성 계정·이름만 ADMIN 인 역할은 뺀다")
  void findActiveSystemAdminUserIds() {
    fx.provisionDefaults(tenantA);
    long admin = fx.roleIdByName(tenantA, SystemAdminRole.NAME);
    long adm = member("adm");
    fx.grantRole(tenantA, adm, admin);
    long suspended = fx.createUser(prefix + "-susp", null);
    fx.createMembership(suspended, tenantA, "SUSPENDED");
    fx.grantRole(tenantA, suspended, admin);
    long inactive = member("inact");
    fx.grantRole(tenantA, inactive, admin);
    fx.setUserActive(inactive, false);
    // 시스템 역할이 아니라 이름만 ADMIN 인 역할(다른 테넌트) — 이 판정에서 ADMIN 이 아니다.
    long fake = fx.createUser(prefix + "-fake", null);
    fx.createMembership(fake, tenantB, "ACTIVE");
    long fakeRole = fx.createRole(tenantB, SystemAdminRole.NAME, null);
    fx.grantRole(tenantB, fake, fakeRole);
    // 일반 역할만 가진 사용자.
    member("plain");

    assertThat(inA(() -> repository().findActiveSystemAdminUserIds(tenantA))).containsExactly(adm);
    assertThat(inB(() -> repository().findActiveSystemAdminUserIds(tenantB))).isEmpty();
  }
}
