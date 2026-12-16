import type { ReactNode } from 'react';

import { TableCell, TableRow } from '@/components/ui/table';
import { DelayedStatus } from '@/components/ui/table-empty';

/**
 * 목록 표의 조회 실패 행(WD-16). 빈 결과("없음")와 구별되는 "불러오지 못함" 문구 — 테넌트·계정·감사 로그 세 목록이
 * 같은 문구·스타일을 쓰도록 한 곳에 둔다. components/ui 가 아닌 이유: shadcn 생성물이 아니라 앱 조합 컴포넌트다.
 *
 * WD-1351: 문구를 role="alert" 라이브 리전(DelayedStatus)에 두어 스크린리더가 실패를 알게 하고(WCAG 4.1.3),
 * 서버 사유 문구(message)와 「다시 시도」 같은 동작(action)을 받는다.
 * action 은 alert 밖 형제로 둔다 — DelayedStatus 가 지연 뒤 안쪽 노드를 갈아 끼우므로 안에 넣으면 버튼이 다시 만들어져 초점이 끊긴다.
 *
 * WD-1575: 긴 서버 오류 문구가 셀 기본 whitespace-nowrap 때문에 표를 가로로 부풀려 「다시 시도」 버튼을 화면 밖으로 밀지 않도록,
 * 셀 안에 가시폭 상자(data-slot="table-visible-content")를 두어 보이는 폭(w-[100cqw], 웹과 같은 표 크기 컨테이너 조건) 안에서
 * 줄바꿈(whitespace-normal + overflow-wrap:anywhere)되고, 가로 스크롤 중에도 왼쪽에 붙어 읽힌다(sticky left-0). 셀 좌우 여백은 상자가 맡는다(px-0).
 */
export function TableErrorRow({
  colSpan,
  message = '데이터를 불러오는 데 실패했습니다.',
  action,
  announceKey,
}: {
  colSpan: number;
  /** 실패 문구 (기본: "데이터를 불러오는 데 실패했습니다.") — 서버 사유는 listLoadErrorMessage 로 만들어 넘긴다 */
  message?: string;
  /** 문구 아래 둘 동작(예: 「다시 시도」 버튼) */
  action?: ReactNode;
  /**
   * 실패가 새로 날 때마다 바뀌는 값(예: 쿼리 errorUpdatedAt). 받아 둔 데이터가 있으면 재조회 중에도 오류 행이 그대로 남아
   * 같은 문구로 다시 실패해도 낭독되지 않으므로, 이 값으로 라이브 리전 노드를 갈아 끼워 다시 알린다(WD-1351).
   */
  announceKey?: string;
}) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="px-0 text-center">
        {/* 가시폭 상자 — 셀에서 상속되는 whitespace-nowrap 을 상자 자신의 whitespace-normal 으로 덮어써 보이는 폭 안에서 줄바꿈한다 */}
        <div
          data-slot="table-visible-content"
          className="sticky left-0 w-[100cqw] max-w-full px-10 whitespace-normal [overflow-wrap:anywhere]"
        >
          <DelayedStatus role="alert" className="text-destructive" announceKey={announceKey}>
            {message}
          </DelayedStatus>
          {action}
        </div>
      </TableCell>
    </TableRow>
  );
}
