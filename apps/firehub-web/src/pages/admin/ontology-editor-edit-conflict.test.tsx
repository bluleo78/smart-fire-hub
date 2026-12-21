import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { createEntityTypeMutation, createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { fill, sleep } from './adminShared.test-helpers';
import { field, openEntity, saveChip } from './ontologyEditorTest.test-helpers';

const ET = '/api/v1/ontology/1/entity-types/2';
const building = (type: string) =>
  createEntityTypeMutation({ id: 2, type, description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] });

/**
 * WD-1671 — 두 세션이 같은 타입 이름을 저장할 때: 나중 저장은 409 EDIT_CONFLICT 로 막히고 공용 충돌 창이 뜬다.
 * 서버는 기준값(expected)이 실린 요청만 비교한다고 흉내 낸다(기준값이 없는 「덮어쓰기」는 통과).
 */
function setup() {
  const requests: Array<{ type?: string; expected?: { type?: string } }> = [];
  // 처음에는 화면과 같은 값이고, 테스트가 「다른 세션이 먼저 저장함」을 흉내 낼 때 바꾼다.
  let currentName = 'Building';
  const patch = http.patch(ET, async ({ request }) => {
    const body = (await request.json()) as { type?: string; expected?: { type?: string } };
    requests.push(body);
    if (body.expected) {
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '다른 사용자가 이 엔티티 타입을 먼저 수정했습니다.' }, { status: 409 });
    }
    currentName = body.type ?? currentName;
    return HttpResponse.json(building(currentName));
  });
  // 다시 불러오기가 받는 스키마 — 다른 세션이 이미 이름을 바꿔 둔 서버 상태다.
  const schemaRead = http.get('/api/v1/ontology/1', () => {
    const base = createOntologySchema();
    return HttpResponse.json({ ...base, entities: base.entities.map((e) => (e.id === 2 ? { ...e, type: currentName } : e)) });
  });
  return { requests, handlers: [patch, schemaRead], otherSessionSaved: (name: string) => (currentName = name) };
}

async function saveName(user: Awaited<ReturnType<typeof openEntity>>['user'], value: string) {
  await fill(user, field('타입 이름'), value);
  await user.tab();
}

describe('온톨로지 편집기 — 편집 충돌 창(WD-1671)', () => {
  it('설명 저장 요청에는 화면이 처음 본 서버 값이 기준값으로 실린다', async () => {
    const patch = http.patch(ET, () => HttpResponse.json(building('Building')));
    const reqs: unknown[] = [];
    const spy = http.patch(ET, async ({ request }) => {
      reqs.push(await request.clone().json());
      return undefined;
    });
    const { user } = await openEntity(2, [spy, patch]);
    const before = (field('설명') as HTMLInputElement).value;
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await waitFor(() => expect(reqs).toHaveLength(1));
    expect(reqs[0]).toEqual({ description: '새 설명', expected: { description: before } });
  });

  it('저장이 409 EDIT_CONFLICT 면 「저장됨」 대신 충돌 창이 뜨고 요청에는 기준값이 실린다', async () => {
    const { requests, handlers, otherSessionSaved } = setup();
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('다른 곳에서 먼저 변경되었습니다')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('엔티티 타입');
    expect(requests[0]).toEqual({ type: '복제타입-A2', expected: { type: 'Building' } });
    expect(saveChip()).not.toHaveAttribute('data-state', 'saved');
  });

  it('다시 불러오기: 이름 칸이 서버 값으로 바뀌고 저장 요청이 더 나가지 않는다', async () => {
    const { requests, handlers, otherSessionSaved } = setup();
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    const before = requests.length;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(field('타입 이름')).toHaveValue('복제타입-B2'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await sleep(700); // 디바운스 시간이 지나도 재저장이 나가지 않아야 한다
    expect(requests).toHaveLength(before);
  });

  it('내 변경으로 덮어쓰기: 기준값 없는 PATCH 가 나가 저장됨이 된다', async () => {
    const { requests, handlers, otherSessionSaved } = setup();
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(requests.at(-1)).toEqual({ type: '복제타입-A2' });
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(field('타입 이름')).toHaveValue('복제타입-A2');
  });

  it('계속 편집: 창만 닫히고 입력값은 남으며 저장됨이 아니다', async () => {
    const { handlers, otherSessionSaved } = setup();
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '계속 편집' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(field('타입 이름')).toHaveValue('복제타입-A2');
    expect(saveChip()).not.toHaveAttribute('data-state', 'saved');
  });

  it('이름 중복 같은 다른 409 는 충돌 창을 열지 않는다', async () => {
    const dup = http.patch(ET, () =>
      HttpResponse.json({ code: 'DUPLICATE_NAME', message: '이미 있는 타입 이름입니다.' }, { status: 409 }),
    );
    const { user } = await openEntity(2, [dup]);
    await saveName(user, 'Equipment2');
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('창이 열린 동안 다른 칸 409 가 오면 창은 하나이고 덮어쓰기가 두 칸 모두 재전송한다', async () => {
    const { requests, handlers } = setup();
    const { user } = await openEntity(2, handlers);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    // 창이 열린 채로 다른 칸을 저장 요청 — 같은 훅 상태로 합쳐진다(창 바깥 입력은 모달이 막으므로 훅 합침은 useOntologyElement 시험이 맡는다)
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(requests.at(-1)).toEqual({ type: '복제타입-A2' }));
  });
});
