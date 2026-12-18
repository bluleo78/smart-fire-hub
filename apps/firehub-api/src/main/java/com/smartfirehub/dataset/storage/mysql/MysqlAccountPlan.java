package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.external.ExternalAccountPlan;
import com.smartfirehub.dataset.storage.tibero.PlannedAccount;
import com.smartfirehub.dataset.storage.tibero.ProvisioningStep;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * 테넌트 한 개의 MySQL 계정(소유·읽기 전용·Python 슬롯) 생성 계획(WD-1510).
 *
 * <p>DB 접속 없이 비밀번호·프로비저닝 SQL·DBA 실행용 스크립트만 만드는 순수 객체다. 계정 이름은 Tibero 와 같은 {@code
 * GENIA_T{id}[_ROLE]} 이고(MySQL 사용자명 32자 안에 든다), 소유 계정과 같은 이름의 database 를 만들어 데이터 스키마로 쓴다. 호스트 범위는
 * {@code '%'}. RO 는 계정을 만든 뒤 테넌트 database 전체에 {@code SELECT} 만 준다(WD-1513 — 테이블 단위로 주면 REPLACE 교체의
 * {@code CREATE TABLE LIKE}·{@code RENAME} 로 만들어진 새 테이블에서 권한이 빠진다). 슬롯은 계정만 만들고 테이블 권한은 이후 소유 계정이
 * 개별로 부여한다(WD-1516). 식별자는 백틱, 문자열은 작은따옴표로 인용한다.
 */
public final class MysqlAccountPlan implements ExternalAccountPlan {

  /** MySQL 사용자명 최대 길이. */
  private static final int MAX_USERNAME_LENGTH = 32;

  /**
   * {@code GRANT ALL PRIVILEGES ON `db`.*} 가 넘기는 database 수준 권한 전부(MySQL 8.4 기준, {@code GRANT
   * OPTION} 제외). 권한을 넘기는 계정은 넘길 권한을 모두 가지고 있어야 하므로, DBA 가 이 목록을 전부(+ {@code GRANT OPTION}) 가졌는지가
   * 「소유 계정 권한 부여」가 성공할 조건이다. {@code CREATE}·{@code DROP} 은 {@code CREATE/DROP DATABASE}(생성·보상),
   * {@code SELECT} 는 사전 확인의 {@code mysql.user} 조회를 겸한다.
   */
  private static final List<String> OWNER_DATABASE_PRIVILEGES =
      List.of(
          "ALTER",
          "ALTER ROUTINE",
          "CREATE",
          "CREATE ROUTINE",
          "CREATE TEMPORARY TABLES",
          "CREATE VIEW",
          "DELETE",
          "DROP",
          "EVENT",
          "EXECUTE",
          "INDEX",
          "INSERT",
          "LOCK TABLES",
          "REFERENCES",
          "SELECT",
          "SHOW VIEW",
          "TRIGGER",
          "UPDATE");

  /** MySQL 권한 이름 {@code GRANT OPTION} — 필수 권한 목록·부여 SQL·SHOW GRANTS 해석이 같은 문자열을 쓴다. */
  static final String GRANT_OPTION = "GRANT OPTION";

  /**
   * 이 계획의 프로비저닝·보상·사전 확인이 실제로 쓰는 DBA 전역 권한 — 연결 테스트가 같은 근원으로 점검한다. {@code CREATE USER}(계정 생성·{@code
   * DROP USER} 보상), {@link #OWNER_DATABASE_PRIVILEGES}({@code CREATE/DROP DATABASE}·{@code GRANT
   * ALL}·{@code mysql.user} 조회), {@code GRANT OPTION}({@code WITH GRANT OPTION} 부여).
   */
  public static final List<String> REQUIRED_DBA_PRIVILEGES =
      Stream.of(List.of("CREATE USER"), OWNER_DATABASE_PRIVILEGES, List.of(GRANT_OPTION))
          .flatMap(List::stream)
          .toList();

  /**
   * 비밀번호 규칙. {@link #str} 이 이스케이프 없이 작은따옴표로 감싸므로 영문·숫자와 생성기의 특수문자({@link
   * DataStorePasswordGenerator#MYSQL_SPECIALS}) 밖의 문자(따옴표·백슬래시·백틱·공백 등)는 거부한다. 특수문자는 MySQL {@code
   * validate_password} 가 요구해 허용한다. 허용 집합을 생성기와 한 곳에서 가져와 둘이 어긋나지 않게 하고, 문자 클래스 안에서 의미가 있는 문자({@code
   * -} 등)는 하나씩 이스케이프해 넣는다.
   */
  private static final Pattern PASSWORD =
      Pattern.compile(
          "^[A-Za-z0-9"
              + DataStorePasswordGenerator.MYSQL_SPECIALS.replaceAll("[^A-Za-z0-9]", "\\\\$0")
              + "]+$");

  private final long tenantId;
  private final List<PlannedAccount> accounts;

  private MysqlAccountPlan(long tenantId, List<PlannedAccount> accounts) {
    this.tenantId = tenantId;
    this.accounts = List.copyOf(accounts);
  }

  /**
   * 주어진 계정으로 계획을 만든다. 계정 목록이 {@link DataStoreAccountRole#all()} 순서·이름과 다르면 잘못 조립된 계획이므로 거부한다.
   *
   * @throws IllegalArgumentException 비밀번호 규칙 위반, null 계정, 계정 목록 불일치, 사용자명 길이 초과
   */
  public static MysqlAccountPlan of(long tenantId, List<PlannedAccount> accounts) {
    List<DataStoreAccountRole> roles = DataStoreAccountRole.all();
    if (accounts == null || accounts.size() != roles.size()) {
      throw new IllegalArgumentException("계정 목록이 역할 구성과 일치하지 않습니다");
    }
    for (int i = 0; i < roles.size(); i++) {
      PlannedAccount a = accounts.get(i);
      if (a == null) {
        throw new IllegalArgumentException("계정 목록에 빈 항목이 있습니다");
      }
      if (a.role() != roles.get(i) || !roles.get(i).usernameFor(tenantId).equals(a.username())) {
        throw new IllegalArgumentException("계정 목록이 역할 구성과 일치하지 않습니다");
      }
      if (a.username().length() > MAX_USERNAME_LENGTH) {
        throw new IllegalArgumentException("MySQL 사용자명은 32자 이하여야 합니다: " + a.username());
      }
      // 메시지에 비밀번호 값은 넣지 않는다.
      if (a.password() == null || !PASSWORD.matcher(a.password()).matches()) {
        throw new IllegalArgumentException("비밀번호는 영문·숫자와 _-. 만 사용할 수 있습니다: " + a.username());
      }
    }
    return new MysqlAccountPlan(tenantId, accounts);
  }

  /** 모든 역할의 비밀번호를 새로 생성해 계획을 만든다(대·소문자·숫자·특수문자를 모두 갖는 MySQL 용 비밀번호). */
  public static MysqlAccountPlan generate(long tenantId, DataStorePasswordGenerator gen) {
    List<PlannedAccount> list = new ArrayList<>();
    for (DataStoreAccountRole role : DataStoreAccountRole.all()) {
      list.add(new PlannedAccount(role, role.usernameFor(tenantId), gen.generateForMysql()));
    }
    return of(tenantId, list);
  }

  /** 데이터 스키마(=database) 이름 = 소유 계정 이름. */
  @Override
  public String schemaName() {
    return DataStoreAccountRole.OWNER.usernameFor(tenantId);
  }

  /** MySQL 에는 테이블스페이스 개념을 쓰지 않는다(요청값은 무시). */
  @Override
  public String tablespace() {
    return null;
  }

  @Override
  public List<PlannedAccount> accounts() {
    return accounts;
  }

  /**
   * 실행 순서대로의 프로비저닝 단계: 소유 계정(database 생성 → 계정 생성 → 권한), 이어서 RO(계정 생성 → database 수준 SELECT)와 슬롯(계정
   * 생성만).
   *
   * <p>RO 의 {@code GRANT} 는 계정 생성 뒤에 둔다 — MySQL 8 은 없는 계정에 권한을 줄 수 없다. 이 단계의 SQL 은 {@link
   * #readOnlyGrantSql} 과 같은 근원이라 이미 프로비저닝된 테넌트에 첫 사용 때 채우는 GRANT 와 어긋나지 않는다.
   *
   * <p>소유 계정의 보상 대상 표시({@code createdUsername})는 database 를 만드는 첫 단계에 둔다. 그래야 이후 {@code CREATE
   * USER} 가 서버에 거절돼도 방금 만든 database 가 보상 DROP 대상에 남아 고아로 남지 않는다. 계정 생성 단계에는 표시하지 않아 같은 계정이 두 번 지워지지
   * 않게 한다.
   */
  @Override
  public List<ProvisioningStep> provisioningSteps() {
    List<ProvisioningStep> steps = new ArrayList<>();
    for (PlannedAccount a : accounts) {
      String u = a.username();
      String createUser = "CREATE USER " + str(u) + "@'%' IDENTIFIED BY " + str(a.password());
      if (a.role() == DataStoreAccountRole.OWNER) {
        steps.add(new ProvisioningStep(u + " 데이터베이스 생성", "CREATE DATABASE " + id(u), u));
        steps.add(new ProvisioningStep(u + " 계정 생성", createUser, null));
        steps.add(
            new ProvisioningStep(
                u + " 권한 부여",
                "GRANT ALL PRIVILEGES ON "
                    + id(u)
                    + ".* TO "
                    + str(u)
                    + "@'%' WITH "
                    + GRANT_OPTION,
                null));
      } else {
        steps.add(new ProvisioningStep(u + " 계정 생성", createUser, u));
        if (a.role() == DataStoreAccountRole.RO) {
          // 보상 표시는 계정 생성 단계에만 둔다 — 같은 계정이 두 번 지워지지 않게.
          steps.add(
              new ProvisioningStep(u + " 읽기 SELECT 부여", readOnlyGrantSql(schemaName(), u), null));
        }
      }
    }
    return steps;
  }

  /**
   * RO 계정에 테넌트 database 전체의 {@code SELECT} 만 주는 문장. 프로비저닝 계획과 첫 사용 때의 멱등 보충 부여({@code
   * ExternalStoreConnections#withReadOnlyQuery})가 같은 문장을 쓴다. 두 입력은 {@link #of} 가 검증한 이름과 데이터 스키마
   * 이름이다.
   */
  public static String readOnlyGrantSql(String schema, String roUsername) {
    return "GRANT SELECT ON " + id(schema) + ".* TO " + id(roUsername) + "@'%'";
  }

  /**
   * 계정 하나를 지우는 보상 문장들. 소유 계정은 계정 DROP 뒤 같은 이름의 database 도 DROP 한다 — 호출자가 이번 실행이 만든 계정만 넘기므로
   * database 도 이번 실행이 만든 것이다(사전 확인이 같은 이름의 기존 database 를 거절한다). 소유 계정의 보상 표시는 database 생성 단계에 있어
   * {@code CREATE USER} 가 실패하면 계정이 아직 없으므로, 없는 계정·database 를 지워도 오류가 나지 않게 {@code IF EXISTS} 로 멱등하게
   * 둔다.
   */
  @Override
  public List<String> dropStatements(String username) {
    List<String> statements = new ArrayList<>();
    statements.add("DROP USER IF EXISTS " + str(username) + "@'%'");
    if (username.equals(schemaName())) {
      statements.add("DROP DATABASE IF EXISTS " + id(username));
    }
    return statements;
  }

  /**
   * DBA 가 직접 실행할 전체 스크립트. 상단에 재실행용 DROP 을 주석으로 둔다(이미 계정이 있을 때 풀어서 먼저 실행).
   *
   * <p>비밀번호가 들어 있으므로 호출자는 응답 1회 외에 로그·저장을 하지 않아야 한다.
   */
  @Override
  public String script() {
    StringBuilder sb = new StringBuilder();
    sb.append("-- Gen:iA Data 테넌트 ").append(tenantId).append(" MySQL 계정 생성 스크립트\n");
    sb.append("-- DBA 계정으로 실행하세요.\n");
    sb.append("-- 아래 DROP 주석은 이 테넌트에 대해 이 스크립트를 이전에 실행해 만들어진 계정일 때만 푸세요.\n");
    sb.append("-- DROP DATABASE 는 해당 database 의 모든 테이블을 삭제합니다.\n");
    sb.append("-- 다른 용도의 계정(예: 이 MySQL 을 공유하는 다른 환경)이면 지우지 말고 플랫폼 운영자에게 문의하세요.\n");
    // 나중에 만든 계정부터 지운다(생성의 역순).
    for (PlannedAccount a : accounts.reversed()) {
      for (String drop : dropStatements(a.username())) {
        sb.append("-- ").append(drop).append(";\n");
      }
    }
    sb.append('\n');
    for (ProvisioningStep step : provisioningSteps()) {
      sb.append(step.sql()).append(";\n");
    }
    return sb.toString();
  }

  /** 식별자를 백틱으로 인용한다(입력은 {@link #of} 에서 이미 검증된 문자만 들어온다). */
  private static String id(String value) {
    return "`" + value + "`";
  }

  /** 문자열(계정 이름·비밀번호)을 작은따옴표로 인용한다(입력은 영숫자와 {@code _-.} 만 들어온다). */
  private static String str(String value) {
    return "'" + value + "'";
  }
}
