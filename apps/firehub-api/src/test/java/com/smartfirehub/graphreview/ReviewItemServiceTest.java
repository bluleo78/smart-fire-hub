package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.service.DatasetDataWriteLock;
import com.smartfirehub.document.repository.DocumentChunkRepository;
import com.smartfirehub.document.repository.DocumentFileRepository;
import com.smartfirehub.graphreview.dto.CurrentProperty;
import com.smartfirehub.graphreview.dto.EntityRelationRef;
import com.smartfirehub.graphreview.dto.ReviewItemCursor;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.graphreview.exception.ReviewPropertyChangedException;
import com.smartfirehub.graphreview.repository.ReviewItemRepository;
import com.smartfirehub.graphreview.service.GraphMutationClient;
import com.smartfirehub.graphreview.service.ReviewItemService;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.Decision;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class ReviewItemServiceTest {

  private ReviewItemRepository repo;
  private GraphMutationClient mutationClient;
  private DocumentChunkRepository chunkRepository;
  private DocumentFileRepository documentFileRepository;
  private DatasetDataWriteLock datasetWriteLock;
  private ReviewItemService service;
  private com.smartfirehub.ontology.repository.DatasetOntologyRepository datasetOntologyRepository;
  private com.smartfirehub.ontology.repository.OntologyElementRepository elementRepository;

  @BeforeEach
  void setUp() {
    repo = Mockito.mock(ReviewItemRepository.class);
    // 겹친 결정이 없는 보통 때 — 잠금을 못 잡는 시험만 따로 바꾼다.
    when(repo.tryLockForDecision(anyLong())).thenReturn(true);
    mutationClient = Mockito.mock(GraphMutationClient.class);
    chunkRepository = Mockito.mock(DocumentChunkRepository.class);
    documentFileRepository = Mockito.mock(DocumentFileRepository.class);
    datasetOntologyRepository =
        Mockito.mock(com.smartfirehub.ontology.repository.DatasetOntologyRepository.class);
    elementRepository =
        Mockito.mock(com.smartfirehub.ontology.repository.OntologyElementRepository.class);
    // 보안 등급 판정은 ReviewItemVisibilityTest(통합)가 맡는다 — 이 단위 테스트에서는 모든 데이터셋을 볼 수 있다고 둔다.
    DatasetAccessGuard guard = Mockito.mock(DatasetAccessGuard.class);
    Mockito.when(guard.check(any(), anyLong(), any(), any())).thenReturn(Decision.allow(null));
    // 근거 청크 소속 검증(F3)도 통합 테스트(ReviewItemVisibilityTest)가 맡는다 — 여기서는 보낸 청크가 모두 그 데이터셋 것이라고 둔다.
    Mockito.when(chunkRepository.countChunksInDataset(anyLong(), any()))
        .thenAnswer(inv -> (long) ((java.util.Collection<?>) inv.getArgument(1)).size());
    // 승인·목록 판정의 「근거가 모두 사라짐」 확인(WD-1764)도 기본은 넘긴 청크가 모두 남아 있다고 둔다.
    Mockito.when(chunkRepository.findExistingChunkIds(anyLong(), any()))
        .thenAnswer(
            inv -> new java.util.HashSet<Long>((java.util.Collection<Long>) inv.getArgument(1)));
    // 등록·정리는 데이터셋 행을 잠근다(WD-1819) — 목은 언제나 잠금에 성공한다(없는 데이터셋만 따로 예외를 준다).
    datasetWriteLock = Mockito.mock(DatasetDataWriteLock.class);
    service =
        new ReviewItemService(
            repo,
            mutationClient,
            chunkRepository,
            documentFileRepository,
            JsonMapper.builderWithJackson2Defaults().build(),
            guard,
            Mockito.mock(ClearanceResolver.class),
            Mockito.mock(AiCallContext.class),
            datasetOntologyRepository,
            elementRepository,
            // 단위 테스트에는 실제 트랜잭션이 없다 — 트랜잭션 관리자를 목으로 두어 execute 가 콜백만 실행하게 한다.
            new org.springframework.transaction.support.TransactionTemplate(
                Mockito.mock(org.springframework.transaction.PlatformTransactionManager.class)),
            datasetWriteLock,
            // 게이트는 ReviewApprovalGateTest 가 맡는다 — 여기서는 끈다.
            new com.smartfirehub.graphreview.service.ReviewApprovalGate(0, 0, 0));
  }

  @Test
  void recordPendingSynonym_ordersNamesByNormalizedComparison() {
    // "분전반의 누전" > "전기적 요인" (정규화 사전순) → nameA/nameB가 정렬되어 payload/dedupe에 반영.
    service.recordPendingSynonym("Cause", "분전반의 누전", "전기적 요인", 0.7, "동의어", 99L, null);
    verify(repo)
        .upsertPending(
            eq("synonym_merge"),
            any(),
            eq(99L),
            eq("similarity"),
            eq(0.7),
            eq("동의어"),
            argThatContainsBoth());
  }

  @Test
  @DisplayName("동의어 등록 시 datasetId와 sourceChunkIds가 저장되고 evidence가 원문 스니펫을 반환한다")
  void recordPendingSynonym_persistsEvidence() {
    long datasetId = 99L;
    long chunkId = 10L;

    // 실제 서비스가 기록한 payload를 캡처 — 손으로 만든 payload가 아니라 recordPendingSynonym이
    // 진짜로 sourceChunkIds를 직렬화했는지, datasetId를 그대로 전달했는지를 검증한다.
    service.recordPendingSynonym(
        "Cause", "전기적 요인", "분전반의 누전", 0.7, "동의어", datasetId, List.of(chunkId));

    ArgumentCaptor<String> payloadCaptor = ArgumentCaptor.forClass(String.class);
    verify(repo)
        .upsertPending(
            eq("synonym_merge"),
            any(),
            eq(datasetId),
            eq("similarity"),
            eq(0.7),
            eq("동의어"),
            payloadCaptor.capture());

    ReviewItemRecord persisted =
        new ReviewItemRecord(
            1L,
            "synonym_merge",
            "pending",
            datasetId,
            "similarity",
            0.7,
            "동의어",
            payloadCaptor.getValue(),
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(1L)).thenReturn(Optional.of(persisted));
    when(chunkRepository.findChunkContentsByDataset(datasetId))
        .thenReturn(List.of(new DocumentChunkRepository.ChunkContent(chunkId, "원문 청크 내용")));

    var evidence = service.evidence(1L);
    assertThat(evidence).isNotEmpty();
    assertThat(evidence.get(0).chunkId()).isEqualTo(chunkId);
  }

  @Test
  @DisplayName("datasetId 없이 등록하면 400(저장 안 됨), 기존 레거시 행(dataset_id null)의 evidence는 빈 배열")
  void recordPendingSynonym_noEvidenceWhenNull() {
    // 리뷰 M-1: datasetId 는 필수다 — 없으면 IllegalArgumentException(400)이고 아무것도 저장하지 않는다.
    assertThatThrownBy(
            () -> service.recordPendingSynonym("Cause", "누전", "합선", 0.7, "동의어", null, null))
        .isInstanceOf(IllegalArgumentException.class);
    verify(repo, never()).upsertPending(any(), any(), any(), any(), any(), any(), any());

    ReviewItemRecord persisted =
        new ReviewItemRecord(
            2L,
            "synonym_merge",
            "pending",
            null,
            "similarity",
            0.7,
            "동의어",
            "{}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(2L)).thenReturn(Optional.of(persisted));

    assertThat(service.evidence(2L)).isEmpty();
  }

  @Test
  void approve_synonym_callsMergeThenUpdatesStatus() {
    ReviewItemRecord pending =
        record(
            "synonym_merge",
            99L,
            "{\"entityType\":\"Cause\",\"nameA\":\"전기적 요인\",\"nameB\":\"분전반의 누전\"}");
    ReviewItemRecord approved = withStatus(pending, "approved");
    when(repo.findById(1L)).thenReturn(Optional.of(pending), Optional.of(approved));

    var res = service.approve(1L, null, null, 1L);

    verify(mutationClient).mergeEntities("Cause", "전기적 요인", "분전반의 누전", 99L);
    verify(repo).updateStatus(1L, "approved", 1L);
    assertThat(res.status()).isEqualTo("approved");
  }

  @Test
  @DisplayName("승인·거부는 상태를 읽기 전에 항목 행을 잠근다 — 동시 결정이 서로를 덮어쓰지 않게(WD-428)")
  void approveAndReject_lockRowBeforeReadingStatus() {
    ReviewItemRecord pending =
        record("synonym_merge", 99L, "{\"entityType\":\"Cause\",\"nameA\":\"a\",\"nameB\":\"b\"}");
    when(repo.findById(1L))
        .thenReturn(Optional.of(pending), Optional.of(withStatus(pending, "approved")));
    service.approve(1L, null, null, 1L);
    var approveOrder = Mockito.inOrder(repo, mutationClient);
    approveOrder.verify(repo).tryLockForDecision(1L);
    approveOrder.verify(repo).findById(1L);
    approveOrder.verify(mutationClient).mergeEntities("Cause", "a", "b", 99L);
    approveOrder.verify(repo).updateStatus(1L, "approved", 1L);

    when(repo.findById(2L))
        .thenReturn(Optional.of(pending), Optional.of(withStatus(pending, "rejected")));
    service.reject(2L, 1L);
    var rejectOrder = Mockito.inOrder(repo);
    rejectOrder.verify(repo).tryLockForDecision(2L);
    rejectOrder.verify(repo).findById(2L);
    rejectOrder.verify(repo).updateStatus(2L, "rejected", 1L);
  }

  @Test
  @DisplayName("다른 결정이 진행 중이면 승인·거부는 바로 409 이고, 없는 항목은 그대로 404 다 (WD-1888)")
  void approveAndReject_whileAnotherDecisionHoldsRow_refuse() {
    when(repo.tryLockForDecision(anyLong())).thenReturn(false);
    ReviewItemRecord pending =
        record("synonym_merge", 99L, "{\"entityType\":\"Cause\",\"nameA\":\"a\",\"nameB\":\"b\"}");
    when(repo.findById(1L)).thenReturn(Optional.of(pending));
    when(repo.findById(2L)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageStartingWith("처리 중인 항목입니다");
    assertThatThrownBy(() -> service.reject(1L, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageStartingWith("처리 중인 항목입니다");
    // 잠그지 못한 까닭이 「없음」이면 처리 중이라고 답하지 않는다 — 숨긴 항목도 같은 404 다.
    assertThatThrownBy(() -> service.reject(2L, 1L)).isNotInstanceOf(IllegalStateException.class);
    verify(repo, never()).updateStatus(anyLong(), any(), anyLong());
    verify(mutationClient, never()).mergeEntities(any(), any(), any(), any());
  }

  @Test
  @DisplayName("datasetId가 없는 동의어 승인은 ai-agent를 호출하지 않고 거부한다(#678 — 레거시 항목 보호)")
  void approve_synonym_withoutDatasetId_throwsBeforeCallingMutationClient() {
    ReviewItemRecord pending =
        record(
            "synonym_merge",
            "{\"entityType\":\"Cause\",\"nameA\":\"전기적 요인\",\"nameB\":\"분전반의 누전\"}");
    when(repo.findById(8L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(8L, null, null, 1L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("데이터셋 정보가 없어");
    verify(mutationClient, never()).mergeEntities(any(), any(), any(), any());
    verify(repo, never()).updateStatus(eq(8L), anyString(), anyLong());
  }

  @Test
  void approve_property_requiresCorrectedValue_thenSetsProperty() {
    // datasetId는 PROPERTY도 필수다 — ai-agent가 이 값으로 해소한 온톨로지로 write를 스코프한다.
    ReviewItemRecord pending =
        record(
            "property_normalization",
            900L,
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"dataType\":\"number\"}");
    // 항상 pending 반환 — 두 번 호출(throw 경로 + success 경로)에서 모두 pending 상태여야 한다.
    // (호출 순서별 다른 값을 주면 두 번째 approve가 status≠pending으로 오작동)
    when(repo.findById(2L)).thenReturn(Optional.of(pending));

    // correctedValue 없으면 거부(400성 예외).
    assertThatThrownBy(() -> service.approve(2L, null, null, 1L))
        .isInstanceOf(IllegalArgumentException.class);
    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());

    service.approve(2L, "30000000", null, 1L);
    verify(mutationClient).setProperty("3:화재", "피해액", "number", "30000000", 900L);
    verify(repo).updateStatus(2L, "approved", 1L);
  }

  /**
   * PROPERTY가 datasetId 예외였던 구멍의 회귀 가드. 예전에는 datasetId 없이도 승인이 진행돼 ai-agent가 entityKey만으로 노드를 덮어썼다
   * — 그 키가 남의 온톨로지 것이어도 막을 수단이 없었다. 이제는 스코프를 해소할 수 없으므로 그래프를 건드리기 전에 막고, status도 그대로 둔다.
   */
  @Test
  void approve_property_withoutDatasetId_isRejectedBeforeMutation() {
    ReviewItemRecord pending =
        record(
            "property_normalization",
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"dataType\":\"number\"}");
    when(repo.findById(21L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(21L, "30000000", null, 1L))
        .isInstanceOf(IllegalArgumentException.class);

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), anyString(), anyLong());
  }

  /**
   * 등록 검증 도입 전에 저장된 대문자 dataType(TEXT 등)은 소문자로 바꿔 허용값이면 그대로 반영한다. 거부하게 하면 rejected 결정이 그 속성의 다음 정규화
   * 실패를 묻기 때문이다(WD-1667 리뷰 후속).
   */
  @Test
  void approve_property_uppercaseStoredDataType_isLowercasedAndApplied() {
    ReviewItemRecord pending =
        record(
            "property_normalization",
            900L,
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"dataType\":\"TEXT\"}");
    when(repo.findById(31L)).thenReturn(Optional.of(pending));

    service.approve(31L, "보정값", null, 1L);

    verify(mutationClient).setProperty("3:화재", "피해액", "text", "보정값", 900L);
    verify(repo).updateStatus(31L, "approved", 1L);
  }

  /**
   * 소문자로 바꿔도 허용 밖인 dataType 은 승인이 그래프 쓰기 단계(ai-agent 400)에서 원인 모를 오류로 끝난다. 쓰기 전에 원인을 알리는 409 로 막고,
   * 항목은 pending 으로 남긴다(WD-1667).
   */
  @Test
  void approve_property_invalidStoredDataType_isConflictAndKeepsPending() {
    ReviewItemRecord pending =
        record(
            "property_normalization",
            900L,
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"dataType\":\"Integer\"}");
    when(repo.findById(34L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(34L, "보정값", null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("dataType=Integer");

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), anyString(), anyLong());
  }

  @Test
  void approve_property_missingStoredDataType_isConflict() {
    ReviewItemRecord pending =
        record("property_normalization", 900L, "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\"}");
    when(repo.findById(32L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(32L, "보정값", null, 1L))
        .isInstanceOf(IllegalStateException.class);

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), anyString(), anyLong());
  }

  /** 정정값 검사가 dataType 검사보다 먼저다 — 정정값이 없으면 dataType 이 잘못돼도 400(정정값 필요)이 우선한다(WD-1667). */
  @Test
  void approve_property_noCorrectedValue_withInvalidDataType_isBadRequest() {
    ReviewItemRecord pending =
        record(
            "property_normalization",
            900L,
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"dataType\":\"TEXT\"}");
    when(repo.findById(33L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(33L, null, null, 1L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("정정값");

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
  }

  @Test
  void reject_updatesStatusWithoutGraphMutation() {
    ReviewItemRecord pending = record("property_normalization", "{\"entityKey\":\"3:화재\"}");
    when(repo.findById(3L))
        .thenReturn(Optional.of(pending), Optional.of(withStatus(pending, "rejected")));

    service.reject(3L, 1L);

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(mutationClient, never()).mergeEntities(any(), any(), any(), any());
    verify(repo).updateStatus(3L, "rejected", 1L);
  }

  @Test
  void approve_alreadyDecided_throws() {
    when(repo.findById(4L))
        .thenReturn(Optional.of(withStatus(record("synonym_merge", "{}"), "approved")));
    assertThatThrownBy(() -> service.approve(4L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  @DisplayName("엔티티 등록 시 datasetId/sourceChunkIds가 저장되고 evidence가 원문 스니펫을 반환한다")
  void recordPendingEntity_persistsEvidence() {
    long datasetId = 99L, chunkId = 10L;
    service.recordPendingEntity(
        datasetId,
        "Cause",
        "노후배선",
        null,
        List.of(chunkId),
        0.3,
        "추론",
        List.of(new EntityRelationRef("CAUSED_BY", "out", "3:과부하", null)),
        null,
        null);

    ArgumentCaptor<String> payloadCaptor = ArgumentCaptor.forClass(String.class);
    verify(repo)
        .upsertPending(
            eq("entity_extraction"),
            any(),
            eq(datasetId),
            eq("low_confidence"),
            eq(0.3),
            any(),
            payloadCaptor.capture());
    assertThat(payloadCaptor.getValue()).contains("노후배선").contains("relations").contains("3:과부하");

    ReviewItemRecord persisted =
        new ReviewItemRecord(
            1L,
            "entity_extraction",
            "pending",
            datasetId,
            "low_confidence",
            0.3,
            "추론",
            payloadCaptor.getValue(),
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(1L)).thenReturn(Optional.of(persisted));
    when(chunkRepository.findChunkContentsByDataset(datasetId))
        .thenReturn(List.of(new DocumentChunkRepository.ChunkContent(chunkId, "원문 청크 내용")));
    var evidence = service.evidence(1L);
    assertThat(evidence).isNotEmpty();
    assertThat(evidence.get(0).chunkId()).isEqualTo(chunkId);
  }

  @Test
  @DisplayName("엔티티 승인 시 addEntity를 호출하고(정정 없음) status를 approved로 갱신한다")
  void approve_entity_callsAddEntity() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            3L,
            "entity_extraction",
            "pending",
            99L,
            "low_confidence",
            0.3,
            "추론",
            "{\"entityType\":\"Cause\",\"name\":\"노후배선\",\"sourceChunkIds\":[10],"
                + "\"relations\":[{\"relType\":\"CAUSED_BY\",\"direction\":\"out\",\"otherKey\":\"3:과부하\"}]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(3L)).thenReturn(Optional.of(pending));

    service.approve(3L, null, null, 1L); // correctedValue 불필요.

    ArgumentCaptor<List<GraphMutationClient.RelationRef>> relCaptor =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient)
        .addEntity(
            eq("Cause"), eq("노후배선"), any(), eq(List.of(10L)), relCaptor.capture(), eq(99L), any());
    assertThat(relCaptor.getValue()).hasSize(1);
    assertThat(relCaptor.getValue().get(0).otherKey()).isEqualTo("3:과부하");
    verify(repo).updateStatus(3L, "approved", 1L);
  }

  /** 타입 id 가 든 보류 엔티티 항목 — 등록 때 이름은 "옛이름" 이었다. */
  private ReviewItemRecord pendingEntityWithTypeId(String typeIdJson) {
    return new ReviewItemRecord(
        3L,
        "entity_extraction",
        "pending",
        99L,
        "low_confidence",
        0.3,
        "추론",
        "{\"entityType\":\"옛이름\",\"name\":\"노후배선\","
            + typeIdJson
            + "\"sourceChunkIds\":[10],\"relations\":[]}",
        null,
        null,
        LocalDateTime.now(),
        null);
  }

  @Test
  void 승인_타입이름이바뀌면_새이름으로적재한다() {
    when(repo.findById(3L)).thenReturn(Optional.of(pendingEntityWithTypeId("\"entityTypeId\":7,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 7L)).thenReturn("새이름");

    service.approve(3L, null, null, 1L);

    verify(mutationClient)
        .addEntity(eq("새이름"), eq("노후배선"), any(), eq(List.of(10L)), any(), eq(99L), any());
    verify(repo).updateStatus(3L, "approved", 1L);
  }

  @Test
  void 승인_타입이삭제되면_409_안내문구_pending유지() {
    when(repo.findById(3L)).thenReturn(Optional.of(pendingEntityWithTypeId("\"entityTypeId\":7,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 7L)).thenReturn(null);

    assertThatThrownBy(() -> service.approve(3L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("지식 모델에서 「옛이름」 타입이 삭제되었습니다. 거부로 정리해 주세요.");
    verify(mutationClient, never()).addEntity(any(), any(), any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), eq("approved"), anyLong());
  }

  @Test
  void 승인_entityTypeId없는옛항목은_이름그대로() {
    when(repo.findById(3L)).thenReturn(Optional.of(pendingEntityWithTypeId("")));

    service.approve(3L, null, null, 1L);

    verify(mutationClient)
        .addEntity(eq("옛이름"), eq("노후배선"), any(), eq(List.of(10L)), any(), eq(99L), any());
    verify(elementRepository, never()).findTypeName(anyLong(), anyLong());
  }

  @Test
  void 승인_온톨로지연결없으면_이름그대로() {
    when(repo.findById(3L)).thenReturn(Optional.of(pendingEntityWithTypeId("\"entityTypeId\":7,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    service.approve(3L, null, null, 1L);

    verify(mutationClient)
        .addEntity(eq("옛이름"), eq("노후배선"), any(), eq(List.of(10L)), any(), eq(99L), any());
  }

  @Test
  void 삭제된타입항목도_거부할수있다() {
    when(repo.findById(3L))
        .thenReturn(
            Optional.of(pendingEntityWithTypeId("\"entityTypeId\":7,")),
            Optional.of(withStatus(pendingEntityWithTypeId("\"entityTypeId\":7,"), "rejected")));

    service.reject(3L, 1L);

    verify(repo).updateStatus(3L, "rejected", 1L);
    verify(elementRepository, never()).findTypeName(anyLong(), anyLong());
  }

  @Test
  void recordPendingEntity_payload에_entityTypeId저장() {
    service.recordPendingEntity(
        99L, "Cause", "노후배선", null, List.of(10L), 0.3, "추론", List.of(), 7L, null);
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), eq(99L), any(), any(), any(), payload.capture());
    assertThat(payload.getValue()).contains("\"entityTypeId\":7");
  }

  /** 엔티티 승인 응답에 add-entity 가 알려 준 합쳐진 기존 노드 이름을 싣는다(WD-1668) — 합쳐지지 않았으면 null. */
  @Test
  @DisplayName("엔티티 승인 응답은 addEntity 가 돌려준 mergedIntoName 을 싣는다(WD-1668)")
  void approve_entity_carriesMergedIntoName() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            3L,
            "entity_extraction",
            "pending",
            99L,
            "low_confidence",
            0.3,
            "추론",
            "{\"entityType\":\"Cause\",\"name\":\"노후배선\",\"sourceChunkIds\":[10],\"relations\":[]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(3L)).thenReturn(Optional.of(pending));
    when(mutationClient.addEntity(any(), any(), any(), any(), any(), any(), any()))
        .thenReturn("동시적재A");

    assertThat(service.approve(3L, null, null, 1L).mergedIntoName()).isEqualTo("동시적재A");

    when(mutationClient.addEntity(any(), any(), any(), any(), any(), any(), any()))
        .thenReturn(null);
    assertThat(service.approve(3L, null, null, 1L).mergedIntoName()).isNull();
  }

  @Test
  @DisplayName("datasetId가 없는 엔티티 승인은 ai-agent를 호출하지 않고 거부한다(#678 — 레거시 항목 보호)")
  void approve_entity_withoutDatasetId_throwsBeforeCallingMutationClient() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            9L,
            "entity_extraction",
            "pending",
            null,
            "low_confidence",
            0.3,
            "추론",
            "{\"entityType\":\"Cause\",\"name\":\"노후배선\",\"sourceChunkIds\":[10],\"relations\":[]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(9L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(9L, null, null, 1L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("데이터셋 정보가 없어");
    verify(mutationClient, never()).addEntity(any(), any(), any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(eq(9L), anyString(), anyLong());
  }

  @Test
  @DisplayName("엔티티 lookup은 저장된 결정 상태를 반환한다")
  void lookupEntity_returnsStatus() {
    when(repo.findDecisionStatus(eq("entity_extraction"), eq("Cause|노후배선"), any()))
        .thenReturn(Optional.of("approved"));
    assertThat(service.lookupEntity("Cause", "노후배선")).isEqualTo("approved");
    when(repo.findDecisionStatus(eq("entity_extraction"), eq("Cause|미결"), any()))
        .thenReturn(Optional.empty());
    assertThat(service.lookupEntity("Cause", "미결")).isEqualTo("none");
  }

  @Test
  @DisplayName("관계 등록 시 datasetId/sourceChunkIds가 저장되고 evidence가 원문 스니펫을 반환한다")
  void recordPendingRelation_persistsEvidence() {
    long datasetId = 99L, chunkId = 7L;
    service.recordPendingRelation(
        datasetId, "12:누전", "CAUSED_BY", "34:과부하", "누전", "과부하", List.of(chunkId), 0.3, "추론", null);

    ArgumentCaptor<String> payloadCaptor = ArgumentCaptor.forClass(String.class);
    verify(repo)
        .upsertPending(
            eq("relation_extraction"),
            eq("12:누전|CAUSED_BY|34:과부하"),
            eq(datasetId),
            eq("low_confidence"),
            eq(0.3),
            any(),
            payloadCaptor.capture());
    assertThat(payloadCaptor.getValue()).contains("누전").contains("과부하").contains("CAUSED_BY");

    ReviewItemRecord persisted =
        new ReviewItemRecord(
            1L,
            "relation_extraction",
            "pending",
            datasetId,
            "low_confidence",
            0.3,
            "추론",
            payloadCaptor.getValue(),
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(1L)).thenReturn(Optional.of(persisted));
    when(chunkRepository.findChunkContentsByDataset(datasetId))
        .thenReturn(List.of(new DocumentChunkRepository.ChunkContent(chunkId, "원문 청크 내용")));
    var evidence = service.evidence(1L);
    assertThat(evidence).isNotEmpty();
    assertThat(evidence.get(0).chunkId()).isEqualTo(chunkId);
  }

  /** 관계 id 가 든 보류 관계 항목 — 등록 때 이름은 "옛관계" 였다. */
  private ReviewItemRecord pendingRelationWithId(String idJson) {
    return new ReviewItemRecord(
        4L,
        "relation_extraction",
        "pending",
        99L,
        "low_confidence",
        0.3,
        "추론",
        "{\"subjectKey\":\"12:누전\",\"relType\":\"옛관계\",\"objectKey\":\"34:과부하\","
            + idJson
            + "\"sourceChunkIds\":[7]}",
        null,
        null,
        LocalDateTime.now(),
        null);
  }

  @Test
  void recordPendingRelation_relationId를주면_payload에저장() {
    service.recordPendingRelation(
        99L, "12:누전", "CAUSED_BY", "34:과부하", "누전", "과부하", List.of(7L), 0.3, "추론", 8L);
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), eq(99L), any(), any(), any(), payload.capture());
    assertThat(payload.getValue()).contains("\"relationId\":8");
  }

  @Test
  void recordPendingRelation_relationId없으면_payload에키없음() {
    service.recordPendingRelation(
        99L, "12:누전", "CAUSED_BY", "34:과부하", "누전", "과부하", List.of(7L), 0.3, "추론", null);
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), eq(99L), any(), any(), any(), payload.capture());
    assertThat(payload.getValue()).doesNotContain("relationId");
  }

  @Test
  void 승인_관계이름이바뀌면_새이름으로적재한다() {
    when(repo.findById(4L)).thenReturn(Optional.of(pendingRelationWithId("\"relationId\":8,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn("새관계");

    service.approve(4L, null, null, 1L);

    verify(mutationClient).addRelation("12:누전", "새관계", "34:과부하", List.of(7L), 99L);
    verify(repo).updateStatus(4L, "approved", 1L);
  }

  @Test
  void 승인_관계가삭제되면_409_pending유지_addRelation미호출() {
    when(repo.findById(4L)).thenReturn(Optional.of(pendingRelationWithId("\"relationId\":8,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn(null);

    assertThatThrownBy(() -> service.approve(4L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("지식 모델에서 관계가 삭제되었습니다. 거부로 정리해 주세요.");
    verify(mutationClient, never()).addRelation(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), eq("approved"), anyLong());
  }

  @Test
  void 삭제된관계항목도_거부할수있다() {
    when(repo.findById(4L))
        .thenReturn(
            Optional.of(pendingRelationWithId("\"relationId\":8,")),
            Optional.of(withStatus(pendingRelationWithId("\"relationId\":8,"), "rejected")));

    service.reject(4L, 1L);

    verify(repo).updateStatus(4L, "rejected", 1L);
    verify(elementRepository, never()).findRelationName(anyLong(), anyLong());
  }

  @Test
  void 승인_relationId없는옛항목은_이름그대로() {
    when(repo.findById(4L)).thenReturn(Optional.of(pendingRelationWithId("")));

    service.approve(4L, null, null, 1L);

    verify(mutationClient).addRelation("12:누전", "옛관계", "34:과부하", List.of(7L), 99L);
    verify(elementRepository, never()).findRelationName(anyLong(), anyLong());
  }

  @Test
  void 승인_관계_온톨로지연결없으면_이름그대로() {
    when(repo.findById(4L)).thenReturn(Optional.of(pendingRelationWithId("\"relationId\":8,")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    service.approve(4L, null, null, 1L);

    verify(mutationClient).addRelation("12:누전", "옛관계", "34:과부하", List.of(7L), 99L);
  }

  @Test
  @DisplayName("관계 승인 시 addRelation을 호출하고 status를 approved로 갱신한다")
  void approve_relation_callsAddRelation() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            4L,
            "relation_extraction",
            "pending",
            99L,
            "low_confidence",
            0.3,
            "추론",
            "{\"subjectKey\":\"12:누전\",\"relType\":\"CAUSED_BY\",\"objectKey\":\"34:과부하\",\"sourceChunkIds\":[7]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(4L)).thenReturn(Optional.of(pending));

    service.approve(4L, null, null, 1L); // correctedValue 불필요.

    verify(mutationClient).addRelation("12:누전", "CAUSED_BY", "34:과부하", List.of(7L), 99L);
    verify(repo).updateStatus(4L, "approved", 1L);
  }

  @Test
  @DisplayName("datasetId가 없는 관계 승인은 ai-agent를 호출하지 않고 거부한다(#678 — 레거시 항목 보호)")
  void approve_relation_withoutDatasetId_throwsBeforeCallingMutationClient() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            10L,
            "relation_extraction",
            "pending",
            null,
            "low_confidence",
            0.3,
            "추론",
            "{\"subjectKey\":\"12:누전\",\"relType\":\"CAUSED_BY\",\"objectKey\":\"34:과부하\",\"sourceChunkIds\":[7]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(10L)).thenReturn(Optional.of(pending));

    assertThatThrownBy(() -> service.approve(10L, null, null, 1L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("데이터셋 정보가 없어");
    verify(mutationClient, never()).addRelation(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(eq(10L), anyString(), anyLong());
  }

  @Test
  @DisplayName("끝점 없는 관계 승인은 실패를 전파하고 status를 갱신하지 않아 항목이 pending으로 남는다 (#310)")
  void approve_relation_endpointMissing_keepsPending() {
    ReviewItemRecord pending =
        new ReviewItemRecord(
            5L,
            "relation_extraction",
            "pending",
            99L,
            "low_confidence",
            0.38,
            "인과 표현이 약함",
            "{\"subjectKey\":\"1:2026-001\",\"relType\":\"CAUSED_BY\",\"objectKey\":\"9:없는엔티티\",\"sourceChunkIds\":[18]}",
            null,
            null,
            LocalDateTime.now(),
            null);
    when(repo.findById(5L)).thenReturn(Optional.of(pending));
    // ai-agent가 409를 주면 GraphMutationClient가 사유를 담은 IllegalStateException으로 바꿔 던진다.
    Mockito.doThrow(new IllegalStateException("주어/목적어 엔티티가 그래프에 없어 관계를 적재할 수 없습니다."))
        .when(mutationClient)
        .addRelation(any(), any(), any(), any(), any());

    // 무음 유실 방지: 그래프에 아무 것도 안 들어갔으면 승인도 실패해야 한다.
    assertThatThrownBy(() -> service.approve(5L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("그래프에 없어");
    verify(repo, never()).updateStatus(eq(5L), anyString(), anyLong());
  }

  @Test
  @DisplayName("병합 대상 없는 동의어 승인도 status를 갱신하지 않는다 (#310)")
  void approve_synonym_targetMissing_keepsPending() {
    when(repo.findById(6L))
        .thenReturn(
            Optional.of(
                new ReviewItemRecord(
                    6L,
                    "synonym_merge",
                    "pending",
                    99L,
                    "similarity",
                    0.7,
                    "동의어",
                    "{\"entityType\":\"Cause\",\"nameA\":\"누전\",\"nameB\":\"분전반 누전\"}",
                    null,
                    null,
                    LocalDateTime.now(),
                    null)));
    Mockito.doThrow(new IllegalStateException("병합할 엔티티가 그래프에 없어 동의어를 병합할 수 없습니다."))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());

    assertThatThrownBy(() -> service.approve(6L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class);
    verify(repo, never()).updateStatus(eq(6L), anyString(), anyLong());
  }

  @Test
  @DisplayName("대상 노드 없는 속성 정정 승인도 status를 갱신하지 않는다 (#310)")
  void approve_property_targetMissing_keepsPending() {
    when(repo.findById(7L))
        .thenReturn(
            Optional.of(
                new ReviewItemRecord(
                    7L,
                    "property_normalization",
                    "pending",
                    99L,
                    "normalization_failure",
                    null,
                    "정규화 실패",
                    "{\"entityKey\":\"3:없는엔티티\",\"propertyName\":\"피해액\",\"dataType\":\"number\"}",
                    null,
                    null,
                    LocalDateTime.now(),
                    null)));
    Mockito.doThrow(new IllegalStateException("대상 엔티티가 그래프에 없어 속성을 정정할 수 없습니다."))
        .when(mutationClient)
        .setProperty(any(), any(), any(), any(), any());

    assertThatThrownBy(() -> service.approve(7L, "30000000", null, 1L))
        .isInstanceOf(IllegalStateException.class);
    verify(repo, never()).updateStatus(eq(7L), anyString(), anyLong());
  }

  @Test
  @DisplayName("관계 lookup은 저장된 결정 상태를 반환한다(opaque key 그대로)")
  void lookupRelation_returnsStatus() {
    when(repo.findDecisionStatus(eq("relation_extraction"), eq("12:누전|CAUSED_BY|34:과부하"), any()))
        .thenReturn(Optional.of("rejected"));
    assertThat(service.lookupRelation("12:누전", "CAUSED_BY", "34:과부하")).isEqualTo("rejected");
    when(repo.findDecisionStatus(eq("relation_extraction"), eq("a|R|b"), any()))
        .thenReturn(Optional.empty());
    assertThat(service.lookupRelation("a", "R", "b")).isEqualTo("none");
  }

  // ── status 필터(#318) — 예전에는 컨트롤러가 받은 status를 서비스로 넘기지 않아 항상 pending이었다.
  @Test
  @DisplayName("status를 주면 그대로 필터에 쓰이고, 생략하면 pending으로 폴백한다")
  void list_appliesStatusFilter_andDefaultsToPending() {
    when(repo.findByStatus(anyString(), any(), any(), any(), any())).thenReturn(List.of());

    service.list("approved", "synonym_merge", null, null, false);
    verify(repo).findByStatus(eq("approved"), eq("synonym_merge"), eq(null), eq(null), any());

    service.list(null, null, null, null, false);
    verify(repo).findByStatus(eq("pending"), eq(null), eq(null), eq(null), any());

    // 빈 문자열도 "생략"으로 본다(쿼리스트링 status= 형태).
    service.list("  ", "property_normalization", null, null, false);
    verify(repo)
        .findByStatus(eq("pending"), eq("property_normalization"), eq(null), eq(null), any());
  }

  @Test
  @DisplayName("허용되지 않은 status는 조용히 pending으로 대체하지 않고 400으로 거부한다")
  void list_invalidStatus_throws() {
    assertThatThrownBy(() -> service.list("deleted", null, null, null, false))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("지원하지 않는 status");
    verify(repo, never()).findByStatus(anyString(), any(), any(), any(), any());
  }

  // ── page/size(opt-in, #422) — pending 큐가 무제한으로 불어나는 것을 막기 위한 페이지네이션.
  @Test
  @DisplayName("size를 생략하면 offset 없이 전체를 요청한다(ai-agent 등 기존 호출자 하위호환)")
  void list_withoutSize_passesNullOffsetAndLimit() {
    when(repo.findByStatus(anyString(), any(), any(), any(), any())).thenReturn(List.of());
    service.list("pending", null, null, null, false);
    verify(repo).findByStatus(eq("pending"), eq(null), eq(null), eq(null), any());
  }

  @Test
  @DisplayName("size를 주면 page*size를 offset으로 계산해 전달한다(page 생략 시 0)")
  void list_withSize_computesOffsetFromPage() {
    when(repo.findByStatus(anyString(), any(), any(), any(), any())).thenReturn(List.of());

    service.list("pending", null, null, 20, false);
    verify(repo).findByStatus(eq("pending"), eq(null), eq(0), eq(20), any());

    service.list("pending", null, 2, 20, false);
    verify(repo).findByStatus(eq("pending"), eq(null), eq(40), eq(20), any());
  }

  @Test
  @DisplayName("size가 범위를 벗어나면 400으로 거부한다")
  void list_sizeOutOfRange_throws() {
    assertThatThrownBy(() -> service.list("pending", null, null, 0, false))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("size는");
    assertThatThrownBy(() -> service.list("pending", null, null, 201, false))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("size는");
    verify(repo, never()).findByStatus(anyString(), any(), any(), any(), any());
  }

  @Test
  @DisplayName("page가 음수면 400으로 거부한다")
  void list_negativePage_throws() {
    assertThatThrownBy(() -> service.list("pending", null, -1, 20, false))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("page는");
  }

  // ── WD-1721: 키셋 커서(afterCreatedAt, afterId) — 둘은 함께, size 필수, page 와 동시 불가.
  @Test
  @DisplayName("커서 파라미터 조합이 어긋나면 400으로 거부하고 저장소를 부르지 않는다")
  void list_invalidCursor_throws() {
    LocalDateTime t = LocalDateTime.of(2026, 1, 1, 10, 0, 0, 123_456_000);
    assertThatThrownBy(() -> service.list("pending", null, null, 50, false, null, 5L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> service.list("pending", null, null, 50, false, t, null))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> service.list("pending", null, null, null, false, t, 5L))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> service.list("pending", null, 1, 50, false, t, 5L))
        .isInstanceOf(IllegalArgumentException.class);
    Mockito.verifyNoInteractions(repo);
  }

  @Test
  @DisplayName("커서를 주면 키셋 조회로 커서 뒤를 읽는다")
  void list_withCursor_usesKeysetQuery() {
    LocalDateTime t = LocalDateTime.of(2026, 1, 1, 10, 0, 0, 123_456_000);
    service.list("pending", null, null, 50, false, t, 5L);
    verify(repo)
        .findByStatusAfter(eq("pending"), eq(null), eq(new ReviewItemCursor(t, 5L)), eq(50), any());
    verify(repo, never()).findByStatus(anyString(), any(), any(), any(), any());
  }

  // ── WD-1643: 속성 검수 항목에 엔티티 이름(entityName)을 함께 저장하고, 응답에 데이터셋 이름을 싣는다.

  @Test
  @DisplayName("속성 등록 시 entityName 이 payload 에 저장되고 entityKey·dedupe 키는 그대로다")
  void recordPendingProperty_storesEntityName() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Fire", "피해액", "number", "약 3천만", "Fire Station A", null, null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo)
        .upsertPending(
            eq("property_normalization"),
            eq("3:화재|피해액"),
            eq(99L),
            eq("normalization_failure"),
            eq(null),
            any(),
            payload.capture());
    var node = JsonMapper.builderWithJackson2Defaults().build().readTree(payload.getValue());
    assertThat(node.get("entityName").asText()).isEqualTo("Fire Station A");
    assertThat(node.get("entityKey").asText()).isEqualTo("3:화재");
  }

  @Test
  @DisplayName("entityName 의 앞뒤 공백은 다듬어 저장한다 (WD-1643 리뷰 후속)")
  void recordPendingProperty_stripsEntityName() throws Exception {
    service.recordPendingProperty(
        99L,
        10L,
        "3:화재",
        "Fire",
        "피해액",
        "number",
        "약 3천만",
        "\u00A0 Fire Station A\u0085 ",
        null,
        null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var node = JsonMapper.builderWithJackson2Defaults().build().readTree(payload.getValue());
    assertThat(node.get("entityName").asText()).isEqualTo("Fire Station A");
  }

  @Test
  @DisplayName("entityName 이 null·공백이면 payload 에 entityName 키를 넣지 않는다")
  void recordPendingProperty_blankEntityName_omitsField() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, null, null);
    service.recordPendingProperty(99L, 10L, "3:화재", "Fire", "면적", "number", "넓음", "  ", null, null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo, Mockito.times(2))
        .upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var mapper = JsonMapper.builderWithJackson2Defaults().build();
    for (String json : payload.getAllValues()) {
      assertThat(mapper.readTree(json).has("entityName")).isFalse();
    }
  }

  // ── WD-1900: 숫자 정정값의 기준 단위(unit)를 검수 항목에 함께 저장한다.

  @Test
  @DisplayName("unit 은 앞뒤 공백을 다듬어 payload 에 저장한다 (WD-1900)")
  void recordPendingProperty_storesStrippedUnit() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, " 만원\u00A0", null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var node = JsonMapper.builderWithJackson2Defaults().build().readTree(payload.getValue());
    assertThat(node.get("unit").asText()).isEqualTo("만원");
  }

  @Test
  @DisplayName("unit 이 null·공백이면 payload 에 unit 키를 넣지 않는다 (WD-1900)")
  void recordPendingProperty_blankUnit_omitsField() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Fire", "피해액", "number", "약 3천만", null, null, null);
    service.recordPendingProperty(99L, 10L, "3:화재", "Fire", "면적", "number", "넓음", null, "  ", null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo, Mockito.times(2))
        .upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var mapper = JsonMapper.builderWithJackson2Defaults().build();
    for (String json : payload.getAllValues()) {
      assertThat(mapper.readTree(json).has("unit")).isFalse();
    }
  }

  @Test
  @DisplayName("속성 등록의 dataType 이 대문자면 400 으로 거부하고 항목을 저장하지 않는다 (WD-1667)")
  void recordPendingProperty_uppercaseDataType_isRejected() {
    assertThatThrownBy(
            () ->
                service.recordPendingProperty(
                    99L, 10L, "3:화재", "Fire", "피해액", "TEXT", "약 3천만", null, null, null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("text|number|date");

    verify(repo, never()).upsertPending(any(), any(), any(), any(), any(), any(), any());
  }

  @Test
  @DisplayName("속성 등록의 dataType 이 null 이면 400 으로 거부하고 항목을 저장하지 않는다 (WD-1667)")
  void recordPendingProperty_nullDataType_isRejected() {
    assertThatThrownBy(
            () ->
                service.recordPendingProperty(
                    99L, 10L, "3:화재", "Fire", "피해액", null, "약 3천만", null, null, null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("text|number|date");

    verify(repo, never()).upsertPending(any(), any(), any(), any(), any(), any(), any());
  }

  @Test
  @DisplayName("목록 응답이 record 의 datasetName 을 그대로 싣는다")
  void list_mapsDatasetName() {
    ReviewItemRecord r =
        new ReviewItemRecord(
            1L,
            "property_normalization",
            "pending",
            99L,
            "normalization_failure",
            null,
            "reason",
            "{}",
            null,
            null,
            LocalDateTime.now(),
            "소방서 데이터셋");
    when(repo.findByStatus(eq("pending"), any(), any(), any(), any())).thenReturn(List.of(r));

    var res = service.list("pending", null, null, null, false);

    assertThat(res).hasSize(1);
    assertThat(res.get(0).datasetName()).isEqualTo("소방서 데이터셋");
  }

  // ── WD-1695 처리 불가 판정 ─────────────────────────────────────────────

  private static ReviewItemRecord item(long id, String type, String payloadJson) {
    return item(id, type, payloadJson, 99L, null);
  }

  /** 데이터셋 id·이름을 지정하는 오버로드 — 미연결 판정 문구 확인용(WD-1770). */
  private static ReviewItemRecord item(
      long id, String type, String payloadJson, Long datasetId, String datasetName) {
    return new ReviewItemRecord(
        id,
        type,
        "pending",
        datasetId,
        null,
        null,
        null,
        payloadJson,
        null,
        null,
        LocalDateTime.now(),
        datasetName);
  }

  private static GraphMutationClient.TargetCheckResult missing(
      long id, List<String> keys, List<String> names, List<String> types) {
    return new GraphMutationClient.TargetCheckResult(String.valueOf(id), keys, names, types, null);
  }

  private static final String SYN =
      "{\"entityType\":\"Place\",\"nameA\":\"가평 물류창고\",\"nameB\":\"가평물류창고\"}";
  private static final String PROP =
      "{\"entityKey\":\"3:송도 창고\",\"entityType\":\"Place\",\"propertyName\":\"피해액\","
          + "\"entityName\":\"송도 물류창고 화재 피해\"}";
  private static final String REL =
      "{\"subjectKey\":\"1:대구 서구\",\"relType\":\"NEAR\",\"objectKey\":\"2:대구 동구\","
          + "\"subjectName\":\"대구 서구\",\"objectName\":\"대구 동구\"}";

  private void pending(ReviewItemRecord... rows) {
    // 목록 판정 테스트는 데이터셋 99 가 온톨로지에 연결된 것을 전제로 한다(WD-1770).
    bound();
    when(repo.findByStatus(eq("pending"), any(), any(), any(), any())).thenReturn(List.of(rows));
  }

  /** 데이터셋 99 를 온톨로지 5 에 연결한다 — 스텁하지 않으면 미연결로 판정된다. */
  private void bound() {
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    // REL 은 관계 id 가 없어 이름으로 판정한다(WD-1773) — 관계 항목이 없는 테스트도 있어 lenient 로 둔다.
    Mockito.lenient().when(elementRepository.findRelationNames(5L)).thenReturn(List.of("NEAR"));
    // PROP(키 3:…)도 타입 3 과 속성 「피해액」이 남아 있어야 그래프 확인까지 간다(WD-1920).
    Mockito.lenient().when(elementRepository.findTypeName(anyLong(), eq(3L))).thenReturn("Place");
    Mockito.lenient()
        .when(elementRepository.findProperties(3L))
        .thenReturn(List.of(number(8L, "피해액")));
  }

  @Test
  void list_checkTargets_synonymMissingName_blockedReason() {
    pending(item(1L, "synonym_merge", SYN));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of("가평 물류창고"), List.of())));

    var res = service.list("pending", null, null, null, true);

    assertThat(res.get(0).blockedReason()).isEqualTo("그래프에 「가평 물류창고」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_propertyMissing_usesEntityName() {
    pending(item(1L, "property_normalization", PROP));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    var res = service.list("pending", null, null, null, true);

    assertThat(res.get(0).blockedReason()).isEqualTo("그래프에 「송도 물류창고 화재 피해」 노드가 없습니다");
    assertThat(res.get(0).blockedReason()).doesNotContain("key=");
  }

  @Test
  void list_checkTargets_propertyWithoutEntityName_usesKeyNamePart() {
    pending(
        item(1L, "property_normalization", "{\"entityKey\":\"3:송도 창고\",\"propertyName\":\"피해액\"}"));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「송도 창고」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_relationObjectMissing() {
    pending(item(1L, "relation_extraction", REL));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("2:대구 동구"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「대구 동구」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_relationBothMissing() {
    pending(item(1L, "relation_extraction", REL));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("1:대구 서구", "2:대구 동구"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「대구 서구」·「대구 동구」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_relationDeleted() {
    pending(item(1L, "relation_extraction", "{\"relationId\":8," + REL.substring(1)));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn(null);

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 관계가 삭제되었습니다");
    // 정의가 지워졌으면 그래프는 묻지 않는다.
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_entityTypeDeleted() {
    pending(
        item(
            1L,
            "entity_extraction",
            "{\"entityType\":\"Place\",\"entityTypeId\":7,\"name\":\"x\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 7L)).thenReturn(null);

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 「Place」 타입이 삭제되었습니다");
  }

  @Test
  void list_checkTargets_blankNamesRow_excludedFromRequest_otherRowStillJudged() {
    pending(
        item(
            1L, "synonym_merge", "{\"entityType\":\"Place\",\"nameA\":\" \",\"nameB\":\"가평물류창고\"}"),
        item(2L, "synonym_merge", SYN));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(2L, List.of(), List.of("가평 물류창고"), List.of())));

    var res = service.list("pending", null, null, null, true);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> cap =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient).checkTargets(cap.capture());
    assertThat(cap.getValue())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("2");
    assertThat(res.get(0).blockedReason()).isNull();
    assertThat(res.get(1).blockedReason()).isEqualTo("그래프에 「가평 물류창고」 노드가 없습니다");
  }

  // NBSP·U+FEFF 만 있는 이름은 JS 에서 빈 값이라 확인 요청에 싣지 않는다 — 「「 」 노드가 없습니다」를 만들지 않게.
  @Test
  void list_checkTargets_jsSpaceOnlyName_excludedFromRequest() {
    pending(
        item(
            1L,
            "synonym_merge",
            "{\"entityType\":\"Place\",\"nameA\":\"\u00A0\uFEFF\",\"nameB\":\"x\"}"));

    var res = service.list("pending", null, null, null, true);

    verify(mutationClient, never()).checkTargets(any());
    assertThat(res.get(0).blockedReason()).isNull();
  }

  @Test
  void list_checkTargets_okItem_noReason() {
    pending(item(1L, "property_normalization", PROP));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
  }

  @Test
  void list_withoutCheckTargets_noCall() {
    pending(item(1L, "property_normalization", PROP));

    assertThat(service.list("pending", null, null, null, false).get(0).blockedReason()).isNull();
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_approvedStatus_noCall() {
    when(repo.findByStatus(eq("approved"), any(), any(), any(), any()))
        .thenReturn(List.of(withStatus(item(1L, "property_normalization", PROP), "approved")));

    service.list("approved", null, null, null, true);

    verify(mutationClient, never()).checkTargets(any());
  }

  private static ReviewItemRecord[] props(int n) {
    ReviewItemRecord[] rows = new ReviewItemRecord[n];
    for (int i = 0; i < n; i++) rows[i] = item(i + 1L, "property_normalization", PROP);
    return rows;
  }

  private List<Integer> batchSizes(int verifiedCalls) {
    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> cap =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient, Mockito.times(verifiedCalls)).checkTargets(cap.capture());
    return cap.getAllValues().stream().map(List::size).toList();
  }

  @Test
  void list_checkTargets_pageOf50_oneCall() {
    pending(props(50));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    service.list("pending", null, 0, 50, true);

    assertThat(batchSizes(1)).containsExactly(50);
  }

  @Test
  void list_pageless120_threeCalls_50_50_20() {
    pending(props(120));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    service.list("pending", null, null, null, true);

    assertThat(batchSizes(3)).containsExactly(50, 50, 20);
  }

  @Test
  void list_pageless520_tenCalls_item501NoReason() {
    pending(props(520));
    // 모든 호출에서 받은 항목을 전부 없음으로 답한다 — 501번째 이후는 판정 대상 밖이라 사유가 없어야 한다.
    when(mutationClient.checkTargets(any()))
        .thenAnswer(
            inv -> {
              List<GraphMutationClient.TargetCheckRequest> in = inv.getArgument(0);
              return in.stream()
                  .map(
                      r ->
                          new GraphMutationClient.TargetCheckResult(
                              r.ref(), List.of("3:송도 창고"), List.of(), List.of(), null))
                  .toList();
            });

    var res = service.list("pending", null, null, null, true);

    assertThat(batchSizes(10)).containsOnly(50);
    assertThat(res.get(499).blockedReason()).isNotNull();
    assertThat(res.get(500).blockedReason()).isNull();
  }

  @Test
  void list_checkTargets_clientFails_listStillReturned_noReason() {
    pending(item(1L, "property_normalization", PROP));
    when(mutationClient.checkTargets(any())).thenThrow(new RuntimeException("ai-agent down"));

    var res = service.list("pending", null, null, null, true);

    assertThat(res).hasSize(1);
    assertThat(res.get(0).blockedReason()).isNull();
  }

  @Test
  void list_secondBatchFails_firstAndThirdBatchKeepReason() {
    pending(props(120));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())))
        .thenThrow(new RuntimeException("timeout"))
        .thenReturn(List.of(missing(101L, List.of("3:송도 창고"), List.of(), List.of())));

    var res = service.list("pending", null, null, null, true);

    assertThat(res).hasSize(120);
    assertThat(res.get(0).blockedReason()).isNotNull();
    // 실패한 둘째 묶음(51~100)만 판정이 빠지고, 셋째 묶음은 계속 묻는다(WD-1695 리뷰 후속).
    assertThat(res.subList(1, 100).stream().allMatch(r -> r.blockedReason() == null)).isTrue();
    assertThat(res.get(100).blockedReason()).isNotNull();
    verify(mutationClient, Mockito.times(3)).checkTargets(any());
  }

  // ── WD-1695 리뷰 후속: 대기 엔티티·긴 값·동의어 타입 문구 ─────────────────────

  /** 대기 중인 엔티티 항목 목록을 둔다 — 판정이 엔티티 종류로 따로 읽는 호출에만 답한다. */
  private void pendingEntities(ReviewItemRecord... rows) {
    when(repo.findByStatus(eq("pending"), eq("entity_extraction"), any(), any(), any()))
        .thenReturn(List.of(rows));
  }

  @Test
  void list_checkTargets_propertyTargetIsPendingEntity_waitingReason_noRejectHint() {
    pending(item(1L, "property_normalization", PROP));
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Place\",\"entityTypeId\":3,\"name\":\"송도  창고\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("대기 중인 엔티티 「송도 물류창고 화재 피해」 항목을 먼저 승인하세요");
  }

  @Test
  void list_checkTargets_pendingEntityInOtherOntology_stillMissing() {
    pending(item(1L, "property_normalization", PROP));
    // 같은 키라도 다른 온톨로지(데이터셋 77 → 온톨로지 6)의 대기 엔티티는 이 노드를 만들지 않는다.
    pendingEntities(
        new ReviewItemRecord(
            2L,
            "entity_extraction",
            "pending",
            77L,
            null,
            null,
            null,
            "{\"entityType\":\"Place\",\"entityTypeId\":3,\"name\":\"송도 창고\"}",
            null,
            null,
            LocalDateTime.now(),
            null));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(datasetOntologyRepository.findOntologyIdByDataset(77L)).thenReturn(Optional.of(6L));
    when(elementRepository.findTypeName(anyLong(), eq(3L))).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「송도 물류창고 화재 피해」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_relationOneEndPending_otherGone_reportsOnlyGone() {
    pending(item(1L, "relation_extraction", REL));
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Region\",\"entityTypeId\":1,\"name\":\"대구 서구\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 1L)).thenReturn("Region");
    when(elementRepository.findTypeName(5L, 2L)).thenReturn("Region");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("1:대구 서구", "2:대구 동구"), List.of(), List.of())));

    // 목적어는 엔티티 승인으로도 생기지 않는다 — 그 노드만 「없습니다」로 알린다.
    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「대구 동구」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_pendingEntityTypeDeleted_notCountedAsWaiting() {
    pending(item(1L, "property_normalization", PROP));
    // 엔티티 항목의 타입(7)이 삭제됐다 — 그 항목은 승인할 수 없으니 기다리게 하지 않고 「없습니다」로 알린다.
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Place\",\"entityTypeId\":7,\"name\":\"송도 창고\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(elementRepository.findTypeName(5L, 7L)).thenReturn(null);
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「송도 물류창고 화재 피해」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_oldPendingEntityWithoutTypeId_matchedByKeyTypeName() {
    pending(item(1L, "property_normalization", PROP));
    // 타입 id 가 없는 옛 엔티티 항목도 — 속성 항목 키의 타입 id(3)로 지금 타입 이름을 찾아 이름으로 맞춘다.
    pendingEntities(item(2L, "entity_extraction", "{\"entityType\":\"Place\",\"name\":\"송도 창고\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .startsWith("대기 중인 엔티티 ");
  }

  @Test
  void list_checkTargets_pendingEntityNameWithUnicodeSpaces_matchesGraphKey() {
    pending(item(1L, "property_normalization", PROP));
    // ai-agent(JS) 정규화는 NBSP·전각 공백도 공백으로 접는다 — 같은 규칙으로 맞춰야 키가 같다.
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Place\",\"entityTypeId\":3,\"name\":\"\u3000송도\u00A0창고\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of("3:송도 창고"), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .startsWith("대기 중인 엔티티 ");
  }

  @Test
  void list_checkTargets_pendingEntityReadFails_fallsBackToMissing_readOnce() {
    pending(item(1L, "property_normalization", PROP), item(2L, "property_normalization", PROP));
    when(repo.findByStatus(eq("pending"), eq("entity_extraction"), any(), any(), any()))
        .thenThrow(new RuntimeException("db timeout"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                missing(1L, List.of("3:송도 창고"), List.of(), List.of()),
                missing(2L, List.of("3:송도 창고"), List.of(), List.of())));

    var res = service.list("pending", null, null, null, true);

    // 대기 엔티티를 못 읽어도 목록·판정은 남고, 실패한 읽기를 항목마다 되풀이하지 않는다.
    assertThat(res)
        .extracting(r -> r.blockedReason())
        .containsOnly("그래프에 「송도 물류창고 화재 피해」 노드가 없습니다");
    verify(repo, Mockito.times(1))
        .findByStatus(eq("pending"), eq("entity_extraction"), any(), any(), any());
  }

  @Test
  void list_checkTargets_synonymNameIsPendingEntity_waitingReason() {
    pending(item(1L, "synonym_merge", SYN));
    // 동의어는 이름으로 가리킨다 — 타입 id 가 없는 옛 엔티티 항목도 타입 이름+정규화 이름으로 맞춘다.
    pendingEntities(
        item(2L, "entity_extraction", "{\"entityType\":\"Place\",\"name\":\"가평 물류창고 \"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of("가평 물류창고"), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("대기 중인 엔티티 「가평 물류창고」 항목을 먼저 승인하세요");
  }

  @Test
  void list_checkTargets_noMissing_pendingEntitiesNotRead() {
    pending(item(1L, "property_normalization", PROP));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    service.list("pending", null, null, null, true);

    // 없는 대상이 없으면 대기 엔티티 목록을 읽지 않는다(목록 응답에 조회를 더하지 않게).
    verify(repo, never()).findByStatus(eq("pending"), eq("entity_extraction"), any(), any(), any());
  }

  @Test
  void approve_targetMissing409_targetIsPendingEntity_noRejectHint() {
    when(repo.findById(1L)).thenReturn(Optional.of(item(1L, "synonym_merge", SYN)));
    pendingEntities(
        item(2L, "entity_extraction", "{\"entityType\":\"Place\",\"name\":\"가평 물류창고\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    Mockito.doThrow(new GraphMutationClient.GraphTargetMissingException("key=1:가평 물류창고"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of("가평 물류창고"), List.of())));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("대기 중인 엔티티 「가평 물류창고」 항목을 먼저 승인하세요.")
        .hasMessageNotContaining("거부");
  }

  @Test
  void list_checkTargets_overlongValue_excludedFromRequest_otherRowStillJudged() {
    pending(
        item(
            1L,
            "synonym_merge",
            "{\"entityType\":\"Place\",\"nameA\":\"" + "가".repeat(4097) + "\",\"nameB\":\"x\"}"),
        item(2L, "property_normalization", "{\"entityKey\":\"3:" + "가".repeat(4095) + "\"}"),
        item(
            3L,
            "synonym_merge",
            "{\"entityType\":\"" + "가".repeat(501) + "\",\"nameA\":\"a\",\"nameB\":\"b\"}"),
        item(4L, "synonym_merge", SYN));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(4L, List.of(), List.of("가평 물류창고"), List.of())));

    var res = service.list("pending", null, null, null, true);

    // 상한(이름·키 4096자, 타입 500자)을 넘는 값은 ai-agent 가 묶음 전체를 400 으로 거부하므로 판정 요청에서 뺀다.
    assertThat(capturedRequests())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("4");
    assertThat(res.subList(0, 3)).allMatch(r -> r.blockedReason() == null);
    assertThat(res.get(3).blockedReason()).isEqualTo("그래프에 「가평 물류창고」 노드가 없습니다");
  }

  // ── WD-1731 긴 이름·키의 대상 확인, 이름 공백 기준 ──────────────────────────

  /** 대상 확인에 실린 요청 — 호출이 한 번일 때만 쓴다. */
  private List<GraphMutationClient.TargetCheckRequest> capturedRequests() {
    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> cap =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient).checkTargets(cap.capture());
    return cap.getValue();
  }

  // 원문은 500자를 넘어도 접으면 짧은 동의어 이름이 원문 그대로 확인 요청에 실리는지 본다.
  @Test
  void list_checkTargets_synonymNameWithLongSpaceRun_sentAsIs() {
    String name = "가" + " ".repeat(500) + "나";
    pending(
        item(
            1L,
            "synonym_merge",
            "{\"entityType\":\"Place\",\"nameA\":\"" + name + "\",\"nameB\":\"x\"}"));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    service.list("pending", null, null, null, true);

    assertThat(capturedRequests().get(0).typedNames())
        .extracting(GraphMutationClient.TypedName::name)
        .containsExactly(name, "x");
  }

  // 적재 상한을 넘는 이름·키도 그래프 존재 확인을 거치는지 본다.
  @Test
  void list_checkTargets_longNamesAndKeys_areChecked() {
    String name = "가".repeat(505);
    String maxName = "가".repeat(4096);
    String key = "1:" + "가".repeat(1100);
    pending(
        item(
            1L,
            "synonym_merge",
            "{\"entityType\":\"Place\",\"nameA\":\"" + name + "\",\"nameB\":\"" + maxName + "\"}"),
        item(
            2L,
            "property_normalization",
            "{\"entityKey\":\"" + key + "\",\"entityName\":\"긴 속성\"}"),
        item(
            3L,
            "relation_extraction",
            "{\"subjectKey\":\""
                + key
                + "\",\"relType\":\"NEAR\",\"objectKey\":\"2:b\",\"subjectName\":\"긴 주어\"}"));
    // 속성 항목의 키 타입(1)이 남아 있어야 그래프 확인까지 간다(WD-1920).
    when(elementRepository.findTypeName(5L, 1L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                missing(1L, List.of(), List.of(name), List.of()),
                missing(2L, List.of(key), List.of(), List.of()),
                missing(3L, List.of(key), List.of(), List.of())));

    var res = service.list("pending", null, null, null, true);

    assertThat(capturedRequests())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("1", "2", "3");
    assertThat(res)
        .extracting(r -> r.blockedReason())
        .containsExactly(
            "그래프에 「" + name + "」 노드가 없습니다", "그래프에 「긴 속성」 노드가 없습니다", "그래프에 「긴 주어」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_synonymTypeMissing_saysChangedOrDeleted() {
    pending(item(1L, "synonym_merge", SYN));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of(), List.of("Place"))));

    // 동의어 항목은 타입 id 가 없어 이름 변경과 삭제를 가를 수 없다 — 「삭제」로 단정하지 않는다.
    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 「Place」 타입 정의가 바뀌었거나 삭제되었습니다");
  }

  @Test
  void list_checkTargets_budgetSpent_laterBatchesSkipped() {
    bound();
    // 시간 예산을 0 으로 두면 첫 묶음 뒤에 멈춘다 — 느린 ai-agent 가 목록을 오래 붙잡지 않게(WD-1695).
    org.springframework.test.util.ReflectionTestUtils.setField(
        service, "targetCheckBudgetNanos", 0L);
    List<ReviewItemRecord> rows = new java.util.ArrayList<>();
    for (long i = 1; i <= 120; i++) rows.add(item(i, "synonym_merge", SYN));
    when(repo.findByStatus(eq("pending"), any(), any(), any(), any())).thenReturn(rows);
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    assertThat(service.list("pending", null, null, null, true)).hasSize(120);
    verify(mutationClient, Mockito.times(1)).checkTargets(any());
  }

  @Test
  void approve_targetMissing409_messageUsesDisplayName() {
    bound();
    when(repo.findById(1L)).thenReturn(Optional.of(item(1L, "synonym_merge", SYN)));
    Mockito.doThrow(
            new GraphMutationClient.GraphTargetMissingException("엔티티 key=1:가평 물류창고 가 그래프에 없습니다"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of("가평 물류창고"), List.of())));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("그래프에 「가평 물류창고」 노드가 없습니다. 거부로 정리해 주세요.")
        .hasMessageNotContaining("key=");
    verify(repo, never()).updateStatus(anyLong(), eq("approved"), anyLong());
  }

  @Test
  void approve_targetMissing_recheckFails_genericMessage() {
    bound();
    when(repo.findById(1L)).thenReturn(Optional.of(item(1L, "synonym_merge", SYN)));
    Mockito.doThrow(new GraphMutationClient.GraphTargetMissingException("key=1:x"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());
    when(mutationClient.checkTargets(any())).thenThrow(new RuntimeException("down"));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("그래프에 처리할 대상 노드가 없습니다. 거부로 정리해 주세요.");
  }

  // 승인하는 사이에 원문이 지워지면 「노드 없음」이 아니라 근거 문구로 알리고 거부를 권하지 않는다(WD-1764).
  @Test
  void approve_targetMissingThenEvidenceLost_usesEvidenceMessage() {
    bound();
    when(repo.findById(1L))
        .thenReturn(
            Optional.of(
                item(
                    1L,
                    "synonym_merge",
                    "{\"entityType\":\"Place\",\"nameA\":\"가\",\"nameB\":\"나\","
                        + "\"sourceChunkIds\":[10]}")));
    Mockito.doReturn(java.util.Set.of(10L), java.util.Set.of())
        .when(chunkRepository)
        .findExistingChunkIds(eq(99L), any());
    Mockito.doThrow(new GraphMutationClient.GraphTargetMissingException("key=1:x"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("원문이 바뀌어 근거가 없습니다. 문서를 다시 적재하면 정리됩니다.");
  }

  // ── WD-1727 이름 길이 판정 ─────────────────────────────────────────────

  /** 엔티티 추출 항목 payload — 타입 id 7, 타입 이름 Place. */
  private static String entityPayload(String name) {
    return "{\"entityType\":\"Place\",\"entityTypeId\":7,\"name\":\"" + name + "\"}";
  }

  @Test
  void list_checkTargets_entityNameTooLong_blockedReason() {
    when(elementRepository.findTypeName(5L, 7L)).thenReturn("Place");
    pending(item(1L, "entity_extraction", entityPayload("가".repeat(501))));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("엔티티 이름이 너무 깁니다(501자, 최대 500자)");
    // 이름 길이는 그래프를 묻지 않고 바로 판정한다.
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_entityNameWithinLimitAfterCollapse_noReason() {
    when(elementRepository.findTypeName(5L, 7L)).thenReturn("Place");
    // 원문은 500자를 넘지만 NBSP·전각 공백 묶음을 한 칸으로 접으면 250 + 1 + 249 = 500자다.
    String name = "가".repeat(250) + "\u00A0".repeat(30) + "\u3000".repeat(20) + "나".repeat(249);
    pending(item(1L, "entity_extraction", entityPayload(name)));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
  }

  @Test
  void list_checkTargets_entityTypeDeletedAndNameTooLong_typeReasonFirst() {
    pending(item(1L, "entity_extraction", entityPayload("가".repeat(501))));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 7L)).thenReturn(null);

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 「Place」 타입이 삭제되었습니다");
  }

  @Test
  void list_checkTargets_keyOfMaxLengthName_isChecked() {
    // 이름이 상한(500자)인 노드의 키는 타입 id 접두 때문에 500자를 넘는다 — 그래도 대상 확인에 실려야 한다.
    String key = "3:" + "가".repeat(500);
    pending(
        item(
            1L,
            "property_normalization",
            "{\"entityKey\":\"" + key + "\",\"entityName\":\"긴 이름\"}"),
        item(
            2L,
            "relation_extraction",
            "{\"subjectKey\":\"1:대구 서구\",\"relType\":\"NEAR\",\"objectKey\":\"" + key + "\"}"));
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(key), List.of(), List.of())));

    var res = service.list("pending", null, null, null, true);

    @SuppressWarnings("unchecked")
    ArgumentCaptor<List<GraphMutationClient.TargetCheckRequest>> cap =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient).checkTargets(cap.capture());
    assertThat(cap.getValue())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("1", "2");
    assertThat(res.get(0).blockedReason()).isEqualTo("그래프에 「긴 이름」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_pendingEntityNameTooLong_notWaiting() {
    String longName = "가".repeat(501);
    String key = "3:" + longName;
    pending(
        item(
            1L,
            "property_normalization",
            "{\"entityKey\":\"" + key + "\",\"entityName\":\"긴 이름\"}"));
    // 이름이 긴 대기 엔티티는 승인할 수 없다 — 「먼저 승인하세요」로 기다리게 하지 않는다.
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Place\",\"entityTypeId\":3,\"name\":\"" + longName + "\"}"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Place");
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(key), List.of(), List.of())));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「긴 이름」 노드가 없습니다");
  }

  // 자바 strip() 은 U+001C~U+001F 도 떼지만 JS trim() 은 남긴다 — ai-agent 와 같은 길이로 재야 한다.
  @ParameterizedTest
  @ValueSource(strings = {"\\u001C", "\\u001D", "\\u001E", "\\u001F"})
  void list_checkTargets_entityNameEndingWithSeparatorControl_countsIt(String jsonEscape) {
    when(elementRepository.findTypeName(5L, 7L)).thenReturn("Place");
    pending(item(1L, "entity_extraction", entityPayload("가".repeat(500) + jsonEscape)));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("엔티티 이름이 너무 깁니다(501자, 최대 500자)");
  }

  // 앞뒤의 JS 공백(NBSP·U+FEFF·전각)은 이름 길이에 세지 않는지 본다.
  @Test
  void list_checkTargets_entityNameWithOuterJsSpaces_notCounted() {
    when(elementRepository.findTypeName(5L, 7L)).thenReturn("Place");
    String name = "\u00A0\uFEFF\u3000" + "가".repeat(500) + "\u00A0";
    pending(item(1L, "entity_extraction", entityPayload(name)));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
  }

  // ── WD-1759 근거를 잃은 대기 항목의 재등록 교체 ──────────────────────────

  @ParameterizedTest
  @ValueSource(
      strings = {
        "synonym_merge",
        "property_normalization",
        "entity_extraction",
        "relation_extraction"
      })
  void recordPending_allEvidenceGone_replacesExistingContent(String itemType) {
    existingPending(itemType, "{\"sourceChunkIds\":[10]}");
    aliveChunks(20L);

    register(itemType, List.of(20L));

    assertReplacedWithChunk20();
  }

  @Test
  void recordPending_existingHasNoEvidenceKey_replaces() {
    existingPending("synonym_merge", "{}");
    aliveChunks(20L);

    register("synonym_merge", List.of(20L));

    assertReplacedWithChunk20();
  }

  @Test
  void recordPending_someEvidenceGone_replaces() {
    // 문서 두 개에서 나온 근거 중 하나만 사라져도 새 등록(지금 데이터셋 기준 전체 근거)으로 바꾼다.
    existingPending("synonym_merge", "{\"sourceChunkIds\":[10,11]}");
    aliveChunks(11L, 20L);

    register("synonym_merge", List.of(20L));

    assertReplacedWithChunk20();
  }

  @Test
  void recordPending_allEvidenceAlive_keepsExisting() {
    existingPending("synonym_merge", "{\"sourceChunkIds\":[10,11]}");
    aliveChunks(10L, 11L, 20L);

    register("synonym_merge", List.of(20L));

    verify(repo, never()).deletePending(anyLong());
  }

  @Test
  void recordPending_newWithoutEvidence_doesNotTouchExisting() {
    register("synonym_merge", null);
    register("entity_extraction", List.of());
    register("relation_extraction", null);
    register("property_normalization", null);

    verify(repo, never()).findPendingByKey(any(), any(), any());
    verify(repo, never()).deletePending(anyLong());
  }

  /** 데이터셋 99 에 남아 있는 청크를 정한다 — 그 밖의 id 는 지워진 청크다. */
  private void aliveChunks(Long... ids) {
    var alive = java.util.Set.of(ids);
    // 이미 걸어 둔 스텁을 다시 부르지 않게 doAnswer 로 덮는다.
    Mockito.doAnswer(
            inv ->
                ((java.util.Collection<?>) inv.getArgument(1))
                    .stream().filter(alive::contains).count())
        .when(chunkRepository)
        .countChunksInDataset(eq(99L), any());
  }

  /** 같은 키의 대기 항목(id 5)이 이미 있다고 둔다. */
  private void existingPending(String itemType, String payloadJson) {
    when(repo.findPendingByKey(eq(itemType), any(), eq(99L)))
        .thenReturn(Optional.of(item(5L, itemType, payloadJson)));
  }

  /** 타입별 등록을 데이터셋 99 로 부른다. 속성 등록은 청크가 하나라 첫 id 만 쓴다. */
  private void register(String itemType, List<Long> chunks) {
    switch (itemType) {
      case "synonym_merge" ->
          service.recordPendingSynonym("Cause", "누전", "합선", 0.9, "새 사유", 99L, chunks);
      case "property_normalization" ->
          service.recordPendingProperty(
              99L,
              chunks == null || chunks.isEmpty() ? null : chunks.get(0),
              "1:a",
              "Cause",
              "amount",
              "number",
              "약 3천만원",
              null,
              null,
              null);
      case "entity_extraction" ->
          service.recordPendingEntity(
              99L, "Cause", "누전", null, chunks, 0.9, "새 사유", null, null, null);
      default ->
          service.recordPendingRelation(
              99L, "1:a", "NEAR", "2:b", "a", "b", chunks, 0.9, "새 사유", null);
    }
  }

  /** 기존 행(id 5)을 먼저 지우고 청크 20 을 가진 새 항목을 등록했는지 본다. */
  private void assertReplacedWithChunk20() {
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    var order = Mockito.inOrder(repo);
    order.verify(repo).deletePending(5L);
    order.verify(repo).upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var ids = JsonMapper.shared().readTree(payload.getValue()).path("sourceChunkIds");
    assertThat(ids.size()).isEqualTo(1);
    assertThat(ids.get(0).asLong()).isEqualTo(20L);
  }

  // ── WD-1758 타입 id 없는 엔티티의 타입 판정 ─────────────────────────────

  private static final String SENSOR_MISSING = "지식 모델에서 「Sensor」 타입 정의가 바뀌었거나 삭제되었습니다";

  /** 타입 id 없이 저장된 엔티티 항목 payload. */
  private static String untypedEntity(String typeName, String name) {
    return "{\"entityType\":\"" + typeName + "\",\"name\":\"" + name + "\"}";
  }

  /** 데이터셋 99 를 타입이 Place 뿐인 온톨로지 5 에 연결한다. */
  private void placeOnlyOntology() {
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeNames(5L)).thenReturn(List.of("Place"));
  }

  @Test
  void list_checkTargets_entityWithoutTypeId_typeMissing_blocked() {
    pending(item(1L, "entity_extraction", untypedEntity("Sensor", "탐색센서1")));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo(SENSOR_MISSING);
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_entityWithoutTypeId_typeExists_noReason() {
    pending(item(1L, "entity_extraction", untypedEntity("Place", "송도 창고")));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
  }

  // 미연결이면 타입 이름을 읽지 않고 미연결 사유를 먼저 보인다(WD-1770).
  @Test
  void list_checkTargets_entityWithoutTypeId_noOntology_unboundReason() {
    pending(item(1L, "entity_extraction", untypedEntity("Sensor", "탐색센서1")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .startsWith("데이터셋 99")
        .contains("지식 모델에 연결되어 있지 않습니다");
    verify(elementRepository, never()).findTypeNames(anyLong());
  }

  @Test
  void list_checkTargets_entityWithoutTypeId_blankType_noReason() {
    pending(item(1L, "entity_extraction", untypedEntity("", "탐색센서1")));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
  }

  @Test
  void list_checkTargets_entitiesWithoutTypeId_readTypeNamesOnce() {
    pending(
        item(1L, "entity_extraction", untypedEntity("Sensor", "탐색센서1")),
        item(2L, "entity_extraction", untypedEntity("Sensor", "탐색센서2")),
        item(3L, "entity_extraction", untypedEntity("Place", "송도 창고")));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(SENSOR_MISSING, SENSOR_MISSING, null);
    verify(elementRepository, Mockito.times(1)).findTypeNames(5L);
  }

  @Test
  void list_checkTargets_entityWithoutTypeId_typeMissingAndNameTooLong_typeReasonFirst() {
    pending(item(1L, "entity_extraction", untypedEntity("Sensor", "가".repeat(501))));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo(SENSOR_MISSING);
  }

  // 승인(ai-agent)은 타입 이름을 정확히 비교하므로 대소문자·공백만 달라도 막아야 한다.
  @Test
  void list_checkTargets_entityWithoutTypeId_caseOrSpaceDiffers_blocked() {
    pending(
        item(1L, "entity_extraction", untypedEntity("place", "송도 창고")),
        item(2L, "entity_extraction", untypedEntity("Place ", "송도 창고")));
    placeOnlyOntology();

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(
            "지식 모델에서 「place」 타입 정의가 바뀌었거나 삭제되었습니다", "지식 모델에서 「Place 」 타입 정의가 바뀌었거나 삭제되었습니다");
  }

  // ── WD-1773 관계 id 없는 관계 항목의 판정 ─────────────────────────────

  private static final String CONNECTED_MISSING = "지식 모델에서 「CONNECTED」 관계 정의가 바뀌었거나 삭제되었습니다";

  /** 관계 id 없이 저장된 관계 항목 payload — REL 에서 관계 이름만 바꾼다. */
  private static String idlessRelation(String relType) {
    return REL.replace("\"NEAR\"", "\"" + relType + "\"");
  }

  @Test
  void list_checkTargets_relationWithoutId_nameMissing_blocked() {
    pending(item(1L, "relation_extraction", idlessRelation("CONNECTED")));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo(CONNECTED_MISSING);
    // 정의가 없으면 노드 존재는 묻지 않는다 — 정의 사유가 먼저다.
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_relationWithoutId_nameExists_checksTargets() {
    pending(item(1L, "relation_extraction", idlessRelation("NEAR")));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
    verify(mutationClient).checkTargets(any());
  }

  @Test
  void list_checkTargets_relationWithoutId_blankName_checksTargets() {
    pending(
        item(1L, "relation_extraction", idlessRelation("")),
        item(2L, "relation_extraction", idlessRelation(" ")));

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(null, null);
    verify(mutationClient).checkTargets(any());
    verify(elementRepository, never()).findRelationNames(anyLong());
  }

  // 승인(ai-agent)은 관계 이름을 정확히 비교하므로 대소문자·공백만 달라도 막아야 한다.
  @Test
  void list_checkTargets_relationWithoutId_caseOrSpaceDiffers_blocked() {
    pending(
        item(1L, "relation_extraction", idlessRelation("near")),
        item(2L, "relation_extraction", idlessRelation("NEAR ")));

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(
            "지식 모델에서 「near」 관계 정의가 바뀌었거나 삭제되었습니다", "지식 모델에서 「NEAR 」 관계 정의가 바뀌었거나 삭제되었습니다");
  }

  @Test
  void list_checkTargets_relationsWithoutId_readNamesOnce() {
    pending(
        item(1L, "relation_extraction", idlessRelation("CONNECTED")),
        item(2L, "relation_extraction", idlessRelation("CONNECTED")),
        item(3L, "relation_extraction", idlessRelation("NEAR")));

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(CONNECTED_MISSING, CONNECTED_MISSING, null);
    verify(elementRepository, Mockito.times(1)).findRelationNames(5L);
  }

  // 관계 id 가 있으면 id 로만 본다 — 이름이 바뀌었어도 승인이 새 이름으로 적재한다.
  @Test
  void list_checkTargets_relationWithId_doesNotReadNames() {
    pending(
        item(
            1L,
            "relation_extraction",
            "{\"relationId\":8," + idlessRelation("CONNECTED").substring(1)));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn("NEW");

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
    verify(elementRepository, never()).findRelationNames(anyLong());
  }

  // ── WD-1797 관계 id 없는 항목의 타입 조합 판정 ─────────────────────────

  private static final String TRIPLE_MISSING =
      "지식 모델에서 「Place → NEAR → Agency」 관계 정의가 바뀌었거나 삭제되었습니다";

  /** 대상 확인 결과에 허용되지 않는 타입 조합(Place → Agency)을 실어 돌려주게 한다. */
  private void disallowed(List<String> missingKeys) {
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                new GraphMutationClient.TargetCheckResult(
                    "1",
                    missingKeys,
                    List.of(),
                    List.of(),
                    new GraphMutationClient.DisallowedRelation("Place", "Agency"))));
  }

  @Test
  void list_checkTargets_relationWithoutId_sendsRelation() {
    pending(item(1L, "relation_extraction", REL));

    service.list("pending", null, null, null, true);

    assertThat(capturedRequests())
        .singleElement()
        .satisfies(
            req -> {
              assertThat(req.keys()).containsExactly("1:대구 서구", "2:대구 동구");
              assertThat(req.relation())
                  .isEqualTo(new GraphMutationClient.RelationCheck("1:대구 서구", "NEAR", "2:대구 동구"));
            });
  }

  @Test
  void list_checkTargets_relationWithId_sendsNoRelation() {
    pending(item(1L, "relation_extraction", "{\"relationId\":8," + REL.substring(1)));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn("NEAR");

    service.list("pending", null, null, null, true);

    assertThat(capturedRequests())
        .singleElement()
        .satisfies(r -> assertThat(r.relation()).isNull());
  }

  // 빈 관계 이름은 ai-agent 가 400 으로 거부한다 — 관계만 빼고 노드 확인은 계속 맡긴다.
  @Test
  void list_checkTargets_blankRelType_sendsNoRelation() {
    pending(
        item(1L, "relation_extraction", idlessRelation("")),
        item(2L, "relation_extraction", idlessRelation(" ")));

    service.list("pending", null, null, null, true);

    assertThat(capturedRequests()).hasSize(2).allSatisfy(r -> assertThat(r.relation()).isNull());
  }

  @Test
  void list_checkTargets_overlongRelType_sendsNoRelation() {
    String longName = "R".repeat(4097);
    pending(item(1L, "relation_extraction", idlessRelation(longName)));
    // 이름 확인을 통과해야 대상 확인까지 간다.
    when(elementRepository.findRelationNames(5L)).thenReturn(List.of(longName));

    service.list("pending", null, null, null, true);

    assertThat(capturedRequests())
        .singleElement()
        .satisfies(r -> assertThat(r.relation()).isNull());
  }

  @Test
  void list_checkTargets_disallowedRelation_blocked() {
    pending(item(1L, "relation_extraction", REL));
    disallowed(List.of());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo(TRIPLE_MISSING);
  }

  @Test
  void list_checkTargets_missingNodeAndDisallowedRelation_nodeReasonFirst() {
    pending(item(1L, "relation_extraction", REL));
    disallowed(List.of("2:대구 동구"));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("그래프에 「대구 동구」 노드가 없습니다");
  }

  @Test
  void list_checkTargets_waitingEntityAndDisallowedRelation_waitingReasonFirst() {
    pending(item(1L, "relation_extraction", REL));
    pendingEntities(
        item(
            2L,
            "entity_extraction",
            "{\"entityType\":\"Region\",\"entityTypeId\":2,\"name\":\"대구 동구\"}"));
    when(elementRepository.findTypeName(5L, 2L)).thenReturn("Region");
    disallowed(List.of("2:대구 동구"));

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("대기 중인 엔티티 「대구 동구」 항목을 먼저 승인하세요");
  }

  // ── WD-1814 승인 409(온톨로지 위반)도 목록 사유로 안내 ────────────────────

  private static final String CONFORMANCE_MESSAGE =
      "지식 모델이 허용하지 않는 관계라 적재할 수 없습니다(Place -NEAR-> Agency). 거부로 정리해 주세요.";

  /** 1번 항목(payload)을 승인하면 ai-agent 가 관계 적재를 온톨로지 위반으로 거절하게 한다. */
  private void conformanceOnAddRelation(ReviewItemRecord row) {
    when(repo.findById(1L)).thenReturn(Optional.of(row));
    Mockito.doThrow(new GraphMutationClient.GraphConformanceException(CONFORMANCE_MESSAGE))
        .when(mutationClient)
        .addRelation(any(), any(), any(), any(), any());
  }

  @Test
  void approve_conformance_usesListReason() {
    bound();
    conformanceOnAddRelation(item(1L, "relation_extraction", REL));
    disallowed(List.of());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage(TRIPLE_MISSING + ". 거부로 정리해 주세요.");
    verify(repo, never()).updateStatus(anyLong(), eq("approved"), anyLong());
  }

  @Test
  void approve_conformance_recheckFails_keepsAgentMessage() {
    bound();
    conformanceOnAddRelation(item(1L, "relation_extraction", REL));
    when(mutationClient.checkTargets(any())).thenThrow(new RuntimeException("down"));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage(CONFORMANCE_MESSAGE);
  }

  // 관계 id 가 있는 항목은 목록 판정이 조합을 보지 않아 사유가 없다 — 「노드가 없습니다」로 지어내지 않는다.
  @Test
  void approve_conformance_noReason_keepsAgentMessage() {
    bound();
    conformanceOnAddRelation(
        item(1L, "relation_extraction", "{\"relationId\":8," + REL.substring(1)));
    when(elementRepository.findRelationName(5L, 8L)).thenReturn("NEAR");
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage(CONFORMANCE_MESSAGE);
  }

  // 승인하는 사이에 온톨로지 연결이 풀리면 연결부터 안내하고 거부를 권하지 않는다.
  @Test
  void approve_conformance_unbound_noRejectHint() {
    conformanceOnAddRelation(item(1L, "relation_extraction", REL, 99L, "미연결데이터셋"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("은(는) 지식 모델에 연결되어 있지 않습니다")
        .hasMessageNotContaining("거부");
  }

  // 동의어 병합의 「타입 없음」 위반도 같은 길을 탄다.
  @Test
  void approve_conformance_synonymType_usesListReason() {
    bound();
    when(repo.findById(1L)).thenReturn(Optional.of(item(1L, "synonym_merge", SYN)));
    Mockito.doThrow(new GraphMutationClient.GraphConformanceException("타입이 없습니다"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());
    when(mutationClient.checkTargets(any()))
        .thenReturn(List.of(missing(1L, List.of(), List.of(), List.of("Place"))));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("지식 모델에서 「Place」 타입 정의가 바뀌었거나 삭제되었습니다. 거부로 정리해 주세요.");
    verify(repo, never()).updateStatus(anyLong(), eq("approved"), anyLong());
  }

  // 타입 id 없는 엔티티의 「타입 없음」 위반도 같은 길을 탄다.
  @Test
  void approve_conformance_entityType_usesListReason() {
    bound();
    when(repo.findById(1L))
        .thenReturn(
            Optional.of(
                item(1L, "entity_extraction", "{\"entityType\":\"Place\",\"name\":\"대구 서구\"}")));
    when(elementRepository.findTypeNames(5L)).thenReturn(List.of("Agency"));
    Mockito.doThrow(new GraphMutationClient.GraphConformanceException("타입이 없습니다"))
        .when(mutationClient)
        .addEntity(any(), any(), any(), any(), any(), any(), any());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("지식 모델에서 「Place」 타입 정의가 바뀌었거나 삭제되었습니다. 거부로 정리해 주세요.");
  }

  // ── WD-1913 검수 병합으로 관계의 양 끝이 한 노드가 된 항목 ────────────────

  /** 1번 항목의 두 끝이 병합으로 모였다는 판정 — 타입 조합 판정(triple)과 없는 key 는 테스트가 고른다. */
  private void collapsed(List<String> missingKeys, GraphMutationClient.DisallowedRelation triple) {
    when(mutationClient.checkTargets(any()))
        .thenReturn(
            List.of(
                new GraphMutationClient.TargetCheckResult(
                    "1", missingKeys, List.of(), List.of(), triple, true)));
  }

  private String collapsedReason(String payload) {
    pending(item(1L, "relation_extraction", payload));
    return service.list("pending", null, null, null, true).get(0).blockedReason();
  }

  private static final String REL_MERGED =
      "{\"subjectKey\":\"1:한국전력\",\"relType\":\"NEAR\",\"objectKey\":\"1:한국전력공사\","
          + "\"subjectName\":\"한국전력\",\"objectName\":\"한국전력공사\"}";

  @Test
  @DisplayName("병합으로 양 끝이 한 노드가 된 관계는 처리 불가 사유를 보인다(WD-1913)")
  void list_checkTargets_collapsedKeys_blocked() {
    collapsed(List.of(), null);

    assertThat(collapsedReason(REL_MERGED))
        .isEqualTo("「한국전력」·「한국전력공사」이(가) 검수에서 한 엔티티로 합쳐져 관계를 만들 수 없습니다");
  }

  @Test
  @DisplayName("payload 에 이름이 없으면 key 의 이름 부분으로 사유를 쓴다(WD-1913)")
  void list_checkTargets_collapsedKeys_withoutNames_usesKeyNamePart() {
    collapsed(List.of(), null);

    assertThat(
            collapsedReason(
                "{\"subjectKey\":\"1:한전\",\"relType\":\"NEAR\",\"objectKey\":\"1:한국전력\"}"))
        .isEqualTo("「한전」·「한국전력」이(가) 검수에서 한 엔티티로 합쳐져 관계를 만들 수 없습니다");
  }

  // 순서: 노드 부재 → 병합 → 타입 조합
  @Test
  @DisplayName("노드 부재와 겹치면 노드 부재 사유가 먼저다(WD-1913)")
  void list_checkTargets_collapsedKeysAndMissingNode_nodeReasonFirst() {
    collapsed(List.of("1:한국전력공사"), null);

    assertThat(collapsedReason(REL_MERGED)).isEqualTo("그래프에 「한국전력공사」 노드가 없습니다");
  }

  @Test
  @DisplayName("타입 조합 위반과 겹치면 병합 사유가 먼저다(WD-1913)")
  void list_checkTargets_collapsedKeysAndDisallowedRelation_collapsedReasonFirst() {
    collapsed(List.of(), new GraphMutationClient.DisallowedRelation("A", "B"));

    assertThat(collapsedReason(REL_MERGED)).contains("한 엔티티로 합쳐져");
  }

  // ── WD-1770 온톨로지 미연결 데이터셋 ─────────────────────────────────────

  private static final String UNBOUND_REASON =
      "「미연결데이터셋」 데이터셋(번호 99)은(는) 지식 모델에 연결되어 있지 않습니다. 데이터셋 상세 화면의 「지식 모델 연결」에서 먼저 지식 모델을 연결하세요.";

  // 미연결이면 네 종류 모두 승인이 409 이므로 목록에서 처리 불가로 알리고, 그래프는 묻지 않는다.
  @Test
  void list_checkTargets_unboundDataset_allTypesBlocked() {
    pending(
        item(1L, "synonym_merge", SYN, 99L, "미연결데이터셋"),
        item(2L, "property_normalization", PROP, 99L, "미연결데이터셋"),
        item(3L, "entity_extraction", entityPayload("송도 창고"), 99L, "미연결데이터셋"),
        item(4L, "relation_extraction", REL, 99L, "미연결데이터셋"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    var res = service.list("pending", null, null, null, true);

    assertThat(res).hasSize(4).extracting(r -> r.blockedReason()).containsOnly(UNBOUND_REASON);
    verify(mutationClient, never()).checkTargets(any());
  }

  // 데이터셋 이름을 읽지 못하면 번호로 안내한다.
  @Test
  void list_checkTargets_unboundDataset_withoutName_usesNumber() {
    pending(item(1L, "synonym_merge", SYN, 99L, null), item(2L, "synonym_merge", SYN, 99L, "  "));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    var res = service.list("pending", null, null, null, true);

    assertThat(res)
        .hasSize(2)
        .allSatisfy(
            r ->
                assertThat(r.blockedReason())
                    .startsWith("데이터셋 99")
                    .endsWith(UNBOUND_REASON.substring(UNBOUND_REASON.indexOf("은(는)"))));
  }

  @Test
  void list_checkTargets_unboundAndBoundMixed_onlyBoundAsked() {
    pending(
        item(1L, "synonym_merge", SYN, 99L, "미연결데이터셋"),
        item(2L, "synonym_merge", SYN, 77L, "연결데이터셋"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());
    when(datasetOntologyRepository.findOntologyIdByDataset(77L)).thenReturn(Optional.of(6L));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    var res = service.list("pending", null, null, null, true);

    assertThat(res.get(0).blockedReason()).isEqualTo(UNBOUND_REASON);
    assertThat(res.get(1).blockedReason()).isNull();
    assertThat(capturedRequests())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("2");
  }

  // 승인은 연결 여부에서 먼저 거절되므로 이름 길이보다 미연결 사유가 먼저다.
  @Test
  void list_checkTargets_unboundEntityNameTooLong_unboundReasonFirst() {
    pending(item(1L, "entity_extraction", entityPayload("가".repeat(501)), 99L, "미연결데이터셋"));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo(UNBOUND_REASON);
  }

  // 연결하면 처리할 수 있으므로 거부를 권하지 않는다.
  @Test
  void approve_targetMissing409_datasetUnbound_noRejectHint() {
    when(repo.findById(1L)).thenReturn(Optional.of(item(1L, "synonym_merge", SYN, 99L, "미연결데이터셋")));
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.empty());
    Mockito.doThrow(new GraphMutationClient.GraphTargetMissingException("key=1:x"))
        .when(mutationClient)
        .mergeEntities(any(), any(), any(), any());

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage(UNBOUND_REASON)
        .hasMessageNotContaining("거부");
  }

  @Test
  @DisplayName("정리는 데이터셋 잠금 → 대기 항목 → 문서 상태 → 청크 순서로 읽는다 — 뒤에 생긴 청크를 근거로 단 항목을 지우지 않게(WD-1764)")
  void cleanupLostEvidence_readsPendingItemsBeforeChunks() {
    service.cleanupLostEvidence(99L, List.of());

    var inOrder = Mockito.inOrder(datasetWriteLock, repo, documentFileRepository, chunkRepository);
    inOrder.verify(datasetWriteLock).lockForDataWrite(99L);
    inOrder.verify(repo).findPendingByDataset(99L);
    inOrder.verify(documentFileRepository).findByDataset(99L);
    inOrder.verify(chunkRepository).findChunkIdsByDataset(99L);
  }

  @Test
  @DisplayName("정리할 데이터셋 행이 없으면(삭제됨) 404 이고 아무것도 지우지 않는다(WD-1819)")
  void cleanupLostEvidence_datasetGone_throwsAndDeletesNothing() {
    when(datasetWriteLock.lockForDataWrite(99L)).thenThrow(new DatasetNotFoundException());

    assertThatThrownBy(() -> service.cleanupLostEvidence(99L, List.of()))
        .isInstanceOf(DatasetNotFoundException.class);
    // 잠금에서 멈춰 대기 항목을 읽지도 않는다 — 지울 대상을 고르는 단계까지 가지 않는다.
    verify(repo, never()).findPendingByDataset(anyLong());
  }

  // ── WD-1920 속성 검수: 등록 뒤 바뀐 속성 이름 ─────────────────────────

  @Test
  void recordPendingProperty_storesPropertyId() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Incident", "피해액", "number", "약 3천만", null, null, 8L);

    var payload = capturedPropertyPayload();
    assertThat(payload.path("propertyId").isIntegralNumber()).isTrue();
    assertThat(payload.path("propertyId").asLong()).isEqualTo(8L);
  }

  @Test
  void recordPendingProperty_nullPropertyId_omitsField() throws Exception {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Incident", "피해액", "number", "약 3천만", null, null, null);

    assertThat(capturedPropertyPayload().has("propertyId")).isFalse();
  }

  @Test
  void recordPendingProperty_withId_dedupesByIdNotName() {
    // 이름이 바뀌어도 같은 속성이면 같은 키, 같은 이름이라도 다른 속성(맞바꿈·다시 만듦)이면 다른 키다.
    registerProperty("피해액", 8L);
    registerProperty("손해액", 8L);
    registerProperty("피해액", 9L);

    assertThat(registeredPropertyKeys(3)).containsExactly("3:화재|id:8", "3:화재|id:8", "3:화재|id:9");
  }

  @Test
  void recordPendingProperty_withId_keepsNameKeyOfIdlessItem() {
    // id 없이 저장된 옛 항목(결정된 것 포함)이 있으면 같은 이름 키를 써서 다시 등록되지 않게 한다.
    existingByNameKey(IDLESS);
    registerProperty("피해액", 8L);

    assertThat(registeredPropertyKeys(1)).containsExactly("3:화재|피해액");
  }

  @Test
  void recordPendingProperty_nameKeyRowWithId_reusedOnlyBySameProperty() {
    // 근거를 잃은 옛 항목이 새 등록으로 바뀌면 이름 키 행에도 id 가 실린다 — 그 속성만 그 키를 이어 쓴다.
    existingByNameKey(RENAMED);
    registerProperty("피해액", 8L);
    registerProperty("피해액", 12L);

    assertThat(registeredPropertyKeys(2)).containsExactly("3:화재|피해액", "3:화재|id:12");
  }

  /** 이름 키(entityKey|속성 이름)로 저장된 항목이 데이터셋 99 에 있다고 둔다. */
  private void existingByNameKey(String payload) {
    when(repo.findByKey("property_normalization", "3:화재|피해액", 99L))
        .thenReturn(Optional.of(record("property_normalization", 99L, payload)));
  }

  @Test
  @DisplayName("근거를 잃은 옛 이름 키 항목은 새 등록으로 바뀔 때 속성 id 키로 옮겨진다(WD-1920 리뷰 후속)")
  void recordPendingProperty_replacingLostNameKeyRow_movesToIdKey() {
    existingByNameKey(IDLESS);
    when(repo.findPendingByKey("property_normalization", "3:화재|피해액", 99L))
        .thenReturn(Optional.of(record("property_normalization", 99L, IDLESS)));
    when(repo.deletePending(1L)).thenReturn(true);

    registerProperty("피해액", 8L);

    verify(repo).deletePending(1L);
    // 옮겨졌으므로 이름을 바꾼 뒤의 적재도 같은 id 키로 이 항목을 만난다.
    assertThat(registeredPropertyKeys(1)).containsExactly("3:화재|id:8");
  }

  @Test
  @DisplayName("옮겨 갈 id 키에도 근거를 잃은 대기 항목이 있으면 함께 지워 새 근거를 남긴다(WD-1920 리뷰 후속)")
  void recordPendingProperty_movingToIdKey_dropsLostIdKeyRowToo() {
    existingByNameKey(IDLESS);
    when(repo.findPendingByKey("property_normalization", "3:화재|피해액", 99L))
        .thenReturn(Optional.of(record("property_normalization", 99L, IDLESS)));
    when(repo.findPendingByKey("property_normalization", "3:화재|id:8", 99L))
        .thenReturn(Optional.of(item(2L, "property_normalization", RENAMED)));
    when(repo.deletePending(anyLong())).thenReturn(true);

    registerProperty("피해액", 8L);

    verify(repo).deletePending(1L);
    verify(repo).deletePending(2L);
    assertThat(registeredPropertyKeys(1)).containsExactly("3:화재|id:8");
  }

  @Test
  @DisplayName("바꾸려는 사이 옛 항목이 처리됐으면 이름 키를 그대로 써서 다시 올라오지 않는다(WD-1920 리뷰 후속)")
  void recordPendingProperty_nameKeyRowDecidedMeanwhile_keepsNameKey() {
    existingByNameKey(IDLESS);
    when(repo.findPendingByKey("property_normalization", "3:화재|피해액", 99L))
        .thenReturn(Optional.of(record("property_normalization", 99L, IDLESS)));
    when(repo.deletePending(1L)).thenReturn(false);

    registerProperty("피해액", 8L);

    assertThat(registeredPropertyKeys(1)).containsExactly("3:화재|피해액");
  }

  private void registerProperty(String name, Long propertyId) {
    service.recordPendingProperty(
        99L, 10L, "3:화재", "Incident", name, "number", "약 3천만", null, null, propertyId);
  }

  private List<String> registeredPropertyKeys(int times) {
    ArgumentCaptor<String> key = ArgumentCaptor.forClass(String.class);
    verify(repo, Mockito.times(times))
        .upsertPending(
            eq("property_normalization"), key.capture(), eq(99L), any(), any(), any(), any());
    return key.getAllValues();
  }

  private tools.jackson.databind.JsonNode capturedPropertyPayload() throws Exception {
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo)
        .upsertPending(
            eq("property_normalization"), any(), eq(99L), any(), any(), any(), payload.capture());
    return JsonMapper.builderWithJackson2Defaults().build().readTree(payload.getValue());
  }

  /** 속성 검수 항목 payload — propertyIdJson 은 `"propertyId":8,` 또는 빈 문자열(옛 항목). */
  private static String propertyPayload(String key, String name, String propertyIdJson) {
    return "{\"entityKey\":\""
        + key
        + "\",\"entityType\":\"Incident\",\"propertyName\":\""
        + name
        + "\","
        + propertyIdJson
        + "\"dataType\":\"number\"}";
  }

  private static final String RENAMED = propertyPayload("3:화재", "피해액", "\"propertyId\":8,");
  private static final String IDLESS = propertyPayload("3:화재", "피해액", "");

  /** 단위 없는 숫자 속성 정의. */
  private static OntologyResponse.Property number(long id, String name) {
    return new OntologyResponse.Property(name, "", "number", null, id);
  }

  /** 데이터셋 99 를 온톨로지 5 에 연결하고 타입 3 을 Incident 로 둔다. */
  private void incidentType() {
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn("Incident");
  }

  private void found(long id, String payload) {
    when(repo.findById(id)).thenReturn(Optional.of(record("property_normalization", 99L, payload)));
  }

  // ---- 엔티티 승인의 속성 이름(WD-1922) — 검수 대기 중 속성 이름이 바뀌거나 지워진 경우 ----

  /** 관계 id 는 있을 때만 저장한다 — 없는 항목은 옛 모양 그대로다. */
  @Test
  void recordPendingEntity_storesRelationIdOnlyWhenPresent() {
    service.recordPendingEntity(
        99L,
        "Cause",
        "노후배선",
        null,
        List.of(10L),
        0.3,
        "추론",
        List.of(
            new EntityRelationRef("CAUSED_BY", "out", "3:과부하", 11L),
            new EntityRelationRef("LOCATED_IN", "out", "4:창고", null)),
        null,
        null);

    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), any(), any(), any(), any(), payload.capture());
    var relations = JsonMapper.builder().build().readTree(payload.getValue()).path("relations");
    assertThat(relations.get(0).path("relationId").asLong()).isEqualTo(11L);
    assertThat(relations.get(1).has("relationId")).isFalse();
  }

  /** 관계 둘(id 11·id 없음)이 딸린 보류 엔티티 항목 — typeIdJson 은 `"entityTypeId":3,` 또는 빈 문자열. */
  private void foundEntityWithRelations(String typeIdJson) {
    String payload =
        "{\"entityType\":\"Incident\","
            + typeIdJson
            + "\"name\":\"화재\",\"sourceChunkIds\":[10],\"relations\":["
            + "{\"relType\":\"옛관계\",\"direction\":\"out\",\"otherKey\":\"3:과부하\",\"relationId\":11},"
            + "{\"relType\":\"LOCATED_IN\",\"direction\":\"out\",\"otherKey\":\"4:창고\"}]}";
    when(repo.findById(1L)).thenReturn(Optional.of(record("entity_extraction", 99L, payload)));
  }

  @SuppressWarnings("unchecked")
  private List<String> approvedRelationTypes() {
    service.approve(1L, null, null, 1L);

    ArgumentCaptor<List<GraphMutationClient.RelationRef>> rels =
        ArgumentCaptor.forClass(List.class);
    verify(mutationClient)
        .addEntity(eq("Incident"), eq("화재"), any(), any(), rels.capture(), eq(99L), any());
    return rels.getValue().stream().map(GraphMutationClient.RelationRef::relType).toList();
  }

  /** 대기 중 관계 이름이 바뀌면 지금 이름으로 싣고, id 없는 관계는 저장 이름을 쓴다. */
  @Test
  void approve_entity_renamedRelation_usesCurrentName() {
    incidentType();
    when(elementRepository.findRelationName(5L, 11L)).thenReturn("새관계");
    foundEntityWithRelations("\"entityTypeId\":3,");

    assertThat(approvedRelationTypes()).containsExactly("새관계", "LOCATED_IN");
  }

  /** 지워진 관계는 그 관계만 빼고 승인한다. */
  @Test
  void approve_entity_deletedRelation_dropsOnlyThatRelation() {
    incidentType();
    foundEntityWithRelations("\"entityTypeId\":3,");

    assertThat(approvedRelationTypes()).containsExactly("LOCATED_IN");
    verify(repo).updateStatus(1L, "approved", 1L);
  }

  /** 타입 id 가 없는 항목도 관계는 id 로 찾는다. */
  @Test
  void approve_entity_withoutTypeId_stillResolvesRelationById() {
    incidentType();
    when(elementRepository.findRelationName(5L, 11L)).thenReturn("새관계");
    foundEntityWithRelations("");

    assertThat(approvedRelationTypes()).containsExactly("새관계", "LOCATED_IN");
  }

  /** id 로 지금 이름을 찾은 속성만 ai-agent 검사 대상으로 보낸다. */
  @Test
  void approve_entity_sendsOnlyIdResolvedProperties() {
    currentProperties(number(7L, "손해액"));
    foundEntity("{\"피해액\":1000,\"면적\":30}", "{\"피해액\":7}");

    service.approve(1L, null, null, 1L);

    verify(mutationClient)
        .addEntity(eq("Incident"), eq("화재"), any(), any(), any(), eq(99L), eq(Map.of("손해액", 7L)));
  }

  /** ai-agent 가 거절하면 항목은 대기로 남는다. */
  @Test
  void approve_entity_rejectedByAgent_staysPending() {
    currentProperties(number(7L, "손해액"));
    foundEntity("{\"피해액\":1000}", "{\"피해액\":7}");
    when(mutationClient.addEntity(any(), any(), any(), any(), any(), any(), any()))
        .thenThrow(new IllegalStateException("속성이 바뀌어 적재할 수 없습니다"));

    assertThatThrownBy(() -> service.approve(1L, null, null, 1L))
        .isInstanceOf(IllegalStateException.class);
    verify(repo, never()).updateStatus(anyLong(), any(), anyLong());
  }

  /** 타입 3(Incident) 의 보류 엔티티 항목 — propertiesJson·propertyIdsJson 은 payload 에 그대로 넣는다. */
  private void foundEntity(String propertiesJson, String propertyIdsJson) {
    String payload =
        "{\"entityType\":\"Incident\",\"entityTypeId\":3,\"name\":\"화재\",\"properties\":"
            + propertiesJson
            + (propertyIdsJson == null ? "" : ",\"propertyIds\":" + propertyIdsJson)
            + ",\"sourceChunkIds\":[10],\"relations\":[]}";
    when(repo.findById(1L)).thenReturn(Optional.of(record("entity_extraction", 99L, payload)));
  }

  /** 승인하면 addEntity 에 넘어간 properties 가 expectedJson 과 정확히 같고 approved 가 된다. */
  private void assertEntityApprovedWith(String expectedJson) {
    service.approve(1L, null, null, 1L);

    ArgumentCaptor<JsonNode> props = ArgumentCaptor.forClass(JsonNode.class);
    verify(mutationClient)
        .addEntity(
            eq("Incident"), eq("화재"), props.capture(), eq(List.of(10L)), any(), eq(99L), any());
    assertThat(props.getValue()).isEqualTo(JsonMapper.builder().build().readTree(expectedJson));
    verify(repo).updateStatus(1L, "approved", 1L);
  }

  private void currentProperties(OntologyResponse.Property... props) {
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(props));
  }

  @Test
  void approve_entity_renamedProperty_usesCurrentName() {
    currentProperties(number(7L, "손해액"));
    foundEntity("{\"피해액\":1000}", "{\"피해액\":7}");

    assertEntityApprovedWith("{\"손해액\":1000}");
  }

  @Test
  void approve_entity_swappedPropertyNames_followsEachId() {
    currentProperties(number(7L, "복구비"), number(8L, "피해액"));
    foundEntity("{\"피해액\":1,\"복구비\":2}", "{\"피해액\":7,\"복구비\":8}");

    assertEntityApprovedWith("{\"복구비\":1,\"피해액\":2}");
  }

  @Test
  void approve_entity_deletedProperty_dropsValueAndSucceeds() {
    currentProperties();
    foundEntity("{\"층수\":3}", "{\"층수\":9}");

    assertEntityApprovedWith("{}");
  }

  @Test
  void approve_entity_recreatedSameName_doesNotReceiveOldValue() {
    currentProperties(number(12L, "층수"));
    foundEntity("{\"층수\":3}", "{\"층수\":9}");

    assertEntityApprovedWith("{}");
  }

  @Test
  void approve_entity_collision_idResolvedValueWins() {
    currentProperties(number(7L, "손해액"));
    // id 없는 키를 뒤에 둔다 — 순서대로 덮어쓰는 구현이면 실패한다.
    foundEntity("{\"피해액\":1000,\"손해액\":5}", "{\"피해액\":7}");

    assertEntityApprovedWith("{\"손해액\":1000}");
  }

  @Test
  void approve_entity_unchangedProperties_forwardedAsStored() {
    currentProperties(number(7L, "피해액"));
    foundEntity("{\"피해액\":1000,\"용도\":\"a\"}", "{\"피해액\":7}");

    assertEntityApprovedWith("{\"피해액\":1000,\"용도\":\"a\"}");
  }

  @Test
  void approve_entity_withoutPropertyIds_forwardedAsStored() {
    incidentType();
    foundEntity("{\"용도\":\"a\"}", null);

    assertEntityApprovedWith("{\"용도\":\"a\"}");
    verify(elementRepository, never()).findProperties(anyLong());
  }

  @Test
  void approve_entity_unboundDataset_forwardsStoredProperties() {
    foundEntity("{\"피해액\":1000}", "{\"피해액\":7}");

    assertEntityApprovedWith("{\"피해액\":1000}");
    verify(elementRepository, never()).findProperties(anyLong());
  }

  /** 등록이 저장한 payload. */
  private JsonNode registeredEntityPayload(Map<String, Long> propertyIds) {
    service.recordPendingEntity(
        99L, "Cause", "노후배선", null, List.of(10L), 0.3, "추론", List.of(), 7L, propertyIds);
    ArgumentCaptor<String> payload = ArgumentCaptor.forClass(String.class);
    verify(repo).upsertPending(any(), any(), eq(99L), any(), any(), any(), payload.capture());
    return JsonMapper.builder().build().readTree(payload.getValue());
  }

  @Test
  void recordPendingEntity_payload에_propertyIds저장() {
    assertThat(registeredEntityPayload(Map.of("피해액", 7L)).path("propertyIds"))
        .isEqualTo(JsonMapper.builder().build().readTree("{\"피해액\":7}"));
  }

  @Test
  void recordPendingEntity_propertyIds가null이면_키없음() {
    assertThat(registeredEntityPayload(null).has("propertyIds")).isFalse();
  }

  @Test
  void recordPendingEntity_propertyIds가비면_키없음() {
    assertThat(registeredEntityPayload(Map.of()).has("propertyIds")).isFalse();
  }

  private void assertPropertyApproveRejected(String payload, String message) {
    found(1L, payload);

    assertThatThrownBy(() -> service.approve(1L, "30000000", null, 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage(message);

    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), anyString(), anyLong());
  }

  private void assertPropertyApprovedAs(String payload, String key, String name) {
    found(1L, payload);

    service.approve(1L, "30000000", null, 1L);

    verify(mutationClient).setProperty(key, name, "number", "30000000", 99L);
    verify(repo).updateStatus(1L, "approved", 1L);
  }

  @Test
  void approve_property_renamed_usesCurrentName() {
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "손해액")));

    assertPropertyApprovedAs(RENAMED, "3:화재", "손해액");
  }

  @Test
  void approve_property_swappedNames_followsEachId() {
    incidentType();
    when(elementRepository.findProperties(3L))
        .thenReturn(List.of(number(8L, "손해액"), number(9L, "피해액")));
    found(1L, RENAMED);
    found(2L, propertyPayload("3:화재", "손해액", "\"propertyId\":9,"));

    service.approve(1L, "1", null, 1L);
    service.approve(2L, "2", null, 1L);

    verify(mutationClient).setProperty("3:화재", "손해액", "number", "1", 99L);
    verify(mutationClient).setProperty("3:화재", "피해액", "number", "2", 99L);
  }

  @Test
  void approve_property_deletedById_isConflictAndKeepsPending() {
    incidentType();

    assertPropertyApproveRejected(RENAMED, "지식 모델에서 「피해액」 속성이 삭제되었습니다. 거부로 정리해 주세요.");
  }

  @Test
  void approve_property_withoutId_nameExists_appliesStoredName() {
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "피해액")));

    assertPropertyApprovedAs(IDLESS, "3:화재", "피해액");
  }

  @Test
  void approve_property_withoutId_nameMissing_saysChangedOrDeleted() {
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "손해액")));

    assertPropertyApproveRejected(IDLESS, "지식 모델에서 「피해액」 속성 정의가 바뀌었거나 삭제되었습니다. 거부로 정리해 주세요.");
  }

  @Test
  void approve_property_typeDeleted() {
    when(datasetOntologyRepository.findOntologyIdByDataset(99L)).thenReturn(Optional.of(5L));

    assertPropertyApproveRejected(RENAMED, "지식 모델에서 「Incident」 타입이 삭제되었습니다. 거부로 정리해 주세요.");
  }

  @Test
  void approve_property_unboundDataset_usesStoredName() {
    assertPropertyApprovedAs(RENAMED, "3:화재", "피해액");
  }

  @Test
  void approve_property_oldKeyWithoutTypeId_usesStoredName() {
    incidentType();

    assertPropertyApprovedAs(
        propertyPayload("Vehicle:x", "피해액", "\"propertyId\":8,"), "Vehicle:x", "피해액");
  }

  @Test
  void approve_property_blankValue_deletedProperty_isBadRequestFirst() {
    incidentType();
    found(1L, RENAMED);

    assertThatThrownBy(() -> service.approve(1L, "  ", null, 1L))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("정정값");
  }

  @Test
  void reject_property_deletedProperty_isAllowed() {
    incidentType();
    found(1L, RENAMED);

    service.reject(1L, 1L);

    verify(repo).updateStatus(1L, "rejected", 1L);
  }

  @Test
  void list_checkTargets_property_deletedById_blocked() {
    pending(item(1L, "property_normalization", RENAMED));
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 「피해액」 속성이 삭제되었습니다");
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_property_typeDeleted_blocked() {
    pending(item(1L, "property_normalization", RENAMED));
    when(elementRepository.findTypeName(5L, 3L)).thenReturn(null);

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason())
        .isEqualTo("지식 모델에서 「Incident」 타입이 삭제되었습니다");
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_property_withoutId_blocked_readsNamesOnce() {
    pending(item(1L, "property_normalization", IDLESS), item(2L, "property_normalization", IDLESS));
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "손해액")));

    assertThat(service.list("pending", null, null, null, true))
        .extracting(r -> r.blockedReason())
        .containsExactly(
            "지식 모델에서 「피해액」 속성 정의가 바뀌었거나 삭제되었습니다", "지식 모델에서 「피해액」 속성 정의가 바뀌었거나 삭제되었습니다");
    verify(elementRepository, Mockito.times(1)).findProperties(3L);
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_checkTargets_property_renamed_isCheckedNotBlocked() {
    pending(item(1L, "property_normalization", RENAMED));
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "손해액")));
    when(mutationClient.checkTargets(any())).thenReturn(List.of());

    assertThat(service.list("pending", null, null, null, true).get(0).blockedReason()).isNull();
    assertThat(capturedRequests())
        .extracting(GraphMutationClient.TargetCheckRequest::ref)
        .containsExactly("1");
  }

  // 등록 뒤 이름·타입·단위가 모두 바뀐 속성 — 응답과 승인이 지금 정의를 따른다(WD-1920 리뷰 후속).
  private void changedToDate() {
    incidentType();
    when(elementRepository.findProperties(3L))
        .thenReturn(List.of(new OntologyResponse.Property("발생일", "", "date", "일", 8L)));
  }

  @Test
  void approve_property_typeChanged_usesCurrentTypeAndReturnsCurrentDefinition() {
    changedToDate();
    found(1L, RENAMED);

    var res = service.approve(1L, "2026-01-05", null, 1L);

    verify(mutationClient).setProperty("3:화재", "발생일", "date", "2026-01-05", 99L);
    assertThat(res.currentProperty()).isEqualTo(new CurrentProperty("발생일", "date", "일"));
  }

  @Test
  void approve_property_storedTypeInvalid_currentTypeWins() {
    incidentType();
    when(elementRepository.findProperties(3L)).thenReturn(List.of(number(8L, "피해액")));

    assertPropertyApprovedAs(
        RENAMED.replace("\"dataType\":\"number\"", "\"dataType\":\"money\""), "3:화재", "피해액");
  }

  @Test
  void list_property_carriesCurrentDefinition_withoutTargetCheck() {
    // AI 의 승인·검수 대기 확인은 checkTargets 없이 읽는다 — 그때도 지금 정의가 실려야 한다.
    pending(
        item(1L, "property_normalization", RENAMED), item(2L, "property_normalization", IDLESS));
    changedToDate();

    var res = service.list("pending", null, null, null, false);

    assertThat(res.get(0).currentProperty()).isEqualTo(new CurrentProperty("발생일", "date", "일"));
    // id 없는 옛 항목은 그 이름의 속성이 지금 없으면 정의를 싣지 않는다(화면은 등록 때 이름을 보인다).
    assertThat(res.get(1).currentProperty()).isNull();
    verify(elementRepository, Mockito.times(1)).findProperties(3L);
    verify(mutationClient, never()).checkTargets(any());
  }

  @Test
  void list_approved_keepsRegisteredRecord() {
    changedToDate();
    when(repo.findByStatus(eq("approved"), any(), any(), any(), any()))
        .thenReturn(List.of(withStatus(item(1L, "property_normalization", RENAMED), "approved")));

    assertThat(service.list("approved", null, null, null, false).get(0).currentProperty()).isNull();
  }

  @Test
  void reject_property_returnsCurrentDefinition() {
    changedToDate();
    found(1L, RENAMED);

    assertThat(service.reject(1L, 1L).currentProperty().name()).isEqualTo("발생일");
  }

  // --- 본 정의와 지금 정의 비교(WD-1927) ---

  private static final String DEFINITION_CHANGED_AMOUNT =
      "확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「손해액」(숫자, 단위 원)입니다. 정정값을 다시 확인해 주세요.";

  /** 타입 3 의 속성 8 을 지금 정의(이름·타입·단위)로 두고 항목 1 을 대기시킨다. */
  private void currentDefinition(String name, String dataType, String unit) {
    incidentType();
    when(elementRepository.findProperties(3L))
        .thenReturn(List.of(new OntologyResponse.Property(name, "", dataType, unit, 8L)));
    found(1L, RENAMED);
  }

  // 정의 변경 409 는 기계용 코드를 싣는다 — AI 승인 도구가 이 409 만 가려낸다(WD-1935).
  private void assertShownRejected(CurrentProperty shown, String message) {
    assertThatThrownBy(() -> service.approve(1L, "3000", shown, 1L))
        .isInstanceOfSatisfying(
            ReviewPropertyChangedException.class,
            e -> {
              assertThat(e.status()).isEqualTo(HttpStatus.CONFLICT);
              assertThat(e.code()).isEqualTo("REVIEW_PROPERTY_CHANGED");
            })
        .hasMessage(message);

    assertNothingSaved();
  }

  private void assertNothingSaved() {
    verify(mutationClient, never()).setProperty(any(), any(), any(), any(), any());
    verify(repo, never()).updateStatus(anyLong(), anyString(), anyLong());
  }

  private void assertShownSaved(CurrentProperty shown, String name, String dataType) {
    service.approve(1L, "3000", shown, 1L);

    verify(mutationClient).setProperty("3:화재", name, dataType, "3000", 99L);
    verify(repo).updateStatus(1L, "approved", 1L);
  }

  @ParameterizedTest
  @CsvSource(
      value = {"피해액,number,원", "손해액,number,만원", "손해액,number,null", "손해액,date,원"},
      nullValues = "null")
  void approve_property_shownDefinitionChanged_isRejected(
      String name, String dataType, String unit) {
    currentDefinition("손해액", "number", "원");

    assertShownRejected(new CurrentProperty(name, dataType, unit), DEFINITION_CHANGED_AMOUNT);
  }

  @Test
  void approve_property_shownDefinitionSame_isSaved() {
    currentDefinition("손해액", "number", "원");

    assertShownSaved(new CurrentProperty("손해액", "number", " 원 "), "손해액", "number");
  }

  @Test
  void approve_property_unitBlankEqualsNull() {
    currentDefinition("손해액", "number", null);

    assertShownSaved(new CurrentProperty("손해액", "number", ""), "손해액", "number");
  }

  @Test
  void approve_property_unitIgnoredWhenNotNumber() {
    currentDefinition("발생일", "date", "일");

    assertShownSaved(new CurrentProperty("발생일", "date", null), "발생일", "date");
  }

  @Test
  void approve_property_nonNumberChanged_messageOmitsUnit() {
    currentDefinition("발생일", "date", "일");

    assertShownRejected(
        new CurrentProperty("손해액", "number", "만원"),
        "확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「발생일」(날짜)입니다. 정정값을 다시 확인해 주세요.");
  }

  // 옛 형식 키는 지금 정의를 찾지 못해 등록 때 값(대문자 타입 포함)과 비교한다.
  private static final String LEGACY =
      propertyPayload("Incident:화재", "피해액", "").replace("\"number\"", "\"NUMBER\"");

  @Test
  void approve_property_legacyKey_comparesStoredDefinition() {
    incidentType();
    found(1L, LEGACY);

    service.approve(1L, "3000", new CurrentProperty("피해액", "number", null), 1L);

    verify(mutationClient).setProperty("Incident:화재", "피해액", "number", "3000", 99L);
  }

  @Test
  void approve_property_legacyKey_shownNameDiffers_isRejected() {
    incidentType();
    found(1L, LEGACY);

    assertShownRejected(
        new CurrentProperty("손해액", "number", null),
        "확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「피해액」(숫자)입니다. 정정값을 다시 확인해 주세요.");
  }

  // 타입이 빠진 옛 항목은 화면도 타입 없이 보낸다 — 「정의가 바뀌었다」가 아니라 거부하라는 안내여야 한다.
  @Test
  void approve_property_legacyWithoutDataType_keepsRejectGuidance() {
    incidentType();
    found(1L, LEGACY.replace(",\"dataType\":\"NUMBER\"", ""));

    assertThatThrownBy(
            () -> service.approve(1L, "3000", new CurrentProperty("피해액", null, null), 1L))
        .hasMessageContaining("이 검수 항목의 데이터 타입(dataType=")
        .hasMessageContaining("거부");
  }

  @Test
  void approve_property_deletedProperty_winsOverShownMismatch() {
    incidentType();
    found(1L, RENAMED);

    // 속성 삭제는 정의 변경이 아니라 코드를 싣지 않는다(WD-1935).
    assertThatThrownBy(
            () -> service.approve(1L, "3000", new CurrentProperty("손해액", "number", "원"), 1L))
        .isInstanceOf(IllegalStateException.class)
        .hasMessage("지식 모델에서 「피해액」 속성이 삭제되었습니다. 거부로 정리해 주세요.");

    assertNothingSaved();
  }

  @Test
  void approve_property_unboundOntology_skipsComparison() {
    found(1L, RENAMED);

    assertShownSaved(new CurrentProperty("손해액", "text", null), "피해액", "number");
  }

  @Test
  void approve_synonym_ignoresShownProperty() {
    when(repo.findById(1L))
        .thenReturn(
            Optional.of(
                record(
                    "synonym_merge",
                    99L,
                    "{\"entityType\":\"Cause\",\"nameA\":\"a\",\"nameB\":\"b\"}")));

    service.approve(1L, null, new CurrentProperty("손해액", "number", "원"), 1L);

    verify(mutationClient).mergeEntities("Cause", "a", "b", 99L);
    verify(repo).updateStatus(1L, "approved", 1L);
  }

  // --- helpers ---
  private static ReviewItemRecord record(String itemType, String payloadJson) {
    return new ReviewItemRecord(
        1L,
        itemType,
        "pending",
        null,
        null,
        null,
        null,
        payloadJson,
        null,
        null,
        LocalDateTime.now(),
        null);
  }

  private static ReviewItemRecord record(String itemType, long datasetId, String payloadJson) {
    return new ReviewItemRecord(
        1L,
        itemType,
        "pending",
        datasetId,
        null,
        null,
        null,
        payloadJson,
        null,
        null,
        LocalDateTime.now(),
        null);
  }

  private static ReviewItemRecord withStatus(ReviewItemRecord r, String status) {
    return new ReviewItemRecord(
        r.id(),
        r.itemType(),
        status,
        r.datasetId(),
        r.signalType(),
        r.signalScore(),
        r.reason(),
        r.payloadJson(),
        1L,
        LocalDateTime.now(),
        r.createdAt(),
        null);
  }

  // payload가 두 이름을 모두 포함하는지 확인하는 Mockito matcher.
  private static String argThatContainsBoth() {
    return org.mockito.ArgumentMatchers.argThat(
        s -> s != null && s.contains("전기적 요인") && s.contains("분전반의 누전"));
  }
}
