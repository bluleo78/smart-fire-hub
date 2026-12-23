/**
 * ReportIframe — HTML 리포트를 안전하게 렌더링하는 공통 iframe 컴포넌트.
 *
 * 세 곳에서 재사용: 실행 상세 페이지, 리포트 모달, ReportViewerPage.
 * sandbox 에 allow-scripts 를 주지 않아 리포트 안의 스크립트는 실행되지 않는다.
 * allow-same-origin 은 부모가 contentWindow.print()·문서 높이를 읽기 위해, allow-modals 는 그 print() 가
 * 인쇄 창을 띄우기 위해 필요하다 — Chromium 은 allow-modals 가 없으면 sandbox 문서의 print() 를 조용히 무시한다(WD-343).
 * 스크립트가 막혀 있어 리포트 스스로 alert·print 를 부를 수는 없다.
 * allow-same-origin 은 부모가 리포트 문서의 Esc 를 듣는 데에도 쓴다 — 초점이 iframe 안에 있으면 keydown 이 바깥 문서로
 * 오지 않아 리포트 창이 Esc 로 닫히지 않는다(WD-1747).
 *
 * autoHeight가 true이면 iframe load 후 내부 문서 높이에 맞춰 자동 조절한다.
 * false(기본)이면 부모 컨테이너의 h-full을 따른다 (모달, ReportViewerPage 등).
 */
import { forwardRef, useCallback, useImperativeHandle, useRef } from 'react';

import { isImeComposing } from '@/hooks/useOverlayEscape';
import { REPORT_IFRAME_SANDBOX } from '@/hooks/useReportActions';
import { cn } from '@/lib/utils';

interface ReportIframeProps {
  /** 렌더링할 HTML 문자열 */
  html: string;
  /** 추가 CSS 클래스 */
  className?: string;
  /** true이면 내부 콘텐츠 높이에 맞춰 iframe 높이를 자동 조절한다 */
  autoHeight?: boolean;
}

const ReportIframe = forwardRef<HTMLIFrameElement, ReportIframeProps>(
  ({ html, className, autoHeight = false }, ref) => {
    const innerRef = useRef<HTMLIFrameElement>(null);

    // 외부 ref와 내부 ref를 모두 사용할 수 있도록 연결
    useImperativeHandle(ref, () => innerRef.current as HTMLIFrameElement);

    /**
     * 리포트 문서의 Escape 를 iframe 요소에서 다시 낸다 — 바깥 문서의 대화상자·단축키가 평소처럼 받는다(WD-1747).
     * repeat 를 옮겨야 길게 누른 Esc 를 installEscapeRepeatGuard 가 거른다. 다른 키는 보내지 않는다.
     * 리포트 안 입력칸의 한글 조합 중 Esc 도 보내지 않는다 — 대화상자(Radix)는 조합을 보지 않아 조합 취소가 창까지 닫는다.
     */
    const forwardEscape = useCallback((e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposing(e)) return;
      // 원래 이벤트를 그대로 옮긴다 — 키·repeat·보조키와 bubbles·cancelable 이 같다
      const copy = new KeyboardEvent('keydown', e);
      // 바깥이 Escape 를 썼으면(preventDefault) 안쪽 원래 이벤트의 기본 동작도 막는다
      if (innerRef.current?.dispatchEvent(copy) === false) e.preventDefault();
    }, []);

    /** iframe 로드 완료 시 Escape 전달을 달고, autoHeight 면 내부 문서 높이에 맞춰 iframe 높이를 조절한다 */
    const handleLoad = useCallback(() => {
      const iframe = innerRef.current;
      // load 는 문서마다 한 번이고, 버려지는 문서와 함께 리스너도 사라지므로 따로 떼지 않는다
      const doc = iframe?.contentDocument;
      doc?.addEventListener('keydown', forwardEscape);
      if (!autoHeight || !iframe || !doc?.body) return;
      // scrollHeight로 전체 콘텐츠 높이를 가져온다
      const contentHeight = doc.body.scrollHeight;
      iframe.style.height = `${contentHeight + 32}px`;
    }, [autoHeight, forwardEscape]);

    return (
      <iframe
        ref={innerRef}
        srcDoc={html}
        sandbox={REPORT_IFRAME_SANDBOX}
        title="리포트"
        className={cn('w-full border-0', autoHeight ? '' : 'h-full', className)}
        onLoad={handleLoad}
      />
    );
  },
);

ReportIframe.displayName = 'ReportIframe';

export default ReportIframe;
