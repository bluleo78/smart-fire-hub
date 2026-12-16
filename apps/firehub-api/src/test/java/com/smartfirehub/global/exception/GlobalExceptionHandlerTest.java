package com.smartfirehub.global.exception;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.smartfirehub.dataset.service.DataExceptionTranslator;
import com.smartfirehub.global.config.SecurityConfig;
import com.smartfirehub.global.platformdb.postgres.PostgresPlatformDbErrors;
import com.smartfirehub.global.security.JwtAuthenticationFilter;
import com.smartfirehub.global.security.JwtProperties;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.permission.service.PermissionService;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.user.exception.UserNotFoundException;
import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.List;
import org.apache.tomcat.util.http.InvalidParameterException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.context.support.DefaultMessageSourceResolvable;
import org.springframework.core.DefaultParameterNameDiscoverer;
import org.springframework.core.MethodParameter;
import org.springframework.core.annotation.SynthesizingMethodParameter;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.validation.method.MethodValidationResult;
import org.springframework.validation.method.ParameterValidationResult;
import org.springframework.web.ErrorResponseException;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.server.ResponseStatusException;
import teststub.mvcerror.SpringMvcStandardErrorStubController;

@SuppressWarnings("null")
@WebMvcTest(controllers = ExceptionStubController.class)
@Import({SecurityConfig.class, JwtAuthenticationFilter.class, GlobalExceptionHandler.class})
class GlobalExceptionHandlerTest {

  // WebMvcConfig 가 DatasetAccessInterceptor(→DatasetAccessGuard)를 등록하므로 슬라이스에도 빈이 있어야 한다.
  // 목은 아무것도 던지지 않아 숨김 판정은 통과 처리된다(실제 판정은 DatasetRouteHidingTest 가 검증).
  @MockitoBean private DatasetAccessGuard datasetAccessGuard;

  @Autowired private MockMvc mockMvc;

  @MockitoBean private JwtTokenProvider jwtTokenProvider;

  @MockitoBean private JwtProperties jwtProperties;

  @MockitoBean private PermissionService permissionService;

  /** 처리 메서드를 직접 부르는 단위 검증용 인스턴스(MockMvc 를 거치지 않는 경우). */
  private final GlobalExceptionHandler handler =
      new GlobalExceptionHandler(new PostgresPlatformDbErrors());

  // --- Tests -----------------------------------------------------------------

  @Test
  void usernameAlreadyExists_returns409() throws Exception {
    mockMvc
        .perform(get("/test/exception/username-exists"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.status").value(409))
        .andExpect(jsonPath("$.error").value("Conflict"))
        .andExpect(jsonPath("$.message").value("Username already exists"));
  }

  @Test
  void invalidCredentials_returns401() throws Exception {
    mockMvc
        .perform(get("/test/exception/invalid-credentials"))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.status").value(401))
        .andExpect(jsonPath("$.error").value("Unauthorized"))
        .andExpect(jsonPath("$.message").value("Invalid credentials"));
  }

  @Test
  void invalidToken_returns401() throws Exception {
    mockMvc
        .perform(get("/test/exception/invalid-token"))
        .andExpect(status().isUnauthorized())
        .andExpect(jsonPath("$.status").value(401))
        .andExpect(jsonPath("$.error").value("Unauthorized"))
        .andExpect(jsonPath("$.message").value("Invalid token"));
  }

  @Test
  void accessDenied_returns403() throws Exception {
    mockMvc
        .perform(get("/test/exception/access-denied"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.status").value(403))
        .andExpect(jsonPath("$.error").value("Forbidden"))
        .andExpect(jsonPath("$.message").value("Access denied"));
  }

  @Test
  void userNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/user-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value(UserNotFoundException.MESSAGE));
  }

  @Test
  void roleNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/role-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value("역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void datasetNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/dataset-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value("데이터셋을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void pipelineNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/pipeline-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value("파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void triggerNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/trigger-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value("트리거를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다."));
  }

  @Test
  void aiSessionNotFound_returns404() throws Exception {
    mockMvc
        .perform(get("/test/exception/ai-session-not-found"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.status").value(404))
        .andExpect(jsonPath("$.error").value("Not Found"))
        .andExpect(jsonPath("$.message").value("AI 세션을 찾을 수 없습니다: 99"));
  }

  @Test
  void illegalArgument_returns400() throws Exception {
    mockMvc
        .perform(get("/test/exception/illegal-argument"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value("Illegal argument"));
  }

  @Test
  void systemRoleModification_returns400() throws Exception {
    mockMvc
        .perform(get("/test/exception/system-role-modification"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value("Cannot modify system role"));
  }

  @Test
  void importValidation_returns400_withErrorsMap() throws Exception {
    mockMvc
        .perform(get("/test/exception/import-validation"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value("Import validation failed"))
        .andExpect(jsonPath("$.errors.error_0").value("Row 1: missing value"))
        .andExpect(jsonPath("$.errors.error_1").value("Row 2: invalid type"));
  }

  @Test
  void cyclicDependency_returns400() throws Exception {
    mockMvc
        .perform(get("/test/exception/cyclic-dependency"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value("Cyclic dependency detected"));
  }

  @Test
  void scriptExecution_returns500() throws Exception {
    mockMvc
        .perform(get("/test/exception/script-execution"))
        .andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.status").value(500))
        .andExpect(jsonPath("$.error").value("Internal Server Error"))
        .andExpect(jsonPath("$.message").value("Script execution failed"));
  }

  @Test
  void dataIntegrityViolation_returns409() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.status").value(409))
        .andExpect(jsonPath("$.error").value("Conflict"))
        .andExpect(jsonPath("$.message").value("데이터 무결성 오류로 저장할 수 없습니다"));
  }

  /**
   * 분류되지 않은 제약조건 위반이라도 원문 DB 메시지(테이블·컬럼명)가 사용자 응답에 새면 안 된다 (#320). 상세는 서버 로그에만 남기고 응답은 일반화된 문구만
   * 전달한다.
   */
  @Test
  void dataIntegrityViolation_unclassifiedCause_doesNotLeakRawDbMessage() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-unclassified"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.status").value(409))
        .andExpect(jsonPath("$.message").value("데이터 무결성 오류로 저장할 수 없습니다"))
        .andExpect(jsonPath("$.message", not(containsString("dataset_mapping"))))
        .andExpect(jsonPath("$.message", not(containsString("tenant_id"))))
        .andExpect(jsonPath("$.message", not(containsString("relation"))));
  }

  /**
   * 분류되는 세 원인은 각자 고정된 사용자 메시지를 갖는다(#320 — 원문 concat 없음). WD-99 부터 영어 원문 대신 한국어 문구다 — 화면이 이 문구를 그대로
   * 띄운다.
   */
  @Test
  void dataIntegrityViolation_classifiedCauses_keepStableMessagesWithoutRawDetail()
      throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation/duplicate"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 같은 값이 있어 저장할 수 없습니다"));

    mockMvc
        .perform(get("/test/exception/data-integrity-violation/fk"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("연결할 항목을 찾을 수 없습니다"));

    mockMvc
        .perform(get("/test/exception/data-integrity-violation/check"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("입력값이 제약 조건을 만족하지 않습니다"))
        .andExpect(jsonPath("$.message", not(containsString("ck_dataset_status"))));
  }

  /** (WD-400) 기본 보안 등급이 없어 등급 열이 NULL 이 된 삽입은 일반 무결성 문구 대신 고칠 곳을 알려 주고, 원문(열·테이블 이름)은 싣지 않는다. */
  @Test
  void dataIntegrityViolation_missingDefaultSecurityLevel_explainsCause() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-pg/not-null/level"))
        .andExpect(status().isConflict())
        .andExpect(
            jsonPath("$.message").value("기본 보안 등급이 없어 저장할 수 없습니다. 설정 › 데이터 보안에서 기본 등급을 지정하세요"))
        .andExpect(jsonPath("$.message", not(containsString("security_level_id"))));

    // 다른 열의 NOT NULL 위반은 메시지·행 값에 security_level_id 가 섞여도 일반 문구다.
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-pg/not-null/other-column"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("데이터 무결성 오류로 저장할 수 없습니다"));
  }

  /**
   * (WD-99) 외래 키 위반은 방향에 따라 문구가 다르다 — 삭제 쪽(다른 곳에서 참조 중)과 삽입·수정 쪽(연결 대상 없음)을 한 문구로 쓰면 한쪽에서 반대 뜻이 된다.
   * 판별할 수 없으면 중립 문구다. 어느 경우에도 테이블·제약 이름 원문은 응답에 없다.
   */
  @Test
  void dataIntegrityViolation_foreignKey_messageFollowsDirection() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation/fk-delete"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("다른 곳에서 사용 중이라 삭제할 수 없습니다"))
        .andExpect(jsonPath("$.message", not(containsString("pipeline_step"))));

    // 메시지에 방향 단서가 없어도 PostgreSQL 세부(still referenced)로 삭제 쪽임을 안다.
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-pg/fk-delete-detail"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("다른 곳에서 사용 중이라 삭제할 수 없습니다"));

    mockMvc
        .perform(get("/test/exception/data-integrity-violation/fk-unknown"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("연결된 항목 때문에 처리할 수 없습니다"))
        .andExpect(jsonPath("$.message", not(containsString("fk_x"))));
  }

  /**
   * (WD-98) DB 데이터 오류(22xxx)는 영어 「Data integrity violation」(409)이 아니라 한국어 사유의 400 이다. SQL 문·내부
   * 테이블명·DB 원문은 응답에 새지 않는다.
   */
  @Test
  void dataIntegrityViolation_dataError22xxx_returns400WithKoreanReason() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-data-error/numeric"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(
            jsonPath("$.message")
                .value("저장할 수 없는 값이 있어 처리하지 못했습니다: 숫자 범위를 넘는 값이 있습니다(소수 컬럼은 정수부 최대 12자리)"))
        .andExpect(jsonPath("$.message", not(containsString("Data integrity"))))
        .andExpect(jsonPath("$.message", not(containsString("secret_tbl"))))
        .andExpect(jsonPath("$.message", not(containsString("overflow"))));

    mockMvc
        .perform(get("/test/exception/data-integrity-violation-data-error/varchar"))
        .andExpect(status().isBadRequest())
        .andExpect(
            jsonPath("$.message")
                .value("저장할 수 없는 값이 있어 처리하지 못했습니다: 'code' 컬럼에 글자 수 제한(최대 3자)을 넘는 값이 있습니다"));
  }

  /**
   * (WD-266) Tibero 데이터 오류(벤더 코드 -5111, 숫자 자릿수 초과)도 PG 22003 과 같은 400 + 한국어 사유다. 드라이버 원문은 응답에 새지
   * 않는다.
   */
  @Test
  void tiberoNumberOverflow_returns400WithSameReasonAsPg() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-tibero/number-overflow"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(
            jsonPath("$.message")
                .value(
                    "저장할 수 없는 값이 있어 처리하지 못했습니다: "
                        + DataExceptionTranslator.describeDataError("22003", null, null)))
        .andExpect(jsonPath("$.message", not(containsString("secret"))));
  }

  /** (WD-98) 22xxx 가 아닌 제약조건 위반(중복 키 23505)은 400 이 아니라 409 중복 문구다(WD-99 부터 한국어). */
  @Test
  void dataIntegrityViolation_nonDataError_keeps409() throws Exception {
    mockMvc
        .perform(get("/test/exception/data-integrity-violation-data-error/duplicate"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("이미 같은 값이 있어 저장할 수 없습니다"));
  }

  @Test
  void methodArgumentNotValid_returns400_withFieldErrors() throws Exception {
    mockMvc
        .perform(
            post("/test/exception/method-argument-not-valid")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"name\": \"\"}"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value(GlobalExceptionHandler.VALIDATION_FAILED_MESSAGE))
        .andExpect(jsonPath("$.errors.name").isNotEmpty());
  }

  @Test
  void accountLocked_returns429() throws Exception {
    mockMvc
        .perform(get("/test/exception/account-locked"))
        .andExpect(status().isTooManyRequests())
        .andExpect(jsonPath("$.status").value(429))
        .andExpect(jsonPath("$.error").value("Too Many Requests"))
        .andExpect(
            jsonPath("$.message").value("Too many failed login attempts. Please try again later."));
  }

  @Test
  void unexpectedError_returns500_withGenericMessage() throws Exception {
    mockMvc
        .perform(get("/test/exception/unexpected-error"))
        .andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.status").value(500))
        .andExpect(jsonPath("$.error").value("Internal Server Error"))
        .andExpect(jsonPath("$.message").value("예기치 않은 오류가 발생했습니다. 잠시 후 다시 시도하세요."));
  }

  /** 지원하지 않는 HTTP 메서드 요청 시 500 대신 405 반환 확인 (#197) */
  @Test
  void unsupportedHttpMethod_returns405() throws Exception {
    mockMvc
        .perform(post("/test/exception/unexpected-error"))
        .andExpect(status().isMethodNotAllowed())
        .andExpect(jsonPath("$.status").value(405))
        .andExpect(jsonPath("$.error").value("Method Not Allowed"))
        .andExpect(jsonPath("$.message").value("지원하지 않는 HTTP 메서드입니다."));
  }

  /**
   * 데이터셋 애드혹 쿼리 경로(#385 Task 3)에서 SqlValidator 가 던지는 UnsafeSqlException 이 500 으로 새지 않고, 파이프라인 SQL
   * 스텝(#136)과 동일하게 400 + ErrorResponse 로 매핑되는지 고정한다. DatasetController → DatasetDataService →
   * DataTableQueryService 어디에도 이 예외를 가로채는 try/catch 가 없으므로(코드 확인 완료), 이 핸들러 매핑이 실제 사용자 응답의 전부다.
   */
  @Test
  void unsafeSql_returns400_notInternalServerError() throws Exception {
    mockMvc
        .perform(get("/test/exception/unsafe-sql"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(jsonPath("$.message").value(containsString("public.user")));
  }

  /**
   * Tibero 미한정 테이블 거부(UnsafeSqlException 하위 타입, WD-81)는 하위 클래스여도 handleUnsafeSql 이 잡아 500 이 아니라 400
   * + 원문 문구로 나간다 — 지표 SQL 저장 선검사가 이 예외를 전파하면 사용자는 이 응답을 받는다.
   */
  @Test
  void tiberoUnqualifiedTable_returns400_withExactMessage() throws Exception {
    mockMvc
        .perform(get("/test/exception/tibero-unqualified-table"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(
            jsonPath("$.message")
                .value(SqlValidator.tiberoUnqualifiedTableMessage("GENIA_T5", "orders")));
  }

  /**
   * 커밋 전 응답의 IOException 은 빈 200 이 아니라 일반 예외와 같은 형식의 500 JSON 이어야 한다(WD-204). 예전엔 void 핸들러가 로그만 남겨
   * 화면이 성공으로 오인했다. 원문 메시지는 노출하지 않는다.
   */
  @Test
  void ioException_uncommitted_returns500Json_notEmpty200() throws Exception {
    mockMvc
        .perform(get("/test/exception/io-error"))
        .andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.status").value(500))
        .andExpect(jsonPath("$.message").value("예기치 않은 오류가 발생했습니다. 잠시 후 다시 시도하세요."))
        .andExpect(content().string(not(containsString("Unsupported Excel format"))));
  }

  /** SSE 요청(Accept: text/event-stream)이라도 협상 실패 없이 JSON 500 이 나가야 한다. */
  @Test
  void ioException_uncommitted_withEventStreamAccept_stillReturns500Json() throws Exception {
    mockMvc
        .perform(get("/test/exception/io-error").accept(MediaType.TEXT_EVENT_STREAM))
        .andExpect(status().isInternalServerError())
        .andExpect(jsonPath("$.status").value(500));
  }

  /** 클라이언트 연결 끊김(Broken pipe)은 기존처럼 본문 없이 조용히 끝낸다(bfd5c1fc 의도 유지). */
  @Test
  void ioException_clientDisconnected_staysSilent() throws Exception {
    mockMvc.perform(get("/test/exception/io-broken-pipe")).andExpect(content().string(""));
  }

  /** 이미 커밋된(스트리밍 중) 응답에는 아무것도 쓰지 않는다 — 핸들러가 null(처리 완료)을 돌려준다. */
  @Test
  void ioException_committedResponse_returnsNull() {
    MockHttpServletResponse response = new MockHttpServletResponse();
    response.setCommitted(true);
    assertThat(
            handler.handleIOException(
                new java.io.IOException("Unsupported"), new MockHttpServletRequest(), response))
        .isNull();
  }

  /**
   * 커밋된 응답이면 일반 처리(500 길)도 본문을 쓰지 않고 null 이다(WD-626 — SSE 에 JSON 이 섞이지 않게). 커밋 여부는 요청 문맥의 응답에서 보므로
   * 실제 디스패치처럼 문맥을 세운다.
   */
  @Test
  void genericException_committedResponse_returnsNull() {
    MockHttpServletRequest request = new MockHttpServletRequest();
    withCommittedResponse(
        request,
        () -> assertThat(handler.handleException(new RuntimeException("boom"), request)).isNull());
  }

  /** 커밋된 응답이면 4xx 표준 예외 길도 본문을 쓰지 않는다(WD-626). */
  @Test
  void standard4xxException_committedResponse_returnsNull() {
    MockHttpServletRequest request = new MockHttpServletRequest();
    withCommittedResponse(
        request,
        () ->
            assertThat(
                    handler.handleException(
                        new ResponseStatusException(HttpStatus.CONFLICT), request))
                .isNull());
  }

  /** 잘못된 퍼센트 인코딩 쿼리는 409 영문 원문이 아니라 400 한국어 안내로 답한다(WD-1598). */
  @Test
  void invalidParameterEncoding_returns400WithKoreanMessage() throws Exception {
    mockMvc
        .perform(get("/test/exception/invalid-parameter"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.error").value("Bad Request"))
        .andExpect(
            jsonPath("$.message").value(GlobalExceptionHandler.INVALID_PARAMETER_ENCODING_MESSAGE))
        .andExpect(content().string(not(containsString("Character decoding failed"))))
        .andExpect(content().string(not(containsString("prefix"))))
        .andExpect(content().string(not(containsString("has been ignored"))))
        .andExpect(content().string(not(containsString("value [%]"))));
  }

  /** 파라미터 수 초과(413)는 상태를 지키고 한국어 기본 문구로 답하며 원문을 숨긴다(WD-1598). */
  @Test
  void invalidParameter_tooMany_returns413() throws Exception {
    mockMvc
        .perform(get("/test/exception/invalid-parameter-too-many"))
        .andExpect(status().isPayloadTooLarge())
        .andExpect(jsonPath("$.message").value("요청을 처리할 수 없습니다."))
        .andExpect(content().string(not(containsString("maximum number"))));
  }

  /** 일반 도메인 IllegalStateException 은 여전히 409 + 원래 메시지다(WD-1598 회귀 방지). */
  @Test
  void illegalState_stillReturns409() throws Exception {
    mockMvc
        .perform(get("/test/exception/illegal-state"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.message").value("마지막 ADMIN 은 비활성화할 수 없습니다"));
  }

  /** 4xx 가 아닌 errorCode(0·500)는 400 으로 강제한다 — toHttpStatus 는 5xx 를 그대로 두기 때문(WD-1598). */
  @Test
  void invalidParameter_nonClientCode_returns400() {
    for (int code : new int[] {0, 500}) {
      var res =
          handler.handleInvalidParameter(
              new InvalidParameterException("x", code), new MockHttpServletRequest());
      assertThat(res.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
      assertThat(res.getBody().message())
          .isEqualTo(GlobalExceptionHandler.INVALID_PARAMETER_ENCODING_MESSAGE);
    }
  }

  /** 커밋된 응답이면 전용 처리(IllegalStateException 409)도 본문을 쓰지 않는다 — 확인이 json() 한곳에 있다(WD-626). */
  @Test
  void specificHandler_committedResponse_returnsNull() {
    MockHttpServletRequest request = new MockHttpServletRequest();
    withCommittedResponse(
        request,
        () ->
            assertThat(handler.handleIllegalState(new IllegalStateException("x"), request))
                .isNull());
  }

  /** 커밋 전이면 4xx 표준 예외는 그 상태 그대로이고, 409 는 상태별 안내 문구다(WD-626). */
  @Test
  void standard4xxException_notCommitted_keepsStatus() {
    var res =
        handler.handleException(
            new ResponseStatusException(HttpStatus.CONFLICT), new MockHttpServletRequest());
    assertThat(res.getStatusCode().value()).isEqualTo(409);
    assertThat(res.getBody().message()).isEqualTo("요청이 현재 상태와 충돌합니다.");
  }

  /** 401·403 표준 예외도 상태별 안내 문구다(WD-626). */
  @Test
  void standard4xxException_unauthorizedAndForbidden_useStatusMessages() {
    assertThat(
            handler
                .handleException(
                    new ErrorResponseException(HttpStatus.UNAUTHORIZED),
                    new MockHttpServletRequest())
                .getBody()
                .message())
        .isEqualTo("인증이 필요합니다.");
    assertThat(
            handler
                .handleException(
                    new ErrorResponseException(HttpStatus.FORBIDDEN), new MockHttpServletRequest())
                .getBody()
                .message())
        .isEqualTo("이 작업을 할 권한이 없습니다.");
  }

  /** 406: 응답 형식에 JSON 과 text/event-stream 이 함께 있으면 둘 다 안내한다(SSE 전용으로 안내하지 않는다, WD-626). */
  @Test
  void notAcceptable_jsonAndEventStream_mentionsBoth() {
    var res =
        handler.handleMediaTypeNotAcceptable(
            new HttpMediaTypeNotAcceptableException(
                List.of(MediaType.APPLICATION_JSON, MediaType.TEXT_EVENT_STREAM)),
            new MockHttpServletRequest());
    assertThat(res.getStatusCode().value()).isEqualTo(406);
    assertThat(res.getBody().message())
        .contains("application/json 또는 text/event-stream")
        .doesNotContain("으로만");
  }

  /** 406·415 의 형식 정리는 와일드카드를 건너뛰고 +json 을 JSON 으로 본다(WD-626). */
  @Test
  void mediaTypeMessages_skipWildcardsAndTreatPlusJsonAsJson() {
    var notAcceptable =
        handler.handleMediaTypeNotAcceptable(
            new HttpMediaTypeNotAcceptableException(
                List.of(MediaType.ALL, MediaType.valueOf("application/*+json"))),
            new MockHttpServletRequest());
    assertThat(notAcceptable.getBody().message()).contains("application/json 으로만");
    assertThat(notAcceptable.getBody().message()).doesNotContain("*/*");
    var unsupported =
        handler.handleMediaTypeNotSupported(
            new HttpMediaTypeNotSupportedException(
                MediaType.TEXT_PLAIN,
                List.of(MediaType.ALL, MediaType.valueOf("application/*+json"))),
            new MockHttpServletRequest());
    assertThat(unsupported.getBody().message()).contains("application/json 이어야");
  }

  /**
   * ResponseStatusException 의 reason 은 언어와 무관하게 사용자에게 보이지 않고 상태별 기본 문구다(WD-649) — 사용자 문구가 필요한 곳은
   * 도메인 예외(IllegalStateException 409 등)를 쓴다.
   */
  @Test
  void responseStatusReason_neverShown() {
    var english =
        handler.handleException(
            new ResponseStatusException(HttpStatus.BAD_REQUEST, "Required part missing"),
            new MockHttpServletRequest());
    assertThat(english.getStatusCode().value()).isEqualTo(400);
    assertThat(english.getBody().message()).isEqualTo("요청이 올바르지 않습니다.");
    var korean =
        handler.handleException(
            new ResponseStatusException(HttpStatus.CONFLICT, "이미 공유된 쿼리입니다 (id=3)"),
            new MockHttpServletRequest());
    assertThat(korean.getStatusCode().value()).isEqualTo(409);
    assertThat(korean.getBody().message()).isEqualTo("요청이 현재 상태와 충돌합니다.");
  }

  /** 5xx 표준 예외는 그 상태와 헤더를 그대로 쓰고, reason 이 있어도 기본 문구다(WD-649). */
  @Test
  void standard5xxException_keepsStatusAndHeaders() {
    ErrorResponseException unavailable = new ErrorResponseException(HttpStatus.SERVICE_UNAVAILABLE);
    unavailable.getHeaders().set("Retry-After", "60");
    var res = handler.handleException(unavailable, new MockHttpServletRequest());
    assertThat(res.getStatusCode().value()).isEqualTo(503);
    assertThat(res.getHeaders().getFirst("Retry-After")).isEqualTo("60");
    assertThat(res.getBody().status()).isEqualTo(503);
    assertThat(res.getBody().message())
        .isEqualTo(GlobalExceptionHandler.SERVICE_UNAVAILABLE_MESSAGE);

    var notImplemented =
        handler.handleException(
            new ResponseStatusException(HttpStatus.NOT_IMPLEMENTED, "내부 상세 SecretModule"),
            new MockHttpServletRequest());
    assertThat(notImplemented.getStatusCode().value()).isEqualTo(501);
    assertThat(notImplemented.getBody().message())
        .isEqualTo(GlobalExceptionHandler.NOT_IMPLEMENTED_MESSAGE);

    // 별도 문구가 없는 5xx(502)는 공통 500 문구로 답하되 상태는 그대로다.
    var badGateway =
        handler.handleException(
            new ErrorResponseException(HttpStatus.BAD_GATEWAY), new MockHttpServletRequest());
    assertThat(badGateway.getStatusCode().value()).isEqualTo(502);
    assertThat(badGateway.getBody().message())
        .isEqualTo(GlobalExceptionHandler.UNEXPECTED_ERROR_MESSAGE);
  }

  /** 커밋된 응답이면 5xx 표준 예외 길도 본문을 쓰지 않는다(WD-649 — 상태 보존이 SSE 를 깨지 않게). */
  @Test
  void standard5xxException_committedResponse_returnsNull() {
    MockHttpServletRequest request = new MockHttpServletRequest();
    withCommittedResponse(
        request,
        () ->
            assertThat(
                    handler.handleException(
                        new ErrorResponseException(HttpStatus.SERVICE_UNAVAILABLE), request))
                .isNull());
  }

  /** 406: 응답 형식이 여럿이면 전부 나열한다(WD-649). 하나면 기존처럼 「으로만」이다. */
  @Test
  void notAcceptable_multipleFormats_listsAll() {
    var two =
        handler.handleMediaTypeNotAcceptable(
            new HttpMediaTypeNotAcceptableException(
                List.of(MediaType.APPLICATION_JSON, MediaType.valueOf("text/csv"))),
            new MockHttpServletRequest());
    assertThat(two.getBody().message())
        .contains("application/json 또는 text/csv 으로 제공합니다.")
        .doesNotContain("으로만");
    var three =
        handler.handleMediaTypeNotAcceptable(
            new HttpMediaTypeNotAcceptableException(
                List.of(
                    MediaType.APPLICATION_JSON,
                    MediaType.valueOf("text/csv"),
                    MediaType.TEXT_EVENT_STREAM)),
            new MockHttpServletRequest());
    assertThat(three.getBody().message())
        .contains("application/json, text/csv 또는 text/event-stream 으로 제공합니다.");
    var sseOnly =
        handler.handleMediaTypeNotAcceptable(
            new HttpMediaTypeNotAcceptableException(List.of(MediaType.TEXT_EVENT_STREAM)),
            new MockHttpServletRequest());
    assertThat(sseOnly.getBody().message()).contains("text/event-stream(SSE)");
  }

  /** 헤더가 왔지만 변환 결과가 없으면(빈 숫자 헤더 등) 「값이 올바르지 않습니다」다(WD-626). */
  @Test
  void missingHeaderAfterConversion_saysInvalidValue() throws Exception {
    MethodParameter parameter =
        new MethodParameter(
            SpringMvcStandardErrorStubController.class.getMethod(
                "requiredNumberHeader", Long.class),
            0);
    var afterConversion =
        handler.handleMissingRequestHeader(
            new MissingRequestHeaderException("X-N", parameter, true),
            new MockHttpServletRequest());
    assertThat(afterConversion.getBody().errors()).containsEntry("X-N", "'X-N' 헤더 값이 올바르지 않습니다.");
    var missing =
        handler.handleMissingRequestHeader(
            new MissingRequestHeaderException("X-N", parameter, false),
            new MockHttpServletRequest());
    assertThat(missing.getBody().errors()).containsEntry("X-N", "'X-N' 헤더가 필요합니다.");
  }

  // --- 컨트롤러 메서드 검증의 반환값 분기 (WD-649 — 파라미터 키 규칙은 WD-640 의 ValidationErrorShapeTest) -----------

  /**
   * 반환값 검증 실패는 클라이언트 입력 오류가 아니다 — 입력 오류 문구·errors(arg-1) 가 아니라 서버 오류 길(500 「예기치 않은 오류」, errors 없음)로
   * 간다(WD-649 리뷰).
   */
  @Test
  void handlerMethodValidation_returnValue_goesToServerErrorPath() {
    MethodParameter returnType = param("returnsValue", -1);
    var ex =
        new HandlerMethodValidationException(
            MethodValidationResult.create(
                new ValidationTargets(),
                returnType.getMethod(),
                List.of(valueErrors(returnType, "NotBlank", "비어 있으면 안 됩니다."))));
    assertThat(ex.isForReturnValue()).isTrue();

    var res = handler.handleHandlerMethodValidation(ex, new MockHttpServletRequest());

    assertThat(res.getStatusCode().value()).isEqualTo(500);
    assertThat(res.getBody().message()).isEqualTo(GlobalExceptionHandler.UNEXPECTED_ERROR_MESSAGE);
    assertThat(res.getBody().errors()).isNull();
  }

  /** 검증 대상 메서드 모음 — MethodParameter·애너테이션을 만들기 위한 것으로 실제로 호출하지 않는다. */
  @SuppressWarnings("unused")
  static class ValidationTargets {
    String returnsValue() {
      return "";
    }
  }

  /**
   * ValidationTargets 의 메서드 파라미터(-1 = 반환값). 운영의 HandlerMethod 파라미터처럼 애너테이션을 합성(@AliasFor 반영)하는
   * SynthesizingMethodParameter 를 쓰고, 파라미터 이름을 읽을 수 있게 이름 탐색을 켠다.
   */
  private static MethodParameter param(String methodName, int index) {
    Method method =
        Arrays.stream(ValidationTargets.class.getDeclaredMethods())
            .filter(m -> m.getName().equals(methodName))
            .findFirst()
            .orElseThrow();
    MethodParameter parameter = new SynthesizingMethodParameter(method, index);
    parameter.initParameterNameDiscovery(new DefaultParameterNameDiscoverer());
    return parameter;
  }

  /** 값 파라미터 위반 하나(코드 = 제약 이름). */
  private static ParameterValidationResult valueErrors(
      MethodParameter parameter, String code, String message) {
    // 마지막 인자는 원본 위반(unwrap) 조회 — 처리는 쓰지 않아 위반 객체 자신을 돌려준다.
    return new ParameterValidationResult(
        parameter,
        null,
        List.of(new DefaultMessageSourceResolvable(new String[] {code}, message)),
        null,
        null,
        null,
        (error, type) -> error);
  }

  /** 요청 문맥에 커밋된 응답을 세운 채 실행하고 문맥을 원래대로 지운다. */
  private static void withCommittedResponse(MockHttpServletRequest request, Runnable body) {
    MockHttpServletResponse response = new MockHttpServletResponse();
    response.setCommitted(true);
    RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(request, response));
    try {
      body.run();
    } finally {
      RequestContextHolder.resetRequestAttributes();
    }
  }

  /** 엑셀/CSV 를 읽지 못한 경우 400 + 한국어 안내, POI 원문은 본문에 없다(WD-204). */
  @Test
  void fileUnreadable_returns400_koreanWithoutParserText() throws Exception {
    mockMvc
        .perform(get("/test/exception/file-unreadable"))
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.status").value(400))
        .andExpect(jsonPath("$.message").value("엑셀 파일을 읽을 수 없습니다. 파일이 손상되었거나 엑셀 형식이 아닙니다."))
        .andExpect(content().string(not(containsString("OOXML"))));
  }

  /** DB 교착은 500 이 아니라 409 다시 시도 안내이고, 잠금 원문(프로세스·관계)은 본문에 없다(WD-531). */
  @Test
  void deadlock_returns409_retryWithoutLockDetail() throws Exception {
    mockMvc
        .perform(get("/test/exception/deadlock"))
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.status").value(409))
        .andExpect(jsonPath("$.message").value("다른 변경과 겹쳐 처리하지 못했습니다. 잠시 뒤 다시 시도하세요"))
        .andExpect(content().string(not(containsString("Process 4242"))));
  }
}
