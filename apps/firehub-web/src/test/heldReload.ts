/**
 * 「다시 불러오기」 조회 중 창을 닫는 시험의 공용 도구(WD-1740) — 관리 화면·AI 인사이트·분석 화면 시험이 같이 쓴다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http } from 'msw';
import { expect } from 'vitest';

import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { server } from '@/test/msw/server';
import { sleep } from '@/test/screenAssertions';

/**
 * 다음 GET 한 건만 붙든다(WD-1740) — 「다시 불러오기」 조회 중 창을 닫는 상황을 만든다.
 * response 를 주지 않으면 풀린 뒤 원래 핸들러가 지금 서버 값으로 응답한다. 뒤따르는 GET 은 붙들지 않는다.
 */
export function holdNextGet(url: string, response?: () => Response) {
  const gate = createGate();
  let requested = false;
  server.use(
    http.get(
      url,
      async () => {
        requested = true;
        await gate.promise;
        return response?.();
      },
      { once: true },
    ),
  );
  return { requested: () => requested, release: gate.release };
}

/**
 * dialog(충돌 창)의 「다시 불러오기」 조회를 붙든 채 Escape 로 창을 닫는다(WD-1740). response 는 holdNextGet 과 같다.
 * 붙든 조회를 푸는 release 를 가진 손잡이를 돌려준다.
 */
export async function reloadThenDismiss(user: UserEvent, dialog: HTMLElement, url: string, response?: () => Response) {
  const held = holdNextGet(url, response);
  await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
  await waitFor(() => expect(held.requested()).toBe(true));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  return held;
}

/**
 * 붙든 옛 조회를 풀고 화면이 처리할 때까지 기다린다(WD-1740) — 새 충돌 창의 「다시 불러오기」는 옛 요청이 끝날 때까지
 * 잠겨 있으므로(WD-678) 잠금이 풀리는 것이 곧 처리 완료다.
 */
export async function releaseHeldReload(release: () => void) {
  const button = within(screen.getByRole('alertdialog')).getByRole('button', { name: /불러오/ });
  expect(button).toHaveAttribute('aria-disabled', 'true');
  release();
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled', 'true'));
}

/**
 * 「다시 불러오기」 조회 중 화면의 더 새 조회가 끼어든 상황을 만들고 창이 닫힐 때까지 기다린다(WD-1740 리뷰 후속).
 * whileHeld 에서 서버 값을 바꾸고 화면의 조회를 새로 돌린다. 다시 읽는 동안 창이 남아 있는지도 본다 —
 * 먼저 닫으면 늦은 재조회가 새로 친 입력을 덮는다.
 */
export async function reloadWithNewerFetch(user: UserEvent, dialog: HTMLElement, url: string, whileHeld: () => Promise<void>) {
  const first = holdNextGet(url);
  await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
  await waitFor(() => expect(first.requested()).toBe(true));
  await whileHeld();
  const second = holdNextGet(url);
  first.release();
  await waitFor(() => expect(second.requested()).toBe(true));
  await sleep(20);
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  second.release();
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
}

/**
 * 붙든 응답을 풀고, 그 응답이 나가 앱이 처리할 틈까지 기다린다(WD-1746) — 떠난 뒤의 「없음」 단언이 헛통과하지 않게.
 * path 는 요청 주소의 끝부분이다.
 */
export async function releaseAndProcess(release: () => void, method: string, path: string) {
  let answered = false;
  const onResponse = ({ request }: { request: Request }) => {
    if (request.method === method && request.url.endsWith(path)) answered = true;
  };
  server.events.on('response:mocked', onResponse);
  try {
    release();
    await waitFor(() => expect(answered).toBe(true));
    await act(() => sleep(100));
  } finally {
    server.events.removeListener('response:mocked', onResponse);
  }
}
