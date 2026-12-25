import type { EvidenceChunk, PropertyDefinition, ReviewItemResponse, ReviewItemType } from '../types/reviewItem';
import { client } from './client';

/** 키셋 커서 — 직전 페이지 마지막 행의 (createdAt, id). createdAt 은 서버 문자열 그대로 되돌려 보낸다(WD-1721). */
export type ReviewItemCursor = { afterCreatedAt: string; afterId: number };

export const reviewItemsApi = {
  // size는 opt-in(#422) — 생략하면 백엔드가 기존처럼 전체를 반환한다. 무한스크롤 훅이 size 와 커서로 이어 받는다.
  // offset(page)은 보내지 않는다 — 앞 항목이 처리되면 뒤 항목이 당겨져 경계 항목이 빠진다(WD-1721).
  getPending: (itemType?: ReviewItemType, after?: ReviewItemCursor, size?: number) =>
    client.get<ReviewItemResponse[]>('/graphrag/review-items', {
      params: {
        status: 'pending',
        // (WD-1695) 승인 못 하는 항목의 사유(blockedReason)를 함께 받는다 — 목록을 보는 화면은 늘 켠다
        checkTargets: true,
        ...(itemType ? { itemType } : {}),
        ...(size != null ? { size, ...after } : {}),
      },
    }),
  // (WD-1927) shownProperty 는 속성 항목에서 사람이 본 정의 — 지금 정의와 다르면 서버가 저장하지 않고 409 로 알린다
  approve: (id: number, correctedValue?: string, shownProperty?: PropertyDefinition) =>
    client.post<ReviewItemResponse>(`/graphrag/review-items/${id}/approve`, { correctedValue, shownProperty }),
  reject: (id: number) => client.post<ReviewItemResponse>(`/graphrag/review-items/${id}/reject`),
  getEvidence: (id: number) => client.get<EvidenceChunk[]>(`/graphrag/review-items/${id}/evidence`),
};
