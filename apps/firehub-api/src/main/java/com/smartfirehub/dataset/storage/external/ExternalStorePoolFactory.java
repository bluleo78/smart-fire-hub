package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.global.config.HikariTimeoutEvictionOverride;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.time.Duration;
import javax.sql.DataSource;
import org.springframework.stereotype.Component;

/**
 * 테넌트 외부 DB(Tibero 등) 소유 계정용 Hikari 풀·단발 커넥션 생성기(WD-74).
 *
 * <p>생성을 {@link ExternalStoreConnections} 에서 떼어 낸 이유: 단위 테스트에서 실제 Tibero 드라이버 없이 가짜 {@link
 * DataSource}· 커넥션으로 바꿔 끼우기 위해서다.
 */
@Component
public class ExternalStorePoolFactory {

  private final ExternalDbConnector connector;

  public ExternalStorePoolFactory(ExternalDbConnector connector) {
    this.connector = connector;
  }

  /**
   * 소유 계정 풀을 만든다. 반환 타입은 {@link DataSource} 지만 실체는 {@link HikariDataSource}(Closeable)다. 이 시점에는
   * 접속하지 않는다({@code initializationFailTimeout=-1}) — 호출자가 전역 잠금 안에서 불러도 외부 DB 를 기다리지 않는다.
   *
   * <p>풀 크기를 작게(4) 잡는 이유: 테넌트마다 별도 풀이 생기므로, 개수 상한({@code max-pools})과 곱해져 외부 DB 의 세션 한도를 넘지 않게 하기
   * 위해서다. {@code initializationFailTimeout=-1} 은 기동·풀 생성 시점에 외부 DB 가 잠시 내려가 있어도 풀 생성이 실패하지 않고 첫 사용
   * 때 검증하게 한다.
   */
  public DataSource create(
      long tenantId, ExternalDbTarget target, String username, String password) {
    return buildPool(tenantId, target, username, password, false);
  }

  /**
   * 읽기 전용 질의용 RO 계정 풀을 만든다(WD-1513). {@link #create} 와 같은 크기·타임아웃 규칙이되, 세션 초기화는 방언의 {@link
   * ExternalBackendDialect#readOnlySessionInitSql}(고정 {@code sql_mode} 등)을 쓰고, 커넥션은 읽기 전용으로 둔다 — 서버
   * 세션도 {@code READ ONLY} 라 권한과 별개로 쓰기가 한 번 더 막힌다. 접속하지 않는다({@code initializationFailTimeout=-1}).
   *
   * @param target 접속 대상 — 기본 database 가 테넌트 database 여야 미한정 테이블 이름이 그곳으로 풀린다
   */
  public DataSource createReadOnly(
      long tenantId, ExternalDbTarget target, String username, String password) {
    return buildPool(tenantId, target, username, password, true);
  }

  /**
   * 소유 계정·RO 계정 풀이 공유하는 Hikari 설정을 만든다 — 크기·타임아웃·검증 질의는 두 풀이 같고, 세션 초기화 문장·읽기 전용 여부·풀 이름 접미사만 다르다.
   *
   * @param readOnly true 면 RO 계정 풀(방언의 읽기 전용 세션 초기화·읽기 전용 커넥션·{@code -ro} 이름), false 면 소유 계정 풀
   */
  private static HikariDataSource buildPool(
      long tenantId, ExternalDbTarget target, String username, String password, boolean readOnly) {
    ExternalBackendDialect dialect = ExternalBackendDialects.of(target.backend());
    HikariDataSource ds = new HikariDataSource();
    ds.setDriverClassName(dialect.driverClassName());
    ds.setJdbcUrl(target.jdbcUrl());
    ds.setUsername(username);
    ds.setPassword(password);
    ds.setMaximumPoolSize(4);
    // 유휴 커넥션을 미리 채워 두지 않는다(WD-449). 기본값(=최대 크기)이면 Hikari 가 쓰이지 않는 풀도 4개를 채우려 계속 접속하고, 정지 후 계정이
    // 지워진 테넌트처럼 자격이 무효가 되면 몇 초마다 끝없이 재시도해 외부 DB 에 로그인 실패를 쌓는다. 쓰인 커넥션은 idleTimeout 까지 재사용된다.
    ds.setMinimumIdle(0);
    ds.setConnectionTimeout(10_000);
    ds.setIdleTimeout(600_000);
    ds.setConnectionTestQuery(dialect.validationQuery());
    // 커넥션마다 세션 설정(Tibero 는 NLS: 날짜·타임스탬프 형식, 소수점 문자)을 고정한다 — DB·클라이언트 기본값에 따라 암묵 변환 결과가 달라지지 않게.
    // 소유 계정의 DDL 직결 커넥션도 같은 문장을 실행한다(ExternalStoreConnections#initSession).
    ds.setConnectionInitSql(readOnly ? dialect.readOnlySessionInitSql() : dialect.sessionInitSql());
    if (readOnly) {
      ds.setReadOnly(true);
    } else if (dialect.requiresRepeatableRead()) {
      // 쓰기 연결(소유 풀)만 격리 수준을 고정한다 — 겹친 REPLACE 의 안전이 REPEATABLE READ 에 기대므로(방언 설명) 서버 기본이 바뀌어도 풀린 채로
      // 두지 않는다.
      ds.setTransactionIsolation("TRANSACTION_REPEATABLE_READ");
    }
    ds.setInitializationFailTimeout(-1);
    ds.setPoolName(
        dialect.poolNamePrefix() + "-tenant-" + tenantId + (readOnly ? "-ro" : "-owner"));
    HikariTimeoutEvictionOverride.applyTo(ds);
    return ds;
  }

  /**
   * 풀 없이 단발 커넥션을 연다(같은 URL·소유 계정). 모든 DDL({@link ExternalStoreConnections#withDdl})이 쓴다 — 묶인 DML
   * 커넥션과 풀을 다투지 않고, 고아 staging 스윕 같은 배경 작업이 풀을 새로 만들거나 LRU 순서를 흔들지 않게 하기 위해서다. 닫기와 세션 NLS 설정은 호출자
   * 책임이다.
   *
   * <p>{@code DriverManager} 를 직접 부르지 않고 {@link ExternalDbConnector} 를 거치는 이유: 드라이버 확인과 접속 시간
   * 제한(10초)을 그쪽이 이미 갖고 있다 — {@code DriverManager.setLoginTimeout} 은 JVM 전역이라 여기서 따로 걸 수 없고, 제한이 없으면
   * 응답 없는 외부 DB 하나가 스케줄러 스레드를 붙잡는다. 실패 메시지에는 비밀번호가 없다.
   */
  public Connection openDirect(ExternalDbTarget target, String username, String password)
      throws ExternalDbConnectionException {
    return connector.open(target, username, password);
  }

  /**
   * {@link #openDirect(ExternalDbTarget, String, String)} 와 같되 접속 대기 상한을 부르는 쪽이 정한다(WD-664 6, 기본
   * 10초보다 긴 값은 10초로 줄인다) — 커밋 직전 좁히기처럼 플랫폼 커넥션을 쥔 채 접속하는 경로용.
   */
  public Connection openDirect(
      ExternalDbTarget target, String username, String password, Duration timeout)
      throws ExternalDbConnectionException {
    return connector.open(target, username, password, timeout);
  }
}
