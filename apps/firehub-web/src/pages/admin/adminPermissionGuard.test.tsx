/**
 * 관리 화면 권한 가드·상세 게이트 — 권한 조회 실패·오프라인 멈춤·재연결 (E2E admin-permission-load-error·
 * admin-permission-offline·admin-permission-reconnect·admin-detail-permission-offline 을 옮김)
 *
 * 대상은 라우트 가드(AdminOrPermissionRoute)와 관리 상세 게이트(PermissionsReadyGate) 가 권한 조회 상태
 * (실패 / 오프라인으로 멈춤 / 탭 숨김으로 멈춤 / 재조회 중)에 따라 무엇을 그리는가이다.
 * 오프라인·탭 숨김은 브라우저 네트워크를 끊는 것이 아니라 TanStack Query 의 onlineManager·focusManager 상태이므로
 * happy-dom 에서 같은 상태를 그대로 만들 수 있다. E2E(e2e/fixtures/permissions-offline.fixture.ts)는 navigator.onLine·document.visibilityState 를
 * 덮어쓰고 online/offline/visibilitychange 이벤트를 쏴 TanStack 의 이벤트 리스너가 돌게 했지만, 여기서는 onlineManager·focusManager 를 직접 정해
 * 그 이벤트 연결은 건너뛴다(실제 이벤트 경로는 admin-permission-offline.spec.ts 가 @platform 으로 남긴다).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { PERMISSIONS_OFFLINE_MESSAGE } from '@/hooks/useOnlineStatus';

import {
  apiConnectionDetailHandlers,
  expectRequestsStop,
  LOAD,
  openConnection,
  pausePermissionsQuery,
  permissionsServer,
  renderGuardedPage,
  resetConnectionAfterEach,
  roleDetailHandlers,
  roleListHandlers,
  ROLES_WITH_EDITOR,
  setOnline,
  setTabVisible,
  settlePermissions,
  userDetailRolesHandlers,
  userListHandlers,
} from './adminTest.test-helpers';

resetConnectionAfterEach();

/** 사용자 목록 화면의 제목 — 가드가 화면을 열었는지의 기준 */
const usersHeading = () => screen.findByRole('heading', { level: 1, name: '사용자 관리' }, LOAD);
const queryHeading = () => screen.queryByRole('heading', { level: 1, name: '사용자 관리' });

const ROLE_GRANTED = ['role:read', 'role:write', 'role:delete'];
/** 사용자 상세·역할 할당에 필요한 권한 */
const USER_DETAIL_GRANTED = ['user:read', 'user:write', 'role:read', 'role:assign'];

/** 「다시 시도」 버튼이 켜졌는지 기다려 돌려준다 */
async function findEnabledRetry(testId: string) {
  const banner = await screen.findByTestId(testId, {}, LOAD);
  const retry = within(banner).getByRole('button', { name: '다시 시도' });
  await waitFor(() => expect(retry).toBeEnabled());
  return { banner, retry };
}

describe('관리 화면 — ADMIN 권한 조회 실패 안내 (WD-1240)', () => {
  it('역할 목록 — 권한 조회가 실패하면 실패 안내·다시 시도를 보이고, 받으면 「새 역할」이 보인다', async () => {
    const perms = permissionsServer(ROLE_GRANTED, 'fail');
    const { user } = renderGuardedPage('/admin/roles', perms, { admin: true, handlers: roleListHandlers() });

    const { banner, retry } = await findEnabledRetry('screen-permission-error');
    expect(banner).toHaveTextContent('권한 정보를 불러오지 못했습니다');
    // 빈 권한으로 화면을 열지 않는다
    expect(screen.queryByRole('button', { name: '새 역할' })).toBeNull();
    expect(screen.queryByText('편집자')).toBeNull();

    perms.setMode('ok');
    await user.click(retry);
    expect(await screen.findByRole('button', { name: '새 역할' }, LOAD)).toBeVisible();
    expect(await screen.findByText('편집자')).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });

  it('API 연결 상세 — 권한 조회가 실패하면 실패 안내·다시 시도를 보이고, 받으면 「인증 정보 변경」이 보인다', async () => {
    const perms = permissionsServer(['apiconnection:read', 'apiconnection:write'], 'fail');
    const { user } = renderGuardedPage('/admin/api-connections/1', perms, {
      admin: true,
      handlers: apiConnectionDetailHandlers(1),
    });

    const { retry } = await findEnabledRetry('screen-permission-error');
    expect(screen.queryByRole('button', { name: '인증 정보 변경' })).toBeNull();

    perms.setMode('ok');
    await user.click(retry);
    expect(await screen.findByRole('button', { name: '인증 정보 변경' }, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });

  it('역할 목록 — 실패 뒤 오프라인에서 다시 부르면 빈 권한으로 열지 않고 연결 대기 안내를 보이며, 연결되면 열린다', async () => {
    const perms = permissionsServer(ROLE_GRANTED, 'fail');
    const { user } = renderGuardedPage('/admin/roles', perms, { admin: true, handlers: roleListHandlers() });
    const { retry } = await findEnabledRetry('screen-permission-error');

    setOnline(false);
    await user.click(retry);
    expect(await screen.findByTestId('screen-permission-offline')).toBeVisible();
    expect(screen.queryByText('편집자')).toBeNull();
    expect(screen.queryByRole('button', { name: '새 역할' })).toBeNull();

    openConnection(perms);
    expect(await screen.findByRole('button', { name: '새 역할' }, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
  });
});

describe('관리 화면 가드 — 권한 조회 오프라인 멈춤 (WD-1234)', () => {
  it('ADMIN — 권한 조회가 멈춰도 관리 화면을 그대로 연다', async () => {
    const perms = permissionsServer(['user:read'], 'hold');
    const { queryClient } = renderGuardedPage('/admin/users', perms, {
      admin: true,
      retryPermissions: true,
      handlers: userListHandlers(),
    });
    await pausePermissionsQuery(perms);

    expect(await usersHeading()).toBeVisible();
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();

    openConnection(perms);
    // 연결을 되살리면 멈췄던 권한 조회가 다시 나가 성공해야 한다 — 그 뒤에도 골격·오프라인 안내 없이 화면이 그대로여야
    // 「멈춘 동안 열렸던 화면」이 재연결로 깨지지 않았다는 뜻이다(ADMIN 은 멈춘 동안에도 화면이 열려 있어 제목만으로는 재연결을 알 수 없다).
    await waitFor(() => expect(perms.hits()).toBe(2), { timeout: 5000 });
    await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: ['auth', 'me', 'permissions'] })[0]?.state.status).toBe('success'), { timeout: 5000 });
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
    expect(await usersHeading()).toBeVisible();
  });

  it('비 ADMIN — 골격 대신 연결 대기 안내를 보이고, 연결되어 권한을 받으면 화면이 열린다', async () => {
    const perms = permissionsServer(['user:read'], 'hold');
    renderGuardedPage('/admin/users', perms, { retryPermissions: true, handlers: userListHandlers() });
    await pausePermissionsQuery(perms);

    const offline = await screen.findByTestId('screen-permission-offline', {}, LOAD);
    expect(offline).toHaveTextContent(PERMISSIONS_OFFLINE_MESSAGE);
    expect(within(offline).getByRole('status')).toHaveTextContent(PERMISSIONS_OFFLINE_MESSAGE);
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();

    openConnection(perms);
    expect(await usersHeading()).toBeVisible();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
  });

  // WD-1247: 실패 안내를 다시 부르는 동안 유지하는 분기가 오프라인 분기보다 앞서면, 끊긴 채 누른 다시 시도가 연결 대기 안내 대신
  // 「다시 불러오는 중…」에 머문다. 분기 순서(오프라인 먼저)를 고정한다.
  it('비 ADMIN — 권한 조회 실패 뒤 연결이 끊긴 채 다시 시도하면 실패 안내가 아니라 연결 대기 안내를 보인다 (WD-1247)', async () => {
    const perms = permissionsServer(['user:read'], 'fail');
    const { user } = renderGuardedPage('/admin/users', perms, { handlers: userListHandlers() });
    const error = await screen.findByTestId('screen-permission-error', {}, LOAD);

    setOnline(false);
    await user.click(within(error).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('screen-permission-offline')).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();

    // 연결이 돌아오면 멈춘 조회가 다시 나가 권한대로 화면이 열린다
    openConnection(perms);
    expect(await usersHeading()).toBeVisible();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
  });

  it('탭이 숨겨져 재시도가 이미 멈춘 뒤 연결이 끊겨도 골격 대신 연결 대기 안내로 바뀐다 (리뷰 후속)', async () => {
    const perms = permissionsServer(['user:read'], 'hold');
    renderGuardedPage('/admin/users', perms, { retryPermissions: true, handlers: userListHandlers() });
    // 1) 탭 숨김 → 2) 첫 조회 실패 — 온라인이지만 숨김이라 재시도가 멈춘다(골격 유지가 맞다)
    await pausePermissionsQuery(perms, { goOffline: false, beforeDrop: () => setTabVisible(false) });
    expect(await screen.findByTestId('screen-permission-loading', {}, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();

    // 3) 이미 멈춘 채 연결이 끊김 — 쿼리 상태는 그대로지만 연결 대기 안내로 바뀌어야 한다
    setOnline(false);
    const offline = await screen.findByTestId('screen-permission-offline');
    expect(offline).toHaveTextContent(PERMISSIONS_OFFLINE_MESSAGE);
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();

    // 4) 포커스가 돌아와도 오프라인이라 그대로 안내 — 재시도는 비동기로 나가므로 잠시 기다린 뒤 센다
    setTabVisible(true);
    await settlePermissions();
    expect(screen.getByTestId('screen-permission-offline')).toBeVisible();
    expect(perms.hits()).toBe(1);

    // 연결되면 다시 조회해 실제 권한대로 화면이 열린다
    openConnection(perms);
    expect(await usersHeading()).toBeVisible();
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
  });

  // 탭이 숨겨진 채 연결이 돌아오면 재시도는 숨김 때문에 여전히 멈춰 있다 — 그 사이 화면이 골격으로 뒤집히면
  // ADMIN 은 관리 화면이 내려가(작성 중 내용 유실) 비 ADMIN 은 안내가 골격으로 깜빡인다. 포커스가 돌아오면 재조회로 풀린다.
  for (const isAdmin of [false, true]) {
    const who = isAdmin ? 'ADMIN' : '비 ADMIN';
    it(`${who} — 탭이 숨겨진 채 연결이 돌아와도 골격으로 뒤집히지 않고, 포커스가 돌아오면 화면이 열린다 (리뷰 후속)`, async () => {
      const perms = permissionsServer(['user:read'], 'hold');
      renderGuardedPage('/admin/users', perms, { admin: isAdmin, retryPermissions: true, handlers: userListHandlers() });
      await pausePermissionsQuery(perms);
      const pausedView = () =>
        isAdmin ? screen.findByRole('heading', { level: 1, name: '사용자 관리' }, LOAD) : screen.findByTestId('screen-permission-offline', {}, LOAD);
      expect(await pausedView()).toBeVisible();

      setTabVisible(false);
      openConnection(perms);
      await settlePermissions();
      expect(perms.hits()).toBe(1);
      expect(await pausedView()).toBeVisible();
      expect(screen.queryByTestId('screen-permission-loading')).toBeNull();

      setTabVisible(true);
      await waitFor(() => expect(perms.hits()).toBe(2), LOAD);
      expect(await usersHeading()).toBeVisible();
      expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
    });
  }
});

describe('관리 화면 가드 — 오프라인으로 들인 ADMIN 의 화면 유지 (WD-1246)', () => {
  /** ADMIN 으로 권한 조회를 오프라인 멈춤에 둔 채 /admin/users 에 들어가(가드가 들인다) 검색란에 '홍길동' 을 입력한다 */
  async function openUsersOfflineTyped() {
    const perms = permissionsServer(['user:read'], 'hold');
    const view = renderGuardedPage('/admin/users', perms, {
      admin: true,
      retryPermissions: true,
      handlers: userListHandlers(),
    });
    await pausePermissionsQuery(perms);
    const search = await screen.findByPlaceholderText('이름 또는 아이디로 검색...', {}, LOAD);
    await view.user.type(search, '홍길동');
    return { perms, search, user: view.user, queryClient: view.queryClient };
  }

  it('연결 뒤 권한 재조회 동안 골격으로 내리지 않고 입력값을 유지한다', async () => {
    const { perms, search, queryClient } = await openUsersOfflineTyped();

    // 재조회 요청을 붙잡아 둔 채(진행 중) 화면 상태를 본다
    perms.setMode('hold');
    setOnline(true);
    // 붙잡힌 재조회 요청이 실제로 도착한 뒤(= 재조회 중 상태)에만 단언한다 — 그 전에는 다시 그리기 전이라 통과해 버린다
    await waitFor(() => expect(perms.heldCount()).toBe(2));
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    expect(search).toHaveValue('홍길동');
    expect(await usersHeading()).toBeVisible();

    // 응답이 와서 권한을 알게 된 뒤에도 입력값이 남아 있다
    perms.setMode('ok');
    perms.release();
    // 응답이 만든 결과를 기다린다 — 요청 수는 release 전에 이미 2 라 기다릴 것이 못 된다. 권한 쿼리가 성공으로 끝나(재조회 끝) 가드가 그 결과를 받은 뒤에 단언한다
    await waitFor(() => {
      // 키 끝에 사용자·테넌트 id 가 붙으므로 앞부분으로 찾는다
      const state = queryClient.getQueryCache().findAll({ queryKey: ['auth', 'me', 'permissions'] })[0]?.state;
      expect(state?.status).toBe('success');
      expect(state?.fetchStatus).toBe('idle');
    }, LOAD);
    expect(perms.hits()).toBe(2);
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    expect(search).toHaveValue('홍길동');
  });

  it('연결 뒤 재조회가 실패하면 화면을 유지하고 얇은 배너로 알리며, 다시 시도로 받으면 배너가 사라진다', async () => {
    const { perms, search, user } = await openUsersOfflineTyped();

    perms.setMode('fail');
    setOnline(true);
    const { banner, retry } = await findEnabledRetry('screen-permission-error-banner');
    expect(banner).toHaveTextContent('권한 정보를 불러오지 못했습니다');
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
    expect(await usersHeading()).toBeVisible();
    expect(search).toHaveValue('홍길동');

    perms.setMode('ok');
    await user.click(retry);
    await waitFor(() => expect(screen.queryByTestId('screen-permission-error-banner')).toBeNull());
    expect(search).toHaveValue('홍길동');
  });

  it('실패 뒤 오프라인에서 다시 시도하면 화면을 유지하고 연결 대기 배너를 보인다', async () => {
    const { perms, search, user } = await openUsersOfflineTyped();

    perms.setMode('fail');
    setOnline(true);
    const { banner: errorBanner, retry } = await findEnabledRetry('screen-permission-error-banner');

    setOnline(false);
    await user.click(retry);
    const offlineBanner = await screen.findByTestId('screen-permission-offline-banner');
    expect(offlineBanner).toHaveTextContent(PERMISSIONS_OFFLINE_MESSAGE);
    expect(screen.queryByTestId('screen-permission-offline')).toBeNull();
    expect(errorBanner).not.toBeInTheDocument();
    expect(search).toHaveValue('홍길동');
  });

  // WD-1246 리뷰 후속: 다른 권한 코드의 가드로 옮기면 래치가 풀려야 한다 — 남아 있으면 같은 화면으로 돌아왔을 때
  // 들이지 않은 실패 상태인데도 화면+얇은 배너가 되살아난다(전체 실패 안내여야 한다).
  it('실패 뒤 다른 권한 화면을 거쳐 돌아오면 화면을 되살리지 않고 전체 실패 안내를 보인다', async () => {
    const { perms } = await openUsersOfflineTyped();

    perms.setMode('fail');
    setOnline(true);
    await findEnabledRetry('screen-permission-error-banner');

    // 다른 권한 코드(role:read)의 형제 가드로 클라이언트 이동 — 라우터는 가드를 리마운트하지 않는다
    navigateClientSide('/admin/roles');
    expect(await screen.findByTestId('screen-permission-error')).toBeVisible();

    // 같은 화면으로 돌아와도 래치가 되살아나지 않는다 — 전체 실패 안내, 얇은 배너·화면 없음
    navigateClientSide('/admin/users');
    expect(await screen.findByTestId('screen-permission-error')).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error-banner')).toBeNull();
    expect(queryHeading()).toBeNull();
  });

  it('파이프라인 만들기(/pipelines/new)도 재조회 실패 시 입력을 유지하고 얇은 배너로 알린다', async () => {
    const perms = permissionsServer(['pipeline:write'], 'hold');
    const { user } = renderGuardedPage('/pipelines/new', perms, {
      admin: true,
      retryPermissions: true,
      handlers: [
        http.get('/api/v1/datasets', () =>
          HttpResponse.json({ content: [], page: 0, size: 1000, totalElements: 0, totalPages: 0 }),
        ),
      ],
    });
    await pausePermissionsQuery(perms);
    const name = await screen.findByRole('textbox', { name: '파이프라인 이름' }, LOAD);
    await user.type(name, '야간 적재');

    perms.setMode('fail');
    setOnline(true);
    await findEnabledRetry('screen-permission-error-banner');
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
    expect(name).toHaveValue('야간 적재');
  });

  // 상세 화면은 게이트(PermissionsReadyGate)가 권한을 안 뒤에만 그린다 — 들인 뒤 실패하면 빈 권한으로 그리지 않고(읽기 전용 고정 방지)
  // 가드의 얇은 배너만 보이며, 다시 시도로 받으면 역할 할당이 켜진 상세가 그려진다. 연결 대기 안내가 두 번 보이지 않는다.
  it('사용자 상세 — 들인 뒤 재조회가 실패하면 빈 권한으로 그리지 않고 배너만 보이며, 받으면 역할 할당이 켜진다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'hold');
    const { user } = renderGuardedPage('/admin/users/1', perms, {
      admin: true,
      retryPermissions: true,
      handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR),
    });
    await pausePermissionsQuery(perms);
    expect(await screen.findByTestId('detail-permission-offline', {}, LOAD)).toBeVisible();

    perms.setMode('fail');
    setOnline(true);
    const { retry } = await findEnabledRetry('screen-permission-error-banner');
    expect(screen.queryByRole('checkbox', { name: /EDITOR/ })).toBeNull();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();

    // 실패 뒤 오프라인 재시도 — 가드 배너 하나만, 게이트의 연결 대기 안내는 겹치지 않는다
    setOnline(false);
    await user.click(retry);
    expect(await screen.findByTestId('screen-permission-offline-banner')).toBeVisible();
    expect(screen.queryByTestId('detail-permission-offline')).toBeNull();

    openConnection(perms);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled(), LOAD);
    expect(screen.queryByTestId('screen-permission-offline-banner')).toBeNull();
    expect(screen.queryByTestId('screen-permission-error-banner')).toBeNull();
  });
});

describe('관리 상세 — 권한 조회 오프라인 멈춤 (WD-1238)', () => {
  /** 역할 목록 — 시스템 USER 는 기본 역할이라 항상 잠겨 있어(WD-1197) 「켜졌는가」 판정에 쓸 수 없다. 사용자 정의 EDITOR 의 체크박스로 본다 */
  const editor = () => screen.queryByRole('checkbox', { name: /EDITOR/ });

  it('사용자 상세 — 멈춘 동안 연결 대기 안내, 연결되어 권한을 받으면 역할 할당이 켜진다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'hold');
    renderGuardedPage('/admin/users/1', perms, {
      admin: true,
      retryPermissions: true,
      handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR),
    });
    await pausePermissionsQuery(perms);

    const notice = await screen.findByTestId('detail-permission-offline', {}, LOAD);
    expect(notice).toHaveTextContent(PERMISSIONS_OFFLINE_MESSAGE);
    expect(editor()).toBeNull();

    openConnection(perms);
    const box = await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD);
    expect(box).toBeEnabled();
    expect(screen.getByRole('button', { name: '역할 저장' })).toBeVisible();
    expect(screen.queryByTestId('detail-permission-offline')).toBeNull();
  });

  it('사용자 상세 — 온라인에서 권한 응답이 늦으면 권한을 받은 뒤에 그린다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'hold');
    renderGuardedPage('/admin/users/1', perms, { admin: true, handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR) });

    // 온라인 로딩은 라우트 가드의 골격이 먼저 받는다 — 상세(게이트)의 골격은 가드가 멈춤 중 ADMIN 을 들인 경우의 방어선이다
    expect(await screen.findByTestId('screen-permission-loading', {}, LOAD)).toBeVisible();
    expect(screen.queryByTestId('detail-permission-offline')).toBeNull();
    expect(editor()).toBeNull();

    perms.setMode('ok');
    perms.release();
    expect(await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD)).toBeEnabled();
  });

  it('역할 상세 — 멈춘 동안 연결 대기 안내, 연결되어 권한을 받으면 권한 편집이 켜진다', async () => {
    const perms = permissionsServer(['role:read', 'role:write', 'permission:read'], 'hold');
    renderGuardedPage('/admin/roles/3', perms, {
      admin: true,
      retryPermissions: true,
      handlers: [
        ...roleDetailHandlers(3, false),
        http.get('/api/v1/roles/3/clearance', () =>
          HttpResponse.json({ roleId: 3, securityLevelId: 2, userCount: 14, fixed: false }),
        ),
        http.get('/api/v1/security-levels', () => HttpResponse.json([])),
        http.get('/api/v1/security-levels/usage', () => HttpResponse.json([])),
        http.get('/api/v1/security-levels/my-clearance', () => HttpResponse.json({ rank: 4 })),
      ],
    });
    await pausePermissionsQuery(perms);

    expect(await screen.findByTestId('detail-permission-offline', {}, LOAD)).toBeVisible();
    expect(screen.queryByRole('button', { name: '권한 저장' })).toBeNull();

    openConnection(perms);
    expect(await screen.findByRole('button', { name: '권한 저장' }, LOAD)).toBeVisible();
    // 첫 권한(DATASET_READ, id 1)의 체크박스 — 권한 편집 영역의 것만 집는다
    expect(screen.getByRole('checkbox', { name: 'DATASET_READ' })).toBeEnabled();
    expect(screen.queryByTestId('detail-permission-offline')).toBeNull();
  });

  it('사용자 상세 — 권한 조회가 실패하면 다시 시도를 주고, 요청이 끝없이 이어지지 않으며, 다시 받으면 역할 할당이 켜진다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'fail');
    const { user } = renderGuardedPage('/admin/users/1', perms, {
      admin: true,
      handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR),
    });

    const { retry } = await findEnabledRetry('screen-permission-error');
    expect(editor()).toBeNull();
    // 실패 뒤 요청이 끝없이 이어지지 않는다 — 요청 수가 멎은 뒤 시간을 두어도 더 늘지 않는다.
    // 예전에는 가드 골격 ↔ 화면이 번갈아 그려지며 몇 초 만에 수십 번 요청했다. 끝없음은 시간을 두고서만 볼 수 있다.
    await expectRequestsStop(perms);

    perms.setMode('ok');
    await user.click(retry);
    expect(await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD)).toBeEnabled();
    expect(screen.getByRole('button', { name: '역할 저장' })).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });

  it('사용자 상세 — 다시 시도가 도는 동안 버튼이 꺼지고, 또 실패하면 다시 켜진다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'fail');
    const { user } = renderGuardedPage('/admin/users/1', perms, {
      admin: true,
      handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR),
    });
    const { banner, retry } = await findEnabledRetry('screen-permission-error');

    // 「다시 시도」 요청만 붙잡았다가 다시 실패시킨다 — 붙잡는 모드에서 풀 때 500 으로 응답하게 fail 로 돌려 둔다
    perms.setMode('hold');
    await user.click(retry);
    expect(await within(banner).findByRole('button', { name: '다시 불러오는 중…' })).toBeDisabled();

    perms.setMode('fail');
    perms.release();
    await waitFor(() => expect(within(banner).getByRole('button', { name: '다시 시도' })).toBeEnabled());
    expect(editor()).toBeNull();
  });

  it('사용자 상세 — 실패 뒤 오프라인에서 다시 부르면 실패 안내 대신 연결 대기 안내를 보인다', async () => {
    const perms = permissionsServer(USER_DETAIL_GRANTED, 'fail');
    const { user } = renderGuardedPage('/admin/users/1', perms, {
      admin: true,
      handlers: userDetailRolesHandlers(1, ROLES_WITH_EDITOR),
    });
    const { retry } = await findEnabledRetry('screen-permission-error');

    setOnline(false);
    await user.click(retry);
    expect(await screen.findByTestId('screen-permission-offline')).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });
});

/** 라우터 안에서 주소만 바꾸는 클라이언트 이동 — 페이지를 다시 읽지 않는다(라우터는 popstate 로 새 주소를 따른다) */
function navigateClientSide(path: string) {
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
