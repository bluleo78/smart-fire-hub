package com.smartfirehub.graphreview.service;

import com.smartfirehub.dataset.service.DatasetDataWriteLock;
import com.smartfirehub.document.repository.DocumentChunkRepository;
import com.smartfirehub.document.repository.DocumentFileRepository;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.graphreview.dto.CurrentProperty;
import com.smartfirehub.graphreview.dto.EntityRelationRef;
import com.smartfirehub.graphreview.dto.EvidenceChunk;
import com.smartfirehub.graphreview.dto.LostEvidenceCleanupResponse;
import com.smartfirehub.graphreview.dto.ReviewItemCursor;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.graphreview.dto.ReviewItemResponse;
import com.smartfirehub.graphreview.exception.ReviewPropertyChangedException;
import com.smartfirehub.graphreview.repository.ReviewItemRepository;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.ontology.OntologyRules;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.OntologyElementRepository;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetAction;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.SneakyThrows;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * 범용 검수 인박스 서비스 — 타입별 등록/조회, 승인 시 item_type별 액션 라우팅, 원문 근거 조회.
 *
 * <p>보안 등급(최종 리뷰 C2): 검수 항목은 출처 데이터셋(dataset_id)의 청크 원문·엔티티 이름을 싣는다. 경로가 {@code
 * /api/v1/datasets/**} 밖이라 데이터셋 인터셉터가 닿지 않으므로, 조회자가 출처 데이터셋을 볼 수 없는 항목은 목록에서 빼고 근거·승인·거부는 <b>없는 항목과
 * 같은</b> 404 로 거부한다(존재 은닉). dataset_id 가 없는 레거시 항목은 판정할 데이터셋이 없어 기존대로 둔다.
 */
@Service
@RequiredArgsConstructor
public class ReviewItemService {

  private static final Logger log = LoggerFactory.getLogger(ReviewItemService.class);

  /** 목록 판정 한 번에 ai-agent 에 묻는 항목 수(ai-agent 상한과 같다). */
  static final int TARGET_CHECK_BATCH = 50;

  /** 목록 판정 대상의 상한 — pending 앞 500건까지만 판정한다(응답 시간 보호). */
  static final int TARGET_CHECK_LIMIT = 500;

  /**
   * 목록 판정 전체의 시간 예산 — 묶음 하나가 끝날 때마다 보고, 넘었으면 뒤 묶음은 판정하지 않는다. 묶음마다 5초 상한이 있어도 10번이면 50초가 되므로 목록 응답이
   * 판정 때문에 오래 묶이지 않게 한다. 테스트가 ReflectionTestUtils 로 줄일 수 있게 final 이 아니다.
   */
  private long targetCheckBudgetNanos = java.time.Duration.ofSeconds(10).toNanos();

  /** 온톨로지 미연결 사유의 꼬리(WD-1770) — ai-agent 의 409 문구와 같다. 연결하면 처리할 수 있는 항목이라 이 사유에는 거부 권유를 붙이지 않는다. */
  static final String UNBOUND_SUFFIX =
      "은(는) 지식 모델에 연결되어 있지 않습니다. 데이터셋 상세 화면의 「지식 모델 연결」에서 먼저 지식 모델을 연결하세요.";

  /** 근거 청크가 모두 사라진 항목의 「처리 불가」 사유(WD-1764). */
  static final String EVIDENCE_LOST = "원문이 바뀌어 근거가 없습니다";

  /** 그 항목을 승인할 때의 409 문구 — 다시 적재하면 정리되므로 거부 권유({@link #REJECT_HINT})를 붙이지 않는다(WD-1764). */
  private static final String EVIDENCE_LOST_APPROVE = EVIDENCE_LOST + ". 문서를 다시 적재하면 정리됩니다.";

  /** 적재 때 읽은 청크와 지금 청크가 달라 정리하지 않은 까닭(WD-1764). */
  private static final String SKIP_CHUNKS_CHANGED = "적재하는 동안 문서가 바뀌었습니다";

  /** 처리되지 않은 문서가 있어 정리하지 않은 까닭(WD-1764) — 그 문서의 청크가 아직 다 만들어지지 않았다. */
  private static final String SKIP_NOT_COMPLETED = "처리 중이거나 처리에 실패한 문서가 있습니다";

  /** 거부로 정리하라는 안내 — 사유 뒤에 붙인다. */
  private static final String REJECT_HINT = ". 거부로 정리해 주세요.";

  /**
   * 「대기 중인 엔티티 항목을 먼저 승인」 사유의 머리말 — 이 사유는 거부 권유를 붙이지 않는다(WD-1695 리뷰 후속). ingest 는 보류 엔티티의 속성·관계 검수도
   * 함께 등록하므로, 엔티티 항목을 먼저 승인하면 처리될 항목을 「거부로 정리」하라고 하면 쓸 항목이 버려진다.
   */
  static final String WAITING_PREFIX = "대기 중인 엔티티 ";

  /**
   * 대기 중인 엔티티 항목의 근거가 사라져 먼저 승인할 수도 없을 때의 사유 꼬리(WD-1764 리뷰 후속). 문서를 다시 적재하면 그 엔티티가 새 근거로 다시 올라올 수
   * 있으므로 거부 권유를 붙이지 않는다 — {@link #WAITING_PREFIX} 로 시작해 승인 409 도 같은 길을 탄다.
   */
  private static final String WAITING_EVIDENCE_LOST = "의 원문이 바뀌었습니다. 문서를 다시 적재하세요";

  /**
   * 적재할 수 있는 엔티티 이름 길이 상한(ai-agent 의 MAX_ENTITY_NAME_LENGTH 와 같은 값이어야 한다). 넘으면 승인이 409 로 거절되므로 목록에서
   * 「처리 불가」 사유가 된다(WD-1727).
   */
  static final int ENTITY_NAME_MAX = 500;

  /**
   * ai-agent check-targets 가 받는 이름·그래프 키 길이 상한(ai-agent 의 MAX_CHECK_TARGET_LENGTH 이하여야 한다). 적재 상한과
   * 나눈다 — 적재할 수 없는 긴 이름·키도 그래프에 있는지는 확인해야 하고, 저장 표기로 접기 전의 원문이나 `<타입id>:` 접두를 붙인 키는 이름 상한을
   * 넘는다(WD-1731). 넘는 값을 실으면 묶음 전체가 400 이 되어 같은 묶음의 다른 항목 판정까지 사라지므로, 넘는 항목은 판정 요청에서 뺀다(판정 없음). 타입
   * 이름은 ai-agent 가 {@link #ENTITY_NAME_MAX} 로 검사한다.
   */
  static final int TARGET_MAX = 4096;

  private final ReviewItemRepository repo;
  private final GraphMutationClient mutationClient;
  private final DocumentChunkRepository chunkRepository;
  // 정리(WD-1764)는 모든 문서가 처리를 마쳤을 때만 한다.
  private final DocumentFileRepository documentFileRepository;
  private final ObjectMapper objectMapper;
  private final DatasetAccessGuard datasetAccessGuard;
  private final ClearanceResolver clearanceResolver;
  private final AiCallContext aiCallContext;
  // 승인 때 타입 id 로 지금 이름을 찾는다 — 타입 이름이 바뀌어도 적재가 새 이름을 따르게(WD-1673).
  private final DatasetOntologyRepository datasetOntologyRepository;
  private final OntologyElementRepository elementRepository;
  // 승인의 DB 구간(행 잠금 → 그래프 변경 → 상태 갱신)만 트랜잭션으로 감싼다 — 대상 없음 409 뒤 재확인(ai-agent 호출)은
  // 잠금이 풀린 뒤에 하려는 것이다. 재확인을 트랜잭션 안에서 하면 같은 항목의 거부가 최대 5초 잠금을 기다린다(WD-1695).
  private final TransactionTemplate transactionTemplate;
  // 등록이 데이터셋 삭제와 겹쳐 고아 항목을 만들지 않게 데이터셋 행을 잠근다(WD-1819).
  private final DatasetDataWriteLock datasetWriteLock;
  // 승인이 DB 연결을 모두 쥐지 않게 동시 승인 수를 묶는다(WD-1888).
  private final ReviewApprovalGate approvalGate;

  /** 없는 항목·볼 수 없는 출처 데이터셋의 항목 — 둘을 구분하지 않는 단일 404 코드. */
  public static final String NOT_FOUND_CODE = "REVIEW_ITEM_NOT_FOUND";

  /** 같은 항목의 다른 승인·거부가 아직 끝나지 않았을 때의 409 문구(WD-1888). */
  static final String DECISION_IN_PROGRESS = "처리 중인 항목입니다 — 잠시 후 다시 확인해 주세요.";

  static final String SYNONYM = "synonym_merge";
  static final String PROPERTY = "property_normalization";
  static final String ENTITY = "entity_extraction";
  static final String RELATION = "relation_extraction";

  // resolver.ts normalizeName과 동일 규칙(trim + 연속공백 1칸 + 소문자) — 정렬 키로만 사용, 저장은 원본(trim).
  private static String normalize(String s) {
    return s.trim().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT);
  }

  /**
   * 동의어 근접쌍 등록 — 이름쌍을 정규화 비교로 정렬(순서 무관 dedupe) 후 payload/dedupe_key 구성. datasetId/sourceChunkIds가
   * 오면 원문 근거(evidence)용으로 함께 기록한다. 같은 키가 이미 있으면 처음 등록한 내용을 유지하되, 대기 항목의 근거 청크가 사라졌으면 새 항목으로
   * 바꾼다({@link #registerPending}, WD-1759).
   */
  @SneakyThrows
  public void recordPendingSynonym(
      String entityType,
      String rawA,
      String rawB,
      Double similarity,
      String rationale,
      Long datasetId,
      List<Long> sourceChunkIds) {
    requireSource(datasetId, sourceChunkIds);
    String a = rawA.trim();
    String b = rawB.trim();
    if (normalize(a).compareTo(normalize(b)) > 0) {
      String t = a;
      a = b;
      b = t;
    }
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("entityType", entityType);
    payload.put("nameA", a);
    payload.put("nameB", b);
    // 속성 경로와 동일하게 정수 chunkId 배열로 기록(evidence()가 asLong으로 읽음).
    if (sourceChunkIds != null && !sourceChunkIds.isEmpty()) {
      var arr = payload.putArray("sourceChunkIds");
      for (Long c : sourceChunkIds) if (c != null) arr.add(c.longValue());
    }
    String dedupe = entityType + "|" + a + "|" + b;
    registerPending(SYNONYM, dedupe, datasetId, "similarity", similarity, rationale, payload);
  }

  /**
   * 네 타입이 함께 쓰는 대기 등록(WD-1759). 같은 키의 재등록은 처음 내용을 유지(first-writer-wins)하지만, 문서를 바꿔 다시 적재하면 청크 id 가
   * 새로 매겨져 대기 항목이 지워진 청크를 쥔 채 남는다. 그래서 새 등록에 근거가 있고 대기 항목의 근거가 하나라도 사라졌으면 옛 항목을 지우고 새로 등록한다.
   *
   * <p>제자리에서 고치지 않고 새 id 로 바꾸는 이유: 승인·거부는 id 만 받으므로, 같은 id 의 내용이 바뀌면 검수자가 화면에서 보지 않은 내용을 승인하게 된다. 옛
   * id 의 결정은 404 가 된다. 동시에 재등록되면 늦은 쪽은 지울 행이 없고 등록도 중복으로 무시돼 먼저 등록한 근거가 남는다.
   *
   * <p>트랜잭션의 첫 문장으로 데이터셋 행을 잠근다(WD-1819). 앞의 권한 확인은 커밋 전인 삭제를 보지 못하므로, 잠금 없이 넣으면 삭제가 지운 뒤에 고아 항목이
   * 남는다. 순서는 데이터셋 삭제와 같은 「데이터셋 행 → 검수 항목 행」이다 — 삭제는 대기 항목 여러 행을 한 문장으로 잠그므로, 항목을 하나씩 다루는 쪽이 데이터셋 행을
   * 먼저 잡지 않으면 교착할 수 있다. 삭제가 먼저면 기다렸다가 404 다.
   *
   * <p>한 트랜잭션으로 묶는다 — RLS 때문에 트랜잭션 밖 조회는 조용히 0행이 될 수 있고, 청크 수가 거짓 0 이면 살아 있는 근거를 버린다.
   */
  private void registerPending(
      String itemType,
      String dedupeKey,
      Long datasetId,
      String signalType,
      Double signalScore,
      String reason,
      ObjectNode payload) {
    registerPending(
        itemType, dedupeKey, dedupeKey, datasetId, signalType, signalScore, reason, payload);
  }

  /**
   * 위와 같되, 근거를 잃은 대기 항목을 새 등록으로 바꿀 때는 replacementKey 로 넣는다(WD-1920) — 속성 항목이 옛 이름 키에서 속성 id 키로 옮겨
   * 가는 자리다. 바꾸지 않으면 dedupeKey 그대로라, 이미 있는 항목(결정된 것 포함)이 등록을 흡수한다.
   */
  private void registerPending(
      String itemType,
      String dedupeKey,
      String replacementKey,
      Long datasetId,
      String signalType,
      Double signalScore,
      String reason,
      ObjectNode payload) {
    String payloadJson = objectMapper.writeValueAsString(payload);
    transactionTemplate.executeWithoutResult(
        status -> {
          datasetWriteLock.lockForDataWrite(datasetId);
          // 새 근거가 없으면 바꿔 봐야 얻는 것이 없다.
          boolean replaced =
              !sourceChunkIds(payload).isEmpty()
                  && deleteIfEvidenceLost(itemType, dedupeKey, datasetId);
          // 옮겨 갈 키에도 근거를 잃은 대기 항목이 있으면 함께 지운다 — 남기면 새 등록이 중복으로 무시돼 새 근거를 잃는다.
          if (replaced && !replacementKey.equals(dedupeKey)) {
            deleteIfEvidenceLost(itemType, replacementKey, datasetId);
          }
          String key = replaced ? replacementKey : dedupeKey;
          repo.upsertPending(
              itemType, key, datasetId, signalType, signalScore, reason, payloadJson);
        });
  }

  /** 그 키의 대기 항목이 근거를 잃었으면 지운다. 지웠으면 true. */
  private boolean deleteIfEvidenceLost(String itemType, String dedupeKey, long datasetId) {
    return repo.findPendingByKey(itemType, dedupeKey, datasetId)
        .filter(existing -> hasLostEvidence(datasetId, existing))
        .map(existing -> repo.deletePending(existing.id()))
        .orElse(false);
  }

  /** 항목의 근거 청크가 하나라도 데이터셋에서 사라졌는지(처음부터 근거가 없던 항목 포함, WD-1759). */
  private boolean hasLostEvidence(long datasetId, ReviewItemRecord item) {
    Set<Long> ids = sourceChunkIds(parse(item.payloadJson()));
    return ids.isEmpty() || chunkRepository.countChunksInDataset(datasetId, ids) < ids.size();
  }

  /**
   * 근거가 사라짐(WD-1764) — 근거 id 가 있었는데 지금 하나도 남아 있지 않다. 일부만 사라졌거나 처음부터 근거가 없던 항목은 아니다(재등록 판정 {@link
   * #hasLostEvidence} 와 뜻이 다르다).
   */
  private static boolean evidenceLost(Set<Long> evidenceIds, Set<Long> aliveIds) {
    return !evidenceIds.isEmpty() && Collections.disjoint(evidenceIds, aliveIds);
  }

  /** 대기 항목들 가운데 근거가 사라진 항목의 id(WD-1764). 근거 id 를 데이터셋별로 모아 데이터셋마다 한 번만 읽는다. */
  private Set<Long> lostEvidenceItemIds(List<ReviewItemRecord> rows) {
    Map<Long, Set<Long>> evidenceByItem = new HashMap<>();
    Map<Long, Set<Long>> evidenceByDataset = new HashMap<>();
    for (ReviewItemRecord row : rows) {
      if (row.datasetId() == null) continue;
      Set<Long> ids = sourceChunkIds(parse(row.payloadJson()));
      if (ids.isEmpty()) continue;
      evidenceByItem.put(row.id(), ids);
      evidenceByDataset.computeIfAbsent(row.datasetId(), k -> new HashSet<>()).addAll(ids);
    }
    Map<Long, Set<Long>> aliveByDataset = new HashMap<>();
    evidenceByDataset.forEach(
        (datasetId, ids) ->
            aliveByDataset.put(datasetId, chunkRepository.findExistingChunkIds(datasetId, ids)));
    Set<Long> lost = new HashSet<>();
    for (ReviewItemRecord row : rows) {
      Set<Long> ids = evidenceByItem.get(row.id());
      if (ids != null && evidenceLost(ids, aliveByDataset.get(row.datasetId()))) lost.add(row.id());
    }
    return lost;
  }

  /** payload 의 근거 청크 id(payload.sourceChunkIds) — 키가 없거나 배열이 아니면 빈 집합. */
  private static Set<Long> sourceChunkIds(JsonNode payload) {
    JsonNode ids = payload.path("sourceChunkIds");
    Set<Long> out = new HashSet<>();
    if (ids.isArray()) ids.forEach(n -> out.add(n.asLong(0L)));
    return out;
  }

  /** 동의어 근접쌍 기존 결정 조회 — 없으면 "none". */
  public String lookupSynonym(String entityType, String rawA, String rawB) {
    String a = rawA.trim();
    String b = rawB.trim();
    if (normalize(a).compareTo(normalize(b)) > 0) {
      String t = a;
      a = b;
      b = t;
    }
    return repo.findDecisionStatus(
            SYNONYM, entityType + "|" + a + "|" + b, datasetAccessGuard.visibility())
        .orElse("none");
  }

  /**
   * 속성 정규화 실패 등록 — entityKey는 canonical 재매핑 후 최종 key(정정 write 대상). entityName 은 검수 화면 표시용으로 payload
   * 에만 저장한다(null·공백이면 키 자체를 넣지 않아 구버전 payload 와 같은 모양을 유지). dedupe 키는 entityKey 기준 그대로라 엔티티 이름이 달라도
   * 같은 항목이다({@link #propertyDedupeKey}). propertyId 는 승인 때 속성의 지금 이름을 찾는 열쇠다(WD-1920). unit 은 정정값의
   * 기준 단위로 entityName 과 같은 방식(다듬어 저장, null·공백이면 키 없음)이며, 구버전 ai-agent 는 보내지 않는다.
   */
  @SneakyThrows
  public void recordPendingProperty(
      Long datasetId,
      Long chunkId,
      String entityKey,
      String entityType,
      String propertyName,
      String dataType,
      String rawText,
      String entityName,
      String unit,
      Long propertyId) {
    requireSource(datasetId, chunkId == null ? List.of() : List.of(chunkId));
    // 허용 밖 dataType 은 승인 때 그래프 쓰기(ai-agent 400)에서야 원인 모를 오류로 터지므로 등록 때 막는다.
    // 가시성 검사(requireSource) 뒤에 두어 권한 없는 호출이 값 검증 오류로 데이터셋 존재를 추측하지 못하게 한다. (WD-1667)
    if (!OntologyRules.isValidDataType(dataType)) {
      throw new IllegalArgumentException(
          "속성 정규화 검수 항목의 데이터 타입(dataType)은 text|number|date 중 하나여야 합니다: " + dataType);
    }
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("entityKey", entityKey);
    payload.put("entityType", entityType);
    // 승인 때 속성의 지금 이름을 찾는 열쇠(null 이면 안 씀 — 옛 항목과 같은 모양, WD-1920)
    if (propertyId != null) payload.put("propertyId", propertyId.longValue());
    payload.put("propertyName", propertyName);
    payload.put("dataType", dataType);
    payload.put("rawText", rawText);
    // 앞뒤 공백(NBSP·NEL 포함, hasText 와 같은 판정)은 다듬어 저장한다 — 화면 괄호·접근 이름에 공백이 끼지 않게(WD-1643 리뷰 후속)
    if (TextRules.hasText(entityName)) payload.put("entityName", TextRules.strip(entityName));
    // 단위도 같은 방식 — 받은 값을 다듬기만 하고 환산·타입 판정은 하지 않는다(WD-1900)
    if (TextRules.hasText(unit)) payload.put("unit", TextRules.strip(unit));
    if (chunkId != null) payload.putArray("sourceChunkIds").add(chunkId);
    String dedupe = propertyDedupeKey(datasetId, entityKey, propertyName, propertyId);
    String reason = "'" + rawText + "' 값을 " + dataType + " 타입으로 정규화하지 못했습니다.";
    // 옛 이름 키 항목을 바꿔 넣을 때는 id 키로 옮긴다 — 이름 키로 남기면 이름이 바뀐 뒤의 적재가 그 항목을 못 찾아 하나를 더 만든다.
    String replacement = propertyId == null ? dedupe : propertyIdKey(entityKey, propertyId);
    registerPending(
        PROPERTY, dedupe, replacement, datasetId, "normalization_failure", null, reason, payload);
  }

  /**
   * 속성 항목의 dedupe 키(WD-1920) — 승인이 속성 id 로 대상을 찾으므로 중복도 id 로 가린다. 이름으로 가리면 이름을 맞바꾸거나 지우고 다시 만든 속성의
   * 새 항목이 옛 항목에 묻히고, 이름만 바꾼 속성은 대기 항목이 둘이 된다.
   *
   * <p>id 가 없으면 옛 방식(이름)이다. 이름 키 행이 이미 있고 그 행에 id 가 없거나(옛 항목) 같은 속성이면 이름 키를 이어 쓴다 — 그러지 않으면 이미 거부한
   * 옛 항목이 다시 올라온다. 이름 키의 대기 항목이 근거를 잃어 새 등록으로 바뀔 때는 id 키로 옮긴다({@link #recordPendingProperty}).
   */
  private String propertyDedupeKey(
      Long datasetId, String entityKey, String propertyName, Long propertyId) {
    String nameKey = entityKey + "|" + propertyName;
    if (propertyId == null) return nameKey;
    boolean keepNameKey =
        repo.findByKey(PROPERTY, nameKey, datasetId)
            .map(existing -> parse(existing.payloadJson()))
            .filter(
                p -> !p.hasNonNull("propertyId") || p.path("propertyId").asLong(0L) == propertyId)
            .isPresent();
    return keepNameKey ? nameKey : propertyIdKey(entityKey, propertyId);
  }

  /** 속성 id 로 만든 dedupe 키. */
  private static String propertyIdKey(String entityKey, long propertyId) {
    return entityKey + "|id:" + propertyId;
  }

  /**
   * 저신뢰 엔티티 검수 등록 — dedupe_key는 as-extracted 정체성(entityType|정규화이름), signal_score=confidence.
   * entityTypeId 는 승인 때 타입의 지금 이름을 찾는 열쇠라 payload 에 저장한다(null 이면 안 씀 — 옛 항목과 같은 모양). propertyIds(속성
   * 이름 → 속성 id)는 승인 때 속성의 지금 이름을 찾는 열쇠다(null·빈 맵이면 안 씀, WD-1922).
   */
  @SneakyThrows
  public void recordPendingEntity(
      Long datasetId,
      String entityType,
      String name,
      JsonNode properties,
      List<Long> sourceChunkIds,
      Double confidence,
      String reason,
      List<EntityRelationRef> relations,
      Long entityTypeId,
      Map<String, Long> propertyIds) {
    requireSource(datasetId, sourceChunkIds);
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("entityType", entityType);
    if (entityTypeId != null) payload.put("entityTypeId", entityTypeId.longValue());
    payload.put("name", name);
    if (properties != null && !properties.isNull()) payload.set("properties", properties);
    // 승인 때 속성의 지금 이름을 찾는 열쇠 — id 가 하나도 없으면 키를 만들지 않는다(옛 항목과 같은 모양, WD-1922)
    if (propertyIds != null) {
      ObjectNode ids = objectMapper.createObjectNode();
      propertyIds.forEach(
          (propertyName, propertyId) -> {
            if (propertyId != null) ids.put(propertyName, propertyId.longValue());
          });
      if (!ids.isEmpty()) payload.set("propertyIds", ids);
    }
    if (sourceChunkIds != null && !sourceChunkIds.isEmpty()) {
      var arr = payload.putArray("sourceChunkIds");
      for (Long c : sourceChunkIds) if (c != null) arr.add(c.longValue());
    }
    var relArr = payload.putArray("relations");
    if (relations != null) {
      for (EntityRelationRef r : relations) {
        ObjectNode ro = objectMapper.createObjectNode();
        ro.put("relType", r.relType());
        ro.put("direction", r.direction());
        ro.put("otherKey", r.otherKey());
        // 관계 id 가 없으면 키를 만들지 않는다(옛 항목과 같은 모양, WD-1922)
        if (r.relationId() != null) ro.put("relationId", r.relationId().longValue());
        relArr.add(ro);
      }
    }
    String dedupe = entityType + "|" + normalize(name);
    String reasonMsg = (reason != null && !reason.isBlank()) ? reason : "추출 신뢰도가 낮은 엔티티입니다.";
    registerPending(ENTITY, dedupe, datasetId, "low_confidence", confidence, reasonMsg, payload);
  }

  /** 저신뢰 엔티티 기존 결정 조회 — 없으면 "none". dedupe_key는 recordPendingEntity와 동일 규칙. */
  public String lookupEntity(String entityType, String name) {
    return repo.findDecisionStatus(
            ENTITY, entityType + "|" + normalize(name), datasetAccessGuard.visibility())
        .orElse("none");
  }

  /**
   * 저신뢰 관계 검수 등록 — dedupe_key는 ai-agent가 계산한 canonical subjectKey|relType|objectKey(opaque).
   * relationId 는 승인 때 관계의 지금 이름을 찾는 열쇠라 payload 에 저장한다(null 이면 안 씀 — 옛 항목과 같은 모양).
   */
  @SneakyThrows
  public void recordPendingRelation(
      Long datasetId,
      String subjectKey,
      String relType,
      String objectKey,
      String subjectName,
      String objectName,
      List<Long> sourceChunkIds,
      Double confidence,
      String reason,
      Long relationId) {
    requireSource(datasetId, sourceChunkIds);
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("subjectKey", subjectKey);
    payload.put("relType", relType);
    if (relationId != null) payload.put("relationId", relationId.longValue());
    payload.put("objectKey", objectKey);
    payload.put("subjectName", subjectName);
    payload.put("objectName", objectName);
    if (sourceChunkIds != null && !sourceChunkIds.isEmpty()) {
      var arr = payload.putArray("sourceChunkIds");
      for (Long c : sourceChunkIds) if (c != null) arr.add(c.longValue());
    }
    String dedupe = subjectKey + "|" + relType + "|" + objectKey;
    String reasonMsg = (reason != null && !reason.isBlank()) ? reason : "추출 신뢰도가 낮은 관계입니다.";
    registerPending(RELATION, dedupe, datasetId, "low_confidence", confidence, reasonMsg, payload);
  }

  /** 저신뢰 관계 기존 결정 조회 — 없으면 "none". dedupe_key는 ai-agent 계산 opaque 값 그대로. */
  public String lookupRelation(String subjectKey, String relType, String objectKey) {
    return repo.findDecisionStatus(
            RELATION, subjectKey + "|" + relType + "|" + objectKey, datasetAccessGuard.visibility())
        .orElse("none");
  }

  /** 조회 가능한 status 값 — 이 테이블에 실제로 쓰이는 값의 전부다(upsertPending/approve/reject). */
  static final Set<String> LIST_STATUSES = Set.of("pending", "approved", "rejected");

  /** size 파라미터의 상한 — pending 큐가 수천 건으로 불어나도 한 응답이 무제한으로 커지지 않게 막는다(#422). */
  static final int MAX_PAGE_SIZE = 200;

  /**
   * 검수 항목 목록 — status/itemType 필터(둘 다 선택) + page/size(둘 다 선택, opt-in).
   *
   * <p>status를 생략하면 pending이다(#318 이전의 유일한 동작이자 웹 인박스의 기본값 — 생략을 "전체"로 해석하면 파라미터 없이 호출하던 기존 호출자의
   * 결과가 조용히 달라진다). 허용되지 않은 값은 IllegalArgumentException(400)으로 거부한다 — 받아놓고 무시하면 조용한 오답이 된다.
   *
   * <p>size를 생략하면(page도 함께 무시) 기존과 동일하게 전체를 반환한다 — ai-agent(MCP)의 listReviewItems 호출자는 페이지 파라미터를
   * 보내지 않으므로 응답 스키마·개수 모두 그대로다(#422). size를 주면 1..{@link #MAX_PAGE_SIZE} 범위여야 하고, page는 0 이상이어야 한다.
   */
  public List<ReviewItemResponse> list(
      String status, String itemType, Integer page, Integer size, boolean checkTargets) {
    return list(status, itemType, page, size, checkTargets, null, null);
  }

  /**
   * {@link #list(String, String, Integer, Integer, boolean)} 에 키셋 커서를 더한 것(WD-1721).
   * afterCreatedAt·afterId 는 앞 페이지 마지막 행의 값이며 둘을 함께 주고 size 가 있어야 하며 page 와는 함께 쓸 수 없다(어기면 400).
   * 커서가 없으면 page/size 동작 그대로다.
   */
  public List<ReviewItemResponse> list(
      String status,
      String itemType,
      Integer page,
      Integer size,
      boolean checkTargets,
      LocalDateTime afterCreatedAt,
      Long afterId) {
    ReviewItemCursor after = parseCursor(afterCreatedAt, afterId, page, size);
    String effective = (status == null || status.isBlank()) ? "pending" : status;
    if (!LIST_STATUSES.contains(effective)) {
      throw new IllegalArgumentException(
          "지원하지 않는 status 값입니다: " + status + " (허용: pending, approved, rejected)");
    }
    Integer offset = null;
    if (size != null) {
      if (size < 1 || size > MAX_PAGE_SIZE) {
        throw new IllegalArgumentException("size는 1.." + MAX_PAGE_SIZE + " 범위여야 합니다: " + size);
      }
      int effectivePage = (page == null) ? 0 : page;
      if (effectivePage < 0) {
        throw new IllegalArgumentException("page는 0 이상이어야 합니다: " + page);
      }
      offset = effectivePage * size;
    }
    // 출처 데이터셋을 볼 수 없는 항목은 SQL 에서 거른다 — 자바에서 거르면 limit/offset 페이지가 어긋난다.
    List<ReviewItemRecord> rows =
        after == null
            ? repo.findByStatus(effective, itemType, offset, size, datasetAccessGuard.visibility())
            : repo.findByStatusAfter(
                effective, itemType, after, size, datasetAccessGuard.visibility());
    // 검수 항목에는 데이터에서 뽑은 엔티티 이름·속성 값이 실린다 — 스마트 작업 실행 중이면 출처 데이터셋 등급을 리포트 등급에 넣는다(WD-198).
    datasetAccessGuard.noteReportReads(rows.stream().map(ReviewItemRecord::datasetId).toList());
    // 판정은 요청이 있고 pending 일 때만 — 승인·거부된 항목은 더 처리할 일이 없다.
    boolean pendingList = "pending".equals(effective);
    Definitions defs = new Definitions();
    Map<Long, String> reasons = checkTargets && pendingList ? blockedReasons(rows, defs) : Map.of();
    // 속성의 지금 정의는 판정 요청과 상관없이 싣는다(WD-1920) — AI 의 승인·검수 대기 확인은 판정 없이 목록을 읽는다. 끝난 항목은 등록 때 기록 그대로 둔다.
    return rows.stream()
        .map(
            r ->
                toResponse(
                    r, null, reasons.get(r.id()), pendingList ? currentProperty(r, defs) : null))
        .toList();
  }

  /** 커서 파라미터를 검증해 만든다(WD-1721). 둘 다 없으면 null, 조합이 어긋나면 IllegalArgumentException(400). */
  private static ReviewItemCursor parseCursor(
      LocalDateTime afterCreatedAt, Long afterId, Integer page, Integer size) {
    if (afterCreatedAt == null && afterId == null) {
      return null;
    }
    if (afterCreatedAt == null || afterId == null) {
      throw new IllegalArgumentException("afterCreatedAt 과 afterId 는 함께 보내야 합니다");
    }
    if (size == null) {
      throw new IllegalArgumentException("커서(afterCreatedAt, afterId)에는 size 가 필요합니다");
    }
    if (page != null) {
      throw new IllegalArgumentException("커서(afterCreatedAt, afterId)와 page 는 함께 쓸 수 없습니다");
    }
    return new ReviewItemCursor(afterCreatedAt, afterId);
  }

  /**
   * pending 앞 {@link #TARGET_CHECK_LIMIT}건의 「처리 불가」 사유를 구한다(항목 id → 사유, 사유 없는 항목은 빠진다).
   *
   * <p>온톨로지에 연결되지 않은 데이터셋의 항목은 DB 조회만으로 먼저 판정하고 ai-agent 에 묻지 않는다(WD-1770). 그 다음으로 근거 청크가 모두 사라진
   * 항목도 DB 조회만으로 판정한다(WD-1764).
   *
   * <p>지식 모델 정의 삭제(관계·엔티티 타입·속성)는 DB 로 보고, 그래프 노드 존재는 ai-agent 에 {@link #TARGET_CHECK_BATCH}건씩 묻는다.
   * 묻기가 실패하면 그 묶음의 판정만 빼고 뒤 묶음은 계속 묻는다 — 판정은 덤이라 목록 자체는 막지 않는다. 시간 예산을 넘기면 뒤 묶음은 묻지 않는다. 엔티티 이름 길이는
   * 묻지 않고 여기서 바로 본다(WD-1727). 관계 id 없는 관계 항목은 여기서 이름만 1차로 보고, (주어 타입, 관계, 목적어 타입) 조합은 노드 타입을 아는
   * ai-agent 가 본다(WD-1797).
   */
  private Map<Long, String> blockedReasons(List<ReviewItemRecord> rows, Definitions defs) {
    Map<Long, String> reasons = new HashMap<>();
    List<GraphMutationClient.TargetCheckRequest> requests = new ArrayList<>();
    // ref → 화면 이름 계산에 쓸 행과 파싱한 payload(결과를 되짚을 때 다시 파싱하지 않게)
    Map<String, Map.Entry<ReviewItemRecord, JsonNode>> byRef = new HashMap<>();
    // 타입 id 없는 엔티티는 이름으로 본다 — 온톨로지의 타입 이름 모음도 한 번만 읽는다(WD-1758).
    Map<Long, Set<String>> typeNamesByOntology = new HashMap<>();
    // 관계 id 없는 관계 항목도 같은 방식 — 관계 이름 모음을 온톨로지마다 한 번만 읽는다(WD-1773).
    Map<Long, Set<String>> relationNamesByOntology = new HashMap<>();
    List<ReviewItemRecord> judged = rows.stream().limit(TARGET_CHECK_LIMIT).toList();
    Set<Long> lost = lostEvidenceItemIds(judged);
    for (ReviewItemRecord row : judged) {
      if (row.datasetId() == null) continue;
      JsonNode p = parse(row.payloadJson());
      Optional<Long> ontologyId = ontologyOf(row.datasetId(), defs);
      // 온톨로지 미연결이면 네 종류 모두 승인이 409 다 — 다른 사유보다 먼저 알리고 ai-agent 에 묻지 않는다(WD-1770).
      if (ontologyId.isEmpty()) {
        reasons.put(row.id(), datasetUnbound(row));
        continue;
      }
      // 원문이 모두 사라진 항목은 승인이 409 다 — 정의·그래프를 볼 것 없이 알린다(WD-1764).
      if (lost.contains(row.id())) {
        reasons.put(row.id(), EVIDENCE_LOST);
        continue;
      }
      String deleted =
          deletedDefinitionReason(
              row, p, ontologyId.get(), defs, typeNamesByOntology, relationNamesByOntology);
      if (deleted != null) {
        reasons.put(row.id(), deleted);
        continue;
      }
      // 엔티티 항목은 그래프를 볼 것이 없다 — 이름이 상한을 넘으면 승인할 수 없으므로 바로 판정한다(WD-1727).
      if (ENTITY.equals(row.itemType())) {
        String tooLong = nameTooLong(p.path("name").asString(""));
        if (tooLong != null) reasons.put(row.id(), tooLong);
        continue;
      }
      var req = targetCheckRequest(row, p);
      if (req != null) {
        requests.add(req);
        byRef.put(req.ref(), Map.entry(row, p));
      }
    }
    long startedAt = System.nanoTime();
    // 대기 중인 엔티티 항목 열쇠 — 없는 대상이 나왔을 때만 한 번 읽는다(대부분의 목록은 읽지 않는다).
    PendingEntities pending = new PendingEntities(defs.ontologyByDataset());
    for (int from = 0; from < requests.size(); from += TARGET_CHECK_BATCH) {
      var batch = requests.subList(from, Math.min(from + TARGET_CHECK_BATCH, requests.size()));
      List<GraphMutationClient.TargetCheckResult> results;
      try {
        results = mutationClient.checkTargets(batch);
      } catch (RuntimeException e) {
        // 한 묶음이 실패해도 뒤 묶음은 계속 묻는다 — 그 묶음의 판정만 빠진다(시간 예산은 아래에서 그대로 본다).
        log.warn("[review-items] 처리 불가 판정 호출이 실패해 이 묶음 판정을 건너뜁니다", e);
        results = List.of();
      }
      for (var res : results) {
        var entry = byRef.get(res.ref());
        if (entry == null) continue;
        ReviewItemRecord row = entry.getKey();
        // 미연결 항목은 위에서 걸러 요청에 넣지 않았으므로 여기 오는 항목은 늘 연결돼 있다.
        long ontologyId = defs.ontologyByDataset().get(row.datasetId()).orElseThrow();
        String reason = missingReason(row, entry.getValue(), res, ontologyId, pending);
        if (reason != null) reasons.put(row.id(), reason);
      }
      if (System.nanoTime() - startedAt >= targetCheckBudgetNanos
          && from + TARGET_CHECK_BATCH < requests.size()) {
        log.warn("[review-items] 처리 불가 판정 시간 예산을 넘겨 뒤 묶음 판정을 건너뜁니다");
        break;
      }
    }
    return reasons;
  }

  /**
   * 지식 모델에서 관계·엔티티 타입·속성 정의가 삭제된 항목의 사유 — 해당 없으면 null. 그래프는 보지 않는다. 속성 항목은 승인과 같은 {@link
   * #propertyTarget} 으로 본다(WD-1920).
   *
   * <p>타입 id 없이 저장된 엔티티 항목(옛 항목, 온톨로지에 없는 타입으로 등록된 항목)은 타입 이름이 지금 온톨로지에 정확히 있는지 본다 — 승인(ai-agent)과
   * 같은 기준이라 공백·대소문자를 보정하지 않는다. 타입 이름이 비면 판정하지 않는다(WD-1758).
   *
   * <p>관계 id 없이 저장된 관계 항목(옛 항목)도 같은 기준으로 관계 이름을 본다(WD-1773). 관계 id 가 있으면 id 로만 본다. 이름 확인은 1차일 뿐이다 —
   * 이름이 남아 있어도 타입 조합이 빠졌을 수 있어, 조합은 대상 확인에서 ai-agent 가 본다(WD-1797).
   */
  private String deletedDefinitionReason(
      ReviewItemRecord row,
      JsonNode p,
      long oid,
      Definitions defs,
      Map<Long, Set<String>> typeNamesByOntology,
      Map<Long, Set<String>> relationNamesByOntology) {
    if (PROPERTY.equals(row.itemType())) {
      return propertyTarget(p, oid, defs).blockedReason();
    }
    if (RELATION.equals(row.itemType())) {
      String relType = p.path("relType").asString("");
      if (p.hasNonNull("relationId")) {
        long relationId = p.path("relationId").asLong(0L);
        boolean found =
            defs.exists()
                .computeIfAbsent(
                    "R:" + oid + ":" + relationId,
                    k -> elementRepository.findRelationName(oid, relationId) != null);
        if (!found) return "지식 모델에서 관계가 삭제되었습니다";
      } else if (!relType.isBlank()
          && !relationNames(oid, relationNamesByOntology).contains(relType)) {
        return relationNameMissing(relType);
      }
    }
    if (ENTITY.equals(row.itemType())) {
      String typeName = p.path("entityType").asString("");
      if (p.hasNonNull("entityTypeId")) {
        long typeId = p.path("entityTypeId").asLong(0L);
        if (!typeExists(oid, typeId, defs)) return typeDeleted(typeName);
      } else if (!typeName.isBlank() && !typeNames(oid, typeNamesByOntology).contains(typeName)) {
        return typeNameMissing(typeName);
      }
    }
    return null;
  }

  /** 타입이 지금 온톨로지에 있는지 — 엔티티·속성 판정이 exists 캐시를 나눠 써 같은 타입을 두 번 묻지 않는다. */
  private boolean typeExists(long ontologyId, long typeId, Definitions defs) {
    return defs.exists()
        .computeIfAbsent(
            "T:" + ontologyId + ":" + typeId,
            k -> elementRepository.findTypeName(ontologyId, typeId) != null);
  }

  /**
   * 속성 항목이 써야 할 이름과 지금 정의, 또는 쓸 수 없는 사유(그때 name·current 는 null)(WD-1920). current 는 지금 정의를 찾지
   * 못했으면(옛 형식 키) null 이고, 그때는 등록 때 이름·타입을 쓴다.
   */
  private record PropertyTarget(String name, CurrentProperty current, String blockedReason) {}

  /**
   * 지식 모델 조회 결과를 요청 하나 동안 담아 두는 곳 — 목록의 여러 항목이 같은 데이터셋·타입·관계를 가리키므로 한 번씩만 읽는다. exists 의 열쇠는 (종류,
   * 온톨로지, id), propertiesByType 은 타입 id → 그 타입의 속성 정의다.
   */
  private record Definitions(
      Map<Long, Optional<Long>> ontologyByDataset,
      Map<String, Boolean> exists,
      Map<Long, List<OntologyResponse.Property>> propertiesByType) {
    Definitions() {
      this(new HashMap<>(), new HashMap<>(), new HashMap<>());
    }
  }

  /** 데이터셋이 연결된 온톨로지 id — 미연결이면 empty. */
  private Optional<Long> ontologyOf(Long datasetId, Definitions defs) {
    return defs.ontologyByDataset()
        .computeIfAbsent(datasetId, datasetOntologyRepository::findOntologyIdByDataset);
  }

  /** 응답에 실을 속성의 지금 정의(WD-1920) — 속성 항목이 아니거나 온톨로지 미연결·삭제된 속성이면 null. */
  private CurrentProperty currentProperty(ReviewItemRecord row, Definitions defs) {
    if (!PROPERTY.equals(row.itemType()) || row.datasetId() == null) return null;
    return ontologyOf(row.datasetId(), defs)
        .map(oid -> propertyTarget(parse(row.payloadJson()), oid, defs).current())
        .orElse(null);
  }

  /**
   * 속성 항목의 entityKey 타입 id 와 propertyId 로 속성의 지금 이름·타입·단위를 찾는다(WD-1920) — 승인·목록 판정·응답이 같이 쓴다.
   *
   * <p>키에서 타입 id 를 못 읽으면(옛 형식 키) 저장된 이름 그대로다. propertyId 가 없는 옛 항목은 저장된 이름으로 찾는다 — 이름으로만 보므로 이름 변경과
   * 삭제를 가를 수 없어 단정하지 않는다. 저장된 이름이 비면 판정하지 않는다.
   */
  private PropertyTarget propertyTarget(JsonNode p, long ontologyId, Definitions defs) {
    String stored = p.path("propertyName").asString("");
    Long typeId = typeIdOfKey(p.path("entityKey").asString(""));
    if (typeId == null) return new PropertyTarget(stored, null, null);
    if (!typeExists(ontologyId, typeId, defs)) {
      return new PropertyTarget(null, null, typeDeleted(p.path("entityType").asString("")));
    }
    boolean byId = p.hasNonNull("propertyId");
    if (!byId && stored.isBlank()) return new PropertyTarget(stored, null, null);
    long propertyId = p.path("propertyId").asLong(0L);
    for (OntologyResponse.Property prop :
        defs.propertiesByType().computeIfAbsent(typeId, elementRepository::findProperties)) {
      if (byId ? prop.id() == propertyId : prop.name().equals(stored)) {
        return new PropertyTarget(
            prop.name(), new CurrentProperty(prop.name(), prop.dataType(), prop.unit()), null);
      }
    }
    return new PropertyTarget(
        null, null, "지식 모델에서 「" + stored + (byId ? "」 속성이 삭제되었습니다" : "」 속성 정의가 바뀌었거나 삭제되었습니다"));
  }

  /**
   * 엔티티 항목의 속성을 지금 이름으로 옮겨 담는다(WD-1922) — 검수 대기 중 속성 이름이 바뀌거나 지워질 수 있어 등록 때 이름을 그대로 적재하면 안 된다.
   *
   * <p>id 가 있는 값은 지금 이름으로 싣고, 그 정의가 지워졌으면 값을 버린다(같은 이름으로 다시 만든 속성에 옛 값이 들어가지 않게 저장 이름으로 되돌리지 않는다).
   * id 가 없는 값은 저장 이름 그대로 싣되, 이름이 겹치면 id 로 찾은 값이 이긴다. 이름 맞바꿈에도 안전하도록 새 객체를 채운다. propertyIds 가 없는 옛
   * 항목은 그대로 돌려준다. id 로 찾은 지금 이름 → id 는 resolved 에 담는다 — ai-agent 가 적재 직전에 그 속성이 그대로인지 본다.
   */
  private JsonNode currentPropertyNames(
      long itemId,
      JsonNode properties,
      JsonNode propertyIds,
      long typeId,
      Map<String, Long> resolved) {
    if (!properties.isObject() || propertyIds.isEmpty()) return properties;
    Map<Long, String> names = new HashMap<>();
    for (OntologyResponse.Property prop : elementRepository.findProperties(typeId)) {
      names.put(prop.id(), prop.name());
    }
    ObjectNode out = objectMapper.createObjectNode();
    for (var entry : properties.properties()) {
      // id 없는 값은 비어 있을 때만 담아, 순서와 상관없이 id 로 찾은 값이 이긴다.
      if (!propertyIds.hasNonNull(entry.getKey())) {
        out.putIfAbsent(entry.getKey(), entry.getValue());
        continue;
      }
      long propertyId = propertyIds.path(entry.getKey()).asLong(0L);
      String name = names.get(propertyId);
      if (name != null) {
        out.set(name, entry.getValue());
        resolved.put(name, propertyId);
      } else {
        // 버린 값은 ai-agent 까지 가지 않아 그쪽 경고에 남지 않는다 — 여기서 남긴다.
        log.info(
            "[review-items] 지워진 속성의 값을 적재하지 않는다(항목 {}, 속성 「{}」 id {})",
            itemId,
            entry.getKey(),
            propertyId);
      }
    }
    return out;
  }

  /**
   * 엔티티 항목의 딸린 관계를 지금 이름으로 옮겨 담는다(WD-1922) — 검수 대기 중 관계 이름이 바뀌거나 지워질 수 있다.
   *
   * <p>관계 id 가 있으면 지금 이름으로 싣고, 지워졌으면 그 관계만 뺀다(같은 이름으로 다시 만든 관계에 붙지 않게 저장 이름으로 되돌리지 않는다). id 가 없는 옛
   * 항목이나 온톨로지 미연결이면 저장 이름 그대로 싣는다.
   */
  private List<GraphMutationClient.RelationRef> currentRelations(
      long itemId, JsonNode relations, Optional<Long> ontologyId) {
    List<GraphMutationClient.RelationRef> out = new ArrayList<>();
    for (JsonNode r : relations) {
      String relType = r.path("relType").asString("");
      Long resolvedId = null;
      if (r.hasNonNull("relationId") && ontologyId.isPresent()) {
        long relationId = r.path("relationId").asLong(0L);
        String current = elementRepository.findRelationName(ontologyId.get(), relationId);
        if (current == null) {
          log.info(
              "[review-items] 지워진 관계는 적재하지 않는다(항목 {}, 관계 「{}」 id {})", itemId, relType, relationId);
          continue;
        }
        relType = current;
        resolvedId = relationId;
      }
      out.add(
          new GraphMutationClient.RelationRef(
              relType,
              r.path("direction").asString(""),
              r.path("otherKey").asString(""),
              resolvedId));
    }
    return out;
  }

  /** 그래프 키(`<타입id>:<이름>`)의 타입 id — 형식을 못 읽으면(옛 키 `Vehicle:x` 등) null. */
  private static Long typeIdOfKey(String graphKey) {
    int colon = graphKey.indexOf(':');
    if (colon <= 0) return null;
    try {
      return Long.parseLong(graphKey.substring(0, colon));
    } catch (NumberFormatException e) {
      return null;
    }
  }

  /** 온톨로지의 지금 타입 이름 모음 — cache 에 담아 온톨로지마다 한 번만 읽는다. */
  private Set<String> typeNames(long ontologyId, Map<Long, Set<String>> cache) {
    return cache.computeIfAbsent(
        ontologyId, id -> new HashSet<>(elementRepository.findTypeNames(id)));
  }

  /** 온톨로지의 지금 관계 이름 모음 — cache 에 담아 온톨로지마다 한 번만 읽는다(WD-1773). */
  private Set<String> relationNames(long ontologyId, Map<Long, Set<String>> cache) {
    return cache.computeIfAbsent(
        ontologyId, id -> new HashSet<>(elementRepository.findRelationNames(id)));
  }

  /** 온톨로지 미연결 사유(WD-1770) — 데이터셋 이름을 읽지 못했으면 번호로 안내한다. */
  private static String datasetUnbound(ReviewItemRecord row) {
    String name = row.datasetName();
    String dataset =
        name == null || name.isBlank()
            ? "데이터셋 " + row.datasetId()
            : "「" + name + "」 데이터셋(번호 " + row.datasetId() + ")";
    return dataset + UNBOUND_SUFFIX;
  }

  private static String typeDeleted(String typeName) {
    return "지식 모델에서 「" + typeName + "」 타입이 삭제되었습니다";
  }

  /**
   * 타입 이름이 지금 온톨로지에 없을 때의 사유 — 동의어 항목과 타입 id 없는 엔티티 항목이 함께 쓴다. 둘 다 payload 에 타입 id 가 없어 이름으로만 보므로,
   * 타입 이름만 바뀐 경우와 삭제된 경우를 가를 수 없다 — 「삭제되었습니다」로 단정하지 않는다(WD-1695 리뷰 후속).
   */
  private static String typeNameMissing(String typeName) {
    return "지식 모델에서 「" + typeName + "」 타입 정의가 바뀌었거나 삭제되었습니다";
  }

  /** 관계 id 없는 옛 관계 항목의 이름이 지금 온톨로지에 없을 때의 사유(WD-1773). 이름으로만 보므로 이름 변경과 삭제를 가를 수 없어 단정하지 않는다. */
  private static String relationNameMissing(String relType) {
    return "지식 모델에서 「" + relType + "」 관계 정의가 바뀌었거나 삭제되었습니다";
  }

  /** 관계 이름은 남아 있지만 두 끝 타입의 조합을 지식 모델이 허용하지 않을 때의 사유(WD-1797). */
  private static String relationTripleMissing(
      String subjectType, String relType, String objectType) {
    return relationNameMissing(subjectType + " → " + relType + " → " + objectType);
  }

  /**
   * 판정에 실을 수 있는 값인지 — 비지 않고 ai-agent 가 받는 길이 상한 안이어야 한다. 빈 값은 「그래프에 「」 노드가 없습니다」 같은 사유를, 상한을 넘는 값은
   * 묶음 전체의 400 을 만든다.
   */
  private static boolean usable(int max, String... values) {
    for (String v : values) {
      // JS 와 같은 공백 기준으로 비었는지 본다 — Java isBlank 는 NBSP·U+FEFF 만 있는 값을 비지 않았다고 본다(WD-1731).
      if (collapseSpaces(v).isEmpty() || v.length() > max) return false;
    }
    return true;
  }

  /** 항목이 가리키는 그래프 대상 확인 요청 — 그래프를 볼 필요가 없는 항목(엔티티)은 null. */
  private GraphMutationClient.TargetCheckRequest targetCheckRequest(
      ReviewItemRecord row, JsonNode p) {
    String ref = String.valueOf(row.id());
    long ds = row.datasetId();
    // 확인할 이름·키가 비어 있으면 요청을 만들지 않는다(판정 없음) — ai-agent 가 빈 문자열을 400 으로 거부해
    // 묶음 전체의 판정이 사라지고, 빈 키는 「그래프에 「」 노드가 없습니다」 같은 사유를 만들기 때문이다.
    return switch (row.itemType()) {
      case SYNONYM -> {
        String type = p.path("entityType").asString("");
        String nameA = p.path("nameA").asString("");
        String nameB = p.path("nameB").asString("");
        if (!usable(ENTITY_NAME_MAX, type) || !usable(TARGET_MAX, nameA, nameB)) yield null;
        yield new GraphMutationClient.TargetCheckRequest(
            ref,
            ds,
            List.of(),
            List.of(
                new GraphMutationClient.TypedName(type, nameA),
                new GraphMutationClient.TypedName(type, nameB)));
      }
      case PROPERTY -> {
        String entityKey = p.path("entityKey").asString("");
        if (!usable(TARGET_MAX, entityKey)) yield null;
        yield new GraphMutationClient.TargetCheckRequest(ref, ds, List.of(entityKey), List.of());
      }
      case RELATION -> {
        String subjectKey = p.path("subjectKey").asString("");
        String objectKey = p.path("objectKey").asString("");
        if (!usable(TARGET_MAX, subjectKey, objectKey)) yield null;
        // 관계 id 가 없는 항목만 타입 조합 확인을 맡긴다(WD-1797). 관계 이름을 실을 수 없으면 빼고 노드 확인만 한다.
        String relType = p.path("relType").asString("");
        var relation =
            !p.hasNonNull("relationId") && usable(TARGET_MAX, relType)
                ? new GraphMutationClient.RelationCheck(subjectKey, relType, objectKey)
                : null;
        yield new GraphMutationClient.TargetCheckRequest(
            ref, ds, List.of(subjectKey, objectKey), List.of(), relation);
      }
      default -> null;
    };
  }

  /**
   * ai-agent 판정 결과를 화면 이름 사유로 바꾼다 — 없는 것도, 허용되지 않는 관계 조합도 없으면 null. 노드 부재 사유(「먼저 승인하세요」 포함)가 조합
   * 사유보다 먼저다(WD-1797).
   *
   * <p>노드가 다 있어도 관계의 두 끝이 검수 병합으로 한 노드가 됐으면 만들 수 없다 — 이 사유는 노드 부재 뒤, 조합 사유 앞이다(WD-1913).
   *
   * <p>없는 노드가 모두 대기 중인 엔티티 항목이 만들 노드면 「그 엔티티 항목을 먼저 승인하세요」로 안내한다 — 엔티티를 승인하면 이 항목도 처리할 수 있다. 그런 항목이
   * 없는 노드가 하나라도 있으면 그 노드들만 「그래프에 없습니다」로 알린다(그 노드는 엔티티 승인으로도 생기지 않는다).
   *
   * <p>대기 엔티티의 근거가 사라졌으면 그 엔티티는 승인할 수 없으므로 「먼저 승인」 대신 다시 적재하라고 안내한다(WD-1764 리뷰 후속).
   */
  private String missingReason(
      ReviewItemRecord row,
      JsonNode p,
      GraphMutationClient.TargetCheckResult res,
      long ontologyId,
      PendingEntities pending) {
    // 없는 대상의 화면 이름을, 그 노드를 만들 대기 엔티티 항목의 상태별로 모은다
    Map<PendingEntity, List<String>> missing = new EnumMap<>(PendingEntity.class);
    for (PendingEntity state : PendingEntity.values()) missing.put(state, new ArrayList<>());
    if (SYNONYM.equals(row.itemType())) {
      if (!res.missingTypes().isEmpty()) return typeNameMissing(res.missingTypes().get(0));
      String type = p.path("entityType").asString("");
      for (String name : res.missingNames()) {
        missing.get(pending.findByName(ontologyId, type, name)).add(name);
      }
    } else {
      // 속성은 entityKey 하나, 관계는 주어·목적어 두 끝을 본다. 이름이 비면 키의 이름 부분을 보여 준다(웹 표시와 같은 규칙).
      String[] ends =
          PROPERTY.equals(row.itemType())
              ? new String[] {"entity"}
              : RELATION.equals(row.itemType())
                  ? new String[] {"subject", "object"}
                  : new String[0];
      for (String end : ends) {
        String key = p.path(end + "Key").asString("");
        if (!res.missingKeys().contains(key)) continue;
        String name = displayName(p.path(end + "Name").asString(""), key);
        missing.get(pending.findByKey(ontologyId, key)).add(name);
      }
    }
    List<String> gone = missing.get(PendingEntity.NONE);
    List<String> lost = missing.get(PendingEntity.EVIDENCE_LOST);
    List<String> waiting = missing.get(PendingEntity.WAITING);
    if (!gone.isEmpty()) return nodesMissing(gone);
    // 다른 쪽 끝을 먼저 승인해도 이 항목은 처리되지 않으므로 다시 적재 안내가 「먼저 승인」보다 앞선다.
    if (!lost.isEmpty()) return WAITING_PREFIX + quoted(lost) + WAITING_EVIDENCE_LOST;
    if (waiting.isEmpty()) {
      if (res.collapsedKeys()) return endsCollapsed(p);
      var triple = res.disallowedRelation();
      return triple != null
          ? relationTripleMissing(
              triple.subjectType(), p.path("relType").asString(""), triple.objectType())
          : null;
    }
    return WAITING_PREFIX + quoted(waiting) + " 항목을 먼저 승인하세요";
  }

  /** 관계의 두 끝이 검수 병합으로 한 노드가 됐을 때의 사유(WD-1913) — 검수자가 알아보도록 등록 당시의 두 이름을 보여 준다. */
  private static String endsCollapsed(JsonNode p) {
    List<String> names =
        List.of(
            displayName(p.path("subjectName").asString(""), p.path("subjectKey").asString("")),
            displayName(p.path("objectName").asString(""), p.path("objectKey").asString("")));
    return quoted(names) + "이(가) 검수에서 한 엔티티로 합쳐져 관계를 만들 수 없습니다";
  }

  /** 없는 노드를 만들 대기 엔티티 항목의 상태 — 승인하면 생김, 근거가 사라져 승인할 수 없음, 그런 항목 없음. */
  private enum PendingEntity {
    WAITING,
    EVIDENCE_LOST,
    NONE
  }

  /**
   * 대기 중인(pending) 엔티티 검수 항목이 승인되면 만들 노드 모음 — 판정 한 번 안에서 처음 물을 때 한 번만 읽는다.
   *
   * <p>열쇠는 (온톨로지 id, 지금 타입 이름, 정규화 이름)이다. 동의어 항목은 이름으로, 속성·관계 항목은 그래프 키(`<타입id>:<정규화이름>`)로 대상을
   * 가리키므로, 키는 타입 id 로 지금 타입 이름을 찾아 같은 열쇠로 바꿔 맞춘다 — payload 에 타입 id 가 없는 옛 엔티티 항목도 맞출 수 있다. 엔티티 항목의
   * 타입이 지식 모델에서 삭제됐으면 그 항목은 승인할 수 없으므로(승인도 409) 모음에서 뺀다 — 넣으면 기다리는 항목이 영영 처리되지 않는다. 이름이 상한을 넘는 엔티티
   * 항목도 같은 이유로 뺀다(WD-1727). 근거가 모두 사라진 항목도 승인할 수 없지만, 다시 적재하라고 안내하도록 따로 모은다(WD-1764).
   */
  private final class PendingEntities {
    private final Map<Long, Optional<Long>> ontologyByDataset;
    // (온톨로지, 타입 id) → 지금 타입 이름(삭제됐으면 empty). 같은 타입을 여러 번 묻지 않게 담아 둔다.
    private final Map<String, Optional<String>> typeNames = new HashMap<>();
    // 열쇠 → 상태. 같은 열쇠의 항목이 둘이면 승인할 수 있는 쪽(WAITING)이 남는다.
    private Map<String, PendingEntity> states;

    PendingEntities(Map<Long, Optional<Long>> ontologyByDataset) {
      this.ontologyByDataset = ontologyByDataset;
    }

    /** 동의어 항목의 한쪽(타입 이름, 이름)을 만들 대기 엔티티의 상태. */
    PendingEntity findByName(long ontologyId, String entityType, String name) {
      if (states == null) states = load();
      return states.getOrDefault(key(ontologyId, entityType, name), PendingEntity.NONE);
    }

    /** 속성·관계 항목이 가리키는 그래프 키의 노드를 만들 대기 엔티티의 상태. 키 형식을 못 읽거나 타입이 없으면 NONE. */
    PendingEntity findByKey(long ontologyId, String graphKey) {
      Long typeId = typeIdOfKey(graphKey);
      // 옛 형식 키(`Vehicle:x`)는 타입 id 가 없어 맞출 수 없다
      if (typeId == null) return PendingEntity.NONE;
      Optional<String> typeName = typeName(ontologyId, typeId);
      return typeName.isPresent()
          ? findByName(ontologyId, typeName.get(), graphKey.substring(graphKey.indexOf(':') + 1))
          : PendingEntity.NONE;
    }

    private Optional<String> typeName(long ontologyId, long typeId) {
      return typeNames.computeIfAbsent(
          ontologyId + ":" + typeId,
          k -> Optional.ofNullable(elementRepository.findTypeName(ontologyId, typeId)));
    }

    private static String key(long ontologyId, String entityType, String name) {
      return ontologyId + "|" + entityType + "|" + graphNormalize(name);
    }

    /** 대기 엔티티 항목을 읽어 열쇠 모음을 만든다. 읽기가 실패하면 빈 모음으로 두어(다시 읽지 않는다) 「없습니다」 판정으로 돌아간다. */
    private Map<String, PendingEntity> load() {
      Map<String, PendingEntity> out = new HashMap<>();
      try {
        // 호출자의 목(또는 필터를 무시한 저장소)이 다른 종류를 섞어 돌려줘도 엔티티 항목만 본다.
        List<ReviewItemRecord> entities =
            repo
                .findByStatus("pending", ENTITY, null, null, datasetAccessGuard.visibility())
                .stream()
                .filter(e -> ENTITY.equals(e.itemType()) && e.datasetId() != null)
                .toList();
        Set<Long> lost = lostEvidenceItemIds(entities);
        for (ReviewItemRecord e : entities) {
          Optional<Long> oid =
              ontologyByDataset.computeIfAbsent(
                  e.datasetId(), datasetOntologyRepository::findOntologyIdByDataset);
          if (oid.isEmpty()) continue;
          JsonNode p = parse(e.payloadJson());
          String name = p.path("name").asString("");
          if (name.isBlank() || nameTooLong(name) != null) continue;
          String type = p.path("entityType").asString("");
          if (p.hasNonNull("entityTypeId")) {
            // 승인은 타입 id 로 지금 이름을 찾아 적재한다 — 같은 이름으로 맞추고, 타입이 삭제됐으면 뺀다.
            Optional<String> current = typeName(oid.get(), p.path("entityTypeId").asLong(0L));
            if (current.isEmpty()) continue;
            type = current.get();
          }
          String key = key(oid.get(), type, name);
          if (lost.contains(e.id())) out.putIfAbsent(key, PendingEntity.EVIDENCE_LOST);
          else out.put(key, PendingEntity.WAITING);
        }
      } catch (RuntimeException ex) {
        log.warn("[review-items] 대기 엔티티 항목을 읽지 못해 「먼저 승인」 판정을 건너뜁니다", ex);
        return Map.of();
      }
      return out;
    }
  }

  /**
   * ai-agent 의 노드 키 정규화(resolver.ts normalizeName)와 같은 규칙 — 앞뒤 공백 제거, 안쪽 연속 공백 한 칸, 소문자. JS 의
   * trim·\s 는 NBSP·전각 공백(U+3000) 등 유니코드 공백도 공백으로 보므로 같은 집합을 쓴다(자바 trim·\s 는 ASCII 만 본다). dedupe 키에
   * 쓰는 normalize 는 이미 저장된 키와 맞아야 해 바꾸지 않는다.
   */
  private static final java.util.regex.Pattern JS_SPACE =
      java.util.regex.Pattern.compile(
          "[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+");

  private static String graphNormalize(String s) {
    return collapseSpaces(s).toLowerCase(Locale.ROOT);
  }

  /** 앞뒤 공백을 떼고 안쪽 연속 공백을 한 칸으로 접는다(JS 와 같은 공백 집합) — ai-agent 가 이름을 저장하는 표기다. */
  private static String collapseSpaces(String s) {
    // JS 공백 묶음은 이미 ' ' 한 칸이 됐으므로 앞뒤의 ' ' 만 떼면 JS trim() 과 같다. 자바 strip()·trim() 은 JS 가 남기는
    // U+001C~U+001F 도 떼어 길이가 ai-agent 와 어긋난다(WD-1731).
    // `$` 는 끝의 U+0085 앞에서도 맞으므로 \A·\z 로 양끝을 가리킨다.
    return JS_SPACE.matcher(s).replaceAll(" ").replaceAll("\\A | \\z", "");
  }

  /**
   * 엔티티 이름이 상한을 넘으면 「처리 불가」 사유, 아니면 null. 소문자로 바꾸기 전의 저장 표기 길이(UTF-16)를 잰다 — ai-agent 와 같은 기준이어야
   * 판정과 승인 결과가 어긋나지 않는다. 긴 이름 자체는 사유에 싣지 않는다.
   */
  private static String nameTooLong(String name) {
    int length = collapseSpaces(name).length();
    if (length <= ENTITY_NAME_MAX) return null;
    return "엔티티 이름이 너무 깁니다(" + length + "자, 최대 " + ENTITY_NAME_MAX + "자)";
  }

  /** 이름이 비면 키의 첫 ':' 뒤(`<타입id>:<이름>` 형태)를 쓴다. */
  private static String displayName(String name, String key) {
    if (name != null && !name.isBlank()) return name.strip();
    int i = key.indexOf(':');
    return i >= 0 ? key.substring(i + 1) : key;
  }

  /** 「그래프에 「A」·「B」 노드가 없습니다」 — 비면 null. 같은 이름은 한 번만 쓴다. */
  private static String nodesMissing(List<String> names) {
    if (names.isEmpty()) return null;
    return "그래프에 " + quoted(names) + " 노드가 없습니다";
  }

  /** 이름들을 「A」·「B」 로 잇는다 — 같은 이름은 한 번만 쓴다. */
  private static String quoted(List<String> names) {
    return "「" + String.join("」·「", new LinkedHashSet<>(names)) + "」";
  }

  /**
   * 승인 — item_type별 그래프 변경을 먼저 수행하고, 성공해야 status를 approved로 갱신한다(실패 시 롤백되어 pending 유지).
   *
   * <p>항목 행을 잠근 채(트랜잭션 끝까지) pending 확인 → 그래프 변경 → 상태 갱신을 한다(WD-428). 같은 항목의 승인·거부·정정이 동시에 들어오면 뒤
   * 요청은 기다리지 않고 409 「처리 중인 항목」을 받는다({@link #lockPendingOrThrow}) — 거부한 사람이 성공 안내를 받고도 그래프가 병합되거나,
   * 병합·정정이 두 번 실행되던 문제를 막는다. 새 「처리 중」 상태를 두지 않은 이유: 그래프 변경 중 서버가 죽으면 그 상태로 갇힌다. 잠금은 트랜잭션과 함께 풀린다.
   *
   * <p>이 트랜잭션은 ai-agent 를 부르는 동안 DB 연결을 쥐므로 {@link ReviewApprovalGate} 허가를 <b>트랜잭션을 열기 전에</b>
   * 받는다(WD-1888) — 안에서 기다리면 기다리는 승인도 연결을 쥐어 풀이 마른다. 같은 이유로 이 메서드를 트랜잭션 안에서 부르지 않는다. 자리가 없으면 429.
   */
  public ReviewItemResponse approve(
      long id, String correctedValue, CurrentProperty shownProperty, long userId) {
    try {
      // 트랜잭션은 doApprove 구간만 — 예외가 나면 롤백되고 행 잠금도 풀린 뒤 아래 재확인을 한다.
      // 기다려야 하면 이미 처리됐거나 볼 수 없는 항목을 먼저 걸러 바로 409·404 를 준다(WD-1888). 확정은 잠금 뒤 다시 한다.
      return approvalGate.run(
          () -> getPendingOrThrow(id),
          () ->
              transactionTemplate.execute(
                  status -> doApprove(id, correctedValue, shownProperty, userId)));
    } catch (GraphMutationClient.GraphTargetMissingException e) {
      // ai-agent 문구에는 내부 key 가 들어 있어 로그에만 남기고, 화면 이름 사유로 바꿔 안내한다(WD-1695).
      log.info("[review-items] 승인 대상 노드 없음(항목 {}): {}", id, e.getMessage());
      throw rejection(id, "그래프에 처리할 대상 노드가 없습니다" + REJECT_HINT);
    } catch (GraphMutationClient.GraphConformanceException e) {
      // 지식 모델 위반도 목록 「처리 불가」와 같은 사유로 안내한다. 사유를 못 얻으면 ai-agent 문구를 그대로 쓴다(WD-1814).
      log.info("[review-items] 승인이 지식 모델 위반으로 거절됨(항목 {}): {}", id, e.getMessage());
      throw rejection(id, e.getMessage());
    }
  }

  /**
   * ai-agent 가 승인을 거절한 뒤 사용자에게 보일 409 를 만든다 — 목록 판정 사유가 있으면 그 사유(필요하면 거부 안내), 없으면 {@code fallback}
   * 을 그대로 쓴다(WD-1814).
   */
  private IllegalStateException rejection(long id, String fallback) {
    String reason = recheckReason(id);
    if (reason == null) return new IllegalStateException(fallback);
    // 승인하는 사이에 원문이 사라졌으면 승인 전 확인과 같은 문구를 쓴다(WD-1764).
    if (EVIDENCE_LOST.equals(reason)) return new IllegalStateException(EVIDENCE_LOST_APPROVE);
    // 온톨로지 미연결은 연결하면 처리할 수 있어 거부를 권하지 않고 사유 그대로 알린다(WD-1770).
    if (reason.endsWith(UNBOUND_SUFFIX)) return new IllegalStateException(reason);
    // 대기 중인 엔티티를 먼저 승인하면 처리되는 항목에는 거부를 권하지 않는다(WD-1695 리뷰 후속).
    return new IllegalStateException(
        reason.startsWith(WAITING_PREFIX) ? reason + "." : reason + REJECT_HINT);
  }

  /** 승인 거절(409) 뒤에 그 항목 하나를 목록 판정과 같은 규칙으로 다시 확인한다. 확인이 실패하거나 사유가 없으면 null. */
  private String recheckReason(long id) {
    try {
      ReviewItemRecord row = repo.findById(id).orElseThrow();
      return blockedReasons(List.of(row), new Definitions()).get(id);
    } catch (RuntimeException e) {
      log.warn("[review-items] 승인 실패 뒤 대상 재확인에 실패했다(항목 {})", id, e);
      return null;
    }
  }

  private ReviewItemResponse doApprove(
      long id, String correctedValue, CurrentProperty shownProperty, long userId) {
    ReviewItemRecord row = lockPendingOrThrow(id);
    JsonNode p = parse(row.payloadJson());
    // 네 타입 모두 datasetId가 필수다(사유는 requireDatasetId 문서 참고).
    requireDatasetId(row);
    // 원문이 모두 사라진 항목은 승인하지 않는다(WD-1764) — 정정값·타입 검사보다 먼저 봐야 다시 적재해야 한다는 안내가 나간다.
    if (lostEvidenceItemIds(List.of(row)).contains(row.id())) {
      // 온톨로지에 연결되지 않은 데이터셋은 다시 적재할 수 없다 — 목록 사유와 같이 연결부터 안내한다.
      throw new IllegalStateException(
          datasetOntologyRepository.findOntologyIdByDataset(row.datasetId()).isEmpty()
              ? datasetUnbound(row)
              : EVIDENCE_LOST_APPROVE);
    }
    // 엔티티 승인에서 기존 노드로 합쳐졌을 때 그 노드 이름(WD-1668) — 다른 경로와 새로 적재된 경우는 null.
    String mergedIntoName = null;
    // 속성 승인에서 실제로 쓴 속성의 지금 정의(WD-1920) — 응답이 저장한 이름을 보이게 한다.
    CurrentProperty writtenProperty = null;
    switch (row.itemType()) {
      case SYNONYM ->
          mutationClient.mergeEntities(
              p.path("entityType").asString(""),
              p.path("nameA").asString(""),
              p.path("nameB").asString(""),
              row.datasetId());
      case PROPERTY -> {
        if (correctedValue == null || correctedValue.isBlank()) {
          throw new IllegalArgumentException("속성 정규화 승인에는 정정값(correctedValue)이 필요합니다.");
        }
        // 등록 뒤 속성의 이름·타입·단위가 바뀌었을 수 있어 지금 정의를 찾는다(WD-1920). 온톨로지 연결이 없거나 옛 형식 키면 등록 때 값.
        // 속성·타입이 없어졌으면 적재할 곳이 없으므로 409 로 알리고 pending 으로 둔다(거부는 가능).
        String propertyName = p.path("propertyName").asString("");
        String rawDataType = p.path("dataType").asString("");
        Definitions defs = new Definitions();
        var ontologyId = ontologyOf(row.datasetId(), defs);
        if (ontologyId.isPresent()) {
          PropertyTarget target = propertyTarget(p, ontologyId.get(), defs);
          if (target.blockedReason() != null) {
            throw new IllegalStateException(target.blockedReason() + REJECT_HINT);
          }
          propertyName = target.name();
          writtenProperty = target.current();
          if (writtenProperty != null) rawDataType = writtenProperty.dataType();
        }
        // 등록 검증 도입 전에 저장된 항목은 dataType 이 대문자(TEXT 등)일 수 있다. 거부하게 하면 rejected 결정이 그 속성의
        // 다음 정규화 실패를 묻으므로, 소문자로 바꿔 허용값이면 그대로 반영한다. (WD-1667 리뷰 후속)
        // 바꿔도 허용값이 아니면 그래프 쓰기가 실패하므로 쓰기·상태 갱신 전에 409 로 원인을 알리고 pending 으로 둔다.
        // 정정값 검사 뒤에 둬 정정값 누락(400)이 먼저 보이게 한다. (WD-1667)
        String dataType = rawDataType.toLowerCase(Locale.ROOT);
        if (!OntologyRules.isValidDataType(dataType)) {
          throw new IllegalStateException(
              "이 검수 항목의 데이터 타입(dataType="
                  + rawDataType
                  + ")이 text|number|date 가 아니어서 그래프에 반영할 수 없습니다. 거부로 처리해 주세요.");
        }
        // 정정값은 사람이 본 정의를 보고 쓴 값이라, 그 사이 정의가 바뀌었으면 저장하지 않는다(WD-1927). 연결이 없으면 견줄 지금 정의가 없다.
        if (ontologyId.isPresent()) {
          String unit =
              writtenProperty == null ? p.path("unit").asString("") : writtenProperty.unit();
          requireShownDefinition(shownProperty, new CurrentProperty(propertyName, dataType, unit));
        }
        mutationClient.setProperty(
            p.path("entityKey").asString(""),
            propertyName,
            dataType,
            correctedValue,
            row.datasetId());
      }
      case ENTITY -> {
        // as-extracted 타입/이름 그대로 적재(정정 없음). 보류 관계는 add-entity가 끝점 존재 시에만 MERGE.
        JsonNode props = p.path("properties");
        List<Long> chunkIds = new ArrayList<>();
        p.path("sourceChunkIds").forEach(n -> chunkIds.add(n.asLong(0L)));
        var ontologyId = datasetOntologyRepository.findOntologyIdByDataset(row.datasetId());
        List<GraphMutationClient.RelationRef> rels =
            currentRelations(id, p.path("relations"), ontologyId);
        // 등록 뒤 타입 이름이 바뀌었을 수 있어 타입 id 로 지금 이름을 찾는다. id 나 온톨로지 연결이 없으면 옛 동작(등록 때 이름).
        // 타입이 삭제됐으면 적재할 곳이 없으므로 409 로 알리고 pending 으로 둔다(거부는 가능).
        String entityTypeName = p.path("entityType").asString("");
        Map<String, Long> resolvedPropertyIds = new HashMap<>();
        if (p.hasNonNull("entityTypeId") && ontologyId.isPresent()) {
          long typeId = p.path("entityTypeId").asLong(0L);
          String current = elementRepository.findTypeName(ontologyId.get(), typeId);
          if (current == null) {
            throw new IllegalStateException(
                typeDeleted(p.path("entityType").asString("")) + REJECT_HINT);
          }
          entityTypeName = current;
          // 속성 이름도 검수 대기 중에 바뀌었을 수 있다(WD-1922).
          props =
              currentPropertyNames(id, props, p.path("propertyIds"), typeId, resolvedPropertyIds);
        }
        mergedIntoName =
            mutationClient.addEntity(
                entityTypeName,
                p.path("name").asString(""),
                props.isMissingNode() ? null : props,
                chunkIds,
                rels,
                row.datasetId(),
                resolvedPropertyIds);
      }
      case RELATION -> {
        // as-extracted 관계 그대로 적재. add-relation이 양 끝점 존재 시에만 MERGE.
        List<Long> chunkIds = new ArrayList<>();
        p.path("sourceChunkIds").forEach(n -> chunkIds.add(n.asLong(0L)));
        // 등록 뒤 관계 이름이 바뀌었을 수 있어 관계 id 로 지금 이름을 찾는다. id 나 온톨로지 연결이 없으면 옛 동작(등록 때 이름).
        // 관계가 삭제됐으면 적재할 곳이 없으므로 409 로 알리고 pending 으로 둔다(거부는 가능).
        String relTypeName = p.path("relType").asString("");
        if (p.hasNonNull("relationId")) {
          long relationId = p.path("relationId").asLong(0L);
          var ontologyId = datasetOntologyRepository.findOntologyIdByDataset(row.datasetId());
          if (ontologyId.isPresent()) {
            String current = elementRepository.findRelationName(ontologyId.get(), relationId);
            if (current == null) {
              throw new IllegalStateException("지식 모델에서 관계가 삭제되었습니다" + REJECT_HINT);
            }
            relTypeName = current;
          }
        }
        mutationClient.addRelation(
            p.path("subjectKey").asString(""),
            relTypeName,
            p.path("objectKey").asString(""),
            chunkIds,
            row.datasetId());
      }
      default -> throw new IllegalStateException("알 수 없는 item_type: " + row.itemType());
    }
    repo.updateStatus(id, "approved", userId);
    return toResponse(repo.findById(id).orElseThrow(), mergedIntoName, null, writtenProperty);
  }

  /**
   * 사람이 본 속성 정의(shown)와 지금 정의(now)가 다르면 409(WD-1927). 단위가 만원에서 원으로 바뀐 속성에 옛 단위로 쓴 값이 조용히 저장되는 일을 막는다.
   * shown 이 없는 요청은 비교하지 않는다. now 는 저장에 쓸 값 그대로다 — 지금 정의를 찾지 못하는 옛 형식 키는 화면에도 등록 때 값이 보이므로 그 값이 온다. 단위는
   * 지금 타입이 number 일 때만 보고(다른 타입은 화면에 단위가 없다), 빈 값·공백은 없음과 같다.
   *
   * <p>이 409 에만 코드를 싣는다(WD-1935) — AI 승인 도구가 이것만 가려내, 지금 정의를 뺀 「목록을 다시 조회하라」 안내로 바꾼다.
   */
  private static void requireShownDefinition(CurrentProperty shown, CurrentProperty now) {
    if (shown == null) return;
    boolean number = "number".equals(now.dataType());
    String unit = number ? TextRules.textOrNull(TextRules.strip(now.unit())) : null;
    if (now.name().equals(shown.name())
        && now.dataType().equalsIgnoreCase(shown.dataType())
        && (!number
            || Objects.equals(unit, TextRules.textOrNull(TextRules.strip(shown.unit()))))) {
      return;
    }
    throw new ReviewPropertyChangedException(
        "확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「"
            + now.name()
            + "」("
            + MappingService.koreanTypeName(now.dataType())
            + (unit == null ? "" : ", 단위 " + unit)
            + ")입니다. 정정값을 다시 확인해 주세요.");
  }

  /**
   * 거부 — 그래프 변경 없이 status만 rejected로 갱신(속성은 값 없음 유지, 동의어는 별개 유지). 승인과 같은 행 잠금이라, 진행 중인 승인이 있으면 기다리지
   * 않고 409 「처리 중인 항목」이다(WD-428·WD-1888).
   */
  @Transactional
  public ReviewItemResponse reject(long id, long userId) {
    ReviewItemRecord row = lockPendingOrThrow(id);
    repo.updateStatus(id, "rejected", userId);
    // 목록에서 본 이름과 같은 이름으로 답한다(WD-1920).
    return toResponse(
        repo.findById(id).orElseThrow(), null, null, currentProperty(row, new Definitions()));
  }

  /**
   * 근거를 잃은 대기 항목 정리(WD-1764) — 문서를 다시 적재해 빠짐없이 성공한 뒤 ai-agent 가 부른다. {@code chunkIds} 는 그 적재가 시작할 때
   * 읽은 청크 id 전부다. 지금 청크와 다르거나 처리되지 않은 문서가 있으면 아무것도 지우지 않는다.
   *
   * <p>한 트랜잭션에서 먼저 데이터셋 행을 잠그고(등록과 같은 순서 — 삭제와 교착하지 않게, WD-1819), <b>대기 항목 → 문서 상태 → 청크 id</b> 순서로
   * 읽는다. 대기 항목을 먼저 읽어야, 그 뒤에 생긴 청크를 근거로 단 새 항목을 옛 청크 목록에 대어 「사라짐」으로 보고 지우는 일이 없다. 그사이 승인·거부된 항목은
   * {@code deletePending} 의 pending 조건이 남긴다.
   */
  public LostEvidenceCleanupResponse cleanupLostEvidence(Long datasetId, List<Long> chunkIds) {
    if (datasetId == null || chunkIds == null) {
      throw new IllegalArgumentException("정리에는 datasetId 와 chunkIds 가 필요합니다.");
    }
    datasetAccessGuard.requireView(datasetId);
    return transactionTemplate.execute(
        status -> {
          datasetWriteLock.lockForDataWrite(datasetId);
          List<ReviewItemRecord> pending = repo.findPendingByDataset(datasetId);
          if (documentFileRepository.findByDataset(datasetId).stream()
              .anyMatch(file -> !"COMPLETED".equals(file.status()))) {
            return new LostEvidenceCleanupResponse(0, SKIP_NOT_COMPLETED);
          }
          Set<Long> current = chunkRepository.findChunkIdsByDataset(datasetId);
          if (!current.equals(new HashSet<>(chunkIds))) {
            return new LostEvidenceCleanupResponse(0, SKIP_CHUNKS_CHANGED);
          }
          int removed = 0;
          for (ReviewItemRecord row : pending) {
            if (evidenceLost(sourceChunkIds(parse(row.payloadJson())), current)
                && repo.deletePending(row.id())) {
              removed++;
            }
          }
          return new LostEvidenceCleanupResponse(removed, null);
        });
  }

  /** 판단 근거 — dataset_id로 청크 전체를 읽어 payload.sourceChunkIds에 해당하는 원문만 반환. */
  // RLS 가 걸린 document_chunk 를 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional(readOnly = true)
  public List<EvidenceChunk> evidence(long id) {
    ReviewItemRecord row = findVisibleOrThrow(id);
    if (row.datasetId() == null) return List.of();
    Set<Long> want = sourceChunkIds(parse(row.payloadJson()));
    if (want.isEmpty()) return List.of();
    List<EvidenceChunk> out = new ArrayList<>();
    for (var c : chunkRepository.findChunkContentsByDataset(row.datasetId())) {
      if (want.contains(c.chunkId())) out.add(new EvidenceChunk(c.chunkId(), c.content()));
    }
    return out;
  }

  /** 근거 청크가 출처 데이터셋에 속하지 않을 때의 단일 400 메시지 — 없는 청크와 남의 청크를 구분하지 않는다(청크 존재 오라클 방지). */
  static final String SOURCE_CHUNK_MISMATCH = "출처 청크가 지정한 데이터셋에 속하지 않습니다.";

  /** 검수 대기 등록에 datasetId 가 없을 때의 400 메시지. */
  static final String DATASET_ID_REQUIRED = "검수 항목 등록에는 datasetId 가 필요합니다.";

  /**
   * 검수 대기 등록 요청의 출처를 서버가 검증한다(후속 F3) — 예전에는 클라이언트가 보낸 datasetId 를 그대로 믿어, 볼 수 없는(또는 없는) 데이터셋에 항목을
   * 꽂아 그 데이터셋의 그래프 승인 대기열을 오염시킬 수 있었다.
   *
   * <ol>
   *   <li>datasetId 가 있으면 요청자가 그 데이터셋을 볼 수 있어야 한다. 못 보면 <b>없는 데이터셋과 같은</b> 404(requireView 의
   *       DatasetNotFoundException) — 숨김과 부재를 구분하지 않는다. dataset_id 에는 FK 가 없어 예전에는 없는 id 도 그대로
   *       저장됐다.
   *   <li>근거 청크 id 가 오면 전부 그 데이터셋의 청크여야 한다(없거나 다른 데이터셋이면 같은 400). 실제 호출자(ai-agent ingest)는 그 데이터셋의
   *       청크 목록에서 id 를 얻으므로 항상 통과한다 — 페이로드 계약은 바뀌지 않는다.
   *   <li>datasetId 는 필수(없으면 400, 리뷰 M-1). 실제 호출자(ai-agent ingest)는 네 엔드포인트 모두 항상 보낸다. datasetId 없는
   *       항목은 승인조차 못 하는데(requireDatasetId) 테넌트 전원의 인박스에 보이므로, 허용하면 이름만 꽂는 통로가 될 뿐이다.
   * </ol>
   */
  private void requireSource(Long datasetId, List<Long> chunkIds) {
    if (datasetId == null) {
      throw new IllegalArgumentException(DATASET_ID_REQUIRED);
    }
    Set<Long> ids = new java.util.HashSet<>();
    if (chunkIds != null) for (Long c : chunkIds) if (c != null) ids.add(c);
    // 가시성을 청크 검사보다 먼저 본다 — 순서가 바뀌면 숨김 데이터셋에 대해 "청크 불일치(400)"와 "404"가 갈려 존재가 드러난다.
    datasetAccessGuard.requireView(datasetId);
    if (!ids.isEmpty() && chunkRepository.countChunksInDataset(datasetId, ids) != ids.size()) {
      throw new IllegalArgumentException(SOURCE_CHUNK_MISMATCH);
    }
  }

  /**
   * 네 항목 타입 모두 ai-agent 호출에 datasetId가 필수다(#678 — "기본 온톨로지" 폴백 제거로 ai-agent가 온톨로지를 고를 다른 방법이 없어졌다).
   * datasetId가 없는(레거시) 항목을 그대로 호출하면 ai-agent가 400을 반환하는데, 그건 승인 자체가 pending으로 남아 원인 파악이 어려운 실패다 —
   * 대신 여기서 미리 막아 "왜 승인이 안 되는지" 명확한 사유를 준다.
   *
   * <p>PROPERTY도 예외가 아니게 됐다: set-property가 datasetId로 해소한 온톨로지로 write를 스코프하게 바뀌었기 때문이다(그 전에는
   * entityKey만으로 남의 그래프 노드를 덮어쓸 수 있었다). 실적재 경로 (recordPendingProperty)는 항상 datasetId를 채우므로, 막히는 것은
   * 그 이전의 레거시 행뿐이다.
   */
  private void requireDatasetId(ReviewItemRecord row) {
    if (row.datasetId() == null) {
      throw new IllegalArgumentException("이 검수 항목에는 데이터셋 정보가 없어 승인할 수 없습니다.");
    }
  }

  /**
   * 결정할 항목 행을 잠그고 pending 항목을 가져온다. 같은 항목의 다른 결정이 진행 중이면 기다리지 않고 409 다(WD-1888).
   *
   * <p>잠그지 못한 까닭은 항목을 읽은 뒤에 가른다 — 볼 수 없는 항목은 404, 그사이 결정이 끝난 항목은 「이미 처리된 항목」이어야 한다. 먼저 「처리 중」이라고
   * 답하면 숨긴 항목이 있다는 것이 드러난다.
   */
  private ReviewItemRecord lockPendingOrThrow(long id) {
    boolean locked = repo.tryLockForDecision(id);
    ReviewItemRecord row = getPendingOrThrow(id);
    if (!locked) throw new IllegalStateException(DECISION_IN_PROGRESS);
    return row;
  }

  /**
   * pending 항목을 가져온다. 볼 수 있는지(findVisibleOrThrow)를 상태 검사보다 <b>먼저</b> 본다 — 순서가 바뀌면 "이미 처리된
   * 항목입니다(status=…)" 응답이 숨김 항목의 존재와 상태를 드러낸다.
   */
  private ReviewItemRecord getPendingOrThrow(long id) {
    ReviewItemRecord row = findVisibleOrThrow(id);
    if (!"pending".equals(row.status())) {
      throw new IllegalStateException("이미 처리된 항목입니다(status=" + row.status() + "): " + id);
    }
    return row;
  }

  /**
   * 항목을 가져오되, 현재 사용자가 출처 데이터셋을 볼 수 없으면 없는 항목과 같은 404 를 던진다(존재 은닉 — 데이터셋 id 도 싣지 않는다). 그래서
   * DatasetAccessGuard#requireView(데이터셋 id 를 담은 다른 404)가 아니라 판정 값만 쓴다.
   *
   * <p>AI 대행 요청(graphrag_review_evidence·승인·거부 MCP 도구)이면 VIEW 통과 <b>뒤에</b> AI(+공유 목적이면 SHARE) 정책도
   * 본다(스펙 §4.3) — 근거 원문·엔티티 이름이 외부 LLM 으로 가기 때문이다. 예전에는 VIEW 만 봐서 ai_policy 불허 데이터셋의 문서 청크 원문이 그대로
   * LLM 에 실렸다. 숨김 항목은 위 404 가 먼저 나가므로 등급 이름이 실린 403 POLICY_BLOCKED 는 볼 수 있는 항목에만 나간다. 웹(비AI) 요청은 AI
   * 문맥이 없어 기존 판정 그대로다.
   */
  private ReviewItemRecord findVisibleOrThrow(long id) {
    ReviewItemRecord row = repo.findById(id).orElseThrow(() -> notFound(id));
    if (row.datasetId() == null) {
      return row;
    }
    Clearance c = clearanceResolver.current();
    if (!datasetAccessGuard.check(c, row.datasetId(), DatasetAction.VIEW, null).allowed()) {
      throw notFound(id);
    }
    // requireAi(hosting) 가 아니라 AiCall 그대로 넘긴다 — 공유 목적(share)의 SHARE 판정이 빠지지 않게.
    aiCallContext
        .current()
        .ifPresent(ai -> datasetAccessGuard.requireAiForDatasets(c, List.of(row.datasetId()), ai));
    return row;
  }

  /** 없는 항목·숨김 항목 공통 404 — 바이트 단위로 같은 응답이어야 존재가 드러나지 않는다. */
  private static CodedApiException notFound(long id) {
    return new CodedApiException(HttpStatus.NOT_FOUND, NOT_FOUND_CODE, "검수 항목을 찾을 수 없습니다: " + id);
  }

  @SneakyThrows
  private JsonNode parse(String json) {
    return objectMapper.readTree(json == null ? "{}" : json);
  }

  /** mergedIntoName 은 엔티티 승인 직후에만 채운다(WD-1668) — 조회·다른 처리 경로는 null. */
  @SneakyThrows
  private ReviewItemResponse toResponse(
      ReviewItemRecord r,
      String mergedIntoName,
      String blockedReason,
      CurrentProperty currentProperty) {
    return new ReviewItemResponse(
        r.id(),
        r.itemType(),
        r.status(),
        r.datasetId(),
        r.datasetName(),
        r.signalType(),
        r.signalScore(),
        r.reason(),
        parse(r.payloadJson()),
        r.decidedBy(),
        r.decidedAt() == null ? null : r.decidedAt().toString(),
        r.createdAt() == null ? null : r.createdAt().toString(),
        mergedIntoName,
        blockedReason,
        currentProperty);
  }
}
