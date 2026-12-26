/**
 * 파이프라인 편집기 저장 시험(WD-1439) — 아래 E2E(apps/firehub-web/e2e/pages/pipeline)에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-editor-cancel-baseline.spec.ts (#742 — 취소 복원 기준·재조회가 편집을 덮지 않음)
 *  - pipeline-editor-edit-conflict.spec.ts (WD-353 — 낙관적 잠금 409·충돌 창)
 *  - pipeline-editor-lock-while-saving.spec.ts 중 포커스와 무관한 것(WD-953 — 저장 중 편집 잠금·중복 저장 차단·저장 후 실행 실패)
 *  - pipeline-editor-panel-delete-during-save.spec.ts (WD-954 — 저장 중 패널 삭제 창)
 * E2E 에 남긴 것: 저장 시작·실패·충돌 창 닫힘 뒤 포커스 복원과 CodeMirror 포커스(@input, lock-while-saving 의 나머지 test).
 * 기존 PipelineEditorPage.save-error.test.tsx(WD-1503 배너)와 겹치는 단언은 없다 — 이쪽은 요청 본문·충돌 창·잠금을 본다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useEffect } from 'react';
import { type NavigateFunction, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { datasetDetailKey } from '@/hooks/queries/useDatasets';
import { holdNextGet, releaseAndProcess, releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { expectNoToast, findToast } from '@/test/screenAssertions';
import type { PipelineDetailResponse, PipelineStepResponse, UpdatePipelineRequest } from '@/types/pipeline';

import { createDataset, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createExecution, createExecutionDetail, createPipelineDetail, createStep } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  advance,
  API,
  captureRequests,
  clickAddStep,
  createGate,
  errorResponse,
  expectNoNewRequests,
  expectNoRequest,
  fakeIntervals,
  fill,
  findStepNode,
  nodeButton,
  pipelineEditorReadHandlers,
  previewOk,
  renderEditorRoutes,
  renderPipeline,
  selectStepNode,
  settled,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 서버 버전 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 보려고 소수점 6자리를 쓴다 */
const V1 = '2026-10-30T10:00:00.123456';

/** 실행 목록 폴링 주기(ms) — 가짜 시계를 이 만큼 앞당기면 실행 종료를 본다 */
const POLL_MS = 5_000;

// 폴링 시험이 켠 가짜 interval 을 시험마다 되돌린다
afterEach(() => {
  vi.useRealTimers();
});

/** 기존 파이프라인 편집기를 올린다 */
function renderEditor(handlers: RequestHandler[]) {
  return renderPipeline(<PipelineEditorPage />, { path: '/pipelines/1', route: '/pipelines/:id', handlers });
}

/** 스텝 설명 칸 — 패널이 열려야 있다 */
const descField = () => document.querySelector<HTMLTextAreaElement>('#step-description');
/** 스텝 이름 칸 */
const stepNameField = () => document.querySelector<HTMLInputElement>('#step-name');

/** 스텝을 골라 설명 칸이 그려질 때까지 기다린다 */
async function openStep(name: string) {
  await selectStepNode(name);
  return waitFor(() => {
    expect(descField(), '스텝 설명 칸').not.toBeNull();
    return descField() as HTMLTextAreaElement;
  });
}

/** 보기 모드에서 「수정」을 눌러 편집 모드로 들어간다 */
async function startEdit(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '수정' }));
  await screen.findByRole('button', { name: '저장' });
}

/** 「취소」를 눌러 확인 창 없이 바로 보기 모드로 돌아가는지 본다 — 미저장 변경이 없다는 뜻이다 */
async function cancelWithoutConfirm(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: '취소' }));
  expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).toBeNull();
}

/** 고급 설정의 숫자 칸 — 절이 접혀 있으면 편다 */
async function advancedField(user: UserEvent, label: string) {
  const toggle = await screen.findByRole('button', { name: /^고급 설정$/ });
  if (!screen.queryByLabelText(label)) await user.click(toggle);
  return screen.findByLabelText(label);
}

/**
 * 실행 목록 폴링이 RUNNING → COMPLETED 를 보면 상세가 재조회된다(#733). 상세 응답은 첫 GET 인지에 따라 detailOf 가 정한다.
 * 폴링 주기가 5초라 시험이 가짜 시계(fakeIntervals·advance)로 주기를 앞당긴다.
 */
function refetchAfterRun(
  detailOf: (isFirst: boolean) => PipelineDetailResponse,
  otherHandlers: RequestHandler[] = pipelineEditorReadHandlers(1),
) {
  let listCalls = 0;
  let detailCalls = 0;
  const handlers: RequestHandler[] = [
    http.get(`${API}/pipelines/1/executions`, () => {
      listCalls += 1;
      return HttpResponse.json(createPageResponse([createExecution({ id: 475, status: listCalls === 1 ? 'RUNNING' : 'COMPLETED' })]));
    }),
    http.get(`${API}/pipelines/1`, () => {
      detailCalls += 1;
      return HttpResponse.json(detailOf(detailCalls === 1));
    }),
    ...otherHandlers,
  ];
  return { handlers, detailCalls: () => detailCalls };
}

/** 패널의 「스텝 삭제」 — 노드 모서리 X(아이콘만)와 구분하려고 글자가 있는 것만 거른다 */
const panelDeleteButtons = () =>
  screen.queryAllByRole('button', { name: '스텝 삭제' }).filter((b) => b.textContent?.includes('스텝 삭제'));

/**
 * 노드 카드 모서리의 X(스텝 삭제) 버튼들 — DOM 에 있는지만 본다.
 * 왜 role 조회가 아닌가: xyflow 는 노드 크기를 재기 전(happy-dom 은 못 잰다)까지 노드를 visibility:hidden 으로 둬 접근성 트리에서 빠진다.
 */
const nodeDeleteButtons = () =>
  stepNodes().flatMap((n) => Array.from(n.querySelectorAll<HTMLButtonElement>('button[aria-label="스텝 삭제"]')));

describe('편집기 저장 — 취소 복원 기준 (pipeline-editor-cancel-baseline.spec, #742)', () => {
  /** sql1, py1 두 스텝 — 설명은 sqlDesc 로 정한다 */
  function baselineDetail(sqlDesc: string | null = null): PipelineDetailResponse {
    return createPipelineDetail({
      id: 1,
      steps: [
        createStep({ id: 11, name: 'sql1', description: sqlDesc, scriptType: 'SQL', scriptContent: 'SELECT 1' }),
        createStep({ id: 12, name: 'py1', description: null, scriptType: 'PYTHON', scriptContent: 'print(0)' }),
      ],
    });
  }

  /** PUT 본문을 서버처럼 상세 응답에 반영한다 — 스텝 설명·스크립트만 다룬다 */
  function applyPut(detail: PipelineDetailResponse, body: UpdatePipelineRequest): PipelineDetailResponse {
    return {
      ...detail,
      steps: detail.steps.map((s) => {
        const req = body.steps.find((r) => r.name === s.name);
        return req ? { ...s, description: req.description ?? null, scriptContent: req.scriptContent ?? s.scriptContent } : s;
      }),
    };
  }

  /** 첫 PUT 이후의 상세 GET 응답을 시험이 풀 때까지 붙잡을 수 있는 상태 기반 서버 */
  function stateful(holdRefetch: boolean) {
    let server = baselineDetail();
    const puts: UpdatePipelineRequest[] = [];
    const gate = createGate();
    const handlers: RequestHandler[] = [
      http.put(`${API}/pipelines/1`, async ({ request }) => {
        const body = (await request.json()) as UpdatePipelineRequest;
        puts.push(body);
        server = applyPut(server, body);
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(`${API}/pipelines/1`, async () => {
        const snapshot = server;
        if (holdRefetch && puts.length > 0) await gate.promise;
        return HttpResponse.json(snapshot);
      }),
      http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([]))),
      ...pipelineEditorReadHandlers(1),
    ];
    return { handlers, puts, release: gate.release };
  }

  /**
   * (a) 저장 → 수정 → 취소 → 다른 필드 변경 → 저장. 서버는 PUT 을 반영하는 상태 기반 모킹.
   * 두 번째 PUT 에 첫 저장 값이 그대로 실려야 한다(조용한 되돌림 방지).
   */
  for (const [label, holdRefetch] of [['즉시 반영', false], ['저장 후 재조회가 늦게 도착', true]] as const) {
    it(`저장 후 수정→취소해도 방금 저장한 값이 유지되고 이어진 저장이 덮어쓰지 않는다 (${label})`, async () => {
      const server = stateful(holdRefetch);
      const { user } = renderEditor(server.handlers);
      try {
        // 1) 수정 → sql1 설명 입력 → 저장
        await startEdit(user);
        await fill(user, await openStep('sql1'), 'saved-desc');
        await user.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(server.puts).toHaveLength(1));
        await screen.findByRole('button', { name: '수정' });

        // 2) 수정 → 아무것도 안 바꾸고 취소 → 보기 모드에서 저장한 값이 보여야 한다
        await user.click(screen.getByRole('button', { name: '수정' }));
        await user.click(await screen.findByRole('button', { name: '취소' }));
        await screen.findByRole('button', { name: '수정' });
        expect(await openStep('sql1')).toHaveValue('saved-desc');

        // 3) 수정 → py1 설명 변경 → 저장: 앞서 저장한 sql1 설명이 본문에 유지되어야 한다
        await startEdit(user);
        await fill(user, await openStep('py1'), 'py-desc');
        await user.click(screen.getByRole('button', { name: '저장' }));
        await waitFor(() => expect(server.puts).toHaveLength(2));
        const second = server.puts[1];
        expect(second.steps.find((s) => s.name === 'sql1')?.description).toBe('saved-desc');
        expect(second.steps.find((s) => s.name === 'py1')?.description).toBe('py-desc');
      } finally {
        server.release();
      }
    });
  }

  /** 재조회 응답에는 「다른 탭에서 바뀐」 sql1 설명이 담겨 있다 */
  const refetchSql1 = () => refetchAfterRun((isFirst) => baselineDetail(isFirst ? 'old-desc' : 'other-tab'));

  it('편집 중(미저장 변경 있음)에는 재조회가 입력을 덮지 않고, 취소하면 최신 서버 값으로 돌아간다', async () => {
    fakeIntervals();
    const mock = refetchSql1();
    const { user, queryClient } = renderEditor(mock.handlers);
    await startEdit(user);
    expect(await openStep('sql1')).toHaveValue('old-desc');
    await fill(user, descField() as HTMLElement, 'my-edit');

    // 가짜 시계를 폴링 주기(5초)만큼 앞당겨 상세가 다시 조회되고 응답이 반영될 때까지 기다린다 — 편집 중 입력은 그대로여야 한다
    await advance(POLL_MS);
    await vi.waitFor(() => expect(mock.detailCalls()).toBeGreaterThanOrEqual(2));
    await settled(queryClient);
    expect(descField()).toHaveValue('my-edit');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();

    // 취소(확인) → 최초 로드 값이 아니라 재조회된 최신 값으로 돌아가야 한다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(await screen.findByRole('button', { name: '변경사항 취소' }));
    expect(await openStep('sql1')).toHaveValue('other-tab');
  });

  it('보기 모드에서는 재조회 결과가 열린 스텝 패널과 취소 기준에 반영된다', async () => {
    fakeIntervals();
    const mock = refetchSql1();
    const { user } = renderEditor(mock.handlers);
    expect(await openStep('sql1')).toHaveValue('old-desc');

    // 폴링 주기만큼 시계를 앞당긴 뒤 재조회 — 패널이 닫히지 않고 새 값이 보여야 한다
    await advance(POLL_MS);
    await vi.waitFor(() => expect(descField()).toHaveValue('other-tab'));

    // 수정 → 변경 → 취소(확인) 해도 최신 서버 값으로 돌아가야 한다
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, descField() as HTMLElement, 'temp');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(await screen.findByRole('button', { name: '변경사항 취소' }));
    expect(await openStep('sql1')).toHaveValue('other-tab');
  });
});

// WD-2005 — 재조회가 스텝의 tempId 를 지키므로 API 호출 패널은 서버 설정이 달라졌을 때만 다시 마운트한다
describe('편집기 저장 — 재조회와 API 호출 패널 (WD-2005)', () => {
  /**
   * 실행이 끝난 뒤의 상세 GET 은 설명이 바뀌고, 그 밖의 스텝 값은 first·refetched 로 정한다.
   * 두 응답의 차이만 다시 마운트의 까닭이 된다.
   */
  function apiRefetch(first: Partial<PipelineStepResponse>, refetched: Partial<PipelineStepResponse>) {
    const detail = (isFirst: boolean) => {
      const step = createStep({
        id: 11,
        name: 'api1',
        description: isFirst ? 'old-desc' : 'other-tab',
        scriptType: 'API_CALL',
        scriptContent: '',
        ...(isFirst ? first : refetched),
      });
      return createPipelineDetail({ id: 1, steps: [step] });
    };
    return refetchAfterRun(detail, [
      // API 호출 패널이 연결 콤보박스를 채우려고 조회한다
      http.get(`${API}/api-connections/selectable`, () => HttpResponse.json([])),
      // 출력이 지정되면 스텝 패널이 그 데이터셋의 PK 를 확인하려고 상세를 읽는다
      http.get(`${API}/datasets/5`, () => HttpResponse.json(createDatasetDetail({ id: 5 }))),
      ...pipelineEditorReadHandlers(1, { datasets: [{ id: 5, name: '지정 출력', tableName: 'designated' }] }),
    ]).handlers;
  }

  /** 헤더 값만 다른 API 설정 */
  const withHeader = (value: string): Partial<PipelineStepResponse> => ({
    apiConfig: { customUrl: 'https://a.example/x', method: 'GET', headers: { 'X-A': value } },
  });

  /** 헤더 절은 접힌 채 시작한다 — 접혀 있으면 펴고 첫 줄의 값 칸을 준다(패널은 지연 로드라 절 버튼을 기다린다) */
  async function headerValue(user: UserEvent) {
    const toggle = await screen.findByRole('button', { name: '헤더' });
    if (!screen.queryByPlaceholderText('application/json')) await user.click(toggle);
    return screen.getByPlaceholderText('application/json');
  }

  async function openHeader(refetchedHeader: string) {
    fakeIntervals();
    const { user } = renderEditor(apiRefetch(withHeader('v1'), withHeader(refetchedHeader)));
    await startEdit(user);
    await openStep('api1');
    const input = await headerValue(user);
    expect(input).toHaveValue('v1');
    return { user, input };
  }

  /** 폴링 주기만큼 앞당겨 재조회 결과(바뀐 설명)가 패널에 반영될 때까지 기다린다 */
  async function refetch() {
    await advance(POLL_MS);
    await vi.waitFor(() => expect(descField()).toHaveValue('other-tab'));
  }

  it('다른 탭이 헤더를 바꿨으면 열어 둔 패널이 새 헤더를 보인다', async () => {
    const { user } = await openHeader('v2');
    await refetch();
    expect(await headerValue(user)).toHaveValue('v2');
  });

  it('설정이 같은 재조회는 패널 안의 초점을 지킨다', async () => {
    const { input } = await openHeader('v1');
    act(() => input.focus());
    await refetch();
    expect(input).toHaveFocus();
  });

  // 패널이 남으면 출력 정책이 바뀐 것을 사용자의 변경으로 알고 대상 컬럼(id_1 → id)을 고쳐 미저장 상태가 된다
  it('출력만 자동에서 지정으로 바뀐 재조회는 매핑을 고치지 않고 미저장 상태도 만들지 않는다', async () => {
    fakeIntervals();
    const apiConfig = {
      customUrl: 'https://a.example/x',
      method: 'GET',
      fieldMappings: [{ sourceField: 'id', targetColumn: 'id_1' }],
    };
    const { user } = renderEditor(
      apiRefetch(
        { apiConfig, outputDatasetId: 900, outputAutoGenerated: true },
        { apiConfig, outputDatasetId: 5, outputAutoGenerated: false },
      ),
    );
    await startEdit(user);
    await openStep('api1');
    expect(await screen.findByLabelText('대상 컬럼 1')).toHaveValue('id_1');

    await refetch();
    expect(await screen.findByLabelText('대상 컬럼 1')).toHaveValue('id_1');
    await cancelWithoutConfirm(user);
  });

  // 패널이 저장 뒤에도 남으므로, 늦게 온 응답이 빈 매핑을 채우면 보기 모드에서 미저장 상태가 된다
  it('테스트 호출 도중 저장하면 늦게 온 응답이 매핑을 채우지 않고 미저장 상태도 만들지 않는다', async () => {
    let description = 'old-desc';
    let detailCalls = 0;
    const gate = createGate();
    const preview = captureRequests('post', '/pipelines/api-call/preview', async () => {
      await gate.promise;
      return previewOk({ rawJson: '[{"item_id":1}]', rows: [{ item_id: '1' }], columns: ['item_id'], totalExtractedRows: 1 });
    });
    const { user, queryClient } = renderEditor([
      preview.handler,
      http.get(`${API}/api-connections/selectable`, () => HttpResponse.json([])),
      http.put(`${API}/pipelines/1`, async ({ request }) => {
        description = ((await request.json()) as UpdatePipelineRequest).steps[0].description ?? '';
        return HttpResponse.json({ updatedAt: V1 });
      }),
      http.get(`${API}/pipelines/1`, () => {
        detailCalls += 1;
        const step = createStep({ id: 11, name: 'api1', description, scriptType: 'API_CALL', scriptContent: '', ...withHeader('v1') });
        return HttpResponse.json(createPipelineDetail({ id: 1, steps: [step] }));
      }),
      ...pipelineEditorReadHandlers(1),
    ]);
    await startEdit(user);
    await openStep('api1');
    await user.click(await screen.findByRole('button', { name: '테스트 호출' }));
    await waitFor(() => expect(preview.calls).toHaveLength(1));

    await fill(user, descField() as HTMLTextAreaElement, 'new-desc');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await screen.findByRole('button', { name: '수정' });
    await waitFor(() => expect(detailCalls).toBeGreaterThanOrEqual(2));
    await settled(queryClient);

    gate.release();
    // 응답 처리가 끝났다 — 패널이 남아 결과는 보인다
    await screen.findByText('호출 URL');
    expect(screen.queryByLabelText('응답 필드 1')).toBeNull();
    await startEdit(user);
    await cancelWithoutConfirm(user);
  });

  // 무효 원문은 저장되지 않아 미저장 변경으로 치지 않는다 — 재조회가 막히지 않는다
  it.each([
    ['다른 탭이 그 값을 바꿨으면 새 값을 보인다', 45_000, '45000'],
    ['설정이 그대로면 치던 원문을 지킨다', 30_000, '1e'],
  ])('API 호출 숫자 칸에 잘못된 값을 둔 채 재조회: %s', async (_label, refetched, shown) => {
    fakeIntervals();
    const withTimeout = (timeoutMs: number) => ({ apiConfig: { customUrl: 'https://a.example/x', method: 'GET', timeoutMs } });
    const { user } = renderEditor(apiRefetch(withTimeout(30_000), withTimeout(refetched)));
    await startEdit(user);
    await openStep('api1');
    await fill(user, await advancedField(user, '요청 타임아웃 (ms)'), '1e');
    await refetch();
    expect(await advancedField(user, '요청 타임아웃 (ms)')).toHaveValue(shown);
  });

  // 닫힌 스텝의 칸은 서버 값이 바뀐 것을 스스로 알 수 없다 — 다시 열 때 옛 원문을 읽지 않아야 한다
  it('닫아 둔 AI 분류 스텝의 배치 크기를 다른 탭이 바꿨으면 옛 원문 대신 새 값을 보인다', async () => {
    fakeIntervals();
    const label = '배치 크기 (1~100)';
    const mock = refetchAfterRun((isFirst) =>
      createPipelineDetail({
        id: 1,
        steps: [
          createStep({ id: 11, name: 'sql1', description: isFirst ? 'old-desc' : 'other-tab', scriptType: 'SQL', scriptContent: 'SELECT 1' }),
          createStep({
            id: 12,
            name: 'ai1',
            scriptType: 'AI_CLASSIFY',
            scriptContent: undefined,
            stepOrder: 1,
            aiConfig: { prompt: '분류하세요', outputColumns: [{ name: 'label', type: 'TEXT' }], batchSize: isFirst ? 20 : 30 },
          }),
        ],
      }),
    );
    const { user } = renderEditor(mock.handlers);
    await startEdit(user);
    await openStep('ai1');
    await fill(user, await advancedField(user, label), '1e');
    await openStep('sql1');
    await vi.waitFor(() => expect(descField()).toHaveValue('old-desc'));
    await refetch();
    await openStep('ai1');
    expect(await advancedField(user, label)).toHaveValue('30');
  });
});

describe('편집기 저장 — 동시 편집 충돌 (pipeline-editor-edit-conflict.spec, WD-353)', () => {
  /** 버전을 가진 가짜 서버. PUT 의 기준 버전이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 버전을 올린다 */
  function versionedServer(opts: { runningThenCompleted?: boolean; putConflictWithoutCode?: boolean; withAiStep?: boolean } = {}) {
    let version = V1;
    let seq = 1;
    let sqlDesc: string | null = 'base-desc';
    // 다른 탭이 바꾼 파이프라인 이름 — 없으면 팩토리 기본값
    let renamed: string | undefined;
    const puts: UpdatePipelineRequest[] = [];
    let detailCalls = 0;
    let listCalls = 0;
    const detail = (): PipelineDetailResponse =>
      createPipelineDetail({
        id: 1,
        updatedAt: version,
        ...(renamed ? { name: renamed } : {}),
        steps: [
          createStep({ id: 11, name: 'sql1', description: sqlDesc, scriptType: 'SQL', scriptContent: 'SELECT 1' }),
          // 숫자 칸(배치 크기)이 있는 스텝
          ...(opts.withAiStep
            ? [
                createStep({
                  id: 12,
                  name: 'ai1',
                  scriptType: 'AI_CLASSIFY',
                  scriptContent: undefined,
                  stepOrder: 1,
                  aiConfig: { prompt: '분류하세요', outputColumns: [{ name: 'label', type: 'TEXT' }], batchSize: 20 },
                }),
              ]
            : []),
        ],
      });
    const handlers: RequestHandler[] = [
      http.get(`${API}/pipelines/1/executions`, () => {
        listCalls += 1;
        // 실행 목록이 RUNNING → COMPLETED 로 바뀌면 상세가 재조회된다(#733) — 편집 중 재조회를 일으키는 데 쓴다
        const list = opts.runningThenCompleted
          ? [createExecution({ id: 475, status: listCalls === 1 ? 'RUNNING' : 'COMPLETED' })]
          : [];
        return HttpResponse.json(createPageResponse(list));
      }),
      http.put(`${API}/pipelines/1`, async ({ request }) => {
        const body = (await request.json()) as UpdatePipelineRequest;
        puts.push(body);
        if (opts.putConflictWithoutCode) {
          return HttpResponse.json({ status: 409, message: '같은 이름의 파이프라인이 이미 있습니다.' }, { status: 409 });
        }
        if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
          return HttpResponse.json(
            {
              status: 409,
              code: 'EDIT_CONFLICT',
              message: '이 파이프라인은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
            },
            { status: 409 },
          );
        }
        sqlDesc = body.steps.find((s) => s.name === 'sql1')?.description ?? null;
        seq += 1;
        version = `2026-10-30T10:00:0${seq}.111111`;
        return HttpResponse.json({ updatedAt: version });
      }),
      http.get(`${API}/pipelines/1`, () => {
        detailCalls += 1;
        return HttpResponse.json(detail());
      }),
      ...pipelineEditorReadHandlers(1),
    ];
    return {
      handlers,
      puts,
      /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 내용과 버전이 바뀐다 */
      otherTabSaves(desc: string, name?: string) {
        sqlDesc = desc;
        renamed = name ?? renamed;
        seq += 1;
        version = `2026-10-30T10:00:0${seq}.654321`;
      },
      version: () => version,
      sqlDesc: () => sqlDesc,
      detailCalls: () => detailCalls,
    };
  }

  /** 수정 모드로 들어가 sql1 설명을 바꾼다 */
  async function editDesc(user: UserEvent, value: string) {
    await startEdit(user);
    await fill(user, await openStep('sql1'), value);
  }

  const saveButton = () => screen.getByRole('button', { name: '저장' });
  const conflictDialog = () => screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

  it('저장 요청이 상세의 updatedAt 을 그대로 싣고, 응답의 새 버전으로 이어 저장해도 충돌하지 않는다', async () => {
    const server = versionedServer();
    const { user } = renderEditor(server.handlers);

    await editDesc(user, 'first');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    await screen.findByRole('button', { name: '수정' });

    // 바로 다시 고쳐 저장 — 기준은 저장 응답의 새 버전이어야 한다(자기 저장과 충돌하지 않는다)
    const afterFirst = server.version();
    await editDesc(user, 'second');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await screen.findByRole('button', { name: '수정' });
    expect(conflictDialog()).toBeNull();
    expect(server.sqlDesc()).toBe('second');
  });

  it('다른 탭이 먼저 저장했으면 충돌 창이 뜨고, 「내 변경으로 덮어쓰기」는 기준 버전 없이 다시 저장한다', async () => {
    const server = versionedServer();
    const { user } = renderEditor(server.handlers);

    await editDesc(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(saveButton());

    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    expect(dialog).toHaveTextContent('이 파이프라인은 편집을 시작한 뒤 다른 사용자 또는 다른 탭에서 변경되었습니다');
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    // 아직 아무것도 덮어쓰지 않았다 — 먼저 저장된 변경이 남아 있다
    expect(server.sqlDesc()).toBe('other-tab');

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    expect(server.puts[1].steps[0].description).toBe('mine');
    await waitFor(() => expect(conflictDialog()).toBeNull());
    await screen.findByRole('button', { name: '수정' });
    expect(server.sqlDesc()).toBe('mine');
  });

  it('「다시 불러오기」는 내 변경을 버리고 최신 내용으로 바꾸며, 이어 저장하면 최신 버전을 기준으로 보낸다', async () => {
    const server = versionedServer();
    const { user } = renderEditor(server.handlers);

    await editDesc(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(conflictDialog()).toBeNull());
    // 편집 모드는 그대로, 화면은 최신 서버 내용
    expect(saveButton()).toBeVisible();
    expect(await openStep('sql1')).toHaveValue('other-tab');

    const latest = server.version();
    await fill(user, descField() as HTMLElement, 'after-reload');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    await screen.findByRole('button', { name: '수정' });
    expect(server.sqlDesc()).toBe('after-reload');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답이 입력·취소 기준·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = versionedServer();
    const { user } = renderEditor(server.handlers);
    const nameField = () => screen.getByRole('textbox', { name: '파이프라인 이름', hidden: true });

    await editDesc(user, 'mine');
    const originalName = (nameField() as HTMLInputElement).value;
    server.otherTabSaves('other-tab', '다른 탭이 바꾼 이름');
    await user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    const held = await reloadThenDismiss(user, dialog, `${API}/pipelines/1`);
    await fill(user, descField() as HTMLElement, 'after-close');
    await user.click(saveButton());
    await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    await releaseHeldReload(held.release);

    expect(conflictDialog()).not.toBeNull();
    expect(descField()).toHaveValue('after-close');
    expect(nameField()).toHaveValue(originalName);

    // 취소 기준도 옛 값이다 — 버린 응답이 「취소」의 복원 값이 되지 않는다
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(conflictDialog()).toBeNull());
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(await screen.findByRole('button', { name: '변경사항 취소' }));
    await screen.findByRole('button', { name: '수정' });
    // 보기 모드에는 이름 칸이 없으므로 페이지 제목(h1)으로 본다
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(originalName);
    expect(await openStep('sql1')).toHaveValue('base-desc');
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답이 입력 중인 숫자 칸의 무효 원문을 버리지 않는다 (WD-1740)', async () => {
    const server = versionedServer({ withAiStep: true });
    const { user } = renderEditor(server.handlers);
    /** ai1 패널의 배치 크기 칸 */
    async function openBatchSize() {
      await selectStepNode('ai1');
      return advancedField(user, '배치 크기 (1~100)');
    }

    await editDesc(user, 'mine');
    server.otherTabSaves('other-tab');
    await user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

    const held = await reloadThenDismiss(user, dialog, `${API}/pipelines/1`);
    await fill(user, await openBatchSize(), '1e');

    // 무효 원문이 있으면 저장이 막혀 새 충돌 창을 띄울 수 없다 — 붙든 응답이 나간 것을 보고 처리할 틈을 준다
    await releaseAndProcess(held.release, 'GET', '/pipelines/1');

    // 칸을 다시 그려(다른 스텝에 갔다 오기) 맡겨 둔 원문이 남았는지 본다
    await openStep('sql1');
    expect(await openBatchSize()).toHaveValue('1e');
    await user.click(saveButton());
    await expectNoNewRequests(() => server.puts.length, 1);
  });

  it('편집 중 재조회로 새 버전이 도착해도 기준은 편집을 시작한 버전이라 충돌이 감지된다', async () => {
    fakeIntervals();
    const server = versionedServer({ runningThenCompleted: true });
    const { user, queryClient } = renderEditor(server.handlers);

    await editDesc(user, 'mine');
    server.otherTabSaves('other-tab');
    // 실행 완료 폴링 뒤 상세가 다시 조회되고 응답이 반영된다 — 미저장 변경이 있으니 화면은 그대로여야 한다
    await advance(POLL_MS);
    await vi.waitFor(() => expect(server.detailCalls()).toBeGreaterThanOrEqual(2));
    await settled(queryClient);
    expect(descField()).toHaveValue('mine');

    await user.click(saveButton());
    await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(server.sqlDesc()).toBe('other-tab');
  });

  it('코드 없는 409(이름 중복)는 충돌 창이 아니라 서버 문구 토스트로 안내한다', async () => {
    const server = versionedServer({ putConflictWithoutCode: true });
    const { user } = renderEditor(server.handlers);

    await editDesc(user, 'mine');
    await user.click(saveButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 같은 서버 문구가 헤더 아래 안내(WD-1503)에도 남으므로 토스트(sonner 목록 안)로 한정한다
    await waitFor(() => {
      const toast = document.querySelector('[data-sonner-toast]');
      expect(toast, '토스트').not.toBeNull();
      expect(toast).toHaveTextContent('같은 이름의 파이프라인이 이미 있습니다.');
    });
    expect(conflictDialog()).toBeNull();
  });

  it('덮어쓰기가 500 으로 실패하면 충돌 창이 그대로 남고 「계속 편집」으로 닫힌다 — 포커스 복원은 E2E (WD-992)', async () => {
    let n = 0;
    const { user } = renderEditor([
      http.put(`${API}/pipelines/1`, () => {
        n += 1;
        return n === 1
          ? HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 })
          : HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 });
      }),
      ...pipelineEditorReadHandlers(1, { steps: [createStep({ id: 11, name: 'sql1', scriptType: 'SQL', scriptContent: 'SELECT 1' })] }),
    ]);
    await startEdit(user);
    await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), 'renamed');
    await user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog');

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(n).toBe(2));
    // 500 응답이 앱에 반영돼 실패 안내가 뜬 뒤에 창 상태를 본다(요청 도착만으로는 응답 처리 전일 수 있다)
    expect((await screen.findAllByText('서버 오류')).length).toBeGreaterThan(0);
    // 덮어쓰기가 실패하면 충돌 창은 그대로 남는다(editConflict 가 유지된다)
    expect(screen.getByRole('alertdialog')).toBeVisible();
    expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' })).toBeEnabled();
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  const GONE = '파이프라인을 찾을 수 없습니다.';
  const gone = () => errorResponse(404, GONE);
  const nameInput = () => screen.getByRole('textbox', { name: '파이프라인 이름' });

  /** 토스트 밖(헤더 아래 저장 실패 안내)에 서버 사유가 남았는지 본다 */
  const expectSaveFailureNotice = () =>
    waitFor(() => {
      const found = screen.getAllByText(GONE, { exact: false });
      expect(found.some((el) => !el.closest('[data-sonner-toast]'))).toBe(true);
    });

  /** 이름을 바꿔 저장해 충돌 창까지 간다. 덮어쓰기(두 번째 PUT)는 gate 가 풀린 뒤 404 다 */
  async function conflictThenGoneOnOverwrite(gate?: Promise<void>) {
    let puts = 0;
    const view = renderEditor([
      http.put(`${API}/pipelines/1`, async () => {
        puts += 1;
        if (puts === 1) {
          return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' }, { status: 409 });
        }
        await gate;
        return gone();
      }),
      ...pipelineEditorReadHandlers(1, { steps: [createStep({ id: 11, name: 'sql1', scriptType: 'SQL', scriptContent: 'SELECT 1' })] }),
    ]);
    await startEdit(view.user);
    await fill(view.user, nameInput(), 'renamed');
    await view.user.click(saveButton());
    const dialog = await screen.findByRole('alertdialog');
    return { ...view, dialog, puts: () => puts };
  }

  it('덮어쓰기가 404 면 충돌 창이 닫히고 편집 모드·입력과 저장 실패 안내가 남는다 (WD-2063)', async () => {
    const { user, dialog } = await conflictThenGoneOnOverwrite();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await expectSaveFailureNotice();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(nameInput()).toHaveValue('renamed');
    expect(saveButton()).toBeInTheDocument();
  });

  it('「다시 불러오기」가 404 면 충돌 창이 닫히고 입력이 남는다 (WD-2063)', async () => {
    const { user, dialog } = await conflictThenGoneOnOverwrite();

    mswServer.use(http.get(`${API}/pipelines/1`, gone));
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    await findToast(GONE);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(nameInput()).toHaveValue('renamed');
    expect(saveButton()).toBeInTheDocument();
  });

  it('덮어쓰기 요청 중 Esc 로 닫은 뒤 404 가 와도 충돌 창이 다시 뜨지 않는다 (WD-2063)', async () => {
    const gate = createGate();
    try {
      const { user, dialog, puts } = await conflictThenGoneOnOverwrite(gate.promise);

      await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
      await waitFor(() => expect(puts()).toBe(2));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await releaseAndProcess(gate.release, 'PUT', '/pipelines/1');

      // 404 가 처리됐다는 증거(안내)를 먼저 보고 창이 없는지 본다
      await expectSaveFailureNotice();
      expect(screen.queryByRole('alertdialog')).toBeNull();
    } finally {
      gate.release();
    }
  });
});

describe('편집기 저장 — 저장 중 편집 잠금 (pipeline-editor-lock-while-saving.spec, WD-953)', () => {
  /** 저장 전 검사가 컬럼 조회(데이터셋 상세 GET)를 하게 만드는 API_CALL 스텝의 출력 데이터셋 id */
  const OUTPUT_DATASET_ID = 7;

  /**
   * 스텝 s1·s2·s3 를 가진 파이프라인. withColumnLookup 이면 s3 를 「필드 매핑 + 출력 데이터셋 지정」 API_CALL 스텝으로 둬
   * 저장 전 검사가 컬럼 조회를 하게 한다(편집기 데이터셋 목록에 출력 데이터셋이 있어야 검증이 상세를 조회한다).
   */
  function lockSteps(withColumnLookup = false): PipelineStepResponse[] {
    return ['s1', 's2', 's3'].map((name, i) =>
      withColumnLookup && name === 's3'
        ? createStep({
            id: 11 + i,
            name,
            scriptType: 'API_CALL',
            scriptContent: undefined,
            stepOrder: i,
            outputDatasetId: OUTPUT_DATASET_ID,
            outputDatasetName: '출력',
            apiConfig: { customUrl: 'https://example.com/api', method: 'GET', fieldMappings: [{ sourceField: 'a', targetColumn: 'id' }] },
          })
        : createStep({ id: 11 + i, name, scriptType: 'SQL', scriptContent: 'SELECT 1', stepOrder: i }),
    );
  }

  /** s1·s2·s3 상세 + 시험 핸들러(PUT 등)를 기본 조회보다 앞에 둔다 */
  function lockHandlers(extra: RequestHandler[], withColumnLookup = false): RequestHandler[] {
    return [
      ...extra,
      http.get(`${API}/pipelines/1`, () =>
        HttpResponse.json(createPipelineDetail({ id: 1, updatedAt: V1, steps: lockSteps(withColumnLookup) })),
      ),
      ...(withColumnLookup
        ? [http.get(`${API}/datasets/${OUTPUT_DATASET_ID}`, () => HttpResponse.json(createDatasetDetail({ id: OUTPUT_DATASET_ID })))]
        : []),
      ...pipelineEditorReadHandlers(1, {
        steps: lockSteps(withColumnLookup),
        datasets: withColumnLookup ? [createDataset({ id: OUTPUT_DATASET_ID })] : [],
      }),
    ];
  }

  /** 응답 전에 gate 를 기다리는 저장(PUT) 핸들러 — 받은 본문은 puts 에 쌓는다 */
  function gatedPut(gate: { promise: Promise<void> }, respond: () => Response, puts: UpdatePipelineRequest[] = []) {
    const state = { count: 0, puts };
    const handler = http.put(`${API}/pipelines/1`, async ({ request }) => {
      state.puts.push((await request.json()) as UpdatePipelineRequest);
      state.count += 1;
      await gate.promise;
      return respond();
    });
    return { handler, state };
  }

  const savedOk = () => HttpResponse.json({ updatedAt: '2026-10-30T10:00:01.111111' });
  const serverError = () => errorResponse(500, '서버 오류');

  it('저장 요청이 도는 동안 캔버스·패널·이름 칸이 잠기고 누른 순간의 스텝이 저장된다 (WD-953)', async () => {
    const gate = createGate();
    const put = gatedPut(gate, savedOk);
    const { user } = renderEditor(lockHandlers([put.handler]));
    await startEdit(user);
    await selectStepNode('s2');
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 's2-renamed');
    // 저장 전에 있었음을 먼저 보아 「없음」 단언이 헛통과하지 않게 한다
    expect(nodeDeleteButtons().length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: '스텝 추가' }).length).toBeGreaterThan(0);
    expect(panelDeleteButtons()).toHaveLength(1);
    expect(stepNameField()).toBeEnabled();
    expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.state.count).toBe(1));

    // 붙잡힌 동안: 노드 X·스텝 추가·패널 삭제가 없고, 패널 이름 칸과 파이프라인 이름 칸이 잠겼다
    await waitFor(() => expect(stepNameField()).toBeDisabled());
    expect(nodeDeleteButtons()).toHaveLength(0);
    expect(screen.queryAllByRole('button', { name: '스텝 추가' })).toHaveLength(0);
    expect(panelDeleteButtons()).toHaveLength(0);
    // 패널이 사라져도 통과하지 않도록: 스텝이 선택된 채 패널이 떠 있고 이름 칸이 잠긴 채 편집한 값을 보여 준다
    expect(stepNameField()).toHaveValue('s2-renamed');
    expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBeDisabled();

    gate.release();
    // 보기 모드로 돌아온 것을 먼저 기다린 뒤 확인한다
    await screen.findByRole('button', { name: '수정' });
    expect(stepNodes()).toHaveLength(3);
    expect(screen.queryByText('미저장 변경사항')).toBeNull();
    expect(put.state.puts).toHaveLength(1);
    expect(put.state.puts[0].steps.map((s) => s.name)).toEqual(['s1', 's2-renamed', 's3']);
  });

  it('저장이 실패하면 잠금이 풀려 다시 편집할 수 있다 (WD-953)', async () => {
    const gate = createGate();
    const put = gatedPut(gate, serverError);
    const { user } = renderEditor(lockHandlers([put.handler]));
    await startEdit(user);
    await selectStepNode('s2');
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 's2-renamed');
    // 저장 전에 enabled 였음을 먼저 보아 'disabled' 단언이 헛통과하지 않게 한다
    const nameInput = screen.getByRole('textbox', { name: '파이프라인 이름' });
    expect(nameInput).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.state.count).toBe(1));
    await waitFor(() => expect(nameInput).toBeDisabled());

    gate.release();
    await waitFor(() => expect(nameInput).toBeEnabled());
    expect(screen.getByRole('button', { name: '저장' })).toBeVisible();
    expect(stepNameField()).toBeEnabled();
    expect(stepNameField()).not.toHaveAttribute('readonly');
    expect(screen.getByText('미저장 변경사항')).toBeVisible();

    // 잠금이 풀려 다시 스텝을 지울 수 있다
    fireEvent.click(nodeButton(await findStepNode('s2-renamed'), '스텝 삭제'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(stepNodes()).toHaveLength(2));
  });

  it('저장 전 검사(컬럼 조회)가 도는 동안에도 편집이 잠긴다 (WD-953)', async () => {
    const gate = createGate();
    const put = captureRequests('put', '/pipelines/1', () => ({ updatedAt: '2026-10-30T10:00:01.111111' }));
    let lookups = 0;
    // 저장 전 검사의 출력 데이터셋 상세 조회를 붙잡는다 — PUT 은 아직 나가지 않은 구간
    const lookup = http.get(`${API}/datasets/${OUTPUT_DATASET_ID}`, async () => {
      lookups += 1;
      await gate.promise;
      return HttpResponse.json(createDatasetDetail({ id: OUTPUT_DATASET_ID }));
    });
    const { user } = renderEditor(lockHandlers([put.handler, lookup], true));
    await startEdit(user);
    await selectStepNode('s2');
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 's2-renamed');
    // 저장 전에는 편집이 열려 있었음을 먼저 본다
    expect(nodeDeleteButtons().length).toBeGreaterThan(0);
    expect(stepNameField()).toBeEnabled();
    expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(lookups).toBe(1));

    // 컬럼 조회가 붙잡힌 동안(PUT 전): 편집이 잠겼다
    await waitFor(() => expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBeDisabled());
    expect(stepNameField()).toBeDisabled();
    expect(nodeDeleteButtons()).toHaveLength(0);
    expect(put.calls).toHaveLength(0);

    gate.release();
    await screen.findByRole('button', { name: '수정' });
    expect(put.calls).toHaveLength(1);
    expect((put.calls[0].body as UpdatePipelineRequest).steps.map((st) => st.name)).toEqual(['s1', 's2-renamed', 's3']);
  });

  it('저장 전 검사가 도는 동안 저장 버튼을 두 번 눌러도 저장 요청은 1번이다 (WD-953)', async () => {
    const gate = createGate();
    const put = captureRequests('put', '/pipelines/1', () => ({ updatedAt: '2026-10-30T10:00:01.111111' }));
    let lookups = 0;
    const lookup = http.get(`${API}/datasets/${OUTPUT_DATASET_ID}`, async () => {
      lookups += 1;
      await gate.promise;
      return HttpResponse.json(createDatasetDetail({ id: OUTPUT_DATASET_ID }));
    });
    const { user } = renderEditor(lockHandlers([put.handler, lookup], true));
    await startEdit(user);
    await selectStepNode('s2');
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 's2-renamed');
    const save = screen.getByRole('button', { name: '저장' });
    // 한 act 안에서 클릭 두 번 — 첫 클릭의 잠금(disabled)이 화면에 반영되기 전에 두 번째가 들어오는 경우다.
    // user.dblClick 은 클릭 사이에 다시 그려 두 번째가 이미 disabled 버튼에 닿아, 가드(saveInFlightRef)를 빼도 통과하므로 쓰지 않는다.
    act(() => {
      save.click();
      save.click();
    });
    await waitFor(() => expect(lookups).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(save).toBeDisabled());

    gate.release();
    await screen.findByRole('button', { name: '수정' });
    // 두 번째 저장이 늦게 나가 편집 충돌 창을 띄우는 일이 없다
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await expectNoNewRequests(() => put.calls.length, 1);
  });

  it('오프라인에서 저장하면 컬럼 조회를 기다리지 않고 바로 실패를 알리며, 연결 뒤에도 다시 저장하지 않는다 (WD-1901)', async () => {
    // 서버에 닿지 못하는 저장 — 시도는 기록하고 네트워크 오류로 끝낸다
    const puts: unknown[] = [];
    const put = http.put(`${API}/pipelines/1`, async ({ request }) => {
      puts.push(await request.json());
      return HttpResponse.error();
    });
    // API_CALL 스텝 패널이 부르는 연결 목록
    const connections = http.get(`${API}/api-connections/selectable`, () => HttpResponse.json([]));
    const { user, queryClient } = renderEditor(lockHandlers([put, connections], true));
    await startEdit(user);
    try {
      // 끊긴 뒤에 API_CALL 스텝을 연다 — 패널의 출력 데이터셋 조회가 같은 키로 멈춰, 저장 전 조회가 거기 합류할 수 있다
      act(() => onlineManager.setOnline(false));
      await selectStepNode('s3');
      await waitFor(() => expect(queryClient.getQueryState(datasetDetailKey(OUTPUT_DATASET_ID))?.fetchStatus).toBe('paused'));
      await fill(user, await waitFor(() => {
        expect(stepNameField()).not.toBeNull();
        return stepNameField() as HTMLElement;
      }), 's3-renamed');
      await user.click(screen.getByRole('button', { name: '저장' }));

      expect((await screen.findAllByText('파이프라인 저장에 실패했습니다.')).length).toBeGreaterThan(0);
      expect(stepNameField()).toHaveValue('s3-renamed');
      expect(stepNameField()).toBeEnabled();
      expect(screen.getByText('미저장 변경사항')).toBeVisible();
      expect(puts).toHaveLength(1);
      act(() => onlineManager.setOnline(true));
      await expectNoNewRequests(() => puts.length, 1);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('「저장 후 실행」의 저장이 실패하면 실행을 요청하지 않는다 (WD-953)', async () => {
    const execute = captureRequests('post', '/pipelines/1/execute', () => HttpResponse.json({}, { status: 500 }));
    const { user } = renderEditor(
      lockHandlers([http.put(`${API}/pipelines/1`, serverError), execute.handler]),
    );
    await startEdit(user);
    await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), 'renamed');
    await user.click(screen.getByRole('button', { name: '실행' }));
    await user.click(await screen.findByRole('button', { name: '저장 후 실행' }));

    // 실패 안내가 보이고 잠금이 풀린 뒤에도 실행 요청이 없어야 한다
    expect((await screen.findAllByText('서버 오류')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole('textbox', { name: '파이프라인 이름' })).toBeEnabled());
    // 「저장 후 실행」은 저장 결과를 받은 직후 실행을 부르므로, 늦게 나가는 요청까지 본다
    await expectNoRequest(execute.calls);
  });
});

describe('편집기 저장 — 저장 중 패널 삭제 창 (pipeline-editor-panel-delete-during-save.spec, WD-954)', () => {
  it('저장 중에는 패널 삭제 창을 열 수 없고 저장 뒤 스텝이 그대로다 (WD-954·WD-953)', async () => {
    const steps = ['s1', 's2', 's3'].map((name, i) =>
      createStep({ id: 11 + i, name, scriptType: 'SQL', scriptContent: 'SELECT 1', stepOrder: i }),
    );
    const gate = createGate();
    const puts: UpdatePipelineRequest[] = [];
    const { user } = renderEditor([
      http.put(`${API}/pipelines/1`, async ({ request }) => {
        puts.push((await request.json()) as UpdatePipelineRequest);
        await gate.promise;
        return HttpResponse.json({ updatedAt: '2026-10-30T10:00:01.111111' });
      }),
      http.get(`${API}/pipelines/1`, () => HttpResponse.json(createPipelineDetail({ id: 1, updatedAt: V1, steps }))),
      ...pipelineEditorReadHandlers(1, { steps }),
    ]);

    await startEdit(user);
    await selectStepNode('s2');
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 's2-renamed');
    // 저장 전에 패널 「스텝 삭제」가 있었음을 먼저 보아 「없음」 단언이 헛통과하지 않게 한다
    expect(panelDeleteButtons()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(puts).toHaveLength(1));

    // 저장이 붙잡힌 동안 패널의 「스텝 삭제」(글자 있는 것)는 없다 — 캔버스 노드의 X 와 구분하려 글자로 거른다
    await waitFor(() => expect(panelDeleteButtons()).toHaveLength(0));

    gate.release();
    // 보기 모드로 돌아온 것(수정 버튼)을 먼저 기다린 뒤 확인해야, 저장이 끝나기 전 상태로 곧바로 통과하지 않는다
    await screen.findByRole('button', { name: '수정' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(stepNodes()).toHaveLength(3);
    expect(screen.queryByText('미저장 변경사항')).toBeNull();
    expect(puts).toHaveLength(1);
    // 개수만이 아니라 저장 요청에 입력한 이름이 그대로 실렸는지까지 본다(폼 입력 → API 본문)
    expect(puts[0].steps.map((s) => s.name)).toEqual(['s1', 's2-renamed', 's3']);

    // 다시 수정 모드로 들어가도 닫힌 창이 되살아나지 않는다
    await startEdit(user);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('다른 파이프라인으로 옮기기 (WD-1746)', () => {
  const V2 = '2026-11-01T09:00:00.654321';
  const conflictBody = { status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' };
  const conflict = () => HttpResponse.json(conflictBody, { status: 409 });

  /** 파이프라인마다 이름·스텝·버전이 달라야 어느 것이 화면·요청에 실렸는지 가려진다 */
  const detailOf = (id: number) =>
    createPipelineDetail({
      id,
      name: `pipe-${id}`,
      updatedAt: id === 1 ? V1 : V2,
      steps: [createStep({ id: id * 10 + 1, name: `step-of-${id}`, description: `desc-${id}`, scriptContent: 'SELECT 1' })],
    });

  /** 상세 핸들러(이름이 다른 것)를 기본 조회보다 앞에 둔다 */
  const handlersFor = (...ids: number[]) =>
    ids.flatMap((id) => [
      http.get(`${API}/pipelines/${id}`, () => HttpResponse.json(detailOf(id))),
      ...pipelineEditorReadHandlers(id),
    ]);

  /** 모달이 바깥 링크 클릭을 막으므로 앱 안 이동은 navigate 를 직접 부른다 */
  let navigateRef: NavigateFunction | null = null;
  function Navigator() {
    const navigate = useNavigate();
    useEffect(() => {
      navigateRef = navigate;
    }, [navigate]);
    return null;
  }
  const goTo = (path: string) => act(async () => void (await navigateRef!(path)));

  const renderRoutes = (handlers: RequestHandler[], path = '/pipelines/1') =>
    renderEditorRoutes(PipelineEditorPage, { path, handlers, outside: <Navigator /> });

  const nameBox = () => screen.getByRole('textbox', { name: '파이프라인 이름' });
  const heading = () => screen.getByRole('heading', { level: 1 });
  const waitForHeading = (name: string) => waitFor(() => expect(heading()).toHaveTextContent(name));
  /** 2번을 먼저 열어 캐시에 두고 → 1번에서 충돌 → 「다시 불러오기」를 붙든 채 → 2번으로 이동한다 */
  async function conflictReloadThenLeave(response?: () => Response) {
    const puts: { url: string; body: UpdatePipelineRequest }[] = [];
    const view = renderRoutes(
      [
        http.put(`${API}/pipelines/:id`, async ({ request, params }) => {
          puts.push({ url: request.url, body: (await request.json()) as UpdatePipelineRequest });
          return params.id === '1' ? conflict() : HttpResponse.json({ updatedAt: V2 });
        }),
        ...handlersFor(1, 2),
      ],
      '/pipelines/2',
    );
    await waitForHeading('pipe-2');
    await goTo('/pipelines/1');
    await waitForHeading('pipe-1');
    await startEdit(view.user);
    await fill(view.user, nameBox(), 'mine-1');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await screen.findByRole('alertdialog');
    const held = holdNextGet(`${API}/pipelines/1`, response);
    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(held.requested()).toBe(true));
    await goTo('/pipelines/2');
    return { ...view, puts, held };
  }

  it('「다시 불러오기」를 붙든 채 옮기면 늦은 응답이 새 파이프라인을 덮지 않고, 저장은 새 파이프라인 것으로 나간다', async () => {
    const { user, puts, held } = await conflictReloadThenLeave();
    await releaseAndProcess(held.release, 'GET', '/pipelines/1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(heading()).toHaveTextContent('pipe-2');
    await startEdit(user);
    await fill(user, nameBox(), 'mine-2');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].url).toMatch(/\/pipelines\/2$/);
    expect(puts[1].body.expectedUpdatedAt).toBe(V2);
    expect(puts[1].body.steps.map((s) => s.name)).toEqual(['step-of-2']);
  });

  it('붙든 「다시 불러오기」가 옮긴 뒤 500 으로 끝나도 오류 토스트를 띄우지 않는다', async () => {
    const { held } = await conflictReloadThenLeave(() => errorResponse(500, '늦은 조회 실패'));
    await releaseAndProcess(held.release, 'GET', '/pipelines/1');
    await expectNoToast(0);
  });

  it('1번의 미저장 편집은 2번에 이어지지 않고 읽기 모드로 연다', async () => {
    const { user } = renderRoutes(handlersFor(1, 2));
    await waitForHeading('pipe-1');
    await startEdit(user);
    await fill(user, nameBox(), 'mine-1');
    await goTo('/pipelines/2');
    await waitForHeading('pipe-2');
    await screen.findByRole('button', { name: '수정' });
    expect(screen.queryByRole('button', { name: '저장' })).toBeNull();
    expect(await findStepNode('step-of-2')).toBeDefined();
    expect(stepNodes()).toHaveLength(1);
  });

  it('1번 저장을 붙든 채 옮긴 뒤 온 편집 충돌은 창이 아니라 서버 문구 토스트로 알린다', async () => {
    const gate = createGate();
    let requested = false;
    const { user } = renderRoutes([
      http.put(`${API}/pipelines/1`, async () => {
        requested = true;
        await gate.promise;
        return conflict();
      }),
      ...handlersFor(1, 2),
    ]);
    await waitForHeading('pipe-1');
    await startEdit(user);
    await fill(user, nameBox(), 'mine-1');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(requested).toBe(true));
    await goTo('/pipelines/2');
    await waitForHeading('pipe-2');
    await releaseAndProcess(gate.release, 'PUT', '/pipelines/1');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await findToast(conflictBody.message);
  });

  it('새 파이프라인 생성 응답을 붙든 채 옮기면 토스트만 띄우고 주소를 바꾸지 않는다', async () => {
    const gate = createGate();
    let requested = false;
    const { user } = renderRoutes(
      [
        http.post(`${API}/pipelines`, async () => {
          requested = true;
          await gate.promise;
          return HttpResponse.json(detailOf(3));
        }),
        ...handlersFor(2, 3),
      ],
      '/pipelines/new',
    );
    await fill(user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), 'brand-new');
    await clickAddStep(user);
    await fill(user, await waitFor(() => {
      expect(stepNameField()).not.toBeNull();
      return stepNameField() as HTMLElement;
    }), 'n1');
    await fill(user, screen.getByLabelText(/SQL/, { selector: '.cm-content' }), 'SELECT 1');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(requested).toBe(true));
    await goTo('/pipelines/2');
    await waitForHeading('pipe-2');
    await releaseAndProcess(gate.release, 'POST', '/pipelines');
    await findToast('파이프라인이 생성되었습니다.');
    expect(window.location.pathname).toBe('/pipelines/2');
  });

  it.each([
    ['다른 파이프라인', '/pipelines/2'],
    ['같은 파이프라인의 개요', '/pipelines/1'],
  ])('재실행 응답을 붙든 채 %s로 옮기면 토스트만 띄우고 실행 상세로 끌고 가지 않는다', async (_label, path) => {
    const gate = createGate();
    let requested = false;
    const { user } = renderRoutes(
      [
        // 실행이 파이프라인 수정보다 뒤라 확인 창 없이 바로 재실행한다
        http.get(`${API}/pipelines/1/executions/5`, () =>
          HttpResponse.json(createExecutionDetail({ id: 5, pipelineId: 1, createdAt: '2027-01-01T00:00:00Z' })),
        ),
        http.post(`${API}/pipelines/1/execute`, async () => {
          requested = true;
          await gate.promise;
          return HttpResponse.json(createExecution({ id: 99, pipelineId: 1 }));
        }),
        ...handlersFor(1, 2),
      ],
      '/pipelines/1/executions/5',
    );
    await user.click(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' }));
    await waitFor(() => expect(requested).toBe(true));
    await goTo(path);
    await waitForHeading(path.replace('/pipelines/', 'pipe-'));
    await releaseAndProcess(gate.release, 'POST', '/pipelines/1/execute');

    await findToast('현재 설정으로 파이프라인을 다시 실행했습니다.');
    expect(window.location.pathname).toBe(path);
  });

  it('같은 파이프라인의 실행 상세를 다녀와도 수정 중 입력이 남는다 — 유지 확인용', async () => {
    const { user } = renderRoutes([
      http.get(`${API}/pipelines/1/executions/5`, () =>
        HttpResponse.json(createExecutionDetail({ id: 5, pipelineId: 1 })),
      ),
      ...handlersFor(1),
    ]);
    await waitForHeading('pipe-1');
    await startEdit(user);
    await fill(user, await openStep('step-of-1'), 'kept');
    await goTo('/pipelines/1/executions/5');
    await goTo('/pipelines/1');
    await user.click(await screen.findByRole('tab', { name: '개요' }));
    expect(await openStep('step-of-1')).toHaveValue('kept');
  });
});
