/**
 * 저장이 끝나 서버 값으로 다시 맞출 때, 저장 요청을 보낸 뒤 사용자가 더 바꾼 체크는 남긴다 (WD-1974 리뷰 후속).
 *
 * 왜: 저장 중에도 체크박스는 열려 있는데, 다시 읽은 서버 값으로 선택을 통째로 바꾸면 그 사이 바꾼 체크가 경고 없이 사라졌다.
 * 보낸 선택과 지금 선택의 차이(더 켠 것·더 끈 것)만 서버 값 위에 다시 얹는다 — 요청 뒤 바꾼 것이 없으면 서버 값 그대로다.
 *
 * @param serverIds 다시 읽은 서버 값
 * @param submittedIds 저장 요청을 보낼 때의 선택
 * @param currentIds 지금 화면의 선택
 */
export function keepPendingSelection(serverIds: number[], submittedIds: number[], currentIds: number[]): number[] {
  const turnedOff = submittedIds.filter(id => !currentIds.includes(id));
  const turnedOn = currentIds.filter(id => !submittedIds.includes(id) && !serverIds.includes(id));
  return [...serverIds.filter(id => !turnedOff.includes(id)), ...turnedOn];
}
