/**
 * 추가 헤더 행 라벨 단위 테스트 (WD-1538)
 *
 * 이름·값 칸에 눈에 보이는 라벨이 뜨고 각 입력에 `htmlFor` 로 연결되는지, 기존 `aria-label`
 * 접근 이름·오류 연결이 그대로인지 본다 — placeholder 는 입력을 시작하면 사라져 라벨 역할을 못 한다.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import {
  extraHeaderNameInputId,
  type ExtraHeaderRow,
  extraHeaderValueInputId,
  newExtraHeaderRow,
} from '@/lib/api-connection-extra-headers';

import { ExtraHeadersFields } from './ExtraHeadersFields';

/**
 * 행을 상태로 들고 다시 그리는 껍데기 — `ExtraHeadersFields` 는 controlled 컴포넌트라
 * 부모가 `onChange` 를 반영하지 않으면 입력값이 제자리로 돌아가 typed 값이 남지 않는다.
 * 실제 대화상자(부모)가 행을 상태로 들고 갱신하는 것과 같은 방식이라, 입력 중 라벨이 남는지를 그대로 재현한다.
 */
function StatefulRows({ rows }: { rows: ExtraHeaderRow[] }) {
  const [current, setCurrent] = useState(rows);
  return <ExtraHeadersFields rows={current} onChange={setCurrent} />;
}

describe('추가 헤더 행 라벨 (WD-1538)', () => {
  const row = newExtraHeaderRow();

  it('이름·값 칸에 눈에 보이는 라벨이 뜨고 각 입력에 연결된다', () => {
    render(<ExtraHeadersFields rows={[row]} onChange={vi.fn()} />);
    // 라벨 텍스트로 찾은 두 칸이 진짜 입력이어야 한다(라벨 ↔ 입력 연결)
    expect(screen.getByLabelText('이름')).toHaveAttribute('id', extraHeaderNameInputId(row.id));
    expect(screen.getByLabelText('값')).toHaveAttribute('id', extraHeaderValueInputId(row.id));
  });

  it('기존 접근 이름은 그대로다(기존 테스트 회귀 방지)', () => {
    render(<ExtraHeadersFields rows={[row]} onChange={vi.fn()} />);
    // aria-label 을 바꾸면 getByLabelText('추가 헤더 이름 1') 로 찾던 기존 시험이 깨진다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveAttribute('id', extraHeaderNameInputId(row.id));
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveAttribute('id', extraHeaderValueInputId(row.id));
  });

  it('화면 라벨 문구가 접근 이름 안에 있다 (WCAG 2.5.3)', () => {
    render(<ExtraHeadersFields rows={[row]} onChange={vi.fn()} />);
    expect(screen.getByLabelText('이름').getAttribute('aria-label')).toContain('이름');
    expect(screen.getByLabelText('값').getAttribute('aria-label')).toContain('값');
  });

  it('라벨을 누르면 그 입력이 포커스된다', async () => {
    const user = userEvent.setup();
    render(<ExtraHeadersFields rows={[row]} onChange={vi.fn()} />);
    await user.click(screen.getByText('이름'));
    expect(document.activeElement).toBe(screen.getByLabelText('이름'));
    await user.click(screen.getByText('값'));
    expect(document.activeElement).toBe(screen.getByLabelText('값'));
  });

  it('입력 중 placeholder 가 사라져도 라벨은 남는다', async () => {
    const user = userEvent.setup();
    render(<StatefulRows rows={[row]} />);
    await user.type(screen.getByLabelText('추가 헤더 이름 1'), 'X-Id');
    expect(screen.getByText('이름')).toBeInTheDocument();
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Id');
  });

  it('오류가 있으면 문구와 aria 연결이 그대로다', () => {
    render(<ExtraHeadersFields rows={[row]} onChange={vi.fn()} errors={{ [row.id]: '헤더 이름을 입력하세요' }} />);
    expect(screen.getByText('헤더 이름을 입력하세요')).toBeInTheDocument();
    expect(screen.getByLabelText('이름')).toHaveAttribute('aria-invalid', 'true');
  });
});

// 삭제한 버튼이 사라지면 초점이 body 로 떨어져 키보드 사용자가 위치를 잃는다 — 이웃 버튼으로 옮겨야 한다
describe('추가 헤더 행 삭제 뒤 초점 (WD-1984)', () => {
  /** count 개의 빈 행을 그리고, n 번째 삭제 버튼에 초점을 둔 뒤 Enter 로 지운다 */
  async function removeByKeyboard(count: number, n: number) {
    const user = userEvent.setup();
    render(<StatefulRows rows={Array.from({ length: count }, () => newExtraHeaderRow())} />);
    screen.getByRole('button', { name: `추가 헤더 ${n} 삭제` }).focus();
    await user.keyboard('{Enter}');
  }

  /** 남아 있는 행의 삭제 버튼들 */
  const removeButtons = () => screen.queryAllByRole('button', { name: /^추가 헤더 \d+ 삭제$/ });

  it('가운데 행을 지우면 같은 순번이 된 다음 행의 삭제 버튼에 초점이 간다', async () => {
    await removeByKeyboard(3, 2);
    expect(removeButtons()).toHaveLength(2);
    expect(screen.getByRole('button', { name: '추가 헤더 2 삭제' })).toHaveFocus();
  });

  it('마지막 행을 지우면 새 마지막 행의 삭제 버튼에 초점이 간다', async () => {
    await removeByKeyboard(2, 2);
    expect(removeButtons()).toHaveLength(1);
    expect(screen.getByRole('button', { name: '추가 헤더 1 삭제' })).toHaveFocus();
  });

  it('하나뿐인 행을 지우면 「헤더 추가」에 초점이 간다', async () => {
    await removeByKeyboard(1, 1);
    expect(removeButtons()).toHaveLength(0);
    expect(screen.getByRole('button', { name: '헤더 추가' })).toHaveFocus();
  });
});
