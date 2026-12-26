/**
 * 파이프라인 편집기 — 저장 전 검증·스텝 오류 접근성 화면 시험(WD-1439)
 * 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-validation.spec.ts (usePipelineValidation — 중복 이름·스크립트 필수·PYTHON/AI 분류/API 호출 검증·서버 거절 문구, WD-43·44·352·362·519)
 *  - pipeline-step-error-a11y.spec.ts 의 aria 연결·안내 문구·라이브 영역·요청 차단(WD-560·633·909)
 * 편집기 페이지를 실제 라우터·MSW 위에 올려 저장 버튼을 누르고, 화면에 남는 오류 문구·aria 속성과 「요청이 나가지 않음」을 본다.
 * E2E 에 남긴 것(@input): 저장 실패 뒤 첫 오류 칸으로의 포커스 이동(pipeline-step-error-a11y.spec — 포커스는 happy-dom 이 브라우저와 같게 옮기지 않는다),
 *   CodeMirror 실행 취소·다시 실행 키, 유효 파이프라인 저장 흐름(pipeline-validation.spec @flow·@smoke).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';

import { createStep } from '../../../e2e/factories/pipeline.factory';
import PipelineEditorPage from './PipelineEditorPage';
import {
  captureCreate,
  captureRequests,
  chooseOption,
  clickAddStep,
  connectionsHandler,
  expectNoRequest,
  expectNoToast,
  fill,
  findToast,
  panelTitle,
  pipelineEditorReadHandlers,
  renderPipeline,
  savedSteps,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 저장 실패 토스트 문구 */
const SAVE_FAILED_TOAST = '입력 오류를 확인하세요.';

/** 새 파이프라인 편집기를 연다 */
function renderNewEditor(extra: RequestHandler[] = []) {
  return renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/new',
    route: '/pipelines/new',
    handlers: [...extra, connectionsHandler(), ...pipelineEditorReadHandlers()],
  });
}

const stepNameInput = () => screen.getByRole('textbox', { name: '이름' });
const saveButton = () => screen.getByRole('button', { name: '저장' });
const pipelineNameInput = () => screen.getByRole('textbox', { name: '파이프라인 이름' });

/** 새 편집기를 열고 파이프라인 이름을 채운 뒤 스텝 하나를 추가한다(스텝 이름·스크립트는 비어 있다) */
async function openNewEditorWithBlankStep(extra: RequestHandler[] = []) {
  const view = renderNewEditor(extra);
  await fill(view.user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), '접근성 파이프라인');
  await clickAddStep(view.user);
  await screen.findByRole('textbox', { name: '이름' });
  return view;
}

/** 스크립트 편집기(CodeMirror, 지연 로드)가 뜰 때까지 기다려 그 입력 요소를 돌려준다 */
async function findScriptEditor(): Promise<HTMLElement> {
  return waitFor(() => {
    const el = document.querySelector<HTMLElement>('.cm-content');
    expect(el, 'CodeMirror 스크립트 칸').not.toBeNull();
    return el as HTMLElement;
  });
}

/** 스크립트 편집기에 입력한다 */
async function typeScript(user: UserEvent, text: string) {
  await user.click(await findScriptEditor());
  await user.keyboard(text);
}

/** 스텝 유형 선택칸에서 유형을 고른다 */
async function chooseType(user: UserEvent, label: string) {
  await chooseOption(user, await screen.findByRole('combobox', { name: '스크립트 타입' }), label);
}

/** 지금 선택된 스텝의 이름을 채우고 스텝 유형을 고른다 */
async function nameAndTypeStep(user: UserEvent, stepName: string, typeLabel: 'API 호출' | 'AI 분류' | 'Python') {
  await fill(user, stepNameInput(), stepName);
  await chooseType(user, typeLabel);
}

/** 새 편집기에서 이름 있는 스텝 하나를 추가하고 스텝 유형을 고른다(WD-633) */
async function openNewEditorWithTypedStep(stepName: string, typeLabel: 'API 호출' | 'AI 분류' | 'Python', extra: RequestHandler[] = []) {
  const view = await openNewEditorWithBlankStep(extra);
  await nameAndTypeStep(view.user, stepName, typeLabel);
  return view;
}

/** 컨트롤의 aria-describedby 가 가리키는 요소 — 정확히 하나의 id 를 가리킨다고 가정한다 */
function describedByTarget(control: HTMLElement): HTMLElement {
  const ids = control.getAttribute('aria-describedby');
  expect(ids, 'aria-describedby').toBeTruthy();
  const target = document.getElementById(ids as string);
  expect(target, 'aria-describedby 가 가리키는 요소').not.toBeNull();
  return target as HTMLElement;
}

/** 요소를 감싼 가장 가까운 라이브 영역의 종류 — role(alert·status·log) 또는 aria-live 값, 없으면 null(aria-live="off" 는 읽지 않으니 뺀다) */
function liveRegionKind(el: HTMLElement): string | null {
  const region = el.closest('[role="alert"], [role="status"], [role="log"], [aria-live]:not([aria-live="off"])');
  if (!region) return null;
  return region.getAttribute('role') ?? region.getAttribute('aria-live');
}

/** 저장을 눌러 실패 토스트가 한 번만, 라이브 영역 안에 뜨는지 본다 — 저장 시도의 유일한 낭독 안내(WD-633) */
async function saveAndExpectFailureAnnouncedOnce(user: UserEvent) {
  await user.click(saveButton());
  const toast = await findToast(SAVE_FAILED_TOAST);
  expect(screen.getAllByText(SAVE_FAILED_TOAST)).toHaveLength(1);
  expect(liveRegionKind(toast)).not.toBeNull();
}

const urlInput = () => screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER);
const promptInput = () => screen.getByRole('textbox', { name: '프롬프트' });
const PAGE_SIZE_MESSAGE = '페이지 크기는 1~10000 사이의 정수여야 합니다';
const scriptGroup = () => screen.getByRole('group', { name: '스크립트' });
/** 스크립트 편집기의 실제 입력 요소(CodeMirror .cm-content, role=textbox) — 오류 속성이 여기에 있어야 한다 */
const scriptEditor = () => within(scriptGroup()).getByRole('textbox');

/** 오프셋 페이지 크기 칸을 펴고 값을 넣는다 — 접힌 「페이지네이션」 절을 펴고 유형을 Offset 으로 둔다 */
async function setOffsetPageSize(user: UserEvent, value: string) {
  await user.click(screen.getByRole('button', { name: '페이지네이션' }));
  await chooseOption(user, screen.getByRole('combobox', { name: '유형' }), 'Offset');
  await fill(user, screen.getByLabelText('페이지 크기'), value);
}

// ───────── pipeline-validation.spec ─────────

describe('저장 전 검증 — 스텝 수준 (usePipelineValidation, pipeline-validation.spec)', () => {
  it('같은 이름의 스텝이 둘이면 저장이 막히고 중복 안내가 보이며 요청이 나가지 않는다', async () => {
    const create = captureCreate();
    const { user } = renderNewEditor([create.handler]);
    await fill(user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), '중복 스텝 파이프라인');
    await clickAddStep(user);
    await fill(user, await screen.findByRole('textbox', { name: '이름' }), '스텝A');
    await clickAddStep(user);
    // 두 번째 스텝이 선택되며 패널 이름 칸이 비어 있는 새 스텝의 것으로 바뀐다
    await waitFor(() => expect(stepNameInput()).toHaveValue(''));
    await fill(user, stepNameInput(), '스텝A');

    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    // 선택돼 있던 두 번째 스텝의 이름 칸에 중복 안내가 연결된다
    expect(await screen.findByText(/스텝 이름 "스텝A"(이|가|이\(가\)) 중복됩니다/)).toBeInTheDocument();
    expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it.each(['SQL', 'Python'] as const)('%s 스텝의 스크립트가 비면 저장이 막히고 「스크립트를 입력하세요」가 보이며 요청이 나가지 않는다', async (typeLabel) => {
    const create = captureCreate();
    const { user } = await openNewEditorWithBlankStep([create.handler]);
    await fill(user, stepNameInput(), '스크립트 없는 스텝');
    await chooseType(user, typeLabel);
    // 이름은 유효하고 스크립트만 비었다 — Python 은 출력 컬럼을 두지 않아 컬럼 검사에 걸리지 않는다
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    expect(await screen.findByText('스크립트를 입력하세요')).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('저장이 400 으로 거절되면 서버가 준 구체적 문구가 토스트에 그대로 뜨고 일반 문구는 토스트에 없다 (#519)', async () => {
    // 백엔드 SQL 가드 검증 실패 — 스키마 없는 테이블 참조 오류
    const guardMessage =
      "테이블 참조에 스키마가 없습니다: 'some_table'. 쿼리는 data 스키마에 등록된 데이터셋 테이블만 참조할 수 있습니다 — 데이터셋 테이블이면 data.\"some_table\" 형식으로 명시하세요.";
    const create = captureRequests('post', '/pipelines', () =>
      HttpResponse.json({ message: guardMessage, status: 400 }, { status: 400 }),
    );
    const { user } = renderNewEditor([create.handler]);
    await fill(user, await screen.findByRole('textbox', { name: '파이프라인 이름' }), 'SQL가드테스트');
    await clickAddStep(user);
    await fill(user, await screen.findByRole('textbox', { name: '이름' }), '스키마없는스텝');
    await typeScript(user, 'SELECT * FROM some_table LIMIT 10;');
    await user.click(saveButton());

    // 같은 메시지·일반 문구가 헤더 아래 안내(WD-1503)에도 남으므로 두 단언 모두 토스트로 한정한다
    const toast = await findToast(guardMessage);
    expect(toast).toBeInTheDocument();
    expect(create.calls).toHaveLength(1);
    const toasts = Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]'));
    expect(toasts.filter((t) => (t.textContent ?? '').includes('파이프라인 저장에 실패했습니다.'))).toHaveLength(0);
  });
});

describe('저장 전 검증 — PYTHON 출력 컬럼 (pipeline-validation.spec, #43·WD-352)', () => {
  /** 새 파이프라인에 PYTHON 스텝을 만들고 스크립트를 채운 뒤 출력 컬럼 이름들을 넣는다(출력 데이터셋은 기본값 「자동 생성」) */
  async function fillPythonStep(names: string[], extra: RequestHandler[] = []) {
    const view = await openNewEditorWithTypedStep('파이썬', 'Python', extra);
    await typeScript(view.user, 'print(1)');
    for (const [i, name] of names.entries()) {
      await view.user.click(screen.getByRole('button', { name: '출력 컬럼 추가' }));
      const input = document.querySelector<HTMLInputElement>('#python-col-name-' + i) as HTMLInputElement;
      if (name) await fill(view.user, input, name);
    }
    return view;
  }

  it('출력 컬럼명이 비어 있으면 저장이 막히고 그 행 아래에 안내하며 요청이 나가지 않는다 (#43)', async () => {
    const create = captureCreate();
    const { user } = await fillPythonStep([''], [create.handler]);
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    expect(await screen.findByText('출력 컬럼 이름을 입력하세요')).toBeInTheDocument();
    expect(document.querySelector('#python-col-name-0')).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it('형식 위반·중복·예약어 이름은 행 아래에 한국어로 안내하고 저장하지 않는다 (WD-352)', async () => {
    const create = captureCreate();
    const { user } = await fillPythonStep(['val', 'val', 'my col', 'created_at'], [create.handler]);
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    // 행마다 해당 오류가 그 입력칸에 연결돼 보인다
    expect(await screen.findByText('출력 컬럼 이름이 중복됩니다: val')).toHaveAttribute('id', 'python-col-error-1');
    expect(document.querySelector('#python-col-error-2')).toHaveTextContent(
      '컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: my col',
    );
    expect(document.querySelector('#python-col-error-3')).toHaveTextContent('시스템 예약어라 쓸 수 없는 이름입니다');
    expect(document.querySelector('#python-col-name-3')).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it('이름을 고치면 오류가 사라지고 고친 컬럼 정의로 저장된다 (WD-352)', async () => {
    const create = captureCreate(99);
    const { user } = await fillPythonStep(['val', 'val'], [create.handler]);
    await user.click(saveButton());
    expect(await screen.findByText('출력 컬럼 이름이 중복됩니다: val')).toBeInTheDocument();
    await expectNoRequest(create.calls);

    await fill(user, document.querySelector('#python-col-name-1') as HTMLElement, 'val2');
    await waitFor(() => expect(document.querySelector('#python-col-error-1')).toBeNull());
    await user.click(saveButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].pythonConfig?.outputColumns.map((c) => c.name)).toEqual(['val', 'val2']);
  });
});

describe('저장 전 검증 — AI 분류 (pipeline-validation.spec)', () => {
  it('프롬프트 없이 저장하면 「프롬프트를 입력하세요」가 보이고 요청이 나가지 않는다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('AI 분류 스텝', 'AI 분류', [create.handler]);
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    expect(await screen.findByText('프롬프트를 입력하세요')).toBeInTheDocument();
    expect(promptInput()).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it('프롬프트만 있고 출력 컬럼이 없으면 「출력 컬럼을 최소 1개 정의하세요」가 보이고 요청이 나가지 않는다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('AI 분류 스텝 2', 'AI 분류', [create.handler]);
    await fill(user, promptInput(), '데이터를 분류하세요');
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    expect(await screen.findByText('출력 컬럼을 최소 1개 정의하세요')).toBeInTheDocument();
    expect(screen.queryByText('프롬프트를 입력하세요')).toBeNull();
    await expectNoRequest(create.calls);
  });
});

describe('저장 전 검증 — API 호출 URL·페이지 크기 (pipeline-validation.spec, #44·WD-362)', () => {
  it('URL 이 비어 있으면 저장이 막히고 「URL을 입력하세요」가 보이며 요청이 나가지 않는다 (#44)', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    // 지연 로드되는 API 호출 설정이 그려질 때까지 기다린다
    await screen.findByText('기본 설정');
    await user.click(saveButton());

    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    expect(await screen.findByText('URL을 입력하세요')).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('OFFSET 페이지 크기가 범위 밖이면 입력 아래에 안내하고 저장이 막히며, 고치면 문구가 사라진다 (WD-362)', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    // URL 은 채워 URL 오류가 아닌 페이지 크기 오류로만 막히게 한다
    await fill(user, urlInput(), 'https://api.example.com/v1/data');

    // 접힌 「페이지네이션」 절을 펴고 유형 → Offset
    await user.click(screen.getByRole('button', { name: '페이지네이션' }));
    await chooseOption(user, screen.getByRole('combobox', { name: '유형' }), 'Offset');
    const pageSize = screen.getByLabelText('페이지 크기');
    expect(pageSize).toHaveValue(100);
    expect(screen.getByText('1~10000건')).toBeInTheDocument();
    await fill(user, pageSize, '-5');

    // 입력 즉시 범위 문구와 aria-invalid 표시
    expect(await screen.findByText(PAGE_SIZE_MESSAGE)).toBeInTheDocument();
    expect(pageSize).toHaveAttribute('aria-invalid', 'true');

    // 저장 시도 → 클라이언트 검증으로 차단, POST 없음
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();
    await expectNoRequest(create.calls);

    // 범위 안 값으로 고치면 문구가 사라진다
    await fill(user, pageSize, '50');
    await waitFor(() => expect(screen.queryByText(PAGE_SIZE_MESSAGE)).toBeNull());
    expect(pageSize).not.toHaveAttribute('aria-invalid', 'true');
  });
});

// ───────── pipeline-step-error-a11y.spec (WD-560) ─────────

describe('스텝 검증 오류 접근성 — 이름·스크립트 (WD-560)', () => {
  it('이름·스크립트 모두 비면 두 필드가 오류로 연결·안내되고, 이름을 입력하면 이름 오류만 지워진다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithBlankStep([create.handler]);
    const nameInput = stepNameInput();

    // 저장 전에는 오류 표시가 없다
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).not.toHaveAttribute('aria-describedby');

    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    // 이름: aria-invalid + aria-describedby → 오류 문구(재선택 때 다시 읽히지 않게 role="alert" 없음 — WD-633)
    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));
    const nameError = describedByTarget(nameInput);
    expect(nameError).toHaveTextContent('스텝 이름을 입력하세요');
    expect(nameError).not.toHaveAttribute('role', 'alert');

    // 스크립트는 포커스를 받는 실제 입력 요소(textbox)에 연결된다 — role=group 래퍼에는 달지 않는다(ARIA 1.2 미지원)
    const editor = await waitFor(() => {
      const el = scriptEditor();
      expect(el).toHaveAttribute('aria-invalid', 'true');
      return el;
    });
    expect(scriptGroup()).not.toHaveAttribute('aria-invalid');
    const scriptError = describedByTarget(editor);
    expect(scriptError).toHaveTextContent('스크립트를 입력하세요');
    expect(scriptError).not.toHaveAttribute('role', 'alert');
    await expectNoRequest(create.calls);

    // 이름을 입력하면 해당 스텝 오류가 지워져 aria-invalid·aria-describedby 가 사라진다
    await fill(user, nameInput, '추출');
    await waitFor(() => expect(nameInput).not.toHaveAttribute('aria-invalid', 'true'));
    expect(nameInput).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('스텝 이름을 입력하세요')).toBeNull();
  });

  it('스크립트만 비면 스크립트 편집기만 오류로 표시되고, 스크립트를 입력하면 오류 연결이 풀린다', async () => {
    const { user } = await openNewEditorWithBlankStep();
    await fill(user, stepNameInput(), '추출');
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    const editor = await waitFor(() => {
      const el = scriptEditor();
      expect(el).toHaveAttribute('aria-invalid', 'true');
      return el;
    });
    expect(stepNameInput()).not.toHaveAttribute('aria-invalid', 'true');
    const scriptError = describedByTarget(editor);
    expect(scriptError).toHaveTextContent('스크립트를 입력하세요');
    expect(scriptError).not.toHaveAttribute('role', 'alert');

    // 스크립트를 입력하면 오류 연결이 풀린다
    await typeScript(user, 'SELECT 1');
    await waitFor(() => expect(scriptEditor()).not.toHaveAttribute('aria-invalid', 'true'));
    expect(scriptEditor()).not.toHaveAttribute('aria-describedby');
  });

  it('이름만 비면 이름 입력만 오류로 표시된다', async () => {
    const { user } = await openNewEditorWithBlankStep();
    await typeScript(user, 'SELECT 1');
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    await waitFor(() => expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(describedByTarget(stepNameInput())).toHaveTextContent('스텝 이름을 입력하세요');
    expect(scriptEditor()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('보이는 글자가 없는 스텝 이름은 빈 이름과 같은 문구로 막고 요청을 보내지 않는다 (WD-2072)', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithBlankStep([create.handler]);
    await fill(user, stepNameInput(), '\u200b');
    await typeScript(user, 'SELECT 1');
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    await waitFor(() => expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(describedByTarget(stepNameInput())).toHaveTextContent('스텝 이름을 입력하세요');
    await expectNoRequest(create.calls);
  });

  it('보이지 않는 이름이 같은 스텝이 둘이어도 중복이 아니라 이름 없음으로 안내한다 (WD-2072)', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithBlankStep([create.handler]);
    await fill(user, stepNameInput(), '\u200b');
    await typeScript(user, 'SELECT 1');
    await clickAddStep(user);
    await waitFor(() => expect(stepNameInput()).toHaveValue(''));
    await fill(user, stepNameInput(), '\u200b');
    await typeScript(user, 'SELECT 2');
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    await waitFor(() => expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(describedByTarget(stepNameInput())).toHaveTextContent('스텝 이름을 입력하세요');
    expect(screen.queryByText(/중복됩니다/)).toBeNull();
    await expectNoRequest(create.calls);
  });

  it('글자에 섞인 폭 없는 문자는 막지 않고 입력 그대로 저장한다 (WD-2072)', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithBlankStep([create.handler]);
    await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), '집계\u200b');
    await fill(user, stepNameInput(), '추출\u200b');
    await typeScript(user, 'SELECT 1');
    await user.click(saveButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '집계\u200b', steps: [{ name: '추출\u200b' }] });
  });

  it('스크립트 칸이 없는 API 호출 스텝도 빈 이름이 오류로 연결된다', async () => {
    const { user } = await openNewEditorWithBlankStep();
    // 스텝 유형을 API 호출로 바꾼다 — 스크립트 칸이 사라진다
    await chooseType(user, 'API 호출');
    expect(screen.queryByRole('group', { name: '스크립트' })).toBeNull();

    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    await waitFor(() => expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(describedByTarget(stepNameInput())).toHaveTextContent('스텝 이름을 입력하세요');
  });

  it('오류 스텝이 선택돼 있지 않으면 저장 때 그 스텝으로 패널이 바뀌어 오류가 보인다', async () => {
    const { user } = await openNewEditorWithBlankStep();
    // 1번 스텝은 비워 두고, 2번 스텝을 추가해 올바르게 채운다 — 저장 시점 선택은 2번이다
    await clickAddStep(user);
    // 노드도 「스텝 #2」로 불리므로 패널 머리의 콜론 꼴로 좁혀 패널이 바뀐 것을 본다(WD-1049)
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #2(:|$)/));
    await fill(user, stepNameInput(), '정상 스텝');
    await typeScript(user, 'SELECT 1');

    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    // 오류가 있는 1번 스텝 패널로 바뀌고 이름 입력이 오류로 표시된다
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #1(:|$)/));
    expect(stepNameInput()).toHaveValue('');
    expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true');
  });

  it('기존 파이프라인에서 스텝을 열지 않고 저장해도 오류 스텝이 선택되고 스크립트 편집기가 오류로 표시된다', async () => {
    // 스크립트가 빈 스텝 하나 — 스텝을 선택하지 않은 채 저장하므로 스크립트 편집기 청크가 아직 로드되지 않았을 수 있다
    const put = captureRequests('put', '/pipelines/1');
    const { user } = renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: [put.handler, connectionsHandler(), ...pipelineEditorReadHandlers(1, { steps: [createStep({ id: 5, scriptContent: '' })] })],
    });
    await user.click(await screen.findByRole('button', { name: '수정' }));
    // 파이프라인 이름만 바꿔 저장 버튼을 활성화한다
    await fill(user, pipelineNameInput(), '이름 변경');
    await user.click(saveButton());
    expect(await findToast(SAVE_FAILED_TOAST)).toBeInTheDocument();

    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #1/));
    await waitFor(() => expect(scriptEditor()).toHaveAttribute('aria-invalid', 'true'));
    await expectNoRequest(put.calls);
  });
});

// ───────── pipeline-step-error-a11y.spec (WD-633 하위 설정 칸) ─────────

describe('스텝 검증 오류 접근성 — 하위 설정 칸 (WD-633)', () => {
  it('API 호출 URL 이 비면 URL 칸이 오류로 연결되고 라이브 영역이 아니며, 채우면 연결이 풀린다', async () => {
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출');
    await screen.findByText('기본 설정');
    const url = urlInput();
    expect(url).not.toHaveAttribute('aria-invalid', 'true');
    expect(url).not.toHaveAttribute('aria-describedby');

    await saveAndExpectFailureAnnouncedOnce(user);

    await waitFor(() => expect(url).toHaveAttribute('aria-invalid', 'true'));
    const urlError = describedByTarget(url);
    expect(urlError).toHaveTextContent('URL을 입력하세요');
    expect(liveRegionKind(urlError)).toBeNull();

    // URL 을 채우면 연결이 풀린다
    await fill(user, url, 'https://api.example.com/v1/data');
    await waitFor(() => expect(url).not.toHaveAttribute('aria-invalid', 'true'));
    expect(url).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('URL을 입력하세요')).toBeNull();
  });

  it('API 호출 페이지 크기가 범위 밖이면 접힌 페이지네이션 절을 다시 펴고 그 칸이 오류로 연결된다 — 입력 중 오류는 미리 그려 둔 polite 영역에 뜬다', async () => {
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출');
    await screen.findByText('기본 설정');
    // 페이지네이션 Offset(올바른 값으로 먼저 둔다)
    await setOffsetPageSize(user, '100');
    const pageSize = screen.getByLabelText('페이지 크기');
    // 입력 중 범위 오류는 polite 라이브 영역에 뜬다 — 영역은 오류가 생기기 전부터 비어 있는 채로 있어야 문구가 생길 때 읽힌다
    const sizeRegion = () => (pageSize.parentElement as HTMLElement).querySelector<HTMLElement>('[aria-live="polite"]');
    expect(sizeRegion()).not.toBeNull();
    expect(sizeRegion()).toHaveTextContent('');
    await fill(user, pageSize, '0');
    await waitFor(() => expect(sizeRegion()).toHaveTextContent(PAGE_SIZE_MESSAGE));
    expect(sizeRegion()).not.toHaveAttribute('role', 'alert');

    // 1) URL 도 비어 있다 — URL·페이지 크기 칸이 모두 오류로 연결된다
    await saveAndExpectFailureAnnouncedOnce(user);
    await waitFor(() => expect(urlInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(pageSize).toHaveAttribute('aria-invalid', 'true');

    // 2) URL 을 채우고 페이지네이션 절을 접은 채 다시 저장 — 절이 다시 펴지고 페이지 크기 칸이 오류로 연결된다
    await fill(user, urlInput(), 'https://api.example.com/v1/data');
    await user.click(screen.getByRole('button', { name: '페이지네이션' }));
    expect(screen.queryByLabelText('페이지 크기')).toBeNull();
    await user.click(saveButton());
    const reopened = await screen.findByLabelText('페이지 크기');
    await waitFor(() => expect(reopened).toHaveAttribute('aria-invalid', 'true'));
    const sizeError = describedByTarget(reopened);
    expect(sizeError).toHaveTextContent(PAGE_SIZE_MESSAGE);
    expect(liveRegionKind(sizeError)).toBe('polite');
  });

  it('저장된 연결을 찾을 수 없는 API 호출 스텝도 빈 추가 경로 칸을 보이고 오류로 연결한다', async () => {
    // 연결 99 는 선택 목록에 없다(삭제됐거나 선택할 수 없는 연결) — 경로 칸은 그대로 그려져야 한다
    const step = createStep({
      id: 9,
      name: 'API 스텝',
      scriptType: 'API_CALL',
      scriptContent: '',
      apiConnectionId: 99,
      apiConfig: { method: 'GET', dataPath: '$' },
    });
    const { user } = renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: [connectionsHandler(), ...pipelineEditorReadHandlers(1, { steps: [step] })],
    });
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await fill(user, pipelineNameInput(), '이름 변경');
    await saveAndExpectFailureAnnouncedOnce(user);

    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #1(:|$)/));
    const pathInput = await screen.findByRole('textbox', { name: /^추가 경로/ });
    await waitFor(() => expect(pathInput).toHaveAttribute('aria-invalid', 'true'));
    const pathError = describedByTarget(pathInput);
    // 연결 모드는 「추가 경로」 칸의 오류라 칸 이름의 통일 문구를 쓴다(WD-1465) — 직접 입력의 「URL을 입력하세요」와 다르다
    expect(pathError).toHaveTextContent('추가 경로를 입력하세요');
    expect(liveRegionKind(pathError)).toBeNull();
  });

  it('AI 분류 프롬프트·출력 컬럼이 비면 각 칸이 오류로 연결되고, 채울수록 다음 오류만 남는다', async () => {
    const { user } = await openNewEditorWithTypedStep('AI 스텝', 'AI 분류');
    const addColumn = () => screen.getByRole('button', { name: '컬럼 추가' });
    expect(promptInput()).not.toHaveAttribute('aria-invalid', 'true');

    // 1) 둘 다 비면 두 칸 모두 오류 문구와 연결
    await saveAndExpectFailureAnnouncedOnce(user);
    await waitFor(() => expect(promptInput()).toHaveAttribute('aria-invalid', 'true'));
    const promptError = describedByTarget(promptInput());
    expect(promptError).toHaveTextContent('프롬프트를 입력하세요');
    expect(liveRegionKind(promptError)).toBeNull();
    const columnsError = describedByTarget(addColumn());
    expect(columnsError).toHaveTextContent('출력 컬럼을 최소 1개 정의하세요');
    expect(liveRegionKind(columnsError)).toBeNull();

    // 2) 프롬프트만 채우고 다시 저장 — 프롬프트 오류는 풀리고 컬럼 오류만 남는다
    await fill(user, promptInput(), '감성을 분류하세요');
    await waitFor(() => expect(promptInput()).not.toHaveAttribute('aria-invalid', 'true'));
    await user.click(saveButton());
    expect(await screen.findByText('출력 컬럼을 최소 1개 정의하세요')).toBeInTheDocument();
    expect(screen.queryByText('프롬프트를 입력하세요')).toBeNull();

    // 3) 컬럼을 추가하고 이름을 비운 채 저장 — 그 행의 이름 칸이 오류로 연결된다
    await user.click(addColumn());
    await user.click(saveButton());
    const colName = await screen.findByLabelText('출력 컬럼명 1');
    await waitFor(() => expect(colName).toHaveAttribute('aria-invalid', 'true'));
    expect(describedByTarget(colName)).toHaveTextContent('출력 컬럼 이름을 입력하세요');
  });

  it('오류가 있는 스텝을 다시 골라도 칸별 오류 문구가 라이브 영역이 아니어서 다시 읽히지 않고 저장 실패 안내도 새로 뜨지 않는다', async () => {
    // 1번: URL 빈 API 호출 + 페이지 크기 범위 밖 / 2번: 프롬프트·출력 컬럼 빈 AI 분류 / 3번: 이름·스크립트 빈 SQL
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출');
    await screen.findByText('기본 설정');
    await setOffsetPageSize(user, '-5');
    await clickAddStep(user);
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #2(:|$)/));
    await nameAndTypeStep(user, 'AI 스텝', 'AI 분류');
    await clickAddStep(user);
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #3(:|$)/));

    // 선택된 3번에 오류가 있으므로 3번에 머문다
    await saveAndExpectFailureAnnouncedOnce(user);
    await waitFor(() => expect(stepNameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(panelTitle()).toHaveTextContent(/^스텝 #3(:|$)/);

    /** 지금 패널에 보이는 오류 문구들이 모두 라이브 영역 밖인지, 화면 어디에도 role=alert 가 없는지 확인한다 */
    async function expectErrorsNotLive(messages: string[]) {
      for (const message of messages) {
        const el = await screen.findByText(message, { exact: true });
        expect(liveRegionKind(el)).toBeNull();
      }
      expect(screen.queryAllByRole('alert')).toHaveLength(0);
    }

    // 재선택이 저장 실패 안내를 새로 띄우지 않는지 보려고, 저장 때 뜬 토스트를 걷은 뒤 다시 고른다
    const { toast } = await import('sonner');
    toast.dismiss();
    await waitFor(() => expect(screen.queryByText(SAVE_FAILED_TOAST)).toBeNull());

    // 1번 재선택 — 접혀 있던 페이지네이션 절은 오류가 있어 펴진 채로 다시 그려진다
    await selectStepNode('API 스텝');
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #1(:|$)/));
    await expectErrorsNotLive(['URL을 입력하세요']);
    // 페이지 크기 범위 오류는 입력 중에 읽히도록 polite 영역에 있다 — 이미 내용이 든 채 새로 마운트된 영역은 읽지 않는다(alert 아님)
    expect(liveRegionKind(await screen.findByText(PAGE_SIZE_MESSAGE, { exact: true }))).toBe('polite');

    // 2번 재선택
    await selectStepNode('AI 스텝');
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #2(:|$)/));
    await expectErrorsNotLive(['프롬프트를 입력하세요', '출력 컬럼을 최소 1개 정의하세요']);

    // 3번 재선택 — WD-560 의 이름·스크립트 오류도 라이브 영역이 아니다
    fireEvent.click(stepNodes()[2]);
    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #3(:|$)/));
    await expectErrorsNotLive(['스텝 이름을 입력하세요', '스크립트를 입력하세요']);

    // 재선택은 저장 실패 안내(토스트)를 새로 띄우지 않는다
    await expectNoToast();
    expect(screen.queryByText(SAVE_FAILED_TOAST)).toBeNull();
  });
});

// ───────── pipeline-step-error-a11y.spec (WD-909 직접 URL 형식) ─────────

describe('스텝 검증 오류 접근성 — 직접 URL 형식 (WD-909)', () => {
  const URL_SCHEME_MESSAGE = 'URL은 http 또는 https로 시작해야 합니다.';
  const URL_FORMAT_MESSAGE = 'URL 형식이 올바르지 않습니다.';
  const previewButton = () => screen.getByRole('button', { name: '테스트 호출' });
  const PREVIEW_OK = {
    success: true,
    rawJson: '[]',
    rows: [],
    columns: [],
    totalExtractedRows: 0,
    errorMessage: null,
    resolvedUrl: 'https://api.example.com/v1/data',
  };
  /** 테스트 호출(미리보기) 요청 붙잡기 */
  const capturePreview = () => captureRequests('post', '/pipelines/api-call/preview', () => PREVIEW_OK);

  /** URL 칸이 주어진 오류 문구로 연결됐는지, 오류 문구가 라이브 영역이 아닌지 확인한다 */
  async function expectUrlFieldError(message: string) {
    await waitFor(() => expect(urlInput()).toHaveAttribute('aria-invalid', 'true'));
    const error = describedByTarget(urlInput());
    expect(error).toHaveTextContent(message);
    expect(liveRegionKind(error)).toBeNull();
  }

  it('직접 URL 이 http/https 로 시작하지 않으면 저장이 막히고 URL 칸에 연결되며 고치면 사라진다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'ftp://x');

    await saveAndExpectFailureAnnouncedOnce(user);
    await expectUrlFieldError(URL_SCHEME_MESSAGE);
    await expectNoRequest(create.calls);

    await fill(user, urlInput(), 'https://api.example.com/v1/data');
    await waitFor(() => expect(urlInput()).not.toHaveAttribute('aria-invalid', 'true'));
    expect(urlInput()).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText(URL_SCHEME_MESSAGE)).toBeNull();
  });

  it('직접 URL 가운데 공백은 형식 오류 문구로 막힌다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'https://exa mple.com');

    await saveAndExpectFailureAnnouncedOnce(user);
    await expectUrlFieldError(URL_FORMAT_MESSAGE);
    await expectNoRequest(create.calls);
  });

  it('앞뒤 공백과 대문자 스킴이 든 정상 직접 URL 은 저장되고 payload 에는 trim 된 값이 나간다', async () => {
    const create = captureCreate();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), '  HTTPS://api.example.com/v1/data  ');

    await user.click(saveButton());
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].apiConfig?.customUrl).toBe('HTTPS://api.example.com/v1/data');
  });

  it('URL 오류가 난 스텝을 저장된 연결로 바꾸면 옛 오류가 남지 않고 path 는 그대로 저장된다', async () => {
    const create = captureCreate();
    const connections = connectionsHandler([{ id: 1, name: '공공 데이터 API', authType: 'NONE', baseUrl: 'https://api.data.go.kr' }]);
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler, connections]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'ftp://x');
    await saveAndExpectFailureAnnouncedOnce(user);
    await expectUrlFieldError(URL_SCHEME_MESSAGE);

    const modeSelect = screen.getAllByRole('combobox').find((c) => c.textContent?.includes('직접 입력')) as HTMLElement;
    await chooseOption(user, modeSelect, /공공 데이터 API/);
    await fill(user, await screen.findByPlaceholderText('/v1/data'), '/v1/data');
    await waitFor(() => expect(screen.queryByText(URL_SCHEME_MESSAGE)).toBeNull());

    await user.click(saveButton());
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const step = savedSteps(create.calls[0])[0];
    expect(step.apiConnectionId).toBe(1);
    expect(step.apiConfig?.path).toBe('/v1/data');
  });

  it('이미 잘못된 직접 URL 로 저장된 파이프라인은 이름만 고쳐 저장해도 그 스텝이 선택되고 URL 칸에 오류가 보인다', async () => {
    const step = createStep({
      id: 9,
      name: 'API 스텝',
      scriptType: 'API_CALL',
      scriptContent: '',
      apiConnectionId: null,
      apiConfig: { method: 'GET', dataPath: '$', customUrl: 'ftp://x' },
    });
    const put = captureRequests('put', '/pipelines/1');
    const { user } = renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: [put.handler, connectionsHandler(), ...pipelineEditorReadHandlers(1, { steps: [step] })],
    });
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await fill(user, pipelineNameInput(), '이름 변경');
    await saveAndExpectFailureAnnouncedOnce(user);

    await waitFor(() => expect(panelTitle()).toHaveTextContent(/^스텝 #1(:|$)/));
    await expectUrlFieldError(URL_SCHEME_MESSAGE);
    await expectNoRequest(put.calls);
  });

  it('테스트 호출은 빈 URL 이면 칸 오류로 안내하고 입력하면 지운다 — 요청도 토스트도 없다', async () => {
    const preview = capturePreview();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [preview.handler]);
    await screen.findByText('기본 설정');

    await user.click(previewButton());
    await expectUrlFieldError('URL을 입력하세요');
    expect(screen.getAllByText('URL을 입력하세요')).toHaveLength(1);
    await expectNoRequest(preview.calls);
    await expectNoToast();

    await fill(user, urlInput(), 'h');
    await waitFor(() => expect(urlInput()).not.toHaveAttribute('aria-invalid', 'true'));
    expect(urlInput()).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('URL을 입력하세요')).toBeNull();
  });

  it('테스트 호출은 형식이 틀린 URL 이면 칸 오류로 안내하고 요청·토스트 없이 입력하면 지운다', async () => {
    const preview = capturePreview();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [preview.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'ftp://x');

    await user.click(previewButton());
    await expectUrlFieldError(URL_SCHEME_MESSAGE);
    await expectNoRequest(preview.calls);
    // 토스트(sonner)는 이 화면의 알림 영역에 뜨지 않는다
    await expectNoToast();

    await fill(user, urlInput(), 'https://api.example.com/v1/data');
    await waitFor(() => expect(urlInput()).not.toHaveAttribute('aria-invalid', 'true'));
    expect(screen.queryByText(URL_SCHEME_MESSAGE)).toBeNull();
  });

  it('테스트 호출은 앞뒤 공백이 든 정상 URL 을 trim 해서 보낸다', async () => {
    const preview = capturePreview();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [preview.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), '  https://api.example.com/v1/data  ');

    await user.click(previewButton());
    await waitFor(() => expect(preview.calls).toHaveLength(1));
    expect((preview.calls[0].body as { url: string }).url).toBe('https://api.example.com/v1/data');
  });

  it('호스트 밖 공백(쿼리의 띄어쓰기)이 든 직접 URL 은 저장되고 payload 에 그대로 나간다', async () => {
    const create = captureCreate(7);
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [create.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'https://api.example.com/search?q=seoul city');

    await user.click(saveButton());
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].apiConfig?.customUrl).toBe('https://api.example.com/search?q=seoul city');
    // 저장에 성공하면 상세로 이동해 URL 칸이 사라진다 — 검증에 막히면 요청도 이동도 없다
    await waitFor(() => expect(window.location.pathname).toBe('/pipelines/7'));
  });

  it('테스트 호출 성공 뒤 잘못된 URL 로 다시 호출하면 이전 성공 결과가 사라진다', async () => {
    const preview = capturePreview();
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [preview.handler]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'https://api.example.com/v1/data');
    await user.click(previewButton());
    expect(await screen.findByText(PREVIEW_OK.resolvedUrl)).toBeInTheDocument();

    await fill(user, urlInput(), 'ftp://x');
    await user.click(previewButton());
    await expectUrlFieldError(URL_SCHEME_MESSAGE);
    expect(screen.queryByText(PREVIEW_OK.resolvedUrl)).toBeNull();
  });

  it('테스트 호출 URL 오류가 난 뒤 저장된 연결로 갔다가 직접 입력으로 돌아오면 오류가 없다', async () => {
    const connections = connectionsHandler([{ id: 1, name: '공공 데이터 API', authType: 'NONE', baseUrl: 'https://api.data.go.kr' }]);
    const { user } = await openNewEditorWithTypedStep('API 스텝', 'API 호출', [connections]);
    await screen.findByText('기본 설정');
    await fill(user, urlInput(), 'ftp://x');
    await user.click(previewButton());
    await expectUrlFieldError(URL_SCHEME_MESSAGE);

    const modeSelect = () => screen.getAllByRole('combobox').find((c) => c.textContent?.includes('직접 입력')) as HTMLElement;
    await chooseOption(user, modeSelect(), /공공 데이터 API/);
    const connectionSelect = screen.getAllByRole('combobox').find((c) => c.textContent?.includes('공공 데이터 API')) as HTMLElement;
    await chooseOption(user, connectionSelect, /^직접 입력/);

    expect(await screen.findByPlaceholderText(API_FULL_URL_PLACEHOLDER)).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(URL_SCHEME_MESSAGE)).toBeNull();
  });
});
