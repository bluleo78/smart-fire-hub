package com.smartfirehub.pipeline.service.mysql;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.service.StructureGuard;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;
import org.springframework.web.reactive.function.client.WebClient;

/**
 * 가짜 executor(WD-1516 Task 9) — Python executor 프로세스 경계({@code /execute/python}·{@code
 * /execute/api-call})를 대신한다.
 *
 * <p><b>무엇을 확인하려는가.</b> MySQL 테넌트의 PYTHON·API_CALL 이 실행기 켠 경로에서 api 가 실행기에 <b>무엇을 보내는가</b>다. 진짜
 * executor 는 받은 요청으로 MySQL 스테이징({@code stg_<24hex>})에 행을 넣는데, 그 적재가 일어날 요청이 맞는지를 먼저 단언한다.
 *
 * <ul>
 *   <li>{@code output_table} 이 소문자 {@code stg_<24hex>} 다(실제 출력 표 이름이면 실행기가 PG 처럼 직접 쓰게 된다).
 *   <li>{@code structure_locks} 가 없거나 비어 있다(원격 저장소는 구조 잠금이 없다).
 *   <li>PYTHON 은 {@code script_token} 이 있고, API_CALL 은 없다(조회 도우미 자격은 스크립트만 받는다).
 * </ul>
 *
 * 단언이 어긋나면 예외를 던져 단계를 실패시키고 {@link #violations()} 에도 남긴다 — 시험이 단계 상태와 함께 이 목록이 비었음을 본다. 통과하면
 * JDBC(OWNER 연결)로 그 스테이징에 {@link #willLoad} 가 정한 행을 넣고 {@code rowsLoaded} 를 돌려준다.
 *
 * <p>PG 실행기 창구({@code executeSql}·{@code executeQuery})는 MySQL 테넌트가 부르면 안 된다 — 호출되면 {@link
 * #pgCalls()} 를 올리고 예외로 단계를 실패시킨다. 가짜 db-executor 와 달리 이 클래스는 HTTP 서버가 아니라 {@link ExecutorClient}
 * 자리의 빈이다(스프링이 {@code @Primary} 로 주입).
 */
public class FakeExecutorClient extends ExecutorClient {

  private static final Pattern STAGING = Pattern.compile("stg_[0-9a-f]{24}");

  /** api 가 보낸 요청 하나(어느 창구인지와 본문, PYTHON 이면 슬롯). */
  public record Call(String endpoint, Map<String, Object> request, Integer readSlot) {}

  private final List<Call> calls = new CopyOnWriteArrayList<>();
  private final List<String> violations = new CopyOnWriteArrayList<>();
  private final AtomicInteger pgCalls = new AtomicInteger();
  private volatile List<Map<String, Object>> rowsToLoad = List.of();

  public FakeExecutorClient() {
    // 실제 접속은 하지 않는다 — 모든 창구 메서드를 아래에서 덮어쓴다.
    super(WebClient.builder(), "http://127.0.0.1:1", "unused", 1024, 1800, 1800);
  }

  /** 다음 실행기 호출들이 스테이징에 넣을 행(컬럼명 → 값). 입력 순서가 곧 적재 순서(_seq)다. */
  public void willLoad(List<Map<String, Object>> rows) {
    this.rowsToLoad = rows;
  }

  /** 받은 호출. */
  public List<Call> calls() {
    return List.copyOf(calls);
  }

  /** 계약 위반 목록(비어 있어야 한다). */
  public List<String> violations() {
    return List.copyOf(violations);
  }

  /** MySQL 테넌트가 PG 실행기 창구를 부른 횟수(0 이어야 한다). */
  public int pgCalls() {
    return pgCalls.get();
  }

  /** 시험마다 처음에 부른다. */
  public void reset() {
    calls.clear();
    violations.clear();
    pgCalls.set(0);
    rowsToLoad = List.of();
  }

  @Override
  public PythonExecuteResult executePython(Map<String, Object> request, int readSlot) {
    calls.add(new Call("python", new LinkedHashMap<>(request), readSlot));
    String token = (String) request.get("script_token");
    if (token == null || token.isBlank()) {
      throw violation("PYTHON 요청에 script_token 이 없다");
    }
    int loaded = load(request);
    return new PythonExecuteResult(true, "fake python ok", 0, null, 1, loaded);
  }

  @Override
  public ApiCallExecuteResult executeApiCall(Map<String, Object> request) {
    calls.add(new Call("api-call", new LinkedHashMap<>(request), null));
    if (request.containsKey("script_token")) {
      throw violation("API_CALL 요청에 script_token 이 실렸다");
    }
    int loaded = load(request);
    return new ApiCallExecuteResult(true, loaded, 1, "fake api ok", null, 1);
  }

  /** 공통 단언 뒤 스테이징에 행을 넣는다. 출력 표가 없는 요청(출력 없는 PYTHON)은 0행이다. */
  private int load(Map<String, Object> request) {
    Object locks = request.get("structure_locks");
    if (locks instanceof List<?> l && !l.isEmpty()) {
      throw violation("원격 저장소 요청에 structure_locks 가 비어 있지 않다: " + locks);
    }
    String table = (String) request.get("output_table");
    if (table == null) {
      return 0;
    }
    if (!STAGING.matcher(table).matches()) {
      throw violation("output_table 이 스테이징(stg_<24hex>)이 아니다: " + table);
    }
    long tenantId = TenantContext.require("가짜 executor 적재");
    List<Map<String, Object>> rows = rowsToLoad;
    if (rows.isEmpty()) {
      return 0;
    }
    List<String> columns = new ArrayList<>(rows.get(0).keySet());
    String sql =
        "INSERT INTO `GENIA_T"
            + tenantId
            + "`.`"
            + table
            + "` ("
            + String.join(", ", columns.stream().map(c -> "`" + c + "`").toList())
            + ") VALUES ("
            + String.join(", ", columns.stream().map(c -> "?").toList())
            + ")";
    try (Connection c = FakeDbExecutorServer.INSTANCE.openOwner(tenantId);
        PreparedStatement ps = c.prepareStatement(sql)) {
      for (Map<String, Object> row : rows) {
        for (int i = 0; i < columns.size(); i++) {
          ps.setObject(i + 1, row.get(columns.get(i)));
        }
        ps.executeUpdate();
      }
    } catch (SQLException e) {
      throw new IllegalStateException("가짜 executor 적재 실패: " + e.getMessage(), e);
    }
    return rows.size();
  }

  private IllegalStateException violation(String message) {
    violations.add(message);
    return new IllegalStateException("가짜 executor 계약 위반: " + message);
  }

  // ---- PG 실행기 창구 — MySQL 테넌트가 부르면 안 된다 ----

  @Override
  public SqlExecuteResult executeSql(
      String query,
      List<String> preStatements,
      Long executionId,
      List<StructureGuard> structureGuards) {
    pgCalls.incrementAndGet();
    throw new IllegalStateException("MySQL 테넌트가 PG 실행기 executeSql 을 불렀다");
  }

  @Override
  public QueryExecuteResult executeQuery(String query, int maxRows, boolean readOnly) {
    pgCalls.incrementAndGet();
    throw new IllegalStateException("MySQL 테넌트가 PG 실행기 executeQuery 를 불렀다");
  }
}
