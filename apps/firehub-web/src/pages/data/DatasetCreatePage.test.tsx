/**
 * 데이터셋 만들기 화면 — 서버 거절 사유 유지 시험 (WD-1491)
 *
 * 서버가 만들기를 거절(400 등)하면 토스트(몇 초 뒤 사라짐)와 별개로 사유를 폼 안(role="alert")에 남기는지,
 * 다시 제출하면 먼저 지워지고 성공하면 보이지 않는지, 사유가 없는 실패는 일반 문구가 남는지 MSW 위에서 검증한다.
 */
import { screen, waitFor } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import DatasetCreatePage from './DatasetCreatePage';

const API = '/api/v1';
const RESERVED_MESSAGE = "컬럼명 'id'은 시스템 예약어입니다.";

/** 화면이 읽는 조회 API 의 기본 응답 — 핸들러가 없으면 시험이 실패하므로 모두 채운다 */
const readHandlers = [
  http.get(`${API}/dataset-categories`, () => HttpResponse.json([])),
  http.get(`${API}/data-store/capabilities`, () => HttpResponse.json({})),
  // 이름·테이블명 중복 검사용 목록 조회 — 겹치는 항목 없음
  http.get(`${API}/datasets`, () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
];

/** 화면을 올리고 검증을 통과하는 최소 입력을 채운다 */
async function renderAndFill(createHandler: ReturnType<typeof http.post>) {
  const view = renderScreen(<DatasetCreatePage />, {
    path: '/data/datasets/new',
    handlers: [...readHandlers, createHandler],
  });
  const { user } = view;
  await user.type(await screen.findByLabelText(/데이터셋 이름/), '새 데이터셋');
  await user.type(screen.getByLabelText(/테이블명/), 'new_dataset');
  await user.type(screen.getByLabelText(/칼럼명/), 'id');
  return view;
}

describe('데이터셋 만들기 서버 거절 사유 (WD-1491)', () => {
  it('400 거절 사유가 role=alert 로 폼 안에 남고, 토스트가 사라져도 유지된다', async () => {
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: RESERVED_MESSAGE }, { status: 400 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(RESERVED_MESSAGE);
    expect(alert).toHaveTextContent('데이터셋 생성에 실패했습니다');
    // 토스트를 걷어도(자동 소멸 모사) 폼 안 안내는 남는다
    const { toast } = await import('sonner');
    toast.dismiss();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(RESERVED_MESSAGE));
  });

  it('다시 제출하면 이전 사유를 먼저 지우고, 성공하면 보이지 않는다', async () => {
    let calls = 0;
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, async () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: RESERVED_MESSAGE }, { status: 400 });
        }
        await delay(150);
        return HttpResponse.json({ id: 7, name: '새 데이터셋' });
      }),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(RESERVED_MESSAGE);

    await user.click(screen.getByRole('button', { name: '만들기' }));
    // 응답을 기다리는 동안 이미 지워져 있다
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    await waitFor(() => expect(calls).toBe(2));
    // 성공 뒤에도 보이지 않는다
    await delay(300);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('서버 사유가 없는 실패(500)는 일반 문구가 폼 안에 남는다', async () => {
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, () => new HttpResponse(null, { status: 500 })),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/^데이터셋 생성에 실패했습니다\.$/);
  });
});
