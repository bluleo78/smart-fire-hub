/**
 * TypeFilterPanel 의 초점 칩 복구(WD-1785)와 첫 렌더 분할(WD-1722) — 목록이 처음 들어오거나 온톨로지가 바뀐 커밋은 앞쪽 40행만, 이어지는 렌더에서 전부.
 *
 * RTL render 는 act 안에서 돌아 뒤로 미룬 렌더까지 흘려보내 첫 커밋을 볼 수 없다. 그래서 ModelOutline.test.tsx 처럼 act 환경을 끄고
 * createRoot + flushSync 로 그린다 — flushSync 는 급한 렌더만 커밋하고 useDeferredValue 의 뒤 렌더는 남겨 둔다.
 */
import { waitFor } from '@testing-library/react';
import { type RefObject, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';
import type { EntityTypeDef, GraphData } from '@/types/ontology';

import TypeFilterPanel from './TypeFilterPanel';

/** 이름이 `${prefix}1`…`${prefix}count` 인 타입 목록 — 그룹 둘(정확 매칭·임베딩 해소)에 번갈아 들어간다. */
function makeEntities(count: number, prefix = 'Type'): EntityTypeDef[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    type: `${prefix}${i + 1}`,
    description: '',
    naming: '',
    resolution: i % 2 === 0 ? 'exact' : 'embedding',
    properties: [],
  }));
}

const actGlobal = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let previousActEnvironment: boolean | undefined;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  previousActEnvironment = actGlobal.IS_REACT_ACT_ENVIRONMENT;
  actGlobal.IS_REACT_ACT_ENVIRONMENT = false;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  actGlobal.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

const palette = createTypePalette([]);
const noop = () => {};

/** 급한 렌더만 커밋한다 — 뒤로 미룬 렌더는 남는다. */
function commit(
  entities: EntityTypeDef[] | undefined,
  listKey: number,
  fallbackFocusRef?: RefObject<HTMLElement | null>,
) {
  flushSync(() =>
    root.render(
      <TypeFilterPanel
        entities={entities}
        listKey={listKey}
        activeTypes={null}
        onToggle={noop}
        onReset={noop}
        collapsed={false}
        palette={palette}
        fallbackFocusRef={fallbackFocusRef}
      />,
    ),
  );
}

const chips = () => Array.from(container.querySelectorAll('[data-testid="type-filter-list"] button'));
const waitForChips = (count: number) => waitFor(() => expect(chips()).toHaveLength(count));

describe('TypeFilterPanel — 앞쪽 행부터 그린다 (WD-1722)', () => {
  it('목록을 갖고 마운트하면 첫 커밋은 40행이고 이어서 모두 뜬다', async () => {
    commit(makeEntities(150), 1);
    expect(chips()).toHaveLength(40);
    await waitForChips(150);
  });

  it('마운트 뒤에 목록이 도착해도 도착한 커밋은 40행이다', async () => {
    commit(undefined, 1);
    expect(chips()).toHaveLength(0);
    commit(makeEntities(150), 1);
    expect(chips()).toHaveLength(40);
    await waitForChips(150);
  });

  it('다른 온톨로지로 바뀐 커밋은 새 목록의 앞 40행이고 이어서 모두 뜬다', async () => {
    commit(makeEntities(150, 'Aaa'), 1);
    await waitForChips(150);
    commit(makeEntities(120, 'Bbb'), 2);
    expect(chips()).toHaveLength(40);
    expect(chips().every((c) => c.textContent?.startsWith('Bbb'))).toBe(true);
    await waitForChips(120);
  });

  it('같은 온톨로지의 재조회는 행을 줄이지 않는다', async () => {
    commit(makeEntities(150), 1);
    await waitForChips(150);
    commit(makeEntities(151), 1);
    expect(chips()).toHaveLength(151);
  });

  it('40개면 첫 커밋부터 전부 그린다', () => {
    commit(makeEntities(40), 1);
    expect(chips()).toHaveLength(40);
  });
});

describe('TypeFilterPanel — 초점 칩이 사라질 때 (WD-1785)', () => {
  it('초점 칩의 타입이 사라지면 이웃 칩으로, 칩이 없으면 대체 자리로', () => {
    // 칩은 resolution 그룹 순으로 그려지므로, DOM 순서가 배열 순서와 같도록 한 그룹으로 만든다.
    const [first, second, third] = makeEntities(3).map((e) => ({ ...e, resolution: 'exact' as const }));
    const fallback = document.body.appendChild(document.createElement('button'));
    const fallbackRef = { current: fallback };
    commit([first, second, third], 1, fallbackRef);
    (chips()[1] as HTMLElement).focus();

    commit([first, third], 1, fallbackRef);
    expect(document.activeElement?.textContent).toBe('Type3');

    commit([], 1, fallbackRef);
    expect(document.activeElement).toBe(fallback);
    fallback.remove();
  });
});

describe('TypeFilterPanel — 타입별 개수 (WD-1748)', () => {
  it('검색어의 앞뒤 공백·대소문자만 바뀌면 다시 세지 않고, 글자가 바뀌면 다시 센다', () => {
    // 이름을 읽은 횟수로 노드를 다시 훑었는지 본다
    let reads = 0;
    const node = (key: string, name: string) => ({
      key,
      type: 'Type1',
      get name() {
        reads += 1;
        return name;
      },
      sourceChunkCount: 1,
      schemaVersion: 1,
      ontologyId: 1,
    });
    const graph: GraphData = { nodes: [node('a', 'PUMP1'), node('b', '밸브')], edges: [] };
    const entities = makeEntities(1);
    const search = (value: string) =>
      flushSync(() =>
        root.render(
          <TypeFilterPanel
            entities={entities}
            graph={graph}
            activeTypes={null}
            onToggle={noop}
            onReset={noop}
            collapsed={false}
            search={value}
            palette={palette}
          />,
        ),
      );

    search('pump');
    expect(chips()[0]).toHaveTextContent('Type11'); // 이름 Type1 + 개수 1
    const first = reads;
    expect(first).toBeGreaterThan(0);

    search('  PUMP ');
    expect(reads).toBe(first);

    search('밸');
    expect(reads).toBeGreaterThan(first);
  });
});

describe('TypeFilterPanel — 「전체」 뒤 초점 (WD-1986)', () => {
  /** 「전체」를 누르면 실제 화면처럼 activeTypes 가 null 이 되어 버튼이 사라지는 래퍼. */
  function Harness({ searchInputRef }: { searchInputRef?: RefObject<HTMLInputElement | null> }) {
    const [activeTypes, setActiveTypes] = useState<Set<string> | null>(new Set(['Type1']));
    return (
      <TypeFilterPanel
        entities={makeEntities(3)}
        activeTypes={activeTypes}
        onToggle={noop}
        onReset={() => setActiveTypes(null)}
        collapsed={false}
        palette={palette}
        searchInputRef={searchInputRef}
      />
    );
  }

  const resetButton = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '전체');
  const searchInput = () => container.querySelector<HTMLInputElement>('input[aria-label="타입 검색"]')!;
  /** 키보드 사용자처럼 「전체」에 초점을 둔 채 누른다. */
  function pressReset() {
    const button = resetButton()!;
    button.focus();
    flushSync(() => button.click());
  }

  it('버튼이 사라져도 초점은 「타입 검색」 입력에 남는다(자체 ref)', () => {
    flushSync(() => root.render(<Harness />));

    pressReset();

    expect(resetButton()).toBeUndefined();
    expect(document.activeElement).toBe(searchInput());
  });

  it('검색어는 그대로 두고 호출부가 넘긴 ref 의 입력으로 초점을 옮긴다', async () => {
    const ref: RefObject<HTMLInputElement | null> = { current: null };
    flushSync(() => root.render(<Harness searchInputRef={ref} />));
    // act 환경을 끈 파일이라 React 가 알아채도록 네이티브 setter 로 값을 넣고 input 이벤트를 낸다.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    flushSync(() => {
      setValue.call(searchInput(), 'Type1');
      searchInput().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await waitFor(() => expect(chips()).toHaveLength(1));

    pressReset();

    expect(resetButton()).toBeUndefined();
    expect(searchInput().value).toBe('Type1');
    expect(document.activeElement).toBe(ref.current);
  });
});
