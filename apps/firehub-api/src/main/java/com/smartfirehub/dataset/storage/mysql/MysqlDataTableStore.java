package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.dto.ColumnStatsResponse;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.exception.OutputStructureChangedException;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.DataTableStore;
import com.smartfirehub.dataset.storage.ReservedColumnNames;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.mysql.MysqlCatalog.ColumnInfo;
import com.smartfirehub.dataset.storage.mysql.MysqlDdlSql.PkPart;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.securitylevel.pythonread.MysqlPythonReadGrantSync;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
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

  /** 스테이징의 입력 순번 컬럼 — 옮길 사용자 컬럼에서 뺀다. */
  private static final String STAGING_SEQ_COLUMN = "_seq";

  private final ExternalStoreConnections connections;

  /** 스테이징 생성({@code createStagingTable})을 행 저장소와 같은 DDL 로 하기 위한 협력자. */
  private final MysqlDataRowStore rowStore;

  /**
   * 새 표의 슬롯 계정 SELECT 권한 동기화(WD-1516). 파사드({@code PythonReadGrants})가 아니라 MySQL 판을 직접 받는다 — 파사드는
   * 백엔드 해석을 위해 이 저장소를 들고 있는 리졸버에 기대므로 순환이 생긴다. 이 저장소는 MySQL 전용이라 분기도 필요 없다(Tibero 저장소와 같은 방식).
   */
  private final MysqlPythonReadGrantSync slotGrantSync;

  public MysqlDataTableStore(
      ExternalStoreConnections connections,
      MysqlDataRowStore rowStore,
      MysqlPythonReadGrantSync slotGrantSync) {
    this.connections = connections;
    this.rowStore = rowStore;
    this.slotGrantSync = slotGrantSync;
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
    // 슬롯 계정 SELECT 는 데이터셋 행이 커밋된 뒤에야 계산할 수 있으므로 커밋 후로 예약한다(PG·Tibero 와 같다). 이 동기화는 같은 이름의 옛 표가 남긴
    // GRANT 도 회수한다(MySQL 은 DROP 때 표 GRANT 를 지우지 않는다). 스테이징은 이 경로를 지나지 않는다.
    slotGrantSync.syncTableAfterCommit(tableName);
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
    // 물리 삭제가 성공한 직후 그 이름의 슬롯 GRANT 를 모두 회수한다 — MySQL 은 DROP 때 표 GRANT 를 지우지 않아, 같은 이름으로 다시 만든 표가
    // 옛 높은 등급 권한을 물려받는다. 회수 훅은 예외를 던지지 않으므로 삭제 실패 문구와 섞이지 않는다.
    Action drop =
        c -> {
          MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tableName), tableName);
          slotGrantSync.revokeAllSlotsAfterCommit(c, tenantId, schema, tableName);
        };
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
   * REPLACE·APPEND 적재용 스테이징 테이블을 만든다(WD-1516). 출력 테이블의 <b>사용자 컬럼만</b> 같은 물리 타입으로 복사하고 입력 순번 {@code
   * _seq AUTO_INCREMENT} 를 붙인다({@code id}·{@code import_id}·{@code created_at}·{@code _updated_at}
   * 은 옮길 때 채운다). 이름·DDL 은 {@link MysqlDataRowStore#createStagingTable} 을 그대로 쓴다 — Tibero 와 같은 모양이다.
   * 예전의 {@code CREATE TABLE ... LIKE} (원본과 같은 모양의 {@code rtmp_…})는 {@link #swapTable} 이 RENAME 으로
   * 표를 바꿔치기해 표 단위 GRANT 가 사라졌으므로 버렸다.
   *
   * @return 스테이징 이름({@code stg_<24hex>}, 소문자 — {@link #requireTempTable} 이 받는 모양)
   * @throws IllegalStateException 원본 테이블이 없거나 사용자 컬럼이 없을 때
   */
  @Override
  public String createTempTable(String tableName) {
    long tenantId = TenantContext.require("MySQL createTempTable");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    List<String> userColumns =
        userColumnsOf(
            connections.withDdl(tenantId, conn -> MysqlCatalog.columns(conn, schema, tableName)));
    if (userColumns.isEmpty()) {
      throw new IllegalStateException("테이블 '" + tableName + "' 을(를) 찾을 수 없거나 사용자 컬럼이 없습니다");
    }
    return rowStore.createStagingTable(tableName, userColumns);
  }

  /**
   * 스테이징 행으로 출력 테이블을 통째로 바꾼다 — {@code DELETE FROM 출력} → {@code INSERT INTO 출력 … SELECT … FROM 스테이징
   * ORDER BY _seq} 를 api OWNER 연결({@code withDml}) 한 트랜잭션에서 실행한다. 출력 표가 <b>같은 표로 남아</b> 표 단위 슬롯
   * GRANT 가 그대로고, 실패하면 호출자 트랜잭션과 함께 롤백되어 원본 행이 그대로다({@code TRUNCATE} 는 암묵 커밋이라 쓰지 않는다). 호출자 트랜잭션이
   * 없으면 이 메서드가 스스로 트랜잭션을 열고 닫는다.
   *
   * <p><b>스테이징 삭제는 커밋 뒤({@code AFTER_COMMIT})로 미룬다.</b> 옮기기는 {@code beforeCommit} 까지 커밋되지 않아, 지금 같은
   * 연결에서 {@code DROP TABLE} 을 하면 반쯤 된 옮기기를 암묵 커밋하고, 별도 DDL 연결에서 하면 커밋 안 된 {@code INSERT … SELECT} 가
   * 쥔 스테이징 메타데이터 잠금을 기다리다 {@code lock_wait_timeout} 뒤 실패한다. 트랜잭션이 없으면 바로 지우고, 지우기 실패는 경고만 남긴다(고아
   * 스윕이 회수). 옮기기가 실패하거나 롤백되면 스테이징 정리는 호출자의 {@code dropTempTable} 몫이다.
   *
   * @throws InvalidTableNameException 임시(스테이징) 테이블 이름 모양이 아닐 때(파괴 연산 전의 마지막 관문)
   * @throws OutputStructureChangedException 적재 동안 출력 컬럼 구성이 바뀌어 스테이징과 어긋날 때
   * @throws ScriptExecutionException 같은 출력에 다른 실행이 쓰는 중이라 잠금 대기 초과·교착(1205·1213)일 때
   */
  @Override
  public void swapTable(String tableName, String tempName) {
    move(tableName, tempName, true);
  }

  /** {@link #swapTable} 의 APPEND 판 — 출력 테이블을 비우지 않는다. 쓴 행이 없으면 스테이징만 버린다. */
  @Override
  public void finishAppend(String tableName, String tempName, long rowsWritten) {
    if (rowsWritten > 0) {
      move(tableName, tempName, false);
    } else {
      dropTempTable(tableName, tempName);
    }
  }

  /** 옮기기 공통부: 이름 확인 → 컬럼 집합 대조 → 한 트랜잭션 옮기기 → 커밋 뒤 스테이징 삭제 등록. */
  private void move(String tableName, String tempName, boolean replace) {
    long tenantId = TenantContext.require("MySQL moveStaging");
    String schema = connections.schemaOf(tenantId);
    requireName(tableName);
    requireTempTable(tableName, tempName);
    // 구조 확인은 별도 자동 커밋 연결로 읽는다 — 묶인 연결의 반복 읽기 스냅샷에 information_schema 가 끼지 않게 한다.
    List<String> columns =
        connections.withDdl(tenantId, conn -> stagingColumnsFor(conn, schema, tableName, tempName));
    List<String> statements = new ArrayList<>();
    if (replace) {
      statements.add(MysqlPipelineSql.deleteAll(schema, tableName));
    }
    statements.add(MysqlPipelineSql.moveFromStaging(schema, tableName, tempName, columns));
    connections.withDml(
        tenantId,
        conn -> {
          runInOneTransaction(conn, statements);
          return null;
        });
    Action dropStaging =
        c -> MysqlErrors.execute(c, MysqlDdlSql.dropTable(schema, tempName), tempName);
    registerOrRun(
        compensation(
            tenantId,
            Compensation.Phase.AFTER_COMMIT,
            dropStaging,
            tableObjects(tempName),
            "커밋 후 MySQL 스테이징 삭제 실패 — 고아 스테이징이 남음(고아 스윕이 회수): " + tempName),
        () -> {
          try {
            runDdl(tenantId, dropStaging);
          } catch (RuntimeException e) {
            log.warn("옮기기 성공 뒤 MySQL 스테이징 삭제에 실패했습니다(고아 스윕이 회수): {}", tempName, e);
          }
        });
  }

  /**
   * 문장들을 한 트랜잭션으로 실행한다. 호출자 트랜잭션에 묶인 연결(자동 커밋 꺼짐)이면 커밋은 호출자 몫이라 그대로 실행하고, 자동 커밋 연결이면 여기서 열고 커밋·롤백한다
   * — 비우기만 되고 옮기기가 실패하는 반쪽 상태가 남지 않게 한다. 잠금 대기 초과·교착(1205·1213)은 {@link
   * MysqlPipelineSql#OUTPUT_BUSY} 안내로 바꾼다(번역은 {@link MysqlErrors} 를 거치지 않고 여기서 한다 — 그쪽 1205 는 DDL 용
   * 문구다).
   */
  static void runInOneTransaction(Connection conn, List<String> statements) throws SQLException {
    boolean own = conn.getAutoCommit();
    if (own) {
      conn.setAutoCommit(false);
    }
    try {
      for (String sql : statements) {
        try (Statement st = conn.createStatement()) {
          st.executeUpdate(sql);
        }
      }
      if (own) {
        conn.commit();
      }
    } catch (SQLException e) {
      if (own) {
        rollbackQuietly(conn);
      }
      ScriptExecutionException busy = MysqlPipelineSql.busyOrNull(e);
      if (busy != null) {
        throw busy;
      }
      throw e;
    } catch (RuntimeException e) {
      if (own) {
        rollbackQuietly(conn);
      }
      throw e;
    } finally {
      if (own) {
        restoreAutoCommitQuietly(conn);
      }
    }
  }

  /**
   * 자동 커밋을 되돌린다. 실패해도 던지지 않고 경고만 남긴다 — {@code finally} 에서 던지면 본문의 원래 오류나 {@link
   * MysqlPipelineSql#OUTPUT_BUSY} 번역이 가려진다. 이 연결은 풀로 돌아가므로 풀이 반납 때 상태를 다시 맞춘다.
   */
  private static void restoreAutoCommitQuietly(Connection conn) {
    try {
      conn.setAutoCommit(true);
    } catch (SQLException e) {
      log.warn("MySQL 옮기기 뒤 자동 커밋 복원 실패(원래 오류를 가리지 않도록 무시)", e);
    }
  }

  private static void rollbackQuietly(Connection conn) {
    try {
      conn.rollback();
    } catch (SQLException e) {
      log.warn("MySQL 옮기기 롤백 실패", e);
    }
  }

  /**
   * 스테이징의 데이터 컬럼(= 옮길 컬럼)을 카탈로그에서 읽고, 출력 테이블의 사용자 컬럼과 <b>같은 집합</b>인지 확인한다(Tibero {@code
   * stagingColumnsFor} 와 같은 규칙). {@code createTempTable} 이 사용자 컬럼을 모두 복사하므로 같아야 한다 — 다르면 옮기지 않는다.
   * 다른 경우는 둘이다: 스테이징 동안 출력 필드가 추가·삭제·이름변경됐거나, 인자가 뒤바뀌어 구조가 다른 테이블의 스테이징이 왔거나. 둘을 구분할 수 없으므로 실제로
   * 일어나는 앞쪽 문구({@link OutputStructureChangedException})로 함께 거부한다 — 어느 쪽이든 옮기지 않고 원본을 둔다. 스테이징이 없으면
   * 출력 카탈로그는 비교하지 않는다. 이름 집합이 같아도 컬럼의 논리 타입·길이·소수 자릿수가 다르면 같은 예외로 거부한다.
   */
  private static List<String> stagingColumnsFor(
      Connection conn, String schema, String tableName, String tempName) throws SQLException {
    // 두 테이블의 카탈로그를 한 번의 조회로 읽는다 — 없는 테이블은 키가 없다.
    Map<String, Map<String, ColumnInfo>> catalogs =
        MysqlCatalog.columnsOfTables(conn, schema, tableName, tempName);
    Map<String, ColumnInfo> stagingCatalog = catalogs.getOrDefault(tempName, Map.of());
    if (stagingCatalog.isEmpty()) {
      throw new InvalidTableNameException("임시(스테이징) 테이블 '" + tempName + "' 을(를) 찾을 수 없습니다");
    }
    List<String> staging = new ArrayList<>();
    for (String c : stagingCatalog.keySet()) {
      if (!STAGING_SEQ_COLUMN.equals(c)) {
        staging.add(c);
      }
    }
    if (staging.isEmpty()) {
      throw new InvalidTableNameException(
          "'" + tempName + "' 은(는) 테이블 '" + tableName + "' 의 임시 테이블이 아닙니다");
    }
    Map<String, ColumnInfo> targetCatalog = catalogs.getOrDefault(tableName, Map.of());
    List<String> target = userColumnsOf(targetCatalog);
    if (!Set.copyOf(staging).equals(Set.copyOf(target))) {
      throw new OutputStructureChangedException();
    }
    // 이름이 같아도 적재 동안(또는 인자 뒤바뀜으로) 타입·길이가 달라졌으면 옮기지 않는다 — INSERT … SELECT 가 값을 조용히 자르거나 변환하는 일을 막는다.
    for (String column : staging) {
      if (!sameColumnShape(stagingCatalog.get(column), targetCatalog.get(column))) {
        throw new OutputStructureChangedException();
      }
    }
    return staging;
  }

  /**
   * 스테이징 컬럼과 출력 컬럼의 모양(논리 타입·VARCHAR 길이·DECIMAL 소수 자릿수)이 같은가. NULL 허용 여부는 비교하지 않는다 — 스테이징 컬럼은 항상
   * NULL 허용으로 만들어져 NOT NULL 인 출력과 정상적으로 다르다(NOT NULL 위반은 옮기는 INSERT 가 알린다).
   */
  private static boolean sameColumnShape(ColumnInfo staging, ColumnInfo target) {
    // 레코드 equals 로 비교하되 nullable 만 스테이징 값으로 맞춰 비교에서 뺀다.
    return staging.equals(
        new ColumnInfo(
            target.logicalType(), target.maxLength(), staging.nullable(), target.scale()));
  }

  /** 카탈로그 컬럼에서 시스템 컬럼을 뺀 사용자 컬럼(카탈로그 순서). */
  private static List<String> userColumnsOf(Map<String, ColumnInfo> catalog) {
    List<String> out = new ArrayList<>();
    for (String c : catalog.keySet()) {
      if (!SYSTEM_COLUMN_NAMES.contains(c)) {
        out.add(c);
      }
    }
    return out;
  }

  /**
   * 임시(스테이징) 테이블 이름 확인 — {@code stg_<24hex>}(소문자) 모양만 받는다. 실제 데이터 테이블이나 옛 {@code rtmp_…} 이름을 이 경로로
   * 지우거나 쓰는 일이 없게 하는 관문이다.
   */
  @Override
  public void requireTempTable(String tableName, String tempName) {
    requireName(tableName);
    if (tempName != null) {
      DataTableNames.validate(tempName);
    }
    MysqlNames.requireStagingName(tempName);
  }

  /** 스테이징을 지운다(없으면 무시). 이름 모양을 먼저 확인해 실제 데이터 테이블을 지우는 일이 없게 한다. */
  @Override
  public void dropTempTable(String tableName, String tempName) {
    long tenantId = TenantContext.require("MySQL dropTempTable");
    String schema = connections.schemaOf(tenantId);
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
    // 복제본도 새 데이터셋이라 자기 등급대로 슬롯 SELECT 를 받는다(옛 같은 이름의 GRANT 는 회수) — 커밋 후로 예약한다.
    slotGrantSync.syncTableAfterCommit(targetTable);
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
