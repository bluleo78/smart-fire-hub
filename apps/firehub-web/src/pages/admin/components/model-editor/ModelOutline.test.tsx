/**
 * ModelOutline 의 첫 렌더 분할(WD-1699) — 첫 커밋은 앞쪽 40행만, 이어지는 렌더에서 전부.
 *
 * RTL render 는 act 안에서 돌아 뒤로 미룬 렌더까지 한 번에 흘려보내 첫 커밋을 볼 수 없다. 그래서 act 환경을 끄고
 * createRoot + flushSync 로 직접 그린다 — flushSync 는 급한 렌더만 커밋하고 useDeferredValue 의 뒤 렌더는 남겨 둔다.
 */
import { waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { OntologyElementMutations } from '@/hooks/queries/useOntologyElement';
import type { OntologySchema } from '@/types/ontology';

import type { SchemaGraphSelection } from '../SchemaGraph';
import ModelOutline from './ModelOutline';

/** 타입 count 개·관계 count 개인 스키마. 이름은 Type1…, 관계는 다음 타입을 가리키는 고리다. */
function makeSchema(count: number): OntologySchema {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  return {
    domain: '대형',
    schemaVersion: 1,
    entities: ids.map((id) => ({ id, type: `Type${id}`, description: '', naming: '', resolution: 'exact', properties: [] })),
    relations: ids.map((id) => ({ id, subject: `Type${id}`, relation: `rel${id}`, object: `Type${(id % count) + 1}`, description: '' })),
  };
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

/** 아웃라인의 첫 커밋까지만 그린다. */
function renderFirstCommit(count: number, selected: SchemaGraphSelection | null = null) {
  flushSync(() =>
    root.render(
      <ModelOutline
        schema={makeSchema(count)}
        selected={selected}
        onSelect={() => {}}
        // 자동 저장은 도메인명을 고칠 때만 부른다 — 이 시험은 고치지 않는다.
        mutations={{} as OntologyElementMutations}
        onAddRelation={() => {}}
        addRelationButtonRef={createRef()}
        selectedItemRef={createRef()}
        expanded
        onExpandedChange={() => {}}
        railButtonRef={createRef()}
      />,
    ),
  );
}

const entityRows = () => container.querySelectorAll('[data-testid^="outline-entity-"]');
const relationRows = () => container.querySelectorAll('[data-testid^="outline-relation-"]');
const row = (testId: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);

/** 뒤로 미룬 렌더까지 끝나 타입·관계 행이 각각 count 개가 될 때까지 기다린다. */
const waitForAllRows = (count: number) =>
  waitFor(() => {
    expect(entityRows()).toHaveLength(count);
    expect(relationRows()).toHaveLength(count);
  });

/** React 가 알아듣는 방식으로 검색 입력값을 바꾼다 — fireEvent 는 act 로 감싸 뒤 렌더까지 흘려보낼 수 있다. */
function typeInto(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  flushSync(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('ModelOutline — 앞쪽 행부터 그린다 (WD-1699)', () => {
  it('첫 커밋은 타입·관계 각 40행이고 개수는 전체이며, 이어서 200행이 모두 뜬다', async () => {
    renderFirstCommit(200);
    expect(entityRows()).toHaveLength(40);
    expect(relationRows()).toHaveLength(40);
    expect(container).toHaveTextContent('타입 200개');
    expect(container).toHaveTextContent('관계 200개');

    await waitForAllRows(200);
  });

  it('40번째 뒤의 타입이 선택된 채 열려도 끝내 선택 표시가 보인다', async () => {
    renderFirstCommit(200, { kind: 'entity', id: 150 });
    expect(row('outline-entity-150')).toBeNull();

    await waitForAllRows(200);
    expect(row('outline-entity-150')).toHaveAttribute('aria-current', 'true');
  });

  it('40번째 뒤의 관계가 선택된 채 열려도 끝내 선택 표시가 보인다', async () => {
    renderFirstCommit(200, { kind: 'relation', id: 150 });
    expect(row('outline-relation-150')).toBeNull();

    await waitForAllRows(200);
    expect(row('outline-relation-150')).toHaveAttribute('aria-current', 'true');
  });

  it('40개면 첫 커밋부터 전부 그린다', () => {
    renderFirstCommit(40);
    expect(entityRows()).toHaveLength(40);
    expect(relationRows()).toHaveLength(40);
  });

  it('나머지를 그리기 전에 검색해도 뒤쪽 행이 전체 목록에서 찾아진다', () => {
    renderFirstCommit(200);
    expect(entityRows()).toHaveLength(40); // 선행 조건: 나머지 행은 아직 안 그렸다
    typeInto('타입 검색', 'Type150');
    expect(row('outline-entity-150')).not.toBeNull();
    typeInto('관계 검색', 'rel150');
    expect(row('outline-relation-150')).not.toBeNull();
    expect(container).not.toHaveTextContent('결과가 없습니다');
  });

  it('나머지를 그리기 전에 앞쪽 행에 둔 초점은 다 그린 뒤에도 그대로다', async () => {
    renderFirstCommit(200);
    expect(entityRows()).toHaveLength(40); // 선행 조건: 나머지 행은 아직 안 그렸다
    const focused = row('outline-entity-3')!;
    focused.focus();

    await waitForAllRows(200);
    expect(document.activeElement).toBe(focused);
  });
});
