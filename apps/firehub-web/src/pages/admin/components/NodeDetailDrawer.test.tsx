/**
 * NodeDetailDrawer 단위 테스트 (#678)
 *
 * "구버전" 배지는 더 이상 단일 currentSchemaVersion과 비교하지 않고, 노드가 실제로 적재된
 * 온톨로지(node.ontologyId)를 schemaVersionByOntologyId 맵에서 찾아 비교한다. 다른 온톨로지의
 * 버전이 더 낮아도 이 노드에는 영향이 없어야 하고, ontologyId가 없는 레거시 노드는 판정 자체를
 * 하지 않아야 한다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTypePalette } from '@/lib/ontology-colors';

import NodeDetailDrawer from './NodeDetailDrawer';

// (WD-372) 시험 환경의 기본 matchMedia 는 뷰포트(happy-dom 은 1024px 폭)를 따르거나 아예 없어(jsdom) 결과가 환경에 달린다. 좁은 화면(모달) 분기를 보려고 import 전에 matchMedia 를 심어 덮고,
// 테스트마다 넓은 화면 여부를 바꾼다. useMediaQuery 는 matchMedia 존재 여부를 모듈 로드 때 한 번 보므로 hoisted 로 먼저 심는다.
const media = vi.hoisted(() => {
  const state = { wide: true };
  window.matchMedia = ((query: string) => ({
    matches: state.wide,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  return state;
});

describe('NodeDetailDrawer', () => {
  const baseNode = {
    key: 'k1',
    type: 'Incident',
    name: '화재 A',
    sourceChunkCount: 1,
  };
  const palette = createTypePalette(['Incident']);

  // (WD-1668) aliases(합쳐진 다른 표기)는 이름 줄 아래에 한 줄로 보인다 — 없거나 빈 배열이면 줄 자체가 없다.
  describe('다른 표기 (WD-1668)', () => {
    const renderWith = (aliases?: string[]) =>
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: null, ontologyId: null, ...(aliases ? { aliases } : {}) }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={() => {}}
          schemaVersionByOntologyId={new Map()}
          palette={palette}
        />,
      );

    it('aliases 가 하나면 「다른 표기 값」 을 보인다', () => {
      renderWith(['동시적재a']);
      expect(screen.getByText('다른 표기 동시적재a')).toBeInTheDocument();
    });

    it('aliases 가 여럿이면 쉼표로 이어 보인다', () => {
      renderWith(['a', 'b']);
      expect(screen.getByText('다른 표기 a, b')).toBeInTheDocument();
    });

    it('aliases 가 없거나 빈 배열이면 「다른 표기」 줄이 없다', () => {
      const { unmount } = renderWith();
      expect(screen.queryByText(/다른 표기/)).toBeNull();
      unmount();
      renderWith([]);
      expect(screen.queryByText(/다른 표기/)).toBeNull();
    });
  });

  it('노드의 ontologyId로 찾은 현재 버전보다 낮으면 구버전 배지를 표시한다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).toHaveTextContent('(구버전)');
  });

  it('다른 온톨로지(id=9)의 버전이 낮아도 이 노드(ontologyId=5)에는 영향이 없다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 3, ontologyId: 5 }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3], [9, 1]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).not.toHaveTextContent('(구버전)');
  });

  it('ontologyId가 없는 레거시 노드는 구버전 판정을 하지 않는다', () => {
    render(
      <NodeDetailDrawer
        node={{ ...baseNode, schemaVersion: 1, ontologyId: null }}
        edges={[]}
        nodesByKey={new Map()}
        onClose={() => {}}
        schemaVersionByOntologyId={new Map([[5, 3]])}
        palette={palette}
      />,
    );

    expect(screen.getByTestId('node-schema-version')).not.toHaveTextContent('(구버전)');
  });

  describe('좁은 화면(WD-372)', () => {
    afterEach(() => {
      media.wide = true;
    });

    it('대화상자로 띄워 노드 타입을 대화상자 이름으로 쓰고, 크기 조절 손잡이는 없다', () => {
      media.wide = false;
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={() => {}}
          schemaVersionByOntologyId={new Map([[5, 1]])}
          palette={palette}
        />,
      );

      expect(screen.getByRole('dialog', { name: /Incident/ })).toBeInTheDocument();
      expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    });

    it('Esc 로 닫으면 onClose 가 불린다', () => {
      media.wide = false;
      const onClose = vi.fn();
      render(
        <NodeDetailDrawer
          node={{ ...baseNode, schemaVersion: 1, ontologyId: 5 }}
          edges={[]}
          nodesByKey={new Map()}
          onClose={onClose}
          schemaVersionByOntologyId={new Map([[5, 1]])}
          palette={palette}
        />,
      );

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });
  });
});

