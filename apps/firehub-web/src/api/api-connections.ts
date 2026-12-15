import type {
  ApiConnectionReferencesResponse,
  ApiConnectionResponse,
  ApiConnectionSelectable,
  CreateApiConnectionRequest,
  TestConnectionResponse,
  UpdateApiConnectionRequest,
} from '../types/api-connection';
import type { PageResponse } from '../types/common';
import { client } from './client';

/** 목록 조회 파라미터 — page 0 기반, size 기본 20(상한 100), search 는 이름 부분 일치 */
export type ApiConnectionListParams = { page?: number; size?: number; search?: string };

export const apiConnectionsApi = {
  /** 목록(쪽 나눔·이름 검색) — page 0 기반, size 기본 20(상한 100), search 는 이름 부분 일치 */
  getAll: (params: ApiConnectionListParams = {}) =>
    client.get<PageResponse<ApiConnectionResponse>>('/api-connections', { params }),
  getById: (id: number) =>
    client.get<ApiConnectionResponse>(`/api-connections/${id}`),
  create: (data: CreateApiConnectionRequest) =>
    client.post<ApiConnectionResponse>('/api-connections', data),
  update: (id: number, data: UpdateApiConnectionRequest) =>
    client.put<ApiConnectionResponse>(`/api-connections/${id}`, data),
  delete: (id: number) =>
    client.delete(`/api-connections/${id}`),
  /** 이 연결을 쓰는 파이프라인 조회(WD-1334) — 삭제 확인 창이 열릴 때 부른다. signal: 창이 닫히면 요청을 취소한다. */
  getReferences: (id: number, signal?: AbortSignal) =>
    client.get<ApiConnectionReferencesResponse>(`/api-connections/${id}/references`, { signal }),
  /** 연결 상태 즉시 점검 (apiconnection:write) */
  test: (id: number) =>
    client.post<TestConnectionResponse>(`/api-connections/${id}/test`),
  /** 저장 전 dry-run 헬스체크 (#90). payload만 전달, DB 미저장. */
  testPayload: (data: CreateApiConnectionRequest) =>
    client.post<TestConnectionResponse>('/api-connections/test', data),
  /** 전체 연결 일괄 갱신 (apiconnection:write) */
  refreshAll: () =>
    client.post<{ jobId: string }>('/api-connections/refresh-all'),
  /** 파이프라인 스텝용 슬림 목록 (인증 사용자 누구나) */
  getSelectable: () =>
    client.get<ApiConnectionSelectable[]>('/api-connections/selectable'),
};
