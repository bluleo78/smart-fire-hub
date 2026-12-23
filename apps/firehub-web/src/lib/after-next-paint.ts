/**
 * 다음 페인트가 끝난 뒤(rAF → setTimeout 0)에 fn 을 실행하고, 호출하면 예약을 취소하는 함수를 돌려준다.
 * 왜: 무거운 캔버스 작업을 클릭·React 커밋과 같은 프레임에서 바로 돌리면 느린 기기에서 긴 작업(Long Task)이 된다 —
 * 페인트 뒤로 미뤄 화면 응답을 먼저 내보낸다(WD-1281·WD-1699). 작업별 사정은 호출부에 적는다.
 * 주의: fn 은 React 밖(타이머)에서 돌아, 여기서 던진 예외는 오류 경계에 닿지 않는다.
 */
export function afterNextPaint(fn: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const raf = requestAnimationFrame(() => {
    timer = setTimeout(fn, 0);
  });
  return () => {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
  };
}
