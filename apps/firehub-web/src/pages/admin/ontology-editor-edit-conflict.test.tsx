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
import { field, openEditMode, openEntity, saveChip } from './ontologyEditorTest.test-helpers';

const ET = '/api/v1/ontology/1/entity-types/2';
const building = (type: string) =>
  createEntityTypeMutation({ id: 2, type, description: '', naming: '본문 표기 보존', resolution: 'embedding', properties: [] });

/** 타입 2 의 이름을 바꾼 서버 스키마 — 「다른 세션이 이름을 바꿔 둔」 상태를 흉내 낸다. */
function schemaWith(type: string, schemaVersion = 1) {
  const base = createOntologySchema();
  return { ...base, schemaVersion, entities: base.entities.map((e) => (e.id === 2 ? { ...e, type } : e)) };
}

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
  const schemaRead = http.get('/api/v1/ontology/1', () => HttpResponse.json(schemaWith(currentName)));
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
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    expect(screen.getByTestId('save-status-live-region')).toBeEmptyDOMElement(); // 충돌로 남은 오류 표시가 거둬진다
    await sleep(700); // 디바운스 시간이 지나도 재저장이 나가지 않아야 한다
    expect(requests).toHaveLength(before);
  });

  // WD-1723 — 재조회가 실패하면 창·입력을 그대로 두고 알린다. 예전에는 창이 닫히고 옛 캐시 값으로 되돌아갔고, 쿼리가 오류가 되어 화면이 통째로 바뀌었다.
  it.each([
    ['500', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }), '서버 오류'],
    ['네트워크 끊김', () => HttpResponse.error(), '최신 내용을 불러오지 못했습니다.'],
  ])('다시 불러오기: 재조회가 실패(%s)하면 창과 입력이 남고 다시 누를 수 있다', async (_name, failure, message) => {
    const { handlers, otherSessionSaved } = setup();
    // 최초 로드는 성공해야 하므로 스위치가 켜진 때만 실패시키고, 아니면 다음 핸들러(setup 의 GET)로 넘긴다.
    let broken = false;
    const failingRead = http.get('/api/v1/ontology/1', () => (broken ? failure() : undefined));
    const { user } = await openEntity(2, [failingRead, ...handlers]);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');

    broken = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    // 모달이 열려 있는 동안 바깥은 aria-hidden 이라 hidden 옵션으로 읽는다.
    expect(screen.getByRole('textbox', { name: '타입 이름', hidden: true })).toHaveValue('복제타입-A2');
    expect(saveChip()).not.toHaveAttribute('data-state', 'saved');
    const reload = within(screen.getByRole('alertdialog')).getByRole('button', { name: '다시 불러오기' });
    await waitFor(() => expect(reload).not.toHaveAttribute('aria-disabled', 'true'));

    broken = false;
    await user.click(reload);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(field('타입 이름')).toHaveValue('복제타입-B2'));
  });

  it('다시 불러오기: 조회 중 내 다른 저장이 끝나 캐시 버전이 앞서면 다시 받아 남의 변경이 보인다', async () => {
    // 다른 대상(도메인) 저장은 보류해 두고, 첫 다시 불러오기 조회가 떠 있는 동안 버전 3 으로 끝낸다.
    // 같은 타입의 저장이면 응답에 남의 이름이 실려 와 캐시가 저절로 맞으므로 다른 대상이어야 한다.
    let serverName = 'Building';
    let serverVersion = 1;
    let reloading = false;
    const releases: { save?: () => void; read?: () => void } = {};
    let reads = 0;
    const patch = http.patch(ET, () => HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 }));
    const domainPatch = http.patch('/api/v1/ontology/1', async () => {
      await new Promise<void>((resolve) => (releases.save = resolve));
      serverVersion = 3;
      return HttpResponse.json({ schemaVersion: 3 });
    });
    const read = http.get('/api/v1/ontology/1', async () => {
      const body = schemaWith(serverName, serverVersion); // 요청 시점의 서버 상태
      // 첫 조회(버전 2)는 붙잡았다 풀고, 저장이 건 보정 조회(두 번째)는 끝내 도착하지 않게 둔다 — 그 뒤 조회만 바로 답한다.
      if (reloading) {
        const n = ++reads;
        if (n === 1) await new Promise<void>((resolve) => (releases.read = resolve));
        if (n === 2) await new Promise<void>(() => {});
      }
      return HttpResponse.json(body);
    });
    const { user } = await openEntity(2, [patch, domainPatch, read]);
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    await user.tab();
    await waitFor(() => expect(releases.save).toBeDefined());
    serverName = '복제타입-B2';
    serverVersion = 2;
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    reloading = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(releases.read).toBeDefined());
    releases.save!();
    await waitFor(() => expect(reads).toBeGreaterThan(1));
    releases.read!();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(field('타입 이름')).toHaveValue('복제타입-B2'));
  });

  it('다시 불러오기: 404(다른 세션이 지움)면 창은 두고 온톨로지 목록을 다시 받는다', async () => {
    const { handlers, otherSessionSaved } = setup();
    let deleted = false;
    const goneRead = http.get('/api/v1/ontology/1', () => (deleted ? HttpResponse.json({ message: '없음' }, { status: 404 }) : undefined));
    const record: { listCalls?: number } = {};
    const { user } = await openEntity(2, [goneRead, ...handlers], { record });
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await sleep(100);
    const before = record.listCalls ?? 0;
    deleted = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(before));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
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

  it('두 칸 저장이 모두 409 로 돌아오면 창은 하나이고 덮어쓰기가 두 칸을 모두 기준값 없이 재전송한다', async () => {
    // 이름·설명 PATCH 응답을 보류해 두 요청을 동시에 띄운 뒤 둘 다 409 로 풀면, 창이 열리기 전에 두 충돌이 한 훅 상태로 도착한다.
    const bodies: Array<{ type?: string; description?: string; expected?: object }> = [];
    const gates: Array<() => void> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as (typeof bodies)[number];
      bodies.push(body);
      if (body.expected) {
        await new Promise<void>((resolve) => gates.push(resolve));
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      return HttpResponse.json(building(body.type ?? 'Building'));
    });
    const { user } = await openEntity(2, [patch]);
    await fill(user, field('타입 이름'), '이름A');
    await user.tab();
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((release) => release());
    const dialog = await screen.findByRole('alertdialog');
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    const before = bodies.length;
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(bodies).toHaveLength(before + 2));
    const resent = bodies.slice(before);
    expect(resent).toContainEqual({ type: '이름A' });
    expect(resent).toContainEqual({ description: '설명A' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  // 덮어쓰기가 성공하면 서버 값이 내 값이 된다 — 그 뒤 같은 칸 재편집은 덮어쓴 값을 기준으로 해야 거짓 409 가 나지 않는다(최종 리뷰 I-1).
  it('덮어쓰기 성공 뒤 같은 칸을 다시 고치면 기준값이 덮어쓴 값이다', async () => {
    const { requests, handlers, otherSessionSaved } = setup();
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await saveName(user, '복제타입-A3');
    await waitFor(() => expect(requests.at(-1)).toEqual({ type: '복제타입-A3', expected: { type: '복제타입-A2' } }));
  });

  it('서로 다른 대상(타입·속성)의 충돌이 합쳐지면 창은 어느 한 쪽 이름 대신 「항목」이라고 말한다', async () => {
    const gates: Array<() => void> = [];
    const conflict = async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
    };
    const { user } = await openEntity(4, [
      http.patch('/api/v1/ontology/1/entity-types/4', conflict),
      http.patch('/api/v1/ontology/1/entity-types/4/properties/1', conflict),
    ]);
    await fill(user, field('설명'), '타입 설명 새로');
    await user.tab();
    const propDesc = within(screen.getByTestId('property-row-1')).getByLabelText('Damage 속성 설명');
    await fill(user, propDesc, '속성 설명 새로');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((release) => release());
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('항목');
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
  });

  it('명명 규칙·속성 설명 저장도 칸마다 화면이 본 서버 값을 기준값으로 싣는다', async () => {
    const reqs: Array<Record<string, unknown>> = [];
    const patch = http.patch('/api/v1/ontology/1/entity-types/:id', async ({ request }) => {
      reqs.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ message: '무시' }, { status: 500 }); // 본문만 보면 되므로 응답은 실패로 둔다
    });
    const propPatch = http.patch('/api/v1/ontology/1/entity-types/:id/properties/:pid', async ({ request }) => {
      reqs.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json({ message: '무시' }, { status: 500 });
    });
    const { user } = await openEntity(4, [patch, propPatch]);
    const naming = (field('명명 규칙') as HTMLTextAreaElement).value;
    await fill(user, field('명명 규칙'), '새 규칙');
    await user.tab();
    await waitFor(() => expect(reqs).toHaveLength(1));
    expect(reqs[0]).toEqual({ naming: '새 규칙', expected: { naming } });
    const desc = within(screen.getByTestId('property-row-1')).getByLabelText('Damage 속성 설명') as HTMLInputElement;
    const before = desc.value;
    await fill(user, desc, '새 속성 설명');
    await user.tab();
    await waitFor(() => expect(reqs).toHaveLength(2));
    expect(reqs[1]).toEqual({ description: '새 속성 설명', expected: { description: before } });
  });
});

/**
 * WD-1716 — 두 세션이 같은 온톨로지 도메인을 저장할 때: 나중 저장은 409 EDIT_CONFLICT 로 막히고 공용 충돌 창이 뜬다.
 * 서버는 기준값(expected)이 실린 요청만 비교한다고 흉내 낸다(기준값이 없는 「덮어쓰기」는 통과).
 */
describe('온톨로지 편집기 — 도메인 편집 충돌(WD-1716)', () => {
  const ONTOLOGY = '/api/v1/ontology/1';
  function domainSetup() {
    const requests: Array<{ domain?: string; expected?: { domain?: string } }> = [];
    let currentDomain = '화재조사 보고서';
    const patch = http.patch(ONTOLOGY, async ({ request }) => {
      const body = (await request.json()) as { domain?: string; expected?: { domain?: string } };
      requests.push(body);
      if (body.expected) {
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '다른 사용자가 이 도메인을(를) 먼저 수정했습니다.' }, { status: 409 });
      }
      currentDomain = body.domain ?? currentDomain;
      return HttpResponse.json({ schemaVersion: 2 });
    });
    // 다시 불러오기가 받는 스키마 — 다른 세션이 이미 도메인을 바꿔 둔 서버 상태다.
    const read = http.get(ONTOLOGY, () => HttpResponse.json(createOntologySchema({ domain: currentDomain })));
    return { requests, handlers: [patch, read], otherSessionSaved: (v: string) => (currentDomain = v) };
  }
  async function saveDomain(user: Awaited<ReturnType<typeof openEditMode>>['user'], value: string) {
    await fill(user, screen.getByLabelText('도메인'), value);
    await user.tab();
  }

  it('도메인 저장 요청에는 화면이 본 서버 값이 기준값으로 실리고 409 면 충돌 창이 뜬다', async () => {
    const { requests, handlers, otherSessionSaved } = domainSetup();
    const { user } = await openEditMode(handlers);
    otherSessionSaved('B값');
    await saveDomain(user, 'A값');
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('다른 곳에서 먼저 변경되었습니다')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('도메인');
    expect(requests[0]).toEqual({ domain: 'A값', expected: { domain: '화재조사 보고서' } });
    expect(saveChip()).not.toHaveAttribute('data-state', 'saved');
  });

  it('다시 불러오기: 도메인 칸이 서버 값으로 바뀐다', async () => {
    const { requests, handlers, otherSessionSaved } = domainSetup();
    const { user } = await openEditMode(handlers);
    otherSessionSaved('B값');
    await saveDomain(user, 'A값');
    const dialog = await screen.findByRole('alertdialog');
    const before = requests.length;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.getByLabelText('도메인')).toHaveValue('B값'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await sleep(700);
    expect(requests).toHaveLength(before);
  });

  it('다시 불러오기: 온톨로지 목록(선택기가 읽는 캐시)도 다시 요청한다', async () => {
    // 선택기·관리 창이 쓰는 ['ontologies'] 목록이 옛 도메인을 계속 보이지 않게 하는 회귀 시험 — 목록 GET 횟수를 센다.
    const { handlers, otherSessionSaved } = domainSetup();
    const record: { listCalls?: number } = {};
    const { user } = await openEditMode(handlers, { record });
    await waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(0));
    otherSessionSaved('B값');
    await saveDomain(user, 'A값');
    const dialog = await screen.findByRole('alertdialog');
    await sleep(100);
    const before = record.listCalls ?? 0;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(record.listCalls ?? 0).toBeGreaterThan(before));
  });

  it('내 변경으로 덮어쓰기: 기준값 없는 PATCH 가 나가 저장됨이 된다', async () => {
    const { requests, handlers, otherSessionSaved } = domainSetup();
    const { user } = await openEditMode(handlers);
    otherSessionSaved('B값');
    await saveDomain(user, 'A값');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(requests.at(-1)).toEqual({ domain: 'A값' });
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.getByLabelText('도메인')).toHaveValue('A값');
  });
});
