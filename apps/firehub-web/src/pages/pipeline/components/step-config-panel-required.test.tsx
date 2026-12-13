/**
 * 스텝 설정 패널 필수 표시 회귀 테스트 (WD-1522)
 *
 * 서버는 저장 때 이름이 비어 있는 스텝을 거부하므로 이름 칸은 필수다. 필수 표시가 없으면 어느 칸을 채워야 할지
 * 모르고, 별표가 접근 이름에 남으면 getByLabel('이름') ·WD-964 의 「별표는 aria-hidden」 약속이 깨진다.
 * 그래서 별표(라벨 안, aria-hidden)와 필수 여부(입력의 aria-required)를 함께 고정한다.
 *
 * 이 파일의 헬퍼(makeState·renderPanel)는 같은 계획의 스크립트 칸 시험(Task 2)이 그대로 덧붙여 쓴다.
 */
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import type { EditorStep, PipelineEditorState } from '../hooks/pipelineEditorReducer';
import StepConfigPanel from './StepConfigPanel';

/** 시험용 SQL 스텝 — 이름이 비어 있는 새 스텝 하나(패널이 고르는 기본 스텝) */
const sqlStep: EditorStep = {
  tempId: 's1',
  name: '',
  description: '',
  scriptType: 'SQL',
  scriptContent: '',
  outputDatasetId: null,
  inputDatasetIds: [],
  dependsOnTempIds: [],
  position: { x: 0, y: 0 },
  loadStrategy: 'REPLACE',
};

/** 편집기 상태 — 새 파이프라인 초기값에 스텝 하나(s1)를 깔고, 시험이 필요한 부분만 덮어쓴다 */
function makeState(overrides: Partial<PipelineEditorState> = {}): PipelineEditorState {
  return {
    name: '파이프라인',
    description: '',
    isActive: true,
    pipelineId: null,
    baseUpdatedAt: null,
    isDirty: false,
    validationErrors: [],
    focusRequest: null,
    selectedStepId: 's1',
    steps: [sqlStep],
    ...overrides,
  };
}

/**
 * 패널을 화면에 올린다 — 상태·보기 모드(readOnly)를 마음대로 바꿔 같은 시험을 굴린다.
 * selectedStepId 는 WD-1292 이후 패널이 state 대신 prop 으로 고르므로 상태에서 그대로 넘긴다.
 */
function renderPanel(opts: { state?: PipelineEditorState; readOnly?: boolean } = {}) {
  const state = opts.state ?? makeState();
  return renderScreen(
    <StepConfigPanel
      state={state}
      selectedStepId={state.selectedStepId}
      dispatch={() => {}}
      readOnly={opts.readOnly ?? false}
      datasets={[]}
      datasetsLoaded
    />,
  );
}

describe('스텝 설정 패널 이름 칸 필수 표시 (WD-1522)', () => {
  it('이름 칸은 필수로 표시된다 — 접근 이름은 별표 없이 정확히 「이름」, 필수는 aria-required', async () => {
    renderPanel();

    // 정확히 '이름' 으로만 찾아야 한다 — 별표가 접근 이름에 남으면 "이름 *" 로 바뀌어 여기서 못 찾는다(WD-964 회귀)
    const input = await screen.findByRole('textbox', { name: '이름' });
    expect(input).toHaveAttribute('id', 'step-name');
    // 저장이 거절되는 필수 칸이라 필수 여부를 보조기술에 알린다(native required 는 쓰지 않는다 — WD-908·928)
    expect(input).toHaveAttribute('aria-required', 'true');

    // 별표는 라벨 안에 있지만 스크린리더 접근 이름에서는 빠진다
    const label = document.querySelector('label[for="step-name"]') as HTMLElement;
    expect(label).not.toBeNull();
    expect(label.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(label.textContent).toContain('*');
  });

  it('읽기 전용(보기 모드)이면 aria-required 를 알리지 않고 별표는 남는다', async () => {
    renderPanel({ readOnly: true });

    // 잠긴 칸은 입력할 수 없으므로 필수로 알리지 않는다(WD-964 선례) — 겉모양 별표는 그대로
    const input = await screen.findByRole('textbox', { name: '이름' });
    expect(input).not.toHaveAttribute('aria-required');

    const label = document.querySelector('label[for="step-name"]') as HTMLElement;
    expect(label).not.toBeNull();
    expect(label.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(label.textContent).toContain('*');
  });
});

describe('스텝 설정 패널 스크립트 칸 필수 표시 (WD-1522)', () => {
  /**
   * 스크립트 라벨 — id 는 useId 로 매번 달라 글자 끝(`-script-label`)으로 찾는다.
   * 접근 이름이 별표 없이 「스크립트」여야 해서, 라벨에 별표가 들어가면 이 이름으로는 찾지 못한다(WD-964).
   */
  function scriptLabel(): HTMLElement {
    return document.querySelector('[id$="-script-label"]') as HTMLElement;
  }

  /**
   * 에디터 래퍼(role=group) — 패널에 role=group 이 여럿이라(의존성 래퍼 등) 접근 이름으로 고르고,
   * 라벨의 aria-labelledby 가 이 래퍼를 가리키는지도 함께 확인한다.
   */
  function scriptWrapper(): HTMLElement {
    const wrapper = screen.getByRole('group', { name: '스크립트' });
    expect(wrapper.getAttribute('aria-labelledby')).toBe(scriptLabel().id);
    return wrapper;
  }

  /** 실제 입력 요소(.cm-content) — 지연 청크의 에디터가 그려질 때까지 기다려 돌려준다 */
  async function scriptContent(wrapper: HTMLElement): Promise<HTMLElement> {
    await waitFor(() => expect(wrapper.querySelector('.cm-content')).not.toBeNull());
    return wrapper.querySelector('.cm-content') as HTMLElement;
  }

  it('스크립트 라벨은 별표를 보이고 에디터는 필수로 표시된다', async () => {
    renderPanel();

    // 라벨은 htmlFor 대상이 없어 role=group 의 aria-labelledby 로 연결된다 — 이름에 별표가 섞이지 않아야 찾힌다
    const wrapper = scriptWrapper();
    const label = scriptLabel();
    expect(label.textContent).toContain('스크립트');

    // 별표는 라벨 글자에 있지만 aria-hidden 이라 aria-labelledby 로 계산되는 접근 이름에 섞이지 않는다(WD-964)
    const mark = label.querySelector('[aria-hidden="true"]');
    expect(mark).not.toBeNull();
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(mark).toHaveTextContent('*');

    // 저장이 거절되는 필수 칸이라 실제 입력 요소에 필수를 알린다(native required 는 쓰지 않는다 — WD-908·928)
    const content = await scriptContent(wrapper);
    expect(content).toHaveAttribute('aria-required', 'true');
  });

  it('읽기 전용이면 스텝 편집기에도 aria-required 가 없다', async () => {
    renderPanel({ readOnly: true });

    // 잠긴 칸은 입력할 수 없으므로 필수로 알리지 않는다(WD-964 선례) — 겉모양 별표는 그대로
    const wrapper = scriptWrapper();
    const content = await scriptContent(wrapper);
    expect(content).not.toHaveAttribute('aria-required');

    const label = scriptLabel();
    expect(label.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(label.textContent).toContain('*');
  });

  it('원문이 가려진 스텝에는 별표·aria-required 가 없다', () => {
    // 가려진 스텝은 원문을 못 채우는 칸이라 필수가 아니다 — 편집기 대신 안내만 그리는 분기에서 확인한다
    const maskedStep: EditorStep = { ...sqlStep, scriptMasked: true };
    renderPanel({ state: makeState({ steps: [maskedStep] }) });

    const label = scriptLabel();
    expect(label).not.toBeNull();
    expect(label.textContent).toContain('스크립트');
    expect(label.textContent).not.toContain('*');
    expect(label.querySelector('[aria-hidden="true"]')).toBeNull();

    expect(screen.queryByRole('group', { name: '스크립트' })).toBeNull();
    expect(document.querySelector('.cm-content')).toBeNull();
  });
});
