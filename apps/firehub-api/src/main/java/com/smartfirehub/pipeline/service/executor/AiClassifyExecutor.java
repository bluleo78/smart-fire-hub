package com.smartfirehub.pipeline.service.executor;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.service.DatasetDataWriteLock;
import com.smartfirehub.global.json.JsonConversions;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.StorageTimeZone;
import com.smartfirehub.global.util.WallClockRows;
import com.smartfirehub.pipeline.dto.AiClassifyConfig;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.exception.PipelineExecutionCancelledException;
import com.smartfirehub.pipeline.repository.AiInferenceCacheRepository;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.service.LocalPythonOutputLoader;
import com.smartfirehub.pipeline.service.ValueConversion;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Timestamp;
import java.time.DateTimeException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

/**
 * AI_CLASSIFY 스텝 실행기 — 입력 행을 배치로 묶어 ai-agent 에 분류를 맡기고, 결과를 {@code ai_inference_cache} 에 캐시한다.
 *
 * <p><b>클래스/메서드 레벨 {@code @Transactional} 을 쓰지 않는 이유(P2-e R3).</b> 캐시 조회와 캐시 쓰기 <b>사이</b>에서 외부
 * HTTP({@code aiAgentClient.classify})를 호출한다. 전체를 트랜잭션으로 감싸면 LLM 왕복 시간(수 초~수십 초) 동안 DB 커넥션을 붙잡아 커넥션
 * 풀이 마른다. 그래서 조회 루프와 쓰기 루프만 각각 좁은 {@link TransactionTemplate} 으로 감싼다.
 *
 * <p><b>왜 트랜잭션이 필요한가.</b> {@code ai_inference_cache} 는 V103 으로 {@code tenant_id} NOT NULL(GUC 파생
 * DEFAULT)이 됐고 V104 로 RLS 정책이 붙는다. RLS 격리 값은 <b>트랜잭션 로컬</b> GUC 라 {@code
 * TenantAwareTransactionManager.doBegin} 에서만 주입된다 — 트랜잭션 없이 읽으면 정책이 켜진 뒤 조용히 0행(= 영구 캐시 미스), 쓰면 NOT
 * NULL 위반이다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AiClassifyExecutor {

  private final AiAgentClient aiAgentClient;
  private final DataTableRowService dataTableRowService;
  private final DataTableService dataTableService;
  private final DatasetRepository datasetRepository;
  private final ObjectMapper objectMapper;
  // 캐시 조회·저장 — 리포지토리는 트랜잭션을 더하지 않는다(경계는 아래 좁은 TransactionTemplate).
  private final AiInferenceCacheRepository cacheRepository;
  private final TransactionTemplate transactionTemplate;
  // 배치마다 진척을 남기기 위한 저장소 — 근거는 reportProgress javadoc 참고(#691).
  private final PipelineExecutionRepository executionRepository;
  // 분류 공급자 해석기(#707) — 실행당 한 번 해석한다. 분류 전용(Dedicated)이면 그 인스턴스가 캐시
  // 해시와 ai-agent 요청에 함께 쓰이고, 미설정(UseChat)이면 채팅 설정은 첫 캐시 미스 배치에서
  // 해석돼 그 실행 동안 재사용된다(UseChat 인스턴스가 실행마다 새로 만들어지므로 실행 간에는 섞이지 않는다).
  private final AiClassifyTargetResolver targetResolver;
  // 입력 컬럼 미지정 시 "전체 컬럼"을 데이터셋에 정의된 사용자 컬럼으로 풀기 위한 저장소(WD-214).
  private final DatasetColumnRepository datasetColumnRepository;
  // 출력 테이블 쓰기 잠금(WD-666) — APPEND 배치 쓰기와 REPLACE 맞바꿈을 데이터셋 행 잠금과 같은 트랜잭션에서 한다.
  private final DatasetDataWriteLock writeLock;

  public record ExecutionResult(long outputRows, String executionLog) {}

  /**
   * 분류할 입력 데이터셋이 하나도 정해지지 않았을 때(명시 입력 없음 + 의존 스텝 출력도 해석되지 않음)의 실패 문구(WD-216). 설정 오류이므로 실패시킨다 — 예전에는
   * 영어 「No input rows found」와 함께 완료(0행)로 끝나 아무것도 분류되지 않은 것을 알 수 없었다. 저장 시점 거부가 1차 방어이고, 이 문구는 그 검증
   * 이전에 저장된 스텝·실행 시점에 출력이 없던 의존 스텝을 위한 2차 방어다. 러너도 같은 문구를 쓴다.
   */
  public static final String NO_INPUT_DATASET_MESSAGE =
      "AI 분류할 입력 데이터셋이 없습니다. 스텝에 입력 데이터셋을 지정하거나, 출력 데이터셋이 있는 앞 스텝에 연결하세요";

  /**
   * 입력 데이터셋은 있으나 행이 0개일 때 남기는 실행 로그(WD-216). 실패가 아니라 완료(0행)다 — PYTHON·API_CALL 의 0행 결과와 같은 계약(#685:
   * 빈 결과는 기존 출력을 지우지 않는다)이고, 위쪽 필터가 아무 행도 내지 않은 정상 상황일 수 있다. 출력을 그대로 둔다는 것까지 알린다.
   */
  public static String emptyInputMessage(int inputDatasetCount) {
    return "입력 데이터가 없어 분류하지 않았습니다(입력 데이터셋 " + inputDatasetCount + "개, 0행). 출력 데이터셋은 그대로 두었습니다";
  }

  /** 입력 데이터셋의 테이블을 찾지 못했을 때의 실패 문구(WD-216) — 삭제됐을 가능성을 알리고 다시 지정하게 한다. */
  public static String missingInputDatasetMessage(Long datasetId) {
    return "입력 데이터셋(ID " + datasetId + ")을 찾을 수 없습니다. 삭제되었을 수 있습니다 — 스텝의 입력 데이터셋을 다시 지정하세요";
  }

  /** 취소 확인 없이 실행한다 — 단독 호출·기존 호출부용. 파이프라인 러너는 아래 취소 확인 오버로드를 쓴다. */
  public ExecutionResult execute(PipelineStepResponse step, Long stepExecutionId, Long userId) {
    return execute(step, stepExecutionId, userId, ExecutionCancelCheck.NONE);
  }

  /**
   * AI 분류 스텝을 실행한다. {@code cancel} 은 협조적 취소 확인이다(WD-153) — 체크포인트는 각 배치 시작 전(진행 중인 배치의 AI 호출·적재는 끝까지
   * 한다), RETRY_BATCH 재시도 대기 중(조각내 자며 확인), REPLACE 맞바꿈 직전. 모두 아래 try 안이라 취소되면 실패와 같은 정리 경로로 REPLACE
   * 임시 테이블을 버려 원본을 지키고, APPEND 는 이미 넣은 행이 남는다(그 수를 예외에 싣는다).
   */
  public ExecutionResult execute(
      PipelineStepResponse step, Long stepExecutionId, Long userId, ExecutionCancelCheck cancel) {
    AiClassifyConfig config =
        JsonConversions.convertValue(objectMapper, step.aiConfig(), AiClassifyConfig.class);

    // WD-216: 분류할 입력 데이터셋이 하나도 없으면 설정 오류로 실패시킨다(빈 입력 데이터와 구분). 러너가 의존 스텝 출력까지 해석한 뒤의
    // 목록이므로, 여기서 비어 있으면 명시 입력도 없고 의존 스텝에서도 출력을 얻지 못한 것이다. 출력·임시 테이블을 건드리기 전에 던진다.
    if (step.inputDatasetIds() == null || step.inputDatasetIds().isEmpty()) {
      throw new IllegalStateException(NO_INPUT_DATASET_MESSAGE);
    }

    String outputTableName =
        datasetRepository
            .findTableNameById(step.outputDatasetId())
            .orElseThrow(
                () ->
                    new RuntimeException(
                        "Output dataset table not found for dataset ID: "
                            + step.outputDatasetId()));

    int batchSize = config.batchSize() != null ? config.batchSize() : 20;
    String onError = config.onError() != null ? config.onError() : "CONTINUE";

    // outputColumns spec for AI agent: [{name, type}, ...]
    List<Map<String, String>> outputColumnSpecs =
        config.outputColumns().stream()
            .map(col -> Map.of("name", col.name(), "type", col.type()))
            .toList();

    // 1. Fetch input rows (filtered by inputColumns if specified; id always included)
    List<Map<String, Object>> allInputRows = fetchInputRows(step, config);

    // WD-216: 입력 데이터셋은 있으나 0행이면 완료(0행)로 끝내고 한국어로 알린다 — PYTHON·API_CALL 의 0행 결과와 같은 계약(#685).
    // 임시 테이블 생성(아래) 전에 돌아가므로 REPLACE 라도 기존 출력 행은 그대로 남는다(비우지 않는다). 이 반환을 임시 테이블 생성 뒤로
    // 옮기면 안 된다.
    if (allInputRows.isEmpty()) {
      log.info("[AI_CLASSIFY] Step '{}': 입력 0행 — 분류 생략, 출력 유지", step.name());
      return new ExecutionResult(0, emptyInputMessage(step.inputDatasetIds().size()));
    }

    log.info("[AI_CLASSIFY] Step '{}': {} input rows", step.name(), allInputRows.size());

    // 1-0. 입력 행의 id 가 유일한지 확인한다(#694).
    rejectDuplicateInputIds(allInputRows, step);

    // 1-1. 테넌트 컨텍스트 확인 — 캐시가 테넌트별로 파티션되므로(R2) 컨텍스트가 없으면 어느 테넌트의
    //      캐시인지 정할 수 없다. 조용히 진행하면 조회는 영구 미스, 쓰기는 tenant_id NOT NULL 위반이
    //      되어 "기능은 도는데 LLM 비용만 무한히 드는" 상태가 된다.
    //      **반드시 배치 루프 밖에서** 던져야 한다. 배치 루프 안(:processBatch)에서 던지면
    //      onError=CONTINUE 기본값이 예외를 삼켜 배치 실패로 격하되고, onError=RETRY_BATCH 면
    //      절대 성공할 수 없는 재시도로 14초를 잔다 — 배선 결함의 원인이 흐려진다.
    //      (#685 이후로는 전량 실패면 스텝이 떨어지긴 한다. 하지만 메시지가 "배치가 모두 실패했다"로
    //       바뀌어 배선 결함이라는 진짜 원인을 가린다 — 그래서 여전히 여기서 던진다.)
    //      임시 테이블 생성 전에 두어 정리할 것이 남지 않게 한다.
    if (TenantContext.get() == null) {
      throw new IllegalStateException(
          "테넌트 컨텍스트 없이 AI_CLASSIFY 를 실행할 수 없다(ai_inference_cache 는 테넌트별 파티션) — 배경 경로 배선 오류");
    }

    // 1-2. 분류 공급자를 **한 번** 해석한다(#707). 분류 슬롯만 읽는다 — 미설정(UseChat)은 채팅
    //      자격증명을 여기서 건드리지 않으므로, 채팅 자격증명이 깨진 테넌트도 캐시 전량 히트면 지금처럼
    //      성공한다. 분류 전용(Dedicated)이면 이 인스턴스가 해시와 요청 양쪽에 쓰여 실행 도중 설정이
    //      바뀌어도 어긋나지 않는다. 테넌트 가드 뒤·배치 루프 밖이어야 손상 묶음 예외가
    //      onError=CONTINUE 에 삼켜지지 않는다. 임시 테이블 생성 전이라 정리할 것도 없다.
    AiClassifyTarget target = targetResolver.resolve();

    // prompt_hash = SHA-256(prompt + JSON(outputColumns) [+ 분류 전용 판별자])[:8]
    String promptHash = buildPromptHash(config, target);

    // 2. Load strategy
    String loadStrategy = step.loadStrategy() != null ? step.loadStrategy() : "REPLACE";
    boolean isReplace = "REPLACE".equalsIgnoreCase(loadStrategy);
    // REPLACE 면 이번 실행 전용 임시 테이블을 만든다(WD-151) — 이름이 실행마다 달라, 같은 출력에 겹친 실행과 생성·적재·정리가 서로 닿지 않는다.
    // 생성은 아래 try 밖이다: 생성이 실패하면 정리할 이름이 없다.
    String tempTable = isReplace ? dataTableService.createTempTable(outputTableName) : null;
    String targetTable = isReplace ? tempTable : outputTableName;

    // 3. Output column names: source_id + each outputColumn
    List<String> outputColumnNames = new ArrayList<>();
    outputColumnNames.add("source_id");
    config.outputColumns().forEach(col -> outputColumnNames.add(col.name()));

    // 4. 출력 컬럼 타입 — 배치마다 적재하므로 루프 **전에** 만든다.
    //    (AI 는 모든 값을 문자열/숫자로 돌려주므로 삽입 전에 Java 타입으로 변환해야 한다.)
    Map<String, String> columnTypes = new HashMap<>();
    columnTypes.put("source_id", "BIGINT");
    config.outputColumns().forEach(col -> columnTypes.put(col.name(), col.type()));

    // 배치마다 적재하고 카운트만 누적한다 — 자세한 경위는 writeBatch 의 주석 참고(#690).
    int written = 0;
    int totalProcessed = 0;
    int totalCached = 0;
    int totalErrors = 0;
    // 분류되지 못하고 버려진 **행** 수(#694). totalErrors 는 배치 수를 세므로 "몇 행이 빠졌는지"를
    // 말하지 못한다 — 배치 하나가 통째로 빠져도 "배치 실패 1"이라 10행 손실이 1로 보인다.
    // onError 정책(CONTINUE/재시도 소진)이 배치를 건너뛰는 것은 설정한 쪽의 선택이므로 스텝을
    // 떨구지는 않는다. 다만 **몇 행이 사라졌는지는 반드시 결과에 남긴다** — 이게 없으면 같은 행이
    // 매 실행 결정적으로 실패하는 영구 루프가 조용히 굳는다(2026-09-19 guid 사건이 그랬다).
    int droppedRows = 0;
    // 마지막 배치 실패. 결과가 0행이라 스텝을 떨굴 때 이것을 예외의 cause 로 실어 보낸다 —
    // 이게 없으면 pipeline_step_execution.error_message 가 "0행이다"까지만 말하고 원인은 로그에만
    // 남는다. 메시지 문자열이 아니라 예외를 들고 가는 이유: getMessage() 는 null 일 수 있고,
    // cause 체인과 스택트레이스가 진짜 원인(타임아웃인지 파싱 실패인지)을 가른다.
    Exception lastBatchFailure = null;

    try {
      List<List<Map<String, Object>>> batches = partition(allInputRows, batchSize);

      for (int batchIdx = 0; batchIdx < batches.size(); batchIdx++) {
        // 취소 체크포인트(WD-153) — 배치 사이. 앞 배치까지 적재한 행은 APPEND 면 그대로 남는다.
        cancel.checkpoint(isReplace ? 0 : written, isReplace);

        List<Map<String, Object>> batch = batches.get(batchIdx);
        log.info(
            "[AI_CLASSIFY] Step '{}': Processing batch {}/{} ({} rows)",
            step.name(),
            batchIdx + 1,
            batches.size(),
            batch.size());

        List<Map<String, Object>> classifiedRows = List.of();

        try {
          BatchResult batchResult =
              processBatch(batch, config, promptHash, target, outputColumnSpecs, userId);
          totalCached += batchResult.cached();
          totalProcessed += batchResult.processed();
          classifiedRows = batchResult.rows();

        } catch (Exception e) {
          totalErrors++;
          lastBatchFailure = e;
          log.error(
              "[AI_CLASSIFY] Step '{}': Batch {} failed: {}",
              step.name(),
              batchIdx + 1,
              e.getMessage());

          if ("FAIL_STEP".equals(onError)) {
            throw new RuntimeException(
                "AI_CLASSIFY batch " + (batchIdx + 1) + " failed: " + e.getMessage(), e);
          } else if ("RETRY_BATCH".equals(onError)) {
            boolean retrySuccess = false;
            for (int retry = 1; retry <= 3; retry++) {
              try {
                // 취소를 확인하며 잔다(WD-153) — 2·4·8초를 다 채우지 않고 취소에 바로 반응한다.
                cancel.sleep((long) Math.pow(2, retry) * 1000, isReplace ? 0 : written, isReplace);
                BatchResult batchResult =
                    processBatch(batch, config, promptHash, target, outputColumnSpecs, userId);
                totalCached += batchResult.cached();
                totalProcessed += batchResult.processed();
                classifiedRows = batchResult.rows();
                retrySuccess = true;
                break;
              } catch (PipelineExecutionCancelledException cancelled) {
                // 취소는 배치 실패가 아니다 — 재시도 실패로 삼키면 남은 재시도를 계속 돈다. 그대로 올려 보낸다.
                throw cancelled;
              } catch (Exception retryEx) {
                // 재시도 실패도 "마지막 실패"다 — 담지 않으면 스텝이 떨어질 때 최초 실패만 보고된다.
                lastBatchFailure = retryEx;
                log.warn("[AI_CLASSIFY] Retry {} failed: {}", retry, retryEx.getMessage());
              }
            }
            if (!retrySuccess) {
              log.error("[AI_CLASSIFY] All retries exhausted for batch {}", batchIdx + 1);
            }
          }
          // CONTINUE: skip batch
        }

        // 적재는 AI 호출 try **밖**이다. 안에 두면 insert 실패(타입 변환·DDL 불일치·DB 장애)가
        // "배치 실패"로 격하돼, onError=RETRY_BATCH 가 LLM 이 고칠 수 없는 오류에 2+4+8초를 자며
        // 분류를 세 번 더 태운다(토큰도 그만큼 나간다). 밖에 두면 적재 실패는 onError 와 무관하게
        // 곧장 스텝을 떨구고, 아래 catch 가 임시 테이블을 지워 원본을 보존한다.

        // 버린 행은 여기 한 곳에서만 센다(#694). 경로마다(CONTINUE / 재시도 소진 / 부분 누락)
        // 따로 세면 새 경로가 생길 때마다 빠뜨린다 — "보낸 행 − 돌아온 행"은 경로와 무관하게
        // 언제나 참이다.
        droppedRows += batch.size() - classifiedRows.size();

        written +=
            writeBatch(isReplace, targetTable, outputColumnNames, classifiedRows, columnTypes);

        // 실패한 배치 뒤에도 남겨야 몇 번째에서 막혔는지가 보이므로 catch **밖**이다(#691).
        reportProgress(
            stepExecutionId,
            written,
            String.format(
                "AI_CLASSIFY 진행 중: 배치 %d/%d, %d행 적재 (캐시 %d, AI %d, 배치 실패 %d, 누락 %d행)",
                batchIdx + 1,
                batches.size(),
                written,
                totalCached,
                totalProcessed,
                totalErrors,
                droppedRows));
      }

      // 3-1. 입력이 있었는데 결과가 0행이면 실패다(#685).
      //
      // 입력이 비었으면 위에서 이미 조기 반환했으므로(임시 테이블을 만들기도 전이다), 여기서
      // written 이 0 이라는 것은 **행이 있었는데 하나도 분류되지 못했다**는 뜻이다. 그건 어떤
      // 경로로 왔든 실패다.
      //
      // 예전에는 모든 배치가 실패해도 ExecutionResult(0, "...N batch errors") 로 정상 반환했고,
      // 스텝은 COMPLETED 가 됐다. REPLACE 면 그 뒤 빈 임시 테이블을 원본과 맞바꿔 **기존 데이터까지
      // 지웠다** — 2026-09-18 운영에서 실제로 10건이 사라졌다.
      //
      // totalErrors 가 아니라 적재된 행이 0 인지를 보는 이유: totalErrors 는 배치 단위 예외만 센다.
      // processBatch 는 응답에 source_id 가 맞는 항목이 없으면 그 행을 warn 한 줄 남기고 **조용히
      // 버린다**. LLM 이 형식은 멀쩡하되 source_id 를 어긋나게 돌려주면 예외 0건 · 결과 0행이 되고,
      // totalErrors 로 판정하면 그 경우가 다시 "성공"이 된다.
      //
      // 적재 전략과 무관하게 던진다. APPEND 라고 해서 전량 실패가 성공이 되지는 않는다.
      // 던지면 아래 catch 가 임시 테이블을 지우므로 원본이 보존되고, 스텝은 FAILED,
      // 후속 스텝은 의존성 규칙에 따라 SKIPPED 된다.
      //
      // APPEND 에서는 중간에 실패하면 부분 행이 실제 테이블에 남는다 — 모아 두던 시절에는 남지
      // 않았다. 의도한 맞바꿈이다: 원자성은 REPLACE 의 스테이징 테이블(임시 테이블 → swapTable)이 맡고,
      // API_CALL 도 APPEND 에서 이미 부분 행을 남긴다. 전손 위험이 부분 적재보다 크다(#690).
      if (written == 0) {
        // 마지막 실패 사유를 문구에 싣는다(WD-149) — 러너는 getMessage() 만 저장하므로 cause 로만 두면 화면에는
        // 「0행」까지만 보이고 원인은 로그에만 남는다.
        String lastReason =
            lastBatchFailure != null && lastBatchFailure.getMessage() != null
                ? " 마지막 실패 사유: " + lastBatchFailure.getMessage()
                : "";
        throw new IllegalStateException(
            "AI 분류 결과가 0행입니다(입력 "
                + allInputRows.size()
                + "행, 배치 실패 "
                + totalErrors
                + "개)."
                + lastReason,
            lastBatchFailure);
      }

      // 여기 도달했다면 결과가 비어 있지 않다(위에서 던졌다) — 그래서 finishReplace 가 아니라
      // swapTable 을 직접 부른다. 다른 실행기(Python·API_CALL)는 0행이 정상 결과일 수 있어
      // finishReplace 로 판단을 위임하지만, AI_CLASSIFY 에서 0행은 정상 결과가 아니다.
      if (isReplace) {
        // 취소 체크포인트(WD-153) — 맞바꾸기 직전. 마지막 배치 도중 취소됐으면 임시 테이블을 버리고(아래 catch) 원본을 지킨다.
        cancel.checkpoint(0, true);
        // WD-666: 맞바꿈은 출력 테이블을 바꾸는 쓰기 — 데이터셋 행 잠금과 같은 트랜잭션에서 해 구조 변경·삭제와 줄 선다.
        writeLock.writeToOutput(
            outputTableName, () -> dataTableService.swapTable(outputTableName, tempTable));
      }

    } catch (Exception e) {
      if (isReplace) {
        try {
          dataTableService.dropTempTable(outputTableName, tempTable);
        } catch (Exception dropEx) {
          log.warn("[AI_CLASSIFY] Failed to drop temp table: {}", dropEx.getMessage());
        }
      }
      // 실패로 끝나는 스텝에 "진행 중" 진척이 남지 않게 마지막 줄을 덮어쓴다. 러너의 실패 경로는
      // output_rows/log 에 null 을 넘겨 기존 값을 덮지 않으므로(updateStepExecution 은 null 필드를
      // 건너뛴다), 여기서 정리하지 않으면 FAILED 스텝이 "출력행 4 · 배치 4/174 진행 중" 을 계속
      // 보여준다. REPLACE 면 임시 테이블을 버렸으니 실제로 남은 행은 0 이다.
      // 취소는 실패가 아니므로 「실패」 진척을 남기지 않는다(WD-153) — 취소 문구(남은 행 수/원본 유지)를 남긴다.
      String lastLine =
          e instanceof PipelineExecutionCancelledException cancelled
              ? cancelled.stepMessage()
              : "AI_CLASSIFY 실패: " + e.getMessage();
      reportProgress(stepExecutionId, isReplace ? 0 : written, lastLine);
      throw e;
    }

    // 누락 행 수를 결과 문자열에 싣는다(#694). 이 문자열이 pipeline_step_execution.log 로 남아
    // 화면에 보이는 유일한 값이라, 여기 없으면 "몇 행이 사라졌는가"를 로그를 뒤져야만 알 수 있다.
    String executionLog =
        String.format(
            "AI_CLASSIFY completed: %d rows output, %d cached, %d AI-processed, %d batch errors,"
                + " %d rows dropped",
            written, totalCached, totalProcessed, totalErrors, droppedRows);
    // 일부 배치만 실패해 완료된 경우에도 왜 빠졌는지 화면(실행 로그)에서 보이게 한다(WD-149) — 예: 실행 도중 자격증명이 풀린 경우.
    if (lastBatchFailure != null && lastBatchFailure.getMessage() != null) {
      executionLog += " — 마지막 배치 실패 사유: " + lastBatchFailure.getMessage();
    }
    if (droppedRows > 0) {
      log.warn(
          "[AI_CLASSIFY] Step '{}': {}행이 분류되지 못해 누락됐다(입력 {}행). onError={} 정책에 따라"
              + " 스텝은 계속 진행한다 — 같은 행이 매 실행 실패하면 영구 누락이 되므로 확인이 필요하다.",
          step.name(),
          droppedRows,
          allInputRows.size(),
          onError);
    }
    log.info("[AI_CLASSIFY] Step '{}': {}", step.name(), executionLog);

    return new ExecutionResult(written, executionLog);
  }

  /**
   * 배치 하나의 결과를 곧바로 대상 테이블에 적재하고 적재한 행 수를 돌려준다(#690).
   *
   * <p>예전에는 모든 배치의 결과를 List 에 모아 두었다가 루프가 끝난 뒤 한 번에 적재했다. 그래서 재시작·OOM·배포 어느 것이든 그때까지의 분류가 전부 사라졌고,
   * 힙 사용량이 입력 행 수에 비례했다. 타입 변환({@link #coerceRowValues})은 행 단위라 전체 결과를 기다릴 이유가 없고, {@code
   * DataTableRowService} 에는 {@code @Transactional} 이 없어 각 INSERT 가 곧바로 커밋된다 — 그래서 도중에 죽어도 그때까지의 진척이
   * 임시 테이블에 남는다. 빈 배치는 삽입하지 않는다.
   */
  private long writeBatch(
      boolean isReplace,
      String targetTable,
      List<String> outputColumnNames,
      List<Map<String, Object>> rows,
      Map<String, String> columnTypes) {
    if (rows.isEmpty()) {
      return 0;
    }
    for (Map<String, Object> row : rows) {
      coerceRowValues(row, columnTypes);
    }
    if (isReplace) {
      // REPLACE 의 대상은 이번 실행의 임시 테이블이다 — Tibero 스테이징은 실제 테이블과 모양이 달라 전용 창구로 쓴다(WD-77). PG 는 같은
      // insertBatch.
      dataTableRowService.insertTempBatch(targetTable, outputColumnNames, rows, columnTypes);
    } else {
      // WD-666: 실제 출력 테이블 쓰기 — 배치마다 짧은 트랜잭션에서 데이터셋 행을 잡고 쓰고 커밋한다. 다음 배치의 LLM 호출 동안에는 잠금을
      // 쥐지 않는다(배치마다 커밋해 진척이 남는 #690 의 특성도 그대로다).
      // WD-670: 배치 사이에 필드가 지워졌으면 잠금 뒤 확인에서 그 필드를 짚어 깔끔하게 실패한다.
      writeLock.writeToOutput(
          targetTable,
          outputColumnNames,
          () -> dataTableRowService.insertBatch(targetTable, outputColumnNames, rows, columnTypes));
    }
    return rows.size();
  }

  /**
   * 실행 중인 스텝의 진척(적재 행 수 + 진행 메시지)을 {@code pipeline_step_execution} 에 남긴다(#691).
   *
   * <p>화면은 이 두 값을 이미 "출력행"과 "로그"로 보여주므로 새 컬럼이나 새 UI 없이 진행률이 드러난다. 상태는 건드리지 않는다 — 여기서 상태를 쓰면 호출부가
   * 관리하는 RUNNING/FAILED 전이와 경합한다.
   *
   * <p>진척 기록 실패는 분류를 중단시킬 이유가 아니므로 삼키고 로그만 남긴다.
   */
  private void reportProgress(Long stepExecutionId, int written, String message) {
    if (stepExecutionId == null) {
      return;
    }
    try {
      executionRepository.updateStepProgress(stepExecutionId, written, message);
    } catch (Exception e) {
      log.warn("[AI_CLASSIFY] Failed to record progress: {}", e.getMessage());
    }
  }

  private record BatchResult(List<Map<String, Object>> rows, int cached, int processed) {}

  /**
   * 행을 가리키는 키 — id 를 문자열로 통일한다.
   *
   * <p>같은 id 가 입력 맵에서는 {@code Long}, LLM 응답에서는 {@code Integer} 로 올라오므로 타입을 그대로 두면 {@code equals} 가
   * 어긋난다. 이 변환을 세 군데(중복 검사·대조·조회)가 각자 하던 것을 한 곳으로 모은다.
   */
  private static String rowId(Map<String, Object> row) {
    return String.valueOf(row.get("id"));
  }

  /**
   * 입력 행의 id 가 겹치면 던진다(#694).
   *
   * <p><b>왜 우회하지 않고 거절하는가.</b> {@code source_id} 는 출력 테이블의 <b>계보 키</b>다 — 후속 스텝이 이 값으로 원본 행에 조인한다.
   * id 가 겹치면 {@code source_id=5} 가 서로 다른 두 행을 가리키게 되어 그 조인이 성립하지 않는다. 배치 안의 상관(어느 결과가 어느 행의 것인가)은
   * LLM 이 되돌려주는 값 대신 배치 내 일련번호를 쓰면 우회할 수 있지만, 계보의 모호함은 그렇게 해도 남는다 — 그걸 없애려면 {@code
   * source_dataset_id} 컬럼이 필요하고 스키마 변경·마이그레이션·UI 가 따라 붙는다. 그래서 지금은 <b>거절이 옳은 깊이</b>다.
   *
   * <p><b>실제로 도달 가능한 경로다.</b> {@code PipelineAsyncRunner} 는 명시 입력이 없을 때 {@code dependsOnStepNames}
   * 를 따라 <b>의존 스텝마다 출력 데이터셋을 하나씩</b> 쌓고, {@link #fetchInputRows} 는 그 테이블들의 행을 그냥 이어 붙인다. 각 출력 테이블은
   * 자기 {@code BIGSERIAL} 을 쓰므로 데이터셋이 둘 이상이면 id 가 1 부터 다시 시작해 <b>반드시</b> 겹친다.
   *
   * <p><b>배치 루프 밖에서</b> 던진다. 안에서 던지면 {@code onError=CONTINUE} 가 삼켜 "배치가 모두 실패했다"로 격하되고, {@code
   * RETRY_BATCH} 면 절대 성공할 수 없는 재시도로 14초를 잔다 — 테넌트 검사와 같은 이유다. 여기서 던지면 LLM 을 한 번도 태우지 않는다.
   *
   * <p>데이터셋 수가 아니라 <b>행의 id</b>를 본다. "입력 데이터셋이 2개 이상이면 거절"은 특수 케이스고, 여기서 지켜야 하는 일반 불변식은 "id 가
   * 유일하다"이다.
   */
  private void rejectDuplicateInputIds(
      List<Map<String, Object>> allInputRows, PipelineStepResponse step) {
    Set<String> seenIds = new HashSet<>(allInputRows.size() * 4 / 3 + 1);
    // 겹친 id 를 최대 10개까지만 모은다 — 전부 실으면 메시지가 입력 크기만큼 길어진다.
    Set<String> duplicatedIds = new LinkedHashSet<>();
    for (Map<String, Object> row : allInputRows) {
      if (!seenIds.add(rowId(row)) && duplicatedIds.size() < 10) {
        duplicatedIds.add(rowId(row));
      }
    }
    if (duplicatedIds.isEmpty()) {
      return;
    }
    throw new IllegalStateException(
        "AI_CLASSIFY 입력 행의 id 가 중복이라 결과를 행에 되짚을 수 없다 — 겹친 id "
            + duplicatedIds
            + " (입력 "
            + allInputRows.size()
            + "행, 입력 데이터셋 "
            + (step.inputDatasetIds() == null ? 0 : step.inputDatasetIds().size())
            + "개). 입력 데이터셋이 둘 이상이면 각 테이블의 id 가 서로 겹친다 —"
            + " 앞 스텝에서 하나로 합친 뒤 분류하도록 파이프라인을 바꿔야 한다.");
  }

  /**
   * 배치 응답의 {@code source_id} 집합이 요청과 정확히 일치하는지 확인하고, 어긋나면 던진다(#694).
   *
   * <p><b>왜 필요한가.</b> 배치가 1행이면 "결과 하나는 그 행의 것"이라 식별자가 필요 없다. 10행을 한 번에 보내는 순간 "3번째 결과는 누구 것인가"에 답해야
   * 하고, 방법은 순서 아니면 이름표뿐이다. 이 구현은 이름표({@code source_id})를 골랐는데 — 순서 방식은 하나만 빠져도 뒤가 전부 밀리므로 합리적인 선택이다
   * — 그 이름표를 <b>LLM 이 받아 적는다</b>. 즉 위험은 지면서 이름표 방식의 유일한 이점인 <b>검증 가능성</b>은 쓰지 않고 있었다.
   *
   * <p>검사가 없을 때의 실패 모드: {@code source_id} 를 빠뜨리면 ai-agent 파서가 조용히 {@code 0} 으로 떨구고, 없는 번호나 중복 번호를
   * 돌려줘도 아래 조회가 {@code null} 이 되어 그 행을 {@code warn} 한 줄 남기고 버린다. 스텝은 그대로 COMPLETED 다 — #685 가드는
   * <b>전량</b> 누락일 때만 던진다. 1109 건 중 1건이 빠지면 아무도 모른다.
   *
   * <p>던지면 호출부의 {@code onError} 정책이 비로소 살아난다. {@code RETRY_BATCH} 면 LLM 을 다시 태워 대개 다음 번에 맞는다 — 지금은
   * 재시도할 기회조차 없이 행을 버렸다.
   *
   * <p><b>개수를 따로 세는 이유.</b> {@code toMap} 의 병합 함수 {@code (a,b)->a} 가 중복 번호를 삼키므로, 집합 비교만으로는 "11개를
   * 돌려줬는데 둘이 같은 번호"를 놓칠 수 있다. 원본 리스트 길이를 함께 본다.
   *
   * <p><b>막지 못하는 것.</b> 두 행의 번호를 <b>서로 바꿔</b> 쓰면 집합도 개수도 그대로라 통과한다. 그건 배치를 쓰는 한 구조적으로 감지할 수
   * 없다({@code batchSize: 1} 만이 막는다). 이 검사는 누락·미지·중복 세 가지를 걷어낼 뿐이며, 그 한계는 의도한 것이다.
   */
  private void verifySourceIds(
      List<Map<String, Object>> sentRows, int receivedCount, Set<String> receivedIds) {

    Set<String> sentIds =
        sentRows.stream().map(AiClassifyExecutor::rowId).collect(Collectors.toSet());

    // 보낸 행 수와 비교한다 — sentIds.size() 가 아니다. 두 값은 입력 id 가 유일할 때만 같은데,
    // 그 유일성은 execute() 가 배치 루프 전에 이미 보장한다(rejectDuplicateInputIds). 여기서 집합
    // 크기를 쓰면 그 불변식이 깨졌을 때 "보낸 15행, 받은 20건"처럼 **없는 과잉 생성**을 가리켜,
    // 진짜 원인인 id 충돌에서 눈을 돌리게 한다.
    if (sentIds.equals(receivedIds) && receivedCount == sentRows.size()) {
      return;
    }

    List<String> missing =
        sentIds.stream().filter(id -> !receivedIds.contains(id)).sorted().toList();
    List<String> unknown =
        receivedIds.stream().filter(id -> !sentIds.contains(id)).sorted().toList();

    throw new IllegalStateException(
        "AI_CLASSIFY 배치 응답의 source_id 가 요청과 다르다 — 보낸 "
            + sentRows.size()
            + "행, 받은 "
            + receivedCount
            + "건(고유 "
            + receivedIds.size()
            + "), 누락 "
            + missing
            + ", 모르는 번호 "
            + unknown);
  }

  private BatchResult processBatch(
      List<Map<String, Object>> batch,
      AiClassifyConfig config,
      String promptHash,
      AiClassifyTarget target,
      List<Map<String, String>> outputColumnSpecs,
      Long userId) {

    // 캐시 술어에 쓸 테넌트. null 검사는 이미 execute() 가 배치 루프 밖에서 끝냈다(거기서 던져야
    // onError=CONTINUE 가 삼키지 않는다). 여기서는 컨텍스트를 다시 읽기만 한다 — @Async 승계가
    // 배치 중간에 사라질 일은 없지만, 값을 인자로 끌고 다니는 대신 단일 출처를 유지한다.
    Long tenantId = TenantContext.get();

    List<Map<String, Object>> cacheHits = new ArrayList<>();
    List<Map<String, Object>> cacheMissRows = new ArrayList<>();

    // 행 해시는 순수 계산이라 트랜잭션 밖에서 미리 구한다 — 경계를 DB 접근에만 좁히기 위함.
    List<String> rowHashes = batch.stream().map(row -> rowContentHash(row, promptHash)).toList();

    // ── 조회 루프 (좁은 트랜잭션 1/2) ──────────────────────────────────────
    // 외부 HTTP 호출은 이 블록 밖에 있다(R3). 트랜잭션이 필요한 이유는 GUC 주입이다(클래스 Javadoc).
    // 결과를 반환값이 아니라 바깥 리스트에 채우는 이유: execute(...) 의 반환은 @Nullable 이라
    // null 방어를 넣게 되고, 그 방어가 "트랜잭션이 안 돌면 전부 미스"로 조용히 성립해 버린다.
    //
    // 행마다 SELECT 를 던진다(N 왕복). IN 한 번으로 접으면 결과를 row_hash 로 되짚어야 하는데,
    // IN 으로 접으면 테스트가 목을 세우려고 rowContentHash 를 직접 불러 기대 키를 만들어야 하고,
    // 그러면 테스트가 해시 구현에 묶인다 — LLM 호출이 지배하는 이 경로에서 아끼는 몇 번의 왕복보다
    // 그 대가가 크다. 배치 크기가 의미 있게 커지면 다시 볼 것.
    List<String> cachedJsonByIndex = new ArrayList<>(rowHashes.size());
    transactionTemplate.executeWithoutResult(
        status -> {
          for (String rowHash : rowHashes) {
            cachedJsonByIndex.add(
                cacheRepository.findResultJson(rowHash, promptHash, tenantId).orElse(null));
          }
        });

    for (int i = 0; i < batch.size(); i++) {
      Map<String, Object> row = batch.get(i);
      String cachedJson = cachedJsonByIndex.get(i);

      if (cachedJson != null) {
        Map<String, Object> cachedValues = fromJson(cachedJson);
        Map<String, Object> outputRow = new HashMap<>(cachedValues);
        // source_id 는 **언제나** 지금 이 행의 id 로 덮는다(#687). 캐시 키가 내용만 보게 된 뒤로
        // 내용이 같은 여러 행이 한 캐시 항목을 공유한다 — 저장된 값을 재사용하면 그 행들이 전부
        // 처음 한 행의 source_id 를 물려받아 조인 키가 중복된다. 애초에 캐시에 싣지도 않지만
        // (아래 쓰기 경로), 예전 형식으로 저장된 항목이 남아 있을 수 있으므로 여기서 확실히 덮는다.
        if (row.containsKey("id")) {
          outputRow.put("source_id", row.get("id"));
        }
        cacheHits.add(outputRow);
      } else {
        Map<String, Object> missRow = new HashMap<>(row);
        missRow.put("_rowHash", rowHashes.get(i));
        cacheMissRows.add(missRow);
      }
    }

    List<Map<String, Object>> results = new ArrayList<>(cacheHits);

    if (!cacheMissRows.isEmpty()) {
      // 내부 추적 키를 빼고, TIMESTAMP 는 오프셋 없는 한국 시간 벽시계로 보낸다(WD-2066). 캐시 해시는 위에서 바꾸기 전 행으로
      // 이미 만들었으므로 기존 캐시 키가 그대로다.
      List<Map<String, Object>> requestRows =
          cacheMissRows.stream()
              .map(
                  r -> {
                    Map<String, Object> clean = WallClockRows.toWallClock(r);
                    clean.remove("_rowHash");
                    return clean;
                  })
              .toList();

      AiAgentClient.ClassifyRequest classifyRequest =
          new AiAgentClient.ClassifyRequest(requestRows, config.prompt(), outputColumnSpecs);

      // target 은 execute() 가 실행당 한 번 해석한 값 — 캐시 해시와 같은 인스턴스다(#707).
      AiAgentClient.ClassifyResponse response =
          aiAgentClient.classify(classifyRequest, target, userId);

      // Map results by source_id (as String for type-safe matching: Long vs Integer)
      Map<String, AiAgentClient.ClassifyRowResult> resultBySourceId =
          response.results().stream()
              .filter(r -> r.values().containsKey("source_id"))
              .collect(
                  Collectors.toMap(
                      r -> String.valueOf(r.values().get("source_id")), r -> r, (a, b) -> a));

      List<AiInferenceCacheRepository.Entry> pendingCacheEntries = new ArrayList<>();

      for (Map<String, Object> missRow : cacheMissRows) {
        String rowHash = (String) missRow.get("_rowHash");
        Object sourceId = missRow.get("id");
        AiAgentClient.ClassifyRowResult classifyResult = resultBySourceId.get(rowId(missRow));

        // 이 분기는 살아 있다 — verifySourceIds 는 **이 루프 뒤**에서 던진다(#694). 대조에 실패할
        // 배치라도 제대로 분류된 행들을 먼저 캐시에 남기려고 그 순서를 골랐고, 그러려면 짝을 못 찾은
        // 행을 여기서 건너뛰어야 루프가 끝까지 돈다. 이 배치의 결과는 곧 통째로 버려지지만, 캐시에
        // 남은 행들 덕에 재시도가 싸진다.
        if (classifyResult == null) {
          log.warn("[AI_CLASSIFY] No result for source_id {}", sourceId);
          continue;
        }

        // 캐시에 넣을 값을 **먼저** 만든다 — source_id 를 싣지 않는다(#687). 그것은 행의 정체성이지
        // 내용에서 나온 값이 아니라서, 실으면 내용이 같은 다른 행이 이 항목을 히트할 때 남의 id 를
        // 물려받는다. 출력 행은 거기에 이 행의 id 를 얹어 만든다 — 조회 경로와 같은 모양이다
        // (저장된 내용 + 언제나 이 행의 source_id).
        Map<String, Object> cacheValues = new HashMap<>(classifyResult.values());
        cacheValues.remove("source_id");
        pendingCacheEntries.add(new AiInferenceCacheRepository.Entry(rowHash, toJson(cacheValues)));

        Map<String, Object> outputRow = new HashMap<>(cacheValues);
        outputRow.put("source_id", sourceId);
        results.add(outputRow);
      }

      // ── 쓰기 루프 (좁은 트랜잭션 2/2) ────────────────────────────────────
      // 외부 HTTP 호출은 이미 끝났고 이 블록 밖에 있다(R3).
      // tenant_id 세팅 생략·onConflictDoNothing 근거는 AiInferenceCacheRepository.insertIgnoringConflicts
      // 의 Javadoc 으로 옮겼다(쿼리와 함께 둔다).
      if (!pendingCacheEntries.isEmpty()) {
        try {
          // 조회와 대칭으로 다중 VALUES 한 방에 넣는다 — 항목마다 INSERT 를 던지면 왕복이 캐시
          // 미스 수만큼 늘고, 그 시간만큼 이 트랜잭션이 열려 있다.
          transactionTemplate.executeWithoutResult(
              status -> cacheRepository.insertIgnoringConflicts(promptHash, pendingCacheEntries));
        } catch (Exception e) {
          // log.warn 에서 승격. 여기서 실패하면 캐시가 영구 미스가 되어 같은 행에 대해 LLM 을
          // 매번 다시 호출한다 — 기능은 정상으로 보이면서 비용만 계속 드는 조용한 결함이라
          // 스택 트레이스까지 남긴다. 캐시 실패로 스텝 전체를 죽이지는 않는다(재던지지 않음).
          //
          // 실패한 해시를 함께 남기는 이유: 배치가 한 문장이라 하나만 틀어져도 전부 롤백된다.
          // 건수만 찍으면 어느 행이 원인인지 재현할 방법이 없다.
          log.error(
              "[AI_CLASSIFY] Failed to save {} cache entries (tenant {}, promptVersion {}, rowHashes {})",
              pendingCacheEntries.size(),
              tenantId,
              promptHash,
              pendingCacheEntries.stream().map(AiInferenceCacheRepository.Entry::rowHash).toList(),
              e);
        }
      }

      // 대조는 **캐시 쓰기 뒤**다(#694). 검사가 실패하면 이 배치의 결과를 통째로 버리는데,
      // 그 전에 캐시를 채워 두면 재시도가 싸진다 — 제대로 분류된 행들은 캐시 히트가 되어 LLM 을
      // 다시 태우지 않고, 어긋났던 행만 다시 물어본다. 검사를 앞에 두면 19행이 멀쩡해도 캐시가
      // 비어 재시도 때 20행을 통째로 다시 결제한다.
      //
      // 결과를 버리면서 캐시는 남기는 것이 모순이 아닌 이유: 캐시는 "이 내용 + 이 프롬프트의
      // 분류 결과"이지 "어느 행의 것인가"가 아니다(#687 로 source_id 를 싣지 않는다). 틀린 것은
      // 행에 되짚는 부분이지 분류 자체가 아니다.
      verifySourceIds(cacheMissRows, response.results().size(), resultBySourceId.keySet());
    }

    return new BatchResult(results, cacheHits.size(), cacheMissRows.size());
  }

  /**
   * 고른 입력 컬럼 중 입력 데이터셋에 없는 것이 있으면 어느 컬럼인지 한국어로 알리며 던진다(WD-215).
   *
   * <p>러너는 예외 메시지를 그대로 스텝 오류로 저장하므로, 여기 문구에는 테이블·스키마 이름을 싣지 않는다. 시스템 컬럼(id 등)은 물리 테이블에 늘 있으므로 있는
   * 것으로 본다. 테이블이 없는 데이터셋은 기존대로 조회에서 건너뛰므로 여기서도 보지 않는다.
   */
  private void rejectMissingInputColumns(List<Long> inputDatasetIds, List<String> inputColumns) {
    Set<String> missing = new LinkedHashSet<>();
    for (Long datasetId : inputDatasetIds) {
      if (datasetRepository.findTableNameById(datasetId).isEmpty()) {
        continue;
      }
      Set<String> existing = new HashSet<>(DataTableService.SYSTEM_COLUMNS);
      for (DatasetColumnResponse col : datasetColumnRepository.findByDatasetId(datasetId)) {
        existing.add(col.columnName());
      }
      for (String c : inputColumns) {
        if (!existing.contains(c)) {
          missing.add(c);
        }
      }
    }
    if (!missing.isEmpty()) {
      throw new IllegalStateException(
          "입력 컬럼 "
              + missing.stream().map(c -> "'" + c + "'").collect(Collectors.joining(", "))
              + "이(가) 입력 데이터셋에 없습니다 — 저장 뒤 컬럼이 삭제되었거나 이름이 바뀌었을 수 있습니다."
              + " 스텝의 입력 컬럼 필터에서 다시 고르세요");
    }
  }

  private List<Map<String, Object>> fetchInputRows(
      PipelineStepResponse step, AiClassifyConfig config) {
    List<Map<String, Object>> allRows = new ArrayList<>();

    // WD-216: 입력 데이터셋마다 테이블이 있는지 첫 조회 전에 전부 확인한다. 예전에는 못 찾은 입력을 조용히 건너뛰어 남은 입력만 분류되거나
    // 0행 완료로 끝났다(누락을 알 수 없음). 저장된 입력 참조는 데이터셋 삭제 시 FK CASCADE 로 함께 사라지므로, 여기 걸리는 것은 실행
    // 도중 삭제된 경우다. 아래 입력 컬럼 확인보다 먼저 둔다(그쪽은 없는 데이터셋을 건너뛴다).
    Map<Long, String> tableNames = new LinkedHashMap<>();
    for (Long datasetId : step.inputDatasetIds()) {
      String tableName = datasetRepository.findTableNameById(datasetId).orElse(null);
      if (tableName == null) {
        throw new IllegalStateException(missingInputDatasetMessage(datasetId));
      }
      tableNames.put(datasetId, tableName);
    }

    // queryData 는 결과 맵에 "id" 를 항상 넣어 준다 — 따로 요청할 필요가 없다.
    List<String> selectedColumns = null;
    if (config.inputColumns() != null && !config.inputColumns().isEmpty()) {
      List<String> cols = new ArrayList<>(config.inputColumns());
      cols.remove("id"); // queryData already adds id automatically
      selectedColumns = cols;
      // WD-215: 조회 SQL 을 보내기 전에 고른 컬럼이 입력 데이터셋마다 있는지 본다. 저장 뒤 칸을 지우거나 이름을 바꾸면 예전에는
      // queryData 가 깨지며 내부 SQL 원문(스키마·테이블 이름)이 스텝 오류에 그대로 실렸다. 한 데이터셋이라도 빠지면 그 조회가
      // 깨지므로 첫 조회 전에 전부 확인한다(이미 일부를 읽고 나서 실패하지 않게).
      rejectMissingInputColumns(step.inputDatasetIds(), config.inputColumns());
    }

    for (Map.Entry<Long, String> input : tableNames.entrySet()) {
      Long datasetId = input.getKey();
      String tableName = input.getValue();

      // 입력 컬럼 미지정 = 화면 안내대로 "전체 컬럼"(WD-214). 예전엔 null 을 그대로 넘겨 NPE 로 스텝이 실패했다.
      // 빈 목록(SELECT *)으로 두지 않고 데이터셋에 정의된 사용자 컬럼을 명시한다 — * 는 import_id·created_at·
      // _updated_at 같은 시스템 컬럼까지 실어 LLM 입력을 오염시키고, 그 값이 rowContentHash 에 섞여 재적재마다
      // 캐시가 빗나가기 때문이다. 입력 데이터셋이 여럿이면 각자 자기 컬럼으로 조회한다.
      List<String> columnsToFetch =
          selectedColumns != null
              ? selectedColumns
              : datasetColumnRepository.findByDatasetId(datasetId).stream()
                  .map(DatasetColumnResponse::columnName)
                  .toList();

      long total = dataTableRowService.countRows(tableName);
      int pageSize = 1000;
      int pages = (int) Math.ceil((double) total / pageSize);

      for (int page = 0; page < pages; page++) {
        List<Map<String, Object>> rows =
            dataTableRowService.queryData(tableName, columnsToFetch, null, page, pageSize);
        allRows.addAll(rows);
      }
    }

    return allRows;
  }

  /**
   * 캐시 {@code prompt_version} 이자 {@link #rowContentHash} 의 입력. 여기 한 곳만 바꾸면 두 키가 함께 갈린다(#707 결정 5).
   *
   * <ul>
   *   <li>UseChat(미설정): 입력이 옛 코드와 <b>완전히 같다</b> — 기존 캐시가 그대로 히트한다. 그래서 채팅의 {@code ai.model} 을 바꿔도
   *       캐시가 갈리지 않는 옛 동작도 그대로다(스펙 비목표).
   *   <li>Dedicated: 뒤에 {@code \u001f + 판별자} 를 붙여 해당 테넌트만 1회 미스. 해제하면 옛 해시로 돌아가 옛 캐시가 다시 히트한다(되돌림이
   *       공짜).
   *   <li>출력에 TIMESTAMP 가 있으면 판별자를 하나 더 붙인다 — 그 단계만 1회 미스(WD-2066).
   * </ul>
   *
   * <p>package-private — 회귀 가드 테스트가 리터럴 해시를 직접 단언한다.
   */
  String buildPromptHash(AiClassifyConfig config, AiClassifyTarget target) {
    String base;
    try {
      base = config.prompt() + objectMapper.writeValueAsString(config.outputColumns());
    } catch (JacksonException e) {
      // 옛 코드와 같은 폴백 — 직렬화 실패 시 프롬프트만 해시한다.
      base = config.prompt();
    }
    // WD-2066: 예전에는 저장된 벽시계 시각에 거짓 +00:00 을 붙여 AI 에 보냈다. 그때 캐시된 답을 쓰면 시간대를 읽는 지금은 9시간 늦게 저장된다 —
    // 시각을 돌려받는 단계만 옛 캐시를 쓰지 않게 가른다.
    boolean returnsTimestamp =
        config.outputColumns() != null
            && config.outputColumns().stream().anyMatch(c -> isTimestampType(c.type()));
    String input = returnsTimestamp ? base + "\u001fseoul-time" : base;
    return target
        .cacheDiscriminator()
        .map(d -> sha256Prefix8(input + "\u001f" + d))
        .orElseGet(() -> sha256Prefix8(input));
  }

  private String toJson(Map<String, Object> map) {
    try {
      return objectMapper.writeValueAsString(map);
    } catch (JacksonException e) {
      return "{}";
    }
  }

  @SuppressWarnings("unchecked")
  private Map<String, Object> fromJson(String json) {
    try {
      return objectMapper.readValue(json, Map.class);
    } catch (JacksonException e) {
      return new HashMap<>();
    }
  }

  private static <T> List<List<T>> partition(List<T> list, int size) {
    List<List<T>> partitions = new ArrayList<>();
    for (int i = 0; i < list.size(); i += size) {
      partitions.add(list.subList(i, Math.min(i + size, list.size())));
    }
    return partitions;
  }

  /**
   * 캐시 키가 될 행 해시를 만든다 — <b>내용만</b> 보고 {@code id} 는 제외한다(#687).
   *
   * <p>예전에는 행 맵을 통째로 직렬화해 해시했는데, 그 맵에는 {@code queryData} 가 항상 넣어 주는 {@code id} 가 들어 있다. 입력이 임시
   * 데이터셋이면 그 {@code id} 는 매 실행 {@code TRUNCATE} 후 다시 채워지는 {@code BIGSERIAL} 값이고({@code RESTART
   * IDENTITY} 를 쓰지 않으므로 계속 증가한다), 결국 <b>내용이 완전히 같은 행도 실행마다 해시가 달라져 캐시가 영구히 미스</b>했다. 운영에서 실행 5·6·7
   * 이 모두 {@code 0 cached} 였다.
   *
   * <p>키를 정렬하는 이유: {@code HashMap} 의 순회 순서는 보장이 없어서, 같은 내용이 다른 순서로 직렬화되면 해시가 갈린다. 캐시 키는 그런 우연에 기대면
   * 안 된다.
   *
   * <p>{@code static} 인 이유: 목(mock) 체인 없이 성질 자체를 검증하기 위해서다 — 내용이 같고 id 만 다르면 같은 해시, 내용이 다르면 다른 해시.
   *
   * <p><b>{@link #toJson} 을 쓰지 않는다.</b> 한 줄로 줄어들지만 그쪽은 직렬화 실패를 삼켜 {@code "{}"} 를 돌려준다 — 캐시
   * <b>키</b>에서 그러면 직렬화에 실패한 모든 행이 한 항목으로 붕괴해 서로의 분류 결과를 물려받는다. 예전 구현이 {@code toJson(row)} 로 해시를 만들고
   * 있었으니 잠재해 있던 위험이기도 하다.
   *
   * <p>고칠 자리를 헷갈리지 말 것: {@code truncateTable} 에 {@code RESTART IDENTITY} 를 붙이는 것은 <b>틀린 해법</b>이다.
   * 캐시 키의 정확성이 시퀀스 상태에 의존하게 되고, 실행이 달라지면 서로 다른 내용이 같은 키로 충돌한다.
   */
  static String rowContentHash(Map<String, Object> row, String promptHash) {
    Map<String, Object> content = new TreeMap<>(row);
    content.remove("id");
    StringBuilder sb = new StringBuilder();
    content.forEach((k, v) -> sb.append(k).append('=').append(v).append('\u001f'));
    return sha256(sb + promptHash);
  }

  private static String sha256(String input) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      byte[] hash = digest.digest(input.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hash);
    } catch (NoSuchAlgorithmException e) {
      throw new RuntimeException("SHA-256 not available", e);
    }
  }

  static String sha256Prefix8(String input) {
    return sha256(input).substring(0, 8);
  }

  private static final java.util.regex.Pattern DIGITS_ONLY =
      java.util.regex.Pattern.compile("\\d+");

  /** 시각 끝의 UTC 표기({@code Z}·{@code UTC}·{@code GMT}, 대소문자·앞 공백 무시). */
  private static final java.util.regex.Pattern UTC_SUFFIX =
      java.util.regex.Pattern.compile(
          "(?<=\\d)\\s*(?:Z|UTC|GMT)$", java.util.regex.Pattern.CASE_INSENSITIVE);

  /** 시각과 오프셋 사이의 공백({@code 09:00:00 +09:00}). */
  private static final java.util.regex.Pattern SPACE_BEFORE_OFFSET =
      java.util.regex.Pattern.compile("(?<=:\\d{2}|\\.\\d{1,9})\\s+(?=[+-]\\d{2}(?::?\\d{2})?$)");

  /**
   * 시간대가 붙은 시각 문자열({@code …Z}·{@code …+09:00})을 저장값(시간대 없는 Asia/Seoul 벽시계, {@link
   * StorageTimeZone})으로 바꾼다(WD-2066) — 그대로 넘기면 DB 가 시간대를 버려 9시간 어긋난다. 시간대가 없거나 시각으로 읽을 수 없는 문자열,
   * 바꾸면 10000년이 되는 값({@code 9999-12-31T23:59:59Z} 같은 「끝 없음」 표시)은 받은 그대로 둔다 — 답이 캐시에 남아 있어 실패시키면 다시
   * 실행해도 같은 행에서 멈춘다.
   */
  private static Object toStoredIfZoned(String value) {
    String iso = UTC_SUFFIX.matcher(value.strip()).replaceFirst("+00:00");
    iso = SPACE_BEFORE_OFFSET.matcher(iso).replaceFirst("");
    try {
      return LocalPythonOutputLoader.parseIsoDateTime(iso) instanceof OffsetDateTime zoned
          ? ValueConversion.requireStorableYear(StorageTimeZone.toStored(zoned))
          : value;
    } catch (DateTimeException e) {
      return value;
    }
  }

  /** 시각 컬럼인가 — 값 변환과 캐시 갈림({@link #buildPromptHash})이 같은 판정을 쓴다. */
  private static boolean isTimestampType(String type) {
    return type != null && type.toUpperCase(Locale.ROOT).contains("TIMESTAMP");
  }

  /** AI 반환값을 DB 컬럼 타입에 맞는 Java 타입으로 변환 (epoch millis → Timestamp, 시간대 붙은 시각 → 한국 시간 등) */
  private static void coerceRowValues(Map<String, Object> row, Map<String, String> columnTypes) {
    for (Map.Entry<String, String> entry : columnTypes.entrySet()) {
      String col = entry.getKey();
      Object value = row.get(col);
      if (value == null) continue;

      // 타입명 비교는 로캘 무관(Locale.ROOT, WD-635)
      String type = entry.getValue().toUpperCase(Locale.ROOT);
      try {
        if (isTimestampType(type)) {
          if (value instanceof Number n) {
            row.put(col, new Timestamp(n.longValue()));
          } else if (value instanceof String s && DIGITS_ONLY.matcher(s).matches()) {
            row.put(col, new Timestamp(Long.parseLong(s)));
          } else if (value instanceof String s) {
            row.put(col, toStoredIfZoned(s));
          }
        } else if (type.contains("BOOLEAN")) {
          if (value instanceof String s) {
            row.put(col, Boolean.parseBoolean(s));
          }
        } else if (type.equals("BIGINT") || type.equals("BIGSERIAL")) {
          if (value instanceof String s) {
            row.put(col, Long.parseLong(s));
          } else if (value instanceof Number n) {
            row.put(col, n.longValue());
          }
        } else if (type.equals("INTEGER") || type.equals("INT") || type.equals("SMALLINT")) {
          if (value instanceof String s) {
            row.put(col, Integer.parseInt(s));
          } else if (value instanceof Number n) {
            row.put(col, n.intValue());
          }
        } else if (type.contains("NUMERIC") || type.contains("DECIMAL")) {
          if (value instanceof String s) {
            row.put(col, new BigDecimal(s));
          }
        }
      } catch (NumberFormatException e) {
        log.warn("[AI_CLASSIFY] Failed to coerce column '{}' value '{}' to {}", col, value, type);
      }
    }
  }
}
