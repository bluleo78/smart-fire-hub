package com.smartfirehub.dataset;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.smartfirehub.dataset.dto.CategoryRequest;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.UpdateColumnRequest;
import com.smartfirehub.dataset.service.DatasetCategoryService;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 카테고리·필드 수정 창의 편집 충돌 — WD-1953.
 *
 * <p>결함: 창을 연 사이 다른 사람이 바꾼 값이 내 저장에 알림 없이 덮였다. 요청의 {@code expected}(화면이 본 값)를 서버가 행 잠금 뒤 지금 값과 칸마다
 * 비교해, 저장이 바꾸려는 칸을 남도 바꿨으면 409 EDIT_CONFLICT 로 거부한다.
 *
 * <p>{@code DatasetEditConflictTest} 와 같이 HTTP 왕복으로 확인하고, 요청마다 커밋되어야 하므로 클래스 레벨
 * {@code @Transactional} 을 쓰지 않는다.
 */
@AutoConfigureMockMvc
class CategoryAndColumnEditConflictTest extends IntegrationTestBase {

  private static final int ROUNDS = 5;

  private static final String CATEGORY_MESSAGE =
      "이 카테고리는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";
  private static final String COLUMN_MESSAGE = "이 필드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private PasswordEncoder passwordEncoder;
  @Autowired private DatasetService datasetService;
  @Autowired private DatasetCategoryService categoryService;

  private SecurityFixture fx;
  private long editor;
  private Long datasetId;
  private String suffix;
  private final List<Long> categoryIds = new ArrayList<>();

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, passwordEncoder);
    editor = fx.createUser("wd1953-");
    TestUsers.grantRole(dsl, fixtureTransactionTemplate, editor, DEFAULT_TEST_TENANT_ID, "ADMIN");
    suffix = Long.toString(System.nanoTime());
    datasetId =
        inTenantFixture(
                () ->
                    datasetService.createDataset(
                        new CreateDatasetRequest(
                            "wd1953 " + suffix,
                            "wd1953_" + suffix,
                            null,
                            null,
                            "TABLE",
                            "SOURCE",
                            List.of(
                                new DatasetColumnRequest(
                                    "a", "A", "TEXT", null, true, false, null)),
                            null),
                        editor))
            .id();
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.cleanupAll(
        () -> {
          if (datasetId != null) {
            inTenantFixture(() -> datasetService.deleteDataset(datasetId));
          }
        },
        () ->
            categoryIds.forEach(
                id -> inTenantFixture(() -> categoryService.deleteCategory(id, editor))),
        () -> fx.deleteUser(editor));
  }

  // ── 카테고리 ────────────────────────────────────────────────────────────────

  /** 결함 재현: B 가 설명을 바꾼 뒤 A 가 옛 화면으로 이름만 고쳐 저장하면 409 이고 B 의 설명과 옛 이름이 남는다. */
  @Test
  void staleSave_isRejected_andKeepsOthersDescription() throws Exception {
    long id = newCategory("원래", "처음 설명");
    JsonNode opened = category(id);
    String name = opened.get("name").asText();
    ok(saveCategory(id, name, "B 의 설명", expectedOf(opened)));

    MvcResult a = saveCategory(id, name + " A", "처음 설명", expectedOf(opened));

    assertConflict(a, CATEGORY_MESSAGE);
    assertThat(category(id).get("name").asText()).isEqualTo(name);
    assertThat(category(id).get("description").asText()).isEqualTo("B 의 설명");
  }

  @Test
  void category_freshExpected_succeeds_andMissingExpectedOverwrites() throws Exception {
    long id = newCategory("신선", "처음");
    JsonNode opened = category(id);
    String name = opened.get("name").asText();

    ok(saveCategory(id, name, "고침", expectedOf(opened)));
    ok(saveCategory(id, name, "덮어씀", null));

    assertThat(category(id).get("description").asText()).isEqualTo("덮어씀");
  }

  /** 설명이 없는(null) 카테고리를 화면이 빈 문자열이나 null 로 되돌려 보내도 충돌이 아니다. */
  @Test
  void category_nullDescription_matchesEmptyAndNull() throws Exception {
    long id = newCategory("설명없음", null);
    String name = category(id).get("name").asText();

    ok(saveCategory(id, name + " 1", "", expected(name, "")));
    // 앞 저장이 설명을 "" 로 남겼어도 null 기준과 같다
    ok(saveCategory(id, name + " 2", null, expected(name + " 1", null)));
  }

  /** 응답을 잃고 같은 저장을 다시 보내도 충돌이 아니다. */
  @Test
  void category_sameRequestTwice_succeeds() throws Exception {
    long id = newCategory("재전송", "처음");
    Map<String, Object> base = expectedOf(category(id));
    String renamed = base.get("name") + " 새";

    ok(saveCategory(id, renamed, "새 설명", base));
    ok(saveCategory(id, renamed, "새 설명", base));
  }

  /** 옛 기준 + 이미 있는 이름 — 이름 중복보다 충돌을 먼저 알린다. */
  @Test
  void category_staleWithDuplicateName_reportsConflictFirst() throws Exception {
    long other = newCategory("남의이름", null);
    long id = newCategory("내것", "처음");
    JsonNode opened = category(id);
    ok(saveCategory(id, opened.get("name").asText(), "B 의 설명", expectedOf(opened)));

    MvcResult a = saveCategory(id, category(other).get("name").asText(), "처음", expectedOf(opened));

    assertConflict(a, CATEGORY_MESSAGE);
  }

  @Test
  void category_missingId_gets404() throws Exception {
    MvcResult res = saveCategory(999999999L, "없음", null, expected("없음", null));

    assertThat(res.getResponse().getStatus()).as(body(res)).isEqualTo(404);
  }

  // ── 필드 ──────────────────────────────────────────────────────────────────

  /** B 가 설명만 바꾼 뒤 A 가 옛 화면으로 표시명만 고치면(설명은 옛 값) 409 이고 B 저장 직후 상태가 남는다. */
  @Test
  void column_staleSave_isRejected() throws Exception {
    // 화면이 본 설명이 있어야 A 의 요청에 옛 설명이 실린다(null 은 「바꾸지 않음」)
    ok(saveColumn(Map.of("description", "처음 설명")));
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("description", "B 의 설명")));

    Map<String, Object> a = new LinkedHashMap<>(base);
    a.put("displayName", "A 의 표시명");
    a.put("expected", base);
    MvcResult res = saveColumn(a);

    assertConflict(res, COLUMN_MESSAGE);
    assertThat(column().get("displayName").asText()).isEqualTo("A");
    assertThat(column().get("description").asText()).isEqualTo("B 의 설명");
  }

  @Test
  void column_freshExpected_succeeds_andMissingExpectedOverwrites() throws Exception {
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("description", "고침", "expected", base)));
    ok(saveColumn(Map.of("description", "덮어씀")));

    assertThat(column().get("description").asText()).isEqualTo("덮어씀");
  }

  @Test
  void column_nullDescription_matchesEmptyAndNull_andResendSucceeds() throws Exception {
    Map<String, Object> base = columnExpected(column());
    Map<String, Object> emptyBase = new LinkedHashMap<>(base);
    emptyBase.put("description", "");

    ok(saveColumn(Map.of("description", "", "expected", emptyBase)));
    ok(saveColumn(Map.of("displayName", "새 표시명", "expected", base)));
    // 응답을 잃고 같은 저장을 다시 보낸 경우
    ok(saveColumn(Map.of("displayName", "새 표시명", "expected", base)));
  }

  /** 요청에 싣지 않은 칸은 비교하지 않는다 — 둘의 변경이 모두 남는다. */
  @Test
  void column_fieldsNotSent_areNotCompared() throws Exception {
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("description", "B 의 설명")));

    ok(saveColumn(Map.of("displayName", "A 의 표시명", "expected", base)));

    assertThat(column().get("displayName").asText()).isEqualTo("A 의 표시명");
    assertThat(column().get("description").asText()).isEqualTo("B 의 설명");
  }

  /** 남이 순서·기본 키처럼 창이 보내지 않는 항목만 바꿨으면 저장된다. */
  @Test
  void column_orderAndPrimaryKeyChangedByOthers_isNotConflict() throws Exception {
    ok(saveColumn(Map.of("isNullable", false)));
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("isPrimaryKey", true)));
    inTenantFixture(
        () ->
            dsl.execute(
                "UPDATE dataset_column SET column_order = 7 WHERE dataset_id = ?", datasetId));

    Map<String, Object> a = new LinkedHashMap<>(base);
    a.put("displayName", "A 의 표시명");
    a.put("expected", base);
    ok(saveColumn(a));
  }

  @Test
  void column_nullableAndIndexChangedByOthers_isConflict_andMetaKept() throws Exception {
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("isNullable", false, "isIndexed", true)));

    Map<String, Object> a = new LinkedHashMap<>(base);
    a.put("expected", base);
    assertConflict(saveColumn(a), COLUMN_MESSAGE);

    assertThat(column().get("isNullable").asBoolean()).isFalse();
    assertThat(column().get("isIndexed").asBoolean()).isTrue();
  }

  /** 옛 기준 + 알 수 없는 타입 — 타입 검증보다 충돌을 먼저 알린다. */
  @Test
  void column_staleWithUnknownType_reportsConflictFirst() throws Exception {
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("dataType", "INTEGER")));

    assertConflict(saveColumn(Map.of("dataType", "NOPE", "expected", base)), COLUMN_MESSAGE);
  }

  /** 남이 필드명을 바꾼 뒤 옛 화면에서 필드명을 고쳐 저장하면 409 이고 남의 이름이 남는다. */
  @Test
  void column_staleColumnName_isConflict_andRowKept() throws Exception {
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("columnName", "b")));

    assertConflict(saveColumn(Map.of("columnName", "c", "expected", base)), COLUMN_MESSAGE);

    assertThat(column().get("columnName").asText()).isEqualTo("b");
  }

  /** 남이 길이를 바꾼 뒤 옛 화면에서 길이를 고쳐 저장하면 409 이고 남의 길이가 남는다. */
  @Test
  void column_staleMaxLength_isConflict_andRowKept() throws Exception {
    ok(saveColumn(Map.of("dataType", "VARCHAR", "maxLength", 100)));
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("maxLength", 200)));

    assertConflict(saveColumn(Map.of("maxLength", 300, "expected", base)), COLUMN_MESSAGE);

    assertThat(column().get("maxLength").asInt()).isEqualTo(200);
  }

  /** 남이 길이를 바꾼 뒤 옛 화면에서 타입만 바꾸면 그 길이가 사라지므로 409 다 — 요청에 길이가 없어도 본다. */
  @Test
  void column_typeChangeDroppingOthersMaxLength_isConflict_andRowKept() throws Exception {
    ok(saveColumn(Map.of("dataType", "VARCHAR", "maxLength", 100)));
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("maxLength", 200)));

    assertConflict(saveColumn(Map.of("dataType", "TEXT", "expected", base)), COLUMN_MESSAGE);

    assertThat(column().get("dataType").asText()).isEqualTo("VARCHAR");
    assertThat(column().get("maxLength").asInt()).isEqualTo(200);
  }

  /** 길이가 화면이 본 그대로면 타입을 바꿀 수 있고, 타입을 그대로 둔 저장은 길이가 달라져도 막지 않는다. */
  @Test
  void column_typeChangeWithSeenMaxLength_succeeds_andSameTypeIgnoresLength() throws Exception {
    ok(saveColumn(Map.of("dataType", "VARCHAR", "maxLength", 100)));
    Map<String, Object> base = columnExpected(column());
    ok(saveColumn(Map.of("maxLength", 200)));

    ok(saveColumn(Map.of("dataType", "VARCHAR", "displayName", "표시", "expected", base)));
    assertThat(column().get("maxLength").asInt()).isEqualTo(200);

    ok(saveColumn(Map.of("dataType", "TEXT", "expected", columnExpected(column()))));
    assertThat(column().get("dataType").asText()).isEqualTo("TEXT");
    assertThat(column().get("maxLength").isNull()).isTrue();
  }

  /** 설명이 없는(null) 항목에 화면이 빈 문자열을 기준으로 새 설명을 저장해도 충돌이 아니다. */
  @Test
  void nullDescription_emptyExpected_acceptsNewDescription() throws Exception {
    Map<String, Object> base = columnExpected(column());
    assertThat(base.get("description")).isNull();
    base.put("description", "");
    ok(saveColumn(Map.of("description", "새 설명", "expected", base)));
    assertThat(column().get("description").asText()).isEqualTo("새 설명");

    long id = newCategory("빈기준", null);
    String name = category(id).get("name").asText();
    ok(saveCategory(id, name, "새 설명", expected(name, "")));
    assertThat(category(id).get("description").asText()).isEqualTo("새 설명");
  }

  // ── 동시 저장 ────────────────────────────────────────────────────────────────

  @Test
  void category_concurrentSaves_onlyOneSucceeds() throws Exception {
    long id = newCategory("동시", "0");
    for (int i = 0; i < ROUNDS; i++) {
      JsonNode current = category(id);
      String name = current.get("name").asText();
      var base = new CategoryRequest.Expected(name, current.get("description").asText());
      String left = "왼쪽 " + i;
      String right = "오른쪽 " + i;

      assertOneWins(
          runTogether(
              () -> categoryService.updateCategory(id, name, left, base, editor),
              () -> categoryService.updateCategory(id, name, right, base, editor)));
    }
  }

  @Test
  void column_concurrentSaves_onlyOneSucceeds() throws Exception {
    for (int i = 0; i < ROUNDS; i++) {
      JsonNode current = column();
      long columnId = current.get("id").asLong();
      var base =
          new UpdateColumnRequest.Expected(
              "a",
              current.get("displayName").asText(),
              "TEXT",
              null,
              true,
              false,
              current.get("description").isNull() ? null : current.get("description").asText());
      UpdateColumnRequest left = displayNameRequest("왼쪽 " + i, base);
      UpdateColumnRequest right = displayNameRequest("오른쪽 " + i, base);

      assertOneWins(
          runTogether(
              () -> datasetService.updateColumn(datasetId, columnId, left, editor),
              () -> datasetService.updateColumn(datasetId, columnId, right, editor)));
    }
  }

  // ── 헬퍼 ──────────────────────────────────────────────────────────────────

  private static UpdateColumnRequest displayNameRequest(
      String displayName, UpdateColumnRequest.Expected expected) {
    return new UpdateColumnRequest(null, displayName, null, null, null, null, null, null, expected);
  }

  private static void assertOneWins(List<Object> outcomes) {
    assertThat(outcomes.stream().filter("ok"::equals).count()).as("%s", outcomes).isEqualTo(1);
    assertThat(outcomes.stream().filter(o -> o instanceof EditConflictException).count())
        .as("%s", outcomes)
        .isEqualTo(1);
  }

  /** 두 작업을 같은 순간에 출발시키고 각 결과를 돌려준다 — 성공이면 "ok", 실패면 그 예외. */
  private List<Object> runTogether(Runnable left, Runnable right) throws Exception {
    CyclicBarrier start = new CyclicBarrier(2);
    List<CompletableFuture<Object>> futures = new ArrayList<>();
    for (Runnable task : List.of(left, right)) {
      futures.add(
          CompletableFuture.supplyAsync(
              () -> {
                try {
                  start.await(10, TimeUnit.SECONDS);
                  inTenantFixture(task);
                  return "ok";
                } catch (Exception e) {
                  return e;
                }
              }));
    }
    List<Object> outcomes = new ArrayList<>();
    for (CompletableFuture<Object> f : futures) {
      outcomes.add(f.get(60, TimeUnit.SECONDS));
    }
    return outcomes;
  }

  private long newCategory(String name, String description) {
    String unique = name + " " + suffix.substring(suffix.length() - 8);
    long id =
        inTenantFixture(() -> categoryService.createCategory(unique, description, editor)).id();
    categoryIds.add(id);
    return id;
  }

  private static Map<String, Object> expected(String name, String description) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("name", name);
    m.put("description", description);
    return m;
  }

  private static Map<String, Object> expectedOf(JsonNode category) {
    return expected(text(category, "name"), text(category, "description"));
  }

  /** 필드 수정 창이 기준으로 보내는 칸(기본 키 없음). */
  private static Map<String, Object> columnExpected(JsonNode column) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("columnName", text(column, "columnName"));
    m.put("displayName", text(column, "displayName"));
    m.put("dataType", text(column, "dataType"));
    m.put("maxLength", column.get("maxLength").isNull() ? null : column.get("maxLength").asInt());
    m.put("isNullable", column.get("isNullable").asBoolean());
    m.put("isIndexed", column.get("isIndexed").asBoolean());
    m.put("description", text(column, "description"));
    return m;
  }

  private static String text(JsonNode node, String field) {
    JsonNode value = node.get(field);
    return value == null || value.isNull() ? null : value.asText();
  }

  private JsonNode category(long id) throws Exception {
    for (JsonNode c : json("/api/v1/dataset-categories")) {
      if (c.get("id").asLong() == id) {
        return c;
      }
    }
    throw new AssertionError("카테고리 없음: " + id);
  }

  private JsonNode column() throws Exception {
    return json("/api/v1/datasets/" + datasetId).get("columns").get(0);
  }

  private JsonNode json(String url) throws Exception {
    MvcResult result = mockMvc.perform(get(url).header("Authorization", token())).andReturn();
    assertThat(result.getResponse().getStatus()).as(body(result)).isEqualTo(200);
    return objectMapper.readTree(body(result));
  }

  private MvcResult saveCategory(
      long id, String name, String description, Map<String, Object> expected) throws Exception {
    Map<String, Object> body = expected(name, description);
    if (expected != null) {
      body.put("expected", expected);
    }
    return send("/api/v1/dataset-categories/" + id, body);
  }

  private MvcResult saveColumn(Map<String, Object> body) throws Exception {
    long columnId = column().get("id").asLong();
    return send("/api/v1/datasets/" + datasetId + "/columns/" + columnId, body);
  }

  private MvcResult send(String url, Map<String, Object> body) throws Exception {
    return mockMvc
        .perform(
            put(url)
                .header("Authorization", token())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)))
        .andReturn();
  }

  private static void ok(MvcResult result) throws Exception {
    assertThat(result.getResponse().getStatus()).as(body(result)).isEqualTo(204);
  }

  private void assertConflict(MvcResult result, String message) throws Exception {
    assertThat(result.getResponse().getStatus()).as(body(result)).isEqualTo(409);
    JsonNode res = objectMapper.readTree(body(result));
    assertThat(res.get("code").asText()).isEqualTo(EditConflictException.CODE);
    assertThat(res.get("message").asText()).isEqualTo(message);
  }

  private static String body(MvcResult result) throws Exception {
    return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
  }

  private String token() {
    return "Bearer " + jwt.generateAccessToken(editor, "u" + editor, DEFAULT_TEST_TENANT_ID);
  }
}
