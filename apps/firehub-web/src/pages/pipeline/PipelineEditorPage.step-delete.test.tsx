/**
 * 파이프라인 편집기 — 스텝 추가·삭제·참조 화면 시험(WD-1439)
 * 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-reducer.spec.ts (LOAD_FROM_API 의존 관계 복원, ADD_STEP 패널 열림, 스텝 참조 버튼의 조상 한정(#531), ADD_STEP_AFTER 의존 스텝, 자동 정렬)
 *  - pipeline-step-delete-dialog.spec.ts (WD-952 — 삭제 취소 뒤 다른 스텝 삭제·모두 지운 뒤 다시 추가)
 * 편집기 페이지를 실제 라우터·MSW 위에 올리고 스텝 카드(xyflow 노드)를 눌러 본다.
 * E2E 에 남긴 것: 삭제 확인 창이 열린 채 누른 키·배경 클릭이 캔버스(연결선 선택)에 닿지 않음과 닫을 때 포커스 복귀(@input),
 *   노드·연결선 DOM 개수와 새 스텝이 선행 스텝 오른쪽에 놓임(@layout).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { createStep } from '../../../e2e/factories/pipeline.factory';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  clickAddStep,
  findStepNode,
  nodeButton,
  panelTitle,
  pipelineEditorReadHandlers,
  renderPipeline,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 스텝 카드를 눌러 설정 패널을 연다 — 카드 안 이름 요소가 name 과 정확히 같은 카드를 고른다 */
const selectNode = (name: string) => selectStepNode(name, { exact: true });

/** 카드 안 「스텝 삭제」(X) 버튼을 눌러 삭제 확인 창을 연다 */
async function openDeleteDialog(name: string): Promise<HTMLElement> {
  fireEvent.click(nodeButton(await findStepNode(name, { exact: true }), '스텝 삭제'));
  return screen.findByRole('alertdialog');
}

/** 기존 파이프라인(기본 스텝 「데이터 추출」→「데이터 변환」)을 수정 모드로 연다 */
async function openExisting(steps?: ReturnType<typeof createStep>[], extra: RequestHandler[] = []) {
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/1',
    route: '/pipelines/:id',
    handlers: [...extra, ...pipelineEditorReadHandlers(1, { steps })],
  });
  await view.user.click(await screen.findByRole('button', { name: '수정' }));
  await waitFor(() => expect(stepNodes().length).toBeGreaterThan(0));
  return view;
}

/** 새 편집기를 연다 */
function renderNewEditor() {
  return renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/new',
    route: '/pipelines/new',
    handlers: [http.get(API + '/api-connections/selectable', () => HttpResponse.json([])), ...pipelineEditorReadHandlers()],
  });
}

// ───────── pipeline-reducer.spec ─────────

describe('편집기 스텝 상태 — 불러오기·추가 (pipeline-reducer.spec)', () => {
  it('A→B→C 의존 관계를 불러오면 스텝 세 개가 그려지고 패널에 각 스텝의 선행 스텝이 보인다 (LOAD_FROM_API)', async () => {
    await openExisting([
      createStep({ id: 1, name: '스텝A', stepOrder: 0, dependsOnStepNames: [] }),
      createStep({ id: 2, name: '스텝B', stepOrder: 1, dependsOnStepNames: ['스텝A'] }),
      createStep({ id: 3, name: '스텝C', stepOrder: 2, dependsOnStepNames: ['스텝B'] }),
    ]);
    expect(stepNodes()).toHaveLength(3);

    // 의존 관계가 상태에 복원됐다 — 패널 의존성 칸이 바로 앞 스텝을 가리킨다
    await selectNode('스텝C');
    await waitFor(() => expect(within(screen.getByRole('group', { name: '의존성' })).getByText('→ 스텝B')).toBeInTheDocument());
    await selectNode('스텝B');
    await waitFor(() => expect(within(screen.getByRole('group', { name: '의존성' })).getByText('→ 스텝A')).toBeInTheDocument());
    expect(screen.queryByText('→ 스텝C')).toBeNull();
  });

  it('신규 파이프라인에서 스텝을 추가하면 그 스텝이 선택돼 설정 패널(이름 칸)이 열린다 (ADD_STEP)', async () => {
    const { user } = renderNewEditor();
    expect(screen.queryByTestId('step-config-panel')).toBeNull();
    await clickAddStep(user);

    expect(await screen.findByRole('textbox', { name: '이름' })).toHaveValue('');
    expect(panelTitle()).toHaveTextContent(/^스텝 #1(:|$)/);
    expect(stepNodes()).toHaveLength(1);
  });

  it('스텝 참조 버튼은 조상 스텝만 보이고 아직 실행되지 않는 후행 스텝은 뺀다 (#531)', async () => {
    // A → D → B → C — 「스텝 삽입」으로 A-B 사이에 D 를 끼운 상황. 응답 steps 순서를 [A, D, B, C] 로 주어 스텝 번호가 A=1, D=2, B=3, C=4 가 된다
    await openExisting([
      createStep({ id: 1, name: 'A', stepOrder: 0, dependsOnStepNames: [] }),
      createStep({ id: 2, name: 'D', stepOrder: 1, dependsOnStepNames: ['A'] }),
      createStep({ id: 3, name: 'B', stepOrder: 2, dependsOnStepNames: ['D'] }),
      createStep({ id: 4, name: 'C', stepOrder: 3, dependsOnStepNames: ['B'] }),
    ]);
    await selectNode('D');
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #2/));

    // 조상 스텝(A={{#1}})만 노출된다
    expect(await screen.findByText('스텝 참조:')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\{\{#1\}\} A/ })).toBeInTheDocument();
    // 아직 실행되지 않은 후행 스텝(B={{#3}}, C={{#4}})은 참조 후보로 노출되면 안 된다
    expect(screen.queryByRole('button', { name: /\{\{#3\}\}/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /\{\{#4\}\}/ })).toBeNull();
  });
});

describe('편집기 스텝 상태 — 다음 스텝 추가·자동 정렬 (pipeline-reducer.spec, ADD_STEP_AFTER)', () => {
  it('노드의 「다음 스텝 추가」는 선행 스텝에 의존하는 새 스텝을 만들어 선택하고, 자동 정렬 뒤에도 이어진 채 남는다', async () => {
    const { user } = renderNewEditor();
    await clickAddStep(user);
    await waitFor(() => expect(stepNodes()).toHaveLength(1));
    // 첫 스텝은 의존성이 없다 — ADD_STEP 은 엣지를 만들지 않는다
    expect(screen.queryByText(/^→ /)).toBeNull();

    // 첫 노드 카드 안의 「다음 스텝 추가」로 범위를 좁혀 ADD_STEP_AFTER dispatch
    // 노드는 크기를 재기 전이라 접근성 트리에서 빠져 있어 role 조회 대신 aria-label 로 찾는다
    fireEvent.click(nodeButton(stepNodes()[0], '다음 스텝 추가'));

    // 새 스텝이 생기고 선택돼 설정 패널에 빈 이름 칸으로 열린다
    await waitFor(() => expect(stepNodes()).toHaveLength(2));
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #2(:|$)/));
    expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('');
    // 선행 스텝에 이어졌다 — 패널 의존성 칸이 스텝 #1 을 가리킨다
    const deps = screen.getByRole('group', { name: '의존성' });
    expect(within(deps).getByText('→ 스텝 #1')).toBeInTheDocument();

    // 이어진 두 스텝도 자동 정렬(AUTO_LAYOUT 의 의존 엣지 경로) 뒤 그대로 남는다
    await user.click(screen.getByRole('button', { name: '자동 정렬' }));
    expect(stepNodes()).toHaveLength(2);
    expect(within(screen.getByRole('group', { name: '의존성' })).getByText('→ 스텝 #1')).toBeInTheDocument();
  });
});

// ───────── pipeline-step-delete-dialog.spec ─────────

describe('스텝 삭제 확인 창 — 취소·재삭제 (pipeline-step-delete-dialog.spec, WD-952)', () => {
  it('취소한 뒤 다른 스텝을 삭제하면 처음 눌렀던 스텝이 아니라 새로 누른 스텝이 지워진다', async () => {
    const { user } = await openExisting();
    const first = await openDeleteDialog('데이터 변환');
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(stepNodes()).toHaveLength(2);

    const second = await openDeleteDialog('데이터 추출');
    await user.click(within(second).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(stepNodes()).toHaveLength(1));
    expect(within(stepNodes()[0]).getByText('데이터 변환', { exact: true })).toBeInTheDocument();
    expect(within(stepNodes()[0]).queryByText('데이터 추출', { exact: true })).toBeNull();
  });

  it('스텝을 모두 지운 뒤 다시 추가해도 확인 창이 남지 않는다', async () => {
    const { user } = await openExisting();
    for (const name of ['데이터 변환', '데이터 추출']) {
      const dialog = await openDeleteDialog(name);
      await user.click(within(dialog).getByRole('button', { name: '삭제' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    }
    expect(await screen.findByText('첫 번째 스텝을 추가하세요')).toBeInTheDocument();
    expect(stepNodes()).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: '스텝 추가' }));

    await waitFor(() => expect(stepNodes()).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
