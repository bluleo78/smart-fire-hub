package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.TenantDataStoreRow;
import com.smartfirehub.dataset.storage.TenantDataStoreStatus;
import com.smartfirehub.global.exception.CodedApiException;
import jakarta.annotation.PreDestroy;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;
import javax.sql.DataSource;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.UncategorizedSQLException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 테넌트별 외부 DB(Tibero 등) 소유 계정 커넥션 풀과, 그 커넥션을 Spring 트랜잭션에 묶는 컴포넌트(WD-74).
 *
 * <p><b>왜 묶는가.</b> {@code replaceDatasetData} 는 truncate 후 insert 를 한 {@code @Transactional} 로
 * 실행하고, {@code addRow} 는 insert 뒤 같은 트랜잭션에서 읽는다. 외부 DB 커넥션이 호출마다 따로 열리면 중간 실패 시 기존 행이 사라지고, 방금 쓴 행을
 * 읽지 못한다. 그래서 {@link #withDml} 은 트랜잭션 안에서 테넌트당 커넥션 하나를 공유하고, PostgreSQL 커밋 직전({@code
 * beforeCommit})에 커밋한다.
 *
 * <p><b>DDL 은 왜 따로.</b> Oracle 계열 DDL 은 암묵적으로 커밋되므로 묶인 커넥션에서 실행하면 진행 중인 DML 이 조용히 확정된다. {@link
 * #withDdl} 은 항상 새 자동 커밋 커넥션을 쓴다 — 그것도 <b>풀이 아닌 단발 직결 커넥션</b>이다. 풀(최대 4)에서 꺼내면, 묶인 DML 커넥션이 대여 중인
 * 트랜잭션 안의 DDL(예: 행 쓰기 뒤 컬럼 추가)과 동시 요청이 겹칠 때 풀이 바닥나 서로를 기다리다 시간 초과로 실패한다. DDL 은 드물어 호출마다 접속해도 된다. 직결
 * 커넥션도 풀 커넥션과 같은 세션 설정({@link ExternalBackendDialect#sessionInitSql}, Tibero 는 NLS)으로 시작한다.
 *
 * <p><b>풀 관리.</b> {@link com.smartfirehub.global.config.TenantPipelineDataSourceRegistry} 와 같은
 * 규칙이다: LRU, 대여(inUse) 중인 풀은 축출하지 않고(상한을 잠시 넘기고 경고), 종료 시 모두 닫는다. 묶인 커넥션도 {@code afterCompletion}
 * 까지 대여로 센다. 풀은 READY 저장소에 대해서만 만들어지고 READY 는 PENDING 으로 돌아가지 않으므로(R3), 이미 있는 풀에서 꺼낼 때는 상태를 다시 읽지
 * 않는다.
 *
 * <p><b>잠금 범위.</b> 풀 맵·대여 카운트는 이 객체의 모니터로 보호한다. 풀이 없을 때의 PostgreSQL 읽기(저장소 행·계정)와 비밀번호 복호화는 잠금 밖에서
 * 하고, 잠금 안에서는 다시 확인(그새 다른 스레드가 만들었을 수 있다) → 풀 객체 생성(접속하지 않음) → 등록 → 축출 대상 선정만 한다. 축출된 풀은 잠금을 나온 뒤
 * 닫는다 — 풀 닫기는 커넥션 종료를 기다릴 수 있어, 잠금 안에서 닫으면 다른 테넌트의 요청까지 멈춘다.
 *
 * <p><b>풀을 건드리지 않는 경로.</b> {@link #withDdl}·{@link #schemaOfTransient} 는 풀을 만들지도, LRU 순서를 바꾸지도 않는다.
 * 풀이 있으면 그 풀을 만들 때 읽어 둔 접속 정보를 쓰고, 없으면 저장소 행을 직접 읽는다 — 고아 staging 스윕 같은 배경 작업이 풀을 늘리거나 요청 중인 테넌트의
 * 풀을 밀어내지 않게 하기 위해서다. 캐시한 접속 정보를 먼저 쓰는 이유는 하나 더 있다: 롤백 보상·커밋 뒤 삭제는 PostgreSQL 트랜잭션이 끝난 뒤의 동기화 콜백에서
 * {@code withDdl} 을 부르므로, 그 시점에 PG 읽기에 기대지 않는 편이 안전하다.
 */
@Slf4j
@Component
public class ExternalStoreConnections {

  /** 커넥션을 받아 JDBC 작업을 수행한다. {@link SQLException} 은 호출부에서 Spring 예외로 감싸진다. */
  @FunctionalInterface
  public interface SqlWork<T> {
    T apply(Connection c) throws SQLException;
  }

  /** 트랜잭션 리소스 키 — 테넌트별로 하나의 묶인 커넥션을 구분한다. 이 컴포넌트 밖에서는 만들 수 없다. */
  private record BoundKey(long tenantId) {}

  /**
   * 묶인 커넥션과 커밋·정리 여부. 커밋되지 않은 채 끝나면 afterCompletion 이 롤백한다. {@code completed} 는 {@link
   * #rollbackBound} 가 먼저 정리했음을 뜻한다 — 그 뒤의 afterCompletion 은 아무것도 하지 않는다(이중 반납 방지).
   */
  static final class BoundConnection {
    final Connection connection;

    /** 오류 번역에 쓸 이 커넥션 백엔드의 방언 — 커밋 시점 실패도 같은 번역기로 바꾼다. */
    final ExternalBackendDialect dialect;

    /**
     * 묶은 시각(JVM 시계). 이 트랜잭션의 모든 쓰기는 이 뒤에 시작하므로 그 행의 {@code _updated_at}(문장 시작 시각)은 이 시각 이후다 — 열린 묶인
     * 트랜잭션 목록({@link #oldestOpenBoundStart})이 쓴다.
     */
    final Instant openedAt = Instant.now();

    boolean committed;
    boolean completed;

    BoundConnection(Connection connection, ExternalBackendDialect dialect) {
      this.connection = connection;
      this.dialect = dialect;
    }
  }

  /**
   * 테넌트 풀과, 그 풀을 만들 때 읽은 소유 계정 접속 정보(스키마 포함). 접속 정보는 DDL 직결 커넥션({@link #withDdl})이 PG 를 다시 읽지 않고 쓴다
   * — 풀은 READY 저장소에 대해서만 만들어지고 READY 는 되돌아가지 않으므로(R3) 풀이 살아 있는 동안 유효하다. 비밀번호는 Hikari 풀도 이미 메모리에 들고
   * 있으므로 노출 범위가 늘지 않으며, {@link OwnerCredentials#toString} 이 비밀번호를 빼므로 로그로 새지 않는다.
   */
  private record TenantPool(
      DataSource dataSource, OwnerCredentials owner, AtomicReference<DataSource> readOnlyPool) {
    TenantPool(DataSource dataSource, OwnerCredentials owner) {
      this(dataSource, owner, new AtomicReference<>());
    }

    /**
     * 풀을 닫을 때 함께 닫을 DataSource 들(소유 계정 풀 + 열려 있으면 RO 풀, WD-1513). RO 풀은 {@link #withReadOnlyQuery}
     * 가 처음 열 때 이 테넌트 풀에 매달리므로, 축출·종료가 둘을 같이 정리해 RO 풀이 새지 않는다.
     */
    List<DataSource> allDataSources() {
      DataSource ro = readOnlyPool.get();
      return ro == null ? List.of(dataSource) : List.of(dataSource, ro);
    }

    String schema() {
      return owner.schema();
    }

    /** 이 테넌트 저장소 백엔드의 방언. */
    ExternalBackendDialect dialect() {
      return ExternalBackendDialects.of(owner.target().backend());
    }
  }

  /** 저장소 행에서 읽은 소유 계정 접속 정보. 복호화한 비밀번호를 담으므로 {@code toString} 에서 뺀다(로그·예외 메시지로 새지 않게). */
  private record OwnerCredentials(
      ExternalDbTarget target, String username, String password, String schema) {
    @Override
    public String toString() {
      return "OwnerCredentials[target=" + target + ", username=" + username + "]";
    }
  }

  private final TenantDataStoreRepository repository;
  private final EncryptionService encryption;
  private final ExternalStorePoolFactory factory;
  private final int maxPools;

  /** accessOrder=true 로 LRU 순서를 유지한다. 모든 접근은 이 객체의 모니터(synchronized) 안에서만 한다. */
  private final Map<Long, TenantPool> pools = new LinkedHashMap<>(16, 0.75f, true);

  /** 테넌트 id → 대여 중인 커넥션 수. 0 이면 항목을 지운다. RO 질의도 같은 대여로 센다 — 질의 도중 풀이 축출되지 않게. */
  private final Map<Long, Integer> inUse = new HashMap<>();

  /**
   * 테넌트 id → 지금 열려 있는(묶인 뒤 아직 끝나지 않은) 묶인 커넥션들(WD-1513 Task 8 수정 1). 묶을 때 넣고 {@code
   * afterCompletion}·{@link #rollbackBound} 에서 뺀다. MySQL 행 검색 책갈피가 「아직 커밋되지 않은 쓰기의 가장 이른 시작」 아래로
   * 후보를 잡는 데 쓴다({@link #oldestOpenBoundStart}). 백엔드와 무관하게 기록하지만 읽는 쪽은 MySQL 행 검색뿐이다(Tibero 는 열린
   * 트랜잭션을 서버에서 직접 읽는다).
   */
  private final Map<Long, Set<BoundConnection>> openBound = new ConcurrentHashMap<>();

  /** RO 계정에 읽기 권한({@code GRANT})을 이미 보충한 테넌트 — 프로세스당 테넌트별 1회만 소유 계정으로 부여한다. */
  private final Set<Long> readOnlyGranted = ConcurrentHashMap.newKeySet();

  /**
   * RO 읽기 권한 부여가 실패한 뒤 다시 시도하지 않는 기간(밀리초, WD-1513 리뷰 후속). 외부 프로비저닝처럼 소유 계정이 {@code GRANT} 를 못 하는
   * 테넌트는 성공으로 기록할 수 없어, 쿨다운이 없으면 질의마다 RO 계정 PG 조회 + 소유 계정 DDL 연결(최대 10초) + 실패하는 {@code GRANT} 를
   * 되풀이한다.
   */
  static final long GRANT_RETRY_COOLDOWN_MILLIS = Duration.ofMinutes(5).toMillis();

  /** 테넌트 id → 마지막 RO 권한 부여 실패 시각(밀리초, {@link #clock} 기준). 부여가 성공하거나 {@link #closeAll} 이면 지운다. */
  private final Map<Long, Long> readOnlyGrantFailedAt = new ConcurrentHashMap<>();

  /** 쿨다운 판정용 시계(밀리초). 테스트가 시간을 앞당길 수 있게 package-private 로 둔다. */
  LongSupplier clock = System::currentTimeMillis;

  public ExternalStoreConnections(
      TenantDataStoreRepository repository,
      EncryptionService encryption,
      ExternalStorePoolFactory factory,
      @Value("${app.data-store.tibero.max-pools:8}") int maxPools) {
    this.repository = repository;
    this.encryption = encryption;
    this.factory = factory;
    this.maxPools = maxPools;
  }

  /** 테넌트 저장소의 스키마 이름({@code schema_name}). 풀이 없으면 READY 확인과 함께 만든다. */
  public String schemaOf(long tenantId) {
    return pool(tenantId, false).schema();
  }

  /**
   * 풀을 만들거나 LRU 순서를 바꾸지 않고 스키마 이름을 돌려준다. 풀이 있으면 그 캐시 값을, 없으면 저장소 행을 직접 읽는다(READY 확인 포함). 배경 작업용.
   */
  public String schemaOfTransient(long tenantId) {
    TenantPool existing;
    synchronized (this) {
      existing = peek(tenantId);
    }
    return existing != null ? existing.schema() : requireReadyRow(tenantId).schemaName();
  }

  /**
   * DML·조회용. 트랜잭션이 활성이면 테넌트별 묶인 커넥션(autoCommit=false)을 쓰고, 아니면 자동 커밋 커넥션을 호출마다 열고 닫는다.
   *
   * <p>실제 트랜잭션과 동기화가 모두 활성일 때만 묶는다 — 동기화만 켜진 읽기 전용·비트랜잭션 구간에서는 afterCompletion 이 오지 않을 수 있어 묶으면
   * 누수된다.
   *
   * <p><b>완료 단계에서 부를 때.</b> {@code afterCompletion} 에서는 Spring 이 동기화를 이미 비웠으므로 자동 커밋 경로로 간다. 묶인
   * 커넥션이 {@code beforeCommit} 에서 이미 커밋된 뒤({@code afterCommit}, 커밋 경로의 {@code beforeCompletion} 등)에
   * 부르면 그 커넥션을 다시 쓰지 않고 호출마다 자동 커밋 커넥션을 쓴다 — 다시 쓰면 작업이 아무도 커밋하지 않는 새 Tibero 트랜잭션에 들어가 정리 시점의 드라이버
   * 동작에 따라 커밋되거나 사라진다.
   *
   * <p><b>주의(감지하지 못하는 경우).</b> 이 트랜잭션에서 이 테넌트의 커넥션을 아직 한 번도 묶지 않은 채 {@code afterCommit} (예:
   * {@code @TransactionalEventListener} 기본 단계)에서 <b>처음</b> 부르면, Spring API 로는 완료 단계임을 알 수 없어 새로
   * 묶는다. 그 커넥션의 {@code beforeCommit} 은 이미 지나갔으므로 afterCompletion 이 롤백한다 — 읽기는 문제없지만 <b>쓰기는
   * 사라진다</b>. 커밋 뒤 쓰기가 필요하면 {@code REQUIRES_NEW} 트랜잭션 안에서 부르거나 트랜잭션 밖(비동기 등)에서 부른다.
   */
  public <T> T withDml(long tenantId, SqlWork<T> work) {
    if (TransactionSynchronizationManager.isSynchronizationActive()
        && TransactionSynchronizationManager.isActualTransactionActive()) {
      return runBound(tenantId, work);
    }
    return runAutoCommit(tenantId, work);
  }

  /**
   * 트랜잭션에 묶지 않는 읽기용(WD-1511 최종 리뷰 C1). 트랜잭션이 활성이어도 묶인 커넥션을 쓰지 않고, 풀에서 자동 커밋 커넥션을 호출마다 빌려 쓰고 닫는다.
   *
   * <p><b>왜 필요한가.</b> MySQL 은 열린 트랜잭션 안의 {@code SELECT} 도 테이블 메타데이터 잠금을 트랜잭션 끝까지 쥔다. 같은 요청이 행 수를 센
   * 뒤 별도 DDL 커넥션({@link #withDdl})으로 {@code ALTER TABLE} 을 실행하면, DDL 은 그 잠금을 기다리고 트랜잭션은 DDL 이 끝나야
   * 끝나므로 멈춘다. 자동 커밋 읽기는 문장이 끝나면 잠금을 놓는다. 대가로 같은 트랜잭션에서 묶인 커넥션에 쓴(아직 커밋되지 않은) 행은 보이지 않는다 — 쓰기 없이 읽기만
   * 하는 경로에서만 쓴다. Tibero 는 이 메서드를 쓰지 않으므로 동작이 바뀌지 않는다.
   */
  public <T> T withUnboundRead(long tenantId, SqlWork<T> work) {
    return runAutoCommit(tenantId, work);
  }

  /**
   * 같은 트랜잭션의 앞선 쓰기를 봐야 하는 읽기용(WD-1512 최종 리뷰 I1). 이 트랜잭션이 이미 이 테넌트의 커넥션을 묶어 두었으면(= 앞서 {@link
   * #withDml} 로 썼으면) 그 <b>묶인 커넥션</b>으로 읽고, 묶인 것이 없거나 이미 커밋·정리됐으면 {@link #withUnboundRead} 와 똑같이 자동
   * 커밋 커넥션을 쓴다. 이 메서드는 커넥션을 새로 묶지 않는다.
   *
   * <p><b>왜 필요한가.</b> 별도 자동 커밋 커넥션은 InnoDB 일관 읽기라 같은 트랜잭션이 아직 커밋하지 않은 쓰기를 보지 못한다. 예컨대 교체 가져오기가
   * {@code promoteStagingToReplace}(묶인 커넥션) 뒤 같은 트랜잭션에서 행 수를 세면 교체 전 행 수가 나와 반영·중복 행 수가 틀어진다. 묶인
   * 커넥션으로 읽으면 자기 쓰기가 보인다.
   *
   * <p><b>메타데이터 잠금은 새로 늘지 않는다.</b> 묶인 커넥션이 있다는 것은 이 트랜잭션이 이미 쓰기로 그 커넥션에서 테이블 잠금을 쥐고 있다는 뜻이다. 묶인 것이
   * 없을 때는 자동 커밋 읽기로 돌아가므로 쓰기 없이 읽은 뒤 별도 DDL 이 이어지는 경로({@link #withUnboundRead} 의 함정)는 그대로 안전하다. 단
   * 묶인 커넥션이 <b>다른 테이블</b>에 쓴 뒤 이 메서드로 읽은 테이블에 같은 트랜잭션의 별도 DDL 이 이어지면 그 읽기가 쥔 잠금에 DDL 이 멈출 수 있다 — 쓰기
   * 뒤 읽기 뒤 DDL 순서는 만들지 않는다.
   *
   * <p><b>함정(만들지 말 것).</b> 같은 트랜잭션에서 {@code withDml} 쓰기 → 이 메서드로 읽기({@code countRows}·{@code
   * queryData}) → 읽은 테이블에 대한 {@code withDdl}({@code ALTER}) 순서는 DDL 이 읽기가 쥔 메타데이터 잠금에 막혀 {@code
   * lock_wait_timeout}(30초) 뒤 409 {@code DATA_STORE_TABLE_BUSY} 가 된다. 현재 이런 호출자는 없다(WD-1512 최종 리뷰
   * 확인) — 새 호출자는 읽기 뒤에 같은 테이블 DDL 이 이어지지 않게 하거나 {@link #withUnboundRead} 를 써야 한다.
   */
  public <T> T withReadSeeingOwnWrites(long tenantId, SqlWork<T> work) {
    if (TransactionSynchronizationManager.isSynchronizationActive()
        && TransactionSynchronizationManager.isActualTransactionActive()
        && TransactionSynchronizationManager.getResource(new BoundKey(tenantId))
            instanceof BoundConnection bound
        && !bound.committed
        && !bound.completed) {
      try {
        return work.apply(bound.connection);
      } catch (SQLException e) {
        throw wrap(bound.dialect, e);
      }
    }
    return runAutoCommit(tenantId, work);
  }

  /**
   * 읽기 전용 질의용(WD-1513). 테넌트 <b>RO 계정</b>의 풀 커넥션을 빌려 작업하고, 끝나면 반드시 ROLLBACK 한 뒤 반납한다. 커넥션은 기본
   * database 가 테넌트 database 이고 세션 {@code sql_mode} 등이 방언 고정값({@link
   * ExternalBackendDialect#readOnlySessionInitSql})이며, 자동 커밋을 끄고 읽기 전용 트랜잭션으로 연다 — 쓰기·DDL 은 계정
   * 권한(database 수준 {@code SELECT} 뿐)과 서버 세션 두 겹으로 막힌다. 호출자 트랜잭션에는 묶지 않는다(외부 DB 응답을 기다리며 PostgreSQL
   * 커넥션을 쥐지 않게, {@link #withUnboundRead} 와 같은 이유).
   *
   * <p><b>권한 보충.</b> RO 풀을 처음 쓸 때, 이 프로세스에서 아직 부여하지 않은 테넌트면 소유 계정(OWNER 는 {@code GRANT OPTION}
   * 보유)으로 database 수준 {@code SELECT} 를 멱등 부여한다 — 계획 변경 전에 프로비저닝된 테넌트도 첫 사용에 채워진다. 부여가 실패하면(소유 계정이
   * 권한 부여를 못 하는 외부 프로비저닝 등) 경고만 남기고 이어간다: 권한이 이미 있으면 질의가 되고, 없으면 질의가 권한 오류로 끝나 원인이 드러난다. 실패 시각은
   * 테넌트별로 기록해 {@link #GRANT_RETRY_COOLDOWN_MILLIS} 동안은 다시 시도하지 않는다(질의마다 PG 조회·DDL 연결·실패 {@code
   * GRANT} 를 되풀이하지 않게).
   *
   * @throws IllegalStateException 읽기 전용 질의를 지원하지 않는 백엔드(MySQL 만 지원)이거나 RO 계정이 없는 테넌트
   */
  public <T> T withReadOnlyQuery(long tenantId, SqlWork<T> work) {
    TenantPool tp = lease(tenantId);
    ExternalBackendDialect dialect = tp.dialect();
    try {
      if (dialect.backend() != DataStoreBackend.MYSQL) {
        throw new IllegalStateException(dialect.displayName() + " 는 읽기 전용 질의 연결을 지원하지 않습니다");
      }
      // RO 계정 행(PG 조회)은 풀을 새로 만들거나 권한을 아직 못 부여했을 때만 읽는다 — 풀이 있고 권한도 부여된 뒤에는 질의마다 PG 를 왕복하지 않는다.
      // 풀은 한 번 매달리면 이 테넌트 풀이 닫힐 때까지 비지 않고(대여 중이라 축출되지 않는다), 비어 있으면 ro 를 읽으므로 readOnlyPool 이 null 을
      // 받는 일은 없다.
      // 권한 부여가 최근에 실패한 테넌트는 쿨다운 동안 부여(와 그 앞의 PG 조회)를 건너뛴다 — 풀만 없을 때 읽는다.
      StoredAccount ro = null;
      if (!readOnlyGranted.contains(tenantId) && !grantCoolingDown(tenantId)) {
        ro = loadReadOnlyAccount(tenantId);
        grantReadOnlyOnce(tenantId, tp, dialect, ro.username());
      }
      if (ro == null && tp.readOnlyPool().get() == null) {
        ro = loadReadOnlyAccount(tenantId);
      }
      DataSource ds = readOnlyPool(tenantId, tp, ro);
      try (Connection c = open(ds, dialect)) {
        c.setAutoCommit(false);
        try {
          return work.apply(c);
        } finally {
          rollbackQuietly(tenantId, c);
        }
      } catch (SQLException e) {
        throw wrap(dialect, e);
      }
    } finally {
      release(tenantId);
    }
  }

  /** 읽기 전용 질의가 끝난 커넥션을 롤백한다. 실패하면 커넥션이 이미 끊긴 것이므로 무시하고 반납에 맡긴다(풀이 폐기). */
  private static void rollbackQuietly(long tenantId, Connection c) {
    try {
      c.rollback();
    } catch (SQLException e) {
      log.debug("테넌트 {} 읽기 전용 커넥션 롤백 실패(무시): {}", tenantId, e.getClass().getName());
    }
  }

  /** 이 테넌트의 RO 계정을 읽는다(없으면 {@link IllegalStateException}). 잠금 밖에서 부른다. */
  private StoredAccount loadReadOnlyAccount(long tenantId) {
    return repository.findAccounts(tenantId).stream()
        .filter(a -> a.role() == DataStoreAccountRole.RO)
        .findFirst()
        .orElseThrow(() -> new IllegalStateException("저장소 읽기 전용 계정이 없는 테넌트입니다: " + tenantId));
  }

  /** 이 테넌트의 RO 권한 부여가 쿨다운 안에서 실패한 상태인가. 쿨다운이 지났으면 기록을 지우고 false(다시 시도한다). */
  private boolean grantCoolingDown(long tenantId) {
    Long failedAt = readOnlyGrantFailedAt.get(tenantId);
    if (failedAt == null) {
      return false;
    }
    if (clock.getAsLong() - failedAt < GRANT_RETRY_COOLDOWN_MILLIS) {
      return true;
    }
    readOnlyGrantFailedAt.remove(tenantId, failedAt);
    return false;
  }

  /**
   * RO 계정에 읽기 권한을 소유 계정으로 멱등 부여하고 테넌트별로 기록한다. 부여 문장이 없는 백엔드면 아무것도 하지 않는다. 실패는 경고로 남기고 권한 거부일 때만 실패
   * 시각을 기록한다 (성공 기록은 하지 않아 쿨다운 뒤 다시 시도 — {@link #withReadOnlyQuery}).
   */
  private void grantReadOnlyOnce(
      long tenantId, TenantPool tp, ExternalBackendDialect dialect, String roUsername) {
    if (readOnlyGranted.contains(tenantId)) {
      return;
    }
    Optional<String> grant = dialect.readOnlyGrantSql(tp.schema(), roUsername);
    if (grant.isEmpty()) {
      return;
    }
    try {
      withDdl(
          tenantId,
          c -> {
            try (Statement st = c.createStatement()) {
              st.execute(grant.get());
            }
            return null;
          });
      readOnlyGranted.add(tenantId);
    } catch (DataAccessException e) {
      // 권한 거부(소유 계정이 GRANT 를 못 하는 외부 프로비저닝)만 쿨다운을 건다 — 연결 끊김·시간 초과 같은 일시 오류에
      // 쿨다운을 걸면 RO 권한이 아직 없는 테넌트의 질의가 쿨다운 내내 실패하므로, 일시 오류는 다음 질의가 곧바로 다시 시도한다.
      if (isPermissionDenied(e)) {
        readOnlyGrantFailedAt.put(tenantId, clock.getAsLong());
      }
      log.warn("테넌트 {} RO 읽기 권한 부여 실패 — 이미 부여돼 있으면 계속 동작합니다: {}", tenantId, e.getMessage());
    }
  }

  /**
   * 예외 사슬에 권한 거부 SQLException 이 있는지 본다. SQLSTATE 42xxx(접근 규칙 위반 — MySQL 접근 거부 1044·1142·1227 이
   * 42000 으로 온다)나 28xxx(인증 거부 — 1045)면 권한 거부로 본다. 그 밖(08xxx 연결 오류, 시간 초과 등)은 일시 오류다. 원인 사슬이 돌아도 멈추게
   * 깊이를 10 으로 자른다.
   */
  static boolean isPermissionDenied(Throwable e) {
    Throwable t = e;
    for (int depth = 0; t != null && depth < 10; depth++, t = t.getCause()) {
      if (t instanceof SQLException sql) {
        String state = sql.getSQLState();
        if (state != null && (state.startsWith("42") || state.startsWith("28"))) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * 테넌트 RO 풀을 돌려준다. 없으면 RO 계정 비밀번호를 복호화해 만들어 이 테넌트 풀에 매단다(풀이 이미 있으면 {@code ro} 는 쓰지 않는다 — null 가능).
   * 동시에 둘이 만들었으면 하나만 남기고 나머지는 닫는다. 풀을 만들어도 접속하지 않는다({@link
   * ExternalStorePoolFactory#createReadOnly}) — 접속 database 는 소유 풀과 같은 테넌트 database 다.
   */
  private DataSource readOnlyPool(long tenantId, TenantPool tp, StoredAccount ro) {
    DataSource existing = tp.readOnlyPool().get();
    if (existing != null) {
      return existing;
    }
    String password = encryption.decrypt(ro.encryptedPassword());
    DataSource created =
        factory.createReadOnly(tenantId, tp.owner().target(), ro.username(), password);
    if (tp.readOnlyPool().compareAndSet(null, created)) {
      return created;
    }
    closePool(created);
    return tp.readOnlyPool().get();
  }

  /**
   * DDL 용. 트랜잭션 묶음과 무관하게 항상 <b>풀 밖의 단발 직결</b> 자동 커밋 커넥션을 열어 쓰고 닫는다(DDL 이 DML 을 암묵 커밋하지 않도록, 그리고 묶인
   * DML 커넥션과 풀을 다투지 않도록 — 클래스 Javadoc). 접속은 {@link ExternalStorePoolFactory#openDirect}(10초 접속 제한)를
   * 거치고, 열자마자 세션 NLS 설정을 적용한다.
   *
   * <p>풀 목록은 건드리지 않는다: 풀이 있으면 LRU 순서를 바꾸지 않고 그 풀의 접속 정보만 빌리고, 없으면 저장소 행을 읽되 풀을 만들지 않는다. 그래서 배경
   * 스윕(고아 staging 삭제)도 이 메서드를 그대로 쓴다(예전 {@code withDdlTransient} 와 합쳤다).
   */
  public <T> T withDdl(long tenantId, SqlWork<T> work) {
    return withDdl(tenantId, null, work);
  }

  /**
   * {@link #withDdl(long, SqlWork)} 와 같되 직결 접속의 대기 상한을 부르는 쪽이 정한다(WD-664 6). Tibero 커밋 직전 좁히기는 사용자
   * 트랜잭션의 플랫폼 커넥션을 쥔 채 접속하므로 기본 10초보다 짧게 포기해야 한다 — 넘기면 {@link DataAccessResourceFailureException}.
   *
   * @param connectTimeout 접속 대기 상한(null 이면 기본 상한 10초, 그보다 긴 값은 10초로 줄인다)
   */
  public <T> T withDdl(long tenantId, Duration connectTimeout, SqlWork<T> work) {
    OwnerCredentials owner;
    synchronized (this) {
      TenantPool existing = peek(tenantId);
      owner = existing != null ? existing.owner() : null;
    }
    if (owner == null) {
      // PG 읽기·복호화는 잠금 밖에서 한다(풀 생성 경로와 같은 규칙).
      owner = loadOwner(tenantId);
    }
    ExternalBackendDialect dialect = ExternalBackendDialects.of(owner.target().backend());
    Connection c = openDirect(owner, dialect, connectTimeout);
    try (c) {
      c.setAutoCommit(true);
      return work.apply(c);
    } catch (SQLException e) {
      throw wrap(dialect, e);
    }
  }

  /**
   * 소유 계정으로 풀 밖의 단발 커넥션을 열고 세션 설정(Tibero 는 NLS)을 적용한다. 설정이 실패하면 커넥션을 닫고 예외를 던진다(설정 안 된 세션으로 DDL 을
   * 돌리지 않도록).
   */
  private Connection openDirect(
      OwnerCredentials owner, ExternalBackendDialect dialect, Duration connectTimeout) {
    Connection c;
    try {
      c =
          connectTimeout == null
              ? factory.openDirect(owner.target(), owner.username(), owner.password())
              : factory.openDirect(
                  owner.target(), owner.username(), owner.password(), connectTimeout);
    } catch (ExternalDbConnectionException e) {
      // 메시지는 비밀번호를 가린 한국어 사유다.
      throw new DataAccessResourceFailureException(e.getMessage());
    }
    try {
      // 접속 상한을 받은 경우(커밋 직전 좁히기 — WD-664 6) 로그인 뒤 세션 설정 문장도 같은 상한으로 묶는다.
      // 로그인은 됐지만 서버가 멈춘 경우 이 문장이 상한 없이 커밋 스레드를 붙잡지 않게 한다.
      int timeoutSeconds = connectTimeout == null ? 0 : initTimeoutSeconds(connectTimeout);
      initSession(c, dialect, timeoutSeconds);
      // 풀 커넥션과 같은 격리 수준으로 맞춘다(방언이 요구할 때만 — MySQL 은 REPEATABLE READ 고정, Tibero 는 그대로).
      // setTransactionIsolation 은 queryTimeout 을 걸 수 없어, 접속 상한을 받은 경로에서 서버가 멈추면 커밋 스레드를 상한
      // 없이 붙잡는다. 그래서 세션 설정 문장과 같은 상한을 건 SET 문장으로 고정한다.
      if (dialect.requiresRepeatableRead()) {
        pinRepeatableRead(c, timeoutSeconds);
      }
      return c;
    } catch (SQLException e) {
      JdbcClose.closeQuietly(c);
      throw wrap(dialect, e);
    }
  }

  /**
   * 단발 커넥션의 세션 격리를 REPEATABLE READ 로 고정한다(MySQL — 빈 출력에 겹친 REPLACE 가 교착으로 한쪽을 되돌리는 전제). 문장에는
   * queryTimeout(초)을 걸며, 0 이면 상한 없이 실행한다.
   */
  static void pinRepeatableRead(Connection c, int queryTimeoutSeconds) throws SQLException {
    try (Statement st = c.createStatement()) {
      if (queryTimeoutSeconds > 0) {
        st.setQueryTimeout(queryTimeoutSeconds);
      }
      st.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    }
  }

  /** 접속 상한을 세션 설정 문장의 queryTimeout(초)으로 바꾼다. JDBC 에서 0 은 무제한이므로 최소 1초로 올린다. */
  static int initTimeoutSeconds(Duration connectTimeout) {
    long millis = Math.max(1L, connectTimeout.toMillis());
    return (int) Math.max(1L, (millis + 999L) / 1000L);
  }

  /**
   * 백엔드 방언의 세션 초기화 문장({@link ExternalBackendDialect#sessionInitSql}, Tibero 는 NLS)을 실행한다. 풀 커넥션은
   * Hikari {@code connectionInitSql} 로 같은 문장을 실행하므로({@link ExternalStorePoolFactory#create}) 두 경로의
   * 세션이 같아진다. 문장에는 queryTimeout(초)을 걸며, 0 이면 상한 없이 실행한다.
   */
  static void initSession(Connection c, ExternalBackendDialect dialect, int queryTimeoutSeconds)
      throws SQLException {
    try (Statement st = c.createStatement()) {
      if (queryTimeoutSeconds > 0) {
        st.setQueryTimeout(queryTimeoutSeconds);
      }
      st.execute(dialect.sessionInitSql());
    }
  }

  /**
   * 이 JVM 에서 이 테넌트의 묶인(호출자 트랜잭션에 묶여 아직 끝나지 않은) 외부 저장소 트랜잭션 중 가장 일찍 묶인 시각(JVM 시계). 없으면 빈 값.
   *
   * <p>왜 필요한가(WD-1513 Task 8 수정 1): 묶인 쓰기는 PostgreSQL 커밋 직전에야 커밋되고 시간 상한이 없다(예: 큰 교체 가져오기의 {@code
   * promoteStagingToReplace}). 그 사이 행 검색 동기화가 책갈피를 「지금 − 여유」로 잡으면, 일찍 쓰였지만 나중에 커밋되는 행의 {@code
   * _updated_at} 이 책갈피보다 이르게 되어 영영 빠진다. 책갈피 후보를 이 시각 아래로 잡으면 막힌다. 다른 JVM(다른 api 인스턴스)·외부 쓰기는 보이지
   * 않는다.
   */
  public Optional<Instant> oldestOpenBoundStart(long tenantId) {
    Set<BoundConnection> open = openBound.get(tenantId);
    if (open == null) {
      return Optional.empty();
    }
    return open.stream().map(b -> b.openedAt).min(Instant::compareTo);
  }

  /** 시험용 — 이 묶인 커넥션이 지금 맵에 달린 목록에 보이는지. */
  boolean isTrackedOpen(long tenantId, BoundConnection bound) {
    Set<BoundConnection> open = openBound.get(tenantId);
    return open != null && open.contains(bound);
  }

  /** 열린 묶인 커넥션 목록에 넣는다(묶기에 성공한 직후). */
  //
  // 넣기·빼기는 둘 다 맵의 compute 안(그 테넌트 키의 원자 구간)에서 한다. 넣기를 computeIfAbsent 밖에서 하면, 그 사이 다른 스레드의 빼기가
  // 마지막 항목을 지우고 빈 집합을 맵에서 떼어 낸 뒤라 새 항목이 맵에 없는 집합에 들어가 oldestOpenBoundStart 에서 사라진다 — 열린 쓰기를
  // 못 보고 책갈피가 그 행을 넘어간다. 집합은 newKeySet 으로 두어 oldestOpenBoundStart 가 잠금 없이 읽는다.
  void trackOpen(long tenantId, BoundConnection bound) {
    openBound.compute(
        tenantId,
        (id, set) -> {
          Set<BoundConnection> open = set != null ? set : ConcurrentHashMap.newKeySet();
          open.add(bound);
          return open;
        });
  }

  /** 열린 묶인 커넥션 목록에서 뺀다(커밋·롤백으로 끝났을 때). 테넌트 항목이 비면 같은 원자 구간에서 지운다. */
  void untrackOpen(long tenantId, BoundConnection bound) {
    openBound.computeIfPresent(
        tenantId,
        (id, set) -> {
          set.remove(bound);
          return set.isEmpty() ? null : set;
        });
  }

  /**
   * 이 테넌트의 묶인 커넥션이 있고 아직 커밋되지 않았으면 지금 롤백·종료·반납하고 묶음을 푼다. 멱등이다(없거나 이미 정리됐으면 아무것도 하지 않는다).
   *
   * <p>왜 필요한가: 롤백 보상(테이블·컬럼 DROP)은 {@code afterCompletion} 에서 별도 DDL 커넥션으로 실행되는데, 동기화 콜백은 등록 순서대로
   * 불린다. DDL 보상이 묶인 커넥션보다 먼저 등록됐으면(예: createTable → 행 쓰기 → 롤백) 묶인 커넥션이 아직 그 테이블의 행 잠금을 쥐고 있어 DROP 이
   * ORA-00054 로 실패한다. 보상이 DDL 전에 이 메서드를 불러 잠금을 먼저 푼다. 커밋된 커넥션(beforeCommit 성공 뒤 PG 커밋 실패)은 잠금이 이미
   * 풀렸으므로 건드리지 않고 afterCompletion 에 맡긴다.
   */
  public void rollbackBound(long tenantId) {
    BoundKey key = new BoundKey(tenantId);
    Object resource = TransactionSynchronizationManager.getResource(key);
    if (!(resource instanceof BoundConnection bound) || bound.completed || bound.committed) {
      return;
    }
    bound.completed = true;
    try {
      cleanUpBound(tenantId, bound);
    } finally {
      untrackOpen(tenantId, bound);
      TransactionSynchronizationManager.unbindResourceIfPossible(key);
      release(tenantId);
    }
  }

  /**
   * 묶인 커넥션을 (커밋되지 않았으면) 롤백하고 autoCommit 을 되돌린 뒤 닫는다. 실패는 로그만 남긴다 — 드라이버 메시지에 접속 정보가 섞일 수 있어 예외 클래스
   * 이름만 남긴다({@link JdbcClose} 와 같은 규칙).
   */
  private static void cleanUpBound(long tenantId, BoundConnection bound) {
    if (!bound.committed) {
      try {
        bound.connection.rollback();
      } catch (SQLException e) {
        log.warn("테넌트 {} Tibero 롤백 실패: {}", tenantId, e.getClass().getName());
      }
    }
    try {
      bound.connection.setAutoCommit(true);
    } catch (SQLException e) {
      log.debug("테넌트 {} autoCommit 복원 실패(무시): {}", tenantId, e.getClass().getName());
    }
    JdbcClose.closeQuietly(bound.connection);
  }

  /** 컨텍스트 종료 시 남은 풀을 모두 닫는다. 목록은 잠금 안에서 비우고 닫기는 잠금 밖에서 한다. */
  @PreDestroy
  public void closeAll() {
    List<DataSource> toClose;
    synchronized (this) {
      toClose = new ArrayList<>();
      pools.values().forEach(p -> toClose.addAll(p.allDataSources()));
      pools.clear();
      inUse.clear();
      // 계정이 다시 만들어질 수 있으므로(시험·재프로비저닝) 부여 기록도 비운다.
      readOnlyGranted.clear();
      readOnlyGrantFailedAt.clear();
    }
    toClose.forEach(ExternalStoreConnections::closePool);
  }

  /** 풀에서 자동 커밋 커넥션을 빌려 작업하고, 끝나면 닫고 대여를 반납한다. */
  private <T> T runAutoCommit(long tenantId, SqlWork<T> work) {
    TenantPool tp = lease(tenantId);
    ExternalBackendDialect dialect = tp.dialect();
    try (Connection c = open(tp.dataSource(), dialect)) {
      c.setAutoCommit(true);
      return work.apply(c);
    } catch (SQLException e) {
      throw wrap(dialect, e);
    } finally {
      release(tenantId);
    }
  }

  private <T> T runBound(long tenantId, SqlWork<T> work) {
    BoundKey key = new BoundKey(tenantId);
    BoundConnection bound;
    if (TransactionSynchronizationManager.hasResource(key)) {
      bound = (BoundConnection) TransactionSynchronizationManager.getResource(key);
      if (bound.committed || bound.completed) {
        // 이미 커밋(또는 정리)된 묶인 커넥션 — 트랜잭션 완료 단계에서 불린 것이다(withDml Javadoc). 다시 쓰지 않는다.
        return runAutoCommit(tenantId, work);
      }
    } else {
      bound = bind(tenantId, key);
    }
    try {
      return work.apply(bound.connection);
    } catch (SQLException e) {
      throw wrap(bound.dialect, e);
    }
  }

  /** 풀에서 커넥션을 꺼내 트랜잭션에 묶고 동기화를 등록한다. 대여는 afterCompletion 까지 유지된다. */
  private BoundConnection bind(long tenantId, BoundKey key) {
    TenantPool tp = lease(tenantId);
    ExternalBackendDialect dialect = tp.dialect();
    Connection c = null;
    try {
      c = open(tp.dataSource(), dialect);
      c.setAutoCommit(false);
      BoundConnection bound = new BoundConnection(c, dialect);
      TransactionSynchronizationManager.bindResource(key, bound);
      try {
        TransactionSynchronizationManager.registerSynchronization(
            new BoundSynchronization(tenantId, key, bound));
      } catch (RuntimeException e) {
        TransactionSynchronizationManager.unbindResourceIfPossible(key);
        throw e;
      }
      // 동기화 등록까지 성공해야 afterCompletion 이 빼 준다 — 그 뒤에만 넣는다.
      trackOpen(tenantId, bound);
      return bound;
    } catch (SQLException | RuntimeException e) {
      // 묶기에 실패하면 afterCompletion 이 오지 않으므로 여기서 직접 정리한다.
      JdbcClose.closeQuietly(c);
      release(tenantId);
      if (e instanceof SQLException se) {
        throw wrap(dialect, se);
      }
      throw (RuntimeException) e;
    }
  }

  /** 묶인 커넥션의 커밋·정리를 Spring 트랜잭션 수명에 맞춘다. */
  private final class BoundSynchronization implements TransactionSynchronization {
    private final long tenantId;
    private final BoundKey key;
    private final BoundConnection bound;

    BoundSynchronization(long tenantId, BoundKey key, BoundConnection bound) {
      this.tenantId = tenantId;
      this.key = key;
      this.bound = bound;
    }

    /** PostgreSQL 커밋 직전에 Tibero 를 커밋한다. 실패하면 예외로 PostgreSQL 도 롤백시킨다. */
    @Override
    public void beforeCommit(boolean readOnly) {
      try {
        bound.connection.commit();
        bound.committed = true;
      } catch (SQLException e) {
        throw wrap(bound.dialect, e);
      }
    }

    /**
     * REQUIRES_NEW 로 바깥 트랜잭션이 일시중단될 때 묶인 리소스를 풀어 둔다. Spring 은 동기화 목록만 비우고 리소스는 그대로 두므로, 풀지 않으면 안쪽
     * 트랜잭션의 withDml 이 바깥 커넥션을 재사용해 안쪽 쓰기가 바깥 트랜잭션과 함께 커밋·롤백된다({@code
     * DataSourceUtils.ConnectionSynchronization} 와 같은 처리).
     */
    @Override
    public void suspend() {
      TransactionSynchronizationManager.unbindResourceIfPossible(key);
    }

    /** 일시중단이 끝나면 바깥 트랜잭션의 묶인 커넥션을 다시 묶는다. */
    @Override
    public void resume() {
      TransactionSynchronizationManager.bindResource(key, bound);
    }

    @Override
    public void afterCompletion(int status) {
      if (bound.completed) {
        // rollbackBound 가 이미 롤백·종료·반납했다 — 다시 하면 대여 카운트가 두 번 줄어든다.
        return;
      }
      bound.completed = true;
      try {
        if (bound.committed && status != STATUS_COMMITTED) {
          // 외부 저장소는 커밋됐는데 PostgreSQL 은 커밋되지 않은 단일 단계 커밋의 틈 — 두 저장소가 어긋났을 수 있다.
          log.warn("테넌트 {}: 외부 저장소는 커밋됐으나 PostgreSQL 트랜잭션은 커밋되지 않음(status={})", tenantId, status);
        }
        cleanUpBound(tenantId, bound);
      } finally {
        // 커밋·롤백 어느 쪽이든 끝났다 — 커밋된 행은 이제 보이고, 롤백된 행은 없으므로 책갈피를 더 붙잡지 않는다.
        untrackOpen(tenantId, bound);
        TransactionSynchronizationManager.unbindResourceIfPossible(key);
        release(tenantId);
      }
    }
  }

  private static Connection open(DataSource ds, ExternalBackendDialect dialect) {
    try {
      return ds.getConnection();
    } catch (SQLException e) {
      throw wrap(dialect, e);
    }
  }

  /**
   * {@link SQLException} 을 Spring 예외 계층으로 번역한다. SQL 문장·비밀이 메시지에 실리지 않도록 sql 인자는 null 로 두고 원인은 보존한다.
   * 번역기가 분류하지 못하면 {@link UncategorizedSQLException}.
   *
   * <p>왜 번역하는가: 예전에는 늘 {@code UncategorizedSQLException} 이라 중복 키·NOT NULL 위반·길이 초과·숫자·날짜 오류가 500 이
   * 됐다. 번역하면 {@code DataIntegrityViolationException} 이 되어 GlobalExceptionHandler 가 PG 와 같이 응답한다 —
   * 데이터 오류(길이 초과·숫자·날짜, PG 의 SQLState 22 에 해당)는 400 + 한국어 사유, 그 밖의 제약 위반(중복·NOT NULL)은 409. {@code
   * DatasetService} 의 NOT NULL 변경 실패 처리(친화 메시지)도 PG 와 똑같이 동작한다.
   */
  static DataAccessException wrap(ExternalBackendDialect dialect, SQLException e) {
    String task = dialect.displayName();
    DataAccessException translated = dialect.errorTranslator().translate(task, null, e);
    return translated != null ? translated : new UncategorizedSQLException(task, null, e);
  }

  /** 풀을 닫는다(Hikari 는 Closeable). 닫기 실패는 클래스 이름만 남긴다({@link JdbcClose}). */
  private static void closePool(DataSource ds) {
    if (ds instanceof AutoCloseable closeable) {
      JdbcClose.closeQuietly(closeable);
    }
  }

  /** 풀을 확보하고 대여 카운트를 올린다. 축출은 대여 중인 풀을 건너뛴다. */
  private TenantPool lease(long tenantId) {
    return pool(tenantId, true);
  }

  private synchronized void release(long tenantId) {
    inUse.compute(tenantId, (k, v) -> (v == null || v <= 1) ? null : v - 1);
  }

  /**
   * 풀을 돌려준다(LRU 갱신). {@code lease} 면 같은 잠금 안에서 대여 카운트도 올린다 — 등록과 대여 사이에 축출되지 않게 하기 위해서다.
   *
   * <p>없으면 저장소 행·계정 읽기와 복호화를 <b>잠금 밖에서</b> 한 뒤, 잠금 안에서 다시 확인하고(그새 다른 스레드가 만들었으면 그것을 쓴다) 풀 객체를 만들어
   * 등록한다. 풀 객체 생성은 접속하지 않으므로({@link ExternalStorePoolFactory#create}) 잠금 안에 두어 테넌트당 풀이 정확히 하나만 생기게
   * 한다. 상한을 넘겨 축출된 풀은 잠금을 나온 뒤 닫는다.
   */
  private TenantPool pool(long tenantId, boolean lease) {
    synchronized (this) {
      TenantPool existing = pools.get(tenantId);
      if (existing != null) {
        if (lease) {
          inUse.merge(tenantId, 1, Integer::sum);
        }
        return existing;
      }
    }
    OwnerCredentials owner = loadOwner(tenantId);
    TenantPool result;
    List<DataSource> evicted = List.of();
    synchronized (this) {
      result = pools.get(tenantId);
      if (result == null) {
        result =
            new TenantPool(
                factory.create(tenantId, owner.target(), owner.username(), owner.password()),
                owner);
        pools.put(tenantId, result);
        evicted = evictIfNeeded(tenantId);
      }
      if (lease) {
        inUse.merge(tenantId, 1, Integer::sum);
      }
    }
    evicted.forEach(ExternalStoreConnections::closePool);
    return result;
  }

  /**
   * LRU 순서를 바꾸지 않고 풀을 찾는다. {@code accessOrder=true} 인 {@link LinkedHashMap} 은 {@code get}·{@code
   * getOrDefault} 도 순서를 바꾸므로 항목을 훑는다(상한 {@code max-pools} 개라 짧다). 호출자가 잠금을 쥐고 있어야 한다.
   */
  private TenantPool peek(long tenantId) {
    if (!pools.containsKey(tenantId)) {
      return null;
    }
    for (Map.Entry<Long, TenantPool> e : pools.entrySet()) {
      if (e.getKey() == tenantId) {
        return e.getValue();
      }
    }
    return null;
  }

  /**
   * READY 인 외부 저장소(Tibero 등) 행을 읽는다. 없거나 외부 저장소가 아니면 {@link IllegalStateException}, READY 가 아니면
   * 409.
   */
  private TenantDataStoreRow requireReadyRow(long tenantId) {
    TenantDataStoreRow row =
        repository
            .find(tenantId)
            .orElseThrow(() -> new IllegalStateException("외부 데이터셋 저장소가 없는 테넌트입니다: " + tenantId));
    if (row.backend() == DataStoreBackend.POSTGRESQL) {
      throw new IllegalStateException("외부 저장소가 아닌 테넌트입니다: " + tenantId);
    }
    if (row.status() != TenantDataStoreStatus.READY) {
      throw new CodedApiException(
          HttpStatus.CONFLICT, "DATA_STORE_NOT_READY", "데이터셋 저장소 계정 확인이 끝나지 않았습니다");
    }
    return row;
  }

  /** READY 저장소 행과 소유 계정을 읽고 비밀번호를 복호화한다. 풀 생성과 단발 커넥션이 같은 규칙을 쓴다. 잠금 밖에서 부른다. */
  private OwnerCredentials loadOwner(long tenantId) {
    TenantDataStoreRow row = requireReadyRow(tenantId);
    StoredAccount owner =
        repository.findAccounts(tenantId).stream()
            .filter(a -> a.role() == DataStoreAccountRole.OWNER)
            .findFirst()
            .orElseThrow(() -> new IllegalStateException("저장소 소유 계정이 없는 테넌트입니다: " + tenantId));
    // 접속 database 는 백엔드 방언이 정한다 — MySQL 은 소유 database(schemaName), Tibero 는 SID(database 열).
    String database =
        ExternalBackendDialects.of(row.backend())
            .ownerConnectDatabase(row.database(), row.schemaName());
    ExternalDbTarget requested =
        new ExternalDbTarget(row.backend(), row.host(), row.port(), row.database());
    return new OwnerCredentials(
        requested.withDatabase(database),
        owner.username(),
        encryption.decrypt(owner.encryptedPassword()),
        row.schemaName());
  }

  /**
   * 상한 초과 시 대여 중이 아닌 가장 오래된 풀을 목록에서 뺀다. 방금 만든 풀은 제외하고, 후보가 없으면 경고만 남긴다. 호출자가 잠금을 쥐고 있어야 하며, 돌려준 풀은
   * 잠금을 나온 뒤 닫아야 한다.
   */
  private List<DataSource> evictIfNeeded(long servingTenantId) {
    List<DataSource> evicted = new ArrayList<>();
    while (pools.size() > maxPools) {
      Long victim = null;
      for (Long id : pools.keySet()) {
        if (id != servingTenantId && inUse.getOrDefault(id, 0) == 0) {
          victim = id;
          break;
        }
      }
      if (victim == null) {
        log.warn("Tibero 테넌트 풀 상한({}) 초과 — 모두 사용 중이라 축출 생략 (현재 {}개)", maxPools, pools.size());
        break;
      }
      evicted.addAll(pools.remove(victim).allDataSources());
      inUse.remove(victim);
    }
    return evicted;
  }
}
