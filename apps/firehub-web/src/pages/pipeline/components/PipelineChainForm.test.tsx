/**
 * PipelineChainForm 단위 시험 (WD-1754) — 「선행 파이프라인」 팝오버가 한글 조합 취소 Esc 에 닫히지 않는다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { COMPOSING_ESCAPES, expectKeptOnComposingEscape } from '@/test/ime';
import { renderScreen } from '@/test/renderScreen';

import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import PipelineChainForm from './PipelineChainForm';

describe('PipelineChainForm 「선행 파이프라인」 한글 조합 Esc (WD-1754)', () => {
  it.each(COMPOSING_ESCAPES)('조합 중 Esc($form)는 팝오버와 친 글자를 남기고, 이어 누른 보통 Esc 는 닫는다 (WD-1754)', async ({ event }) => {
    const { user } = renderScreen(
      <PipelineChainForm pipelineId={1} config={{ upstreamPipelineId: null, condition: 'SUCCESS' }} onChange={vi.fn()} />,
      { handlers: [http.get('/api/v1/pipelines', () => HttpResponse.json(createPageResponse([])))] },
    );
    await user.click(screen.getByRole('combobox', { name: '선행 파이프라인' }));
    const input = screen.getByPlaceholderText('파이프라인 검색...');

    expectKeptOnComposingEscape(input, event);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });
});
