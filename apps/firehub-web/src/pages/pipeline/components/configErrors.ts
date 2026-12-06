/**
 * 트리거 대화상자(추가·편집)의 config 검증 오류 정리 (WD-1232).
 *
 * config 필드가 바뀔 때, 값이 실제로 바뀐 칸의 오류만 지운다.
 * 이전에는 한 칸만 고쳐도 다른 칸의 오류(문구·aria-invalid)까지 전부 사라졌다.
 * 오류 키는 config 키와 같으므로 별도 매핑 없이 키로 비교한다.
 *
 * - name 오류는 config 와 무관하므로 항상 유지한다.
 * - 값 비교는 JSON.stringify 동등 — datasetIds 같은 배열이 같은 내용의 새 배열이면 안 바뀐 것으로 본다.
 * - 지울 오류가 없으면 errors 를 그대로 돌려 불필요한 리렌더를 막는다.
 */
export function clearChangedConfigErrors(
  errors: Record<string, string>,
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, string> {
  let changed = false;
  const result: Record<string, string> = {};
  for (const [key, message] of Object.entries(errors)) {
    // name 은 그대로 보존, 그 밖의 키는 값이 달라졌을 때만 제거
    if (key !== 'name' && JSON.stringify(prev[key]) !== JSON.stringify(next[key])) {
      changed = true;
      continue;
    }
    result[key] = message;
  }
  return changed ? result : errors;
}
