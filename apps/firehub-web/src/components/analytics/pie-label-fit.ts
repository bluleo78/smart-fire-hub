/**
 * 파이·도넛 조각 라벨을 남은 폭에 맞추는 순수 함수(WD-2075) — 좁은 위젯에서 라벨이 그림 밖으로 잘리지 않게 한다.
 */
import { ellipsize } from '../../lib/text-fit';

/** 라벨 끝과 그림 가장자리 사이에 남기는 여유(px) */
const EDGE_GAP = 4;

/**
 * 라벨 기준점에서 그림 가장자리까지 글자가 쓸 수 있는 폭(px, 음수면 0).
 * recharts 가 준 x·textAnchor 에 따라 글자가 뻗는 방향이 달라진다. middle 은 양쪽으로 뻗으므로
 * 가까운 쪽의 두 배에서 양 끝 여유를 뺀다. textAnchor 가 없으면 SVG 기본값인 start 로 본다.
 */
export function pieLabelRoom(anchor: { x: number; textAnchor?: string }, plotWidth: number): number {
  const { x, textAnchor } = anchor;
  let room = plotWidth - x - EDGE_GAP;
  if (textAnchor === 'end') room = x - EDGE_GAP;
  if (textAnchor === 'middle') room = Math.min(x, plotWidth - x) * 2 - EDGE_GAP * 2;
  return Math.max(0, room);
}

/**
 * 「이름 (비율)」을 maxWidth 에 맞춘다. 안 들어가면 비율은 지키고 이름만 말줄임하고,
 * 이름이 한 글자도 안 남으면 비율만, 그것도 안 들어가면 빈 문자열을 돌려준다.
 */
export function fitPieLabel(
  name: string,
  percentText: string,
  maxWidth: number,
  measure: (s: string) => number,
): string {
  const suffix = ` (${percentText})`;
  if (measure(name + suffix) <= maxWidth) return name + suffix;

  // 접미사까지 붙인 폭으로 잰다 — 따로 재서 빼면 소수점 차이로 마지막 검사가 어긋나 이름이 통째로 빠질 수 있다
  const shortName = ellipsize(name, maxWidth, (s) => measure(s + suffix));
  // 「… (60%)」처럼 이름 정보가 없는 라벨은 내지 않는다
  if (shortName !== '…') return shortName + suffix;

  return measure(percentText) <= maxWidth ? percentText : '';
}
