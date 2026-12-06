import type { LucideIcon } from 'lucide-react';

import { isNotFoundError } from '@/lib/api-error';

import { ResourceLoadError } from './ResourceLoadError';
import { ResourceNotFound } from './ResourceNotFound';

/**
 * 상세 화면 진입 조회 실패를 「찾을 수 없음」과 「불러오지 못함」으로 가르는 한 곳 (WD-1228).
 *
 * 404 와 호출부가 정한 없음(숫자가 아닌 잘못된 id·조회를 하지 않은 경우)만 ResourceNotFound 로, 그 밖의 실패(5xx·403·네트워크 끊김)는
 * 사유·「다시 시도」가 있는 ResourceLoadError 로 보인다. 쿼리·차트·파이프라인·대시보드 상세가 같은 판정을 화면마다 복사하면
 * 한 화면만 규칙이 어긋나기 쉬워 여기서 정한다.
 */
/** 조회 실패 화면이 쓰는 TanStack Query 결과 일부 — 상세 화면은 useQuery 결과를 그대로 넘긴다 */
export interface EntryQueryResult {
  /** 조회 실패 오류 — 404 면 「찾을 수 없음」, 그 밖이면 「불러오지 못함」 */
  error: unknown;
  /** 마지막 실패 시각 — 다시 시도가 또 실패하면 바뀌어 실패 화면을 새로 그린다(제목 포커스) */
  errorUpdatedAt: number;
  /** 다시 불러오는 중인지 — 「다시 시도」 버튼을 진행 중으로 잠근다 */
  isFetching: boolean;
  /** 「다시 시도」 — 조회를 다시 한다 */
  refetch: () => unknown;
}

export function ResourceEntryFailure({
  icon,
  noun,
  notFoundMessage,
  query,
  notFound = false,
  onBackToList,
}: {
  /** 리소스 종류 아이콘 — 두 안내 모두 같은 아이콘을 쓴다 */
  icon: LucideIcon;
  /** 대상 이름(예: '쿼리') — 「불러오지 못함」 제목에 들어간다 */
  noun: string;
  /** 「찾을 수 없음」 제목 문구(예: '쿼리를 찾을 수 없습니다.') */
  notFoundMessage: string;
  /**
   * 상세 조회 결과(useQuery 결과) — 오류·재조회 진행·실패 시각·다시 조회를 한 묶음으로 받는다.
   * 따로따로 넘기면 새 상세 화면이 하나를 빠뜨려도 타입 오류 없이 잠금·포커스만 조용히 빠진다.
   */
  query: EntryQueryResult;
  /** 오류와 상관없이 「찾을 수 없음」으로 보낼 때(잘못된 id 등) */
  notFound?: boolean;
  /** 「목록으로」를 눌렀을 때 해당 리소스 목록으로 이동한다 */
  onBackToList: () => void;
}) {
  if (notFound || isNotFoundError(query.error)) {
    return <ResourceNotFound icon={icon} message={notFoundMessage} onBackToList={onBackToList} />;
  }
  return (
    // 실패할 때마다(errorUpdatedAt) 새로 그린다 — 다시 시도가 또 실패하면 눌렀던 버튼이 사라지고 첫 그림의 제목 포커스가 다시 일어나게.
    // 상세 화면은 데이터가 없을 때(첫 조회 실패)만 이 화면을 그리고 다시 시도 중에는 스켈레톤을 보인다 — 데이터가 있는 재조회 실패는
    // 편집기를 두고 토스트로 알린다(WD-1233). retrying 잠금은 조회 중에도 이 화면을 남기는 호출처를 위한 대비다.
    <ResourceLoadError
      key={query.errorUpdatedAt}
      icon={icon}
      error={query.error}
      noun={noun}
      retrying={query.isFetching}
      onRetry={() => void query.refetch()}
      onBackToList={onBackToList}
    />
  );
}
