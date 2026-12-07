/**
 * 저장 쿼리 실행 키 생성 (WD-1245).
 *
 * 화면이 쿼리 실행 요청마다 새 키를 만들어 헤더(X-Query-Run-Key)로 보내고, 그 실행을 버릴 때 같은 키로 서버에 취소를 요청한다.
 * crypto.randomUUID 는 보안 컨텍스트(https·localhost)에서만 있으므로, 없으면 crypto.getRandomValues 로 RFC4122 v4 문자열을 직접 만든다.
 */
export function newRunKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // v4 표식: 7번째 바이트 상위 4비트 = 0100, 9번째 바이트 상위 2비트 = 10
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
