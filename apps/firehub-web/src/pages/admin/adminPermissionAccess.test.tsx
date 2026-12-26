/**
 * 관리 화면 권한 기반 접근 (E2E admin-permission-access, WD-121 을 옮김)
 *
 * 관리 화면은 예전에 역할 이름(ADMIN)으로만 열려, 역할에 user:read·role:read·audit:read 를 줘도 웹에서 아무 효과가 없었고
 * 「자동화 > API 연결」은 모두에게 보이는데 누르면 말없이 홈으로 튕겼다. 이제 화면·메뉴는 화면별 권한 코드(ADMIN 은 전부)로,
 * 화면 안 추가·수정·삭제 버튼은 서버가 막는 권한 코드로만 노출하고, 권한 없는 직접 URL 은 레이아웃 안 안내를 보인다.
 *
 * 기본 사용자는 USER 역할(비 ADMIN)이고, 권한 코드는 각 시험이 renderPage 의 permissions 로 준다.
 * (사이드바 클릭 이동·로그아웃 뒤 사용자 전환은 E2E 에 남겼다 — admin-permission-access.spec.ts)
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type JsonBodyType } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderPage } from '@/test/renderPage';

import { createRole, createUserDetail } from '../../../e2e/factories/auth.factory';
import { createAdminUserDetail } from '../../../e2e/factories/auth.factory';
import { expectNoRequest } from './adminShared.test-helpers';
import {
  ADMIN_ROLES,
  adminErrorBody,
  apiConnectionDetailHandlers,
  apiConnectionListHandlers,
  auditLogHandlers,
  LOAD,
  permissionsServer,
  renderGuardedPage,
  roleClearanceHandlers,
  roleDetailHandlers,
  roleListHandlers,
  ROLES_WITH_EDITOR,
  securityLevelHandlers,
  settlePermissions,
  userDetailRolesHandlers,
  userListHandlers,
} from './adminTest.test-helpers';

const FORBIDDEN_MESSAGE = '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
const ADMIN_ROLE_LOCK_HINT = '시스템 ADMIN 역할은 ADMIN 만 부여하거나 회수할 수 있습니다';

/** 사이드바(navigation) 안의 메뉴 링크 — 본문에 같은 이름의 링크가 있어도 메뉴만 찾는다. */
const sidebarLinks = (name: string) =>
  screen.queryAllByRole('link', { name }).filter((a) => a.closest('nav') !== null);

/** GET 요청 경로를 세는 핸들러 — 「요청 자체를 보내지 않는다」를 확인한다 */
function counted(path: string, body: JsonBodyType) {
  const hits: string[] = [];
  return {
    hits,
    handler: http.get(path, () => {
      hits.push(path);
      return HttpResponse.json(body);
    }),
  };
}

/** 본문 JSON 을 모으는 쓰기 핸들러 */
function captured(method: 'put' | 'post', path: string, status = 200, responseBody: JsonBodyType = {}) {
  const bodies: unknown[] = [];
  return {
    bodies,
    handler: http[method](path, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(responseBody, { status });
    }),
  };
}

/** 직접 URL 로 들어왔을 때: 홈으로 튕기지 않고(URL 유지) 레이아웃 안에서 권한 안내, 화면 제목은 없다. */
async function expectForbidden(location: () => string, path: string, heading: string) {
  expect(await screen.findByTestId('screen-forbidden', {}, LOAD)).toHaveTextContent(FORBIDDEN_MESSAGE);
  expect(location()).toBe(path);
  // 권한 안내(새 화면)를 위에서 먼저 기다렸으므로 화면 제목 부재는 동기로 본다 — location() 은 렌더 전에 바뀐다(WD-1659·WD-1663)
  expect(screen.queryByRole('heading', { level: 1, name: heading })).toBeNull();
  // 레이아웃 안 — 사이드바가 함께 그려져 있다.
  expect(sidebarLinks('홈').length).toBeGreaterThan(0);
}

describe('사용자 관리 — user:read', () => {
  it('user:read 만 있으면 메뉴가 보이고 목록이 열리지만 멤버 추가 진입점은 없다', async () => {
    renderPage('/admin/users', { permissions: ['user:read'], handlers: userListHandlers() });

    expect(await screen.findByRole('heading', { level: 1, name: '사용자 관리' }, LOAD)).toBeVisible();
    expect(await screen.findByRole('link', { name: '사용자 1' })).toBeVisible();
    expect(sidebarLinks('사용자 관리')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '멤버 추가' })).toBeNull();
  });

  it('user:read 만 있으면 상세가 열리지만 쓰기 진입점은 없고 역할 목록(role:read)을 읽지 않는다', async () => {
    // 역할 할당 권한이 없으면 역할 목록(GET /roles, role:read)을 읽지 않아야 한다 — 읽으면 403 으로 상세가 안 열렸다.
    const roles = counted('/api/v1/roles', []);
    renderPage('/admin/users/5', {
      permissions: ['user:read'],
      handlers: [roles.handler, ...userDetailRolesHandlers(5).slice(0, 1)],
    });

    expect(await screen.findByRole('heading', { level: 1, name: '사용자 상세' }, LOAD)).toBeVisible();
    expect(await screen.findByText('user5', { exact: true })).toBeVisible();
    // 역할은 읽기 전용 목록으로 — 응답의 역할 이름이 그대로 보인다.
    expect(screen.getByRole('list', { name: '보유 역할' })).toHaveTextContent(/^USER$/);
    expect(screen.queryByRole('button', { name: '역할 저장' })).toBeNull();
    expect(screen.queryByRole('switch', { name: '이 워크스페이스에서 활성' })).toBeNull();
    expect(screen.queryByRole('button', { name: '제거' })).toBeNull();
    await expectNoRequest(roles.hits);
  });

  it('user:write 가 있으면 목록에 멤버 추가가 보인다', async () => {
    renderPage('/admin/users', {
      permissions: ['user:read', 'user:write', 'role:assign', 'role:read'],
      handlers: [...userListHandlers(), http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR))],
    });

    expect(await screen.findByRole('link', { name: '사용자 1' }, LOAD)).toBeVisible();
    expect(screen.getAllByRole('button', { name: '멤버 추가' })).toHaveLength(1);
  });

  it('user:write·role:assign·role:read 가 있으면 상세에 쓰기 진입점이 보이고 역할 저장이 PUT 된다', async () => {
    const put = captured('put', '/api/v1/users/5/roles');
    const { user } = renderPage('/admin/users/5', {
      permissions: ['user:read', 'user:write', 'role:assign', 'role:read'],
      handlers: [put.handler, ...userDetailRolesHandlers(5, ROLES_WITH_EDITOR)],
    });

    expect(await screen.findByRole('switch', { name: '이 워크스페이스에서 활성' }, LOAD)).toBeVisible();
    expect(screen.getByRole('button', { name: '제거' })).toBeVisible();
    // 위임받은 역할 관리자(비 ADMIN)는 시스템 ADMIN 역할을 붙일 수 없다(WD-116) — 잠금과 이유가 함께 보인다.
    expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeDisabled();
    expect(screen.getByText(ADMIN_ROLE_LOCK_HINT)).toBeVisible();
    // 사용자 정의 역할은 고를 수 있고, 저장하면 그대로 PUT 된다.
    await user.click(screen.getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.bodies).toEqual([{ roleIds: [1, 3], expectedRoleIds: [1] }]));
  });

  it('비 ADMIN 은 대상이 가진 시스템 ADMIN 역할도 뗄 수 없다', async () => {
    renderPage('/admin/users/6', {
      permissions: ['user:read', 'role:assign', 'role:read'],
      handlers: [
        http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR)),
        http.get('/api/v1/users/6', () =>
          HttpResponse.json(
            createUserDetail({
              id: 6,
              username: 'user6',
              roles: [createRole(), createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자' })],
            }),
          ),
        ),
      ],
    });

    const adminRole = await screen.findByRole('checkbox', { name: /ADMIN/ }, LOAD);
    expect(adminRole).toBeChecked();
    expect(adminRole).toBeDisabled();
    expect(screen.getByText(ADMIN_ROLE_LOCK_HINT)).toBeVisible();
    expect(screen.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled();
  });

  it('멤버 관리만 위임받은 비 ADMIN 은 ADMIN 멤버를 정지·제거할 수 없다 — 잠금과 이유가 보인다 (WD-277)', async () => {
    const { user } = renderPage('/admin/users/6', {
      permissions: ['user:read', 'user:write'],
      handlers: [
        http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR)),
        http.get('/api/v1/users/6', () =>
          HttpResponse.json(
            createUserDetail({
              id: 6,
              username: 'user6',
              roles: [createRole(), createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true })],
            }),
          ),
        ),
      ],
    });

    expect(await screen.findByRole('button', { name: '제거' }, LOAD)).toBeDisabled();
    expect(screen.getByRole('switch', { name: '이 워크스페이스에서 활성' })).toBeDisabled();
    expect(screen.getByTestId('suspend-lock-trigger')).toHaveAccessibleName(
      '시스템 ADMIN 역할을 가진 멤버는 ADMIN 만 정지할 수 있습니다',
    );
    await user.tab();
    screen.getByTestId('remove-lock-trigger').focus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '시스템 ADMIN 역할을 가진 멤버는 ADMIN 만 제거할 수 있습니다',
    );
  });

  it('멤버 관리 위임자도 ADMIN 이 아닌 멤버는 그대로 정지·제거할 수 있다(대조군, WD-277)', async () => {
    renderPage('/admin/users/5', {
      permissions: ['user:read', 'user:write'],
      handlers: userDetailRolesHandlers(5),
    });

    expect(await screen.findByRole('button', { name: '제거' }, LOAD)).toBeEnabled();
    expect(screen.getByRole('switch', { name: '이 워크스페이스에서 활성' })).toBeEnabled();
  });

  it('ADMIN 은 사용자 상세에서 시스템 ADMIN 역할을 그대로 고를 수 있다(대조군)', async () => {
    const put = captured('put', '/api/v1/users/5/roles');
    const { user } = renderPage('/admin/users/5', {
      user: createAdminUserDetail(),
      roles: ADMIN_ROLES,
      permissions: ['user:read', 'user:write', 'role:assign', 'role:read'],
      handlers: [put.handler, ...userDetailRolesHandlers(5, ROLES_WITH_EDITOR)],
    });

    const adminRole = await screen.findByRole('checkbox', { name: /ADMIN/ }, LOAD);
    expect(adminRole).toBeEnabled();
    expect(screen.queryByText(ADMIN_ROLE_LOCK_HINT)).toBeNull();
    await user.click(adminRole);
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.bodies).toEqual([{ roleIds: [1, 2], expectedRoleIds: [1] }]));
  });

  it('비 ADMIN 의 멤버 추가 창에서도 시스템 ADMIN 역할은 잠겨 있다', async () => {
    const post = captured('post', '/api/v1/users', 201, { userId: 9, created: true });
    const { user } = renderPage('/admin/users', {
      permissions: ['user:read', 'user:write', 'role:assign', 'role:read'],
      handlers: [
        post.handler,
        ...userListHandlers(),
        http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR)),
        // 부여할 수 없는 역할 목록(멤버 추가 창이 role:assign 이면 부른다) — 잠글 역할 없음
        http.get('/api/v1/roles/grant-blocked', () => HttpResponse.json([])),
      ],
    });

    await user.click(await screen.findByRole('button', { name: '멤버 추가' }, LOAD));
    const dialog = await screen.findByRole('dialog', { name: '멤버 추가' });
    expect(await within(dialog).findByRole('checkbox', { name: /ADMIN/ })).toBeDisabled();
    expect(within(dialog).getByText(ADMIN_ROLE_LOCK_HINT)).toBeVisible();
    await user.type(within(dialog).getByLabelText(/이메일/), 'n@acme.io');
    await user.type(within(dialog).getByLabelText(/이름/), 'N');
    await user.click(within(dialog).getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({ roleIds: [3] });
  });

  it('role:assign 은 있지만 role:read 가 없으면 사용자 상세의 역할은 읽기 전용이고 역할 목록을 읽지 않는다', async () => {
    const roles = counted('/api/v1/roles', ROLES_WITH_EDITOR);
    renderPage('/admin/users/5', {
      permissions: ['user:read', 'role:assign'],
      handlers: [roles.handler, ...userDetailRolesHandlers(5).slice(0, 1)],
    });

    expect(await screen.findByRole('heading', { level: 1, name: '사용자 상세' }, LOAD)).toBeVisible();
    expect(await screen.findByRole('list', { name: '보유 역할' })).toHaveTextContent(/^USER$/);
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '역할 저장' })).toBeNull();
    await expectNoRequest(roles.hits);
  });

  it('user:write 만 있고 role:read 가 없으면 멤버 추가 창이 역할 목록을 읽지 않고 오류도 보이지 않는다', async () => {
    const roles = counted('/api/v1/roles', []);
    const post = captured('post', '/api/v1/users', 201, { userId: 9, created: true });
    const { user } = renderPage('/admin/users', {
      permissions: ['user:read', 'user:write'],
      handlers: [roles.handler, post.handler, ...userListHandlers()],
    });

    await user.click(await screen.findByRole('button', { name: '멤버 추가' }, LOAD));
    const dialog = await screen.findByRole('dialog', { name: '멤버 추가' });
    expect(within(dialog).getByText('역할 지정 권한이 없어 USER 역할로만 추가됩니다')).toBeVisible();
    await user.type(within(dialog).getByLabelText(/이메일/), 'n@acme.io');
    await user.type(within(dialog).getByLabelText(/이름/), 'N');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({ roleIds: [] });
    // 권한 상태를 「불러오지 못했습니다」 오류로 그리지 않는다 — 확실히 403 일 요청 자체를 보내지 않는다.
    expect(screen.queryByText('역할 목록을 불러오지 못했습니다', { exact: false })).toBeNull();
    await expectNoRequest(roles.hits);
  });

  it('user:read 가 없으면 메뉴가 없고 직접 URL 은 권한 안내를 보인다', async () => {
    // 대조: 다른 관리 권한(role:read)은 있어 「관리」 그룹 자체는 그려진다 — 「사용자 관리」 항목만 빠져야 한다.
    const users = counted('/api/v1/users', { content: [] });
    const { location } = renderPage('/admin/users', { permissions: ['role:read'], handlers: [users.handler] });

    await expectForbidden(location, '/admin/users', '사용자 관리');
    expect(sidebarLinks('역할 관리')).toHaveLength(1);
    expect(sidebarLinks('사용자 관리')).toHaveLength(0);
    // 화면을 그리지 않으므로 목록 요청도 보내지 않는다.
    await expectNoRequest(users.hits);
  });
});

describe('역할 관리 — role:read', () => {
  const CLEARANCE_CARD = 'role-clearance-card';

  it('role:read 만 있으면 목록에 편집 진입점이 없고, 상세는 가진 권한만 읽기 전용으로 보인다', async () => {
    // 전체 권한 목록(GET /permissions)은 permission:read — 없으면 읽지 않아야 한다(읽으면 403 으로 상세가 안 열렸다).
    const catalog = counted('/api/v1/permissions', []);
    const { user } = renderPage('/admin/roles', {
      permissions: ['role:read'],
      handlers: [
        catalog.handler,
        // 열람 등급(내부)은 목록 기본 응답(공개)보다 앞에 둬 이긴다 — E2E 에서도 나중에 등록한 모킹이 이겼다
        ...roleClearanceHandlers(),
        ...roleListHandlers(),
        ...roleDetailHandlers(3, false).slice(0, 1),
        ...securityLevelHandlers(),
      ],
    });

    expect(await screen.findByRole('cell', { name: 'EDITOR' }, LOAD)).toBeVisible();
    expect(sidebarLinks('역할 관리')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '새 역할' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'EDITOR 역할 삭제' })).toBeNull();

    await user.click(screen.getByRole('cell', { name: 'EDITOR' }));
    expect(await screen.findByRole('heading', { level: 1, name: '역할 상세' }, LOAD)).toBeVisible();
    const name = await screen.findByLabelText('역할 이름');
    expect(name).toHaveValue('EDITOR');
    expect(name).toBeDisabled();
    // WD-817: role:write 가 없어 칸이 잠겼으니 필수 표시(*·aria-required)·규칙 안내를 보이지 않는다.
    expect(document.querySelector('label[for="role-name"]')).toHaveTextContent(/^역할 이름$/);
    expect(document.querySelector('#role-name')).not.toHaveAttribute('aria-required', 'true');
    expect(document.querySelector('#role-name-desc')).toBeNull();
    // 이 역할이 가진 권한(응답의 2개)만, 체크된 채 잠겨 있다.
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).toBeChecked(), LOAD);
    expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).toBeDisabled();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    const card = await screen.findByTestId(CLEARANCE_CARD);
    await waitFor(() => expect(within(card).getByRole('radio', { name: /내부/ })).toBeChecked(), LOAD);
    expect(within(card).getByRole('radio', { name: /내부/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '권한 저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    await expectNoRequest(catalog.hits);
  });

  it('role:write·role:delete 가 있으면 목록에 새 역할·삭제가 보인다', async () => {
    renderPage('/admin/roles', {
      permissions: ['role:read', 'role:write', 'role:delete', 'permission:read'],
      handlers: roleListHandlers(),
    });

    expect(await screen.findByRole('cell', { name: 'EDITOR' }, LOAD)).toBeVisible();
    expect(screen.getAllByRole('button', { name: '새 역할' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'EDITOR 역할 삭제' })).toHaveLength(1);
  });

  /** 역할 3 상세를 권한 코드 granted 로 연다 — 열람 등급·보안 등급·권한 목록 모킹 포함 */
  function openRole3(granted: string[], extra: Parameters<typeof renderPage>[1] = {}) {
    return renderPage('/admin/roles/3', {
      permissions: granted,
      ...extra,
      handlers: [...(extra.handlers ?? []), ...roleDetailHandlers(3, false), ...securityLevelHandlers(), ...roleClearanceHandlers()],
    });
  }

  it('role:write·permission:read 가 있으면 편집 진입점이 보이고 권한 저장이 PUT 된다', async () => {
    // 호출자는 역할 3 의 권한(DATASET_READ·DATASET_WRITE)과 PIPELINE_READ 를 갖고 ADMIN_ACCESS 는 없다 — 역할은 범위 안이라
    // 편집할 수 있지만(WD-285), 자기에게 없는 권한은 역할에 붙일 수 없다(WD-116).
    const put = captured('put', '/api/v1/roles/3/permissions');
    const { user } = openRole3(
      ['role:read', 'role:write', 'role:delete', 'permission:read', 'DATASET_READ', 'DATASET_WRITE', 'PIPELINE_READ'],
      { handlers: [put.handler] },
    );

    expect(await screen.findByLabelText(/역할 이름/, {}, LOAD)).toBeEnabled();
    // 전체 목록(5개)이 보인다.
    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5));
    // 갖지 않은 권한(ADMIN_ACCESS)은 추가할 수 없게 잠기고 이유가 보인다. 역할에 붙은 권한은 뺄 수 있다.
    expect(screen.getByRole('checkbox', { name: 'ADMIN_ACCESS' })).toBeDisabled();
    expect(screen.getByText('자신에게 없는 권한은 추가할 수 없습니다')).toBeVisible();
    expect(screen.queryByText('자신에게 없는 권한을 가진 역할이라 권한을 바꿀 수 없습니다')).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'DATASET_READ' })).toBeEnabled();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('checkbox', { name: 'DATASET_WRITE' }));
    expect(within(await screen.findByTestId('role-clearance-card')).getByRole('button', { name: '저장' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await waitFor(() => expect(put.bodies).toEqual([{ permissionIds: [1, 3], expectedPermissionIds: [1, 2] }]));
  });

  it('자신에게 없는 권한을 가진 역할은 권한 체크박스·저장이 모두 잠기고 이유가 보인다(WD-285)', async () => {
    // 역할 3 은 DATASET_READ·DATASET_WRITE 를 갖는데 호출자에게는 DATASET_WRITE 가 없다 — 서버는 이 역할의 권한 추가·제거를 모두 403 으로 막는다.
    const put = captured('put', '/api/v1/roles/3/permissions');
    openRole3(['role:read', 'role:write', 'permission:read', 'DATASET_READ', 'PIPELINE_READ'], { handlers: [put.handler] });

    await waitFor(() => expect(screen.getAllByRole('checkbox')).toHaveLength(5), LOAD);
    expect(screen.getByText('자신에게 없는 권한을 가진 역할이라 권한을 바꿀 수 없습니다')).toBeVisible();
    // 붙어 있는 권한은 체크된 채, 호출자가 가진 PIPELINE_READ 도 잠기고 잠금 이유를 가리킨다. 추가 잠금 문구와 겹쳐 보이지 않는다.
    for (const name of ['DATASET_READ', 'DATASET_WRITE', 'PIPELINE_READ', 'ADMIN_ACCESS']) {
      expect(screen.getByRole('checkbox', { name })).toBeDisabled();
    }
    expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).toHaveAttribute(
      'aria-describedby',
      'perm-2-desc perm-scope-lock-hint',
    );
    // 설명(WD-1068)과 잠금 이유가 함께 접근 설명으로 읽힌다
    expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).toHaveAccessibleDescription(
      '데이터셋 수정 자신에게 없는 권한을 가진 역할이라 권한을 바꿀 수 없습니다',
    );
    expect(screen.queryByText('자신에게 없는 권한은 추가할 수 없습니다')).toBeNull();
    expect(screen.getByRole('button', { name: '권한 저장' })).toBeDisabled();
    await settlePermissions(); // 늦게 나가는 PUT 까지 기다린 뒤 센다
    expect(put.bodies).toHaveLength(0);
  });

  it('자신에게 없는 권한을 가진 역할은 열람 등급 라디오도 잠기고 이유가 보이며 저장 버튼이 없다(WD-444)', async () => {
    // 역할 3 은 DATASET_WRITE 를 갖는데 호출자에게는 없다 — 서버는 이 역할의 등급 변경을 403 ROLE_CLEARANCE_BEYOND_SCOPE 로 막는다.
    // 권한 목록(permission:read) 없이 role:write 만 있어도 등급 카드는 편집 대상이라, 판정은 역할이 가진 권한만으로 한다.
    const preview = captured('post', '/api/v1/roles/3/clearance/preview');
    const put = captured('put', '/api/v1/roles/3/clearance');
    openRole3(['role:read', 'role:write', 'DATASET_READ'], { handlers: [preview.handler, put.handler] });

    const card = await screen.findByTestId('role-clearance-card', {}, LOAD);
    expect(
      await within(card).findByText('자신에게 없는 권한을 가진 역할이라 열람 등급을 바꿀 수 없습니다'),
    ).toBeVisible();
    // 잠금 이유는 각 라디오에만 잇고 그룹에는 두지 않는다 — 두 번 읽히지 않게(WD-1068 리뷰 후속)
    const group = within(card).getByRole('radiogroup', { name: '데이터 열람 등급' });
    expect(group).not.toHaveAttribute('aria-describedby');
    for (const name of ['공개', '내부', '민감', '기밀']) {
      expect(within(card).getByRole('radio', { name })).toBeDisabled();
    }
    expect(within(card).getByRole('radio', { name: '내부' })).toBeChecked();
    // 라디오에 바로 닿아도 등급 설명 뒤에 잠금 이유가 함께 읽힌다(WD-1068 — 권한 체크박스와 같은 순서)
    expect(within(card).getByRole('radio', { name: '내부' })).toHaveAccessibleDescription(
      /자신에게 없는 권한을 가진 역할이라 열람 등급을 바꿀 수 없습니다$/,
    );
    expect(within(card).queryByRole('button', { name: '저장' })).toBeNull();
    await settlePermissions(); // 늦게 나가는 요청까지 기다린 뒤 센다
    expect(preview.bodies).toHaveLength(0);
    expect(put.bodies).toHaveLength(0);
  });

  it('범위 안 역할의 열람 등급은 그대로 고르고 저장할 수 있다(WD-444 대조군)', async () => {
    // 역할 3 의 권한(DATASET_READ·DATASET_WRITE)을 호출자가 모두 가진다 — 잠금 문구 없이 저장된다.
    const preview = captured('post', '/api/v1/roles/3/clearance/preview', 200, {
      callerLostDatasetCount: 0,
      topLevelRoleCountAfter: 1,
      roleUserCount: 14,
    });
    const put = captured('put', '/api/v1/roles/3/clearance');
    const { user } = openRole3(['role:read', 'role:write', 'DATASET_READ', 'DATASET_WRITE'], {
      handlers: [preview.handler, put.handler],
    });

    const card = await screen.findByTestId('role-clearance-card', {}, LOAD);
    const open = await within(card).findByRole('radio', { name: '공개' });
    expect(open).toBeEnabled();
    expect(within(card).queryByText('열람 등급을 바꿀 수 없습니다', { exact: false })).toBeNull();
    await user.click(open);
    await user.click(await within(card).findByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.bodies).toEqual([{ securityLevelId: 1, expectedSecurityLevelId: 2 }]));
  });

  it('허용 목록 등 화면이 모르는 이유로 범위 밖이면 등급을 고르는 즉시 서버 사유가 보이고 저장할 수 없다(WD-444)', async () => {
    // 권한으로는 범위 안이라 화면은 잠그지 않지만, 호출자가 볼 수 없는 데이터셋 허용 목록이 붙은 역할이라 서버가 미리보기부터 403 을 돌려준다.
    const message = '자신이 열람할 수 없는 데이터셋의 허용 목록이 붙은 역할은 열람 등급을 바꿀 수 없습니다';
    const put = captured('put', '/api/v1/roles/3/clearance');
    const { user } = openRole3(['role:read', 'role:write', 'DATASET_READ', 'DATASET_WRITE'], {
      handlers: [
        http.post('/api/v1/roles/3/clearance/preview', () =>
          HttpResponse.json(adminErrorBody(403, message, 'ROLE_CLEARANCE_ALLOWLIST_BEYOND_SCOPE'), { status: 403 }),
        ),
        put.handler,
      ],
    });

    const card = await screen.findByTestId('role-clearance-card', {}, LOAD);
    await user.click(await within(card).findByRole('radio', { name: '공개' }));
    expect(await within(card).findByText(message)).toBeVisible();
    expect(within(card).getByRole('button', { name: '저장' })).toBeDisabled();
    await settlePermissions(); // 미리보기 403 뒤에 저장 PUT 이 늦게 나가는 결함까지 잡는다
    expect(put.bodies).toHaveLength(0);
  });

  it('등급 등 화면이 모르는 이유로 서버가 권한 변경을 거부하면 그 사유를 토스트로 보인다(WD-285)', async () => {
    // 권한으로는 범위 안이라 화면은 잠그지 않지만, 역할 열람 등급이 호출자보다 높아 서버가 403 을 돌려준다.
    const bodies: unknown[] = [];
    const { user } = openRole3(['role:read', 'role:write', 'permission:read', 'DATASET_READ', 'DATASET_WRITE'], {
      handlers: [
        http.put('/api/v1/roles/3/permissions', async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json(
            adminErrorBody(403, '자신에게 없는 권한·등급을 가진 역할의 권한은 바꿀 수 없습니다', 'ROLE_PERMISSIONS_BEYOND_SCOPE'),
            { status: 403 },
          );
        }),
      ],
    });

    await user.click(await screen.findByRole('checkbox', { name: 'DATASET_WRITE' }, LOAD));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await waitFor(() => expect(bodies).toEqual([{ permissionIds: [1], expectedPermissionIds: [1, 2] }]));
    expect(await screen.findByText('자신에게 없는 권한·등급을 가진 역할의 권한은 바꿀 수 없습니다')).toBeVisible();
    expect(screen.queryByText('권한이 저장되었습니다.')).toBeNull();
  });

  it('ADMIN 은 역할 상세에서 어떤 권한이든 추가할 수 있다(대조군)', async () => {
    const put = captured('put', '/api/v1/roles/3/permissions');
    const { user } = openRole3(['role:read', 'role:write', 'permission:read'], {
      user: createAdminUserDetail(),
      roles: ADMIN_ROLES,
      handlers: [put.handler],
    });

    const adminAccess = await screen.findByRole('checkbox', { name: 'ADMIN_ACCESS' }, LOAD);
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
    expect(adminAccess).toBeEnabled();
    expect(screen.queryByText('자신에게 없는 권한은 추가할 수 없습니다')).toBeNull();
    await user.click(adminAccess);
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await waitFor(() => expect(put.bodies).toEqual([{ permissionIds: [1, 2, 5], expectedPermissionIds: [1, 2] }]));
  });

  it('role:read 가 없으면 메뉴가 없고 직접 URL 은 권한 안내를 보인다', async () => {
    const { location } = renderPage('/admin/roles/3', { permissions: ['user:read'], handlers: userListHandlers() });

    await expectForbidden(location, '/admin/roles/3', '역할 상세');
    expect(sidebarLinks('사용자 관리')).toHaveLength(1);
    expect(sidebarLinks('역할 관리')).toHaveLength(0);
  });
});

describe('감사 로그 — audit:read', () => {
  it('audit:read 만 있으면 감사 로그가 열리고, 사용자 목록 권한이 없으니 사용자 필터는 없다', async () => {
    const users = counted('/api/v1/users', { content: [] });
    renderPage('/admin/audit-logs', {
      permissions: ['audit:read'],
      handlers: [users.handler, ...auditLogHandlers().slice(0, 1)],
    });

    expect(await screen.findByRole('heading', { level: 1, name: '감사 로그' }, LOAD)).toBeVisible();
    expect(await screen.findByText('감사 로그 1', { exact: true })).toBeVisible();
    expect(sidebarLinks('감사 로그')).toHaveLength(1);
    expect(screen.queryByRole('combobox', { name: '사용자 필터' })).toBeNull();
    // user:read 없는 사람에게 확실히 403 일 GET /users 를 보내지 않는다.
    await expectNoRequest(users.hits);
  });

  it('audit:read 와 user:read 가 있으면 사용자 필터가 보이고 목록을 채운다(대조군)', async () => {
    const { user } = renderPage('/admin/audit-logs', {
      permissions: ['audit:read', 'user:read'],
      handlers: auditLogHandlers(),
    });

    expect(await screen.findByText('감사 로그 1', { exact: true }, LOAD)).toBeVisible();
    await user.click(screen.getByRole('combobox', { name: '사용자 필터' }));
    expect(await screen.findByRole('option', { name: '관리자 (admin)' })).toBeVisible();
  });

  it('audit:read 가 없으면 메뉴가 없고 직접 URL 은 권한 안내를 보인다', async () => {
    const audit = counted('/api/v1/admin/audit-logs', { content: [] });
    const { location } = renderPage('/admin/audit-logs', {
      permissions: ['user:read'],
      handlers: [audit.handler, ...userListHandlers()],
    });

    await expectForbidden(location, '/admin/audit-logs', '감사 로그');
    expect(sidebarLinks('사용자 관리')).toHaveLength(1);
    expect(sidebarLinks('감사 로그')).toHaveLength(0);
    await expectNoRequest(audit.hits);
  });
});

describe('API 연결 — apiconnection:read', () => {
  // 일반 USER 역할의 시드 권한(V1·V26) — apiconnection:read 를 기본으로 가진다.
  const USER_ROLE_PERMISSIONS = ['user:read:self', 'user:write:self', 'apiconnection:read'];

  it('읽기 전용 사용자는 상세에서 입력이 잠기고 확인·저장·인증 변경·삭제가 없다', async () => {
    const testCalls: string[] = [];
    renderPage('/admin/api-connections/1', {
      permissions: USER_ROLE_PERMISSIONS,
      handlers: apiConnectionDetailHandlers(1, testCalls),
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'API 연결 상세' }, LOAD)).toBeVisible();
    const name = await screen.findByLabelText(/연결 이름/);
    expect(name).toHaveValue('공공 데이터 API');
    expect(name).toBeDisabled();
    expect(screen.getByLabelText(/Base URL/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: '지금 확인' })).toBeNull();
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '인증 정보 변경' })).toBeNull();
    expect(screen.queryByRole('button', { name: '이 연결 삭제' })).toBeNull();
    await expectNoRequest(testCalls);
  });

  it('apiconnection:write·delete 가 있으면 목록에 쓰기 진입점이 보인다', async () => {
    renderPage('/admin/api-connections', {
      permissions: [...USER_ROLE_PERMISSIONS, 'apiconnection:write', 'apiconnection:delete'],
      handlers: apiConnectionListHandlers(),
    });

    expect(await screen.findByRole('cell', { name: '공공 데이터 API' }, LOAD)).toBeVisible();
    expect(screen.getAllByRole('button', { name: '새 연결' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '전체 갱신' })).toHaveLength(1);
    expect(within(screen.getByRole('row', { name: /공공 데이터 API/ })).getAllByRole('button')).toHaveLength(1);
  });

  it('apiconnection:write·delete 가 있으면 상세에 쓰기 진입점이 보이고 지금 확인이 요청된다', async () => {
    const testCalls: string[] = [];
    const { user } = renderPage('/admin/api-connections/1', {
      permissions: [...USER_ROLE_PERMISSIONS, 'apiconnection:write', 'apiconnection:delete'],
      handlers: apiConnectionDetailHandlers(1, testCalls),
    });

    expect(await screen.findByLabelText(/연결 이름/, {}, LOAD)).toBeEnabled();
    expect(screen.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    expect(screen.getByRole('button', { name: '이 연결 삭제' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    await waitFor(() => expect(testCalls).toHaveLength(1));
    expect(await screen.findByTestId('test-result-card')).toBeVisible();
  });

  it('apiconnection:read 가 없으면 메뉴가 없고 직접 URL 은 권한 안내를 보인다', async () => {
    // WD-1307 — 「파이프라인」 메뉴는 pipeline:read 가 있어야 보이므로 함께 준다.
    const { location } = renderPage('/admin/api-connections', {
      permissions: ['user:read:self', 'user:write:self', 'pipeline:read'],
    });

    await expectForbidden(location, '/admin/api-connections', 'API 연결 관리');
    // 같은 그룹의 「파이프라인」(pipeline:read 보유)은 그대로 보인다 — 「API 연결」만 빠진다.
    expect(sidebarLinks('파이프라인').length).toBeGreaterThan(0);
    expect(sidebarLinks('API 연결')).toHaveLength(0);
  });
});

describe('권한 조회 중 판단 보류·조회 실패', () => {
  it('권한 응답이 오기 전에는 권한 안내를 그리지 않고, 응답 후 화면이 열린다', async () => {
    // 권한 응답을 손으로 붙잡아 둔다 — 그 사이 「권한 없음」으로 판정해 안내가 깜빡이면 안 된다.
    const perms = permissionsServer(['user:read'], 'hold');
    renderGuardedPage('/admin/users', perms, { handlers: userListHandlers() });

    // 레이아웃은 그려졌고(사이드바) 권한만 아직이다 — 레이아웃 안 스켈레톤으로 기다린다.
    expect(await screen.findByTestId('screen-permission-loading', {}, LOAD)).toBeVisible();
    await waitFor(() => expect(sidebarLinks('홈').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: '사용자 관리' })).toBeNull();

    perms.release();
    expect(await screen.findByRole('heading', { level: 1, name: '사용자 관리' }, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();
    expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
  });

  it('ADMIN 도 권한 응답을 기다린 뒤 화면을 그린다 — 빈 권한으로 먼저 그려 버튼이 늦게 나타나지 않게', async () => {
    const perms = permissionsServer(['apiconnection:read', 'apiconnection:write', 'apiconnection:delete'], 'hold');
    renderGuardedPage('/admin/api-connections', perms, { admin: true, handlers: apiConnectionListHandlers() });

    expect(await screen.findByTestId('screen-permission-loading', {}, LOAD)).toBeVisible();
    expect(screen.queryByRole('heading', { level: 1, name: 'API 연결 관리' })).toBeNull();

    perms.release();
    expect(await screen.findByRole('heading', { level: 1, name: 'API 연결 관리' }, LOAD)).toBeVisible();
    // 처음 그려질 때부터 권한이 반영돼 있다.
    expect(screen.getByRole('button', { name: '새 연결' })).toBeVisible();
  });

  it('권한 조회가 실패하면 「권한 없음」이 아니라 불러오기 실패를 알리고, 다시 시도로 회복한다', async () => {
    const perms = permissionsServer(['audit:read'], 'fail');
    const { user, location } = renderGuardedPage('/admin/audit-logs', perms, { handlers: auditLogHandlers() });

    const error = await screen.findByTestId('screen-permission-error', {}, LOAD);
    expect(error).toHaveTextContent('권한 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();
    expect(location()).toBe('/admin/audit-logs');

    // 서버가 회복하면 다시 시도로 화면이 열린다.
    perms.setMode('ok');
    await user.click(within(error).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('heading', { level: 1, name: '감사 로그' }, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });

  it('비 ADMIN 이 실패 안내에서 다시 시도하면 응답을 기다리는 동안 안내를 유지하고 진행 상태를 보인다 — 또 실패하면 버튼이 돌아오고, 회복하면 화면이 열린다 (WD-1247)', async () => {
    const perms = permissionsServer(['audit:read'], 'fail');
    const { user } = renderGuardedPage('/admin/audit-logs', perms, { handlers: auditLogHandlers() });
    const error = await screen.findByTestId('screen-permission-error', {}, LOAD);

    // 다시 부르는 동안 안내를 유지하고 골격으로 내려가지 않는지 본다(조회가 pending 이어도).
    const expectRetrying = async () => {
      expect(await within(error).findByRole('button', { name: '다시 불러오는 중…' })).toBeDisabled();
      expect(error).toBeInTheDocument();
      expect(screen.queryByTestId('screen-permission-loading')).toBeNull();
    };

    // 1차 재시도: 응답을 붙잡았다가 또 500 으로 실패시킨다.
    perms.setMode('hold');
    await user.click(within(error).getByRole('button', { name: '다시 시도' }));
    await expectRetrying();
    perms.setMode('fail');
    perms.release();
    await waitFor(() => expect(within(error).getByRole('button', { name: '다시 시도' })).toBeEnabled());
    expect(error).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: '감사 로그' })).toBeNull();

    // 2차 재시도: 이번엔 회복 응답을 붙잡는다.
    perms.setMode('hold');
    await user.click(within(error).getByRole('button', { name: '다시 시도' }));
    await expectRetrying();
    perms.setMode('ok');
    perms.release();
    expect(await screen.findByRole('heading', { level: 1, name: '감사 로그' }, LOAD)).toBeVisible();
    expect(screen.queryByTestId('screen-permission-error')).toBeNull();
  });
});

describe('ADMIN — 기존대로 전부', () => {
  it('ADMIN 은 권한 코드와 무관하게 관리 메뉴 전부가 보이고 화면이 열린다', async () => {
    // 메뉴·화면 진입은 ADMIN 이면 통과(라우트 가드 선례) — 권한 응답이 비어도 마찬가지인지 본다.
    renderPage('/admin/audit-logs', {
      user: createAdminUserDetail(),
      roles: ADMIN_ROLES,
      permissions: [],
      handlers: auditLogHandlers(),
    });

    expect(await screen.findByRole('heading', { level: 1, name: '감사 로그' }, LOAD)).toBeVisible();
    expect(await screen.findByText('감사 로그 1', { exact: true })).toBeVisible();
    expect(screen.queryByTestId('screen-forbidden')).toBeNull();
    for (const name of ['사용자 관리', '역할 관리', '감사 로그', '설정', 'API 연결']) {
      expect(sidebarLinks(name)).toHaveLength(1);
    }
  });

  it('ADMIN(기본 권한 전부)은 API 연결 목록에서 새 연결·전체 갱신·삭제가 그대로 보인다', async () => {
    renderPage('/admin/api-connections', {
      user: createAdminUserDetail(),
      roles: ADMIN_ROLES,
      permissions: ['apiconnection:read', 'apiconnection:write', 'apiconnection:delete'],
      handlers: apiConnectionListHandlers(),
    });

    expect(await screen.findByRole('cell', { name: '공공 데이터 API' }, LOAD)).toBeVisible();
    expect(screen.getByRole('button', { name: '새 연결' })).toBeVisible();
    expect(screen.getByRole('button', { name: '전체 갱신' })).toBeVisible();
    expect(within(screen.getByRole('row', { name: /공공 데이터 API/ })).getAllByRole('button')).toHaveLength(1);
  });
});
