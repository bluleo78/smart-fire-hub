/**
 * 대시보드 설정 창·공유 안내·상세 공유/내보내기 vitest (WD-1437) — E2E dashboard-settings-edit-conflict·dashboard-share-notice·dashboard-share-export 에서
 * happy-dom 으로 옮길 수 있는 시험을 옮겼다. 설정 창(편집 충돌·공유 안내)은 DashboardListPage 가 그리고, 공유 링크·PDF 버튼은 DashboardEditorPage 의 툴바다 —
 * 두 화면을 한 파일에 둔 것은 「대시보드 설정·공유」라는 한 묶음이어서다(화면별 파일로 쪼개면 같은 도구가 복제된다).
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 「저장」·「내 변경으로 덮어쓰기」 연타 잠금과 키보드 Enter·포커스 유지(@input — happy-dom 의 dblClick 은 가드가 없어도 통과), 삭제 버튼 호버 툴팁(@input).
 * 클립보드는 실제 시스템 클립보드가 아니라 writeText 호출로 확인한다(E2E 도 같은 복사 호출을 지켰다). window.print 도 호출 횟수만 본다 — 실제 인쇄 출력은 dashboard-print E2E(@platform·@layout).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import type { DashboardShareImpact, UpdateDashboardRequest } from '@/types/analytics';

import { createDashboard, createDashboardListItem } from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  API,
  captureRequests,
  expectNoToast,
  fill,
  findToast,
  openSettings,
  renderAnalytics,
  sleep,
  type UserEvent,
} from './analyticsTest.test-helpers';
import DashboardEditorPage from './DashboardEditorPage';
import DashboardListPage from './DashboardListPage';

const LIST = '/analytics/dashboards';

/** 서버 버전 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 확인하려고 소수점 6자리를 쓴다 */
const V1 = '2026-10-30T10:00:00.123456';
const NO_IMPACT = { privateChartCount: 0, privateQueryCount: 0, sharedChartCount: 0, sharedQueryCount: 0 };

/**
 * 버전을 가진 가짜 대시보드 서버(목록·상세·수정·공유 영향). PUT 의 기준 버전이 다르면 실제 서버처럼 409 EDIT_CONFLICT 를 돌려준다.
 * E2E mockVersionedDashboard 와 같은 상태 기반 모킹이다.
 */
function versionedDashboard() {
  let version = V1;
  let seq = 1;
  let name = '버전 대시보드';
  let description = 'base-desc';
  const puts: UpdateDashboardRequest[] = [];
  const handlers = [
    http.get(API + '/analytics/dashboards', () =>
      HttpResponse.json(createPageResponse([createDashboardListItem({ id: 1, name, description, updatedAt: version })])),
    ),
    http.get(API + '/analytics/dashboards/1/share-impact', () => HttpResponse.json(NO_IMPACT)),
    http.get(API + '/analytics/dashboards/1', () =>
      HttpResponse.json(createDashboard({ id: 1, name, description, updatedAt: version, widgets: [] })),
    ),
    http.put(API + '/analytics/dashboards/1', async ({ request }) => {
      const body = (await request.json()) as UpdateDashboardRequest;
      puts.push(body);
      if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
        return HttpResponse.json(
          {
            status: 409,
            code: 'EDIT_CONFLICT',
            message: '이 대시보드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
          },
          { status: 409 },
        );
      }
      name = body.name ?? name;
      description = body.description ?? description;
      seq += 1;
      version = '2026-10-30T10:00:0' + seq + '.111111';
      return HttpResponse.json(createDashboard({ id: 1, name, description, updatedAt: version, widgets: [] }));
    }),
  ];
  return {
    handlers,
    puts,
    /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용과 버전이 바뀐다 */
    otherTabSaves: (desc: string, nextName = name) => {
      description = desc;
      name = nextName;
      seq += 1;
      version = '2026-10-30T10:00:0' + seq + '.654321';
    },
    version: () => version,
    description: () => description,
  };
}

const settingsDialog = () => screen.queryByRole('dialog', { name: '대시보드 설정' });
const conflictDialog = () => screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

/** 설정 창에서 설명을 「mine」으로 고친 사이 다른 탭이 먼저 저장하게 하고, 저장해 충돌 창을 띄운다 */
async function openConflictDialog(user: UserEvent, server: ReturnType<typeof versionedDashboard>) {
  const dialog = await openSettings(user, /버전 대시보드/);
  await fill(user, within(dialog).getByLabelText('설명'), 'mine');
  server.otherTabSaves('other-tab');
  await user.click(within(dialog).getByRole('button', { name: '저장' }));
  return screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
}

describe('대시보드 설정 — 동시 편집 충돌 (WD-364)', () => {
  it('저장 요청이 목록 행의 updatedAt 을 그대로 싣고, 다시 열어 저장하면 새 버전을 기준으로 보낸다', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, { path: LIST, handlers: server.handlers });

    let dialog = await openSettings(user, /버전 대시보드/);
    await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), '이름 A');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    await waitFor(() => expect(settingsDialog()).toBeNull());

    // 목록이 새 버전으로 다시 읽힌 뒤 다시 열어 저장 — 기준은 그 새 버전이다(자기 저장과 충돌하지 않는다)
    const afterFirst = server.version();
    dialog = await openSettings(user, /이름 A/);
    await fill(user, within(dialog).getByLabelText('설명'), 'second');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await waitFor(() => expect(settingsDialog()).toBeNull());
    expect(conflictDialog()).toBeNull();
    expect(server.description()).toBe('second');
  });

  it('다른 탭이 먼저 저장했으면 설정 창 위에 충돌 창이 뜨고, 「내 변경으로 덮어쓰기」는 같은 내용을 기준 버전 없이 다시 보낸다', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, { path: LIST, handlers: server.handlers });

    const conflict = await openConflictDialog(user, server);
    expect(conflict).toHaveTextContent('이 대시보드는 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.description()).toBe('other-tab');

    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 기준 버전만 빠지고 나머지는 첫 저장과 같다(toEqual 은 undefined 속성을 없는 것으로 본다)
    expect(server.puts[1]).toEqual({ ...server.puts[0], expectedUpdatedAt: undefined });
    await waitFor(() => expect(conflictDialog()).toBeNull());
    await waitFor(() => expect(settingsDialog()).toBeNull());
    expect(server.description()).toBe('mine');
  });

  it('「다시 불러오기」는 설정 창을 최신 값으로 바꾸고(창은 그대로), 이어 저장하면 최신 버전을 기준으로 보낸다', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, { path: LIST, handlers: server.handlers });

    const conflict = await openConflictDialog(user, server);
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(conflictDialog()).toBeNull());
    const dialog = await screen.findByRole('dialog', { name: '대시보드 설정' });
    await waitFor(() => expect(within(dialog).getByLabelText('설명')).toHaveValue('other-tab'));

    const latest = server.version();
    await fill(user, within(dialog).getByLabelText('설명'), 'after-reload');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    await waitFor(() => expect(settingsDialog()).toBeNull());
    expect(server.description()).toBe('after-reload');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦은 응답이 입력·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, { path: LIST, handlers: server.handlers });

    const dialog = await openSettings(user, /버전 대시보드/);
    await fill(user, within(dialog).getByLabelText('설명'), 'mine');
    server.otherTabSaves('other-tab', '다른 탭 대시보드');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    const held = await reloadThenDismiss(user, conflict, API + '/analytics/dashboards/1');

    await fill(user, within(dialog).getByLabelText('설명'), 'after-close');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await releaseHeldReload(held.release);

    expect(conflictDialog()).toBeInTheDocument();
    expect(within(dialog).getByLabelText('설명')).toHaveValue('after-close');
    // 고치지 않은 이름도 옛 값 그대로다
    expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('버전 대시보드');
  });

  /**
   * WD-876 리뷰 후속 — 충돌 창이 떠 있는 동안 자동 새로고침 칸에 틀린 값이 들어가 「내 변경으로 덮어쓰기」가 칸 검증에서 막히면
   * (충돌 창은 그대로) 칸 아래 오류가 생긴다. 이어 「다시 불러오기」로 서버 값을 넣으면 그 오류·aria-invalid 도 함께 지워져야 한다.
   * 충돌 창이 포커스를 가둬 뒤 칸에는 입력이 닿지 않으므로 change 이벤트로 React onChange 를 직접 일으켜 그 상태(칸에 틀린 값)를 만든다.
   */
  it('「다시 불러오기」는 자동 새로고침 칸의 검증 오류도 지운다 (WD-876)', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, { path: LIST, handlers: server.handlers });

    const conflict = await openConflictDialog(user, server);
    // 충돌 창이 떠 있는 동안 설정 창은 접근성 트리에서 숨겨지므로(aria-hidden) id 로 칸을 찾는다
    const input = document.querySelector('#edit-dash-refresh') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1' } });
    expect(input).toHaveValue('1');
    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    // 검증에서 막혀 PUT 이 더 나가지 않고, 칸 아래 오류가 생긴다
    await waitFor(() => expect(document.querySelector('#edit-dash-refresh-error')).not.toBeNull());
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(server.puts).toHaveLength(1);

    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(conflictDialog()).toBeNull());
    // 서버 값(수동 새로고침 = 빈 칸)으로 바뀌고 오류·aria-invalid 가 사라진다
    await waitFor(() => expect(document.querySelector('#edit-dash-refresh-error')).toBeNull());
    expect(input).toHaveValue('');
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('코드 없는 409 는 충돌 창이 아니라 서버 문구 토스트로 안내한다', async () => {
    const server = versionedDashboard();
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: LIST,
      handlers: [
        http.put(API + '/analytics/dashboards/1', () =>
          HttpResponse.json({ status: 409, message: '같은 이름의 대시보드가 이미 있습니다.' }, { status: 409 }),
        ),
        ...server.handlers,
      ],
    });

    const dialog = await openSettings(user, /버전 대시보드/);
    await fill(user, within(dialog).getByLabelText('설명'), 'mine');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await findToast('같은 이름의 대시보드가 이미 있습니다.')).toBeInTheDocument();
    expect(conflictDialog()).toBeNull();
  });
});

/**
 * 대시보드 「공개 대시보드」 스위치 안내(WD-325) — 공유를 켜면 위젯이 쓰는 내 비공개 차트·저장 쿼리가 함께 공개되고, 꺼도 되돌리지 않는다.
 * 설정 창이 서버가 센 개수(share-impact)로 켤 때는 새로 공개될 것을, 끌 때는 계속 공개로 남는 것을 알리는지 확인한다.
 * (새 대시보드 만들기 창의 안내는 DashboardListPage.test.tsx 에 있다.)
 */
describe('대시보드 공유 안내 (WD-325)', () => {
  const impact: DashboardShareImpact = { privateChartCount: 2, privateQueryCount: 1, sharedChartCount: 3, sharedQueryCount: 0 };

  it('비공개 대시보드에서 공개를 켜면 함께 공개될 내 차트·저장 쿼리 개수를 알리고, 저장은 isShared=true 로 간다', async () => {
    const dashboard = createDashboardListItem({ id: 1, name: '비공개 대시보드', isShared: false });
    const impactCapture = captureRequests('GET', '/analytics/dashboards/1/share-impact', () => impact);
    const put = captureRequests('PUT', '/analytics/dashboards/1', () => ({ ...dashboard, isShared: true }));
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: LIST,
      handlers: [
        impactCapture.handler,
        put.handler,
        http.get(API + '/analytics/dashboards/1', () => HttpResponse.json(createDashboard({ ...dashboard, widgets: [] }))),
        http.get(API + '/analytics/dashboards', () => HttpResponse.json(createPageResponse([dashboard]))),
      ],
    });
    const dialog = await openSettings(user, /비공개 대시보드/);
    await waitFor(() => expect(impactCapture.calls).toHaveLength(1));

    // 끈 상태에서는 안내가 없다(비공개 → 비공개)
    expect(within(dialog).queryByTestId('dashboard-share-notice')).not.toBeInTheDocument();

    await user.click(within(dialog).getByLabelText('공개 대시보드'));
    expect((await within(dialog).findByTestId('dashboard-share-notice')).textContent).toBe(
      '이 대시보드의 내 차트 2개·저장 쿼리 1개도 함께 공개됩니다. 앞으로 넣는 내 차트·저장 쿼리도 공개됩니다.',
    );

    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ isShared: true });
  });

  it('공개 대시보드에서 공개를 끄면 계속 공개로 남는 내 차트 개수와 되돌리는 방법을 알린다(0개 쪽은 빼고)', async () => {
    const dashboard = createDashboardListItem({ id: 1, name: '공개 대시보드A', isShared: true });
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: LIST,
      handlers: [
        http.get(API + '/analytics/dashboards/1/share-impact', () => HttpResponse.json(impact)),
        http.get(API + '/analytics/dashboards/1', () => HttpResponse.json(createDashboard({ ...dashboard, widgets: [] }))),
        http.get(API + '/analytics/dashboards', () => HttpResponse.json(createPageResponse([dashboard]))),
      ],
    });
    const dialog = await openSettings(user, /공개 대시보드A/);

    // 켜진 채로는 앞으로 넣는 것도 공개된다고만
    expect((await within(dialog).findByTestId('dashboard-share-notice')).textContent).toBe(
      '이 대시보드에 넣는 내 차트·저장 쿼리도 함께 공개됩니다.',
    );

    await user.click(within(dialog).getByLabelText('공개 대시보드'));
    await waitFor(() =>
      expect(within(dialog).getByTestId('dashboard-share-notice').textContent).toBe(
        '함께 공개된 내 차트 3개는 계속 공개 상태입니다. 차트·저장 쿼리 목록에서 각각 비공개로 바꿀 수 있습니다.',
      ),
    );
  });

  it('개수 조회가 실패해도 설정 창은 쓸 수 있고, 켤 때는 개수 없는 안내로 물러난다', async () => {
    const dashboard = createDashboardListItem({ id: 1, name: '조회 실패 대시보드', isShared: false });
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: LIST,
      handlers: [
        http.get(API + '/analytics/dashboards/1/share-impact', () => HttpResponse.json({ message: '오류' }, { status: 500 })),
        http.get(API + '/analytics/dashboards/1', () => HttpResponse.json(createDashboard({ ...dashboard, widgets: [] }))),
        http.get(API + '/analytics/dashboards', () => HttpResponse.json(createPageResponse([dashboard]))),
      ],
    });
    const dialog = await openSettings(user, /조회 실패 대시보드/);
    await user.click(within(dialog).getByLabelText('공개 대시보드'));
    expect((await within(dialog).findByTestId('dashboard-share-notice')).textContent).toBe(
      '이 대시보드에 넣는 내 차트·저장 쿼리도 함께 공개됩니다.',
    );
  });
});

/**
 * 대시보드 상세 헤더의 「공유 링크 복사」·「PDF로 내보내기」(#99·#522) — 공개 대시보드만 실제로 복사하고 비공개는 안내 토스트만 띄운다.
 * 위젯 0개 대시보드로 그려 차트 렌더 없이 툴바만 본다.
 */
describe('대시보드 상세 — 공유 링크 복사·PDF 내보내기 (#99·#522)', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalClipboard) Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
    else Reflect.deleteProperty(window.navigator, 'clipboard');
  });

  /**
   * navigator.clipboard.writeText 를 가짜로 바꾼다 — 복사 시도 여부와 내용을 본다.
   * userEvent.setup()(화면 렌더가 부른다)이 자기 clipboard 를 달아 두므로 반드시 화면을 그린 뒤에 부른다.
   */
  function mockClipboard() {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } });
    return writeText;
  }

  function renderDetail(isShared: boolean) {
    return renderAnalytics(<DashboardEditorPage />, {
      path: '/analytics/dashboards/1',
      route: '/analytics/dashboards/:id',
      handlers: [
        http.get(API + '/analytics/dashboards/1', () =>
          HttpResponse.json(createDashboard({ id: 1, name: '테스트 대시보드', isShared, widgets: [] })),
        ),
        http.get(API + '/analytics/charts', () => HttpResponse.json(createPageResponse([]))),
      ],
    });
  }

  it('공개 대시보드에서 「공유 링크 복사」를 누르면 현재 주소가 복사되고 성공 토스트가 뜬다', async () => {
    const { user } = renderDetail(true);
    const writeText = mockClipboard();
    expect(await screen.findByRole('heading', { name: '테스트 대시보드' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '공유 링크 복사' }));
    expect(await findToast('대시보드 링크가 복사되었습니다.')).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('/analytics/dashboards/1');
  });

  it('비공개 대시보드에서는 복사 대신 안내 토스트만 뜨고 복사는 시도하지 않는다 (#522, WD-1537)', async () => {
    const { user } = renderDetail(false);
    const writeText = mockClipboard();
    expect(await screen.findByRole('heading', { name: '테스트 대시보드' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '공유 링크 복사' }));
    expect(
      await findToast('이 대시보드는 비공개입니다. 다른 사용자와 공유하려면 목록의 「설정」에서 「공개 대시보드」를 먼저 켜세요.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('대시보드 링크가 복사되었습니다.')).not.toBeInTheDocument();
    await sleep(100);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('「PDF로 내보내기」를 누르면 window.print 가 한 번 불린다', async () => {
    // happy-dom 에는 window.print 가 없어 spyOn 이 안 된다 — 직접 달고 끝나면 되돌린다
    const original = window.print;
    const print = vi.fn();
    window.print = print;
    try {
      const { user } = renderDetail(false);
      await user.click(await screen.findByRole('button', { name: 'PDF로 내보내기' }));
      expect(print).toHaveBeenCalledTimes(1);
      await expectNoToast();
    } finally {
      window.print = original;
    }
  });
});
