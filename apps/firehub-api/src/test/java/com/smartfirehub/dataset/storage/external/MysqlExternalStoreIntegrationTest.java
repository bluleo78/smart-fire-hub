package com.smartfirehub.dataset.storage.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatures;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.DataStoreProvisionMode;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.TenantDataStoreRow;
import com.smartfirehub.dataset.storage.TenantDataStoreStatus;
import com.smartfirehub.dataset.storage.mysql.MysqlAccountPlan;
import com.smartfirehub.dataset.storage.tibero.PlannedAccount;
import com.smartfirehub.dataset.storage.tibero.ProvisioningStep;
import com.smartfirehub.platform.dto.DataStoreSetupRequest;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.platform.service.PlatformAuditRecorder;
import com.smartfirehub.platform.service.TenantDataStoreSetupService;
import com.smartfirehub.support.MysqlTestContainer;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MySQL 외부 저장소의 DBA 연결 테스트·계정 생성·보상·SCRIPT 경로를 실제 MySQL 8.4(Testcontainers)로 확인한다(WD-1510).
 *
 * <p>Docker 를 쓸 수 없으면 건너뛴다(조용한 통과가 아니라 JUnit 의 skipped 로 보고된다). 시험마다 서로 다른 테넌트 id 를 쓰고, 시험이 만든
 * database·계정은 {@link #cleanUp} 이 root 로 모두 지워 시험 순서와 무관하다.
 */
class MysqlExternalStoreIntegrationTest {

  /** 시험별 테넌트 id — 서로 겹치지 않아 순서·병렬과 무관하다. 계정 이름은 {@code GENIA_T{id}[_ROLE]}. */
  private static final long T_TEST_DBA = 74101L;

  private static final long T_PROVISION = 74102L;
  private static final long T_TWICE = 74103L;
  private static final long T_FAIL = 74104L;
  private static final long T_BYSTANDER = 74105L;
  private static final long T_SCRIPT = 74106L;
  private static final long T_SCRIPT_PARTIAL = 74107L;

  private static final List<Long> ALL_TENANTS =
      List.of(T_TEST_DBA, T_PROVISION, T_TWICE, T_FAIL, T_BYSTANDER, T_SCRIPT, T_SCRIPT_PARTIAL);

  /** 권한이 일부뿐인 임시 DBA 계정(시험 2). */
  private static final String LIMITED_DBA = "genia_t4_limited_dba";

  /** 권한을 역할로만 받은 임시 DBA 계정과 그 역할(시험 2 의 관리형 MySQL 모사). */
  private static final String ROLE_DBA = "genia_t4_role_dba";

  private static final String DBA_ROLE = "genia_t4_dba_role";

  private final ExternalDbConnector connector = new JdbcExternalDbConnector();
  private final DataStoreConnectionTester tester = new DataStoreConnectionTester(connector);
  private final ExternalAccountProvisioner provisioner = new ExternalAccountProvisioner(connector);
  private final DataStorePasswordGenerator generator = new DataStorePasswordGenerator();

  private boolean dockerAvailable;

  @BeforeEach
  void setUp() {
    dockerAvailable = MysqlTestContainer.dockerAvailable();
    org.junit.jupiter.api.Assumptions.assumeTrue(dockerAvailable, "Docker 를 쓸 수 없어 건너뜀");
    // 앞선 실행이 남긴 것이 있어도 같은 id 로 다시 시험할 수 있게 시작 전에도 정리한다.
    cleanUp();
  }

  @AfterEach
  void tearDown() {
    if (dockerAvailable) {
      cleanUp();
    }
  }

  // ===== 1·2. 연결 테스트 =====

  @Test
  void testDba_root는_버전을_돌려주고_부족한_권한이_없다() {
    ConnectionTestResult res = testDbaAs(MysqlTestContainer.dbaUser(), dbaPassword());

    assertThat(res.ok()).isTrue();
    assertThat(res.serverVersion()).contains("8.4");
    assertThat(res.missingPrivileges()).isEmpty();
  }

  @Test
  void testDba_권한이_일부뿐인_사용자는_나머지_필수_권한이_부족하다() throws Exception {
    String password = generator.generate();
    try (Connection root = MysqlTestContainer.openDba();
        Statement st = root.createStatement()) {
      st.execute("CREATE USER '" + LIMITED_DBA + "'@'%' IDENTIFIED BY '" + password + "'");
      st.execute("GRANT CREATE USER, CREATE ON *.* TO '" + LIMITED_DBA + "'@'%'");
    }

    ConnectionTestResult res = testDbaAs(LIMITED_DBA, password);

    assertThat(res.ok()).isFalse();
    // CREATE USER·CREATE 만 있으므로, 프로비저닝이 쓰는 나머지(DROP·GRANT OPTION·database 권한 전부)가 부족하다.
    assertThat(res.missingPrivileges())
        .containsExactlyElementsOf(
            MysqlAccountPlan.REQUIRED_DBA_PRIVILEGES.stream()
                .filter(p -> !p.equals("CREATE USER") && !p.equals("CREATE"))
                .toList());
    assertThat(res.message()).contains("DROP", "GRANT OPTION", "SELECT");
  }

  /**
   * DBA 권한을 역할로만 받은 계정(관리형 MySQL 모사)은 활성 역할을 펼쳐 읽어 「부족」이 아니라 충분으로 판정된다. 그리고 그 권한으로 실제 프로비저닝이 성공한다 —
   * 연결 테스트의 필수 권한이 프로비저닝의 실제 요구와 같다는 증거다.
   */
  @Test
  void testDba_권한을_역할로_받은_DBA는_충분하고_실제_프로비저닝도_성공한다() throws Exception {
    String password = generator.generate();
    try (Connection root = MysqlTestContainer.openDba();
        Statement st = root.createStatement()) {
      st.execute("CREATE ROLE '" + DBA_ROLE + "'");
      st.execute("GRANT ALL PRIVILEGES ON *.* TO '" + DBA_ROLE + "' WITH GRANT OPTION");
      st.execute("CREATE USER '" + ROLE_DBA + "'@'%' IDENTIFIED BY '" + password + "'");
      st.execute("GRANT '" + DBA_ROLE + "' TO '" + ROLE_DBA + "'@'%'");
      st.execute("SET DEFAULT ROLE '" + DBA_ROLE + "' TO '" + ROLE_DBA + "'@'%'");
    }

    ConnectionTestResult res = testDbaAs(ROLE_DBA, password);

    assertThat(res.ok()).as(res.message()).isTrue();
    assertThat(res.missingPrivileges()).isEmpty();

    MysqlAccountPlan plan = MysqlAccountPlan.generate(T_TEST_DBA, generator);
    List<String> created =
        provisioner.provision(MysqlTestContainer.dbaTarget(), ROLE_DBA, password, plan);
    assertThat(created).hasSize(12);
  }

  /** 요청에 database 로 존재하지 않는 값을 실어도 DBA 접속은 서버에만 붙으므로 성공한다. */
  @Test
  void testDba_존재하지_않는_database를_요청해도_서버에만_붙어_성공한다() {
    ExternalDbTarget requested = MysqlTestContainer.dbaTarget().withDatabase("no_such_database");

    ConnectionTestResult res =
        tester.testDba(requested, MysqlTestContainer.dbaUser(), dbaPassword());

    assertThat(res.ok()).isTrue();
  }

  // ===== 3. 계정 생성 =====

  @Test
  void provision_database와_12개_계정을_만들고_소유_계정은_테이블을_만들_수_있다() throws Exception {
    MysqlAccountPlan plan = MysqlAccountPlan.generate(T_PROVISION, generator);

    List<String> created =
        provisioner.provision(
            MysqlTestContainer.dbaTarget(), MysqlTestContainer.dbaUser(), dbaPassword(), plan);

    assertThat(created).hasSize(12);
    String schema = "GENIA_T" + T_PROVISION;
    assertThat(plan.schemaName()).isEqualTo(schema);
    assertThat(existingUsers(plan)).containsExactlyInAnyOrderElementsOf(usernames(plan));
    assertThat(databaseExists(schema)).isTrue();

    PlannedAccount owner = account(plan, DataStoreAccountRole.OWNER);
    try (Connection c = open(targetFor(schema), owner);
        Statement st = c.createStatement()) {
      st.execute("CREATE TABLE owner_made (id INT PRIMARY KEY)");
      st.execute("INSERT INTO owner_made VALUES (1)");
    }

    PlannedAccount ro = account(plan, DataStoreAccountRole.RO);
    // 소유 계정은 WITH GRANT OPTION 으로 만들어졌으므로 자기 테이블의 SELECT 를 RO 에 줄 수 있다.
    try (Connection c = open(targetFor(schema), owner);
        Statement st = c.createStatement()) {
      st.execute("GRANT SELECT ON `" + schema + "`.owner_made TO '" + ro.username() + "'@'%'");
    }
    try (Connection c = open(MysqlTestContainer.dbaTarget(), ro);
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM `" + schema + "`.owner_made")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getInt(1)).isEqualTo(1);
    }
    try (Connection c = open(MysqlTestContainer.dbaTarget(), ro);
        Statement st = c.createStatement()) {
      try (ResultSet rs = st.executeQuery("SELECT 1")) {
        assertThat(rs.next()).isTrue();
      }
      // RO 는 접속만 된다 — 소유자가 개별로 GRANT 하기 전에는 스키마에 아무것도 못 한다.
      assertThatThrownBy(() -> st.execute("CREATE TABLE `" + schema + "`.ro_made (id INT)"))
          .isInstanceOf(SQLException.class);
    }

    // 12개 계정 전부가 계획된 비밀번호로 접속된다.
    List<AccountCheck> checks =
        tester.verifyAccounts(MysqlTestContainer.dbaTarget(), schema, plan.accounts());
    assertThat(checks).hasSize(12).allSatisfy(ch -> assertThat(ch.ok()).as(ch.message()).isTrue());
  }

  // ===== 4. 같은 테넌트 재생성 =====

  @Test
  void provision_같은_테넌트를_한_번_더_만들면_시작_전에_거절되고_아무것도_바뀌지_않는다() throws Exception {
    MysqlAccountPlan first = MysqlAccountPlan.generate(T_TWICE, generator);
    provisioner.provision(
        MysqlTestContainer.dbaTarget(), MysqlTestContainer.dbaUser(), dbaPassword(), first);
    String schema = first.schemaName();
    PlannedAccount owner = account(first, DataStoreAccountRole.OWNER);
    try (Connection c = open(targetFor(schema), owner);
        Statement st = c.createStatement()) {
      st.execute("CREATE TABLE keep_me (id INT PRIMARY KEY)");
      st.execute("INSERT INTO keep_me VALUES (7)");
    }

    MysqlAccountPlan second = MysqlAccountPlan.generate(T_TWICE, generator);
    assertThatThrownBy(
            () ->
                provisioner.provision(
                    MysqlTestContainer.dbaTarget(),
                    MysqlTestContainer.dbaUser(),
                    dbaPassword(),
                    second))
        .isInstanceOf(DataStoreProvisioningException.class)
        .hasMessageContaining("이미 존재하는 계정")
        .hasMessageContaining(schema);

    // 처음 만든 계정·database·데이터가 그대로이고 비밀번호도 바뀌지 않았다.
    assertThat(existingUsers(first)).containsExactlyInAnyOrderElementsOf(usernames(first));
    assertThat(databaseExists(schema)).isTrue();
    try (Connection c = open(targetFor(schema), owner);
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT id FROM keep_me")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getInt(1)).isEqualTo(7);
    }
  }

  // ===== 5. 중간 단계 실패 보상 =====

  @Test
  void provision_중간_단계가_실패하면_이번_실행이_만든_것만_지우고_다른_테넌트는_남긴다() throws Exception {
    // 먼저 다른 테넌트를 온전히 만들고 데이터를 넣어 둔다 — 보상이 이것을 건드리면 안 된다.
    MysqlAccountPlan bystander = MysqlAccountPlan.generate(T_BYSTANDER, generator);
    provisioner.provision(
        MysqlTestContainer.dbaTarget(), MysqlTestContainer.dbaUser(), dbaPassword(), bystander);
    PlannedAccount bystanderOwner = account(bystander, DataStoreAccountRole.OWNER);
    try (Connection c = open(targetFor(bystander.schemaName()), bystanderOwner);
        Statement st = c.createStatement()) {
      st.execute("CREATE TABLE precious (id INT PRIMARY KEY)");
      st.execute("INSERT INTO precious VALUES (1)");
    }

    // 슬롯 S5 계정 생성 단계를 잘못된 SQL 로 바꾼다 — 소유 database·계정·RO·S1..S4 가 만들어진 뒤 실패한다.
    MysqlAccountPlan real = MysqlAccountPlan.generate(T_FAIL, generator);
    String brokenStepDescription = "GENIA_T" + T_FAIL + "_S5 계정 생성";
    ExternalAccountPlan failing = new BrokenStepPlan(real, brokenStepDescription);

    assertThatThrownBy(
            () ->
                provisioner.provision(
                    MysqlTestContainer.dbaTarget(),
                    MysqlTestContainer.dbaUser(),
                    dbaPassword(),
                    failing))
        .isInstanceOf(DataStoreProvisioningException.class)
        .hasMessageContaining(brokenStepDescription);

    // 이번 실행이 만든 database·계정은 하나도 남지 않는다.
    assertThat(existingUsers(real)).isEmpty();
    assertThat(databaseExists(real.schemaName())).isFalse();
    // 다른 테넌트의 database·계정·데이터는 그대로다.
    assertThat(existingUsers(bystander)).containsExactlyInAnyOrderElementsOf(usernames(bystander));
    assertThat(databaseExists(bystander.schemaName())).isTrue();
    try (Connection c = open(targetFor(bystander.schemaName()), bystanderOwner);
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM precious")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getInt(1)).isEqualTo(1);
    }
  }

  // ===== 6. SCRIPT 모드 =====

  /** SCRIPT 모드가 돌려준 스크립트가 MySQL 문법이고, 그대로 DBA 가 실행하면 계정이 생기며, 재발급 스크립트도 같다. */
  @Test
  void script_모드는_MySQL_스크립트를_돌려주고_실제로_실행된다() throws Exception {
    TenantDataStoreRepository repository = mock(TenantDataStoreRepository.class);
    PlatformTenantRepository tenantRepository = mock(PlatformTenantRepository.class);
    EncryptionService encryption = mock(EncryptionService.class);
    when(encryption.encrypt(any())).thenAnswer(i -> "enc:" + i.getArgument(0));
    TenantDataStoreSetupService service =
        new TenantDataStoreSetupService(
            repository,
            mock(DataStoreFeatures.class),
            generator,
            encryption,
            provisioner,
            tenantRepository,
            mock(PlatformAuditRecorder.class),
            tester,
            mock(DataStoreResolver.class),
            new TransactionTemplate(mock(PlatformTransactionManager.class)));
    DataStoreTarget req = new DataStoreTarget();

    String script =
        service
            .setUp(
                T_SCRIPT,
                new DataStoreSetupRequest(
                    DataStoreBackend.MYSQL,
                    req.host,
                    req.port,
                    "mysql",
                    null,
                    DataStoreProvisionMode.SCRIPT,
                    null))
            .setupScript()
            .orElseThrow();

    assertThat(script)
        .contains("CREATE DATABASE `GENIA_T" + T_SCRIPT + "`", "CREATE USER", "GRANT");
    verify(repository).insert(any(TenantDataStoreRow.class), any());

    // 스크립트를 DBA 가 그대로 실행하면 12개 계정과 database 가 생긴다.
    runScript(script);
    assertThat(databaseExists("GENIA_T" + T_SCRIPT)).isTrue();
    assertThat(existingUsersByTenant(T_SCRIPT)).hasSize(12);

    // 재발급(reissueScript)도 MySQL 계획의 스크립트를 낸다.
    when(tenantRepository.existsById(T_SCRIPT)).thenReturn(true);
    when(repository.find(T_SCRIPT))
        .thenReturn(
            Optional.of(
                new TenantDataStoreRow(
                    T_SCRIPT,
                    DataStoreBackend.MYSQL,
                    req.host,
                    req.port,
                    "mysql",
                    "GENIA_T" + T_SCRIPT,
                    null,
                    DataStoreProvisionMode.SCRIPT,
                    TenantDataStoreStatus.PENDING)));
    String reissued = service.reissueScript(T_SCRIPT, 1L).script();
    assertThat(reissued)
        .contains("CREATE DATABASE `GENIA_T" + T_SCRIPT + "`", "CREATE USER", "GRANT");
  }

  /**
   * SCRIPT 모드에서 스크립트가 일부만 실행되면 소유 계정 검증이 실패한다 — database 가 없을 때도, database 는 있지만 GRANT 가 빠졌을
   * 때도(서버에만 붙는 검증이었다면 READY 가 될 수 있었다). 빠진 문장을 모두 실행하면 통과한다.
   */
  @Test
  void script_database나_GRANT가_빠지면_소유_계정_검증이_실패한다() throws Exception {
    MysqlAccountPlan plan = MysqlAccountPlan.generate(T_SCRIPT_PARTIAL, generator);
    List<String> accountsOnly = new java.util.ArrayList<>();
    String createDatabase = null;
    String grant = null;
    for (var step : plan.provisioningSteps()) {
      if (step.description().contains("데이터베이스 생성")) {
        createDatabase = step.sql();
      } else if (step.description().contains("권한 부여")) {
        grant = step.sql();
      } else {
        accountsOnly.add(step.sql());
      }
    }

    // 1) 계정만 있고 database·GRANT 가 없다.
    runStatements(accountsOnly);
    assertOwnerCheck(plan, false);

    // 2) database 는 만들었지만 GRANT 가 없다 — 소유 계정에 그 database 권한이 없어 접속이 거절된다.
    runStatements(List.of(createDatabase));
    assertOwnerCheck(plan, false);

    // 3) GRANT 까지 실행하면 12개 모두 통과한다.
    runStatements(List.of(grant));
    assertOwnerCheck(plan, true);
  }

  /** 12개 검증 결과를 받아 소유 계정(첫 항목)이 기대대로인지, 나머지 11개는 늘 통과하는지 확인한다. */
  private void assertOwnerCheck(MysqlAccountPlan plan, boolean ownerOk) {
    List<AccountCheck> checks =
        tester.verifyAccounts(MysqlTestContainer.dbaTarget(), plan.schemaName(), plan.accounts());
    assertThat(checks).hasSize(12);
    assertThat(checks.get(0).ok()).as(checks.get(0).message()).isEqualTo(ownerOk);
    assertThat(checks.subList(1, 12))
        .allSatisfy(ch -> assertThat(ch.ok()).as(ch.message()).isTrue());
  }

  // ===== 도우미 =====

  /** DBA 로 주어진 문장들을 차례로 실행한다. */
  private void runStatements(List<String> statements) throws SQLException {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      for (String sql : statements) {
        st.execute(sql);
      }
    }
  }

  /** 컨테이너의 호스트·포트. */
  private static final class DataStoreTarget {
    final String host = MysqlTestContainer.dbaTarget().host();
    final int port = MysqlTestContainer.dbaTarget().port();
  }

  private static String dbaPassword() {
    return MysqlTestContainer.dbaPassword();
  }

  private ConnectionTestResult testDbaAs(String user, String password) {
    return tester.testDba(MysqlTestContainer.dbaTarget(), user, password);
  }

  /** 서버에는 붙되 특정 database 를 지정한 대상(소유 계정 접속용). */
  private static ExternalDbTarget targetFor(String database) {
    return MysqlTestContainer.dbaTarget().withDatabase(database);
  }

  private Connection open(ExternalDbTarget target, PlannedAccount account) throws Exception {
    return connector.open(target, account.username(), account.password());
  }

  private static PlannedAccount account(MysqlAccountPlan plan, DataStoreAccountRole role) {
    return plan.accounts().stream().filter(a -> a.role() == role).findFirst().orElseThrow();
  }

  private static List<String> usernames(MysqlAccountPlan plan) {
    return plan.accounts().stream().map(PlannedAccount::username).toList();
  }

  /** 계획의 계정 이름 중 서버({@code mysql.user})에 실제로 있는 것. */
  private Set<String> existingUsers(MysqlAccountPlan plan) throws SQLException {
    return usersNamed(usernames(plan));
  }

  private Set<String> existingUsersByTenant(long tenantId) throws SQLException {
    List<String> names = new ArrayList<>();
    for (DataStoreAccountRole role : DataStoreAccountRole.all()) {
      names.add(role.usernameFor(tenantId));
    }
    return usersNamed(names);
  }

  private Set<String> usersNamed(List<String> names) throws SQLException {
    String in = String.join(", ", java.util.Collections.nCopies(names.size(), "?"));
    Set<String> found = new HashSet<>();
    try (Connection c = MysqlTestContainer.openDba();
        PreparedStatement ps =
            c.prepareStatement("SELECT User FROM mysql.user WHERE User IN (" + in + ")")) {
      for (int i = 0; i < names.size(); i++) {
        ps.setString(i + 1, names.get(i));
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          found.add(rs.getString(1));
        }
      }
    }
    return found;
  }

  private boolean databaseExists(String name) throws SQLException {
    try (Connection c = MysqlTestContainer.openDba();
        PreparedStatement ps =
            c.prepareStatement(
                "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?")) {
      ps.setString(1, name);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        return rs.getInt(1) > 0;
      }
    }
  }

  /** 스크립트에서 주석 줄을 빼고 문장별로 DBA 로 실행한다. */
  private void runScript(String script) throws SQLException {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      for (String raw : script.split(";\n")) {
        String sql =
            raw.lines().filter(l -> !l.startsWith("--")).reduce("", (a, b) -> a + b + "\n").strip();
        if (!sql.isEmpty()) {
          st.execute(sql);
        }
      }
    }
  }

  /** 이 클래스가 만들었을 수 있는 모든 database·계정을 root 로 지운다(없어도 무방). */
  private void cleanUp() {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      for (long tenantId : ALL_TENANTS) {
        for (DataStoreAccountRole role : DataStoreAccountRole.all()) {
          st.execute("DROP USER IF EXISTS '" + role.usernameFor(tenantId) + "'@'%'");
        }
        st.execute(
            "DROP DATABASE IF EXISTS `" + DataStoreAccountRole.OWNER.usernameFor(tenantId) + "`");
      }
      st.execute("DROP USER IF EXISTS '" + LIMITED_DBA + "'@'%'");
      st.execute("DROP USER IF EXISTS '" + ROLE_DBA + "'@'%'");
      st.execute("DROP ROLE IF EXISTS '" + DBA_ROLE + "'");
    } catch (SQLException e) {
      throw new IllegalStateException("MySQL 시험 데이터 정리 실패: " + e.getMessage(), e);
    }
  }

  /** 지정한 단계의 SQL 만 문법 오류로 바꾸는 계획 — 나머지는 실제 계획에 위임한다. */
  private record BrokenStepPlan(MysqlAccountPlan delegate, String brokenDescription)
      implements ExternalAccountPlan {

    @Override
    public List<PlannedAccount> accounts() {
      return delegate.accounts();
    }

    @Override
    public List<ProvisioningStep> provisioningSteps() {
      return delegate.provisioningSteps().stream()
          .map(
              step ->
                  step.description().equals(brokenDescription)
                      ? new ProvisioningStep(
                          step.description(), "THIS IS NOT SQL", step.createdUsername())
                      : step)
          .toList();
    }

    @Override
    public List<String> dropStatements(String username) {
      return delegate.dropStatements(username);
    }

    @Override
    public String schemaName() {
      return delegate.schemaName();
    }

    @Override
    public String tablespace() {
      return delegate.tablespace();
    }

    @Override
    public String script() {
      return delegate.script();
    }
  }
}
