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
 * 링크 클릭도 같은 방식으로 부모가 받는다 — 그냥 두면 iframe 이 이동해 리포트가 사라진다(WD-1775, reportLinks).
 *
 * autoHeight가 true이면 내부 문서 높이에 맞춰 iframe 높이를 자동 조절한다 — load 때, 그리고 리포트의
 * details 를 펼치거나 접을 때(목차 링크가 펼치는 것 포함) 다시 잰다(WD-1807).
 * false(기본)이면 부모 컨테이너의 h-full을 따른다 (모달, ReportViewerPage 등).
 */
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';

import { isImeComposing } from '@/hooks/useOverlayEscape';
import { REPORT_IFRAME_SANDBOX } from '@/hooks/useReportActions';
import { cn } from '@/lib/utils';

import { handleReportLinkClick } from './reportLinks';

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
    /** 리스너를 이미 단 리포트 문서 — html 이 바뀌면 새 문서와 가린다 */
    const attachedDocRef = useRef<Document | null>(null);
    /** 새 문서를 기다리는 requestAnimationFrame 번호 */
    const waitFrameRef = useRef(0);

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

    /**
     * autoHeight 면 내부 문서 높이에 맞춰 iframe 높이를 다시 잰다 (WD-1807).
     * 지금 높이를 둔 채 재면 100vh 리포트가 잴 때마다 여유만큼 자라고 접어도 줄지 않으므로, 늘 iframe 기본 높이(150px)로
     * 되돌리고 잰다. 0 으로 줄이지는 않는다 — 내용을 100vh 상자 안에서 스크롤하는 리포트는 상자까지 0 이 돼 사라진다.
     * html 상자 높이는 body 바깥 여백까지 담고, body 의 scrollHeight 는 body 가 스크롤 상자인 리포트의 가려진 내용까지 담아 큰 쪽을 쓴다.
     * documentElement.scrollHeight 는 iframe 높이보다 작아지지 않아 짧은 리포트에 빈 자리를 남기므로 쓰지 않는다.
     *
     * 브라우저 찾기(Ctrl+F)는 접힌 곳을 펼치면서 toggle 보다 먼저 안쪽을 찾은 자리로 스크롤한다. 높이를 맞추면 안쪽 스크롤이
     * 사라져 찾은 글자가 화면 밖으로 밀리므로, 줄어든 만큼 바깥 화면(AppLayout 의 main)을 대신 스크롤한다.
     */
    const fitHeight = useCallback(() => {
      const iframe = innerRef.current;
      const doc = iframe?.contentDocument;
      if (!autoHeight || !iframe || !doc?.body) return;
      // 리포트에 따라 html 이나 body 가 스크롤을 맡는다
      const innerScroll = () => doc.documentElement.scrollTop + doc.body.scrollTop;
      const scrollBefore = innerScroll();
      // 되돌린 동안 지금 높이만큼 여백을 채워 바깥 화면의 스크롤 위치가 잘리지 않게 한다 — 모두 동기라 그려지지 않는다
      iframe.style.marginBottom = `${iframe.offsetHeight}px`;
      iframe.style.height = '';
      const contentHeight = Math.max(doc.documentElement.offsetHeight, doc.body.scrollHeight);
      // 여유 32px 는 가로 스크롤 막대 자리다
      iframe.style.height = `${contentHeight + 32}px`;
      iframe.style.marginBottom = '';
      iframe.closest('main')?.scrollBy(0, scrollBefore - innerScroll());
    }, [autoHeight]);

    /** 링크 처리(WD-1775) — 목차 이동이 접힌 곳을 펼치면 스크롤 전에 높이를 맞춘다(WD-1807) */
    const handleClick = useCallback((e: MouseEvent) => handleReportLinkClick(e, fitHeight), [fitHeight]);

    /** 리포트 문서에 Escape 전달(WD-1747)·링크 처리(WD-1775)·높이 다시 재기(WD-1807)를 단다. 같은 문서에 다시 불러도 한 번만 달린다 */
    const attachListeners = useCallback(
      (doc: Document) => {
        attachedDocRef.current = doc;
        doc.addEventListener('keydown', forwardEscape);
        doc.addEventListener('click', handleClick);
        // toggle 은 버블하지 않으므로 capture 로 받는다
        doc.addEventListener('toggle', fitHeight, true);
      },
      [forwardEscape, handleClick, fitHeight],
    );

    /**
     * load 는 그림까지 다 받아야 오므로, 새 리포트 문서가 생기는 대로 리스너를 단다(WD-1775).
     * 그림이 느린 리포트는 글이 먼저 보여, load 만 기다리면 그 사이 누른 링크가 리포트를 바꿔 버린다.
     * 문서가 바뀌는 때를 알리는 이벤트가 없어 프레임마다 보고, 늦어도 handleLoad 에서 멈춘다
     * (layout effect 라 load 보다 늦게 시작해 멈출 때를 놓치는 일이 없다).
     */
    useLayoutEffect(() => {
      const check = () => {
        const doc = innerRef.current?.contentDocument;
        if (doc && doc !== attachedDocRef.current && doc.URL === 'about:srcdoc') attachListeners(doc);
        else waitFrameRef.current = requestAnimationFrame(check);
      };
      waitFrameRef.current = requestAnimationFrame(check);
      return () => cancelAnimationFrame(waitFrameRef.current);
    }, [html, attachListeners]);

    /** iframe 로드 완료 시 리스너를 확실히 달고, autoHeight 면 내부 문서 높이에 맞춰 iframe 높이를 조절한다 */
    const handleLoad = useCallback(() => {
      // load 는 문서마다 한 번이고, 버려지는 문서와 함께 리스너도 사라지므로 따로 떼지 않는다
      const doc = innerRef.current?.contentDocument;
      cancelAnimationFrame(waitFrameRef.current);
      if (doc) attachListeners(doc);
      fitHeight();
    }, [attachListeners, fitHeight]);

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
