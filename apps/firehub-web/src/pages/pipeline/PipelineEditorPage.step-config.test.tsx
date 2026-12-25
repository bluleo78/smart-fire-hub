/**
 * 파이프라인 편집기 — 스텝 설정 패널 화면 시험(WD-1439)
 * 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-editor-step-config.spec.ts (스텝 이름·설명, 닫기·삭제 확인, 출력 컬럼 휴지통 이름, 저장 버튼 상태,
 *    AI 분류 배치 크기(WD-906), 이름 없는 스텝 표기(WD-1059), 입력 데이터셋 후보·칩(WD-1074·1089·1139·1164·1231·1256))
 *  - pipeline-step-column-validation.spec.ts (WD-154·WD-215·WD-359 출력 컬럼·헤더·쿼리 파라미터 저장 검증)
 *  - pipeline-output-column-length.spec.ts (WD-95 출력 컬럼명 63자 상한, WD-210 Python stdout 안내)
 * 편집기 페이지를 실제 라우터·MSW 위에 올리고 스텝 카드(xyflow 노드)를 눌러 패널을 연다 — 패널 props 가 실제 편집기와 같다.
 * E2E 에 남긴 것(@input): 닫기·삭제 뒤 포커스 복귀, 배치 크기 저장 차단 때 포커스 이동, 입력 데이터셋 칩 Tab 도달.
 *   기하(@layout): Python 출력 컬럼 추가 버튼 높이·휴지통 클릭 영역 — happy-dom 은 computed style·크기를 재지 못한다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';

import { createColumn, createDataset, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createStep } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  captureCreate,
  captureRequests,
  chooseOption,
  clickAddStep,
  connectionsHandler,
  expectNoRequest,
  fill,
  findToast,
  nodeButton,
  pipelineEditorReadHandlers,
  renderPipeline,
  savedSteps,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 데이터셋 상세(컬럼은 col1 하나) 핸들러 */
const datasetDetailHandler = http.get(`${API}/datasets/:id`, ({ params }) =>
  HttpResponse.json(
    createDatasetDetail({
      id: Number(params.id),
      name: `데이터셋 ${params.id}`,
      tableName: `t_${params.id}`,
      columns: [createColumn({ id: 1, columnName: 'col1', dataType: 'TEXT', columnOrder: 0 })],
    }),
  ),
);

/** 새 파이프라인 편집기를 연다 */
function renderNewEditor(extra: RequestHandler[] = []) {
  return renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/new',
    route: '/pipelines/new',
    handlers: [...extra, connectionsHandler(), datasetDetailHandler, ...pipelineEditorReadHandlers()],
  });
}

/** 새 편집기에서 스텝 하나를 추가하고 그 카드를 눌러 설정 패널까지 연다 */
async function openNewStep(extra: RequestHandler[] = []) {
  const view = renderNewEditor(extra);
  await clickAddStep(view.user);
  await selectStepNode();
  await screen.findByTestId('step-config-panel');
  return view;
}

/** 스텝 유형 선택칸에서 유형을 고른다 */
async function chooseType(user: UserEvent, label: string) {
  await chooseOption(user, await screen.findByRole('combobox', { name: '스크립트 타입' }), label);
}

/** 이름·파이프라인 이름을 채우고 저장 버튼을 누른다 */
async function savePipeline(user: UserEvent, pipelineName = '시험 파이프라인') {
  await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), pipelineName);
  await user.click(screen.getByRole('button', { name: '저장' }));
}

/** 패널 안에 이름 없는 button 이 없다 — 스냅샷 줄이 「- button」 뿐인 것에 해당한다 */
function expectNoNamelessButton(root: HTMLElement) {
  const nameless = within(root)
    .getAllByRole('button', { hidden: true })
    .filter((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === '' && !b.getAttribute('aria-labelledby'));
  expect(nameless.map((b) => b.outerHTML)).toEqual([]);
}

describe('스텝 설정 패널 — 이름·설명·메타 편집', () => {
  it('파이프라인 이름 칸에 입력한 값이 그대로 남는다 (SET_META)', async () => {
    const { user } = renderNewEditor();
    const nameInput = await screen.findByRole('textbox', { name: '파이프라인 이름' });
    await fill(user, nameInput, '테스트 파이프라인');
    expect(nameInput).toHaveValue('테스트 파이프라인');
  });

  it('스텝을 만들면 패널의 이름·설명 칸을 편집할 수 있다 (UPDATE_STEP)', async () => {
    const { user } = await openNewStep();
    const name = screen.getByRole('textbox', { name: '이름' });
    await fill(user, name, '데이터 로드');
    expect(name).toHaveValue('데이터 로드');
    const desc = document.querySelector<HTMLTextAreaElement>('#step-description') as HTMLTextAreaElement;
    await fill(user, desc, 'CSV 파일에서 데이터를 읽어옵니다');
    expect(desc).toHaveValue('CSV 파일에서 데이터를 읽어옵니다');
  });

  it('스텝을 둘 만들어도 패널이 남고 자동 정렬 버튼이 그대로 있다', async () => {
    const { user } = await openNewStep();
    await clickAddStep(user);
    await waitFor(() => expect(stepNodes()).toHaveLength(2));
    expect(screen.getByTestId('step-config-panel')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '자동 정렬' }));
    expect(screen.getByRole('button', { name: '자동 정렬' })).toBeInTheDocument();
  });

  it('신규 파이프라인 편집기에는 탭 메뉴가 없고 빈 상태 안내가 보인다', async () => {
    renderNewEditor();
    expect(await screen.findByText('첫 번째 스텝을 추가하세요')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '트리거' })).toBeNull();
    expect(screen.queryByRole('tab', { name: '실행 이력' })).toBeNull();
  });

  it('스크립트 타입 드롭다운 레이블이 일관된 포맷으로 표시된다 (PYTHON 은 Python)', async () => {
    const { user } = await openNewStep();
    await user.click(await screen.findByRole('combobox', { name: '스크립트 타입' }));
    expect(await screen.findByRole('option', { name: 'SQL' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Python' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'PYTHON' })).toBeNull();
    expect(screen.getByRole('option', { name: 'API 호출' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'AI 분류' })).toBeInTheDocument();
  });
});

describe('스텝 설정 패널 — 닫기·삭제 확인', () => {
  it('닫기 버튼은 「스텝 설정 패널 닫기」 이름을 갖고 패널 안에 이름 없는 버튼이 없으며 누르면 패널이 닫힌다 (WD-917)', async () => {
    const { user } = await openNewStep();
    const panel = screen.getByTestId('step-config-panel');
    expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #1(:|$)/);
    expectNoNamelessButton(panel);

    await user.click(screen.getByRole('button', { name: '스텝 설정 패널 닫기' }));
    await waitFor(() => expect(screen.queryByTestId('step-config-panel-title')).toBeNull());
  });

  it('삭제 버튼은 확인 창을 먼저 열고 취소하면 스텝이 그대로다', async () => {
    const { user } = await openNewStep();
    await user.click(within(screen.getByTestId('step-config-panel')).getByRole('button', { name: '스텝 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/정말 이 스텝을 삭제하시겠습니까\?/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(stepNodes()).toHaveLength(1);
    expect(screen.getByRole('button', { name: '스텝 설정 패널 닫기' })).toBeInTheDocument();
  });

  it('삭제 확인에서 「삭제」를 누르면 스텝이 제거되고 빈 상태 안내가 보인다', async () => {
    const { user } = await openNewStep();
    await user.click(within(screen.getByTestId('step-config-panel')).getByRole('button', { name: '스텝 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    expect(await screen.findByText('첫 번째 스텝을 추가하세요')).toBeInTheDocument();
    expect(document.querySelector('#step-name')).toBeNull();
    expect(stepNodes()).toHaveLength(0);
  });
});

describe('스텝 설정 패널 — 저장 검증 문구', () => {
  it('이름이 비어 있으면 저장 버튼이 꺼지고 안내가 보인다 (WD-1090)', async () => {
    await openNewStep();
    expect(document.querySelector('#pipeline-name-hint')).toHaveTextContent('파이프라인 이름을 입력하세요');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('스텝 이름을 100자 넘게 입력하고 저장하면 한국어 안내가 뜨고 영어 원문은 없다 (WD-360)', async () => {
    const create = captureCreate();
    const { user } = await openNewStep([create.handler]);
    await fill(user, screen.getByRole('textbox', { name: '이름' }), '가'.repeat(101));
    await fill(user, document.querySelector('#step-description') as HTMLElement, '설명');
    await savePipeline(user, '긴 스텝 이름 파이프라인');

    expect((await screen.findAllByText('스텝 이름은 100자 이하여야 합니다')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Too big|expected string/)).toBeNull();
    await expectNoRequest(create.calls);
  });

  it('스텝 없이 저장하면 「최소 1개의 스텝」 안내가 보이고 요청이 나가지 않는다', async () => {
    const create = captureCreate();
    const { user } = renderNewEditor([create.handler]);
    await savePipeline(user, '이름만 있는 파이프라인');

    expect(await findToast('최소 1개의 스텝을 정의하세요.')).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });
});

/** AI 분류 유형으로 바꾼 새 스텝 패널까지 연다 */
async function openNewAiClassify(extra: RequestHandler[] = []) {
  const view = await openNewStep(extra);
  await chooseType(view.user, 'AI 분류');
  await screen.findByRole('textbox', { name: '프롬프트' });
  return view;
}

/** 저장 가능한 AI 분류 스텝(프롬프트·출력 컬럼)을 만들고 고급 설정까지 연다 */
async function openConfiguredAiClassify(extra: RequestHandler[] = []) {
  const view = await openNewAiClassify(extra);
  const { user } = view;
  await fill(user, screen.getByRole('textbox', { name: '이름' }), 'AI 스텝');
  await fill(user, screen.getByRole('textbox', { name: '프롬프트' }), '감성을 분류하세요');
  await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
  await fill(user, screen.getByLabelText('출력 컬럼명 1'), 'sentiment');
  await user.click(screen.getByRole('button', { name: /^고급 설정$/ }));
  await screen.findByLabelText('배치 크기 (1~100)');
  return view;
}

describe('스텝 설정 패널 — 출력 컬럼·매핑 줄 삭제 버튼 이름 (WD-1043)', () => {
  it('AI 분류 출력 컬럼 휴지통이 줄마다 다른 이름을 갖고 이름 없는 버튼이 없다', async () => {
    const { user } = await openNewAiClassify();
    const addColumn = screen.getByRole('button', { name: '컬럼 추가' });
    await user.click(addColumn);
    await user.click(addColumn);
    expect(await screen.findByLabelText('출력 컬럼명 2')).toBeInTheDocument();
    expectNoNamelessButton(screen.getByTestId('step-config-panel'));

    // 이름이 없을 때는 줄 번호만, 이름을 입력하면 이름이 따라붙는다
    expect(screen.getByRole('button', { name: '컬럼 1 삭제' })).toBeInTheDocument();
    await fill(user, screen.getByLabelText('출력 컬럼명 1'), 'label');
    expect(await screen.findByRole('button', { name: '컬럼 1 "label" 삭제' })).toBeInTheDocument();

    // 이름으로 눌러 그 줄이 지워진다 — 둘째 줄이 사라지고 첫째 줄은 남는다
    await user.click(screen.getByRole('button', { name: '컬럼 2 삭제' }));
    await waitFor(() => expect(screen.queryByLabelText('출력 컬럼명 2')).toBeNull());
    expect(screen.getByLabelText('출력 컬럼명 1')).toHaveValue('label');
  });

  it('API 호출 스텝의 헤더 줄·쿼리 파라미터 줄·컬럼 매핑 휴지통이 이름을 갖고 이름 없는 버튼이 없다', async () => {
    const { user } = await openNewStep();
    await chooseType(user, 'API 호출');
    await screen.findByText('기본 설정');

    // 헤더·쿼리 파라미터 섹션은 접혀 있어 먼저 연다 — 두 섹션이 같은 편집기를 써도 휴지통 이름이 겹치지 않아야 한다
    await user.click(screen.getByRole('button', { name: /^헤더$/ }));
    await user.click(screen.getAllByRole('button', { name: '추가' })[0]);
    await user.click(screen.getByRole('button', { name: /^쿼리 파라미터$/ }));
    const adds = screen.getAllByRole('button', { name: '추가' });
    await user.click(adds[adds.length - 1]);
    await user.click(screen.getByRole('button', { name: '매핑 추가' }));

    expect(screen.getAllByRole('button', { name: '헤더 1번째 줄 삭제' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '쿼리 파라미터 1번째 줄 삭제' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '매핑 1 삭제' })).toBeInTheDocument();
    expectNoNamelessButton(screen.getByTestId('step-config-panel'));
  });
});

describe('스텝 설정 패널 — AI 분류 배치 크기 (WD-906)', () => {
  /** 저장 본문에서 첫 스텝의 batchSize */
  const batchSizeOf = (call: { body: unknown }) => savedSteps(call)[0].aiConfig?.batchSize;

  it('덜 된 숫자는 1 로 바뀌지 않고 오류가 보이며, 비우고 50 을 치면 50 이 저장된다', async () => {
    const create = captureCreate();
    const { user } = await openConfiguredAiClassify([create.handler]);
    const batch = screen.getByLabelText('배치 크기 (1~100)');

    await fill(user, batch, '1e');
    expect(batch).toHaveValue('1e');
    expect(batch).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('정수를 입력하세요')).toBeInTheDocument();

    await user.clear(batch);
    await user.type(batch, '50');
    expect(batch).toHaveValue('50');
    expect(screen.queryByText('정수를 입력하세요')).toBeNull();

    await savePipeline(user, '배치 크기 테스트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(batchSizeOf(create.calls[0])).toBe(50);
  });

  it('오류가 보이는 동안 저장이 막히고 이유가 토스트로 보이며, 고치면 저장된다', async () => {
    const create = captureCreate();
    const { user } = await openConfiguredAiClassify([create.handler]);
    const batch = screen.getByLabelText('배치 크기 (1~100)');
    await fill(user, batch, '1e');
    expect(screen.getByText('정수를 입력하세요')).toBeInTheDocument();
    await savePipeline(user, '배치 저장 차단');

    expect(await findToast('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeInTheDocument();
    await expectNoRequest(create.calls);

    await fill(user, screen.getByLabelText('배치 크기 (1~100)'), '30');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(batchSizeOf(create.calls[0])).toBe(30);
  });

  it('오류 칸이 든 고급 설정을 접어도 저장이 막히고, 차단이 절을 다시 펴 원문을 보인다', async () => {
    const create = captureCreate();
    const { user } = await openConfiguredAiClassify([create.handler]);
    await fill(user, screen.getByLabelText('배치 크기 (1~100)'), '1e');
    // 접으면 칸이 언마운트된다
    await user.click(screen.getByRole('button', { name: /^고급 설정$/ }));
    await waitFor(() => expect(screen.queryByLabelText('배치 크기 (1~100)')).toBeNull());

    await savePipeline(user, '배치 접기 차단');
    expect(await findToast('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeInTheDocument();
    await expectNoRequest(create.calls);
    expect(await screen.findByLabelText('배치 크기 (1~100)')).toHaveValue('1e');

    await fill(user, screen.getByLabelText('배치 크기 (1~100)'), '30');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(batchSizeOf(create.calls[0])).toBe(30);
  });

  it('칸에 들어갔다 나가기만 하면 저장 본문에 batchSize 가 새로 실리지 않는다', async () => {
    const create = captureCreate();
    const { user } = await openConfiguredAiClassify([create.handler]);
    const batch = screen.getByLabelText('배치 크기 (1~100)');
    await user.click(batch);
    await user.tab();

    await savePipeline(user, '탭 통과');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(batchSizeOf(create.calls[0])).toBeUndefined();
  });

  it('A 스텝에서 덜 친 배치 크기와 오류가 B 스텝으로 넘어가지 않는다', async () => {
    const { user } = await openNewStep();
    // 스텝 A, B 를 모두 AI 분류로 만든다 — 새 스텝은 이름을 비운 채 만들어지므로 이름을 줘 카드로 구분한다
    await chooseType(user, 'AI 분류');
    await fill(user, screen.getByRole('textbox', { name: '이름' }), 'AI 스텝 A');
    await clickAddStep(user);
    await selectStepNode('스텝 #2');
    await chooseType(user, 'AI 분류');
    await fill(user, screen.getByRole('textbox', { name: '이름' }), 'AI 스텝 B');

    // A 선택 → 고급 설정 열고 1e
    await selectStepNode('AI 스텝 A');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('AI 스텝 A'));
    await user.click(await screen.findByRole('button', { name: /^고급 설정$/ }));
    await fill(user, await screen.findByLabelText('배치 크기 (1~100)'), '1e');
    expect(screen.getByText('정수를 입력하세요')).toBeInTheDocument();

    // B 선택 → 오류가 없고, 칸을 열면 B 의 값(20)이 보인다
    await selectStepNode('AI 스텝 B');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('AI 스텝 B'));
    expect(screen.queryByText('정수를 입력하세요')).toBeNull();
    if (!screen.queryByLabelText('배치 크기 (1~100)')) {
      await user.click(await screen.findByRole('button', { name: /^고급 설정$/ }));
    }
    const batchB = await screen.findByLabelText('배치 크기 (1~100)');
    expect(batchB).toHaveValue('20');
    expect(batchB).not.toHaveAttribute('aria-invalid', 'true');
  });
});

/**
 * 스텝 3개 체인(#1 이름 비움 → #2 이름 공백뿐 → #3)을 만든다 — 노드의 「다음 스텝 추가」로 이어 만들어 각 스텝이 앞 스텝에 의존한다 (WD-1059).
 * 끝나면 #3 패널이 열려 있다.
 */
async function buildUnnamedChain() {
  // 「다음 스텝 추가」 버튼은 나가는 연결이 없는 끝 노드에만 있다 — 체인을 이을 때마다 그 버튼 하나가 끝 노드의 것이다
  const tailAddButton = () => nodeButton(stepNodes().at(-1) as HTMLElement, '다음 스텝 추가');
  const view = await openNewStep();
  fireEvent.click(tailAddButton());
  await waitFor(() => expect(stepNodes()).toHaveLength(2));
  await fill(view.user, screen.getByRole('textbox', { name: '이름' }), '   ');
  await waitFor(() => expect(tailAddButton()).toBeTruthy());
  fireEvent.click(tailAddButton());
  await waitFor(() => expect(stepNodes()).toHaveLength(3));
  await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #3$/));
  return view;
}

/** 입력 데이터셋 안내 문단 */
const INPUT_HINT = '이전 스텝의 출력 데이터셋이 실행 시 자동으로 입력됩니다';

describe('스텝 설정 패널 — 이름 없는 스텝 표기 (WD-1059)', () => {
  it('이름 없는 스텝을 설정 패널도 캔버스처럼 「스텝 #n」으로 부른다 — 의존성·참조 버튼·입력 안내', async () => {
    await buildUnnamedChain();
    const panel = screen.getByTestId('step-config-panel');

    // #3 의존성 — 이름이 비거나 공백뿐인 #2 를 「스텝 #2」로 부르고 연결 끊기 버튼 이름도 같다
    const deps = within(panel).getByRole('group', { name: '의존성' });
    expect(within(deps).getByText('→ 스텝 #2')).toBeInTheDocument();
    expect(within(deps).getByRole('button', { name: '스텝 #2 연결 끊기' })).toBeInTheDocument();

    // SQL 스텝 참조 버튼 — 선행 스텝 #1·#2
    expect(within(panel).getByRole('button', { name: '{{#1}} 스텝 #1' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: '{{#2}} 스텝 #2' })).toBeInTheDocument();

    // 입력 안내 문단이 의존 스텝을 빈칸이 아니라 「스텝 #2」로 적는다
    expect(within(panel).getByText(INPUT_HINT, { exact: false })).toHaveTextContent('스텝 #2');

    // #2 패널 — 이름이 빈 #1 에 의존
    await selectStepNode('스텝 #2');
    await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #2$/));
    const deps2 = within(panel).getByRole('group', { name: '의존성' });
    expect(within(deps2).getByText('→ 스텝 #1')).toBeInTheDocument();
    expect(within(deps2).getByRole('button', { name: '스텝 #1 연결 끊기' })).toBeInTheDocument();
    expect(within(panel).getByText(INPUT_HINT, { exact: false })).toHaveTextContent('스텝 #1');

    // 패널 안 어디에도 「(이름 없음)」이 없다
    expect(within(panel).queryByText('(이름 없음)')).toBeNull();
  });

  it('설정 패널 머리는 이름이 없으면 「스텝 #n」, 있으면 「스텝 #n: 이름」이다', async () => {
    const { user } = await buildUnnamedChain();
    const title = screen.getByTestId('step-config-panel-title');
    expect(title).toHaveTextContent(/^스텝 #3$/);
    await fill(user, screen.getByRole('textbox', { name: '이름' }), '적재');
    await waitFor(() => expect(title).toHaveTextContent(/^스텝 #3: 적재$/));
  });

  it('의존 스텝에 이름이 있으면 의존성·연결 끊기 버튼이 그 이름을 쓴다', async () => {
    const { user } = await buildUnnamedChain();
    // #2 에 이름을 주고 #3 패널로 돌아온다
    await selectStepNode('스텝 #2');
    await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #2$/));
    await fill(user, screen.getByRole('textbox', { name: '이름' }), '원본');
    await selectStepNode('스텝 #3');
    await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #3$/));
    const deps = within(screen.getByTestId('step-config-panel')).getByRole('group', { name: '의존성' });
    expect(within(deps).getByText('→ 원본')).toBeInTheDocument();
    expect(within(deps).getByRole('button', { name: '원본 연결 끊기' })).toBeInTheDocument();
  });
});

type StepFixture = ReturnType<typeof createStep>;

/**
 * 입력 데이터셋 후보 시험 공통 설정(WD-1074·1089) — 기본은 스텝1(추출 → 중간 20) → 스텝2(변환 → 최종 30) 사슬과
 * 데이터셋 10 원본·20 중간·30 최종을 목 처리하고 수정 모드로 들어간다.
 * @param opts.step2InputIds 스텝2 가 이미 입력으로 골라 둔 데이터셋 id
 * @param opts.steps 다른 사슬(삽입 스텝 등)을 쓸 때 기본 스텝을 바꾼다
 * @param opts.extraDatasets 더할 데이터셋
 * @param opts.viewOnly true 면 수정 버튼을 누르지 않고 조회(읽기 전용) 모드로 둔다
 */
async function openInputCandidateChain(
  opts: { step2InputIds?: number[]; steps?: StepFixture[]; extraDatasets?: ReturnType<typeof createDataset>[]; viewOnly?: boolean } = {},
) {
  const { step2InputIds = [], steps, extraDatasets = [], viewOnly = false } = opts;
  const put = captureRequests('put', '/pipelines/1', () => ({}));
  const chain = steps ?? [
    createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
    createStep({
      id: 2,
      name: '변환',
      stepOrder: 1,
      outputDatasetId: 30,
      outputDatasetName: '최종',
      dependsOnStepNames: ['추출'],
      inputDatasetIds: step2InputIds,
    }),
  ];
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/1',
    route: '/pipelines/:id',
    handlers: [
      put.handler,
      datasetDetailHandler,
      ...pipelineEditorReadHandlers(1, {
        steps: chain,
        datasets: [
          createDataset({ id: 10, name: '원본', tableName: 't_src' }),
          createDataset({ id: 20, name: '중간', tableName: 't_mid' }),
          createDataset({ id: 30, name: '최종', tableName: 't_out' }),
          ...extraDatasets,
        ],
      }),
    ],
  });
  if (!viewOnly) await view.user.click(await screen.findByRole('button', { name: '수정' }));
  return { ...view, put };
}

/** 이름이 맞는 스텝 카드를 눌러 패널을 연다 */
async function openPanelOf(name: string) {
  await selectStepNode(name);
  await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(name));
  return screen.getByTestId('step-config-panel');
}

/** 입력 데이터셋 콤보박스 — 패널 안 */
function inputCombobox(): HTMLElement {
  return within(screen.getByTestId('step-config-panel')).getByRole('combobox', { name: '입력 데이터셋' });
}

/** 입력 후보 목록을 열고 옵션 요소들을 위에서 아래 순서로 돌려준다 */
async function openCandidates(user: UserEvent): Promise<HTMLElement[]> {
  await user.click(inputCombobox());
  return screen.findAllByRole('option');
}

/** 옵션 글자 목록 */
const optionTexts = (options: HTMLElement[]) => options.map((o) => o.textContent ?? '');

describe('스텝 설정 패널 — 입력 데이터셋 후보 순서·라벨 (WD-1074·WD-1089)', () => {
  it('이전 스텝 출력은 후보 맨 앞에 「[스텝1] …」로 오고 자기 출력은 후보에서 빠진다', async () => {
    const { user } = await openInputCandidateChain();
    await openPanelOf('변환');
    const options = await openCandidates(user);
    // WD-1256: 팝업·검색 칸 이름은 칸 라벨을 따른다(감시 대상 칸의 「감시 대상 데이터셋 검색」과 구분)
    expect(screen.getByRole('dialog', { name: '입력 데이터셋 검색' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '입력 데이터셋 검색' })).toBeInTheDocument();
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('[스텝1] 중간');
    expect(options[1]).toHaveTextContent('원본');
    expect(screen.queryByRole('option', { name: /최종/ })).toBeNull();
  });

  it('입력 데이터셋 팝업과 감시 대상 데이터셋 팝업의 이름이 서로 다르다 (WD-1256)', async () => {
    const { user } = await openInputCandidateChain();
    await openPanelOf('변환');
    await user.click(inputCombobox());
    const stepDialog = await screen.findByRole('dialog', { name: '입력 데이터셋 검색' });
    const stepName = stepDialog.getAttribute('aria-label');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '입력 데이터셋 검색' })).toBeNull());

    await user.click(screen.getByRole('tab', { name: '트리거' }));
    await user.click(await screen.findByRole('button', { name: /새 트리거/ }));
    await user.click(await screen.findByRole('button', { name: /데이터셋 변경/ }));
    await user.click(await screen.findByRole('combobox', { name: '감시 대상 데이터셋' }));
    const watchDialog = await screen.findByRole('dialog', { name: '감시 대상 데이터셋 검색' });
    const watchName = watchDialog.getAttribute('aria-label');

    expect(stepName).toBe('입력 데이터셋 검색');
    expect(watchName).toBe('감시 대상 데이터셋 검색');
    expect(stepName).not.toBe(watchName);
  });

  it('스텝1 패널의 입력 후보 끝에 뒤 스텝 출력이 「[스텝2·뒤] 최종」으로 온다', async () => {
    const { user } = await openInputCandidateChain();
    await openPanelOf('추출');
    const options = await openCandidates(user);
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('원본');
    expect(options[1]).toHaveTextContent('[스텝2·뒤] 최종');
    expect(screen.queryByRole('option', { name: /중간/ })).toBeNull();
  });

  it('자기 출력을 이미 입력으로 골라 둔 스텝은 「[이 스텝 출력] …」 칩·후보가 보인다', async () => {
    const { user } = await openInputCandidateChain({ step2InputIds: [20, 30] });
    const panel = await openPanelOf('변환');
    expect(within(panel).getByText('[이 스텝 출력] 최종')).toBeInTheDocument();
    const options = await openCandidates(user);
    expect(options[options.length - 1]).toHaveTextContent('[이 스텝 출력] 최종');
  });

  it('목록 끝에 붙은 삽입 스텝이 실제 선행이면 조상 라벨로 맨 앞에 온다 (WD-1139)', async () => {
    // 「스텝 삽입」은 새 스텝을 목록 끝에 붙인다 — 추출 → 삽입 → 변환 순으로 실행되지만 목록은 [추출, 변환, 삽입] 이다.
    const { user } = await openInputCandidateChain({
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
        createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: ['삽입'] }),
        createStep({ id: 3, name: '삽입', stepOrder: 2, outputDatasetId: 40, outputDatasetName: '보조', dependsOnStepNames: ['추출'] }),
      ],
      extraDatasets: [createDataset({ id: 40, name: '보조', tableName: 't_aux' })],
    });
    await openPanelOf('변환');
    const options = await openCandidates(user);
    expect(optionTexts(options)).toEqual([expect.stringContaining('[스텝1] 중간'), expect.stringContaining('[스텝3] 보조'), expect.stringContaining('원본')]);
    expect(screen.queryByRole('option', { name: /·뒤/ })).toBeNull();

    // 삽입 스텝 패널에서는 변환이 실제 후행이므로 「[스텝2·뒤] 최종」 이 끝에 온다(목록상 앞이어도).
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await openPanelOf('삽입');
    const options2 = await openCandidates(user);
    expect(options2[options2.length - 1]).toHaveTextContent('[스텝2·뒤] 최종');
    expect(options2[0]).toHaveTextContent('[스텝1] 중간');
  });

  it('병렬 스텝은 입력 후보에 [스텝1] 이 아니라 [스텝1·병렬] 라벨로 일반 후보 뒤에 온다 (WD-1139·WD-1164)', async () => {
    const { user } = await openInputCandidateChain({
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
        createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: [] }),
      ],
    });
    await openPanelOf('변환');
    const options = await openCandidates(user);
    // 자기 출력(최종 30)은 후보에서 빠지고, 일반 후보(원본) 뒤에 병렬 스텝 출력이 라벨과 함께 온다.
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('원본');
    expect(options[1]).toHaveTextContent('[스텝1·병렬] 중간');
    expect(options.filter((o) => /\[스텝1\]/.test(o.textContent ?? ''))).toHaveLength(0);
  });

  it('순환 의존 스텝은 스텝 참조 버튼({{#N}})에도 나오지 않는다 (WD-1164)', async () => {
    await openInputCandidateChain({
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간', dependsOnStepNames: ['변환'] }),
        createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: ['추출'] }),
      ],
    });
    const panel = await openPanelOf('변환');
    expect(within(panel).getByRole('group', { name: '의존성' })).toBeInTheDocument();
    expect(within(panel).queryAllByRole('button', { name: /^\{\{#\d+\}\}/ })).toHaveLength(0);
  });

  it('입력 후보 순서는 [스텝N] → 일반 → [스텝N·병렬] → [스텝N·뒤] 이다 (WD-1164)', async () => {
    const { user } = await openInputCandidateChain({
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
        createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: ['추출'] }),
        createStep({ id: 3, name: '병렬', stepOrder: 2, outputDatasetId: 40, outputDatasetName: '병렬출력' }),
        createStep({ id: 4, name: '후행', stepOrder: 3, outputDatasetId: 50, outputDatasetName: '후행출력', dependsOnStepNames: ['변환'] }),
      ],
      extraDatasets: [createDataset({ id: 40, name: '병렬출력', tableName: 't_par' }), createDataset({ id: 50, name: '후행출력', tableName: 't_post' })],
    });
    await openPanelOf('변환');
    const options = await openCandidates(user);
    expect(options).toHaveLength(4);
    expect(options[0]).toHaveTextContent('[스텝1] 중간');
    expect(options[1]).toHaveTextContent('원본');
    expect(options[2]).toHaveTextContent('[스텝3·병렬] 병렬출력');
    expect(options[3]).toHaveTextContent('[스텝4·뒤] 후행출력');
  });

  it('순환 의존 스텝의 출력은 [스텝N] 이 아니라 [스텝N·뒤] 로 끝에 온다 (WD-1164)', async () => {
    const { user } = await openInputCandidateChain({
      steps: [
        createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간', dependsOnStepNames: ['변환'] }),
        createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: ['추출'] }),
      ],
    });
    await openPanelOf('변환');
    const options = await openCandidates(user);
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('원본');
    expect(options[1]).toHaveTextContent('[스텝1·뒤] 중간');
    expect(options.filter((o) => /\[스텝1\]/.test(o.textContent ?? ''))).toHaveLength(0);
  });
});

/** 같은 데이터셋이자 자기 출력인 추출·변환 사슬 — 변환이 30 을 입력으로 골라 뒀는지는 inputIds 로 정한다 */
function sameOutputSteps(inputIds: number[]) {
  return [
    createStep({ id: 1, name: '추출', outputDatasetId: 30, outputDatasetName: '최종' }),
    createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, outputDatasetName: '최종', dependsOnStepNames: ['추출'], inputDatasetIds: inputIds }),
  ];
}

describe('스텝 설정 패널 — 자기 출력 칩·해제 (WD-1139·WD-1164·WD-1231)', () => {
  it('같은 데이터셋이자 자기 출력은 [스텝1] 없이 [이 스텝 출력] 칩·후보로 한 번만 온다 (WD-1139)', async () => {
    const { user } = await openInputCandidateChain({ steps: sameOutputSteps([30]) });
    const panel = await openPanelOf('변환');
    expect(within(panel).getAllByText('[이 스텝 출력] 최종')).toHaveLength(1);
    expect(within(panel).queryByText('[스텝1]', { exact: false })).toBeNull();

    const options = await openCandidates(user);
    expect(options).toHaveLength(3);
    expect(options.filter((o) => (o.textContent ?? '').includes('[스텝1]'))).toHaveLength(0);
    expect(options.filter((o) => (o.textContent ?? '').includes('[이 스텝 출력]'))).toHaveLength(1);
  });

  it('미선택 자기 출력은 조상 출력이어도 후보에서 빠진다 (WD-1139)', async () => {
    const { user } = await openInputCandidateChain({ steps: sameOutputSteps([]) });
    await openPanelOf('변환');
    const options = await openCandidates(user);
    // 자기 출력(30)이 미선택이라 완전히 빠지고, 남은 건 무라벨 일반 후보 2개뿐이다.
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('원본');
    expect(options[1]).toHaveTextContent('중간');
    expect(options.filter((o) => /\[스텝1\]|\[이 스텝 출력\]/.test(o.textContent ?? ''))).toHaveLength(0);
  });

  it('칩 해제 후 저장 payload 의 inputDatasetIds 에서 그 데이터셋이 빠진다 (WD-1139)', async () => {
    const { user, put } = await openInputCandidateChain({ steps: sameOutputSteps([30]) });
    const panel = await openPanelOf('변환');
    expect(within(panel).getAllByText('[이 스텝 출력] 최종')).toHaveLength(1);

    // 콤보박스를 열어 자기 출력 옵션을 클릭하면 해제된다(멀티 모드 토글) — 옵션은 곧바로 후보에서 사라진다.
    await user.click(inputCombobox());
    await user.click(await screen.findByRole('option', { name: /\[이 스텝 출력\] 최종/ }));
    await waitFor(() => expect(screen.queryByRole('option', { name: /\[이 스텝 출력\] 최종/ })).toBeNull());
    // Escape 는 후보 목록만 닫아야 한다 — 에디터 단축키로 새어 스텝 선택이 풀리면 패널이 사라진다.
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('step-config-panel')).toBeInTheDocument();
    expect(within(screen.getByTestId('step-config-panel')).queryByText('[이 스텝 출력] 최종')).toBeNull();

    // 해제로 값이 바뀌어 저장 버튼이 켜진다 — 눌러 PUT 본문을 본다.
    const save = screen.getByRole('button', { name: '저장' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0]).find((s) => s.name === '변환')?.inputDatasetIds).toEqual([]);
  });

  it('입력 데이터셋 칩은 요약 글만 콤보박스에 두고 선택 해제 버튼을 누르면 저장 payload 에서 빠진다 (WD-1231)', async () => {
    const { user, put } = await openInputCandidateChain({ step2InputIds: [10, 20] });
    const panel = await openPanelOf('변환');

    // 콤보박스 글은 칩 이름이 뭉치지 않은 요약이고, 칩은 별도 목록에 든다.
    const combobox = within(panel).getByRole('combobox', { name: '입력 데이터셋' });
    expect(combobox).toHaveTextContent('데이터셋 2개 선택됨');
    const list = within(panel).getByRole('list', { name: /^선택한 데이터셋/ });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);

    await user.click(within(panel).getByRole('button', { name: '[스텝1] 중간 선택 해제' }));

    // 하나가 빠지고 요약·목록이 갱신된다.
    await waitFor(() => expect(combobox).toHaveTextContent('데이터셋 1개 선택됨'));
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(panel).queryByRole('button', { name: '[스텝1] 중간 선택 해제' })).toBeNull();

    // 저장 payload 에 남은 id(10) 하나만 실린다.
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0]).find((s) => s.name === '변환')?.inputDatasetIds).toEqual([10]);
  });

  it('읽기 전용 스텝 설정에서는 입력 데이터셋 칩에 선택 해제 버튼이 없다 (WD-1231)', async () => {
    // 수정 버튼을 누르지 않은 조회 모드 — StepConfigPanel 이 readOnly 로 열린다.
    await openInputCandidateChain({ step2InputIds: [10, 20], viewOnly: true });
    const panel = await openPanelOf('변환');
    expect(within(within(panel).getByRole('list', { name: /^선택한 데이터셋/ })).getAllByRole('listitem')).toHaveLength(2);
    expect(within(panel).queryAllByRole('button', { name: /선택 해제$/ })).toHaveLength(0);
  });

  // 자기 출력 데이터셋이 목록에 없으면(삭제·미로드·열람 권한 없음) 칩이 사라져 자기 참조를 UI 에서 지울 수 없었다(WD-1164).
  // 목록에 없는 데이터셋은 「열람 권한 없음」과 같은 상황이므로 id·이름을 드러내지 않고 같은 문구로 보여 준다.
  const hiddenSelfSteps = () => [
    createStep({ id: 1, name: '추출', outputDatasetId: 20, outputDatasetName: '중간' }),
    createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 99, outputDatasetName: '삭제됨', dependsOnStepNames: ['추출'], inputDatasetIds: [99] }),
  ];

  it('권한 없는 자기 출력은 id 없이 [이 스텝 출력] 열람 권한 없음 칩 하나로 보이고 X 로 해제된다 (WD-1164)', async () => {
    const { user, put } = await openInputCandidateChain({ steps: hiddenSelfSteps() });
    const panel = await openPanelOf('변환');
    expect(within(panel).getAllByText('[이 스텝 출력] 열람 권한 없음')).toHaveLength(1);
    // id·「목록에 없음」 같은 내부 정보는 어디에도 없고, 기존 잠금 칩과 겹쳐 두 번 나오지도 않는다.
    expect(within(panel).queryByText('#99', { exact: false })).toBeNull();
    expect(within(panel).queryByText('목록에 없음')).toBeNull();
    expect(within(panel).queryByText('데이터셋 #', { exact: false })).toBeNull();
    expect(within(panel).queryByTestId('dataset-restricted')).toBeNull();
    expect(within(within(panel).getByRole('list', { name: /^선택한 데이터셋/ })).getAllByText(/열람 권한 없음/)).toHaveLength(1);

    // X(선택 해제)로 지우면 저장 payload 의 입력에서 99 가 빠진다.
    await user.click(within(panel).getByRole('button', { name: '[이 스텝 출력] 열람 권한 없음 선택 해제' }));
    await waitFor(() => expect(within(panel).queryByText('[이 스텝 출력] 열람 권한 없음')).toBeNull());
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0]).find((s) => s.name === '변환')?.inputDatasetIds).toEqual([]);
  });

  it('자기 출력 칩과 다른 숨은 입력의 잠금 칩은 서로 다른 데이터셋만 가리켜 겹치지 않는다 (WD-1164)', async () => {
    const steps = hiddenSelfSteps();
    steps[1] = { ...steps[1], inputDatasetIds: [99, 98] } as StepFixture;
    await openInputCandidateChain({ steps });
    const panel = await openPanelOf('변환');
    expect(within(panel).getAllByText('[이 스텝 출력] 열람 권한 없음')).toHaveLength(1);
    expect(within(panel).getAllByTestId('dataset-restricted')).toHaveLength(1);
    expect(within(panel).getByTestId('dataset-restricted')).toHaveTextContent('열람 권한 없음');
  });
});

// ───────── 출력 컬럼 저장 시점 검증(WD-154·WD-215·WD-359) ─────────

const EMPTY_ROW = '비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요';
const TARGET_REQUIRED = '대상 컬럼 이름을 입력하세요';
const SOURCE_REQUIRED = '응답 필드를 입력하세요';
const OUTPUT_NAME_REQUIRED = '출력 컬럼 이름을 입력하세요';

/** 지정 출력 데이터셋 — 사용자 컬럼은 col1 하나 */
const OUTPUT_ID = 10;

/** 새 편집기에서 스텝 하나를 추가하고 스텝 타입을 고른 뒤 이름을 준다 */
async function openNewTypedStep(label: string, extra: RequestHandler[] = []) {
  const view = await openNewStep(extra);
  await chooseType(view.user, label);
  await fill(view.user, screen.getByRole('textbox', { name: '이름' }), '출력 스텝');
  return view;
}

/** API 호출 스텝의 URL 을 채우고 매핑 행을 count 개 추가한다(URL 빈값 검증과 섞이지 않게) */
async function fillUrlAndAddMappings(user: UserEvent, count: number) {
  await screen.findByText('기본 설정');
  await fill(user, screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER), 'https://api.example.com/items');
  for (let i = 0; i < count; i++) {
    await user.click(screen.getByRole('button', { name: /매핑 추가/ }));
  }
}

/** 기존 파이프라인(스텝 하나, 지정 출력 = col1 만 있는 데이터셋)을 수정 모드로 열고 그 스텝 패널까지 연다 */
async function openExistingStep(step: StepFixture, datasets: ReturnType<typeof createDataset>[]) {
  const put = captureRequests('put', '/pipelines/1', () => ({}));
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/1',
    route: '/pipelines/:id',
    handlers: [put.handler, datasetDetailHandler, connectionsHandler(), ...pipelineEditorReadHandlers(1, { steps: [step], datasets })],
  });
  await view.user.click(await screen.findByRole('button', { name: '수정' }));
  await selectStepNode();
  await screen.findByTestId('step-config-panel');
  return { ...view, put };
}

/** 저장된 매핑이 든 API 호출 스텝 하나로 편집기를 연다 */
async function openExistingApiStep(fieldMappings: Array<Record<string, string>>) {
  const view = await openExistingStep(
    createStep({
      id: 7,
      name: 'API 호출',
      scriptType: 'API_CALL',
      scriptContent: '',
      outputDatasetId: OUTPUT_ID,
      outputDatasetName: 'API 출력',
      apiConfig: { customUrl: 'https://api.example.com/items', method: 'GET', dataPath: '$', fieldMappings },
    }),
    [createDataset({ id: OUTPUT_ID, name: 'API 출력', tableName: 'api_out' })],
  );
  await screen.findByText('기본 설정');
  return view;
}

describe('스텝 설정 패널 — 출력 컬럼 저장 검증 (WD-154)', () => {
  it('빈 매핑 행은 저장을 막고 그 행 아래에 안내한다 — 행을 지우면 저장된다', async () => {
    const create = captureRequests('post', '/pipelines', () => ({ id: 99, name: '저장됨', steps: [] }));
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await fillUrlAndAddMappings(user, 2);
    await fill(user, screen.getByLabelText('응답 필드 1'), 'name');
    await fill(user, screen.getByLabelText('대상 컬럼 1'), 'name');
    // 2행은 비워 둔다 — 예전에는 그대로 저장됐다
    await savePipeline(user, 'WD-154 출력 컬럼 검증');

    expect(await findToast('입력 오류를 확인하세요.')).toBeInTheDocument();
    expect(await screen.findByText(EMPTY_ROW)).toBeInTheDocument();
    // 빈 행의 두 칸 모두 오류 표시, 정상 행은 오류 없음
    expect(screen.getByLabelText('응답 필드 2')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('대상 컬럼 2')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('대상 컬럼 1')).toHaveAttribute('aria-invalid', 'false');
    await expectNoRequest(create.calls);

    // 빈 행을 지우면 오류가 사라지고 저장 요청이 실제로 나간다
    await user.click(screen.getByRole('button', { name: '매핑 2 삭제' }));
    await waitFor(() => expect(screen.queryByText(EMPTY_ROW)).toBeNull());
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].apiConfig?.fieldMappings).toEqual([{ sourceField: 'name', targetColumn: 'name' }]);
  });

  it('한쪽만 채운 매핑 행은 비어 있는 칸을 알린다', async () => {
    const create = captureCreate();
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await fillUrlAndAddMappings(user, 2);
    await fill(user, screen.getByLabelText('응답 필드 1'), 'name');
    await fill(user, screen.getByLabelText('대상 컬럼 2'), 'amount');
    await savePipeline(user, 'WD-154 출력 컬럼 검증');

    expect(await screen.findByText(TARGET_REQUIRED)).toBeInTheDocument();
    expect(screen.getByText(SOURCE_REQUIRED)).toBeInTheDocument();
    expect(screen.getByLabelText('대상 컬럼 1')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('응답 필드 1')).toHaveAttribute('aria-invalid', 'false');
    expect(screen.getByLabelText('응답 필드 2')).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it('대상 컬럼 이름 형식 위반은 규칙을 담아 알린다', async () => {
    const create = captureCreate();
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await fillUrlAndAddMappings(user, 1);
    await fill(user, screen.getByLabelText('응답 필드 1'), 'Name');
    await fill(user, screen.getByLabelText('대상 컬럼 1'), 'Bad Col');
    await savePipeline(user, 'WD-154 출력 컬럼 검증');

    expect(
      await screen.findByText('컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: Bad Col'),
    ).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('AI 분류 출력 컬럼 이름이 비어 있으면 저장을 막고 그 행 아래에 안내한다', async () => {
    const create = captureCreate();
    const { user } = await openNewTypedStep('AI 분류', [create.handler]);
    await fill(user, screen.getByPlaceholderText('입력 데이터의 어떤 컬럼을 어떻게 처리할지 설명하세요'), '감성을 분류하세요');
    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    await fill(user, screen.getByLabelText('출력 컬럼명 1'), 'label');
    // 2행 이름은 비워 둔다
    await savePipeline(user, 'WD-154 출력 컬럼 검증');

    expect(await screen.findByText(OUTPUT_NAME_REQUIRED)).toBeInTheDocument();
    expect(screen.getByLabelText('출력 컬럼명 2')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('출력 컬럼명 1')).toHaveAttribute('aria-invalid', 'false');
    await expectNoRequest(create.calls);
  });

  it('출력 데이터셋에 없는 대상 컬럼은 저장을 막고 컬럼 이름을 알린다', async () => {
    const { user, put } = await openExistingApiStep([
      { sourceField: 'a', targetColumn: 'col1' },
      { sourceField: 'b', targetColumn: 'no_such_col' },
    ]);
    // 설명만 바꿔 저장해도(다른 필드 편집) 같은 검증을 거친다
    await fill(user, document.querySelector('#step-description') as HTMLElement, '설명 변경');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('출력 데이터셋에 없는 컬럼입니다: no_such_col')).toBeInTheDocument();
    expect(screen.getByLabelText('대상 컬럼 2')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('대상 컬럼 1')).toHaveAttribute('aria-invalid', 'false');
    await expectNoRequest(put.calls);
  });

  it('빈 매핑 행이 저장돼 있던 기존 파이프라인은 열 때 오류 없이 보이고, 저장할 때만 막힌다', async () => {
    const { user, put } = await openExistingApiStep([
      { sourceField: 'a', targetColumn: 'col1' },
      { sourceField: '', targetColumn: '' },
    ]);

    // 열기·보기는 깨지지 않는다 — 저장된 행이 그대로 보이고 오류 문구는 없다
    expect(screen.getByLabelText('대상 컬럼 1')).toHaveValue('col1');
    expect(screen.getByLabelText('대상 컬럼 2')).toHaveValue('');
    expect(screen.queryByText(EMPTY_ROW)).toBeNull();

    // 다른 필드(설명)만 고쳐 저장해도 빈 행 때문에 막힌다 — 채우거나 지워야 한다
    await fill(user, document.querySelector('#step-description') as HTMLElement, '설명 변경');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(EMPTY_ROW)).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });

  it('서버가 거부하면(400) 스텝 이름이 담긴 서버 문구를 그대로 보인다', async () => {
    // 편집기 검사를 통과했지만 서버가 같은 규칙으로 거부한 경우(예: 화면이 출력 컬럼을 확인하지 못한 경우)
    const serverMessage = "스텝 '출력 스텝': 출력 데이터셋에 없는 컬럼입니다: amount";
    const create = captureRequests('post', '/pipelines', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message: serverMessage }, { status: 400 }),
    );
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await fillUrlAndAddMappings(user, 1);
    await fill(user, screen.getByLabelText('응답 필드 1'), 'amount');
    await fill(user, screen.getByLabelText('대상 컬럼 1'), 'amount');
    await savePipeline(user, 'WD-154 출력 컬럼 검증');

    // 같은 서버 문구가 헤더 아래 안내(WD-1503)에도 남으므로 토스트로 한정해 확인한다
    expect(await findToast(serverMessage)).toBeInTheDocument();
    expect(create.calls).toHaveLength(1);
    expect(screen.queryByText('파이프라인이 생성되었습니다.')).toBeNull();
  });
});

describe('스텝 설정 패널 — AI 분류 입력 컬럼이 데이터셋에서 지워진 경우 (WD-215)', () => {
  it('"데이터셋에 없음"으로 보이고, 체크를 해제하면 빠진 채로 저장된다', async () => {
    // 저장 뒤 입력 데이터셋에서 gone_col 이 지워진 상황 — 예전엔 목록에 안 보여 해제할 수 없었고(개수만 셈) 저장이 계속 400 이었다.
    const INPUT_ID = 20;
    const { user, put } = await openExistingStep(
      createStep({
        id: 7,
        name: 'AI 분류',
        scriptType: 'AI_CLASSIFY',
        scriptContent: '',
        outputDatasetId: OUTPUT_ID,
        outputDatasetName: 'API 출력',
        inputDatasetIds: [INPUT_ID],
        aiConfig: { prompt: '분류', outputColumns: [{ name: 'label', type: 'TEXT' }], inputColumns: ['col1', 'gone_col', 'id'] },
      }),
      [createDataset({ id: OUTPUT_ID, name: 'API 출력', tableName: 'api_out' }), createDataset({ id: INPUT_ID, name: '분류 입력', tableName: 'cls_in' })],
    );
    await user.click(await screen.findByRole('button', { name: /입력 컬럼/ }));

    // 지워진 칸은 체크된 채 "데이터셋에 없음"으로 보이고, 시스템 컬럼 id 는 경고하지 않는다
    const stale = await screen.findByRole('checkbox', { name: /gone_col/ });
    expect(stale).toBeChecked();
    expect(screen.getAllByText('(데이터셋에 없음 — 체크를 해제하세요)')).toHaveLength(1);
    expect(screen.getByRole('checkbox', { name: /^col1/ })).toBeChecked();

    await user.click(stale);
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /gone_col/ })).toBeNull());

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].aiConfig?.inputColumns).toEqual(['col1', 'id']);
  });
});

describe('스텝 설정 패널 — API 호출 헤더·쿼리 파라미터 행 저장 검증 (WD-359)', () => {
  /** 접힌 섹션(헤더·쿼리 파라미터)을 펼쳐 「추가」를 count 번 누른다 */
  async function addRows(user: UserEvent, section: '헤더' | '쿼리 파라미터', count: number) {
    await user.click(screen.getByRole('button', { name: section }));
    for (let i = 0; i < count; i++) {
      const adds = screen.getAllByRole('button', { name: '추가' });
      await user.click(adds[adds.length - 1]);
    }
  }

  it('같은 이름 파라미터·이름 없는 파라미터는 저장을 막고 그 행 아래에 안내한다 — 고치면 저장된다', async () => {
    const create = captureRequests('post', '/pipelines', () => ({ id: 99, name: '저장됨', steps: [] }));
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER), 'https://api.example.com/items');

    await addRows(user, '쿼리 파라미터', 3);
    const names = screen.getAllByPlaceholderText('파라미터명');
    const values = screen.getAllByPlaceholderText('값');
    await fill(user, names[0], 'tag');
    await fill(user, values[0], 'fire');
    await fill(user, names[1], 'tag');
    await fill(user, values[1], 'rescue');
    // 3행: 이름은 비우고 값만 넣는다
    await fill(user, values[2], 'orphan');
    await savePipeline(user, 'WD-359 쿼리 파라미터');

    expect(await findToast('입력 오류를 확인하세요.')).toBeInTheDocument();
    // 같은 이름은 뒤에 나온 2행에, 이름 없는 3행에는 이름 안내
    expect(await screen.findByText(/같은 이름의 파라미터가 있습니다/)).toBeInTheDocument();
    expect(screen.getByText('파라미터명을 입력하세요')).toBeInTheDocument();
    expect(names[0]).not.toHaveAttribute('aria-invalid', 'true');
    expect(names[1]).toHaveAttribute('aria-invalid', 'true');
    expect(names[2]).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);

    // 2행 이름을 바꾸고 3행에 이름을 채우면 오류가 사라지고 세 행이 모두 저장된다
    await fill(user, names[1], 'tag2');
    await fill(user, names[2], 'extra');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const apiConfig = savedSteps(create.calls[0])[0].apiConfig ?? {};
    expect(apiConfig.queryParams).toEqual({ tag: 'fire', tag2: 'rescue', extra: 'orphan' });
    // 화면 전용 행 목록 키는 서버로 보내지 않는다
    expect(apiConfig).not.toHaveProperty('queryParamRows');
    expect(apiConfig).not.toHaveProperty('headerRows');
  });

  it('헤더는 대소문자만 다른 같은 이름도 중복으로 막는다', async () => {
    const create = captureCreate();
    const { user } = await openNewTypedStep('API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER), 'https://api.example.com/items');

    await addRows(user, '헤더', 2);
    const names = screen.getAllByPlaceholderText('Content-Type');
    const values = screen.getAllByPlaceholderText('application/json');
    await fill(user, names[0], 'X-Token');
    await fill(user, values[0], 'a');
    await fill(user, names[1], 'x-token');
    await fill(user, values[1], 'b');
    await savePipeline(user, 'WD-359 헤더');

    expect(await screen.findByText(/같은 이름의 헤더가 있습니다/)).toBeInTheDocument();
    expect(names[1]).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });
});

// ───────── 출력 컬럼명 길이 상한(WD-95)·Python stdout 안내(WD-210) ─────────

const LENGTH_MESSAGE = '컬럼명은 63자 이하여야 합니다';

/** prefix 뒤를 'x' 로 채워 정확히 length 자인 이름을 만든다 */
function nameOf(prefix: string, length: number): string {
  return prefix + 'x'.repeat(length - prefix.length);
}

describe('스텝 설정 패널 — 출력 컬럼명 길이 상한 (WD-95)', () => {
  it('Python 출력 컬럼명 64자는 인라인 오류, 63자는 오류 없음', async () => {
    const { user } = await openNewTypedStep('Python');
    await user.click(await screen.findByRole('button', { name: '출력 컬럼 추가' }));
    const nameInput = document.querySelector('#python-col-name-0') as HTMLInputElement;

    await fill(user, nameInput, nameOf('py_', 64));
    expect(await screen.findByText(LENGTH_MESSAGE)).toBeInTheDocument();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');

    await fill(user, nameInput, nameOf('py_', 63));
    await waitFor(() => expect(screen.queryByText(LENGTH_MESSAGE)).toBeNull());
    expect(nameInput).toHaveValue(nameOf('py_', 63));
  });

  it('AI 분류 출력 컬럼명 64자는 자르지 않고 인라인 오류, 63자는 오류 없음', async () => {
    const { user } = await openNewTypedStep('AI 분류');
    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    const nameInput = screen.getAllByPlaceholderText('column_name')[0];

    await fill(user, nameInput, nameOf('ai_', 64));
    // 입력값은 그대로 64자로 남고(조용히 자르지 않음) 오류가 보인다.
    expect(nameInput).toHaveValue(nameOf('ai_', 64));
    expect(await screen.findByText(LENGTH_MESSAGE)).toBeInTheDocument();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');

    await fill(user, nameInput, nameOf('ai_', 63));
    await waitFor(() => expect(screen.queryByText(LENGTH_MESSAGE)).toBeNull());
  });

  it('API 호출 대상 컬럼 64자는 자르지 않고 인라인 오류, 63자는 오류 없음', async () => {
    const { user } = await openNewTypedStep('API 호출');
    await screen.findByText('기본 설정');
    await user.click(screen.getByRole('button', { name: /매핑 추가/ }));
    const target = screen.getAllByPlaceholderText('target_col')[0];

    await fill(user, target, nameOf('api_', 64));
    expect(target).toHaveValue(nameOf('api_', 64));
    expect(await screen.findByText(LENGTH_MESSAGE)).toBeInTheDocument();
    expect(target).toHaveAttribute('aria-invalid', 'true');

    await fill(user, target, nameOf('api_', 63));
    await waitFor(() => expect(screen.queryByText(LENGTH_MESSAGE)).toBeNull());
  });
});

describe('스텝 설정 패널 — Python stdout JSON 안내 (WD-210)', () => {
  it('Python 출력 컬럼 안내에 결과 JSON 한 번만 print·디버그는 sys.stderr 가 보인다', async () => {
    await openNewTypedStep('Python');
    const hint = await screen.findByText((_, el) => el?.tagName === 'P' && /stdout에는 결과 JSON을\s*한 번만\s*print 하세요/.test(el.textContent ?? ''));
    expect(hint).toBeVisible();
    expect(hint).toHaveTextContent('디버그 출력은 sys.stderr로 보내야 합니다');
  });

  it('출력 데이터셋을 지정한 Python 스텝에도 결과 JSON 한 번만 print 안내가 보인다', async () => {
    const datasets = http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([createDataset({ id: 7, name: 'WD210 출력' })], { size: 1000 })));
    const { user } = await openNewTypedStep('Python', [datasets]);
    // 지정 전에는 출력 컬럼 편집 쪽 안내만 있고 데이터셋 지정용 안내는 없다
    expect(screen.queryByTestId('python-stdout-json-help')).toBeNull();

    await chooseOption(user, screen.getByRole('combobox', { name: '출력 데이터셋' }), 'WD210 출력');

    const help = await screen.findByTestId('python-stdout-json-help');
    expect(help).toHaveTextContent('결과 JSON을 stdout에 한 번만 print 하세요');
    expect(help).toHaveTextContent('sys.stderr');
  });
});

// ───────── 선행 스텝 추가(WD-1950) ─────────

/** 수정 모드 의존성 절의 안내 문구 */
const EDIT_DEPENDENCY_HINT = '캔버스에서 연결점 끌기로 연결, 연결선 선택 후 Delete 키로 끊기 가능';

/** 저장 요청에서 이름이 맞는 스텝의 선행 이름 목록 */
function savedStepDependencies(call: { body: unknown }, name: string): string[] | undefined {
  return savedSteps(call).find((step) => step.name === name)?.dependsOnStepNames;
}

/** 지금 열린 스텝 설정 패널 */
const stepPanel = () => screen.getByTestId('step-config-panel');
/** 「선행 스텝 추가」 칸 — 없으면 null */
const queryUpstreamBox = () => within(stepPanel()).queryByRole('combobox', { name: '선행 스텝 추가' });
const upstreamBox = () => within(stepPanel()).getByRole('combobox', { name: '선행 스텝 추가' });
const dependencies = () => within(stepPanel()).getByRole('group', { name: '의존성' });
/** 연결·끊김 알림 영역 */
const announcement = () => within(stepPanel()).getByRole('status');

/** 칸을 열어 옵션 글자를 읽고 닫는다 */
async function upstreamOptionTexts(user: UserEvent): Promise<string[]> {
  await user.click(upstreamBox());
  await screen.findByRole('dialog', { name: '선행 스텝 추가 검색' });
  const texts = optionTexts(screen.queryAllByRole('option'));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  return texts;
}

describe('스텝 설정 패널 — 선행 스텝 추가 (WD-1950)', () => {
  it('끊은 연결을 다시 이으면 저장 요청에 선행이 들어간다', async () => {
    const { user, put } = await openInputCandidateChain();
    await openPanelOf('변환');

    await user.click(within(dependencies()).getByRole('button', { name: '추출 연결 끊기' }));
    expect(within(dependencies()).getByText('(없음)')).toBeInTheDocument();
    expect(announcement()).toHaveTextContent('「추출」 연결 끊김');
    expect(upstreamBox()).toHaveFocus();

    await chooseOption(user, upstreamBox(), '#1 추출');
    expect(within(dependencies()).getByText('→ 추출')).toBeInTheDocument();
    expect(announcement()).toHaveTextContent('「추출」 연결됨');
    await waitFor(() => expect(upstreamBox()).toHaveFocus());

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedStepDependencies(put.calls[0], '변환')).toEqual(['추출']);
  });

  it('스텝 둘을 이어서 선행으로 더한다', async () => {
    const steps = [
      createStep({ id: 1, name: '추출', outputDatasetId: 20 }),
      createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30 }),
      createStep({ id: 3, name: '병렬', stepOrder: 2, outputDatasetId: 10 }),
    ];
    const { user, put } = await openInputCandidateChain({ steps });
    await openPanelOf('변환');

    await chooseOption(user, upstreamBox(), '#1 추출');
    await chooseOption(user, upstreamBox(), '#3 병렬');
    expect(within(dependencies()).getByText('→ 추출')).toBeInTheDocument();
    expect(within(dependencies()).getByText('→ 병렬')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedStepDependencies(put.calls[0], '변환')).toEqual(['추출', '병렬']);
  });

  it('후보에서 자기 자신·선행·뒤 스텝이 빠진다', async () => {
    const steps = [
      createStep({ id: 1, name: '추출', outputDatasetId: 20 }),
      createStep({ id: 2, name: '변환', stepOrder: 1, outputDatasetId: 30, dependsOnStepNames: ['추출'] }),
      createStep({ id: 3, name: '적재', stepOrder: 2, outputDatasetId: 10, dependsOnStepNames: ['변환'] }),
    ];
    const { user } = await openInputCandidateChain({ steps });

    await openPanelOf('추출');
    await user.click(upstreamBox());
    expect(await screen.findByText('연결할 스텝 없음')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('스텝 검색')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openPanelOf('적재');
    expect(await upstreamOptionTexts(user)).toEqual(['#1 추출']);
  });

  it('이름 없는 스텝은 후보에 「스텝 #1」로 나온다', async () => {
    const { user } = await openNewStep();
    await clickAddStep(user);
    await waitFor(() => expect(screen.getByTestId('step-config-panel-title')).toHaveTextContent(/^스텝 #2$/));
    expect(await upstreamOptionTexts(user)).toEqual(['스텝 #1']);
  });

  it('다른 스텝을 열었다 돌아오면 알림이 비어 있다', async () => {
    const { user } = await openInputCandidateChain();
    await openPanelOf('변환');
    await user.click(within(dependencies()).getByRole('button', { name: '추출 연결 끊기' }));
    expect(announcement()).toHaveTextContent('「추출」 연결 끊김');

    await openPanelOf('추출');
    expect(announcement()).toBeEmptyDOMElement();
    await openPanelOf('변환');
    expect(announcement()).toBeEmptyDOMElement();
  });

  it('저장 뒤 보기 모드에는 칸과 옛 알림이 없다', async () => {
    const { user } = await openInputCandidateChain();
    await openPanelOf('변환');
    await user.click(within(dependencies()).getByRole('button', { name: '추출 연결 끊기' }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    await screen.findByRole('button', { name: '수정' });
    await waitFor(() => expect(queryUpstreamBox()).toBeNull());
    expect(screen.queryByText('「추출」 연결 끊김')).toBeNull();
  });

  it('보기 모드에는 칸이 없고 안내 문구는 그대로다', async () => {
    await openInputCandidateChain({ viewOnly: true });
    await openPanelOf('변환');
    expect(queryUpstreamBox()).toBeNull();
    expect(within(stepPanel()).getByText('앞 스텝의 출력이 이 스텝의 입력이 됩니다')).toBeInTheDocument();
  });

  it('수정 모드 안내 문구', async () => {
    await openInputCandidateChain();
    await openPanelOf('변환');
    expect(within(stepPanel()).getByText(EDIT_DEPENDENCY_HINT)).toBeInTheDocument();
  });
});
