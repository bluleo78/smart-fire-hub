package com.smartfirehub.ontology.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.user.repository.TenantPairContractBase;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * GraphOntologySourceRepository 계약 테스트 — 구현마다 하위 클래스로 실행한다(WD-485·WD-711).
 *
 * <p>시험마다 새 테넌트 둘(A·B)을 만들고 픽스처가 출처·이력·데이터셋을 소유자 시점으로 심는다. 리포지토리 호출은 테넌트 범위(inA/inB)로 감싼다. 출처는 데이터셋
 * FK 가 없어 데이터셋을 지워도 남는다(삭제된 데이터셋 출처). 차단 판정(existsUnreadableSource)이 안 보이는 등급·삭제된 데이터셋을 가려내고, 1000
 * 개 넘는 id 도 Tibero 에서 터지지 않는지(Review Focus 3)를 함께 본다.
 */
abstract class GraphOntologySourceRepositoryContractTest extends TenantPairContractBase {

  /** 계약 대상 리포지토리 — 구현별 하위 클래스가 제공한다. */
  protected abstract GraphOntologySourceRepository repository();

  private long ontologyA;
  private long ontologyA2;
  private long ontologyB;
  private long user;

  @BeforeEach
  void setUpOntologies() {
    String s = UUID.randomUUID().toString().substring(0, 8);
    ontologyA = fx.createOntology(tenantA, "gs-a-" + s);
    ontologyA2 = fx.createOntology(tenantA, "gs-a2-" + s);
    ontologyB = fx.createOntology(tenantB, "gs-b-" + s);
    user = fx.createUser(prefix + "-u", null);
  }

  private DatasetVisibility rank(int rank) {
    return new DatasetVisibility(
        new Clearance(user, tenantA, rank, Set.of(), false, Set.of()), null);
  }

  private boolean unreadable(long ontologyId, DatasetVisibility v, boolean deletedReadable) {
    return inA(() -> repository().existsUnreadableSource(ontologyId, v, deletedReadable));
  }

  @Test
  @DisplayName("record 는 출처를 남기고 findDatasetIds 가 돌려준다 — tenant_id 는 컨텍스트가 채운다")
  void record_thenFindDatasetIds() {
    runA(() -> repository().record(ontologyA, 7001L));
    runA(() -> repository().record(ontologyA, 7002L));
    runA(() -> repository().record(ontologyA2, 7003L));

    assertThat(inA(() -> repository().findDatasetIds(ontologyA)))
        .containsExactlyInAnyOrder(7001L, 7002L);
    assertThat(inA(() -> repository().findDatasetIds(ontologyA2))).containsExactly(7003L);
    assertThat(fx.countGraphSources(tenantA, ontologyA, 7001L)).isEqualTo(1);
    assertThat(inA(() -> repository().findDatasetIds(999_999_999L))).isEmpty();
  }

  @Test
  @DisplayName("같은 출처를 다시 남겨도 한 행이다(멱등)")
  void record_isIdempotent() {
    runA(() -> repository().record(ontologyA, 7101L));
    runA(() -> repository().record(ontologyA, 7101L));

    assertThat(fx.countGraphSources(tenantA, ontologyA, 7101L)).isEqualTo(1);
    assertThat(inA(() -> repository().findDatasetIds(ontologyA))).containsExactly(7101L);
  }

  @Test
  @DisplayName("같은 데이터셋 id 를 두 테넌트가 각자 남겨도 서로 덮지 않는다")
  void record_sameDatasetIdTwoTenants() {
    runA(() -> repository().record(ontologyA, 7201L));
    inB(
        () -> {
          repository().record(ontologyB, 7201L);
          return null;
        });

    assertThat(fx.countGraphSources(tenantA, ontologyA, 7201L)).isEqualTo(1);
    assertThat(fx.countGraphSources(tenantB, ontologyB, 7201L)).isEqualTo(1);
    assertThat(inA(() -> repository().findDatasetIds(ontologyB))).isEmpty();
  }

  @Test
  @DisplayName("삭제된 데이터셋의 출처도 findDatasetIds 에 포함된다")
  void findDatasetIds_includesDeletedDatasets() {
    long ds = fx.createDataset(tenantA, prefix + "-gone");
    runA(() -> repository().record(ontologyA, ds));
    fx.deleteDataset(ds);

    assertThat(inA(() -> repository().findDatasetIds(ontologyA))).containsExactly(ds);
  }

  @Test
  @DisplayName("existsUnreadableSource: 모두 보이면 false, 안 보이는 등급 출처가 하나라도 있으면 true")
  void existsUnreadableSource_visibility() {
    long secretLevel = fx.createSecurityLevel(tenantA, 5, prefix + "-secret");
    long open = fx.createDataset(tenantA, prefix + "-open");
    long secret = fx.createDataset(tenantA, prefix + "-secret");
    fx.setDatasetField(secret, "security_level_id", secretLevel);

    assertThat(unreadable(ontologyA, rank(2), false)).isFalse(); // 출처 없음

    runA(() -> repository().record(ontologyA, open));
    assertThat(unreadable(ontologyA, rank(2), false)).isFalse();

    runA(() -> repository().record(ontologyA, secret));
    assertThat(unreadable(ontologyA, rank(2), false)).isTrue();
    assertThat(unreadable(ontologyA, rank(5), false)).isFalse();
    assertThat(unreadable(ontologyA, DatasetVisibility.UNRESTRICTED, false)).isFalse();
    // 등급 없는 자격(NO_RANK)은 존재하는 출처를 하나도 못 본다.
    assertThat(
            unreadable(
                ontologyA, new DatasetVisibility(Clearance.none(user, tenantA), null), false))
        .isTrue();
    // 다른 온톨로지는 영향받지 않는다.
    assertThat(unreadable(ontologyA2, rank(2), false)).isFalse();
  }

  @Test
  @DisplayName(
      "existsUnreadableSource: 시험 트랜잭션 없이 테넌트 컨텍스트만 세워도 안 보이는 출처를 true 로 판정한다(fail-open 아님 — 리포지토리 @Transactional 이 테넌트를 심는다)")
  void existsUnreadableSource_withoutTestTransaction() {
    long secretLevel = fx.createSecurityLevel(tenantA, 5, prefix + "-secret");
    long secret = fx.createDataset(tenantA, prefix + "-secret");
    fx.setDatasetField(secret, "security_level_id", secretLevel);
    runA(() -> repository().record(ontologyA, secret));

    // inA 는 테넌트 트랜잭션으로 감싼다 — 컨텍스트만 세워 리포지토리 자신의 트랜잭션이 정책 컨텍스트를 심는지 본다.
    // 트랜잭션이 없으면 출처가 0행으로 보여 false(전부 열림)가 된다.
    assertThat(
            TenantContext.runScopedGet(
                tenantA, () -> repository().existsUnreadableSource(ontologyA, rank(2), false)))
        .isTrue();
    assertThat(
            TenantContext.runScopedGet(
                tenantA, () -> repository().existsUnreadableSource(ontologyA, rank(5), false)))
        .isFalse();
  }

  @Test
  @DisplayName("existsUnreadableSource: 삭제된 데이터셋 출처는 deletedSourceReadable 이 false 일 때만 막는다")
  void existsUnreadableSource_deletedSource() {
    long open = fx.createDataset(tenantA, prefix + "-open");
    long gone = fx.createDataset(tenantA, prefix + "-gone");
    runA(() -> repository().record(ontologyA, open));
    runA(() -> repository().record(ontologyA, gone));
    fx.deleteDataset(gone);

    assertThat(unreadable(ontologyA, rank(2), false)).isTrue();
    assertThat(unreadable(ontologyA, rank(2), true)).isFalse();
    assertThat(unreadable(ontologyA, DatasetVisibility.UNRESTRICTED, false)).isTrue();
    assertThat(unreadable(ontologyA, DatasetVisibility.UNRESTRICTED, true)).isFalse();
  }

  @Test
  @DisplayName("existsUnreadableSource: 다른 테넌트의 출처·데이터셋은 판정에 섞이지 않는다")
  void existsUnreadableSource_ignoresOtherTenant() {
    // 테넌트 B 의 온톨로지에 삭제된 데이터셋 출처가 있어도 A 에서는 보이지 않는다(RLS).
    fx.insertGraphSource(tenantB, ontologyB, 7301L);

    assertThat(unreadable(ontologyB, rank(2), false)).isFalse();
    assertThat(inB(() -> repository().existsUnreadableSource(ontologyB, rank(2), false))).isTrue();
  }

  @Test
  @DisplayName("findOntologyIds: 이 데이터셋의 출처 온톨로지를 오름차순으로 — 다른 데이터셋·다른 테넌트의 것은 없다")
  void findOntologyIds_allOntologiesOfDataset() {
    runA(() -> repository().record(ontologyA2, 7401L));
    runA(() -> repository().record(ontologyA, 7401L));
    runA(() -> repository().record(ontologyA, 7402L)); // 다른 데이터셋
    fx.insertGraphSource(tenantB, ontologyB, 7401L); // 다른 테넌트의 같은 데이터셋 id

    assertThat(inA(() -> repository().findOntologyIds(7401L)))
        .containsExactly(ontologyA, ontologyA2);
    assertThat(inA(() -> repository().findOntologyIds(7402L))).containsExactly(ontologyA);
    assertThat(inB(() -> repository().findOntologyIds(7401L))).containsExactly(ontologyB);
    assertThat(inA(() -> repository().findOntologyIds(999_999_999L))).isEmpty();
  }

  @Test
  @DisplayName("findDatasetsWithGraphHistory: 출처·적재 이력 합집합을 중복 없이 오름차순으로, 다른 테넌트는 섞지 않는다")
  void findDatasetsWithGraphHistory_unionSortedTenantScoped() {
    LocalDateTime t = LocalDateTime.of(2024, 1, 2, 3, 4, 5);
    runA(() -> repository().record(ontologyA, 8003L)); // 출처만
    fx.insertGraphIngest(tenantA, 8001L, 1, t); // 이력만
    runA(() -> repository().record(ontologyA, 8002L)); // 둘 다
    fx.insertGraphIngest(tenantA, 8002L, 1, t);
    fx.insertGraphIngest(tenantA, 8002L, 1, t.plusDays(1)); // 이력 두 번도 한 번만
    fx.insertGraphSource(tenantB, ontologyB, 8004L); // 다른 테넌트
    fx.insertGraphIngest(tenantB, 8005L, 1, t);

    List<Long> ids = List.of(8005L, 8004L, 8003L, 8002L, 8001L, 8000L);

    assertThat(inA(() -> repository().findDatasetsWithGraphHistory(tenantA, ids)))
        .containsExactly(8001L, 8002L, 8003L);
    assertThat(inB(() -> repository().findDatasetsWithGraphHistory(tenantB, ids)))
        .containsExactly(8004L, 8005L);
    // 호출 테넌트와 다른 tenantId 를 명시하면 정책과 명시 조건이 겹쳐 아무것도 안 나온다.
    assertThat(inA(() -> repository().findDatasetsWithGraphHistory(tenantB, ids))).isEmpty();
  }

  @Test
  @DisplayName("findDatasetsWithGraphHistory: 빈 목록은 빈 결과")
  void findDatasetsWithGraphHistory_emptyInput() {
    assertThat(inA(() -> repository().findDatasetsWithGraphHistory(tenantA, List.of()))).isEmpty();
  }

  @Test
  @DisplayName("findDatasetsWithGraphHistory: id 가 1001 개를 넘어도(Tibero IN 상한) 결과가 맞다")
  void findDatasetsWithGraphHistory_moreThan1000Ids() {
    List<Long> ids = new ArrayList<>();
    for (long i = 0; i < 1201; i++) {
      ids.add(600_000L + i);
    }
    runA(() -> repository().record(ontologyA, 600_000L)); // 첫 청크
    fx.insertGraphIngest(tenantA, 600_700L, 1, LocalDateTime.of(2024, 1, 2, 3, 4, 5)); // 둘째 청크
    runA(() -> repository().record(ontologyA, 601_200L)); // 셋째 청크 끝

    assertThat(inA(() -> repository().findDatasetsWithGraphHistory(tenantA, ids)))
        .containsExactly(600_000L, 600_700L, 601_200L);
  }

  // ---- WD-2041 그래프 정리 예정 ----

  /** 마이크로초 아래 자릿수가 없는 고정 시각 — DB 반올림이 「정확히 n분 뒤」 경계를 흔들지 않게 한다. */
  private static final Instant NOW = Instant.parse("2026-01-02T03:04:05Z");

  private int requestCleanup(long datasetId, Instant dueAt) {
    return inA(() -> repository().requestCleanup(datasetId, dueAt));
  }

  private Optional<GraphCleanupTarget> claim(Instant now) {
    return inA(() -> repository().claimDueCleanup(now));
  }

  private boolean removeCleaned(long datasetId, long ontologyId) {
    return inA(() -> repository().removeCleaned(datasetId, ontologyId));
  }

  @Test
  @DisplayName("requestCleanup: 그 데이터셋의 출처 행 전부에 예정을 적고 개수를 돌려준다 — 다른 테넌트의 같은 번호는 그대로")
  void requestCleanup_marksEverySourceOfDataset() {
    runA(() -> repository().record(ontologyA, 7501L));
    runA(() -> repository().record(ontologyA2, 7501L));
    fx.insertGraphSource(tenantB, ontologyB, 7501L);

    assertThat(requestCleanup(7501L, NOW)).isEqualTo(2);
    assertThat(requestCleanup(999_999_999L, NOW)).isZero();
    assertThat(inB(() -> repository().claimDueCleanup(NOW))).isEmpty();
  }

  @Test
  @DisplayName("claimDueCleanup: 때가 된 데이터셋을 온톨로지 전부(오름차순)와 함께 집는다 — 예정이 앞날이거나 없으면 없다")
  void claimDueCleanup_returnsDueDatasetWithAllOntologies() {
    runA(() -> repository().record(ontologyA2, 7601L));
    runA(() -> repository().record(ontologyA, 7601L));
    runA(() -> repository().record(ontologyA, 7602L)); // 예정 없음

    assertThat(claim(NOW)).isEmpty();
    requestCleanup(7601L, NOW.plusSeconds(10));
    assertThat(claim(NOW)).isEmpty();

    assertThat(claim(NOW.plusSeconds(10)))
        .contains(new GraphCleanupTarget(7601L, List.of(ontologyA, ontologyA2), List.of()));
  }

  @Test
  @DisplayName("claimDueCleanup: 같은 온톨로지에서 함께 정리를 기다리는 다른 데이터셋을 함께 준다 — 살아 있는 것·다른 온톨로지·다른 테넌트는 뺀다")
  void claimDueCleanup_returnsOtherDeletedDatasets() {
    runA(() -> repository().record(ontologyA, 7611L));
    runA(() -> repository().record(ontologyA, 7613L));
    runA(() -> repository().record(ontologyA, 7612L));
    runA(() -> repository().record(ontologyA, 7614L)); // 예정 없음(살아 있음)
    runA(() -> repository().record(ontologyA2, 7615L)); // 다른 온톨로지
    fx.insertGraphSource(tenantB, ontologyB, 7616L);
    requestCleanup(7611L, NOW);
    for (long other : List.of(7612L, 7613L, 7615L)) {
      requestCleanup(other, NOW.plusSeconds(60)); // 아직 때가 아니어도 지운 것이다
    }
    inB(() -> repository().requestCleanup(7616L, NOW));

    assertThat(claim(NOW))
        .contains(new GraphCleanupTarget(7611L, List.of(ontologyA), List.of(7612L, 7613L)));
  }

  @Test
  @DisplayName("claimDueCleanup: 집으면 예정을 뒤로 미뤄 다시 집히지 않고, 물러남이 배로 는다")
  void claimDueCleanup_pushesBackSoItIsNotClaimedAgain() {
    runA(() -> repository().record(ontologyA, 7701L));
    runA(() -> repository().record(ontologyA2, 7701L));
    requestCleanup(7701L, NOW);

    assertThat(claim(NOW)).isPresent();
    assertThat(claim(NOW)).isEmpty();

    Instant second = NOW.plus(Duration.ofMinutes(1));
    assertThat(claim(second.minusSeconds(1))).isEmpty();
    assertThat(claim(second)).isPresent();

    Instant third = second.plus(Duration.ofMinutes(2));
    assertThat(claim(third.minusSeconds(1))).isEmpty();
    assertThat(claim(third))
        .contains(new GraphCleanupTarget(7701L, List.of(ontologyA, ontologyA2), List.of()));
  }

  @Test
  @DisplayName("requestCleanup: 집은 뒤 다시 적으면 시도 횟수가 0 으로 돌아가 다음 물러남이 1분이다")
  void requestCleanup_resetsAttempts() {
    runA(() -> repository().record(ontologyA, 7703L));
    requestCleanup(7703L, NOW);
    assertThat(claim(NOW)).isPresent();

    Instant again = NOW.plusSeconds(10);
    requestCleanup(7703L, again);
    assertThat(claim(again)).isPresent();

    // 횟수가 남아 있었다면 2분 뒤로 밀려 1분 뒤에는 집히지 않는다.
    Instant next = again.plus(Duration.ofMinutes(1));
    assertThat(claim(next.minusSeconds(1))).isEmpty();
    assertThat(claim(next)).isPresent();
  }

  @Test
  @DisplayName("rescheduleCleanupsSharedWith: 온톨로지를 함께 쓰는 물러난 예정을 데이터셋 단위로 다시 잡고 시도 횟수를 0 으로 되돌린다")
  void rescheduleCleanups_bringsForwardBackedOffPeer() {
    runA(() -> repository().record(ontologyA, 7711L)); // 공유하지 않는 온톨로지 — 번호가 더 작아 대표 행이다
    runA(() -> repository().record(ontologyA2, 7711L));
    runA(() -> repository().record(ontologyA2, 7712L));
    requestCleanup(7711L, NOW);
    assertThat(claim(NOW)).isPresent();
    Instant second = NOW.plus(Duration.ofMinutes(1));
    assertThat(claim(second)).isPresent(); // 이제 2분 뒤로 물러났다

    Instant deleted = second.plusSeconds(10);
    assertThat(reschedule(deleted, 7712L)).isEqualTo(2);

    assertThat(claim(deleted))
        .contains(new GraphCleanupTarget(7711L, List.of(ontologyA, ontologyA2), List.of()));
    // 횟수가 남아 있었다면 4분 뒤로 밀린다.
    assertThat(claim(deleted.plus(Duration.ofMinutes(1)))).isPresent();
  }

  @Test
  @DisplayName("rescheduleCleanupsSharedWith: 아직 시도하지 않은 예정(임대 대기)·다른 온톨로지·살아 있는 것·다른 테넌트는 그대로 둔다")
  void rescheduleCleanups_leavesOthersAlone() {
    runA(() -> repository().record(ontologyA, 7721L)); // 임대 대기
    runA(() -> repository().record(ontologyA, 7722L)); // 살아 있음
    runA(() -> repository().record(ontologyA, 7723L)); // 지금 지우는 것
    runA(() -> repository().record(ontologyA2, 7724L)); // 다른 온톨로지에서 물러남
    fx.insertGraphSource(tenantB, ontologyB, 7723L);
    fx.insertGraphSource(tenantB, ontologyB, 7725L); // 다른 테넌트에서 물러남
    requestCleanup(7724L, NOW);
    assertThat(claim(NOW)).isPresent();
    inB(() -> repository().requestCleanup(7725L, NOW));
    assertThat(inB(() -> repository().claimDueCleanup(NOW))).isPresent();
    requestCleanup(7721L, NOW.plusSeconds(180));

    assertThat(reschedule(NOW.plusSeconds(10), 7723L)).isZero();
    assertThat(claim(NOW.plusSeconds(10))).isEmpty();
    assertThat(inB(() -> repository().claimDueCleanup(NOW.plusSeconds(10)))).isEmpty();

    assertThat(reschedule(NOW)).isZero();
  }

  @Test
  @DisplayName("rescheduleCleanupsSharedWith: 더 이른 예정도 준 시각으로 맞춘다 — 방금 지운 것보다 먼저 돌아 실패하지 않게")
  void rescheduleCleanups_postponesEarlierRetry() {
    runA(() -> repository().record(ontologyA, 7731L));
    runA(() -> repository().record(ontologyA, 7732L));
    requestCleanup(7731L, NOW);
    assertThat(claim(NOW)).isPresent(); // 1분 뒤로 물러났다
    Instant lease = NOW.plusSeconds(180);
    requestCleanup(7732L, lease);

    assertThat(reschedule(lease.plusMillis(1), 7732L)).isEqualTo(1);

    assertThat(claim(lease.minusMillis(1))).isEmpty();
    assertThat(claim(lease.plusMillis(1)).map(GraphCleanupTarget::datasetId)).contains(7732L);
    assertThat(claim(lease.plusMillis(1)).map(GraphCleanupTarget::datasetId)).contains(7731L);
  }

  private int reschedule(Instant dueAt, Long... deletedIds) {
    return inA(() -> repository().rescheduleCleanupsSharedWith(List.of(deletedIds), dueAt));
  }

  @Test
  @DisplayName("claimDueCleanup: 예정 뒤에 늦게 끼어든(예정 없는) 작은 번호 행이 있어도 집힌다")
  void claimDueCleanup_ignoresLateRowWithoutSchedule() {
    runA(() -> repository().record(ontologyA2, 7702L));
    requestCleanup(7702L, NOW);
    runA(() -> repository().record(ontologyA, 7702L));

    assertThat(claim(NOW)).contains(new GraphCleanupTarget(7702L, List.of(ontologyA2), List.of()));
  }

  @Test
  @DisplayName("removeCleaned: 예정이 적힌 행만, 그 온톨로지의 것만 지운다")
  void removeCleaned_deletesOnlyRequestedRows() {
    runA(() -> repository().record(ontologyA, 7801L));
    runA(() -> repository().record(ontologyA2, 7801L));

    assertThat(removeCleaned(7801L, ontologyA)).isFalse();
    assertThat(fx.countGraphSources(tenantA, ontologyA, 7801L)).isEqualTo(1);

    requestCleanup(7801L, NOW);
    assertThat(removeCleaned(7801L, ontologyA)).isTrue();
    assertThat(fx.countGraphSources(tenantA, ontologyA, 7801L)).isZero();
    assertThat(fx.countGraphSources(tenantA, ontologyA2, 7801L)).isEqualTo(1);
  }

  @Test
  @DisplayName("removeCleaned: 삭제된 데이터셋의 출처를 지우면 열람이 다시 열린다")
  void removeCleaned_opensGate() {
    long gone = fx.createDataset(tenantA, prefix + "-cleaned");
    runA(() -> repository().record(ontologyA, gone));
    fx.deleteDataset(gone);
    requestCleanup(gone, NOW);
    assertThat(unreadable(ontologyA, rank(2), false)).isTrue();

    removeCleaned(gone, ontologyA);

    assertThat(unreadable(ontologyA, rank(2), false)).isFalse();
  }

  @Test
  @DisplayName("cleanupBackoff: 1분부터 배로 늘다가 1시간에서 멈춘다")
  void cleanupBackoff_doublesUpToOneHour() {
    assertThat(GraphOntologySourceRepository.cleanupBackoff(1)).isEqualTo(Duration.ofMinutes(1));
    assertThat(GraphOntologySourceRepository.cleanupBackoff(2)).isEqualTo(Duration.ofMinutes(2));
    assertThat(GraphOntologySourceRepository.cleanupBackoff(6)).isEqualTo(Duration.ofMinutes(32));
    assertThat(GraphOntologySourceRepository.cleanupBackoff(7)).isEqualTo(Duration.ofMinutes(60));
    assertThat(GraphOntologySourceRepository.cleanupBackoff(100)).isEqualTo(Duration.ofMinutes(60));
  }
}
