package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.dto.ColumnStatsResponse;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.DataTableStore;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.mysql.MysqlCatalog.ColumnInfo;
import com.smartfirehub.dataset.storage.mysql.MysqlDdlSql.PkPart;
import com.smartfirehub.global.tenant.TenantContext;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * MySQL 용 {@link DataTableStore}(WD-1511): 테이블 만들기·지우기·컬럼 DDL·색인.
 *
 * <p><b>연결.</b> 모든 DDL 은 {@link ExternalStoreConnections#withDdl} 의 별도 자동 커밋 커넥션으로 실행한다 — MySQL DDL
 * 은 암묵 커밋이라 DML 이 묶인 커넥션에서 실행하면 진행 중인 DML 이 확정되기 때문이다(Tibero 와 같은 이유). 카탈로그({@link MysqlCatalog})도
 * 같은 커넥션에서 읽는다.
 *
 * <p><b>보상.</b> DDL 은 PostgreSQL 트랜잭션에 참여하지 못하므로, 호출자 트랜잭션이 롤백되면 {@code createTable} 은 테이블을, {@code
 * addColumn} 은 컬럼을 지운다. {@code dropTable}·{@code dropColumn} 은 되돌릴 수 없어 커밋 이후({@code afterCommit})로
 * 미룬다. 그 밖의 컬럼 변경은 보상하지 않는다 (결과가 「물리 컬럼만 바뀐 상태」라 재시도할 수 있다). 롤백 보상은 DDL 전에 {@link
 * ExternalStoreConnections#rollbackBound} 로 같은 트랜잭션의 묶인 DML 커넥션을 먼저 정리한다 — 그 커넥션이 방금 만든 테이블의 메타데이터
 * 잠금을 쥔 채 남아 있으면 DROP 이 기다리기 때문이다.
 *
 * <p><b>이미 있는 테이블.</b> {@code createTable} 은 같은 이름의 테이블이 있으면 지우지 않고 409 {@code
 * DATA_STORE_TABLE_EXISTS} 로 거부한다. 생성 도중 실패하면 <b>이번 호출이 만든</b> 테이블만 지운다. 1050 은 테이블을 만들기 전에 나므로 남의
 * 테이블에 대한 정리·롤백 보상은 등록되지 않는다.
 *
 * <p><b>PK 유일 색인과 함수 키.</b> 긴 문자열 PK 는 {@code SHA2} 함수 키 부분으로 걸리는데, MySQL 은 함수 키가 의존하는 컬럼의 삭제·이름
 * 변경을 막는다(오류 3837). 그래서 PK 색인에 든 컬럼을 지우거나 이름을 바꿀 때는 PK 색인을 먼저 지우고 작업 뒤 다시 건다. 타입 변경으로 키 모양(일반 키 ↔
 * 해시 키)이 바뀌는 경우도 같은 방식으로 다시 만든다.
 *
 * <p><b>복제·임시 테이블·교체·통계.</b> {@code cloneTable} 은 원본의 컬럼 정의로 새 테이블을 만들고 행을 옮긴 뒤 색인을 건다(색인 이름이 새 테이블
 * 이름에서 파생되도록 {@code LIKE} 를 쓰지 않는다). {@code createTempTable} 은 반대로 {@code LIKE} 로 색인까지 같은 이름으로
 * 물려받아, {@code swapTable} 의 원자 {@code RENAME} 뒤 원래 이름의 테이블이 파생 이름 그대로의 색인을 갖게 한다. 교체된 옛 테이블은 호출자
 * 트랜잭션이 커밋된 뒤 지우고, 롤백되면 교체를 되돌린다(PG 의 교체가 호출자 트랜잭션에 중첩되는 것과 같은 결과). 컬럼 통계는 전체 스캔이며 샘플링하지 않는다.
 *
 * <p><b>미지원.</b> 온라인 PK 색인 생성은 MySQL 에 같은 개념이 없어 {@link
 * DataStoreFeatureUnsupportedException}(422)이다.
 */
@Slf4j
@Component
public class MysqlDataTableStore implements DataTableStore {

  /** InnoDB 가 한 테이블에 허용하는 최대 열 수(시스템 컬럼 포함). */
  private static final int MAX_TABLE_COLUMNS = 1017;

  private static final String ONLINE_PK_FEATURE = "온라인 PK 인덱스 생성";

  private static final String REBUILD_BACKUP_FEATURE = "임시 데이터셋 재생성 보관";

  /** 컬럼 통계에서 보여 줄 상위 값 개수(PG·Tibero 와 같다). */
  private static final int TOP_VALUES_LIMIT = 5;

  /** 교체 중 옛 테이블이 잠시 쓰는 이름의 접미사 — 임시 테이블 이름(예약 접두 {@code rtmp_})에 붙여 사용자 테이블과 겹치지 않는다. */
  private static final String SWAPPED_OUT_SUFFIX = "_old";

  private final ExternalStoreConnections connections;

  public MysqlDataTableStore(ExternalStoreConnections connections) {
    this.connections = connections;
  }

  /** 커넥션 위에서 실행하는 DDL 한 덩어리(여러 문장·카탈로그 조회 포함). */
  @FunctionalInterface
  private interface Action {
    void run(Connection c) throws SQLException;
  }

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.MYSQL;
  }

  /** InnoDB 최대 열 수 1017(시스템 컬럼 포함). 한도 초과 DDL 은 {@link MysqlErrors} 가 1117 을 안내로 바꾼다. */
  @Override
  public int maxTableColumns() {
    return MAX_TABLE_COLUMNS;
  }

  @Override
  public List<String> reservedColumnNames() {
    return ReservedColumnNames.MYSQL;
  }

  /** DDL 조립({@link MysqlTypes#columnDdl})과 같은 규칙으로 검사만 한다 — 문장은 실행하지 않는다. */
  @Override
  public void validateColumnType(String dataType, Integer maxLength) {
    MysqlTypes.columnDdl(dataType, maxLength);
  }

  // ---------- 만들기·지우기 ----------

  @Override
  public void createTable(String tableName, List<DatasetColumnRequest> columns) {
    long tenantId = TenantContext.require("MySQL createTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    columns.forEach(c -> requireName(c.columnName()));
    // 빌더가 시스템 컬럼·타입 검증을 하므로 DDL 을 실행하기 전에 먼저 만든다(잘못되면 아무것도 만들지 않는다).
    List<String> statements = MysqlDdlSql.createTable(schema, tableName, columns);
    runCreating(tenantId, tableName, statements, schema);
    // 이름이 이미 있어 409 가 났다면 여기까지 오지 않으므로 남의 테이블에 대한 롤백 DROP 은 등록되지 않는다.
    register(
        compensation(
            tenantId,
            Compensation.Phase.ROLLBACK,
            c -> MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tableName), tableName),
            tableObjects(tableName),
            "롤백 보상(테이블 삭제) 실패 — 고아 테이블이 남았을 수 있음(수동 정리 필요): " + tableName));
  }

  /**
   * 생성 문장들을 한 DDL 커넥션에서 순서대로 실행한다. 첫 문장({@code CREATE TABLE})이 성공한 뒤에 다른 문장이 실패하면 <b>이번 호출이 만든</b>
   * 테이블만 지우고 예외를 다시 던진다. {@code CREATE TABLE} 자체가 실패하면(1050 이미 있음 포함) 지울 것이 없다.
   */
  private void runCreating(
      long tenantId, String tableName, List<String> statements, String schema) {
    runDdl(
        tenantId,
        c -> {
          // 첫 문장(CREATE TABLE)은 try 밖에서 실행한다 — 실패해도 이번 호출이 만든 것이 없어 지울 것이 없다.
          MysqlErrors.execute(c, statements.get(0), tableName);
          try {
            for (String sql : statements.subList(1, statements.size())) {
              MysqlErrors.execute(c, sql, tableName);
            }
          } catch (SQLException | RuntimeException e) {
            try {
              MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tableName), tableName);
            } catch (SQLException | RuntimeException cleanup) {
              log.error("MySQL 테이블 생성 실패 후 정리도 실패: {}", tableName, cleanup);
            }
            throw e;
          }
        });
  }

  /**
   * 테이블을 지운다. 되돌릴 수 없으므로 트랜잭션(동기화)이 있으면 PG 커밋이 확정된 뒤({@code afterCommit})에 실행한다. 커밋 뒤 삭제가 실패하면 테이블
   * 이름만 ERROR 로 남긴다(이미 커밋됐으므로 던지지 않는다) — 이 고아는 자동으로 지우지 않고 운영자가 이 로그로 찾아 정리한다. 없는 테이블은 오류가 아니다.
   */
  @Override
  public void dropTable(String tableName) {
    long tenantId = TenantContext.require("MySQL dropTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    Action drop = c -> MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tableName), tableName);
    registerOrRun(
        compensation(
            tenantId,
            Compensation.Phase.AFTER_COMMIT,
            drop,
            tableObjects(tableName),
            "커밋 후 MySQL 테이블 삭제 실패 — 고아 테이블이 남음(수동 정리 필요): " + tableName),
        () -> runDdl(tenantId, drop));
  }

  // ---------- 컬럼 ----------

  @Override
  public void addColumn(String tableName, DatasetColumnRequest column) {
    long tenantId = TenantContext.require("MySQL addColumn");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(column.columnName());
    List<String> statements = MysqlDdlSql.addColumn(schema, tableName, column);
    // 컬럼 추가 문장이 성공한 뒤에만 보상을 등록하기 위해 첫 문장 직후 등록한다.
    execute(tenantId, statements.get(0), tableName);
    String objects = columnObjects(tableName, column.columnName());
    register(
        compensation(
            tenantId,
            Compensation.Phase.ROLLBACK,
            dropColumnAction(schema, tableName, column.columnName()),
            objects,
            "롤백 보상(컬럼 삭제) 실패 — 물리 스키마가 어긋났을 수 있음: " + objects));
    for (int i = 1; i < statements.size(); i++) {
      execute(tenantId, statements.get(i), tableName);
    }
  }

  @Override
  public void renameColumn(String tableName, String oldName, String newName) {
    long tenantId = TenantContext.require("MySQL renameColumn");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(oldName);
    requireName(newName);
    // 새 이름 검증이 들어 있는 빌더 호출을 DDL 실행보다 먼저 끝낸다.
    String renameSql = MysqlDdlSql.renameColumn(schema, tableName, oldName, newName);
    runDdl(
        tenantId,
        c -> {
          PkIndexState oldPk = readPkIndex(c, schema, tableName);
          List<PkPart> newParts =
              oldPk.parts().stream()
                  .map(
                      p ->
                          p.column().equalsIgnoreCase(oldName)
                              ? new PkPart(newName, p.longString())
                              : p)
                  .toList();
          aroundPkIndex(
              c,
              schema,
              tableName,
              oldName,
              oldPk,
              newParts,
              cc -> MysqlErrors.execute(cc, renameSql, tableName));
        });
  }

  /**
   * 컬럼을 지운다. 되돌릴 수 없으므로 트랜잭션(동기화)이 있으면 {@code dropTable} 처럼 PG 커밋이 확정된 뒤로 미룬다 — 바로 지우면 이어지는 메타 저장이
   * 실패해 롤백될 때 메타에는 컬럼이 남고 데이터만 사라진다. 커밋 뒤 삭제가 실패하면 테이블·컬럼 이름만 ERROR 로 남긴다. 트랜잭션이 없으면 바로 지운다.
   *
   * <p>PK 색인에 든 컬럼인지는 <b>실제로 지울 때</b> 카탈로그로 본다 — 파사드는 보통 먼저 {@link #recreatePrimaryKeyIndex} 로 그
   * 컬럼을 뺀 색인을 만들어 두지만, 직접 부르면 아직 색인에 들어 있을 수 있다.
   */
  @Override
  public void dropColumn(String tableName, String columnName) {
    long tenantId = TenantContext.require("MySQL dropColumn");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(columnName);
    Action drop = dropColumnAction(schema, tableName, columnName);
    String objects = columnObjects(tableName, columnName);
    registerOrRun(
        compensation(
            tenantId,
            Compensation.Phase.AFTER_COMMIT,
            drop,
            objects,
            "커밋 후 MySQL 컬럼 삭제 실패 — 물리 컬럼이 남음(수동 정리 필요): " + objects),
        () -> runDdl(tenantId, drop));
  }

  /** 컬럼 삭제 한 덩어리 — PK 색인에 든 컬럼이면 색인에서 그 컬럼을 빼고 다시 건다(남는 컬럼이 없으면 색인 없음). */
  private static Action dropColumnAction(String schema, String tableName, String columnName) {
    String dropSql = MysqlDdlSql.dropColumn(schema, tableName, columnName);
    return c -> {
      PkIndexState oldPk = readPkIndex(c, schema, tableName);
      List<PkPart> newParts =
          oldPk.parts().stream().filter(p -> !p.column().equalsIgnoreCase(columnName)).toList();
      aroundPkIndex(
          c,
          schema,
          tableName,
          columnName,
          oldPk,
          newParts,
          cc -> MysqlErrors.execute(cc, dropSql, tableName));
    };
  }

  /**
   * 컬럼 타입을 바꾼다. 기존 데이터 변환은 MySQL 의 암묵 변환에 맡긴다 — 변환할 수 없는 값이 있으면 DB 가 거부한다. NULL 허용 여부는 카탈로그에서 읽어
   * 유지한다.
   *
   * <p>타입 계열이나 「긴 문자열인가」가 바뀌면 이 컬럼의 색인 모양이 달라져야 하므로(일반 키 ↔ 접두 키·해시 키) 그 색인을 지우고 {@code MODIFY} 한 뒤
   * 새 모양으로 다시 만든다. 실패하면 옛 모양으로 되살린다(최선 노력).
   */
  @Override
  public void alterColumnType(
      String tableName,
      String columnName,
      String dataType,
      Integer maxLength,
      String currentDataType) {
    long tenantId = TenantContext.require("MySQL alterColumnType");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(columnName);
    // 타입 검증(알 수 없는 타입·길이·GEOMETRY)을 DDL 실행 전에 한다.
    MysqlTypes.columnDdl(dataType, maxLength);
    boolean newLong = MysqlTypes.isLongString(dataType, maxLength);
    runDdl(
        tenantId,
        c -> {
          // 카탈로그 컬럼과 PK 색인은 한 번만 읽어 아래로 넘긴다.
          Map<String, ColumnInfo> columns = MysqlCatalog.columns(c, schema, tableName);
          ColumnInfo old = requireColumn(columns, tableName, columnName);
          String modify =
              MysqlDdlSql.modifyColumn(
                  schema, tableName, columnName, dataType, maxLength, old.nullable());
          Action body = cc -> MysqlErrors.execute(cc, modify, tableName);
          boolean oldLong = MysqlTypes.isLongString(old.logicalType(), old.maxLength());
          boolean reshape =
              oldLong != newLong || !old.logicalType().equalsIgnoreCase(dataType.trim());
          // 이 컬럼이 PK 키에 들어 있으면, 바뀐 타입·길이로 키 전체 크기를 다시 계산해 해시 여부를 정한다(공유 판정).
          PkIndexState oldPk = readPkIndex(c, schema, tableName);
          List<PkPart> newParts =
              nextPkParts(columns, oldPk.parts(), columnName, dataType, maxLength);
          if (!reshape && oldPk.parts().equals(newParts)) {
            body.run(c);
            return;
          }
          aroundPkIndex(
              c,
              schema,
              tableName,
              columnName,
              oldPk,
              newParts,
              cc -> {
                if (reshape) {
                  aroundFieldIndex(
                      cc, schema, tableName, columnName, old, dataType, maxLength, body);
                } else {
                  body.run(cc);
                }
              });
        });
  }

  /**
   * PK 키 열 목록을 미리 읽어 둔 카탈로그의 현재 타입으로 만들되 {@code column} 만 새 타입·길이로 바꿔 해시 판정을 다시 한 결과. 이 컬럼이 PK 에
   * 없으면 옛 키를 그대로 돌려준다.
   */
  private static List<PkPart> nextPkParts(
      Map<String, ColumnInfo> columns,
      List<PkPart> oldParts,
      String column,
      String newType,
      Integer newLength) {
    if (oldParts.stream().noneMatch(p -> p.column().equalsIgnoreCase(column))) {
      return oldParts;
    }
    List<MysqlTypes.KeyColumn> keys =
        keyColumns(columns, oldParts.stream().map(PkPart::column).toList()).stream()
            .map(
                k ->
                    k.name().equalsIgnoreCase(column)
                        ? new MysqlTypes.KeyColumn(k.name(), newType, newLength)
                        : k)
            .toList();
    return MysqlDdlSql.pkParts(keys);
  }

  @Override
  public void setColumnNullable(String tableName, String columnName, boolean nullable) {
    long tenantId = TenantContext.require("MySQL setColumnNullable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(columnName);
    runDdl(
        tenantId,
        c -> {
          // MODIFY COLUMN 은 정의를 통째로 다시 적어야 해서 현재 타입을 카탈로그에서 되살려 쓴다.
          ColumnInfo info = requireColumn(c, schema, tableName, columnName);
          MysqlErrors.execute(
              c,
              MysqlDdlSql.modifyColumn(
                  schema, tableName, columnName, info.logicalType(), info.maxLength(), nullable),
              tableName);
        });
  }

  // ---------- 색인 ----------

  /**
   * 컬럼 필드 색인을 만들거나 지운다. 접두 키가 필요한지는 {@code columnType}(길이 정보 없음)이 아니라 카탈로그의 실제 타입·길이로 정한다. 이미 있는
   * 색인을 다시 켜거나 없는 색인을 꺼도 오류가 아니다.
   */
  @Override
  public void setColumnIndex(
      String tableName, String columnName, boolean indexed, String columnType) {
    if ("GEOMETRY".equalsIgnoreCase(columnType)) {
      throw unsupported("GEOMETRY 컬럼");
    }
    long tenantId = TenantContext.require("MySQL setColumnIndex");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(columnName);
    runDdl(
        tenantId,
        c -> {
          if (indexed) {
            ColumnInfo info = requireColumn(c, schema, tableName, columnName);
            MysqlErrors.executeIgnoring(
                c,
                MysqlDdlSql.createFieldIndex(
                    schema, tableName, columnName, info.logicalType(), info.maxLength()),
                tableName,
                MysqlErrors.DUP_KEYNAME);
          } else {
            MysqlErrors.executeIgnoring(
                c,
                MysqlDdlSql.dropIndex(
                    schema, tableName, MysqlNames.fieldIndex(tableName, columnName)),
                tableName,
                MysqlErrors.CANT_DROP_KEY);
          }
        });
  }

  /**
   * 컬럼명 변경에 맞춰 필드 색인 이름을 바꾼다 — {@link #renameColumn} <b>전에</b> 부른다. 색인이 없으면(1176) 아무것도 하지 않고, 새 이름이
   * 다른 색인과 겹치면(1061) 오류 대신 이름을 그대로 둔다(WD-100).
   */
  @Override
  public void renameIndex(String tableName, String oldColName, String newColName) {
    long tenantId = TenantContext.require("MySQL renameIndex");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireName(oldColName);
    requireName(newColName);
    String oldIndex = MysqlNames.fieldIndex(tableName, oldColName);
    String newIndex = MysqlNames.fieldIndex(tableName, newColName);
    if (oldIndex.equals(newIndex)) {
      return;
    }
    runDdl(
        tenantId,
        c ->
            MysqlErrors.executeIgnoring(
                c,
                MysqlDdlSql.renameIndex(schema, tableName, oldIndex, newIndex),
                tableName,
                MysqlErrors.KEY_DOESNT_EXIST,
                MysqlErrors.DUP_KEYNAME));
  }

  /**
   * PK 유일 색인을 다시 만든다 — 기존 PK 유일 색인을 <b>이름이 아니라 카탈로그로</b> 모두 찾아 지운 뒤(테이블 맞바꿈이 이름을 바꿔 놓은 것·옛 PK 잔존분
   * 포함, WD-103) PK 컬럼이 있으면 하나 만든다. 컬럼의 긴 문자열 여부(해시 키)는 카탈로그의 실제 타입으로 정한다.
   *
   * <p>DDL 은 자동 커밋이라 「옛 색인 삭제 → 새 색인 생성」 사이에 실패하면 PK 유일성 강제가 조용히 사라진다. 그래서 새 색인 생성이 실패하면(중복 값 1062
   * 포함) 옛 색인을 되살린 뒤(최선 노력, 실패 시 ERROR 로그) 원래 예외를 다시 던진다.
   */
  @Override
  public void recreatePrimaryKeyIndex(String tableName, List<String> pkColumnNames) {
    long tenantId = TenantContext.require("MySQL recreatePrimaryKeyIndex");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    pkColumnNames.forEach(MysqlDataTableStore::requireName);
    runDdl(
        tenantId,
        c -> {
          List<PkPart> next = List.of();
          if (!pkColumnNames.isEmpty()) {
            // 옛 색인을 지우기 전에 없는 컬럼을 거부한다. 해시 여부는 열마다가 아니라 키 전체 크기로 정한다(공유 판정).
            next =
                MysqlDdlSql.pkParts(
                    keyColumns(MysqlCatalog.columns(c, schema, tableName), pkColumnNames));
          }
          PkIndexState oldPk = readPkIndex(c, schema, tableName);
          dropPkIndexes(c, schema, tableName, oldPk.names());
          if (next.isEmpty()) {
            return;
          }
          try {
            MysqlErrors.execute(c, MysqlDdlSql.createPkIndex(schema, tableName, next), tableName);
          } catch (SQLException | RuntimeException e) {
            restorePkIndex(c, schema, tableName, oldPk.parts(), e);
            throw e;
          }
        });
  }

  @Override
  public void createPrimaryKeyIndexConcurrently(String tableName, List<String> pkColumnNames) {
    throw unsupported(ONLINE_PK_FEATURE);
  }

  // ---------- 복제·임시 테이블·교체 ----------

  /**
   * 임시(스테이징) 테이블을 만든다 — 원본과 같은 열·색인({@code CREATE TABLE ... LIKE}). 색인 이름이 원본 이름에서 파생한 그대로 따라오므로
   * {@link #swapTable} 뒤 원래 이름의 테이블이 {@code setColumnIndex}·{@code renameIndex} 가 찾는 이름을 갖는다. 문장
   * 하나라 실패해도 반쯤 만든 테이블이 남지 않는다.
   *
   * @return 임시 테이블 이름({@link DataTableService#newTempTableName} — 기본 {@code requireTempTable} 이 받는
   *     모양)
   * @throws IllegalStateException 원본 테이블이 없을 때
   */
  @Override
  public String createTempTable(String tableName) {
    long tenantId = TenantContext.require("MySQL createTempTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    String temp = DataTableService.newTempTableName(tableName);
    runDdl(
        tenantId,
        c -> {
          if (MysqlCatalog.columns(c, schema, tableName).isEmpty()) {
            throw new IllegalStateException("테이블 '" + tableName + "' 을(를) 찾을 수 없습니다");
          }
          MysqlErrors.execute(c, MysqlDdlSql.createLike(schema, tableName, temp), temp);
        });
    return temp;
  }

  /**
   * 임시 테이블로 원본을 맞바꾼다: 구조 확인 → 원자 {@code RENAME}(원본→옛 이름, 임시→원본) → 옛 테이블 삭제.
   *
   * <p>옛 테이블은 호출자 트랜잭션이 커밋된 뒤({@code afterCommit}) 지우고, 롤백되면 교체를 되돌리고(원래 이름이 옛 테이블로 돌아온다) 되돌려진 새
   * 데이터 테이블은 보상 안에서 지워 아무것도 남기지 않는다(호출자의 {@code dropTempTable} 호출 시점과 무관). 트랜잭션이 없으면 바로 지우며, 교체는 이미
   * 끝났으므로 삭제가 실패해도 던지지 않고 이름만 ERROR 로 남긴다.
   *
   * @throws InvalidTableNameException 임시 테이블 이름 모양이 아닐 때(파괴 연산 전의 마지막 관문)
   * @throws IllegalStateException 적재 동안 원본 구조가 바뀌어 임시 테이블과 어긋날 때
   */
  @Override
  public void swapTable(String tableName, String tempName) {
    long tenantId = TenantContext.require("MySQL swapTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireTempTable(tableName, tempName);
    String old = tempName + SWAPPED_OUT_SUFFIX;
    String swapSql = MysqlDdlSql.swap(schema, tableName, tempName, old);
    runDdl(
        tenantId,
        c -> {
          requireSameStructure(c, schema, tableName, tempName);
          MysqlErrors.execute(c, swapSql, tableName);
        });
    Action dropOld = c -> MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, old), old);
    String objects = tableObjects(old);
    // 롤백: 교체를 되돌리고(원래 이름 ← 옛 테이블, 임시 이름 ← 새 테이블) 되돌려진 새 데이터 테이블을 바로 지운다. 호출자가 롤백 전에
    // dropTempTable 을 불렀다면 그때는 임시 이름이 이미 비어 있어 무동작이었으므로, 여기서 지우지 않으면 rtmp_ 테이블이 영영 남는다.
    // 트랜잭션이 없으면 되돌릴 것도 없어 등록하지 않는다.
    register(
        compensation(
            tenantId,
            Compensation.Phase.ROLLBACK,
            c -> {
              MysqlErrors.execute(c, MysqlDdlSql.swap(schema, tableName, old, tempName), tableName);
              MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tempName), tempName);
            },
            objects,
            "롤백 보상(테이블 교체 되돌리기) 실패 — 교체된 채 옛 테이블이 남음(수동 정리 필요): " + objects));
    registerOrRun(
        compensation(
            tenantId,
            Compensation.Phase.AFTER_COMMIT,
            dropOld,
            objects,
            "커밋 후 교체된 옛 MySQL 테이블 삭제 실패 — 고아 테이블이 남음(수동 정리 필요): " + old),
        () -> {
          try {
            runDdl(tenantId, dropOld);
          } catch (RuntimeException e) {
            log.error("교체된 옛 MySQL 테이블 삭제 실패 — 고아 테이블이 남음(수동 정리 필요): {}", old, e);
          }
        });
  }

  /**
   * 교체 직전 임시 테이블과 원본의 컬럼 구조(이름·타입·길이·NULL 여부)가 같은지 본다 — 적재 동안 원본에 컬럼 변경이 있었다면 맞바꾸지 않는다(PG 의 WD-670
   * 확인과 같다). 아무것도 바꾸기 전에 거부한다.
   */
  private static void requireSameStructure(
      Connection c, String schema, String tableName, String tempName) throws SQLException {
    // 두 테이블의 컬럼을 한 번의 카탈로그 조회로 읽어 견준다.
    Map<String, Map<String, ColumnInfo>> byTable =
        MysqlCatalog.columnsOfTables(c, schema, tableName, tempName);
    if (!byTable
        .getOrDefault(tableName.toLowerCase(Locale.ROOT), Map.of())
        .equals(byTable.getOrDefault(tempName.toLowerCase(Locale.ROOT), Map.of()))) {
      throw new IllegalStateException(
          "테이블 '"
              + tableName
              + "' 의 구조가 임시 테이블과 달라 교체(REPLACE) 적재를 할 수 없습니다 — 적재 중 컬럼이 바뀌었는지 확인하세요");
    }
  }

  /** 임시 테이블을 지운다(없으면 무시). 이름 모양을 먼저 확인해 실제 데이터 테이블을 지우는 일이 없게 한다. */
  @Override
  public void dropTempTable(String tableName, String tempName) {
    long tenantId = TenantContext.require("MySQL dropTempTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireTempTable(tableName, tempName);
    execute(tenantId, MysqlDdlSql.dropTable(schema, tempName), tempName);
  }

  // ---------- 재생성 보관(WD-238) — MySQL 은 아직 지원하지 않는다 ----------

  /**
   * 러너 TEMP 재생성 보관은 아직 지원하지 않는다(422) — 지문을 받는 3인자판도 인터페이스 기본이 이 메서드로 위임한다. 인터페이스 기본은 {@link
   * UnsupportedOperationException}(500)이라, 열 구성이 바뀐 MySQL TEMP 를 다시 만들 때 500 이 났다(최종 리뷰 I1).
   */
  @Override
  public long moveToRebuildBackup(String tableName, String backupName) {
    throw unsupported(REBUILD_BACKUP_FEATURE);
  }

  /** 보관본을 만들지 않으므로 되돌릴 것도 없다 — 불릴 일이 없지만 500 대신 422 로 둔다(최종 리뷰 I1). */
  @Override
  public void restoreRebuildBackup(String tableName, String backupName, long expectedOid) {
    throw unsupported(REBUILD_BACKUP_FEATURE);
  }

  /**
   * MySQL 은 재생성 보관본을 만들지 않으므로 지울 것이 없다 — 항상 false. TEMP 데이터셋 삭제({@code DatasetService} 의 삭제 본문)가 이
   * 메서드를 부르므로, 기본 구현처럼 예외를 던지면 TEMP 데이터셋을 지울 수 없었다(최종 리뷰 I1). 맞춤({@code reconcileRebuildBackup})은
   * 인터페이스 기본({@code NONE})이 같은 이유로 맞다.
   */
  @Override
  public boolean dropRebuildBackup(String tableName, String backupName, Long expectedOid) {
    return false;
  }

  /**
   * 테이블을 복제한다: 원본의 컬럼 정의로 {@code CREATE TABLE} → 사용자 컬럼 값만 행 복사(새 {@code id}·NULL {@code
   * import_id}, PG 와 같다) → 색인(필드·PK·{@code _updated_at}) 순으로 한 DDL 커넥션에서 실행한다. 색인을 행 복사 뒤에 거는 것은 대량
   * 복사가 색인 갱신 없이 빠르기 때문이다. {@code LIKE} 가 아니라 정의로 만드는 이유는 색인 이름이 <b>새 테이블</b> 이름에서 파생되어야 이후 색인 변경이
   * 찾을 수 있어서다(파사드가 뒤이어 부르는 {@code setColumnIndex}·{@code recreatePrimaryKeyIndex} 는 이미 있는 색인에 대해 오류
   * 없이 지나간다). 같은 이름이 있으면 409, 도중 실패나 호출자 롤백은 <b>이번 호출이 만든</b> 테이블만 지운다.
   */
  @Override
  public void cloneTable(
      String sourceTable,
      String targetTable,
      List<String> userColumns,
      List<DatasetColumnResponse> columnDefs) {
    long tenantId = TenantContext.require("MySQL cloneTable");
    String schema = connections.schemaOf(tenantId);
    requireName(sourceTable);
    requireName(targetTable);
    userColumns.forEach(MysqlDataTableStore::requireName);
    List<DatasetColumnRequest> requests = new ArrayList<>();
    for (String name : userColumns) {
      DatasetColumnResponse def =
          columnDefs.stream()
              .filter(d -> d.columnName().equalsIgnoreCase(name))
              .findFirst()
              .orElseThrow(() -> new IllegalArgumentException("컬럼 정의가 없습니다: " + name));
      requests.add(
          new DatasetColumnRequest(
              def.columnName(),
              def.displayName(),
              def.dataType(),
              def.maxLength(),
              def.isNullable(),
              def.isIndexed(),
              def.description(),
              def.isPrimaryKey()));
    }
    // 첫 문장은 CREATE TABLE, 나머지는 색인이다 — 사이에 행 복사를 끼운다.
    List<String> create = MysqlDdlSql.createTable(schema, targetTable, requests);
    List<String> statements = new ArrayList<>();
    statements.add(create.get(0));
    statements.add(MysqlDdlSql.copyRows(schema, sourceTable, targetTable, userColumns));
    statements.addAll(create.subList(1, create.size()));
    runCreating(tenantId, targetTable, statements, schema);
    register(
        compensation(
            tenantId,
            Compensation.Phase.ROLLBACK,
            c -> MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, targetTable), targetTable),
            tableObjects(targetTable),
            "롤백 보상(복제 테이블 삭제) 실패 — 고아 테이블이 남았을 수 있음(수동 정리 필요): " + targetTable));
  }

  // ---------- 통계 ----------

  /**
   * 컬럼별 통계(읽기 전용). 샘플링이 없어 컬럼마다 전체 스캔이 두 번(집계 1회 + 상위 값 1회) 일어나며, 각 쿼리는 서버 측 {@code
   * MAX_EXECUTION_TIME} 힌트({@link MysqlDdlSql#STATS_TIMEOUT_SECONDS}초)와 드라이버 쿼리 제한으로 끊는다. 응답 모양은
   * PG·Tibero 와 같다 — 샘플링은 하지 않으므로 {@code sampled=false}, GEOMETRY 는 건너뛰고, BOOLEAN·TIMESTAMP·DECIMAL
   * 문자열은 PG {@code ::text} 모양으로 맞춘다({@link #statText}).
   *
   * <p>자동 커밋 커넥션으로 읽어 메타데이터 잠금을 호출자 트랜잭션 끝까지 쥐지 않는다({@link
   * ExternalStoreConnections#withUnboundRead}, WD-1511 리뷰 후속).
   */
  @Override
  public List<ColumnStatsResponse> getColumnStats(
      String tableName, List<DatasetColumnResponse> columns) {
    long tenantId = TenantContext.require("MySQL getColumnStats");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    columns.forEach(c -> requireName(c.columnName()));
    return connections.withUnboundRead(
        tenantId,
        conn -> {
          List<ColumnStatsResponse> result = new ArrayList<>();
          for (DatasetColumnResponse col : columns) {
            String type = col.dataType();
            if ("GEOMETRY".equalsIgnoreCase(type)) {
              continue;
            }
            boolean numeric = MysqlDdlSql.isNumeric(type);
            long total;
            long nullCount;
            long distinct;
            String min;
            String max;
            Double avg = null;
            try (Statement st = conn.createStatement()) {
              st.setQueryTimeout(MysqlDdlSql.STATS_TIMEOUT_SECONDS);
              try (ResultSet rs =
                  st.executeQuery(
                      MysqlDdlSql.columnStats(schema, tableName, col.columnName(), type))) {
                rs.next();
                total = rs.getLong("TOTAL");
                nullCount = rs.getLong("NULL_COUNT");
                distinct = rs.getLong("DISTINCT_COUNT");
                min = statText(rs.getString("MIN_VAL"), type);
                max = statText(rs.getString("MAX_VAL"), type);
                if (numeric) {
                  Object raw = rs.getObject("AVG_VAL");
                  if (raw instanceof Number n) {
                    avg = n.doubleValue();
                  }
                }
              }
            }
            List<ColumnStatsResponse.ValueCount> top = new ArrayList<>();
            try (Statement st = conn.createStatement()) {
              st.setQueryTimeout(MysqlDdlSql.STATS_TIMEOUT_SECONDS);
              try (ResultSet rs =
                  st.executeQuery(
                      MysqlDdlSql.topValues(
                          schema, tableName, col.columnName(), TOP_VALUES_LIMIT))) {
                while (rs.next()) {
                  top.add(
                      new ColumnStatsResponse.ValueCount(
                          statText(rs.getString("VAL"), type), rs.getLong("CNT")));
                }
              }
            }
            double nullPercent = total > 0 ? (double) nullCount / total * 100.0 : 0.0;
            result.add(
                new ColumnStatsResponse(
                    col.columnName(),
                    type,
                    total,
                    nullCount,
                    nullPercent,
                    distinct,
                    min,
                    max,
                    avg,
                    top,
                    false));
          }
          return result;
        });
  }

  /**
   * 통계 문자열을 PG {@code ::text} 모양으로 맞춘다. BOOLEAN 은 0/1 을 false/true 로, TIMESTAMP·DECIMAL 은 소수 끝자리
   * 0(과 빈 소수부)을 제거한다 — PG 는 timestamp 의 소수 끝자리 0 을 생략하고 정밀도가 없는 numeric 은 입력 그대로 보여 주지만 MySQL 은
   * {@code DATETIME(6)}·{@code DECIMAL(p,s)} 를 열 정밀도에 맞춰 0 으로 채우기 때문이다.
   */
  static String statText(String value, String type) {
    if (value == null || type == null) {
      return value;
    }
    if ("BOOLEAN".equalsIgnoreCase(type)) {
      return switch (value) {
        case "0" -> "false";
        case "1" -> "true";
        default -> value;
      };
    }
    boolean fractional = "TIMESTAMP".equalsIgnoreCase(type) || "DECIMAL".equalsIgnoreCase(type);
    if (fractional && value.indexOf('.') >= 0) {
      int end = value.length();
      while (end > 0 && value.charAt(end - 1) == '0') {
        end--;
      }
      if (end > 0 && value.charAt(end - 1) == '.') {
        end--;
      }
      return value.substring(0, end);
    }
    return value;
  }

  // ---------- PK 색인·필드 색인 보조 ----------

  /**
   * PK 유일 색인에 {@code column} 이 들어 있으면 색인을 지운 뒤 {@code body} 를 실행하고, {@code newParts}(비면 색인 없음)로 다시
   * 만든다. 색인에 들어 있지 않으면 {@code body} 만 실행한다. {@code body} 가 실패하면 옛 색인을 되살리고 예외를 다시 던진다. 옛 색인
   * 상태({@code oldPk})와 새 키 목록은 호출자가 미리 읽어 넘긴다.
   *
   * <p>왜: 함수 키({@code SHA2})가 의존하는 컬럼은 MySQL 이 지우거나 이름을 바꾸지 못하게 하고(3837), 타입이 바뀌면 키 모양(일반 ↔ 해시)도
   * 달라진다.
   */
  private static void aroundPkIndex(
      Connection c,
      String schema,
      String table,
      String column,
      PkIndexState oldPk,
      List<PkPart> newParts,
      Action body)
      throws SQLException {
    boolean inPk = oldPk.parts().stream().anyMatch(p -> p.column().equalsIgnoreCase(column));
    if (!inPk) {
      body.run(c);
      return;
    }
    dropPkIndexes(c, schema, table, oldPk.names());
    try {
      body.run(c);
    } catch (SQLException | RuntimeException e) {
      restorePkIndex(c, schema, table, oldPk.parts(), e);
      throw e;
    }
    if (!newParts.isEmpty()) {
      try {
        MysqlErrors.execute(c, MysqlDdlSql.createPkIndex(schema, table, newParts), table);
      } catch (SQLException | RuntimeException e) {
        // 본문은 이미 적용됐고 옛 PK 색인은 지운 뒤라 새 색인이 없으면 PK 유일성 강제가 꺼진 채다 — 운영자가 찾을 수 있게 남긴다.
        log.error("MySQL PK 색인 재생성 실패 — PK 유일성 강제가 꺼짐(수동 복구 필요): {}.{}", schema, table, e);
        throw e;
      }
    }
  }

  /**
   * 이 컬럼의 필드 색인이 있으면 지운 뒤 {@code body} 를 실행하고 새 타입 모양으로 다시 만든다. 실패하면 옛 타입 모양으로 되살린다. 색인이 없으면 {@code
   * body} 만 실행한다.
   */
  private static void aroundFieldIndex(
      Connection c,
      String schema,
      String table,
      String column,
      ColumnInfo old,
      String newType,
      Integer newLength,
      Action body)
      throws SQLException {
    String index = MysqlNames.fieldIndex(table, column);
    if (MysqlCatalog.indexColumns(c, schema, table, index).isEmpty()) {
      body.run(c);
      return;
    }
    MysqlErrors.execute(c, MysqlDdlSql.dropIndex(schema, table, index), table);
    try {
      body.run(c);
    } catch (SQLException | RuntimeException e) {
      try {
        MysqlErrors.execute(
            c,
            MysqlDdlSql.createFieldIndex(schema, table, column, old.logicalType(), old.maxLength()),
            table);
      } catch (SQLException | RuntimeException restore) {
        log.error("MySQL 필드 색인 복구 실패 — 색인이 사라졌을 수 있음(수동 복구 필요): {}.{}", table, column, restore);
        e.addSuppressed(restore);
      }
      throw e;
    }
    MysqlErrors.execute(
        c, MysqlDdlSql.createFieldIndex(schema, table, column, newType, newLength), table);
  }

  /**
   * 카탈로그에서 읽은 PK 유일 색인 상태.
   *
   * @param names 지울 유일 색인 이름들(기본 키 {@code PRIMARY} 제외)
   * @param parts 그중 PK 색인 하나의 키 목록(색인이 없으면 빈 목록)
   */
  private record PkIndexState(List<String> names, List<PkPart> parts) {}

  /** 현재 PK 유일 색인 상태(없으면 빈 상태). 이름 대신 카탈로그의 유일 색인으로 찾는다. */
  private static PkIndexState readPkIndex(Connection c, String schema, String table)
      throws SQLException {
    List<String> names = MysqlCatalog.uniqueIndexNames(c, schema, table);
    if (names.isEmpty()) {
      return new PkIndexState(names, List.of());
    }
    String canonical = MysqlNames.pkIndex(table);
    String name = names.contains(canonical) ? canonical : names.get(0);
    return new PkIndexState(names, MysqlCatalog.indexColumns(c, schema, table, name));
  }

  /** 이미 읽어 둔 유일 색인 이름들(PK 유일 색인 — 기본 키 {@code PRIMARY} 제외)을 모두 지운다. */
  private static void dropPkIndexes(Connection c, String schema, String table, List<String> names)
      throws SQLException {
    for (String name : names) {
      MysqlErrors.execute(c, MysqlDdlSql.dropIndex(schema, table, name), table);
    }
  }

  /**
   * 컬럼 이름들을 카탈로그의 현재 타입·길이로 {@link MysqlTypes.KeyColumn} 목록으로 바꾼다 — PK 해시 판정({@link
   * MysqlDdlSql#pkParts})의 입력이다.
   *
   * @throws IllegalArgumentException 카탈로그에 없는 컬럼이 있을 때
   */
  private static List<MysqlTypes.KeyColumn> keyColumns(
      Map<String, ColumnInfo> columns, List<String> names) {
    List<MysqlTypes.KeyColumn> keys = new ArrayList<>();
    for (String name : names) {
      ColumnInfo info = columns.get(name.toLowerCase(Locale.ROOT));
      if (info == null) {
        throw new IllegalArgumentException("PK 컬럼을 찾을 수 없습니다: " + name);
      }
      keys.add(new MysqlTypes.KeyColumn(name, info.logicalType(), info.maxLength()));
    }
    return keys;
  }

  /**
   * 옛 PK 색인을 되살린다(최선 노력). 옛 색인이 없었으면 아무것도 하지 않는다. 되살리기도 실패하면 PK 유일성 강제가 꺼진 상태이므로 테이블 이름과 함께 ERROR 로
   * 남기고 원래 예외에 덧붙인다.
   */
  private static void restorePkIndex(
      Connection c, String schema, String table, List<PkPart> oldParts, Throwable cause) {
    if (oldParts.isEmpty()) {
      return;
    }
    try {
      MysqlErrors.execute(c, MysqlDdlSql.createPkIndex(schema, table, oldParts), table);
    } catch (SQLException | RuntimeException restore) {
      log.error("MySQL PK 색인 변경 실패 후 옛 색인 복구도 실패 — PK 유일성 강제가 꺼짐(수동 복구 필요): {}", table, restore);
      cause.addSuppressed(restore);
    }
  }

  private static ColumnInfo requireColumn(Connection c, String schema, String table, String column)
      throws SQLException {
    return requireColumnInfo(MysqlCatalog.column(c, schema, table, column), table, column);
  }

  /** 이미 읽어 둔 카탈로그 컬럼 맵에서 컬럼 하나를 찾는다. */
  private static ColumnInfo requireColumn(
      Map<String, ColumnInfo> columns, String table, String column) {
    return requireColumnInfo(columns.get(column.toLowerCase(Locale.ROOT)), table, column);
  }

  private static ColumnInfo requireColumnInfo(ColumnInfo info, String table, String column) {
    if (info == null) {
      throw new IllegalArgumentException("컬럼을 찾을 수 없습니다: " + table + "." + column);
    }
    return info;
  }

  // ---------- 실행 헬퍼 ----------

  /** 사용자 이름(테이블·컬럼) 형식과 MySQL 식별자 길이를 확인한다 — 형식은 DDL 전에 400 으로 거부한다. */
  private static void requireName(String name) {
    DataTableNames.validate(name);
    if (name.length() > MysqlNames.MAX_IDENTIFIER_LENGTH) {
      throw new InvalidTableNameException(
          "이름이 MySQL 식별자 한도(" + MysqlNames.MAX_IDENTIFIER_LENGTH + "자)를 넘습니다: " + name);
    }
  }

  /**
   * DDL 한 덩어리를 별도 자동 커밋 커넥션에서 실행한다. SQL 문장은 로그에 남기지 않는다. 메타데이터 잠금 대기 상한은 세션 초기화({@link
   * MysqlBackendDialect#sessionInitSql})가 이미 걸어 두었다.
   */
  private void runDdl(long tenantId, Action action) {
    connections.withDdl(
        tenantId,
        conn -> {
          action.run(conn);
          return null;
        });
  }

  /** DDL 한 문장을 실행한다(오류 번역 포함). */
  private void execute(long tenantId, String sql, String tableName) {
    runDdl(tenantId, c -> MysqlErrors.execute(c, sql, tableName));
  }

  /** 이 저장소가 지원하지 않는 기능(422). */
  private static DataStoreFeatureUnsupportedException unsupported(String featureKorean) {
    return new DataStoreFeatureUnsupportedException(DataStoreBackend.MYSQL, featureKorean);
  }

  /** 로그용 객체 설명 — 테이블. SQL 이 아니라 이름만 싣는다. */
  private static String tableObjects(String tableName) {
    return "테이블 " + tableName;
  }

  /** 로그용 객체 설명 — 테이블의 컬럼. */
  private static String columnObjects(String tableName, String columnName) {
    return "테이블 " + tableName + " 의 컬럼 " + columnName;
  }

  /** 이 저장소의 커넥션·테넌트로 보상 하나를 만든다. */
  private Compensation compensation(
      long tenantId, Compensation.Phase phase, Action action, String objects, String failureLabel) {
    return new Compensation(connections, tenantId, phase, action, objects, failureLabel);
  }

  /** 트랜잭션(동기화)이 있으면 보상을 등록하고, 없으면 {@code runNow} 를 바로 실행한다. */
  private static void registerOrRun(Compensation compensation, Runnable runNow) {
    if (TransactionSynchronizationManager.isSynchronizationActive()) {
      TransactionSynchronizationManager.registerSynchronization(compensation);
    } else {
      runNow.run();
    }
  }

  /** 트랜잭션(동기화)이 있을 때만 보상을 등록한다. 없으면 되돌릴 트랜잭션도 없으므로 아무것도 하지 않는다. */
  private static void register(Compensation compensation) {
    registerOrRun(compensation, () -> {});
  }

  // ---------- 동기화 콜백 ----------

  /**
   * DDL 보상 하나 — 롤백 시 되돌리기(테이블·컬럼 DROP) 또는 커밋 뒤로 미룬 삭제({@code dropTable}·{@code dropColumn}). Tibero
   * 의 보상과 같은 규칙이다.
   *
   * <p>{@code this}·요청 객체를 잡지 않도록 정적 중첩 클래스로 두고 필요한 값만 가진다. <b>롤백 단계</b>는 DDL 전에 {@link
   * ExternalStoreConnections#rollbackBound} 로 같은 트랜잭션의 묶인 DML 커넥션을 먼저 롤백·반납한다 — 그 커넥션이 쥔 메타데이터 잠금
   * 때문에 DROP 이 기다리는 일이 없게 한다. 반납이 실패해도 보상 DDL 은 계속 시도한다. 실패는 SQL 이 아니라 테이블 이름이 든 라벨과 예외만 로그에 남기고,
   * 어떤 실패도 트랜잭션 완료 콜백 밖으로 던지지 않는다.
   *
   * <p><b>결과 불명({@code STATUS_UNKNOWN}).</b> PG 트랜잭션이 커밋됐는지 롤백됐는지 모르면 아무것도 지우지 않고(잘못 지우면 되돌릴 수 없다)
   * 고아가 됐을 수 있는 객체 이름을 ERROR 로 남긴다.
   */
  private static final class Compensation implements TransactionSynchronization {

    /** 보상이 실행되는 시점. */
    enum Phase {
      /** 호출자 트랜잭션이 롤백됐을 때(afterCompletion). */
      ROLLBACK,
      /** 호출자 트랜잭션이 커밋된 뒤(afterCommit). */
      AFTER_COMMIT
    }

    private final ExternalStoreConnections connections;
    private final long tenantId;
    private final Phase phase;
    private final Action action;

    /** 고아가 될 수 있는 객체 설명(테이블·컬럼 이름). 결과 불명 로그에 쓴다. */
    private final String objects;

    private final String failureLabel;

    Compensation(
        ExternalStoreConnections connections,
        long tenantId,
        Phase phase,
        Action action,
        String objects,
        String failureLabel) {
      this.connections = connections;
      this.tenantId = tenantId;
      this.phase = phase;
      this.action = action;
      this.objects = objects;
      this.failureLabel = failureLabel;
    }

    @Override
    public void afterCommit() {
      if (phase == Phase.AFTER_COMMIT) {
        run();
      }
    }

    @Override
    public void afterCompletion(int status) {
      if (status == STATUS_UNKNOWN) {
        log.error(
            "MySQL DDL 보상: PG 트랜잭션 결과를 알 수 없어(STATUS_UNKNOWN) 실행하지 않음 — 고아가 남았을 수 있음"
                + "(수동 확인 필요, 단계={}): {}",
            phase,
            objects);
        return;
      }
      if (phase != Phase.ROLLBACK || status != STATUS_ROLLED_BACK) {
        return;
      }
      try {
        connections.rollbackBound(tenantId);
      } catch (RuntimeException e) {
        log.warn("테넌트 {} 롤백 보상 전 묶인 커넥션 정리 실패 — 보상 DDL 은 계속 시도한다", tenantId, e);
      }
      run();
    }

    /** 보상 DDL 을 한 DDL 커넥션에서 실행한다. 실패는 로그만 남긴다(접속 실패 포함). */
    private void run() {
      try {
        connections.withDdl(
            tenantId,
            conn -> {
              try {
                action.run(conn);
              } catch (SQLException | RuntimeException e) {
                log.error("{}", failureLabel, e);
              }
              return null;
            });
      } catch (RuntimeException e) {
        // 커넥션을 얻지 못한 경우(접속 실패) — 보상이 실행되지 않았다.
        log.error("{}", failureLabel, e);
      }
    }
  }
}
