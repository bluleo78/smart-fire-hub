import type { AxiosInstance } from 'axios';
import type { EntityType } from '../../graphrag/ontology.js';

/** 범용 AI 검수 인박스 API 클라이언트 — firehub-api graph_review_item에 위임. */
export function createReviewApi(client: AxiosInstance) {
  return {
    // 동의어 근접쌍 기존 결정 조회. 결정 없으면(첫 발견) undefined.
    async lookupSynonymDecision(
      entityType: EntityType, nameA: string, nameB: string,
    ): Promise<'approved' | 'rejected' | undefined> {
      const { data } = await client.get('/graphrag/review-items/synonym/lookup', {
        params: { entityType, nameA, nameB },
      });
      return data.status === 'approved' || data.status === 'rejected' ? data.status : undefined;
    },
    // LLM "같다" 판정 근접쌍을 검수 대기열에 등록(이미 있으면 서버가 무시하되, 근거 청크가 사라진 대기 항목은 새 항목으로 바꾼다). datasetId/sourceChunkIds는 원문 근거용(선택).
    async recordPendingSynonym(
      entityType: EntityType, nameA: string, nameB: string, similarity: number, rationale: string,
      datasetId?: number, sourceChunkIds?: number[],
    ): Promise<void> {
      await client.post('/graphrag/review-items/synonym/pending', {
        entityType, nameA, nameB, similarity, rationale, datasetId, sourceChunkIds,
      });
    },
    // 정규화 실패 속성을 검수 대기열에 등록. entityKey는 canonical 최종 key, entityName 은 추출 원래 표기(선택, WD-1643), unit 은 number 속성의 단위(선택, WD-1900), propertyId 는 속성 id(선택, WD-1920).
    async recordPropertyReview(
      datasetId: number, chunkId: number, entityKey: string, entityType: EntityType,
      propertyName: string, dataType: 'text' | 'number' | 'date', rawText: string,
      entityName?: string, unit?: string, propertyId?: number,
    ): Promise<void> {
      await client.post('/graphrag/review-items/property/pending', {
        datasetId, chunkId, entityKey, entityType, propertyName, dataType, rawText, entityName, unit, propertyId,
      });
    },
    // 저신뢰 엔티티 기존 검수 결정 조회. 없으면 undefined.
    async lookupEntityDecision(
      entityType: EntityType, name: string,
    ): Promise<'approved' | 'rejected' | undefined> {
      const { data } = await client.get('/graphrag/review-items/entity/lookup', { params: { entityType, name } });
      return data.status === 'approved' || data.status === 'rejected' ? data.status : undefined;
    },
    // 저신뢰 엔티티(+보류 관계)를 검수 대기열에 등록(중복 처리는 recordPendingSynonym 과 같다).
    async recordPendingEntity(item: {
      datasetId: number; entityType: EntityType; entityTypeId: number; name: string;
      properties?: Record<string, number | string>; sourceChunkIds: number[];
      // 속성 이름 → 속성 정의 id(WD-1922, 선택).
      propertyIds?: Record<string, number>;
      confidence: number; reason?: string;
      relations: { relType: string; direction: 'out' | 'in'; otherKey: string; relationId?: number }[];
    }): Promise<void> {
      await client.post('/graphrag/review-items/entity/pending', item);
    },
    // 저신뢰 관계 기존 검수 결정 조회. 없으면 undefined.
    async lookupRelationDecision(
      subjectKey: string, relType: string, objectKey: string,
    ): Promise<'approved' | 'rejected' | undefined> {
      const { data } = await client.get('/graphrag/review-items/relation/lookup', {
        params: { subjectKey, relType, objectKey },
      });
      return data.status === 'approved' || data.status === 'rejected' ? data.status : undefined;
    },
    // 저신뢰 관계를 검수 대기열에 등록(중복 처리는 recordPendingSynonym 과 같다).
    async recordPendingRelation(item: {
      datasetId: number; subjectKey: string; relType: string; objectKey: string;
      subjectName: string; objectName: string; sourceChunkIds: number[];
      confidence: number; reason?: string; relationId?: number;
    }): Promise<void> {
      await client.post('/graphrag/review-items/relation/pending', item);
    },

    // 근거 청크가 모두 사라진 대기 항목 정리(WD-1764). chunkIds 는 이번 적재가 처음 읽은 청크 id 전체.
    async cleanupLostEvidence(datasetId: number, chunkIds: number[]): Promise<ReviewCleanup> {
      const { data } = await client.post('/graphrag/review-items/cleanup-lost-evidence', { datasetId, chunkIds });
      // 서버는 건너뛰지 않았으면 skippedReason 을 null 로 준다 — 키를 빼 결과를 간결하게 한다.
      return { removed: data.removed, ...(data.skippedReason ? { skippedReason: data.skippedReason } : {}) };
    },

    // ── 검수 인박스 소비측(기존에는 firehub-web 전용이라 에이전트가 등록만 하고 조회·결정은 못 했다) ──

    // 검수 항목 목록. status 생략 시 서버 기본값 pending. 허용 외 status 는 서버가 400.
    // opts.checkTargets=true 일 때만 서버가 pending 항목의 처리 불가 사유(blockedReason)를 판정해 싣는다.
    async listReviewItems(
      status?: string, itemType?: string, opts?: { checkTargets?: boolean },
    ): Promise<ReviewItem[]> {
      const { data } = await client.get('/graphrag/review-items', {
        params: { status, itemType, ...(opts?.checkTargets ? { checkTargets: true } : {}) },
      });
      return data;
    },
    // 판단 근거 — 항목이 유래한 원문 청크 스니펫.
    async getReviewItemEvidence(id: number): Promise<{ chunkId: number; content: string }[]> {
      const { data } = await client.get(`/graphrag/review-items/${id}/evidence`);
      return data;
    },
    // 승인 — 그래프를 실제로 변경한 뒤 status 갱신(속성 항목은 correctedValue 필수).
    // shownProperty 는 사용자에게 보인 속성 정의 — 지금 정의와 다르면 서버가 저장하지 않고 409 로 알린다(WD-1927).
    async approveReviewItem(id: number, correctedValue?: string, shownProperty?: PropertyDefinition): Promise<ReviewItem> {
      const { data } = await client.post(`/graphrag/review-items/${id}/approve`, { correctedValue, shownProperty });
      return data;
    },
    // 거부 — 그래프 변경 없이 status 만 rejected.
    async rejectReviewItem(id: number): Promise<ReviewItem> {
      const { data } = await client.post(`/graphrag/review-items/${id}/reject`);
      return data;
    },
  };
}

/** 근거가 사라진 검수 항목 정리 결과(WD-1764) — 정리하지 않았으면 skippedReason 에 까닭. */
export interface ReviewCleanup {
  removed: number;
  skippedReason?: string;
}

/**
 * 검수 항목 응답. payload 는 itemType 별로 형태가 다른 자유 JSON 이라 unknown 으로 두고,
 * 호출부(MCP 도구)가 타입별로 정규화한다 — 여기서 타입을 좁히면 백엔드 payload 변경에
 * 클라이언트가 조용히 어긋난다.
 */
export interface ReviewItem {
  id: number;
  itemType: string;
  status: string;
  datasetId: number | null;
  signalType: string | null;
  signalScore: number | null;
  reason: string | null;
  payload: Record<string, unknown>;
  decidedBy: number | null;
  decidedAt: string | null;
  createdAt: string;
  /** 승인할 수 없는 사유(그래프 대상 없음·지식 모델 정의 삭제·이름 길이 초과·병합으로 관계의 양 끝이 같아짐). 판정 요청 시 pending 항목에만 붙는다. */
  blockedReason?: string;
  /** 속성 항목이 가리키는 속성의 지금 이름·타입·단위(WD-1920) — payload 는 등록 때 값이다. 지금 정의를 찾지 못했거나 끝난 항목 목록이면 없다. */
  currentProperty?: PropertyDefinition;
}

/** 속성 정의(이름·타입·단위) — 응답의 지금 정의이자, 승인할 때 사용자에게 보인 정의로 되돌려 보내는 모양(WD-1927). */
export interface PropertyDefinition {
  name: string;
  dataType: string;
  unit?: string;
}
