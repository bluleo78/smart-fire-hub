package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.smartfirehub.apiconnection.service.EncryptionService;
import com.smartfirehub.dataset.dto.ColumnStatsResponse;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.exception.OutputStructureChangedException;
import com.smartfirehub.dataset.repository.TenantDataStoreRepository;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.DataRowStore;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreContractTest;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.DataTableStore;
import com.smartfirehub.dataset.storage.external.ExternalAccountProvisioner;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.GlobalExceptionHandler;
import com.smartfirehub.global.platformdb.postgres.PostgresPlatformDbErrors;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;

/**
 * MySQL 테이블 저장소 시험(WD-1511) — Testcontainers MySQL 8.4 위에서 실제 DDL 을 돌린다.
 *
 * <p>부모 {@link DataStoreContractTest} 의 행 계약 시험(조회·upsert·스테이징 등)이 그대로 돌고, 이 클래스의 자체 시험은 {@code
 * information_schema} 로 물리 결과를 확인한다. 확인은 시험 대상 코드가 아니라 DBA 접속({@link MysqlTestContainer#openDba})으로
 * 해 둘이 독립적이다. Docker 가 없으면 클래스째 건너뛴다.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class MySqlDataStoreContractTest extends DataStoreContractTest {

  @Autowired private MysqlDataTableStore tableStore;
  @Autowired private MysqlDataRowStore rowStore;
  @Autowired private DSLContext dsl;
  @Autowired private TenantDataStoreRepository storeRepository;
  @Autowired private ExternalAccountProvisioner provisioner;
  @Autowired private ExternalStoreConnections connections;
  @Autowired private EncryptionService encryption;
  @Autowired private DataStorePasswordGenerator passwordGenerator;

  /** 클래스 시작 때 만든 전용 테넌트와 계정. Docker 가 없어 건너뛰면 null 이다. */
  private MysqlTestEnvironment.Provisioned env;

  /** 시험이 만든 테이블 — 끝나면 모두 지운다. */
  private final List<String> created = new ArrayList<>();

  @BeforeAll
  void prepare() {
    assumeTrue(MysqlTestContainer.dockerAvailable(), "Docker 없음");
    env =
        MysqlTestEnvironment.provision(
            dsl,
            fixtureTransactionTemplate,
            storeRepository,
            provisioner,
            connections,
            encryption,
            passwordGenerator);
  }

  @AfterAll
  void cleanUpEnvironment() {
    if (env != null) {
      env.close();
      env = null;
    }
  }

  /** 부모의 기본 테넌트 세팅 뒤에 실행되어 시험 테넌트로 덮어쓴다. */
  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  /** 시험이 만든 테이블을 DBA 접속으로 지운다(저장소 코드와 무관하게 정리). */
  @AfterEach
  void dropCreatedTables() {
    for (String t : created) {
      try {
        env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
      } catch (RuntimeException e) {
        // 정리 실패는 다음 시험에 영향이 없다(이름이 매번 다르다).
      }
    }
    created.clear();
  }

  @Override
  protected DataTableStore tableStore() {
    return tableStore;
  }

  /** MySQL 행 저장소 — 행 계약 시험 전체가 이 저장소로 돈다. */
  @Override
  protected DataRowStore rowStore() {
    return rowStore;
  }

  @Override
  protected String newTableName() {
    return "ct_" + (System.nanoTime() % 1_000_000_000_000L);
  }

  // ---------- 헬퍼 ----------

  private static DatasetColumnRequest pk(String name, String type, Integer len) {
    return new DatasetColumnRequest(name, name, type, len, false, false, null, true);
  }

  /** 새 시험 테이블 이름을 정하고 정리 대상에 올린다. */
  private String newTable() {
    String t = newTableName();
    created.add(t);
    return t;
  }

  // ---------- 만들기 ----------

  @Test
  void createTable_물리_구조() {
    String t = newTable();
    tableStore.createTable(
        t,
        List.of(
            pk("code", "TEXT", null),
            new DatasetColumnRequest("title", "t", "VARCHAR", 10, false, true, null, false),
            col("qty", "INTEGER"),
            col("price", "DECIMAL"),
            col("active", "BOOLEAN"),
            col("born", "DATE"),
            col("seen", "TIMESTAMP")));

    assertThat(
            env.dbaQuery(
                "SELECT TABLE_COLLATION FROM information_schema.TABLES"
                    + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?",
                env.schema,
                t))
        .containsExactly("utf8mb4_0900_bin");
    Map<String, String> types = env.columnTypes(t);
    assertThat(types.keySet())
        .containsExactly(
            "id",
            "import_id",
            "code",
            "title",
            "qty",
            "price",
            "active",
            "born",
            "seen",
            "created_at",
            "_updated_at");
    assertThat(types)
        .containsEntry("code", "longtext")
        .containsEntry("title", "varchar(10)")
        .containsEntry("qty", "bigint")
        .containsEntry("price", "decimal(18,6)")
        .containsEntry("active", "tinyint(1)")
        .containsEntry("born", "date")
        .containsEntry("seen", "datetime(6)");
    assertThat(env.isNullable(t, "title")).isEqualTo("NO");
    // LONGTEXT PK 는 SHA2 함수 키로 걸린다.
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).hasSize(1);
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)).get(0)).containsIgnoringCase("sha2");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "title"))).containsExactly("title");
    assertThat(env.indexKeys(t, MysqlNames.updatedAtIndex(t))).containsExactly("_updated_at");
  }

  @Test
  void createTable_같은_이름이면_409이고_남의_테이블의_구조와_행은_그대로() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`) VALUES (42)");
    Map<String, String> before = env.columnTypes(t);

    assertThatThrownBy(() -> tableStore.createTable(t, List.of(col("b", "TEXT"))))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(e.code()).isEqualTo("DATA_STORE_TABLE_EXISTS");
            });

    assertThat(env.columnTypes(t)).isEqualTo(before);
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("42");
  }

  @Test
  void createTable_GEOMETRY는_422이고_테이블이_없다() {
    String t = newTable();
    assertThatThrownBy(() -> tableStore.createTable(t, List.of(col("g", "GEOMETRY"))))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
    assertThat(env.tableExists(t)).isFalse();
  }

  @Test
  void createTable_행_크기_초과는_안내_메시지의_400() {
    String t = newTable();
    // VARCHAR(4000) 다섯 개 — MySQL 1118 이 500 이 아닌 400 안내로 나간다.
    List<DatasetColumnRequest> cols = new ArrayList<>();
    for (int i = 0; i < 5; i++) {
      cols.add(col("c" + i, "VARCHAR", 4000));
    }
    Throwable thrown = catchThrowable(() -> tableStore.createTable(t, cols));
    assertThat(thrown).isInstanceOf(IllegalArgumentException.class).hasMessageContaining("65,535");
    // 같은 예외 타입을 전역 핸들러가 400 으로 매핑한다.
    assertThat(
            new GlobalExceptionHandler(new PostgresPlatformDbErrors())
                .handleIllegalArgument(
                    (IllegalArgumentException) thrown, new MockHttpServletRequest())
                .getStatusCode())
        .isEqualTo(HttpStatus.BAD_REQUEST);
    assertThat(env.tableExists(t)).isFalse();
  }

  @Test
  void createTable_색인_키_길이_초과는_안내하고_만든_테이블을_치운다() {
    String t = newTable();
    // 문자열 열 13개는 전부 해시(열당 256바이트)로 걸어도 3328바이트라 한도를 넘는다 — 해시로도 못 줄이면 1071 안내.
    List<DatasetColumnRequest> cols = new ArrayList<>();
    for (int i = 0; i < 13; i++) {
      cols.add(pk("k" + i, "VARCHAR", 255));
    }
    assertThatThrownBy(() -> tableStore.createTable(t, cols))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("3,072");
    assertThat(env.tableExists(t)).isFalse();
  }

  @Test
  void createTable_트랜잭션이_롤백되면_테이블이_사라진다() {
    String t = newTable();
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.createTable(t, List.of(col("a", "TEXT")));
          assertThat(env.tableExists(t)).isTrue();
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.tableExists(t)).isFalse();
  }

  @Test
  void createTable_이미_있는_테이블이면_롤백해도_이_호출이_만든_테이블만_지운다() {
    String mine = newTable();
    String theirs = newTable();
    tableStore.createTable(theirs, List.of(col("keep", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(theirs) + " (`keep`) VALUES (1)");
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.createTable(mine, List.of(col("a", "TEXT")));
          assertThatThrownBy(() -> tableStore.createTable(theirs, List.of(col("b", "TEXT"))))
              .isInstanceOf(CodedApiException.class);
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.tableExists(mine)).isFalse();
    assertThat(env.tableExists(theirs)).isTrue();
    assertThat(rowCount(theirs)).isEqualTo(1);
  }

  // ---------- 컬럼 ----------

  @Test
  void 컬럼_추가_이름변경_삭제() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));

    tableStore.addColumn(
        t, new DatasetColumnRequest("extra", "e", "VARCHAR", 20, true, true, null, false));
    assertThat(env.columnTypes(t)).containsEntry("extra", "varchar(20)");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "extra"))).containsExactly("extra");

    // 파사드와 같은 순서: 색인 이름을 먼저 옮기고 컬럼 이름을 바꾼다.
    tableStore.renameIndex(t, "extra", "renamed");
    tableStore.renameColumn(t, "extra", "renamed");
    assertThat(env.columnTypes(t)).containsKey("renamed").doesNotContainKey("extra");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "renamed"))).containsExactly("renamed");

    // 삭제는 트랜잭션 커밋 뒤에 실행된다.
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.dropColumn(t, "renamed");
          assertThat(env.columnTypes(t)).containsKey("renamed");
          return null;
        });
    assertThat(env.columnTypes(t)).doesNotContainKey("renamed");
  }

  @Test
  void 컬럼_추가가_롤백되면_컬럼이_사라진다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.addColumn(t, col("extra", "INTEGER"));
          assertThat(env.columnTypes(t)).containsKey("extra");
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.columnTypes(t)).doesNotContainKey("extra");
  }

  @Test
  void 컬럼_삭제는_롤백되면_일어나지_않는다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT"), col("b", "INTEGER")));
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.dropColumn(t, "b");
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.columnTypes(t)).containsKey("b");
  }

  @Test
  void alterColumnType_NOT_NULL을_유지한다() {
    String t = newTable();
    tableStore.createTable(
        t,
        List.of(new DatasetColumnRequest("name", "n", "VARCHAR", 10, false, false, null, false)));

    tableStore.alterColumnType(t, "name", "VARCHAR", 20, "VARCHAR");

    assertThat(env.columnTypes(t)).containsEntry("name", "varchar(20)");
    assertThat(env.isNullable(t, "name")).isEqualTo("NO");
  }

  @Test
  void setColumnNullable_켜고_끈다_NULL이_있으면_NOT_NULL이_막힌다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("qty", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`qty`) VALUES (NULL)");

    assertThatThrownBy(() -> tableStore.setColumnNullable(t, "qty", false))
        .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
    assertThat(env.isNullable(t, "qty")).isEqualTo("YES");

    env.dba("DELETE FROM " + env.qualified(t));
    tableStore.setColumnNullable(t, "qty", false);
    assertThat(env.isNullable(t, "qty")).isEqualTo("NO");
    assertThat(env.columnTypes(t)).containsEntry("qty", "bigint");
    tableStore.setColumnNullable(t, "qty", true);
    assertThat(env.isNullable(t, "qty")).isEqualTo("YES");
  }

  @Test
  void alterColumnType_긴_문자열로_바꾸면_색인을_새_모양으로_다시_만든다() {
    String t = newTable();
    tableStore.createTable(
        t,
        List.of(
            new DatasetColumnRequest("code", "c", "VARCHAR", 100, false, true, null, true),
            col("other", "INTEGER")));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("code");

    // VARCHAR(100) → TEXT : 필드 색인은 접두, PK 는 SHA2 함수 키로 바뀌어야 한다.
    tableStore.alterColumnType(t, "code", "TEXT", null, "VARCHAR");
    assertThat(env.columnTypes(t)).containsEntry("code", "longtext");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)).get(0)).containsIgnoringCase("sha2");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "code"))).containsExactly("code");

    // TEXT → VARCHAR(100) : 다시 일반 키.
    tableStore.alterColumnType(t, "code", "VARCHAR", 100, "TEXT");
    assertThat(env.columnTypes(t)).containsEntry("code", "varchar(100)");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("code");
    assertThat(env.isNullable(t, "code")).isEqualTo("NO");
  }

  // ---------- 색인 ----------

  @Test
  void setColumnIndex_켜고_끈다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("name", "VARCHAR", 1000), col("big", "TEXT")));

    tableStore.setColumnIndex(t, "name", true, "VARCHAR");
    tableStore.setColumnIndex(t, "big", true, "TEXT");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "name"))).containsExactly("name");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "big"))).containsExactly("big");
    // 이미 있는 색인을 다시 켜도 오류가 아니다.
    tableStore.setColumnIndex(t, "name", true, "VARCHAR");

    tableStore.setColumnIndex(t, "name", false, "VARCHAR");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "name"))).isEmpty();
    // 없는 색인을 꺼도 오류가 아니다.
    tableStore.setColumnIndex(t, "name", false, "VARCHAR");
  }

  @Test
  void recreatePrimaryKeyIndex_PK_컬럼을_바꾼다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("name", "TEXT", null), col("qty", "INTEGER")));

    tableStore.recreatePrimaryKeyIndex(t, List.of("qty"));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("qty");

    tableStore.recreatePrimaryKeyIndex(t, List.of("name", "qty"));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).hasSize(2);

    tableStore.recreatePrimaryKeyIndex(t, List.of());
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).isEmpty();
  }

  @Test
  void recreatePrimaryKeyIndex_중복_값이_있으면_실패하고_옛_색인을_되살린다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("name", "VARCHAR", 50), col("qty", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('a', 1), ('b', 1)");

    assertThatThrownBy(() -> tableStore.recreatePrimaryKeyIndex(t, List.of("qty")))
        .isInstanceOf(DuplicateKeyException.class);

    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("name");
  }

  @Test
  void createPrimaryKeyIndexConcurrently_는_422() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    assertThatThrownBy(() -> tableStore.createPrimaryKeyIndexConcurrently(t, List.of("a")))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  // ---------- LONGTEXT PK 의 함수 키 색인(3837) ----------

  @Test
  void LONGTEXT_PK_컬럼의_이름변경과_삭제가_된다() {
    String t = newTable();
    tableStore.createTable(
        t, List.of(pk("code", "TEXT", null), pk("sub", "TEXT", null), col("v", "INTEGER")));

    // 전제 확인: 함수 키가 의존하는 컬럼은 MySQL 이 직접 이름을 바꾸지 못하게 한다(3837).
    assertThatThrownBy(
            () ->
                env.dba("ALTER TABLE " + env.qualified(t) + " RENAME COLUMN `code` TO `code_raw`"))
        .hasMessageContaining("functional index");

    // NULL 허용 변경은 함수 키 색인이 있어도 된다.
    tableStore.setColumnNullable(t, "sub", true);
    assertThat(env.isNullable(t, "sub")).isEqualTo("YES");
    tableStore.setColumnNullable(t, "sub", false);
    assertThat(env.isNullable(t, "sub")).isEqualTo("NO");

    // 이름 변경: PK 색인을 새 이름으로 다시 건다.
    tableStore.renameColumn(t, "code", "code2");
    assertThat(env.columnTypes(t)).containsKey("code2").doesNotContainKey("code");
    List<String> keys = env.indexKeys(t, MysqlNames.pkIndex(t));
    assertThat(keys).hasSize(2);
    assertThat(keys.get(0)).contains("code2");

    // 삭제: PK 색인에서 그 컬럼을 빼고 다시 건다.
    tableStore.dropColumn(t, "code2");
    assertThat(env.columnTypes(t)).doesNotContainKey("code2");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).hasSize(1);

    // 마지막 PK 컬럼을 지우면 PK 색인은 없다.
    tableStore.dropColumn(t, "sub");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).isEmpty();
  }

  // ---------- 지우기 ----------

  @Test
  void dropTable_은_커밋_뒤에_지운다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.dropTable(t);
          assertThat(env.tableExists(t)).isTrue();
          return null;
        });
    assertThat(env.tableExists(t)).isFalse();
  }

  @Test
  void dropTable_롤백이면_지우지_않고_없는_테이블은_오류가_아니다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.dropTable(t);
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.tableExists(t)).isTrue();
    tableStore.dropTable(t);
    tableStore.dropTable(t);
    assertThat(env.tableExists(t)).isFalse();
  }

  // ---------- 그 밖 ----------

  @Test
  void 백엔드_한도와_타입_검증() {
    assertThat(tableStore.backend()).isEqualTo(DataStoreBackend.MYSQL);
    assertThat(tableStore.maxTableColumns()).isEqualTo(1017);
    tableStore.validateColumnType("VARCHAR", 4000);
    assertThatThrownBy(() -> tableStore.validateColumnType("VARCHAR", 4001))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> tableStore.validateColumnType("GEOMETRY", null))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  // ---------- 보조 ----------

  /** DBA 문장이 유일 색인 중복(Duplicate entry)으로 막히는지 본다. */
  private void assertDuplicate(String sql) {
    assertThatThrownBy(() -> env.dba(sql)).hasMessageContaining("Duplicate");
  }

  private long rowCount(String table) {
    return Long.parseLong(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(table)).get(0));
  }

  /** 시험 계정 풀 커넥션으로 조회해 첫 열 문자열 목록을 돌려준다(저장소의 DML 경로와 같은 계정). */
  private List<String> dmlQuery(String sql) {
    return connections.withDml(
        env.tenantId,
        conn -> {
          List<String> out = new ArrayList<>();
          try (Statement st = conn.createStatement();
              ResultSet rs = st.executeQuery(sql)) {
            while (rs.next()) {
              out.add(rs.getString(1));
            }
          }
          return out;
        });
  }

  private static DatasetColumnResponse resp(DatasetColumnRequest r, int order) {
    return new DatasetColumnResponse(
        null,
        r.columnName(),
        r.displayName(),
        r.dataType(),
        r.maxLength(),
        r.isNullable(),
        r.isIndexed(),
        r.description(),
        order,
        r.isPrimaryKey());
  }

  private static List<DatasetColumnResponse> resps(List<DatasetColumnRequest> reqs) {
    List<DatasetColumnResponse> out = new ArrayList<>();
    for (int i = 0; i < reqs.size(); i++) {
      out.add(resp(reqs.get(i), i));
    }
    return out;
  }

  private static List<String> names(List<DatasetColumnRequest> reqs) {
    return reqs.stream().map(DatasetColumnRequest::columnName).toList();
  }

  // ---------- 복제 ----------

  @Test
  void cloneTable_같은_열과_색인에_행을_옮긴다() {
    String src = newTable();
    String dst = newTable();
    List<DatasetColumnRequest> cols =
        List.of(
            pk("code", "VARCHAR", 50),
            new DatasetColumnRequest("title", "t", "VARCHAR", 100, false, true, null, false),
            col("qty", "INTEGER"),
            col("note", "TEXT"));
    tableStore.createTable(src, cols);
    env.dba(
        "INSERT INTO "
            + env.qualified(src)
            + " (`code`, `title`, `qty`, `note`, `import_id`) VALUES"
            + " ('a', 'T1', 1, 'n1', 7), ('b', 'T2', NULL, NULL, 8), ('c', 'T3', 3, 'n3', 9)");

    tableStore.cloneTable(src, dst, names(cols), resps(cols));

    assertThat(env.columnTypes(dst)).isEqualTo(env.columnTypes(src));
    assertThat(env.isNullable(dst, "title")).isEqualTo("NO");
    assertThat(rowCount(dst)).isEqualTo(3);
    assertThat(env.dbaQuery("SELECT `code` FROM " + env.qualified(dst) + " ORDER BY `code`"))
        .containsExactly("a", "b", "c");
    // 색인은 새 테이블 이름에서 파생한 이름으로 만들어진다(이후 setColumnIndex·renameIndex 가 이름으로 찾는다).
    assertThat(env.indexKeys(dst, MysqlNames.fieldIndex(dst, "title"))).containsExactly("title");
    assertThat(env.indexKeys(dst, MysqlNames.pkIndex(dst))).containsExactly("code");
    assertThat(env.indexKeys(dst, MysqlNames.updatedAtIndex(dst))).containsExactly("_updated_at");
    // 복제본에서 색인을 끄면 실제로 지워진다(이름이 어긋나 조용히 남지 않는다).
    tableStore.setColumnIndex(dst, "title", false, "VARCHAR");
    assertThat(env.indexKeys(dst, MysqlNames.fieldIndex(dst, "title"))).isEmpty();
    // 원본은 그대로.
    assertThat(rowCount(src)).isEqualTo(3);
    assertThat(env.indexKeys(src, MysqlNames.fieldIndex(src, "title"))).containsExactly("title");
  }

  @Test
  void cloneTable_복제본은_새_id를_받고_import_id는_NULL이다() {
    String src = newTable();
    String dst = newTable();
    List<DatasetColumnRequest> cols = List.of(col("a", "TEXT"));
    tableStore.createTable(src, cols);
    env.dba(
        "INSERT INTO "
            + env.qualified(src)
            + " (`id`, `import_id`, `a`, `created_at`) VALUES"
            + " (100, 7, 'x', '2020-01-02 03:04:05.123456'),"
            + " (105, 8, 'y', '2021-02-03 04:05:06.000000'),"
            + " (130, 9, 'z', '2022-03-04 05:06:07.654321')");

    tableStore.cloneTable(src, dst, names(cols), resps(cols));

    assertThat(env.dbaQuery("SELECT `id` FROM " + env.qualified(dst) + " ORDER BY `id`"))
        .containsExactly("1", "2", "3");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM " + env.qualified(dst) + " WHERE `import_id` IS NOT NULL"))
        .containsExactly("0");
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(dst) + " ORDER BY `id`"))
        .containsExactlyInAnyOrder("x", "y", "z");
    // created_at 은 원본 값을 그대로 옮긴다(PG CTAS 와 같다). _updated_at 은 복제 시각으로 새로 시작한다.
    assertThat(
            env.dbaQuery(
                "SELECT CAST(`created_at` AS CHAR) FROM " + env.qualified(dst) + " ORDER BY `id`"))
        .isEqualTo(
            env.dbaQuery(
                "SELECT CAST(`created_at` AS CHAR) FROM " + env.qualified(src) + " ORDER BY `id`"));
    assertThat(
            env.dbaQuery(
                "SELECT CAST(`created_at` AS CHAR) FROM " + env.qualified(dst) + " ORDER BY `id`"))
        .containsExactly(
            "2020-01-02 03:04:05.123456",
            "2021-02-03 04:05:06.000000",
            "2022-03-04 05:06:07.654321");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM "
                    + env.qualified(dst)
                    + " WHERE `_updated_at` >= '2023-01-01'"))
        .containsExactly("3");
    // 복제 이후 새 행은 이어서 번호가 붙는다.
    env.dba("INSERT INTO " + env.qualified(dst) + " (`a`) VALUES ('w')");
    assertThat(env.dbaQuery("SELECT MAX(`id`) FROM " + env.qualified(dst))).containsExactly("4");
    // 원본 id 는 그대로.
    assertThat(env.dbaQuery("SELECT `id` FROM " + env.qualified(src) + " ORDER BY `id`"))
        .containsExactly("100", "105", "130");
  }

  @Test
  void cloneTable_파사드처럼_PK와_색인을_다시_걸어도_오류가_없다() {
    String src = newTable();
    String dst = newTable();
    List<DatasetColumnRequest> cols =
        List.of(
            pk("code", "TEXT", null),
            new DatasetColumnRequest("title", "t", "VARCHAR", 100, true, true, null, false));
    tableStore.createTable(src, cols);
    env.dba(
        "INSERT INTO " + env.qualified(src) + " (`code`, `title`) VALUES ('a', 'x'), ('b', 'y')");

    tableStore.cloneTable(src, dst, names(cols), resps(cols));
    tableStore.setColumnIndex(dst, "title", true, "VARCHAR");
    tableStore.recreatePrimaryKeyIndex(dst, List.of("code"));

    assertThat(env.indexKeys(dst, MysqlNames.pkIndex(dst))).hasSize(1);
    assertThat(env.indexKeys(dst, MysqlNames.pkIndex(dst)).get(0)).containsIgnoringCase("sha2");
    assertThat(env.indexKeys(dst, MysqlNames.fieldIndex(dst, "title"))).containsExactly("title");
    assertThat(rowCount(dst)).isEqualTo(2);
  }

  @Test
  void cloneTable_대상_이름이_있으면_409이고_남의_테이블은_그대로() {
    String src = newTable();
    String dst = newTable();
    List<DatasetColumnRequest> cols = List.of(col("a", "TEXT"));
    tableStore.createTable(src, cols);
    tableStore.createTable(dst, List.of(col("keep", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(src) + " (`a`) VALUES ('x')");
    env.dba("INSERT INTO " + env.qualified(dst) + " (`keep`) VALUES (1)");

    assertThatThrownBy(() -> tableStore.cloneTable(src, dst, names(cols), resps(cols)))
        .isInstanceOfSatisfying(
            CodedApiException.class,
            e -> assertThat(e.code()).isEqualTo("DATA_STORE_TABLE_EXISTS"));

    assertThat(env.columnTypes(dst)).containsKey("keep").doesNotContainKey("a");
    assertThat(rowCount(dst)).isEqualTo(1);
  }

  @Test
  void cloneTable_트랜잭션이_롤백되면_복제본만_사라진다() {
    String src = newTable();
    String dst = newTable();
    List<DatasetColumnRequest> cols = List.of(col("a", "TEXT"));
    tableStore.createTable(src, cols);
    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.cloneTable(src, dst, names(cols), resps(cols));
          assertThat(env.tableExists(dst)).isTrue();
          status.setRollbackOnly();
          return null;
        });
    assertThat(env.tableExists(dst)).isFalse();
    assertThat(env.tableExists(src)).isTrue();
  }

  @Test
  void cloneTable_컬럼_정의가_없으면_테이블을_만들지_않는다() {
    String src = newTable();
    String dst = newTable();
    tableStore.createTable(src, List.of(col("a", "TEXT")));
    assertThatThrownBy(() -> tableStore.cloneTable(src, dst, List.of("a"), List.of()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(env.tableExists(dst)).isFalse();
  }

  // ---------- 임시 테이블·교체 ----------

  /**
   * WD-1516 으로 뒤집은 시험 — 예전에는 {@code rtmp_…}(원본과 같은 모양) 임시 테이블을 RENAME 으로 맞바꿨다. 이제는 사용자 컬럼 + {@code
   * _seq} 의 {@code stg_…} 스테이징이고 옮기기는 같은 표의 {@code DELETE} + {@code INSERT … SELECT} 라, 표
   * 정체(TABLE_ID·색인 이름)가 그대로다.
   */
  @Test
  void 임시_테이블_만들기_채우기_교체() {
    String t = newTable();
    List<DatasetColumnRequest> cols =
        List.of(
            pk("code", "VARCHAR", 50),
            new DatasetColumnRequest("title", "t", "VARCHAR", 100, true, true, null, false),
            col("qty", "INTEGER"));
    tableStore.createTable(t, cols);
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`, `title`, `qty`) VALUES ('old', 'o', 1)");
    String tableId = env.tableId(t);

    String tmp = tableStore.createTempTable(t);
    created.add(tmp);

    // 이름 규칙 — 스테이징 모양(stg_<24hex>)이고 requireTempTable 이 받으며 rtmp_ 가 아니다.
    tableStore.requireTempTable(t, tmp);
    assertThat(tmp).matches("stg_[0-9a-f]{24}");
    assertThat(tmp).doesNotStartWith(DataTableService.TEMP_TABLE_PREFIX);
    // 컬럼은 사용자 컬럼 + 입력 순번뿐(시스템 컬럼·PK 색인 없음).
    assertThat(env.columnTypes(tmp).keySet()).containsExactly("code", "title", "qty", "_seq");
    assertThat(rowCount(tmp)).isZero();

    // 행은 JDBC 로 넣는다(적재 경로와 같이 DB 접속으로). 입력 순서가 곧 _seq 순서다.
    env.dba(
        "INSERT INTO "
            + env.qualified(tmp)
            + " (`code`, `title`, `qty`) VALUES ('n1', 'x', 10), ('n2', 'y', 20), ('n3', 'z', 30)");

    tableStore.swapTable(t, tmp);

    // 스테이징은 지워지고 출력은 같은 표다 — 표 식별자(TABLE_ID) 불변, id 는 입력 순서대로 이어서 붙는다.
    assertThat(env.tableExists(tmp)).isFalse();
    assertThat(env.tableId(t)).isNotNull().isEqualTo(tableId);
    assertThat(env.dbaQuery("SELECT `code` FROM " + env.qualified(t) + " ORDER BY `id`"))
        .containsExactly("n1", "n2", "n3");
    // 색인 이름이 그대로라 setColumnIndex 가 찾아 지운다.
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "title"))).containsExactly("title");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("code");
    tableStore.setColumnIndex(t, "title", false, "VARCHAR");
    assertThat(env.indexKeys(t, MysqlNames.fieldIndex(t, "title"))).isEmpty();
    // 교체 뒤 새 행도 id 가 이어서 붙는다.
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`) VALUES ('n4')");
    assertThat(rowCount(t)).isEqualTo(4);
  }

  /** 출력의 {@code LONGTEXT} PK 함수 키 색인은 같은 표라 그대로이고, 스테이징은 PK 색인을 갖지 않는다. */
  @Test
  void 스테이징은_PK_색인_없이_사용자_컬럼만_갖고_출력의_함수_키_색인은_그대로다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("code", "TEXT", null), col("v", "INTEGER")));
    String tmp = tableStore.createTempTable(t);
    created.add(tmp);
    assertThat(env.indexKeys(tmp, MysqlNames.pkIndex(t))).isEmpty();
    env.dba("INSERT INTO " + env.qualified(tmp) + " (`code`, `v`) VALUES ('a', 1)");
    tableStore.swapTable(t, tmp);
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)).get(0)).containsIgnoringCase("sha2");
    assertThat(env.dbaQuery("SELECT `code` FROM " + env.qualified(t))).containsExactly("a");
  }

  @Test
  void swapTable_트랜잭션_안이면_스테이징은_커밋_뒤에_지운다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`) VALUES ('old')");
    String tmp = tableStore.createTempTable(t);
    created.add(tmp);
    env.dba("INSERT INTO " + env.qualified(tmp) + " (`a`) VALUES ('new')");

    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.swapTable(t, tmp);
          // 옮기기는 아직 커밋 전이고 스테이징은 아직 남아 있다(지우면 옮기기를 암묵 커밋하거나 메타데이터 잠금에 걸린다).
          assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("old");
          assertThat(env.tableExists(tmp)).isTrue();
          return null;
        });
    assertThat(env.tableExists(tmp)).isFalse();
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("new");
  }

  @Test
  void swapTable_트랜잭션이_롤백되면_원본_행이_그대로고_스테이징은_호출자가_지운다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`) VALUES ('old')");
    String tmp = tableStore.createTempTable(t);
    created.add(tmp);
    env.dba("INSERT INTO " + env.qualified(tmp) + " (`a`) VALUES ('new')");

    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.swapTable(t, tmp);
          status.setRollbackOnly();
          return null;
        });

    // 비우기·옮기기가 함께 롤백된다. 스테이징은 롤백 때 저장소가 지우지 않는다 — 러너의 실패 처리(dropTempTable)가 지운다.
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("old");
    assertThat(env.tableExists(tmp)).isTrue();
    tableStore.dropTempTable(t, tmp);
    assertThat(env.tableExists(tmp)).isFalse();
  }

  @Test
  void swapTable_이름이_임시_테이블_모양이_아니면_거부하고_아무것도_바꾸지_않는다() {
    String t = newTable();
    String other = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    tableStore.createTable(other, List.of(col("a", "TEXT")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`) VALUES ('keep')");

    assertThatThrownBy(() -> tableStore.swapTable(t, other))
        .isInstanceOf(InvalidTableNameException.class);
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("keep");
    assertThat(env.tableExists(other)).isTrue();
  }

  @Test
  void swapTable_스테이징_동안_출력_구조가_바뀌었으면_옮기지_않는다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`) VALUES ('keep')");
    String tmp = tableStore.createTempTable(t);
    created.add(tmp);
    tableStore.addColumn(t, col("extra", "INTEGER"));

    assertThatThrownBy(() -> tableStore.swapTable(t, tmp))
        .isInstanceOf(OutputStructureChangedException.class);
    assertThat(env.dbaQuery("SELECT `a` FROM " + env.qualified(t))).containsExactly("keep");
    assertThat(env.tableExists(tmp)).isTrue();
  }

  @Test
  void dropTempTable_임시_테이블만_지운다() {
    String t = newTable();
    tableStore.createTable(t, List.of(col("a", "TEXT")));
    String tmp = tableStore.createTempTable(t);
    created.add(tmp);

    // 실제 데이터 테이블 이름은 거부 — 남의 테이블을 지우는 일이 없다.
    assertThatThrownBy(() -> tableStore.dropTempTable(t, t))
        .isInstanceOf(InvalidTableNameException.class);
    assertThat(env.tableExists(t)).isTrue();

    tableStore.dropTempTable(t, tmp);
    assertThat(env.tableExists(tmp)).isFalse();
    // 이미 없어도 오류가 아니다.
    tableStore.dropTempTable(t, tmp);
  }

  @Test
  void createTempTable_원본이_없으면_거부한다() {
    String t = newTable();
    assertThatThrownBy(() -> tableStore.createTempTable(t))
        .isInstanceOf(IllegalStateException.class);
  }

  // ---------- 통계 ----------

  @Test
  void getColumnStats_JDBC로_넣은_값의_통계() {
    String t = newTable();
    List<DatasetColumnRequest> cols =
        List.of(
            col("n", "INTEGER"),
            col("s", "VARCHAR", 20),
            col("d", "DECIMAL"),
            col("b", "BOOLEAN"),
            col("ts", "TIMESTAMP"),
            col("dt", "DATE"),
            col("empty", "TEXT"));
    tableStore.createTable(t, cols);
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " (`n`,`s`,`d`,`b`,`ts`,`dt`) VALUES"
            + " (1,'a',1.5,1,'2024-01-02 03:04:05.120000','2024-01-02'),"
            + " (2,'a',2.5,0,'2024-01-02 03:04:06.000000','2024-02-03'),"
            + " (NULL,'b',NULL,1,NULL,NULL),"
            + " (10,'a',2.5,1,'2024-03-01 00:00:00.000000','2024-03-04')");

    List<ColumnStatsResponse> stats = tableStore.getColumnStats(t, resps(cols));
    Map<String, ColumnStatsResponse> by = new java.util.LinkedHashMap<>();
    stats.forEach(s -> by.put(s.columnName(), s));
    assertThat(by.keySet()).containsExactly("n", "s", "d", "b", "ts", "dt", "empty");

    ColumnStatsResponse n = by.get("n");
    assertThat(n.dataType()).isEqualTo("INTEGER");
    assertThat(n.totalCount()).isEqualTo(4);
    assertThat(n.nullCount()).isEqualTo(1);
    assertThat(n.nullPercent()).isEqualTo(25.0);
    assertThat(n.distinctCount()).isEqualTo(3);
    // MIN/MAX 는 문자열이 아니라 숫자 순서로 집계한다(사전순이면 최대가 '2').
    assertThat(n.minValue()).isEqualTo("1");
    assertThat(n.maxValue()).isEqualTo("10");
    assertThat(n.avgValue()).isEqualTo(13.0 / 3);
    assertThat(n.sampled()).isFalse();

    ColumnStatsResponse s = by.get("s");
    assertThat(s.avgValue()).isNull();
    assertThat(s.minValue()).isEqualTo("a");
    assertThat(s.maxValue()).isEqualTo("b");
    // 빈도 내림차순, 값은 문자열.
    assertThat(s.topValues())
        .containsExactly(
            new ColumnStatsResponse.ValueCount("a", 3), new ColumnStatsResponse.ValueCount("b", 1));

    ColumnStatsResponse d = by.get("d");
    assertThat(d.minValue()).isEqualTo("1.5");
    assertThat(d.maxValue()).isEqualTo("2.5");
    assertThat(d.avgValue())
        .isEqualTo(2.1666666666666665, org.assertj.core.data.Offset.offset(1e-6));
    assertThat(d.topValues().get(0)).isEqualTo(new ColumnStatsResponse.ValueCount("2.5", 2));

    ColumnStatsResponse b = by.get("b");
    assertThat(b.minValue()).isEqualTo("false");
    assertThat(b.maxValue()).isEqualTo("true");
    assertThat(b.topValues().get(0)).isEqualTo(new ColumnStatsResponse.ValueCount("true", 3));

    ColumnStatsResponse ts = by.get("ts");
    assertThat(ts.minValue()).isEqualTo("2024-01-02 03:04:05.12");
    assertThat(ts.maxValue()).isEqualTo("2024-03-01 00:00:00");
    assertThat(by.get("dt").minValue()).isEqualTo("2024-01-02");

    ColumnStatsResponse empty = by.get("empty");
    assertThat(empty.totalCount()).isEqualTo(4);
    assertThat(empty.nullCount()).isEqualTo(4);
    assertThat(empty.distinctCount()).isZero();
    assertThat(empty.minValue()).isNull();
    assertThat(empty.topValues()).isEmpty();
  }

  /** WD-1881 리뷰 후속: 평균을 십진수로 계산한다 — DOUBLE 의 계산 오차도, MySQL 기본 평균의 소수 4자리 잘림도 없어야 한다. */
  @Test
  void getColumnStats_평균은_오차도_잘림도_없다() {
    String t = newTable();
    List<DatasetColumnRequest> cols =
        List.of(
            col("zero", "DECIMAL"), col("big", "DECIMAL"), col("tiny", "DECIMAL"), col("n", "INTEGER"));
    tableStore.createTable(t, cols);
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " (`zero`,`big`,`tiny`,`n`) VALUES"
            + " (0.1,-100000000000,0.000001,9223372036854775807),"
            + " (0.2,100000000000,0.000001,9223372036854775807),"
            + " (-0.3,1,0.000002,9223372036854775807)");

    Map<String, ColumnStatsResponse> by = new java.util.LinkedHashMap<>();
    tableStore.getColumnStats(t, resps(cols)).forEach(s -> by.put(s.columnName(), s));

    // 합이 0 인 열 — DOUBLE 로 평균하면 1e-17 쯤의 오차가 남는다.
    assertThat(by.get("zero").avgValue()).isZero();
    // 큰 값이 서로 지워지는 열의 작은 평균도 그대로 나온다.
    assertThat(by.get("big").avgValue()).isEqualTo(1.0 / 3);
    // DECIMAL 을 그대로 평균하면 소수 자릿수가 정해져 잘린다.
    assertThat(by.get("tiny").avgValue())
        .isEqualTo(4e-6 / 3, org.assertj.core.data.Offset.offset(1e-20));
    // BIGINT 최댓값도 십진수 정수부에 들어간다.
    assertThat(by.get("n").avgValue()).isEqualTo(9223372036854775807.0);
  }

  @Test
  void getColumnStats_빈_테이블과_GEOMETRY_건너뛰기() {
    String t = newTable();
    List<DatasetColumnRequest> cols = List.of(col("n", "INTEGER"));
    tableStore.createTable(t, cols);
    List<DatasetColumnResponse> defs = new ArrayList<>(resps(cols));
    defs.add(resp(col("g", "GEOMETRY"), 1));

    List<ColumnStatsResponse> stats = tableStore.getColumnStats(t, defs);

    assertThat(stats).hasSize(1);
    assertThat(stats.get(0).totalCount()).isZero();
    assertThat(stats.get(0).nullPercent()).isZero();
    assertThat(stats.get(0).avgValue()).isNull();
  }

  @Test
  void statText_표현_맞추기() {
    assertThat(MysqlDataTableStore.statText("1", "BOOLEAN")).isEqualTo("true");
    assertThat(MysqlDataTableStore.statText("0", "BOOLEAN")).isEqualTo("false");
    assertThat(MysqlDataTableStore.statText("2024-01-02 03:04:05.120000", "TIMESTAMP"))
        .isEqualTo("2024-01-02 03:04:05.12");
    assertThat(MysqlDataTableStore.statText("2024-01-02 03:04:05.000000", "TIMESTAMP"))
        .isEqualTo("2024-01-02 03:04:05");
    assertThat(MysqlDataTableStore.statText("2024-01-02 03:04:05", "TIMESTAMP"))
        .isEqualTo("2024-01-02 03:04:05");
    assertThat(MysqlDataTableStore.statText("1.500000", "DECIMAL")).isEqualTo("1.5");
    assertThat(MysqlDataTableStore.statText("2.000000", "DECIMAL")).isEqualTo("2");
    assertThat(MysqlDataTableStore.statText("100", "DECIMAL")).isEqualTo("100");
    assertThat(MysqlDataTableStore.statText("x.0", "TEXT")).isEqualTo("x.0");
    assertThat(MysqlDataTableStore.statText(null, "TEXT")).isNull();
  }

  // ---------- Review Focus ----------

  /** RF1: 대소문자만 다른 PK 값은 PG 처럼 서로 다른 키다(utf8mb4_0900_bin). */
  @Test
  void reviewFocus1_대소문자만_다른_PK_값_두_행이_들어간다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("code", "VARCHAR", 50), pk("big", "TEXT", null)));
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`, `big`) VALUES ('a', 'x'), ('A', 'x')");
    assertThat(rowCount(t)).isEqualTo(2);
    // LONGTEXT(SHA2 함수 키) 쪽도 대소문자를 구분한다.
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`, `big`) VALUES ('a', 'y'), ('a', 'Y')");
    assertThat(rowCount(t)).isEqualTo(4);
    // 같은 값은 여전히 막힌다.
    assertDuplicate("INSERT INTO " + env.qualified(t) + " (`code`, `big`) VALUES ('a', 'x')");
  }

  /** RF2: LONGTEXT PK 는 값 전체로 유일성을 건다 — 800자 같은 값은 막고, 앞 768자만 같은 다른 값은 받는다. */
  @Test
  void reviewFocus2_LONGTEXT_PK는_값_전체로_유일하다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("code", "TEXT", null)));
    String same = "k".repeat(800);
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`) VALUES ('" + same + "')");
    assertDuplicate("INSERT INTO " + env.qualified(t) + " (`code`) VALUES ('" + same + "')");

    String prefix = "p".repeat(768);
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " (`code`) VALUES ('"
            + prefix
            + "1'), ('"
            + prefix
            + "2')");
    assertThat(rowCount(t)).isEqualTo(3);
  }

  /** 여러 VARCHAR 열 PK — 열마다는 짧아도 키 전체가 3072바이트를 넘으면 해시 키로 만들어지고 중복은 여전히 막힌다. */
  @Test
  void 복합_PK_VARCHAR_255_네_개도_만들어지고_중복을_막는다() {
    String t = newTable();
    tableStore.createTable(
        t,
        List.of(
            pk("a", "VARCHAR", 255),
            pk("b", "VARCHAR", 255),
            pk("c", "VARCHAR", 255),
            pk("d", "VARCHAR", 255)));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)))
        .allSatisfy(k -> assertThat(k).containsIgnoringCase("sha2"));
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " (`a`,`b`,`c`,`d`) VALUES ('1','2','3','4'), ('1','2','3','5')");
    assertDuplicate(
        "INSERT INTO " + env.qualified(t) + " (`a`,`b`,`c`,`d`) VALUES ('1','2','3','4')");
  }

  @Test
  void 복합_PK_VARCHAR_500_두_개도_만들어지고_중복을_막는다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("a", "VARCHAR", 500), pk("b", "VARCHAR", 500)));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`,`b`) VALUES ('x','y'), ('x','z')");
    assertDuplicate("INSERT INTO " + env.qualified(t) + " (`a`,`b`) VALUES ('x','y')");
  }

  /** 키 전체가 한도 안(VARCHAR(255) 세 개 = 3060바이트)이면 해시 없이 그대로 건다. */
  @Test
  void 복합_PK가_한도_안이면_해시를_쓰지_않는다() {
    String t = newTable();
    tableStore.createTable(
        t, List.of(pk("a", "VARCHAR", 255), pk("b", "VARCHAR", 255), pk("c", "VARCHAR", 255)));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("a", "b", "c");
  }

  /** recreatePrimaryKeyIndex·alterColumnType 도 같은 키 전체 판정을 쓴다. */
  @Test
  void 복합_PK_재생성과_타입_변경도_키_전체_크기로_해시를_정한다() {
    String t = newTable();
    tableStore.createTable(
        t,
        List.of(
            col("a", "VARCHAR", 255),
            col("b", "VARCHAR", 255),
            col("c", "VARCHAR", 255),
            col("d", "VARCHAR", 255)));
    tableStore.recreatePrimaryKeyIndex(t, List.of("a", "b", "c", "d"));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)))
        .allSatisfy(k -> assertThat(k).containsIgnoringCase("sha2"));
    tableStore.recreatePrimaryKeyIndex(t, List.of("a", "b", "c"));
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).containsExactly("a", "b", "c");
    // 세 열은 3060바이트라 해시가 없다. 한 열을 300 으로 늘리면 3072 를 넘어 모든 문자열 열이 해시로 바뀐다.
    tableStore.alterColumnType(t, "b", "VARCHAR", 300, "VARCHAR");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)))
        .allSatisfy(k -> assertThat(k).containsIgnoringCase("sha2"));
    env.dba("INSERT INTO " + env.qualified(t) + " (`a`,`b`,`c`) VALUES ('1','2','3')");
    assertDuplicate("INSERT INTO " + env.qualified(t) + " (`a`,`b`,`c`) VALUES ('1','2','3')");
  }

  /** 끝 공백만 다른 PK 값도 서로 다른 키다(NO PAD 정렬 utf8mb4_0900_bin). */
  @Test
  void 끝_공백만_다른_PK_값_두_행이_들어간다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("code", "VARCHAR", 100)));
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`) VALUES ('A1'), ('A1 ')");
    assertThat(rowCount(t)).isEqualTo(2);
  }

  // ---------- 컨트롤러 판정 R2·R3 ----------

  /** R2: 함수 키(SHA2) PK 색인에 든 긴 문자열 열의 길이만 늘리는(긴→긴, 모양 그대로) 타입 변경. */
  @Test
  void alterColumnType_SHA2_PK_열의_VARCHAR_800에서_1000으로_길이만_늘린다() {
    String t = newTable();
    tableStore.createTable(t, List.of(pk("code", "VARCHAR", 800), col("v", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`code`, `v`) VALUES ('k', 1)");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)).get(0)).containsIgnoringCase("sha2");

    tableStore.alterColumnType(t, "code", "VARCHAR", 1000, "VARCHAR");

    assertThat(env.columnTypes(t)).containsEntry("code", "varchar(1000)");
    assertThat(env.isNullable(t, "code")).isEqualTo("NO");
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t))).hasSize(1);
    assertThat(env.indexKeys(t, MysqlNames.pkIndex(t)).get(0)).containsIgnoringCase("sha2");
    assertThat(env.dbaQuery("SELECT `code` FROM " + env.qualified(t))).containsExactly("k");
    // PK 색인은 여전히 유일성을 강제한다.
    assertDuplicate("INSERT INTO " + env.qualified(t) + " (`code`) VALUES ('k')");
  }

  /** R3: 풀·DDL 커넥션 모두 UTC·엄격 모드·잠금 대기 상한으로 시작해, 비엄격 서버에서도 MODIFY NOT NULL 이 NULL 을 조용히 바꾸지 않는다. */
  @Test
  void 세션은_UTC이고_엄격_모드다() {
    assertThat(dmlQuery("SELECT @@SESSION.sql_mode").get(0)).contains("STRICT_ALL_TABLES");
    assertThat(dmlQuery("SELECT @@SESSION.time_zone").get(0)).isEqualTo("+00:00");
    // 메타데이터 잠금 대기 상한(30초)도 같은 세션 초기화 문장으로 걸린다.
    assertThat(dmlQuery("SELECT @@SESSION.lock_wait_timeout").get(0)).isEqualTo("30");
    String ddlMode =
        connections.withDdl(
            env.tenantId,
            conn -> {
              try (Statement st = conn.createStatement();
                  ResultSet rs = st.executeQuery("SELECT @@SESSION.sql_mode")) {
                rs.next();
                return rs.getString(1);
              }
            });
    assertThat(ddlMode).contains("STRICT_ALL_TABLES");
  }

  /** R3: 서버 모드가 비어 있어도(비엄격 외부 서버) 초기화 문장이 유효하고 앞쪽 쉼표 없이 엄격 모드만 남는다. */
  @Test
  void 세션_초기화_문장은_빈_sql_mode에서도_엄격_모드를_켠다() throws SQLException {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      st.execute("SET SESSION sql_mode = ''");
      st.execute(MysqlBackendDialect.INSTANCE.sessionInitSql());
      try (ResultSet rs = st.executeQuery("SELECT @@SESSION.sql_mode")) {
        rs.next();
        assertThat(rs.getString(1)).isEqualTo("STRICT_ALL_TABLES");
      }
      // 이미 있는 모드는 그대로 두고 덧붙인다.
      st.execute("SET SESSION sql_mode = 'NO_ZERO_DATE'");
      st.execute(MysqlBackendDialect.INSTANCE.sessionInitSql());
      try (ResultSet rs = st.executeQuery("SELECT @@SESSION.sql_mode")) {
        rs.next();
        assertThat(rs.getString(1)).contains("NO_ZERO_DATE").contains("STRICT_ALL_TABLES");
      }
    }
  }
}
