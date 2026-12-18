package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.DataStoreProvisionMode;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.TenantDataStoreRow;
import com.smartfirehub.dataset.storage.TenantDataStoreStatus;
import com.smartfirehub.dataset.storage.external.ExternalAccountProvisioner;
import com.smartfirehub.dataset.storage.external.ExternalDbTarget;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.tibero.PlannedAccount;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;
import org.jooq.DSLContext;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MySQL 저장소 시험의 공용 환경(WD-1511). {@code TiberoTestEnvironment} 를 본뜬다.
 *
 * <p>{@link MysqlTestContainer} 의 DBA(root)로 시험 전용 테넌트의 MySQL 계정 12개와 소유 database 를 만들고 지운다. 공유
 * 컨테이너의 다른 시험이 쓰는 테넌트와 겹치지 않도록 예약 대역 id 를 쓴다. 정리는 항상 이 시험이 만든 계정·테넌트로만 한정한다.
 */
public final class MysqlTestEnvironment {

  private MysqlTestEnvironment() {}

  /** 시험 컬럼 요청 — NULL 허용·색인 없음·PK 아님. */
  public static DatasetColumnRequest col(String name, String type, Integer maxLength) {
    return new DatasetColumnRequest(name, name, type, maxLength, true, false, null, false);
  }

  /** 길이 없는 시험 컬럼 요청. */
  public static DatasetColumnRequest col(String name, String type) {
    return col(name, type, null);
  }

  /** 준비된 시험 테넌트와 그 MySQL 계정. 정리에 필요한 협력 객체를 함께 들고 있다. */
  public static final class Provisioned {
    public final long tenantId;
    public final String schema;
    private final MysqlAccountPlan plan;
    private final ExternalAccountProvisioner provisioner;
    private final ExternalStoreConnections connections;
    private final DSLContext dsl;
    private final TransactionTemplate tx;

    private Provisioned(
        long tenantId,
        MysqlAccountPlan plan,
        ExternalAccountProvisioner provisioner,
        ExternalStoreConnections connections,
        DSLContext dsl,
        TransactionTemplate tx) {
      this.tenantId = tenantId;
      this.schema = plan.schemaName();
      this.plan = plan;
      this.provisioner = provisioner;
      this.connections = connections;
      this.dsl = dsl;
      this.tx = tx;
    }

    // ---------- DBA 접속 확인 헬퍼 — 시험 대상 코드와 독립적으로 물리 결과를 본다 ----------

    /** 이 테넌트 database 의 테이블을 인용한 이름({@code `스키마`.`테이블`}). */
    public String qualified(String table) {
      return MysqlNames.qualified(schema, table);
    }

    /** DBA 접속으로 문장을 실행한다. */
    public void dba(String sql) {
      try (Connection c = MysqlTestContainer.openDba();
          Statement st = c.createStatement()) {
        st.execute(sql);
      } catch (SQLException e) {
        throw new IllegalStateException(e);
      }
    }

    /** DBA 접속으로 조회해 첫 열을 문자열 목록으로 모은다. */
    public List<String> dbaQuery(String sql, String... params) {
      try (Connection c = MysqlTestContainer.openDba();
          PreparedStatement ps = c.prepareStatement(sql)) {
        for (int i = 0; i < params.length; i++) {
          ps.setString(i + 1, params[i]);
        }
        List<String> out = new ArrayList<>();
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            out.add(rs.getString(1));
          }
        }
        return out;
      } catch (SQLException e) {
        throw new IllegalStateException(e);
      }
    }

    /** 이 테넌트 database 에 그 이름의 테이블이 있는지. */
    public boolean tableExists(String table) {
      return !dbaQuery(
              "SELECT TABLE_NAME FROM information_schema.TABLES"
                  + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
              schema,
              table)
          .isEmpty();
    }

    /**
     * InnoDB 테이블 식별자(TABLE_ID) — 표가 DROP·RENAME 맞바꿈으로 새로 만들어지면 바뀌고, DELETE·INSERT 로 비우고 다시 채우는 같은
     * 표는 그대로다. CREATE_TIME(초 단위)과 달리 같은 초 안에서도 구분된다. 테이블이 없으면 null.
     */
    public String tableId(String table) {
      List<String> ids =
          dbaQuery(
              "SELECT TABLE_ID FROM information_schema.INNODB_TABLES WHERE NAME = CONCAT(?, '/',"
                  + " ?)",
              schema,
              table);
      return ids.isEmpty() ? null : ids.get(0);
    }

    /** 컬럼 이름 → COLUMN_TYPE(소문자) 를 컬럼 순서(ORDINAL_POSITION)대로. 테이블이 없으면 빈 맵. */
    public Map<String, String> columnTypes(String table) {
      Map<String, String> out = new LinkedHashMap<>();
      try (Connection c = MysqlTestContainer.openDba();
          PreparedStatement ps =
              c.prepareStatement(
                  "SELECT COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS"
                      + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION")) {
        ps.setString(1, schema);
        ps.setString(2, table);
        try (ResultSet rs = ps.executeQuery()) {
          while (rs.next()) {
            out.put(rs.getString(1), rs.getString(2).toLowerCase(Locale.ROOT));
          }
        }
      } catch (SQLException e) {
        throw new IllegalStateException(e);
      }
      return out;
    }

    /** 컬럼 하나의 COLUMN_TYPE(소문자). 컬럼이 없으면 null. */
    public String columnType(String table, String column) {
      return columnTypes(table).get(column);
    }

    /** 컬럼의 IS_NULLABLE('YES'/'NO'). */
    public String isNullable(String table, String column) {
      return dbaQuery(
              "SELECT IS_NULLABLE FROM information_schema.COLUMNS"
                  + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?",
              schema,
              table,
              column)
          .get(0);
    }

    /** 색인의 키 표현(일반 열은 열 이름, 함수 키 부분은 EXPRESSION)을 SEQ 순으로. 색인이 없으면 빈 목록. */
    public List<String> indexKeys(String table, String index) {
      return dbaQuery(
          "SELECT COALESCE(COLUMN_NAME, EXPRESSION) FROM information_schema.STATISTICS"
              + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?"
              + " ORDER BY SEQ_IN_INDEX",
          schema,
          table,
          index);
    }

    /** 이 테넌트 database 에 그 이름의 색인이 있는지. */
    public boolean indexExists(String table, String index) {
      return !indexKeys(table, index).isEmpty();
    }

    /**
     * 정리: 풀 닫기 → 계정·database 삭제 → 테넌트(저장소 행 포함) 삭제. 앞 단계가 실패해도 뒤 단계는 반드시 실행한다.
     *
     * <p>풀을 먼저 닫는 이유는 접속 중인 세션이 DROP 을 막는 일이 없게 하기 위해서다.
     */
    public void close() {
      close(true);
    }

    /**
     * @param dropAccounts false 면 MySQL 계정은 건드리지 않고 테넌트만 지운다 — 프로비저닝이 「이미 있는 계정」으로 거절된 경우 그 계정은 우리가
     *     만든 것이 아니므로 절대 지우면 안 된다.
     */
    void close(boolean dropAccounts) {
      try {
        try {
          connections.closeAll();
        } finally {
          if (dropAccounts) {
            ExternalDbTarget target = MysqlTestContainer.dbaTarget();
            provisioner.dropAccounts(
                target,
                MysqlTestContainer.dbaUser(),
                MysqlTestContainer.dbaPassword(),
                plan,
                plan.accounts().stream().map(PlannedAccount::username).toList().reversed());
          }
        }
      } finally {
        // 계정 삭제를 시도한 뒤에만(또는 지우지 않기로 한 경우) 테넌트 행을 지운다.
        TenantRlsTestSupport.deleteProvisionedTenantCascade(dsl, tx, tenantId);
      }
    }
  }

  /**
   * 전용 테넌트를 만들고 MySQL 계정을 프로비저닝해 READY 행을 넣는다.
   *
   * <p>순서: 풀 비우기 → 예약 대역 id 로 테넌트 생성 → 계정 생성(이미 있는 계정이 있으면 이름을 담아 거절 — 기존 계정은 절대 지우지 않는다) → 암호화한
   * 비밀번호와 함께 READY 행 저장. 계정 생성 뒤 실패하면 우리가 만든 것만 되돌리고 예외를 던진다.
   */
  public static Provisioned provision(
      DSLContext dsl,
      TransactionTemplate tx,
      TenantDataStoreRepository storeRepository,
      ExternalAccountProvisioner provisioner,
      ExternalStoreConnections connections,
      EncryptionService encryption,
      DataStorePasswordGenerator passwordGenerator) {
    ExternalDbTarget dba = MysqlTestContainer.dbaTarget();
    connections.closeAll();

    long tenantId = 900_000_000L + ThreadLocalRandom.current().nextLong(1_000_000L);
    TenantRlsTestSupport.insertActiveTenant(dsl, tenantId);
    MysqlAccountPlan plan = MysqlAccountPlan.generate(tenantId, passwordGenerator);
    Provisioned provisioned = new Provisioned(tenantId, plan, provisioner, connections, dsl, tx);
    try {
      provisioner.provision(
          dba, MysqlTestContainer.dbaUser(), MysqlTestContainer.dbaPassword(), plan);
    } catch (RuntimeException refused) {
      // 같은 이름 계정이 이미 있으면 프로비저너가 거절한다 — 그 계정은 우리가 만든 것이 아니므로 지우지 않고 테넌트만 정리한다.
      try {
        provisioned.close(false);
      } catch (RuntimeException suppressed) {
        refused.addSuppressed(suppressed);
      }
      throw new IllegalStateException(
          "시험 테넌트 " + tenantId + " 의 MySQL 계정을 만들지 못했습니다: " + refused.getMessage(), refused);
    }

    // 여기부터는 이 시험이 만든 계정이므로 실패하면 계정까지 지운다.
    try {
      List<StoredAccount> accounts = new ArrayList<>();
      for (PlannedAccount a : plan.accounts()) {
        accounts.add(new StoredAccount(a.role(), a.username(), encryption.encrypt(a.password())));
      }
      // MySQL 은 database 가 곧 스키마라 접속 database 는 비우고 테이블스페이스는 쓰지 않는다.
      TenantDataStoreRow row =
          new TenantDataStoreRow(
              tenantId,
              DataStoreBackend.MYSQL,
              dba.host(),
              dba.port(),
              "",
              plan.schemaName(),
              null,
              DataStoreProvisionMode.DBA_AUTO,
              TenantDataStoreStatus.READY);
      tx.executeWithoutResult(s -> storeRepository.insert(row, accounts));
      return provisioned;
    } catch (RuntimeException e) {
      try {
        provisioned.close();
      } catch (RuntimeException suppressed) {
        e.addSuppressed(suppressed);
      }
      throw e;
    }
  }
}
