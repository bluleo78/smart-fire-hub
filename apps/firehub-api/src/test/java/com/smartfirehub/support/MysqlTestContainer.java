package com.smartfirehub.support;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalDbTarget;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Duration;
import java.util.UUID;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.mysql.MySQLContainer;

/**
 * MySQL 외부 저장소(WD-1510) 시험이 JVM 안에서 공유하는 MySQL 8.4 컨테이너.
 *
 * <p>{@link PostgresTestContainer} 와 같은 싱글톤·static 기동 방식이다. 외부 저장소의 DBA 계정(테넌트 계정·스키마를 만드는 쪽)은 컨테이너의
 * {@code root} 가 맡는다 — 테넌트 계정 생성·삭제를 실제 서버로 시험하려면 CREATE USER·GRANT 권한이 필요하기 때문이다.
 */
public final class MysqlTestContainer {

  /** DBA 로 쓰는 계정. 컨테이너의 {@code MYSQL_ROOT_PASSWORD} 가 이 계정의 비밀번호다. */
  private static final String DBA_USER = "root";

  /** 실행마다 새로 뽑는 임의 비밀번호 — 시험 컨테이너라도 고정 값을 소스에 박지 않는다. */
  private static final String DBA_PASSWORD = UUID.randomUUID().toString();

  public static final MySQLContainer INSTANCE = newContainer();

  static {
    // Docker 가 없는 환경에서는 기동하지 않는다 — 이 클래스를 읽는 시험이 dockerAvailable() 로 먼저 건너뛸 수 있어야 한다.
    if (dockerAvailable()) {
      INSTANCE.start();
    }
  }

  private MysqlTestContainer() {}

  /** Docker 데몬을 쓸 수 있는지. false 면 컨테이너가 기동되지 않았으므로 호출자는 시험을 건너뛴다. */
  public static boolean dockerAvailable() {
    // Docker 데몬의 API 버전 자동 협상이 OrbStack 에서 실패하지 않도록 지원 버전을 고정한다(PostgresTestContainer 와 같다).
    System.setProperty("api.version", "1.41");
    return DockerClientFactory.instance().isDockerAvailable();
  }

  /**
   * DBA({@code root}) 접속 대상. 데이터베이스는 비워 둔다 — DBA 는 특정 DB 가 아니라 서버 전체를 관리하고, 테넌트 스키마는 계정 생성 단계에서 만든다.
   */
  public static ExternalDbTarget dbaTarget() {
    return new ExternalDbTarget(
        DataStoreBackend.MYSQL,
        INSTANCE.getHost(),
        INSTANCE.getMappedPort(MySQLContainer.MYSQL_PORT),
        "");
  }

  /** DBA 계정 이름({@code root}). */
  public static String dbaUser() {
    return DBA_USER;
  }

  /** DBA 계정 비밀번호 — 실행마다 달라지는 임의 값. */
  public static String dbaPassword() {
    return DBA_PASSWORD;
  }

  /** DBA 로 서버에 직접 접속한다. 호출자가 닫는다. */
  public static Connection openDba() throws SQLException {
    return DriverManager.getConnection(INSTANCE.getJdbcUrl(), DBA_USER, DBA_PASSWORD);
  }

  /** 컨테이너를 만든다(시작은 하지 않음). 기본 사용자 시험 계정은 두고, root 비밀번호만 임의 값으로 정한다. */
  private static MySQLContainer newContainer() {
    return new MySQLContainer("mysql:8.4")
        // MySQLContainer 는 이 비밀번호를 MYSQL_ROOT_PASSWORD 로도 넘긴다.
        .withPassword(DBA_PASSWORD)
        .withStartupTimeout(Duration.ofMinutes(5));
  }
}
