/**
 * AI 검수 인박스(GraphRAG 검수함) 화면 시험(WD-1440) — e2e/pages/graphrag/review-inbox.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 옮긴 것: 권한별 조치 열, 조회 실패(403·500·서버 사유), 0건·로딩 표, 목록 렌더, 무한스크롤, 탭 필터 URL, 승인·거부·정정값 payload,
 *   근거 패널(성공·실패·403·빈 배열·네트워크 오류), 신호 레이블, 409 사유 토스트, 확인 다이얼로그 카피, 표 접근성 배선(aria-*).
 * E2E 에 남긴 것: 폭·넘침·글자 크기·클릭 상자(@layout), 포커스 이동·복원(@input), 하드 이동·새로고침 뒤 유지(@platform),
 *   대표 흐름(@wiring), 앱 전역 재시도 규칙(@wiring).
 * 시험 QueryClient 는 재시도를 끄므로(src/test/renderScreen.tsx) 「실패 뒤 전역 재시도 1회」는 여기서 다루지 않는다 — 실패 한 번이 곧 오류 상태다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewItemsPendingKey } from '@/hooks/queries/useReviewItems';
import { offlineListMessage } from '@/hooks/useOnlineStatus';
import { expectSelectedTabControlsPanel, sleep } from '@/test/screenAssertions';
import { pressTab, tapKey } from '@/test/tabPress';
import type { ReviewItemResponse } from '@/types/reviewItem';

import { createDatePropertyReviewItem, createEntityReviewItem, createEvidenceChunk, createPropertyReviewItem, createRelationReviewItem, createSynonymReviewItem } from '../../../e2e/factories/reviewItem.factory';
import { API, captureRequests, createGate, errorResponse, expectNoRequest, expectNoToast, fill, findToast, renderCommon } from '../commonTest.test-helpers';
import ReviewInboxPage from './ReviewInboxPage';

// WD-1688: 행 렌더 횟수를 세려고 내용 칸(min-w-48 은 ReviewRow 의 내용 칸에만 있다)이 그려질 때마다 센다. 동작은 그대로 둔다.
const rowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/components/ui/table', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/table')>();
  return {
    ...actual,
    TableCell: (props: React.ComponentProps<typeof actual.TableCell>) => {
      if (props.className?.includes('min-w-48')) rowRenders.count += 1;
      return actual.TableCell(props);
    },
  };
});

// 행 가상화(WD-1415 훅)는 스크롤 상자를 찾아야 행을 그린다 — happy-dom 은 document.scrollingElement 가 없을 수 있어 문서 요소로 채운다
// 크기가 0 이면 가상화 범위가 비므로 스크롤 상자는 높이 600px, 행 묶음(data-index)은 49px 로 잰다.
beforeAll(() => {
  if (!document.scrollingElement) {
    Object.defineProperty(document, 'scrollingElement', { configurable: true, get: () => document.documentElement });
  }
  Object.defineProperty(document.documentElement, 'offsetHeight', { configurable: true, value: 600 });
  Object.defineProperty(document.documentElement, 'offsetWidth', { configurable: true, value: 1024 });
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-index') ? 49 : ((original?.get?.call(this) as number | undefined) ?? 0);
    },
  });
});

const PATH = '/knowledge-graph/review';
const LIST = '/graphrag/review-items';
const WRITE = ['dataset:read', 'dataset:write'];

/** 화면을 올린다 — 기본은 검수 권한(dataset:write)이 있는 사용자 */
function renderInbox(handlers: RequestHandler[], opts: { permissions?: string[]; path?: string; withLink?: boolean } = {}) {
  // withLink: 화면 밖으로 나가는 링크를 함께 그린다 — 이탈 가드(WD-1655)가 링크 클릭을 가로채는지 보려는 시험용
  const ui = opts.withLink
    ? (<><Link to="/data/datasets">데이터셋</Link><ReviewInboxPage /></>)
    : <ReviewInboxPage />;
  return renderCommon(ui, {
    path: opts.path ?? PATH,
    // 링크 시험은 라우트로 감싸 이동하면 검수 화면이 실제로 사라지게 한다(안 감싸면 주소만 바뀌고 화면이 남는다)
    route: opts.withLink ? PATH : undefined,
    handlers,
    permissions: opts.permissions ?? WRITE,
  });
}

/** 목록 조회 핸들러 — 항목 배열을 돌려주는 함수를 받아 요청(쿼리 포함)을 쌓는다. 시험이 배열을 바꾸면 다음 조회에 반영된다. */
function listHandler(getBody: (url: URL) => unknown) {
  return captureRequests('get', LIST, (call) => getBody(call.url));
}

/** 목록 조회 핸들러 — 현재 items 를 그대로 돌려준다(승인·거부 뒤 시험이 items 를 바꾼다) */
function simpleList(holder: { items: ReviewItemResponse[] }) {
  return listHandler(() => holder.items);
}

/** 근거 조회 핸들러 */
function evidenceHandler(id: number, respond: () => unknown) {
  return captureRequests('get', `${LIST}/${id}/evidence`, respond);
}

const table = () => screen.getByTestId('review-inbox-table');
/** 행 안 버튼 — 접근 가능한 이름이 「대상 — 동사」라 끝 동사로 고른다 */
const verbButton = (verb: string) => screen.getByRole('button', { name: new RegExp(`— ${verb}$`) });
const confirmAction = () => screen.getByTestId('review-decide-confirm-action');

/** 조회 실패 안내가 알려지는 방식 확인 — E2E expectTableErrorAlert 와 같은 규칙(alert·assertive / 권한 안내는 status·polite) */
async function expectErrorNotice(message: string, tone: 'error' | 'muted' = 'error', { withRetry = false }: { withRetry?: boolean } = {}) {
  const role = tone === 'muted' ? 'status' : 'alert';
  // 낭독 지연(DelayedStatus) 뒤 aria-hidden 이 풀려야 역할로 찾아진다
  const found = await screen.findByRole(role);
  expect(found).toHaveTextContent(message);
  expect(found).toHaveAttribute('aria-live', tone === 'muted' ? 'polite' : 'assertive');
  // 표 안 셀이 오류 문구와 정확히 같다(다른 내용이 섞이지 않는다). WD-1708: 재시도할 만한 오류면 「다시 시도」 버튼 문구만 뒤에 붙는다
  const cell = found.closest('td');
  expect(cell).not.toBeNull();
  expect(cell).toHaveTextContent(new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${withRetry ? '다시 시도' : ''}$`));
  // 권한 안내(muted)는 assertive alert 이 함께 뜨지 않는다(이중 낭독 방지)
  if (tone === 'muted') expect(screen.queryByRole('alert')).toBeNull();
  return found;
}

describe('조치 권한 (WD-127)', () => {
  it('dataset:write 가 없으면 조치 열·정정값 입력이 없고 조회 전용 안내가 보이며 승인·거부 요청이 나가지 않는다', async () => {
    const list = simpleList({ items: [createSynonymReviewItem(), createPropertyReviewItem()] });
    const approve = captureRequests('post', `${LIST}/1/approve`);
    const reject = captureRequests('post', `${LIST}/1/reject`);
    const view = renderInbox([list.handler, approve.handler, reject.handler, evidenceHandler(1, () => []).handler], { permissions: ['dataset:read'] });

    // 항목 내용은 그대로 보인다(조회는 가능)
    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    expect(screen.getByText('“수천만원대”')).toBeInTheDocument();
    expect(await screen.findByTestId('review-readonly-notice')).toHaveTextContent(
      '검수 항목을 승인·거부하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.',
    );
    // 조치 열·버튼·정정값 입력이 없다
    const t = within(table());
    expect(t.queryByRole('columnheader', { name: '조치' })).toBeNull();
    expect(t.queryByRole('button', { name: /승인|적재|정정 적용|거부/ })).toBeNull();
    expect(t.queryByRole('textbox')).toBeNull();
    expect(t.queryByText('정정값:')).toBeNull();
    // 근거 패널은 줄어든 열 수(3)에 맞춰 펼쳐진다
    const toggles = t.getAllByRole('button', { name: /원문 근거 보기/ });
    await view.user.click(toggles[0]);
    await waitFor(() => expect(table().querySelectorAll('td[colspan="3"]')).toHaveLength(1));
    await expectNoRequest(() => [...approve.calls, ...reject.calls]);
  });

  it('dataset:write 가 있으면 조치 열과 버튼이 보이고 조회 전용 안내는 없다', async () => {
    const list = simpleList({ items: [createSynonymReviewItem(), createPropertyReviewItem()] });
    renderInbox([list.handler]);

    const t = within(table());
    expect(await t.findByRole('columnheader', { name: '조치' })).toBeInTheDocument();
    expect(t.getAllByRole('button', { name: /거부$/ })).toHaveLength(2);
    expect(t.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByTestId('review-readonly-notice')).toBeNull();
  });
});

describe('목록 조회 실패 (WD-126·WD-990)', () => {
  it('조회가 403 이면 「없습니다」 대신 권한 안내(status·polite, 흐린 톤)를 보인다', async () => {
    // 조회 권한만 있는 사용자로 올려, 조회 실패 중에는 「쓰기 권한 필요」 안내가 겹쳐 뜨지 않는지도 함께 본다
    renderInbox([http.get(`${API}${LIST}`, () => HttpResponse.json({ status: 403, message: 'Missing required permission: dataset:read' }, { status: 403 }))], {
      permissions: ['dataset:read'],
    });

    const msg = 'AI 검수 항목 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    await expectErrorNotice(msg, 'muted');
    expect(screen.getByText(msg)).toHaveClass('text-muted-foreground');
    expect(screen.queryByTestId('review-readonly-notice')).toBeNull();
    expect(within(table()).queryByText('검수 대기 중인 항목이 없습니다.')).toBeNull();
  });

  it('실패 응답에 서버 사유(message)가 있으면 그 사유를 보인다', async () => {
    renderInbox([http.get(`${API}${LIST}`, () => errorResponse(500, '서버 점검 중입니다'))]);
    await expectErrorNotice('서버 점검 중입니다', 'error', { withRetry: true });
  });

  it('조회가 500 이면 「없습니다」 대신 불러오기 실패 안내(role=alert, 빨간 글자)를 보인다', async () => {
    renderInbox([http.get(`${API}${LIST}`, () => HttpResponse.json({ error: 'Internal Server Error' }, { status: 500 }))]);

    const msg = 'AI 검수 항목 목록을 불러오지 못했습니다.';
    await expectErrorNotice(msg, 'error', { withRetry: true });
    expect(within(screen.getByRole('alert')).getByText(msg)).toHaveClass('text-destructive');
    expect(within(table()).queryByText('검수 대기 중인 항목이 없습니다.')).toBeNull();
  });

  it('조회가 500 이면 실패 행에 「다시 시도」가 있고 누르면 다시 조회해 항목이 보인다 (WD-1708)', async () => {
    // 첫 응답만 500, 이후는 정상 — 재조회가 실제로 목록 GET 을 한 번 더 보내는지도 본다
    let n = 0;
    const list = listHandler(() => (++n === 1 ? errorResponse(500, '요청을 처리하지 못했습니다') : [createSynonymReviewItem()]));
    renderInbox([list.handler]);

    const retry = await within(table()).findByRole('button', { name: '다시 시도' });
    expect(list.calls).toHaveLength(1);
    await userEvent.click(retry);

    // 재조회 성공 — 행이 보이고 실패 행의 버튼은 사라진다
    await waitFor(() => expect(within(table()).queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(within(table()).getAllByRole('row').length).toBeGreaterThan(1);
    expect(within(table()).queryByRole('alert')).toBeNull();
    expect(list.calls).toHaveLength(2);
  });

  it('조회가 400 이면 「다시 시도」를 두지 않는다 (WD-1708)', async () => {
    renderInbox([http.get(`${API}${LIST}`, () => errorResponse(400, '잘못된 요청'))]);
    await expectErrorNotice('잘못된 요청');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('조회가 403 이면 「다시 시도」를 두지 않는다 (WD-1708)', async () => {
    renderInbox([http.get(`${API}${LIST}`, () => errorResponse(403, 'Missing required permission: dataset:read'))], {
      permissions: ['dataset:read'],
    });
    await screen.findByText('AI 검수 항목 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('조회 실패 한 번이 곧 오류 상태이고 마운트 때 중복 조회는 없다 (시험 QueryClient 는 재시도를 끈다)', async () => {
    const list = listHandler(() => errorResponse(403, 'Missing required permission: dataset:read'));
    renderInbox([list.handler]);
    await screen.findByText('AI 검수 항목 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    expect(list.calls).toHaveLength(1);
  });
});

describe('행이 보이는 채 재조회 실패 — 낡은 목록 배너 (WD-1711)', () => {
  const STALE_500 = '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.';
  const STALE_403 = '목록을 새로 불러올 권한이 없습니다. 보이는 내용이 최신이 아닐 수 있습니다.';

  /**
   * 행 하나를 띄운 뒤 승인 → 무효화 재조회(2번째 목록 요청)가 지정 응답으로 실패하게 만든다.
   * 왜: 행이 보이는 채 재조회가 실패하는 상황을 화면 흐름 그대로 재현하려고(승인 POST 는 성공, 목록은 안 바뀜).
   */
  async function approveThenRefetch(second: () => unknown) {
    const item = createSynonymReviewItem();
    let n = 0;
    const list = listHandler(() => {
      n += 1;
      if (n === 2) return second();
      return [item];
    });
    const approve = captureRequests('post', `${LIST}/1/approve`, () => createSynonymReviewItem({ status: 'approved' }));
    const view = renderInbox([list.handler, approve.handler]);
    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    await view.user.click(verbButton('승인'));
    await view.user.click(confirmAction());
    return { view, list };
  }

  it('재조회 500 이면 행이 남고 표 위 배너와 「다시 시도」가 보이며, 누르면 다시 조회해 배너가 사라진다', async () => {
    const { view, list } = await approveThenRefetch(() => errorResponse(500, 'boom'));

    expect(await screen.findByText(STALE_500)).toBeInTheDocument();
    // 낡은 행은 그대로 남는다
    expect(screen.getByText('전기적 요인')).toBeInTheDocument();
    // 이 시점 「다시 시도」 버튼은 배너의 것 하나뿐이다(첫 조회 실패 행은 행이 있어 그려지지 않는다)
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(list.calls).toHaveLength(3));
    await waitFor(() => expect(screen.queryByText(STALE_500)).toBeNull());
  });

  it('조회 전용 사용자도 행이 보이는 채 재조회가 403 이면 권한 배너와 함께 조회 전용 안내가 남는다 (WD-1711 리뷰 후속)', async () => {
    // 첫 조회는 행을 주고 다음 조회만 403 — 조회 전용 사용자는 승인할 수 없으니 무효화로 재조회를 일으킨다
    let n = 0;
    const list = listHandler(() => (++n === 1 ? [createSynonymReviewItem()] : errorResponse(403, 'Missing required permission: dataset:read')));
    const view = renderInbox([list.handler], { permissions: ['dataset:read'] });
    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    expect(screen.getByTestId('review-readonly-notice')).toBeInTheDocument();

    await act(() => view.queryClient.invalidateQueries());

    expect(await screen.findByText(STALE_403)).toBeInTheDocument();
    // 낡은 행은 남고, 그 행을 처리할 수 없는 까닭(조회 전용)도 계속 알린다
    expect(screen.getByText('전기적 요인')).toBeInTheDocument();
    expect(screen.getByTestId('review-readonly-notice')).toBeInTheDocument();
  });

  it('재조회 403 이면 권한 안내 배너만 보이고 「다시 시도」는 없다', async () => {
    await approveThenRefetch(() => errorResponse(403, 'Missing required permission: dataset:read'));

    expect(await screen.findByText(STALE_403)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('「더 보기」 실패에는 배너를 띄우지 않는다(LoadMoreFailure 하나만)', async () => {
    const page0 = Array.from({ length: 50 }, (_, i) =>
      createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `요인${i}`, nameB: `누전${i}` } }));
    const list = listHandler((url) => (url.searchParams.has('afterId') ? errorResponse(500, 'boom') : page0));
    const view = renderInbox([list.handler]);

    expect(await screen.findByText('요인0')).toBeInTheDocument();
    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));
    await screen.findByText('다음 목록을 불러오지 못했습니다. 다시 시도하세요.');

    expect(screen.queryByText(/목록을 새로 불러오지 못했습니다/)).toBeNull();
    expect(screen.getAllByRole('button', { name: '다시 시도' })).toHaveLength(1);
  });
});

describe('전체 재조회 실패 뒤 「더 보기」 — 낡은 목록 배너 (WD-1712)', () => {
  const STALE_500 = '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.';
  const LOAD_MORE_FAILED = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';

  /**
   * 50행 첫 페이지를 띄운 뒤 첫 행을 승인해 무효화 재조회(첫 페이지의 2번째 요청)가 500 으로 실패하게 만든다.
   * 왜: 「전체 재조회 실패 → 더 보기」 순서를 화면 흐름 그대로 재현하려고. 그 뒤 첫 페이지는 성공, 다음 페이지(커서)는 인자로 응답을 정한다.
   */
  async function failRefetchThenShowMore(page1: (n: number) => unknown | Promise<unknown>) {
    const page0 = Array.from({ length: 50 }, (_, i) =>
      createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `요인${i}`, nameB: `누전${i}` } }));
    let page0Calls = 0;
    let page1Calls = 0;
    const list = listHandler(async (url) => {
      if (url.searchParams.has('afterId')) return page1(++page1Calls);
      page0Calls += 1;
      if (page0Calls !== 2) return page0;
      return errorResponse(500, 'boom');
    });
    const approve = captureRequests('post', `${LIST}/1/approve`, () => createSynonymReviewItem({ id: 1, status: 'approved' }));
    const view = renderInbox([list.handler, approve.handler]);
    expect(await screen.findByText('요인0')).toBeInTheDocument();
    await view.user.click(screen.getAllByRole('button', { name: /— 승인$/ })[0]);
    await view.user.click(confirmAction());
    await waitFor(() => expect(page0Calls).toBe(2));
    expect(await screen.findByText(STALE_500)).toBeInTheDocument();
    return { view, list };
  }

  const lastPage = () => [createSynonymReviewItem({ id: 999, payload: { entityType: 'Cause', nameA: '51번째항목', nameB: '누전999' } })];

  it('재조회 500 뒤 「더 보기」가 성공해도 배너가 남고, 「다시 시도」 전체 재조회가 성공하면 사라진다', async () => {
    const { view, list } = await failRefetchThenShowMore(() => lastPage());

    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));
    expect(await screen.findByText('51번째항목')).toBeInTheDocument();
    // 「더 보기」가 성공했어도 앞 페이지는 여전히 낡았다 — 배너가 남아야 한다
    expect(screen.getByText(STALE_500)).toBeInTheDocument();

    // 이 시점 「다시 시도」 는 배너의 것 하나뿐이다
    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText(STALE_500)).toBeNull());
    // 전체 재조회는 앞 페이지(커서 없음)와 이어 받은 다음 페이지(커서 50)를 모두 다시 받는다
    const cursors = list.calls.map((c) => c.url.searchParams.get('afterId'));
    expect(cursors.slice(-2)).toEqual([null, '50']);
  });

  it('재조회 500 → 「더 보기」 성공(배너 유지) 뒤 무효화 표시가 되살아나 탭을 왕복하면 전체 목록을 다시 받는다 (리뷰 후속)', async () => {
    const { view, list } = await failRefetchThenShowMore(() => lastPage());
    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));
    expect(await screen.findByText('51번째항목')).toBeInTheDocument();
    expect(screen.getByText(STALE_500)).toBeInTheDocument();
    // 「더 보기」 성공이 isInvalidated 를 지워도 화면이 다시 세워 둬야, 탭 전환·재마운트 뒤 낡은 첫 페이지가 배너 없이 보이지 않는다
    await waitFor(() => expect(view.queryClient.getQueryState(reviewItemsPendingKey())?.isInvalidated).toBe(true));
    const allPage0 = () => list.calls.filter((c) => !c.url.searchParams.get('itemType') && !c.url.searchParams.has('afterId')).length;
    const before = allPage0();

    await view.user.click(screen.getByRole('tab', { name: '동의어' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '동의어' })).toHaveAttribute('aria-selected', 'true'));
    await view.user.click(screen.getByRole('tab', { name: '전체' }));
    await waitFor(() => expect(allPage0()).toBeGreaterThan(before));
  });

  it('재조회 500 뒤 「더 보기」도 실패하면 배너와 더 보기 실패 안내가 함께 보인다', async () => {
    const { view } = await failRefetchThenShowMore(() => errorResponse(500, 'boom'));

    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));

    expect(await screen.findByText(LOAD_MORE_FAILED)).toBeInTheDocument();
    expect(screen.getByText(STALE_500)).toBeInTheDocument();
  });
});

describe('0건·로딩 표 (WD-1134)', () => {
  it('0건 안내가 공용 TableEmptyRow 안에서 role=status 로 낭독되고 보이는 폭 셀 안에 있다', async () => {
    renderInbox([simpleList({ items: [] }).handler]);

    const status = await within(table()).findByRole('status');
    expect(status).toHaveTextContent('검수 대기 중인 항목이 없습니다.');
    // 공용 TableVisibleWidthCell 을 거쳐야 가로 스크롤돼도 문구가 보이는 폭 안에서 고정된다(WD-958·WD-1012)
    const cells = Array.from(table().querySelectorAll('td')).filter((td) => td.querySelector('[data-slot="table-visible-content"]'));
    expect(cells).toHaveLength(1);
  });

  it('불러오는 동안 공용 스켈레톤 행과 표 aria-busy 가 보이고 인라인 「불러오는 중」 행은 없으며, 응답이 오면 풀린다', async () => {
    // 권한 응답도 붙잡아 권한 확인 전(조치 열 없음 = 3열) 첫 화면을 재현한다 — 스켈레톤 열 수가 헤더와 달라지지 않는지 보기 위함
    const permGate = createGate();
    const itemsGate = createGate();
    renderInbox(
      [
        http.get(`${API}/auth/me/permissions`, async () => {
          await permGate.promise;
          return HttpResponse.json(['dataset:read']);
        }),
        http.get(`${API}${LIST}`, async () => {
          await itemsGate.promise;
          return HttpResponse.json([]);
        }),
      ],
    );

    await waitFor(() => expect(table()).toHaveAttribute('aria-busy', 'true'));
    expect(table().querySelector('tbody tr[aria-hidden="true"] [data-slot="skeleton"]')).not.toBeNull();
    // 조치 열이 아직 없는 첫 화면 3열을 못 박는다 — 헤더·스켈레톤이 함께 4열로 바뀌어도 통과해 버리는 공백을 막는다
    const headerCount = table().querySelectorAll('thead th').length;
    const skeletonCells = table().querySelector('tbody tr[aria-hidden="true"]')!.querySelectorAll('td').length;
    expect(headerCount).toBe(3);
    expect(skeletonCells).toBe(headerCount);
    // 인라인 텍스트 한 줄은 그리지 않는다
    expect(within(table()).queryByText('불러오는 중...')).toBeNull();

    permGate.release();
    itemsGate.release();
    // 응답이 오면 aria-busy 가 풀리고(속성 자체가 없어야 한다) 0건 안내가 나온다
    expect(await within(table()).findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(table()).not.toHaveAttribute('aria-busy');
  });
});

describe('종류 필터 0건 (WD-1635)', () => {
  /** 종류(itemType) 조건이 붙으면 0건, 없으면 동의어 한 건을 돌려주는 목록 — 필터 0건과 전체 0건을 가른다 */
  const filteredEmptyList = () => listHandler((url) => (url.searchParams.get('itemType') ? [] : [createSynonymReviewItem()]));

  it('종류 탭이 0건이면 「조건에 맞는 검수 대기 항목이 없습니다.」와 「필터 초기화」를 보인다', async () => {
    renderInbox([filteredEmptyList().handler], { path: `${PATH}?type=entity_extraction` });

    const status = await within(table()).findByRole('status');
    expect(status).toHaveTextContent('조건에 맞는 검수 대기 항목이 없습니다.');
    expect(within(table()).queryByText('검수 대기 중인 항목이 없습니다.')).toBeNull();
    expect(screen.getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
  });

  it('「필터 초기화」를 누르면 itemType 없이 다시 조회해 전체 항목이 보이고 초점이 「전체」 탭에 있다', async () => {
    const list = filteredEmptyList();
    const view = renderInbox([list.handler], { path: `${PATH}?type=entity_extraction` });

    await view.user.click(await screen.findByRole('button', { name: '필터 초기화' }));

    const allTab = screen.getByRole('tab', { name: '전체' });
    await waitFor(() => expect(list.calls.at(-1)?.url.searchParams.get('itemType')).toBeNull());
    expect(await within(table()).findByText(/전기적 요인/)).toBeInTheDocument();
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(allTab).toHaveFocus();
  });

  it('캐시된 0건 종류 탭끼리 옮겨도 0건 안내를 새 노드로 다시 낭독한다 (WD-1635 리뷰 후속)', async () => {
    const list = filteredEmptyList();
    const view = renderInbox([list.handler], { path: `${PATH}?type=entity_extraction` });
    await within(table()).findByText('조건에 맞는 검수 대기 항목이 없습니다.');

    // 엔티티 → 속성 → 엔티티: 엔티티는 캐시가 있어 로딩 없이 같은 빈 행이 남는다
    await view.user.click(screen.getByRole('tab', { name: '속성' }));
    await waitFor(() => expect(list.calls.at(-1)?.url.searchParams.get('itemType')).toBe('property_normalization'));
    const status = await within(table()).findByRole('status');
    await waitFor(() => expect(status).toHaveTextContent('조건에 맞는 검수 대기 항목이 없습니다.'));
    // 지연 낭독(aria-hidden 노드 → 드러난 노드)이 끝난 뒤의 노드를 잡는다 — 그 갈아 끼우기와 섞이지 않게
    await waitFor(() => expect(status.firstElementChild).not.toHaveAttribute('aria-hidden'));
    const before = status.firstElementChild;

    await view.user.click(screen.getByRole('tab', { name: '엔티티' }));
    // 같은 문구라도 탭이 바뀌면 status 안 노드가 새로 들어와야 스크린리더가 다시 읽는다
    await waitFor(() => expect(within(table()).getByRole('status').firstElementChild).not.toBe(before));
    expect(within(table()).getByRole('status')).toHaveTextContent('조건에 맞는 검수 대기 항목이 없습니다.');
  });

  it('전체 탭 0건은 기존 문구이고 「필터 초기화」가 없다', async () => {
    renderInbox([simpleList({ items: [] }).handler]);

    expect(await within(table()).findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(within(table()).queryByText('조건에 맞는 검수 대기 항목이 없습니다.')).toBeNull();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).toBeNull();
  });
});

describe('목록 렌더·신호 레이블', () => {
  it('동의어·속성 항목이 이름·신호 점수와 함께 렌더링된다', async () => {
    renderInbox([simpleList({ items: [createSynonymReviewItem(), createPropertyReviewItem()] }).handler]);
    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    expect(screen.getByText(/0\.707/)).toBeInTheDocument();
    expect(screen.getByText('“수천만원대”')).toBeInTheDocument();
  });

  it('엔티티 항목이 이름·신뢰도·관계수와 함께 렌더링된다', async () => {
    renderInbox([simpleList({ items: [createEntityReviewItem()] }).handler]);
    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    expect(screen.getByText(/0\.42/)).toBeInTheDocument();
    expect(screen.getByText(/연결 관계 1건/)).toBeInTheDocument();
  });

  it('관계 항목이 주어→관계→목적어·신뢰도와 함께 렌더링된다', async () => {
    renderInbox([simpleList({ items: [createRelationReviewItem()] }).handler]);
    expect(await screen.findByText('노후 배선')).toBeInTheDocument();
    expect(screen.getByText('창고 화재')).toBeInTheDocument();
    expect(screen.getByText('CAUSED_BY')).toBeInTheDocument();
    expect(screen.getByText(/0\.35/)).toBeInTheDocument();
  });

  it('점수 없는 속성 항목의 신호가 원시 enum 대신 한국어 레이블로 표시된다 (#314)', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler]);
    expect(await screen.findByText(/정규화 실패/)).toBeInTheDocument();
    expect(screen.queryByText(/normalization_failure/)).toBeNull();
  });

  it('매핑에 없는 signalType 도 원시값 대신 기타로 폴백한다 (#314)', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem({ signalType: 'some_future_signal', signalScore: null })] }).handler]);
    expect(await screen.findByText(/기타/)).toBeInTheDocument();
    expect(screen.queryByText(/some_future_signal/)).toBeNull();
  });

  it('저신뢰 신호인데 confidence 가 null 이면 값 없음을 명시적으로 표시한다 (#478)', async () => {
    renderInbox([simpleList({ items: [createEntityReviewItem({ signalScore: null })] }).handler]);
    expect(await screen.findByText(/신뢰도 정보 없음/)).toBeInTheDocument();
    // "신뢰도" 만 단독으로 남아 점수 유무를 구분 못 하던 회귀를 막는다
    expect(screen.queryByText('신뢰도', { exact: true })).toBeNull();
  });
});

describe('무한스크롤 페이지네이션 (#422·WD-956)', () => {
  const page0 = () =>
    Array.from({ length: 50 }, (_, i) => createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `요인${i}`, nameB: `누전${i}` } }));

  it('첫 페이지가 꽉 차면 「더 보기」가 나타나고, 클릭 시 마지막 행 커서로 다음 페이지를 요청해 이어붙인다', async () => {
    const last = [createSynonymReviewItem({ id: 999, payload: { entityType: 'Cause', nameA: '마지막페이지항목', nameB: '누전999' } })];
    const list = listHandler((url) => (url.searchParams.has('afterId') ? last : page0()));
    const view = renderInbox([list.handler]);

    expect(await screen.findByText('요인0')).toBeInTheDocument();
    expect(screen.queryByText('마지막페이지항목')).toBeNull();
    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));

    // 두 번째 페이지가 로드되어 기존 50건 위에 이어붙는다(교체가 아니라 누적)
    expect(await screen.findByText('마지막페이지항목')).toBeInTheDocument();
    expect(screen.getByText('요인0')).toBeInTheDocument();
    // offset(page)은 보내지 않고, 둘째 요청은 첫 페이지 마지막 행의 (createdAt, id) 를 그대로 싣는다(WD-1721)
    expect(list.calls.map((c) => c.url.searchParams.get('page'))).toEqual([null, null]);
    expect(list.calls.map((c) => c.url.searchParams.get('afterId'))).toEqual([null, '50']);
    expect(list.calls.map((c) => c.url.searchParams.get('afterCreatedAt'))).toEqual([null, page0()[49].createdAt]);
    // size 가 opt-in 이라는 백엔드 계약대로 size=50 이 항상 실려 간다
    expect(list.calls.map((c) => c.url.searchParams.get('size'))).toEqual(['50', '50']);
    // 두 번째 페이지가 size(50)보다 적어 hasNextPage 가 false 로 떨어져 버튼이 사라진다
    await waitFor(() => expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull());
  });

  it('「더 보기」가 실패하면 행이 남고 실패가 alert 로 알려지며 「다시 시도」로 이어 받는다 (WD-956)', async () => {
    const last = [createSynonymReviewItem({ id: 999, payload: { entityType: 'Cause', nameA: '51번째항목', nameB: '누전999' } })];
    let secondCount = 0;
    const list = listHandler((url) => {
      if (!url.searchParams.has('afterId')) return page0();
      secondCount += 1;
      // 첫 시도는 실패, 다시 시도는 성공
      return secondCount === 1 ? errorResponse(500, 'boom') : last;
    });
    const view = renderInbox([list.handler]);

    expect(await screen.findByText('요인0')).toBeInTheDocument();
    await view.user.click(await screen.findByRole('button', { name: '더 보기' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('다음 목록을 불러오지 못했습니다. 다시 시도하세요.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByText('요인0')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
    expect(secondCount).toBe(1);

    await view.user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('51번째항목')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    // 성공한 뒤에는 더 요청하지 않는다
    expect(secondCount).toBe(2);
    await expectNoRequest(() => list.calls.filter((c) => c.url.searchParams.has('afterId')), 300, { from: 2 });
  });

  it('전체 pending 이 페이지 크기 미만이면 「더 보기」가 나타나지 않는다', async () => {
    renderInbox([simpleList({ items: [createSynonymReviewItem(), createPropertyReviewItem()] }).handler]);
    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
  });
});

// ── 「더 보기」 실패·성공·배경 재조회 시험(WD-1878)이 함께 쓰는 것 ──
const MORE_FAILED = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
const retryButton = () => screen.queryByRole('button', { name: '다시 시도' });
const synonym = (id: number, name: string) =>
  createSynonymReviewItem({ id, payload: { entityType: 'Cause', nameA: name, nameB: `누전${id}` } });
/** 「더 보기」가 보이는 꽉 찬 첫 페이지(50건) */
const page0 = Array.from({ length: 50 }, (_, i) => synonym(i + 1, `요인${i}`));
/** 다음 쪽 — count 건(50건이면 그 뒤 페이지가 더 있다) */
const nextRows = (count: number) => Array.from({ length: count }, (_, i) => synonym(101 + i, `새요인${i}`));
const firstNewRowControl = () => screen.getByRole('button', { name: /새요인0”.*원문 근거 보기/ });

describe('「더 보기」 실패의 초점·낭독 (WD-1878)', () => {
  const MORE_FORBIDDEN = 'AI 검수 항목 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

  /** 다음 페이지가 status 로 실패하는 화면 — release 전까지 응답을 붙잡는다 */
  async function renderFailingMore(status: number) {
    const gate = createGate();
    const list = listHandler(async (url) => {
      if (!url.searchParams.has('afterId')) return page0;
      await gate.promise;
      return errorResponse(status, '조회 실패');
    });
    const view = renderInbox([list.handler]);
    const button = await screen.findByRole('button', { name: '더 보기' });
    const moreCalls = () => list.calls.filter((c) => c.url.searchParams.has('afterId'));
    return { view, button, moreCalls, release: gate.release };
  }

  /** 「더 보기」를 키보드(Enter)로 누른다 */
  async function pressMore({ view, button, moreCalls }: Awaited<ReturnType<typeof renderFailingMore>>) {
    button.focus();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(moreCalls()).toHaveLength(1));
  }

  it('키보드로 누르면 받는 동안 버튼이 초점을 지키고, 또 눌러도 요청은 1건이다', async () => {
    const screenState = await renderFailingMore(500);
    const { view, button, moreCalls, release } = screenState;
    await pressMore(screenState);

    try {
      await waitFor(() => expect(button).toHaveAccessibleName('불러오는 중…'));
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toHaveAttribute('disabled');
      expect(button).toHaveFocus();
      await view.user.keyboard('{Enter}');
      await expectNoRequest(moreCalls, 200, { from: 1 });
    } finally {
      release();
    }
  });

  it('500 이면 초점이 「다시 시도」로 간다', async () => {
    const screenState = await renderFailingMore(500);
    await pressMore(screenState);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    try {
      screenState.release();

      await waitFor(() => expect(retryButton()).toHaveFocus());
      // 기다리는 사이 스크롤한 자리를 지킨다
      expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
    expect(screen.getByText(MORE_FAILED)).toBeInTheDocument();
  });

  it('403 이면 「다시 시도」 없이 권한 안내를 보이고 초점은 안내 상자가 받으며 받은 행은 남는다', async () => {
    const screenState = await renderFailingMore(403);
    await pressMore(screenState);
    screenState.release();

    expect(await screen.findByText(MORE_FORBIDDEN)).toBeInTheDocument();
    expect(retryButton()).toBeNull();
    expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
    expect(screen.getByText('요인0')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-load-failure]')).toHaveFocus());
  });

  it('받는 동안 다른 곳으로 초점을 옮겼으면 실패해도 그대로다', async () => {
    const screenState = await renderFailingMore(500);
    await pressMore(screenState);
    const tab = screen.getByRole('tab', { name: '전체' });
    act(() => tab.focus());
    screenState.release();

    expect(await screen.findByText(MORE_FAILED)).toBeInTheDocument();
    expect(tab).toHaveFocus();
  });

  it('버튼에 초점 없이 눌러 실패하면 초점을 옮기지 않는다', async () => {
    const { button, release } = await renderFailingMore(500);
    fireEvent.click(button);
    release();

    expect(await screen.findByText(MORE_FAILED)).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it('「다시 시도」도 500 이면 안내 문구를 새 노드로 다시 낭독한다', async () => {
    const screenState = await renderFailingMore(500);
    await pressMore(screenState);
    screenState.release();
    await waitFor(() => expect(screen.getByText(MORE_FAILED)).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText(MORE_FAILED);

    await screenState.view.user.click(retryButton()!);

    await waitFor(() => expect(screen.getByText(MORE_FAILED)).not.toBe(first));
    expect(screenState.moreCalls()).toHaveLength(2);
  });
});

describe('「더 보기」·「다시 시도」 성공 뒤의 초점 (WD-1878)', () => {
  const moreButton = () => screen.queryByRole('button', { name: '더 보기' });

  /** 다음 페이지가 rows 를 주는 화면 — failFirst 면 첫 요청은 500. 성공 응답은 release 전까지 붙잡는다 */
  async function renderMore(rows: ReviewItemResponse[], { failFirst = false }: { failFirst?: boolean } = {}) {
    const gate = createGate();
    let calls = 0;
    const list = listHandler(async (url) => {
      if (!url.searchParams.has('afterId')) return page0;
      calls += 1;
      if (failFirst && calls === 1) return errorResponse(500, '조회 실패');
      await gate.promise;
      return rows;
    });
    const view = renderInbox([list.handler]);
    await screen.findByRole('button', { name: '더 보기' });
    return { view, release: gate.release };
  }

  /** 실패시킨 뒤 「다시 시도」를 돌려준다 */
  async function failThenRetryButton() {
    fireEvent.click(moreButton()!);
    return screen.findByRole('button', { name: '다시 시도' });
  }

  it('「다시 시도」를 키보드로 눌러 성공하고 다음 쪽이 있으면 초점이 「더 보기」로 간다', async () => {
    const { view, release } = await renderMore(nextRows(50), { failFirst: true });
    (await failThenRetryButton()).focus();
    await view.user.keyboard('{Enter}');
    release();

    await waitFor(() => expect(moreButton()).toHaveFocus());
  });

  it('「다시 시도」를 키보드로 눌러 성공하고 마지막 쪽이면 초점이 첫 새 행으로 간다', async () => {
    const { view, release } = await renderMore(nextRows(1), { failFirst: true });
    (await failThenRetryButton()).focus();
    await view.user.keyboard('{Enter}');
    release();

    await waitFor(() => expect(firstNewRowControl()).toHaveFocus());
    expect(moreButton()).toBeNull();
  });

  it('「더 보기」로 마지막 쪽을 받으면 초점이 첫 새 행으로 간다', async () => {
    const { view, release } = await renderMore(nextRows(1));
    moreButton()!.focus();
    await view.user.keyboard('{Enter}');
    release();

    await waitFor(() => expect(firstNewRowControl()).toHaveFocus());
  });

  it('첫 새 행이 창 렌더링으로 화면에 없으면 초점이 표로 간다', async () => {
    const { view, release } = await renderMore(nextRows(40));
    moreButton()!.focus();
    await view.user.keyboard('{Enter}');
    release();

    await waitFor(() => expect(table()).toHaveFocus());
    expect(screen.queryByText('새요인0')).toBeNull();
  });

  it('받는 동안 다른 곳으로 옮긴 초점은 성공해도 빼앗지 않는다', async () => {
    const { view, release } = await renderMore(nextRows(1), { failFirst: true });
    (await failThenRetryButton()).focus();
    await view.user.keyboard('{Enter}');
    const tab = screen.getByRole('tab', { name: '전체' });
    act(() => tab.focus());
    release();

    expect(await screen.findByText('새요인0')).toBeInTheDocument();
    expect(tab).toHaveFocus();
  });

  it('버튼에 초점 없이 눌러 성공하면 초점을 옮기지 않는다', async () => {
    const { release } = await renderMore(nextRows(1));
    fireEvent.click(moreButton()!);
    release();

    expect(await screen.findByText('새요인0')).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });
});

// 60초 폴링·알림 무효화 같은 일반 재조회는 쿼리의 「다음 쪽 실패」 표시를 지운다 — 화면이 기억해 안내와 초점을 지켜야 한다
describe('배경 재조회와 「더 보기」 실패 안내 (WD-1878)', () => {
  const failureBox = () => document.querySelector<HTMLElement>('[data-load-failure]');

  /** 다음 페이지의 첫 요청은 status 로 실패, 그 뒤는 50건을 주는 화면. holdRefetch 뒤의 첫 페이지 응답은 release 까지 붙잡는다 */
  async function renderFailed(status: number) {
    let gate: ReturnType<typeof createGate> | null = null;
    let moreCalls = 0;
    let firstCalls = 0;
    let firstPage = page0;
    const list = listHandler(async (url) => {
      if (url.searchParams.has('afterId')) {
        moreCalls += 1;
        return moreCalls === 1
          ? errorResponse(status, '조회 실패')
          : Array.from({ length: 50 }, (_, i) => synonym(101 + i, `새요인${i}`));
      }
      firstCalls += 1;
      await gate?.promise;
      return firstPage;
    });
    const view = renderInbox([list.handler]);
    const more = await screen.findByRole('button', { name: '더 보기' });
    more.focus();
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(failureBox()).not.toBeNull());

    /** 배경 재조회를 일으켜 받는 중에 during 을, 끝난 뒤에 돌아온다 */
    async function refetchInBackground(during: () => void) {
      gate = createGate();
      const before = firstCalls;
      let done: Promise<void> = Promise.resolve();
      act(() => { done = view.queryClient.invalidateQueries(); });
      try {
        await waitFor(() => expect(firstCalls).toBeGreaterThan(before));
        during();
      } finally {
        gate.release();
      }
      await act(() => done);
    }
    /** 다른 세션이 처리해 첫 페이지가 줄어 더 받을 쪽이 없어진 것으로 만든다 */
    const shrinkFirstPage = () => { firstPage = page0.slice(0, 10); };
    return { view, refetchInBackground, shrinkFirstPage };
  }

  it.each([500, 403])('%i 안내에 초점이 있는데 배경 재조회로 더 받을 쪽이 없어지면 초점이 표로 간다', async (status) => {
    const { refetchInBackground, shrinkFirstPage } = await renderFailed(status);
    await waitFor(() => expect(failureBox()!.contains(document.activeElement)).toBe(true));
    shrinkFirstPage();

    await refetchInBackground(() => {});

    await waitFor(() => expect(failureBox()).toBeNull());
    expect(screen.getByRole('table')).toHaveFocus();
  });

  it('500 안내와 「다시 시도」의 초점이 배경 재조회에도 그대로다', async () => {
    const { refetchInBackground } = await renderFailed(500);
    await waitFor(() => expect(retryButton()).toHaveFocus());
    const retry = retryButton()!;
    const kept = () => {
      expect(screen.getByText(MORE_FAILED)).toBeInTheDocument();
      expect(retry).toHaveFocus();
    };

    await refetchInBackground(kept);

    kept();
  });

  it('403 안내 상자와 그 초점이 배경 재조회에도 그대로다', async () => {
    const { refetchInBackground } = await renderFailed(403);
    await waitFor(() => expect(failureBox()).toHaveFocus());
    const box = failureBox()!;
    const kept = () => {
      expect(box).toHaveFocus();
      expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull();
    };

    await refetchInBackground(kept);

    kept();
  });

  it('배경 재조회 뒤 「다시 시도」가 성공하면 안내가 사라지고 초점이 「더 보기」로 간다', async () => {
    const { view, refetchInBackground } = await renderFailed(500);
    await waitFor(() => expect(retryButton()).toHaveFocus());
    await refetchInBackground(() => {});

    await view.user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByRole('button', { name: '더 보기' })).toHaveFocus());
    expect(failureBox()).toBeNull();
  });

  it('종류 탭을 바꿨다 돌아오면 안내가 사라진다', async () => {
    const { view, refetchInBackground } = await renderFailed(500);
    await refetchInBackground(() => {});

    await view.user.click(screen.getByRole('tab', { name: '동의어' }));
    await waitFor(() => expect(failureBox()).toBeNull());
    await view.user.click(screen.getByRole('tab', { name: '전체' }));

    expect(await screen.findByRole('button', { name: '더 보기' })).toBeInTheDocument();
    expect(failureBox()).toBeNull();
  });
});

describe('「더 보기」와 배경 재조회·오프라인 (WD-1878 리뷰 후속)', () => {
  const moreButton = () => screen.getByRole('button', { name: '더 보기' });
  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  /** 첫 페이지·다음 페이지 응답을 시험이 바꾸는 화면 */
  async function renderList() {
    const state = { first: page0, next: (): unknown => nextRows(50), hold: null as Promise<void> | null };
    const list = listHandler(async (url) => {
      const afterId = url.searchParams.get('afterId');
      if (afterId === null) {
        await state.hold;
        return state.first;
      }
      return afterId === '50' ? state.next() : [];
    });
    const view = renderInbox([list.handler]);
    await screen.findByRole('button', { name: '더 보기' });
    const moreCalls = () => list.calls.filter((c) => c.url.searchParams.has('afterId'));
    const firstCalls = () => list.calls.length - moreCalls().length;
    return { view, state, moreCalls, firstCalls };
  }

  it.each([
    { name: '한 번도 더 받지 않았으면', loadFirst: false },
    { name: '전에 더 받은 적이 있으면', loadFirst: true },
  ])('$name 누르지 않은 「더 보기」가 재조회로 사라질 때 초점이 표로 간다', async ({ loadFirst }) => {
    const { view, state, moreCalls } = await renderList();
    if (loadFirst) {
      await view.user.click(moreButton());
      await waitFor(() => expect(moreCalls()).toHaveLength(1));
      await waitFor(() => expect(moreButton()).not.toHaveAttribute('aria-disabled'));
    }
    act(() => moreButton().focus());
    // 다른 세션이 처리해 더 받을 쪽이 없어진다
    state.first = page0.slice(0, 10);

    await act(() => view.queryClient.invalidateQueries());

    await waitFor(() => expect(screen.queryByRole('button', { name: '더 보기' })).toBeNull());
    expect(table()).toHaveFocus();
  });

  it.each([
    { name: '더 보기', failFirst: false },
    { name: '다시 시도', failFirst: true },
  ])('재조회하는 동안 「$name」는 잠겨 그 조회를 취소하지 않는다', async ({ name, failFirst }) => {
    const { view, state, moreCalls, firstCalls } = await renderList();
    if (failFirst) {
      state.next = () => errorResponse(500, '조회 실패');
      await view.user.click(moreButton());
      await screen.findByRole('button', { name });
    }
    const button = screen.getByRole('button', { name });
    act(() => button.focus());
    const [moreBefore, firstBefore] = [moreCalls().length, firstCalls()];
    const gate = createGate();
    state.hold = gate.promise;
    state.first = [synonym(1, '바뀐요인'), ...page0.slice(1)];
    let done: Promise<void> = Promise.resolve();
    act(() => { done = view.queryClient.invalidateQueries(); });
    try {
      await waitFor(() => expect(firstCalls()).toBe(firstBefore + 1));
      await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
      expect(button).toHaveFocus();
      await view.user.keyboard('{Enter}');
      await expectNoRequest(moreCalls, 200, { from: moreBefore });
    } finally {
      gate.release();
    }
    await act(() => done);

    expect(await screen.findByText('바뀐요인')).toBeInTheDocument();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(button).toHaveFocus();
  });

  it('오프라인에서 「더 보기」를 누르면 연결 대기를 알리고, 연결되면 이어 받아 초점이 첫 새 행으로 간다', async () => {
    const { view, state, moreCalls } = await renderList();
    state.next = () => nextRows(1);
    act(() => moreButton().focus());
    act(() => onlineManager.setOnline(false));

    await view.user.keyboard('{Enter}');

    expect(await screen.findByText(offlineListMessage('AI 검수'))).toBeInTheDocument();
    expect(moreButton()).toHaveAttribute('aria-disabled', 'true');
    expect(moreButton()).toHaveFocus();
    expect(moreCalls()).toHaveLength(0);

    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(firstNewRowControl()).toHaveFocus());
    expect(screen.queryByText(offlineListMessage('AI 검수'))).toBeNull();
  });
});

describe('탭 필터 URL 반영 (#495)', () => {
  it('탭 클릭 시 API 가 itemType 으로 재호출되고 URL 에 type 쿼리 파라미터가 반영된다', async () => {
    const list = listHandler((url) =>
      url.searchParams.get('itemType') === 'property_normalization' ? [createPropertyReviewItem()] : [createSynonymReviewItem(), createPropertyReviewItem()]);
    const view = renderInbox([list.handler]);

    expect(await screen.findByRole('tab', { name: '전체' })).toHaveAttribute('aria-selected', 'true');
    expect(view.location()).toBe(PATH);

    await view.user.click(screen.getByRole('tab', { name: '속성' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(view.location()).toBe(`${PATH}?type=property_normalization`));
    // 재조회 요청이 실제로 관찰될 때까지 기다린다
    await waitFor(() => expect(list.calls.map((c) => c.url.searchParams.get('itemType'))).toContain('property_normalization'));
  });

  it('알 수 없는 type 쿼리 파라미터로 직접 진입하면 전체 탭으로 폴백한다', async () => {
    const list = simpleList({ items: [createSynonymReviewItem(), createPropertyReviewItem()] });
    renderInbox([list.handler], { path: `${PATH}?type=not_a_real_type` });
    expect(await screen.findByRole('tab', { name: '전체' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('승인·거부·정정값 payload', () => {
  it('동의어 승인 시 approve API 를 호출하고 목록에서 사라진다(destructive 확정 버튼)', async () => {
    const holder = { items: [createSynonymReviewItem()] };
    const list = simpleList(holder);
    const approve = captureRequests('post', `${LIST}/1/approve`, () => {
      holder.items = [];
      return createSynonymReviewItem({ status: 'approved' });
    });
    const view = renderInbox([list.handler, approve.handler]);

    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    await view.user.click(verbButton('승인'));
    // WD-13: 동의어 병합은 되돌릴 수 없는 제거 — destructive(className 흉내가 아니라 variant)
    expect(confirmAction()).toHaveAttribute('data-variant', 'destructive');
    await view.user.click(confirmAction());

    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(approve.calls).toHaveLength(1);
  });

  it('속성 정정값 입력 후 정정 적용 시 correctedValue 를 전송한다(확정 버튼은 default)', async () => {
    const approve = captureRequests('post', `${LIST}/2/approve`, () => createPropertyReviewItem({ status: 'approved' }));
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler, approve.handler]);

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    await view.user.click(verbButton('정정 적용'));
    // WD-13: 정정 적용은 삭제/제거가 아니다 — default 유지
    expect(confirmAction()).toHaveAttribute('data-variant', 'default');
    await view.user.click(confirmAction());

    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect((approve.calls[0].body as { correctedValue?: string }).correctedValue).toBe('30000000');
  });

  it('엔티티 적재 승인 시 correctedValue 없이 approve API 를 호출하고 사라진다', async () => {
    const holder = { items: [createEntityReviewItem()] };
    const approve = captureRequests('post', `${LIST}/3/approve`, () => {
      holder.items = [];
      return createEntityReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    // 엔티티 승인은 correctedValue 를 보내지 않는다(undefined)
    expect(approve.calls).toHaveLength(1);
    expect((approve.calls[0].body as { correctedValue?: string } | undefined)?.correctedValue).toBeUndefined();
  });

  // (WD-1668) 승인 응답에 mergedIntoName 이 있으면 「기존 노드에 합쳤다」 안내를, 없으면 기존 문구를 띄운다.
  it('엔티티 승인 응답에 mergedIntoName 이 있으면 기존 노드에 합쳤다고 알린다 (WD-1668)', async () => {
    const holder = { items: [createEntityReviewItem()] };
    const approve = captureRequests('post', `${LIST}/3/approve`, () => {
      holder.items = [];
      return { ...createEntityReviewItem({ status: 'approved' }), mergedIntoName: '동시적재A' };
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());

    await findToast("기존 노드 '동시적재A'에 합쳤습니다.");
    expect(screen.queryByText('검수를 승인했습니다.')).toBeNull();
  });

  it('엔티티 승인 응답에 mergedIntoName 이 없으면 기존 승인 문구를 띄운다 (WD-1668)', async () => {
    const holder = { items: [createEntityReviewItem()] };
    const approve = captureRequests('post', `${LIST}/3/approve`, () => {
      holder.items = [];
      return createEntityReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());

    await findToast('검수를 승인했습니다.');
    expect(screen.queryByText(/에 합쳤습니다/)).toBeNull();
  });

  it('관계 적재 승인 시 correctedValue 없이 approve API 를 호출하고 사라진다', async () => {
    const holder = { items: [createRelationReviewItem()] };
    const approve = captureRequests('post', `${LIST}/4/approve`, () => {
      holder.items = [];
      return createRelationReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    expect(await screen.findByText('CAUSED_BY')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(approve.calls).toHaveLength(1);
    expect((approve.calls[0].body as { correctedValue?: string } | undefined)?.correctedValue).toBeUndefined();
  });

  it('끝점 없는 관계 적재가 409 로 거절되면 사유 토스트를 띄우고 항목이 목록에 남는다 (#310)', async () => {
    const reason = '주어/목적어 엔티티가 그래프에 없어 관계를 적재할 수 없습니다(subject=12:노후 배선, object=34:창고 화재).';
    const approve = captureRequests('post', `${LIST}/4/approve`, () => errorResponse(409, reason));
    const view = renderInbox([simpleList({ items: [createRelationReviewItem()] }).handler, approve.handler]);

    expect(await screen.findByText('CAUSED_BY')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());

    // 서버가 알려준 구체적 사유가 그대로 보여야 한다(일반 폴백 문구로 퇴화하면 원인을 알 수 없다)
    await findToast(reason);
    expect(screen.queryByText('검수를 승인했습니다.')).toBeNull();
    // 항목은 여전히 검수 대기 상태로 남아 있어야 한다
    expect(screen.getByText('CAUSED_BY')).toBeInTheDocument();
    expect(screen.queryByText('검수 대기 중인 항목이 없습니다.')).toBeNull();
  });

  it('이미 처리된 항목 거부 시 내부 id 없는 문구를 띄우고 목록을 새로고침해 행을 제거한다 (#398)', async () => {
    const holder = { items: [createSynonymReviewItem({ id: 51 })] };
    const reject = captureRequests('post', `${LIST}/51/reject`, () => {
      // 실패 응답 이후 재조회(invalidate)에서는 다른 세션이 이미 처리했다는 사실이 반영되어 목록이 빈다
      holder.items = [];
      return errorResponse(409, '이미 처리된 항목입니다(status=rejected): 51');
    });
    const view = renderInbox([simpleList(holder).handler, reject.handler]);

    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    await view.user.click(verbButton('거부'));
    await view.user.click(confirmAction());

    // 내부 row id(51)가 그대로 노출되는 백엔드 원문 메시지가 아니라 검수자 친화적 문구여야 한다
    await findToast('이미 다른 사용자가 처리한 항목입니다. 목록을 새로고침했습니다.');
    expect(screen.queryByText(/이미 처리된 항목입니다/)).toBeNull();
    expect(screen.queryByText(/: 51/)).toBeNull();
    // stale 행이 목록에서 사라져야 한다 — 남아있으면 재클릭해도 같은 409만 반복되는 죽은 UI가 된다
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('전기적 요인')).toBeNull();
  });
});

describe('정정값 형식 검증 (#311)', () => {
  it('date 속성에 형식을 벗어난 정정값을 넣으면 사유가 표시되고 정정 적용이 막혀 승인 요청이 나가지 않는다', async () => {
    const approve = captureRequests('post', `${LIST}/5/approve`);
    const view = renderInbox([simpleList({ items: [createDatePropertyReviewItem()] }).handler, approve.handler]);

    await fill(view.user, await screen.findByPlaceholderText('YYYY-MM-DD'), '작년겨울');

    expect(await screen.findByText('YYYY-MM-DD 형식의 날짜를 입력하세요(예: 2026-01-05).')).toBeInTheDocument();
    expect(verbButton('정정 적용')).toBeDisabled();
    await expectNoRequest(approve.calls);
  });

  it('date 속성에 달력상 없는 날짜를 넣어도 막고, 유효한 날짜로 고치면 정정값이 전송된다', async () => {
    const approve = captureRequests('post', `${LIST}/5/approve`, () => createDatePropertyReviewItem({ status: 'approved' }));
    const view = renderInbox([simpleList({ items: [createDatePropertyReviewItem()] }).handler, approve.handler]);

    const input = await screen.findByPlaceholderText('YYYY-MM-DD');
    await fill(view.user, input, '2026-02-31');
    expect(await screen.findByText('존재하지 않는 날짜입니다.')).toBeInTheDocument();
    expect(verbButton('정정 적용')).toBeDisabled();

    await fill(view.user, input, '2026-01-05');
    await waitFor(() => expect(screen.queryByText('존재하지 않는 날짜입니다.')).toBeNull());
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());

    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect((approve.calls[0].body as { correctedValue?: string }).correctedValue).toBe('2026-01-05');
  });

  it('number 속성에 숫자가 아닌 정정값을 넣으면 서버 왕복 없이 사유가 표시된다', async () => {
    const approve = captureRequests('post', `${LIST}/2/approve`);
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler, approve.handler]);

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '삼천만원 정도');

    expect(await screen.findByText('쉼표·단위 없이 숫자만 입력할 수 있습니다.')).toBeInTheDocument();
    expect(verbButton('정정 적용')).toBeDisabled();
    await expectNoRequest(approve.calls);
  });

  it('서버가 정정값 형식을 409 로 거절하면 사유 토스트를 띄우고 항목이 목록에 남는다', async () => {
    const reason = '날짜 속성의 정정값은 YYYY-MM-DD 형식이어야 합니다(예: 2026-01-05). 입력값: "작년겨울"';
    const approve = captureRequests('post', `${LIST}/5/approve`, () => errorResponse(409, reason));
    const view = renderInbox([simpleList({ items: [createDatePropertyReviewItem()] }).handler, approve.handler]);

    await fill(view.user, await screen.findByPlaceholderText('YYYY-MM-DD'), '2026-01-05');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());

    await findToast(reason);
    expect(screen.queryByText('검수를 승인했습니다.')).toBeNull();
    expect(screen.getByText('“작년 겨울쯤”')).toBeInTheDocument();
  });

  it('정정값 형식 위반 상태에서는 트리거가 다이얼로그를 열지 못한다', async () => {
    const view = renderInbox([simpleList({ items: [createDatePropertyReviewItem()] }).handler]);

    await fill(view.user, await screen.findByPlaceholderText('YYYY-MM-DD'), '작년겨울');
    expect(await screen.findByText('YYYY-MM-DD 형식의 날짜를 입력하세요(예: 2026-01-05).')).toBeInTheDocument();
    await view.user.click(verbButton('정정 적용'));
    expect(screen.queryByTestId('review-decide-confirm')).toBeNull();
  });
});

describe('속성 단위 표시 (WD-1900)', () => {
  /** 숫자 속성 검수 항목에 단위를 얹는다 — 기본 팩토리(unit 없음)는 옛 항목이다 */
  const withUnit = (dataType: 'number' | 'date') => createPropertyReviewItem({
    payload: { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: '피해액', dataType, rawText: '수천만원대', unit: '만원', sourceChunkIds: [7] },
  });
  const BASE_NAME = 'Incident.피해액 (창고 화재) — 원문 “수천만원대” · 데이터셋: 소방서 현황 2025 — 정정값: ';

  /** 정정값 3000 을 넣고 확인 창까지 연 뒤 확정해, 표·확인 창 글과 요청 본문을 돌려준다. 글은 행이 아직 있는 확정 전에 읽는다 */
  async function correct(item: ReviewItemResponse, inputName: string) {
    const approve = captureRequests('post', `${LIST}/2/approve`, () => ({ ...item, status: 'approved' }));
    const view = renderInbox([simpleList({ items: [item] }).handler, approve.handler]);
    await fill(view.user, await screen.findByRole('textbox', { name: inputName }), '3000');
    await view.user.click(verbButton('정정 적용'));
    const dialogText = screen.getByTestId('review-decide-confirm').textContent;
    const tableText = screen.getByTestId('review-inbox-table').textContent;
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    return { tableText, dialogText, body: approve.calls[0].body as { correctedValue?: string } };
  }

  it('단위가 있으면 화면·입력칸 이름·확인 창에 보이고, 정정값은 넣은 숫자 그대로 보낸다', async () => {
    const { tableText, dialogText, body } = await correct(withUnit('number'), `${BASE_NAME}정정 숫자(쉼표·단위 없이), 단위 만원`);
    expect(tableText).toContain('단위: 만원');
    expect(dialogText).toContain('이 속성의 단위는 만원입니다.');
    expect(body.correctedValue).toBe('3000');
  });

  it('단위가 없는 옛 항목은 단위 글 없이 정정할 수 있다', async () => {
    const { tableText, dialogText, body } = await correct(createPropertyReviewItem(), `${BASE_NAME}정정 숫자(쉼표·단위 없이)`);
    expect(tableText).toContain('수천만원대');
    expect(tableText).not.toMatch(/단위:|undefined/);
    expect(dialogText).not.toContain('단위는');
    expect(body.correctedValue).toBe('3000');
  });

  it('날짜 속성은 unit 이 와도 단위를 보이지 않는다', async () => {
    renderInbox([simpleList({ items: [withUnit('date')] }).handler]);
    expect(await screen.findByRole('textbox', { name: `${BASE_NAME}YYYY-MM-DD` })).toBeInTheDocument();
    expect(screen.queryByText(/단위:/)).toBeNull();
  });
});

describe('등록 뒤 바뀐 속성 정의 (WD-1920)', () => {
  it('이름·단위가 바뀌었으면 화면·확인 창·입력칸 이름이 지금 이름과 단위를 보인다', async () => {
    const item = createPropertyReviewItem({
      payload: { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '수천만원대', unit: '만원', sourceChunkIds: [7] },
      currentProperty: { name: '손해액', dataType: 'number', unit: '원' },
    });
    const view = renderInbox([simpleList({ items: [item] }).handler]);
    await fill(view.user, await screen.findByRole('textbox', { name: /^Incident\.손해액 .*단위 원$/ }), '30000000');
    expect(table()).toHaveTextContent('Incident.손해액');
    expect(table()).toHaveTextContent('단위: 원');
    expect(table()).not.toHaveTextContent('피해액');
    await view.user.click(verbButton('정정 적용'));
    const dialog = screen.getByTestId('review-decide-confirm');
    expect(dialog).toHaveTextContent('Incident.손해액 속성을');
    expect(dialog).toHaveTextContent('이 속성의 단위는 원입니다.');
    expect(dialog).not.toHaveTextContent('피해액');
  });

  it('타입이 날짜로 바뀌었으면 날짜로 검사하고 등록 때 단위를 보이지 않는다', async () => {
    const item = createPropertyReviewItem({
      payload: { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '작년 겨울', unit: '만원', sourceChunkIds: [7] },
      currentProperty: { name: '발생일', dataType: 'date' },
    });
    const view = renderInbox([simpleList({ items: [item] }).handler]);
    const input = await screen.findByPlaceholderText('YYYY-MM-DD');
    await fill(view.user, input, '3000');
    expect(verbButton('정정 적용')).toBeDisabled();
    await fill(view.user, input, '2026-01-05');
    expect(verbButton('정정 적용')).toBeEnabled();
    expect(screen.queryByText(/단위:/)).toBeNull();
  });
});

describe('확인하는 사이 바뀐 속성 정의 (WD-1927)', () => {
  const PAYLOAD = { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number' as const, rawText: '수천만원대', unit: '만원', sourceChunkIds: [7] };

  /** 정정값 3000 을 넣고 확인 창을 거쳐 확정한다 */
  async function confirmCorrection(user: ReturnType<typeof renderInbox>['user']) {
    await fill(user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '3000');
    await user.click(verbButton('정정 적용'));
    await user.click(confirmAction());
  }

  /** 항목 하나를 정정 적용하고 승인 요청 본문을 돌려준다 */
  async function approvedBody(item: ReviewItemResponse) {
    const approve = captureRequests('post', `${LIST}/2/approve`, () => ({ ...item, status: 'approved' }));
    const view = renderInbox([simpleList({ items: [item] }).handler, approve.handler]);
    await confirmCorrection(view.user);
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    return approve.calls[0].body;
  }

  it('정정 적용은 확인 창에 보인 정의를 함께 보낸다', async () => {
    const body = await approvedBody(createPropertyReviewItem({
      payload: PAYLOAD,
      currentProperty: { name: '손해액', dataType: 'number', unit: '원' },
    }));
    expect(body).toEqual({ correctedValue: '3000', shownProperty: { name: '손해액', dataType: 'number', unit: '원' } });
  });

  it('지금 정의가 없는 옛 항목은 등록 때 정의를 보낸다', async () => {
    const body = await approvedBody(createPropertyReviewItem({ payload: PAYLOAD }));
    expect(body).toEqual({ correctedValue: '3000', shownProperty: { name: '피해액', dataType: 'number', unit: '만원' } });
  });

  it('대문자 타입의 옛 숫자 항목도 단위를 보이고 그 정의를 보낸다', async () => {
    const approve = captureRequests('post', `${LIST}/2/approve`, () => createPropertyReviewItem({ status: 'approved' }));
    const item = createPropertyReviewItem({ payload: { ...PAYLOAD, dataType: 'NUMBER' as 'number' } });
    const view = renderInbox([simpleList({ items: [item] }).handler, approve.handler]);
    await waitFor(() => expect(table()).toHaveTextContent('단위: 만원'));
    await confirmCorrection(view.user);
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect(approve.calls[0].body).toEqual({ correctedValue: '3000', shownProperty: { name: '피해액', dataType: 'number', unit: '만원' } });
  });

  it('정의가 바뀌었다는 409 면 문구를 알리고 새 정의와 입력값을 보인다', async () => {
    const message = '확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「손해액」(숫자, 단위 원)입니다. 정정값을 다시 확인해 주세요.';
    const holder = { items: [createPropertyReviewItem({ payload: PAYLOAD, currentProperty: { name: '손해액', dataType: 'number', unit: '만원' } })] };
    let count = 0;
    const approve = captureRequests('post', `${LIST}/2/approve`, () => {
      count += 1;
      if (count > 1) return createPropertyReviewItem({ status: 'approved' });
      holder.items = [createPropertyReviewItem({ payload: PAYLOAD, currentProperty: { name: '손해액', dataType: 'number', unit: '원' } })];
      // 실제 서버 응답처럼 기계용 코드를 함께 싣는다 — 화면은 코드가 있어도 서버 문구를 그대로 보인다(WD-1935).
      return HttpResponse.json({ status: 409, message, code: 'REVIEW_PROPERTY_CHANGED' }, { status: 409 });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    await confirmCorrection(view.user);
    await findToast(message);
    await waitFor(() => expect(table()).toHaveTextContent('단위: 원'));
    expect(screen.getByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toHaveValue('3000');

    // 새 정의를 본 뒤 다시 확정하면 그 정의가 실린다
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(2));
    expect(approve.calls[1].body).toEqual({ correctedValue: '3000', shownProperty: { name: '손해액', dataType: 'number', unit: '원' } });
  });

  it('확인 창을 연 사이 목록의 정의가 바뀌어도 창에 보인 정의를 보낸다', async () => {
    const holder = { items: [createPropertyReviewItem({ payload: PAYLOAD, currentProperty: { name: '손해액', dataType: 'number', unit: '만원' } })] };
    const approve = captureRequests('post', `${LIST}/2/approve`, () => createPropertyReviewItem({ status: 'approved' }));
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '3000');
    await view.user.click(verbButton('정정 적용'));
    holder.items = [createPropertyReviewItem({ payload: PAYLOAD, currentProperty: { name: '손해액', dataType: 'number', unit: '원' } })];
    await act(() => view.queryClient.invalidateQueries());
    await waitFor(() => expect(table()).toHaveTextContent('단위: 원'));

    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect(approve.calls[0].body).toEqual({ correctedValue: '3000', shownProperty: { name: '손해액', dataType: 'number', unit: '만원' } });
  });

  describe('입력한 뒤 재조회로 바뀐 정의 (리뷰 후속)', () => {
    const NOTICE = /정정값을 입력한 뒤 속성 정의가 바뀌었습니다/;
    const withDefinition = (currentProperty: ReviewItemResponse['currentProperty']) =>
      createPropertyReviewItem({ payload: PAYLOAD, currentProperty });
    const WON10K = { name: '피해액', dataType: 'number' as const, unit: '만원' };
    const correctionInput = () => screen.getByRole('textbox', { name: /정정값:/ });

    /** 만원을 보고 value 를 입력한 뒤, 목록 재조회로 정의가 next 로 바뀐 화면을 만든다 */
    async function typeThenChange(next: ReviewItemResponse['currentProperty'], value = '3000') {
      const holder = { items: [withDefinition(WON10K)] };
      const approve = captureRequests('post', `${LIST}/2/approve`, () => createPropertyReviewItem({ status: 'approved' }));
      const view = renderInbox([simpleList(holder).handler, approve.handler]);
      await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), value);
      const change = async (def: ReviewItemResponse['currentProperty']) => {
        holder.items = [withDefinition(def)];
        await act(() => view.queryClient.invalidateQueries());
      };
      await change(next);
      return { ...view, approve, change };
    }

    it.each([
      ['단위가 바뀌면', { ...WON10K, unit: '원' }, '단위 만원 → 원'],
      ['단위가 없어지면', { name: '피해액', dataType: 'number' as const }, '단위 만원 → 없음'],
      ['타입이 바뀌면', { ...WON10K, dataType: 'text' as const }, '타입 숫자 → 텍스트, 단위 만원 → 없음'],
      ['이름이 바뀌면', { ...WON10K, name: '손해액' }, '이름 피해액 → 손해액'],
    ])('%s 행과 확인 창이 무엇이 바뀌었는지 알리고, 다시 확인하면 새 정의로 저장한다', async (_when, next, changes) => {
      const { user, approve } = await typeThenChange(next);
      const text = `정정값을 입력한 뒤 속성 정의가 바뀌었습니다: ${changes}. 값이 맞는지 다시 확인해 주세요.`;

      expect(await screen.findByText(text)).toHaveAttribute('role', 'status');
      expect(correctionInput()).toHaveValue('3000');
      expect(correctionInput()).toHaveAccessibleDescription(text);

      await user.click(verbButton('정정 적용'));
      const dialog = await screen.findByRole('alertdialog', { name: '바뀐 속성 정의로 정정값을 반영합니다' });
      expect(dialog).toHaveTextContent(text);
      expect(approve.calls).toHaveLength(0);

      await user.click(confirmAction());
      await waitFor(() => expect(approve.calls).toHaveLength(1));
      expect(approve.calls[0].body).toEqual({ correctedValue: '3000', shownProperty: next });
    });

    it('타입이 날짜로 바뀌어 값이 형식에 맞지 않으면 오류와 알림을 함께 입력칸에 잇는다', async () => {
      await typeThenChange({ name: '피해액', dataType: 'date' });
      await screen.findByText(NOTICE);
      expect(correctionInput()).toHaveAccessibleDescription(/YYYY-MM-DD.*타입 숫자 → 날짜/);
      expect(verbButton('정정 적용')).toBeDisabled();
    });

    it('바뀐 뒤 값을 고쳐도 알림이 남고, 칸을 비우고 다시 입력하면 사라진다', async () => {
      const { user } = await typeThenChange({ ...WON10K, unit: '원' });
      await screen.findByText(NOTICE);
      await user.type(correctionInput(), '0');
      expect(correctionInput()).toHaveValue('30000');
      expect(screen.getByText(NOTICE)).toBeInTheDocument();

      await user.clear(correctionInput());
      expect(screen.queryByText(NOTICE)).toBeNull();
      await user.type(correctionInput(), '30000000');
      expect(screen.queryByText(NOTICE)).toBeNull();
      await user.click(verbButton('정정 적용'));
      expect(await screen.findByRole('alertdialog', { name: '속성 정정값을 반영합니다' })).toBeInTheDocument();
    });

    it('정의가 입력할 때로 돌아오면 알림이 사라진다', async () => {
      const { change } = await typeThenChange({ ...WON10K, unit: '원' });
      await screen.findByText(NOTICE);
      await change(WON10K);
      await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
    });

    it('바뀐 정의를 보고 값을 고친 뒤 정의가 되돌아오면 다시 알린다', async () => {
      const { user, change } = await typeThenChange({ ...WON10K, unit: '원' });
      await screen.findByText(/단위 만원 → 원/);
      await user.type(correctionInput(), '0000');
      await change(WON10K);
      expect(await screen.findByText(/단위 원 → 만원/)).toBeInTheDocument();
      await user.click(verbButton('정정 적용'));
      expect(await screen.findByRole('alertdialog')).toHaveTextContent(/단위 원 → 만원/);
    });

    it('속성이 삭제돼 처리 불가가 된 행은 정의 변경을 알리지 않는다', async () => {
      const holder = { items: [withDefinition({ ...WON10K, name: '손해액' })] };
      const view = renderInbox([simpleList(holder).handler]);
      await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '3000');
      holder.items = [{ ...withDefinition(undefined), blockedReason: '속성이 삭제되었습니다.' }];
      await act(() => view.queryClient.invalidateQueries());
      expect(await screen.findByText('속성이 삭제되었습니다.')).toBeInTheDocument();
      expect(screen.queryByText(NOTICE)).toBeNull();
    });

    it('재조회해도 정의가 그대로면 알리지 않는다', async () => {
      const { user } = await typeThenChange({ ...WON10K });
      expect(screen.queryByText(NOTICE)).toBeNull();
      await user.click(verbButton('정정 적용'));
      const dialog = await screen.findByRole('alertdialog', { name: '속성 정정값을 반영합니다' });
      expect(dialog).not.toHaveTextContent(NOTICE);
    });
  });

  it('속성이 아닌 항목은 정의를 보내지 않는다', async () => {
    const approve = captureRequests('post', `${LIST}/3/approve`, () => createEntityReviewItem({ status: 'approved' }));
    const view = renderInbox([simpleList({ items: [createEntityReviewItem()] }).handler, approve.handler]);

    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    await view.user.click(verbButton('적재'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    expect(approve.calls[0].body ?? {}).not.toHaveProperty('shownProperty');
  });
});

describe('원문 근거 패널', () => {
  /** 근거를 여는 속성 항목(id 2) — 근거 URL 도 그 id 에서 만든다 */
  const ITEM = createPropertyReviewItem();
  const FAIL_TEXT = '원문 근거를 불러오지 못했습니다.';
  const EMPTY_TEXT = '이 항목에는 연결된 원문 근거가 없습니다.';

  async function openEvidence(handlers: RequestHandler[]) {
    const view = renderInbox([simpleList({ items: [ITEM] }).handler, ...(handlers ?? [])]);
    await view.user.click(await screen.findByRole('button', { name: /원문 근거 보기/ }));
    return view;
  }

  it('원문 근거 보기 클릭 시 evidence 를 조회해 청크를 보여준다', async () => {
    const ev = evidenceHandler(2, () => [{ chunkId: 7, content: '약 수천만원대의 재산피해가 발생했다.' }]);
    await openEvidence([ev.handler]);
    expect(await screen.findByText('약 수천만원대의 재산피해가 발생했다.')).toBeInTheDocument();
  });

  it('동의어 항목에서 근거를 열면 청크 스니펫과 청크 번호가 표시된다', async () => {
    const chunk = createEvidenceChunk({ chunkId: 501 });
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem({ id: 777 })] }).handler, evidenceHandler(777, () => [chunk]).handler]);
    await view.user.click(await screen.findByRole('button', { name: /원문 근거 보기/ }));
    expect(await screen.findByText(chunk.content)).toBeInTheDocument();
    expect(screen.getByText(`청크 #${chunk.chunkId}`)).toBeInTheDocument();
  });

  it('엔티티 항목에서 근거를 열면 청크 스니펫이 표시된다', async () => {
    const view = renderInbox([
      simpleList({ items: [createEntityReviewItem()] }).handler,
      evidenceHandler(3, () => [{ chunkId: 9, content: '노후된 배선으로 추정된다.' }]).handler,
    ]);
    await view.user.click(await screen.findByRole('button', { name: /원문 근거 보기/ }));
    expect(await screen.findByText('노후된 배선으로 추정된다.')).toBeInTheDocument();
  });

  it('관계 항목에서 근거를 열면 청크 스니펫이 표시된다', async () => {
    const view = renderInbox([
      simpleList({ items: [createRelationReviewItem()] }).handler,
      evidenceHandler(4, () => [{ chunkId: 9, content: '노후 배선이 화재 원인으로 추정된다.' }]).handler,
    ]);
    await view.user.click(await screen.findByRole('button', { name: /원문 근거 보기/ }));
    expect(await screen.findByText('노후 배선이 화재 원인으로 추정된다.')).toBeInTheDocument();
  });

  it('근거 조회가 500 이면 「없습니다」 대신 불러오기 실패 안내와 다시 시도 버튼을 보인다 (WD-872)', async () => {
    await openEvidence([evidenceHandler(2, () => errorResponse(500, 'boom')).handler]);
    expect(await screen.findByText(FAIL_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
    expect(screen.getByRole('button', { name: '원문 근거 다시 시도' })).toBeInTheDocument();
  });

  it('다시 시도하면 근거를 다시 조회해 청크를 보여준다 (WD-872)', async () => {
    const chunk = createEvidenceChunk();
    let calls = 0;
    const view = await openEvidence([evidenceHandler(2, () => (++calls === 1 ? errorResponse(500, 'boom') : [chunk])).handler]);

    expect(await screen.findByText(FAIL_TEXT)).toBeInTheDocument();
    await view.user.click(screen.getByRole('button', { name: '원문 근거 다시 시도' }));

    expect(await screen.findByText(chunk.content)).toBeInTheDocument();
    expect(screen.queryByText(FAIL_TEXT)).toBeNull();
    expect(calls).toBe(2);
  });

  it('근거 조회가 403 이면 권한 안내를 보이고 다시 시도 버튼은 없다 (WD-872)', async () => {
    await openEvidence([evidenceHandler(2, () => errorResponse(403, 'Missing required permission: dataset:read')).handler]);
    expect(await screen.findByText('원문 근거를 볼 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '원문 근거 다시 시도' })).toBeNull();
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
  });

  it('근거가 빈 배열이면 기존 「없습니다」 안내를 유지한다 (WD-872)', async () => {
    await openEvidence([evidenceHandler(2, () => []).handler]);
    expect(await screen.findByText(EMPTY_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(FAIL_TEXT)).toBeNull();
  });

  it('근거 요청이 네트워크 오류로 끊겨도 불러오기 실패 안내를 보인다 (WD-872)', async () => {
    await openEvidence([http.get(`${API}${LIST}/2/evidence`, () => HttpResponse.error())]);
    expect(await screen.findByText(FAIL_TEXT)).toBeInTheDocument();
  });

  it('승인 뒤 근거 재조회가 실패해도 이미 보이던 원문 근거는 그대로 둔다 (WD-872)', async () => {
    const itemB = createSynonymReviewItem();
    const chunk = createEvidenceChunk();
    let failEvidence = false;
    let evidenceCallsAfterFail = 0;
    const ev = evidenceHandler(2, () => {
      if (!failEvidence) return [chunk];
      evidenceCallsAfterFail += 1;
      return errorResponse(500, 'boom');
    });
    const approve = captureRequests('post', `${LIST}/${itemB.id}/approve`, () => createSynonymReviewItem({ status: 'approved' }));
    const view = renderInbox([simpleList({ items: [ITEM, itemB] }).handler, ev.handler, approve.handler]);

    const propertyRow = (await screen.findByText('“수천만원대”')).closest('tr')!;
    await view.user.click(within(propertyRow).getByRole('button', { name: /원문 근거 보기/ }));
    expect(await screen.findByText(chunk.content)).toBeInTheDocument();

    failEvidence = true;
    const synonymRow = screen.getByText('전기적 요인').closest('tr')!;
    await view.user.click(within(synonymRow).getByRole('button', { name: /승인$/ }));
    await view.user.click(confirmAction());

    // 재조회가 실제로 실패 응답을 받은 뒤에 단언한다
    await waitFor(() => expect(evidenceCallsAfterFail).toBeGreaterThanOrEqual(1));
    await findToast('검수를 승인했습니다.');
    expect(screen.getByText(chunk.content)).toBeInTheDocument();
    expect(screen.queryByText(FAIL_TEXT)).toBeNull();
  });
});

describe('확정 전 확인 다이얼로그 (#315)', () => {
  it('승인 버튼만 눌러서는 API 가 호출되지 않고 확인 다이얼로그가 뜬다', async () => {
    const approve = captureRequests('post', `${LIST}/1/approve`);
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler, approve.handler]);

    await view.user.click(await screen.findByRole('button', { name: /승인$/ }));
    // 다이얼로그가 열려 있는 동안에도 서버는 호출되지 않아야 한다 — 게이트가 실제로 존재한다는 증거
    expect(await screen.findByTestId('review-decide-confirm')).toBeInTheDocument();
    await expectNoRequest(approve.calls);
  });

  it('확인 다이얼로그에서 취소하면 mutation 이 발생하지 않고 행이 남는다', async () => {
    const reject = captureRequests('post', `${LIST}/1/reject`);
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler, reject.handler]);

    await view.user.click(await screen.findByRole('button', { name: /거부$/ }));
    await view.user.click(screen.getByTestId('review-decide-confirm-cancel'));

    await waitFor(() => expect(screen.queryByTestId('review-decide-confirm')).toBeNull());
    await expectNoRequest(reject.calls);
    expect(screen.getByText('전기적 요인')).toBeInTheDocument();
    await expectNoToast();
  });

  it('거부 확인 시 reject API 를 호출하고 성공 토스트가 뜬다', async () => {
    const reject = captureRequests('post', `${LIST}/1/reject`, () => createSynonymReviewItem({ status: 'rejected' }));
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler, reject.handler]);

    await view.user.click(await screen.findByRole('button', { name: /거부$/ }));
    await view.user.click(confirmAction());

    await findToast('검수를 거부했습니다.');
    expect(reject.calls).toHaveLength(1);
  });

  it('동의어 승인 다이얼로그는 병합 대상과 비가역성을 알리고 destructive 액션을 쓴다', async () => {
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /승인$/ }));

    const dialog = await screen.findByTestId('review-decide-confirm');
    expect(dialog).toHaveAttribute('data-item-type', 'synonym_merge');
    expect(dialog).toHaveTextContent('동의어를 병합합니다');
    expect(dialog).toHaveTextContent('“전기적 요인”과 “분전반의 누전”을 같은 Cause(으)로 병합합니다');
    expect(dialog).toHaveTextContent('되돌릴 수 없습니다');
    // 확인 라벨은 행에서 누른 동사를 그대로 재사용한다
    expect(confirmAction()).toHaveTextContent(/^승인$/);
    expect(confirmAction()).toHaveClass('bg-destructive');
  });

  it.each([
    { payload: { entityType: '지역', nameA: '서울역', nameB: '서울역사' }, text: '“서울역”과 “서울역사”를 같은 지역으로 병합합니다' },
    { payload: { entityType: '고객사', nameA: '서울시', nameB: '서울' }, text: '“서울시”와 “서울”을 같은 고객사로 병합합니다' },
  ])('동의어 승인 문구의 조사가 받침에 따라 바뀐다: $text (WD-1135)', async ({ payload, text }) => {
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem({ payload })] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /승인$/ }));
    expect(await screen.findByTestId('review-decide-confirm')).toHaveTextContent(text);
  });

  it('속성 정정 다이얼로그는 원문과 입력한 정정값을 그대로 에코한다', async () => {
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler]);
    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    await view.user.click(verbButton('정정 적용'));

    const dialog = await screen.findByTestId('review-decide-confirm');
    expect(dialog).toHaveTextContent('속성 정정값을 반영합니다');
    expect(dialog).toHaveTextContent('Incident.피해액');
    expect(dialog).toHaveTextContent('“수천만원대”');
    expect(dialog).toHaveTextContent('“30000000”');
    // WD-1135: 조사는 따옴표 바로 뒤에 붙고 정정값 끝소리(영)에 맞춰 "으로"가 된다
    expect(dialog).toHaveTextContent('원문 “수천만원대”에서 “30000000”으로 정정해');
    expect(confirmAction()).toHaveTextContent('정정 적용');
    // 되돌리기 난이도가 낮은 조치까지 빨강이면 경고가 무의미해진다
    expect(confirmAction()).not.toHaveClass('bg-destructive');
  });

  it('엔티티 적재 다이얼로그는 함께 적재되는 연결 관계 건수를 알린다', async () => {
    const view = renderInbox([simpleList({ items: [createEntityReviewItem()] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /적재$/ }));

    const dialog = await screen.findByTestId('review-decide-confirm');
    expect(dialog).toHaveTextContent('엔티티를 그래프에 적재합니다');
    expect(dialog).toHaveTextContent('“노후 배선 추정”(Cause) 엔티티를 그래프에 적재합니다.');
    expect(dialog).toHaveTextContent('연결된 관계 1건도 함께 적재됩니다');
    expect(confirmAction()).toHaveTextContent('적재');
    expect(confirmAction()).not.toHaveClass('bg-destructive');
  });

  it('관계 적재 다이얼로그는 주어→관계→목적어를 그대로 보여준다', async () => {
    const view = renderInbox([simpleList({ items: [createRelationReviewItem()] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /적재$/ }));

    const dialog = await screen.findByTestId('review-decide-confirm');
    expect(dialog).toHaveTextContent('관계를 그래프에 적재합니다');
    expect(dialog).toHaveTextContent('“노후 배선” → CAUSED_BY → “창고 화재” 관계를 그래프 엣지로 적재합니다.');
    expect(confirmAction()).not.toHaveClass('bg-destructive');
  });

  it('거부 다이얼로그는 item_type별 대상 요약과 함께 destructive 액션을 쓴다', async () => {
    const view = renderInbox([simpleList({ items: [createRelationReviewItem()] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /거부$/ }));

    const dialog = await screen.findByTestId('review-decide-confirm');
    expect(dialog).toHaveAttribute('data-action', 'reject');
    expect(dialog).toHaveTextContent('검수를 거부합니다');
    expect(dialog).toHaveTextContent('검수 목록에서 사라집니다');
    expect(dialog).toHaveTextContent('대상: “노후 배선” → CAUSED_BY → “창고 화재”');
    expect(confirmAction()).toHaveTextContent('거부');
    expect(confirmAction()).toHaveClass('bg-destructive');
  });
});

describe('표 반복 컨트롤의 접근성 배선 (#338·#340·#342)', () => {
  it('근거 토글이 aria-expanded 로 상태를, aria-controls 로 실제 패널을 가리킨다', async () => {
    const ev = evidenceHandler(777, () => [createEvidenceChunk({ chunkId: 501 })]);
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem({ id: 777 })] }).handler, ev.handler]);

    const toggle = await screen.findByRole('button', { name: /원문 근거 보기/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await view.user.click(toggle);
    const expanded = await screen.findByRole('button', { name: /근거 숨기기/ });
    expect(expanded).toHaveAttribute('aria-expanded', 'true');

    // aria-controls 가 가리키는 id 가 실제 DOM 에 존재하고 근거 내용을 담고 있어야 한다(공허한 배선 방지)
    const controlsId = expanded.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    const panel = document.getElementById(controlsId!);
    expect(panel).not.toBeNull();
    await waitFor(() => expect(panel).toHaveTextContent('스프링클러 설비 오작동'));
    // 로딩→결과 전환이 조용히 일어나지 않도록 live region 이 패널 안에 있어야 한다(SC 4.1.3)
    expect(panel!.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
  });

  it('행마다 반복되는 근거 토글·조치 버튼의 접근 가능한 이름이 서로 다른 대상을 식별한다', async () => {
    renderInbox([simpleList({ items: [createSynonymReviewItem(), createRelationReviewItem()] }).handler]);
    await screen.findByText('전기적 요인');

    const namesOf = (i: number) =>
      Array.from(document.querySelectorAll('tbody tr')[i].querySelectorAll('button')).map((e) => e.getAttribute('aria-label') ?? e.textContent ?? '');
    const row0 = namesOf(0);
    const row1 = namesOf(1);
    expect(row0.length).toBeGreaterThan(0);

    // 각 행의 이름에 그 행의 대상이 들어가 있어야 한다
    expect(row0.join('|')).toContain('전기적 요인');
    expect(row1.join('|')).toContain('노후 배선');
    // 두 행의 같은 조치 버튼이 동일한 이름을 갖지 않아야 한다
    for (const n of row0) expect(row1).not.toContain(n);
    // 시각 라벨은 짧게 유지된다 — 표 밀도를 위해 텍스트는 그대로
    const rejectBtn = within(document.querySelectorAll('tbody tr')[0] as HTMLElement).getByRole('button', { name: /거부$/ });
    expect(rejectBtn).toHaveTextContent(/^거부$/);
  });

  it('같은 속성의 정정값 입력칸이 행마다 다른 이름을 갖고 보이는 안내 문구를 담는다 (WD-1637)', async () => {
    renderInbox([simpleList({ items: [
      createPropertyReviewItem({ id: 101, payload: { entityKey: 'Person:홍길동', entityType: 'Person', propertyName: 'age', dataType: 'text', rawText: '스물다섯살', sourceChunkIds: [7] } }),
      createPropertyReviewItem({ id: 102, payload: { entityKey: 'Person:김철수', entityType: 'Person', propertyName: 'age', dataType: 'text', rawText: '서른살', sourceChunkIds: [7] } }),
      createPropertyReviewItem({ id: 103 }),
      // 리뷰 후속: 엔티티만 다르고 종류·속성·원문이 같은 행 — 엔티티 키로 구분돼야 한다
      createPropertyReviewItem({ id: 104, payload: { entityKey: 'Person:이영희', entityType: 'Person', propertyName: 'age', dataType: 'text', rawText: '스물다섯살', sourceChunkIds: [7] } }),
    ] }).handler]);
    expect(await screen.findByRole('textbox', { name: 'Person.age (홍길동) — 원문 “스물다섯살” · 데이터셋: 소방서 현황 2025 — 정정값: 정정 텍스트' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Person.age (김철수) — 원문 “서른살” · 데이터셋: 소방서 현황 2025 — 정정값: 정정 텍스트' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Person.age (이영희) — 원문 “스물다섯살” · 데이터셋: 소방서 현황 2025 — 정정값: 정정 텍스트' })).toBeInTheDocument();
    // 숫자 속성도 보이는 안내 문구가 이름에 그대로 들어간다(id 103 — 팩토리 기본값 Incident.피해액·number·“수천만원대”)
    expect(screen.getByRole('textbox', { name: 'Incident.피해액 (창고 화재) — 원문 “수천만원대” · 데이터셋: 소방서 현황 2025 — 정정값: 정정 숫자(쉼표·단위 없이)' })).toBeInTheDocument();
    // 같은 원문의 두 행은 거부 버튼 이름도 서로 다르다(행 버튼도 같은 대상 규칙)
    expect(screen.getByRole('button', { name: 'Person.age (홍길동) — 원문 “스물다섯살” · 데이터셋: 소방서 현황 2025 — 거부' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Person.age (이영희) — 원문 “스물다섯살” · 데이터셋: 소방서 현황 2025 — 거부' })).toBeInTheDocument();
    // 엔티티 이름은 화면에도 보이고, 내부 타입 id(「3:」)는 드러나지 않는다
    expect(screen.getByText('(이영희)')).toBeInTheDocument();
    expect(screen.getByText('(창고 화재)')).toBeInTheDocument();
    expect(screen.queryByText(/3:창고 화재/)).not.toBeInTheDocument();
  });

  it('정정값 입력칸에 보이는 라벨이 있고 값을 넣어도 남으며, 누르면 그 행의 입력칸에 초점이 간다 (WD-1782)', async () => {
    const view = renderInbox([simpleList({ items: [
      createPropertyReviewItem({ id: 101 }),
      createPropertyReviewItem({ id: 102 }),
    ] }).handler]);
    const labels = await screen.findAllByText('정정값:', { selector: 'label' });
    const inputs = screen.getAllByPlaceholderText('정정 숫자(쉼표·단위 없이)');
    expect(labels).toHaveLength(2);
    expect(inputs[0].id).not.toBe(inputs[1].id);
    await view.user.click(labels[1]);
    expect(inputs[1]).toHaveFocus();
    // 잘못된 값이라 오류가 떠도 라벨은 그대로다
    await fill(view.user, inputs[1], 'abc');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(labels[1]).toBeInTheDocument();
  });

  it('속성 정정값 오류가 aria-describedby 로 입력에 연결되어 사유가 낭독된다', async () => {
    const view = renderInbox([simpleList({ items: [createDatePropertyReviewItem()] }).handler]);
    const input = await screen.findByLabelText('Incident.occurredAt (창고 화재) — 원문 “작년 겨울쯤” · 데이터셋: 소방서 현황 2025 — 정정값: YYYY-MM-DD');

    // 정상 입력 상태에서는 오류 연결이 없어야 한다
    await fill(view.user, input, '2026-01-02');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');

    // 달력상 존재하지 않는 날짜 → aria-invalid + 사유 연결
    await fill(view.user, input, '2026-13-99');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const reason = document.getElementById(describedBy!);
    expect(reason).toHaveTextContent('존재하지 않는 날짜입니다.');
    // 입력 도중 등장하는 오류라 role=alert 로 즉시 고지되어야 한다
    expect(reason).toHaveAttribute('role', 'alert');
  });
});

/**
 * 엔티티 원래 표기·데이터셋 이름 (WD-1643) — 같은 이름의 엔티티·같은 속성이 데이터셋만 다른 행이어도
 * 화면·접근 이름으로 구분되고, 속성 행은 추출된 그대로의 이름(entityName)을 보인다.
 */
describe('엔티티 원래 표기와 데이터셋 이름 (WD-1643)', () => {
  const propPayload = (extra: Record<string, unknown> = {}) => ({
    entityKey: '3:fire station a', entityType: 'Facility', propertyName: 'capacity', dataType: 'text', rawText: '대형', sourceChunkIds: [7], ...extra,
  });

  it('속성 행은 entityName(원래 표기)을 보이고 접근 이름 끝에 데이터셋을 붙인다', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem({ payload: propPayload({ entityName: 'Fire Station A' }) })] }).handler]);
    expect(await screen.findByText('(Fire Station A)')).toBeInTheDocument();
    expect(screen.queryByText('(fire station a)')).toBeNull();
    expect(screen.getByRole('button', { name: 'Facility.capacity (Fire Station A) — 원문 “대형” · 데이터셋: 소방서 현황 2025 — 정정 적용' })).toBeInTheDocument();
  });

  it('entityName 의 앞뒤 공백은 다듬어 괄호·접근 이름에 공백이 끼지 않는다 (WD-1643 리뷰 후속)', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem({ payload: propPayload({ entityName: '\u00a0 Fire Station A\u0085 ' }) })] }).handler]);
    expect(await screen.findByText('(Fire Station A)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Facility.capacity (Fire Station A) — 원문 “대형” · 데이터셋: 소방서 현황 2025 — 정정 적용' })).toBeInTheDocument();
  });

  it('entityName 이 없는 옛 항목은 entityKey 의 정규화 이름으로 대체한다', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem({ payload: propPayload() })] }).handler]);
    expect(await screen.findByText('(fire station a)')).toBeInTheDocument();
  });

  it('네 종류 행 모두 내용 칸에 「데이터셋: 이름」이 보인다', async () => {
    renderInbox([simpleList({ items: [
      createSynonymReviewItem(), createPropertyReviewItem(), createEntityReviewItem(), createRelationReviewItem(),
    ] }).handler]);
    await screen.findByText('전기적 요인');
    expect(screen.getAllByText('데이터셋: 소방서 현황 2025')).toHaveLength(4);
  });

  it('데이터셋만 다른 같은 속성 행 2개는 정정 적용·거부·근거 토글·정정값 입력칸 이름이 모두 다르다', async () => {
    renderInbox([simpleList({ items: [
      createPropertyReviewItem({ id: 201, datasetId: 1, datasetName: '소방서 현황 2025', payload: propPayload({ entityName: 'Fire Station A' }) }),
      createPropertyReviewItem({ id: 202, datasetId: 2, datasetName: '소방서 현황 2024', payload: propPayload({ entityName: 'Fire Station A' }) }),
    ] }).handler]);
    await screen.findAllByText('(Fire Station A)');
    const names = (role: 'button' | 'textbox', re: RegExp) => screen.getAllByRole(role, { name: re }).map((e) => e.getAttribute('aria-label'));
    for (const [role, re] of [['button', /정정 적용$/], ['button', /거부$/], ['button', /원문 근거 보기$/], ['textbox', /정정값/]] as const) {
      const list = names(role, re);
      expect(list).toHaveLength(2);
      expect(new Set(list).size).toBe(2);
    }
  });

  it('동의어 행 2개도 데이터셋만 다르면 거부 버튼 이름이 다르다', async () => {
    renderInbox([simpleList({ items: [
      createSynonymReviewItem({ id: 301, datasetId: 1, datasetName: '소방서 현황 2025' }),
      createSynonymReviewItem({ id: 302, datasetId: 2, datasetName: '소방서 현황 2024' }),
    ] }).handler]);
    await screen.findAllByText('전기적 요인');
    const list = screen.getAllByRole('button', { name: /거부$/ }).map((e) => e.getAttribute('aria-label'));
    expect(new Set(list).size).toBe(2);
  });

  it('datasetId 가 null 이면 데이터셋 줄도 접근 이름 접미사도 없다', async () => {
    renderInbox([simpleList({ items: [createPropertyReviewItem({ datasetId: null, datasetName: null })] }).handler]);
    await screen.findByText('(창고 화재)');
    expect(screen.queryByText(/데이터셋/)).toBeNull();
    for (const b of screen.getAllByRole('button')) expect(b.getAttribute('aria-label') ?? '').not.toContain('데이터셋');
  });

  it('이름이 없는 데이터셋(datasetId 7, datasetName null)은 「데이터셋 #7」로 보인다', async () => {
    renderInbox([simpleList({ items: [createSynonymReviewItem({ datasetId: 7, datasetName: null })] }).handler]);
    expect(await screen.findByText('데이터셋 #7')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /· 데이터셋 #7 — 거부$/ })).toBeInTheDocument();
  });

  it('거부 다이얼로그 대상 요약에 데이터셋 이름이 들어간다', async () => {
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler]);
    await view.user.click(await screen.findByRole('button', { name: /거부$/ }));
    expect(await screen.findByTestId('review-decide-confirm')).toHaveTextContent('데이터셋: 소방서 현황 2025');
  });
});

/**
 * 탭 aria-controls → tabpanel 연결 (WD-514) — e2e/pages/tabs-aria-controls.spec.ts 의 「AI 검수 인박스」 을 옮긴 것이다.
 * 선택된 탭은 존재하는 role=tabpanel 을 가리키고, 그 패널의 aria-labelledby 는 탭의 id 여야 한다.
 */
describe('검수함 — 종류 필터 탭 aria-controls (WD-514)', () => {
  it('종류 필터 탭 전환 전후 모두 선택 탭이 표 패널을 가리킨다', async () => {
    const list = listHandler(() => [createSynonymReviewItem()]);
    const { user } = renderInbox([list.handler]);
    expectSelectedTabControlsPanel(await screen.findByRole('tab', { name: '전체' }));
    expect(within(screen.getByRole('tabpanel')).getByTestId('review-inbox-table')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: '동의어' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '동의어' }));
  });
});

/**
 * 정정값 유지·떠날 때 확인 (WD-1655) — 정정값은 페이지 상태라 탭 왕복에 남고,
 * 저장하지 않은(공백 아닌) 값이 있으면 링크 이동 때 공용 확인 창이 뜬다.
 */
describe('정정값 유지·떠날 때 확인 (WD-1655)', () => {
  const NUM = '정정 숫자(쉼표·단위 없이)';
  const LEAVE_TEXT = '저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?';
  /** 링크 이동 뒤 검수 화면이 사라질 때까지 기다린다 — 그 뒤에야 창 부재 단언이 거짓 통과하지 않는다(WD-1663) */
  const leftInbox = () => waitFor(() => expect(screen.queryByRole('heading', { name: 'AI 검수' })).toBeNull());
  const leaveLink = () => screen.getByRole('link', { name: '데이터셋' });

  it('탭을 오가도 정정값이 남고 확인 창은 뜨지 않는다', async () => {
    const list = listHandler((url) => {
      const type = url.searchParams.get('itemType') ?? url.searchParams.get('type');
      if (type === 'property_normalization') return [createPropertyReviewItem()];
      if (type === 'entity_extraction') return [createEntityReviewItem()];
      return [createPropertyReviewItem(), createEntityReviewItem()];
    });
    const view = renderInbox([list.handler], { path: `${PATH}?type=property_normalization`, withLink: true });

    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(screen.getByRole('tab', { name: '엔티티' }));
    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await view.user.click(screen.getByRole('tab', { name: '속성' }));
    expect(await screen.findByPlaceholderText(NUM)).toHaveValue('30000000');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(view.location()).toContain('type=property_normalization');
  });

  it('값이 있으면 링크 이동 때 확인 창이 뜨고 취소하면 값이 남고 이탈하면 이동한다', async () => {
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');

    await view.user.click(leaveLink());
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(screen.getByText(LEAVE_TEXT)).toBeVisible();
    expect(view.location()).toBe(PATH);

    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByPlaceholderText(NUM)).toHaveValue('30000000');

    await view.user.click(leaveLink());
    await view.user.click(await screen.findByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
  });

  it('공백만 입력한 칸은 확인 창 없이 이동한다', async () => {
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '   ');

    await view.user.click(leaveLink());
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    await leftInbox();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  describe('두 행', () => {
    const ROW2 = () => createPropertyReviewItem({
      id: 3, datasetId: 9, datasetName: '별관 데이터',
      payload: { entityKey: '3:별관 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '수억원대', sourceChunkIds: [8] },
    });
    const box2 = () => screen.getByRole('textbox', { name: /수억원대/ });
    const apply1 = () => screen.getByRole('button', { name: /수천만원대.*— 정정 적용$/ });

    function setup() {
      const holder = { items: [createPropertyReviewItem(), ROW2()] };
      const approve = captureRequests('post', `${LIST}/2/approve`, () => {
        holder.items = holder.items.filter((i) => i.id !== 2);
        return createPropertyReviewItem({ status: 'approved' });
      });
      return { holder, view: renderInbox([simpleList(holder).handler, approve.handler], { withLink: true }) };
    }

    it('한 행만 처리하면 그 행 값만 지워져 값이 없는 다른 행은 확인 창 없이 이동한다', async () => {
      const { view } = setup();
      await fill(view.user, await screen.findByRole('textbox', { name: /수천만원대/ }), '30000000');
      await view.user.click(apply1());
      await view.user.click(confirmAction());
      await findToast('검수를 승인했습니다.');
      await waitFor(() => expect(screen.queryByText('“수천만원대”')).toBeNull());

      await view.user.click(leaveLink());
      await waitFor(() => expect(view.location()).toBe('/data/datasets'));
      await leftInbox();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });

    it('두 행 모두 입력하고 하나만 처리하면 남은 행의 값 때문에 확인 창이 뜬다', async () => {
      const { view } = setup();
      await fill(view.user, await screen.findByRole('textbox', { name: /수천만원대/ }), '30000000');
      await fill(view.user, box2(), '500000000');
      await view.user.click(apply1());
      await view.user.click(confirmAction());
      await waitFor(() => expect(screen.queryByText('“수천만원대”')).toBeNull());
      expect(box2()).toHaveValue('500000000');

      await view.user.click(leaveLink());
      expect(await screen.findByRole('alertdialog')).toBeVisible();
      expect(view.location()).toBe(PATH);
    });
  });

  it('값을 넣은 행을 거부하면 확인 창 없이 이동한다', async () => {
    const holder = { items: [createPropertyReviewItem()] };
    const reject = captureRequests('post', `${LIST}/2/reject`, () => {
      holder.items = [];
      return createPropertyReviewItem({ status: 'rejected' });
    });
    const view = renderInbox([simpleList(holder).handler, reject.handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('거부'));
    await view.user.click(confirmAction());
    await findToast('검수를 거부했습니다.');
    await waitFor(() => expect(screen.queryByPlaceholderText(NUM)).toBeNull());

    await view.user.click(leaveLink());
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    await leftInbox();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('이미 처리됨(409)으로 행이 사라지면 그 값도 지워져 확인 창 없이 이동한다', async () => {
    const holder = { items: [createPropertyReviewItem()] };
    const approve = captureRequests('post', `${LIST}/2/approve`, () => {
      holder.items = [];
      return errorResponse(409, '이미 처리된 항목입니다(status=approved): 2');
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());
    await findToast('이미 다른 사용자가 처리한 항목입니다. 목록을 새로고침했습니다.');
    await waitFor(() => expect(screen.queryByPlaceholderText(NUM)).toBeNull());

    await view.user.click(leaveLink());
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    await leftInbox();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // 다시 적재가 근거를 잃은 대기 항목을 지우고 새 번호로 등록하면, 열어 둔 목록의 옛 번호는 404 를 받는다
  it.each([['정정 적용', 'approve'], ['거부', 'reject']])(
    '새 항목으로 바뀐 옛 항목을 %s 하면(404) 번호 없는 안내를 띄우고 목록을 다시 받아 새 항목을 빈 칸으로 보인다 (WD-1759)',
    async (verb, action) => {
      const holder = { items: [createPropertyReviewItem()] };
      const list = simpleList(holder);
      const decide = captureRequests('post', `${LIST}/2/${action}`, () => {
        holder.items = [createPropertyReviewItem({ id: 77, reason: '개정본에서 다시 추출함' })];
        return HttpResponse.json(
          { status: 404, message: '검수 항목을 찾을 수 없습니다: 2', code: 'REVIEW_ITEM_NOT_FOUND' }, { status: 404 },
        );
      });
      const view = renderInbox([list.handler, decide.handler], { withLink: true });
      await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
      await view.user.click(verbButton(verb));
      await view.user.click(confirmAction());

      await findToast('새 항목으로 바뀌었거나 없어진 항목입니다. 목록을 새로고침했습니다.');
      expect(screen.queryByText(/찾을 수 없습니다/)).toBeNull();
      expect(await screen.findByText('개정본에서 다시 추출함')).toBeInTheDocument();
      expect(screen.getByPlaceholderText(NUM)).toHaveValue('');
      expect(decide.calls).toHaveLength(1);

      // 옛 항목에 넣은 값이 보이지 않는 채 남아 이탈 확인 창을 띄우지 않는다
      await view.user.click(leaveLink());
      await waitFor(() => expect(view.location()).toBe('/data/datasets'));
      await leftInbox();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    },
  );

  it('코드가 다른 404 는 서버 문구를 그대로 띄우고 입력값을 남긴다 (WD-1759)', async () => {
    const holder = { items: [createPropertyReviewItem()] };
    const approve = captureRequests('post', `${LIST}/2/approve`, () => errorResponse(404, '데이터셋을 찾을 수 없습니다.'));
    const view = renderInbox([simpleList(holder).handler, approve.handler]);
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());

    await findToast('데이터셋을 찾을 수 없습니다.');
    expect(screen.getByPlaceholderText(NUM)).toHaveValue('30000000');
  });

  it('요청 중에 칸을 더 고쳐도 승인이 성공하면 행과 값이 지워져 확인 창 없이 이동한다', async () => {
    const holder = { items: [createPropertyReviewItem()] };
    const gate = createGate();
    const approve = captureRequests('post', `${LIST}/2/approve`, async () => {
      await gate.promise;
      holder.items = [];
      return createPropertyReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    // 응답을 붙들어 둔 사이 칸을 더 고친다 — 값 비교로 지우면 이 값이 남아 보이지 않는 채 확인 창을 띄운다
    await view.user.type(screen.getByPlaceholderText(NUM), '1');
    gate.release();
    await findToast('검수를 승인했습니다.');
    await waitFor(() => expect(screen.queryByPlaceholderText(NUM)).toBeNull());

    await view.user.click(leaveLink());
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    await leftInbox();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('요청 중에 칸을 더 고쳐도 409(이미 처리됨)면 행과 값이 지워져 확인 창 없이 이동한다', async () => {
    const holder = { items: [createPropertyReviewItem()] };
    const gate = createGate();
    const approve = captureRequests('post', `${LIST}/2/approve`, async () => {
      await gate.promise;
      holder.items = [];
      return errorResponse(409, '이미 처리된 항목입니다(status=approved): 2');
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler], { withLink: true });
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    await view.user.type(screen.getByPlaceholderText(NUM), '1');
    gate.release();
    await findToast('이미 다른 사용자가 처리한 항목입니다. 목록을 새로고침했습니다.');
    await waitFor(() => expect(screen.queryByPlaceholderText(NUM)).toBeNull());

    await view.user.click(leaveLink());
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    await leftInbox();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('값이 있으면 beforeunload(새로고침·탭 닫기)를 막고 값이 없으면 막지 않는다', async () => {
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler]);
    const input = await screen.findByPlaceholderText(NUM);
    const prevented = () => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    expect(prevented()).toBe(false);
    await fill(view.user, input, '30000000');
    expect(prevented()).toBe(true);
    await view.user.clear(input);
    await waitFor(() => expect(prevented()).toBe(false));
  });

  it('두 행에 입력하고 전체→속성 탭을 왕복해도 각 행에 자기 값이 남는다', async () => {
    const row2 = createPropertyReviewItem({
      id: 3, datasetId: 9, datasetName: '별관 데이터',
      payload: { entityKey: '3:별관 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '수억원대', sourceChunkIds: [8] },
    });
    const list = listHandler(() => [createPropertyReviewItem(), row2]);
    const view = renderInbox([list.handler], { path: `${PATH}?type=property_normalization` });
    await fill(view.user, await screen.findByRole('textbox', { name: /수천만원대/ }), '30000000');
    await fill(view.user, screen.getByRole('textbox', { name: /수억원대/ }), '500000000');
    await view.user.click(screen.getByRole('tab', { name: '전체' }));
    await waitFor(() => expect(view.location()).not.toContain('type='));
    await view.user.click(screen.getByRole('tab', { name: '속성' }));
    expect(await screen.findByRole('textbox', { name: /수천만원대/ })).toHaveValue('30000000');
    expect(screen.getByRole('textbox', { name: /수억원대/ })).toHaveValue('500000000');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('다른 사유의 409 는 행과 입력값을 남겨 다시 고쳐 보낼 수 있다', async () => {
    const reason = '숫자 속성의 정정값은 숫자여야 합니다. 입력값: "30000000"';
    const approve = captureRequests('post', `${LIST}/2/approve`, () => errorResponse(409, reason));
    const view = renderInbox([simpleList({ items: [createPropertyReviewItem()] }).handler, approve.handler]);
    await fill(view.user, await screen.findByPlaceholderText(NUM), '30000000');
    await view.user.click(verbButton('정정 적용'));
    await view.user.click(confirmAction());

    await findToast(reason);
    expect(screen.getByPlaceholderText(NUM)).toHaveValue('30000000');
    expect(verbButton('정정 적용')).toBeEnabled();
  });
});

describe('행 memo·가상화 (WD-1688)', () => {
  const synonyms = (n: number) =>
    Array.from({ length: n }, (_, i) => createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `요인${i}`, nameB: `누전${i}` } }));
  const dataRows = () => table().querySelectorAll('tbody[data-index]');
  /** 스크롤 상자(문서 요소)를 옮기고 scroll 이벤트를 낸다 — 가상화 범위가 따라 움직인다 */
  const scrollTo = async (top: number) => {
    const el = document.scrollingElement as HTMLElement;
    el.scrollTop = top;
    await act(async () => { el.dispatchEvent(new Event('scroll')); });
  };

  it('행이 30개를 넘으면 DOM 의 데이터 행이 전체보다 적고, 첫 행과 마지막 행은 늘 있다', async () => {
    renderInbox([simpleList({ items: synonyms(60) }).handler]);

    expect(await screen.findByText('요인0')).toBeInTheDocument();
    expect(dataRows().length).toBeGreaterThan(0);
    expect(dataRows().length).toBeLessThan(60);
    // 마지막 행은 표 아래 Shift+Tab 으로 닿도록 늘 그린다
    expect(screen.getByText('요인59')).toBeInTheDocument();
    // 빈 줄이 스크롤 고정 기준이 되지 않아야 새 행이 그려질 때 본문이 밀리지 않는다(WD-1987)
    const spacers = Array.from(table().querySelectorAll<HTMLElement>(':scope > tbody[aria-hidden="true"]'));
    expect(spacers.length).toBeGreaterThan(0);
    spacers.forEach((el) => expect(el.style.overflowAnchor).toBe('none'));
  });

  it('행이 30개 이하면 전부 DOM 에 있다', async () => {
    renderInbox([simpleList({ items: synonyms(30) }).handler]);

    expect(await screen.findByText('요인29')).toBeInTheDocument();
    expect(table().querySelectorAll('tbody').length - 1).toBe(30);
    expect(screen.getAllByRole('button', { name: /거부$/ })).toHaveLength(30);
  });

  it('화면 밖으로 나갔다 돌아온 행의 근거 펼침·정정값이 남아 있다', async () => {
    const items = synonyms(60);
    // 같은 모양(종류·신호)의 첫 행은 열 폭을 지키려고 늘 그린다(WD-1735) — 두 번째 속성 행으로 본다
    items[1] = createPropertyReviewItem({ id: 2 });
    items[5] = createPropertyReviewItem({ id: 6, payload: { entityKey: '3:별관 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '수억원대', sourceChunkIds: [8] } });
    const input6 = { name: /수억원대/ };
    const view = renderInbox([simpleList({ items }).handler, evidenceHandler(6, () => []).handler]);

    await screen.findByText('요인0');
    const input = await screen.findByRole('textbox', input6);
    await view.user.type(input, '30000000');
    await view.user.click(input.closest('tbody')!.querySelector('button[aria-expanded]')!);
    expect(await screen.findByText('이 항목에는 연결된 원문 근거가 없습니다.')).toBeInTheDocument();

    // 초점이 행 밖으로 나가야(초점 행은 늘 그린다) 멀리 스크롤했을 때 그 행이 DOM 에서 빠진다
    await view.user.click(document.body);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    await scrollTo(49 * 40);
    await waitFor(() => expect(screen.queryByRole('textbox', input6)).toBeNull());
    expect(screen.getByRole('textbox', { name: /수천만원대/ })).toBeInTheDocument();

    // 돌아오면 펼침과 정정값이 그대로다
    await scrollTo(0);
    expect(await screen.findByRole('textbox', input6)).toHaveValue('30000000');
    expect(screen.getByRole('button', { name: /근거 숨기기$/ })).toHaveAttribute('aria-expanded', 'true');
    expect(await screen.findByText('이 항목에는 연결된 원문 근거가 없습니다.')).toBeInTheDocument();
  });

  it('「거부」 대화상자를 여닫을 때 다시 그려지는 행은 대상 행뿐이다', async () => {
    const view = renderInbox([simpleList({ items: synonyms(60) }).handler]);
    await screen.findByText('요인0');
    const reject = screen.getAllByRole('button', { name: /거부$/ })[2];

    const before = rowRenders.count;
    await view.user.click(reject);
    expect(await screen.findByTestId('review-decide-confirm')).toBeInTheDocument();
    expect(rowRenders.count - before).toBeLessThanOrEqual(1);

    const mid = rowRenders.count;
    await view.user.click(screen.getByTestId('review-decide-confirm-cancel'));
    await waitFor(() => expect(screen.queryByTestId('review-decide-confirm')).toBeNull());
    expect(rowRenders.count - mid).toBeLessThanOrEqual(1);
  });
});

describe('처리 불가 표시 (WD-1695)', () => {
  const REASON = '그래프에 「가평 물류창고」 노드가 없습니다';

  it('목록 요청에 checkTargets=true 를 싣는다', async () => {
    const list = simpleList({ items: [createSynonymReviewItem()] });
    renderInbox([list.handler]);
    await screen.findByText('전기적 요인');
    expect(list.calls[0].url.searchParams.get('checkTargets')).toBe('true');
  });

  it('사유가 있는 동의어 행은 배지·사유를 보이고 승인만 막는다(거부는 가능)', async () => {
    const item = createSynonymReviewItem({ blockedReason: REASON });
    renderInbox([simpleList({ items: [item] }).handler]);

    expect(await screen.findByText('처리 불가')).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
    const approveBtn = screen.getByRole('button', { name: /— 승인 — 처리 불가: / });
    expect(approveBtn).toBeDisabled();
    expect(approveBtn).toHaveAccessibleName(expect.stringContaining(REASON));
    expect(verbButton('거부')).toBeEnabled();
    expect(screen.getByRole('button', { name: /원문 근거 보기$/ })).toBeEnabled();
  });

  it('사유가 있는 속성 행은 정정값을 넣어도 정정 적용이 막힌다', async () => {
    const item = createPropertyReviewItem({ blockedReason: '지식 모델에서 「Incident」 타입이 삭제되었습니다' });
    const view = renderInbox([simpleList({ items: [item] }).handler]);

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    expect(screen.getByRole('button', { name: /— 정정 적용 — 처리 불가: / })).toBeDisabled();
  });

  it('사유가 없는 행은 배지가 없고 버튼이 켜져 있다', async () => {
    renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler]);
    await screen.findByText('전기적 요인');
    expect(screen.queryByText('처리 불가')).toBeNull();
    expect(verbButton('승인')).toBeEnabled();
  });

  // 지식 모델에 없는 타입의 엔티티(WD-1758)와, 관계 id 없이 저장된 옛 항목 중 이름이 없는 관계(WD-1773)는
  // 목록에서 미리 막아, 눌러 봐야 실패하는 적재를 시도하지 못하게 한다.
  it.each([
    ['엔티티', 'WD-1758', createEntityReviewItem, '지식 모델에서 「Sensor」 타입 정의가 바뀌었거나 삭제되었습니다'],
    ['관계', 'WD-1773', createRelationReviewItem, '지식 모델에서 「CONNECTED」 관계 정의가 바뀌었거나 삭제되었습니다'],
    ['엔티티', 'WD-1764', createEntityReviewItem, '원문이 바뀌어 근거가 없습니다'],
  ])('사유가 있는 %s 행은 적재만 막고 거부는 가능하다 (%s)', async (_kind, _issue, createItem, reason) => {
    const view = renderInbox([simpleList({ items: [createItem({ blockedReason: reason })] }).handler]);

    expect(await screen.findByText('처리 불가')).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
    const approveBtn = screen.getByRole('button', { name: /— 적재 — 처리 불가: / });
    expect(approveBtn).toBeDisabled();
    expect(verbButton('거부')).toBeEnabled();

    await view.user.click(approveBtn);
    expect(screen.queryByTestId('review-decide-confirm')).toBeNull();
  });

  it('승인이 대상 없음 409 로 거절되면 서버 문구 토스트를 띄우고 목록을 다시 받아 그 행이 처리 불가로 바뀐다', async () => {
    const holder = { items: [createSynonymReviewItem()] };
    const message = '그래프에 「가평 물류창고」 노드가 없습니다. 거부로 정리해 주세요.';
    const approve = captureRequests('post', `${LIST}/1/approve`, () => {
      holder.items = [createSynonymReviewItem({ blockedReason: REASON })];
      return errorResponse(409, message);
    });
    const list = simpleList(holder);
    const view = renderInbox([list.handler, approve.handler]);

    await screen.findByText('전기적 요인');
    await view.user.click(verbButton('승인'));
    await view.user.click(confirmAction());

    await findToast(message);
    expect(await screen.findByText('처리 불가')).toBeInTheDocument();
    expect(list.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: /— 승인 — 처리 불가: / })).toBeDisabled();
  });
});

describe('확인 더블클릭 중복 요청 (WD-1718)', () => {
  // 같은 틱에 확인 버튼을 두 번 누른다 — React 가 다시 그리기 전이라 두 번째 클릭도 같은 확인 대상으로 들어온다
  const doubleClickConfirm = () => {
    const btn = confirmAction();
    act(() => { btn.click(); btn.click(); });
  };

  it('확인 버튼을 같은 틱에 두 번 눌러도 승인 요청은 한 번, 성공 토스트만 뜬다', async () => {
    const holder = { items: [createSynonymReviewItem()] };
    let n = 0;
    // 실제 서버처럼 두 번째 요청은 409 「이미 처리됨」 — 가드가 없으면 실패 토스트가 함께 뜬다
    const approve = captureRequests('post', `${LIST}/1/approve`, () => {
      n += 1;
      if (n > 1) return errorResponse(409, '이미 처리된 항목입니다(status=approved): 1');
      holder.items = [];
      return createSynonymReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler]);

    await screen.findByText('전기적 요인');
    await view.user.click(verbButton('승인'));
    doubleClickConfirm();

    await findToast('검수를 승인했습니다.');
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(approve.calls).toHaveLength(1);
    expect(screen.queryByText(/이미 다른 사용자가 처리한 항목입니다/)).toBeNull();
  });

  it('거부 확인도 같은 틱 두 번 눌러 요청이 한 번만 나간다', async () => {
    const holder = { items: [createSynonymReviewItem()] };
    let n = 0;
    const reject = captureRequests('post', `${LIST}/1/reject`, () => {
      n += 1;
      if (n > 1) return errorResponse(409, '이미 처리된 항목입니다(status=rejected): 1');
      holder.items = [];
      return createSynonymReviewItem({ status: 'rejected' });
    });
    const view = renderInbox([simpleList(holder).handler, reject.handler]);

    await screen.findByText('전기적 요인');
    await view.user.click(verbButton('거부'));
    doubleClickConfirm();

    await findToast('검수를 거부했습니다.');
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
    expect(reject.calls).toHaveLength(1);
    expect(screen.queryByText(/이미 다른 사용자가 처리한 항목입니다/)).toBeNull();
  });

  it('승인 실패(500) 뒤에는 같은 항목을 다시 확정할 수 있다', async () => {
    let n = 0;
    const approve = captureRequests('post', `${LIST}/1/approve`, () => {
      n += 1;
      return n === 1 ? errorResponse(500, '서버 오류') : createSynonymReviewItem({ status: 'approved' });
    });
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler, approve.handler]);

    await screen.findByText('전기적 요인');
    await view.user.click(verbButton('승인'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    await findToast('서버 오류');

    await view.user.click(verbButton('승인'));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(2));
  });
});

describe('여러 항목 동시 확정 — 처리 중 표시 (WD-1719)', () => {
  it('먼저 끝난 요청이 아직 요청 중인 다른 항목의 처리 중 표시를 지우지 않는다', async () => {
    // 두 행의 버튼을 가르려고 둘째 항목의 대상 표기를 다르게 둔다
    const second = createSynonymReviewItem({ id: 5, payload: { entityType: 'Cause', nameA: '노후 배선', nameB: '합선 흔적' } });
    const holder = { items: [createSynonymReviewItem(), second] };
    const gate1 = createGate();
    const gate5 = createGate();
    const approve = captureRequests('post', `${LIST}/1/approve`, async () => {
      await gate1.promise;
      holder.items = holder.items.filter((i) => i.id !== 1);
      return createSynonymReviewItem({ status: 'approved' });
    });
    const reject = captureRequests('post', `${LIST}/5/reject`, async () => {
      await gate5.promise;
      holder.items = holder.items.filter((i) => i.id !== 5);
      return { ...second, status: 'rejected' };
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler, reject.handler]);

    await screen.findByText('노후 배선');
    await view.user.click(screen.getByRole('button', { name: /전기적 요인.*— 승인$/ }));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    await view.user.click(screen.getByRole('button', { name: /노후 배선.*— 거부$/ }));
    await view.user.click(confirmAction());
    await waitFor(() => expect(reject.calls).toHaveLength(1));

    // 1 이 먼저 끝난다 — 5 는 아직 요청 중이라 처리 중 표시(버튼 비활성)가 남아야 한다
    gate1.release();
    await findToast('검수를 승인했습니다.');
    await waitFor(() => expect(screen.queryByText('전기적 요인')).toBeNull());
    expect(screen.getByRole('button', { name: /노후 배선.*— 승인$/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /노후 배선.*— 거부$/ })).toBeDisabled();

    gate5.release();
    await findToast('검수를 거부했습니다.');
    expect(await screen.findByText('검수 대기 중인 항목이 없습니다.')).toBeInTheDocument();
  });

  it('나중 요청이 실패(500)로 먼저 끝나면 그 행만 다시 켜지고, 아직 요청 중인 앞 행은 처리 중으로 남는다', async () => {
    // 실패로 행이 남는 경우 — 처리 중 집합에서 자기 id 만 빠지는지(남은 행의 버튼이 다시 켜지는지) 본다
    const second = createSynonymReviewItem({ id: 5, payload: { entityType: 'Cause', nameA: '노후 배선', nameB: '합선 흔적' } });
    const holder = { items: [createSynonymReviewItem(), second] };
    const gate1 = createGate();
    const gate5 = createGate();
    const approve = captureRequests('post', `${LIST}/1/approve`, async () => {
      await gate1.promise;
      holder.items = holder.items.filter((i) => i.id !== 1);
      return createSynonymReviewItem({ status: 'approved' });
    });
    const reject = captureRequests('post', `${LIST}/5/reject`, async () => {
      await gate5.promise;
      return errorResponse(500, '서버 오류');
    });
    const view = renderInbox([simpleList(holder).handler, approve.handler, reject.handler]);

    await screen.findByText('노후 배선');
    await view.user.click(screen.getByRole('button', { name: /전기적 요인.*— 승인$/ }));
    await view.user.click(confirmAction());
    await waitFor(() => expect(approve.calls).toHaveLength(1));
    await view.user.click(screen.getByRole('button', { name: /노후 배선.*— 거부$/ }));
    await view.user.click(confirmAction());
    await waitFor(() => expect(reject.calls).toHaveLength(1));

    // 5 가 실패로 먼저 끝난다 — 5 행은 다시 켜지고, 1 행은 아직 요청 중이라 비활성으로 남는다
    gate5.release();
    await findToast('서버 오류');
    await waitFor(() => expect(screen.getByRole('button', { name: /노후 배선.*— 거부$/ })).toBeEnabled());
    expect(screen.getByRole('button', { name: /노후 배선.*— 승인$/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /전기적 요인.*— 승인$/ })).toBeDisabled();

    gate1.release();
    await findToast('검수를 승인했습니다.');
    await waitFor(() => expect(screen.queryByText('전기적 요인')).toBeNull());
    expect(screen.getByRole('button', { name: /노후 배선.*— 승인$/ })).toBeEnabled();
  });
});

describe('머무는 동안 주기 재조회 (WD-1717)', () => {
  // 60초를 실제로 기다리지 않도록 가짜 시계를 쓴다 — shouldAdvanceTime 으로 waitFor·userEvent 가 멈추지 않게 한다
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  it('60초 뒤 다시 조회해 처리된 항목은 빠지고 새 항목은 나타난다', async () => {
    const a = createSynonymReviewItem({ id: 1 });
    const b = createSynonymReviewItem({ id: 2, payload: { entityType: 'Cause', nameA: '과열', nameB: '발열' } });
    const c = createSynonymReviewItem({ id: 3, payload: { entityType: 'Cause', nameA: '합선', nameB: '단락' } });
    const holder = { items: [a, b] };
    renderInbox([simpleList(holder).handler]);

    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    // 다른 세션이 A 를 처리하고 C 를 등록한 상황
    holder.items = [b, c];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    expect(await screen.findByText('합선')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('전기적 요인')).toBeNull());
    expect(screen.getByText('과열')).toBeInTheDocument();
  });

  it('재조회 뒤에도 남은 행의 정정 입력값은 유지된다', async () => {
    const a = createSynonymReviewItem({ id: 1 });
    const b = createPropertyReviewItem({ id: 2 });
    const holder = { items: [a, b] };
    const view = renderInbox([simpleList(holder).handler]);

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    holder.items = [b];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

    await waitFor(() => expect(screen.queryByText('전기적 요인')).toBeNull());
    expect(screen.getByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toHaveValue('30000000');
  });

  // WD-1717 최종 리뷰 I1: 폴링으로 사라진 행의 정정값이 남아 보이지 않는 입력에 대한 이탈 확인 창이 뜨면 안 된다
  it('폴링으로 사라진 행의 정정값은 지워져 떠날 때 확인 창이 뜨지 않는다', async () => {
    const a = createPropertyReviewItem({ id: 1 });
    const b = createSynonymReviewItem({ id: 2, payload: { entityType: 'Cause', nameA: '과열', nameB: '발열' } });
    const holder = { items: [a, b] };
    const view = renderInbox([simpleList(holder).handler], { withLink: true });

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    // 다른 세션이 A 를 처리한 상황 — 60초 폴링이 A 를 조용히 뺀다
    holder.items = [b];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toBeNull());

    await view.user.click(screen.getByRole('link', { name: '데이터셋' }));
    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('다른 탭 항목의 정정값은 폴링 뒤에도 남는다', async () => {
    const prop = createPropertyReviewItem({ id: 1 });
    const ent = createEntityReviewItem({ id: 5 });
    const list = listHandler((url) => {
      const type = url.searchParams.get('itemType') ?? url.searchParams.get('type');
      if (type === 'property_normalization') return [prop];
      if (type === 'entity_extraction') return [ent];
      return [prop, ent];
    });
    const view = renderInbox([list.handler], { path: `${PATH}?type=property_normalization` });

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    await view.user.click(screen.getByRole('tab', { name: '엔티티' }));
    expect(await screen.findByText('노후 배선 추정')).toBeInTheDocument();
    // 엔티티 탭에서 폴링이 돌아도 속성 탭 행의 값은 건드리지 않는다
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await view.user.click(screen.getByRole('tab', { name: '속성' }));
    expect(await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toHaveValue('30000000');
  });

  // WD-1717 자체 리뷰: 초점이 든 행이 폴링으로 사라지면 초점이 body 로 떨어지지 않고 표(복귀 지점)로 간다(#337 과 같은 복귀)
  it('초점이 든 행이 폴링으로 사라지면 초점을 표로 옮긴다', async () => {
    const a = createPropertyReviewItem({ id: 1 });
    const b = createSynonymReviewItem({ id: 2, payload: { entityType: 'Cause', nameA: '과열', nameB: '발열' } });
    const holder = { items: [a, b] };
    renderInbox([simpleList(holder).handler]);

    const input = await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)');
    act(() => { input.focus(); });
    expect(input).toHaveFocus();
    holder.items = [b];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toBeNull());

    await waitFor(() => expect(screen.getByTestId('review-inbox-table')).toHaveFocus());
  });

  it('초점이 표 밖에 있으면 행이 사라져도 초점을 옮기지 않는다', async () => {
    const a = createSynonymReviewItem({ id: 1 });
    const b = createSynonymReviewItem({ id: 2, payload: { entityType: 'Cause', nameA: '과열', nameB: '발열' } });
    const holder = { items: [a, b] };
    renderInbox([simpleList(holder).handler]);

    expect(await screen.findByText('전기적 요인')).toBeInTheDocument();
    const allTab = screen.getByRole('tab', { name: '전체' });
    act(() => { allTab.focus(); });
    holder.items = [b];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByText('전기적 요인')).toBeNull());

    expect(allTab).toHaveFocus();
  });

  // WD-1717 최종 리뷰 I2: 확인 다이얼로그가 열린 동안은 폴링을 멈춰 대상 행이 사라지지 않게 한다
  it('확인 다이얼로그가 열린 동안은 재조회하지 않고 닫으면 다시 재조회한다', async () => {
    const list = simpleList({ items: [createSynonymReviewItem()] });
    const view = renderInbox([list.handler]);

    await view.user.click(await screen.findByRole('button', { name: /거부$/ }));
    expect(await screen.findByTestId('review-decide-confirm')).toBeInTheDocument();
    const before = list.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(list.calls).toHaveLength(before);

    await view.user.click(screen.getByTestId('review-decide-confirm-cancel'));
    await waitFor(() => expect(screen.queryByTestId('review-decide-confirm')).toBeNull());
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
  });

  // WD-1717 최종 리뷰 M3: 행 없이 첫 조회가 실패한 동안은 같은 실패를 주기마다 되풀이하지 않는다
  it('첫 조회가 실패한 동안은 60초가 지나도 다시 조회하지 않는다', async () => {
    // 요청 횟수를 세려고 핸들러를 직접 만든다
    let n = 0;
    renderInbox([http.get(`${API}${LIST}`, () => { n += 1; return errorResponse(500, '서버 점검 중입니다'); })]);

    await expectErrorNotice('서버 점검 중입니다', 'error', { withRetry: true });
    const before = n;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(n).toBe(before);
  });

  // 다음 페이지가 남은(첫 페이지 50건이 꽉 찬) 목록 — 마지막이 속성 항목이다(마지막 행은 가상화에서도 늘 그린다)
  const syn = (id: number) => createSynonymReviewItem({ id, payload: { entityType: 'Cause', nameA: `요인${id}`, nameB: `누전${id}` } });
  const head = Array.from({ length: 49 }, (_, i) => syn(i + 1));
  const prop = createPropertyReviewItem({ id: 500 });

  // WD-1717 리뷰 후속 1: 다음 페이지가 남은 채 다른 세션이 앞에 항목을 더하면 마지막 행이 안 불러온 다음 페이지로 밀린다 —
  // 처리된 것이 아니므로 그 행의 정정값을 지우면 안 된다(지우면 다음 페이지를 불러왔을 때 입력이 사라져 있다)
  it('다음 페이지가 남은 채 마지막 행이 페이지 경계 밖으로 밀리면 그 행의 정정값을 지우지 않는다', async () => {
    let page0 = [...head, prop];
    const list = listHandler((url) => url.searchParams.has('afterId') ? [prop] : page0);
    const view = renderInbox([list.handler], { withLink: true });

    await fill(view.user, await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)'), '30000000');
    // 다른 세션이 맨 앞에 새 항목을 등록 — 속성 항목은 다음 페이지로 밀린다
    page0 = [syn(900), ...head];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(await screen.findByText('요인900')).toBeInTheDocument();

    // 정정값이 남아 있으므로 떠날 때 확인 창이 뜬다
    await view.user.click(screen.getByRole('link', { name: '데이터셋' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  // WD-1717 리뷰 후속(자체 리뷰): 초점이 든 마지막 행이 다음 페이지로 밀려 언마운트되면 초점을 표로 옮긴다
  it('초점이 든 행이 다음 페이지로 밀려 사라져도 초점을 표로 옮긴다', async () => {
    let page0 = [...head, prop];
    const list = listHandler((url) => url.searchParams.has('afterId') ? [prop] : page0);
    renderInbox([list.handler]);

    const input = await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)');
    act(() => { input.focus(); });
    page0 = [syn(900), ...head];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByPlaceholderText('정정 숫자(쉼표·단위 없이)')).toBeNull());

    await waitFor(() => expect(table()).toHaveFocus());
  });

  // WD-1717 리뷰 후속 3: 초점이 든 행이 아닌 다른 행이 폴링으로 빠지면 초점을 표로 옮기지 않는다
  it('초점이 표로 옮겨진 뒤 다른 행이 빠지면 초점·스크롤을 다시 옮기지 않는다', async () => {
    const a = createPropertyReviewItem({ id: 1 });
    const b = createSynonymReviewItem({ id: 2, payload: { entityType: 'Cause', nameA: '과열', nameB: '발열' } });
    const c = createSynonymReviewItem({ id: 3, payload: { entityType: 'Cause', nameA: '합선', nameB: '단락' } });
    const holder = { items: [a, b, c] };
    renderInbox([simpleList(holder).handler]);

    const input = await screen.findByPlaceholderText('정정 숫자(쉼표·단위 없이)');
    act(() => { input.focus(); });
    holder.items = [b, c];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(table()).toHaveFocus());

    // 표가 초점을 받은 뒤 초점이 body 로 빠진 상태에서(행 언마운트처럼 blur 없이) 무관한 행이 빠져도 옮기지 않는다
    const focusSpy = vi.spyOn(table(), 'focus');
    act(() => { table().blur(); });
    holder.items = [c];
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await waitFor(() => expect(screen.queryByText('과열')).toBeNull());
    expect(focusSpy).not.toHaveBeenCalled();
  });
});

// 주소는 바로 바뀌어도 화면의 탭 값은 늦게 바뀐다 — 그 사이에 원래 탭을 눌러도 마지막 누름이 이겨야 한다 (WD-1823)
describe('탭 잇달아 누르기 (WD-1823)', () => {
  const open = async () => {
    const view = renderInbox([simpleList({ items: [createSynonymReviewItem()] }).handler]);
    await screen.findByTestId('review-inbox-table');
    return view;
  };

  const tabOf = (name: string) => screen.getByRole('tab', { name });
  /** 주소와 선택된 탭이 함께 원래 탭인지 본다 */
  const expectOriginal = (location: () => string) => {
    expect(location()).toBe(PATH);
    expect(tabOf('전체')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다', async () => {
    const { location } = await open();
    act(() => {
      pressTab(tabOf('동의어'));
      pressTab(tabOf('전체'));
    });
    expectOriginal(location);
  });

  it('전환이 끝나기 전에 화살표 키로 돌아와도 원래 탭에 남는다', async () => {
    const { location } = await open();
    const other = tabOf('동의어');
    await act(async () => {
      pressTab(other);
      tapKey(other, 'ArrowLeft');
      await sleep(0);
    });
    expect(tabOf('전체')).toHaveFocus();
    expectOriginal(location);
  });

  it('한 번 누름에 이력은 쌓이지 않고, 선택된 탭을 다시 눌러도 그대로다', async () => {
    const { location } = await open();
    const before = window.history.length;
    act(() => pressTab(tabOf('동의어')));
    expect(location()).toBe(`${PATH}?type=synonym_merge`);
    expect(window.history.length).toBe(before);
    act(() => pressTab(tabOf('동의어')));
    expect(location()).toBe(`${PATH}?type=synonym_merge`);
    expect(window.history.length).toBe(before);
  });

  it('다른 화면으로 떠나는 중에 기본 탭을 누르면 이 화면에 남는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('동의어')));
    act(() => {
      // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('전체'));
    });
    expectOriginal(location);
  });
});
