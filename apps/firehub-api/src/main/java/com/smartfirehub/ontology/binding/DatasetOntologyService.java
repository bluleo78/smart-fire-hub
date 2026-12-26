package com.smartfirehub.ontology.binding;

import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.repository.StoredMapping;
import com.smartfirehub.ontology.dto.BindOntologyResponse;
import com.smartfirehub.ontology.dto.DatasetOntologyResponse;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

// 데이터셋↔온톨로지 바인딩 서비스 — 온톨로지 존재 검증 후 바인딩.
// 주의: dataset_ontology.dataset_id 는 FK 가 없다(감사 테이블 패턴). 데이터셋 삭제가 연결·매핑 행을 같은 트랜잭션에서 지우고,
// bind 는 데이터셋 행을 잠근 뒤 실존을 확인해 없으면 404 로 끝내 고아 행을 만들지 않는다. ontologyId 가 잘못되면 400 이다.
@Service
@RequiredArgsConstructor
public class DatasetOntologyService {

  private static final String EDIT_CONFLICT_MESSAGE =
      "지식 모델 연결이나 매핑이 화면에 불러온 뒤 다른 곳에서 변경되어 지식 모델을 변경하지 않았습니다. 최신 연결과 매핑을 확인한 뒤 다시 변경하세요.";

  private static final String ALREADY_BOUND_MESSAGE =
      "화면을 불러온 뒤 다른 곳에서 이 데이터셋에 지식 모델을 먼저 연결해 연결하지 않았습니다. 지금 연결된 지식 모델과 매핑을 확인하세요.";

  private final DatasetOntologyRepository bindingRepository;
  private final OntologyRepository ontologyRepository;
  // WD-184: 다른 모델로 재연결할 때 옛 모델 기준 매핑을 지우고, 그 동안 매핑 저장과 직렬화하는 데이터셋 행 잠금을 잡는다.
  private final MappingRepository mappingRepository;
  private final DatasetRepository datasetRepository;

  // 바인딩 — ontologyId가 실존하지 않거나 운영 중(active)이 아니면 IllegalArgumentException(→400).
  // 상태 강제의 관문이 여기다. 목록 필터링(GET /ontologies?status=active)은 UX 편의일 뿐이고,
  // API를 직접 호출하면 우회되므로 서버에서 막아야 한다.
  //
  // WD-184: 다른 모델로 다시 연결하면 같은 트랜잭션에서 그 데이터셋의 옛 모델 기준 매핑(dataset_mapping)을 지운다. 지우지 않으면
  // 매핑이 옛 모델로 「활성」인 채 남아 ① 매핑 탭이 새 모델 아래에 옛 매핑을 보이고 ② 활성화가 새 모델 스키마로 재검증돼 400
  // 「…에 없는 속성」으로 실패하며 ③ 옛 모델의 사용처(findLiveByOntology)·참조 수(countReferences)가 이 데이터셋을 계속 센다.
  // 같은 모델로 다시 연결하거나 처음 연결하면 매핑은 그대로다. 옛 모델 그래프(Neo4j)에 이미 적재된 노드는 여기서 지우지 않는다 — 표 데이터셋은 새
  // 온톨로지로 반영할 때 정리하고(WD-1880), 문서 데이터셋은 정리하지 않아 옛 그래프가 남는다. 데이터셋을 지우면 표 데이터셋은 연결했던 모든
  // 온톨로지의 그래프를 정리하고 확인된 출처 행을 지운다(WD-2041).
  //
  // WD-1919: 요청이 변경 기준(화면이 알린 연결·매핑)을 실었고 지금과 다르면 EditConflictException(→409)이고 아무것도 바꾸지 않는다
  // (checkNotChanged).
  //
  // 동시성(잠금 순서 온톨로지 행 → 데이터셋 행 → 매핑 행, MappingService.lockForWrite 와 같다): 먼저 온톨로지 행을
  // FOR SHARE 로 잡고(WD-1419) 이어서 데이터셋 행을 NO KEY UPDATE 로 잡는다. 매핑 저장·활성화
  // (MappingService.lockForWrite)는 같은 행을 NO KEY UPDATE 로 잡은 뒤 연결 모델을 다시 읽으므로, 재연결이 커밋되기 전에 옛 모델로
  // 검증한 매핑이 재연결 뒤에 끼어 저장되는 일이 없다. 이전 연결도 이 잠금을 쥔 뒤에 읽어야 동시 재연결끼리 어긋나지 않는다.
  // 온톨로지 행 잠금은 스키마를 읽으려는 게 아니라 상태 판정과 연결 삽입 사이에 은퇴·삭제가 끼어들지 못하게 하려는 것이다.
  // 세 잠금이 모두 같은 순서라 교착이 없다.
  // Tibero 주의(WD-1419 리뷰 후속): 이 「교착 없음」은 PG 기준이다. Tibero 에는 공유 잠금이 없어 lockForShare 가 FOR
  // UPDATE(배타)라,
  // 이쪽이 새 온톨로지 행을 쥔 채 데이터셋 행을 기다리고
  // MappingService.lockForWrite·MappingReferenceService.lockForColumnChange 가 데이터셋 행을
  // 쥔 채 재연결로 바뀐 그 온톨로지 행을 기다리는 3중 경합에서는 교착이 날 수 있다. 확률이 매우 낮아 허용하고(DB 교착 감지가 한쪽을 중단시킨다),
  // 코드로 막지는 않는다.
  @Transactional
  public BindOntologyResponse bind(long datasetId, BindOntologyRequest request, Long userId) {
    long ontologyId = request.ontologyId();
    // WD-1419: 온톨로지 행을 FOR SHARE 로 먼저 잡는다 — 아래 상태 판정(active) 뒤 연결 삽입 전에 은퇴(changeStatus)·
    // 삭제(deleteOntology)가 끼어들면 은퇴한 온톨로지에 묶이거나 영어 FK 위반이 새기 때문이다. dataset_ontology 삽입의
    // FK 검사는 KEY SHARE 뿐이라 상태 UPDATE(NO KEY UPDATE)와 충돌하지 않으므로 FOR SHARE 를 명시한다. 공유 잠금끼리는
    // 호환돼 동시 바인딩은 막지 않는다. 없는 id 는 조용히 지나가고 아래 existsById 가 400 으로 끝내며, 삭제가 먼저
    // 커밋됐다면 깨어난 뒤 같은 400 이 된다.
    ontologyRepository.lockForShare(ontologyId);
    // WD-1329: 데이터셋 존재 확인(잠금)을 온톨로지 검사보다 먼저 한다 — 없는/삭제된 데이터셋이 온톨로지 검사의 400 에 가려지지 않게 404 로
    // 끝낸다. 온톨로지 행 잠금(위)은 이미 첫 문장에서 잡았으므로 잠금 순서(온톨로지 → 데이터셋 → 매핑)는 그대로다. 잠금 뒤 0행 = 기다리는 사이
    // 삭제·커밋됐다 — 그대로 진행하면 dataset_id 에 FK 가 없는 dataset_ontology 에 고아 연결이 생긴다.
    if (!datasetRepository.lockForOntologyRebind(datasetId)) {
      throw new DatasetNotFoundException();
    }
    // 이전 연결은 데이터셋 행 잠금 뒤에 한 번만 읽어 충돌 비교와 응답에 함께 쓴다.
    Long previousOntologyId = bindingRepository.findOntologyIdByDataset(datasetId).orElse(null);
    // WD-1919: 비교는 온톨로지 검사(400)보다 앞이다 — 낡은 화면의 요청이 400 으로 가려지면 창이 최신 상태를 다시 읽지 않는다.
    checkNotChanged(datasetId, request, previousOntologyId);
    if (!ontologyRepository.existsById(ontologyId)) {
      // WD-1565: 경로로 지목한 온톨로지가 없으면 404(OntologyNotFoundException)지만, 여기 ontologyId 는 요청 본문이
      // 고른 연결 대상이라 「입력이 잘못됐다」 — 400 으로 둔다(URL 의 데이터셋이 없다는 404 와 헷갈리지 않게).
      throw new IllegalArgumentException("존재하지 않는 지식 모델입니다: " + ontologyId);
    }
    String status = ontologyRepository.findStatusById(ontologyId);
    if ("draft".equals(status)) {
      throw new IllegalArgumentException(
          "초안 상태의 지식 모델에는 데이터셋을 연결할 수 없습니다. '지식 모델' 화면에서 먼저 활성화하세요.");
    }
    if ("archived".equals(status)) {
      throw new IllegalArgumentException("은퇴한 지식 모델에는 데이터셋을 연결할 수 없습니다. 복귀시키거나 다른 지식 모델을 선택하세요.");
    }
    bindingRepository.bind(datasetId, ontologyId, userId);
    // 매핑의 모델이 새 연결과 다르면 지운다 — 같은 모델 재연결·첫 연결은 지울 행이 없어 그대로 남는다.
    boolean mappingRemoved = mappingRepository.deleteByDatasetExceptOntology(datasetId, ontologyId);
    // 이전 모델 이름(도메인)은 안내 문구용이다. 바인딩은 온톨로지 FK(ON DELETE CASCADE)라 이전 모델은 반드시 존재한다.
    String previousOntologyName =
        previousOntologyId == null
            ? null
            : ontologyRepository.findById(previousOntologyId).domain();
    return new BindOntologyResponse(
        datasetId, ontologyId, mappingRemoved, previousOntologyId, previousOntologyName);
  }

  // WD-1919: 화면이 알린 연결·매핑과 지금이 다르면 409 — 알리지 않은 매핑이 조용히 지워지지 않게. 보내지 않은 기준은 비교하지 않는다.
  // 매핑은 행을 잠그고 읽는다: 지식 모델의 이름 변경 연쇄(updateSpec)는 데이터셋 행을 잠그지 않아, 잠그지 않으면 비교와 삭제 사이에 끼어들
  // 수 있다.
  private void checkNotChanged(
      long datasetId, BindOntologyRequest request, Long previousOntologyId) {
    if (request.expectedOntologyId() != null
        && !request.expectedOntologyId().equals(previousOntologyId)) {
      throw new EditConflictException(EDIT_CONFLICT_MESSAGE);
    }
    // 「연결 없음」으로 보인 첫 연결 카드 — 그사이 다른 온톨로지가 연결됐으면 그 연결과 매핑을 덮지 않는다.
    // 같은 온톨로지면 지울 것이 없으니 그대로 성공시킨다(응답을 잃고 다시 누른 때 등).
    if (Boolean.TRUE.equals(request.expectedOntologyAbsent())
        && previousOntologyId != null
        && !previousOntologyId.equals(request.ontologyId())) {
      throw new EditConflictException(ALREADY_BOUND_MESSAGE);
    }
    // 매핑 기준이 없으면 견줄 것이 없으니 매핑 행을 잠그지 않는다.
    if (request.expectedMappingUpdatedAt() == null
        && !Boolean.TRUE.equals(request.expectedMappingAbsent())) {
      return;
    }
    StoredMapping.checkNotChanged(
        mappingRepository.findByDatasetForUpdate(datasetId),
        request.expectedMappingUpdatedAt(),
        request.expectedMappingAbsent(),
        EDIT_CONFLICT_MESSAGE);
  }

  // 바인딩 조회 — 미바인딩이면 ontologyId=null.
  public DatasetOntologyResponse get(long datasetId) {
    Long ontologyId = bindingRepository.findOntologyIdByDataset(datasetId).orElse(null);
    return new DatasetOntologyResponse(datasetId, ontologyId);
  }
}
