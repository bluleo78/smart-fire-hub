/**
 * 트리거 탭 화면 시험(WD-1439) — 아래 E2E(apps/firehub-web/e2e/pages/pipeline)에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-triggers.spec.ts 의 목록·⋯ 메뉴·켜기/끄기·삭제·이벤트 로그·조회 실패·제목 단계·다음 실행 표기·편집 충돌(WD-576)
 *  - pipeline-chain-trigger.spec.ts 전부(#737·WD-218) — 연쇄 폼은 트리거 추가·편집 창 안에서 열리므로 TriggerTab 으로 올린다
 * 트리거 추가·편집 폼의 검증·payload 는 TriggerTab.forms.test.tsx 에 있다.
 * 포커스 이동·복원, 칩 키보드 탐색, 폭·글자 크기 기하는 happy-dom 이 재지 못해 E2E(pipeline-triggers.spec.ts)에 판정 태그로 남겼다.
 * 트리거 탭은 pipelineId 만 받는 컴포넌트라 페이지(편집기)를 거치지 않고 직접 올린다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { reloadThenDismiss } from '@/test/heldReload';
import type { TriggerEventResponse } from '@/types/pipeline';

import { createPipelines, createTrigger } from '../../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import {
  API,
  captureRequests,
  createGate,
  expectNoRequest,
  expectNoToast,
  fill,
  findToast,
  noContent,
  renderPipeline,
  triggerTabHandlers,
} from '../pipelineTest.test-helpers';
import TriggerTab from './TriggerTab';

/** 이 탭이 읽는 파이프라인 id */
const PIPELINE_ID = 1;

/** 트리거 탭을 올린다 — 조회 핸들러는 triggerTabHandlers 가 채우고 시험 핸들러가 앞선다 */
function renderTab(opts: {
  triggers?: ReturnType<typeof createTrigger>[];
  events?: TriggerEventResponse[];
  handlers?: RequestHandler[];
  permissions?: string[];
}) {
  return renderPipeline(<TriggerTab pipelineId={PIPELINE_ID} />, {
    path: '/pipelines/1',
    permissions: opts.permissions,
    handlers: [...(opts.handlers ?? []), ...triggerTabHandlers({ triggers: opts.triggers, events: opts.events })],
  });
}

/** 트리거 이름으로 ⋯ 메뉴를 연다 */
async function openMenu(user: ReturnType<typeof renderTab>['user'], name: string) {
  await user.click(await screen.findByRole('button', { name: `트리거 "${name}" 작업` }));
}

/** 트리거 한 건의 ⋯ 메뉴를 열어 항목을 고른다 */
async function pickMenuItem(user: ReturnType<typeof renderTab>['user'], name: string, item: string | RegExp) {
  await openMenu(user, name);
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('트리거 탭 — 목록·메뉴 (pipeline-triggers.spec)', () => {
  it('섹션 제목 「트리거」는 h2, 「최근 트리거 이벤트」는 h3 이다 (WD-1226)', async () => {
    renderTab({});
    expect(await screen.findByRole('heading', { level: 2, name: '트리거' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: '최근 트리거 이벤트' })).toBeVisible();
  });

  it('스케줄 트리거 — nextFireTime 이 있으면 「다음 실행」 문구가 보이고 없으면 없다 (#676)', async () => {
    renderTab({
      triggers: [
        createTrigger({ id: 20, name: '다음 실행 표시 트리거', triggerType: 'SCHEDULE', nextFireTime: '2026-09-13T09:00:00Z' }),
        createTrigger({ id: 21, name: '다음 실행 미등록 트리거', triggerType: 'SCHEDULE', nextFireTime: null }),
      ],
    });
    const withCard = (await screen.findByText('다음 실행 표시 트리거')).closest('[data-slot="card"]') as HTMLElement;
    const withoutCard = screen.getByText('다음 실행 미등록 트리거').closest('[data-slot="card"]') as HTMLElement;
    expect(within(withCard).getByText(/다음 실행:/)).toBeVisible();
    expect(within(withoutCard).queryByText(/다음 실행:/)).toBeNull();
  });

  it('스케줄 트리거 — 비활성 트리거에는 「다음 실행」이 보이지 않는다 (WD-114)', async () => {
    renderTab({
      triggers: [
        createTrigger({ id: 22, name: '켜진 스케줄', triggerType: 'SCHEDULE', isEnabled: true, nextFireTime: '2026-09-13T09:00:00Z' }),
        createTrigger({ id: 23, name: '꺼진 스케줄', triggerType: 'SCHEDULE', isEnabled: false, nextFireTime: '2026-09-13T09:00:00Z' }),
      ],
    });
    const enabledCard = (await screen.findByText('켜진 스케줄')).closest('[data-slot="card"]') as HTMLElement;
    const disabledCard = screen.getByText('꺼진 스케줄').closest('[data-slot="card"]') as HTMLElement;
    expect(within(enabledCard).getByText('활성', { exact: true })).toBeVisible();
    expect(within(enabledCard).getByText(/다음 실행:/)).toBeVisible();
    expect(within(disabledCard).getByText('비활성', { exact: true })).toBeVisible();
    expect(within(disabledCard).queryByText(/다음 실행:/)).toBeNull();
  });

  it('DATASET_CHANGE 트리거 — 감시 데이터셋이 모두 삭제되어 꺼진 이유가 보이고 활성화가 막힌다 (WD-221)', async () => {
    const reason = '감시하던 데이터셋이 모두 삭제되어 꺼졌습니다. 편집에서 감시할 데이터셋을 고르세요.';
    const { user } = renderTab({
      triggers: [
        createTrigger({
          id: 31, name: '감시 대상 없는 트리거', triggerType: 'DATASET_CHANGE', isEnabled: false,
          config: { datasetIds: [], pollingIntervalSeconds: 60, debounceSeconds: 0 }, watchedDatasetsMissing: true,
        }),
        createTrigger({
          id: 32, name: '정상 감시 트리거', triggerType: 'DATASET_CHANGE', isEnabled: false,
          config: { datasetIds: [42], pollingIntervalSeconds: 60, debounceSeconds: 0 }, watchedDatasetsMissing: false,
        }),
      ],
    });
    const orphanCard = (await screen.findByText('감시 대상 없는 트리거')).closest('[data-slot="card"]') as HTMLElement;
    const healthyCard = screen.getByText('정상 감시 트리거').closest('[data-slot="card"]') as HTMLElement;
    expect(within(orphanCard).getByText(reason)).toBeVisible();
    // 대조: 감시 대상이 남은 꺼진 트리거에는 이유 문구가 없고 「활성화」가 가능하다
    expect(within(healthyCard).queryByText(reason)).toBeNull();

    await user.click(within(orphanCard).getByRole('button', { name: /작업/ }));
    expect(await screen.findByRole('menuitem', { name: '활성화' })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    await user.click(within(healthyCard).getByRole('button', { name: /작업/ }));
    expect(await screen.findByRole('menuitem', { name: '활성화' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('트리거 이벤트 로그 — 건너뜀·오류 이벤트의 사유를 배지 아래에 보여 준다 (WD-152)', async () => {
    const base = { triggerId: 30, triggerName: 'API 호출', createdAt: '2026-10-22T09:00:00' };
    renderTab({
      events: [
        { ...base, id: 1, eventType: 'SKIPPED', executionId: null, detail: { reason: '파이프라인이 비활성 상태라 실행하지 않았습니다', sourceIp: '10.0.0.1' } },
        { ...base, id: 2, eventType: 'ERROR', executionId: null, detail: { reason: '파이프라인 실행을 시작하지 못했습니다', error: 'ERROR: relation "x" does not exist' } },
        { ...base, id: 3, eventType: 'FIRED', executionId: 77, detail: { sourceIp: '10.0.0.1' } },
      ],
    });
    const rowOf = async (text: string) => (await screen.findAllByRole('row')).find((r) => r.textContent?.includes(text)) as HTMLElement;
    expect(within(await rowOf('건너뜀')).getByText('파이프라인이 비활성 상태라 실행하지 않았습니다')).toBeVisible();
    expect(within(await rowOf('오류')).getByText('파이프라인 실행을 시작하지 못했습니다')).toBeVisible();
    // 예외 원문은 내부 구조를 드러낼 수 있어 화면에 보이지 않는다
    expect(screen.queryByText('relation "x" does not exist', { exact: false })).toBeNull();
    // 사유가 없는 발화 이벤트는 실행 링크만 있고 사유 문구가 없다
    const fired = await rowOf('발화');
    expect(within(fired).getByRole('link', { name: '#77' })).toBeVisible();
    expect(fired.querySelectorAll('p')).toHaveLength(0);
  });

  it('삭제된 파이프라인 — 트리거 목록이 404 면 「트리거가 없습니다」 대신 파이프라인 없음 안내를 보인다 (WD-244)', async () => {
    const notFound = { status: 404, error: 'Not Found', message: '파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' };
    renderTab({
      handlers: [
        http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json(notFound, { status: 404 })),
        http.get(`${API}/pipelines/1/trigger-events`, () => HttpResponse.json(notFound, { status: 404 })),
      ],
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(notFound.message);
    expect(screen.queryByText('트리거가 없습니다.')).toBeNull();
    // 없는 파이프라인에 트리거를 추가할 수 없으므로 추가 버튼과 이벤트 목록을 숨긴다
    expect(screen.queryByRole('button', { name: /새 트리거/ })).toBeNull();
    expect(screen.queryByText('최근 트리거 이벤트')).toBeNull();
  });

  it('트리거 이벤트 조회 실패 — 「이벤트가 없습니다」 대신 서버 문구를 보인다 (WD-244)', async () => {
    renderTab({
      handlers: [
        http.get(`${API}/pipelines/1/trigger-events`, () =>
          HttpResponse.json({ status: 400, error: 'Bad Request', message: 'limit 은 1~200 사이여야 합니다.' }, { status: 400 }),
        ),
      ],
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('limit 은 1~200 사이여야 합니다.');
    expect(screen.queryByText('트리거 이벤트가 없습니다.')).toBeNull();
  });
});

describe('트리거 탭 — 켜기/끄기·삭제 (pipeline-triggers.spec)', () => {
  it('트리거 삭제 — 확인 창(삭제 버튼은 destructive) 뒤 DELETE 를 보낸다', async () => {
    const del = captureRequests('delete', '/pipelines/1/triggers/7', () => noContent());
    const { user } = renderTab({ triggers: [createTrigger({ id: 7, name: '삭제 대상 트리거' })], handlers: [del.handler] });

    await screen.findByText('삭제 대상 트리거');
    await pickMenuItem(user, '삭제 대상 트리거', '삭제');

    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText(/트리거 삭제/)).toBeVisible();
    // WD-13: 삭제 확인은 destructive
    const confirmButton = within(confirm).getByRole('button', { name: '삭제' });
    expect(confirmButton).toHaveAttribute('data-variant', 'destructive');
    expect(del.calls).toHaveLength(0);
    await user.click(confirmButton);

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await findToast('트리거 "삭제 대상 트리거"가 삭제되었습니다.')).toBeVisible();
  });

  it('삭제 응답이 늦을 때 연 다른 트리거의 삭제 창은 앞 삭제가 끝나도 남고, 그 트리거를 지운다 (WD-1982)', async () => {
    const gate = createGate();
    const first = captureRequests('delete', '/pipelines/1/triggers/7', async () => {
      await gate.promise;
      return noContent();
    });
    const second = captureRequests('delete', '/pipelines/1/triggers/8', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 7, name: '먼저 지운 트리거' }), createTrigger({ id: 8, name: '다음 트리거' })],
      handlers: [first.handler, second.handler],
    });

    await pickMenuItem(user, '먼저 지운 트리거', '삭제');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(first.calls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await pickMenuItem(user, '다음 트리거', '삭제');
    await screen.findByRole('alertdialog');
    gate.release();
    expect(await findToast('트리거 "먼저 지운 트리거"가 삭제되었습니다.')).toBeVisible();

    const confirm = screen.getByRole('alertdialog');
    expect(within(confirm).getByText(/"다음 트리거" 트리거를 정말 삭제하시겠습니까/)).toBeVisible();
    await user.click(within(confirm).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(second.calls).toHaveLength(1));
  });

  it('켜진 트리거를 「비활성화」하면 enabled=false 를 PATCH 로 보낸다 (WD-435)', async () => {
    const toggle = captureRequests('patch', '/pipelines/1/triggers/8/toggle', () => noContent());
    const { user } = renderTab({ triggers: [createTrigger({ id: 8, name: '토글 대상', isEnabled: true })], handlers: [toggle.handler] });

    await screen.findByText('토글 대상');
    await pickMenuItem(user, '토글 대상', '비활성화');

    await waitFor(() => expect(toggle.calls).toHaveLength(1));
    expect(toggle.calls[0].body).toEqual({ enabled: false });
    expect(await findToast('트리거 "토글 대상"이 비활성화되었습니다.')).toBeVisible();
  });

  it('꺼진 것으로 보이는 트리거를 「활성화」하면 enabled=true 를 보내고 활성화 토스트가 뜬다 (WD-435)', async () => {
    // 화면은 「비활성」을 보고 있다 — 그사이 서버에서 이미 켜졌어도 요청은 「켜라」여야 한다(예전엔 서버가 값을 뒤집어 꺼졌다)
    const toggle = captureRequests('patch', '/pipelines/1/triggers/8/toggle', () => noContent());
    const { user } = renderTab({ triggers: [createTrigger({ id: 8, name: '켤 대상', isEnabled: false })], handlers: [toggle.handler] });

    await screen.findByText('켤 대상');
    await pickMenuItem(user, '켤 대상', '활성화');
    await waitFor(() => expect(toggle.calls).toHaveLength(1));
    expect(toggle.calls[0].body).toEqual({ enabled: true });
    expect(await findToast('트리거 "켤 대상"이 활성화되었습니다.')).toBeVisible();
  });
});

describe('트리거 탭 — 다음 실행 시간대 표기 (WD-385)', () => {
  it('목록은 내 시간대(KST), 편집 창 미리보기는 트리거 시간대(EDT)를 붙여 보인다', async () => {
    // 미리보기는 서버가 계산한 값을 보인다(WD-391) — 뉴욕 01:30 EDT 부터 5일치. 시험 환경 시간대는 Asia/Seoul 로 고정이다(vitest.config env.TZ)
    const { user } = renderTab({
      triggers: [
        createTrigger({
          id: 7, name: '뉴욕새벽', description: '', triggerType: 'SCHEDULE',
          config: { cron: '0 30 1 * * *', timezone: 'America/New_York', concurrencyPolicy: 'SKIP' },
          nextFireTime: '2026-10-29T05:30:00Z', // 뉴욕 01:30 EDT = 서울 14:30 KST
        }),
      ],
      handlers: [
        http.get('/api/v1/triggers/cron-preview', () =>
          HttpResponse.json({
            cron: '0 30 1 * * *',
            timezone: 'America/New_York',
            nextFireTimes: ['2026-10-29T05:30:00Z', '2026-10-30T05:30:00Z', '2026-10-31T05:30:00Z', '2026-11-01T05:30:00Z', '2026-11-02T06:30:00Z'],
          }),
        ),
      ],
    });
    expect(await screen.findByText('다음 실행: 2026. 10. 29. 오후 2:30:00 (KST)')).toBeVisible();

    await pickMenuItem(user, '뉴욕새벽', '편집');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('1. 2026. 10. 29. 오전 1:30:00 (EDT)')).toBeVisible();
  });
});

describe('트리거 편집 — 편집 충돌 (WD-576)', () => {
  const BASE_VERSION = '2026-11-07T09:00:00.123456';
  const OTHER_VERSION = '2026-11-07T09:05:00.654321';
  const EDIT_CONFLICT_BODY = {
    status: 409,
    error: 'Conflict',
    code: 'EDIT_CONFLICT',
    message: '이 트리거는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
  };
  /** 매일 새벽 3시 스케줄 — 이 묶음의 기준 트리거 */
  const existing = createTrigger({
    id: 5,
    name: '매일새벽',
    triggerType: 'SCHEDULE',
    config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    updatedAt: BASE_VERSION,
  });

  /** ⋯ 메뉴로 첫 트리거의 편집 창을 연다 */
  async function openEditDialog(user: ReturnType<typeof renderTab>['user']) {
    await screen.findByText('매일새벽');
    await pickMenuItem(user, '매일새벽', '편집');
    const dialog = await screen.findByRole('dialog', { name: /트리거 편집/ });
    return dialog;
  }

  it('저장 요청에 편집 창을 열 때의 updatedAt 이 expectedUpdatedAt 으로 실린다', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({ triggers: [existing], handlers: [put.handler] });

    const dialog = await openEditDialog(user);
    await fill(user, within(dialog).getByLabelText(/^이름/), '이름만 바꿈');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '이름만 바꿈', config: { cron: '0 0 3 * * *' }, expectedUpdatedAt: BASE_VERSION });
    expect(await findToast('트리거 "이름만 바꿈"이 수정되었습니다.')).toBeVisible();
  });

  it('409 EDIT_CONFLICT 면 충돌 창을 띄우고, 「내 변경으로 덮어쓰기」는 기준 버전 없이 다시 저장한다', async () => {
    // 첫 저장은 충돌(409), 덮어쓰기 저장은 성공(204)
    const put = captureRequests('put', '/pipelines/1/triggers/5', () =>
      put.calls.length === 1 ? HttpResponse.json(EDIT_CONFLICT_BODY, { status: 409 }) : noContent(),
    );
    const { user } = renderTab({ triggers: [existing], handlers: [put.handler] });

    const dialog = await openEditDialog(user);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'B 가 바꾼 이름');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const conflict = await screen.findByRole('alertdialog');
    expect(within(conflict).getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    expect(within(conflict).getByText(/이 트리거는 편집을 시작한 뒤/)).toBeVisible();
    // 충돌은 토스트(서버 문구)가 아니라 안내 창으로 알린다
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    expect(put.calls[0].body).toMatchObject({ expectedUpdatedAt: BASE_VERSION });

    await user.click(within(conflict).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    expect(await findToast('트리거 "B 가 바꾼 이름"이 수정되었습니다.')).toBeVisible();
    expect(put.calls).toHaveLength(2);
    expect(put.calls[1].body).toMatchObject({ name: 'B 가 바꾼 이름', config: { cron: '0 0 3 * * *' } });
    expect(put.calls[1].body).not.toHaveProperty('expectedUpdatedAt');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('「다시 불러오기」는 그 트리거 한 건을 다시 받아 최신 값과 새 기준 버전으로 편집 창을 바꾼다', async () => {
    // 다른 사람이 먼저 저장한 최신 상태 — cron 이 09:00 으로 바뀌었다
    const latest = {
      ...existing,
      name: '다른 사람이 고친 이름',
      config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
      updatedAt: OTHER_VERSION,
    };
    // 목록 응답: 충돌 전까지는 옛 값, 충돌 뒤(서버가 이미 바뀐 상태)에는 최신 값
    let serverChanged = false;
    const single = captureRequests('get', '/pipelines/1/triggers/5', () => latest);
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => {
      if (put.calls.length === 1) {
        serverChanged = true;
        return HttpResponse.json(EDIT_CONFLICT_BODY, { status: 409 });
      }
      return noContent();
    });
    const { user } = renderTab({
      triggers: [existing],
      handlers: [
        http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([serverChanged ? latest : existing])),
        single.handler,
        put.handler,
      ],
    });

    const dialog = await openEditDialog(user);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'B 가 바꾼 이름');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    const conflict = await screen.findByRole('alertdialog');
    expect(within(conflict).getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(single.calls).toHaveLength(1);
    // 편집 창은 열린 채로 최신 값(내 변경은 버림)을 보인다
    await waitFor(() => expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('다른 사람이 고친 이름'));
    expect(await findToast('최신 내용을 불러왔습니다.')).toBeVisible();

    // 이어서 저장하면 새 기준 버전과 최신 cron 이 실린다
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await findToast('트리거 "다른 사람이 고친 이름"이 수정되었습니다.')).toBeVisible();
    expect(put.calls).toHaveLength(2);
    expect(put.calls[1].body).toMatchObject({
      name: '다른 사람이 고친 이름',
      config: { cron: '0 0 9 * * *' },
      expectedUpdatedAt: OTHER_VERSION,
    });
  });

  it('「다시 불러오기」 때 트리거가 이미 삭제됐으면(404) 안내하고 편집 창을 닫는다', async () => {
    const { user } = renderTab({
      triggers: [existing],
      handlers: [
        http.get(`${API}/pipelines/1/triggers/5`, () =>
          HttpResponse.json({ status: 404, error: 'Not Found', message: '트리거를 찾을 수 없습니다.' }, { status: 404 }),
        ),
        http.put(`${API}/pipelines/1/triggers/5`, () => HttpResponse.json(EDIT_CONFLICT_BODY, { status: 409 })),
      ],
    });

    const dialog = await openEditDialog(user);
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog');
    expect(within(conflict).getByText('다른 곳에서 먼저 변경되었습니다')).toBeVisible();
    await user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));

    expect(await findToast('트리거를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  /**
   * 「다시 불러오기」 조회를 붙든 채 충돌 창을 닫고 이름을 새로 친다(WD-1740). 붙든 조회는 respond 로 응답한다.
   * 조회가 끝날 때까지 「저장」이 잠겨 있어 새 충돌 창은 열 수 없으므로, 푼 응답의 처리 완료는 「저장」의 잠금이 풀리는 것으로 기다린다.
   */
  async function closeConflictWhileReloading(respond: () => Response) {
    let listCalls = 0;
    const put = captureRequests('put', '/pipelines/1/triggers/5', () =>
      HttpResponse.json(EDIT_CONFLICT_BODY, { status: 409 }),
    );
    const { user } = renderTab({
      handlers: [
        http.get(`${API}/pipelines/1/triggers`, () => {
          listCalls += 1;
          return HttpResponse.json([existing]);
        }),
        put.handler,
      ],
    });
    const dialog = await openEditDialog(user);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'B 가 바꾼 이름');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog');

    const held = await reloadThenDismiss(user, conflict, `${API}/pipelines/1/triggers/5`, respond);
    await fill(user, within(dialog).getByLabelText(/^이름/), '닫은 뒤 새로 친 이름');
    const save = within(dialog).getByRole('button', { name: '저장' });
    expect(save).toBeDisabled();
    const release = async () => {
      held.release();
      await waitFor(() => expect(save).toBeEnabled());
    };
    return { dialog, release, listCalls: () => listCalls };
  }

  it('「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답이 입력·목록을 건드리지 않는다 (WD-1740)', async () => {
    const { dialog, release, listCalls } = await closeConflictWhileReloading(() =>
      HttpResponse.json({
        ...existing,
        name: '다른 사람이 고친 이름',
        description: '다른 사람이 고친 설명',
        config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
        updatedAt: OTHER_VERSION,
      }),
    );
    const listCallsBefore = listCalls();

    await release();

    expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('닫은 뒤 새로 친 이름');
    expect(within(dialog).getByLabelText('설명')).toHaveValue(existing.description ?? '');
    expect(within(dialog).getByDisplayValue('0 0 3 * * *')).toBeInTheDocument();
    await expectNoToast();
    expect(listCalls()).toBe(listCallsBefore);
  });

  it.each([404, 500])(
    '「다시 불러오기」 조회 중 창을 닫으면 늦은 %i 실패는 알리지 않고 편집 창을 닫지 않는다 (WD-1740)',
    async (status) => {
      const { dialog, release, listCalls } = await closeConflictWhileReloading(() =>
        HttpResponse.json({ status, message: '늦은 실패' }, { status }),
      );
      const listCallsBefore = listCalls();

      await release();

      await expectNoToast();
      expect(dialog).toBeInTheDocument();
      expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('닫은 뒤 새로 친 이름');
      expect(listCalls()).toBe(listCallsBefore);
    },
  );

  it('켜기/끄기 직후 연 편집 창은 다시 받은 목록의 새 updatedAt 을 기준으로 보낸다 (자기 변경과 충돌하지 않음)', async () => {
    // 끈 뒤의 서버 상태 — 켜기/끄기는 updatedAt 을 바꾼다
    const toggled = { ...existing, isEnabled: false, nextFireTime: null, updatedAt: OTHER_VERSION };
    let toggledOnServer = false;
    // 재조회가 늦게 도착한다 — 켜기/끄기가 이 재조회를 기다리지 않으면 그 사이 연 편집 창이 옛 updatedAt 을 든다
    const refetchGate = createGate();
    // 재조회 요청이 서버에 닿은 시점 — 이때부터 응답을 붙잡은 채로 「끝나지 않았다」를 본다
    const refetchStarted = createGate();
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({
      triggers: [{ ...existing, isEnabled: true }],
      handlers: [
        http.get(`${API}/pipelines/1/triggers`, async () => {
          if (!toggledOnServer) return HttpResponse.json([{ ...existing, isEnabled: true }]);
          refetchStarted.release();
          await refetchGate.promise;
          return HttpResponse.json([toggled]);
        }),
        http.patch(`${API}/pipelines/1/triggers/5/toggle`, () => {
          toggledOnServer = true;
          return noContent();
        }),
        put.handler,
      ],
    });

    await screen.findByText('매일새벽');
    await pickMenuItem(user, '매일새벽', '비활성화');
    // 재조회 응답을 붙잡은 동안에는 켜기/끄기가 끝나지 않으므로 완료 안내가 없어야 한다(재조회를 기다리지 않는 구현이면 여기서 실패)
    await refetchStarted.promise;
    await expectNoToast();
    // 응답을 풀면 그제서야 끝나고 안내가 뜬다
    refetchGate.release();
    expect(await findToast('트리거 "매일새벽"이 비활성화되었습니다.')).toBeVisible();

    // 완료 안내가 뜨자마자 편집 창을 연다
    await pickMenuItem(user, '매일새벽', '편집');
    const dialog = await screen.findByRole('dialog', { name: /트리거 편집/ });
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    try {
      await waitFor(() => expect(put.calls).toHaveLength(1));
      expect(put.calls[0].body).toMatchObject({ expectedUpdatedAt: OTHER_VERSION });
    } finally {
      refetchGate.release();
    }
  });
});

/** 서버 목록 조회 상한 — PipelineController 의 @Max(200) 과 같게 둔다 */
const SERVER_MAX_SIZE = 200;
/** 전체 파이프라인 205개 — id 201~205 는 두 번째 페이지에만 있다. id 1 은 현재 파이프라인 */
const ALL_PIPELINES = createPipelines(205);

/** 서버처럼 size>200 이면 400, 아니면 page 에 맞는 조각을 돌려주는 파이프라인 목록 핸들러 + 요청한 size 기록 */
function pagedPipelines() {
  const requestedSizes: number[] = [];
  const handler = http.get(`${API}/pipelines`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    const size = Number(params.get('size') ?? 20);
    requestedSizes.push(size);
    if (size > SERVER_MAX_SIZE || size < 1) {
      return HttpResponse.json({ message: 'Validation failed', errors: { size: '200 이하여야 합니다' } }, { status: 400 });
    }
    const pageNo = Math.max(0, Number(params.get('page') ?? 0));
    return HttpResponse.json(
      createPageResponse(ALL_PIPELINES.slice(pageNo * size, pageNo * size + size), {
        page: pageNo,
        size,
        totalElements: ALL_PIPELINES.length,
        totalPages: Math.ceil(ALL_PIPELINES.length / size),
      }),
    );
  });
  return { handler, requestedSizes };
}

/** 트리거 추가 창을 열고 파이프라인 연쇄 폼까지 간다 */
async function openChainForm(user: ReturnType<typeof renderTab>['user']) {
  await user.click(await screen.findByRole('button', { name: /새 트리거/ }));
  await user.click(await screen.findByRole('button', { name: /파이프라인 연쇄/ }));
}

describe('파이프라인 연쇄 트리거 — 선행 파이프라인 목록 (pipeline-chain-trigger.spec, #737)', () => {
  it('두 번째 페이지에만 있는 파이프라인을 선행으로 골라 생성 payload 로 전달된다', async () => {
    const paged = pagedPipelines();
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 30, name: '연쇄', triggerType: 'PIPELINE_CHAIN' }));
    const { user } = renderTab({ handlers: [paged.handler, create.handler] });

    await openChainForm(user);
    await fill(user, screen.getByLabelText(/^이름/), '연쇄 트리거');

    await user.click(screen.getByRole('combobox', { name: '선행 파이프라인' }));
    // WD-1256: 팝업(dialog)과 검색 칸이 「선행 파이프라인 검색」 이름을 가진다
    expect(await screen.findByRole('dialog', { name: '선행 파이프라인 검색' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: '선행 파이프라인 검색' })).toBeVisible();
    // 두 번째 페이지 항목(205)을 검색해 고른다
    await fill(user, screen.getByPlaceholderText('파이프라인 검색...'), '파이프라인 205');
    await user.click(await screen.findByRole('option', { name: '파이프라인 205' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '선행 파이프라인' })).toHaveTextContent('파이프라인 205'));

    // 자기 자신(현재 파이프라인 id 1)은 선행 후보에서 빠져 있어야 한다
    await user.click(screen.getByRole('combobox', { name: '선행 파이프라인' }));
    await fill(user, screen.getByPlaceholderText('파이프라인 검색...'), '파이프라인 1');
    expect(await screen.findByRole('option', { name: '파이프라인 10' })).toBeVisible();
    expect(screen.queryByRole('option', { name: '파이프라인 1' })).toBeNull();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ triggerType: 'PIPELINE_CHAIN', config: { upstreamPipelineId: 205 } });

    // 서버 상한을 넘는 size 로 요청하지 않는다(넘으면 400)
    expect(paged.requestedSizes.length).toBeGreaterThan(0);
    expect(paged.requestedSizes.every((s) => s <= SERVER_MAX_SIZE)).toBe(true);
  });

  it('기존 연쇄 트리거 편집 시 두 번째 페이지의 선행 파이프라인이 이름으로 보인다', async () => {
    const paged = pagedPipelines();
    const { user } = renderTab({
      triggers: [createTrigger({ id: 7, name: '기존 연쇄', triggerType: 'PIPELINE_CHAIN', config: { upstreamPipelineId: 203, condition: 'SUCCESS' } })],
      handlers: [paged.handler],
    });
    await screen.findByText('기존 연쇄');
    await pickMenuItem(user, '기존 연쇄', '편집');
    await waitFor(() => expect(screen.getByRole('combobox', { name: '선행 파이프라인' })).toHaveTextContent('파이프라인 203'));
  });

  it('목록 조회가 실패하면 「찾을 수 없습니다」 대신 오류를 보여준다', async () => {
    const { user } = renderTab({ handlers: [http.get(`${API}/pipelines`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))] });
    await openChainForm(user);
    await user.click(screen.getByRole('combobox', { name: '선행 파이프라인' }));

    expect(await screen.findByText('파이프라인 목록을 불러오지 못했습니다.')).toBeVisible();
    expect(screen.queryByText('파이프라인을 찾을 수 없습니다.')).toBeNull();
  });
});

describe('파이프라인 연쇄 트리거 — 삭제된 선행 파이프라인 (pipeline-chain-trigger.spec, WD-218)', () => {
  /** 선행 id 999 는 목록(1~205)에 없다 = 삭제된 파이프라인 */
  const dangling = createTrigger({
    id: 9,
    name: '끊긴 연쇄',
    triggerType: 'PIPELINE_CHAIN',
    isEnabled: false,
    config: { upstreamPipelineId: 999, condition: 'SUCCESS' },
    upstreamMissing: true,
  });

  it('목록에 꺼진 이유가 보이고 「활성화」 메뉴는 막힌다', async () => {
    const { user } = renderTab({ triggers: [dangling], handlers: [pagedPipelines().handler] });
    await screen.findByText('끊긴 연쇄');
    await openMenu(user, '끊긴 연쇄');
    expect(screen.getByText('선행 파이프라인이 삭제되어 꺼졌습니다. 편집에서 다른 파이프라인을 고르세요.')).toBeVisible();
    expect(await screen.findByRole('menuitem', { name: '활성화' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('켜진 채 남은 끊긴 연쇄는 실행되지 않는다고 알린다', async () => {
    const { user } = renderTab({ triggers: [{ ...dangling, isEnabled: true }], handlers: [pagedPipelines().handler] });
    await screen.findByText('끊긴 연쇄');
    await openMenu(user, '끊긴 연쇄');
    expect(screen.getByText('선행 파이프라인이 없어 실행되지 않습니다. 편집에서 다른 파이프라인을 고르세요.')).toBeVisible();
    // 끄기는 늘 가능해야 한다
    expect(await screen.findByRole('menuitem', { name: '비활성화' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('편집 창은 삭제된 파이프라인으로 표시하고, 그대로 저장하면 막으며, 다른 선행을 고르면 저장된다', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/9');
    const { user } = renderTab({ triggers: [dangling], handlers: [pagedPipelines().handler, put.handler] });
    await screen.findByText('끊긴 연쇄');
    await pickMenuItem(user, '끊긴 연쇄', '편집');

    const combo = await screen.findByRole('combobox', { name: '선행 파이프라인' });
    await waitFor(() => expect(combo).toHaveTextContent('삭제된 파이프라인(ID 999)'));

    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('선행 파이프라인이 삭제되었습니다. 다른 파이프라인을 고르세요')).toBeVisible();
    await expectNoRequest(put.calls);

    await user.click(combo);
    await fill(user, screen.getByPlaceholderText('파이프라인 검색...'), '파이프라인 205');
    await user.click(await screen.findByRole('option', { name: '파이프라인 205' }));
    await waitFor(() => expect(combo).toHaveTextContent('파이프라인 205'));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { upstreamPipelineId: 205 } });
  });
});
