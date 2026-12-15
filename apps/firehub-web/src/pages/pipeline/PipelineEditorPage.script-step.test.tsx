/**
 * 파이프라인 편집기 — 스크립트 스텝 화면 시험(WD-1439)
 * 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-step-script-masked.spec.ts (WD-1306·WD-1313·WD-1316 원문·설정을 숨긴 스텝)
 *  - pipeline-editor-script-edit-mode.spec.ts (#740 보기 → 수정 전환 시 편집 칸 상태)
 *  - pipeline-editor-step-ref-insert.spec.ts (#751 보기 모드에서 참조 버튼 없음)
 * 편집기 페이지를 실제 라우터·MSW 위에 올리고 스텝 카드(xyflow 노드)를 눌러 패널을 연다.
 * E2E 에 남긴 것: CodeMirror 에 실제로 글자를 쳐 저장 본문까지 보는 시험(@input) — happy-dom 은 contenteditable 입력·커서를 흉내 내지 못한다.
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createStep } from '../../../e2e/factories/pipeline.factory';
import PipelineEditorPage from './PipelineEditorPage';
import {
  captureRequests,
  changeDescriptionAndSave,
  expectNoRequest,
  pipelineEditorReadHandlers,
  renderPipeline,
  savedSteps,
  selectStepNode,
} from './pipelineTest.test-helpers';

const MASKED_NOTICE = '이 스텝은 열람 권한이 없는 데이터셋을 다뤄 스크립트를 숨겼습니다';
// WD-1313: API_CALL·AI_CLASSIFY 는 스크립트가 아니라 설정을 가린다
const CONFIG_MASKED_NOTICE = '이 스텝은 열람 권한이 없는 데이터셋을 다뤄 설정을 숨겼습니다';
// WD-1316: 스크립트를 가린 스텝의 로드 전략 잠금 안내
const LOAD_STRATEGY_MASKED_HINT = '원문을 볼 수 없는 스텝이라 로드 전략을 바꿀 수 없습니다';

/** 보기 모드로 파이프라인 1 을 열어 둔다 — 저장(PUT)은 captured.calls 에 쌓인다 */
function renderEditor(steps: ReturnType<typeof createStep>[]) {
  const put = captureRequests('put', '/pipelines/1', () => ({}));
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/1',
    route: '/pipelines/:id',
    handlers: [put.handler, ...pipelineEditorReadHandlers(1, { steps })],
  });
  return { ...view, put };
}

/** 수정 모드로 바꾸고 첫 스텝 카드를 눌러 패널을 연다 */
async function openStep(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '수정' }));
  await selectStepNode();
}

/** 이름·역할로 안내문(role=note)을 찾는다 */
function noteWith(text: string): HTMLElement | undefined {
  return screen.queryAllByRole('note').find((n) => n.textContent?.includes(text));
}

/** 저장 뒤 오류 토스트·알림이 없음을 본다 — 저장 성공 뒤 보기 모드로 돌아와 「수정」 버튼이 다시 보이는 것을 먼저 기다려 응답 처리가 끝난 상태에서 본다 */
async function expectNoSaveError() {
  await screen.findByRole('button', { name: '수정' });
  expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
}

describe('스크립트 스텝 — 원문을 숨긴 스텝 (WD-1306)', () => {
  it('가린 스텝을 고르면 편집기 대신 안내가 보이고 유형·출력·입력 선택이 잠긴다', async () => {
    const { user } = renderEditor([createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true })]);
    await openStep(user);

    await waitFor(() => expect(noteWith(MASKED_NOTICE)).toBeDefined());
    expect(document.querySelector('.cm-editor')).toBeNull();
    // 유형을 바꾸면 서버가 저장 원문을 되채우지 않으므로 가린 스텝의 스크립트 유형 선택은 잠긴다
    expect(screen.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
    // 리뷰 ①: 원문을 못 본 채 출력·입력을 바꾸면 되채운 원문이 새 설정과 함께 저장돼 드러날 수 있어 출력·입력 선택도 잠긴다
    expect(screen.getByRole('combobox', { name: '출력 데이터셋' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '입력 데이터셋' })).toBeDisabled();
  });

  it('가린 스텝이 있어도 설명만 바꿔 저장하면 PUT 에 그 스텝 scriptContent 가 null 로 가고 안내가 그대로 보인다', async () => {
    const { user, put } = renderEditor([createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true })]);
    await openStep(user);
    await changeDescriptionAndSave(user, '설명만 바꿈');

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const steps = savedSteps(put.calls[0]);
    expect(steps[0].id).toBe(5);
    expect(steps[0].scriptContent).toBeNull();
    expect(steps[0].description).toBe('설명만 바꿈');
    await expectNoSaveError();
    // 저장 뒤 보기 모드에서도 안내가 그대로 보인다
    expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
    expect(noteWith(MASKED_NOTICE)).toBeDefined();
  });

  it('가리지 않은 SQL 스텝의 빈 스크립트는 여전히 저장이 막힌다', async () => {
    const { user, put } = renderEditor([createStep({ id: 5, name: '가린 스텝', scriptContent: '', scriptMasked: false })]);
    await openStep(user);
    // 양성 대조: 가리지 않은 스텝은 출력·입력을 고를 수 있다
    expect(screen.getByRole('combobox', { name: '출력 데이터셋' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: '입력 데이터셋' })).toBeEnabled();

    // 저장 버튼은 변경이 있어야 켜진다 — 설명만 바꿔 눌러도 빈 SQL 스크립트 검증이 막아야 한다
    await changeDescriptionAndSave(user, '설명 변경');
    expect(await screen.findByText('스크립트를 입력하세요')).toBeInTheDocument();
    await expectNoRequest(put.calls);
  });

  // WD-1313: AI_CLASSIFY·API_CALL 은 설정(aiConfig/apiConfig)을 가려 받는다 — SQL 스크립트와 같이 안내만 보이고 잠긴다
  it('가린 API_CALL 스텝은 설정 대신 안내를 보이고 편집할 수 없다', async () => {
    const { user } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptType: 'API_CALL', scriptContent: null, scriptMasked: true, apiConfig: null }),
    ]);
    await openStep(user);

    await waitFor(() => expect(noteWith(CONFIG_MASKED_NOTICE)).toBeDefined());
    expect(document.querySelector('#api-custom-url')).toBeNull();
    expect(screen.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '출력 데이터셋' })).toBeDisabled();
  });

  it('가린 AI_CLASSIFY 스텝도 설정 대신 안내를 보이고 편집할 수 없다', async () => {
    const { user } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptType: 'AI_CLASSIFY', scriptContent: null, scriptMasked: true, aiConfig: null }),
    ]);
    await openStep(user);

    await waitFor(() => expect(noteWith(CONFIG_MASKED_NOTICE)).toBeDefined());
    expect(screen.queryByLabelText('프롬프트')).toBeNull();
    expect(screen.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
  });

  it.each(['API_CALL', 'AI_CLASSIFY'] as const)(
    '가린 %s 스텝이 있어도 다른 스텝을 고쳐 저장하면 PUT 에 그 스텝 설정이 null 로 간다',
    async (scriptType) => {
      const masked = createStep({ id: 5, name: '가린 스텝', scriptType, scriptContent: null, scriptMasked: true, apiConfig: null, aiConfig: null });
      const other = createStep({ id: 6, name: '다른 스텝', description: '' });
      const { user, put } = renderEditor([masked, other]);
      await user.click(await screen.findByRole('button', { name: '수정' }));
      await selectStepNode('다른 스텝');
      await changeDescriptionAndSave(user, '다른 스텝만 바꿈');

      await waitFor(() => expect(put.calls).toHaveLength(1));
      const steps = savedSteps(put.calls[0]);
      const sent = steps.find((s) => s.id === 5)!;
      expect(sent.scriptType).toBe(scriptType);
      expect(sent.apiConfig ?? null).toBeNull();
      expect(sent.aiConfig ?? null).toBeNull();
      expect(steps.find((s) => s.id === 6)!.description).toBe('다른 스텝만 바꿈');
      await expectNoSaveError();
    },
  );
});

describe('스크립트 스텝 — 가린 스텝의 로드 전략 (WD-1316)', () => {
  // 가린 스텝의 로드 전략 검증 문구가 원문·숨긴 출력을 드러내 서버가 변경을 거부한다 — 화면도 선택을 잠그고 이유를 보인다
  it('가린 스텝은 로드 전략도 잠기고 이유가 보인다', async () => {
    const { user } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true, loadStrategy: 'APPEND' }),
    ]);
    await openStep(user);

    const combo = await screen.findByRole('combobox', { name: '로드 전략' });
    expect(combo).toBeDisabled();
    expect(screen.getByText(LOAD_STRATEGY_MASKED_HINT)).toBeInTheDocument();
    expect(combo).toHaveAccessibleDescription(new RegExp(LOAD_STRATEGY_MASKED_HINT));
  });

  it('가린 스텝을 설명만 바꿔 저장하면 PUT 의 loadStrategy 는 받은 값 그대로다', async () => {
    const { user, put } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true, loadStrategy: 'APPEND' }),
    ]);
    await openStep(user);
    await changeDescriptionAndSave(user, '설명만 바꿈');

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const steps = savedSteps(put.calls[0]);
    expect(steps[0].loadStrategy).toBe('APPEND');
    expect(steps[0].scriptContent).toBeNull();
  });

  // 리뷰: 레거시 소문자 저장값(append)도 잠긴 선택·도움말이 APPEND 로 보이고, 저장은 대문자로 보낸다(서버가 저장값과 대소문자 무시 비교 후 저장값 유지)
  it('레거시 소문자 저장값(append)이어도 잠긴 선택이 APPEND 로 보이고 PUT 은 APPEND 다', async () => {
    const { user, put } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true, loadStrategy: 'append' }),
    ]);
    await openStep(user);

    const combo = await screen.findByRole('combobox', { name: '로드 전략' });
    expect(combo).toBeDisabled();
    expect(combo).toHaveTextContent('추가 (Append)');
    // 도움말은 APPEND 설명이어야 한다(REPLACE 설명이 나오면 안 된다)
    expect(screen.getByText('기존 데이터에 새 데이터를 추가합니다', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('출력 테이블을 비운 후 새로 생성합니다', { exact: false })).toBeNull();

    await changeDescriptionAndSave(user, '설명만 바꿈');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('APPEND');
  });

  // 리뷰: 가리지 않은 스텝의 레거시 소문자 저장값도 대문자로 보낸다 — 서버는 일반 스텝을 enum 이름으로만 받아 소문자면 400 이다
  it('가리지 않은 스텝의 레거시 소문자 저장값(append)도 PUT 은 APPEND 다', async () => {
    const { user, put } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptContent: 'SELECT 1', scriptMasked: false, loadStrategy: 'append' }),
    ]);
    await openStep(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toHaveTextContent('추가 (Append)');
    await changeDescriptionAndSave(user, '설명만 바꿈');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('APPEND');
  });

  it('가리지 않은 스텝은 로드 전략을 고를 수 있고 잠금 안내가 없다', async () => {
    const { user } = renderEditor([createStep({ id: 5, name: '가린 스텝', scriptContent: 'SELECT 1', scriptMasked: false })]);
    await openStep(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toBeEnabled();
    expect(screen.queryByText(LOAD_STRATEGY_MASKED_HINT)).toBeNull();
  });

  // 리뷰: 설정을 가린 API_CALL·AI_CLASSIFY 는 로드 전략 검증에 단서가 없어 서버가 변경을 받아 준다 — 화면도 잠그지 않는다
  it('설정을 가린 API_CALL 스텝은 로드 전략을 고를 수 있고 잠금 안내가 없다', async () => {
    const { user } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptType: 'API_CALL', scriptContent: null, scriptMasked: true, apiConfig: null }),
    ]);
    await openStep(user);

    await waitFor(() => expect(noteWith(CONFIG_MASKED_NOTICE)).toBeDefined());
    expect(screen.getByRole('combobox', { name: '로드 전략' })).toBeEnabled();
    expect(screen.queryByText(LOAD_STRATEGY_MASKED_HINT)).toBeNull();
  });

  it('새로 추가한 스텝은 가린 스텝이 있어도 로드 전략을 고를 수 있다', async () => {
    const { user } = renderEditor([
      createStep({ id: 5, name: '가린 스텝', scriptContent: null, scriptMasked: true, loadStrategy: 'APPEND' }),
    ]);
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await user.click(screen.getAllByRole('button', { name: '스텝 추가' })[0]);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toBeEnabled();
    expect(screen.queryByText(LOAD_STRATEGY_MASKED_HINT)).toBeNull();
  });
});

describe('스크립트 스텝 — 보기에서 수정으로 바꿔도 편집 칸이 맞게 바뀐다 (#740)', () => {
  it.each([
    ['SQL', 'SELECT code FROM src', 'SQL 스크립트 편집'],
    ['PYTHON', 'print("hi")', 'Python 스크립트 편집'],
  ] as const)('%s 스텝: 보기 모드에서는 편집 칸이 잠기고 수정으로 바꾸면 열리며 접근 이름이 유형을 담는다', async (scriptType, original, label) => {
    const { user } = renderEditor([createStep({ id: 5, scriptType, scriptContent: original })]);

    // 1) 보기 모드에서 먼저 스텝을 선택 — ScriptEditor 가 readOnly=true 로 마운트된다
    await selectStepNode();
    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.cm-content');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(editor).toHaveAttribute('contenteditable', 'false');
    // WD-420: 코드 편집 칸에 스텝 유형을 담은 접근 가능한 이름이 있다
    expect(editor).toHaveAttribute('aria-label', label);

    // 2) 패널을 연 채로 수정 모드 전환 — 에디터는 재마운트되지 않고 편집 가능해진다
    await user.click(screen.getByRole('button', { name: '수정' }));
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'true'));
    expect(document.querySelector('.cm-content')).toBe(editor);
    // 아직 고친 것이 없어 저장 버튼은 꺼져 있다
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });
});

describe('스크립트 스텝 — 스텝 참조 버튼은 수정 모드에서만 (#751)', () => {
  it('보기 모드에서는 참조 버튼이 없고 수정으로 바꾸면 나타나며 편집기 문서는 원본 그대로다', async () => {
    // sql1 → py_new 의존 관계 — 과거엔 보기 모드에서도 sql1 참조 버튼이 노출·동작해 읽기 전용 에디터 화면에만 {{#1}} 이 들어갔다
    const sql1 = createStep({ id: 1, name: 'sql1', scriptContent: 'SELECT 1 AS code', stepOrder: 0 });
    const pyNew = createStep({
      id: 2,
      name: 'py_new',
      scriptType: 'PYTHON',
      scriptContent: 'x = 1',
      outputDatasetId: 2,
      dependsOnStepNames: ['sql1'],
      stepOrder: 1,
    });
    const { user } = renderEditor([sql1, pyNew]);

    // 1) 보기 모드에서 py_new 선택 — 에디터는 읽기 전용, 참조 버튼(편집 전용 컨트롤)은 없어야 한다
    await selectStepNode('py_new');
    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.cm-content');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(editor).toHaveTextContent('x = 1');
    // 패널이 그려졌음을 보인 뒤(스크립트 칸 라벨) 「없음」을 본다 — 그려지기 전에는 공허하게 통과한다
    await screen.findByRole('group', { name: '스크립트' });
    expect(screen.queryByRole('button', { name: /\{\{#1\}\} sql1/ })).toBeNull();

    // 2) 수정 모드로 전환하면 참조 버튼이 나타나고, 에디터 문서는 원본 그대로여야 한다
    await user.click(screen.getByRole('button', { name: '수정' }));
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'true'));
    expect(await screen.findByRole('button', { name: /\{\{#1\}\} sql1/ })).toBeInTheDocument();
    expect(editor.textContent).toBe('x = 1');
  });
});
