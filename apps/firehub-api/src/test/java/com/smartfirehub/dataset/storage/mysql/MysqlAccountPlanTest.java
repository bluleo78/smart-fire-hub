package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.tibero.PlannedAccount;
import com.smartfirehub.dataset.storage.tibero.ProvisioningStep;
import java.util.List;
import org.junit.jupiter.api.Test;

/** MySQL 계정 계획의 이름 규칙·SQL·스크립트 생성 검증(순수 함수, DB 접속 없음). */
class MysqlAccountPlanTest {

  private static final DataStorePasswordGenerator GEN = new DataStorePasswordGenerator();

  private static MysqlAccountPlan plan(long tenantId) {
    return MysqlAccountPlan.generate(tenantId, GEN);
  }

  @Test
  void 계정은_Tibero와_같은_12개_이름_규칙() {
    List<String> names = plan(7).accounts().stream().map(PlannedAccount::username).toList();

    assertThat(names).hasSize(12);
    assertThat(names.get(0)).isEqualTo("GENIA_T7");
    assertThat(names.get(1)).isEqualTo("GENIA_T7_RO");
    for (int i = 1; i <= 10; i++) {
      assertThat(names.get(i + 1)).isEqualTo("GENIA_T7_S" + i);
    }
    assertThat(plan(7).accounts().get(0).role()).isEqualTo(DataStoreAccountRole.OWNER);
  }

  @Test
  void 스키마는_소유_계정_이름_테이블스페이스는_없다() {
    assertThat(plan(7).schemaName()).isEqualTo("GENIA_T7");
    assertThat(plan(7).tablespace()).isNull();
  }

  @Test
  void 가장_긴_테넌트_id에서도_사용자명은_32자_이하() {
    int longest =
        plan(9_999_999_999L).accounts().stream()
            .mapToInt(a -> a.username().length())
            .max()
            .orElseThrow();
    assertThat(longest).isLessThanOrEqualTo(32);
  }

  @Test
  void 단계_순서와_SQL() {
    MysqlAccountPlan p = plan(7);
    List<ProvisioningStep> steps = p.provisioningSteps();
    String ownerPw = p.accounts().get(0).password();

    assertThat(steps.get(0).sql()).isEqualTo("CREATE DATABASE `GENIA_T7`");
    assertThat(steps.get(1).sql())
        .isEqualTo("CREATE USER 'GENIA_T7'@'%' IDENTIFIED BY '" + ownerPw + "'");
    assertThat(steps.get(2).sql())
        .isEqualTo("GRANT ALL PRIVILEGES ON `GENIA_T7`.* TO 'GENIA_T7'@'%' WITH GRANT OPTION");
    // RO 는 CREATE USER 뒤에 database 수준 SELECT 한 줄(WD-1513), 슬롯은 CREATE USER 한 문장씩만 — 슬롯 권한은 이후 소유
    // 계정이 개별로
    // 부여한다.
    assertThat(steps).hasSize(3 + 12);
    for (int i = 1; i < 12; i++) {
      PlannedAccount a = p.accounts().get(i);
      // RO(i=1) 의 GRANT 단계가 계정 생성과 슬롯 사이에 하나 끼므로 RO 뒤 계정은 한 칸씩 밀린다.
      ProvisioningStep s = steps.get(2 + i + (i > 1 ? 1 : 0));
      assertThat(s.sql())
          .isEqualTo("CREATE USER '" + a.username() + "'@'%' IDENTIFIED BY '" + a.password() + "'");
      assertThat(s.createdUsername()).isEqualTo(a.username());
    }
  }

  /** RO 는 테넌트 database 전체의 SELECT 만 받는다 — 계획 SQL·스크립트 모두 같은 문장이고, 슬롯에는 권한 부여가 없다(WD-1513). */
  @Test
  void roAccountGetsDatabaseLevelSelect() {
    MysqlAccountPlan p = plan(7);
    String grant = "GRANT SELECT ON `GENIA_T7`.* TO `GENIA_T7_RO`@'%'";

    List<String> sqls = p.provisioningSteps().stream().map(ProvisioningStep::sql).toList();
    assertThat(sqls).contains(grant);
    assertThat(sqls.indexOf(grant)).isGreaterThan(sqls.indexOf(createUserOf(p, "GENIA_T7_RO")));
    assertThat(p.script()).contains(grant + ";\n");
    assertThat(MysqlAccountPlan.readOnlyGrantSql("GENIA_T7", "GENIA_T7_RO")).isEqualTo(grant);

    // RO 이외 계정(슬롯)에는 database 수준 SELECT 가 없다.
    assertThat(sqls.stream().filter(q -> q.startsWith("GRANT SELECT"))).containsExactly(grant);
    for (int i = 1; i <= 10; i++) {
      assertThat(p.script()).doesNotContain("TO `GENIA_T7_S" + i + "`");
    }
  }

  private static String createUserOf(MysqlAccountPlan p, String username) {
    return p.provisioningSteps().stream()
        .map(ProvisioningStep::sql)
        .filter(q -> q.startsWith("CREATE USER '" + username + "'@"))
        .findFirst()
        .orElseThrow();
  }

  /** 소유 계정은 database 를 먼저 만든다 — 그 단계부터 소유 계정이 보상(DROP) 대상이 되어 고아 database 가 남지 않는다. */
  @Test
  void 소유_계정은_database_생성_단계에서_보상_대상이_된다() {
    List<ProvisioningStep> steps = plan(7).provisioningSteps();
    assertThat(steps.get(0).createdUsername()).isEqualTo("GENIA_T7");
    assertThat(steps.get(1).createdUsername()).isNull();
    assertThat(steps.get(2).createdUsername()).isNull();
  }

  @Test
  void 보상_문장() {
    MysqlAccountPlan p = plan(7);
    assertThat(p.dropStatements("GENIA_T7"))
        .containsExactly(
            "DROP USER IF EXISTS 'GENIA_T7'@'%'", "DROP DATABASE IF EXISTS `GENIA_T7`");
    assertThat(p.dropStatements("GENIA_T7_RO"))
        .containsExactly("DROP USER IF EXISTS 'GENIA_T7_RO'@'%'");
  }

  @Test
  void script는_비밀번호_평문을_담고_toString은_가린다() {
    MysqlAccountPlan p = plan(7);
    PlannedAccount owner = p.accounts().get(0);

    String script = p.script();
    assertThat(script).contains("CREATE DATABASE `GENIA_T7`;");
    assertThat(script).contains("IDENTIFIED BY '" + owner.password() + "'");
    assertThat(script).contains("-- DROP USER IF EXISTS 'GENIA_T7'@'%';");
    assertThat(owner.toString()).doesNotContain(owner.password());
    assertThat(p.provisioningSteps().get(1).toString()).doesNotContain(owner.password());
  }

  @Test
  void of_따옴표_백슬래시_백틱_공백_비밀번호는_거부한다() {
    for (String pw : new String[] {"pw'x", "pw\\x", "pw`x", "pw x", "pw%x", ""}) {
      List<PlannedAccount> bad = accountsWithPassword(pw);
      assertThatThrownBy(() -> MysqlAccountPlan.of(7, bad))
          .as("비밀번호 %s", pw)
          .isInstanceOf(IllegalArgumentException.class);
    }
    assertThatThrownBy(() -> MysqlAccountPlan.of(7, accountsWithPassword("pw'x")))
        .hasMessageNotContaining("pw'x");
  }

  /** validate_password 용 특수문자 {@code _-.} 는 허용한다. */
  @Test
  void of_밑줄_하이픈_점이_든_비밀번호는_허용한다() {
    MysqlAccountPlan p = MysqlAccountPlan.of(7, accountsWithPassword("Ab1_x-y.Z"));
    assertThat(p.provisioningSteps().get(1).sql()).endsWith("IDENTIFIED BY 'Ab1_x-y.Z'");
  }

  @Test
  void generate_비밀번호는_대소문자_숫자_특수문자를_모두_갖는다() {
    for (PlannedAccount a : plan(7).accounts()) {
      assertThat(a.password()).hasSize(24).matches("^[A-Za-z0-9_.-]{24}$");
      assertThat(a.password()).containsPattern("[A-Z]").containsPattern("[a-z]");
      assertThat(a.password()).containsPattern("[0-9]").containsPattern("[_.-]");
    }
  }

  private static List<PlannedAccount> accountsWithPassword(String password) {
    return DataStoreAccountRole.all().stream()
        .map(r -> new PlannedAccount(r, r.usernameFor(7), password))
        .toList();
  }

  @Test
  void of_계정_목록이_역할_구성과_다르면_거부한다() {
    assertThatThrownBy(() -> MysqlAccountPlan.of(7, List.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
