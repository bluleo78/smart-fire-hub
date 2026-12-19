package com.smartfirehub.dbexecutor.store;

import com.smartfirehub.dbexecutor.sql.ValueConverter;
import com.smartfirehub.dbexecutor.web.dto.DbError;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * 저장소 백엔드(Tibero·MySQL) 하나의 접속 규칙 모음. 기술자의 {@code backend} 로 {@link StoreBackends#of} 가 고르고, 풀 생성기와
 * 실행 러너가 이 전략을 거쳐서만 백엔드별 값을 얻는다 — 갈래가 한 곳에 모여 한쪽 백엔드의 값이 다른 쪽 경로로 새지 않게 한다.
 */
public interface StoreBackend {

  /** 기술자 {@code backend} 값과 같은 이름({@code "TIBERO"}·{@code "MYSQL"}). */
  String name();

  /** JDBC 드라이버 클래스 이름. */
  String driverClass();

  /** 풀 종류별 JDBC URL. */
  String jdbcUrl(StoreDescriptor d, PoolKind kind);

  /** 커넥션 유효성 검사 쿼리. */
  String validationQuery();

  /**
   * 커넥션마다 한 번 실행하는 세션 초기화 문장(Hikari {@code connectionInitSql}).
   *
   * @param slot {@link PoolKind#SLOT} 일 때 슬롯 번호(그 밖에는 쓰지 않는다)
   * @return 문장. 초기화가 필요 없으면 null
   */
  String sessionInitSql(StoreDescriptor d, PoolKind kind, int slot);

  /** 이 종류의 풀 커넥션을 JDBC 읽기 전용으로 둘지. */
  boolean readOnlyPool(PoolKind kind);

  /**
   * 이 종류의 풀 커넥션의 트랜잭션 격리를 REPEATABLE READ 로 고정할지. 기본은 아니오(서버 기본을 따른다 — Tibero 는 바뀌지 않는다). MySQL 은
   * 소유 풀만 예 — 빈 출력에 겹친 REPLACE 의 안전(두 INSERT 가 gap 잠금으로 교착해 한쪽이 롤백)이 REPEATABLE READ 에 기대므로 서버 기본이
   * READ COMMITTED 로 바뀌어도 행이 중복 적재되지 않게 연결에서 고정한다.
   */
  default boolean pinRepeatableRead(PoolKind kind) {
    return false;
  }

  /** Hikari 풀 이름 접두사(로그·메트릭 구분용). */
  String poolNamePrefix();

  /**
   * 실행 SQL 의 문장 관문 — 단일 문장·허용 첫 키워드·위험 이름 부재 등을 검사한다. 거부 사유는 백엔드 관문의 {@code Rejected}(한국어 안내)로 던진다.
   */
  void requireAllowedStatement(String sql);

  /** 끝의 {@code ;}(와 뒤따르는 공백)을 떼어 낸다. 어휘 규칙은 백엔드의 렉서를 따른다. */
  String stripTrailingSemicolon(String sql);

  /** 주석·괄호를 건너뛴 첫 키워드(대문자). 어휘 규칙은 백엔드의 렉서를 따른다. */
  String firstKeyword(String sql);

  /** 문자열·주석 밖에 행 잠금 구절({@code FOR UPDATE} 등)이 있는지. 가드를 통과한 본문에 쓴다. */
  boolean hasForUpdate(String sql);

  /**
   * 사용자에게 보이는 문구에 쓰는 저장소 이름({@code "Tibero"}·{@code "MySQL"}). 한쪽 저장소 이름이 다른 쪽 테넌트의 안내 문구에 새지 않게
   * 문구는 이 값으로 만든다.
   */
  String displayName();

  /**
   * 스키마 밖 호출·한정자 검사(Tibero 의 {@code SYS.}·외부 스키마 함수 호출 등). 거부 사유는 관문의 {@code Rejected} 로 던진다. 이런
   * 검사가 필요 없는 백엔드(MySQL — 다른 database 접근은 계정 권한이 막는다)는 아무것도 하지 않는다.
   *
   * @param schema 기술자의 스키마
   */
  void requireNoForeignSchemaCalls(String sql, String schema);

  /**
   * 선행 문장(비우기 DELETE)을 받는지. 받지 않는 백엔드는 선행 문장이 하나라도 있으면 실행 전에 거부한다. 지금은 두 백엔드 모두 받는다 — 받는 모양은 {@link
   * #preStatementLock} 이 가른다.
   */
  boolean supportsPreStatements();

  /**
   * 선행 문장 하나를 검증하고, DELETE 직전에 따로 실행할 출력 테이블 잠금 문장이 있으면 돌려준다. Tibero 는 {@code LOCK TABLE … IN
   * EXCLUSIVE MODE} 를 돌려주고, MySQL 은 검증만 하고 비어 있다 — MySQL 의 {@code LOCK TABLES} 는 열린 트랜잭션을 암묵 커밋하므로
   * 쓸 수 없고 DELETE 자체의 InnoDB 잠금이 동시 실행을 막는다. 호출부는 잠금이 없으면 DELETE 뒤에 취소를 확인한다.
   *
   * @param pre api 가 보낸 선행 문장
   * @param schema 기술자의 스키마
   * @throws com.smartfirehub.dbexecutor.sql.TiberoSqlGuard.Rejected 받는 모양이 아닐 때
   */
  Optional<String> preStatementLock(String pre, String schema);

  /**
   * /execute/sql 실행 중 난 DB 오류의 사용자용 문구·{@code db_error}. 기본은 원문 그대로다. MySQL 은 잠금 오류(1205·1213)와 권한
   * 거부를 중립 문구로 바꾼다.
   *
   * @param outputLock 오류가 REPLACE 의 출력 때문에 난 것으로 볼 단계인가 — 선행 비우기({@code DELETE FROM …}) 단계, 또는 그
   *     출력에 쓰는 본문의 교착({@link #bodyLockMayBeOutput}). 같은 출력에 겹친 REPLACE 가 부딪친 잠금 오류인지 가르는 데만 쓴다(본문의
   *     잠금 대기 초과나 출력 표를 다루지 않는 본문의 잠금 오류는 원본 표 때문일 수 있어 출력 때문이라고 단정할 수 없다)
   */
  default ScriptError sqlStepError(DbError error, String rawMessage, boolean outputLock) {
    return new ScriptError(rawMessage, error);
  }

  /**
   * 본문이 선행 문장이 비우는 출력 테이블을 다루는가. REPLACE 의 본문은 그 출력에 쓰므로, 본문 단계에서 난 잠금 오류가 같은 출력에 겹친 REPLACE 때문인지
   * 가르는 근거다({@link #sqlStepError} 의 {@code outputLock}). 기본은 거짓 — 출력 탓이라고 보지 않는다. 본문 오류는 이 판정 외에 오류
   * 코드도 출력 탓일 수 있어야 한다({@link #bodyLockMayBeOutput}).
   *
   * @param body 검증을 마친 본문
   * @param preStatements api 가 보낸 선행 문장(검증을 마친 것)
   * @param schema 기술자의 스키마
   */
  default boolean bodyReferencesOutput(String body, List<String> preStatements, String schema) {
    return false;
  }

  /**
   * 본문 단계에서 난 이 잠금 오류가 같은 출력에 겹친 REPLACE 때문일 수 있는 종류인가. 선행 비우기가 출력 전체를 이미 잡았으므로 본문이 출력 때문에 막히는 경우는
   * 대개 빈 출력끼리 겹친 교착이고, 본문의 잠금 대기 초과는 대개 원본 표·메타데이터 잠금이라 출력 탓으로 단정하지 않는다. 기본은 거짓 — 출력 탓이라고 보지 않는다.
   * 선행 단계의 오류는 이 판정과 무관하게 출력 탓으로 본다.
   *
   * @param error 본문 단계에서 난 DB 오류
   */
  default boolean bodyLockMayBeOutput(DbError error) {
    return false;
  }

  /**
   * 컬럼 탐지용 감싸기 문장 — 본문을 서브쿼리로 감싸 행 없이 메타데이터만 얻는다. 본문을 개행으로 감싸는 것은 끝이 {@code --} 주석이어도 닫는 괄호가 주석에
   * 먹히지 않게 하기 위해서다.
   */
  String probeSql(String body);

  /**
   * 결과 집합의 한 칸을 JSON 으로 실을 값으로 읽는다. 변환 규칙(날짜 getter·NUMBER 자릿수 등)이 백엔드마다 다르다.
   *
   * @param column 1 부터 시작하는 컬럼 번호
   * @param meta 컬럼 메타(JDBC 타입·정밀도·자릿수 — 결과 집합마다 컬럼별로 한 번 읽어 모든 행에 쓴다)
   */
  Object readValue(ResultSet rs, int column, ValueConverter.ColumnMeta meta) throws SQLException;

  /** 결과 컬럼 이름 정규화 — Tibero 는 전부 대문자인 이름을 소문자로, MySQL 은 쓴 그대로 둔다. */
  String columnName(String label);

  /**
   * 적재 대상 확인 — 이번 실행의 스테이징 테이블 이름만 받아 그 백엔드 방식으로 인용한 한정 이름을 돌려준다. 어떤 백엔드든 거부는 같은 예외·같은 문구로 던진다.
   *
   * @throws com.smartfirehub.dbexecutor.sql.TiberoSqlGuard.Rejected 스테이징 이름이 아니거나 스키마가 올바르지 않을 때
   */
  String loadTable(String schema, String table);

  /**
   * 적재 컬럼 이름 규칙(앱 이름 {@code [a-z][a-z0-9_]*} + 그 백엔드의 식별자 길이 제한). 통과한 이름만 {@link #insertSql} 에
   * 들어간다.
   */
  Pattern loadColumnPattern();

  /**
   * 적재 INSERT 문장 — 검증을 마친 한정 이름·컬럼으로 만든다. {@link #needsSeq()} 이면 첫 바인드가 입력 순번 {@code _SEQ} 이고 사용자
   * 컬럼이 그 뒤를 잇는다.
   */
  String insertSql(String qualifiedTable, List<String> columns);

  /** 적재가 {@code _SEQ} 를 직접 매겨야 하는지(Tibero). {@code AUTO_INCREMENT} 로 DB 가 매기는 백엔드는 false. */
  boolean needsSeq();

  /** 적재 값 하나를 바인딩한다(날짜·불리언 규칙이 백엔드마다 다르다). */
  void bind(PreparedStatement ps, int index, Object value) throws SQLException;

  /**
   * 슬롯 조회 실패 줄의 사용자 문구와 {@code db_error}(WD-410) — Python 스크립트가 이 문구를 그대로 사용자에게 올린다. 어느 코드가 어느 뜻인지는
   * 백엔드가 안다. 코드 분류는 한 번만 하고 문구와 {@code db_error} 를 함께 돌려준다.
   *
   * <p>「테이블 없음」과 「권한 없음」을 같은 문구로 돌려 다른 테넌트에 그 표가 있다는 사실이 드러나지 않게 한다. {@code db_error} 는 기본적으로 원문
   * 그대로 둔다(api 가 번역한다) — 코드·원문이 달라 그 자체가 존재를 드러내는 백엔드는 문구와 같은 값으로 바꿔 돌려준다.
   *
   * @param error DB 오류(코드)
   * @param rawMessage 실행기가 정리한 드라이버 원문(null 이면 빈 문자열)
   * @param ownerSchema 이 워크스페이스의 소유 계정(스키마) 이름 — 안내에 넣는다
   */
  ScriptError scriptError(DbError error, String rawMessage, String ownerSchema);

  /**
   * 슬롯 조회 실패 줄에 실을 값 한 쌍.
   *
   * @param message 줄의 {@code error} 문구
   * @param dbError 줄의 {@code db_error}
   */
  record ScriptError(String message, DbError dbError) {}

  /**
   * 커넥션 대여 실패가 「로그인 실패」(기술자가 낡았을 수 있어 캐시를 지울 이유)인지. false 면 접속은 됐으나 접근이 거부된 것이라(권한 없음) 기술자 탓이 아니므로
   * 캐시를 지우지 않는다 — 권한 없는 슬롯 요청마다 기술자를 다시 받게 되면 api 조회가 몰린다.
   *
   * @param e 드라이버가 던진 오류(풀의 포장 예외가 아니라 그 원인)
   */
  boolean isLoginFailure(SQLException e);
}
