package com.smartfirehub.dbexecutor.support;

import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.smartfirehub.dbexecutor.store.StoreDescriptor;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;

/**
 * MySQL 실서버(컨테이너) 시험용 전용 테넌트 — api {@code MysqlAccountPlan} 모양을 그대로 따른다: database {@code
 * GENIA_T<id>}, 소유 계정 {@code GENIA_T<id>}(그 database 의 {@code GRANT ALL}), 읽기 전용 {@code
 * GENIA_T<id>_RO}(database 전체 {@code GRANT SELECT}), 슬롯 {@code GENIA_T<id>_S<k>}({@link
 * #createSlot} 은 계정만 만들고 권한은 {@link #grantSlot} 로 테이블마다 준다 — api 도 슬롯 권한은 테이블 단위로 뒤에 붙인다).
 *
 * <p>Docker 가 없으면 {@link #open()} 이 시험을 건너뛴다. {@link #close()} 는 만든 database·계정만 지우고, 각 단계가 서로
 * 독립적으로 돈다.
 */
public final class MysqlLiveAccount implements AutoCloseable {

  private final long tenantId;
  private final String schema;
  private final String ownerPassword = password();
  private final String roPassword = password();
  private final TreeMap<Integer, String> slotPasswords = new TreeMap<>();
  private final List<AutoCloseable> beforeDrop = new ArrayList<>();

  private MysqlLiveAccount(long tenantId) {
    this.tenantId = tenantId;
    this.schema = "GENIA_T" + tenantId;
  }

  /** 무작위 비밀번호(소스에 고정값을 두지 않는다). */
  private static String password() {
    return "Pw" + UUID.randomUUID().toString().replace("-", "");
  }

  /** Docker 가 없으면 건너뛰고, 있으면 database 와 소유·읽기 전용 계정을 만든다. 중간에 실패하면 만든 것을 치우고 던진다. */
  public static MysqlLiveAccount open() throws Exception {
    assumeTrue(MysqlTestContainer.dockerAvailable(), "Docker 없음 — MySQL 컨테이너 시험을 건너뜀");
    // api 계약 시험과 같은 예약 대역 + 무작위. 컨테이너가 시험마다 새로 뜨므로 충돌은 사실상 없다.
    MysqlLiveAccount a =
        new MysqlLiveAccount(900_000_000L + ThreadLocalRandom.current().nextInt(99_000_000));
    try {
      a.provision();
      return a;
    } catch (Exception e) {
      a.close();
      throw e;
    }
  }

  private void provision() throws SQLException {
    dba(
        "CREATE DATABASE `" + schema + "`",
        "CREATE USER '" + schema + "'@'%' IDENTIFIED BY '" + ownerPassword + "'",
        "GRANT ALL PRIVILEGES ON `" + schema + "`.* TO '" + schema + "'@'%'",
        "CREATE USER '" + schema + "_RO'@'%' IDENTIFIED BY '" + roPassword + "'",
        "GRANT SELECT ON `" + schema + "`.* TO '" + schema + "_RO'@'%'");
  }

  /** DBA 로 문장들을 차례로 실행한다. */
  public void dba(String... sqls) throws SQLException {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      for (String sql : sqls) {
        st.execute(sql);
      }
    }
  }

  public long tenantId() {
    return tenantId;
  }

  /** database 이름 = 스키마 이름 = 소유 계정 이름. */
  public String schema() {
    return schema;
  }

  /** 슬롯 k 계정만 만든다(권한 없음). */
  public void createSlot(int k) throws SQLException {
    String pw = password();
    dba("CREATE USER '" + schema + "_S" + k + "'@'%' IDENTIFIED BY '" + pw + "'");
    slotPasswords.put(k, pw);
  }

  /** 슬롯 k 에 테이블 하나의 SELECT 만 준다(테이블은 먼저 있어야 한다). */
  public void grantSlot(int k, String table) throws SQLException {
    dba("GRANT SELECT ON `" + schema + "`.`" + table + "` TO '" + schema + "_S" + k + "'@'%'");
  }

  /** database 를 지우기 전에 닫을 것(풀 등)을 등록한다. */
  public void closeBeforeDrop(AutoCloseable c) {
    beforeDrop.add(c);
  }

  private StoreDescriptor descriptor(boolean withSlots) {
    List<StoreDescriptor.SlotAccount> slots = new ArrayList<>();
    if (withSlots) {
      slotPasswords.forEach(
          (k, pw) -> slots.add(new StoreDescriptor.SlotAccount(k, schema + "_S" + k, pw)));
    }
    return new StoreDescriptor(
        tenantId,
        "MYSQL",
        MysqlTestContainer.host(),
        MysqlTestContainer.port(),
        schema,
        schema,
        new StoreDescriptor.Account(schema, ownerPassword),
        new StoreDescriptor.Account(schema + "_RO", roPassword),
        withSlots ? slots : null,
        0L);
  }

  /** 소유·RO 계정만 담은 기술자. */
  public StoreDescriptor descriptor() {
    return descriptor(false);
  }

  /** 지금까지 만든 슬롯 계정까지 담은 기술자. */
  public StoreDescriptor descriptorWithSlots() {
    return descriptor(true);
  }

  /** 등록한 것을 닫고 database·계정을 지운다. 한 단계가 실패해도 다음 단계는 계속한다. */
  @Override
  public void close() {
    for (AutoCloseable c : beforeDrop) {
      try {
        c.close();
      } catch (Exception ignored) {
        // 정리 단계 — 다음 단계가 계속 돌아야 한다.
      }
    }
    List<String> sqls = new ArrayList<>();
    sqls.add("DROP DATABASE IF EXISTS `" + schema + "`");
    sqls.add("DROP USER IF EXISTS '" + schema + "'@'%'");
    sqls.add("DROP USER IF EXISTS '" + schema + "_RO'@'%'");
    for (int k : slotPasswords.keySet()) {
      sqls.add("DROP USER IF EXISTS '" + schema + "_S" + k + "'@'%'");
    }
    for (String sql : sqls) {
      try {
        dba(sql);
      } catch (Exception ignored) {
        // 정리 단계 — 다음 단계가 계속 돌아야 한다.
      }
    }
  }
}
