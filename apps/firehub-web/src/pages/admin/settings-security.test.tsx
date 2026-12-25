/**
 * 설정 데이터 보안 탭 E2E → vitest 이전 (WD-1435 Task 2) — `e2e/pages/admin/security-settings.spec.ts`.
 *
 * 판정: 등급 목록 렌더·정책 수정/허용 목록 켜기/순서 변경/삭제의 요청 본문, 확인 창 문구, 409 인라인 오류, 사용량 조회 중·실패 처리,
 * 권한 게이트(탭 노출)는 happy-dom + MSW 로 재현된다.
 * E2E 에 남긴 것(`e2e/pages/admin/security-settings.spec.ts`): 화면당 `@wiring` 1건(등급 목록), 폭·넘침·버튼 크기(`@layout` — WD-294·WD-861·WD-902),
 * 삭제 창을 닫을 때 ⋯ 버튼으로 포커스 복원(`@input` — WD-407).
 * 기존 `securitySettingsAccess.test.tsx`(가드·탭별 노출)와는 겹치지 않는 시나리오만 이 파일에 둔다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { createLevels, createLevelUsage, createMyClearance } from '../../../e2e/factories/security-level.factory';
import { chooseOption, createGate, fill, permissionsHandler } from './adminShared.test-helpers';
import { LOAD } from './adminTest.test-helpers';
import { renderSettings } from './settingsTest.test-helpers';

const SECURITY_API = '/api/v1/security-levels';

/** 등급 API 서버 — E2E `setupSecurityLevelMocks` 와 같은 기본 응답 + 변경 요청 캡처 */
function securityServer(opts: { levels?: ReturnType<typeof createLevels>; usage?: unknown; mutate?: Record<string, { status: number; body: unknown }> } = {}) {
  const calls = { put: [] as unknown[], post: [] as unknown[], del: [] as unknown[], reorder: [] as unknown[] };
  const reply = (key: string, fallback: unknown = {}) =>
    HttpResponse.json((opts.mutate?.[key]?.body ?? fallback) as object, { status: opts.mutate?.[key]?.status ?? 200 });
  const handlers: RequestHandler[] = [
    http.get(SECURITY_API, () => HttpResponse.json(opts.levels ?? createLevels())),
    http.get(`${SECURITY_API}/usage`, () => HttpResponse.json((opts.usage ?? createLevelUsage()) as object)),
    http.get(`${SECURITY_API}/my-clearance`, () => HttpResponse.json(createMyClearance(4))),
    http.get(`${SECURITY_API}/3/allowlist-impact`, () => HttpResponse.json({ datasetsWithoutAllowlist: 23 })),
    http.post(`${SECURITY_API}/reorder/preview`, () =>
      HttpResponse.json({
        roles: [
          { roleId: 7, roleName: '분석가', datasetDelta: 8 },
          { roleId: 8, roleName: '운영자', datasetDelta: -4 },
        ],
      }),
    ),
    http.put(`${SECURITY_API}/reorder`, async ({ request }) => {
      calls.reorder.push(await request.json());
      return reply('reorder');
    }),
    http.put(`${SECURITY_API}/:id`, async ({ request }) => {
      calls.put.push(await request.json());
      return reply('put');
    }),
    http.post(SECURITY_API, async ({ request }) => {
      calls.post.push(await request.json());
      return reply('post');
    }),
    http.delete(`${SECURITY_API}/:id`, async ({ request }) => {
      calls.del.push(await request.json());
      return reply('del');
    }),
  ];
  return { handlers, calls };
}

type Server = ReturnType<typeof securityServer>;

/** 데이터 보안 탭을 열고 등급 행(기본 4개)이 그려질 때까지 기다린다 */
async function openSecurity(server: Server, extra: RequestHandler[] = [], rowCount = 4) {
  const view = renderSettings({ handlers: [...extra, ...server.handlers] });
  await view.user.click(await screen.findByRole('tab', { name: '데이터 보안' }, LOAD));
  await waitFor(() => expect(screen.getAllByTestId('security-level-row')).toHaveLength(rowCount), LOAD);
  return view;
}

/** 화면에 보이는 순서대로 등급 이름(행의 배지 글자)을 읽는다 */
const levelOrder = () =>
  screen.getAllByTestId('security-level-row').map((row) => within(row).getByTestId('security-level-badge').textContent);

const deleteDialog = (name: string) => screen.findByRole('dialog', { name: `'${name}' 등급 삭제` });

/** 「<이름> 메뉴」 → 삭제 항목을 눌러 삭제 창을 연다 */
async function openDelete(view: Awaited<ReturnType<typeof openSecurity>>, name: string) {
  await view.user.click(screen.getByRole('button', { name: `${name} 메뉴` }));
  await view.user.click(await screen.findByRole('menuitem', { name: '삭제' }));
  return deleteDialog(name);
}

describe('설정 데이터 보안 — 목록·권한', () => {
  it('등급 목록이 순서·배지·사용량과 함께 보인다', async () => {
    await openSecurity(securityServer());
    expect(screen.getByText('등급은 아래로 갈수록 높습니다.', { exact: false })).toBeVisible();
    const rows = screen.getAllByTestId('security-level-row');
    expect(rows[0]).toHaveTextContent('공개');
    expect(rows[1]).toHaveTextContent('기본');
    await waitFor(() => expect(rows[1]).toHaveTextContent('데이터셋 230 · 역할 4'));
    expect(within(rows[3]).getByTestId('security-level-badge')).toHaveAttribute('data-tone', 'caution');
  });

  it('security:settings 없는 ADMIN 에게는 탭이 없다', async () => {
    renderSettings({ handlers: [permissionsHandler(['user:read']), ...securityServer().handlers] });
    expect(await screen.findByRole('tab', { name: 'AI 에이전트' }, LOAD)).toBeVisible();
    expect(screen.queryByRole('tab', { name: '데이터 보안' })).toBeNull();
  });
});

describe('설정 데이터 보안 — 정책 수정·허용 목록·순서', () => {
  it('정책 수정 → PUT payload', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    await view.user.click(screen.getByRole('button', { name: '민감 펼치기' }));
    await view.user.click(screen.getAllByRole('radio', { name: '차단' })[0]);
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(server.calls.put).toHaveLength(1));
    expect(server.calls.put[0]).toMatchObject({
      name: '민감',
      exportPolicy: 'DENY',
      aiPolicy: 'SELF_HOSTED_ONLY',
      allowlistRequired: false,
    });
  });

  it('허용 목록 켜기 — 영향 수 확인 + 시드 기본 체크', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    await view.user.click(screen.getByRole('button', { name: '민감 펼치기' }));
    await view.user.click(screen.getByRole('switch', { name: '허용 목록 필요' }));
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    expect(dialog).toHaveTextContent('허용 목록을 켤까요?');
    expect(dialog).toHaveTextContent('이 등급 데이터셋 23개의 허용 목록이 비어 있어 저장 즉시 아무도 볼 수 없게 됩니다.');
    expect(within(dialog).getByRole('checkbox', { name: '현재 열람 가능한 역할로 허용 목록 채우기' })).toBeChecked();
    await view.user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(server.calls.put).toHaveLength(1));
    expect(server.calls.put[0]).toMatchObject({ allowlistRequired: true, seedAllowlistFromViewers: true });
  });

  it('순서 변경 — 적용 바 → 영향 확인 → PUT', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    await view.user.click(screen.getByRole('button', { name: '민감 위로' }));
    expect(await screen.findByText('저장되지 않은 순서 변경')).toBeVisible();
    await view.user.click(screen.getByRole('button', { name: '적용' }));

    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    expect(dialog).toHaveTextContent('역할 2개의 열람 범위가 달라집니다.');
    expect(dialog).toHaveTextContent('분석가: 데이터셋 +8');
    expect(dialog).toHaveTextContent('운영자: 데이터셋 −4');
    await view.user.click(within(dialog).getByRole('button', { name: '적용' }));
    await waitFor(() => expect(server.calls.reorder).toHaveLength(1));
    expect(server.calls.reorder[0]).toEqual({ orderedIds: [1, 3, 2, 4] });
  });

  it('순서 확인 문구는 역할 단위 수치임을 밝힌다(사용자 수 아님)', async () => {
    const view = await openSecurity(securityServer());
    await view.user.click(screen.getByRole('button', { name: '민감 위로' }));
    await view.user.click(await screen.findByRole('button', { name: '적용' }));
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    expect(dialog).toHaveTextContent('역할 기준 데이터셋 수 변화입니다.');
    expect(dialog).toHaveTextContent('사용자 개별 허용은 포함하지 않습니다.');
  });

  // WD-1973: disabled 는 누른 버튼의 초점을 body 로 떨어뜨린다 — 끝에서는 aria-disabled 로만 잠근다.
  it('맨 위·맨 아래에 닿은 이동 버튼은 disabled 가 아니라 aria-disabled 로 잠기고, 눌러도 순서가 그대로다 (WD-1973)', async () => {
    const view = await openSecurity(securityServer());
    const up = screen.getByRole('button', { name: '민감 위로' });
    await view.user.click(up);
    await view.user.click(up);
    expect(levelOrder()).toEqual(['민감', '공개', '내부', '기밀']);
    expect(up).toHaveAttribute('aria-disabled', 'true');
    expect(up).not.toBeDisabled();
    await view.user.click(up);
    expect(levelOrder()).toEqual(['민감', '공개', '내부', '기밀']);

    // 반대 방향으로 되돌리면 잠금이 풀린다
    await view.user.click(screen.getByRole('button', { name: '민감 아래로' }));
    expect(levelOrder()).toEqual(['공개', '민감', '내부', '기밀']);
    expect(screen.getByRole('button', { name: '민감 위로' })).not.toHaveAttribute('aria-disabled');

    const down = screen.getByRole('button', { name: '기밀 아래로' });
    expect(down).toHaveAttribute('aria-disabled', 'true');
    expect(down).not.toBeDisabled();
    await view.user.click(down);
    expect(levelOrder()).toEqual(['공개', '민감', '내부', '기밀']);
  });

  it('등급이 하나면 두 이동 버튼이 모두 잠기고 눌러도 안내가 뜨지 않는다 (WD-1973)', async () => {
    const view = await openSecurity(securityServer({ levels: createLevels().slice(0, 1) }), [], 1);
    for (const name of ['공개 위로', '공개 아래로']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toBeDisabled();
      await view.user.click(button);
    }
    expect(levelOrder()).toEqual(['공개']);
    expect(screen.queryByText('저장되지 않은 순서 변경')).toBeNull();
  });

  // WD-1973 리뷰 후속: 옛 목록으로 돌아가 보이면 그 위에서 옮긴 순서가 방금 저장한 순서를 되돌린다.
  it('적용한 순서는 목록을 다시 받기 전에도 유지되고, 그때 옮겨도 저장한 순서에서 이어진다 (WD-1973)', async () => {
    const server = securityServer();
    const gate = createGate();
    let saved = false;
    let refetches = 0;
    const view = await openSecurity(server, [
      http.get(SECURITY_API, async () => {
        const [a, b, c, d] = createLevels();
        if (!saved) return HttpResponse.json([a, b, c, d]);
        refetches += 1;
        await gate.promise;
        return HttpResponse.json([a, c, b, d].map((l, i) => ({ ...l, rank: i + 1 })));
      }),
      http.put(`${SECURITY_API}/reorder`, async ({ request }) => {
        server.calls.reorder.push(await request.json());
        saved = true;
        return HttpResponse.json({});
      }),
    ]);
    const apply = async () => {
      await view.user.click(screen.getByRole('button', { name: '적용' }));
      const dialog = await screen.findByRole('alertdialog', {}, LOAD);
      await view.user.click(within(dialog).getByRole('button', { name: '적용' }));
    };
    await view.user.click(screen.getByRole('button', { name: '민감 위로' }));
    await apply();
    await waitFor(() => expect(refetches).toBe(1));
    await waitFor(() => expect(screen.queryByText('저장되지 않은 순서 변경')).toBeNull());
    expect(levelOrder()).toEqual(['공개', '민감', '내부', '기밀']);

    // 다시 받기를 기다리는 동안 한 번 더 옮겨 적용한다
    await view.user.click(screen.getByRole('button', { name: '기밀 위로' }));
    expect(levelOrder()).toEqual(['공개', '민감', '기밀', '내부']);
    await apply();
    await waitFor(() => expect(server.calls.reorder).toHaveLength(2));
    expect(server.calls.reorder[1]).toEqual({ orderedIds: [1, 3, 4, 2] });
    gate.release();
  });

  it('영향 확인·적용 요청이 도는 동안에는 순서를 바꾸지 못하고, 끝나면 풀린다 (WD-1973)', async () => {
    const server = securityServer();
    const previewGate = createGate();
    const saveGate = createGate();
    let levels = createLevels();
    const view = await openSecurity(server, [
      http.get(SECURITY_API, () => HttpResponse.json(levels)),
      http.post(`${SECURITY_API}/reorder/preview`, async () => {
        await previewGate.promise;
        return HttpResponse.json({ roles: [] });
      }),
      http.put(`${SECURITY_API}/reorder`, async ({ request }) => {
        server.calls.reorder.push(await request.json());
        await saveGate.promise;
        const [a, b, c, d] = levels;
        levels = [a, c, b, d].map((l, i) => ({ ...l, rank: i + 1 }));
        return HttpResponse.json({});
      }),
    ]);
    const moved = ['공개', '민감', '내부', '기밀'];
    /** 이동·되돌리기·적용이 모두 잠겼고 눌러도 순서가 그대로인지 본다 */
    const expectLocked = async () => {
      for (const name of ['민감 아래로', '되돌리기', '적용']) {
        const button = screen.getByRole('button', { name });
        await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
        await view.user.click(button);
      }
      expect(levelOrder()).toEqual(moved);
    };
    await view.user.click(screen.getByRole('button', { name: '민감 위로' }));
    await view.user.click(screen.getByRole('button', { name: '적용' }));
    await expectLocked();

    previewGate.release();
    const dialog = await screen.findByRole('alertdialog', {}, LOAD);
    await view.user.click(within(dialog).getByRole('button', { name: '적용' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await expectLocked();

    saveGate.release();
    await waitFor(() => expect(screen.queryByText('저장되지 않은 순서 변경')).toBeNull());
    expect(levelOrder()).toEqual(moved);
    expect(server.calls.reorder).toEqual([{ orderedIds: [1, 3, 2, 4] }]);
    expect(screen.getByRole('button', { name: '민감 아래로' })).not.toHaveAttribute('aria-disabled');
  });

  it('옮겼다가 제자리로 돌려놓으면 그 뒤 다른 관리자가 바꾼 순서를 그대로 따른다 (WD-1973)', async () => {
    let levels = createLevels();
    const view = await openSecurity(securityServer(), [
      http.get(SECURITY_API, () => HttpResponse.json(levels)),
      http.put(`${SECURITY_API}/3/default`, () => HttpResponse.json({})),
    ]);
    await view.user.click(screen.getByRole('button', { name: '민감 위로' }));
    await view.user.click(screen.getByRole('button', { name: '민감 아래로' }));
    expect(screen.queryByText('저장되지 않은 순서 변경')).toBeNull();

    // 다른 관리자가 순서를 바꾼 뒤, 이 화면이 다른 변경(기본 지정)으로 목록을 다시 받는다
    const [a, b, c, d] = levels;
    levels = [d, a, b, c].map((l, i) => ({ ...l, rank: i + 1 }));
    await view.user.click(screen.getByRole('button', { name: '민감 메뉴' }));
    await view.user.click(await screen.findByRole('menuitem', { name: '기본으로 지정' }));
    await waitFor(() => expect(levelOrder()).toEqual(['기밀', '공개', '내부', '민감']));
    expect(screen.queryByText('저장되지 않은 순서 변경')).toBeNull();
  });
});

describe('설정 데이터 보안 — 등급 삭제', () => {
  it('등급 삭제 — 하향 이동은 사유 입력 전 삭제 비활성', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    const dialog = await openDelete(view, '민감');
    expect(dialog).toHaveTextContent('데이터셋 12개와 역할 2개를 다른 등급으로 옮겨야 삭제할 수 있습니다.');
    await chooseOption(view.user, within(dialog).getByRole('combobox', { name: '옮길 등급' }), '내부 (하향)');
    const submit = within(dialog).getByRole('button', { name: '삭제' });
    expect(submit).toBeDisabled();
    await fill(view.user, await within(dialog).findByLabelText(/^하향 사유/), '민감 등급 통합 정리');
    expect(submit).toBeEnabled();
    await view.user.click(submit);

    await waitFor(() => expect(server.calls.del).toHaveLength(1));
    expect(server.calls.del[0]).toEqual({ reassignToLevelId: 2, reason: '민감 등급 통합 정리' });
  });

  // WD-198: 리포트(스마트 작업 실행)만 가리키는 등급도 사용 중이다 — 옮길 등급을 묻고, 고른 값이 DELETE 로 나간다.
  it('등급 삭제 — 리포트만 쓰는 등급도 옮길 등급을 묻는다', async () => {
    const server = securityServer({
      usage: [
        { levelId: 1, datasetCount: 41, roleCount: 0, reportCount: 0 },
        { levelId: 2, datasetCount: 230, roleCount: 4, reportCount: 0 },
        { levelId: 3, datasetCount: 0, roleCount: 0, reportCount: 3 },
        { levelId: 4, datasetCount: 5, roleCount: 1, reportCount: 0 },
      ],
    });
    const view = await openSecurity(server);
    const dialog = await openDelete(view, '민감');
    expect(dialog).toHaveTextContent('데이터셋 0개와 역할 0개, 리포트 3개를 다른 등급으로 옮겨야 삭제할 수 있습니다.');
    expect(dialog).not.toHaveTextContent('사용 중이 아닌 등급입니다');
    await view.user.click(within(dialog).getByRole('combobox', { name: '옮길 등급' }));
    await view.user.click(await screen.findByRole('option', { name: /기밀/ }));
    await view.user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(server.calls.del).toHaveLength(1));
    expect(server.calls.del[0]).toMatchObject({ reassignToLevelId: 4 });
  });

  it('기본 등급의 삭제 메뉴는 비활성', async () => {
    const view = await openSecurity(securityServer());
    await view.user.click(screen.getByRole('button', { name: '내부 메뉴' }));
    expect(await screen.findByRole('menuitem', { name: '삭제' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('다른 등급을 기본으로 지정한 뒤 삭제하세요')).toBeVisible();
  });

  it('삭제 다이얼로그 — 취소 후 다른 등급을 열면 이전 선택·사유가 남지 않는다', async () => {
    const view = await openSecurity(securityServer());
    let dialog = await openDelete(view, '민감');
    await chooseOption(view.user, within(dialog).getByRole('combobox', { name: '옮길 등급' }), '내부 (하향)');
    await fill(view.user, await within(dialog).findByLabelText(/^하향 사유/), '민감 등급 통합 정리');
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 기밀(id 4) 삭제 — 선택은 비어 있고 하향 사유란도 없다
    dialog = await openDelete(view, '기밀');
    expect(within(dialog).getByRole('combobox', { name: '옮길 등급' })).toHaveTextContent('선택…');
    expect(within(dialog).queryByLabelText(/^하향 사유/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
  });

  it('삭제 성공 후 다시 열면 입력이 비어 있다', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    let dialog = await openDelete(view, '민감');
    await chooseOption(view.user, within(dialog).getByRole('combobox', { name: '옮길 등급' }), '기밀');
    await view.user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(server.calls.del).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 모킹 목록은 그대로라 민감 행이 남아 있다 — 다시 열면 깨끗해야 한다
    dialog = await openDelete(view, '민감');
    expect(within(dialog).getByRole('combobox', { name: '옮길 등급' })).toHaveTextContent('선택…');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
  });

  it('사용량 조회 중에는 삭제가 막히고 안내가 보인다', async () => {
    const gate = createGate();
    const view = await openSecurity(securityServer(), [
      http.get(`${SECURITY_API}/usage`, async () => {
        await gate.promise;
        return HttpResponse.json([{ levelId: 3, datasetCount: 12, roleCount: 2 }]);
      }),
    ]);
    const dialog = await openDelete(view, '민감');
    expect(dialog).toHaveTextContent('사용 현황을 불러오는 중입니다');
    expect(dialog).not.toHaveTextContent('사용 중이 아닌 등급');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    gate.release();
    await waitFor(() => expect(dialog).toHaveTextContent('데이터셋 12개와 역할 2개를'), LOAD);
  });

  it('사용량 조회 실패 시 삭제 불가 안내', async () => {
    const view = await openSecurity(securityServer(), [
      http.get(`${SECURITY_API}/usage`, () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
    ]);
    const dialog = await openDelete(view, '민감');
    await waitFor(() => expect(dialog).toHaveTextContent('사용 현황을 확인하지 못해 삭제할 수 없습니다'), LOAD);
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
  });
});

describe('설정 데이터 보안 — 이름 중복·등급 추가', () => {
  const DUPLICATE = {
    status: 409,
    body: { code: 'SECURITY_LEVEL_NAME_DUPLICATE', message: '같은 이름의 보안 등급이 이미 있습니다.' },
  };

  it('이름 중복(409) — 토스트가 아니라 이름 입력란 아래 인라인 오류', async () => {
    const view = await openSecurity(securityServer({ mutate: { put: DUPLICATE } }));
    await view.user.click(screen.getByRole('button', { name: '민감 펼치기' }));
    await fill(view.user, screen.getByLabelText('이름'), '내부');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    const alert = await screen.findByRole('alert', {}, LOAD);
    expect(alert).toHaveTextContent('같은 이름의 보안 등급이 이미 있습니다.');
    expect(screen.getByLabelText('이름')).toHaveAttribute('aria-invalid', 'true');
    // 고치기 시작하면 오류가 사라진다
    await fill(view.user, screen.getByLabelText('이름'), '내부2');
    await waitFor(() => expect(screen.queryByText(/이미 있습니다/)).toBeNull());
  });

  it('등급 추가 — 이름 중복(409)은 다이얼로그 안에 인라인 오류', async () => {
    const server = securityServer({ mutate: { post: DUPLICATE } });
    const view = await openSecurity(server);
    await view.user.click(screen.getByRole('button', { name: '등급 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '등급 추가' });
    await fill(view.user, within(dialog).getByLabelText('이름'), '기밀');
    await view.user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(server.calls.post).toHaveLength(1));
    expect(server.calls.post[0]).toMatchObject({ name: '기밀', allowlistRequired: false });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('같은 이름의 보안 등급이 이미 있습니다.');
    expect(dialog).toBeVisible();
  });

  it('등급 추가 — Enter 로 제출되고 설명이 있다', async () => {
    const server = securityServer();
    const view = await openSecurity(server);
    await view.user.click(screen.getByRole('button', { name: '등급 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '등급 추가' });
    expect(dialog).toHaveAccessibleDescription(/가장 높은 등급으로 추가됩니다/);
    await view.user.type(within(dialog).getByLabelText('이름'), '극비{Enter}');
    await waitFor(() => expect(server.calls.post).toHaveLength(1));
    expect(server.calls.post[0]).toMatchObject({ name: '극비' });
  });
});
