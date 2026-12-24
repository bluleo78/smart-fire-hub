import cytoscape from 'cytoscape';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';

import { buildStylesheet, createNameSwitch, FILTERED_OUT, LAYOUT_PENDING } from './instance-graph-stylesheet';

// #418: 관계(edge) 라벨이 길면 잘림 없이 렌더돼 인접 노드를 뒤덮던 결함의 회귀 방지 테스트.
// 캔버스 렌더 결과는 픽셀 단위라 E2E로 검증하기 어려우므로, cytoscape 스타일시트가
// node와 동일하게 text-wrap/text-max-width를 갖는지 유닛 테스트로 고정한다.
describe('InstanceGraph buildStylesheet', () => {
  it('edge 셀렉터가 node와 동일하게 라벨 폭 제한을 갖는다', () => {
    // (#396) 스타일시트가 타입 팔레트를 인자로 받게 되어(윤곽선 색 매퍼) 최소 팔레트를 넘긴다.
    const stylesheet = buildStylesheet(false, createTypePalette(['Incident'])) as Array<{ selector: string; style: Record<string, unknown> }>;

    const nodeRule = stylesheet.find((rule) => rule.selector === 'node');
    const edgeRule = stylesheet.find((rule) => rule.selector === 'edge');

    expect(nodeRule?.style['text-wrap']).toBe('ellipsis');
    expect(nodeRule?.style['text-max-width']).toBeTruthy();

    expect(edgeRule?.style['text-wrap']).toBe('ellipsis');
    expect(edgeRule?.style['text-max-width']).toBeTruthy();
  });

  // #507: 엣지 라벨 배경(text-background-color)이 리터럴 고정값이 아니라 실제 페이지 배경
  // (--background 계산값)을 따라가는지 확인 — 테마 컬러(indigo/ocean/sunset)마다 달라지는 값이다.
  it('background 인자를 넘기면 엣지 라벨 배경이 그 값을 따른다', () => {
    const stylesheet = buildStylesheet(true, createTypePalette(['Incident']), 'oklch(0.12 0.015 210)') as Array<{
      selector: string;
      style: Record<string, unknown>;
    }>;
    const edgeRule = stylesheet.find((rule) => rule.selector === 'edge');
    expect(edgeRule?.style['text-background-color']).toBe('oklch(0.12 0.015 210)');
  });

  // WD-1826: 이름은 감춘 채로 만든다 — 배율 1 이상에서 되살리는 것은 createNameSwitch 다.
  it('노드·관계·묶음 상자 이름을 감춘다', () => {
    const rules = buildStylesheet(false, createTypePalette(['Incident'])) as Array<{
      selector: string;
      style: Record<string, unknown>;
    }>;
    for (const selector of ['node', 'edge', ':parent']) {
      expect(rules.find((rule) => rule.selector === selector)!.style['min-zoomed-font-size']).toBe(9999);
    }
    // 숨김 클래스 규칙은 다른 display 규칙보다 우선해야 하므로 늘 맨 끝이다.
    expect(rules.slice(-2).map((rule) => rule.selector)).toEqual([`.${FILTERED_OUT}`, `.${LAYOUT_PENDING}`]);
  });

  // WD-377: 타입 묶기 부모(접힌 메타노드)의 라벨에 노드 수(「Incident (30)」)가 붙어도 윤곽선은 타입 색으로 고르고,
  // 같은 관계를 합친 엣지(count>1)는 건수에 비례해 굵어진다.
  it('묶기 부모 윤곽선은 라벨이 아니라 data(type)으로 고르고, 합친 엣지는 count 로 굵기를 정한다', () => {
    const palette = createTypePalette(['Incident', 'Building']);
    const stylesheet = buildStylesheet(false, palette) as Array<{ selector: string; style: Record<string, unknown> }>;
    const parentRule = stylesheet.find((rule) => rule.selector === ':parent');
    const contour = parentRule?.style['border-color'] as (ele: { data(key: string): string }) => string;
    const ele = { data: (key: string) => (key === 'type' ? 'Building' : 'Building (6)') };
    expect(contour(ele)).toBe(palette.contour('Building', false));

    const mergedRule = stylesheet.find((rule) => rule.selector === 'edge[count > 1]');
    expect(mergedRule?.style.width).toBe('mapData(count, 2, 50, 2, 6)');
    // 선택 규칙(width 2)보다 뒤에 있어야 선택해도 합친 엣지의 굵기가 유지된다
    const order = (sel: string) => stylesheet.findIndex((rule) => rule.selector === sel);
    expect(order('edge[count > 1]')).toBeGreaterThan(order('edge:selected'));

    // 접힌 메타노드는 자식이 빠져 :parent 가 아니므로 node 규칙이 칠한다 — 그때도 data(type) 으로 타입 윤곽선을 고른다
    const nodeRule = stylesheet.find((rule) => rule.selector === 'node');
    const nodeContour = nodeRule?.style['border-color'] as (ele: { data(key: string): string }) => string;
    expect(nodeContour(ele)).toBe(palette.contour('Building', false));
  });
});

// WD-1826: 배율 1 을 넘나들 때 스타일시트를 다시 넣지 않고 요소의 속성 하나만 바꿔 이름을 되살리고 감춘다.
describe('createNameSwitch', () => {
  const palette = createTypePalette(['Incident']);
  const item = (id: string, extra = {}) => ({ data: { id, label: id, type: 'Incident', color: '#ff0000', ...extra } });
  let cy: cytoscape.Core;

  /** 펼친 상자·노드·관계가 하나씩은 있는 그래프와 스위치 */
  function setup() {
    cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: buildStylesheet(false, palette),
      elements: [
        item('box', { isGroup: true }),
        item('a', { parent: 'box' }),
        item('b'),
        item('ab', { source: 'a', target: 'b' }),
      ],
    });
    return createNameSwitch(cy);
  }
  /** 이름이 그려지는 요소들 */
  const shownIds = () =>
    cy
      .elements()
      .filter((ele) => ele.numericStyle('min-zoomed-font-size') === 0)
      .map((ele) => ele.id())
      .sort();
  afterEach(() => cy.destroy());

  it('처음에는 감추고, 되살렸다가 다시 감춘다 — 스타일시트를 다시 넣지도, 이름 고르기를 부르는 이벤트를 내지도 않는다', () => {
    const show = setup();
    const setStyle = vi.spyOn(cy, 'setStyle' as never);
    const changed = vi.fn();
    cy.on('zoom resize add remove position class data', changed);
    expect(shownIds()).toEqual([]);
    show(true);
    expect(shownIds()).toEqual(['a', 'ab', 'b', 'box']);
    show(false);
    expect(shownIds()).toEqual([]);
    expect(setStyle).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it('나중에 들어온 요소도 지금 상태를 따른다', () => {
    const show = setup();
    cy.add(item('early'));
    expect(shownIds()).toEqual([]);
    show(true);
    cy.batch(() => cy.add([item('late'), item('late-edge', { source: 'late', target: 'b' })]));
    expect(shownIds()).toEqual(['a', 'ab', 'b', 'box', 'early', 'late', 'late-edge']);
    show(false);
    expect(shownIds()).toEqual([]);
  });

  it('빼 둔 사이에 상태가 바뀐 요소는 돌아올 때 지금 상태를 따른다(접었다 펼친 묶음)', () => {
    const show = setup();
    show(true);
    const removed = cy.getElementById('a').remove(); // 붙은 관계도 함께 빠진다
    show(false);
    removed.restore();
    expect(cy.getElementById('ab').nonempty()).toBe(true);
    expect(shownIds()).toEqual([]);
    cy.remove(removed);
    show(true);
    removed.restore();
    expect(shownIds()).toEqual(['a', 'ab', 'b', 'box']);
  });

  it.each([true, false])('테마가 바뀌어 스타일시트를 다시 넣어도 상태가 남는다(보임: %s)', (shown) => {
    const show = setup();
    show(true);
    if (!shown) show(false);
    const before = cy.getElementById('b').style('color');
    cy.style(buildStylesheet(true, palette));
    expect(cy.getElementById('b').style('color')).not.toBe(before); // 새 스타일시트가 실제로 들어갔다
    expect(shownIds()).toEqual(shown ? ['a', 'ab', 'b', 'box'] : []);
    show(!shown);
    expect(shownIds()).toEqual(shown ? [] : ['a', 'ab', 'b', 'box']);
  });
});
