// @vitest-environment happy-dom
/**
 * AI 전체 화면·네이티브 모드에서도 본문이 숨은 채 남는지(WD-1786) — 실제 앱(renderPage)으로 저장하지 않은 편집이 살아남는지 본다.
 * 왜 앱 전체인가: 결함이 AppLayout 의 본문 렌더 조건에 있어 화면 하나만 올려서는 재현되지 않는다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  API,
  captureRequests,
  createGate,
  editEditorSql,
  findEditorView,
  navigateInApp,
  queryEditorHandlers,
  readEditorSql,
} from '@/pages/analytics/analyticsTest.test-helpers';
import { homeHandlers } from '@/pages/commonTest.test-helpers';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createSavedQuery } from '../../../e2e/factories/analytics.factory';

const SQL = 'SELECT 1786 AS keep_me';

function renderNewQuery(handlers: RequestHandler[] = []) {
  return renderPage('/analytics/queries/new', {
    permissions: ['analytics:read', 'analytics:write'],
    handlers: [
      ...handlers,
      http.get(`${API}/ai/sessions`, () => HttpResponse.json([])),
      ...queryEditorHandlers(),
    ],
  });
}

/** 편집기가 그려질 때까지 기다렸다가 SQL 을 넣는다(미저장 상태) */
async function typeSql() {
  await screen.findByRole('heading', { level: 1, name: '새 쿼리' }, { timeout: PAGE_LOAD_TIMEOUT });
  await act(async () => {
    await editEditorSql({ replace: SQL });
  });
  await screen.findByText('미저장 변경사항');
}

const main = () => document.querySelector<HTMLElement>('main#main-content');
// 확인 창·덮개가 있어도 칩을 찾도록 hidden 까지 본다
const chip = () => screen.getByRole('button', { name: /^AI 상태/, hidden: true });
const pressCtrlK = () => fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

/** 전체 화면의 머리글(모드 전환·닫기 버튼)은 지연 청크라 기다린다 */
const findSideButton = () => screen.findByTitle('사이드 패널', undefined, { timeout: PAGE_LOAD_TIMEOUT });

/** AI 칩 두 번 — 닫힘 → 사이드 → 전체 화면 */
async function openFullscreen(user: UserEvent) {
  await user.click(chip());
  await user.click(chip());
  await findSideButton();
}

function expectHidden() {
  expect(main()).not.toBeNull();
  expect(main()).toHaveAttribute('hidden');
  expect(main()).toHaveAttribute('inert');
}

async function expectRestored() {
  await waitFor(() => expect(main()).not.toHaveAttribute('hidden'));
  expect(main()).not.toHaveAttribute('inert');
  expect(await readEditorSql()).toBe(SQL);
  expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
}

describe('AI 전체 화면·네이티브에서 본문 유지 (WD-1786)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each([
    ['Esc', async (user: UserEvent) => user.keyboard('{Escape}')],
    ['「사이드 패널」 버튼', async (user: UserEvent) => user.click(await findSideButton())],
    ['닫기 버튼', async (user: UserEvent) => user.click(screen.getByRole('button', { name: 'AI 어시스턴트 닫기' }))],
  ])('전체 화면으로 바꿨다 %s 로 돌아오면 SQL 과 미저장 표시가 남는다', async (_name, back) => {
    const { user } = renderNewQuery();
    await typeSql();
    const editor = (await findEditorView()).dom;

    await openFullscreen(user);
    expectHidden();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // 숨은 본문으로 건너뛰는 링크는 그리지 않는다
    expect(screen.queryByRole('link', { name: '본문으로 건너뛰기' })).not.toBeInTheDocument();

    await back(user);
    await expectRestored();
    expect((await findEditorView()).dom.isSameNode(editor)).toBe(true);
  });

  it('마지막 모드가 전체 화면이면 Ctrl+K 로 열고 닫아도 남는다', async () => {
    localStorage.setItem('ai-mode', 'fullscreen');
    renderNewQuery();
    await typeSql();

    pressCtrlK();
    await findSideButton();
    expectHidden();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    pressCtrlK();
    await expectRestored();
  });

  it('네이티브 모드로 열어도 같은 편집기가 남는다', async () => {
    localStorage.setItem('ai-mode', 'native');
    // 칩 클릭은 사이드로 여므로, 저장된 네이티브 모드를 그대로 여는 길(칩 드롭다운의 빠른 질문)을 쓴다
    const { user } = renderNewQuery([
      http.post(
        `${API}/ai/chat`,
        () => new HttpResponse('data: {"type":"done","inputTokens":1}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }),
      ),
    ]);
    await typeSql();
    const editor = (await findEditorView()).dom;

    act(() => chip().focus());
    await user.keyboard('{ArrowDown}');
    await user.type(await screen.findByPlaceholderText('AI에게 질문하기...'), '안녕{Enter}');
    await waitFor(expectHidden);
    await screen.findByRole('textbox', { name: '메시지 입력' }, { timeout: PAGE_LOAD_TIMEOUT });
    expect((await findEditorView()).dom.isSameNode(editor)).toBe(true);
    expect(await readEditorSql()).toBe(SQL);
  });

  it('저장이 끝나 주소가 바뀌어도 전체 화면이 닫히지 않는다', async () => {
    localStorage.setItem('ai-mode', 'fullscreen');
    const gate = createGate();
    const saved = createSavedQuery({ id: 99, name: '새 저장', sqlText: SQL });
    const post = captureRequests('POST', '/analytics/queries', async () => {
      await gate.promise;
      return saved;
    });
    const { user, location } = renderNewQuery([
      post.handler,
      http.get(`${API}/analytics/queries/99`, () => HttpResponse.json(saved)),
    ]);
    await typeSql();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('dialog', { name: '새 쿼리' });
    await user.type(screen.getByRole('textbox', { name: '이름' }), '새 저장');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));

    // 저장 응답을 붙잡은 채 전체 화면으로
    pressCtrlK();
    await findSideButton();
    expectHidden();

    act(() => gate.release());
    await waitFor(() => expect(location()).toBe('/analytics/queries/99'));
    await screen.findByRole('heading', { level: 1, name: '새 저장', hidden: true });
    expectHidden();
    expect(localStorage.getItem('ai-mode')).toBe('fullscreen');
  });
});

/** 확인 창은 「이탈」을 확정한 때만 AI 를 사이드로 바꾼다 — 묻는 동안·「취소」 뒤에는 전체 화면이 남는다 */
describe('AI 전체 화면에서의 이탈 확인 (WD-1786)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  const homeLink = () => screen.getByRole('link', { name: '홈', hidden: true });
  const leaveDialog = () => screen.findByRole('alertdialog');
  const noDialog = () => waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

  async function expectSideAtHome(location: () => string) {
    await waitFor(() => expect(location()).toBe('/'));
    await waitFor(() => expect(main()).not.toHaveAttribute('hidden'));
    expect(main()).not.toHaveAttribute('inert');
    expect(localStorage.getItem('ai-mode')).toBe('side');
    expect(await screen.findByRole('heading', { level: 1, name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
  }

  it('사이드바 「홈」 에서 「취소」를 두 번 골라도 전체 화면이 남고, 돌아오면 SQL 이 남는다', async () => {
    const { user, location } = renderNewQuery(homeHandlers());
    await typeSql();
    await openFullscreen(user);

    for (let i = 0; i < 2; i++) {
      await user.click(homeLink());
      await leaveDialog();
      expectHidden();
      await user.click(screen.getByRole('button', { name: '취소' }));
      await noDialog();
      expectHidden();
      expect(localStorage.getItem('ai-mode')).toBe('fullscreen');
      expect(location()).toBe('/analytics/queries/new');
    }

    await user.click(await findSideButton());
    await expectRestored();
  });

  it('「이탈」하면 사이드로 바뀌며 홈이 보인다', async () => {
    const { user, location } = renderNewQuery(homeHandlers());
    await typeSql();
    await openFullscreen(user);

    await user.click(homeLink());
    await leaveDialog();
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await expectSideAtHome(location);
  });

  it('뒤로 가기로 연 확인 창에서 「이탈」해도 사이드로 바뀐다', async () => {
    // 돌아갈 기록이 있어야 뒤로 가기가 일어난다 — 홈에서 시작해 앱 안에서 새 쿼리로 옮긴다
    const { user, location } = renderPage('/', {
      permissions: ['analytics:read', 'analytics:write'],
      handlers: [
        http.get(`${API}/ai/sessions`, () => HttpResponse.json([])),
        ...queryEditorHandlers(),
        ...homeHandlers(),
      ],
    });
    await screen.findByRole('heading', { level: 1, name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT });
    navigateInApp('/analytics/queries/new');
    await typeSql();
    await openFullscreen(user);

    act(() => window.history.back());
    await leaveDialog();
    expectHidden();
    expect(localStorage.getItem('ai-mode')).toBe('fullscreen');
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await expectSideAtHome(location);
  });

  /** 앱 안 링크가 담긴 AI 답변 */
  const homeLinkReply = () =>
    http.post(`${API}/ai/chat`, () => {
      const reply = [
        { type: 'text', content: '[홈으로](/)' },
        { type: 'done', inputTokens: 1 },
      ];
      return new HttpResponse(reply.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });

  it('네이티브 모드에서 답변의 화면 링크를 누르면 사이드로 바뀌며 옮겨 간 화면이 보인다 (WD-1874)', async () => {
    localStorage.setItem('ai-mode', 'native');
    const { user, location } = renderNewQuery([
      homeLinkReply(),
      ...homeHandlers(),
    ]);
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' }, { timeout: PAGE_LOAD_TIMEOUT });

    act(() => chip().focus());
    await user.keyboard('{ArrowDown}');
    await user.type(await screen.findByPlaceholderText('AI에게 질문하기...'), '안녕{Enter}');
    await waitFor(expectHidden);

    const link = await screen.findByRole('link', { name: '홈으로' }, { timeout: PAGE_LOAD_TIMEOUT });
    // 네이티브 대화창은 답변이 끝나면 접힌다 — 입력창에 초점을 주어 펼치고, 쓰던 글을 둔 채 링크를 누른다
    await user.type(await screen.findByRole('textbox', { name: '메시지 입력' }), '쓰던 글');
    await user.click(link);

    await expectSideAtHome(location);
    // 사이드의 입력창은 새로 마운트되지만 글은 남는다
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: '메시지 입력', hidden: true })).toHaveValue('쓰던 글'),
    );
  });

  /** 답변에 앱 안 링크를 담아 사이드 패널에서 받는다 */
  async function askForHomeLink() {
    const view = renderNewQuery([
      homeLinkReply(),
      ...homeHandlers(),
    ]);
    await typeSql();
    await view.user.click(chip());
    await view.user.type(
      await screen.findByPlaceholderText('메시지를 입력하세요...', undefined, { timeout: PAGE_LOAD_TIMEOUT }),
      '안녕{Enter}',
    );
    const link = await screen.findByRole('link', { name: '홈으로' }, { timeout: PAGE_LOAD_TIMEOUT });
    return { ...view, link };
  }

  /** 좁은 화면에서 돌린다. matchMedia 를 흉내 내지 않고 창 폭 자체를 줄인다 — AI 패널의 좁은 화면 판정까지 같은 값을 본다 */
  async function atNarrowWidth(run: () => Promise<void>) {
    const { happyDOM } = window as unknown as { happyDOM: { setViewport: (size: { width: number }) => void } };
    const width = window.innerWidth;
    happyDOM.setViewport({ width: 800 });
    try {
      await run();
    } finally {
      happyDOM.setViewport({ width });
    }
  }

  const panel = () => screen.queryByRole('button', { name: 'AI 어시스턴트 닫기', hidden: true });

  it('좁은 화면에서 답변 링크의 「이탈」은 AI 를 닫고 새 화면을 보이며, 「취소」면 AI 가 남는다 (WD-1874)', () =>
    atNarrowWidth(async () => {
      const { user, location, link } = await askForHomeLink();

      await user.click(link);
      await leaveDialog();
      await user.click(screen.getByRole('button', { name: '취소' }));
      await noDialog();
      expect(panel()).toBeInTheDocument();
      expect(main()).toHaveAttribute('inert');
      expect(location()).toBe('/analytics/queries/new');

      await user.click(link);
      await leaveDialog();
      await user.click(screen.getByRole('button', { name: '이탈' }));

      await waitFor(() => expect(location()).toBe('/'));
      await waitFor(() => expect(panel()).not.toBeInTheDocument());
      expect(main()).not.toHaveAttribute('inert');
    }));

  const chatInput = () => screen.findByRole('textbox', { name: '메시지 입력' }, { timeout: PAGE_LOAD_TIMEOUT });

  it('좁은 화면에서 답변 링크로 AI 가 닫혀도 다시 열면 쓰던 글이 남는다 (WD-1874)', () =>
    atNarrowWidth(async () => {
      const { user, location, link } = await askForHomeLink();
      await user.type(await chatInput(), '쓰던 글');

      await user.click(link);
      await leaveDialog();
      await user.click(screen.getByRole('button', { name: '이탈' }));
      await waitFor(() => expect(location()).toBe('/'));
      await waitFor(() => expect(panel()).not.toBeInTheDocument());

      await user.click(chip());
      expect(await chatInput()).toHaveValue('쓰던 글');
    }));

  it('데스크톱 사이드 패널에서 「이탈」해도 AI 는 열린 채 사이드다 (WD-1874)', async () => {
    const { user, location, link } = await askForHomeLink();

    await user.click(link);
    await leaveDialog();
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await expectSideAtHome(location);
    expect(panel()).toBeInTheDocument();
  });

  it('변경이 없으면 확인 창 없이 사이드로 바뀌며 이동한다', async () => {
    const { user, location } = renderNewQuery(homeHandlers());
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' }, { timeout: PAGE_LOAD_TIMEOUT });
    await openFullscreen(user);

    await user.click(homeLink());

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expectSideAtHome(location);
  });
});

/** 좁은 화면(1024px 미만)은 옆 패널도 본문을 덮는다 — 이동이 확정되면 AI 를 닫아 새 화면을 보인다 (WD-1875) */
describe('좁은 화면 — 이동하면 AI 를 닫는다 (WD-1875)', () => {
  const viewport = (width: number) =>
    (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({
      width,
      height: 768,
    });

  beforeEach(() => {
    localStorage.clear();
    viewport(390);
  });
  afterEach(() => {
    viewport(1024);
    // 본문 중간에 실패해도 focus 스파이가 다음 시험에 남지 않게 한다
    vi.restoreAllMocks();
  });

  const aiDialog = () => screen.queryByRole('dialog', { name: 'AI 어시스턴트' });
  const homeLink = () => screen.getByRole('link', { name: '홈', hidden: true });
  const input = () => screen.findByRole('textbox', { name: '메시지 입력' }, { timeout: PAGE_LOAD_TIMEOUT });

  /**
   * 실제 브라우저는 display:contents 상자에 초점을 주지 못하는데 happy-dom 은 준다(Chromium 147 에서 확인) — 그대로 두면 확인 창의
   * 초점 복귀가 AI 패널을 감싼 contents 상자에 붙어, 브라우저에는 없는 상태가 된다. 브라우저처럼 무시하게 한다.
   */
  function ignoreFocusOnContentsBox() {
    const original = HTMLElement.prototype.focus;
    return vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, options) {
      if (!this.classList.contains('contents')) original.call(this, options);
    });
  }

  it('옆 패널에서 이탈 확인을 「취소」하면 AI·편집이 남고, 「이탈」하면 AI 를 닫고 새 화면 제목에 초점을 준다', async () => {
    ignoreFocusOnContentsBox();
    const { user, location } = renderPage('/', {
      permissions: ['analytics:read', 'analytics:write'],
      handlers: [
        http.get(`${API}/ai/sessions`, () => HttpResponse.json([])),
        ...queryEditorHandlers(),
        ...homeHandlers(),
      ],
    });
    await screen.findByRole('heading', { level: 1, name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT });
    navigateInApp('/analytics/queries/new');
    await typeSql();
    await user.click(chip());
    // 쓰던 글은 이동으로 창이 닫혀도 남는다
    await user.type(await input(), '쓰던 글');

    act(() => window.history.back());
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(aiDialog()).toBeInTheDocument();
    expect(await readEditorSql()).toBe(SQL);

    act(() => window.history.back());
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/'));
    await waitFor(() => expect(aiDialog()).not.toBeInTheDocument());
    const heading = await screen.findByRole('heading', { level: 1, name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT });
    expect(main()).not.toHaveAttribute('inert');
    await waitFor(() => expect(heading).toHaveFocus());

    await user.click(chip());
    expect(await input()).toHaveValue('쓰던 글');
  });

  /** 저장 모드를 전체 화면으로 두고 단축키로 연 뒤 메뉴 서랍의 「홈」을 누를 준비를 한다 */
  async function openFullscreenOnQuery() {
    localStorage.setItem('ai-mode', 'fullscreen');
    const view = renderNewQuery(homeHandlers());
    await screen.findByRole('heading', { level: 1, name: '새 쿼리' }, { timeout: PAGE_LOAD_TIMEOUT });
    pressCtrlK();
    await findSideButton();
    return view;
  }

  it('전체 화면에서 메뉴 「홈」을 누르면 AI 를 닫고 저장 모드는 side', async () => {
    const { user, location } = await openFullscreenOnQuery();

    await user.click(homeLink());

    await waitFor(() => expect(location()).toBe('/'));
    await waitFor(() => expect(screen.queryByTitle('사이드 패널')).not.toBeInTheDocument());
    expect(aiDialog()).not.toBeInTheDocument();
    expect(main()).not.toHaveAttribute('hidden');
    expect(localStorage.getItem('ai-mode')).toBe('side');
  });

  it.each([
    ['프로필', '/profile'],
    ['알림 채널', '/settings/channels'],
  ])('메뉴 서랍의 사용자 메뉴 「%s」 로 옮기면 서랍과 전체 화면 AI 를 닫는다', async (name, path) => {
    const { user, location } = await openFullscreenOnQuery();
    await user.click(screen.getByRole('button', { name: '메뉴 열기' }));
    const drawer = await screen.findByRole('dialog', { name: '메뉴' });
    await user.click(within(drawer).getByRole('button', { name: /테스트 사용자/ }));

    await user.click(await screen.findByRole('menuitem', { name }));

    await waitFor(() => expect(location()).toBe(path));
    await waitFor(() => expect(screen.queryByTitle('사이드 패널')).not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: '메뉴' })).not.toBeInTheDocument();
    expect(main()).not.toHaveAttribute('hidden');
    expect(localStorage.getItem('ai-mode')).toBe('side');
  });

  it('사용자 메뉴 이동이 이탈 확인에 걸리면 「취소」 때는 서랍과 AI 가 그대로다', async () => {
    const { user, location } = renderNewQuery(homeHandlers());
    await typeSql();
    localStorage.setItem('ai-mode', 'side');
    await openFullscreen(user);
    await user.click(screen.getByRole('button', { name: '메뉴 열기' }));
    await user.click(screen.getByRole('button', { name: /테스트 사용자/ }));
    await user.click(await screen.findByRole('menuitem', { name: '프로필' }));

    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/analytics/queries/new');
    expect(screen.getByRole('dialog', { name: '메뉴' })).toBeInTheDocument();
    expectHidden();
  });

  it('전체 화면에서 메뉴를 Ctrl+클릭하면 전체 화면 그대로', async () => {
    await openFullscreenOnQuery();
    // happy-dom 은 수정키를 보지 않고 지금 창을 옮기므로 앱 핸들러 뒤(document 버블)에서 기본 동작을 막는다
    const block = (e: Event) => e.preventDefault();
    document.addEventListener('click', block);

    fireEvent.click(homeLink(), { ctrlKey: true });

    document.removeEventListener('click', block);
    expect(screen.getByTitle('사이드 패널')).toBeInTheDocument();
    expectHidden();
    expect(localStorage.getItem('ai-mode')).toBe('fullscreen');
  });
});
