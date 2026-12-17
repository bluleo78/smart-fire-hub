package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.SpatialFilter;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.service.DataTableRowService.UpsertResult;
import com.smartfirehub.dataset.storage.DataRowStore;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.tenant.TenantContext;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLNonTransientConnectionException;
import java.sql.SQLRecoverableException;
import java.sql.SQLTimeoutException;
import java.sql.SQLTransientConnectionException;
import java.sql.Statement;
import java.time.Duration;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.BiFunction;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * MySQL 용 {@link DataRowStore} 의 <b>최소 구현</b>(WD-1511).
 *
 * <p><b>왜 있는가.</b> 데이터셋을 만들면 {@code DatasetService.getDatasetById} 가 {@code
 * DataTableRowService.countRows} 를 거쳐 {@code DataStoreResolver.rowStore()} 로 행 저장소를 찾는다. MySQL 구현이
 * 없으면 이 조회가 {@link IllegalStateException}(500) 으로 끝나 생성이 롤백되므로, 생성 API 가 끝까지 돌 만큼만 구현한다. 행
 * 조회·적재·스테이징은 WD-1512 에서 채운다.
 *
 * <p><b>구현 범위.</b> 검색 조건 없는 {@code countRows}, 행 수 통계({@link #rowCounts}·{@link #emptyTables}), 고아
 * 스테이징 회수(항상 0). 그 밖의 모든 메서드는 {@link DataStoreFeatureUnsupportedException}(422) 으로 거부한다 — 조용히 무시하면
 * 데이터가 어긋나기 때문이다.
 *
 * <p><b>연결.</b> 읽기는 호출자 트랜잭션에 묶지 않고 {@link ExternalStoreConnections#withUnboundRead} 의 자동 커밋 커넥션으로
 * 실행한다(최종 리뷰 C1). MySQL 은 열린 트랜잭션 안의 {@code SELECT} 도 테이블 메타데이터 잠금을 트랜잭션 끝까지 쥐는데, {@code
 * DatasetService} 의 필드 추가·수정·기본 키 변경은 같은 트랜잭션에서 행 수를 센 뒤 별도 DDL 커넥션으로 {@code ALTER} 를 실행한다 — 묶인
 * 커넥션에서 세면 DDL 이 그 잠금을 기다리고 트랜잭션은 DDL 이 끝나야 끝나 요청이 멈춘다. 지금은 MySQL 행 쓰기가 없어(모두 422) 「같은 트랜잭션에서 쓴 행을
 * 읽기」를 잃지 않는다.
 *
 * <p><b>WD-1512 주의.</b> 행 쓰기(적재·추가·수정)를 채울 때 같은 함정을 피해야 한다 — 쓰기는 트랜잭션에 묶인 커넥션({@code withDml})에서
 * 하므로 그 트랜잭션이 테이블 메타데이터 잠금을 쥔다. 같은 트랜잭션에서 그 테이블에 별도 커넥션의 DDL({@code withDdl})이 뒤따르면 똑같이 멈춘다(세션의
 * {@code lock_wait_timeout} 30초 안전망이 409 로 끊을 뿐이다). 쓰기 뒤 DDL 이 필요한 경로는 순서를 바꾸거나 DDL 전에 묶인 커넥션을 끝내는
 * 설계가 필요하고, 읽기를 묶인 커넥션으로 되돌리면 이 문제가 다시 생긴다.
 */
@Slf4j
@Component
public class MysqlDataRowStore implements DataRowStore {

  private static final String SEARCH_FEATURE = "행 검색";
  private static final String SPATIAL_FEATURE = "공간 필터";

  private final ExternalStoreConnections connections;

  public MysqlDataRowStore(ExternalStoreConnections connections) {
    this.connections = connections;
  }

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.MYSQL;
  }

  // ---------- 행 수 ----------

  /** 공간 필터가 있으면 거부하고, 검색 조건 없는 {@link #countRows(String, List, String, Map)} 로 위임한다. */
  @Override
  public long countRows(
      String tableName,
      List<DatasetColumnResponse> columns,
      Map<String, String> columnTypes,
      String search,
      SpatialFilter spatialFilter) {
    if (spatialFilter != null) {
      throw unsupported(SPATIAL_FEATURE);
    }
    List<String> names = columns.stream().map(DatasetColumnResponse::columnName).toList();
    return countRows(tableName, names, search, columnTypes);
  }

  /**
   * 테이블 전체 행 수({@code SELECT COUNT(*)}). 검색 조건이 있으면 422 — 검색은 WD-1512 에서 구현한다. 없는 테이블이면 SQL 오류가 그대로
   * 올라간다(Tibero 와 같다).
   */
  @Override
  public long countRows(
      String tableName, List<String> columns, String search, Map<String, String> columnTypes) {
    if (search != null && !search.isBlank()) {
      throw unsupported(SEARCH_FEATURE);
    }
    DataTableNames.validate(tableName);
    long tenantId = TenantContext.require("MySQL countRows");
    String schema = connections.schemaOf(tenantId);
    String sql = countSql(schema, tableName);
    return connections.withUnboundRead(
        tenantId,
        conn -> {
          try (Statement st = conn.createStatement();
              ResultSet rs = st.executeQuery(sql)) {
            return rs.next() ? rs.getLong(1) : 0L;
          }
        });
  }

  // ---------- 행 수 통계(WD-80) ----------

  /**
   * 테이블별 정확한 행 수({@code COUNT(*)}). 한 테이블이 실패하면(없음·권한) 경고만 남기고 결과에서 뺀다 — 폴러가 실패를 「값 없음」으로 받아 0 으로
   * 오인하지 않게 하려는 계약이다. 연결 자체가 실패해도 예외를 던지지 않고 이미 센 테이블까지만 돌려준다. 서버 무응답·연결 끊김이면 남은 테이블도 같은 이유로 실패하므로
   * 그 회차를 바로 멈춘다. 형식이 틀린 이름은 연결 전에 뺀다.
   */
  @Override
  public Map<String, Long> rowCounts(Collection<String> tableNames) {
    Map<String, Long> result = new LinkedHashMap<>();
    scanTables(
        "행 수",
        tableNames,
        MysqlDataRowStore::countSql,
        (table, rs) -> result.put(table, rs.next() ? rs.getLong(1) : 0L));
    return result;
  }

  /**
   * 행이 하나도 없는 테이블. 테이블마다 {@code SELECT 1 … LIMIT 1} 로 행 하나만 찾아 없으면 빈 테이블로 본다(전체 {@code COUNT} 보다
   * 싸다). 판정하지 못한 테이블(없음·오류)은 「비어 있음」으로 세지 않고 뺀다. 예외를 던지지 않는다.
   */
  @Override
  public Set<String> emptyTables(Collection<String> tableNames) {
    Set<String> result = new LinkedHashSet<>();
    scanTables(
        "빈 테이블 판정",
        tableNames,
        MysqlDataRowStore::existsSql,
        (table, rs) -> {
          if (!rs.next()) {
            result.add(table);
          }
        });
    return result;
  }

  /** 테이블 하나의 쿼리 결과를 받아 통계에 반영한다. */
  @FunctionalInterface
  private interface TableResult {
    void accept(String table, ResultSet rs) throws SQLException;
  }

  /**
   * 통계용 테이블 순회 — 형식이 맞는 테이블마다 {@code sqlFor} 쿼리를 실행해 결과를 {@code onResult} 에 넘긴다. 한 테이블이 실패하면 경고만
   * 남기고 다음으로 가며, 서버 무응답·연결 끊김이면 남은 테이블도 같은 이유로 실패하므로 순회를 멈춘다. 연결 실패 등 어떤 오류도 던지지 않는다(이미 반영된 결과까지만
   * 남는다).
   */
  private void scanTables(
      String operation,
      Collection<String> tableNames,
      BiFunction<String, String, String> sqlFor,
      TableResult onResult) {
    List<String> names = validStatNames(tableNames, operation);
    if (names.isEmpty()) {
      return;
    }
    try {
      long tenantId = TenantContext.require("MySQL " + operation);
      String schema = connections.schemaOf(tenantId);
      connections.withUnboundRead(
          tenantId,
          conn -> {
            for (String table : names) {
              try (Statement st = conn.createStatement();
                  ResultSet rs = st.executeQuery(sqlFor.apply(schema, table))) {
                onResult.accept(table, rs);
              } catch (SQLException e) {
                boolean unresponsive = isUnresponsive(e);
                warnStat(operation, tenantId, table, unresponsive, e);
                if (unresponsive) {
                  break;
                }
              }
            }
            return null;
          });
    } catch (RuntimeException e) {
      // 연결 실패 등 — 이미 처리한 테이블까지만 돌려준다. 드라이버 메시지에 접속 정보가 섞일 수 있어 예외 클래스 이름만 남긴다.
      log.warn("MySQL {} 실패 — 이번 회차는 처리한 테이블까지만 반영한다: {}", operation, e.getClass().getName());
    }
  }

  private static String countSql(String schema, String table) {
    return "SELECT COUNT(*) FROM " + MysqlNames.qualified(schema, table);
  }

  private static String existsSql(String schema, String table) {
    return "SELECT 1 FROM " + MysqlNames.qualified(schema, table) + " LIMIT 1";
  }

  /** 통계용 이름 목록: 중복을 없애고 형식이 틀린 이름은 경고와 함께 뺀다(통계는 예외를 던지지 않는다). */
  private static List<String> validStatNames(Collection<String> tableNames, String operation) {
    return new LinkedHashSet<>(tableNames)
        .stream()
            .filter(
                name -> {
                  try {
                    DataTableNames.validate(name);
                    return true;
                  } catch (InvalidTableNameException e) {
                    log.warn("MySQL {}: 형식이 틀린 테이블 이름이라 건너뛴다: {}", operation, name);
                    return false;
                  }
                })
            .toList();
  }

  /** 시간 초과·연결 끊김 계열이면 참. 테이블 없음·권한 없음처럼 서버가 문장을 거절한 실패는 거짓이다. */
  private static boolean isUnresponsive(SQLException e) {
    if (e instanceof SQLTimeoutException
        || e instanceof SQLRecoverableException
        || e instanceof SQLTransientConnectionException
        || e instanceof SQLNonTransientConnectionException) {
      return true;
    }
    String state = e.getSQLState();
    return state != null && state.startsWith("08");
  }

  /**
   * 통계 실패 경고. {@code aborted} 면 서버 무응답으로 이번 회차를 여기서 멈췄다는 뜻이고, 아니면 이 테이블만 이번에 빠진다. 드라이버 메시지에 접속 정보가
   * 섞일 수 있어 예외 클래스와 오류 코드만 남긴다.
   */
  private static void warnStat(
      String operation, long tenantId, String table, boolean aborted, SQLException e) {
    log.warn(
        "MySQL {} {} — 테넌트 {} 테이블 {}: {} (code {})",
        operation,
        aborted ? "중단(저장소가 응답하지 않아 이번 회차는 여기까지만 처리)" : "실패(이 테이블은 이번에 빠진다)",
        tenantId,
        table,
        e.getClass().getName(),
        e.getErrorCode());
  }

  // ---------- 고아 스테이징 ----------

  /** 스테이징 테이블은 아직 만들지 않으므로(WD-1512) 회수할 것이 없다. 스윕이 MySQL 테넌트를 만나도 오류 없이 0 을 돌려준다. */
  @Override
  public int dropStaleStagingTables(long tenantId, Duration minAge) {
    return 0;
  }

  // ---------- 미지원(WD-1512) ----------

  private static DataStoreFeatureUnsupportedException unsupported(String featureKorean) {
    return new DataStoreFeatureUnsupportedException(DataStoreBackend.MYSQL, featureKorean);
  }

  @Override
  public List<Map<String, Object>> queryData(
      String tableName,
      List<String> columns,
      List<String> searchColumns,
      String search,
      int page,
      int size,
      String sortBy,
      String sortDir,
      Map<String, String> columnTypes) {
    throw unsupported("행 조회");
  }

  @Override
  public List<Map<String, Object>> queryData(
      String tableName,
      List<DatasetColumnResponse> columns,
      Map<String, String> columnTypes,
      String search,
      String sortBy,
      String sortDir,
      int page,
      int size,
      SpatialFilter spatialFilter) {
    throw unsupported("행 조회");
  }

  @Override
  public boolean checkDataUniqueness(String tableName, List<String> pkColumnNames) {
    throw unsupported("PK 유일성 검사");
  }

  @Override
  public boolean hasNulls(String tableName, String columnName) {
    throw unsupported("NULL 값 검사");
  }

  @Override
  public List<Map<String, Object>> findDuplicateRows(
      String tableName, List<String> pkColumnNames, int limit) {
    throw unsupported("중복 행 조회");
  }

  @Override
  public void insertBatch(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 입력");
  }

  @Override
  public void insertBatchWithProgress(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      BiConsumer<Integer, Integer> progressCallback,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 입력");
  }

  @Override
  public void insertBatch(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 입력");
  }

  @Override
  public void insertBatchWithProgress(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progressCallback,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 입력");
  }

  @Override
  public UpsertResult upsertBatch(
      String tableName,
      List<String> columns,
      List<String> pkColumns,
      List<Map<String, Object>> rows,
      Long importId,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 upsert");
  }

  @Override
  public UpsertResult upsertBatchWithProgress(
      String tableName,
      List<String> columns,
      List<String> pkColumns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progressCallback,
      Map<String, String> columnTypes) {
    throw unsupported("행 일괄 upsert");
  }

  @Override
  public int deleteRows(String tableName, List<Long> rowIds) {
    throw unsupported("행 삭제");
  }

  @Override
  public void truncateTable(String tableName) {
    throw unsupported("테이블 비우기");
  }

  @Override
  public Long insertRow(
      String tableName,
      List<String> columns,
      Map<String, Object> row,
      Map<String, String> columnTypes) {
    throw unsupported("행 추가");
  }

  @Override
  public void updateRow(
      String tableName,
      long rowId,
      List<String> columns,
      Map<String, Object> row,
      Map<String, String> columnTypes) {
    throw unsupported("행 수정");
  }

  @Override
  public Map<String, Object> getRow(
      String tableName, List<String> columns, long rowId, Map<String, String> columnTypes) {
    throw unsupported("행 단건 조회");
  }

  @Override
  public String createStagingTable(String targetTableName, List<String> columns) {
    throw unsupported("가져오기 스테이징 테이블");
  }

  @Override
  public void insertStagingBatchWithProgress(
      String stagingTable,
      List<String> columns,
      List<Map<String, Object>> rows,
      BiConsumer<Integer, Integer> progressCallback) {
    throw unsupported("가져오기 스테이징 입력");
  }

  @Override
  public UpsertResult promoteStagingToUpsert(
      String stagingTable,
      String targetTableName,
      List<String> columns,
      List<String> pkColumns,
      Long importId) {
    throw unsupported("스테이징 upsert 반영");
  }

  @Override
  public void promoteStagingToReplace(
      String stagingTable, String targetTableName, List<String> columns, List<String> pkColumns) {
    throw unsupported("스테이징 교체 반영");
  }

  @Override
  public void dropStagingTable(String stagingTable) {
    throw unsupported("가져오기 스테이징 삭제");
  }
}
