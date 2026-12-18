package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.jdbc.support.SQLExceptionTranslator;

/**
 * 외부 저장소 백엔드(Tibero·MySQL 등) 하나의 접속·계정 확인 방언(WD-1510).
 *
 * <p>접속기·풀 생성기·커넥션 래퍼·계정 생성기·연결 테스트가 백엔드 이름을 직접 알지 않고 이 인터페이스로만 백엔드 차이(드라이버·URL·검증 쿼리·세션 초기화·권한
 * 조회·계정 존재 확인·오류 번역)를 얻게 한다. 조회는 {@link ExternalBackendDialects#of} 로 한다. 구현은 상태가 없어 스레드 안전해야 한다.
 */
public interface ExternalBackendDialect {

  /** 이 방언이 맡는 백엔드. */
  DataStoreBackend backend();

  /** 사용자에게 보이는 백엔드 이름(예외 메시지의 작업 이름 등). */
  String displayName();

  /** JDBC 드라이버 클래스명. */
  String driverClassName();

  /** 드라이버가 클래스패스에 없을 때 사용자에게 보일 한국어 사유. */
  String driverMissingMessage();

  /** JDBC URL. 호스트·DB 이름은 호출자(요청 검증)가 정규식으로 미리 거른 값이어야 한다. */
  String jdbcUrl(String host, int port, String database);

  /** 풀 커넥션 유효성 검사 쿼리. */
  String validationQuery();

  /**
   * 세션 초기화 문장 — 단일 문장이다. Hikari {@code connectionInitSql}(풀 커넥션)과 DDL 직결 커넥션의 {@code initSession} 이
   * 같은 문장을 써서 두 경로의 세션이 같아진다.
   */
  String sessionInitSql();

  /**
   * 소유 계정 쓰기 연결(풀 DML·DDL 직결)의 트랜잭션 격리를 REPEATABLE READ 로 고정해야 하는가(WD-1516). 기본은 아니오(서버 기본을 따른다 —
   * Tibero 는 바뀌지 않는다).
   *
   * <p>MySQL 은 예 — 빈 출력 표에 겹친 두 REPLACE(DELETE 뒤 INSERT…SELECT·스테이징 옮기기)가 서로의 INSERT 를 교착(1213)시켜
   * 한쪽을 롤백하는 안전이 REPEATABLE READ 의 gap 잠금에 기대기 때문이다. 서버 기본이 READ COMMITTED 로 바뀌어도 둘 다 성공해 행이 두 벌
   * 쌓이는 일이 없도록 서버 설정이 아니라 연결에서 고정한다.
   */
  default boolean requiresRepeatableRead() {
    return false;
  }

  /**
   * 읽기 전용 질의 연결의 세션 초기화 문장(WD-1513) — {@link #sessionInitSql} 처럼 단일 문장이며 RO 풀의 Hikari {@code
   * connectionInitSql} 로 쓴다. 읽기 전용 질의를 지원하는 백엔드만 재정의한다.
   *
   * @throws UnsupportedOperationException 읽기 전용 질의를 지원하지 않는 백엔드
   */
  default String readOnlySessionInitSql() {
    throw new UnsupportedOperationException(displayName() + " 는 읽기 전용 질의 연결을 지원하지 않습니다");
  }

  /**
   * 소유 계정이 RO 계정에 테넌트 스키마 읽기 권한을 주는 멱등 문장(WD-1513). 프로비저닝 이후에도 읽기 권한이 계정 생성 시점에 정해지지 않는 백엔드가 RO 를
   * 처음 열 때 채우는 용도이며, 필요 없거나 지원하지 않는 백엔드는 비어 있다.
   */
  default Optional<String> readOnlyGrantSql(String schemaName, String roUsername) {
    return Optional.empty();
  }

  /** Hikari 풀 이름의 앞부분({@code <prefix>-tenant-<id>-owner}). */
  String poolNamePrefix();

  /** 계정 자동 생성에 필요한 DBA 권한 이름 목록(부족분 안내에 그대로 보인다). */
  List<String> requiredDbaPrivileges();

  /** DBA 세션이 가진 권한 이름을 대문자 집합으로 읽는다. 조회 실패는 호출자가 처리한다. */
  Set<String> readDbaPrivileges(Connection c) throws SQLException;

  /**
   * 저장소 설정·연결 테스트 요청에 database 입력이 필요한가(WD-1514). Tibero 는 접속 식별자(SID)라 필요하고, 요청 값을 접속에 쓰지 않는 MySQL
   * 은 필요 없다 — 거짓이면 요청 검증이 database 를 요구하지 않고 저장 행의 database 는 계정 계획의 스키마 이름이 된다.
   */
  boolean requiresDatabaseInput();

  /**
   * DBA 접속(계정 생성·연결 테스트)에 쓸 database. 접속 식별자가 필요한 백엔드(Tibero 의 SID)는 요청 값을 그대로, 아직 만들지 않았거나 권한이 없는
   * database 에 붙으면 접속이 실패하는 백엔드(MySQL)는 빈 문자열(서버에만 접속)을 돌려준다.
   */
  String adminDatabase(String requestedDatabase);

  /**
   * 소유 계정 접속에 쓸 database. 스키마가 접속 뒤 계정 이름으로 정해지는 백엔드(Tibero)는 요청 값(SID)을 그대로, 「스키마 = database」인
   * 백엔드(MySQL)는 소유 스키마 이름을 돌려준다.
   */
  String ownerConnectDatabase(String requestedDatabase, String ownerSchema);

  /** 주어진 계정 이름 중 외부 DB 에 이미 있는 것을 돌려준다. 확인하지 못하면 예외 — 확인 못 한 채 진행하지 않게 한다. */
  Set<String> findExistingAccounts(Connection c, Collection<String> usernames) throws SQLException;

  /** 계정 접속 가능 여부 확인용 쿼리. */
  String connectivitySql();

  /** 접속 세션의 기본 스키마를 소유 스키마로 옮기는 문장. 그런 문장이 필요 없으면 비어 있다. */
  Optional<String> useSchemaSql(String schemaName);

  /**
   * 접속 실패 시 드라이버가 낸 문구를 사용자에게 보일 문구로 바꾼다. 백엔드마다 흔한 실패(예: MySQL 의 TLS 꺼짐)를 무엇을 해야 하는지 알 수 있는 안내로 바꿀
   * 때 재정의하며, 기본은 드라이버 문구를 그대로 돌려준다. 접속기({@code JdbcExternalDbConnector})의 실패 변환에서 한 번만 적용한다.
   */
  default String describeConnectFailure(String driverMessage) {
    return driverMessage;
  }

  /** JDBC 오류를 Spring 예외 계층으로 바꾸는 번역기(null 을 돌려주면 분류 못 한 것이다). */
  SQLExceptionTranslator errorTranslator();
}
