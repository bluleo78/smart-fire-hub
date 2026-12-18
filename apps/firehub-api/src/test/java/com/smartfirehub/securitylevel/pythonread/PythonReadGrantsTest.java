package com.smartfirehub.securitylevel.pythonread;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.pythonread.PythonReadGrantBackend.NarrowResult;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * PythonReadGrants 파사드(WD-78) — 백엔드 분기와 <b>PG 호출 불변</b>을 고정한다. PG 테넌트(와 컨텍스트 없음)는
 * PythonReadGrantSync 의 같은 메서드를 인자 그대로 정확히 한 번 부르고 Tibero 판은 건드리지 않는다. Tibero 테넌트는 반대다.
 */
class PythonReadGrantsTest {

  private final DataStoreResolver resolver = mock(DataStoreResolver.class);
  private final PythonReadGrantSync pg = mock(PythonReadGrantSync.class);
  private final TiberoPythonReadGrantSync tibero = mock(TiberoPythonReadGrantSync.class);
  private final MysqlPythonReadGrantSync mysql = mock(MysqlPythonReadGrantSync.class);
  private final PythonReadGrants grants = new PythonReadGrants(resolver, pg, tibero, mysql);
  private final Clearance runAs = new Clearance(7L, 5L, 2, Set.of(), false, Set.of());

  @BeforeEach
  void setUp() {
    TenantContext.set(5L);
    when(resolver.backendFor(5L)).thenReturn(DataStoreBackend.POSTGRESQL);
  }

  @AfterEach
  void tearDown() {
    TenantContext.clear();
  }

  private void tiberoTenant() {
    when(resolver.backendFor(5L)).thenReturn(DataStoreBackend.TIBERO);
  }

  @Test
  void pgTenant_everyMethodGoesToPgSyncExactlyOnce() {
    when(pg.prepareForRun(runAs, 2)).thenReturn(2);

    assertThat(grants.prepareForRun(runAs, 2)).isEqualTo(2);
    grants.syncTenant();
    grants.syncTenantForLevelsChange();
    grants.syncDataset(42L);
    grants.syncTableAfterCommit("t1");
    when(pg.slotSessionsTerminatedSince(5L, 9L)).thenReturn(true);
    assertThat(grants.slotSessionsTerminatedSince(5L, 9L)).isTrue();

    verify(pg).prepareForRun(runAs, 2);
    verify(pg).syncTenant();
    verify(pg).syncTenantForLevelsChange();
    verify(pg).syncDataset(42L);
    verify(pg).syncTableAfterCommit("t1");
    verify(pg).slotSessionsTerminatedSince(5L, 9L);
    verifyNoMoreInteractions(pg);
    verifyNoInteractions(tibero);
  }

  @Test
  void tiberoTenant_everyMethodGoesToTiberoSyncExactlyOnce() {
    tiberoTenant();
    when(tibero.prepareForRun(runAs, 2)).thenReturn(2);

    assertThat(grants.prepareForRun(runAs, 2)).isEqualTo(2);
    grants.syncTenant();
    grants.syncTenantForLevelsChange();
    grants.syncDataset(42L);
    grants.syncTableAfterCommit("t1");

    verify(tibero).prepareForRun(runAs, 2);
    verify(tibero).syncTenant();
    verify(tibero).syncTenantForLevelsChange();
    verify(tibero).syncDataset(42L);
    verify(tibero).syncTableAfterCommit("t1");
    verifyNoMoreInteractions(tibero);
    verifyNoInteractions(pg);
  }

  /** Tibero 는 세션을 끊지 않으므로 "끊겼다" 문구 판정은 항상 false 이고 PG 구현은 부르지 않는다. */
  @Test
  void tiberoTenant_neverReportsTerminatedSessions() {
    tiberoTenant();
    assertThat(grants.slotSessionsTerminatedSince(5L, 0L)).isFalse();
    verifyNoInteractions(pg, tibero);
  }

  /**
   * 커밋 직전 토큰 무효화·커밋 직후 세션 끊기(WD-624)는 백엔드를 묻지 않는다 — 커밋 콜백에서 백엔드 조회(캐시 미스)가 바깥 커넥션으로 DB 를 읽지 않게. 토큰
   * 번호는 Tibero 구현(행이 없는 PG 테넌트는 변화 없음), 세션 끊기는 PG 구현(Tibero 테넌트는 끊을 세션 없음)으로 늘 간다.
   */
  @Test
  void invalidateTokensAndTerminate_neverConsultBackend() {
    tiberoTenant();
    assertThat(grants.invalidateScriptTokensInCurrentTx(5L)).isTrue();
    grants.terminateSlotSessionsAfterCommit(5L, Set.of(1, 2), true);
    grants.requestSlotSessionTermination(5L, Set.of(3)); // 확인된 회수 뒤 끊기(WD-664 7)도 커밋 콜백에서 부른다

    verify(tibero).bumpScriptTokenEpochInCurrentTx(5L);
    verify(pg).terminateSlotSessionsAfterCommit(5L, Set.of(1, 2), true);
    verify(pg).requestSlotSessionTermination(5L, Set.of(3));
    verifyNoInteractions(resolver);
    verifyNoMoreInteractions(pg, tibero);
  }

  /** 커밋 직전 좁히기는 현재 테넌트의 백엔드로만 간다(커밋 전이라 백엔드 조회가 트랜잭션에 정상 합류한다). */
  @Test
  void narrowDatasetInCurrentTx_goesToTenantBackendOnly() {
    NarrowResult ok = NarrowResult.confirmed(Set.of(1));
    when(pg.narrowDatasetInCurrentTx(42L, 1L, 2L)).thenReturn(ok);
    assertThat(grants.narrowDatasetInCurrentTx(42L, 1L, 2L)).isEqualTo(ok);
    verify(pg).narrowDatasetInCurrentTx(42L, 1L, 2L);
    verifyNoInteractions(tibero);

    tiberoTenant();
    NarrowResult no = NarrowResult.unconfirmed(Set.of(1));
    when(tibero.narrowDatasetInCurrentTx(42L, 1L, 2L)).thenReturn(no);
    assertThat(grants.narrowDatasetInCurrentTx(42L, 1L, 2L)).isEqualTo(no);
    verify(tibero).narrowDatasetInCurrentTx(42L, 1L, 2L);
    verifyNoMoreInteractions(pg, tibero);
  }

  /**
   * 리뷰 4+5 — 커밋 직전 작업은 게시자에게 예외를 내지 않는다. 좁히기 예외(백엔드 조회 실패 포함)는 "확인 못 함 + 모든 슬롯" 으로, 토큰 무효화 예외는
   * false 로 바뀐다(부르는 리스너가 대체 경로로 막는다).
   */
  @Test
  void beforeCommitWork_neverThrows_failsClosed() {
    when(pg.narrowDatasetInCurrentTx(42L, 1L, 2L)).thenThrow(new IllegalStateException("boom"));
    NarrowResult r = grants.narrowDatasetInCurrentTx(42L, 1L, 2L);
    assertThat(r.confirmed()).isFalse();
    assertThat(r.exposedSlots()).isEqualTo(PythonReadSlots.ALL_SLOTS);

    when(resolver.backendFor(5L)).thenThrow(new IllegalStateException("db down"));
    assertThat(grants.narrowDatasetInCurrentTx(42L, 1L, 2L).needsFallback()).isTrue();

    when(tibero.bumpScriptTokenEpochInCurrentTx(5L)).thenThrow(new IllegalStateException("x"));
    assertThat(grants.invalidateScriptTokensInCurrentTx(5L)).isFalse();
  }

  /** 테넌트 컨텍스트가 없으면 PG 구현이 예전 그대로(예외·로그) 처리하게 맡긴다 — Tibero 로 새지 않는다. */
  @Test
  void noTenantContext_fallsThroughToPg() {
    TenantContext.clear();

    grants.syncTableAfterCommit("t1");
    grants.syncTenant();

    verify(pg).syncTableAfterCommit("t1");
    verify(pg).syncTenant();
    verifyNoInteractions(tibero);
    verifyNoInteractions(resolver);
  }

  /** prepareForRun 의 예외는 가공 없이 그대로 전달된다. */
  @Test
  void prepareForRun_propagatesAccessException() {
    when(pg.prepareForRun(any(), anyInt())).thenThrow(new PythonReadAccessException("거부"));
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> grants.prepareForRun(runAs, 2))
        .isInstanceOf(PythonReadAccessException.class)
        .hasMessage("거부");
  }

  /** 백엔드 조회가 실패하면 PG 로 새지 않는다: 실행 준비는 접근 거부(fail-closed), 쓰기 훅은 커밋을 막지 않고 건너뛴다. */
  @Test
  void backendLookupFailure_failsClosed_neverFallsBackToPg() {
    when(resolver.backendFor(5L)).thenThrow(new IllegalStateException("db down"));

    org.assertj.core.api.Assertions.assertThatThrownBy(() -> grants.prepareForRun(runAs, 2))
        .isInstanceOf(PythonReadAccessException.class);
    grants.syncTableAfterCommit("t1");

    verifyNoInteractions(pg, tibero);
  }

  /**
   * 코드리뷰 2: 실패 문구용 "슬롯 세션이 끊겼나" 판정은 백엔드 조회가 실패해도 예외를 내지 않는다 — 내면 러너의 실패 처리에서 원래 스크립트 오류를 가린다. 끊기지
   * 않은 것으로 보고, 백엔드를 모르므로 PG 구현으로 보내지도 않는다.
   */
  @Test
  void slotSessionsTerminatedSince_backendLookupFailure_returnsFalseWithoutMaskingError() {
    when(resolver.backendFor(5L)).thenThrow(new IllegalStateException("db down"));

    assertThat(grants.slotSessionsTerminatedSince(5L, 0L)).isFalse();

    verifyNoInteractions(pg, tibero);
  }

  private void mysqlTenant() {
    when(resolver.backendFor(5L)).thenReturn(DataStoreBackend.MYSQL);
  }

  /** MySQL 테넌트는 MySQL 구현으로만 가고 PG·Tibero 구현은 건드리지 않는다. */
  @Test
  void delegate_mysql_routesToMysql() {
    mysqlTenant();
    when(mysql.prepareForRun(runAs, 2)).thenReturn(2);

    assertThat(grants.prepareForRun(runAs, 2)).isEqualTo(2);
    grants.syncTenant();
    grants.syncTenantForLevelsChange();
    grants.syncDataset(42L);
    grants.syncTableAfterCommit("t1");

    verify(mysql).prepareForRun(runAs, 2);
    verify(mysql).syncTenant();
    verify(mysql).syncTenantForLevelsChange();
    verify(mysql).syncDataset(42L);
    verify(mysql).syncTableAfterCommit("t1");
    verifyNoMoreInteractions(mysql);
    verifyNoInteractions(pg, tibero);
  }

  /**
   * enum 이 세 값뿐이라 「모르는 값」은 만들 수 없다 — 대신 조회가 값을 돌려주지 못하는 경우(null)를 모델로 삼는다. PG 로 새지 않고 {@link
   * IllegalStateException}(fail-closed)이며, 실행 준비는 기존 변환대로 {@link PythonReadAccessException} 이 된다.
   */
  @Test
  void delegate_unknownBackend_throws() {
    when(resolver.backendFor(5L)).thenReturn(null);

    assertThatThrownBy(grants::syncTenant).isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> grants.syncDataset(42L)).isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> grants.prepareForRun(runAs, 2))
        .isInstanceOf(PythonReadAccessException.class)
        .hasCauseInstanceOf(IllegalStateException.class);
    // 쓰기 훅은 커밋을 막지 않고 건너뛴다 — 그래도 어느 구현도 부르지 않는다.
    grants.syncTableAfterCommit("t1");

    verifyNoInteractions(pg, tibero, mysql);
  }

  /** MySQL 도 세션을 끊지 않으므로 「끊겼다」 판정은 항상 false 이고 PG 구현은 부르지 않는다. */
  @Test
  void slotSessionsTerminatedSince_mysql_false() {
    mysqlTenant();

    assertThat(grants.slotSessionsTerminatedSince(5L, 0L)).isFalse();

    verifyNoInteractions(pg, tibero, mysql);
  }
}
