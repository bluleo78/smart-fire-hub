package com.smartfirehub.securitylevel.pythonread;

import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.TenantDataStoreRow;
import com.smartfirehub.dataset.storage.TenantDataStoreStatus;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.mysql.MysqlSlotGrants;
import com.smartfirehub.global.platformdb.PlatformLocks;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantPipelineRole;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.LevelPolicy;
import com.smartfirehub.securitylevel.pythonread.PythonReadGrantBackend.NarrowResult;
import com.smartfirehub.securitylevel.repository.SecurityLevelRepository;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MySQL 테넌트의 PYTHON 읽기 슬롯 계정({@code GENIA_T{id}_S1..S10})에 <b>표별 SELECT 권한</b>을 계산값에 맞춰
 * 동기화한다(WD-1516, 설계 §5.6). 구조는 {@link TiberoPythonReadGrantSync} 를 따른다 — 어느 슬롯이 어느 표를 읽는지는 {@link
 * PythonReadSlots#grantSlotsFor}(PG·Tibero 와 같은 계산값)이고, 등급·데이터셋 메타는 PG 메타 DB(RLS)에 있어 동기화는 PG 의 새
 * 트랜잭션 안에서 돈다. 테넌트 직렬화는 플랫폼 잠금({@link PlatformLocks}) 한 번이다.
 *
 * <p><b>현재 권한을 읽지 않고 멱등 GRANT/REVOKE 를 낸다(Tibero 와 다른 점).</b> OWNER 계정이 {@code
 * information_schema.TABLE_PRIVILEGES} 로 읽으면 슬롯 계정의 행이 보이지 않고 {@code SHOW GRANTS FOR} 도 거부된다(실측 —
 * {@code MysqlPythonReadGrantSyncTest#slotSelectGrants_ownerCannotSeeSlotRows}). 그래서 「읽고 비교」 대신,
 * 계산값에 든 (표, 슬롯) 쌍은 {@code GRANT SELECT}, 그 밖의 쌍은 {@code REVOKE IF EXISTS SELECT … IGNORE UNKNOWN
 * USER}(8.0.30+)를 낸다. 둘 다 이미 그 상태여도 오류가 없어 몇 번을 돌려도 같다. 대신 문장 수가 (대상 표 수 × 대상 슬롯 수)다 — 실행 준비는 슬롯
 * 하나, 표 하나 동기화는 표 하나라 작고, 전체 동기화만 크다.
 *
 * <p><b>이름 결합 대응(보안).</b> MySQL 은 DROP·RENAME 때 표 GRANT 를 지우지 않아 같은 이름으로 다시 만든 표가 옛 권한을 물려받는다. 그래서
 * 세 군데에서 막는다. (1) 삭제 직후 그 이름의 모든 슬롯 권한을 회수한다({@link #revokeAllSlotsAfterCommit}). (2) 생성·복제 뒤 그 표를
 * 계산값으로 동기화하므로 원치 않는 옛 권한이 회수된다({@link #syncTableAfterCommit}). (3) 전체 동기화는 데이터셋 행이 있으나 표가 없는
 * 이름·데이터셋 행이 없는 표도 「없음」으로 회수한다.
 *
 * <p><b>세션은 끊지 않는다.</b> 표 권한 변경은 다음 문장부터 적용되고(스크립트는 슬롯 연결을 쥐지 않는다) 스크립트 토큰 세대 번호가 옛 토큰을 막는다.
 */
@Slf4j
@Service
public class MysqlPythonReadGrantSync implements PythonReadGrantBackend {

  /** 커밋 직전 좁히기의 운영 시간 상한 — PG·Tibero 와 같은 값·같은 장치({@link PreCommitDeadline#DEFAULT_BOUNDS}). */
  static final PreCommitDeadline.Bounds PRE_COMMIT_BOUNDS = PreCommitDeadline.DEFAULT_BOUNDS;

  private final DatasetRepository datasetRepository;
  private final ExternalStoreConnections connections;
  private final TenantDataStoreRepository storeRepository;
  private final SecurityLevelRepository levelRepository;
  private final TransactionTemplate requiresNew;

  /** 커밋 뒤 묶음 동기화에서 표 하나를 감싸는 PG 메타 savepoint — 표 하나의 읽기 실패가 뒤따르는 표까지 실패시키지 않게 한다. */
  private final TransactionTemplate tableSavepoint;

  /** 테넌트 동기화 직렬화 잠금 — 플랫폼 잠금 추상화. */
  private final PlatformLocks locks;

  /** 커밋 뒤 표 동기화를 돌리는 전용 실행기(PG·Tibero 와 공용). */
  private final PythonReadSyncExecutor afterCommitExecutor;

  /**
   * txManager 는 @Primary TenantAwareTransactionManager — 트랜잭션 시작 때 TenantContext 를 RLS GUC 로 주입한다.
   */
  public MysqlPythonReadGrantSync(
      DatasetRepository datasetRepository,
      ExternalStoreConnections connections,
      TenantDataStoreRepository storeRepository,
      SecurityLevelRepository levelRepository,
      PlatformLocks locks,
      PlatformTransactionManager txManager,
      PythonReadSyncExecutor afterCommitExecutor) {
    this.datasetRepository = datasetRepository;
    this.afterCommitExecutor = afterCommitExecutor;
    this.locks = locks;
    this.connections = connections;
    this.storeRepository = storeRepository;
    this.levelRepository = levelRepository;
    this.requiresNew = new TransactionTemplate(txManager);
    this.requiresNew.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    this.tableSavepoint = new TransactionTemplate(txManager);
    this.tableSavepoint.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
  }

  /** 현재 테넌트 전체 재동기화. 실패는 예외(호출부가 로그/실패를 정한다). */
  @Override
  public PythonReadGrantSync.SyncResult syncTenant() {
    return lockedSync(null, null);
  }

  /**
   * 등급 정의 변경(순서 변경·삭제·허용 목록 해제) 뒤 전체 재동기화. Tibero 와 같이 세션을 끊을 수 없으므로(스펙 §5.1) 넓히는 GRANT 를 하나라도 걸기
   * <b>전에</b> 스크립트 토큰 세대 번호를 올리고 별도 트랜잭션으로 먼저 커밋한다 — 옛 번호를 실은 토큰은 db-executor 가 거부한다. 번호를 올리지 못하면
   * 예외로 끝낸다 (넓히는 GRANT 는 걸지 않는다).
   */
  @Override
  public PythonReadGrantSync.SyncResult syncTenantForLevelsChange() {
    long tenantId = TenantContext.require("MySQL 등급 정의 변경 동기화");
    // 별도 트랜잭션: 반환 시점에 이미 커밋돼 있어야 한다(아래 GRANT 동기화와 같은 트랜잭션이면 커밋 순서가 보장되지 않는다).
    Optional<Long> epoch =
        requiresNew.execute(status -> storeRepository.incrementScriptTokenEpoch(tenantId));
    if (epoch == null || epoch.isEmpty()) {
      log.warn("MySQL 저장소 행이 없어 스크립트 토큰 세대 번호를 올리지 못했다(tenant={})", tenantId);
    } else {
      log.info("등급 정의 변경으로 스크립트 토큰 세대 번호를 올렸다: tenant={} epoch={}", tenantId, epoch.get());
    }
    return syncTenant();
  }

  /**
   * 데이터셋 등급 변경 커밋 직전, 그 트랜잭션에서 데이터셋 표의 남는 슬롯 권한만 회수한다 — Tibero 판과 같은 규칙(회수 전용, 짧은 잠금 대기, 시간 상한).
   * MySQL 문장은 OWNER 연결에서 바로 반영되므로(자동 커밋) 등급 변경이 롤백돼도 남는 것은 회수뿐이라 안전하다(다음 동기화가 되살린다). 시간 상한을 넘기거나
   * 접속·문장이 실패하면 「확인 못 함」으로 돌아간다.
   */
  @Override
  public NarrowResult narrowDatasetInCurrentTx(long datasetId, Long fromLevelId, long toLevelId) {
    if (!TransactionSynchronizationManager.isActualTransactionActive()) {
      throw new IllegalStateException("데이터셋 등급 좁히기는 등급 변경 트랜잭션 안에서만 부른다");
    }
    PreCommitDeadline deadline = new PreCommitDeadline(PRE_COMMIT_BOUNDS);
    long tenantId = TenantContext.require("MySQL 데이터셋 등급 좁히기");
    List<LevelPolicy> levels = levelRepository.findAll();
    Set<Integer> exposed = PythonReadSlots.slotsLosingAccess(levels, fromLevelId, toLevelId);
    String table = datasetRepository.findTableNameById(datasetId).orElse(null);
    if (table == null) {
      return NarrowResult.confirmed(exposed);
    }
    if (!locks.tryXactLock(
        PythonReadGrantSync.syncLockKey(tenantId),
        deadline.cap(PythonReadGrantSync.NARROW_LOCK_WAIT))) {
      log.warn("MySQL 데이터셋 등급 좁히기: 테넌트 동기화 잠금을 얻지 못했다(tenant={} dataset={})", tenantId, datasetId);
      return NarrowResult.unconfirmed(exposed);
    }
    PythonReadGrantSync.SyncResult narrowed;
    try {
      narrowed = applyInTx(tenantId, table, null, true, deadline);
    } catch (RuntimeException e) {
      if (!deadline.exceededBy(e)) {
        throw e; // 시간과 무관한 실패 — 파사드가 savepoint 를 되돌리고 모든 슬롯을 막는다
      }
      Set<Integer> wider =
          new TreeSet<>(PythonReadSlots.slotsLosingAccess(levels, null, toLevelId));
      wider.addAll(exposed);
      log.warn(
          "MySQL 데이터셋 등급 좁히기: 커밋 직전 시간 상한 초과 또는 직결 접속 실패로 대체 경로로 막는다(tenant={} dataset={}"
              + " slots={}): {}",
          tenantId,
          datasetId,
          wider,
          e.toString());
      return NarrowResult.unconfirmed(wider);
    }
    return PythonReadGrantBackend.narrowResultOf(
        narrowed, exposed, narrowed::levelsAsc, toLevelId, k -> slotAccount(tenantId, k));
  }

  /**
   * 커밋 직전 좁히기를 확인하지 못한 데이터셋 등급 변경의 뒷정리(실행기) — 잠금 안에서 그 표를 계산값으로 맞춘다(회수 포함). 커밋 직전에 토큰 세대를 올리지 못했거나
   * 회수가 실패해 그 슬롯에 권한이 남으면 새 트랜잭션에서 번호를 올린다(세대 번호는 테넌트 단위라 꼭 필요할 때만).
   */
  @Override
  public void syncDatasetAfterUnconfirmedNarrowing(
      long datasetId, Set<Integer> exposedSlots, boolean tokensInvalidated) {
    long tenantId = TenantContext.require("MySQL 데이터셋 좁히기 뒷정리");
    if (!tokensInvalidated) {
      bumpEpochInNewTx(tenantId, "커밋 직전 번호 올리기 실패");
    }
    PythonReadGrantSync.SyncResult result =
        PythonReadGrantBackend.syncDatasetTable(
            requiresNew, datasetRepository, datasetId, this::syncTable);
    if (result == null) {
      return; // 물리 표가 없는 데이터셋 — 회수할 권한이 없다
    }
    Set<Integer> left =
        PythonReadGrantBackend.slotsOf(result.revokeFailed(), k -> slotAccount(tenantId, k));
    if (!left.isEmpty()) {
      log.error(
          "MySQL 데이터셋 좁히기 뒷정리: 회수 실패가 남았다 — 스크립트 토큰을 무효로 한다(tenant={} dataset={} slots={})",
          tenantId,
          datasetId,
          left);
      bumpEpochInNewTx(tenantId, "회수 실패");
    }
  }

  /** 새 트랜잭션에서 세대 번호를 올리고 커밋한다(실행기 경로). 실패는 예외. */
  private void bumpEpochInNewTx(long tenantId, String reason) {
    Optional<Long> epoch =
        requiresNew.execute(status -> storeRepository.incrementScriptTokenEpoch(tenantId));
    log.warn("스크립트 토큰 세대 번호를 올렸다({}): tenant={} epoch={}", reason, tenantId, epoch);
  }

  /** 슬롯 k 의 MySQL 저장소 계정 이름 — 회수 실패 결과에서 슬롯을 찾는 데 쓴다. */
  private static String slotAccount(long tenantId, int slot) {
    return DataStoreAccountRole.forSlot(slot).usernameFor(tenantId);
  }

  /** 표 하나만 재동기화(생성·복제 직후, 데이터셋 등급 변경). 이름은 소문자 메타데이터 이름이다. */
  public PythonReadGrantSync.SyncResult syncTable(String tableName) {
    return lockedSync(tableName, null);
  }

  /**
   * 표 여러 개를 테넌트 동기화 잠금 <b>한 번</b> 안에서 차례로 동기화한다 — 커밋 뒤 실행기 전용. 잠금이 바쁘면 아무 일도 하지 않고 BUSY 를 돌려준다. 표마다
   * PG 메타 savepoint 로 감싸 한 표의 읽기 실패가 뒤따르는 표를 막지 않게 하고, 실패한 표만 결과에 싣는다({@link
   * TiberoPythonReadGrantSync#syncTablesWith} 와 같은 규칙).
   */
  @Override
  public BatchResult syncTablesWith(List<String> tableNames, Duration lockWait) {
    return PythonReadGrantBackend.withTenantSyncLock(
            requiresNew,
            lockOps(),
            PythonReadGrantBackend.LockMode.forExecutorWait(lockWait),
            lockWait,
            () -> {
              Map<String, RuntimeException> failed = new LinkedHashMap<>();
              for (String table : PythonReadGrantBackend.batchOrder(tableNames)) {
                try {
                  tableSavepoint.executeWithoutResult(status -> syncInTx(table, null));
                } catch (RuntimeException e) {
                  failed.put(table, e);
                }
              }
              return BatchResult.done(failed);
            })
        .orElse(BatchResult.BUSY);
  }

  /** 데이터셋 등급 변경의 커밋 뒤 실행기 경로 — 데이터셋들의 표를 찾아 {@link #syncTablesWith} 로 잠금 한 번에 맞춘다. */
  @Override
  public BatchResult syncDatasetsWith(List<String> datasetIds, Duration lockWait) {
    return PythonReadGrantBackend.syncDatasetTablesWith(
        requiresNew, datasetRepository, datasetIds, lockWait, this::syncTablesWith);
  }

  /** 잠금을 기다려 잡은 뒤 동기화한다 — 커밋 뒤 실행기를 뺀 모든 경로(전체·표 하나·실행 준비)의 공통 진입점. */
  private PythonReadGrantSync.SyncResult lockedSync(String onlyTable, Integer runRank) {
    return PythonReadGrantBackend.requireWaitModeResult(
        PythonReadGrantBackend.withTenantSyncLock(
            requiresNew,
            lockOps(),
            PythonReadGrantBackend.LockMode.WAIT,
            null,
            () -> syncInTx(onlyTable, runRank)));
  }

  /** 테넌트 동기화 잠금 원시 동작 — 플랫폼 DB 의 잠금({@link PlatformLocks}, 현재 플랫폼 트랜잭션). */
  private PythonReadGrantBackend.SyncLockOps lockOps() {
    return new PythonReadGrantBackend.SyncLockOps() {
      @Override
      public void lock(String key) {
        locks.xactLock(key);
      }

      @Override
      public boolean tryLock(String key) {
        return locks.tryXactLock(key);
      }

      @Override
      public void lock(String key, Duration timeout) {
        locks.xactLock(key, timeout);
      }
    };
  }

  /** 데이터셋 하나 — 표 이름을 찾아 syncTable. 물리 표가 없는 데이터셋은 할 일이 없다. */
  @Override
  public void syncDataset(long datasetId) {
    PythonReadGrantBackend.syncDatasetTable(
        requiresNew, datasetRepository, datasetId, this::syncTable);
  }

  /**
   * 쓰기 경로 훅(생성·복제 뒤) — 트랜잭션 안이면 커밋 뒤 실행기에서 비동기로, 아니면 즉시 syncTable 하고 실패는 로그만 남긴다. 이 동기화는 원하는 GRANT
   * 를 주고 <b>원치 않는 옛 GRANT 를 회수</b>한다 — 같은 이름의 옛 표가 남긴 높은 등급 권한이 새 표로 이어지지 않는다.
   */
  @Override
  public void syncTableAfterCommit(String tableName) {
    PythonReadGrantBackend.scheduleTableSync(
        tableName, log, "MySQL ", afterCommitExecutor, this::syncTable, this::syncTablesWith);
  }

  /**
   * 삭제 훅 — 물리 표를 지운 <b>직후</b>(호출부가 DROP 을 낸 다음) 그 이름의 모든 슬롯 GRANT 를 회수한다. MySQL 은 DROP 때 표 GRANT 를
   * 지우지 않으므로 고아 권한을 남기지 않기 위함이다. 삭제 자체가 커밋 뒤 보상으로 돌므로 이 호출도 이미 커밋 뒤의 문맥이다 — 그래서 PG 동기화 잠금·메타를 건드리지
   * 않고 OWNER 연결로 REVOKE 만 낸다 (모든 슬롯, 표 존재 여부와 무관, 멱등).
   *
   * <p><b>예외를 던지지 않는다</b> — 물리 삭제는 이미 성공했고 이 회수는 이중 방어선이다. 실패하면 로그만 남기고, 같은 이름의 표를 다시 만들 때의 생성 훅과
   * 다음 전체 동기화가 회수한다.
   */
  public void revokeAllSlotsAfterCommit(long tenantId, String table) {
    try {
      connections.withDdl(
          tenantId,
          conn -> {
            revokeAllSlots(conn, tenantId, connections.schemaOfTransient(tenantId), table);
            return null;
          });
    } catch (RuntimeException e) {
      log.warn(
          "MySQL 표 삭제 뒤 슬롯 권한 회수 실패(다음 생성·전체 동기화가 회수한다): tenant={} table={}", tenantId, table, e);
    }
  }

  /**
   * {@link #revokeAllSlotsAfterCommit(long, String)} 와 같은 회수를 <b>이미 열린 OWNER 연결</b>에서 한다 — 삭제 DDL 을
   * 낸 연결을 그대로 써서 추가 직결 접속을 열지 않는다. 마찬가지로 예외를 던지지 않는다(실패는 로그만 — 문장 실패는 {@code execute} 가 이미 삼킨다).
   *
   * @param conn 삭제 DDL 을 낸 OWNER 연결(닫지 않는다)
   * @param schema 그 테넌트의 스키마 이름
   */
  public void revokeAllSlotsAfterCommit(
      Connection conn, long tenantId, String schema, String table) {
    try {
      revokeAllSlots(conn, tenantId, schema, table);
    } catch (RuntimeException e) {
      log.warn(
          "MySQL 표 삭제 뒤 슬롯 권한 회수 실패(다음 생성·전체 동기화가 회수한다): tenant={} table={}", tenantId, table, e);
    }
  }

  /** 모든 슬롯 계정의 그 표 SELECT 권한을 멱등 REVOKE 한다 — 문장 실패는 {@code execute} 가 삼키고 다음 슬롯으로 넘어간다. */
  private static void revokeAllSlots(Connection conn, long tenantId, String schema, String table) {
    for (int k = 1; k <= TenantPipelineRole.PYTHON_READ_SLOTS; k++) {
      execute(conn, MysqlSlotGrants.revokeSelect(schema, table, slotAccount(tenantId, k)));
    }
  }

  /**
   * PYTHON 실행 직전 준비(JIT) — 실행 슬롯 계정 하나의 SELECT 권한만 계산값에 맞추고 슬롯 번호를 돌려준다. 어떤 실패든 {@link
   * PythonReadAccessException}(fail-closed).
   *
   * @return 실행에 쓸 슬롯 번호(1~10)
   */
  @Override
  public int prepareForRun(Clearance runAs, int readRank) {
    return PythonReadRunGate.prepare(
        runAs,
        readRank,
        () -> lockedSync(null, readRank),
        slot -> slotAccount(runAs.tenantId(), slot));
  }

  /**
   * 트랜잭션(=테넌트 GUC) 안에서, 호출자가 그 트랜잭션에 테넌트 동기화 잠금을 <b>잡은 뒤</b> 호출된다. 잠금을 어떻게 잡을지는 호출자 몫이라 이 메서드는 언제나
   * 끝까지 동기화한다.
   *
   * @param onlyTable null 이면 테넌트 전체, 아니면 그 표만(소문자 메타데이터 이름)
   * @param runRank null 이면 슬롯 계정 전부, 아니면 그 자격 rank 의 실행 슬롯 계정 하나만(실행 준비)
   */
  private PythonReadGrantSync.SyncResult syncInTx(String onlyTable, Integer runRank) {
    long tenantId = TenantContext.require("MySQL PYTHON 읽기 권한 동기화");
    return applyInTx(tenantId, onlyTable, runRank, false, null);
  }

  /**
   * 잠금을 잡은 뒤의 본체 — 동기화({@link #syncInTx})와 커밋 직전 좁히기({@link #narrowDatasetInCurrentTx})가 함께 쓴다.
   *
   * @param revokeOnly true 면 회수만 하고 GRANT 는 걸지 않는다(넓히기는 커밋 뒤 실행기 몫)
   * @param deadline 커밋 직전 좁히기의 시간 예산 — null 이면 상한 없음
   */
  private PythonReadGrantSync.SyncResult applyInTx(
      long tenantId,
      String onlyTable,
      Integer runRank,
      boolean revokeOnly,
      PreCommitDeadline deadline) {
    List<LevelPolicy> levelsAsc = levelRepository.findAll();
    List<String> slotAccounts = new ArrayList<>();
    for (int k = 1; k <= TenantPipelineRole.PYTHON_READ_SLOTS; k++) {
      slotAccounts.add(slotAccount(tenantId, k));
    }
    // 저장소가 READY 이고 계정 행이 실제로 있는 슬롯만 다룬다 — 없는 슬롯은 PG 의 「없는 슬롯 롤」과 같이 취급.
    Set<Integer> availableSlots = new TreeSet<>();
    Optional<TenantDataStoreRow> row = storeRepository.find(tenantId);
    if (row.isPresent() && row.get().status() == TenantDataStoreStatus.READY) {
      Set<String> stored = new TreeSet<>();
      for (StoredAccount a : storeRepository.findAccounts(tenantId)) {
        stored.add(a.username());
      }
      for (int k = 1; k <= TenantPipelineRole.PYTHON_READ_SLOTS; k++) {
        if (stored.contains(slotAccounts.get(k - 1))) {
          availableSlots.add(k);
        }
      }
    }

    // 다룰 슬롯: 실행 준비면 실행 슬롯 하나(범위 밖이면 없음 — prepareForRun 이 거부), 아니면 전부.
    int runSlot = 0;
    Set<Integer> targetSlots = new TreeSet<>();
    if (runRank == null) {
      targetSlots.addAll(availableSlots);
    } else {
      runSlot = PythonReadSlots.slotFor(levelsAsc, runRank);
      if (availableSlots.contains(runSlot)) {
        targetSlots.add(runSlot);
      }
    }
    if (targetSlots.isEmpty()) {
      if (runRank == null) {
        log.warn("MySQL PYTHON 읽기 슬롯 계정이 없다 — 동기화 생략(tenant={})", tenantId);
      }
      return new PythonReadGrantSync.SyncResult(levelsAsc, availableSlots, 0, Map.of(), runSlot);
    }
    Set<String> targetAccounts = new TreeSet<>();
    for (int k : targetSlots) {
      targetAccounts.add(slotAccounts.get(k - 1));
    }

    Map<String, Set<String>> desired =
        desiredGrants(onlyTable, levelsAsc, slotAccounts, targetAccounts);

    ExternalStoreConnections.SqlWork<Applied> work =
        rawConn -> {
          // 커밋 직전이면 문장마다 예산 확인·queryTimeout.
          Connection conn = deadline == null ? rawConn : deadline.bind(rawConn);
          String schema = connections.schemaOf(tenantId);
          return apply(conn, tenantId, schema, onlyTable, desired, targetAccounts, revokeOnly);
        };
    Applied applied;
    if (deadline == null) {
      applied = connections.withDdl(tenantId, work);
    } else {
      // 접속도 예산 안에서만 — 접속 상한과 남은 예산 중 짧은 쪽.
      deadline.check("접속");
      applied = connections.withDdl(tenantId, deadline.connectTimeout(), work);
    }
    if (!applied.revokeFailed().isEmpty()) {
      // 회수 실패는 과권한이 남았을 수 있다는 뜻 — 운영자가 봐야 하므로 warn.
      log.warn(
          "MySQL PYTHON 읽기 권한 회수 실패: tenant={} 손댄 표 {}개, 회수 실패 {}개 {}",
          tenantId,
          applied.touchedTables(),
          applied.revokeFailed().size(),
          applied.revokeFailed());
    } else if (applied.touchedTables() > 0) {
      log.info("MySQL PYTHON 읽기 권한 동기화: tenant={} 손댄 표 {}개", tenantId, applied.touchedTables());
    }
    return new PythonReadGrantSync.SyncResult(
        levelsAsc, availableSlots, applied.touchedTables(), applied.revokeFailed(), runSlot);
  }

  /**
   * 한 번의 적용 결과. 멱등 문장이라 실제 변경 수를 알 수 없어, {@code touchedTables} 는 문장을 하나라도 성공시킨 표 수다.
   *
   * @param revokeFailed 회수 문장이 실패한 표 → 과권한이 남았을 수 있는 슬롯 계정들
   */
  private record Applied(int touchedTables, Map<String, Set<String>> revokeFailed) {}

  /**
   * 계산값에 맞춰 문장을 낸다. 다룰 표는 전체 동기화면 「데이터셋 행이 있는 표 ∪ 스키마에 실제로 있는 표」, 표 하나 동기화면 그 표 하나다. 각 표·대상 계정마다
   * 계산값에 들었고 표가 실제로 있으면 {@code GRANT}(회수 전용이면 생략), 아니면 {@code REVOKE IF EXISTS} 를 낸다. 그래서 표가 없어진
   * 이름의 고아 권한, 데이터셋 행이 없는 표의 권한이 「없음」으로 회수된다. 한 표의 회수가 실패하면 그 표의 GRANT 는 건너뛴다(넓히지 않는다 —
   * fail-closed).
   */
  private static Applied apply(
      Connection conn,
      long tenantId,
      String schema,
      String onlyTable,
      Map<String, Set<String>> desired,
      Set<String> targetAccounts,
      boolean revokeOnly)
      throws SQLException {
    Set<String> existing = MysqlSlotGrants.tableNames(conn, schema, onlyTable);
    Set<String> names = new TreeSet<>(existing);
    names.addAll(desired.keySet());
    if (onlyTable != null) {
      names.add(onlyTable);
    }
    Map<String, Set<String>> failed = new TreeMap<>();
    int touched = 0;
    for (String table : names) {
      // 표가 없으면 계산값이 있어도 「없음」 — GRANT 는 표가 있어야 낼 수 있고, 고아 권한은 회수해야 한다.
      Set<String> want =
          existing.contains(table) ? desired.getOrDefault(table, Set.of()) : Set.of();
      boolean any = false;
      for (String account : targetAccounts) {
        if (want.contains(account)) {
          continue;
        }
        if (execute(conn, MysqlSlotGrants.revokeSelect(schema, table, account))) {
          any = true;
        } else {
          failed.computeIfAbsent(table, x -> new TreeSet<>()).add(account);
        }
      }
      if (!revokeOnly && !failed.containsKey(table)) {
        for (String account : targetAccounts) {
          if (!want.contains(account)) {
            continue;
          }
          if (execute(conn, MysqlSlotGrants.grantSelect(schema, table, account))) {
            any = true;
          } else {
            // 과소권한(안전) — 읽으면 거부된다. 다음 동기화가 재시도한다.
            log.warn(
                "MySQL PYTHON 읽기 GRANT 실패(과소권한, 다음 동기화에서 재시도): tenant={} table={}",
                tenantId,
                table);
          }
        }
      }
      if (any) {
        touched++;
      }
    }
    return new Applied(touched, failed);
  }

  /**
   * 계산값 {물리 표(소문자) → SELECT 를 받아야 할 대상 슬롯 계정 집합}을 PG 메타의 데이터셋 행으로 만든다. 대상 계정 밖의 슬롯은 넣지 않는다(실행 준비는
   * 실행 슬롯 하나만 다룬다). 허용 목록 등급·10 초과 위치는 {@link PythonReadSlots#grantSlotsFor} 가 비운다.
   *
   * @param onlyTable null 이면 전체 데이터셋, 아니면 그 표의 데이터셋 행만
   */
  private Map<String, Set<String>> desiredGrants(
      String onlyTable,
      List<LevelPolicy> levelsAsc,
      List<String> slotAccounts,
      Set<String> targetAccounts) {
    Map<String, Set<String>> desired = new HashMap<>();
    for (var r : datasetRepository.findTableLevels(onlyTable)) {
      Set<String> accounts = new TreeSet<>();
      for (int k : PythonReadSlots.grantSlotsFor(levelsAsc, r.securityLevelId())) {
        String account = slotAccounts.get(k - 1);
        if (targetAccounts.contains(account)) {
          accounts.add(account);
        }
      }
      desired.put(r.tableName().toLowerCase(Locale.ROOT), accounts);
    }
    return desired;
  }

  /** 한 문장을 실행한다. 실패는 false(다른 표 처리를 막지 않는다 — 한 표의 오류가 테넌트 전체 동기화를 중단시키면 안 된다). */
  private static boolean execute(Connection conn, String sql) {
    try (Statement st = conn.createStatement()) {
      st.execute(sql);
      return true;
    } catch (SQLException e) {
      log.warn("MySQL PYTHON 읽기 권한 문장 실패: code={} {}", e.getErrorCode(), e.getMessage());
      return false;
    }
  }
}
