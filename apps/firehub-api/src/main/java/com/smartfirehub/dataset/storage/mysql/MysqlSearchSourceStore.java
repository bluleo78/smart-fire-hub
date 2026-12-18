package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlDataRowStore.prepare;

import com.smartfirehub.dataset.rowsearch.CompiledFilter;
import com.smartfirehub.dataset.rowsearch.RowQueryFilter;
import com.smartfirehub.dataset.rowsearch.SearchSourceReader.SourceRow;
import com.smartfirehub.dataset.rowsearch.SearchSourceStore;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.tenant.TenantContext;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * MySQL 데이터 저장소의 행 검색 원본 읽기({@link SearchSourceStore}, WD-1513). Tibero 구현({@code
 * TiberoSearchSourceStore})과 같은 계약을 MySQL SQL·시계로 채운다. 이것이 있어 qdrant 조합이 MySQL 테넌트에도 행 검색을 켠다.
 *
 * <p><b>연결 — Tibero 와 다르다.</b> Tibero 는 모든 메서드를 {@link ExternalStoreConnections#withDml}(호출자 트랜잭션이
 * 있으면 묶인 커넥션)로 읽지만, 여기서는 모든 메서드를 {@link ExternalStoreConnections#withUnboundRead}(호출마다 자동 커밋 소유 계정
 * 커넥션)로 읽는다. MySQL 은 열린 트랜잭션 안의 {@code SELECT} 도 테이블 메타데이터 잠금을 트랜잭션 끝까지 쥐므로, 행 검색 읽기가 호출자 트랜잭션에 묶이면
 * 같은 트랜잭션 뒤에 오는 별도 커넥션 DDL({@code withDdl} 의 {@code ALTER}·교체 {@code RENAME})이 그 잠금에 막힌다(WD-1511 최종
 * 리뷰 C1 과 같은 함정). 행 검색은 쓰기 없이 읽기만 하므로 같은 트랜잭션의 커밋 안 된 쓰기를 볼 필요가 없다. RO 계정 창구({@code
 * withReadOnlyQuery})는 쓰지 않는다 — 사용자 SQL 용 창구이고, 첫 사용에 권한 보충을 하며, 소유 계정 풀과 같은 읽기를 할 까닭이 없다. 모든 문장에
 * 실행 시간 제한 {@link MysqlDataRowStore#ROW_QUERY_TIMEOUT_SECONDS}(행 조회와 같은 60초)를 건다.
 *
 * <p><b>조사 결과(MySQL 8.4 실서버 컨테이너, 2026-12-18).</b>
 *
 * <ul>
 *   <li>{@code information_schema.INNODB_TRX}(열린 트랜잭션 시작 시각)는 소유 계정·RO 계정 모두 오류 1227(PROCESS 권한
 *       필요)로 읽지 못한다. {@code INNODB_TABLES}(테이블 id)도 같다. 계정은 테넌트 database 권한만 가지므로({@link
 *       MysqlAccountPlan}) Tibero 처럼 「열린 가장 오래된 트랜잭션 시작 시각」으로 책갈피를 잡을 수 없다. {@code PROCESSLIST} 는
 *       자기 계정 스레드만 보이고 트랜잭션 시작 시각이 없다. 그래서 책갈피 후보는 이 JVM 의 열린 묶인 트랜잭션 목록과 안전 여유 두 겹으로 잡는다({@link
 *       #captureCursorCandidate}).
 *   <li>{@code information_schema.TABLES.CREATE_TIME} 은 {@code information_schema_stats_expiry}(기본
 *       86400) 캐시를 타지 않는다 — 기본값 그대로 {@code RENAME} 맞바꾸기 직후 새 테이블 값이 보였다(캐시되어 옛 값이 남은 것은 {@code
 *       TABLE_ROWS}·{@code AUTO_INCREMENT}·{@code UPDATE_TIME} 이었다). 세션 {@code SET
 *       information_schema_stats_expiry = 0} 은 두 계정 모두 되지만 필요 없고, 풀 커넥션의 세션 상태를 바꾸면 다음 대여자에게 새므로 하지
 *       않는다.
 *   <li>{@code CREATE_TIME} 은 초 단위이고, 맞바꾸기뿐 아니라 그 테이블의 모든 DDL({@code ADD COLUMN}·{@code CREATE
 *       INDEX}·{@code RENAME COLUMN}·{@code DROP COLUMN})에서도 그 시각으로 바뀐다.
 * </ul>
 *
 * <p><b>PG 와 다른 점.</b>
 *
 * <ul>
 *   <li>테이블 실체 식별자는 {@code UNIX_TIMESTAMP(CREATE_TIME)}(초). 파이프라인 교체(임시 테이블 → 원자 {@code RENAME})
 *       뒤에는 바뀌고 새 테이블이 {@code id} 를 1 부터 다시 매긴다 — PG swap 과 같은 「세대 재구축」 경로다. 컬럼·색인 DDL 뒤에도 바뀌어(PG
 *       OID 는 그대로) 다음 동기화까지 STALE 이 되고 세대를 다시 만든다(이전 세대 벡터는 원문 해시로 재사용) — 누락은 없고 재처리만 생긴다. 같은 초 안의
 *       맞바꾸기는 값이 같아 세대 재구축을 놓치지만, 새 테이블의 행은 모두 이전 책갈피(안전 여유 {@link #CURSOR_SAFETY_MARGIN} 만큼 이른 값)
 *       뒤에 들어갔으므로 변경분으로 다시 색인되고 옛 id 는 원본 대조 정리가 지운다 — 역시 누락은 없다.
 *   <li>교체 가져오기(REPLACE)는 같은 테이블에 {@code DELETE FROM} 뒤 {@code INSERT … SELECT}({@code
 *       MysqlDataRowStore#promoteStagingToReplace})라 {@code CREATE_TIME} 이 그대로이고, InnoDB {@code
 *       AUTO_INCREMENT} 가 이어져 id 를 재사용하지 않는다 — Tibero 와 같이 {@link #replaceKeepsTable()} 이 참이다.
 *   <li>{@code _updated_at} 은 {@code DATETIME(6)} 이고 소유 커넥션 세션 시간대가 UTC({@code MysqlBackendDialect}
 *       세션 초기화)라 UTC 값이다. 책갈피는 UTC {@link LocalDateTime} 으로 바인딩해 그대로 비교한다.
 *   <li>id 목록은 배열 바인딩이 없어 {@code IN (?, …)} 이고, 자리표시자 상한(65535)과 문장 길이를 넉넉히 밑돌도록 {@link #IN_CHUNK}
 *       개씩 나눠 묻는다.
 * </ul>
 */
@Component
public class MysqlSearchSourceStore implements SearchSourceStore {

  /** IN 목록 한 번에 넣는 id 수 — MySQL 은 IN 개수 상한이 없지만 자리표시자 상한(65535)·문장 길이 안쪽으로 Tibero 와 같게 자른다. */
  static final int IN_CHUNK = 1000;

  /**
   * 책갈피 후보를 서버 지금 시각보다 이르게 잡는 안전 여유 — 책갈피의 <b>둘째 겹</b>(이 JVM 밖의 쓰기용).
   *
   * <p>왜 필요한가: {@code _updated_at} 은 커밋 시각이 아니라 <b>문장 시작 시각</b>({@code CURRENT_TIMESTAMP(6)})이다.
   * 후보를 잡을 때 아직 커밋되지 않은 쓰기의 행은 후보보다 이른 {@code _updated_at} 으로 나중에 나타날 수 있다. Tibero 는 서버의 열린 트랜잭션 시작
   * 시각으로 이를 막지만 MySQL 계정은 {@code INNODB_TRX} 를 읽지 못한다(클래스 조사 결과).
   *
   * <p>겹별로 막는 것:
   *
   * <ul>
   *   <li>첫째 겹 — 이 JVM 의 묶인 쓰기({@code withDml} 이 호출자 트랜잭션에 묶은 커넥션: 가져오기 {@code
   *       promoteStagingToReplace}·upsert·일괄 입력 등). 시간 상한이 없으므로 여유가 아니라 {@link
   *       ExternalStoreConnections#oldestOpenBoundStart} 로 막는다 — 길이와 무관하게 누락이 없다.
   *   <li>둘째 겹(이 값) — 이 JVM 이 볼 수 없는 쓰기: 다른 api 인스턴스의 묶인 쓰기, 파이프라인 Python·db-executor 선행 문장 등 외부
   *       쓰기. 그쪽 상한(Python 실행·선행 문장 1800초)보다 길게 35분을 뺀다. 이 JVM 의 묶이지 않은 자동 커밋 쓰기는 호출 안에서 끝나므로(문장 실행
   *       제한 60초) 이 여유로 충분하다.
   * </ul>
   *
   * <p><b>남는 위험:</b> 다른 api 인스턴스나 외부 쓰기가 35분보다 오래 열려 있으면 그 행은 놓칠 수 있다(막으려면 소유 계정에 PROCESS 권한이
   * 필요하다). 여유가 1초 이상이라 같은 초 안의 테이블 맞바꾸기도 변경분으로 잡힌다.
   *
   * <p>대가: 매 동기화가 최근 35분 안에 바뀐 행을 다시 읽는다. 원문 해시가 같으면 임베딩·색인 쓰기를 건너뛰므로({@code RowSearchSyncService})
   * 중복은 읽기·해시 비교 비용뿐이다.
   */
  static final Duration CURSOR_SAFETY_MARGIN = Duration.ofMinutes(35);

  /**
   * 열린 묶인 트랜잭션 시작 시각(JVM 시계)을 MySQL 시계로 옮긴 뒤 더 빼는 여유.
   *
   * <p>시계 차는 {@link #captureCursorCandidate} 가 MySQL {@code UTC_TIMESTAMP(6)} 와 그 응답을 받은 <b>뒤</b>의
   * JVM 시각으로 잰다 — 응답 뒤 JVM 시각은 서버가 시각을 읽은 순간의 JVM 시각보다 늦으므로 잰 차가 실제보다 작고, 옮긴 시작 시각은 실제보다 이르다(왕복
   * 지연만큼 안전 쪽). 남는 오차는 그 사이 JVM 벽시계가 NTP 로 뒤로 밀리는 경우뿐이라 그것을 덮도록 5초를 더 뺀다. 쓰기 문장은 묶은 뒤에 시작하므로 그 행의
   * {@code _updated_at} 은 옮긴 시작 시각 − 5초보다 늦다.
   */
  static final Duration CLOCK_SKEW_ALLOWANCE = Duration.ofSeconds(5);

  private final ExternalStoreConnections connections;

  /**
   * 실제로 쓰는 안전 여유. 운영은 {@link #CURSOR_SAFETY_MARGIN} 이고, 시험만 아래 패키지 전용 생성자로 줄여 「여유보다 오래 열린 묶인
   * 트랜잭션」을 35분 기다리지 않고 만든다.
   */
  private final Duration cursorSafetyMargin;

  @Autowired
  public MysqlSearchSourceStore(ExternalStoreConnections connections) {
    this(connections, CURSOR_SAFETY_MARGIN);
  }

  /** 시험용 — 안전 여유를 지정한다. 운영 생성자는 {@link #CURSOR_SAFETY_MARGIN} 을 넘긴다. */
  MysqlSearchSourceStore(ExternalStoreConnections connections, Duration cursorSafetyMargin) {
    this.connections = connections;
    this.cursorSafetyMargin = cursorSafetyMargin;
  }

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.MYSQL;
  }

  /** 현재 테넌트 id 와 그 저장소 database(스키마). */
  private record Ctx(long tenantId, String schema) {}

  private Ctx ctx() {
    long tenantId = TenantContext.require("MySQL 행 검색 원본 읽기");
    return new Ctx(tenantId, connections.schemaOf(tenantId));
  }

  @Override
  public boolean replaceKeepsTable() {
    // 교체 가져오기는 같은 테이블을 DELETE FROM 으로 비우고 INSERT … SELECT 로 다시 넣는다(MysqlDataRowStore) —
    // CREATE_TIME 그대로, AUTO_INCREMENT 가 이어져 새 id 가 매겨진다.
    return true;
  }

  /** 테이블 실체 식별자 = {@code UNIX_TIMESTAMP(CREATE_TIME)}(초). 근거와 한계는 클래스 설명. */
  @Override
  public long currentOid(String table) {
    Ctx c = ctx();
    // 이름 검증(DataTableNames) — 바인딩 값이지만 잘못된 이름이 조용히 「없음」이 되지 않게 다른 메서드와 같은 규칙을 먼저 건다.
    MysqlDmlSql.tbl(c.schema(), table);
    String sql =
        "SELECT UNIX_TIMESTAMP(CREATE_TIME) FROM information_schema.TABLES"
            + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?";
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql)) {
            ps.setString(1, c.schema());
            ps.setString(2, table);
            try (ResultSet rs = ps.executeQuery()) {
              if (rs.next()) {
                long created = rs.getLong(1);
                if (!rs.wasNull()) {
                  return created;
                }
              }
            }
          }
          // PG 의 regclass 캐스팅 실패와 같은 자리 — 원본 테이블이 없으면 동기화를 실패시킨다(백오프).
          throw new IllegalStateException("행 검색 원본 테이블을 찾을 수 없습니다: " + table);
        });
  }

  @Override
  public List<SourceRow> fetchChanged(
      String table, List<String> columns, OffsetDateTime cursorValue, long afterId, int limit) {
    Ctx c = ctx();
    StringBuilder sql =
        new StringBuilder("SELECT `id`")
            .append(columns.isEmpty() ? "" : ", " + MysqlDmlSql.cols(columns))
            .append(" FROM ")
            .append(MysqlDmlSql.tbl(c.schema(), table))
            .append(" WHERE `id` > ?");
    if (cursorValue != null) {
      // _updated_at 색인(ix_<table>__updated_at)을 탈 수 있는 범위 조건. 값은 UTC 벽시계로 바꿔 바인딩한다(세션 시간대 UTC).
      sql.append(" AND `_updated_at` >= ?");
    }
    sql.append(" ORDER BY `id` LIMIT ?");
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql.toString())) {
            int i = 1;
            ps.setLong(i++, afterId);
            if (cursorValue != null) {
              MysqlValues.bind(ps, i++, utcWallClock(cursorValue));
            }
            ps.setInt(i, limit);
            List<SourceRow> rows = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
              while (rs.next()) rows.add(new SourceRow(rs.getLong(1), values(rs, columns)));
            }
            return rows;
          }
        });
  }

  @Override
  public Map<Long, Map<String, Object>> fetchRows(
      String table, List<String> columns, Collection<Long> ids) {
    Map<Long, Map<String, Object>> result = new HashMap<>();
    if (ids.isEmpty()) return result;
    Ctx c = ctx();
    String head =
        "SELECT `id`"
            + (columns.isEmpty() ? "" : ", " + MysqlDmlSql.cols(columns))
            + " FROM "
            + MysqlDmlSql.tbl(c.schema(), table)
            + " WHERE `id` IN (";
    connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          for (List<Long> part : chunks(ids)) {
            try (PreparedStatement ps =
                prepare(conn, head + MysqlDmlSql.placeholders(part.size()) + ")")) {
              bindIds(ps, 1, part);
              try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) result.put(rs.getLong(1), values(rs, columns));
              }
            }
          }
          return null;
        });
    return result;
  }

  @Override
  public List<Long> matchingIds(String table, RowQueryFilter filter, int limit) {
    Ctx c = ctx();
    CompiledFilter compiled = filter.toMysql();
    String sql =
        "SELECT t.`id` FROM "
            + MysqlDmlSql.tbl(c.schema(), table)
            + " t WHERE "
            + compiled.sql()
            + " ORDER BY t.`id` LIMIT ?";
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          try (PreparedStatement ps = prepare(conn, sql)) {
            int i = bindAll(ps, 1, compiled.params());
            ps.setInt(i, limit);
            return readIds(ps, new ArrayList<>());
          }
        });
  }

  @Override
  public Set<Long> filterIds(String table, Collection<Long> ids, RowQueryFilter filter) {
    if (ids.isEmpty()) return Set.of();
    Ctx c = ctx();
    CompiledFilter compiled = filter.toMysql();
    String head =
        "SELECT t.`id` FROM " + MysqlDmlSql.tbl(c.schema(), table) + " t WHERE t.`id` IN (";
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          Set<Long> out = new HashSet<>();
          for (List<Long> part : chunks(ids)) {
            String sql = head + MysqlDmlSql.placeholders(part.size()) + ") AND " + compiled.sql();
            try (PreparedStatement ps = prepare(conn, sql)) {
              int i = bindIds(ps, 1, part);
              bindAll(ps, i, compiled.params());
              readIds(ps, out);
            }
          }
          return out;
        });
  }

  @Override
  public Set<Long> existingIds(String table, Collection<Long> ids) {
    if (ids.isEmpty()) return Set.of();
    Ctx c = ctx();
    String head = "SELECT `id` FROM " + MysqlDmlSql.tbl(c.schema(), table) + " WHERE `id` IN (";
    return connections.withUnboundRead(
        c.tenantId(),
        conn -> {
          Set<Long> out = new HashSet<>();
          for (List<Long> part : chunks(ids)) {
            try (PreparedStatement ps =
                prepare(conn, head + MysqlDmlSql.placeholders(part.size()) + ")")) {
              bindIds(ps, 1, part);
              readIds(ps, out);
            }
          }
          return out;
        });
  }

  /**
   * 책갈피 후보 = min(MySQL 서버 지금(UTC, {@code UTC_TIMESTAMP(6)}) − 안전 여유, 이 JVM 의 가장 이른 열린 묶인 트랜잭션
   * 시작(MySQL 시계로 옮김) − {@link #CLOCK_SKEW_ALLOWANCE}). {@code _updated_at} 을 채우는 MySQL 서버 시계 기준이다.
   * 겹별 근거·남는 위험은 {@link #CURSOR_SAFETY_MARGIN}. 중복 색인은 허용, 누락은 막는다. 묶이지 않은 자동 커밋 커넥션이라 호출자 트랜잭션의
   * 스냅숏 시각에 끌려가지 않는다.
   *
   * <p><b>순서.</b> 열린 묶인 트랜잭션 목록은 서버 시각을 읽은 <b>뒤</b>에 본다. 그보다 앞서 묶인 트랜잭션은 아직 열려 있으면 목록에 있고, 이미 끝났으면
   * 커밋돼 이번 동기화 읽기에 보이거나 롤백돼 없다. 서버 시각을 읽은 뒤 묶인 트랜잭션의 쓰기는 문장 시작이 그 뒤라 후보보다 늦다.
   */
  @Override
  public OffsetDateTime captureCursorCandidate() {
    long tenantId = TenantContext.require("MySQL 행 검색 책갈피 후보");
    return connections.withUnboundRead(
        tenantId,
        conn -> {
          LocalDateTime serverNow;
          try (PreparedStatement ps = prepare(conn, "SELECT UTC_TIMESTAMP(6)");
              ResultSet rs = ps.executeQuery()) {
            rs.next();
            serverNow = rs.getObject(1, LocalDateTime.class);
          }
          // 응답을 받은 뒤의 JVM 시각 — 시계 차를 실제보다 작게 재어 옮긴 시작 시각이 이른 쪽으로 틀리게 한다(CLOCK_SKEW_ALLOWANCE).
          Instant jvmAfter = Instant.now();
          LocalDateTime candidate = serverNow.minus(cursorSafetyMargin);
          Optional<Instant> oldest = connections.oldestOpenBoundStart(tenantId);
          if (oldest.isPresent()) {
            Duration serverMinusJvm =
                Duration.between(jvmAfter, serverNow.toInstant(ZoneOffset.UTC));
            LocalDateTime openStart =
                LocalDateTime.ofInstant(oldest.get().plus(serverMinusJvm), ZoneOffset.UTC)
                    .minus(CLOCK_SKEW_ALLOWANCE);
            if (openStart.isBefore(candidate)) {
              candidate = openStart;
            }
          }
          return candidate.atOffset(ZoneOffset.UTC);
        });
  }

  // ---------- 헬퍼 ----------

  /** 책갈피(UTC 시각)를 {@code _updated_at}(UTC 벽시계 DATETIME(6))과 비교할 값으로 바꾼다. */
  private static LocalDateTime utcWallClock(OffsetDateTime cursor) {
    return cursor.withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime();
  }

  /** 요청 컬럼 값을 요청 순서대로 읽는다(1번 열은 id). 키는 메타데이터 이름(소문자) 그대로다. */
  private static Map<String, Object> values(ResultSet rs, List<String> columns)
      throws SQLException {
    Map<String, Object> values = new LinkedHashMap<>();
    for (int i = 0; i < columns.size(); i++) {
      values.put(columns.get(i), MysqlValues.read(rs, i + 2));
    }
    return values;
  }

  private static int bindIds(PreparedStatement ps, int index, List<Long> ids) throws SQLException {
    int i = index;
    for (Long id : ids) ps.setLong(i++, id);
    return i;
  }

  /** 필터 값 바인딩 — {@link MysqlValues#bind}(저장 때와 같은 규칙: 불리언은 TINYINT(1), 날짜는 시간대 밀림 없이). */
  private static int bindAll(PreparedStatement ps, int index, List<Object> params)
      throws SQLException {
    int i = index;
    for (Object p : params) MysqlValues.bind(ps, i++, p);
    return i;
  }

  private static <C extends Collection<Long>> C readIds(PreparedStatement ps, C out)
      throws SQLException {
    try (ResultSet rs = ps.executeQuery()) {
      while (rs.next()) out.add(rs.getLong(1));
    }
    return out;
  }

  /** id 목록을 {@link #IN_CHUNK} 개씩 나눈다. */
  private static List<List<Long>> chunks(Collection<Long> ids) {
    List<Long> all = new ArrayList<>(ids);
    List<List<Long>> out = new ArrayList<>();
    for (int from = 0; from < all.size(); from += IN_CHUNK) {
      out.add(all.subList(from, Math.min(from + IN_CHUNK, all.size())));
    }
    return out;
  }
}
