/**
 * DatasetCombobox 단위 시험 (WD-1754) — 단일·다중 선택 팝오버가 한글 조합 취소 Esc 에 닫히지 않는다.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';

import DatasetCombobox from './DatasetCombobox';

describe.each([
  {
    mode: 'single',
    element: <DatasetCombobox mode="single" datasets={[]} datasetsLoaded value={null} onChange={vi.fn()} />,
  },
  {
    mode: 'multi',
    element: <DatasetCombobox mode="multi" datasets={[]} datasetsLoaded value={[]} onChange={vi.fn()} />,
  },
])('DatasetCombobox mode=$mode 한글 조합 Esc (WD-1754)', ({ element }) => {
  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 팝오버와 친 글자를 남기고, 이어 누른 보통 Esc 는 닫는다 (WD-1754)', async ({ event }) => {
    const user = userEvent.setup();
    render(element);
    await user.click(screen.getByRole('combobox'));
    const input = screen.getByPlaceholderText('데이터셋 검색...');

    expectKeptOnComposingEscape(input, event);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });
});
