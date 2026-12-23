import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { EntityTypeDef, Triple } from '@/types/ontology';

import TypeDetailPanel from './TypeDetailPanel';

// 읽기 모드 상세 패널(WD-1680) 단위 테스트 — 순수 표시 컴포넌트라 props 만으로 검증한다.
const entity: EntityTypeDef & { id: number } = {
  id: 2,
  type: 'Building',
  description: '건물 정보',
  naming: 'B-숫자',
  resolution: 'exact',
  properties: [
    { id: 1, name: 'floors', description: '층수', dataType: 'number', unit: '층' },
    { id: 2, name: 'address', description: '', dataType: null, unit: null },
  ],
};
const relations: Triple[] = [
  { id: 1, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '발생 장소' },
  { id: 2, subject: 'Building', relation: 'HAS', object: 'Room', description: '' },
];

function setup(over: Partial<{ entity: EntityTypeDef & { id: number }; relations: Triple[] }> = {}) {
  const onClose = vi.fn();
  const onDrillDown = vi.fn();
  render(
    <TypeDetailPanel
      entity={over.entity ?? entity}
      relations={over.relations ?? relations}
      onClose={onClose}
      onDrillDown={onDrillDown}
    />,
  );
  return { onClose, onDrillDown };
}

describe('TypeDetailPanel', () => {
  it('설명·명명 규칙·해상도·속성·관계와 개수를 보인다', () => {
    setup();
    const panel = screen.getByTestId('type-detail-panel');
    expect(within(panel).getByRole('heading', { level: 2, name: 'Building' })).toBeInTheDocument();
    expect(within(panel).getByText('건물 정보')).toBeInTheDocument();
    expect(within(panel).getByText('B-숫자')).toBeInTheDocument();
    expect(within(panel).getByText('정확 매칭')).toBeInTheDocument();
    expect(within(panel).getByText('속성 2')).toBeInTheDocument();
    expect(within(panel).getByText('관계 2')).toBeInTheDocument();
    expect(within(panel).getByText('floors')).toBeInTheDocument();
    expect(within(panel).getByText('number')).toBeInTheDocument();
    expect(within(panel).getByText('층')).toBeInTheDocument();
    expect(within(panel).getByText('층수')).toBeInTheDocument();
    expect(within(panel).getByText('OCCURRED_AT')).toBeInTheDocument();
    expect(within(panel).getByText('Incident')).toBeInTheDocument();
    expect(within(panel).getByText('발생 장소')).toBeInTheDocument();
    expect(within(panel).getByText('HAS')).toBeInTheDocument();
  });

  it('임베딩 해상도는 「임베딩 해소」로 보인다', () => {
    setup({ entity: { ...entity, resolution: 'embedding' } });
    expect(screen.getByText('임베딩 해소')).toBeInTheDocument();
  });

  it('빈 값은 「—」, 속성·관계가 없으면 안내 문구를 보인다', () => {
    setup({ entity: { ...entity, description: '', naming: '', properties: [] }, relations: [] });
    expect(screen.getAllByText('—')).toHaveLength(2);
    expect(screen.getByText('속성 없음')).toBeInTheDocument();
    expect(screen.getByText('관계 없음')).toBeInTheDocument();
    expect(screen.getByText('속성 0')).toBeInTheDocument();
    expect(screen.getByText('관계 0')).toBeInTheDocument();
  });

  it('X 버튼은 onClose, 「그래프 탐색에서 보기」는 onDrillDown(타입 이름)을 부른다', async () => {
    const user = userEvent.setup();
    const { onClose, onDrillDown } = setup();
    await user.click(screen.getByRole('button', { name: '상세 패널 닫기' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: '그래프 탐색에서 보기' }));
    expect(onDrillDown).toHaveBeenCalledWith('Building');
  });

  it('Esc 로 닫힌다', () => {
    const { onClose } = setup();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('다른 레이어(Select·메뉴)가 이미 처리한 Esc 는 무시한다', () => {
    const { onClose } = setup();
    const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    e.preventDefault();
    document.dispatchEvent(e);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('열릴 때 제목에 포커스가 간다', () => {
    setup();
    expect(screen.getByRole('heading', { level: 2, name: 'Building' })).toHaveFocus();
  });

  it('읽기 전용 — 입력란·삭제·속성 추가 버튼이 없다', () => {
    setup();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /삭제/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /속성 추가/ })).toBeNull();
  });

  it('입력란에 포커스가 있으면 Esc 로 닫지 않는다', () => {
    const input = document.createElement('input');
    document.body.appendChild(input);
    const { onClose } = setup();
    input.focus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    input.remove();
  });

  it('AI 오버레이가 본문을 inert 로 덮은 동안의 Esc 로는 닫지 않는다(WD-1725)', () => {
    const { onClose } = setup();
    // 태블릿 폭에서 AI 오버레이가 본문을 덮은 상태 — Esc 는 오버레이의 몫이다.
    screen.getByTestId('type-detail-panel').parentElement!.setAttribute('inert', '');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('X 로 닫으면 열기 전 포커스 요소로 돌아간다', async () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const { onClose } = setup();
    expect(document.activeElement).not.toBe(opener);
    await userEvent.click(screen.getByRole('button', { name: '상세 패널 닫기' }));
    expect(onClose).toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('다른 컨트롤이 패널을 닫아 언마운트될 때는 포커스를 빼앗지 않는다', () => {
    const opener = document.createElement('button');
    const toggle = document.createElement('button');
    document.body.append(opener, toggle);
    opener.focus();
    const { unmount } = render(
      <TypeDetailPanel entity={entity} relations={[]} onClose={vi.fn()} onDrillDown={vi.fn()} />,
    );
    toggle.focus(); // 수정 모드 토글 등이 포커스를 쥔 상태
    unmount();
    expect(document.activeElement).toBe(toggle);
    opener.remove();
    toggle.remove();
  });
});
