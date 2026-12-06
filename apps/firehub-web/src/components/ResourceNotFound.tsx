import type { LucideIcon } from 'lucide-react';

import { PageHeading } from './PageHeading';
import { Button } from './ui/button';

/** 제목 아래 설명 (WD-1221) — 404 의 흔한 이유(주소 오타·삭제)와 다음 행동(목록에서 다시 찾기). 모듈 안에서만 쓴다. */
const NOT_FOUND_REASON = '주소가 틀렸거나 이미 삭제되었을 수 있습니다.';
const NOT_FOUND_NEXT_ACTION = '목록에서 다시 찾아 주세요.';

/**
 * 상세 화면에 들어왔는데 대상이 없을 때(404 — 공유받은 링크의 대상이 지워진 경우 등) 화면 안에 보이는 안내 (WD-581).
 *
 * 예전엔 데이터셋·사용자·역할 상세가 토스트를 띄우고 목록으로 이동해 주소가 바뀌었다 — 토스트가 사라지면 왜 목록에 와 있는지 알 수 없었다.
 * 쿼리·차트·파이프라인 상세처럼 주소는 그대로 두고 「무엇을 찾을 수 없는지」와 「목록으로」 버튼을 화면에 남긴다.
 * 안내 문구를 제목(h1)으로 두어 스크린리더가 제목 탐색으로 바로 찾을 수 있게 한다.
 * 디자인 가이드의 빈 상태 패턴(아이콘 + 제목 + 설명 + 액션, 06-feedback-states §B)을 따른다.
 *
 * 제목은 앱 표준 PageHeading(타이포 클래스를 복사하지 않는다)으로 그려 다른 화면 제목과 위계를 맞춘다 (WD-1221).
 */
export function ResourceNotFound({
  icon: Icon,
  message,
  onBackToList,
  reasonInMessage = false,
}: {
  /** 리소스 종류를 나타내는 아이콘 — 장식이라 스크린리더에서는 숨긴다 */
  icon: LucideIcon;
  /** 「<리소스>를 찾을 수 없습니다.」 또는 서버가 준 안내 문구 */
  message: string;
  /** 「목록으로」를 눌렀을 때 해당 리소스 목록으로 이동한다 */
  onBackToList: () => void;
  /**
   * message 가 이미 이유를 담고 있으면(예: 서버가 준 「…이미 삭제되었을 수 있습니다.」 문구) true —
   * 설명에서 이유를 빼고 다음 행동만 보여 이유가 두 번 나오지 않게 한다 (WD-1221).
   */
  reasonInMessage?: boolean;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-20 text-center">
      <Icon className="h-12 w-12 text-muted-foreground" aria-hidden="true" />
      {/* 긴 서버 문구가 좁은 화면에서 가로로 넘치지 않도록 폭 제한 + 줄바꿈만 레이아웃 클래스로 준다 */}
      <PageHeading className="max-w-2xl break-words">{message}</PageHeading>
      <p className="max-w-md text-sm text-muted-foreground">
        {reasonInMessage ? NOT_FOUND_NEXT_ACTION : `${NOT_FOUND_REASON} ${NOT_FOUND_NEXT_ACTION}`}
      </p>
      <Button variant="outline" onClick={onBackToList}>
        목록으로
      </Button>
    </div>
  );
}
