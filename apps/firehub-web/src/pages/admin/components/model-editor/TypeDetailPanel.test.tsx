import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type RefObject, StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
      openSeq={1}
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
      <TypeDetailPanel entity={entity} openSeq={1} relations={[]} onClose={vi.fn()} onDrillDown={vi.fn()} />,
    );
    toggle.focus(); // 수정 모드 토글 등이 포커스를 쥔 상태
    unmount();
    expect(document.activeElement).toBe(toggle);
    opener.remove();
    toggle.remove();
  });

  // 복귀 자리는 「마지막으로 연 순간」 기준(WD-1737) — 패널은 타입이 바뀌어도 다시 마운트되지 않는다.
  // openSeq 는 호출부가 타입을 연 횟수(WD-1738) — 기본값이 id 라 타입이 바뀌면 번호도 바뀐다.
  const panel = (
    e: EntityTypeDef & { id: number },
    openSeq = e.id,
    onClose: () => void = vi.fn(),
    fallbackFocusRef?: RefObject<HTMLElement | null>,
  ) => (
    <TypeDetailPanel
      entity={e}
      openSeq={openSeq}
      relations={[]}
      onClose={onClose}
      onDrillDown={vi.fn()}
      fallbackFocusRef={fallbackFocusRef}
    />
  );
  // 패널 바깥의 목록 항목 흉내 — 단언이 실패해도 다음 테스트에 남지 않게 afterEach 에서 지운다.
  let buttons: HTMLButtonElement[] = [];
  const outsideButtons = () => {
    buttons = [0, 1, 2].map(() => document.createElement('button'));
    document.body.append(...buttons);
    return buttons;
  };
  afterEach(() => {
    buttons.forEach((el) => el.remove());
    buttons = [];
  });
  const closeByX = () => userEvent.click(screen.getByRole('button', { name: '상세 패널 닫기' }));

  it.each(['X', 'Esc'])('다른 타입으로 옮겨 연 뒤 %s 로 닫으면 마지막에 연 항목으로 돌아간다(WD-1737)', async (how) => {
    const [a, b, c] = outsideButtons();
    a.focus();
    const { rerender } = render(panel(entity));
    b.focus();
    rerender(panel({ ...entity, id: 3, type: 'Room' }));
    c.focus();
    rerender(panel({ ...entity, id: 4, type: 'Incident' }));
    if (how === 'X') await closeByX();
    else fireEvent.keyDown(document, { key: 'Escape' });
    expect(c).toHaveFocus();
  });

  // cytoscape 는 캔버스를 누르면 activeElement 를 blur 한다 — 실제 캔버스 경로는 초점이 body 인 쪽이다.
  it.each(['패널 안에 남은', '캔버스를 눌러 body 로 간'])('초점이 %s 채 타입이 바뀌면 옛 항목으로 돌려보내지 않는다(WD-1737)', async (where) => {
    const [a] = outsideButtons();
    a.focus();
    const { rerender } = render(panel(entity));
    if (where !== '패널 안에 남은') (document.activeElement as HTMLElement).blur();
    rerender(panel({ ...entity, id: 3, type: 'Room' }));
    await closeByX();
    expect(a).not.toHaveFocus();
  });

  it('같은 타입이 다시 조회돼도 돌아갈 자리는 그대로다(WD-1737)', async () => {
    const [a] = outsideButtons();
    a.focus();
    const { rerender } = render(panel(entity));
    rerender(panel({ ...entity }));
    await closeByX();
    expect(a).toHaveFocus();
  });

  it('StrictMode 의 effect 이중 실행에도 돌아갈 자리를 잃지 않는다(WD-1737)', async () => {
    const [a] = outsideButtons();
    a.focus();
    render(panel(entity), { wrapper: StrictMode });
    await closeByX();
    expect(a).toHaveFocus();
  });

  // Esc 는 패널 밖에서도 눌린다 — 사용자가 지금 있는 자리를 빼앗지 않는다(WD-1738).
  it('패널 밖 버튼에 초점을 둔 채 Esc 로 닫으면 초점은 그 버튼에 남는다(WD-1738)', () => {
    const [a, b] = outsideButtons();
    a.focus();
    const onClose = vi.fn();
    render(panel(entity, 1, onClose));
    b.focus();
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(b).toHaveFocus();
  });

  it('초점이 body 로 떨어진 채 Esc 로 닫으면 연 항목으로 돌아간다(WD-1738)', () => {
    const [a] = outsideButtons();
    a.focus();
    render(panel(entity));
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(a).toHaveFocus();
  });

  // 같은 타입을 다시 연 것은 id 가 아니라 openSeq 로 안다(WD-1738).
  it('캔버스로 연 타입을 목록에서 다시 열면 제목으로 초점이 가고, 닫으면 그 항목으로 돌아간다(WD-1738)', async () => {
    const [a] = outsideButtons();
    const { rerender } = render(panel(entity, 1)); // 초점이 body — 캔버스를 눌러 연 상태
    a.focus();
    rerender(panel(entity, 2));
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus();
    await closeByX();
    expect(a).toHaveFocus();
  });

  it('목록에서 연 타입을 캔버스에서 다시 눌러도 목록 항목으로 돌아간다(WD-1738)', async () => {
    const [a] = outsideButtons();
    a.focus();
    const { rerender } = render(panel(entity, 1));
    (document.activeElement as HTMLElement).blur();
    rerender(panel(entity, 2));
    await closeByX();
    expect(a).toHaveFocus();
  });

  it('다시 조회돼 entity 만 새 객체가 되면 패널 밖의 초점을 빼앗지 않는다(WD-1738)', () => {
    const [a] = outsideButtons();
    const { rerender } = render(panel(entity, 1));
    a.focus();
    rerender(panel({ ...entity }, 1));
    expect(a).toHaveFocus();
  });

  // 돌아갈 목록 항목이 없으면(검색으로 사라짐·캔버스로 엶) 대체 자리가 초점을 받는다(WD-1743).
  it('연 항목이 사라졌으면 X 로 닫을 때 대체 자리로 간다(WD-1743)', async () => {
    const [a, , fallback] = outsideButtons();
    a.focus();
    render(panel(entity, 1, vi.fn(), { current: fallback }));
    a.remove();
    await closeByX();
    expect(fallback).toHaveFocus();
  });

  it('연 항목이 사라지고 초점이 body 인 채 Esc 로 닫아도 대체 자리로 간다(WD-1743)', () => {
    const [a, , fallback] = outsideButtons();
    a.focus();
    render(panel(entity, 1, vi.fn(), { current: fallback }));
    a.remove();
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(fallback).toHaveFocus();
  });

  it('캔버스로 연 뒤 닫으면 대체 자리로 간다(WD-1743)', async () => {
    const [, , fallback] = outsideButtons();
    render(panel(entity, 1, vi.fn(), { current: fallback })); // 초점이 body — 캔버스를 눌러 연 상태
    await closeByX();
    expect(fallback).toHaveFocus();
  });

  it('열린 채 캔버스로 다른 타입을 연 뒤 닫으면 대체 자리로 간다(WD-1743)', async () => {
    const [a, , fallback] = outsideButtons();
    a.focus();
    const ref = { current: fallback };
    const { rerender } = render(panel(entity, 1, vi.fn(), ref));
    (document.activeElement as HTMLElement).blur();
    rerender(panel({ ...entity, id: 3, type: 'Room' }, 2, vi.fn(), ref));
    await closeByX();
    expect(fallback).toHaveFocus();
  });

  it('연 항목이 남아 있으면 대체 자리가 있어도 그 항목으로 간다(WD-1743)', async () => {
    const [a, , fallback] = outsideButtons();
    a.focus();
    render(panel(entity, 1, vi.fn(), { current: fallback }));
    await closeByX();
    expect(a).toHaveFocus();
  });
});
