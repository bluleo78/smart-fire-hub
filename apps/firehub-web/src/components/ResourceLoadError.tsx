import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { entryLoadErrorProps } from '@/lib/api-error';
import { isFocusDropped } from '@/lib/focus-lost';

import { PageHeading } from './PageHeading';
import { PendingButton } from './PendingButton';
import { Button } from './ui/button';

/**
 * 상세 화면 진입 조회가 404 가 아닌 이유로 실패했을 때의 안내 (WD-1228).
 *
 * 예전엔 모든 조회 실패가 「찾을 수 없습니다」(ResourceNotFound)로 보여 서버 오류·권한 없음·네트워크 끊김을 「대상이 없다」로 오해하게 했고
 * 다시 시도할 길도 없었다. 404(와 잘못된 id)는 ResourceEntryFailure 가 ResourceNotFound 로 가르고, 이 컴포넌트는 그 밖의 실패만 맡는다.
 * 403·사용자 전환은 다시 해도 같은 결과라 「다시 시도」 없이 안내와 「목록으로」만, 그 밖은 서버 사유와 「다시 시도」를 보인다.
 * 마크업·간격은 ResourceNotFound 와 같다(가운데 정렬 아이콘 + 표준 제목 PageHeading + 사유 + 버튼 줄) — 404 화면과 제목 위계를 맞춘다.
 * 라이브 리전은 두지 않는다 — 화면 전환 자체가 안내다.
 */
export function ResourceLoadError({
  icon: Icon,
  error,
  noun,
  retrying = false,
  onRetry,
  onBackToList,
}: {
  /** 리소스 종류를 나타내는 아이콘 — 장식이라 스크린리더에서는 숨긴다 */
  icon: LucideIcon;
  /** 조회 실패 오류 — 403 여부와 서버 사유를 여기서 가린다 */
  error: unknown;
  /** 대상 이름(예: '쿼리') — 제목 문구에 들어간다 */
  noun: string;
  /** 다시 불러오는 중인지 — 이미 받은 데이터가 있으면 재조회 중에도 이 화면이 그대로라, 버튼을 진행 중으로 잠가 반응을 보인다 */
  retrying?: boolean;
  /** 「다시 시도」를 눌렀을 때 조회를 다시 한다 */
  onRetry: () => void;
  /** 「목록으로」를 눌렀을 때 해당 리소스 목록으로 이동한다 */
  onBackToList: () => void;
}) {
  const { title, description, retryable } = entryLoadErrorProps(error, noun);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 실패 화면이 뜰 때(호출부가 실패마다 key 로 새로 그린다) 제목으로 포커스를 옮겨 키보드·스크린리더 사용자가 결과를 바로 알게 한다.
  // 다시 시도를 누르면 그 버튼이 스켈레톤 전환이나 새로 그리기로 사라져 포커스가 body 로 떨어진다.
  // 사용자가 이미 다른 곳(입력칸 등)에 있으면 빼앗지 않도록 포커스가 떨어졌을 때만 옮긴다 (WD-1228).
  useEffect(() => {
    if (isFocusDropped()) headingRef.current?.focus();
  }, []);

  return (
    <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
      <Icon className="h-12 w-12 text-muted-foreground" aria-hidden="true" />
      {/* 긴 문구가 좁은 화면에서 가로로 넘치지 않도록 폭 제한 + 줄바꿈만 레이아웃 클래스로 준다(ResourceNotFound 와 같다) */}
      <PageHeading ref={headingRef} tabIndex={-1} className="max-w-2xl break-words outline-none">
        {title}
      </PageHeading>
      <p className="max-w-md text-sm text-muted-foreground">{description}</p>
      <div className="flex items-center gap-2">
        {/* 재시도 가능한 실패(5xx·네트워크 등)만 — 403·사용자 전환은 다시 해도 같은 결과라 두지 않는다.
            진행 중 잠금은 aria-disabled(PendingButton) — disabled 는 누른 버튼의 포커스를 body 로 떨어뜨린다 */}
        {retryable && (
          <PendingButton pending={retrying} onClick={onRetry}>
            {retrying ? '다시 시도 중…' : '다시 시도'}
          </PendingButton>
        )}
        <Button variant="outline" onClick={onBackToList}>
          목록으로
        </Button>
      </div>
    </div>
  );
}
