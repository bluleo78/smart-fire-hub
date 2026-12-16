import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { SegmentedRadioGroup } from './SegmentedRadioGroup';

/** 분할 버튼 라디오 그룹 단위 테스트 (WD-1580) */
const OPTIONS = [
  { value: 'TABLE', label: '테이블' },
  { value: 'DOCUMENT', label: '문서' },
  { value: 'FILE', label: '파일' },
] as const;

function setup(onValueChange = vi.fn()) {
  render(
    <SegmentedRadioGroup
      aria-label="저장 방식"
      value="DOCUMENT"
      onValueChange={onValueChange}
      options={OPTIONS}
    />,
  );
  return onValueChange;
}

describe('SegmentedRadioGroup', () => {
  it('radiogroup 안에 항목 3개가 있고 고른 값만 aria-checked=true 이다', () => {
    setup();
    expect(screen.getByRole('radiogroup', { name: '저장 방식' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: '문서' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '테이블' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: '파일' })).toHaveAttribute('aria-checked', 'false');
  });

  it('다른 항목을 클릭하면 onValueChange 가 그 값으로 불린다', async () => {
    const onChange = setup();
    await userEvent.click(screen.getByRole('radio', { name: '파일' }));
    expect(onChange).toHaveBeenCalledWith('FILE');
  });

  it('고른 항목에서 ArrowRight 를 누르면 다음 값으로 불린다', async () => {
    const onChange = setup();
    // 고른 항목을 클릭이 아닌 탭 이동으로 포커스한 뒤 방향키를 누른다. Radix 는 방향키 이동을
    // 타이머(requestAnimationFrame)로 미뤄 선택에 반영하므로 waitFor 로 기다린다.
    await userEvent.tab();
    expect(screen.getByRole('radio', { name: '문서' })).toHaveFocus();
    // keyup 을 보내지 않는다: Radix 는 keydown~keyup 사이에 포커스가 오면 방향키 이동으로 보고 선택하는데,
    // 포커스 이동이 같은 타이머로 미뤄져 userEvent 의 keyup 이 먼저 와 버리기 때문.
    fireEvent.keyDown(screen.getByRole('radio', { name: '문서' }), { key: 'ArrowRight' });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('FILE'));
  });
});
