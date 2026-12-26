/**
 * 역할 상세 화면 테스트 — E2E role-clearance·role-deleted·role-detail-descriptions·role-detail-section-heading·
 * role-info-edit-conflict·role-management 의 상세 쪽 시험을 옮긴 것(WD-1434).
 *
 * 화면(RoleDetailPage)을 renderScreen 으로 올려 MSW 위에서 시험한다. 앱 셸·권한 라우트 가드는 올리지 않는다(주소 → 화면 배선은 E2E @wiring 이 맡는다).
 * 브라우저가 필요한 것(편집 충돌 창의 포커스 유지, 오류 뒤 입력 칸 포커스 이동, 제목 글자 크기)은 E2E 에 @input·@layout 으로 남아 있다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { server } from '@/test/msw/server';
import { renderScreen } from '@/test/renderScreen';

import { createPermission, createPermissions } from '../../../e2e/factories/admin.factory';
import { createLevels } from '../../../e2e/factories/security-level.factory';
import { createGate, fill, permissionsHandler, sleep } from './adminShared.test-helpers';
import {
  clearanceHandler,
  createRoleServer,
  previewHandler,
  ROLE_GONE_MESSAGE,
  roleErrorBody,
  roleNotFoundBody,
  securityLevelsHandler,
} from './role.test-helpers';
import RoleDetailPage from './RoleDetailPage';

const API = '/api/v1';

/**
 * 역할 상세 화면을 연다 — 시험이 넘긴 핸들러가 앞서고(앞이 이긴다) 뒤에 가짜 역할 서버·기본 핸들러가 받친다.
 * 호출자는 관리자(isAdmin)라 권한 체크박스·열람 등급이 범위 잠금 없이 편집된다(E2E setupAdminAuth 와 같다).
 */
function renderRole(
  opts: { id?: string; server?: ReturnType<typeof createRoleServer>; handlers?: RequestHandler[]; permissions?: string[] } = {},
) {
  const roleServer = opts.server ?? createRoleServer();
  const view = renderScreen(<RoleDetailPage />, {
    path: `/admin/roles/${opts.id ?? roleServer.id}`,
    route: '/admin/roles/:id',
    handlers: [
      ...(opts.handlers ?? []),
      ...roleServer.handlers,
      permissionsHandler(opts.permissions),
      securityLevelsHandler(),
      clearanceHandler(roleServer.id),
    ],
    auth: { isAdmin: true },
  });
  return { ...view, roleServer };
}

/** 화면이 역할을 읽어 그려질 때까지 기다린다(첫 로드는 느릴 수 있어 넉넉히). */
const ready = () => screen.findByRole('heading', { name: '역할 상세' }, { timeout: 10_000 });
/**
 * 역할 상세를 떠난 화면이 그려질 때까지 기다린다(WD-1663) — 이 시험의 라우트는 상세 하나뿐이라 목록 주소로 가면 빈 화면이다.
 * 옮긴 뒤에만 있는 요소가 없어, 옛 화면에만 있던 제목 「역할 상세」가 사라진 것(= 새 주소가 실제로 그려진 것)을 기다린다.
 * location() 은 navigate 직후 렌더 전에 바뀌므로 이 대기 없이 부재 단언을 하면 옛 화면에서 곧바로 통과한다.
 */
const leftDetail = () => waitFor(() => expect(screen.queryByRole('heading', { name: '역할 상세' })).toBeNull());
const nameInput = () => screen.getByRole('textbox', { name: /^역할 이름/ });
const descInput = () => screen.getByRole('textbox', { name: /^설명/ });
/** 역할 정보 카드의 「저장」 — 열람 등급 카드에도 「저장」이 있어 이름 입력란이 든 폼으로 좁힌다. */
const roleInfoSave = () => within(nameInput().closest('form')!).getByRole('button', { name: '저장' });
/** Sonner 는 같은 문구 토스트를 겹쳐 그릴 수 있어 하나라도 있으면 보인 것으로 본다. */
const toast = async (text: string) => (await screen.findAllByText(text))[0];

describe('역할 상세 — 열람 등급 (화면 3)', () => {
  it('누적 설명과 함께 현재 자격이 선택돼 있고, 등급을 고르면 미리본 뒤 저장 시 PUT 한다', async () => {
    const puts: unknown[] = [];
    const { user } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 2, userCount: 14 }),
        previewHandler(3, () => ({ callerLostDatasetCount: 0, topLevelRoleCountAfter: 1, roleUserCount: 14 })),
        http.put(`${API}/roles/3/clearance`, async ({ request }) => {
          puts.push(await request.json());
          return new HttpResponse(null, { status: 204 });
        }),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    expect(card.getByText('이 역할이 볼 수 있는 가장 높은 보안 등급')).toBeVisible();
    // 누적 설명 — 높은 등급일수록 낮은 등급을 포함한다
    expect(await card.findByText('공개·내부 데이터셋 열람')).toBeVisible();
    expect(card.getByText('기밀까지 열람 — 단, 허용 목록에 있는 데이터셋만')).toBeVisible();
    expect(card.getByText('이 역할 사용자 14명. 여러 역할이 있으면 가장 높은 등급이 적용됩니다.')).toBeVisible();
    expect(card.getByRole('radio', { name: /내부/ })).toBeChecked();

    await user.click(card.getByRole('radio', { name: /민감/ }));
    // 미리보기가 와야 저장이 열린다
    await waitFor(() => expect(card.getByRole('button', { name: '저장' })).toBeEnabled());
    await user.click(card.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(puts).toEqual([{ securityLevelId: 3, expectedSecurityLevelId: 2 }]));
    await toast('열람 등급을 저장했습니다');
  });

  it('본인 자격 하락은 확인 창을 거친 뒤에야 저장한다', async () => {
    const puts: unknown[] = [];
    const { user } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 3, userCount: 2 }),
        previewHandler(3, () => ({ callerLostDatasetCount: 9, topLevelRoleCountAfter: 1, roleUserCount: 2 })),
        http.put(`${API}/roles/3/clearance`, async ({ request }) => {
          puts.push(await request.json());
          return new HttpResponse(null, { status: 204 });
        }),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    await user.click(card.getByRole('radio', { name: /공개/ }));
    await waitFor(() => expect(card.getByRole('button', { name: '저장' })).toBeEnabled());
    await user.click(card.getByRole('button', { name: '저장' }));

    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText('열람 등급을 낮출까요?')).toBeVisible();
    expect(dialog.getByText('저장 후 본인은 데이터셋 9개를 볼 수 없게 됩니다.')).toBeVisible();
    // 확인하기 전에는 저장하지 않는다 — 늦게 도착하는 요청까지 기다린 뒤 센다
    await sleep(100);
    expect(puts).toEqual([]);
    // 닫힘 애니메이션 동안의 두 번째 클릭까지 보내도 저장은 한 번이다(WD-1974)
    const lower = dialog.getByRole('button', { name: '낮추기' });
    act(() => {
      lower.click();
      lower.click();
    });

    await toast('열람 등급을 저장했습니다');
    await sleep(100);
    expect(puts).toEqual([{ securityLevelId: 1, expectedSecurityLevelId: 3 }]);
  });

  it('선택을 바꾸면 새 선택의 미리보기가 올 때까지 저장이 막혀 이전 결과로 확인을 건너뛰지 않는다', async () => {
    // 내부(2)는 손실 0 즉시, 공개(1)는 손실 9 를 늦게 돌려준다 — 이전 선택의 결과가 남아 있으면 확인 없이 저장될 수 있는 구간.
    const gate = createGate();
    const { user } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 3, userCount: 2 }),
        previewHandler(3, async (levelId) => {
          if (levelId === 1) await gate.promise;
          return { callerLostDatasetCount: levelId === 1 ? 9 : 0, topLevelRoleCountAfter: 1, roleUserCount: 2 };
        }),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    const save = () => card.getByRole('button', { name: '저장' });
    await user.click(card.getByRole('radio', { name: /내부/ }));
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(card.getByRole('radio', { name: /공개/ }));
    // 새 선택(공개)의 미리보기가 아직 안 왔다 — 이전 결과(손실 0)로 열려 있으면 안 된다
    await waitFor(() => expect(save()).toBeDisabled());
    await sleep(50);
    expect(save()).toBeDisabled();

    gate.release();
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('저장 후 본인은 데이터셋 9개를 볼 수 없게 됩니다.');
  });

  it('저장 뒤 서버값으로 정착하고, 그 뒤 같은 등급을 다시 골라도 새 미리보기로 확인한다', async () => {
    // 서버 상태를 흉내 — PUT 이 성공하면 GET 이 새 등급을 돌려준다.
    let serverLevel = 1;
    const gate = createGate();
    const { user } = renderRole({
      handlers: [
        http.get(`${API}/roles/3/clearance`, () =>
          HttpResponse.json({ roleId: 3, securityLevelId: serverLevel, userCount: 2, fixed: false }),
        ),
        http.put(`${API}/roles/3/clearance`, async ({ request }) => {
          serverLevel = ((await request.json()) as { securityLevelId: number }).securityLevelId;
          return new HttpResponse(null, { status: 204 });
        }),
        // 1→2 는 손실 0, 3→2 는 손실 9(늦게).
        previewHandler(3, async (levelId) => {
          const lost = serverLevel === 3 && levelId === 2 ? 9 : 0;
          if (lost > 0) await gate.promise;
          return { callerLostDatasetCount: lost, topLevelRoleCountAfter: 1, roleUserCount: 2 };
        }),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    const save = () => card.getByRole('button', { name: '저장' });
    await user.click(await card.findByRole('radio', { name: /내부/ }));
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(card.getByRole('radio', { name: /민감/ }));
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    // 저장 후 서버값(민감)으로 정착 — 옛 값(공개)으로 되돌아가지 않는다.
    await waitFor(() => expect(save()).toBeDisabled());
    await waitFor(() => expect(card.getByRole('radio', { name: /민감/ })).toBeChecked());
    expect(card.getByRole('radio', { name: /공개/ })).not.toBeChecked();

    await user.click(card.getByRole('radio', { name: /내부/ }));
    // 3→2 의 새 미리보기를 기다린다 — 이전 결과(손실 0)로 곧바로 열려 있으면 안 된다
    await sleep(50);
    expect(save()).toBeDisabled();
    gate.release();
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('저장 후 본인은 데이터셋 9개를 볼 수 없게 됩니다.');
  });

  it('편집 중에 서버 등급이 다른 곳에서 바뀌면 이전 미리보기를 재사용하지 않고 새로 확인한다', async () => {
    // 내부(2)를 골라 미리본(손실 0) 뒤, 다른 관리자가 이 역할을 민감(3)으로 바꿨다 — 같은 선택(내부)이라도 이제는 3→2 라 본인 하락(손실 9)이다.
    // 미리보기 키에 서버값이 없으면 1→2 의 결과(손실 0)가 남아 확인 없이 저장된다.
    let serverLevel = 1;
    const gate = createGate();
    const previewCalls: number[] = [];
    const { user, queryClient } = renderRole({
      handlers: [
        http.get(`${API}/roles/3/clearance`, () =>
          HttpResponse.json({ roleId: 3, securityLevelId: serverLevel, userCount: 2, fixed: false }),
        ),
        previewHandler(3, async (levelId) => {
          previewCalls.push(levelId);
          const lost = serverLevel === 3 && levelId === 2 ? 9 : 0;
          if (lost > 0) await gate.promise;
          return { callerLostDatasetCount: lost, topLevelRoleCountAfter: 1, roleUserCount: 2 };
        }),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    const save = () => card.getByRole('button', { name: '저장' });
    await user.click(await card.findByRole('radio', { name: /내부/ }));
    await waitFor(() => expect(save()).toBeEnabled());

    serverLevel = 3;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['roles', 3, 'clearance'], exact: true });
    });
    // 서버값이 바뀌었으니 같은 선택(내부)이라도 새로 미리본다 — 새 결과가 올 때까지 저장은 막힌다
    await waitFor(() => expect(previewCalls).toEqual([2, 2]));
    expect(save()).toBeDisabled();
    gate.release();
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('저장 후 본인은 데이터셋 9개를 볼 수 없게 됩니다.');
  });

  it('미리보기 4xx 는 서버 메시지를, 5xx 는 재시도 안내를 보여 주고 저장은 막혀 있다', async () => {
    const { user } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 2, userCount: 1 }),
        previewHandler(3, (levelId) =>
          levelId === 1
            ? HttpResponse.json(roleErrorBody(400, '보안 등급을 찾을 수 없습니다.', { code: 'SECURITY_LEVEL_NOT_FOUND' }), { status: 400 })
            : HttpResponse.json(roleErrorBody(500, 'boom'), { status: 500 }),
        ),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    await user.click(card.getByRole('radio', { name: /공개/ }));
    expect(await card.findByText('보안 등급을 찾을 수 없습니다.')).toBeVisible();
    expect(card.getByRole('button', { name: '저장' })).toBeDisabled();
    await user.click(card.getByRole('radio', { name: /민감/ }));
    expect(await card.findByText('변경 영향을 확인하지 못했습니다. 잠시 후 다시 선택해 주세요.')).toBeVisible();
    expect(card.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('마지막 최상위 역할을 낮추면 저장 비활성 + 배너', async () => {
    const { user } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 4, userCount: 1 }),
        previewHandler(3, () => ({ callerLostDatasetCount: 0, topLevelRoleCountAfter: 0, roleUserCount: 1 })),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    await user.click(await card.findByRole('radio', { name: /민감/ }));
    expect(await card.findByText('최상위 등급을 열람할 수 있는 역할이 최소 1개 필요합니다.')).toBeVisible();
    expect(card.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('시스템 ADMIN 은 최상위 고정 표시이고 고를 수 있는 라디오가 없다', async () => {
    renderRole({
      server: createRoleServer({ id: 2, isSystem: true, name: 'ADMIN' }),
      handlers: [clearanceHandler(2, { securityLevelId: 4, userCount: 1, fixed: true })],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    expect(await card.findByText('기밀')).toBeVisible();
    expect(card.getByText('(최상위)')).toBeVisible();
    expect(card.getByText(/시스템 역할은 최상위 등급으로 고정됩니다\./)).toBeVisible();
    expect(card.queryAllByRole('radio')).toHaveLength(0);
  });

  /** WD-2111: 화면을 연 사이 다른 관리자가 바꾼 등급을 저장이 덮어쓰지 않는다. */
  describe('그사이 바뀐 등급 (WD-2111)', () => {
    const CONFLICT_MESSAGE = '그사이 이 역할의 열람 등급이 바뀌었습니다. 지금 등급을 확인한 뒤 다시 저장하세요.';

    /**
     * 열람 등급 상태를 가진 가짜 서버 — PUT 의 기준 등급이 지금 등급과 다르면 409, 같으면 저장한다.
     * reloadFails·levelsReloadFails 를 켜면 409 뒤의 역할 등급·등급 목록 다시 읽기가 500 이고, roleGone 을 켜면 역할 등급 다시 읽기가 404 다.
     */
    function clearanceServer(
      initialLevel: number,
      opts: {
        callerLost?: number;
        reloadFails?: boolean;
        levelsReloadFails?: boolean;
        roleGone?: boolean;
        /** 409 뒤의 역할 등급 다시 읽기를 붙잡아 둔다 — 읽는 사이 사용자가 하는 일을 시험한다. */
        reloadGate?: Promise<void>;
        /** 409 를 돌려줄 때 함께 일어나는 일(예: 연결 끊김) */
        onConflict?: () => void;
        /** 저장에 성공한 뒤의 역할 등급 다시 읽기가 500 */
        readFailsAfterSave?: boolean;
      } = {},
    ) {
      const state = { level: initialLevel, levels: createLevels(), conflicted: false, saved: false, reloads: 0 };
      const puts: unknown[] = [];
      const boom = () => HttpResponse.json(roleErrorBody(500, 'boom'), { status: 500 });
      const handlers = [
        http.get(`${API}/security-levels`, () =>
          opts.levelsReloadFails && state.conflicted ? boom() : HttpResponse.json(state.levels),
        ),
        http.get(`${API}/roles/3/clearance`, async () => {
          if (state.conflicted) {
            state.reloads += 1;
            await opts.reloadGate;
          }
          if (opts.readFailsAfterSave && state.saved) return boom();
          if (opts.roleGone && state.conflicted) return HttpResponse.json(roleNotFoundBody, { status: 404 });
          return opts.reloadFails && state.conflicted
            ? boom()
            : HttpResponse.json({ roleId: 3, securityLevelId: state.level, userCount: 2, fixed: false });
        }),
        previewHandler(3, () => ({
          callerLostDatasetCount: opts.callerLost ?? 0,
          topLevelRoleCountAfter: 1,
          roleUserCount: 2,
        })),
        http.put(`${API}/roles/3/clearance`, async ({ request }) => {
          const body = (await request.json()) as { securityLevelId: number; expectedSecurityLevelId: number };
          puts.push(body);
          if (body.expectedSecurityLevelId !== state.level) {
            state.conflicted = true;
            opts.onConflict?.();
            return HttpResponse.json(roleErrorBody(409, CONFLICT_MESSAGE, { code: 'EDIT_CONFLICT' }), { status: 409 });
          }
          state.level = body.securityLevelId;
          state.saved = true;
          return new HttpResponse(null, { status: 204 });
        }),
      ];
      return { state, puts, handlers };
    }

    /** 화면을 열고 열람 등급 카드의 라디오·저장을 잡는다. */
    async function openCard(clearance: ReturnType<typeof clearanceServer>) {
      const view = renderRole({ handlers: clearance.handlers });
      await ready();
      const card = within(await screen.findByTestId('role-clearance-card'));
      const radio = (name: RegExp) => card.getByRole('radio', { name });
      const save = () => card.getByRole('button', { name: '저장' });
      await card.findByRole('radio', { name: /내부/ });
      /** 저장이 열릴 때까지(미리보기 도착) 기다렸다가 누른다. */
      const clickSave = async () => {
        await waitFor(() => expect(save()).toBeEnabled());
        await view.user.click(save());
      };
      /** 같은 화면에서 등급이 다시 읽힌다(이름·권한 저장, 창 초점 복귀 등). */
      const reload = () =>
        act(async () => {
          await view.queryClient.invalidateQueries({ queryKey: ['roles', 3, 'clearance'], exact: true });
        });
      return { ...view, card, radio, save, clickSave, reload };
    }

    it('화면을 연 사이 등급이 바뀌었으면 저장을 거부하고 지금 등급을 보여 준다', async () => {
      const clearance = clearanceServer(2);
      const { user, radio, save, clickSave } = await openCard(clearance);
      clearance.state.level = 1; // 다른 관리자가 공개로 낮췄다

      await user.click(radio(/민감/));
      await clickSave();

      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      expect(clearance.puts).toEqual([{ securityLevelId: 3, expectedSecurityLevelId: 2 }]);
      await waitFor(() => expect(radio(/공개/)).toBeChecked());
      expect(screen.queryByText('열람 등급을 저장했습니다')).toBeNull();
      expect(save()).toBeDisabled();
      expect(radio(/공개/)).toHaveFocus();

      // 지금 등급을 확인하고 다시 고르면 새 기준으로 저장된다
      await user.click(radio(/민감/));
      await clickSave();
      await toast('열람 등급을 저장했습니다');
      expect(clearance.puts[1]).toEqual({ securityLevelId: 3, expectedSecurityLevelId: 1 });
    });

    it('같은 화면에서 등급이 다시 읽혀도 고를 때 본 등급을 기준으로 보낸다', async () => {
      const clearance = clearanceServer(2);
      const { user, radio, clickSave, reload } = await openCard(clearance);
      await user.click(radio(/민감/));
      clearance.state.level = 1;
      await reload();

      await clickSave();

      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      expect(clearance.puts).toEqual([{ securityLevelId: 3, expectedSecurityLevelId: 2 }]);
    });

    it('고른 것을 되돌린 뒤 등급이 다시 읽히면 새 등급을 기준으로 삼는다', async () => {
      const clearance = clearanceServer(2);
      const { user, radio, clickSave, reload } = await openCard(clearance);
      await user.click(radio(/민감/));
      await user.click(radio(/내부/));
      clearance.state.level = 1;
      await reload();
      await waitFor(() => expect(radio(/공개/)).toBeChecked());

      await user.click(radio(/민감/));
      await clickSave();

      await toast('열람 등급을 저장했습니다');
      expect(clearance.puts).toEqual([{ securityLevelId: 3, expectedSecurityLevelId: 1 }]);
    });

    it('409 뒤 다시 읽기가 실패하면 고른 등급을 그대로 둔다', async () => {
      const clearance = clearanceServer(2, { reloadFails: true });
      const { user, radio, clickSave } = await openCard(clearance);
      clearance.state.level = 1;
      await user.click(radio(/민감/));

      await clickSave();
      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      // 저장 처리(다시 읽기 포함)가 끝나 버튼 문구가 「저장」으로 돌아온 뒤에 본다
      await clickSave();

      await waitFor(() => expect(clearance.puts).toHaveLength(2));
      expect(clearance.puts[1]).toEqual({ securityLevelId: 3, expectedSecurityLevelId: 2 });
      expect(screen.getByTestId('role-clearance-card')).toBeVisible();
      expect(radio(/민감/)).toBeChecked();
    });

    it('본인 하락 확인을 거친 저장도 충돌을 알린다', async () => {
      const clearance = clearanceServer(3, { callerLost: 9 });
      const { user, radio, clickSave } = await openCard(clearance);
      clearance.state.level = 4;
      await user.click(radio(/공개/));
      await clickSave();
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '낮추기' }));

      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() => expect(radio(/기밀/)).toBeChecked());
      expect(clearance.puts).toEqual([{ securityLevelId: 1, expectedSecurityLevelId: 3 }]);
      await waitFor(() => expect(radio(/기밀/)).toHaveFocus());
    });

    /** 다른 관리자가 새 등급(id 5)을 만들어 서버에 더한다. */
    const addLevel = (clearance: ReturnType<typeof clearanceServer>) => {
      clearance.state.levels = [...createLevels(), { ...createLevels()[3], id: 5, name: '극비', rank: 5 }];
    };

    it('지금 등급이 그사이 새로 만든 등급이면 등급 목록도 다시 읽어 선택해 보인다', async () => {
      const clearance = clearanceServer(2);
      const { user, radio, clickSave } = await openCard(clearance);
      addLevel(clearance);
      clearance.state.level = 5;
      await user.click(radio(/민감/));

      await clickSave();

      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      await waitFor(() => expect(radio(/극비/)).toBeChecked());
      expect(radio(/극비/)).toHaveFocus();
    });

    it('409 뒤 등급 목록만 다시 읽기에 실패해도 고른 등급을 그대로 둔다', async () => {
      const clearance = clearanceServer(2, { levelsReloadFails: true });
      const { user, radio, clickSave } = await openCard(clearance);
      addLevel(clearance);
      clearance.state.level = 5;
      await user.click(radio(/민감/));

      await clickSave();
      expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
      await clickSave();

      await waitFor(() => expect(clearance.puts).toHaveLength(2));
      // 화면이 보인 적 없는 등급(5)이 아니라 처음 본 등급(2)을 계속 기준으로 보낸다
      expect(clearance.puts[1]).toEqual({ securityLevelId: 3, expectedSecurityLevelId: 2 });
      expect(radio(/민감/)).toBeChecked();
    });

    it('409 뒤 다시 읽기가 404(그새 삭제)면 안내 후 목록으로 돌아간다', async () => {
      const clearance = clearanceServer(2, { roleGone: true });
      const { user, location, radio, clickSave } = await openCard(clearance);
      clearance.state.level = 1;
      await user.click(radio(/민감/));

      await clickSave();

      await waitFor(() => expect(location()).toBe('/admin/roles'));
      await leftDetail();
      expect(await toast(ROLE_GONE_MESSAGE)).toBeVisible();
    });

    it('409 뒤 다시 읽는 사이 화면을 떠났으면 늦은 404 를 알리지 않는다', async () => {
      const gate = createGate();
      const clearance = clearanceServer(2, { roleGone: true, reloadGate: gate.promise });
      const { user, location, radio, clickSave } = await openCard(clearance);
      clearance.state.level = 1;
      await user.click(radio(/민감/));
      await clickSave();
      await waitFor(() => expect(clearance.state.reloads).toBe(1));

      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      await user.click(await screen.findByRole('button', { name: '이탈' }));
      await leftDetail();
      gate.release();
      await sleep(100);

      expect(screen.queryByText(ROLE_GONE_MESSAGE)).toBeNull();
      expect(location()).toBe('/admin/roles');
    });

    it('409 뒤 다시 읽는 사이 새로 고른 등급은 지우지 않는다', async () => {
      const gate = createGate();
      const clearance = clearanceServer(2, { reloadGate: gate.promise });
      const { user, card, radio, clickSave } = await openCard(clearance);
      clearance.state.level = 1;
      await user.click(radio(/민감/));
      await clickSave();
      await waitFor(() => expect(clearance.state.reloads).toBe(1));

      await user.click(radio(/기밀/));
      gate.release();
      // 다시 읽기가 끝나 저장 중이 풀린 뒤에 본다
      await waitFor(() => expect(card.getByRole('button', { name: '저장' })).toBeEnabled());

      expect(radio(/기밀/)).toBeChecked();
      await clickSave();
      await waitFor(() => expect(clearance.puts).toHaveLength(2));
      expect(clearance.puts[1]).toEqual({ securityLevelId: 4, expectedSecurityLevelId: 2 });
    });

    it('409 직후 연결이 끊기면 저장 중에 머물지 않고 고른 등급을 그대로 둔다', async () => {
      const clearance = clearanceServer(2, { onConflict: () => onlineManager.setOnline(false) });
      const { user, radio, save, clickSave } = await openCard(clearance);
      try {
        clearance.state.level = 1;
        await user.click(radio(/민감/));
        await clickSave();

        expect(await toast(CONFLICT_MESSAGE)).toBeVisible();
        await waitFor(() => expect(save()).toBeEnabled());
        expect(radio(/민감/)).toBeChecked();
      } finally {
        act(() => onlineManager.setOnline(true));
      }
    });

    it('저장 뒤 다시 읽기가 실패해도 다음 저장은 저장한 등급을 기준으로 보낸다', async () => {
      const clearance = clearanceServer(2, { readFailsAfterSave: true });
      const { user, radio, save, clickSave } = await openCard(clearance);
      await user.click(radio(/민감/));
      await clickSave();
      await toast('열람 등급을 저장했습니다');
      await waitFor(() => expect(save()).toBeDisabled());
      expect(radio(/민감/)).toBeChecked();

      await user.click(radio(/공개/));
      await clickSave();

      await waitFor(() => expect(clearance.puts).toHaveLength(2));
      expect(clearance.puts[1]).toEqual({ securityLevelId: 1, expectedSecurityLevelId: 3 });
    });
  });

  /** WD-118: 열람 등급만 골라 두고 저장하지 않은 채 나가려 하면 이탈 경고가 뜬다 — 카드가 자기 draft 를 따로 들고 있어 가드가 몰랐다. */
  it('열람 등급을 바꾸고 저장하지 않은 채 「목록으로 돌아가기」를 누르면 이탈 경고가 뜬다 (WD-118)', async () => {
    const { user, location } = renderRole({
      handlers: [
        clearanceHandler(3, { securityLevelId: 2, userCount: 14 }),
        previewHandler(3, () => ({ callerLostDatasetCount: 0, topLevelRoleCountAfter: 1, roleUserCount: 14 })),
      ],
    });
    await ready();
    const card = within(await screen.findByTestId('role-clearance-card'));
    await user.click(await card.findByRole('radio', { name: /민감/ }));

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
    expect(location()).toBe('/admin/roles/3');

    // 원래 등급으로 되돌리면 경고 없이 이동한다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.click(card.getByRole('radio', { name: /내부/ }));
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    // 이동하고 상세 화면이 사라진 뒤에 경고 창 부재를 본다 — 클릭 직후에 보면 창이 뜨기 전에 통과한다 (WD-1663)
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('역할 상세 — 권한 할당·접근 설명·제목 (WD-814·WD-1068·WD-811)', () => {
  it('권한 할당 섹션이 한국어 카테고리 제목(h3)으로 묶여 그려지고 맵 밖 키는 원시 키로 보인다 (WD-811·WD-814)', async () => {
    // 한국어 라벨이 있는 키 3개 + 맵 밖 키(ontology2) 1개로 라벨 변환과 원시 키 폴백을 함께 본다
    renderRole({
      server: createRoleServer({
        isSystem: true,
        id: 1,
        catalog: [
          createPermission({ id: 1, code: 'dataset:read', description: '데이터셋 조회', category: 'dataset' }),
          createPermission({ id: 2, code: 'user:read', description: '사용자 조회', category: 'user' }),
          createPermission({ id: 3, code: 'proactive:read', description: '스마트 작업 조회', category: 'proactive' }),
          createPermission({ id: 4, code: 'ontology2:read', description: '맵 밖 조회', category: 'ontology2' }),
        ],
      }),
    });
    await ready();
    // 카드 제목은 h2 — 데이터셋 상세와 같은 h1 > h2 > h3 단계(글자 크기는 E2E @layout 이 잰다)
    for (const name of ['역할 정보', '데이터 열람 등급', '권한 할당']) {
      expect(await screen.findByRole('heading', { level: 2, name })).toBeVisible();
    }
    // 권한 카드(h2 '권한 할당' 이 든 카드) 안의 h3 만 모아 순서·텍스트를 확인한다 — 영문 키가 한국어 라벨로 바뀐다
    const permCard = screen.getByRole('heading', { level: 2, name: '권한 할당' }).closest('[data-slot="card"]') as HTMLElement;
    const titles = within(permCard).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(['데이터셋', '사용자', '스마트 작업', 'ontology2']);
  });

  it('역할 상세 권한 카드가 카테고리별로 그려지고 권한 이름·저장 버튼이 보인다', async () => {
    renderRole();
    await ready();
    expect(await screen.findByText('권한 할당')).toBeVisible();
    // 서버는 소문자 키(dataset, pipeline, admin)를 보내고 화면은 한국어 라벨로 보인다. admin 은 라벨 맵 밖 키라 원시 키 폴백이다.
    expect(screen.getByRole('heading', { level: 3, name: '데이터셋' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: '파이프라인' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'admin' })).toBeVisible();
    expect(screen.getByText('DATASET_READ')).toBeVisible();
    expect(screen.getByText('PIPELINE_READ')).toBeVisible();
    expect(screen.getByRole('button', { name: '권한 저장' })).toBeVisible();
  });

  it('권한 할당에 「보안」 카테고리와 PYTHON 등급 범위 읽기 안내가 보인다 (WD-29)', async () => {
    renderRole({
      server: createRoleServer({
        catalog: [
          createPermission({ id: 101, code: 'security:settings', description: '보안 등급·정책 관리', category: 'security' }),
          createPermission({ id: 102, code: 'pipeline:python_execute', description: 'Python 스텝 실행', category: 'pipeline' }),
        ],
      }),
    });
    await ready();
    expect(await screen.findByRole('heading', { level: 3, name: '보안' })).toBeVisible();
    // WD-29 이후 Python 스텝은 실행 주체 등급 범위 안에서만 읽는다 — 우회 경고 대신 범위 안내를 보인다
    expect(
      screen.getByText(
        /Python 스크립트는 실행 주체의 열람 등급 안의 데이터만 읽습니다\(트리거 실행은 트리거를 만든 사용자\s+기준\)\. 허용 목록이 필요한 등급은 읽을 수 없습니다\./,
      ),
    ).toBeVisible();
    expect(screen.queryByText(/통제를 우회할 수 있습니다/)).toBeNull();
  });

  it('권한 체크박스가 옆의 한국어 설명을 접근 설명으로 알린다 (WD-1068)', async () => {
    renderRole();
    await ready();
    expect(await screen.findByRole('checkbox', { name: 'DATASET_READ' })).toHaveAccessibleDescription('데이터셋 조회');
    expect(screen.getByRole('checkbox', { name: 'PIPELINE_WRITE' })).toHaveAccessibleDescription('파이프라인 수정');
  });

  it('Python 실행 권한은 설명과 읽기 범위 안내를 함께 알린다 (WD-1068)', async () => {
    renderRole({
      server: createRoleServer({
        catalog: [
          ...createPermissions(),
          createPermission({ id: 6, code: 'pipeline:python_execute', description: 'Python 스크립트 실행', category: 'pipeline' }),
        ],
      }),
    });
    await ready();
    expect(await screen.findByRole('checkbox', { name: 'pipeline:python_execute' })).toHaveAccessibleDescription(
      /^Python 스크립트 실행 Python 스크립트는 실행 주체의 열람 등급 안의 데이터만 읽습니다/,
    );
  });

  it('설명이 없는 권한은 없는 id 를 가리키지 않는다 (WD-1068)', async () => {
    renderRole({
      server: createRoleServer({
        catalog: [createPermission({ id: 1, code: 'DATASET_READ', description: '', category: 'dataset' })],
      }),
    });
    await ready();
    const box = await screen.findByRole('checkbox', { name: 'DATASET_READ' });
    expect(box).not.toHaveAttribute('aria-describedby');
  });

  it('열람 등급 라디오가 각 등급 설명을 접근 설명으로 알린다 (WD-1068)', async () => {
    renderRole();
    await ready();
    const radios = await within(await screen.findByTestId('role-clearance-card')).findAllByRole('radio');
    expect(radios.length).toBeGreaterThan(1);
    const descs: string[] = [];
    for (const radio of radios) {
      // 이 라디오를 품은 라벨(Label) 안의 설명 텍스트와 접근 설명이 같아야 한다(순서·스타일 클래스에 기대지 않는다)
      const text = radio.closest('label')!.querySelector('[id$="-desc"]')!.textContent!.trim();
      expect(text).not.toBe('');
      expect(radio).toHaveAccessibleDescription(text);
      descs.push(text);
    }
    expect(descs[0]).not.toBe(descs[1]);
  });

  it('권한 체크박스를 누르면 선택이 바뀐다', async () => {
    const { user } = renderRole();
    await ready();
    // 초기 권한: DATASET_READ(id=1), DATASET_WRITE(id=2) — PIPELINE_READ 는 역할에 미포함
    expect(await screen.findByRole('checkbox', { name: /DATASET_READ/ })).toBeChecked();
    const pipelineRead = screen.getByRole('checkbox', { name: /PIPELINE_READ/ });
    expect(pipelineRead).not.toBeChecked();
    await user.click(pipelineRead);
    expect(pipelineRead).toBeChecked();
  });

  it('권한 저장 — PUT 본문에 선택한 권한과 편집 기준이 실리고 성공 토스트가 뜬다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await user.click(await screen.findByRole('checkbox', { name: /PIPELINE_READ/ }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await toast('권한이 저장되었습니다.');
    expect(roleServer.permissionPuts).toEqual([{ permissionIds: [1, 2, 3], expectedPermissionIds: [1, 2] }]);
  });

  it('저장 중에 더 바꾼 체크는 저장이 끝나도 남고, 다음 저장의 기준은 서버 값이다 (WD-1974)', async () => {
    const gate = createGate();
    const roleServer = createRoleServer();
    // 첫 저장의 응답만 붙잡는다 — 요청은 가짜 서버가 처리한다(본문 없는 return 이면 다음 핸들러로 넘어간다)
    const hold = http.put(`${API}/roles/3/permissions`, async () => {
      await gate.promise;
    });
    const { user } = renderRole({ server: roleServer, handlers: [hold] });
    await ready();
    const read = await screen.findByRole('checkbox', { name: /DATASET_READ/ });
    const write = screen.getByRole('checkbox', { name: /DATASET_WRITE/ });
    const pipelineRead = screen.getByRole('checkbox', { name: /PIPELINE_READ/ });
    await user.click(write);
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    // 저장 중에 하나를 더 켜고 하나를 더 끈다
    await user.click(pipelineRead);
    await user.click(read);
    act(() => gate.release());

    await toast('권한이 저장되었습니다.');
    await waitFor(() => expect(roleServer.permissionPuts).toEqual([{ permissionIds: [1], expectedPermissionIds: [1, 2] }]));
    expect(pipelineRead).toBeChecked();
    expect(read).not.toBeChecked();
    expect(write).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await waitFor(() => expect(roleServer.permissionPuts).toHaveLength(2));
    expect(roleServer.permissionPuts[1]).toEqual({ permissionIds: [3], expectedPermissionIds: [1] });
  });

  it('확인 창의 「권한 해제」를 빠르게 두 번 눌러도 저장은 한 번만 나간다 (WD-1974)', async () => {
    const { user, roleServer } = renderRole({ server: createRoleServer({ permissionIds: [1] }) });
    await ready();
    await user.click(await screen.findByRole('checkbox', { name: /DATASET_READ/ }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    const confirm = await screen.findByRole('button', { name: '권한 해제' });
    // 닫힘 애니메이션 동안의 두 번째 클릭 — 렌더 사이 틈 없이 잇달아 보낸다
    act(() => {
      confirm.click();
      confirm.click();
    });
    await toast('권한이 저장되었습니다.');
    await sleep(100);
    expect(roleServer.permissionPuts).toHaveLength(1);
  });

  // #567: 권한을 전부 해제하고 저장을 시도하면 확인 다이얼로그 없이 즉시 반영되면 안 된다 (#512와 동일 패턴)
  it('선택된 권한이 0개가 되면 저장 전 확인 다이얼로그가 표시되고 확인해야 PUT 한다 (#567)', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    const read = await screen.findByRole('checkbox', { name: /DATASET_READ/ });
    const write = screen.getByRole('checkbox', { name: /DATASET_WRITE/ });
    expect(read).toBeChecked();
    expect(write).toBeChecked();
    await user.click(read);
    await user.click(write);
    expect(read).not.toBeChecked();
    expect(write).not.toBeChecked();

    // 권한 저장 클릭 — API가 즉시 호출되지 않고 확인 다이얼로그가 먼저 떠야 한다
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(
      screen.getByText('이 역할의 모든 권한을 해제하면 이 역할을 사용 중인 모든 사용자가 해당 권한을 즉시 잃습니다. 계속하시겠습니까?'),
    ).toBeVisible();
    await sleep(100);
    expect(roleServer.permissionPuts).toHaveLength(0);

    // 취소 시 API가 호출되지 않아야 한다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await sleep(100); // 늦게 나가는 PUT 이 있어도 센 뒤에 도착하지 않게 기다린다
    expect(roleServer.permissionPuts).toHaveLength(0);

    // 다시 저장 시도 후 확인을 누르면 그때 PUT이 호출되어야 한다
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await user.click(await screen.findByRole('button', { name: '권한 해제' }));
    await waitFor(() => expect(roleServer.permissionPuts).toHaveLength(1));
    expect(roleServer.permissionPuts[0].permissionIds).toEqual([]);
  });
});

describe('역할 상세 — 이름·설명 입력 상태 (#646·WD-817·WD-865·refs #3)', () => {
  it('시스템 역할은 이름·설명 칸과 저장 버튼이 잠긴다 (#646·refs #3)', async () => {
    // 버그: "역할 이름"에는 disabled={role.isSystem}가 있었으나 "설명"에는 누락되어 저장이 막힌 시스템 역할에서도 설명 칸이 편집 가능해 보였다 (#646).
    // 저장 버튼도 isSavingRole 만 보고 role.isSystem 을 보지 않아 활성화된 채로 표시됐다(refs #3).
    renderRole({ server: createRoleServer({ id: 1, isSystem: true }) });
    await ready();
    expect(await screen.findByText('시스템 역할')).toBeVisible();
    expect(nameInput()).toBeDisabled();
    expect(descInput()).toBeDisabled();
    expect(roleInfoSave()).toBeDisabled();
    // 권한 저장도 시스템 역할에서는 실제 disabled 다 — 저장 중 잠금(aria-disabled)과 다르다 (WD-1974)
    expect(screen.getByRole('button', { name: '권한 저장' })).toBeDisabled();
  });

  it('커스텀 역할 상세에서는 설명 칸이 편집 가능하다 (#646)', async () => {
    // isSystem=false 역할(EDITOR)은 이름/설명 모두 편집 가능해야 한다 — 시스템 역할에만 적용되는 회귀 방지
    const { user } = renderRole();
    await ready();
    await fill(user, descInput(), '편집 가능 확인');
    expect(descInput()).toBeEnabled();
    expect(descInput()).toHaveValue('편집 가능 확인');
  });

  // WD-817: 상세 화면의 역할 이름 칸도 생성 다이얼로그와 같은 스키마라, 고칠 수 있는 사용자 역할이면 필수 * 와
  // 규칙 안내(#role-name-desc)가 보이고 칸의 aria-describedby 로 이어진다.
  it('편집 가능한 역할 상세의 역할 이름 칸에 필수 표시와 규칙 안내가 이어진다 (WD-817)', async () => {
    renderRole();
    await ready();
    const input = nameInput();
    expect(input).toHaveValue('EDITOR');
    expect(input).toBeEnabled();
    expect(document.querySelector('label[for="role-name"]')).toHaveTextContent('역할 이름*');
    expect(input).toHaveAttribute('aria-required', 'true');
    const desc = document.getElementById('role-name-desc')!;
    expect(desc).toHaveTextContent('대문자로 시작');
    expect(desc).toHaveTextContent('DATA_EDITOR');
    expect(input.getAttribute('aria-describedby')).toMatch(/role-name-desc/);
  });

  // WD-817 리뷰: 시스템 역할은 칸이 잠겨 고칠 수 없으니, 규칙 안내도 필수 표시(*·aria-required)도 보이지 않는다.
  it('시스템 역할 상세의 잠긴 역할 이름 칸에는 필수 표시·규칙 안내가 없다 (WD-817)', async () => {
    renderRole({ server: createRoleServer({ id: 1, isSystem: true }) });
    await ready();
    const input = nameInput();
    expect(input).toHaveValue('USER');
    expect(input).toBeDisabled();
    expect(document.querySelector('label[for="role-name"]')).toHaveTextContent(/^역할 이름$/);
    expect(input).not.toHaveAttribute('aria-required', 'true');
    expect(document.getElementById('role-name-desc')).toBeNull();
  });

  it('설명 256자 저장은 설명 칸 오류이고 요청이 나가지 않는다 (WD-865)', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    expect(descInput()).toHaveAccessibleDescription(/255자까지/);
    await fill(user, descInput(), 'ㄱ'.repeat(256));
    await user.click(roleInfoSave());

    await waitFor(() => expect(descInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText('설명은 255자 이내여야 합니다')).toBeVisible();
    await sleep(100); // 오류가 보여도 요청이 같이 나가는 결함을 늦은 도착까지 잡는다
    expect(roleServer.puts).toHaveLength(0);
  });
});

describe('역할 상세 — 이름·설명 저장', () => {
  it('역할 정보 저장 — PUT 본문에 바꾼 이름이 실리고 성공 토스트가 뜬다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await fill(user, nameInput(), 'EDITOR_NEW');
    await user.click(roleInfoSave());

    await toast('역할 정보가 업데이트되었습니다.');
    expect(roleServer.puts[0]).toMatchObject({ name: 'EDITOR_NEW', description: '편집자 역할' });
  });

  it('끝 공백이 붙어 저장된 옛 역할은 설명만 고쳐도 공백을 잘라 저장된다 (WD-279)', async () => {
    // 서버가 이름 규칙을 검사하기 전에 저장된 비정상 이름 — 입력란에서는 끝 공백이 보이지 않는다
    const { user, roleServer, location } = renderRole({ server: createRoleServer({ name: 'EDITOR ' }) });
    await ready();
    await fill(user, descInput(), '설명만 고침');
    await user.click(roleInfoSave());

    await toast('역할 정보가 업데이트되었습니다.');
    expect(roleServer.puts[0]).toMatchObject({ name: 'EDITOR', description: '설명만 고침' });
    expect(screen.queryByText('역할 이름은 대문자, 숫자, 밑줄만 허용됩니다')).toBeNull();
    // 입력란도 잘린 이름으로 맞춰져, 저장 직후 나가도 「저장하지 않은 변경사항」 경고가 뜨지 않는다(WD-119 회귀 방지)
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 옛 화면(역할 상세)이 사라진 뒤 대화상자 부재를 본다 (WD-1663)
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('시스템 역할과 같은 이름으로 바꾸면 끝 공백을 잘라 보내고 서버의 중복 안내가 보인다 (WD-279)', async () => {
    const bodies: unknown[] = [];
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json(roleErrorBody(400, '이미 존재하는 역할 이름입니다: ADMIN'), { status: 400 });
        }),
      ],
    });
    await ready();
    await fill(user, nameInput(), 'ADMIN ');
    await user.click(roleInfoSave());
    // 끝 공백은 잘라 보내 서버의 이름 규칙이 아닌 중복 검사에 걸린다
    expect(await screen.findByText('이미 존재하는 역할 이름입니다: ADMIN')).toBeVisible();
    expect(bodies[0]).toMatchObject({ name: 'ADMIN' });
  });
});

describe('역할 상세 — 이름·설명 동시 편집 충돌 (WD-575)', () => {
  it('저장이 처음 읽은 updatedAt 을 싣고, 그사이 이름이 바뀌었으면 충돌 안내 후 다시 불러오면 최신 이름이 보인다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    // 이 화면을 연 뒤 다른 관리자가 이름을 바꿨다. 옛 화면에서 설명만 고쳐 저장한다.
    roleServer.otherAdminRenames();
    await fill(user, descInput(), 'B 가 고친 설명');
    await user.click(roleInfoSave());

    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    expect(dialog).toHaveTextContent('역할 정보');
    expect(roleServer.puts[0]).toMatchObject({
      name: 'EDITOR',
      description: 'B 가 고친 설명',
      expectedUpdatedAt: '2026-01-01T09:00:00.123456',
    });
    // 먼저 바꾼 이름이 옛 이름으로 되돌려지지 않았다
    expect(roleServer.state().name).toBe('EDITOR_RENAMED');
    // 충돌은 입력란 아래 오류가 아니라 안내 창으로만 알린다
    expect(screen.queryByText('다른 관리자가 이 역할의 이름·설명을 바꿨습니다', { exact: false })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR_RENAMED'));
    expect(descInput()).toHaveValue('편집자 역할');

    // 새 기준으로 다시 저장하면 통과한다
    await fill(user, descInput(), '다시 고친 설명');
    await user.click(roleInfoSave());
    await toast('역할 정보가 업데이트되었습니다.');
    expect(roleServer.puts[1]).toMatchObject({ name: 'EDITOR_RENAMED', expectedUpdatedAt: '2026-01-01T09:00:01.654321' });
    expect(roleServer.state().description).toBe('다시 고친 설명');
  });

  /** 「다시 불러오기」 조회를 붙든 채 창을 닫고, 새 값을 치고 다시 저장해 새 충돌 창을 연다(WD-1740) */
  async function dismissReloadThenConflictAgain(response?: () => Response) {
    const { user, roleServer } = renderRole();
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    roleServer.otherAdminRenames();
    await fill(user, descInput(), '첫 설명');
    await user.click(roleInfoSave());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    const held = await reloadThenDismiss(user, dialog, `${API}/roles/${roleServer.id}`, response);

    await fill(user, descInput(), '닫은 뒤 친 설명');
    await user.click(roleInfoSave());
    await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await releaseHeldReload(held.release);
  }

  it('조회 중 창을 닫으면 늦게 온 응답이 입력과 새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    await dismissReloadThenConflictAgain();

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    // 창 뒤의 폼은 접근성 트리에서 숨으므로 hidden 으로 찾는다
    expect(screen.getByRole('textbox', { name: /^설명/, hidden: true })).toHaveValue('닫은 뒤 친 설명');
    expect(screen.getByRole('textbox', { name: /^역할 이름/, hidden: true })).toHaveValue('EDITOR');
  });

  it('닫은 뒤 옛 조회가 실패해도 토스트를 띄우지 않는다 (WD-1740)', async () => {
    await dismissReloadThenConflictAgain(() => new HttpResponse(null, { status: 500 }));

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);
  });

  it('「내 변경으로 덮어쓰기」는 expectedUpdatedAt 없이 다시 저장한다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    roleServer.otherAdminRenames();
    await fill(user, descInput(), '내 설명');
    await user.click(roleInfoSave());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(roleServer.puts).toHaveLength(2);
    expect(roleServer.puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(roleServer.state()).toMatchObject({ name: 'EDITOR', description: '내 설명' });
  });

  it('저장에 성공하면 새 updatedAt 을 다음 저장의 기준으로 삼아 자기 저장과 충돌하지 않는다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    await fill(user, descInput(), '첫 저장');
    await user.click(roleInfoSave());
    await toast('역할 정보가 업데이트되었습니다.');

    await fill(user, descInput(), '두 번째 저장');
    await user.click(roleInfoSave());
    await waitFor(() => expect(roleServer.state().description).toBe('두 번째 저장'));
    expect(roleServer.puts[0].expectedUpdatedAt).toBe('2026-01-01T09:00:00.123456');
    expect(roleServer.puts[1].expectedUpdatedAt).toBe('2026-01-01T09:00:01.654321');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('권한을 저장해 역할을 다시 읽어도 이름·설명의 기준은 바뀌지 않아, 그사이 바뀐 이름을 옛 이름으로 되돌리지 않는다', async () => {
    const { user, roleServer } = renderRole();
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    // 다른 관리자가 이름을 바꾼 뒤, 이 화면에서 권한부터 저장한다(권한 저장은 역할을 다시 읽는다)
    roleServer.otherAdminRenames();
    await user.click(screen.getByRole('checkbox', { name: 'PIPELINE_READ' }));
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await toast('권한이 저장되었습니다.');

    // 폼에는 여전히 옛 이름이 남아 있다 — 설명만 고쳐 저장하면 처음 기준으로 비교돼 충돌로 거부돼야 한다
    await fill(user, descInput(), '권한 저장 뒤 설명');
    await user.click(roleInfoSave());
    expect(await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' })).toBeVisible();
    expect(roleServer.puts[0].expectedUpdatedAt).toBe('2026-01-01T09:00:00.123456');
    expect(roleServer.state().name).toBe('EDITOR_RENAMED');
  });
});

describe('역할 상세 — 지난 저장 오류 (WD-866·WD-865)', () => {
  /** 이름 중복 400 응답 문구 */
  const DUP_MSG = '이미 존재하는 역할 이름입니다: USER';

  it('저장 실패 오류는 이름·설명을 고치면 사라진다 (WD-866)', async () => {
    // 이름 저장은 항상 400 — 보낸 본문은 모아 둔다.
    const payloads: unknown[] = [];
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, async ({ request }) => {
          payloads.push(await request.json());
          return HttpResponse.json(roleErrorBody(400, DUP_MSG), { status: 400 });
        }),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    await fill(user, nameInput(), 'USER');
    await user.click(roleInfoSave());
    expect(await screen.findByText(DUP_MSG)).toBeVisible();
    // 입력한 이름이 그대로 저장 요청에 실렸다
    expect(payloads[0]).toMatchObject({ name: 'USER', description: '편집자 역할' });

    // 값을 안 바꾸면 지워지지 않는다 — 입력 없이 칸만 떠나도(blur) 그대로다
    await user.tab();
    expect(screen.getByText(DUP_MSG)).toBeVisible();

    // 이름을 고치면 사라진다
    await fill(user, nameInput(), 'TESTROLE2');
    await waitFor(() => expect(screen.queryByText(DUP_MSG)).toBeNull());

    // 다시 저장(여전히 400) → 다시 보인다
    await user.click(roleInfoSave());
    expect(await screen.findByText(DUP_MSG)).toBeVisible();
    expect(payloads[1]).toMatchObject({ name: 'TESTROLE2' });

    // 이름 칸 오류(WD-1102)라 설명만 고치면 남고, 이름을 고쳐야 사라진다
    await fill(user, descInput(), '다른 설명');
    expect(screen.getByText(DUP_MSG)).toBeVisible();
    await fill(user, nameInput(), 'TESTROLE3');
    await waitFor(() => expect(screen.queryByText(DUP_MSG)).toBeNull());
  });

  it('저장 요청 중에 이름을 고치면 늦게 온 실패 오류를 띄우지 않는다 (WD-866)', async () => {
    // PUT 응답을 붙잡아 두었다가, 이름을 고친 뒤에 400 을 돌려준다
    const gate = createGate();
    let received = 0;
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json(roleErrorBody(400, DUP_MSG), { status: 400 });
        }),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    await fill(user, nameInput(), 'USER');
    await user.click(roleInfoSave());
    await waitFor(() => expect(received).toBe(1));
    // 응답이 오기 전에 이름을 고친다
    await fill(user, nameInput(), 'TESTROLE2');
    gate.release();

    // 저장이 끝나(버튼이 다시 눌림) 실패가 처리된 뒤에도 옛 값의 오류는 보이지 않는다
    await waitFor(() => expect(roleInfoSave()).toBeEnabled());
    await sleep(50);
    expect(screen.queryByText(DUP_MSG)).toBeNull();
    expect(nameInput()).toHaveValue('TESTROLE2');
  });

  it('저장 중에 고쳤어도 400 이 아닌 실패(500)는 토스트로 알린다 (WD-866)', async () => {
    const SERVER_MSG = '서버 오류로 저장하지 못했습니다';
    const gate = createGate();
    let received = 0;
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json(roleErrorBody(500, SERVER_MSG), { status: 500 });
        }),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    await fill(user, nameInput(), 'USER');
    await user.click(roleInfoSave());
    await waitFor(() => expect(received).toBe(1));
    await fill(user, nameInput(), 'TESTROLE2');
    gate.release();

    // 저장되지 않았다는 사실은 그대로라 토스트로 알린다 — 고친 입력란 아래에는 붙이지 않는다
    const shown = await toast(SERVER_MSG);
    expect(shown.closest('[data-sonner-toast]')).not.toBeNull();
    await waitFor(() => expect(roleInfoSave()).toBeEnabled());
    expect(nameInput()).toHaveValue('TESTROLE2');
    expect(within(nameInput().closest('form')!).queryByText(SERVER_MSG)).toBeNull();
  });

  it('서버가 설명 칸에 붙인 오류는 설명을 고치면 사라진다 (WD-866·WD-865)', async () => {
    const FIELD_MSG = '설명에 쓸 수 없는 문자가 있습니다';
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, () =>
          HttpResponse.json(roleErrorBody(400, '입력값이 올바르지 않습니다', { errors: { description: FIELD_MSG } }), { status: 400 }),
        ),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));

    await fill(user, descInput(), '새 설명');
    await user.click(roleInfoSave());
    expect(await screen.findByText(FIELD_MSG)).toBeVisible();

    await fill(user, descInput(), '새 설명 2');
    await waitFor(() => expect(screen.queryByText(FIELD_MSG)).toBeNull());
  });
});

describe('역할 상세 — 저장 오류 표시 (WD-1102)', () => {
  const DUP = '이미 존재하는 역할 이름입니다: ADMIN';

  /** 이름 중복 400 을 돌려주는 PUT — 필드 errors 없는 서버의 이름 중복 응답. */
  const dupNameHandler = () => http.put(`${API}/roles/3`, () => HttpResponse.json(roleErrorBody(400, DUP), { status: 400 }));

  /**
   * 역할 3 에서 이름을 바꿔 저장 → 409 충돌 창 → 「내 변경으로 덮어쓰기」까지 진행하고, 덮어쓰기 PUT 을 붙잡아 둔 채 돌려준다.
   * 기준(expectedUpdatedAt)을 실은 저장은 늘 409, 기준이 없는 덮어쓰기 저장은 release() 할 때까지 붙잡았다가 주어진 응답을 준다 —
   * 덮어쓰기 요청이 진행 중일 때 입력을 고치는 경우를 시간에 기대지 않고 만든다.
   */
  async function openHeldOverwrite(name: string, status: number, body: Record<string, unknown>) {
    const gate = createGate();
    let overwrites = 0;
    const view = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, async ({ request }) => {
          if (((await request.json()) as { expectedUpdatedAt?: string }).expectedUpdatedAt) {
            return HttpResponse.json(roleErrorBody(409, '다른 관리자가 먼저 바꿨습니다', { code: 'EDIT_CONFLICT' }), { status: 409 });
          }
          overwrites += 1;
          await gate.promise;
          return HttpResponse.json(body, { status });
        }),
      ],
    });
    await ready();
    const input = nameInput();
    await waitFor(() => expect(input).toHaveValue('EDITOR'));
    await fill(view.user, input, name);
    await view.user.click(roleInfoSave());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await view.user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(overwrites).toBe(1));
    return { ...view, release: gate.release, dialog, input };
  }

  it('중복 이름 400 은 이름 칸 오류(alert·aria-invalid·aria-describedby)로 보이고 이름을 고치면 지워진다', async () => {
    const { user, roleServer } = renderRole({ handlers: [dupNameHandler()] });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    const input = nameInput();
    await fill(user, input, 'ADMIN');
    await user.click(roleInfoSave());

    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    const alert = document.getElementById('role-name-error')!;
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(DUP);
    expect(input.getAttribute('aria-describedby')).toMatch(/role-name-error/);
    // 공통 오류 영역에 같은 문구가 겹쳐 나오지 않는다
    expect(screen.getAllByText(DUP)).toHaveLength(1);

    // 설명 칸을 고쳐도 이름 칸 오류는 남는다
    await fill(user, descInput(), '설명 추가');
    expect(alert).toBeVisible();

    // 이름을 고치면 오류가 지워진다
    await fill(user, input, 'ADMIN2');
    await waitFor(() => expect(document.getElementById('role-name-error')).toBeNull());
    expect(input).not.toHaveAttribute('aria-invalid', 'true');

    // 오류 뒤 다시 저장이 성공하면 이름 칸 오류가 남지 않는다
    server.use(...roleServer.handlers);
    await user.click(roleInfoSave());
    await toast('역할 정보가 업데이트되었습니다.');
    expect(document.getElementById('role-name-error')).toBeNull();
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('400 에 name 필드 오류가 실리면 이름 칸에 붙고 공통 문구는 보이지 않는다', async () => {
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, () =>
          HttpResponse.json(roleErrorBody(400, '입력값 검증 실패', { errors: { name: '역할 이름 형식이 올바르지 않습니다' } }), { status: 400 }),
        ),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    await fill(user, nameInput(), 'BAD_NAME');
    await user.click(roleInfoSave());

    const alert = await waitFor(() => {
      const el = document.getElementById('role-name-error');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(alert).toHaveTextContent('역할 이름 형식이 올바르지 않습니다');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('입력값 검증 실패')).toBeNull();
  });

  it('이름을 바꾸지 않은 저장의 필드 없는 400 은 공통 오류로 보이고 설명을 고치면 지워진다', async () => {
    const text = '시스템 역할의 이름·설명은 바꿀 수 없습니다';
    const { user } = renderRole({
      handlers: [http.put(`${API}/roles/3`, () => HttpResponse.json(roleErrorBody(400, text), { status: 400 }))],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    // 설명만 고친다 — 이름은 저장된 값 그대로
    await fill(user, descInput(), '설명만 바꿈');
    await user.click(roleInfoSave());

    expect(await screen.findByText(text)).toHaveAttribute('role', 'alert');
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('role-name-error')).toBeNull();

    // 공통 오류는 이름·설명 편집 시 지워진다
    await fill(user, descInput(), '설명만 바꿈 2');
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
  });

  it('메시지 없는 400 은 이름 칸이 아니라 공통 오류로 보인다', async () => {
    const { user } = renderRole({
      handlers: [http.put(`${API}/roles/3`, () => HttpResponse.json(roleErrorBody(400), { status: 400 }))],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    await fill(user, nameInput(), 'NEWNAME');
    await user.click(roleInfoSave());

    expect(await screen.findByText('역할 업데이트에 실패했습니다.')).toHaveAttribute('role', 'alert');
    expect(document.getElementById('role-name-error')).toBeNull();
  });

  it('저장 500 은 공통 오류(alert)로 보이고 이름 칸은 오류가 아니다', async () => {
    const { user } = renderRole({
      handlers: [http.put(`${API}/roles/3`, () => HttpResponse.json(roleErrorBody(500, '서버 오류'), { status: 500 }))],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    await fill(user, nameInput(), 'NEWNAME');
    await user.click(roleInfoSave());

    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((a) => a.textContent === '서버 오류')).toBe(true);
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('role-name-error')).toBeNull();
  });

  it('덮어쓰기 저장이 중복 이름 400 이면 충돌 창을 닫고 이름 칸 오류로 보인다', async () => {
    // 첫 PUT 은 409 편집 충돌, 덮어쓰기(두 번째) PUT 은 중복 이름 400
    let puts = 0;
    const { user } = renderRole({
      handlers: [
        http.put(`${API}/roles/3`, () => {
          puts += 1;
          return puts === 1
            ? HttpResponse.json(roleErrorBody(409, '다른 관리자가 먼저 바꿨습니다', { code: 'EDIT_CONFLICT' }), { status: 409 })
            : HttpResponse.json(roleErrorBody(400, DUP), { status: 400 });
        }),
      ],
    });
    await ready();
    await waitFor(() => expect(nameInput()).toHaveValue('EDITOR'));
    await fill(user, nameInput(), 'ADMIN');
    await user.click(roleInfoSave());

    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(document.getElementById('role-name-error')).toHaveTextContent(DUP));
  });

  it('덮어쓰기 중 입력을 고친 뒤 400 이 오면 충돌 창을 닫고 옛 오류는 붙이지 않는다', async () => {
    const { release, input } = await openHeldOverwrite('ADMIN', 400, roleErrorBody(400, DUP));

    // 창 뒤 입력란 값을 프로그램으로 바꾼다 — 「저장 중 편집」 갈래를 만든다
    fireEvent.change(input, { target: { value: 'ADMIN2' } });
    release();

    // 400 은 입력 문제 — 창이 닫히고, 고친 입력에 옛 오류는 붙지 않는다
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.getElementById('role-name-error')).toBeNull();
    expect(input).toHaveValue('ADMIN2');
  });

  it('덮어쓰기 저장이 500 이면 창을 열어 둔 채 토스트로 알리고 창 뒤에는 오류를 쓰지 않는다', async () => {
    const SERVER_MSG = '서버 오류로 저장하지 못했습니다';
    const { release, dialog, input } = await openHeldOverwrite('NEWNAME', 500, roleErrorBody(500, SERVER_MSG));
    release();

    const shown = await toast(SERVER_MSG);
    expect(shown.closest('[data-sonner-toast]')).not.toBeNull();
    // 창은 그대로 — 다시 덮어쓰거나 다시 불러올 수 있다
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' })).toBeEnabled();
    // 창 뒤 역할 오류 영역에는 쓰지 않는다
    expect(within(input.closest('form')!).queryByText(SERVER_MSG)).toBeNull();
  });
});

describe('역할 상세 — 이탈 가드 (#636·WD-118·WD-119)', () => {
  it('설명 칸이 dirty 면 「목록으로 돌아가기」가 이탈 확인 창을 띄우고 이동하지 않는다 (#636)', async () => {
    const { user, location } = renderRole();
    await ready();
    await fill(user, descInput(), '636-unsaved-change-probe');

    // dirty 상태이므로 즉시 이동하면 안 되고 확인 다이얼로그가 떠야 한다
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
    expect(location()).toBe('/admin/roles/3');
  });

  it('이탈 창에서 취소하면 페이지에 머물고 입력값이 보존된다 (#636)', async () => {
    const { user, location } = renderRole();
    await ready();
    await fill(user, descInput(), '636-unsaved-change-probe');
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    expect(descInput()).toHaveValue('636-unsaved-change-probe');
    expect(location()).toBe('/admin/roles/3');
  });

  it('이탈 창에서 이탈을 누르면 역할 목록으로 이동한다 (#636)', async () => {
    const { user, location } = renderRole();
    await ready();
    await fill(user, descInput(), '636-unsaved-change-probe');
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/admin/roles'));
  });

  /**
   * WD-118 회귀 방지 — 가드가 이름·설명 폼의 isDirty 만 봐서, 권한 체크박스만 바꾸고 이동하면
   * 경고 없이 변경이 버려졌다. 권한 체크 변경도 미저장 변경으로 봐야 한다.
   */
  it('권한 체크만 바꾸고 「목록으로 돌아가기」를 누르면 이탈 창이 뜨고, 취소하면 체크가 남는다 (WD-118)', async () => {
    const { user, location } = renderRole();
    await ready();
    const pipelineRead = await screen.findByRole('checkbox', { name: /PIPELINE_READ/ });
    await user.click(pipelineRead);
    expect(pipelineRead).toBeChecked();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
    expect(location()).toBe('/admin/roles/3');

    // 취소하면 체크한 권한이 그대로 남아 있어야 한다
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(pipelineRead).toBeChecked();
  });

  it('권한 체크를 바꿨다가 원래대로 되돌리면 창 없이 이동한다 (WD-118)', async () => {
    const { user, location } = renderRole();
    await ready();
    const pipelineRead = await screen.findByRole('checkbox', { name: /PIPELINE_READ/ });
    await user.click(pipelineRead);
    await user.click(pipelineRead);
    expect(pipelineRead).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    // 이동하고 상세 화면이 사라진 뒤에 경고 창 부재를 본다 (WD-1663)
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('권한을 저장한 뒤에는 창 없이 이동한다 (WD-118)', async () => {
    // 저장 뒤 재조회는 새 권한(PIPELINE_READ 포함)을 돌려준다 — 기준이 저장 상태로 바뀌어야 경고가 사라진다(가짜 서버가 그렇게 응답한다).
    const { user, location, roleServer } = renderRole();
    await ready();
    const pipelineRead = await screen.findByRole('checkbox', { name: /PIPELINE_READ/ });
    await user.click(pipelineRead);
    await user.click(screen.getByRole('button', { name: '권한 저장' }));
    await toast('권한이 저장되었습니다.');
    expect(roleServer.permissionPuts).toEqual([{ permissionIds: [1, 2, 3], expectedPermissionIds: [1, 2] }]);
    expect(pipelineRead).toBeChecked();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    // 이동하고 상세 화면이 사라진 뒤에 경고 창 부재를 본다 (WD-1663)
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  /**
   * WD-119 회귀 방지 — 이름·설명 저장 성공 뒤 폼 기준값을 바꾸지 않아 isDirty 가 남고,
   * 「역할 정보가 업데이트되었습니다」 직후 이동해도 미저장 경고가 떴다.
   */
  it('역할 정보를 저장한 직후 「목록으로 돌아가기」는 경고 없이 이동한다 (WD-119)', async () => {
    const { user, location, roleServer } = renderRole();
    await ready();
    await fill(user, descInput(), '저장한 뒤 경고가 없어야 하는 설명');
    await user.click(roleInfoSave());
    await toast('역할 정보가 업데이트되었습니다.');
    expect(roleServer.puts[0]).toMatchObject({ description: '저장한 뒤 경고가 없어야 하는 설명' });
    // 저장한 값이 입력란에 그대로 남는다(기준값만 바뀜)
    expect(descInput()).toHaveValue('저장한 뒤 경고가 없어야 하는 설명');

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('역할 정보 저장이 실패하면 미저장 상태가 남아 경고가 뜬다 (WD-119)', async () => {
    const { user, location } = renderRole({
      handlers: [http.put(`${API}/roles/3`, () => HttpResponse.json({ message: '저장 실패' }, { status: 400 }))],
    });
    await ready();
    await fill(user, descInput(), '실패한 저장');
    await user.click(roleInfoSave());
    expect(await screen.findByText('저장 실패')).toBeVisible();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(location()).toBe('/admin/roles/3');
  });

  it('역할 정보를 저장한 뒤 다시 고치면 경고가 다시 뜬다 (WD-119)', async () => {
    const { user, location } = renderRole();
    await ready();
    await fill(user, descInput(), '첫 저장');
    await user.click(roleInfoSave());
    await toast('역할 정보가 업데이트되었습니다.');

    await fill(user, descInput(), '두 번째 미저장 수정');
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    expect(location()).toBe('/admin/roles/3');
  });

  it('dirty 상태가 아니면 목록으로 돌아가기 클릭 시 창 없이 즉시 이동한다', async () => {
    const { user, location } = renderRole();
    await ready();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    // 클릭 직후 바로 부재를 보면 경고 창이 뜨기 전에 통과한다 — 주소가 바뀌고 상세 화면이 사라진 뒤에 본다 (WD-1663)
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    await leftDetail();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('역할 상세 — 불러오기 실패·삭제된 역할 (WD-287·WD-581)', () => {
  /** 한국어 안내 토스트가 뜨고, 영어 원문은 없고, 미저장 경고 없이 역할 목록으로 돌아갔는지 확인한다. */
  async function expectBackToListWithKoreanNotice(location: () => string) {
    // Sonner 는 같은 문구 토스트를 겹쳐 그릴 수 있어 하나라도 보이면 된다.
    await toast(ROLE_GONE_MESSAGE);
    expect(screen.queryByText(/Role not found/)).toBeNull();
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    // 저장 실패 시점엔 폼이 dirty 라도, 지킬 역할이 사라졌으니 「저장하지 않은 변경사항」 확인 없이 이동해야 한다.
    await leftDetail();
    expect(screen.queryByText('저장하지 않은 변경사항')).toBeNull();
  }

  /** 들어올 때 없는 역할(WD-581) — 주소는 그대로, 화면 안 제목으로 한국어 안내, 영어 원문·토스트 없음. */
  async function expectInPageNotFound(location: () => string, rawId = '3') {
    expect(await screen.findByRole('heading', { name: ROLE_GONE_MESSAGE })).toBeVisible();
    expect(location()).toBe(`/admin/roles/${rawId}`);
    // 위에서 안내 제목(새 화면)을 기다렸으므로 부재는 동기로 본다 (WD-1663)
    expect(screen.queryByText(/Role not found/)).toBeNull();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
  }

  it('역할 정보 로드 실패(500) 시 에러 토스트가 표시되고 역할 목록으로 돌아간다', async () => {
    const { location } = renderRole({
      id: '1',
      handlers: [
        http.get(`${API}/roles/1`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        http.get(`${API}/permissions`, () => HttpResponse.json([])),
      ],
    });
    // Sonner는 동일 메시지 토스트를 중복 렌더링할 수 있다
    await toast('역할 정보를 불러오는 데 실패했습니다.');
    await waitFor(() => expect(location()).toBe('/admin/roles'));
  });

  it('삭제된 역할을 열면 주소를 그대로 두고 화면 안에 서버 안내를 보이며 토스트는 없다 (WD-581)', async () => {
    const { user, location } = renderRole({
      handlers: [
        http.get(`${API}/roles/3`, () => HttpResponse.json(roleNotFoundBody, { status: 404 })),
        http.get(`${API}/permissions`, () => HttpResponse.json([])),
      ],
    });
    await expectInPageNotFound(location);
    // 404 는 일반 로드 실패 문구로 뭉뚱그리지 않는다.
    expect(screen.queryByText('역할 정보를 불러오는 데 실패했습니다.')).toBeNull();

    // 「목록으로」로 역할 목록에 간다
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    // 옛 화면(삭제 안내)의 제목이 사라질 때까지 기다린다 — 옛 화면에 있던 요소라 waitFor 가 실제로 기다린다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: ROLE_GONE_MESSAGE })).toBeNull());
  });

  it('404 본문에 문구가 없어도 같은 한국어 안내로 대신한다 (WD-581)', async () => {
    const { location } = renderRole({
      handlers: [
        http.get(`${API}/roles/3`, () => HttpResponse.json({}, { status: 404 })),
        http.get(`${API}/permissions`, () => HttpResponse.json([])),
      ],
    });
    await expectInPageNotFound(location);
  });

  // WD-581: 주소의 id 가 양의 정수가 아니면 400 요청 + 토스트 + 목록 이동 대신, 요청 없이 곧바로 화면 안 안내를 보인다
  it.each(['abc', '1.5', '0'])('양의 정수가 아닌 ID(/admin/roles/%s)는 요청 없이 화면 안 안내를 보인다 (WD-581)', async (rawId) => {
    const detailRequests: string[] = [];
    const { user, location } = renderRole({
      id: rawId,
      handlers: [
        http.get(`${API}/permissions`, () => HttpResponse.json([])),
        http.get(new RegExp(`${API}/roles/[^/]+$`), ({ request }) => {
          detailRequests.push(new URL(request.url).pathname);
          return HttpResponse.json({}, { status: 400 });
        }),
      ],
    });

    await expectInPageNotFound(location, rawId);
    expect(detailRequests).toEqual([]);

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/admin/roles'));
  });

  describe('열어 둔 뒤 삭제된 역할을 저장하면', () => {
    it('이름·설명 저장이 404 면 한국어 안내 후 목록으로 돌아간다', async () => {
      const received: unknown[] = [];
      const { user, location } = renderRole({
        handlers: [
          http.put(`${API}/roles/3`, async ({ request }) => {
            received.push(await request.json());
            return HttpResponse.json(roleNotFoundBody, { status: 404 });
          }),
        ],
      });
      await ready();
      await fill(user, descInput(), '삭제된 역할에 저장');
      await user.click(roleInfoSave());

      await waitFor(() => expect(received).toHaveLength(1));
      await expectBackToListWithKoreanNotice(location);
    });

    it('권한 저장이 404 면 한국어 안내 후 목록으로 돌아간다', async () => {
      const received: unknown[] = [];
      const { user, location } = renderRole({
        handlers: [
          http.put(`${API}/roles/3/permissions`, async ({ request }) => {
            received.push(await request.json());
            return HttpResponse.json(roleNotFoundBody, { status: 404 });
          }),
        ],
      });
      await ready();
      await user.click(await screen.findByRole('checkbox', { name: /PIPELINE_READ/ }));
      await user.click(screen.getByRole('button', { name: '권한 저장' }));

      await waitFor(() => expect(received).toHaveLength(1));
      await expectBackToListWithKoreanNotice(location);
    });

    it('열람 등급 저장이 404 면 한국어 안내 후 목록으로 돌아간다', async () => {
      const received: unknown[] = [];
      const { user, location } = renderRole({
        handlers: [
          clearanceHandler(3, { securityLevelId: 2, userCount: 1 }),
          previewHandler(3, () => ({ callerLostDatasetCount: 0, topLevelRoleCountAfter: 1, roleUserCount: 1 })),
          http.put(`${API}/roles/3/clearance`, async ({ request }) => {
            received.push(await request.json());
            return HttpResponse.json(roleNotFoundBody, { status: 404 });
          }),
        ],
      });
      await ready();
      const card = within(await screen.findByTestId('role-clearance-card'));
      await user.click(await card.findByRole('radio', { name: /민감/ }));
      await waitFor(() => expect(card.getByRole('button', { name: '저장' })).toBeEnabled());
      await user.click(card.getByRole('button', { name: '저장' }));

      await waitFor(() => expect(received).toHaveLength(1));
      await expectBackToListWithKoreanNotice(location);
    });

    it('열람 등급을 고를 때 미리보기가 404 면 한국어 안내 후 목록으로 돌아간다', async () => {
      // 저장 버튼은 미리보기가 성공해야 열리므로, 삭제된 역할은 등급을 고르는 순간의 미리보기에서 처음 드러난다.
      const { user, location } = renderRole({
        handlers: [
          clearanceHandler(3, { securityLevelId: 2, userCount: 1 }),
          previewHandler(3, () => HttpResponse.json(roleNotFoundBody, { status: 404 })),
        ],
      });
      await ready();
      const card = within(await screen.findByTestId('role-clearance-card'));
      await user.click(await card.findByRole('radio', { name: /민감/ }));

      await expectBackToListWithKoreanNotice(location);
    });
  });
});
