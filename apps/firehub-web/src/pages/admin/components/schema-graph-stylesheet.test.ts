import { describe, expect, it } from 'vitest';

import { buildStylesheet } from './schema-graph-stylesheet';

// #418: 관계(edge) 라벨이 길면 잘림 없이 렌더돼 인접 노드를 뒤덮던 결함의 회귀 방지 테스트.
// 캔버스 렌더 결과는 픽셀 단위라 E2E로 검증하기 어려우므로, cytoscape 스타일시트가
// node와 동일하게 text-wrap/text-max-width를 갖는지 유닛 테스트로 고정한다.
describe('SchemaGraph buildStylesheet', () => {
  it('edge 셀렉터가 node와 동일하게 라벨 폭 제한을 갖는다', () => {
    const stylesheet = buildStylesheet(false) as Array<{ selector: string; style: Record<string, unknown> }>;

    const nodeRule = stylesheet.find((rule) => rule.selector === 'node');
    const edgeRule = stylesheet.find((rule) => rule.selector === 'edge');

    expect(nodeRule?.style['text-wrap']).toBe('ellipsis');
    expect(nodeRule?.style['text-max-width']).toBeTruthy();

    expect(edgeRule?.style['text-wrap']).toBe('ellipsis');
    expect(edgeRule?.style['text-max-width']).toBeTruthy();
  });

  // WD-1699: 축소된 관계 라벨만 생략한다. 타입 이름까지 생략하면 200개 규모 첫 화면(최소 배율 0.2)에서 이름이 하나도 안 보인다.
  it('축소했을 때 관계 라벨만 생략하고 타입 이름은 늘 그린다', () => {
    const stylesheet = buildStylesheet(false) as Array<{ selector: string; style: Record<string, unknown> }>;
    const nodeRule = stylesheet.find((rule) => rule.selector === 'node');
    const edgeRule = stylesheet.find((rule) => rule.selector === 'edge');

    expect(nodeRule?.style).not.toHaveProperty('min-zoomed-font-size');
    expect(edgeRule?.style['min-zoomed-font-size']).toBe(4);
  });

  // WD-1960: 옮긴 거리가 있는 관계만 이름을 비켜 놓는다.
  it('labelDx 가 있는 관계는 그 거리만큼 이름을 옮긴다', () => {
    const stylesheet = buildStylesheet(false) as Array<{ selector: string; style: Record<string, unknown> }>;

    expect(stylesheet.find((rule) => rule.selector === 'edge[labelDx]')?.style).toEqual({
      'text-margin-x': 'data(labelDx)',
      'text-margin-y': 'data(labelDy)',
    });
  });

  // WD-2086: 기본 방향의 고리는 제어점 하나가 타입 정왼쪽 56px 이라, 긴 이름 상자 안에 묻혀 선이 그려지지 않는다.
  it('자기 관계의 고리는 타입 상자 위쪽에 둔다', () => {
    const stylesheet = buildStylesheet(false) as Array<{ selector: string; style: Record<string, unknown> }>;

    expect(stylesheet.find((rule) => rule.selector === 'edge:loop')?.style).toEqual({
      'loop-direction': '-30deg',
      'loop-sweep': '-60deg',
    });
  });

  // WD-1722: 채우는 중 클래스는 크기를 유지한 채 숨기고(visibility), 맨 끝 — filtered-out 바로 뒤 — 에 둔다.
  it('채우는 중 클래스는 visibility:hidden 이고 filtered-out 규칙 바로 뒤 맨 끝에 있다', () => {
    const stylesheet = buildStylesheet(false) as Array<{ selector: string; style: Record<string, unknown> }>;
    const last = stylesheet[stylesheet.length - 1];
    expect(last).toEqual({ selector: '.schema-filling', style: { visibility: 'hidden' } });
    expect(stylesheet[stylesheet.length - 2].selector).toBe('.filtered-out');
  });

  // #507: 엣지 라벨 배경(text-background-color)이 리터럴 고정값이 아니라 실제 페이지 배경
  // (--background 계산값)을 따라가는지 확인 — 테마 컬러(indigo/ocean/sunset)마다 달라지는 값이다.
  it('background 인자를 넘기면 엣지 라벨 배경이 그 값을 따른다', () => {
    const stylesheet = buildStylesheet(true, 'oklch(0.12 0.015 210)') as Array<{
      selector: string;
      style: Record<string, unknown>;
    }>;
    const edgeRule = stylesheet.find((rule) => rule.selector === 'edge');
    expect(edgeRule?.style['text-background-color']).toBe('oklch(0.12 0.015 210)');
  });

  // WD-1070: cytoscape 는 background-color 의 rgba 알파를 버린다 — 배경 tint 는 불투명 base 색 +
  // background-opacity 로 표현해야 한다. selected 규칙이 이를 덮어쓰면 선택 노드만 원색으로 돌아간다.
  it.each([
    [false, 0.1],
    [true, 0.14],
  ])('node 배경은 data(bg) + background-opacity 로 tint 한다 (isDark=%s)', (isDark, alpha) => {
    const stylesheet = buildStylesheet(isDark) as Array<{ selector: string; style: Record<string, unknown> }>;
    const nodeRule = stylesheet.find((rule) => rule.selector === 'node');
    const selectedRule = stylesheet.find((rule) => rule.selector === 'node:selected');

    expect(nodeRule?.style['background-color']).toBe('data(bg)');
    expect(nodeRule?.style['background-opacity']).toBe(alpha);
    expect(selectedRule?.style).not.toHaveProperty('background-color');
    expect(selectedRule?.style).not.toHaveProperty('background-opacity');
  });
});
