/**
 * 동적 import(코드 분할 청크) 를 받지 못해 난 오류인지 가린다 (WD-1279).
 * 배포로 옛 청크가 사라졌거나 네트워크가 끊기면 브라우저마다 다른 문구로 TypeError 를 던진다 —
 * 이 경우만 「새로고침」 안내로 처리하고, 그 밖의 렌더 오류는 원래 경계(PageErrorBoundary)로 올려 버그가 가려지지 않게 한다.
 */
const CHUNK_LOAD_PATTERNS = [
  /Failed to fetch dynamically imported module/i, // Chromium
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS/i, // vite 의 의존 CSS 미리 받기 실패
];

export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'ChunkLoadError') return true;
  return CHUNK_LOAD_PATTERNS.some((p) => p.test(error.message));
}
