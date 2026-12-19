package com.smartfirehub.pipeline.service.mysql;

import com.smartfirehub.dataset.storage.mysql.MysqlSqlLexer;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import tools.jackson.databind.json.JsonMapper;

/**
 * 가짜 db-executor(WD-1516 Task 9) — api 의 {@code DbExecutorClient} 가 실제로 HTTP 로 부르는 외부 프로세스 경계를
 * 대신한다.
 *
 * <p><b>무엇을 확인하려는가.</b> api 가 만든 MySQL 문장(스텝 방언의 {@code INSERT … SELECT}·{@code ON DUPLICATE
 * KEY}·선행 {@code DELETE}, 사용자 DML)이 <b>실제 MySQL 에서 도는지</b>와 db-executor 가 돌려줄 응답
 * 모양(snake_case·{@code db_error})을 api 가 올바로 읽는지다. 그래서 받은 {@code /execute/sql} 의 선행 문장과 본문을 테넌트
 * OWNER 연결 하나(자동 커밋 끔)에서 <b>한 트랜잭션</b>으로 실행하고, 본문이 실패하면 전체를 롤백한다(진짜 db-executor 의 계약). {@code
 * /execute/probe} 는 진짜와 같은 {@code SELECT * FROM (…) AS probe__ WHERE 1 = 0} 감싸기로 {@code
 * ResultSetMetaData} 를 읽는다.
 *
 * <p><b>하지 않는 것.</b> 선행 문장 형식 규칙({@code PreStatementRule})·SQL 가드·타임아웃·취소 되묻기는 재현하지 않는다 — 그 거부 규칙은
 * db-executor 자체 시험의 몫이다(F-19). {@code /execute/load}·{@code /execute/query} 는 api 실행 흐름이 부르지
 * 않으므로(적재는 api 의 {@code withDml}, 스크립트 조회는 실행기가 부른다) 만들지 않는다.
 *
 * <p>JVM 하나에 서버 하나({@link #INSTANCE})다 — 스프링 컨텍스트가 {@code app.db-executor.base-url} 로 이 주소를 받으므로
 * 주소가 시험 클래스마다 달라지면 컨텍스트 캐시가 쪼개져 느려진다. 테넌트마다 OWNER 연결 공급자를 {@link #register} 로 등록한다.
 */
public final class FakeDbExecutorServer {

  /** 전 시험이 공유하는 서버. */
  public static final FakeDbExecutorServer INSTANCE = new FakeDbExecutorServer();

  /**
   * api 의 {@code app.db-executor.internal-token} 으로 내려 주는 값 — 헤더가 다르면 401 이라 토큰 배선이 어긋나면 시험이 깨진다.
   */
  public static final String TOKEN = "fake-db-executor-token";

  /** 받은 요청 하나(경로와 본문). 시험이 api 가 보낸 문장을 단언하는 재료다. */
  public record Recorded(String path, Map<String, Object> body) {

    public String query() {
      return (String) body.get("query");
    }

    @SuppressWarnings("unchecked")
    public List<String> preStatements() {
      Object pre = body.get("preStatements");
      return pre == null ? List.of() : (List<String>) pre;
    }

    public long tenantId() {
      return ((Number) body.get("tenantId")).longValue();
    }
  }

  /** 문장 한 줄 연결 실패 시험을 위한 잠금 대기 상한(초) — 진짜 1205 를 짧게 만들려고 세션에 건다. */
  static final int LOCK_WAIT_SECONDS = 2;

  private final JsonMapper mapper = JsonMapper.builder().build();
  private final Map<Long, Supplier<Connection>> owners = new ConcurrentHashMap<>();
  private final List<Recorded> requests = new CopyOnWriteArrayList<>();
  private final HttpServer server;

  private FakeDbExecutorServer() {
    try {
      server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    } catch (IOException e) {
      throw new IllegalStateException("가짜 db-executor 를 띄우지 못했습니다", e);
    }
    server.createContext("/execute/sql", ex -> handle(ex, this::executeSql));
    server.createContext("/execute/probe", ex -> handle(ex, this::probe));
    // 요청마다 스레드를 쓴다 — 취소·잠금 대기 시험에서 요청 둘이 겹칠 수 있다. 데몬이라 JVM 종료를 막지 않는다.
    server.setExecutor(
        Executors.newCachedThreadPool(
            r -> {
              Thread t = new Thread(r, "fake-db-executor");
              t.setDaemon(true);
              return t;
            }));
    server.start();
  }

  /** api 가 {@code app.db-executor.base-url} 로 받을 주소. */
  public String baseUrl() {
    return "http://127.0.0.1:" + server.getAddress().getPort();
  }

  /** 테넌트의 OWNER 연결 공급자를 등록한다 — 호출마다 새 연결을 돌려줘야 한다(요청이 닫는다). */
  public void register(long tenantId, Supplier<Connection> ownerConnection) {
    owners.put(tenantId, ownerConnection);
  }

  /** 시험 종료 때 테넌트 등록을 뺀다. */
  public void unregister(long tenantId) {
    owners.remove(tenantId);
  }

  /** 테넌트 OWNER 연결을 새로 연다 — 가짜 executor 가 스테이징에 행을 넣을 때도 같은 연결을 쓴다. */
  public Connection openOwner(long tenantId) {
    Supplier<Connection> supplier = owners.get(tenantId);
    if (supplier == null) {
      throw new IllegalStateException("OWNER 연결이 등록되지 않은 테넌트: " + tenantId);
    }
    return supplier.get();
  }

  /** 지금까지 받은 요청. */
  public List<Recorded> requests() {
    return List.copyOf(requests);
  }

  /** 경로별 요청. */
  public List<Recorded> requests(String path) {
    return requests.stream().filter(r -> r.path().equals(path)).toList();
  }

  /** 기록을 비운다 — 시험마다 처음에 부른다. */
  public void clear() {
    requests.clear();
  }

  // ---------------------------------------------------------------- 요청 처리

  @FunctionalInterface
  private interface Endpoint {
    Map<String, Object> run(Map<String, Object> body) throws Exception;
  }

  @SuppressWarnings("unchecked")
  private void handle(HttpExchange ex, Endpoint endpoint) throws IOException {
    try (ex) {
      if (!("Internal " + TOKEN).equals(ex.getRequestHeaders().getFirst("Authorization"))) {
        ex.sendResponseHeaders(401, -1);
        return;
      }
      Map<String, Object> body = mapper.readValue(ex.getRequestBody().readAllBytes(), Map.class);
      requests.add(new Recorded(ex.getRequestURI().getPath(), body));
      Map<String, Object> response;
      try {
        response = endpoint.run(body);
      } catch (Exception e) {
        response = failure(e);
      }
      byte[] bytes = mapper.writeValueAsString(response).getBytes(StandardCharsets.UTF_8);
      ex.getResponseHeaders().add("Content-Type", "application/json");
      ex.sendResponseHeaders(200, bytes.length);
      ex.getResponseBody().write(bytes);
    }
  }

  /**
   * 선행 문장 + 본문을 OWNER 연결 한 트랜잭션에서 실행한다. 어느 하나라도 실패하면 롤백하고 {@code db_error} 에 MySQL 오류 번호를 싣는다(진짜
   * 응답과 같은 필드명). 세션 잠금 대기 상한은 {@link #LOCK_WAIT_SECONDS} 로 줄여 1205 시험이 50초를 기다리지 않게 한다.
   */
  private Map<String, Object> executeSql(Map<String, Object> body) throws SQLException {
    long tenantId = ((Number) body.get("tenantId")).longValue();
    String query = (String) body.get("query");
    @SuppressWarnings("unchecked")
    List<String> pre = (List<String>) body.getOrDefault("preStatements", List.of());
    try (Connection c = openOwner(tenantId)) {
      c.setAutoCommit(false);
      // 오류가 선행(출력 비우기) 단계에서 났는지 — 진짜 SqlRunner 의 failedInPre 처럼 본문 오류와 가른다.
      boolean failedInPre = !pre.isEmpty();
      try (Statement st = c.createStatement()) {
        st.execute("SET SESSION innodb_lock_wait_timeout = " + LOCK_WAIT_SECONDS);
        for (String p : pre) {
          st.execute(p);
        }
        failedInPre = false;
        st.execute(query);
        int affected = Math.max(st.getUpdateCount(), 0);
        c.commit();
        Map<String, Object> ok = new LinkedHashMap<>();
        ok.put("success", true);
        ok.put("row_count", affected);
        ok.put("execution_log", affected + " rows affected");
        return ok;
      } catch (SQLException e) {
        c.rollback();
        // 잠금 오류를 출력 탓(OUTPUT_BUSY)으로 볼지는 진짜 db-executor 의 판정표를 그대로 따른다({@link #outputLock}).
        return failureResponse(e, outputLock(failedInPre, e.getErrorCode(), query, pre));
      }
    }
  }

  /** 본문을 {@code WHERE 1 = 0} 으로 감싸 결과 컬럼 메타만 읽는다 — 진짜 {@code MysqlBackend.probeSql} 과 같은 감싸기. */
  private Map<String, Object> probe(Map<String, Object> body) throws SQLException {
    long tenantId = ((Number) body.get("tenantId")).longValue();
    String wrapped = "SELECT * FROM (\n" + body.get("query") + "\n) AS probe__ WHERE 1 = 0";
    try (Connection c = openOwner(tenantId);
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery(wrapped)) {
      ResultSetMetaData md = rs.getMetaData();
      List<Map<String, Object>> columns = new ArrayList<>();
      for (int i = 1; i <= md.getColumnCount(); i++) {
        Map<String, Object> col = new LinkedHashMap<>();
        col.put("name", md.getColumnLabel(i));
        col.put("jdbc_type", md.getColumnType(i));
        col.put("type_name", md.getColumnTypeName(i));
        col.put("precision", md.getPrecision(i));
        col.put("scale", md.getScale(i));
        columns.add(col);
      }
      Map<String, Object> ok = new LinkedHashMap<>();
      ok.put("success", true);
      ok.put("columns", columns);
      return ok;
    } catch (SQLException e) {
      return failure(e);
    }
  }

  /**
   * 진짜 db-executor({@code MysqlBackend.OUTPUT_BUSY})의 출력 탓 잠금 오류 안내 문구 — 글자를 일부러 복사해 둔다. api 의
   * {@code MysqlPipelineSql.OUTPUT_BUSY} 와 글자까지 같아야 한다는 계약을 시험이 그 상수로 대조한다. {@link #outputLock} 이
   * 참일 때만 쓴다.
   */
  static final String OUTPUT_BUSY = "같은 출력에 다른 실행이 쓰는 중입니다 — 잠시 뒤 다시 실행하세요";

  /**
   * 진짜 db-executor({@code MysqlBackend.LOCK_CONFLICT}) 의 중립 잠금 문구 — 출력 탓으로 단정하지 않는 잠금 오류({@link
   * #outputLock} 이 거짓)에 쓴다.
   */
  static final String LOCK_CONFLICT = "다른 실행과 잠금이 겹쳐 실행하지 못했습니다 — 잠시 뒤 다시 실행하세요";

  /** MySQL 잠금 대기 초과. */
  private static final int ER_LOCK_WAIT_TIMEOUT = 1205;

  /** MySQL 교착. */
  private static final int ER_LOCK_DEADLOCK = 1213;

  /**
   * REPLACE 비우기 선행문 {@code DELETE FROM `<스키마>`.`<출력 테이블>`} — 진짜 {@code
   * PreStatementRule.mysqlDeleteAll} 과 같은 모양에서 출력 테이블 이름을 꺼낸다(가짜는 테넌트 스키마를 모르므로 스키마 이름은 대조하지 않는다).
   */
  private static final Pattern DELETE_ALL =
      Pattern.compile("^DELETE FROM `[^`]+`\\.`([a-z][a-z0-9_]*)`$");

  /** 선행문 없는 요청(사용자 DML·APPEND·MERGE)과 probe 의 실패 응답 — 잠금 오류는 늘 중립 문구다. */
  private static Map<String, Object> failure(Exception e) {
    return failureResponse(e, false);
  }

  /**
   * 잠금 오류(1205·1213)를 「같은 출력에 다른 실행이 쓰는 중」(OUTPUT_BUSY)으로 볼지 — 진짜 db-executor 의 판정표(WD-1622, {@code
   * SqlRunner} 의 {@code outputLock}·{@code MysqlBackend.bodyLockMayBeOutput}·{@code
   * bodyReferencesOutput})를 그대로 옮긴다. 가짜가 실제보다 넓게 OUTPUT_BUSY 로 답하면 api 쪽 회귀를 숨기므로 표가 같아야 한다.
   *
   * <ul>
   *   <li>선행(출력 비우기) 단계의 잠금 오류 — 1205·1213 모두 출력 탓.
   *   <li>본문의 교착(1213) — 본문이 선행 DELETE 가 비우는 출력 테이블을 다룰 때만 출력 탓.
   *   <li>본문의 잠금 대기 초과(1205), 출력을 다루지 않는 본문의 1213, 선행문 없는 요청 — 중립 문구(LOCK_CONFLICT).
   * </ul>
   *
   * <p>본문의 출력 참조는 이름이 식별자 경계로 나오는지만 본다 — 진짜처럼 문자열 리터럴·주석을 가리지는 않는다(api 가 만드는 본문에는 그런 겹침이 없다). 잠금
   * 오류가 아닌 코드는 이 값과 상관없이 원문 그대로다.
   *
   * @param failedInPre 오류가 선행문 단계에서 났는가
   * @param code MySQL 오류 번호
   * @param body 본문 SQL
   * @param pre 요청의 선행문
   */
  static boolean outputLock(boolean failedInPre, int code, String body, List<String> pre) {
    if (failedInPre) {
      return true;
    }
    return code == ER_LOCK_DEADLOCK && bodyReferencesOutput(body, pre);
  }

  /**
   * 본문이 선행 DELETE 가 비우는 출력 테이블 이름을 식별자로 쓰는가(진짜 {@code MysqlBackend.bodyReferencesOutput} 의 줄인 판).
   */
  private static boolean bodyReferencesOutput(String body, List<String> pre) {
    String lower = body.toLowerCase(Locale.ROOT);
    for (String p : pre) {
      Matcher m = DELETE_ALL.matcher(p);
      if (m.matches() && containsIdentifier(lower, m.group(1))) {
        return true;
      }
    }
    return false;
  }

  /**
   * {@code text} 에 {@code name} 이 앞뒤가 식별자 문자가 아닌 채로 나오는가 — api 의 {@link
   * MysqlSqlLexer#isIdentChar}(진짜 db-executor 와 같은 규칙) 기준.
   */
  private static boolean containsIdentifier(String text, String name) {
    for (int at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
      int end = at + name.length();
      boolean leftOk = at == 0 || !MysqlSqlLexer.isIdentChar(text.charAt(at - 1));
      boolean rightOk = end == text.length() || !MysqlSqlLexer.isIdentChar(text.charAt(end));
      if (leftOk && rightOk) {
        return true;
      }
    }
    return false;
  }

  /**
   * 실패 응답 — SQL 오류면 오류 번호·SQLState 를 {@code db_error} 에 싣는다. 잠금 오류(1205·1213)는 진짜 db-executor 처럼
   * 드라이버 원문 대신 안내 문구로 바꾼다(코드는 유지): {@code outputLock} 이면 {@link #OUTPUT_BUSY}, 아니면 {@link
   * #LOCK_CONFLICT}.
   *
   * @param outputLock 잠금 오류를 출력 탓으로 볼 단계인가({@link #outputLock})
   */
  private static Map<String, Object> failureResponse(Exception e, boolean outputLock) {
    Map<String, Object> out = new LinkedHashMap<>();
    out.put("success", false);
    out.put("error", e.getMessage());
    if (e instanceof SQLException sql) {
      boolean busy =
          sql.getErrorCode() == ER_LOCK_WAIT_TIMEOUT || sql.getErrorCode() == ER_LOCK_DEADLOCK;
      String message = sql.getMessage();
      if (busy) {
        message = outputLock ? OUTPUT_BUSY : LOCK_CONFLICT;
        out.put("error", message);
      }
      Map<String, Object> dbError = new LinkedHashMap<>();
      dbError.put("code", sql.getErrorCode());
      dbError.put("message", message);
      dbError.put("sql_state", sql.getSQLState());
      out.put("db_error", dbError);
    }
    return out;
  }
}
