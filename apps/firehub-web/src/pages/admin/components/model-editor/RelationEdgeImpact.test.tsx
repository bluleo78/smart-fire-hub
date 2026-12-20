import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import RelationEdgeImpact from './RelationEdgeImpact';

describe('RelationEdgeImpact — 함께 삭제될 그래프 간선 안내(WD-1674)', () => {
  it('간선이 있으면 개수와 설명을 보인다', () => {
    render(<RelationEdgeImpact loadedEdgeCount={3} />);
    expect(screen.getByTestId('delete-relation-edge-impact')).toBeInTheDocument();
    expect(screen.getByText('적재된 관계 3개도 함께 삭제됩니다')).toBeInTheDocument();
    expect(screen.getByText('그래프 탐색에서 이 관계의 간선이 사라집니다.')).toBeInTheDocument();
  });

  it('간선이 0개면 상자를 그리지 않는다', () => {
    render(<RelationEdgeImpact loadedEdgeCount={0} />);
    expect(screen.queryByTestId('delete-relation-edge-impact')).not.toBeInTheDocument();
  });

  it('간선 수를 모르면(null) 확인하지 못했다고 알린다', () => {
    render(<RelationEdgeImpact loadedEdgeCount={null} />);
    expect(screen.getByTestId('delete-relation-edge-impact')).toBeInTheDocument();
    expect(screen.getByText('적재된 관계를 확인하지 못했습니다')).toBeInTheDocument();
    expect(screen.getByText('적재된 관계가 있다면 함께 삭제됩니다.')).toBeInTheDocument();
  });
});
