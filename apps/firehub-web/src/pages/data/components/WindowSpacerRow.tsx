/**
 * 행 가상화 빈 줄(WD-1415) — 그리지 않은 행들이 차지할 높이를 채워 스크롤 길이와 행 위치를 그대로 둔다.
 * overflow-anchor: none — 스크롤 막대를 끌어 한 번에 멀리 가면 화면에 이 빈 줄만 있는데, 브라우저가 이것(또는 그 뒤 행)을
 * 스크롤 고정 기준으로 삼으면 새 행이 그려질 때 본문이 맨 끝까지 밀려 내려간다(WD-1987).
 * 내용이 없는 자리 표시라 보조기술에는 숨기고(aria-hidden), 칸 여백·테두리 없이 높이만 갖는다.
 * 데이터셋 목록과 카테고리 목록이 함께 쓰며, 열 수가 달라 colSpan 을 받는다(WD-1987).
 */
export function WindowSpacerRow({ height, colSpan }: { height: number; colSpan: number }) {
  return (
    <tr aria-hidden="true" style={{ overflowAnchor: 'none' }}>
      <td colSpan={colSpan} style={{ height, padding: 0, border: 0 }} />
    </tr>
  );
}
