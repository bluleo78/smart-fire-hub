import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { server } from '@/test/msw/server';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import { createEntityTypeMutation, createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { chooseOption, fill, sleep } from './adminShared.test-helpers';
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

/** 기준값 요청은 409, 기준값 없는 재전송은 resend(n) 이 정한 상태로 답하는 엔티티 타입 PATCH. 재전송 본문을 모은다 */
function singleConflict(resend: (n: number) => number | Promise<number>) {
  const resent: Array<Record<string, unknown>> = [];
  const patch = http.patch(ET, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    if (body.expected) return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
    resent.push(body);
    const status = await resend(resent.length);
    if (status !== 200) return HttpResponse.json({ message: '실패' }, { status });
    return HttpResponse.json(building((body.type as string) ?? 'Building'));
  });
  return { resent, patch };
}

/**
 * 엔티티 타입 PATCH 를 순서대로 답한다 — 기준값이 실린 저장은 saves, 덮어쓰기 재전송은 resends 의 n 번째 상태로(남은 것은 200).
 * 'hold' 는 풀어 줄 때까지 기다린 뒤 그 상태로 답한다.
 */
function scriptedType(saves: Array<number | { hold: number }>, resends: Array<number | { hold: number }>) {
  const log = { saves: [] as Array<Record<string, unknown>>, resends: [] as Array<Record<string, unknown>> };
  const gates: Array<() => void> = [];
  const patch = http.patch(ET, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>;
    const kind = body.expected ? 'saves' : 'resends';
    log[kind].push(body);
    const step = (kind === 'saves' ? saves : resends)[log[kind].length - 1] ?? 200;
    if (typeof step !== 'number') await new Promise<void>((resolve) => gates.push(resolve));
    const status = typeof step === 'number' ? step : step.hold;
    if (status === 409) return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status });
    if (status !== 200) return HttpResponse.json({ message: '실패' }, { status });
    return HttpResponse.json(building((body.type as string) ?? 'Building'));
  });
  return { log, gates, patch };
}
const clickInDialog = async (user: Awaited<ReturnType<typeof openEntity>>['user'], name: string) =>
  user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name }));

/** 충돌 창이 열리며 칸의 blur 로 같은 값의 저장이 한 번 더 나가기를 기다린다 — 초점이 저절로 옮겨 가지 않았으면 직접 blur 한다 */
async function secondSave(count: () => number) {
  if (count() < 2) fireEvent.blur(document.querySelector('[data-testid="entity-inspector"] input')!);
  await waitFor(() => expect(count()).toBe(2));
}

/** 풀어 줄 때까지 응답하지 않는 도메인 저장 — 다른 저장이 진행 중인 상태를 만든다 */
function heldDomain() {
  const gate: { release?: () => void } = {};
  const patch = http.patch('/api/v1/ontology/1', async () => {
    await new Promise<void>((resolve) => (gate.release = resolve));
    return HttpResponse.json({ schemaVersion: 2 });
  });
  return { gate, patch };
}

/** 이름을 저장해 충돌 창을 열고 덮어쓰기까지 실패시킨 뒤 「계속 편집」으로 닫는다 — 실패한 칸이 칩 「재시도」로 넘어간 상태 */
async function handOffName(user: Awaited<ReturnType<typeof openEntity>>['user'], resent: unknown[], value: string) {
  await saveName(user, value);
  const dialog = await screen.findByRole('alertdialog');
  await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
  await waitFor(() => expect(resent).toHaveLength(1));
  await sleep(300);
  // 창이 열려 있는 동안은 창이 다시 보내는 길이다
  expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  await screen.findByRole('button', { name: '재시도' });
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
    // 다시 하면 될 실패는 1초 뒤 한 번 더 시도한 다음 알린다.
    expect(await screen.findByText(message, undefined, { timeout: 3000 })).toBeInTheDocument();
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

  // WD-1729 — 「다시 불러오기」 조회 중 Esc 로 닫으면 그 조회의 늦은 응답·실패는 버려야 한다.
  /**
   * 충돌 창을 열고 「다시 불러오기」 조회를 붙잡은 뒤 Esc 로 닫은 상태를 만든다.
   * 최초 로드 뒤 첫 GET 만 붙잡는다. release() 는 다음 핸들러(setup 의 GET)로 넘기고, 응답을 주면 그걸로 답한다.
   */
  async function closeWhileReloading() {
    const { handlers, otherSessionSaved } = setup();
    let resolveHeld: ((response?: Response) => void) | undefined;
    const { user } = await openEntity(2, handlers);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    server.use(
      http.get('/api/v1/ontology/1', () => new Promise<Response | undefined>((resolve) => (resolveHeld = resolve)), { once: true }),
    );
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(resolveHeld).toBeDefined());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // 푼 뒤에는 응답이 처리될 시간을 둔다 — 「바뀌지 않음」을 보는 단언이라 waitFor 로는 잴 수 없다.
    const release = async (response?: Response) => {
      resolveHeld!(response);
      await sleep(100);
    };
    return { user, release };
  }

  it('다시 불러오기: 조회 중 Esc 로 닫고 이어 입력하면 늦게 온 응답이 새 입력을 지우지 않는다', async () => {
    const { user, release } = await closeWhileReloading();
    // 느린 실행에서 단언 전에 자동 저장이 나가면 409 로 새 창이 떠 칸을 못 읽으므로, 그 저장의 응답은 붙잡아 둔다.
    server.use(http.patch(ET, () => new Promise<Response>(() => {})));
    await fill(user, field('타입 이름'), '복제타입-A3');
    await release();
    expect(field('타입 이름')).toHaveValue('복제타입-A3');
    // 저장 안 됨 표시(그사이 자동 저장이 나갔으면 저장 중)가 남는다 — 늦은 응답이 상태를 거두면 칩이 사라진다.
    expect(saveChip()).not.toHaveAttribute('data-state', 'saved');
  });

  it('다시 불러오기: 조회 중 닫고 원래 값으로 되돌린 칸도 늦은 응답으로 바뀌지 않는다', async () => {
    const { user, release } = await closeWhileReloading();
    await fill(user, field('타입 이름'), 'Building');
    await release();
    expect(field('타입 이름')).toHaveValue('Building');
  });

  it('다시 불러오기: 조회 중 닫은 뒤 새로 열린 충돌 창은 늦은 응답이 닫지 않는다', async () => {
    const { user, release } = await closeWhileReloading();
    await saveName(user, '복제타입-A3');
    await screen.findByRole('alertdialog');
    await release();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '타입 이름', hidden: true })).toHaveValue('복제타입-A3');
  });

  it('다시 불러오기: 조회 중 닫았으면 늦은 실패를 알리지 않는다', async () => {
    const { release } = await closeWhileReloading();
    await release(HttpResponse.json({ message: '서버 오류' }, { status: 500 }));
    expect(screen.queryByText('서버 오류')).not.toBeInTheDocument();
    expect(field('타입 이름')).toHaveValue('복제타입-A2');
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

  // WD-1723 리뷰 후속
  it('다시 불러오기: 온톨로지가 통째로 지워져 목록에서 빠지면 옛 충돌 창이 닫힌다', async () => {
    const { requests, handlers, otherSessionSaved } = setup();
    let deleted = false;
    const goneRead = http.get('/api/v1/ontology/1', () => (deleted ? HttpResponse.json({ message: '없음' }, { status: 404 }) : undefined));
    const { user } = await openEntity(2, [goneRead, ...handlers], {
      summaries: () => createOntologySummaries().filter((o) => !deleted || o.id !== 1),
    });
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    deleted = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(), { timeout: 3000 });
    expect(requests).toHaveLength(1);
    // 버린 충돌은 알리고, 바뀐 화면에 앞 온톨로지의 저장 실패 칩을 남기지 않는다.
    expect(await screen.findByText('보던 온톨로지가 바뀌어, 충돌한 변경은 저장하지 않았습니다.')).toBeInTheDocument();
    expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument();
  });

  it('저장 응답 전에 온톨로지를 바꾸면 늦게 온 409 로 창을 열지 않고 알리기만 한다', async () => {
    let release: (() => void) | undefined;
    const patch = http.patch(ET, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(release).toBeDefined());
    await chooseOption(user, screen.getByRole('combobox', { name: '온톨로지 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '온톨로지 선택' })).toHaveTextContent('건축물 대장'));
    release!();
    expect(await screen.findByText('보던 온톨로지가 바뀌어, 충돌한 변경은 저장하지 않았습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('다시 불러오기: 서버 버전이 캐시보다 계속 낮으면 3번만 받고 실패를 알린다', async () => {
    const patch = http.patch(ET, () => HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 }));
    const domainPatch = http.patch('/api/v1/ontology/1', () => HttpResponse.json({ schemaVersion: 9 }));
    let saved = false;
    let reloading = false;
    let reads = 0;
    const read = http.get('/api/v1/ontology/1', async () => {
      if (reloading) reads += 1;
      // 저장이 건 보정 조회는 끝내 도착하지 않게 둔다 — 캐시 버전(9)이 서버(1)보다 앞선 채로 남는다.
      else if (saved) await new Promise<void>(() => {});
      return HttpResponse.json(schemaWith('Building', 1));
    });
    const { user } = await openEntity(2, [patch, domainPatch, read]);
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    saved = true;
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    reloading = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('최신 내용을 불러오지 못했습니다.')).toBeInTheDocument();
    await sleep(200);
    expect(reads).toBe(3);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it.each([
    ['502 는 한 번 더 시도해 성공한다', 502, 2],
    ['429 는 다시 시도하지 않는다', 429, 1],
  ])('다시 불러오기: %s', async (_name, status, expectedReads) => {
    const { handlers, otherSessionSaved } = setup();
    let reloading = false;
    let reads = 0;
    const flakyRead = http.get('/api/v1/ontology/1', () => {
      if (!reloading) return undefined;
      reads += 1;
      return reads === 1 ? HttpResponse.json({ message: '일시 오류' }, { status }) : undefined;
    });
    const { user } = await openEntity(2, [flakyRead, ...handlers]);
    otherSessionSaved('복제타입-B2');
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    reloading = true;
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    if (status === 502) {
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument(), { timeout: 3000 });
      await waitFor(() => expect(field('타입 이름')).toHaveValue('복제타입-B2'));
    } else {
      expect(await screen.findByText('일시 오류')).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    }
    expect(reads).toBe(expectedReads);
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

  // WD-1720: 합친 덮어쓰기 재전송의 응답을 순번별로 정해 두 칸 409 를 합친 창까지 만든다(재전송은 앞 칸 → 뒤 칸 순서로 직렬 전송).
  async function mergedConflict(resendStatus: (n: number) => number) {
    const bodies: Array<{ type?: string; description?: string; expected?: object }> = [];
    const gates: Array<() => void> = [];
    let resends = 0;
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as (typeof bodies)[number];
      bodies.push(body);
      if (body.expected) {
        await new Promise<void>((resolve) => gates.push(resolve));
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      const status = resendStatus(++resends);
      if (status !== 200) return HttpResponse.json({ message: '서버 오류' }, { status });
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
    const resent = () => bodies.filter((b) => !b.expected);
    return { user, dialog, resent };
  }

  it('합친 덮어쓰기에서 앞 재전송이 실패하면 창이 남고, 다시 덮어쓰면 실패한 앞 칸만 보낸 뒤 닫힌다', async () => {
    const { user, dialog, resent } = await mergedConflict((n) => (n === 1 ? 500 : 200));
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    // 앞 칸이 실패해도 뒤 칸은 보낸다(앞 칸에 묶이지 않게) — 그래도 남은 칸이 있으니 창은 닫히지 않는다
    await waitFor(() => expect(resent()).toHaveLength(2));
    await sleep(300);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    // 다시 보내는 길은 충돌 창 하나다 — 칩 「재시도」가 함께 뜨면 이미 저장된 칸을 창이 모른 채 또 보낸다
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    const failed = resent()[0];
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent()).toHaveLength(3));
    expect(resent()[2]).toEqual(failed);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('합친 덮어쓰기에서 앞 칸이 404(삭제됨)면 뒤 칸은 저장되고 창이 닫힌다', async () => {
    const { user, dialog, resent } = await mergedConflict((n) => (n === 1 ? 404 : 200));
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('합친 덮어쓰기에서 앞 칸이 400(다시 보내도 같은 답)이고 뒤 칸이 저장되면 창은 닫히지만 칩은 저장됨이 아니다', async () => {
    const { user, dialog, resent } = await mergedConflict((n) => (n === 1 ? 400 : 200));
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await sleep(300);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
  });

  it('앞이 성공하고 뒤가 실패한 뒤 다시 덮어쓰면 실패한 칸만 다시 보내고 창이 닫힌다', async () => {
    const { user, dialog, resent } = await mergedConflict((n) => (n === 2 ? 500 : 200));
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent()).toHaveLength(2));
    await sleep(300);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const failed = resent()[1];
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent()).toHaveLength(3));
    expect(resent()[2]).toEqual(failed);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('단일 충돌 덮어쓰기가 404(삭제됨)면 다시 보내도 소용없으니 창이 닫힌다', async () => {
    const { patch } = singleConflict(() => 404);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('단일 충돌 덮어쓰기가 실패하면 창이 남는다', async () => {
    const { resent, patch } = singleConflict(() => 500);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toHaveLength(1));
    await sleep(300);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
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

/**
 * WD-1720 리뷰 후속 — 합친 덮어쓰기의 칩 표시, 다시 보내도 소용없는 4xx, 창이 닫힌 뒤 남은 재전송 실패의 칩 재시도,
 * 「엔티티 타입 + 도메인」 합친 충돌(이슈 재현 경로).
 */
describe('온톨로지 편집기 — 덮어쓰기 재전송 실패 처리(WD-1720 리뷰 후속)', () => {

  it('「엔티티 타입 + 도메인」 충돌이 합쳐진 덮어쓰기에서 타입 재전송이 실패하면 창이 남고 칩은 저장됨이 아니며, 다시 덮어쓰면 타입만 보낸다', async () => {
    const gates: Array<() => void> = [];
    const typeResent: Array<Record<string, unknown>> = [];
    const domainResent: Array<Record<string, unknown>> = [];
    const gate409 = async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
    };
    const typePatch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) return gate409();
      typeResent.push(body);
      // 첫 타입 재전송만 500 — 도메인 재전송(뒤 칸)은 성공한다
      if (typeResent.length === 1) return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      return HttpResponse.json(building((body.type as string) ?? 'Building'));
    });
    const domainPatch = http.patch('/api/v1/ontology/1', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) return gate409();
      domainResent.push(body);
      return HttpResponse.json({ schemaVersion: 2 });
    });
    const { user } = await openEntity(2, [typePatch, domainPatch]);
    await fill(user, field('타입 이름'), '이름A');
    await user.tab();
    await fill(user, screen.getByLabelText('도메인'), '도메인A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((release) => release());
    const dialog = await screen.findByRole('alertdialog');
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(domainResent).toHaveLength(1));
    expect(typeResent).toEqual([{ type: '이름A' }]);
    expect(domainResent[0]).toEqual({ domain: '도메인A' });
    await sleep(300);
    // 뒤 칸(도메인) 성공이 앞 칸 실패 표시를 지워 「저장됨」이 되면 일부만 저장된 것을 모두 저장된 것처럼 보인다
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(typeResent).toHaveLength(2);
    expect(domainResent).toHaveLength(1);
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('덮어쓰기가 400 이면 다시 보내도 같은 답이라 창이 닫히고 칩은 오류다', async () => {
    const { resent, patch } = singleConflict(() => 400);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(resent).toHaveLength(1);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
  });

  it('덮어쓰기 5xx 뒤 「계속 편집」으로 닫으면 칩 「재시도」가 실패한 칸을 기준값 없이 다시 보낸다', async () => {
    const { resent, patch } = singleConflict((n) => (n === 1 ? 500 : 200));
    const { user } = await openEntity(2, [patch]);
    await handOffName(user, resent, '복제타입-A2');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(resent).toHaveLength(2));
    expect(resent[1]).toEqual({ type: '복제타입-A2' });
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('덮어쓰기 요청 중 창을 닫은 뒤 5xx 로 끝나면 칩 「재시도」가 뜬다', async () => {
    let release: (() => void) | undefined;
    const { resent, patch } = singleConflict(async (n) => {
      if (n === 1) await new Promise<void>((resolve) => (release = resolve));
      return n === 1 ? 500 : 200;
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(release).toBeDefined());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    release?.();
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(resent).toHaveLength(2));
    expect(resent[1]).toEqual({ type: '복제타입-A2' });
  });
  it('두 번째 덮어쓰기 요청 중 창을 닫았는데 그 요청이 성공하면 칩은 저장됨이고 「재시도」가 남지 않는다', async () => {
    let release: (() => void) | undefined;
    const { resent, patch } = singleConflict(async (n) => {
      if (n === 2) await new Promise<void>((resolve) => (release = resolve));
      return n === 1 ? 500 : 200;
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toHaveLength(1));
    await sleep(300);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(release).toBeDefined());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    release?.();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('칩으로 넘긴 덮어쓰기 실패는 다른 칸 저장이 성공해도 사라지지 않는다', async () => {
    const { resent, patch } = singleConflict((n) => (n === 1 ? 503 : 200));
    const domainPatch = http.patch('/api/v1/ontology/1', () => HttpResponse.json({ schemaVersion: 2 }));
    const { user } = await openEntity(2, [patch, domainPatch]);
    await handOffName(user, resent, '복제타입-A2');
    // 다른 칸(도메인) 저장이 성공해도 넘긴 타입 이름 덮어쓰기는 서버에 없으니 칩이 「저장됨」이 되면 안 된다
    await fill(user, screen.getByLabelText('도메인'), '다른 도메인');
    await user.tab();
    await sleep(800);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(resent).toHaveLength(2));
    expect(resent[1]).toEqual({ type: '복제타입-A2' });
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('칩으로 넘긴 덮어쓰기 실패는 다른 요소의 삭제가 성공해도 「삭제됨」으로 덮이지 않는다(WD-1730)', async () => {
    const { resent, patch } = singleConflict(() => 503);
    let deleted = 0;
    const del = http.delete('/api/v1/ontology/1/relations/4', () => {
      deleted += 1;
      return HttpResponse.json({ schemaVersion: 2 });
    });
    const { user } = await openEntity(2, [patch, del]);
    await handOffName(user, resent, '복제타입-A2');
    await user.click(screen.getByTestId('outline-relation-4'));
    await user.click(await screen.findByTestId('relation-delete-trigger'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    // 삭제 응답이 화면에 반영된 뒤에 읽어야 단언이 공허하지 않다
    await waitFor(() => expect(screen.queryByTestId('outline-relation-4')).not.toBeInTheDocument());
    expect(deleted).toBe(1);
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.getByRole('button', { name: '재시도' })).toBeInTheDocument();
  });

  it('덮어쓰기를 두 번 눌러도 같은 칸 재전송은 한 번만 나간다', async () => {
    let release: (() => void) | undefined;
    const { resent, patch } = singleConflict(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return 200;
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    const button = within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' });
    await user.click(button);
    await waitFor(() => expect(release).toBeDefined());
    if (button.isConnected && !button.hasAttribute('disabled')) await user.click(button);
    await sleep(200);
    release?.();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(resent).toHaveLength(1);
  });


  it('칩으로 넘긴 칸을 새 값으로 다시 저장하면 옛 값은 버려지고 「재시도」가 남지 않는다', async () => {
    const { resent, patch } = singleConflict((n) => (n === 1 ? 500 : 200));
    const { user } = await openEntity(2, [patch]);
    await handOffName(user, resent, '복제타입-A2');
    await saveName(user, '복제타입-A3');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toHaveLength(2));
    expect(resent[1]).toEqual({ type: '복제타입-A3' });
    // 옛 값(A2)이 남아 있으면 칩이 오류로 남고, 재시도가 기준값 없이 나가 A3 을 되돌린다
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('같은 칸의 409 가 두 번 오면 새 값만 남겨, 덮어쓰기가 옛 값을 보내지 않는다', async () => {
    const gates: Array<() => void> = [];
    const resent: Array<Record<string, unknown>> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) {
        await new Promise<void>((resolve) => gates.push(resolve));
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      resent.push(body);
      if (resent.length === 1) return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      return HttpResponse.json(building(body.type as string));
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await waitFor(() => expect(gates).toHaveLength(1));
    await saveName(user, '이름AB');
    await waitFor(() => expect(gates).toHaveLength(2));
    // 새 요청의 응답이 먼저 와도 새 값이 남아야 한다
    gates[1]();
    const dialog = await screen.findByRole('alertdialog');
    gates[0]();
    await sleep(200);
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toHaveLength(1));
    await sleep(300);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(resent).toEqual([{ type: '이름AB' }, { type: '이름AB' }]);
  });

  it('넘긴 칸이 다시 충돌해 「다시 불러오기」로 버리면, 다음 저장 뒤에도 「재시도」가 되살아나지 않는다', async () => {
    const { resent, patch } = singleConflict(() => 503);
    const domainPatch = http.patch('/api/v1/ontology/1', () => HttpResponse.json({ schemaVersion: 2 }));
    const { user } = await openEntity(2, [patch, domainPatch]);
    await handOffName(user, resent, '복제타입-A2');
    await saveName(user, '복제타입-A3');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    await fill(user, screen.getByLabelText('도메인'), '다른 도메인');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    expect(resent).toHaveLength(1);
  });

  it('온톨로지를 바꾸면 앞 온톨로지에서 넘긴 실패가 칩에 남지 않고, 새 온톨로지의 저장은 저장됨이 된다', async () => {
    const { resent, patch } = singleConflict(() => 503);
    const domainPatch = http.patch('/api/v1/ontology/2', () => HttpResponse.json({ schemaVersion: 2 }));
    const { user } = await openEntity(2, [patch, domainPatch]);
    await handOffName(user, resent, '복제타입-A2');
    await chooseOption(user, screen.getByRole('combobox', { name: '온톨로지 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '온톨로지 선택' })).toHaveTextContent('건축물 대장'));
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    await fill(user, await screen.findByLabelText('도메인'), '새 대장');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    expect(resent).toHaveLength(1);
  });

  it('칩 「재시도」는 넘긴 칸들을 한꺼번에 보내지 않고 앞 응답을 받은 뒤 다음 칸을 보낸다', async () => {
    const gates: Array<() => void> = [];
    let release: (() => void) | undefined;
    const resent: Array<Record<string, unknown>> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) {
        await new Promise<void>((resolve) => gates.push(resolve));
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      resent.push(body);
      if (resent.length <= 2) return HttpResponse.json({ message: '서버 오류' }, { status: 503 });
      if (resent.length === 3) await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json(building((body.type as string) ?? '이름A'));
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((open) => open());
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toHaveLength(2));
    await sleep(300);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(release).toBeDefined());
    await sleep(200);
    expect(resent).toHaveLength(3); // 앞 칸 응답 전에는 뒤 칸이 나가지 않는다
    release?.();
    await waitFor(() => expect(resent).toHaveLength(4));
    expect(resent.slice(2)).toEqual(resent.slice(0, 2));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('충돌 창이 열리며 같은 값의 저장이 한 번 더 나가도(응답 전) 덮어쓰기는 요청을 보낸다', async () => {
    let expectedCount = 0;
    const resent: Array<Record<string, unknown>> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) {
        // 두 번째(초점 이동으로 나간) 요청은 끝까지 응답하지 않는다
        if (++expectedCount === 2) await new Promise(() => {});
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      resent.push(body);
      return HttpResponse.json(building(body.type as string));
    });
    const { user } = await openEntity(2, [patch]);
    // 초점을 칸에 둔 채 디바운스로 저장한다 — 창이 열릴 때 blur 가 같은 값을 다시 저장한다
    await fill(user, field('타입 이름'), '복제타입-A2');
    const dialog = await screen.findByRole('alertdialog');
    await secondSave(() => expectedCount);
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(resent).toEqual([{ type: '복제타입-A2' }]));
  });

  it('넘긴 실패가 있는 엔티티 타입을 삭제하면 칩은 삭제됨이고 「재시도」가 남지 않는다', async () => {
    const { resent, patch } = singleConflict(() => 503);
    const del = http.delete(ET, () => HttpResponse.json({ schemaVersion: 2, deletedRelationIds: [] }));
    const { user } = await openEntity(2, [patch, del]);
    await handOffName(user, resent, '복제타입-A2');
    await user.click(within(screen.getByTestId('entity-inspector')).getByRole('button', { name: /타입 삭제/ }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /삭제/ }));
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'deleted'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('칩 「재시도」로 넘긴 칸들을 차례로 보낼 때 앞 칸이 또 실패하면, 뒤 칸이 성공해도 칩은 오류이고 다시 「재시도」하면 실패한 칸만 보낸다', async () => {
    // 덮어쓰기 두 칸 실패 → 재시도에서 앞 칸만 또 실패
    const { log, gates, patch } = scriptedType([{ hold: 409 }, { hold: 409 }], [503, 503, 503]);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((open) => open());
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(log.resends).toHaveLength(2));
    await sleep(300);
    await clickInDialog(user, '계속 편집');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.resends).toHaveLength(4));
    await sleep(300);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.resends).toHaveLength(5));
    expect(log.resends[4]).toEqual(log.resends[2]);
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('창이 열리며 한 번 더 나간 같은 값의 저장도 5xx 면, 합친 덮어쓰기에서 실패한 칸이 「저장됨」으로 덮이지 않고 닫은 뒤 「재시도」로 다시 보낼 수 있다', async () => {
    const gates: Array<() => void> = [];
    let typeExpected = 0;
    const typeResent: Array<Record<string, unknown>> = [];
    const domainResent: unknown[] = [];
    const gate409 = async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
    };
    const typePatch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) {
        // 두 번째부터(초점 이동으로 나간 같은 값) 요청은 5xx 로 실패한다
        if (++typeExpected >= 2) return HttpResponse.json({ message: '서버 오류' }, { status: 503 });
        return gate409();
      }
      typeResent.push(body);
      if (typeResent.length === 1) return HttpResponse.json({ message: '서버 오류' }, { status: 503 });
      return HttpResponse.json(building(body.type as string));
    });
    const domainPatch = http.patch('/api/v1/ontology/1', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expected) return gate409();
      domainResent.push(body);
      return HttpResponse.json({ schemaVersion: 2 });
    });
    const { user } = await openEntity(2, [typePatch, domainPatch]);
    await fill(user, screen.getByLabelText('도메인'), '도메인A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(1));
    // 초점을 칸에 둔 채 디바운스로 저장한다 — 창이 열릴 때 blur 가 같은 값을 다시 저장한다
    await fill(user, field('타입 이름'), '이름A');
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[1]();
    await screen.findByRole('alertdialog');
    gates[0]();
    await secondSave(() => typeExpected);
    await sleep(300);
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(domainResent).toHaveLength(1));
    await waitFor(() => expect(typeResent).toHaveLength(1));
    await sleep(300);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    // 창이 닫히며 칸으로 돌아온 초점을 먼저 뺀다 — 이때 나가는 같은 값의 저장도 실패한다
    await screen.findByRole('button', { name: '재시도' });
    await user.tab();
    await sleep(500);
    const expectedBefore = typeExpected;
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(typeResent).toEqual([{ type: '이름A' }, { type: '이름A' }]));
    expect(domainResent).toHaveLength(1);
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    // 기준값이 실린 같은 저장은 함께 보내지 않는다(이미 덮어쓰기로 고른 충돌을 다시 묻게 된다)
    expect(typeExpected).toBe(expectedBefore);
  });

  it('같은 값의 새 저장이 아직 진행 중이면 덮어쓰기 실패를 「재시도」로 걸지 않고, 그 저장이 성공하면 칩은 저장됨이다', async () => {
    const { log, gates, patch } = scriptedType([409, { hold: 200 }], [503]);
    const { user } = await openEntity(2, [patch]);
    await fill(user, field('타입 이름'), '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(log.resends).toHaveLength(1));
    await sleep(300);
    await clickInDialog(user, '계속 편집');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    gates[0]();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  /** 도메인 저장이 응답을 기다리는 동안 타입 이름의 덮어쓰기가 실패해 칩으로 넘어간 상태를 만든다 */
  async function handOffWhileDomainPending() {
    const domain = heldDomain();
    // 첫 저장만 충돌하고, 새 값으로 다시 저장하면 성공한다
    const { log, patch } = scriptedType([409], [503]);
    const { user } = await openEntity(2, [patch, domain.patch]);
    await fill(user, screen.getByLabelText('도메인'), '도메인A');
    await user.tab();
    await waitFor(() => expect(domain.gate.release).toBeDefined());
    await handOffName(user, log.resends, '복제타입-A2');
    return { user, resent: log.resends, releaseDomain: () => domain.gate.release?.() };
  }

  it('다른 저장이 진행 중일 때 넘긴 칸을 새 값으로 저장하면, 모두 끝난 뒤 칩은 저장됨이고 「재시도」가 남지 않는다', async () => {
    const { user, resent, releaseDomain } = await handOffWhileDomainPending();
    await saveName(user, '복제타입-A3');
    await sleep(300);
    releaseDomain();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    expect(resent).toHaveLength(1);
  });

  it('다른 저장이 진행 중일 때 온톨로지를 바꿔도, 그 저장이 끝나면 넘긴 칸의 오류·「재시도」가 남지 않는다', async () => {
    const { user, releaseDomain } = await handOffWhileDomainPending();
    await chooseOption(user, screen.getByRole('combobox', { name: '온톨로지 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '온톨로지 선택' })).toHaveTextContent('건축물 대장'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    releaseDomain();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('새 값의 저장이 5xx 로 실패한 뒤 옛 값의 충돌 창에서 덮어쓰면, 보낼 것이 없어도 새 값의 실패와 「재시도」가 남는다', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 409 }, 503], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await waitFor(() => expect(gates).toHaveLength(1));
    await saveName(user, '이름AB');
    await waitFor(() => expect(log.saves).toHaveLength(2));
    await screen.findByRole('button', { name: '재시도' });
    gates[0]();
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(log.resends).toHaveLength(0);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.saves).toHaveLength(3));
    expect(log.saves[2]).toMatchObject({ type: '이름AB' });
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  it('같은 값의 저장이 5xx 로 실패한 칸을 「다시 불러오기」로 버리면 오류와 「재시도」도 거둔다', async () => {
    const { log, patch } = scriptedType([409, 503], []);
    const { user } = await openEntity(2, [patch]);
    await fill(user, field('타입 이름'), '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await sleep(300);
    await clickInDialog(user, '다시 불러오기');
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('다른 저장이 진행 중일 때 같은 값의 실패한 저장이 덮어쓰기로 저장되면, 모두 끝난 뒤 칩은 저장됨이다', async () => {
    const domain = heldDomain();
    const { log, patch } = scriptedType([409, 503], []);
    const { user } = await openEntity(2, [patch, domain.patch]);
    await fill(user, screen.getByLabelText('도메인'), '도메인A');
    await user.tab();
    await waitFor(() => expect(domain.gate.release).toBeDefined());
    await fill(user, field('타입 이름'), '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await sleep(300);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(log.resends).toHaveLength(1);
    domain.gate.release?.();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('덮어쓰기 요청 중 창을 닫고 온톨로지를 바꾼 뒤 그 요청이 실패하면 칩은 저장됨이 아니다', async () => {
    const { gates, patch } = scriptedType([409], [{ hold: 503 }]);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await chooseOption(user, screen.getByRole('combobox', { name: '온톨로지 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '온톨로지 선택' })).toHaveTextContent('건축물 대장'));
    gates[0]();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('합친 덮어쓰기에서 한 칸이 400 으로 끝났으면, 나머지 칸을 다시 덮어써 저장해도 칩은 저장됨이 아니다', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 409 }, { hold: 409 }], [400, 503]);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates.forEach((open) => open());
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(log.resends).toHaveLength(2));
    await sleep(300);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(log.resends).toHaveLength(3);
    await sleep(200);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
  });
});
