package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.SpatialFilter;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.exception.RowNotFoundException;
import com.smartfirehub.dataset.service.ColumnPhysicalType;
import com.smartfirehub.dataset.service.DataTableRowService.UpsertResult;
import com.smartfirehub.dataset.storage.DataRowStore;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreBatching;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.external.UpsertKeys;
import com.smartfirehub.global.tenant.TenantContext;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLNonTransientConnectionException;
import java.sql.SQLRecoverableException;
import java.sql.SQLTimeoutException;
import java.sql.SQLTransientConnectionException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import java.util.function.BiFunction;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * MySQL 용 {@link DataRowStore}(WD-1511 최소 구현 → WD-1512 조회·단건·일괄 입력·upsert·스테이징).
 *
 * <p><b>구현 범위.</b> 행 조회·검색·정렬·페이징({@code queryData}·{@code countRows}), 단건 입력·수정·삭제·조회, 일괄
 * 입력({@code insertBatch*}), upsert({@code upsertBatch*}), 가져오기 스테이징(만들기·채우기·반영·삭제·고아 정리), 비우기,
 * 유일성·NULL·중복 검사, 행 수 통계({@link #rowCounts}·{@link #emptyTables}). 공간 필터·GEOMETRY 타입 힌트는 {@link
 * DataStoreFeatureUnsupportedException}(422).
 *
 * <p><b>연결 규칙.</b> 쓰기와 같은 트랜잭션에서 이어 읽어야 하는 메서드({@code insertRow}·{@code updateRow}·{@code
 * deleteRows}·{@code truncateTable}·{@code insertBatch*}·{@code upsertBatch*}·스테이징 입력·반영)는 {@link
 * ExternalStoreConnections#withDml} 로 실행한다 — 호출자 트랜잭션이 있으면 묶인 커넥션 하나를 공유하므로 {@code
 * insertRow}→{@code getRow} 가 서로 보이고 교체 도중 실패하면 비우기까지 함께 롤백된다. 순수 읽기({@code queryData}·{@code
 * countRows}·유일성·NULL·중복·행 수 통계)는 호출자 트랜잭션에 묶지 않고 {@link ExternalStoreConnections#withUnboundRead}
 * 의 자동 커밋 커넥션으로 실행한다. 단 {@code queryData}·{@code countRows}·{@code getRow} 는 {@link
 * ExternalStoreConnections#withReadSeeingOwnWrites} 로 실행해, 같은 트랜잭션이 이미 쓰기로 묶은 커넥션이 있으면 그것으로 읽는다(교체
 * 가져오기가 {@code promoteStagingToReplace} 뒤 같은 트랜잭션에서 센 행 수가 새 행 수여야 한다 — 묶인 커넥션이 없을 때는 자동 커밋 읽기와
 * 같다). 유일성·NULL·중복·통계는 DDL 앞 검사라 항상 묶이지 않는 커넥션이다.
 *
 * <p><b>메타데이터 잠금 함정.</b> MySQL 은 열린 트랜잭션 안의 {@code SELECT} 도 테이블 메타데이터 잠금을 트랜잭션 끝까지 쥔다. {@code
 * DatasetService} 의 필드 추가·수정·기본 키 변경은 같은 트랜잭션에서 행 수를 센 뒤 별도 DDL 커넥션({@code withDdl})으로 {@code
 * ALTER} 를 실행하는데, 묶인 커넥션에서 세면 DDL 이 그 잠금을 기다리고 트랜잭션은 DDL 이 끝나야 끝나 요청이 멈춘다(세션 {@code
 * lock_wait_timeout} 30초 안전망이 409 로 끊을 뿐이다). 그래서 순수 읽기는 묶이지 않는 커넥션을 쓰고, 읽기를 묶인 커넥션으로 되돌리면 안 된다. 쓰기는
 * 묶인 커넥션이라 그 트랜잭션이 잠금을 쥔다 — 같은 트랜잭션에서 그 테이블에 별도 커넥션의 DDL 이 뒤따르는 경로는 순서를 바꾸거나 DDL 전에 묶인 커넥션을 끝내야 한다.
 * 비우기는 {@code TRUNCATE}(DDL, 암묵 커밋) 대신 {@code DELETE FROM} 이다.
 *
 * <p><b>가져오기 순서.</b> {@code DataImportService} 는 스테이징을 트랜잭션 밖에서 만들고 채운 뒤, 트랜잭션 안에서 반영하고, <b>커밋
 * 뒤</b>에 지운다. 반영이 트랜잭션 안에서 스테이징을 읽으면 그 메타데이터 잠금이 커밋까지 가므로, 스테이징 삭제({@code DROP}, 별도 DDL 커넥션)는 반드시
 * 커밋 뒤여야 멈추지 않는다.
 *
 * <p><b>값.</b> 바인딩·읽기는 {@link MysqlValues}, SQL 문자열은 {@link MysqlDmlSql}. 결과 맵 키는 소문자 컬럼 이름이며
 * {@code queryData} 는 {@code id} + 요청 컬럼, {@code getRow} 는 거기에 {@code created_at} 을 더한다(PG 와 같다).
 * 검색은 컬럼의 물리 타입을 {@code information_schema} 에서 읽어 불리언을 {@code true}/{@code false} 글자로 찾는다(호출자가 넘기는
 * 타입 힌트는 믿지 않는다).
 */
@Slf4j
@Component
public class MysqlDataRowStore implements DataRowStore {

  private static final String SPATIAL_FEATURE = "공간 필터";
  private static final String SPATIAL_DATA = "공간 데이터";

  /**
   * 행 조회·검색·단건/청크 DML 문장의 실행 시간 제한(초). Tibero 행 저장소({@code TiberoDialect.QUERY_TIMEOUT_SECONDS})와
   * 같은 60초다. {@code ExternalBackendDialects.QUERY_TIMEOUT_SECONDS}(10초)는 연결 점검용이라 짧은데, 행 저장소에 쓰면 큰
   * 테이블의 {@code LIKE '%x%'} 전체 스캔·유일성 검사·중복 조회가 PG 라면 끝났을 일을 중간에 끊는다.
   */
  static final int ROW_QUERY_TIMEOUT_SECONDS = 60;

  private final ExternalStoreConnections connections;

  public MysqlDataRowStore(ExternalStoreConnections connections) {
    this.connections = connections;
  }

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.MYSQL;
  }

  // ---------- 공통 헬퍼 ----------

  /** 현재 테넌트와 그 저장소 스키마. */
  private record Ctx(long tenantId, String schema) {}

  private Ctx ctx(String operation) {
    long tenantId = TenantContext.require("MySQL " + operation);
    return new Ctx(tenantId, connections.schemaOf(tenantId));
  }

  /**
   * 단건·조회 메서드의 진입 헬퍼: GEOMETRY 타입 힌트 거부 → 테이블 이름 검증 → 현재 테넌트·스키마. 미지원 거부를 메서드마다 흩어 두지 않으려고 한곳에 모았다.
   */
  private Ctx enter(String operation, String tableName, Map<String, String> columnTypes) {
    checkWrite(tableName, columnTypes);
    return ctx(operation);
  }

  /**
   * 일괄 쓰기 메서드의 진입 헬퍼: GEOMETRY 타입 힌트 거부 → 테이블 이름 검증만 한다. 빈 입력이면 테넌트·스키마 확인(풀 생성) 없이 바로 끝내야 해서
   * {@link #ctx} 는 호출자가 빈 입력 검사 뒤에 부른다.
   */
  private static void checkWrite(String tableName, Map<String, String> columnTypes) {
    rejectGeometryHints(columnTypes);
    DataTableNames.validate(tableName);
  }

  /** 공간 필터가 있으면 422. 타입 힌트는 위임받는 메서드의 {@link #enter} 가 본다. */
  private static void rejectSpatialFilter(SpatialFilter filter) {
    if (filter != null) {
      throw unsupported(SPATIAL_FEATURE);
    }
  }

  /** GEOMETRY 타입 힌트가 있으면 422. 힌트에는 PG DDL 문자열이 섞여 오므로 "GEOMETRY" 포함 여부로 본다. */
  private static void rejectGeometryHints(Map<String, String> columnTypes) {
    if (columnTypes != null) {
      for (String type : columnTypes.values()) {
        if (type != null && type.toUpperCase(Locale.ROOT).contains("GEOMETRY")) {
          throw unsupported(SPATIAL_DATA);
        }
      }
    }
  }

  /** 검색어가 있으면 넘겨받은 검색 대상 컬럼 전체가 검색 대상, 없으면 비어 있다(WHERE 없음). */
  private static List<String> searchColumns(List<String> columns, String search) {
    return search == null || search.isBlank() ? List.of() : columns;
  }

  /**
   * 검색할 때만 컬럼별 논리 타입(소문자 컬럼명 → 타입)을 카탈로그에서 읽는다. 호출자가 넘기는 {@code columnTypes} 는 null·PG DDL 문자열이 섞여
   * 믿을 수 없어 쓰지 않는다. 검색이 없으면 빈 맵(질의 없음).
   */
  private static Map<String, String> searchTypes(
      Connection conn, Ctx c, String table, List<String> searchCols) throws SQLException {
    if (searchCols.isEmpty()) {
      return Map.of();
    }
    Map<String, String> types = new HashMap<>();
    MysqlCatalog.columns(conn, c.schema(), table)
        .forEach((name, info) -> types.put(name, info.logicalType()));
    return types;
  }

  /** 조회 SQL 에 들어갈 컬럼·정렬 이름을 커넥션을 열기 전에 검증한다(SQL 은 람다 안에서 한 번만 만든다). */
  private static void validateNames(List<String> columns, String sortBy) {
    columns.forEach(DataTableNames::validate);
    if (sortBy != null) {
      DataTableNames.validate(sortBy);
    }
  }

  /** 검색 패턴을 검색 컬럼 수만큼 바인딩하고 다음 바인드 위치를 돌려준다. */
  private static int bindSearch(PreparedStatement ps, int index, List<String> cols, String search)
      throws SQLException {
    int i = index;
    if (!cols.isEmpty()) {
      String pattern = MysqlDmlSql.searchPattern(search);
      for (int c = 0; c < cols.size(); c++) {
        ps.setString(i++, pattern);
      }
    }
    return i;
  }

  /** {@code importId} 가 있으면 1번에 먼저 바인딩하고 이어서 행 값을 바인딩한다(삽입 바인드 순서). */
  private static void bindRow(
      PreparedStatement ps, List<String> columns, Map<String, Object> row, Long importId)
      throws SQLException {
    int i = 1;
    if (importId != null) {
      MysqlValues.bind(ps, i++, importId);
    }
    bindRow(ps, i, columns, row);
  }

  /** 행 값을 순서대로 바인딩한다. 값이 없는 컬럼은 null. */
  private static int bindRow(
      PreparedStatement ps, int index, List<String> columns, Map<String, Object> row)
      throws SQLException {
    int i = index;
    for (String c : columns) {
      MysqlValues.bind(ps, i++, row.get(c));
    }
    return i;
  }

  private static List<Map<String, Object>> readAll(ResultSet rs) throws SQLException {
    List<Map<String, Object>> rows = new ArrayList<>();
    while (rs.next()) {
      rows.add(MysqlValues.readRow(rs));
    }
    return rows;
  }

  /**
   * 조회·검색·건수·단건/청크 DML 용 문장을 실행 시간 제한({@link #ROW_QUERY_TIMEOUT_SECONDS})과 함께 준비한다. 응답 없는 질의가 요청
   * 스레드와 커넥션을 무한정 붙잡지 않게 하려는 것이다. 데이터 크기에 비례하는 일괄 문장(전체 삭제)은 제한 없이 {@code prepareStatement} 를 직접 쓴다
   * — 큰 가져오기를 중간에 끊지 않도록.
   */
  static PreparedStatement prepare(Connection conn, String sql) throws SQLException {
    return withTimeout(conn.prepareStatement(sql));
  }

  private static PreparedStatement withTimeout(PreparedStatement ps) throws SQLException {
    try {
      ps.setQueryTimeout(ROW_QUERY_TIMEOUT_SECONDS);
    } catch (SQLException | RuntimeException e) {
      ps.close();
      throw e;
    }
    return ps;
  }

  // ---------- 조회 ----------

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
    Ctx c = enter("queryData", tableName, columnTypes);
    // 잘못된 이름이면 연결하지 않는다. 출력 컬럼과 검색 대상 컬럼을 따로 받으므로(WD-158) 둘 다 검증한다.
    validateNames(columns, sortBy);
    validateNames(searchColumns, null);
    // 검색어는 출력 컬럼이 아니라 검색 대상 컬럼에 건다 — 일부 컬럼만 내보내도 화면과 같은 행이 나오게(WD-158).
    List<String> searchCols = searchColumns(searchColumns, search);
    long offset = (long) page * size;
    return connections.withReadSeeingOwnWrites(
        c.tenantId(),
        conn -> {
          String sql =
              MysqlDmlSql.select(
                  c.schema(),
                  tableName,
                  columns,
                  searchCols,
                  sortBy,
                  sortDir,
                  searchTypes(conn, c, tableName, searchCols));
          try (PreparedStatement ps = prepare(conn, sql)) {
            int i = bindSearch(ps, 1, searchCols, search);
            ps.setLong(i++, size);
            ps.setLong(i, offset);
            try (ResultSet rs = ps.executeQuery()) {
              return readAll(rs);
            }
          }
        });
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
    rejectSpatialFilter(spatialFilter);
    List<String> names = columns.stream().map(DatasetColumnResponse::columnName).toList();
    return queryData(tableName, names, names, search, page, size, sortBy, sortDir, columnTypes);
  }

  @Override
  public List<Map<String, Object>> queryRowsAfter(
      String tableName,
      List<String> columns,
      Map<String, String> columnTypes,
      long afterId,
      int size) {
    Ctx c = enter("queryRowsAfter", tableName, columnTypes);
    validateNames(columns, null);
    return connections.withReadSeeingOwnWrites(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps =
              prepare(conn, MysqlDmlSql.selectAfter(c.schema(), tableName, columns))) {
            ps.setLong(1, afterId);
            ps.setLong(2, size);
            try (ResultSet rs = ps.executeQuery()) {
              return readAll(rs);
            }
          }
        });
  }

  // ---------- 행 수 ----------

  /** 공간 필터가 있으면 거부하고, 검색 조건 있는 {@link #countRows(String, List, String, Map)} 로 위임한다. */
  @Override
  public long countRows(
      String tableName,
      List<DatasetColumnResponse> columns,
      Map<String, String> columnTypes,
      String search,
      SpatialFilter spatialFilter) {
    rejectSpatialFilter(spatialFilter);
    List<String> names = columns.stream().map(DatasetColumnResponse::columnName).toList();
    return countRows(tableName, names, search, columnTypes);
  }

  /**
   * 검색 조건에 맞는 행 수({@code SELECT COUNT(*)}). 없는 테이블이면 SQL 오류가 그대로 올라간다(Tibero 와 같다). 같은 트랜잭션이 이미 묶은
   * 커넥션이 있으면 그것으로 세어 앞선 쓰기(교체 반영 등)가 보이고, 없으면 묶이지 않는 커넥션을 쓴다(클래스 Javadoc 의 연결 규칙).
   */
  @Override
  public long countRows(
      String tableName, List<String> columns, String search, Map<String, String> columnTypes) {
    Ctx c = enter("countRows", tableName, columnTypes);
    List<String> searchCols = searchColumns(columns, search);
    // 검색 컬럼만 SQL 에 들어간다 — 잘못된 이름이면 연결하지 않는다.
    validateNames(searchCols, null);
    return connections.withReadSeeingOwnWrites(
        c.tenantId(),
        conn -> {
          String sql =
              MysqlDmlSql.count(
                  c.schema(), tableName, searchCols, searchTypes(conn, c, tableName, searchCols));
          try (PreparedStatement ps = prepare(conn, sql)) {
            bindSearch(ps, 1, searchCols, search);
            try (ResultSet rs = ps.executeQuery()) {
              return rs.next() ? rs.getLong(1) : 0L;
            }
          }
        });
  }

  /** 행 문장에 이미 걸린 60초 queryTimeout 을 넘기면 빈 값({@code limit} 은 따로 걸지 않는다). */
  @Override
  public java.util.OptionalLong countRowsWithin(String tableName, java.time.Duration limit) {
    try {
      return java.util.OptionalLong.of(countRows(tableName, List.of(), null, null));
    } catch (RuntimeException e) {
      for (Throwable cause = e; cause != null; cause = cause.getCause()) {
        if (cause instanceof java.sql.SQLTimeoutException) return java.util.OptionalLong.empty();
      }
      throw e;
    }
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

  // ---------- 유일성·NULL·중복 ----------

  /** PK 후보 컬럼 조합이 유일한지 — 전체 행 수와 고유 조합 수를 한 번의 스캔으로 센다(NULL 의미는 빌더 Javadoc). */
  @Override
  public boolean checkDataUniqueness(String tableName, List<String> pkColumnNames) {
    if (pkColumnNames.isEmpty()) {
      return true;
    }
    Ctx c = ctx("checkDataUniqueness");
    String sql = MysqlDmlSql.uniqueness(c.schema(), tableName, pkColumnNames);
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql);
              ResultSet rs = ps.executeQuery()) {
            return !rs.next() || rs.getLong(1) == rs.getLong(2);
          }
        });
  }

  /** 컬럼에 NULL 이 한 건이라도 있는지 확인한다. 한 행만 읽으므로 전체 스캔을 피한다. */
  @Override
  public boolean hasNulls(String tableName, String columnName) {
    Ctx c = ctx("hasNulls");
    String sql = MysqlDmlSql.hasNulls(c.schema(), tableName, columnName);
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql);
              ResultSet rs = ps.executeQuery()) {
            return rs.next();
          }
        });
  }

  /** 중복 PK 조합과 {@code duplicate_count}(Long) 를 limit 건까지. */
  @Override
  public List<Map<String, Object>> findDuplicateRows(
      String tableName, List<String> pkColumnNames, int limit) {
    Ctx c = ctx("findDuplicateRows");
    String sql = MysqlDmlSql.duplicates(c.schema(), tableName, pkColumnNames);
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql)) {
            ps.setLong(1, limit);
            try (ResultSet rs = ps.executeQuery()) {
              return readAll(rs);
            }
          }
        });
  }

  // ---------- 일괄 입력 ----------

  @Override
  public void insertBatch(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Map<String, String> columnTypes) {
    insertChunks(tableName, columns, rows, null, null, columnTypes);
  }

  @Override
  public void insertBatchWithProgress(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      BiConsumer<Integer, Integer> progressCallback,
      Map<String, String> columnTypes) {
    insertChunks(tableName, columns, rows, null, progressCallback, columnTypes);
  }

  @Override
  public void insertBatch(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      Map<String, String> columnTypes) {
    insertChunks(tableName, columns, rows, importId, null, columnTypes);
  }

  @Override
  public void insertBatchWithProgress(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progressCallback,
      Map<String, String> columnTypes) {
    insertChunks(tableName, columns, rows, importId, progressCallback, columnTypes);
  }

  /**
   * 일반 테이블 삽입. 같은 INSERT 를 {@link DataStoreBatching#CHUNK} 행 단위 {@code addBatch}/{@code
   * executeBatch} 로 실행하고 청크마다 진행 콜백 {@code (누적, 전체)} 을 부른다. {@code importId} 가 null 이면 {@code
   * import_id} 를 건드리지 않는다. 호출자 트랜잭션에 묶인 커넥션에서 실행해 실패하면 호출자가 함께 롤백한다.
   */
  private void insertChunks(
      String tableName,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progress,
      Map<String, String> columnTypes) {
    checkWrite(tableName, columnTypes);
    if (rows.isEmpty()) {
      return;
    }
    Ctx c = ctx("insertBatch");
    String sql = MysqlDmlSql.insert(c.schema(), tableName, columns, importId != null);
    runInsertChunks(c.tenantId(), sql, columns, rows, importId, progress);
  }

  /**
   * 같은 문장을 {@link DataStoreBatching#CHUNK} 행 단위 {@code addBatch}/{@code executeBatch} 로 실행하고 청크마다
   * 진행 콜백을 부른다. 일반 삽입과 스테이징 삽입이 함께 쓴다(바인드 순서: [importId], 컬럼들).
   */
  private void runInsertChunks(
      long tenantId,
      String sql,
      List<String> columns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progress) {
    int total = rows.size();
    connections.withDml(
        tenantId,
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql)) {
            int processed = 0;
            for (int start = 0; start < total; start += DataStoreBatching.CHUNK) {
              int end = Math.min(start + DataStoreBatching.CHUNK, total);
              for (Map<String, Object> row : rows.subList(start, end)) {
                bindRow(ps, columns, row, importId);
                ps.addBatch();
              }
              ps.executeBatch();
              processed += end - start;
              if (progress != null) {
                progress.accept(processed, total);
              }
            }
          }
          return null;
        });
  }

  // ---------- 단건·삭제 ----------

  /** id 목록 삭제. IN 목록이 길어지지 않게 청크로 나눠 지우고 지운 행 수를 합한다. 빈 목록은 0. */
  @Override
  public int deleteRows(String tableName, List<Long> rowIds) {
    DataTableNames.validate(tableName);
    if (rowIds == null || rowIds.isEmpty()) {
      return 0;
    }
    Ctx c = ctx("deleteRows");
    return connections.withDml(
        c.tenantId(),
        conn -> {
          int deleted = 0;
          for (int start = 0; start < rowIds.size(); start += DataStoreBatching.CHUNK) {
            List<Long> part =
                rowIds.subList(start, Math.min(start + DataStoreBatching.CHUNK, rowIds.size()));
            try (PreparedStatement ps =
                prepare(conn, MysqlDmlSql.deleteByIds(c.schema(), tableName, part.size()))) {
              for (int i = 0; i < part.size(); i++) {
                ps.setLong(i + 1, part.get(i));
              }
              deleted += ps.executeUpdate();
            }
          }
          return deleted;
        });
  }

  /** 테이블 비우기. {@code TRUNCATE} 는 DDL(암묵 커밋)이라 쓰지 않는다 — 묶인 커넥션에서 {@code DELETE} 하면 롤백도 된다. */
  @Override
  public void truncateTable(String tableName) {
    DataTableNames.validate(tableName);
    Ctx c = ctx("truncateTable");
    String sql = MysqlDmlSql.deleteAll(c.schema(), tableName);
    connections.withDml(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = conn.prepareStatement(sql)) {
            ps.executeUpdate();
          }
          return null;
        });
  }

  /** 행 하나를 넣고 {@code AUTO_INCREMENT} 로 매겨진 id 를 돌려준다. */
  @Override
  public Long insertRow(
      String tableName,
      List<String> columns,
      Map<String, Object> row,
      Map<String, String> columnTypes) {
    Ctx c = enter("insertRow", tableName, columnTypes);
    String sql = MysqlDmlSql.insert(c.schema(), tableName, columns, false);
    return connections.withDml(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps =
              withTimeout(conn.prepareStatement(sql, Statement.RETURN_GENERATED_KEYS))) {
            bindRow(ps, 1, columns, row);
            ps.executeUpdate();
            try (ResultSet keys = ps.getGeneratedKeys()) {
              return keys.next() ? keys.getLong(1) : null;
            }
          }
        });
  }

  /** id 로 행을 수정한다. 그런 행이 없으면 {@link RowNotFoundException}. */
  @Override
  public void updateRow(
      String tableName,
      long rowId,
      List<String> columns,
      Map<String, Object> row,
      Map<String, String> columnTypes) {
    Ctx c = enter("updateRow", tableName, columnTypes);
    String sql = MysqlDmlSql.update(c.schema(), tableName, columns);
    int affected =
        connections.withDml(
            c.tenantId(),
            conn -> {
              try (PreparedStatement ps = prepare(conn, sql)) {
                int i = bindRow(ps, 1, columns, row);
                ps.setLong(i, rowId);
                return ps.executeUpdate();
              }
            });
    // 값이 그대로여도 _updated_at 이 바뀌므로 영향 행 수 0 은 곧 행 없음이다.
    if (affected == 0) {
      throw new RowNotFoundException();
    }
  }

  /**
   * id 로 한 행을 읽는다(없으면 {@link RowNotFoundException}). 같은 트랜잭션에서 방금 넣은 행이 보여야 해서(read-your-writes) 이미
   * 쓰기로 묶인 커넥션이 있으면 그것으로 읽고({@code withReadSeeingOwnWrites}), 없으면 자동 커밋 커넥션으로 읽는다 — 읽기만 하는 트랜잭션에
   * 커넥션을 새로 묶으면 메타데이터 잠금이 그 트랜잭션 끝까지 남아 뒤따르는 DDL 이 멈춘다.
   */
  @Override
  public Map<String, Object> getRow(
      String tableName, List<String> columns, long rowId, Map<String, String> columnTypes) {
    Ctx c = enter("getRow", tableName, columnTypes);
    String sql = MysqlDmlSql.getRow(c.schema(), tableName, columns);
    Map<String, Object> row =
        connections.withReadSeeingOwnWrites(
            c.tenantId(),
            conn -> {
              try (PreparedStatement ps = prepare(conn, sql)) {
                ps.setLong(1, rowId);
                try (ResultSet rs = ps.executeQuery()) {
                  return rs.next() ? MysqlValues.readRow(rs) : null;
                }
              }
            });
    if (row == null) {
      throw new RowNotFoundException();
    }
    return row;
  }

  private static DataStoreFeatureUnsupportedException unsupported(String featureKorean) {
    return new DataStoreFeatureUnsupportedException(DataStoreBackend.MYSQL, featureKorean);
  }

  // ---------- upsert ----------

  @Override
  public UpsertResult upsertBatch(
      String tableName,
      List<String> columns,
      List<String> pkColumns,
      List<Map<String, Object>> rows,
      Long importId,
      Map<String, String> columnTypes) {
    return upsert(tableName, columns, pkColumns, rows, importId, null, columnTypes);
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
    return upsert(tableName, columns, pkColumns, rows, importId, progressCallback, columnTypes);
  }

  /**
   * PK 기준 upsert. {@code ON DUPLICATE KEY UPDATE} 의 영향 행 수는 삽입/갱신을 가르지 못하므로(같은 값으로 갱신하면 0) 청크마다 ①
   * 청크 안 PK 중복을 마지막 행 우선으로 정리하고 ② 기존 키를 먼저 조회한 뒤 ③ 행 별칭 upsert 를 배치로 실행하고 ④ inserted = 정리된 행 수 − 기존
   * 키 수, updated = 기존 키 수로 센다. 전부 같은 커넥션이라 앞 청크가 넣은 행은 뒤 청크에서 「기존」으로 보인다(PG 의 xmax 판정과 같은 결과).
   */
  private UpsertResult upsert(
      String tableName,
      List<String> columns,
      List<String> pkColumns,
      List<Map<String, Object>> rows,
      Long importId,
      BiConsumer<Integer, Integer> progress,
      Map<String, String> columnTypes) {
    checkWrite(tableName, columnTypes);
    if (rows.isEmpty()) {
      return new UpsertResult(0, 0);
    }
    if (pkColumns.isEmpty()) {
      throw new IllegalStateException("UPSERT mode requires at least one primary key column");
    }
    if (!columns.containsAll(pkColumns)) {
      throw new IllegalArgumentException("PK 컬럼은 적재 컬럼에 포함돼야 합니다");
    }
    Ctx c = ctx("upsertBatch");
    String sql = MysqlDmlSql.upsert(c.schema(), tableName, columns, pkColumns, importId != null);
    int total = rows.size();
    return connections.withDml(
        c.tenantId(),
        conn -> {
          int inserted = 0;
          int updated = 0;
          int processed = 0;
          KeyShape shape = keyShape(conn, c.schema(), tableName, pkColumns);
          try (PreparedStatement ps = prepare(conn, sql)) {
            for (int start = 0; start < total; start += DataStoreBatching.CHUNK) {
              int end = Math.min(start + DataStoreBatching.CHUNK, total);
              List<Map<String, Object>> chunk =
                  UpsertKeys.dedupeLastWins(
                      rows.subList(start, end), pkColumns, shape.kinds(), shape.scales());
              int existing = countExisting(conn, c.schema(), tableName, pkColumns, shape, chunk);
              for (Map<String, Object> row : chunk) {
                bindRow(ps, columns, row, importId);
                ps.addBatch();
              }
              ps.executeBatch();
              inserted += chunk.size() - existing;
              updated += existing;
              processed += end - start;
              if (progress != null) {
                progress.accept(processed, total);
              }
            }
          }
          return new UpsertResult(inserted, updated);
        });
  }

  /**
   * 대상 PK 컬럼의 비교 모양 — 컬럼 타입별 비교 종류, DECIMAL 컬럼의 실제 스케일(그 밖은 플랫폼 기본값, 쓰이지 않는다), PK 유일 색인이 {@code
   * SHA2(col,256)} 함수 키로 거는 컬럼(조회가 그 색인을 타도록 {@code SHA2} 로 비교한다). 색인은 이름 규칙이 아니라 카탈로그의 실제 색인에서
   * 읽는다.
   */
  private record KeyShape(
      List<UpsertKeys.KeyKind> kinds, List<Integer> scales, Set<String> hashedIndex) {}

  /**
   * 컬럼 논리 타입 → 키 비교 종류. MySQL 은 들어온 값을 <b>컬럼 타입으로 바꿔</b> 저장·비교하므로(VARCHAR 에 숫자 100 → "100", DECIMAL
   * 에 "1.50" → 1.500000, DATETIME(6) 에 나노초 → 마이크로초 반올림, DATE·DATETIME 에 문자열 → 날짜·시각) 배치 값도 같은 모양으로
   * 맞춰야 DB 에서 읽은 키와 같게 보인다. 이 정규화는 Tibero(모든 키 {@code PLAIN})에는 적용하지 않는다.
   */
  private static UpsertKeys.KeyKind keyKind(String logicalType) {
    return switch (logicalType) {
      case "DATE" -> UpsertKeys.KeyKind.DATE;
      case "TIMESTAMP" -> UpsertKeys.KeyKind.DATETIME_MICROS;
      case "VARCHAR", "TEXT" -> UpsertKeys.KeyKind.STRING;
      case "DECIMAL" -> UpsertKeys.KeyKind.DECIMAL;
      case "INTEGER" -> UpsertKeys.KeyKind.INTEGER;
      case "BOOLEAN" -> UpsertKeys.KeyKind.BOOLEAN;
      default -> UpsertKeys.KeyKind.PLAIN;
    };
  }

  private static KeyShape keyShape(
      Connection conn, String schema, String table, List<String> pkColumns) throws SQLException {
    Map<String, MysqlCatalog.ColumnInfo> types = MysqlCatalog.columns(conn, schema, table);
    List<UpsertKeys.KeyKind> kinds = new ArrayList<>();
    List<Integer> scales = new ArrayList<>();
    for (String pk : pkColumns) {
      MysqlCatalog.ColumnInfo info = types.get(pk);
      kinds.add(info == null ? UpsertKeys.KeyKind.PLAIN : keyKind(info.logicalType()));
      // DECIMAL 은 컬럼이 실제로 가진 자릿수로 반올림해 비교한다(decimal(10,2) 는 1.005 를 1.01 로 저장한다). 모르면 플랫폼 기본.
      scales.add(
          info == null || info.scale() == null ? ColumnPhysicalType.DECIMAL_SCALE : info.scale());
    }
    return new KeyShape(kinds, scales, hashedIndex(conn, schema, table, pkColumns));
  }

  /**
   * PK 컬럼 중 유일 색인이 {@code SHA2(col,256)} 함수 키로 거는 컬럼. 컬럼 타입이 필요 없는 승격 경로는 {@link #keyShape} 대신 이것만
   * 불러 컬럼 카탈로그 조회를 아낀다.
   */
  private static Set<String> hashedIndex(
      Connection conn, String schema, String table, List<String> pkColumns) throws SQLException {
    Set<String> hashed = new HashSet<>();
    for (String index : MysqlCatalog.uniqueIndexNames(conn, schema, table)) {
      for (MysqlDdlSql.PkPart part : MysqlCatalog.indexColumns(conn, schema, table, index)) {
        if (part.longString() && pkColumns.contains(part.column())) {
          hashed.add(part.column());
        }
      }
    }
    return hashed;
  }

  /**
   * MERGE 원본 키 중복 검사용 비교 규칙 — {@code pkColumns} 순서대로, 출력 PK 유일 색인이 각 열을 비교하는 방식을 카탈로그에서 읽는다(해시 키
   * 여부, 문자열 열의 문자셋·콜레이션, 그 밖 열의 CAST 대상). 연결은 트랜잭션에 묶지 않는 읽기로 빌려 이 읽기가 메타데이터 잠금을 쥐지 않게 한다.
   *
   * @param tableName 출력 테이블 이름
   * @param pkColumns 병합 키 컬럼(출력 PK 컬럼)
   */
  public List<MysqlPipelineSql.MergeKeyRule> mergeKeyRules(
      String tableName, List<String> pkColumns) {
    DataTableNames.validate(tableName);
    Ctx c = ctx("mergeKeyRules");
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          Set<String> hashed = hashedIndex(conn, c.schema(), tableName, pkColumns);
          Map<String, MysqlCatalog.KeyColumnType> types =
              MysqlCatalog.keyColumnTypes(conn, c.schema(), tableName);
          List<MysqlPipelineSql.MergeKeyRule> rules = new ArrayList<>();
          for (String pk : pkColumns) {
            MysqlCatalog.KeyColumnType t = types.get(pk.toLowerCase(Locale.ROOT));
            // 어느 규칙이 이기는지(해시 → 문자열 → CAST)는 partitionExpression 이 정한다 — 여기서는 카탈로그 값만 옮긴다.
            rules.add(
                new MysqlPipelineSql.MergeKeyRule(
                    pk,
                    hashed.contains(pk),
                    t == null ? null : t.charset(),
                    t == null ? null : t.collation(),
                    t == null ? null : t.castType()));
          }
          return rules;
        });
  }

  /**
   * 정리된 청크 중 대상 테이블에 이미 있는 키의 수. 한 문장에 청크 전체(최대 {@link DataStoreBatching#CHUNK} 행)의 키를 건다. 키
   * 중복·NULL 키 제외와 정규화는 Tibero 저장소와 공용인 {@link UpsertKeys} 가 한다.
   */
  private static int countExisting(
      Connection conn,
      String schema,
      String tableName,
      List<String> pkColumns,
      KeyShape shape,
      List<Map<String, Object>> chunk)
      throws SQLException {
    UpsertKeys.Probe keys = UpsertKeys.probe(chunk, pkColumns, shape.kinds(), shape.scales());
    if (keys.rows().isEmpty()) {
      return 0;
    }
    Set<List<Object>> found = new HashSet<>();
    String sql =
        MysqlDmlSql.existingKeys(
            schema, tableName, pkColumns, keys.rows().size(), shape.hashedIndex());
    try (PreparedStatement ps = prepare(conn, sql)) {
      int i = 1;
      for (Map<String, Object> row : keys.rows()) {
        for (int k = 0; k < pkColumns.size(); k++) {
          Object value = row.get(pkColumns.get(k));
          // 정규화한 값으로 바인딩한다. 문자열 컬럼에 숫자를 그대로 바인딩하면 MySQL 이 문자열 컬럼까지 숫자로 바꿔 비교해(색인을 못 타고 "100.0" 도
          // 100 과 같게 본다), 숫자·날짜 컬럼에 문자열을 바인딩하면 double 로 비교하거나(DECIMAL "1.2345675") 해석이 어긋난다. PLAIN
          // 은 그대로.
          if (shape.kinds().get(k) != UpsertKeys.KeyKind.PLAIN) {
            value = UpsertKeys.normalize(value, shape.kinds().get(k), shape.scales().get(k));
          }
          MysqlValues.bind(ps, i++, value);
        }
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          List<Object> key = new ArrayList<>();
          for (int col = 1; col <= pkColumns.size(); col++) {
            key.add(readKey(rs, col, shape.kinds().get(col - 1), shape.scales().get(col - 1)));
          }
          if (keys.wanted().contains(key)) {
            found.add(key);
          }
        }
      }
    }
    return found.size();
  }

  /**
   * 기존 키 하나를 읽어 배치 키와 비교할 모양으로 정규화한다. BOOLEAN(TINYINT(1)) 은 {@link MysqlValues#read} 가 {@code
   * getBoolean} 으로 1/0 으로 접어 버려 저장된 2·-1 을 잃으므로 {@code getLong} 으로 저장된 숫자 그대로 읽는다.
   */
  private static Object readKey(ResultSet rs, int col, UpsertKeys.KeyKind kind, int scale)
      throws SQLException {
    if (kind == UpsertKeys.KeyKind.BOOLEAN) {
      long v = rs.getLong(col);
      return rs.wasNull() ? null : UpsertKeys.normalize(v, kind, scale);
    }
    return UpsertKeys.normalize(MysqlValues.read(rs, col), kind, scale);
  }

  // ---------- 스테이징 ----------

  /**
   * 대상 테이블의 컬럼 물리 타입을 {@code information_schema} 에서 읽어 같은 타입의 스테이징 테이블(대상의 PK 색인 없음, 입력 순번 {@code
   * _seq BIGINT AUTO_INCREMENT PRIMARY KEY} 포함)을 만든다. DDL 이라 별도 자동 커밋 커넥션({@code withDdl})으로 실행하며,
   * 호출자 트랜잭션 밖에서 불려야 한다. 반환 이름은 파사드의 이름 검증({@code [a-z][a-z0-9_]*})을 통과하는 소문자 {@code stg_<24hex>}
   * 다.
   *
   * <p>DECIMAL 컬럼은 플랫폼 기본(18,6)이 아니라 대상의 실제 {@code DECIMAL(p,s)} 로 만든다(WD-1620). 대상과 같은 자릿수라 구조 검사가
   * 소수 자릿수까지 비교해도 오탐이 없고, 값은 스테이징 INSERT 때 대상 자릿수로 반올림된다.
   */
  @Override
  public String createStagingTable(String targetTableName, List<String> columns) {
    DataTableNames.validate(targetTableName);
    columns.forEach(DataTableNames::validate);
    Ctx c = ctx("createStagingTable");
    String staging = MysqlNames.stagingTableName();
    connections.withDdl(
        c.tenantId(),
        conn -> {
          Map<String, MysqlCatalog.ColumnInfo> types =
              MysqlCatalog.columns(conn, c.schema(), targetTableName);
          // DECIMAL 열이 있을 때만 실제 자릿수를 한 번 더 읽는다 — 없는 출력(대부분)에 카탈로그 조회를 더하지 않게.
          boolean hasDecimal =
              columns.stream()
                  .map(types::get)
                  .anyMatch(i -> i != null && "DECIMAL".equals(i.logicalType()));
          Map<String, String> decimals =
              hasDecimal ? MysqlCatalog.decimalTypes(conn, c.schema(), targetTableName) : Map.of();
          List<String> ddls = new ArrayList<>();
          for (String col : columns) {
            MysqlCatalog.ColumnInfo info = types.get(col);
            if (info == null) {
              throw new IllegalStateException(
                  "Column '" + col + "' not found on table '" + targetTableName + "'");
            }
            String decimal = "DECIMAL".equals(info.logicalType()) ? decimals.get(col) : null;
            ddls.add(
                decimal != null
                    ? decimal
                    : MysqlTypes.columnDdl(info.logicalType(), info.maxLength()));
          }
          MysqlErrors.execute(
              conn, MysqlDmlSql.createStaging(c.schema(), staging, columns, ddls), staging);
          return null;
        });
    return staging;
  }

  /**
   * REPLACE·APPEND 임시(스테이징) 테이블에 행을 쓴다(WD-77). MySQL 도 Tibero 처럼 {@link
   * MysqlDataTableStore#createTempTable} 이 스테이징 모양(사용자 컬럼 + {@code _seq}, {@code id}·{@code
   * _updated_at} 없음)의 {@code stg_<24hex>} 하나만 돌려주므로 항상 스테이징 전용 INSERT 를 한다(WD-1516 — 예전의 원본 모양
   * {@code rtmp_…} 갈래는 없앴다). 스테이징 이름이 아니면 {@link InvalidTableNameException} — 이 경로로 실제 테이블에 쓰는 일이
   * 없게 한다.
   */
  @Override
  public void insertTempBatch(
      String tempTable,
      List<String> columns,
      List<Map<String, Object>> rows,
      Map<String, String> columnTypes) {
    rejectGeometryHints(columnTypes);
    if (!MysqlNames.isStagingName(tempTable)) {
      throw new InvalidTableNameException("'" + tempTable + "' 은(는) MySQL 임시 테이블 이름이 아닙니다");
    }
    insertStagingBatchWithProgress(tempTable, columns, rows, null);
  }

  @Override
  public void insertStagingBatchWithProgress(
      String stagingTable,
      List<String> columns,
      List<Map<String, Object>> rows,
      BiConsumer<Integer, Integer> progressCallback) {
    DataTableNames.validate(stagingTable);
    // 실제 테이블에 이 경로로 쓰지 못하게 한다(insertTempBatch 도 같은 관문을 지난다).
    MysqlNames.requireStagingName(stagingTable);
    if (rows.isEmpty()) {
      return;
    }
    Ctx c = ctx("insertStagingBatch");
    String sql = MysqlDmlSql.insertStaging(c.schema(), stagingTable, columns);
    runInsertChunks(c.tenantId(), sql, columns, rows, null, progressCallback);
  }

  /**
   * 스테이징을 대상에 upsert 한다. 같은 커넥션에서 먼저 집계 한 번으로 「정리 소스 행 수(전체)」와 「그 중 이미 대상에 있는 키 수」를 세고(inserted =
   * 전체 − 기존, updated = 기존), 이어 PK 별 마지막 행만 {@code INSERT … SELECT … ON DUPLICATE KEY UPDATE} 로
   * 반영한다. 반영은 호출자 트랜잭션에 묶여 실패하면 함께 롤백된다. 데이터 크기에 비례하는 문장이라 실행 시간 제한을 걸지 않는다.
   */
  @Override
  public UpsertResult promoteStagingToUpsert(
      String stagingTable,
      String targetTableName,
      List<String> columns,
      List<String> pkColumns,
      Long importId) {
    DataTableNames.validate(stagingTable);
    DataTableNames.validate(targetTableName);
    if (pkColumns.isEmpty()) {
      throw new IllegalStateException("UPSERT mode requires at least one primary key column");
    }
    Ctx c = ctx("promoteStagingToUpsert");
    return connections.withDml(
        c.tenantId(),
        conn -> {
          Set<String> hashed = hashedPk(conn, c, stagingTable, pkColumns);
          Set<String> hashedIndex = hashedIndex(conn, c.schema(), targetTableName, pkColumns);
          String countSql =
              MysqlDmlSql.promoteUpsertCount(
                  c.schema(),
                  targetTableName,
                  stagingTable,
                  columns,
                  pkColumns,
                  hashed,
                  hashedIndex);
          String upsertSql =
              MysqlDmlSql.promoteUpsert(
                  c.schema(),
                  targetTableName,
                  stagingTable,
                  columns,
                  pkColumns,
                  importId != null,
                  hashed);
          long total;
          long existing;
          try (PreparedStatement ps = conn.prepareStatement(countSql);
              ResultSet rs = ps.executeQuery()) {
            rs.next();
            total = rs.getLong(1);
            existing = rs.getLong(2);
          }
          try (PreparedStatement ps = conn.prepareStatement(upsertSql)) {
            if (importId != null) {
              MysqlValues.bind(ps, 1, importId);
            }
            ps.executeUpdate(); // 영향 행 수는 쓰지 않는다
          }
          return new UpsertResult((int) (total - existing), (int) existing);
        });
  }

  /**
   * 대상을 비우고 스테이징을 복사한다. 한 {@code withDml} 호출(= 같은 묶인 커넥션) 안에서 {@code DELETE FROM} → {@code INSERT …
   * SELECT} 순으로 실행하므로 호출자 트랜잭션이 롤백되면 비우기도 함께 되돌아간다({@code TRUNCATE} 는 암묵 커밋이라 쓰지 않는다). PK 가 없으면 중복
   * 정리 없이 모든 행을 복사한다.
   */
  @Override
  public void promoteStagingToReplace(
      String stagingTable, String targetTableName, List<String> columns, List<String> pkColumns) {
    DataTableNames.validate(stagingTable);
    DataTableNames.validate(targetTableName);
    Ctx c = ctx("promoteStagingToReplace");
    String deleteSql = MysqlDmlSql.deleteAll(c.schema(), targetTableName);
    connections.withDml(
        c.tenantId(),
        conn -> {
          String insertSql =
              MysqlDmlSql.promoteReplace(
                  c.schema(),
                  targetTableName,
                  stagingTable,
                  columns,
                  pkColumns,
                  hashedPk(conn, c, stagingTable, pkColumns));
          try (PreparedStatement ps = conn.prepareStatement(deleteSql)) {
            ps.executeUpdate();
          }
          try (PreparedStatement ps = conn.prepareStatement(insertSql)) {
            ps.executeUpdate();
          }
          return null;
        });
  }

  /**
   * 스테이징에서 PK 로 묶을 때 해시({@code SHA2})로 묶어야 하는 컬럼 — 스테이징의 물리 타입이 문자열인 PK. 긴 문자열을 그대로 {@code
   * PARTITION BY} 하면 정렬 키가 잘려(max_sort_length) 서로 다른 값이 한 묶음이 될 수 있다. PK 가 없으면 질의하지 않는다.
   */
  private static Set<String> hashedPk(Connection conn, Ctx c, String staging, List<String> pk)
      throws SQLException {
    if (pk.isEmpty()) {
      return Set.of();
    }
    Set<String> hashed = new HashSet<>();
    MysqlCatalog.columns(conn, c.schema(), staging)
        .forEach(
            (name, info) -> {
              if (pk.contains(name) && MysqlTypes.isString(info.logicalType())) {
                hashed.add(name);
              }
            });
    return hashed;
  }

  /**
   * 스테이징 테이블을 지운다(DDL — 별도 커넥션). 이미 없으면 무시하고 그 밖의 오류는 던진다. 스테이징 이름이 아니면 거부해 실제 테이블을 지우는 일이 없게 한다.
   * 가져오기가 <b>커밋 뒤</b>에 불러야 한다(클래스 Javadoc 의 가져오기 순서).
   */
  @Override
  public void dropStagingTable(String stagingTable) {
    DataTableNames.validate(stagingTable);
    MysqlNames.requireStagingName(stagingTable);
    Ctx c = ctx("dropStagingTable");
    connections.withDdl(c.tenantId(), conn -> dropStaging(conn, c.schema(), stagingTable));
  }

  /**
   * 만든 지 {@code minAge} 가 지난 고아 스테이징 테이블을 지운다(WD-74 A8). 정상 경로에서는 가져오기의 finally 가 {@link
   * #dropStagingTable} 을 부르지만 워커가 강제 종료되면 남는다 — {@code StagingTableCleanupService} 가 READY 외부 저장소
   * 테넌트마다 주기적으로 부른다.
   *
   * <p>대상은 {@code information_schema} 에서 이름이 {@code stg_<24hex>} 이고 {@code _seq} 컬럼이 있는 테이블뿐이다(같은
   * 모양의 사용자 테이블 보호 — 사용자 컬럼은 영문자로 시작하므로 {@code _seq} 일 수 없다). 테넌트 컨텍스트가 필요 없도록 {@code tenantId} 를
   * 직접 받으며, 한 테이블의 삭제 실패는 경고만 남기고 나머지를 계속한다. 스윕은 {@link ExternalStoreConnections#withDdl} 의 풀 없는 단발
   * 커넥션을 쓴다.
   *
   * @return 지운 스테이징 테이블 수
   */
  @Override
  public int dropStaleStagingTables(long tenantId, Duration minAge) {
    String schema = connections.schemaOfTransient(tenantId);
    long ageSeconds = Math.max(0, minAge.toSeconds());
    return connections.withDdl(
        tenantId,
        conn -> {
          List<String> stale = new ArrayList<>();
          try (PreparedStatement ps = conn.prepareStatement(MysqlDmlSql.staleStagingQuery())) {
            ps.setString(1, schema);
            ps.setLong(2, ageSeconds);
            try (ResultSet rs = ps.executeQuery()) {
              while (rs.next()) {
                String name = rs.getString(1);
                if (MysqlNames.isStagingName(name)) {
                  stale.add(name);
                }
              }
            }
          }
          int dropped = 0;
          for (String stg : stale) {
            try {
              dropStaging(conn, schema, stg);
              dropped++;
            } catch (SQLException | RuntimeException e) {
              // MysqlErrors.execute 가 1205(잠금 대기 초과)를 CodedApiException 으로 번역해 던져도 나머지 테이블 정리를 이어
              // 간다.
              // 드라이버 메시지에 접속 정보가 섞일 수 있어 예외 클래스 이름만 남긴다.
              log.warn(
                  "테넌트 {} 고아 스테이징 테이블 삭제 실패(다음 주기에 재시도): {} ({})",
                  tenantId,
                  stg,
                  e.getClass().getName());
            }
          }
          return dropped;
        });
  }

  /** 스테이징 테이블 하나를 {@code DROP TABLE IF EXISTS} 로 지운다 — 이미 없으면 조용히 끝난다. */
  private static Void dropStaging(Connection conn, String schema, String staging)
      throws SQLException {
    MysqlErrors.execute(conn, MysqlDmlSql.dropStaging(schema, staging), staging);
    return null;
  }
}
