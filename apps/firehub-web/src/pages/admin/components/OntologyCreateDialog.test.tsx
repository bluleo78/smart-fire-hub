/**
 * 새 지식 모델 대화상자(OntologyCreateDialog) 시험 — 도메인명은 보이는 글자가 있어야 만든다 (WD-2069).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import OntologyCreateDialog from './OntologyCreateDialog';

/** 대화상자를 열고 생성 요청 본문을 모은다 */
async function openDialog() {
  const bodies: unknown[] = [];
  const view = renderScreen(<OntologyCreateDialog open onOpenChange={() => {}} onCreated={() => {}} />, {
    handlers: [
      http.post('/api/v1/ontologies', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: 3 });
      }),
    ],
  });
  const dialog = await screen.findByRole('dialog');
  return {
    user: view.user,
    input: within(dialog).getByRole('textbox', { name: /도메인/ }),
    submit: within(dialog).getByRole('button', { name: '만들기' }),
    bodies,
  };
}

describe('OntologyCreateDialog — 도메인명 판정 (WD-2069)', () => {
  it('보이지 않는 문자만이면 빈 값 안내를 보이고 요청을 보내지 않는다 (WD-2069)', async () => {
    const { user, input, submit, bodies } = await openDialog();

    await user.type(input, '\u200B\u200B');
    await user.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent('도메인명을 입력하세요.');
    expect(input).toHaveFocus();
    expect(bodies).toHaveLength(0);
  });

  it('글자에 폭 없는 문자가 섞인 이름은 그 값 그대로 보낸다 (WD-2069)', async () => {
    const { user, input, submit, bodies } = await openDialog();

    await user.type(input, '화재\u200B조사');
    await user.click(submit);

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ domain: '화재\u200B조사' });
  });
});
