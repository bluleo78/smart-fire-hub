package com.smartfirehub.dataset;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.exception.DataAccessException;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;

/**
 * V174(WD-1314) — 데이터셋 카테고리 이름을 대소문자 무시로 유일하게 만드는 마이그레이션을 검증한다.
 *
 * <p>Flyway 는 테스트 DB 부팅 때 V174 를 이미 적용했으므로, 먼저 인덱스를 내려 마이그레이션 이전 상태를 만들고 대소문자 변형 행을 심은 뒤 V174 파일
 * 본문을 그대로 재생한다. 마이그레이션은 Flyway 와 같은 소유자(RLS 우회) 권한으로 돌려야 하므로 {@code schemaOwnerDataSource} 를 쓴다.
 */
class DatasetCategoryCaseInsensitiveUniqueMigrationTest extends IntegrationTestBase {

  private static final String INDEX_NAME = "uq_dataset_category_tenant_lower_name";
  private static final String CREATE_INDEX_SQL =
      "CREATE UNIQUE INDEX IF NOT EXISTS "
          + INDEX_NAME
          + " ON dataset_category (tenant_id, lower(name))";
  private static final String MIGRATION_SQL = loadMigrationSql();

  @Autowired private DSLContext dsl;

  @Autowired
  @Qualifier("schemaOwnerDataSource")
  private DataSource schemaOwnerDataSource;

  private DSLContext ownerDsl;
  private long tenantA;
  private long tenantB;
  private Long userId;

  /** 두 테넌트와 데이터셋 생성자 사용자를 만들고, 인덱스를 내려 마이그레이션 이전 상태로 되돌린다. */
  @BeforeEach
  void setUp() {
    ownerDsl = DSL.using(schemaOwnerDataSource, SQLDialect.POSTGRES);
    tenantA = TenantRlsTestSupport.createActiveTenant(dsl, "cat-ci-a");
    tenantB = TenantRlsTestSupport.createActiveTenant(dsl, "cat-ci-b");
    userId = TenantRlsTestSupport.insertUser(dsl, "cat-ci-user");
    ownerDsl.execute("DROP INDEX IF EXISTS " + INDEX_NAME);
  }

  /** 만든 행을 지우고, 인덱스가 없으면 되살려 다른 테스트에 영향을 남기지 않는다. */
  @AfterEach
  void tearDown() {
    ownerDsl.execute("delete from dataset where tenant_id in (?, ?)", tenantA, tenantB);
    ownerDsl.execute("delete from dataset_category where tenant_id in (?, ?)", tenantA, tenantB);
    ownerDsl.execute(CREATE_INDEX_SQL);
    TenantRlsTestSupport.deleteTenants(dsl, tenantA, tenantB);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 클래스패스의 PG V174 마이그레이션 파일 본문을 읽어 재생용 SQL 로 돌려준다. */
  private static String loadMigrationSql() {
    try (InputStream in =
        DatasetCategoryCaseInsensitiveUniqueMigrationTest.class.getResourceAsStream(
            "/db/migration/V174__dataset_category_case_insensitive_unique.sql")) {
      if (in == null) throw new IllegalStateException("V174 마이그레이션 파일을 찾을 수 없다");
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 소유자 권한(RLS 우회)으로 카테고리 한 행을 넣고 생성된 id 를 돌려준다. */
  private long insertCategory(long tenantId, String name) {
    return ownerDsl
        .fetchOne(
            "insert into dataset_category (tenant_id, name) values (?, ?) returning id",
            tenantId,
            name)
        .get(0, Long.class);
  }

  /** 소유자 권한으로 지정한 카테고리를 가리키는 데이터셋 한 건을 넣는다. */
  private void insertDataset(long tenantId, String name, long categoryId) {
    ownerDsl.execute(
        "insert into dataset (tenant_id, name, table_name, category_id, created_by, storage_type, origin_type, security_level_id)"
            + " values (?, ?, ?, ?, ?, 'TABLE', 'SOURCE',"
            + " (select id from security_level where tenant_id = ? and is_default))",
        tenantId,
        name,
        name,
        categoryId,
        userId,
        tenantId);
  }

  @Test
  void 대소문자_변형은_가장_먼저_만든_행으로_합치고_데이터셋을_옮기며_다른_테넌트는_건드리지_않는다() {
    long first = insertCategory(tenantA, "Abc");
    long upper = insertCategory(tenantA, "ABC");
    long lower = insertCategory(tenantA, "abc");
    insertDataset(tenantA, "ds_cat_ci_upper", upper);
    insertDataset(tenantA, "ds_cat_ci_lower", lower);
    long other = insertCategory(tenantB, "Abc");

    ownerDsl.execute(MIGRATION_SQL);

    var rows =
        ownerDsl.fetch(
            "select id, name from dataset_category where tenant_id = ? and lower(name) = 'abc'",
            tenantA);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("id", Long.class)).isEqualTo(first);
    assertThat(rows.get(0).get("name", String.class)).isEqualTo("Abc");

    var categoryIds =
        ownerDsl.fetch(
            "select category_id from dataset where tenant_id = ? and name like 'ds_cat_ci_%'",
            tenantA);
    assertThat(categoryIds).hasSize(2);
    assertThat(categoryIds.getValues(0, Long.class)).containsOnly(first);

    assertThat(
            ownerDsl.fetchValue(
                "select count(*) from dataset_category where id = ? and name = 'Abc'", other))
        .isEqualTo(1L);

    assertThat(
            ownerDsl.fetchValue("select count(*) from pg_indexes where indexname = ?", INDEX_NAME))
        .isEqualTo(1L);
  }

  @Test
  void 앞뒤_공백만_다른_이름도_가장_먼저_만든_행으로_합치고_데이터셋을_옮긴다() {
    long first = insertCategory(tenantA, " Abc");
    long later = insertCategory(tenantA, "abc");
    insertDataset(tenantA, "ds_cat_ci_trim", later);

    ownerDsl.execute(MIGRATION_SQL);

    var ids =
        ownerDsl.fetch(
            "select id from dataset_category where tenant_id = ? and lower(trim(name)) = 'abc'",
            tenantA);
    assertThat(ids.getValues(0, Long.class)).containsExactly(first);
    assertThat(
            ownerDsl.fetchValue(
                "select category_id from dataset where tenant_id = ? and name = 'ds_cat_ci_trim'",
                tenantA))
        .isEqualTo(first);
  }

  @Test
  void 인덱스가_있으면_대소문자만_다른_이름의_삽입을_막는다() {
    insertCategory(tenantA, "Xyz");
    ownerDsl.execute(CREATE_INDEX_SQL);

    assertThatThrownBy(() -> insertCategory(tenantA, "xyz"))
        .isInstanceOf(DataAccessException.class)
        .satisfies(
            e -> {
              SQLException sql = TenantRlsTestSupport.findSqlException(e);
              assertThat((Object) sql).isNotNull();
              assertThat(sql.getSQLState()).isEqualTo("23505");
            });

    // 다른 테넌트의 같은 이름은 허용된다.
    insertCategory(tenantB, "xyz");
  }
}
