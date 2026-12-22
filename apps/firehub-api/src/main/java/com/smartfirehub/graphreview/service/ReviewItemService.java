package com.smartfirehub.graphreview.service;

import com.smartfirehub.document.repository.DocumentChunkRepository;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.graphreview.dto.EntityRelationRef;
import com.smartfirehub.graphreview.dto.EvidenceChunk;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.graphreview.dto.ReviewItemResponse;
import com.smartfirehub.graphreview.repository.ReviewItemRepository;
import com.smartfirehub.ontology.OntologyRules;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.OntologyElementRepository;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetAction;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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

  /** 거부로 정리하라는 안내 — 사유 뒤에 붙인다. */
  private static final String REJECT_HINT = ". 거부로 정리해 주세요.";

  private final ReviewItemRepository repo;
  private final GraphMutationClient mutationClient;
  private final DocumentChunkRepository chunkRepository;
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

  /** 없는 항목·볼 수 없는 출처 데이터셋의 항목 — 둘을 구분하지 않는 단일 404 코드. */
  public static final String NOT_FOUND_CODE = "REVIEW_ITEM_NOT_FOUND";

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
   * 오면 원문 근거(evidence)용으로 함께 기록한다(신규-only, first-writer-wins).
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
    repo.upsertPending(
        SYNONYM,
        dedupe,
        datasetId,
        "similarity",
        similarity,
        rationale,
        objectMapper.writeValueAsString(payload));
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
   * 에만 저장한다(null·공백이면 키 자체를 넣지 않아 구버전 payload 와 같은 모양을 유지). dedupe 키는 entityKey 기준 그대로라 이름이 달라도 같은
   * 항목이다.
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
      String entityName) {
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
    payload.put("propertyName", propertyName);
    payload.put("dataType", dataType);
    payload.put("rawText", rawText);
    // 앞뒤 공백(NBSP·NEL 포함, hasText 와 같은 판정)은 다듬어 저장한다 — 화면 괄호·접근 이름에 공백이 끼지 않게(WD-1643 리뷰 후속)
    if (TextRules.hasText(entityName)) payload.put("entityName", TextRules.strip(entityName));
    if (chunkId != null) payload.putArray("sourceChunkIds").add(chunkId);
    String dedupe = entityKey + "|" + propertyName;
    String reason = "'" + rawText + "' 값을 " + dataType + " 타입으로 정규화하지 못했습니다.";
    repo.upsertPending(
        PROPERTY,
        dedupe,
        datasetId,
        "normalization_failure",
        null,
        reason,
        objectMapper.writeValueAsString(payload));
  }

  /**
   * 저신뢰 엔티티 검수 등록 — dedupe_key는 as-extracted 정체성(entityType|정규화이름), signal_score=confidence.
   * entityTypeId 는 승인 때 타입의 지금 이름을 찾는 열쇠라 payload 에 저장한다(null 이면 안 씀 — 옛 항목과 같은 모양).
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
      Long entityTypeId) {
    requireSource(datasetId, sourceChunkIds);
    ObjectNode payload = objectMapper.createObjectNode();
    payload.put("entityType", entityType);
    if (entityTypeId != null) payload.put("entityTypeId", entityTypeId.longValue());
    payload.put("name", name);
    if (properties != null && !properties.isNull()) payload.set("properties", properties);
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
        relArr.add(ro);
      }
    }
    String dedupe = entityType + "|" + normalize(name);
    String reasonMsg = (reason != null && !reason.isBlank()) ? reason : "추출 신뢰도가 낮은 엔티티입니다.";
    repo.upsertPending(
        ENTITY,
        dedupe,
        datasetId,
        "low_confidence",
        confidence,
        reasonMsg,
        objectMapper.writeValueAsString(payload));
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
    repo.upsertPending(
        RELATION,
        dedupe,
        datasetId,
        "low_confidence",
        confidence,
        reasonMsg,
        objectMapper.writeValueAsString(payload));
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
        repo.findByStatus(effective, itemType, offset, size, datasetAccessGuard.visibility());
    // 검수 항목에는 데이터에서 뽑은 엔티티 이름·속성 값이 실린다 — 스마트 작업 실행 중이면 출처 데이터셋 등급을 리포트 등급에 넣는다(WD-198).
    datasetAccessGuard.noteReportReads(rows.stream().map(ReviewItemRecord::datasetId).toList());
    // 판정은 요청이 있고 pending 일 때만 — 승인·거부된 항목은 더 처리할 일이 없다.
    Map<Long, String> reasons =
        checkTargets && "pending".equals(effective) ? blockedReasons(rows) : Map.of();
    return rows.stream().map(r -> toResponse(r, null, reasons.get(r.id()))).toList();
  }

  /**
   * pending 앞 {@link #TARGET_CHECK_LIMIT}건의 「처리 불가」 사유를 구한다(항목 id → 사유, 사유 없는 항목은 빠진다).
   *
   * <p>지식 모델 정의 삭제(관계·엔티티 타입)는 DB 로 보고, 그래프 노드 존재는 ai-agent 에 {@link #TARGET_CHECK_BATCH}건씩 묻는다.
   * 묻기가 실패하면 그 묶음과 뒤 묶음의 판정만 뺀다 — 판정은 덤이라 목록 자체는 막지 않는다.
   */
  private Map<Long, String> blockedReasons(List<ReviewItemRecord> rows) {
    Map<Long, String> reasons = new HashMap<>();
    List<GraphMutationClient.TargetCheckRequest> requests = new ArrayList<>();
    // ref → 화면 이름 계산에 쓸 행과 파싱한 payload(결과를 되짚을 때 다시 파싱하지 않게)
    Map<String, Map.Entry<ReviewItemRecord, JsonNode>> byRef = new HashMap<>();
    Map<Long, Optional<Long>> ontologyByDataset = new HashMap<>();
    // 같은 온톨로지의 같은 관계·타입을 가리키는 항목이 많다 — 정의 존재 조회를 (종류, 온톨로지, id) 로 한 번만 한다.
    Map<String, Boolean> definitionExists = new HashMap<>();
    for (ReviewItemRecord row : rows.stream().limit(TARGET_CHECK_LIMIT).toList()) {
      if (row.datasetId() == null) continue;
      JsonNode p = parse(row.payloadJson());
      Optional<Long> ontologyId =
          ontologyByDataset.computeIfAbsent(
              row.datasetId(), datasetOntologyRepository::findOntologyIdByDataset);
      String deleted = deletedDefinitionReason(row, p, ontologyId, definitionExists);
      if (deleted != null) {
        reasons.put(row.id(), deleted);
        continue;
      }
      var req = targetCheckRequest(row, p);
      if (req != null) {
        requests.add(req);
        byRef.put(req.ref(), Map.entry(row, p));
      }
    }
    long startedAt = System.nanoTime();
    for (int from = 0; from < requests.size(); from += TARGET_CHECK_BATCH) {
      var batch = requests.subList(from, Math.min(from + TARGET_CHECK_BATCH, requests.size()));
      List<GraphMutationClient.TargetCheckResult> results;
      try {
        results = mutationClient.checkTargets(batch);
      } catch (RuntimeException e) {
        log.warn("[review-items] 처리 불가 판정 호출이 실패해 이 묶음과 뒤 묶음 판정을 건너뜁니다", e);
        break;
      }
      for (var res : results) {
        var entry = byRef.get(res.ref());
        if (entry == null) continue;
        String reason = missingReason(entry.getKey(), entry.getValue(), res);
        if (reason != null) reasons.put(entry.getKey().id(), reason);
      }
      if (System.nanoTime() - startedAt >= targetCheckBudgetNanos
          && from + TARGET_CHECK_BATCH < requests.size()) {
        log.warn("[review-items] 처리 불가 판정 시간 예산을 넘겨 뒤 묶음 판정을 건너뜁니다");
        break;
      }
    }
    return reasons;
  }

  /** 지식 모델에서 관계·엔티티 타입 정의가 삭제된 항목의 사유 — 해당 없으면 null. 그래프는 보지 않는다. */
  private String deletedDefinitionReason(
      ReviewItemRecord row, JsonNode p, Optional<Long> ontologyId, Map<String, Boolean> exists) {
    if (ontologyId.isEmpty()) return null;
    long oid = ontologyId.get();
    if (RELATION.equals(row.itemType()) && p.hasNonNull("relationId")) {
      long relationId = p.path("relationId").asLong(0L);
      boolean found =
          exists.computeIfAbsent(
              "R:" + oid + ":" + relationId,
              k -> elementRepository.findRelationName(oid, relationId) != null);
      if (!found) return "지식 모델에서 관계가 삭제되었습니다";
    }
    if (ENTITY.equals(row.itemType()) && p.hasNonNull("entityTypeId")) {
      long typeId = p.path("entityTypeId").asLong(0L);
      boolean found =
          exists.computeIfAbsent(
              "T:" + oid + ":" + typeId, k -> elementRepository.findTypeName(oid, typeId) != null);
      if (!found) return typeDeleted(p.path("entityType").asString(""));
    }
    return null;
  }

  private static String typeDeleted(String typeName) {
    return "지식 모델에서 「" + typeName + "」 타입이 삭제되었습니다";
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
        if (type.isBlank() || nameA.isBlank() || nameB.isBlank()) yield null;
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
        if (entityKey.isBlank()) yield null;
        yield new GraphMutationClient.TargetCheckRequest(ref, ds, List.of(entityKey), List.of());
      }
      case RELATION -> {
        String subjectKey = p.path("subjectKey").asString("");
        String objectKey = p.path("objectKey").asString("");
        if (subjectKey.isBlank() || objectKey.isBlank()) yield null;
        yield new GraphMutationClient.TargetCheckRequest(
            ref, ds, List.of(subjectKey, objectKey), List.of());
      }
      default -> null;
    };
  }

  /** ai-agent 판정 결과를 화면 이름 사유로 바꾼다 — 없는 것이 없으면 null. */
  private String missingReason(
      ReviewItemRecord row, JsonNode p, GraphMutationClient.TargetCheckResult res) {
    if (SYNONYM.equals(row.itemType())) {
      if (!res.missingTypes().isEmpty()) return typeDeleted(res.missingTypes().get(0));
      return nodesMissing(res.missingNames());
    }
    List<String> names = new ArrayList<>();
    if (PROPERTY.equals(row.itemType())) {
      if (res.missingKeys().isEmpty()) return null;
      // 속성 항목은 entityName 이 있으면 그것을, 없으면 키의 이름 부분을 보여 준다(웹 표시와 같은 규칙).
      names.add(displayName(p.path("entityName").asString(""), p.path("entityKey").asString("")));
    } else if (RELATION.equals(row.itemType())) {
      String subjectKey = p.path("subjectKey").asString("");
      String objectKey = p.path("objectKey").asString("");
      if (res.missingKeys().contains(subjectKey)) {
        names.add(displayName(p.path("subjectName").asString(""), subjectKey));
      }
      if (res.missingKeys().contains(objectKey)) {
        names.add(displayName(p.path("objectName").asString(""), objectKey));
      }
    }
    return nodesMissing(names);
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
    return "그래프에 「" + String.join("」·「", new LinkedHashSet<>(names)) + "」 노드가 없습니다";
  }

  /**
   * 승인 — item_type별 그래프 변경을 먼저 수행하고, 성공해야 status를 approved로 갱신한다(실패 시 롤백되어 pending 유지).
   *
   * <p>항목 행을 잠근 채(트랜잭션 끝까지) pending 확인 → 그래프 변경 → 상태 갱신을 한다(WD-428). 같은 항목의 승인·거부·정정이 동시에 들어오면 뒤
   * 요청은 잠금에서 기다렸다가 approved 를 보고 409 「이미 처리된 항목」을 받는다 — 거부한 사람이 성공 안내를 받고도 그래프가 병합되거나, 병합·정정이 두 번
   * 실행되던 문제를 막는다. 새 「처리 중」 상태를 두지 않은 이유: 그래프 변경 중 서버가 죽으면 그 상태로 갇힌다. 잠금은 트랜잭션과 함께 풀린다.
   */
  public ReviewItemResponse approve(long id, String correctedValue, long userId) {
    try {
      // 트랜잭션은 doApprove 구간만 — 예외가 나면 롤백되고 행 잠금도 풀린 뒤 아래 재확인을 한다.
      return transactionTemplate.execute(status -> doApprove(id, correctedValue, userId));
    } catch (GraphMutationClient.GraphTargetMissingException e) {
      // ai-agent 문구에는 내부 key 가 들어 있어 로그에만 남기고, 화면 이름 사유로 바꿔 안내한다(WD-1695).
      log.info("[review-items] 승인 대상 노드 없음(항목 {}): {}", id, e.getMessage());
      throw new IllegalStateException(recheckReason(id) + REJECT_HINT);
    }
  }

  /** 대상 없음 409 뒤에 그 항목 하나를 목록 판정과 같은 규칙으로 다시 확인한다. 확인이 실패하거나 사유가 없으면 일반 문구. */
  private String recheckReason(long id) {
    try {
      ReviewItemRecord row = repo.findById(id).orElseThrow();
      String reason = blockedReasons(List.of(row)).get(id);
      if (reason != null) return reason;
    } catch (RuntimeException e) {
      log.warn("[review-items] 승인 실패 뒤 대상 재확인에 실패했다(항목 {})", id, e);
    }
    return "그래프에 처리할 대상 노드가 없습니다";
  }

  private ReviewItemResponse doApprove(long id, String correctedValue, long userId) {
    repo.lockForDecision(id);
    ReviewItemRecord row = getPendingOrThrow(id);
    JsonNode p = parse(row.payloadJson());
    // 네 타입 모두 datasetId가 필수다(사유는 requireDatasetId 문서 참고).
    requireDatasetId(row);
    // 엔티티 승인에서 기존 노드로 합쳐졌을 때 그 노드 이름(WD-1668) — 다른 경로와 새로 적재된 경우는 null.
    String mergedIntoName = null;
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
        // 등록 검증 도입 전에 저장된 항목은 dataType 이 대문자(TEXT 등)일 수 있다. 거부하게 하면 rejected 결정이 그 속성의
        // 다음 정규화 실패를 묻으므로, 소문자로 바꿔 허용값이면 그대로 반영한다. (WD-1667 리뷰 후속)
        // 바꿔도 허용값이 아니면 그래프 쓰기가 실패하므로 쓰기·상태 갱신 전에 409 로 원인을 알리고 pending 으로 둔다.
        // 정정값 검사 뒤에 둬 정정값 누락(400)이 먼저 보이게 한다. (WD-1667)
        String rawDataType = p.path("dataType").asString("");
        String storedDataType = rawDataType.toLowerCase(Locale.ROOT);
        if (!OntologyRules.isValidDataType(storedDataType)) {
          throw new IllegalStateException(
              "이 검수 항목의 데이터 타입(dataType="
                  + rawDataType
                  + ")이 text|number|date 가 아니어서 그래프에 반영할 수 없습니다. 거부로 처리해 주세요.");
        }
        mutationClient.setProperty(
            p.path("entityKey").asString(""),
            p.path("propertyName").asString(""),
            storedDataType,
            correctedValue,
            row.datasetId());
      }
      case ENTITY -> {
        // as-extracted 타입/이름 그대로 적재(정정 없음). 보류 관계는 add-entity가 끝점 존재 시에만 MERGE.
        JsonNode props = p.path("properties");
        List<Long> chunkIds = new ArrayList<>();
        p.path("sourceChunkIds").forEach(n -> chunkIds.add(n.asLong(0L)));
        List<GraphMutationClient.RelationRef> rels = new ArrayList<>();
        p.path("relations")
            .forEach(
                r ->
                    rels.add(
                        new GraphMutationClient.RelationRef(
                            r.path("relType").asString(""),
                            r.path("direction").asString(""),
                            r.path("otherKey").asString(""))));
        // 등록 뒤 타입 이름이 바뀌었을 수 있어 타입 id 로 지금 이름을 찾는다. id 나 온톨로지 연결이 없으면 옛 동작(등록 때 이름).
        // 타입이 삭제됐으면 적재할 곳이 없으므로 409 로 알리고 pending 으로 둔다(거부는 가능).
        String entityTypeName = p.path("entityType").asString("");
        if (p.hasNonNull("entityTypeId")) {
          long typeId = p.path("entityTypeId").asLong(0L);
          var ontologyId = datasetOntologyRepository.findOntologyIdByDataset(row.datasetId());
          if (ontologyId.isPresent()) {
            String current = elementRepository.findTypeName(ontologyId.get(), typeId);
            if (current == null) {
              throw new IllegalStateException(
                  typeDeleted(p.path("entityType").asString("")) + REJECT_HINT);
            }
            entityTypeName = current;
          }
        }
        mergedIntoName =
            mutationClient.addEntity(
                entityTypeName,
                p.path("name").asString(""),
                props.isMissingNode() ? null : props,
                chunkIds,
                rels,
                row.datasetId());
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
    return toResponse(repo.findById(id).orElseThrow(), mergedIntoName, null);
  }

  /**
   * 거부 — 그래프 변경 없이 status만 rejected로 갱신(속성은 값 없음 유지, 동의어는 별개 유지). 승인과 같은 행 잠금으로, 진행 중인 승인이 있으면 끝날
   * 때까지 기다린 뒤 판정한다(WD-428).
   */
  @Transactional
  public ReviewItemResponse reject(long id, long userId) {
    repo.lockForDecision(id);
    getPendingOrThrow(id);
    repo.updateStatus(id, "rejected", userId);
    return toResponse(repo.findById(id).orElseThrow());
  }

  /** 판단 근거 — dataset_id로 청크 전체를 읽어 payload.sourceChunkIds에 해당하는 원문만 반환. */
  // RLS 가 걸린 document_chunk 를 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional(readOnly = true)
  public List<EvidenceChunk> evidence(long id) {
    ReviewItemRecord row = findVisibleOrThrow(id);
    if (row.datasetId() == null) return List.of();
    JsonNode ids = parse(row.payloadJson()).path("sourceChunkIds");
    if (!ids.isArray() || ids.isEmpty()) return List.of();
    Set<Long> want = new java.util.HashSet<>();
    ids.forEach(n -> want.add(n.asLong(0L)));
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

  private ReviewItemResponse toResponse(ReviewItemRecord r) {
    return toResponse(r, null, null);
  }

  /** mergedIntoName 은 엔티티 승인 직후에만 채운다(WD-1668) — 조회·다른 처리 경로는 null. */
  @SneakyThrows
  private ReviewItemResponse toResponse(
      ReviewItemRecord r, String mergedIntoName, String blockedReason) {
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
        blockedReason);
  }
}
