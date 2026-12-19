import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { EntityTypeDef } from '@/types/ontology';

import DeleteTypeConfirm from './DeleteTypeConfirm';

const entity: EntityTypeDef = { id: 2, type: 'Building', description: '', naming: '', resolution: 'exact', properties: [] };
const relations = [{ id: 1, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '' }];

function renderConfirm(loadedNodeCount: number | null) {
  render(
    <DeleteTypeConfirm
      entity={entity}
      affectedRelations={relations}
      mappingUsage={null}
      loadedNodeCount={loadedNodeCount}
      onConfirm={() => {}}
      open
      onOpenChange={() => {}}
    />,
  );
}

describe('DeleteTypeConfirm — 함께 삭제될 그래프 노드 안내(WD-1646)', () => {
  it('노드가 있으면 개수와 설명을 관계 목록과 함께 보인다', () => {
    renderConfirm(3);
    expect(screen.getByText('적재된 노드 3개도 함께 삭제됩니다')).toBeInTheDocument();
    expect(screen.getByText('그래프 탐색에서 이 타입의 노드와 그 노드에 이어진 관계가 사라집니다.')).toBeInTheDocument();
    expect(screen.getByTestId('delete-type-affected-relations')).toBeInTheDocument();
  });

  it('노드가 0개면 상자를 보이지 않는다', () => {
    renderConfirm(0);
    expect(screen.queryByTestId('delete-type-node-impact')).not.toBeInTheDocument();
  });

  it('노드 수를 모르면(null) 확인하지 못했다고 알리되 삭제 버튼은 활성이다', () => {
    renderConfirm(null);
    expect(screen.getByText('적재된 노드를 확인하지 못했습니다')).toBeInTheDocument();
    expect(screen.getByText('이 타입으로 적재된 노드가 있다면 함께 삭제됩니다.')).toBeInTheDocument();
    expect(screen.getByTestId('entity-delete-confirm')).toBeEnabled();
  });
});
