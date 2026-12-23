import { useCallback, useEffect, useRef, useState } from 'react';

import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useOverlayEscape } from '../../hooks/useOverlayEscape';
import { focusMainContent, isFocusLost, isMainContent } from '../../lib/focus-lost';
import { cn } from '../../lib/utils';
import { AIChatPanel } from './AIChatPanel';
import { useAI } from './AIProvider';

const MIN_WIDTH = 320;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 380;
/** 키보드 화살표 1회당 폭 변화량(px) — #332 NodeDetailDrawer와 동일 단위 */
const KEY_STEP = 16;

/** Tailwind lg 브레이크포인트(1024px) 미만이면 모바일로 판정 */
const MOBILE_MQ = '(max-width: 1023px)';

/** 패널을 이름 있는 보조 랜드마크로 노출(WD-579) — 데스크탑 분기(본문 옆에 함께 보이는 패널) */
const LANDMARK_PROPS = { role: 'complementary', 'aria-label': 'AI 어시스턴트' } as const;

/**
 * 모바일 오버레이는 화면 전체를 덮으므로 모달 대화상자로 노출한다(WD-606).
 * 뒤 화면(사이드바·메뉴 버튼·본문)은 AppLayout 이 열려 있는 동안 inert 로 막아 Tab 이 오버레이 밖으로 새지 않는다
 * — 모바일 메뉴 서랍(WD-508)과 같은 방식.
 */
const MOBILE_DIALOG_PROPS = { role: 'dialog', 'aria-modal': true, 'aria-label': 'AI 어시스턴트' } as const;

/**
 * AI 사이드 패널 컴포넌트.
 *
 * - 데스크탑(lg 이상): flex row 내 고정 너비 패널로 표시. 좌측 핸들로 너비 조절 가능.
 * - 모바일(lg 미만): `fixed inset-0` 오버레이로 전체 화면 표시하는 모달 대화상자(WD-606).
 *   → flex row 레이아웃에서 벗어나 메인 콘텐츠 너비를 잠식하지 않는다.
 */
export function AISidePanel() {
  const { isOpen, openFocusOriginRef, sidePanelWidthRef, closeAI } = useAI();
  // 뷰포트가 모바일 너비인지 — 공용 미디어 쿼리 훅으로 리사이즈 시 자동 갱신(WD-372)
  const isMobile = useMediaQuery(MOBILE_MQ);
  // 전체 화면을 다녀오면 이 컴포넌트가 새로 마운트된다 — 바꿔 둔 폭에서 시작한다(WD-1786)
  // eslint-disable-next-line react-hooks/refs -- 마운트 때 시작값으로 한 번만 읽는다. 상태로 올리면 끄는 동안 useAI 를 쓰는 화면이 모두 다시 그려진다
  const [width, setWidth] = useState(() => sidePanelWidthRef.current ?? DEFAULT_WIDTH);
  useEffect(() => {
    sidePanelWidthRef.current = width;
  }, [width, sidePanelWidthRef]);
  const isDragging = useRef(false);
  const startX = useRef(0);
  const startWidth = useRef(0);

  // 포커스 복귀용 refs (#333). 닫힌 패널을 inert로 만들면 내부에 있던 포커스가 <body>(또는 본문 main)로 유실되므로
  // 열 때의 트리거(AIProvider 가 기록한 openFocusOriginRef, WD-579)로 닫힐 때 되돌린다(#328과 같은 결함 방지).
  const panelRef = useRef<HTMLDivElement | null>(null);
  // 닫힘 "전환"만 감지하기 위한 이전 열림 상태.
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = isOpen;

    // 닫힘: 포커스가 갈 곳을 잃었을 때만(패널 내부에 남아 있거나 이미 <body>·본문 main) 여는 트리거로 되돌린다.
    // 브라우저는 inert가 붙은 서브트리의 포커스를 나중에 정리해 <body>로 떨어뜨린다 — 이 이펙트
    // 시점에는 아직 정리 전이라 activeElement가 패널 내부로 잡히므로 "패널 내부인지"로 판정한다.
    // 패널 밖 컨트롤(AI 상태 칩 등)로 닫았으면 포커스가 그 컨트롤에 남아 있으니 건드리지 않는다.
    if (!isOpen && wasOpen) {
      const active = document.activeElement;
      // 「본문으로 건너뛰기」 뒤 main 에 포커스가 남아 있는 경우도 잃음으로 본다(isFocusLost, WD-980)
      const stranded = isFocusLost(active) || !!panelRef.current?.contains(active);
      // 열 때의 포커스 위치가 패널 밖의 살아 있는 요소일 때만 복귀 지점으로 쓴다.
      // 본문 main 은 잃음(isFocusLost)으로 보지만 더 나은 대상이 없을 때의 마지막 복귀 지점으로는 유효하다(WD-980) —
      // 건너뛰기 뒤 Ctrl+K 로 열었으면 닫을 때 페이지 맨 위(body)가 아니라 main 으로 돌려준다.
      // 트리거가 사라졌거나 애초에 없었으면(단축키로 열었고 포커스가 <body>였던 경우) 그대로 둔다.
      const opener = openFocusOriginRef.current;
      const restorable =
        opener instanceof HTMLElement &&
        opener !== document.body &&
        !panelRef.current?.contains(opener) &&
        opener.isConnected;
      if (stranded && restorable) {
        // main 은 마우스 누름으로 tabindex 가 떨어졌을 수 있어 focus() 만으로는 body 로 떨어진다 — tabindex 를 다시 붙여 준다(WD-1039)
        if (isMainContent(opener)) focusMainContent(opener);
        else opener.focus();
      }
    }
  }, [isOpen, openFocusOriginRef]);

  /**
   * 모바일 오버레이 Esc 닫기(WD-649) — 화면을 덮는 모달 대화상자(WD-606)라 Esc 로 닫혀야 한다(서랍 WD-508 과 같은 기대).
   * 닫힌 뒤의 포커스 복귀는 위 닫힘 effect 가 연 트리거(AI 칩 등)로 돌려준다.
   * 데스크탑 사이드 패널은 본문 옆에 함께 보이는 패널이라 Esc 동작을 바꾸지 않는다(ai-fullscreen-escape 의 「사이드 패널 Esc 무동작」).
   * 하위 팝오버가 먼저 쓴 Esc·IME 조합 중 Esc 무시는 AI 전체 화면(WD-61)과 같은 공용 훅의 규칙이다.
   */
  useOverlayEscape(isMobile && isOpen, closeAI);

  /** 데스크탑 전용: 좌측 드래그 핸들로 패널 너비 조절 */
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    isDragging.current = true;
    startX.current = e.clientX;
    startWidth.current = width;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const delta = startX.current - e.clientX;
      const newWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth.current + delta));
      setWidth(newWidth);
    };

    const handleMouseUp = () => {
      isDragging.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, [width]);

  /**
   * 키보드 폭 조절(#339) — 마우스 전용이던 핸들에 window-splitter 조작을 부여한다.
   *
   * 방향 규약: 이 패널은 오른쪽 고정이고 드래그 계산이 `startWidth + (startX - clientX)`라
   * "왼쪽으로 끌면 넓어진다". 화살표도 이를 따라 ←가 폭 증가 / →가 폭 감소다(#332와 동일).
   * aria-valuenow(=폭)와 화살표 방향이 반대로 보이지만, 사용자가 보는 것은 "핸들이 움직이는
   * 방향"이므로 마우스와 일치시키는 편이 혼란이 적다.
   */
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = width + KEY_STEP;
    else if (e.key === 'ArrowRight') next = width - KEY_STEP;
    // Home/End는 노출한 aria-valuemin/max에 맞춘다 — Home=최소 폭, End=최대 폭.
    else if (e.key === 'Home') next = MIN_WIDTH;
    else if (e.key === 'End') next = MAX_WIDTH;
    if (next === null) return;
    // 화살표/Home/End가 배경 스크롤로 새는 것을 막는다.
    e.preventDefault();
    setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next)));
  }, [width]);

  if (isMobile) {
    // 모바일: fixed 오버레이로 렌더링 — flex row 레이아웃에서 완전히 분리
    if (!isOpen) return null;
    return (
      <div {...MOBILE_DIALOG_PROPS} className="fixed inset-0 z-50 bg-background flex flex-col">
        {/* AIChatPanel 내부에서 closeAI context 함수로 닫을 수 있음 */}
        <div className="h-full overflow-hidden">
          <AIChatPanel />
        </div>
      </div>
    );
  }

  // 데스크탑: 기존 flex row 내 인라인 패널
  return (
    <div
      ref={panelRef}
      className={cn(
        // 면은 카드 단계 — 페이지 바탕과 같은 면이라 패널·말풍선 단계가 읽히지 않던 것(WD-755)
        'relative z-10 border-l bg-card transition-[width] duration-200 ease-in-out shrink-0',
        isOpen ? 'w-auto' : 'w-0 overflow-hidden border-l-0'
      )}
      style={{ width: isOpen ? width : 0 }}
      data-testid="ai-side-panel"
      // 닫힘에서는 inert라 접근성 트리에서 빠지므로 랜드마크가 중복 노출되지 않는다(WD-579).
      {...LANDMARK_PROPS}
      // inert: 접힌 패널의 내부 컨트롤 9개를 포커스 순서와 접근성 트리에서 동시에 제거한다(#333).
      // w-0(+overflow-hidden)은 display:none/visibility:hidden이 아니라 포커스를 막지 못해,
      // 전 페이지에서 보이지 않는 탭 스톱이 남아 있었다. aria-hidden은 붙이지 않는다 — inert가 함의한다.
      inert={!isOpen}
    >
      {/* 좌측 리사이즈 핸들 — 마우스 드래그 + 키보드(←/→/Home/End) 양쪽 지원(#339, #332와 동일 처방).
          폭 1px이라 기본 포커스 링이 보이지 않으므로 ring을 안쪽으로 명시한다.
          접힌 패널에서는 부모의 inert가 이 탭 스톱까지 함께 제거한다(#333 회귀 방지). */}
      <div
        className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/20 active:bg-primary/30 focus-visible:bg-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary z-10"
        onMouseDown={handleMouseDown}
        onKeyDown={handleKeyDown}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-label="AI 패널 폭 조절"
        aria-valuenow={width}
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={MAX_WIDTH}
        data-testid="ai-side-panel-resize-handle"
      />
      <div className="h-full overflow-hidden">
        <AIChatPanel />
      </div>
    </div>
  );
}
