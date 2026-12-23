/**
 * 관리 화면 — 동시 편집 충돌 (E2E admin-edit-conflict, WD-440 을 옮김)
 *
 * 결함: 두 관리자가 같은 사용자의 역할·역할의 권한·보안 등급 정책을 고치면, 옛 화면에서 나중에 저장한 쪽이
 * 먼저 회수한 역할·권한을 경고 없이 되살리거나 먼저 강화한 정책을 다시 풀었다.
 * 이제 저장 요청이 편집을 시작하며 읽은 기준(expectedRoleIds·expectedPermissionIds·expected)을 싣고,
 * 서버가 409 EDIT_CONFLICT 로 거부하면 충돌 안내 창(다시 불러오기 / 내 변경으로 덮어쓰기)이 뜬다.
 *
 * 서버는 상태를 가진 모킹이다 — 기준이 지금 서버 값과 다르면 실제 서버처럼 409 를 돌려준다.
 * (느린 「다시 불러오기」 중 Enter·Escape·포커스 유지는 키보드·포커스라 E2E 에 남겼다 — admin-edit-conflict.spec.ts)
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE } from '@/lib/api-error';
import { holdNextGet, releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { renderPage } from '@/test/renderPage';
import type { SecurityLevel, SecurityLevelRequest } from '@/types/security-level';

import { createPermissions, createRoleDetail } from '../../../e2e/factories/admin.factory';
import { createAdminUserDetail, createUserDetail } from '../../../e2e/factories/auth.factory';
import { createLevels } from '../../../e2e/factories/security-level.factory';
import { ADMIN_PERMISSION_CODES, sleep } from './adminShared.test-helpers';
import {
  ADMIN_ROLES,
  adminErrorBody,
  LOAD,
  ROLES_WITH_EDITOR,
  securityLevelHandlers,
  settingsHandlers,
} from './adminTest.test-helpers';
import { roleNotFoundBody } from './role.test-helpers';

/** 여러 id 가 같은 집합인가(순서 무관) — 서버 모킹이 편집 기준과 지금 값을 견줄 때 쓴다 */
const sameIds = (a: number[], b: number[]) => [...a].sort().join(',') === [...b].sort().join(',');

/** 충돌 안내 창 */
const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

/** 실제 서버의 편집 충돌 응답과 같은 모양 */
const conflict = () =>
  HttpResponse.json(adminErrorBody(409, '다른 관리자가 먼저 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.', 'EDIT_CONFLICT'), {
    status: 409,
  });

/** ADMIN 으로 path 를 연다 */
function renderAsAdmin(path: string, handlers: RequestHandler[]) {
  return renderPage(path, { user: createAdminUserDetail(), roles: ADMIN_ROLES, permissions: ADMIN_PERMISSION_CODES, handlers });
}

/** 역할을 가진 가짜 사용자 서버 — 사용자 5 는 USER·EDITOR 로 시작한다. */
function mockUserRolesServer() {
  let roleIds = [1, 3];
  const puts: { roleIds: number[]; expectedRoleIds?: number[] }[] = [];
  const handlers = [
    http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR)),
    http.get('/api/v1/users/5', () =>
      HttpResponse.json(createUserDetail({ id: 5, username: 'user5', roles: ROLES_WITH_EDITOR.filter((r) => roleIds.includes(r.id)) })),
    ),
    http.put('/api/v1/users/5/roles', async ({ request }) => {
      const body = (await request.json()) as (typeof puts)[number];
      puts.push(body);
      if (body.expectedRoleIds && !sameIds(body.expectedRoleIds, roleIds)) return conflict();
      roleIds = body.roleIds;
      return HttpResponse.json({});
    }),
  ];
  return {
    handlers,
    puts,
    roleIds: () => roleIds,
    /** 다른 관리자가 먼저 EDITOR 역할을 회수했다 */
    otherAdminRevokesEditor: () => {
      roleIds = roleIds.filter((id) => id !== 3);
    },
  };
}

/** 권한을 가진 가짜 역할 서버 — 역할 3(EDITOR)은 DATASET_READ·DATASET_WRITE 로 시작한다. */
function mockRolePermissionsServer() {
  let permissionIds = [1, 2];
  const puts: { permissionIds: number[]; expectedPermissionIds?: number[] }[] = [];
  const handlers = [
    http.get('/api/v1/permissions', () => HttpResponse.json(createPermissions())),
    http.get('/api/v1/roles/3/clearance', () =>
      HttpResponse.json({ roleId: 3, securityLevelId: 2, userCount: 14, fixed: false }),
    ),
    ...securityLevelHandlers(),
    http.get('/api/v1/roles/3', () =>
      HttpResponse.json(
        createRoleDetail({
          id: 3,
          name: 'EDITOR',
          description: '편집자 역할',
          isSystem: false,
          permissions: createPermissions().filter((p) => permissionIds.includes(p.id)),
        }),
      ),
    ),
    http.put('/api/v1/roles/3/permissions', async ({ request }) => {
      const body = (await request.json()) as (typeof puts)[number];
      puts.push(body);
      if (body.expectedPermissionIds && !sameIds(body.expectedPermissionIds, permissionIds)) return conflict();
      permissionIds = body.permissionIds;
      return HttpResponse.json({});
    }),
  ];
  return {
    handlers,
    puts,
    permissionIds: () => permissionIds,
    /** 다른 관리자가 먼저 DATASET_WRITE 권한을 회수했다 */
    otherAdminRevokesDatasetWrite: () => {
      permissionIds = permissionIds.filter((id) => id !== 2);
    },
  };
}

/** 정책을 가진 가짜 보안 등급 서버 — 등급 3(민감)의 내보내기는 「권한 필요」로 시작한다. */
function mockSecurityLevelServer() {
  let levels: SecurityLevel[] = createLevels();
  const puts: SecurityLevelRequest[] = [];
  const level3 = () => levels.find((l) => l.id === 3)!;
  const handlers = [
    http.get('/api/v1/security-levels', () => HttpResponse.json(levels)),
    http.get('/api/v1/security-levels/usage', () => HttpResponse.json([])),
    http.get('/api/v1/security-levels/my-clearance', () => HttpResponse.json({ rank: 4, levelId: 4 })),
    http.put('/api/v1/security-levels/3', async ({ request }) => {
      const body = (await request.json()) as SecurityLevelRequest;
      puts.push(body);
      const { expected } = body;
      if (expected && (Object.keys(expected) as (keyof typeof expected)[]).some((k) => expected[k] !== level3()[k])) {
        return conflict();
      }
      const { name, allowlistRequired, adminBypass, exportPolicy, aiPolicy, sharePolicy, auditAccess } = body;
      levels = levels.map((l) =>
        l.id === 3 ? { ...l, name, allowlistRequired, adminBypass, exportPolicy, aiPolicy, sharePolicy, auditAccess } : l,
      );
      return HttpResponse.json(level3());
    }),
  ];
  return {
    handlers,
    puts,
    level3,
    /** 다른 관리자가 먼저 민감 등급의 내보내기를 차단으로 강화했다 */
    otherAdminDeniesExport: () => {
      levels = levels.map((l) => (l.id === 3 ? { ...l, exportPolicy: 'DENY' } : l));
    },
  };
}

describe('관리 화면 — 동시 편집 충돌 (WD-440)', () => {
  it('사용자 역할 — 저장이 처음 읽은 역할을 기준으로 싣고, 그사이 회수됐으면 충돌 안내 후 다시 불러오면 최신 역할로 돌아간다', async () => {
    const server = mockUserRolesServer();
    const { user } = renderAsAdmin('/admin/users/5', server.handlers);
    expect(await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD)).toBeChecked();

    // 이 화면을 연 뒤 다른 관리자가 EDITOR 를 회수했다. 옛 화면에서 ADMIN 을 더해 저장한다.
    server.otherAdminRevokesEditor();
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('사용자의 역할');
    expect(sameIds(server.puts[0].roleIds, [1, 2, 3])).toBe(true);
    expect(sameIds(server.puts[0].expectedRoleIds!, [1, 3])).toBe(true);
    // 회수된 EDITOR 가 되살아나지 않았다
    expect(server.roleIds()).toEqual([1]);

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /EDITOR/ })).not.toBeChecked());
    expect(screen.getByRole('checkbox', { name: /ADMIN/ })).not.toBeChecked();

    // 새 기준으로 다시 저장하면 통과한다
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect([...server.roleIds()].sort()).toEqual([1, 2]));
    expect(sameIds(server.puts[1].expectedRoleIds!, [1])).toBe(true);
  });

  it('사용자 역할 — 「내 변경으로 덮어쓰기」는 기준 없이 다시 저장한다', async () => {
    const server = mockUserRolesServer();
    const { user } = renderAsAdmin('/admin/users/5', server.handlers);
    expect(await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD)).toBeChecked();

    server.otherAdminRevokesEditor();
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]).not.toHaveProperty('expectedRoleIds');
    expect([...server.roleIds()].sort()).toEqual([1, 2, 3]);
  });

  /** 사용자 역할 충돌의 조회를 붙든 채 창을 닫고, 체크를 바꿔 다시 저장해 새 충돌 창을 연 뒤 옛 조회를 푼다(WD-1740) */
  async function dismissUserReloadThenConflictAgain(response?: () => Response) {
    const server = mockUserRolesServer();
    const view = renderAsAdmin('/admin/users/5', server.handlers);
    const { user } = view;
    expect(await screen.findByRole('checkbox', { name: /EDITOR/ }, LOAD)).toBeChecked();
    server.otherAdminRevokesEditor();
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    const held = await reloadThenDismiss(user, await conflictDialog(), '/api/v1/users/5', response);

    await user.click(screen.getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await conflictDialog();
    await releaseHeldReload(held.release);
    return view;
  }

  it('사용자 역할 — 조회 중 창을 닫으면 늦게 온 응답이 체크와 새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    await dismissUserReloadThenConflictAgain();

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /ADMIN/, hidden: true })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /EDITOR/, hidden: true })).not.toBeChecked();
  });

  it('사용자 역할 — 닫은 뒤 옛 조회가 404 로 끝나도 목록으로 옮기지 않는다 (WD-1740)', async () => {
    // 목록 이동은 「제거된 멤버」 코드를 실은 404 만 일으킨다(WD-288) — 코드 없는 404 로는 이 시험이 깨질 수 없다
    const { location } = await dismissUserReloadThenConflictAgain(() =>
      HttpResponse.json(adminErrorBody(404, MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE), { status: 404 }),
    );

    expect(location()).toBe('/admin/users/5');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);
  });

  it('역할 권한 — 조회 중 창을 닫으면 늦게 온 응답이 체크와 새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = mockRolePermissionsServer();
    const { user } = renderAsAdmin('/admin/roles/3', server.handlers);
    expect(await screen.findByRole('checkbox', { name: 'DATASET_WRITE' }, LOAD)).toBeChecked();
    server.otherAdminRevokesDatasetWrite();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    const held = await reloadThenDismiss(user, await conflictDialog(), '/api/v1/roles/3');

    await user.click(screen.getByRole('checkbox', { name: 'DATASET_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await conflictDialog();
    await releaseHeldReload(held.release);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const box = (name: string) => screen.getByRole('checkbox', { name, hidden: true });
    expect(box('DATASET_READ')).not.toBeChecked();
    expect(box('PIPELINE_READ')).toBeChecked();
    expect(box('DATASET_WRITE')).toBeChecked();
  });

  /** 권한 저장 충돌 창까지 만든 뒤 역할 조회가 status 로 실패하게 하고 「다시 불러오기」를 누른다(WD-1746) */
  async function reloadRolePermissionsFailing(status: number, body: object) {
    const server = mockRolePermissionsServer();
    const view = renderAsAdmin('/admin/roles/3', [...server.handlers, http.get('/api/v1/roles', () => HttpResponse.json(ROLES_WITH_EDITOR))]);
    const { user } = view;
    expect(await screen.findByRole('checkbox', { name: 'DATASET_WRITE' }, LOAD)).toBeChecked();
    server.otherAdminRevokesDatasetWrite();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    const dialog = await conflictDialog();
    // 화면을 연 뒤의 역할 조회만 실패한다(재시도 포함)
    mswServer.use(http.get('/api/v1/roles/3', () => HttpResponse.json(body, { status })));
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    return view;
  }

  it('역할 권한 — 「다시 불러오기」가 404 면 「역할 없음」을 알리고 목록으로 간다 (WD-1746)', async () => {
    const { location } = await reloadRolePermissionsFailing(404, roleNotFoundBody);

    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await waitFor(() =>
      expect(document.querySelector('[data-sonner-toast]')).toHaveTextContent('역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'),
    );
    expect(screen.queryByText('역할 정보를 불러오는 데 실패했습니다.')).toBeNull();
  });

  it('역할 권한 — 「다시 불러오기」가 500 이면 창이 남고 실패 토스트를 띄운다 — 유지 확인용', async () => {
    const { location } = await reloadRolePermissionsFailing(500, adminErrorBody(500, '서버 오류'));

    expect(await screen.findByText('역할 정보를 불러오는 데 실패했습니다.', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/admin/roles/3');
  });

  it('역할 권한 — 저장이 처음 읽은 권한을 기준으로 싣고, 그사이 회수됐으면 충돌 안내 후 다시 불러오면 최신 권한으로 돌아간다', async () => {
    const server = mockRolePermissionsServer();
    const { user } = renderAsAdmin('/admin/roles/3', server.handlers);
    expect(await screen.findByRole('checkbox', { name: 'DATASET_WRITE' }, LOAD)).toBeChecked();

    // 이 화면을 연 뒤 다른 관리자가 DATASET_WRITE 를 회수했다. 옛 화면에서 PIPELINE_READ 를 더해 저장한다.
    server.otherAdminRevokesDatasetWrite();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('역할의 권한');
    expect(sameIds(server.puts[0].permissionIds, [1, 2, 3])).toBe(true);
    expect(sameIds(server.puts[0].expectedPermissionIds!, [1, 2])).toBe(true);
    expect(server.permissionIds()).toEqual([1]);

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'DATASET_WRITE' })).not.toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'PIPELINE_READ' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'DATASET_READ' })).toBeChecked();
  });

  it('역할 권한 — 「내 변경으로 덮어쓰기」는 기준 없이 다시 저장한다', async () => {
    const server = mockRolePermissionsServer();
    const { user } = renderAsAdmin('/admin/roles/3', server.handlers);
    expect(await screen.findByRole('checkbox', { name: 'DATASET_WRITE' }, LOAD)).toBeChecked();

    server.otherAdminRevokesDatasetWrite();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1]).not.toHaveProperty('expectedPermissionIds');
    expect([...server.permissionIds()].sort()).toEqual([1, 2, 3]);
  });

  describe('보안 등급', () => {
    /** 설정 화면의 「데이터 보안」 탭에서 민감 행을 펼친다 */
    async function openSensitive(server: ReturnType<typeof mockSecurityLevelServer>) {
      const view = renderAsAdmin('/admin/settings', [...server.handlers, ...settingsHandlers()]);
      await view.user.click(await screen.findByRole('tab', { name: '데이터 보안' }, LOAD));
      await view.user.click(await screen.findByRole('button', { name: '민감 펼치기' }));
      return view;
    }
    const radio = (group: string, name: string) =>
      within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name });
    const exportDeny = () => radio('내보내기', '차단');
    const aiDeny = () => radio('AI 분석', '차단');

    it('저장이 처음 읽은 정책을 기준으로 싣고, 그사이 강화됐으면 충돌 안내 후 다시 불러오면 최신 정책이 보인다', async () => {
      const server = mockSecurityLevelServer();
      const { user } = await openSensitive(server);
      expect(exportDeny()).not.toBeChecked();

      // 이 화면을 연 뒤 다른 관리자가 내보내기를 차단으로 강화했다. 옛 폼에서 AI 분석만 바꿔 저장한다.
      server.otherAdminDeniesExport();
      await user.click(aiDeny());
      await user.click(screen.getByRole('button', { name: '저장' }));

      const dialog = await conflictDialog();
      expect(dialog).toHaveTextContent('보안 등급');
      expect(server.puts[0]).toMatchObject({
        exportPolicy: 'PERMISSION',
        aiPolicy: 'DENY',
        expected: { name: '민감', exportPolicy: 'PERMISSION', aiPolicy: 'SELF_HOSTED_ONLY', auditAccess: true },
      });
      // 강화된 정책이 옛 값으로 풀리지 않았다
      expect(server.level3().exportPolicy).toBe('DENY');

      let listGets = 0;
      const countListGets = ({ request }: { request: Request }) => {
        if (request.method === 'GET' && request.url.endsWith('/api/v1/security-levels')) listGets += 1;
      };
      mswServer.events.on('request:start', countListGets);
      await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      // 목록은 한 번만 읽는다 — 받아 쓴 목록을 무효화로 다시 조회하지 않는다(뒤늦은 요청까지 본다)
      await sleep(100);
      mswServer.events.removeListener('request:start', countListGets);
      expect(listGets).toBe(1);
      // 다시 불러오면 행이 서버 값으로 새로 그려진다(내 변경은 버린다)
      const expand = await screen.findByRole('button', { name: '민감 펼치기' });
      if (expand.getAttribute('aria-expanded') !== 'true') await user.click(expand);
      await waitFor(() => expect(exportDeny()).toBeChecked());
      expect(aiDeny()).not.toBeChecked();
    });

    it('조회 중 창을 닫으면 늦게 온 응답이 폼과 새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
      const server = mockSecurityLevelServer();
      const { user } = await openSensitive(server);
      server.otherAdminDeniesExport();
      await user.click(aiDeny());
      await user.click(screen.getByRole('button', { name: '저장' }));
      const held = await reloadThenDismiss(user, await conflictDialog(), '/api/v1/security-levels');

      const nameBox = screen.getByDisplayValue('민감');
      await user.clear(nameBox);
      await user.type(nameBox, '민감2');
      await user.click(screen.getByRole('button', { name: '저장' }));
      await conflictDialog();
      await releaseHeldReload(held.release);

      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByDisplayValue('민감2')).toBeInTheDocument();
      // 창 뒤의 폼은 접근성 트리에서 숨으므로 hidden 으로 찾는다 — 고치지 않은 내보내기도 서버 값(차단)으로 바뀌지 않는다
      const hiddenDeny = (group: string) =>
        within(screen.getByRole('radiogroup', { name: group, hidden: true })).getByRole('radio', { name: '차단', hidden: true });
      expect(hiddenDeny('AI 분석')).toBeChecked();
      expect(hiddenDeny('내보내기')).not.toBeChecked();
    });

    it('다시 불러오기가 실패하면 창을 둔 채 알린다 (WD-1740)', async () => {
      const server = mockSecurityLevelServer();
      const { user } = await openSensitive(server);
      server.otherAdminDeniesExport();
      await user.click(aiDeny());
      await user.click(screen.getByRole('button', { name: '저장' }));
      const dialog = await conflictDialog();

      const held = holdNextGet('/api/v1/security-levels', () => new HttpResponse(null, { status: 500 }));
      held.release();
      await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
      expect(await screen.findByText('최신 내용을 불러오지 못했습니다.')).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });

    it('「내 변경으로 덮어쓰기」는 기준 없이 다시 저장한다', async () => {
      const server = mockSecurityLevelServer();
      const { user } = await openSensitive(server);
      expect(exportDeny()).not.toBeChecked();

      server.otherAdminDeniesExport();
      await user.click(aiDeny());
      await user.click(screen.getByRole('button', { name: '저장' }));
      const dialog = await conflictDialog();

      await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() => expect(server.puts).toHaveLength(2));
      expect(server.puts[1]).not.toHaveProperty('expected');
      expect(server.level3()).toMatchObject({ exportPolicy: 'PERMISSION', aiPolicy: 'DENY' });
    });
  });
});
