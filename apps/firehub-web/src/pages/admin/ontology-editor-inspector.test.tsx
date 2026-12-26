import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));
// WD-1742: 닫힌 Select 의 목록은 문서 밖 조각에 그려져 화면 조회로는 생겼는지 알 수 없다 — 마운트된 항목 수를 값별로 센다.
// 실제 컴포넌트를 그대로 그리고 세기만 한다.
const mountedSelectItems = vi.hoisted(() => new Map<string, number>());
vi.mock('@/components/ui/select', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/select')>();
  const { createElement, useEffect } = await import('react');
  return {
    ...actual,
    SelectItem: (props: Parameters<typeof actual.SelectItem>[0]) => {
      useEffect(() => {
        mountedSelectItems.set(props.value, (mountedSelectItems.get(props.value) ?? 0) + 1);
        return () => void mountedSelectItems.set(props.value, (mountedSelectItems.get(props.value) ?? 0) - 1);
      }, [props.value]);
      return createElement(actual.SelectItem, props);
    },
  };
});

import { cytoscapeFakeState } from '@/test/cytoscapeFake';
import type { OntologyRecord } from '@/test/msw/ontologyHandlers';

import {
  createEntityTypeMutation,
  createMappingUsage,
  createOntologyGraph,
  createOntologySchema,
  createPropertyMutation,
  createRelationMutation,
  createVersionOnly,
} from '../../../e2e/factories/ontology.factory';
import { createGate, expectNoRequest, fill, sleep } from './adminShared.test-helpers';
import { expectInspectorClosed, field, openEntity, openRelation, saveChip } from './ontologyEditorTest.test-helpers';
import { captureOntologyWrite } from './ontologyTest.test-helpers';

const ET = '/api/v1/ontology/1/entity-types';
const PROP = '/api/v1/ontology/1/entity-types/4/properties';
const desc = () => screen.getByRole('textbox', { name: '설명' });
const building = (over: Partial<Parameters<typeof createEntityTypeMutation>[0]> = {}) =>
  createEntityTypeMutation({ id: 2, type: 'Building', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [], ...over });

/** WD-1730: 삭제가 성공하면 툴바 칩과 라이브 리전이 「삭제됨」을 알린다 */
async function expectDeletedStatus() {
  await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'deleted'));
  expect(screen.getByTestId('save-status-live-region')).toHaveTextContent('삭제됨');
}

describe('온톨로지 편집기 — 타입 필드 자동 저장', () => {
  it('타입 설명을 고치면 PATCH 가 그 필드만 담아 나간다', async () => {
    const patch = captureOntologyWrite('patch', `${ET}/2`, { body: building({ description: '바뀐 설명' }) });
    const { user } = await openEntity(2, [patch.handler]);
    await fill(user, desc(), '바뀐 설명');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    // PATCH 의미론상 null 도 「값 있음」이라 바뀐 필드만 보내야 한다 — toEqual 은 여분 키가 있으면 실패한다
    expect(patch.requests[0]).toEqual({ description: '바뀐 설명', expected: { description: '물리적 장소/건물' } });
  });

  it('해상도 정책 Select 를 바꾸면 즉시(디바운스 없이) 그 필드만 담아 PATCH 가 나간다', async () => {
    const patch = captureOntologyWrite('patch', `${ET}/2`, { body: building({ resolution: 'exact' }) });
    const { user } = await openEntity(2, [patch.handler]);
    await user.click(screen.getByRole('combobox', { name: '해상도 정책' }));
    await user.click(await screen.findByRole('option', { name: '정확 매칭' }));
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ resolution: 'exact', expected: { resolution: 'embedding' } });
  });

  it('타입 이름 칸은 100자에서 입력이 멈춘다(WD-1187)', async () => {
    const { user } = await openEntity(2);
    const input = field('타입 이름');
    expect(input).toHaveAttribute('maxlength', '100');
    await fill(user, input, '가'.repeat(150));
    expect((input as HTMLInputElement).value).toHaveLength(100);
  });

  it('저장 실패(500) 시 SaveStatusChip 이 error 가 되고 재시도로 saved 가 된다', async () => {
    // 실패는 시도 횟수가 아니라 스위치로 정한다 — 디바운스와 blur 가 PATCH 를 두 번 보내도 흔들리지 않게
    let failSave = true;
    let successAfterRecovery = 0;
    const handler = http.patch(`${ET}/2`, () => {
      if (failSave) return HttpResponse.json({ message: '저장 실패' }, { status: 500 });
      successAfterRecovery += 1;
      return HttpResponse.json(building({ description: '재시도로 저장됨' }));
    });
    const { user } = await openEntity(2, [handler]);
    await fill(user, desc(), '재시도로 저장됨');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    // 디바운스(400ms) 타이머가 남아 있으면 복구 뒤 그 PATCH 가 성공 횟수를 부풀린다 — 실패 구간이 끝나도록 디바운스 시간을 흘린다
    await sleep(600);
    failSave = false;
    await user.click(screen.getByTestId('save-status-retry'));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    // 복구 뒤에는 재시도 한 번만 나가야 한다 — 실패 구간의 PATCH 는 모두 500 으로 끝났다
    expect(successAfterRecovery).toBe(1);
  });

  it('인스펙터에서 편집하면 툴바 SaveStatusChip 이 저장 중 → 저장됨으로 전이한다(IMP-1 회귀 가드)', async () => {
    // 인스펙터가 훅을 따로 부르면 실제 뮤테이션과 칩이 구독하는 상태가 갈라져 칩이 영원히 idle 이다
    const gate = createGate();
    const patch = captureOntologyWrite('patch', `${ET}/2`, { body: building({ description: '느린 저장' }), gate: gate.promise });
    const { user } = await openEntity(2, [patch.handler]);
    expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument(); // idle: 시각 칩은 아직 없다
    await fill(user, desc(), '느린 저장');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saving'));
    act(() => gate.release());
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('편집 A 실패 후 편집 B 가 성공해도 A 는 서버에 없다 — 유실되지 않고 dirty 로 남아 재시도된다(C-1 회귀 가드)', async () => {
    let failType = true;
    let typeAttempts = 0;
    let typeSuccesses = 0;
    const handler = http.patch(`${ET}/2`, async ({ request }) => {
      const payload = (await request.json()) as { type?: string; description?: string };
      if (payload.type !== undefined) {
        typeAttempts += 1;
        if (failType) return HttpResponse.json({ message: '저장 실패' }, { status: 500 });
        typeSuccesses += 1;
        return HttpResponse.json(building({ type: '재시도된이름' }));
      }
      // 설명(B) 편집은 항상 성공한다
      return HttpResponse.json(building({ description: payload.description ?? '' }));
    });
    const { user } = await openEntity(2, [handler]);
    // A: 타입 이름 편집 — 실패한다
    await fill(user, field('타입 이름'), '바뀔뻔한이름');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    // 실패 PATCH 는 디바운스+blur 로 최대 2번 — 실패한 값이 저절로 계속 재전송되면 여기서 잡힌다
    expect(typeAttempts).toBeLessThanOrEqual(2);
    // B: 설명 편집 — 성공한다. 저장 안 된 A 가 있으니 「저장됨」이 아니다 (WD-1734)
    await fill(user, desc(), 'B는 성공');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    // A 가 조용히 버려지지 않았다면 포커스했다 벗어나는 것만으로 재전송돼야 한다(committed 가 요청 성공 전에 확정되면 스킵된다)
    failType = false;
    await user.click(field('타입 이름'));
    await user.tab();
    await waitFor(() => expect(typeSuccesses).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    // 리네임 뒤에도 화면이 살아 있고 아웃라인 관계가 새 이름으로 갱신된다(C-2)
    expect(screen.getByTestId('schema-graph')).toBeInTheDocument();
    expect(screen.getByTestId('outline-entity-2')).toHaveTextContent('재시도된이름');
    expect(screen.getByTestId('outline-relation-4')).toHaveTextContent('재시도된이름 → HAS_EQUIPMENT → Equipment');
  });

  it('타입 이름을 바꾸면 캐시의 관계 subject/object 도 새 이름으로 갱신된다(C-2 회귀 가드)', async () => {
    const patch = captureOntologyWrite('patch', `${ET}/3`, {
      body: createEntityTypeMutation({ id: 3, type: '원인유형', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
    });
    const { user } = await openEntity(3, [patch.handler]);
    await fill(user, field('타입 이름'), '원인유형');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.getByTestId('schema-graph')).toBeInTheDocument();
    expect(screen.getByTestId('outline-entity-3')).toHaveTextContent('원인유형');
    // CAUSED_BY(id=2)는 Cause(id=3)가 목적어인 관계
    expect(screen.getByTestId('outline-relation-2')).toHaveTextContent('Incident → CAUSED_BY → 원인유형');
    // 리매핑은 「옛 이름과 일치하는 것만」 건드린다
    expect(screen.getByTestId('outline-relation-4')).toHaveTextContent('Building → HAS_EQUIPMENT → Equipment');
  });

  it('이미 존재하는 타입 이름으로 리네임을 시도하면 API 호출 없이 로컬에서 막힌다', async () => {
    const patch = captureOntologyWrite('patch', `${ET}/3`, { body: createEntityTypeMutation({ id: 3, type: 'Building', description: '', naming: '', resolution: 'embedding', properties: [] }) });
    const { user } = await openEntity(3, [patch.handler]);
    await fill(user, field('타입 이름'), 'Building'); // 이미 존재하는 타입(id=2)
    await user.tab();
    expect(await screen.findByText('이미 존재하는 타입입니다: Building')).toBeInTheDocument();
    expect(field('타입 이름')).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(patch.requests, 600);
    // 차단된 리네임이 부분 적용되지 않는다
    expect(screen.getByTestId('outline-entity-3')).toHaveTextContent('Cause');
  });

  it('겹친 커밋이 모두 실패해도, 그중 한 값을 다시 입력하면 조용히 스킵되지 않고 재전송된다(N-2 회귀 가드)', async () => {
    // X 가 응답 전인 상태에서 Y 가 시작되도록 요청마다 게이트를 둔다 — 실제 네트워크 타이밍에 기대지 않는다
    const gates: Array<() => void> = [];
    const payloads: string[] = [];
    const handler = http.patch(`${ET}/2`, async ({ request }) => {
      const payload = (await request.json()) as { description?: string };
      payloads.push(payload.description ?? '');
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json({ message: '저장 실패' }, { status: 500 });
    });
    const { user } = await openEntity(2, [handler]);
    await fill(user, desc(), 'X값');
    await user.tab();
    await waitFor(() => expect(payloads).toHaveLength(1));
    // Y: X 가 진행 중인 상태에서 커밋 — 낙관적 갱신 덕에 X 와 다른 값이라 즉시 나간다
    await fill(user, desc(), 'Y값');
    await user.tab();
    await waitFor(() => expect(payloads).toHaveLength(2));
    expect(payloads).toEqual(['X값', 'Y값']);
    // 되돌림은 값 동일성으로 판단되지 시간 순서로 판단되지 않는다
    act(() => gates.forEach((release) => release()));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    // X 를 정확히 다시 입력 — 수정 전이었다면 committed 가 X 로 잘못 돌아가 있어 이 blur 가 「변경 없음」으로 조기 반환된다
    await fill(user, desc(), 'X값');
    await user.tab();
    await waitFor(() => expect(payloads).toHaveLength(3));
    expect(payloads[2]).toBe('X값');
    act(() => gates.forEach((release) => release()));
  });

  it('앞뒤 공백이 있는 타입 이름을 저장하면 trim 된 값이 화면에도 반영되고 더 이상 dirty 로 남지 않는다(N-1 회귀 가드)', async () => {
    const patch = captureOntologyWrite('patch', `${ET}/2`, { body: building({ type: '새건물' }) });
    const { user } = await openEntity(2, [patch.handler]);
    await fill(user, field('타입 이름'), '  새건물  ');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ type: '새건물', expected: { type: 'Building' } }); // trim 된 값으로 전송
    await waitFor(() => expect(field('타입 이름')).toHaveValue('새건물')); // 화면 draft 도 정리된다
    // 값 변경 없이 포커스했다 벗어나면 재전송되지 않는다 — draft===committed 이므로 dirty 가 아니다(디바운스 시간까지 감안)
    await user.click(field('타입 이름'));
    await user.tab();
    await sleep(600);
    expect(patch.requests).toHaveLength(1);
  });

  it('기존 타입 편집 폼의 타입 이름은 필수 표시(*)와 aria-required 가 있고 선택 칸은 없다(WD-1214)', async () => {
    await openEntity(1);
    expect(document.querySelector('label[for="entity-type-1"]')).toHaveTextContent(/^타입 이름\s*\*$/);
    expect(document.querySelector('#entity-type-1')).toHaveAttribute('aria-required', 'true');
    // 별표는 aria-hidden 이라 접근 이름은 「타입 이름」 그대로다
    expect(field('타입 이름')).toHaveAttribute('id', 'entity-type-1');
    for (const id of ['entity-description-1', 'entity-naming-1']) {
      expect(document.querySelector(`#${id}`)).not.toHaveAttribute('aria-required', 'true');
      expect(document.querySelector(`label[for="${id}"]`)).not.toHaveTextContent('*');
    }
    expect(document.querySelector('#entity-resolution-label-1')).not.toHaveTextContent('*');
  });
});

describe('온톨로지 편집기 — 탭 왕복 때 편집 패널은 다음 페인트 뒤에 붙는다(WD-1741)', () => {
  // 단언이 중간에 실패해도 가짜 rAF 가 다음 시험으로 새지 않게 한다
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 타입을 고른 채 그래프 탐색으로 나간 뒤, 프레임을 붙잡고 지식 모델 탭으로 돌아온다 */
  async function returnWithHeldFrames() {
    const { user } = await openEntity(2);
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(screen.queryByTestId('entity-inspector')).not.toBeInTheDocument());
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 0;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.set(++nextId, cb);
      return nextId;
    });
    const caf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
    await user.click(screen.getByRole('tab', { name: '지식 모델' }));
    /** 붙잡은 프레임을 돌리고 뒤따르는 타이머까지 흘린 뒤 원래 rAF 로 되돌린다 */
    const release = async () => {
      const pending = [...frames.values()];
      frames.clear();
      raf.mockRestore();
      caf.mockRestore();
      await act(async () => {
        pending.forEach((cb) => cb(performance.now()));
        await sleep(20);
      });
    };
    return { user, release };
  }

  it('탭은 곧바로 바뀌고 자리 표시를 보인 뒤 고른 타입의 편집 패널이 붙는다', async () => {
    const { release } = await returnWithHeldFrames();
    expect(screen.getByRole('tab', { name: '지식 모델' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('model-inspector-restoring')).toBeInTheDocument();
    expect(screen.queryByTestId('entity-inspector')).not.toBeInTheDocument();
    // 이미 고른 상태이므로 자리 표시를 보이는 동안에도 패널은 열려 있다
    expect(screen.getByTestId('model-inspector')).not.toHaveClass('hidden');
    await release();
    expect(await screen.findByTestId('entity-inspector')).toBeInTheDocument();
    expect(field('타입 이름')).toHaveValue('Building');
    expect(screen.queryByTestId('model-inspector-restoring')).not.toBeInTheDocument();
  });

  it('붙기 전에 다시 그래프 탐색으로 나가면 늦은 예약이 편집 패널을 붙이지 않는다', async () => {
    const { user, release } = await returnWithHeldFrames();
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await release();
    expect(screen.getByRole('tab', { name: '그래프 탐색' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('entity-inspector')).not.toBeInTheDocument();
    expect(screen.queryByTestId('model-inspector-restoring')).not.toBeInTheDocument();
  });
});

describe('온톨로지 편집기 — 속성 CRUD', () => {
  const row = () => screen.getByTestId('property-row-1');
  const confirmDelete = async (user: Awaited<ReturnType<typeof openEntity>>['user']) =>
    user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

  it('속성 추가/수정/삭제가 각각 올바른 요소 엔드포인트로 나가고 삭제한 행은 화면에서도 사라진다', async () => {
    const add = captureOntologyWrite('post', PROP, { body: createPropertyMutation({ id: 2, name: '진화시간', description: '', dataType: 'number', unit: '분' }) });
    const update = captureOntologyWrite('patch', `${PROP}/1`, {
      body: createPropertyMutation({ id: 1, name: '피해액수정', description: '추정 재산 피해액(원)', dataType: 'number', unit: '원' }),
    });
    const del = captureOntologyWrite('delete', `${PROP}/1`, { body: createVersionOnly() });
    const { user } = await openEntity(4, [add.handler, update.handler, del.handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    await fill(user, screen.getByLabelText('새 속성 단위'), '분');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() => expect(add.requests).toHaveLength(1));
    expect(add.requests[0]).toEqual({ name: '진화시간', description: '', dataType: 'text', unit: '분' });
    // WD-1693: 성공 경로에서는 인라인 오류가 남지 않고 입력칸이 비워진다(실패 사유 노출 회귀 가드).
    // 요청 기록은 핸들러 진입 시점이라 응답 처리보다 먼저 성립할 수 있다 — 단언을 waitFor 로 감싼다.
    await waitFor(() => {
      expect(document.getElementById('new-property-error')).not.toBeInTheDocument();
      expect(screen.getByLabelText('새 속성 이름')).toHaveValue('');
    });

    await fill(user, within(row()).getByLabelText('Damage.피해액 속성 이름'), '피해액수정');
    await user.tab();
    await waitFor(() => expect(update.requests).toHaveLength(1));
    expect(update.requests[0]).toEqual({ name: '피해액수정', expected: { name: '피해액' } });

    await user.click(await within(row()).findByLabelText('Damage.피해액수정 속성 삭제'));
    // #419 — 속성 삭제도 확인 다이얼로그를 거친 뒤에만 요청이 나간다 — 창이 뜬 뒤 늦게 나가는 요청까지 본다(동기 0건 단언은 늦은 요청을 놓친다)
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await expectNoRequest(del.requests);
    await confirmDelete(user);
    await waitFor(() => expect(del.requests).toHaveLength(1));
    // 요청이 나간 것만으로는 캐시가 properties 에서 걸러냈는지 증명하지 않는다(M-1)
    await waitFor(() => expect(screen.queryByTestId('property-row-1')).not.toBeInTheDocument());
    await expectDeletedStatus();
  });

  it('속성 삭제 버튼은 확인 창을 여는 버튼으로 알려지고, 취소 뒤 다시 열 수 있다(WD-1742)', async () => {
    const { user } = await openEntity(4);
    const button = within(screen.getByTestId('property-row-1')).getByRole('button', { name: 'Damage.피해액 속성 삭제' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    const dialog = await screen.findByRole('alertdialog');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await user.click(button);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('자료형 칸은 초점을 받기 전에는 목록을 만들지 않지만 값은 보인다(WD-1742)', async () => {
    const { user } = await openEntity(4);
    const trigger = within(screen.getByTestId('property-row-1')).getByRole('combobox', { name: 'Damage.피해액 속성 타입' });
    expect(trigger).toHaveTextContent('number');
    // 아래 「새 속성」 폼의 목록만 있다 — 속성 행의 목록은 아직 없다
    expect(mountedSelectItems.get('date')).toBe(1);
    act(() => trigger.focus());
    await waitFor(() => expect(mountedSelectItems.get('date')).toBe(2));
    await user.click(trigger);
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['text', 'number', 'date']);
  });

  it('속성을 추가해도 캔버스 요소를 다시 만들지 않고, 타입 이름을 바꾸면 다시 만든다(WD-1742)', async () => {
    const add = captureOntologyWrite('post', PROP, { body: createPropertyMutation({ id: 2, name: '진화시간', description: '', dataType: 'text', unit: '' }) });
    const rename = captureOntologyWrite('patch', `${ET}/4`, {
      body: createEntityTypeMutation({ id: 4, type: '피해', description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] }),
    });
    cytoscapeFakeState.added.length = 0;
    const { user } = await openEntity(4, [add.handler, rename.handler]);
    // 캔버스 첫 채우기는 다음 페인트 뒤로 미뤄진다 — 끝난 뒤의 호출 수를 기준으로 삼는다
    await waitFor(() => expect(cytoscapeFakeState.added.length).toBeGreaterThan(0));
    await sleep(100);
    const before = cytoscapeFakeState.added.length;

    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    expect(await screen.findByTestId('property-row-2')).toBeInTheDocument();
    await sleep(100); // 미뤄진 캔버스 작업(rAF → setTimeout)이 있다면 돌 시간
    expect(cytoscapeFakeState.added.length).toBe(before);

    await fill(user, field('타입 이름'), '피해');
    await user.tab();
    await waitFor(() => expect(screen.getByTestId('outline-entity-4')).toHaveTextContent('피해'));
    await waitFor(() => expect(cytoscapeFakeState.added.length).toBeGreaterThan(before));
  });

  it('나눠 그리기가 끝난 뒤 추가한 속성은 빈 자리 상자를 거치지 않고 바로 나타난다(WD-1742)', async () => {
    // 16개 = 처음 8개의 두 배 — 다 그린 뒤 표시 수를 고정하지 않으면 17번째 행이 한 박자 늦게 나온다
    const properties = Array.from({ length: 16 }, (_, i) => ({
      id: 100 + i,
      name: `속성${i + 1}`,
      description: '',
      dataType: 'text' as const,
      unit: null,
    }));
    const base = createOntologySchema();
    const schema = { ...base, entities: base.entities.map((e) => (e.id === 4 ? { ...e, properties } : e)) };
    const add = captureOntologyWrite('post', PROP, { body: createPropertyMutation({ id: 200, name: '진화시간', description: '', dataType: 'text', unit: null }) });
    const { user } = await openEntity(4, [add.handler], { schemas: { 1: schema } });
    await waitFor(() => expect(screen.getAllByTestId(/^property-row-/)).toHaveLength(16));
    let sawPlaceholder = false;
    const observer = new MutationObserver(() => {
      sawPlaceholder ||= screen.queryByTestId('property-rows-placeholder') !== null;
    });
    observer.observe(document.body, { childList: true, subtree: true });

    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    expect(await screen.findByTestId('property-row-200')).toBeInTheDocument();
    observer.disconnect();
    expect(sawPlaceholder).toBe(false);
  });

  it('「속성 추가」를 연타해도 두 번째 클릭은 요청을 보내지 않는다(이중 제출 가드)', async () => {
    // 로컬 중복 검사로는 연타를 막지 못한다 — 두 번째 클릭 시점엔 첫 응답이 캐시를 갱신하기 전이라 검증을 통과한다
    const gate = createGate();
    const add = captureOntologyWrite('post', PROP, {
      body: createPropertyMutation({ id: 2, name: '진화시간', description: '', dataType: 'text', unit: null }),
      gate: gate.promise,
    });
    const { user } = await openEntity(4, [add.handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    const addButton = screen.getByRole('button', { name: 'Damage 속성 추가' });
    await user.click(addButton);
    // 진행 중 잠금은 aria-disabled 다(WD-1988) — 네이티브 disabled 는 초점을 빼앗는다
    await waitFor(() => expect(addButton).toHaveAttribute('aria-disabled', 'true'));
    await user.click(addButton);
    act(() => gate.release());
    await waitFor(() => expect(addButton).not.toHaveAttribute('aria-disabled'));
    expect(add.requests).toHaveLength(1);
  });

  it('속성 단위를 비우면 unit: ""가 나간다(null 아님)', async () => {
    const patch = captureOntologyWrite('patch', `${PROP}/1`, { body: createPropertyMutation({ id: 1, name: '피해액', description: '추정 재산 피해액(원)', dataType: 'number', unit: null }) });
    const { user } = await openEntity(4, [patch.handler]);
    await fill(user, within(row()).getByLabelText('Damage.피해액 속성 단위'), '');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    // null 이면 PATCH 의미론상 「변경 없음」이라 서버가 지우지 않는다 — 반드시 빈 문자열이어야 한다
    expect(patch.requests[0]).toEqual({ unit: '', expected: { unit: '원' } });
  });

  it('예약어 속성명은 API 호출 없이 로컬에서 차단되고 aria-invalid + aria-describedby 가 붙는다', async () => {
    const patch = captureOntologyWrite('patch', `${PROP}/1`, { body: createPropertyMutation({ id: 1, name: 'type', description: '', dataType: 'number', unit: null }) });
    const { user } = await openEntity(4, [patch.handler]);
    const input = within(row()).getByLabelText('Damage.피해액 속성 이름');
    await fill(user, input, 'type'); // Neo4j 예약 필드
    await user.tab();
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent('예약어');
    await expectNoRequest(patch.requests, 600);
  });

  /** 피해(id 4)의 첫 속성 이름이 예약어(ontologyId)인 채 저장돼 있는 스키마로 연다 — savedName 은 PATCH 응답의 이름 */
  async function openReserved(savedName: string) {
    const schema = createOntologySchema();
    schema.entities.find((e) => e.id === 4)!.properties[0].name = 'ontologyId';
    const patch = captureOntologyWrite('patch', `${PROP}/1`, { body: createPropertyMutation({ id: 1, name: savedName, description: '설명', dataType: 'number', unit: '원' }) });
    return { patch, ...(await openEntity(4, [patch.handler], { schemas: { 1: schema } })) };
  }

  // WD-1879: 예약 전에 저장된 이름은 오류가 아니지만 값이 버려지므로 행에 안내를 보이고, 이름을 바꾸면 사라진다.
  it('예약 이름으로 저장돼 있던 속성은 저장을 막지 않는 안내를 보인다', async () => {
    const { patch, user } = await openReserved('ontologyId');
    const input = within(row()).getByLabelText('Damage.ontologyId 속성 이름');
    expect(input).toHaveAccessibleDescription(/값이 적재되지 않습니다/);
    expect(input).not.toHaveAttribute('aria-invalid');
    // 이름이 아닌 칸의 저장은 그대로 나간다
    await fill(user, within(row()).getByLabelText('Damage.ontologyId 속성 단위'), '천원');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
  });

  it('예약 이름 속성의 이름을 바꿔 저장하면 안내가 사라진다', async () => {
    const { patch, user } = await openReserved('피해코드');
    await fill(user, within(row()).getByLabelText('Damage.ontologyId 속성 이름'), '피해코드');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    await waitFor(() => expect(within(row()).queryByText(/값이 적재되지 않습니다/)).not.toBeInTheDocument());
  });

  it('예약 이름이 아닌 속성에는 안내가 없다', async () => {
    await openEntity(4);
    expect(within(row()).queryByText(/값이 적재되지 않습니다/)).not.toBeInTheDocument();
  });

  // WD-1879: ontologyId 는 노드의 소속 온톨로지 필드라 속성으로 만들면 덮어쓴다 — 추가 폼도 저장 전에 막는다.
  it('예약 이름 ontologyId 속성 추가는 저장 요청 없이 안내한다', async () => {
    const add = captureOntologyWrite('post', PROP, { body: createPropertyMutation({ id: 2, name: 'ontologyId', description: '', dataType: 'text', unit: null }) });
    const { user } = await openEntity(4, [add.handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), 'ontologyId');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('예약어');
    expect(alert).toHaveTextContent('ontologyId');
    await expectNoRequest(add.requests);
  });

  it('새 속성을 이름 없이 추가하려 하면 API 호출 없이 로컬에서 막히고 aria-invalid 가 붙는다', async () => {
    const add = captureOntologyWrite('post', PROP, { body: createPropertyMutation({ id: 2, name: '', description: '', dataType: 'text', unit: null }) });
    const { user } = await openEntity(4, [add.handler]);
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    const input = screen.getByLabelText('새 속성 이름');
    expect(await screen.findByText('속성명을 입력하세요')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errorId = input.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)).toHaveTextContent('속성명을 입력하세요');
    await expectNoRequest(add.requests);
  });

  it('속성 추가가 서버 400 으로 거절되면 서버 사유가 입력칸 아래 role="alert" 로 남는다(WD-1693)', async () => {
    const handler = http.post(PROP, () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message: '중복된 속성명(Incident): B전용속성2' }, { status: 400 }),
    );
    const { user } = await openEntity(4, [handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), 'B전용속성2');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() =>
      expect(document.getElementById('new-property-error')).toHaveTextContent('중복된 속성명(Incident): B전용속성2'),
    );
    expect(screen.getByLabelText('새 속성 이름')).toHaveValue('B전용속성2'); // 입력값은 지우지 않는다
    expect(screen.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'error');
  });

  it('속성 추가가 서버 500 으로 실패해도 서버 사유가 role="alert" 로 남는다(WD-1693)', async () => {
    const handler = http.post(PROP, () =>
      HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '속성 저장 중 오류가 발생했습니다' }, { status: 500 }),
    );
    const { user } = await openEntity(4, [handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '서버오류속성');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() =>
      expect(document.getElementById('new-property-error')).toHaveTextContent('속성 저장 중 오류가 발생했습니다'),
    );
    expect(screen.getByLabelText('새 속성 이름')).toHaveValue('서버오류속성');
    expect(screen.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'error');
  });

  it('속성 추가가 네트워크 오류로 끊겨도 인라인에 실패 안내가 남는다(WD-1693)', async () => {
    const handler = http.post(PROP, () => HttpResponse.error());
    const { user } = await openEntity(4, [handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '끊긴요청속성');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    // 응답 본문이 없으니 호출부 폴백 문구가 그대로 인라인으로 노출된다
    await waitFor(() => expect(document.getElementById('new-property-error')).toHaveTextContent('저장에 실패했습니다.'));
    // 이름 탓이 아닐 수 있는 서버 실패는 이름 칸 아래가 아니라 폼 맨 아래에 보인다(WD-1780)
    expect(screen.getByTestId('add-property-form').lastElementChild).toBe(document.getElementById('new-property-error'));
    expect(screen.getByLabelText('새 속성 이름')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('새 속성 이름')).toHaveValue('끊긴요청속성');
  });

  it('칩 「재시도」로 성공하면 인라인 오류와 입력값이 함께 정리된다(WD-1693)', async () => {
    // 실패는 시도 횟수가 아니라 스위치로 정한다 — 재시도가 실제로 성공하는 경로를 한 번에 잡는다
    let fail = true;
    const handler = http.post(PROP, () => {
      if (fail) {
        return HttpResponse.json({ status: 400, error: 'Bad Request', message: '중복된 속성명(Incident): 재시도속성' }, { status: 400 });
      }
      return HttpResponse.json(createPropertyMutation({ id: 2, name: '재시도속성', description: '', dataType: 'text', unit: null }));
    });
    const { user } = await openEntity(4, [handler]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '재시도속성');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() =>
      expect(document.getElementById('new-property-error')).toHaveTextContent('중복된 속성명(Incident): 재시도속성'),
    );
    expect(screen.getByLabelText('새 속성 이름')).toHaveValue('재시도속성');
    expect(screen.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'error');

    fail = false;
    await user.click(screen.getByTestId('save-status-retry'));
    // 성공하면 「저장됨」 칩과 함께 인라인 오류·남아 있던 입력값도 없어진다 —
    // 칩만 성공으로 바뀌고 사유가 그대로 남는 자기모순 상태를 막는 회귀 가드
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await waitFor(() => {
      expect(document.getElementById('new-property-error')).not.toBeInTheDocument();
      expect(screen.getByLabelText('새 속성 이름')).toHaveValue('');
    });
  });

  it('재시도 전에 칸을 고쳐 두면 재시도 성공 때도 그 입력값이 남는다(리뷰 후속 #2155 회귀 가드)', async () => {
    // 칩 「재시도」는 실패 당시의 요청을 다시 보낸다 — 그 성공이 지금 입력까지 지우면 안 된다.
    // 두 갈래를 한 시험에 넣는다: ① 이름(제보된 칸) — 폼 보존만, 이름 onChange 가 인라인 오류를 미리
    // 지워 오류 단언이 공허해지기 때문이다. ② 설명 — 오류가 남아 있는 상태라 재시도 성공의 오류 해제까지
    // 실 단언으로 검증한다.
    let fail = true;
    const sent: string[] = [];
    const handler = http.post(PROP, async ({ request }) => {
      const payload = (await request.json()) as { name: string; description: string };
      sent.push(payload.name);
      if (fail) {
        return HttpResponse.json(
          { status: 400, error: 'Bad Request', message: `중복된 속성명(Incident): ${payload.name}` },
          { status: 400 },
        );
      }
      return HttpResponse.json(createPropertyMutation({ id: 2, name: payload.name, description: payload.description, dataType: 'text', unit: null }));
    });
    const { user } = await openEntity(4, [handler]);
    const nameInput = screen.getByLabelText('새 속성 이름');
    const descInput = screen.getByLabelText('새 속성 설명');

    // ① 이름을 고쳐 두고 재시도 — 옛 이름 요청이 성공해도 고친 이름이 남는다
    await fill(user, nameInput, '옛이름속성');
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() => expect(document.getElementById('new-property-error')).toHaveTextContent('중복된 속성명(Incident): 옛이름속성'));
    await fill(user, nameInput, '고쳐쓴속성'); // 이름 onChange 가 인라인 오류를 지운다(이름 전용 의도된 동작)
    fail = false;
    await user.click(screen.getByTestId('save-status-retry'));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    // 재시도는 옛 요청(옛이름속성)을 다시 보냈고, 그 성공이 고쳐 쓴 이름을 지우지 않았다
    expect(sent).toEqual(['옛이름속성', '옛이름속성']);
    expect(nameInput).toHaveValue('고쳐쓴속성');

    // ② 설명을 고쳐 두고 재시도 — 이름과 달리 설명 onChange 는 오류를 지우지 않으므로, 재시도 성공이
    //    오류를 실제로 지우는지와 입력값 보존을 한 번에 검증한다
    await fill(user, descInput, '실패하던설명');
    fail = true;
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    await waitFor(() => expect(document.getElementById('new-property-error')).toHaveTextContent('중복된 속성명(Incident): 고쳐쓴속성'));
    await fill(user, descInput, '고쳐둔설명');
    expect(document.getElementById('new-property-error')).toBeInTheDocument(); // 재시도 전에도 오류가 남아 있어야 단언이 공허하지 않다
    fail = false;
    await user.click(screen.getByTestId('save-status-retry'));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await waitFor(() => expect(document.getElementById('new-property-error')).not.toBeInTheDocument());
    expect(descInput).toHaveValue('고쳐둔설명');
    expect(nameInput).toHaveValue('고쳐쓴속성');
    expect(sent).toEqual(['옛이름속성', '옛이름속성', '고쳐쓴속성', '고쳐쓴속성']);
  });

  it('다른 폼의 저장 실패(타입 설명 500)에는 속성 인라인 오류가 생기지 않는다(WD-1693)', async () => {
    const handler = http.patch(`${ET}/2`, () => HttpResponse.json({ message: '저장 실패' }, { status: 500 }));
    const { user } = await openEntity(2, [handler]);
    await fill(user, desc(), '실패하는 설명');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    // 인라인 오류는 속성 추가 폼이 넘긴 feedback 에만 붙는다 — 다른 뮤테이션의 실패가 새치기하지 않는다
    expect(document.getElementById('new-property-error')).not.toBeInTheDocument();
  });
});

describe('온톨로지 편집기 — 타입 삭제', () => {
  it('화면이 inert 로 가려져 있으면 Delete·Backspace 를 무시하고, 풀리면 Delete 에 확인 창이 뜬다 (WD-1786)', async () => {
    const del = captureOntologyWrite('delete', `${ET}/2`, { body: { schemaVersion: 2, deletedRelationIds: [] } });
    const { container } = await openEntity(2, [del.handler]);
    // 캔버스를 누른 상태처럼 초점을 body 에 두고, AI 전체 화면이 본문을 가린 상태를 흉내 낸다
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(document.activeElement).toBe(document.body);
    container.setAttribute('inert', '');
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      act(() => void document.body.dispatchEvent(event));
      return event;
    };
    expect(press('Delete').defaultPrevented).toBe(false);
    expect(press('Backspace').defaultPrevented).toBe(false);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expectNoRequest(del.requests);

    container.removeAttribute('inert');
    expect(press('Delete').defaultPrevented).toBe(true);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('타입 삭제 확인 후 DELETE 가 나가고 그 타입과 참조 관계가 아웃라인에서 함께 사라진다(초점 복귀는 E2E)', async () => {
    // Building(id=2)은 OCCURRED_AT(id=1)·HAS_EQUIPMENT(id=4)의 끝점이다
    const del = captureOntologyWrite('delete', `${ET}/2`, { body: { schemaVersion: 2, deletedRelationIds: [1, 4] } });
    const { user } = await openEntity(2, [del.handler]);
    await user.click(screen.getByTestId('entity-delete-trigger'));
    const affected = screen.getByTestId('delete-type-affected-relations');
    expect(affected).toHaveTextContent('함께 삭제되는 관계 2개');
    expect(affected).toHaveTextContent('Incident → OCCURRED_AT → Building');
    expect(affected).toHaveTextContent('Building → HAS_EQUIPMENT → Equipment');
    expect(screen.getByTestId('entity-delete-confirm')).toHaveAttribute('data-variant', 'destructive'); // WD-13
    await user.click(screen.getByTestId('entity-delete-confirm'));
    // 삭제 성공 → 선택이 비워지고 편집 패널이 숨는다(WD-1961)
    await waitFor(() => expectInspectorClosed());
    await waitFor(() => expect(del.requests).toHaveLength(1));
    expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('outline-relation-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('outline-relation-4')).not.toBeInTheDocument();
    // 삭제와 무관한 관계(id=2)는 남는다 — 필터가 과도하게 지우지 않았는지
    expect(screen.getByTestId('outline-relation-2')).toBeInTheDocument();
    await expectDeletedStatus();
  });

  it('적재된 노드가 있으면 확인 창이 그 수를 알리고, 그래프를 못 받으면 확인하지 못했다고 알린다(WD-1646)', async () => {
    // Building(id=2) 노드 2개 + 접두어만 비슷한 '21:' 노드는 세지 않는다
    const graph = createOntologyGraph({
      nodes: [
        { key: '2:a', type: 'Building', name: 'a', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: '2:b', type: 'Building', name: 'b', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
        { key: '21:c', type: 'Other', name: 'c', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 },
      ],
      edges: [],
    });
    const { user } = await openEntity(2, [], { graph });
    await user.click(screen.getByTestId('entity-delete-trigger'));
    expect(await screen.findByText('적재된 노드 2개도 함께 삭제됩니다')).toBeInTheDocument();
  });

  it('그래프 조회가 실패하면 확인 창은 「확인하지 못했습니다」 를 보이고 삭제 버튼은 활성이다(WD-1646)', async () => {
    const { user } = await openEntity(2, [], { graph: { status: 403, body: { message: '읽기 제한' } } });
    await user.click(screen.getByTestId('entity-delete-trigger'));
    expect(await screen.findByText('적재된 노드를 확인하지 못했습니다')).toBeInTheDocument();
    expect(screen.getByTestId('entity-delete-confirm')).toBeEnabled();
  });

  it('active 온톨로지의 마지막 엔티티 타입은 삭제 트리거가 비활성화되고 이유가 화면에 보인다', async () => {
    // 서버는 마지막 타입 삭제를 400 으로 거부한다 — 로컬이 모르면 그 서버 문구가 정상 경로에 노출된다
    const only = createOntologySchema({
      entities: [{ id: 1, type: 'Incident', description: '사건/이벤트', naming: '문서마다 고유', resolution: 'exact', properties: [] }],
      relations: [],
    });
    await openEntity(1, [], { schemas: { 1: only, 2: createOntologySchema() } });
    expect(screen.getByTestId('entity-delete-trigger')).toBeDisabled();
    // disabled 버튼은 hover 툴팁이 안 뜨므로 이유를 눈에 보이는 텍스트로 렌더한다(N-2)
    expect(screen.getByTestId('entity-delete-disabled-reason')).toHaveTextContent('활성 지식 모델은 엔티티 타입이 최소 1개 있어야 합니다.');
  });
});

describe('온톨로지 편집기 — 관계 편집·삭제', () => {
  const REL = '/api/v1/ontology/1/relations';
  const happened = (description: string) =>
    createRelationMutation({ id: 1, subject: 'Incident', relation: 'HAPPENED_AT', object: 'Building', description, subjectTypeId: 1, objectTypeId: 2 });

  it('관계명·설명 수정이 PATCH 로 나가고 끝점은 담기지 않는다', async () => {
    // 응답이 관계명 PATCH 의 결과이므로 설명은 원래 값 그대로다(같은 값으로 응답하면 뒤 입력이 「변경 없음」이 된다)
    const patch = captureOntologyWrite('patch', `${REL}/1`, { body: happened('사건이 발생한 장소') });
    const { user } = await openRelation(1, [patch.handler]);
    await fill(user, field('관계명'), 'HAPPENED_AT');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    // 관계명만 실린다 — description 은 물론 끝점도 절대 담기지 않는다(끝점은 수정 대상이 아니다)
    expect(patch.requests[0]).toEqual({ relation: 'HAPPENED_AT', expected: { relation: 'OCCURRED_AT' } });
    await fill(user, desc(), '바뀐 설명');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(2));
    expect(patch.requests[1]).toEqual({ description: '바뀐 설명', expected: { description: '사건이 발생한 장소' } });
  });

  it('관계명을 바꾸면 캔버스 요소를 다시 만든다(WD-1742)', async () => {
    const patch = captureOntologyWrite('patch', `${REL}/1`, { body: happened('사건이 발생한 장소') });
    cytoscapeFakeState.added.length = 0;
    const { user } = await openRelation(1, [patch.handler]);
    await waitFor(() => expect(cytoscapeFakeState.added.length).toBeGreaterThan(0));
    await sleep(100);
    const before = cytoscapeFakeState.added.length;
    await fill(user, field('관계명'), 'HAPPENED_AT');
    await user.tab();
    await waitFor(() => expect(cytoscapeFakeState.added.length).toBeGreaterThan(before));
  });

  it('관계명을 비우면 PATCH 없이 로컬에서 막히고 aria-invalid 가 오류 문구에 이어진다', async () => {
    const patch = captureOntologyWrite('patch', `${REL}/1`, { body: happened('') });
    const { user } = await openRelation(1, [patch.handler]);
    const input = field('관계명');
    await user.clear(input);
    await user.tab();
    expect(await screen.findByText('관계명을 입력하세요(Incident → Building)')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errorId = input.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)).toHaveTextContent('관계명을 입력하세요(Incident → Building)');
    await expectNoRequest(patch.requests, 600);
  });

  it('로컬에서 중복을 막아 API 호출조차 나가지 않는다(리네임) + 자기 자신 제외(excludeId)', async () => {
    // 기본 6트리플은 끝점 조합이 모두 달라 같은 끝점(Incident→Cause)의 관계 DIFFERENT_NAME(id=7)을 더한다
    const base = createOntologySchema();
    const extra = { id: 7, subject: 'Incident', relation: 'DIFFERENT_NAME', object: 'Cause', description: '', subjectTypeId: 1, objectTypeId: 3 };
    const patch = captureOntologyWrite('patch', `${REL}/2`, { status: 500, body: { message: '도달하면 안 됨' } });
    const { user } = await openRelation(2, [patch.handler], {
      schemas: { 1: createOntologySchema({ relations: [...base.relations, extra] }), 2: createOntologySchema() },
    });
    // excludeId 가드(먼저): CAUSED_BY(id=2) 자신이 목록에 있어도 건드리지 않은 원래 값은 스스로와 충돌하지 않는다
    const input = field('관계명');
    expect(input).not.toHaveAttribute('aria-invalid');
    await fill(user, input, 'DIFFERENT_NAME');
    await user.tab();
    expect(await screen.findByText('중복된 관계: Incident -DIFFERENT_NAME-> Cause')).toBeInTheDocument();
    await expectNoRequest(patch.requests, 600); // 디바운스까지 감안해도 추가 요청이 없다
  });

  it('관계 삭제는 확인 다이얼로그를 거친 뒤에만 DELETE 가 나간다(취소 시 요청 없음)', async () => {
    const del = captureOntologyWrite('delete', `${REL}/4`, { body: createVersionOnly() });
    const { user } = await openRelation(4, [del.handler]);
    await user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Building → HAS_EQUIPMENT → Equipment');
    // 취소하면 요청이 전혀 안 나간다 — 확인 없이 즉시 삭제되던 원래 결함(#419)의 핵심
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await expectNoRequest(del.requests);
    await user.click(screen.getByTestId('relation-delete-trigger'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.requests).toHaveLength(1));
    // 삭제 성공 → 편집 패널이 숨고(WD-1961) 아웃라인에서도 사라진다
    await waitFor(() => expectInspectorClosed());
    expect(screen.queryByTestId('outline-relation-4')).not.toBeInTheDocument();
    await expectDeletedStatus();
  });

  it('관계 삭제 확인 창이 그 트리플의 적재 간선 수를 알린다 — 다른 목적어 타입 간선은 세지 않는다(WD-1674)', async () => {
    // 관계 id=1 = Incident(1) → OCCURRED_AT → Building(2). 같은 이름이라도 목적어가 타입 3 인 간선은 다른 트리플이다.
    const graph = createOntologyGraph({
      nodes: [],
      edges: [
        { subjectKey: '1:a', type: 'OCCURRED_AT', objectKey: '2:x' },
        { subjectKey: '1:b', type: 'OCCURRED_AT', objectKey: '2:y' },
        { subjectKey: '1:a', type: 'OCCURRED_AT', objectKey: '3:z' },
      ],
    });
    const { user } = await openRelation(1, [], { graph });
    await user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('적재된 관계 2개도 함께 삭제됩니다')).toBeInTheDocument();
  });

  it('적재된 간선이 없으면 관계 삭제 확인 창에 그 줄이 없다(WD-1674)', async () => {
    const { user } = await openRelation(1, [], { graph: createOntologyGraph({ nodes: [], edges: [] }) });
    await user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Incident → OCCURRED_AT → Building');
    expect(screen.queryByTestId('delete-relation-edge-impact')).not.toBeInTheDocument();
  });

  it('그래프 조회가 실패하면 확인하지 못했다고 알리되 삭제 버튼은 활성이다(WD-1674)', async () => {
    const { user } = await openRelation(1, [], { graph: { status: 403, body: { message: '읽기 제한' } } });
    await user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('적재된 관계를 확인하지 못했습니다')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  it('관계 삭제가 성공하면 인스턴스 그래프를 다시 불러온다 — 서버가 적재 간선도 지웠다(WD-1674)', async () => {
    const del = captureOntologyWrite('delete', `${REL}/4`, { body: createVersionOnly() });
    const record: OntologyRecord = { graphPaths: [] };
    const { user } = await openRelation(4, [del.handler], { record });
    await waitFor(() => expect(record.graphPaths).toHaveLength(1));
    await user.click(screen.getByTestId('relation-delete-trigger'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.requests).toHaveLength(1));
    // 5분 staleTime 캐시라 무효화하지 않으면 다시 나가지 않는다
    await waitFor(() => expect(record.graphPaths).toHaveLength(2));
  });

  it('관계를 지운 직후 받은 그래프는 방금 받았어도 그래프 탐색으로 바꿀 때 다시 받는다(WD-1741)', async () => {
    // 서버는 간선 삭제를 대기열로 반영하므로 삭제 직후 재조회에는 옛 간선이 남아 있을 수 있다
    const del = captureOntologyWrite('delete', `${REL}/4`, { body: createVersionOnly() });
    const record: OntologyRecord = { graphPaths: [] };
    const { user, queryClient } = await openRelation(4, [del.handler], { record });
    await waitFor(() => expect(record.graphPaths).toHaveLength(1));
    await user.click(screen.getByTestId('relation-delete-trigger'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(record.graphPaths).toHaveLength(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(record.graphPaths).toHaveLength(3));
  });

  it('관계 이름을 바꾼 뒤 지우면 확인 창의 간선 수를 새 이름 기준의 새 그래프로 센다(WD-1674)', async () => {
    // 서버는 이름 변경 때 적재 간선의 type 도 고친다 — 첫 조회는 옛 이름, 이름 변경 뒤 재조회는 새 이름 간선을 돌려준다.
    let graphCalls = 0;
    const graphOf = (type: string) =>
      createOntologyGraph({
        nodes: [],
        edges: [
          { subjectKey: '1:a', type, objectKey: '2:x' },
          { subjectKey: '1:b', type, objectKey: '2:y' },
        ],
      });
    const patch = captureOntologyWrite('patch', `${REL}/1`, { body: happened('') });
    const { user } = await openRelation(1, [patch.handler], {
      graph: () => (++graphCalls === 1 ? graphOf('OCCURRED_AT') : graphOf('HAPPENED_AT')),
    });
    await fill(user, field('관계명'), 'HAPPENED_AT');
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    await user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('적재된 관계 2개도 함께 삭제됩니다')).toBeInTheDocument();
  });

  it('끝점을 바꾸려 하면 UI 가 삭제 후 재생성으로 안내한다(수정 불가 고지)', async () => {
    await openRelation(1);
    // 끝점은 입력창이 아니라 읽기 전용 텍스트다
    expect(screen.getByTestId('relation-endpoint-subject')).toHaveTextContent('Incident');
    expect(screen.getByTestId('relation-endpoint-object')).toHaveTextContent('Building');
    expect(screen.queryByRole('combobox', { name: '주어 타입' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '목적어 타입' })).not.toBeInTheDocument();
    expect(screen.getByTestId('relation-endpoint-hint')).toHaveTextContent('삭제하고 새로 만드세요');
  });

  it('기존 관계 편집 폼의 관계명은 필수 표시(*)와 aria-required 가 있고 관계 설명은 없다(WD-1214)', async () => {
    await openRelation(1);
    expect(document.querySelector('label[for="relation-name-1"]')).toHaveTextContent(/^관계명\s*\*$/);
    expect(document.querySelector('#relation-name-1')).toHaveAttribute('aria-required', 'true');
    expect(field('관계명')).toHaveAttribute('id', 'relation-name-1');
    expect(document.querySelector('label[for="relation-description-1"]')).not.toHaveTextContent('*');
    expect(document.querySelector('#relation-description-1')).not.toHaveAttribute('aria-required', 'true');
  });
});

describe('온톨로지 편집기 — 데이터셋 매핑 사용처 삭제 차단(WD-129)', () => {
  const FIRE = { datasetId: 7, datasetName: '화재사건표' };
  /** 사용처 조회까지 끝나 화면이 안정될 때까지 기다린다 — 응답 전이면 「모름 = 막지 않음」이라 단언이 공허해진다 */
  const settled = (view: Awaited<ReturnType<typeof openEntity>>) => waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

  it('매핑이 쓰는 타입은 삭제 확인 창이 데이터셋 이름을 보이고 확인 버튼을 막는다', async () => {
    const del = captureOntologyWrite('delete', `${ET}/2`, { body: createVersionOnly() });
    const view = await openEntity(2, [del.handler], { mappingUsage: createMappingUsage({ entityTypes: { '2': { datasets: [FIRE], hiddenCount: 0 } } }) });
    await settled(view);
    await view.user.click(screen.getByTestId('entity-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByTestId('delete-mapping-usage')).toHaveTextContent(
      '이 타입은 「화재사건표」 데이터셋 매핑에서 사용 중이라 삭제할 수 없습니다. 매핑에서 먼저 빼 주세요.',
    );
    expect(screen.getByTestId('entity-delete-confirm')).toBeDisabled();
    // 막힌 버튼을 눌러도 DELETE 는 나가지 않는다
    await view.user.click(screen.getByTestId('entity-delete-confirm'));
    expect(dialog).toBeInTheDocument();
    await expectNoRequest(del.requests);
  });

  it('매핑이 쓰지 않는 타입은 안내 없이 평소처럼 삭제할 수 있다', async () => {
    // 다른 타입(Building=2)만 쓰는 매핑 — Damage(4)는 막히지 않아야 한다(과잉 차단 방지)
    const view = await openEntity(4, [], { mappingUsage: createMappingUsage({ entityTypes: { '2': { datasets: [FIRE], hiddenCount: 0 } } }) });
    await settled(view);
    await view.user.click(screen.getByTestId('entity-delete-trigger'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.queryByTestId('delete-mapping-usage')).not.toBeInTheDocument();
    expect(screen.getByTestId('entity-delete-confirm')).toBeEnabled();
  });

  it('매핑이 쓰는 속성은 삭제 확인 창이 막고, 볼 수 없는 데이터셋은 개수로 알린다', async () => {
    const del = captureOntologyWrite('delete', `${PROP}/1`, { body: createVersionOnly() });
    // 볼 수 없는 데이터셋은 서버가 id·이름 없이 개수로만 준다(존재 은닉)
    const view = await openEntity(4, [del.handler], {
      mappingUsage: createMappingUsage({
        entityTypes: { '4': { datasets: [FIRE], hiddenCount: 1 } },
        properties: { '1': { datasets: [FIRE], hiddenCount: 1 } },
      }),
    });
    await settled(view);
    await view.user.click(within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 삭제'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByTestId('delete-mapping-usage')).toHaveTextContent(
      '이 속성은 「화재사건표」 데이터셋과 볼 수 없는 데이터셋 1개의 매핑에서 사용 중이라 삭제할 수 없습니다. 매핑에서 먼저 빼 주세요.',
    );
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    await expectNoRequest(del.requests);
  });

  it('매핑이 쓰는 관계는 삭제 확인 창이 막는다', async () => {
    const del = captureOntologyWrite('delete', '/api/v1/ontology/1/relations/4', { body: createVersionOnly() });
    const view = await openRelation(4, [del.handler], { mappingUsage: createMappingUsage({ relations: { '4': { datasets: [FIRE], hiddenCount: 0 } } }) });
    await settled(view);
    await view.user.click(screen.getByTestId('relation-delete-trigger'));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByTestId('delete-mapping-usage')).toHaveTextContent(
      '이 관계는 「화재사건표」 데이터셋 매핑에서 사용 중이라 삭제할 수 없습니다. 매핑에서 먼저 빼 주세요.',
    );
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    await expectNoRequest(del.requests);
  });

  it('사용처가 낡아 확인을 통과해도 서버 409 문구가 토스트로 뜨고 재시도는 주지 않는다', async () => {
    // 화면은 「사용처 없음」으로 알지만 그 사이 다른 사람이 매핑에 넣었다 — 서버가 최종 방어선이다
    const message = '「Damage.피해액」 속성은 「화재사건표」 데이터셋 매핑에서 사용 중이라 삭제할 수 없습니다. 매핑에서 먼저 빼 주세요.';
    const del = captureOntologyWrite('delete', `${PROP}/1`, {
      status: 409,
      body: { status: 409, error: 'Conflict', code: 'ONTOLOGY_ELEMENT_IN_USE_BY_MAPPING', message },
    });
    const view = await openEntity(4, [del.handler]);
    await view.user.click(within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 삭제'));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByTestId('property-row-1')).toBeInTheDocument(); // 속성은 그대로 남는다
    // 매핑에서 빼기 전엔 다시 해도 같은 409 라 재시도 어포던스가 없다
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.queryByTestId('save-status-retry')).not.toBeInTheDocument();
  });

  it('매핑 연결 컬럼과 맞지 않는 자료형 변경은 서버 409 문구가 토스트로 뜨고 선택 칸이 원래 자료형으로 돌아간다(WD-185)', async () => {
    const message =
      '「Damage.피해액」 속성은 「화재사건표」 데이터셋 매핑의 숫자 컬럼 「damage_amount」에 연결되어 있어 날짜로 바꿀 수 없습니다. 매핑에서 연결을 먼저 바꾸세요.';
    const patch = captureOntologyWrite('patch', `${PROP}/1`, {
      status: 409,
      body: { status: 409, error: 'Conflict', code: 'ONTOLOGY_PROPERTY_TYPE_CONFLICTS_WITH_MAPPING', message },
    });
    const view = await openEntity(4, [patch.handler]);
    const typeSelect = within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 타입');
    expect(typeSelect).toHaveTextContent('number');
    await view.user.click(typeSelect);
    await view.user.click(await screen.findByRole('option', { name: 'date' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(patch.requests).toEqual([{ dataType: 'date', expected: { dataType: 'number' } }]);
    // 저장되지 않았으므로 화면도 원래 자료형을 보인다
    await waitFor(() => expect(typeSelect).toHaveTextContent('number'));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.queryByTestId('save-status-retry')).not.toBeInTheDocument();
  });
});

// WD-1741: 인스펙터는 사용처를 5분 캐시해 탭 왕복 때 다시 받지 않고, 삭제 확인 창을 열 때만 다시 묻는다
describe('온톨로지 편집기 — 매핑 사용처는 캐시하고 삭제 확인 창을 열 때 다시 묻는다(WD-1741)', () => {
  const FIRE = { datasetId: 7, datasetName: '화재사건표' };
  /** 사용처 요청 수를 세는 핸들러 — n 번째 요청(1부터)의 응답을 respond 로 바꿀 수 있다 */
  type Usage = ReturnType<typeof createMappingUsage>;
  function countingUsage(respond: (call: number) => Usage | Promise<Usage> = () => createMappingUsage()) {
    const counter = { calls: 0 };
    const handler = http.get('/api/v1/ontology/1/mapping-usage', async () => HttpResponse.json(await respond(++counter.calls)));
    return { counter, handler };
  }
  const settled = (view: Awaited<ReturnType<typeof openEntity>>) => waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

  it('타입을 고른 채 그래프 탐색에 다녀와도 사용처를 다시 받지 않는다', async () => {
    const usage = countingUsage();
    const view = await openEntity(2, [usage.handler]);
    await settled(view);
    expect(usage.counter.calls).toBe(1);
    await view.user.click(screen.getByRole('tab', { name: '그래프 탐색' }));
    await waitFor(() => expect(screen.queryByTestId('entity-inspector')).not.toBeInTheDocument());
    await view.user.click(screen.getByRole('tab', { name: '지식 모델' }));
    expect(await screen.findByTestId('entity-inspector')).toBeInTheDocument();
    await settled(view);
    expect(usage.counter.calls).toBe(1);
  });

  it.each([
    ['타입', openEntity, 2, () => screen.getByTestId('entity-delete-trigger')],
    ['속성', openEntity, 4, () => within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 삭제')],
    ['관계', openRelation, 4, () => screen.getByTestId('relation-delete-trigger')],
  ])('%s 삭제 확인 창을 열면 사용처를 다시 묻는다', async (_kind, opener, id, trigger) => {
    const usage = countingUsage();
    const view = await opener(id, [usage.handler]);
    await settled(view);
    expect(usage.counter.calls).toBe(1);
    await view.user.click(trigger());
    await screen.findByRole('alertdialog');
    await waitFor(() => expect(usage.counter.calls).toBe(2));
    // 닫을 때는 묻지 않는다
    await view.user.click(screen.getByRole('button', { name: '취소' }));
    await settled(view);
    expect(usage.counter.calls).toBe(2);
  });

  it('그사이 매핑에서 빠졌으면 확인 창을 열 때 낡은 「사용 중」이 풀린다', async () => {
    const gate = createGate();
    const usage = countingUsage((call) =>
      call === 1
        ? createMappingUsage({ entityTypes: { '2': { datasets: [FIRE], hiddenCount: 0 } } })
        : gate.promise.then(() => createMappingUsage()),
    );
    const view = await openEntity(2, [usage.handler]);
    await settled(view);
    await view.user.click(screen.getByTestId('entity-delete-trigger'));
    await screen.findByRole('alertdialog');
    // 다시 묻는 동안에는 캐시의 「사용 중」이 보이고 확인이 막혀 있다
    expect(screen.getByTestId('delete-mapping-usage')).toBeInTheDocument();
    expect(screen.getByTestId('entity-delete-confirm')).toBeDisabled();
    act(() => gate.release());
    await waitFor(() => expect(screen.queryByTestId('delete-mapping-usage')).not.toBeInTheDocument());
    expect(screen.getByTestId('entity-delete-confirm')).toBeEnabled();
    expect(usage.counter.calls).toBe(2);
  });
});

// WD-1683: 인스펙터의 편집·속성 폼 오류도 생성 폼(WD-1546)처럼 role="alert" 라이브 리전이어야 스크린리더가 낭독한다
describe('온톨로지 편집기 — 인스펙터 오류 role=alert(WD-1683)', () => {
  it('오류가 없으면 role=alert 요소가 없다', async () => {
    await openEntity(4);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('타입 이름을 비우면 오류가 role=alert 로 알려진다', async () => {
    const { user } = await openEntity(2);
    await fill(user, field('타입 이름'), '');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('타입 이름을 입력하세요.');
  });

  it('속성 이름을 예약어로 바꾸면 오류가 role=alert 로 알려진다', async () => {
    const { user } = await openEntity(4);
    const input = within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 이름');
    await fill(user, input, 'type');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('예약어');
  });

  it('새 속성 추가 오류가 role=alert 로 알려진다', async () => {
    const { user } = await openEntity(4);
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('속성명을 입력하세요');
  });

  // WD-1684: 관계 편집 폼의 이름 오류도 같은 라이브 리전이어야 한다
  it('관계명을 비우면 오류가 role=alert 로 알려진다(WD-1684)', async () => {
    const { user } = await openRelation(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await fill(user, field('관계명'), '');
    await user.tab();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/\S/);
    expect(field('관계명')).toHaveAttribute('aria-describedby', alert.id);
  });
});

// WD-1780: 속성 칸은 값이 차 있어도 무엇인지 알 수 있게 보이는 라벨을 둔다.
describe('온톨로지 편집기 — 속성 칸의 보이는 라벨(WD-1780)', () => {
  /** 루트 안의 보이는 라벨 글자가 LABEL 요소이고, htmlFor 가 가리키는 컨트롤이 그 접근 이름의 컨트롤인지 본다. */
  const expectLabelled = (root: HTMLElement, text: string, controlId: string, accessibleName: string) => {
    // 필수 칸 라벨은 별표(RequiredMark)가 붙으므로 끝의 별표를 떼고 견준다.
    const label = within(root).getByText((_, el) => el?.tagName === 'LABEL' && el.textContent?.replace(/\s*\*$/, '') === text);
    expect(label).toHaveAttribute('for', controlId);
    const control = document.getElementById(controlId);
    expect(control).toBe(within(root).getByLabelText(accessibleName));
    expect(control).toHaveAttribute('aria-label', accessibleName);
  };

  it('속성 행과 새 속성 폼의 네 칸은 라벨과 이어지고 placeholder 를 쓰지 않는다', async () => {
    const properties = [
      { id: 11, name: '피해액', description: '재산 피해', dataType: 'number' as const, unit: '원' },
      { id: 12, name: '발생일', description: '', dataType: 'date' as const, unit: null },
    ];
    const base = createOntologySchema();
    const schema = { ...base, entities: base.entities.map((e) => (e.id === 4 ? { ...e, properties } : e)) };
    await openEntity(4, [], { schemas: { 1: schema } });

    const roots: HTMLElement[] = [];
    for (const { id, name } of properties) {
      const row = screen.getByTestId(`property-row-${id}`);
      expectLabelled(row, '이름', `property-name-${id}`, `Damage.${name} 속성 이름`);
      expectLabelled(row, '타입', `property-type-${id}`, `Damage.${name} 속성 타입`);
      expectLabelled(row, '단위', `property-unit-${id}`, `Damage.${name} 속성 단위`);
      expectLabelled(row, '설명', `property-description-${id}`, `Damage.${name} 속성 설명`);
      roots.push(row);
    }

    const form = screen.getByTestId('add-property-form');
    expectLabelled(form, '이름', 'new-property-name', '새 속성 이름');
    expectLabelled(form, '타입', 'new-property-type', '새 속성 타입');
    expectLabelled(form, '단위', 'new-property-unit', '새 속성 단위');
    expectLabelled(form, '설명', 'new-property-description', '새 속성 설명');
    roots.push(form);

    for (const root of roots) {
      // 필수인 이름 칸만 aria-required 를 갖는다
      expect(within(root).getByLabelText(/속성 이름$/)).toHaveAttribute('aria-required', 'true');
      for (const input of root.querySelectorAll('input')) expect(input).not.toHaveAttribute('placeholder');
    }
  });

  it('이름 오류는 이름 입력 바로 아래에 나오고 삭제 버튼은 이름 입력 옆에 남는다', async () => {
    const properties = [{ id: 11, name: '피해액', description: '', dataType: 'number' as const, unit: null }];
    const base = createOntologySchema();
    const schema = { ...base, entities: base.entities.map((e) => (e.id === 4 ? { ...e, properties } : e)) };
    const { user } = await openEntity(4, [], { schemas: { 1: schema } });

    const row = screen.getByTestId('property-row-11');
    const form = screen.getByTestId('add-property-form');
    await user.clear(within(row).getByLabelText('Damage.피해액 속성 이름'));
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Damage 속성 추가' }));

    for (const [root, name] of [
      [row, 'Damage.피해액 속성 이름'],
      [form, '새 속성 이름'],
    ] as const) {
      const input = within(root).getByLabelText(name);
      const alert = await within(root).findByRole('alert');
      // 입력(행은 입력+삭제 줄)의 바로 다음 형제가 오류 문구다
      const line = root === row ? input.parentElement! : input;
      expect(line.nextElementSibling).toBe(alert);
      expect(input).toHaveAttribute('aria-describedby', alert.id);
    }
    expect(within(row).getByRole('button', { name: 'Damage.피해액 속성 삭제' }).parentElement).toBe(
      within(row).getByLabelText('Damage.피해액 속성 이름').parentElement,
    );
  });
});

// WD-1989: 속성이 여럿이면 접근 이름만으로 어느 속성의 칸·삭제 버튼인지 가려야 한다.
describe('온톨로지 편집기 — 속성 행의 접근 이름(WD-1989)', () => {
  const properties = [
    { id: 11, name: 'severity', description: '', dataType: 'text' as const, unit: null },
    { id: 12, name: 'origin', description: '', dataType: 'text' as const, unit: null },
  ];
  const base = createOntologySchema();
  const schema = { ...base, entities: base.entities.map((e) => (e.id === 3 ? { ...e, properties } : e)) };

  /** 루트 안에 그 대상(타입.속성)의 네 칸과 삭제 버튼이 접근 이름으로 있는지 본다. */
  const expectNamed = (root: HTMLElement, target: string) => {
    const scope = within(root);
    for (const label of ['이름', '단위', '설명']) expect(scope.getByRole('textbox', { name: `${target} 속성 ${label}` })).toBeInTheDocument();
    expect(scope.getByRole('combobox', { name: `${target} 속성 타입` })).toBeInTheDocument();
    expect(scope.getByRole('button', { name: `${target} 속성 삭제` })).toBeInTheDocument();
  };

  it('속성이 둘이면 칸과 삭제 버튼의 접근 이름이 속성마다 다르다', async () => {
    await openEntity(3, [], { schemas: { 1: schema } });
    const inspector = screen.getByTestId('entity-inspector');
    for (const { name } of properties) expectNamed(inspector, `Cause.${name}`);
  });

  it('이름을 고치는 동안에는 저장된 이름으로, 저장한 뒤에는 새 이름으로 불린다', async () => {
    const gate = createGate();
    const patch = captureOntologyWrite('patch', `${ET}/3/properties/11`, {
      body: createPropertyMutation({ id: 11, name: 'level', description: '', dataType: 'text', unit: null }),
      gate: gate.promise,
    });
    const { user } = await openEntity(3, [patch.handler], { schemas: { 1: schema } });
    const row = screen.getByTestId('property-row-11');
    const input = within(row).getByRole('textbox', { name: 'Cause.severity 속성 이름' });
    const expectStoredName = () => expect(within(row).getByRole('button', { name: 'Cause.severity 속성 삭제' })).toBeInTheDocument();

    await user.clear(input);
    expectStoredName();
    await user.type(input, 'level');
    expectStoredName();
    await user.tab();
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expectStoredName();

    gate.release();
    await waitFor(() => expectNamed(row, 'Cause.level'));
    expectNamed(screen.getByTestId('property-row-12'), 'Cause.origin');
  });
});
