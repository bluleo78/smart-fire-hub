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
 * autoHeight가 true이면 내부 문서 높이에 맞춰 iframe 높이를 자동 조절한다 — load 때, 리포트의 details 를 펼치거나
 * 접을 때(목차 링크가 펼치는 것 포함, WD-1807), 입력이 바뀌거나 전환·애니메이션이 끝날 때, iframe 폭이 바뀔 때 다시 잰다.
 * 재기 전에 리포트의 화면 높이(vh) 의존을 화면에서만 끊는다(WD-1824, reportHeight).
 * false(기본)이면 부모 컨테이너의 h-full을 따른다 (모달, ReportViewerPage 등).
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';

import { isImeComposing } from '@/hooks/useOverlayEscape';
import { REPORT_IFRAME_SANDBOX } from '@/hooks/useReportActions';
import { cn } from '@/lib/utils';

import { detachViewportHeight, keepOuterSpace, measureReportHeight, withoutTransitions } from './reportHeight';
import { handleReportLinkClick } from './reportLinks';

/** 여유 32px 는 가로 스크롤 막대 자리다 */
const HEIGHT_MARGIN = 32;

/** 스크롤 막대가 생겼다 없어지며 오가는 것으로 보는 두 폭의 차이 한도 */
const SCROLLBAR_WIDTH_LIMIT = 20;

/** 높이를 바꾼 뒤 이 프레임 수 안에 폭이 돌아오면 우리가 바꾼 높이 때문으로 본다 — 관찰은 같은 프레임, 다시 재기는 다음 프레임이다 */
const FLIP_FRAMES = 3;

/** 폭이 이만큼 잇달아 돌아오면 잰 높이가 매번 달라도 멈춘다 — 끝없이 도는 애니메이션이 높이를 바꾸는 리포트가 있다 */
const MAX_FLIPS = 4;

/** 한 번 잰 결과 — 잴 때의 iframe 폭, 리포트 내용 높이, 멈춘 높이 등으로 늘려 iframe 에 준 높이(여유 제외) */
interface Fit {
  width: number;
  content: number;
  height: number;
}

/** 폭이 오가 큰 높이로 멈춘 상태 — 두 폭 사이의 폭 변화와 전환 끝에서는 height 아래로 줄이지 않는다 */
interface Hold {
  narrow: number;
  wide: number;
  height: number;
}

interface MeasureOptions {
  /** 의존을 끊기 전에 읽어 둔 안쪽 스크롤 위치 */
  scrollBefore?: number;
  /** 전환·애니메이션이 끝난 뒤인가 */
  settled?: boolean;
  /** 잰 내용 높이를 받아, 내용이 그보다 작아도 줄이지 않을 높이를 준다 */
  atLeast?: (content: number) => number;
}

/** 리포트에 아직 도는 CSS 전환이 있나 — 끝없이 도는 @keyframes 애니메이션은 세지 않는다 */
const hasRunningTransition = (doc: Document) =>
  doc.getAnimations().some((animation) => 'transitionProperty' in animation && animation.playState === 'running');

/** 리포트 안쪽 스크롤 위치 — 리포트에 따라 html 이나 body 가 스크롤을 맡는다 */
const innerScroll = (doc: Document) => doc.documentElement.scrollTop + doc.body.scrollTop;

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
    /**
     * 화면 높이 의존을 끊어 둔 리포트 문서 — 문서마다 한 번만 끊고, load 전의 새 문서는 폭이 바뀌어도 재지 않는다.
     * independent 는 내용 높이가 iframe 높이와 다 떨어져 지금 높이에서 몇 번을 재도 값이 같다는 뜻이다.
     */
    const detachedRef = useRef<{ doc: Document; independent: boolean } | null>(null);
    /** 마지막 두 번 잰 결과(최근 것이 앞) — 폭이 두 값을 오가는지 알아본다 */
    const fitsRef = useRef<Fit[]>([]);
    /** 멈춘 상태(없으면 null) */
    const heldRef = useRef<Hold | null>(null);
    /** 높이를 바꾼 뒤 FLIP_FRAMES 를 세는 프레임 번호 — 0 이면 바꾼 지 오래됐다 */
    const flipFrameRef = useRef(0);
    /** 높이를 바꾸자마자 폭이 앞 폭으로 돌아온 일이 잇달아 일어난 횟수 */
    const flipsRef = useRef(0);
    /** 전환·애니메이션 끝에서 다시 재려고 잡아 둔 프레임 번호(없으면 0) */
    const settleFrameRef = useRef(0);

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

    /** 방금 높이를 바꿨다고 적고 FLIP_FRAMES 뒤에 지운다 */
    const countFlipFrames = useCallback(() => {
      const tick = (left: number) => {
        flipFrameRef.current = left ? requestAnimationFrame(() => tick(left - 1)) : 0;
        if (!left) flipsRef.current = 0;
      };
      cancelAnimationFrame(flipFrameRef.current);
      tick(FLIP_FRAMES);
    }, []);

    /**
     * autoHeight 면 내부 문서 높이에 맞춰 iframe 높이를 정하고, 잰 결과를 돌려준다 (WD-1807).
     * 화면 높이 의존을 다 끊은 문서는 지금 높이에서 잰다 — iframe 을 줄였다 늘리면 높이 미디어 쿼리가 꺼졌다 켜져
     * 애니메이션이 되살아나고, 그 끝에서 또 재는 일이 되풀이된다(WD-1824).
     * 아직 끊기 전(load 전의 toggle 등)이거나 다 끊지 못한 문서는 지금 높이를 둔 채 재면 줄지 않거나 잴 때마다 자라,
     * iframe 기본 높이(150px)로 되돌리고 잰다.
     * 0 으로 줄이지는 않는다 — 내용을 %높이 상자 안에서 스크롤하는 리포트는 상자까지 0 이 돼 사라진다.
     * 내용 높이를 읽는 법은 measureReportHeight 가 맡는다(WD-1824).
     *
     * 브라우저 찾기(Ctrl+F)는 접힌 곳을 펼치면서 toggle 보다 먼저 안쪽을 찾은 자리로 스크롤한다. 높이를 맞추면 안쪽 스크롤이
     * 사라져 찾은 글자가 화면 밖으로 밀리므로, 줄어든 만큼 바깥 화면(AppLayout 의 main)을 대신 스크롤한다.
     * 재기 전에 안쪽 스크롤이 이미 사라졌으면(load 때 의존을 끊으며) 그 전에 읽은 값을 scrollBefore 로 받는다.
     * settled 는 전환이 끝난 뒤라는 뜻이다 — 전환을 끄고 재도 보이던 움직임을 끊지 않는다.
     */
    const measureAndApply = useCallback(({ scrollBefore, settled = false, atLeast = () => 0 }: MeasureOptions = {}): Fit | null => {
      const iframe = innerRef.current;
      const doc = iframe?.contentDocument;
      if (!autoHeight || !iframe || !doc?.body) return null;
      const before = scrollBefore ?? innerScroll(doc);
      const heightBefore = iframe.style.height;
      const measure = () => {
        const content = measureReportHeight(doc);
        const measured: Fit = { width: iframe.offsetWidth, content, height: Math.max(content, atLeast(content)) };
        iframe.style.height = `${measured.height + HEIGHT_MARGIN}px`;
        return measured;
      };
      // 접힌 곳에 숨어 있던 의존은 load 때 드러나지 않는다 — 새 높이에서 값이 달라지면 null 을 주고 이제부터 되돌려 잰다.
      // 전환이 걸린 리포트는 새 높이로 바뀌는 중이라 달라진 값이 바로 보이지 않아, 전환이 끝난 뒤 전환을 끄고 확인한다
      const measureInPlace = (): Fit | null => {
        const measured = measure();
        return measureReportHeight(doc) === measured.content ? measured : null;
      };
      const detached = detachedRef.current;
      let fit: Fit | null = null;
      if (detached?.doc === doc && detached.independent) {
        fit = settled ? withoutTransitions(doc, measureInPlace) : measureInPlace();
        detached.independent = fit !== null;
      }
      fit ??= withoutTransitions(doc, () =>
        keepOuterSpace(iframe, () => {
          iframe.style.height = '';
          return measure();
        }),
      );
      iframe.closest('main')?.scrollBy(0, before - innerScroll(doc));
      if (iframe.style.height !== heightBefore) countFlipFrames();
      return fit;
    }, [autoHeight, countFlipFrames]);

    /** 멈춘 동안 줄이지 않을 높이 — 멈추지 않았으면 0 */
    const heldFloor = useCallback(() => heldRef.current?.height ?? 0, []);

    /** 잰 결과를 기억하고(최근 것이 앞) 멈춤을 푼다 */
    const remember = useCallback((...fits: Fit[]) => {
      fitsRef.current = fits;
      heldRef.current = null;
    }, []);

    /** 내용이 바뀌었을 수 있을 때(load·펼치기·입력·목차 이동) 다시 잰다 — 앞서 잰 높이는 낡았으므로 기억을 새로 시작한다 */
    const fitHeight = useCallback((options?: MeasureOptions) => {
      const fit = measureAndApply(options);
      if (fit) remember(fit);
    }, [measureAndApply, remember]);

    /**
     * 앞 폭의 기억과 멈춤은 둔 채 가장 최근 결과만 다시 잰다.
     * 폭이 오가 큰 높이로 멈춘 동안에는 멈춘 높이 아래로 줄이지 않는다 — 줄이면 폭이 다시 오간다.
     * 그 위에서는 줄여도 스크롤 막대가 그대로라 오가지 않는다.
     */
    const refitLatest = useCallback((settled = false) => {
      const [, ...older] = fitsRef.current;
      const fit = measureAndApply({ settled, atLeast: heldFloor });
      if (fit) fitsRef.current = [fit, ...older];
    }, [heldFloor, measureAndApply]);

    /**
     * 전환·애니메이션이 끝나면 다시 잰다 (WD-1824). 끝은 요소마다 오므로 모아서 프레임마다 한 번만 잰다.
     * 화면 높이 의존을 다 끊지 못한 문서는 넘긴다 — 높이를 바꾼 것이 새 전환을 일으켜 끝없이 되풀이될 수 있다.
     * 도는 전환이 남았으면 전환을 끄지 않고 잰다 — 끄면 아직 도는 전환이 끝으로 건너뛴다. 그 끝에서 다시 잰다.
     * 앞 폭의 기억은 남긴다 — 폭에 따른 전환이 있으면 전환 끝에서 바꾼 높이가 폭을 되돌린다.
     * 폭이 두 값을 오가 큰 높이로 멈춘 것도 그대로 둔다 — 폭 변화가 일으킨 전환이 멈춤을 풀면 다시 오간다.
     */
    const scheduleSettled = useCallback(() => {
      const independentDoc = () => {
        const detached = detachedRef.current;
        return detached?.independent && detached.doc === innerRef.current?.contentDocument ? detached.doc : null;
      };
      if (settleFrameRef.current || !independentDoc()) return;
      settleFrameRef.current = requestAnimationFrame(() => {
        settleFrameRef.current = 0;
        const doc = independentDoc();
        if (!doc) return;
        // 바꿀 높이가 없으면(hover 색 전환 등) 여기서 끝낸다
        const height = Math.max(measureReportHeight(doc), heldFloor());
        if (height === fitsRef.current[0]?.height) return;
        refitLatest(!hasRunningTransition(doc));
      });
    }, [heldFloor, refitLatest]);

    useEffect(
      () => () => {
        cancelAnimationFrame(settleFrameRef.current);
        cancelAnimationFrame(flipFrameRef.current);
        settleFrameRef.current = 0;
        flipFrameRef.current = 0;
      },
      [],
    );

    /**
     * iframe 폭이 바뀌면 줄 수가 달라지므로 다시 잰다 (WD-1824).
     * 높이를 바꾸면 바깥 스크롤 막대가 생겼다 없어지며 폭이 두 값을 끝없이 오갈 수 있어,
     * 높이를 바꾼 직후 앞 폭으로 돌아왔고 두 폭 차이가 막대만 하면 큰 높이로 두고 멈춘다.
     * 다만 그 폭에서 다시 잰 높이가 기억과 같을 때만이다 — 마우스를 올려 펼친 것이 닫히며 돌아온 폭이면 기억은 펼쳤을 때의
     * 높이라, 그것으로 멈추면 빈 자리가 남는다. 폭에 따른 전환이 막 시작했을 수 있어 전환을 끄고 끝난 높이로 견준다
     * (이때는 무관한 전환이 돌고 있어도 끝으로 건너뛴다 — 폭이 일으킨 전환과 가릴 수 없다).
     */
    const fitWidthChange = useCallback(() => {
      const iframe = innerRef.current;
      if (!iframe || !detachedRef.current || iframe.contentDocument !== detachedRef.current.doc) return;
      const width = iframe.offsetWidth;
      const [last, previous] = fitsRef.current;
      if (last?.width === width) return;
      const held = heldRef.current;
      if (held && width >= held.narrow && width <= held.wide) {
        refitLatest();
        return;
      }
      const flipped =
        flipFrameRef.current !== 0 && previous?.width === width && Math.abs(last.width - width) <= SCROLLBAR_WIDTH_LIMIT;
      if (flipped) flipsRef.current += 1;
      const holds = (content: number) => flipped && (content === previous.content || flipsRef.current >= MAX_FLIPS);
      const fit = measureAndApply({ settled: flipped, atLeast: (content) => (holds(content) ? last.height : 0) });
      if (!fit) return;
      remember(...(last ? [fit, last] : [fit]));
      if (holds(fit.content)) heldRef.current = { narrow: Math.min(width, last.width), wide: Math.max(width, last.width), height: fit.height };
    }, [measureAndApply, refitLatest, remember]);

    /** 펼치기·입력으로 내용이 바뀌면 다시 잰다 */
    const handleContentChange = useCallback(() => fitHeight(), [fitHeight]);

    /** 링크 처리(WD-1775) — 목차 이동이 접힌 곳을 펼치면 스크롤 전에 높이를 맞춘다(WD-1807) */
    const handleClick = useCallback(
      (e: MouseEvent) => handleReportLinkClick(e, handleContentChange),
      [handleContentChange],
    );

    /** 리포트 문서에 Escape 전달(WD-1747)·링크 처리(WD-1775)·높이 다시 재기(WD-1807·WD-1824)를 단다. 같은 문서에 다시 불러도 한 번만 달린다 */
    const attachListeners = useCallback(
      (doc: Document) => {
        attachedDocRef.current = doc;
        doc.addEventListener('keydown', forwardEscape);
        doc.addEventListener('click', handleClick);
        // toggle 은 버블하지 않으므로 capture 로 받는다. 전환·애니메이션은 시작할 때는 높이가 덜 바뀌어 끝날 때 잰다(WD-1824)
        for (const type of ['toggle', 'change']) doc.addEventListener(type, handleContentChange, true);
        // 도는 전환이 끊기면(요소가 숨는 등) 끝이 오지 않으므로 transitioncancel 도 받는다
        for (const type of ['transitionend', 'transitioncancel', 'animationend']) doc.addEventListener(type, scheduleSettled, true);
      },
      [forwardEscape, handleClick, handleContentChange, scheduleSettled],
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

    /**
     * iframe 요소의 폭 변화를 지켜본다 (WD-1824). 관찰 콜백 안에서 곧바로 높이를 바꾸면
     * 「ResizeObserver loop」 오류가 나므로 다음 프레임에 잰다.
     */
    useEffect(() => {
      const iframe = innerRef.current;
      if (!autoHeight || !iframe) return;
      let frame = 0;
      const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fitWidthChange);
      });
      observer.observe(iframe);
      return () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
      };
    }, [autoHeight, fitWidthChange]);

    /** iframe 로드 완료 시 리스너를 확실히 달고, autoHeight 면 내부 문서 높이에 맞춰 iframe 높이를 조절한다 */
    const handleLoad = useCallback(() => {
      // load 는 문서마다 한 번이고, 버려지는 문서와 함께 리스너도 사라지므로 따로 떼지 않는다
      const doc = innerRef.current?.contentDocument;
      cancelAnimationFrame(waitFrameRef.current);
      if (doc) attachListeners(doc);
      const scrollBefore = doc?.body ? innerScroll(doc) : undefined;
      // 화면 높이 의존을 먼저 끊고 잰다 — 같은 문서에 두 번 끊지 않는다(WD-1824)
      if (autoHeight && doc?.body && doc !== detachedRef.current?.doc && innerRef.current) {
        detachedRef.current = { doc, independent: detachViewportHeight(innerRef.current, doc) };
      }
      fitHeight({ scrollBefore });
    }, [autoHeight, attachListeners, fitHeight]);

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
