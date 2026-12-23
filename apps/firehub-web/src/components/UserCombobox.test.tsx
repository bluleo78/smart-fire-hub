/**
 * UserCombobox 단위 시험 (WD-1754) — 수신자 검색 팝오버가 한글 조합 취소 Esc 에 닫히지 않는다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';
import { renderScreen } from '@/test/renderScreen';

import UserCombobox from './UserCombobox';

describe('UserCombobox 한글 조합 Esc (WD-1754)', () => {
  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 팝오버와 친 글자를 남기고, 이어 누른 보통 Esc 는 닫는다 (WD-1754)', async ({ event }) => {
    const { user } = renderScreen(<UserCombobox selectedUserIds={[]} onChange={vi.fn()} />, {
      handlers: [http.get('/api/v1/proactive/jobs/recipients', () => HttpResponse.json([]))],
    });
    await user.click(screen.getByRole('combobox', { name: '사용자 검색...' }));
    const input = screen.getByRole('combobox', { name: '사용자 검색... 검색' });

    expectKeptOnComposingEscape(input, event);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });
});
