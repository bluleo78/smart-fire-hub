package com.smartfirehub.dbexecutor.support;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Duration;
import java.util.UUID;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.mysql.MySQLContainer;

/**
 * MySQL 저장소 시험(WD-1515)이 JVM 안에서 공유하는 MySQL 8.4 컨테이너 — api {@code MysqlTestContainer} 를 본뜬 static
 * 단일 기동 방식이다. DBA 계정은 컨테이너의 {@code root} 가 맡는다(테넌트 계정·database 를 만들고 지우려면 CREATE USER·GRANT 권한이
 * 필요하다).
 */
public final class MysqlTestContainer {

  /** DBA 로 쓰는 계정. */
  private static final String DBA_USER = "root";

  /** 실행마다 새로 뽑는 임의 비밀번호 — 시험 컨테이너라도 고정 값을 소스에 박지 않는다. */
  private static final String DBA_PASSWORD = UUID.randomUUID().toString();

  public static final MySQLContainer INSTANCE = newContainer();

  static {
    // Docker 가 없는 환경에서는 기동하지 않는다 — 이 클래스를 읽는 시험이 dockerAvailable() 로 먼저 건너뛴다.
    if (dockerAvailable()) {
      INSTANCE.start();
    }
  }

  private MysqlTestContainer() {}

  /** Docker 데몬을 쓸 수 있는지. false 면 컨테이너가 기동되지 않았으므로 호출자는 시험을 건너뛴다. */
  public static boolean dockerAvailable() {
    // Docker 데몬 API 버전 자동 협상이 실패하지 않도록 지원 버전을 고정한다(api 와 같다, WD-762). gradle 도 같은 값을 넘긴다.
    System.setProperty("api.version", "1.44");
    return DockerClientFactory.instance().isDockerAvailable();
  }

  /** 컨테이너가 호스트에 연 주소. */
  public static String host() {
    return INSTANCE.getHost();
  }

  /** 컨테이너 MySQL 포트가 호스트에 매핑된 번호. */
  public static int port() {
    return INSTANCE.getMappedPort(MySQLContainer.MYSQL_PORT);
  }

  /** DBA 로 서버에 직접 접속한다(database 없이). 호출자가 닫는다. */
  public static Connection openDba() throws SQLException {
    return DriverManager.getConnection(
        "jdbc:mysql://" + host() + ":" + port() + "/?sslMode=PREFERRED", DBA_USER, DBA_PASSWORD);
  }

  private static MySQLContainer newContainer() {
    return new MySQLContainer("mysql:8.4")
        // MySQLContainer 는 이 비밀번호를 MYSQL_ROOT_PASSWORD 로도 넘긴다.
        .withPassword(DBA_PASSWORD)
        .withStartupTimeout(Duration.ofMinutes(5));
  }
}
