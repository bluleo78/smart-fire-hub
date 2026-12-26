import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { client } from '@/api/client';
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

async function saveName(user: User, value: string) {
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
type User = Awaited<ReturnType<typeof openEntity>>['user'];
const noChip = () => waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
const noDialog = () => waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
const noRetry = () => expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
const chipIs = (state: string) => waitFor(() => expect(saveChip()).toHaveAttribute('data-state', state));
const DROPPED = '보던 지식 모델이 바뀌어, 충돌한 변경은 저장하지 않았습니다.';
const clickInDialog = async (user: User, name: string) =>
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

/** 선택기로 온톨로지를 바꾼다 */
async function switchTo(user: User, name: RegExp) {
  await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), name);
  await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent(name));
}

/** 선택기를 쓰지 못할 때(충돌 창이 열림)의 전환 — 목록에서 온톨로지 1 이 빠졌다 돌아오게 한다 */
async function openWithList(writes: Parameters<typeof openEntity>[1]) {
  let hidden = false;
  const view = await openEntity(2, writes, {
    summaries: () => createOntologySummaries().filter((o) => !hidden || o.id !== 1),
  });
  const list = async (hide: boolean) => {
    hidden = hide;
    await view.queryClient.invalidateQueries({ queryKey: ['ontologies'] });
  };
  const dropCurrent = async () => {
    await list(true);
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '지식 모델 선택', hidden: true })).toHaveTextContent('건축물 대장'),
    );
  };
  const comeBack = async () => {
    await list(false);
    await switchTo(view.user, /화재조사 보고서/);
  };
  return { ...view, dropCurrent, comeBack };
}

/** 클라이언트가 받은 실패 응답 수 — 화면에 흔적이 없는 응답까지 처리 순서를 맞춘다. axios 는 요청할 때의 인터셉터를 쓰므로 먼저 건다 */
function countFailures() {
  const seen = { count: 0 };
  const id = client.interceptors.response.use(undefined, (error: unknown) => {
    seen.count += 1;
    return Promise.reject(error);
  });
  onTestFinished(() => client.interceptors.response.eject(id));
  return seen;
}

/** 이름을 저장해 충돌 창을 열고 덮어쓰기까지 실패시킨 뒤 「계속 편집」으로 닫는다 — 실패한 칸이 칩 「재시도」로 넘어간 상태 */
async function handOffName(user: User, resent: unknown[], value: string) {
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
    expect(await screen.findByText('보던 지식 모델이 바뀌어, 충돌한 변경은 저장하지 않았습니다.')).toBeInTheDocument();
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
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent('건축물 대장'));
    release!();
    expect(await screen.findByText('보던 지식 모델이 바뀌어, 충돌한 변경은 저장하지 않았습니다.')).toBeInTheDocument();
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
    const propDesc = within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 설명');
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
    const desc = within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 설명') as HTMLInputElement;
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
    // 새 요청의 응답이 먼저 와도 새 값이 남아야 한다. WD-1750: 뒤 저장의 409 는 앞 저장의 응답을 본 뒤에야 진짜 충돌인지
    // 알 수 있어, 창은 앞 저장의 응답까지 온 뒤에 열린다
    gates[1]();
    await sleep(100);
    gates[0]();
    const dialog = await screen.findByRole('alertdialog');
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
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent('건축물 대장'));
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
    await chooseOption(user, screen.getByRole('combobox', { name: '지식 모델 선택' }), /건축물 대장/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent('건축물 대장'));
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
    await switchTo(user, /건축물 대장/);
    gates[0]();
    // WD-1734: 앞 온톨로지의 늦은 실패는 토스트만 뜨고, 돌아오면 다시 보낼 수 있다
    expect(await screen.findByText('실패')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    await switchTo(user, /화재조사 보고서/);
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.getByRole('button', { name: '재시도' })).toBeInTheDocument();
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

describe('온톨로지 편집기 — 칸별 저장 상태(WD-1734)', () => {
  /** 이름 저장은 name 이 정한 상태로, 그 밖의 칸 저장은 200 으로 답한다. 'hold' 는 풀어 줄 때까지 기다렸다 409 */
  function nameFails(name: number | 'hold') {
    const bodies: Array<Record<string, unknown>> = [];
    const gates: Array<() => void> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      if (body.type === undefined) return HttpResponse.json(building('Building'));
      if (name === 'hold') await new Promise<void>((resolve) => gates.push(resolve));
      const status = name === 'hold' ? 409 : name;
      return HttpResponse.json({ code: status === 409 ? 'EDIT_CONFLICT' : undefined, message: '실패' }, { status });
    });
    return { bodies, gates, patch };
  }
  const domainSaved = () => http.patch('/api/v1/ontology/1', () => HttpResponse.json({ schemaVersion: 2 }));

  it('창이 열린 채 다른 칸이 저장돼도 저장됨이 아니다', async () => {
    const { bodies, gates, patch } = nameFails('hold');
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(gates).toHaveLength(1));
    await fill(user, field('설명'), '새 설명');
    gates[0]();
    await screen.findByRole('alertdialog');
    // 창이 초점을 가져가며 설명 칸의 blur 가 저장을 낸다
    await waitFor(() => expect(bodies).toHaveLength(2));
    await sleep(200);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    await clickInDialog(user, '계속 편집');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(saveChip()).toHaveAttribute('data-state', 'error');
  });

  it.each([503, 409])('이미 덮어쓴 값의 늦은 %s 는 실패도 새 충돌도 아니다', async (late) => {
    const { log, gates, patch } = scriptedType([409, { hold: late }], [200]);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    gates[0]();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    await sleep(200);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    expect(screen.queryByText(late === 409 ? '충돌' : '실패')).not.toBeInTheDocument();

    await saveName(user, '복제타입-A3');
    await waitFor(() => expect(log.saves).toHaveLength(3));
    expect(log.saves[2]).toEqual({ type: '복제타입-A3', expected: { type: '복제타입-A2' } });
  });

  it('실패한 이름을 원래 값으로 되돌리면 오류·재시도가 사라진다', async () => {
    const { bodies, patch } = nameFails(503);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('button', { name: '재시도' });
    await saveName(user, 'Building');
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
    await sleep(600);
    expect(bodies).toHaveLength(1);
  });

  it('400 으로 실패한 이름은 설명이 저장돼도 저장됨이 아니다', async () => {
    const { bodies, patch } = nameFails(400);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await waitFor(() => expect(bodies).toHaveLength(2));
    await sleep(200);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument();
  });

  it('400 으로 실패한 칸을 떠나면 다음 저장은 저장됨이다', async () => {
    const { patch } = nameFails(400);
    const { user } = await openEntity(2, [patch, domainSaved()]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    await user.click(screen.getByTestId('outline-entity-1'));
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
  });

  /** 이름 저장 409 → 「계속 편집」 → 초점 이동으로 또 나간 같은 저장의 409 가 연 창도 「계속 편집」으로 닫은 상태 */
  async function keepEditing(domain: ReturnType<typeof domainSaved>) {
    const { log, gates, patch } = scriptedType([409, { hold: 409 }], []);
    const { user } = await openEntity(2, [patch, domain]);
    const close = async () => {
      await clickInDialog(user, '계속 편집');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    };
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await close();
    gates[0]();
    await close();
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    return { user, log };
  }

  it('계속 편집으로 닫은 충돌은 다른 칸이 저장돼도 저장됨이 아니다', async () => {
    let domainSaves = 0;
    const domain = http.patch('/api/v1/ontology/1', () => {
      domainSaves += 1;
      return HttpResponse.json({ schemaVersion: 2 });
    });
    const { user, log } = await keepEditing(domain);
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    await user.tab();
    await waitFor(() => expect(domainSaves).toBe(1));
    // 저장 중에는 'saving' 이므로 도메인 저장이 끝난 뒤의 상태다
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(log.saves).toHaveLength(2);
  });

  it('계속 편집 뒤 원래 이름으로 되돌리면 충돌 표시가 사라지고 요청이 더 나가지 않는다', async () => {
    const { user, log } = await keepEditing(domainSaved());
    await saveName(user, 'Building');
    await waitFor(() => expect(screen.queryByTestId('save-status-chip')).not.toBeInTheDocument());
    // 다른 칸의 저장이 다녀올 때까지 이름 요청이 더 없다
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    await user.tab();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saved'));
    expect(log.saves).toHaveLength(2);
    expect(log.resends).toHaveLength(0);
  });

  it('다시 불러오기는 고르지 않은 다른 칸의 400 실패를 거두지 않는다', async () => {
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      return body.type === undefined
        ? HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 })
        : HttpResponse.json({ message: '실패' }, { status: 400 });
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await clickInDialog(user, '다시 불러오기');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await sleep(200);
    expect(saveChip()).toHaveAttribute('data-state', 'error');
  });
});

// WD-1734 — 나가 있는 재전송·앞선 저장이 있는 채 입력을 원래 이름으로 되돌린 경우
describe('온톨로지 편집기 — 요청 중 되돌리기(WD-1734)', () => {
  /** 이름 저장 409 → 충돌 창 → 「덮어쓰기」까지 누른 상태 */
  async function overwriteName(user: User, log: ReturnType<typeof scriptedType>['log']) {
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(log.resends).toHaveLength(1));
  }

  it.each([503, 400])('덮어쓰기 중 창을 닫고 되돌리면, 그 덮어쓰기의 %s 는 칩도 「재시도」도 남기지 않는다', async (status) => {
    const { log, gates, patch } = scriptedType([409, 409], [{ hold: status }]);
    const { user } = await openEntity(2, [patch]);
    await overwriteName(user, log);
    await user.keyboard('{Escape}');
    await noDialog();
    await saveName(user, 'Building');
    gates[0]();
    await noChip();
    noRetry();
    expect(log.saves).toHaveLength(2);
    expect(log.resends).toHaveLength(1);
  });

  it('넘긴 덮어쓰기의 「재시도」가 나간 사이 되돌리면, 실패해도 저장됨이 아니고 다시 보내지 않는다', async () => {
    const { log, gates, patch } = scriptedType([409, 409], [503, { hold: 503 }]);
    const { user } = await openEntity(2, [patch]);
    await overwriteName(user, log);
    const dialog = screen.getByRole('alertdialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: '계속 편집' })).not.toHaveAttribute('aria-disabled', 'true'),
    );
    await clickInDialog(user, '계속 편집');
    await noDialog();
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.resends).toHaveLength(2));
    await saveName(user, 'Building');
    gates[0]();
    await noChip();
    noRetry();
    expect(log.saves).toHaveLength(2);
    expect(log.resends).toHaveLength(2);
  });

  it('앞 저장이 나가 있어도 마지막 저장이 끝났으면 되돌리기가 그 실패를 거두고, 앞 저장의 실패도 남지 않는다', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 503 }, 503], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await saveName(user, '복제타입-A3');
    await screen.findByRole('button', { name: '재시도' });
    await saveName(user, 'Building');
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'saving'));
    noRetry();
    gates[0]();
    await noChip();
    noRetry();
    expect(log.saves).toHaveLength(2);
  });

  it('마지막 저장이 나가 있으면 그냥 지나간 blur 가 그 실패를 지우지 않는다', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 503 }, { hold: 503 }], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await saveName(user, 'Building');
    await waitFor(() => expect(gates).toHaveLength(2));
    await user.click(field('타입 이름'));
    await user.tab();
    gates[1]();
    await waitFor(() => expect(saveChip()).toHaveAttribute('data-state', 'error'));
    expect(screen.getByRole('button', { name: '재시도' })).toBeInTheDocument();
    expect(log.saves).toHaveLength(2);
  });

  /** 이름 저장 503 → 「재시도」 보류 → 그 사이 원래 이름으로 되돌린 상태 */
  async function revertDuringRetry(saves: Array<number | { hold: number }>) {
    const script = scriptedType(saves, []);
    const { user } = await openEntity(2, [script.patch]);
    await saveName(user, '복제타입-A2');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(script.gates).toHaveLength(1));
    await saveName(user, 'Building');
    return { user, ...script };
  }
  const restored = { type: 'Building', expected: { type: '복제타입-A2' } };

  it('재시도가 나간 사이 이름을 되돌리면 재시도가 성공해도 되돌린 이름이 화면과 서버에 남는다(WD-1750)', async () => {
    const { log, gates } = await revertDuringRetry([503, { hold: 200 }, { hold: 200 }]);
    expect(field('타입 이름')).toHaveValue('Building');
    gates[0]();
    await waitFor(() => expect(log.saves).toHaveLength(3));
    expect(log.saves[2]).toEqual(restored);
    // 재시도의 응답(A2)이 캐시에 들어온 뒤에도 입력은 되돌린 이름이다
    await sleep(200);
    expect(field('타입 이름')).toHaveValue('Building');
    expect(saveChip()).toHaveAttribute('data-state', 'saving');
    gates[1]();
    await chipIs('saved');
    await sleep(200);
    expect(field('타입 이름')).toHaveValue('Building');
    expect(log.saves).toHaveLength(3);
  });

  it('되돌린 값의 저장이 503 이면 오류와 재시도가 보인다(WD-1750)', async () => {
    const { user, log, gates } = await revertDuringRetry([503, { hold: 200 }, 503]);
    gates[0]();
    await waitFor(() => expect(log.saves).toHaveLength(3));
    await chipIs('error');
    await sleep(200);
    // 서버에는 재시도한 이름이 있다 — 되돌린 입력은 저장 안 된 값으로 남는다
    expect(field('타입 이름')).toHaveValue('Building');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await chipIs('saved');
    expect(log.saves).toHaveLength(4);
    expect(log.saves[3]).toEqual(restored);
    expect(field('타입 이름')).toHaveValue('Building');
  });

  it('앞 저장이 나가 있는 채 마지막 저장이 실패해 되돌리면, 앞 저장이 성공한 뒤 되돌린 이름을 이어 저장한다(WD-1750)', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 200 }, 503, { hold: 200 }], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await saveName(user, '복제타입-A3');
    await screen.findByRole('button', { name: '재시도' });
    await saveName(user, 'Building');
    gates[0]();
    await waitFor(() => expect(log.saves).toHaveLength(3));
    expect(log.saves[2]).toEqual(restored);
    await sleep(200);
    expect(field('타입 이름')).toHaveValue('Building');
    gates[1]();
    await chipIs('saved');
    await sleep(200);
    expect(field('타입 이름')).toHaveValue('Building');
    expect(log.saves).toHaveLength(3);
  });

  /**
   * 기준값을 정말로 견주는 이름 저장 서버 — 답할 때의 이름이 expected 와 다르면 409 다. steps 는 요청 순서대로의 상태이고(남은 것은 200),
   * hold 는 풀어 줄 때까지 처리하지 않는다.
   */
  function comparingServer(steps: Array<number | { hold: number }>) {
    const state = { name: 'Building', version: 1, bodies: [] as Array<{ type: string; expected?: { type: string } }> };
    const gates: Array<() => void> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as (typeof state.bodies)[number];
      const step = steps[state.bodies.push(body) - 1] ?? 200;
      if (typeof step !== 'number') await new Promise<void>((resolve) => gates.push(resolve));
      const status = typeof step === 'number' ? step : step.hold;
      if (status !== 200) return HttpResponse.json({ message: '실패' }, { status });
      if (body.expected && body.expected.type !== state.name) {
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });
      }
      state.name = body.type;
      state.version += 1;
      return HttpResponse.json({ ...building(state.name), schemaVersion: state.version });
    });
    const read = http.get('/api/v1/ontology/1', () => HttpResponse.json(schemaWith(state.name, state.version)));
    return { state, gates, handlers: [patch, read] };
  }
  /** 충돌 창 없이 name 이 화면·서버에 남고 저장됨이다 */
  async function expectSaved(state: ReturnType<typeof comparingServer>['state'], name: string) {
    await waitFor(() => expect(state.name).toBe(name));
    await sleep(300);
    await noDialog();
    expect(field('타입 이름')).toHaveValue(name);
    await chipIs('saved');
  }
  /** 되돌린 이름을 이어 저장해 화면·서버에 남았다 */
  async function expectRestored(state: ReturnType<typeof comparingServer>['state']) {
    await waitFor(() => expect(state.bodies.at(-1)?.type).toBe('Building'));
    await expectSaved(state, 'Building');
  }

  /** 되돌린 이름만 남고, 버린 A3 은 서버에 다시 나가지 않았다 */
  async function expectDiscarded(state: ReturnType<typeof comparingServer>['state'], failures: { count: number }) {
    await waitFor(() => expect(failures.count).toBe(3));
    await sleep(300);
    expect(state.bodies.map((b) => b.type)).toEqual(['이름A2', '이름A3', '이름A3']);
    expect(state.name).toBe('Building');
    expect(field('타입 이름')).toHaveValue('Building');
    await noDialog();
    noRetry();
  }

  it('앞 저장과 재시도가 함께 나간 채 되돌리고 앞 저장이 실패하면, 거짓 409 를 받은 재시도를 다시 보내지 않는다(WD-1750)', async () => {
    const failures = countFailures();
    const { state, gates, handlers } = comparingServer([{ hold: 503 }, 503, { hold: 200 }]);
    const { user } = await openEntity(2, handlers);
    await saveName(user, '이름A2');
    await saveName(user, '이름A3');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(2));
    await saveName(user, 'Building');
    gates[0]();
    await waitFor(() => expect(failures.count).toBe(2));
    gates[1]();
    await expectDiscarded(state, failures);
  });

  it('앞 저장 둘이 나간 채 마지막 저장이 실패해 되돌린 뒤 첫 저장만 성공하면, 첫 저장의 이름을 기준으로 되돌린다(WD-1750)', async () => {
    const failures = countFailures();
    const { state, gates, handlers } = comparingServer([{ hold: 200 }, { hold: 503 }, 503]);
    const { user } = await openEntity(2, handlers);
    await saveName(user, '이름A1');
    await saveName(user, '이름A2');
    await waitFor(() => expect(gates).toHaveLength(2));
    await saveName(user, '이름A3');
    await screen.findByRole('button', { name: '재시도' });
    await saveName(user, 'Building');
    gates[1]();
    await waitFor(() => expect(failures.count).toBe(2));
    gates[0]();
    await expectRestored(state);
    expect(state.bodies.at(-1)).toEqual({ type: 'Building', expected: { type: '이름A1' } });
  });

  it('재시도가 저장된 뒤 이어 친 이름은 그 저장을 기준으로 보내 충돌 창이 뜨지 않는다(WD-1750)', async () => {
    const { state, gates, handlers } = comparingServer([503, { hold: 200 }]);
    const { user } = await openEntity(2, handlers);
    await saveName(user, '이름A2');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    // 새 이름을 치는 사이(디바운스 전) 재시도가 저장된다
    await fill(user, field('타입 이름'), '이름A3');
    gates[0]();
    await expectSaved(state, '이름A3');
    expect(state.bodies.at(-1)).toEqual({ type: '이름A3', expected: { type: '이름A2' } });
  });

  it('재시도가 나간 사이 겹쳐 낸 두 저장 중 앞이 실패하면, 뒤 저장은 재시도한 이름을 기준으로 다시 보낸다(WD-1750)', async () => {
    const failures = countFailures();
    const { state, gates, handlers } = comparingServer([503, { hold: 200 }, { hold: 503 }, { hold: 200 }]);
    const { user } = await openEntity(2, handlers);
    await saveName(user, '이름A1');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    await saveName(user, '이름A2');
    await saveName(user, '이름A3');
    await waitFor(() => expect(gates).toHaveLength(3));
    gates[0]();
    await waitFor(() => expect(state.name).toBe('이름A1'));
    gates[1]();
    await waitFor(() => expect(failures.count).toBe(2));
    gates[2]();
    await expectSaved(state, '이름A3');
    expect(state.bodies.at(-1)).toEqual({ type: '이름A3', expected: { type: '이름A1' } });
  });

  it('앞 저장을 기다리는 사이 되돌린 이름은 다시 보내지 않는다(WD-1750)', async () => {
    const failures = countFailures();
    const { state, gates, handlers } = comparingServer([{ hold: 503 }, 503, 200]);
    const { user } = await openEntity(2, handlers);
    await saveName(user, '이름A2');
    await saveName(user, '이름A3');
    // 재시도는 앞 저장의 값을 기준으로 실어 409 를 받고, 앞 저장이 끝나기를 기다린다
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(failures.count).toBe(2));
    await saveName(user, 'Building');
    gates[0]();
    await expectDiscarded(state, failures);
  });

  it('겹친 두 저장 사이에 도메인의 새 응답이 먼저 와도 이름이 앞 저장의 값으로 돌아가지 않는다(WD-1750)', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const gates: Array<() => void> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      const schemaVersion = bodies.push(body) + 1;
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json({ ...building(body.type as string), schemaVersion });
    });
    const domainPatch = http.patch('/api/v1/ontology/1', () => HttpResponse.json({ schemaVersion: 4 }));
    // 최초 로드 뒤의 재조회는 답하지 않는다 — 다시 받기 전까지의 화면을 본다
    let loaded = false;
    const read = http.get('/api/v1/ontology/1', async () => {
      if (loaded) await new Promise(() => {});
      return HttpResponse.json(schemaWith('Building'));
    });
    const { user } = await openEntity(2, [patch, domainPatch, read]);
    loaded = true;
    await saveName(user, '이름A');
    await saveName(user, '이름B');
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    await waitFor(() => expect(screen.getByTestId('outline-entity-2')).toHaveTextContent('이름A'));
    await fill(user, screen.getByLabelText('도메인'), '새 도메인');
    await user.tab();
    await sleep(200);
    gates[1]();
    await chipIs('saved');
    await sleep(200);
    expect(field('타입 이름')).toHaveValue('이름B');
    // 바로 고쳐도 서버에 있는 이름이 기준값이라 거짓 충돌이 나지 않는다
    await saveName(user, '이름C');
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]).toEqual({ type: '이름C', expected: { type: '이름B' } });
    gates[2]();
    await chipIs('saved');
  });

  it('재시도가 나간 사이 해상도 정책을 되돌리면 재시도가 성공해도 되돌린 정책이 남는다(WD-1750)', async () => {
    const bodies: Array<{ resolution: 'exact' | 'embedding' }> = [];
    const gates: Array<() => void> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as { resolution: 'exact' | 'embedding' };
      bodies.push(body);
      if (bodies.length === 1) return HttpResponse.json({ message: '실패' }, { status: 503 });
      await new Promise<void>((resolve) => gates.push(resolve));
      return HttpResponse.json(
        createEntityTypeMutation({
          id: 2,
          type: 'Building',
          description: '',
          naming: '',
          resolution: body.resolution,
          properties: [],
        }),
      );
    });
    const { user } = await openEntity(2, [patch]);
    const select = () => screen.getByRole('combobox', { name: '해상도 정책' });
    await chooseOption(user, select(), '정확 매칭');
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    await chooseOption(user, select(), '임베딩 해소');
    gates[0]();
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]).toEqual({ resolution: 'embedding', expected: { resolution: 'exact' } });
    await sleep(200);
    expect(select()).toHaveTextContent('임베딩 해소');
    gates[1]();
    await chipIs('saved');
    await sleep(200);
    expect(select()).toHaveTextContent('임베딩 해소');
  });
});

// WD-1734 — 온톨로지를 바꾸면 칩·「재시도」는 지금 보는 온톨로지의 것만 보인다
describe('온톨로지 편집기 — 온톨로지 전환(WD-1734)', () => {
  const MIXED = '보던 지식 모델이 바뀌어, 충돌한 변경 중 아직 보내지 않은 것은 저장하지 않았습니다.';
  const toB = (user: User) => switchTo(user, /건축물 대장/);
  const toA = (user: User) => switchTo(user, /화재조사 보고서/);

  /** 이름·설명이 함께 충돌한 창에서 「덮어쓰기」를 눌러 첫 칸(이름)만 나간 상태 */
  async function twoCellOverwrite(first: number) {
    const script = scriptedType([{ hold: 409 }, { hold: 409 }], [{ hold: first }]);
    const view = await openWithList([script.patch]);
    await saveName(view.user, '이름A');
    await fill(view.user, field('설명'), '설명A');
    await view.user.tab();
    await waitFor(() => expect(script.gates).toHaveLength(2));
    script.gates.forEach((open) => open());
    await clickInDialog(view.user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(script.gates).toHaveLength(3));
    return { ...view, ...script };
  }

  it('덮어쓰는 중 닫고 다른 온톨로지에 갔다 돌아온 뒤 503 이면 오류와 재시도가 뜬다', async () => {
    const { log, gates, patch } = scriptedType([409], [{ hold: 503 }]);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(1));
    await user.keyboard('{Escape}');
    await noDialog();
    await toB(user);
    await toA(user);
    gates[0]();
    await chipIs('error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.resends).toHaveLength(2));
    await chipIs('saved');
  });

  it('이름 저장 503 뒤 온톨로지를 바꾸면 새 화면의 저장은 저장됨이고, 돌아오면 재시도가 있다', async () => {
    const { patch } = scriptedType([503], []);
    const domain = http.patch('/api/v1/ontology/2', () => HttpResponse.json({ schemaVersion: 4 }));
    const { user } = await openEntity(2, [patch, domain]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('button', { name: '재시도' });
    await toB(user);
    await noChip();
    noRetry();
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    await fill(user, await screen.findByLabelText('도메인'), '새 대장');
    await user.tab();
    await chipIs('saved');
    noRetry();
    await toA(user);
    await chipIs('error');
    expect(screen.getByRole('button', { name: '재시도' })).toBeInTheDocument();
  });

  it('계속 편집으로 닫은 충돌은 온톨로지를 바꾸면 남지 않는다', async () => {
    const { log, patch } = scriptedType([409, 409], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await clickInDialog(user, '계속 편집');
    await noDialog();
    await chipIs('error');
    await toB(user);
    await noChip();
    expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
    await toA(user);
    await noChip();
    noRetry();
    expect(log.saves).toHaveLength(2);
  });

  it('한 칸 덮어쓰기가 나간 뒤 바뀌면 「저장하지 않았습니다」를 알리지 않는다', async () => {
    const { log, gates, patch } = scriptedType([409], [{ hold: 503 }]);
    const { user, dropCurrent } = await openWithList([patch]);
    await saveName(user, '복제타입-A2');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(1));
    await dropCurrent();
    await noDialog();
    gates[0]();
    expect(await screen.findByText('실패')).toBeInTheDocument();
    await noChip();
    noRetry();
    expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
    expect(screen.queryByText(MIXED)).not.toBeInTheDocument();
    expect(log.resends).toHaveLength(1);
  });

  it.each([false, true])(
    '두 칸 중 앞만 나간 뒤 바뀌면 뒤 칸은 보내지 않고 섞인 안내를 한다(응답 전에 돌아옴: %s)',
    async (returns) => {
      const { log, gates, dropCurrent, comeBack } = await twoCellOverwrite(200);
      await dropCurrent();
      await noDialog();
      expect(await screen.findByText(MIXED)).toBeInTheDocument();
      expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
      if (returns) await comeBack();
      gates[2]();
      await noChip();
      noRetry();
      expect(log.resends).toHaveLength(1);
    },
  );

  it('창이 열린 채 덮어쓰기가 503 으로 끝난 뒤 바뀌면, 돌아와 재시도할 수 있다', async () => {
    const { log, patch } = scriptedType([409], [503]);
    const { user, dropCurrent, comeBack } = await openWithList([patch]);
    await saveName(user, '복제타입-A2');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() =>
      expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
    await dropCurrent();
    await noDialog();
    await noChip();
    expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
    await comeBack();
    await chipIs('error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.resends).toHaveLength(2));
    await chipIs('saved');
  });

  it('「재시도」 묶음이 두 칸 사이일 때 바꾸면 뒤 칸은 보내지 않고, 돌아와 다시 보낼 수 있다', async () => {
    const { log, gates, patch } = scriptedType([503, 503, { hold: 200 }], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '이름A');
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(log.saves).toHaveLength(2));
    await chipIs('error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    await toB(user);
    gates[0]();
    await noChip();
    noRetry();
    expect(log.saves).toHaveLength(3);
    await toA(user);
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.saves).toHaveLength(4));
    expect(log.saves[3]).toMatchObject({ description: '설명A' });
    await chipIs('saved');
  });

  it('바꾼 뒤 늦게 온 400 은 토스트만 뜨고 돌아와도 오류가 아니다', async () => {
    const { gates, patch } = scriptedType([{ hold: 400 }], []);
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(gates).toHaveLength(1));
    await toB(user);
    gates[0]();
    expect(await screen.findByText('실패')).toBeInTheDocument();
    await noChip();
    await toA(user);
    await noChip();
    noRetry();
  });

  it('바꾼 뒤 늦게 실패한 속성 추가는 사라진 폼 대신 토스트로 알린다', async () => {
    let release: (() => void) | undefined;
    const post = http.post(`${ET}/properties`, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ message: '속성 추가 실패' }, { status: 500 });
    });
    const { user } = await openEntity(2, [post]);
    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    await user.click(screen.getByRole('button', { name: 'Building 속성 추가' }));
    await waitFor(() => expect(release).toBeDefined());
    await toB(user);
    release!();
    expect(await screen.findByText('속성 추가 실패')).toBeInTheDocument();
    await noChip();
    noRetry();
  });

  it.each([200, 503])('덮어쓰는 중 같은 값의 409 가 또 온 뒤 바뀌면 안내 없이 나간 덮어쓰기를 따른다(%s)', async (status) => {
    const { log, gates, patch } = scriptedType([409, { hold: 409 }], [{ hold: status }]);
    const { user, dropCurrent, comeBack } = await openWithList([patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    await chipIs('error');
    await dropCurrent();
    await noDialog();
    gates[1]();
    if (status === 200) await chipIs('saved');
    else {
      expect(await screen.findByText('실패')).toBeInTheDocument();
      await noChip();
    }
    expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
    expect(screen.queryByText(MIXED)).not.toBeInTheDocument();
    await comeBack();
    if (status === 200) {
      noRetry();
      expect(saveChip()).toHaveAttribute('data-state', 'saved');
    } else {
      await chipIs('error');
      await user.click(screen.getByRole('button', { name: '재시도' }));
      await chipIs('saved');
      noRetry();
    }
    expect(log.resends).toHaveLength(status === 200 ? 1 : 2);
    expect(log.saves).toHaveLength(2);
  });

  it('바꾸기 전에 이미 실패한 400 칸과 속성 추가는 전환이 버려 돌아와도 없다', async () => {
    const { patch } = scriptedType([400], []);
    const post = http.post(`${ET}/properties`, () => HttpResponse.json({ message: '속성 추가 실패' }, { status: 500 }));
    const { user } = await openEntity(2, [patch, post]);
    await saveName(user, '복제타입-A2');
    await chipIs('error');
    await fill(user, screen.getByLabelText('새 속성 이름'), '진화시간');
    await user.click(screen.getByRole('button', { name: 'Building 속성 추가' }));
    await screen.findByRole('button', { name: '재시도' });
    await toB(user);
    await noChip();
    noRetry();
    await toA(user);
    await noChip();
    noRetry();
  });

  /** 이름 저장 409 → 창 → 같은 값의 저장이 한 번 더 나가 응답 전 → 「덮어쓰기」가 나가 있는 상태. gates[0]=중복 저장, gates[1]=덮어쓰기 */
  async function overwriteWithDuplicate(resend: number) {
    const script = scriptedType([409, { hold: 409 }], [{ hold: resend }]);
    const view = await openWithList([script.patch]);
    await saveName(view.user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => script.log.saves.length);
    await clickInDialog(view.user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(script.gates).toHaveLength(2));
    return { ...view, ...script };
  }

  /** 돌아온 화면의 「재시도」가 그 값을 한 번만 보내 저장한다 */
  async function retryOnce(user: User, resends: unknown[]) {
    await chipIs('error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await chipIs('saved');
    noRetry();
    expect(resends).toHaveLength(2);
  }

  it('중복 409 뒤 창을 닫고 바꿔도, 나간 덮어쓰기가 503 이면 돌아와 다시 보낸다', async () => {
    const { user, log, gates, comeBack, dropCurrent } = await overwriteWithDuplicate(503);
    gates[0]();
    await chipIs('error');
    await user.keyboard('{Escape}');
    await noDialog();
    await dropCurrent();
    gates[1]();
    expect(await screen.findByText('실패')).toBeInTheDocument();
    await noChip();
    await comeBack();
    await retryOnce(user, log.resends);
    expect(log.saves).toHaveLength(2);
  });

  it.each([503, 200])('바꾼 뒤에 온 중복 409 는 알리지 않고 나간 덮어쓰기(%s)를 따른다', async (status) => {
    const failed = countFailures();
    const { user, log, gates, comeBack, dropCurrent } = await overwriteWithDuplicate(status);
    await dropCurrent();
    await noDialog();
    expect(failed.count).toBe(1);
    gates[0]();
    await waitFor(() => expect(failed.count).toBe(2));
    gates[1]();
    if (status === 200) await chipIs('saved');
    else {
      expect(await screen.findByText('실패')).toBeInTheDocument();
      await noChip();
    }
    expect(screen.queryByText(DROPPED)).not.toBeInTheDocument();
    await comeBack();
    if (status === 503) await retryOnce(user, log.resends);
    else {
      noRetry();
      expect(saveChip()).toHaveAttribute('data-state', 'saved');
      expect(log.resends).toHaveLength(1);
    }
    expect(log.saves).toHaveLength(2);
  });

  it('차례를 기다리던 칸에 중복 409 가 온 뒤 바꿨다가 돌아와도 그 칸은 보내지 않는다', async () => {
    const { log, gates, patch } = scriptedType([{ hold: 409 }, { hold: 409 }, { hold: 409 }], [{ hold: 200 }]);
    const { user, dropCurrent, comeBack } = await openWithList([patch]);
    await saveName(user, '이름A');
    await fill(user, field('설명'), '설명A');
    await user.tab();
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    gates[1]();
    await screen.findByRole('alertdialog');
    fireEvent.blur(screen.getByRole('textbox', { name: '설명', hidden: true }));
    await waitFor(() => expect(gates).toHaveLength(3));
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(4));
    gates[2]();
    await chipIs('error');
    await dropCurrent();
    await noDialog();
    expect(await screen.findByText(MIXED)).toBeInTheDocument();
    await comeBack();
    gates[3]();
    await noChip();
    noRetry();
    expect(log.resends).toHaveLength(1);
  });
});

// WD-1734 — 칩 「재시도」로 나간 덮어쓰기(p1)는 창을 잠그지 않아, 같은 값의 409 가 새 창(p2)을 열 수 있다
describe('온톨로지 편집기 — 재시도 중 다시 뜬 충돌 창(WD-1734)', () => {
  // 모달 뒤의 버튼도 센다
  const retryButtons = () => screen.queryAllByRole('button', { name: '재시도', hidden: true });
  const unlocked = () =>
    waitFor(() =>
      expect(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' })).not.toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    );
  const blurName = () => fireEvent.blur(document.querySelector('[data-testid="entity-inspector"] input')!);

  /** 이름 409 → 덮어쓰기 503 → Esc 로 닫아 「재시도」로 넘긴 상태 */
  async function handOff(user: User) {
    await saveName(user, '복제타입-A2');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await screen.findByText('실패');
    await unlocked();
    await user.keyboard('{Escape}');
    await noDialog();
  }

  /** 「재시도」(p1)가 나가 있는 채 같은 값의 blur 저장이 409 를 받아 창(p2)이 열린 상태. gates[0]=p1 */
  async function windowDuringRetry(resends: Parameters<typeof scriptedType>[1], reads: Parameters<typeof openEntity>[1] = []) {
    const script = scriptedType([409, 409], resends);
    const view = await openEntity(2, [...reads, script.patch]);
    await handOff(view.user);
    await view.user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(script.gates).toHaveLength(1));
    blurName();
    await screen.findByRole('alertdialog');
    return { ...view, ...script };
  }

  it('「다시 불러오기」로 버린 값은 나가 있던 재시도가 503 이어도 다시 보내지 않는다', async () => {
    const { user, log, gates } = await windowDuringRetry([503, { hold: 503 }]);
    await clickInDialog(user, '다시 불러오기');
    await noDialog();
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
    gates[0]();
    await noChip();
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(2);
    expect(log.saves).toHaveLength(2);
  });

  it('다시 불러오기가 실패하면 아무것도 버리지 않는다', async () => {
    let fail = false;
    const read = http.get('/api/v1/ontology/1', () => (fail ? HttpResponse.json({ message: '불러오기 실패' }, { status: 403 }) : undefined));
    const { user, log, gates } = await windowDuringRetry([503, { hold: 503 }], [read]);
    fail = true;
    await clickInDialog(user, '다시 불러오기');
    await screen.findByText('불러오기 실패');
    gates[0]();
    await waitFor(() => expect(screen.getAllByText('실패')).toHaveLength(2));
    await chipIs('error');
    await unlocked();
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await noDialog();
    await chipIs('saved');
    expect(log.resends).toHaveLength(3);
  });

  it('새 창에서 덮어쓰면 창 하나만 그 칸을 맡고, 둘 다 503 이면 닫은 뒤 「재시도」 하나가 한 번 보낸다', async () => {
    const { user, log, gates } = await windowDuringRetry([503, { hold: 503 }, { hold: 503 }]);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    await waitFor(() => expect(screen.getAllByText('실패')).toHaveLength(2));
    gates[1]();
    await unlocked();
    await chipIs('error');
    expect(retryButtons()).toHaveLength(0);
    await clickInDialog(user, '계속 편집');
    await noDialog();
    expect(retryButtons()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await chipIs('saved');
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(4);
  });

  it('새 창의 덮어쓰기가 아직 안 보낸 칸일 때 온톨로지를 바꾸면, 나가 있던 재시도의 503 은 돌아와 다시 보낼 수 있다', async () => {
    const { log, gates, patch } = scriptedType([409, { hold: 409 }, { hold: 409 }], [503, { hold: 503 }, { hold: 200 }]);
    const { user, dropCurrent, comeBack } = await openWithList([patch]);
    await handOff(user);
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    await fill(user, field('설명'), '설명A');
    await user.tab();
    blurName();
    await waitFor(() => expect(gates).toHaveLength(3));
    // 설명 칸의 409 가 먼저 와야 창의 차례가 설명 → 이름이 된다
    gates[1]();
    await screen.findByRole('alertdialog');
    gates[2]();
    await chipIs('error');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(4));
    await dropCurrent();
    await noDialog();
    gates[0]();
    await waitFor(() => expect(screen.getAllByText('실패')).toHaveLength(2));
    gates[3]();
    await noChip();
    await comeBack();
    await chipIs('error');
    await user.click(screen.getByRole('button', { name: '재시도' }));
    await chipIs('saved');
    expect(log.resends).toHaveLength(4);
    expect(log.resends[3]).toEqual({ type: '복제타입-A2' });
  });

  /** 풀어 줄 때까지 붙잡는 「다시 불러오기」 — 남이 이름을 「복제타입-B2」로 바꿨고, 타입 1 의 새 이름으로 반영을 알아본다 */
  function slowReload() {
    const state = { on: false, gates: [] as Array<() => void> };
    const read = http.get('/api/v1/ontology/1', async () => {
      if (!state.on) return undefined;
      await new Promise<void>((resolve) => state.gates.push(resolve));
      const schema = schemaWith('복제타입-B2', 2);
      return HttpResponse.json({ ...schema, entities: schema.entities.map((e) => (e.id === 1 ? { ...e, type: '새사고' } : e)) });
    });
    const start = async (user: User) => {
      state.on = true;
      await clickInDialog(user, '다시 불러오기');
      await waitFor(() => expect(state.gates).toHaveLength(1));
    };
    const land = async () => {
      state.gates[0]();
      await waitFor(() => expect(screen.getByTestId('outline-entity-1')).toHaveTextContent('새사고'));
    };
    /** 조회 중 Esc 로 닫은 뒤의 늦은 응답 — 버려지므로(WD-1729) 화면에 반영되지 않는다. 바뀌지 않음은 waitFor 로 잴 수 없어 처리될 시간을 둔다 */
    const landDismissed = async () => {
      state.gates[0]();
      await sleep(100);
      expect(screen.getByTestId('outline-entity-1')).not.toHaveTextContent('새사고');
    };
    return { read, start, land, landDismissed };
  }
  const nameInput = () => screen.getByRole('textbox', { name: '타입 이름', hidden: true });

  /** 다시 불러오는 중 Esc 로 닫고 새 이름 W 를 저장해, 그 실패 응답이 불러오기가 끝나기 앞·뒤에 온 상태 */
  async function saveWhileReloading(status: number, order: string) {
    const failed = countFailures();
    const reload = slowReload();
    const { log, gates, patch } = scriptedType([409, { hold: status }], []);
    const { user } = await openEntity(2, [reload.read, patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await reload.start(user);
    await user.keyboard('{Escape}');
    await noDialog();
    await saveName(user, '새이름W');
    await waitFor(() => expect(gates).toHaveLength(1));
    const fail = async () => {
      gates[0]();
      await waitFor(() => expect(failed.count).toBe(2));
    };
    for (const step of order === '앞' ? [fail, reload.landDismissed] : [reload.landDismissed, fail]) await step();
    await chipIs('error');
    return { user, log };
  }

  it.each(['앞', '뒤'])('다시 불러오는 중에 새로 낸 저장의 503 은 불러오기가 끝나기 %s에 와도 재시도로 남는다', async (order) => {
    const { user, log } = await saveWhileReloading(503, order);
    expect(screen.getByText('실패')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(log.saves).toHaveLength(3));
    expect(log.saves[2]).toMatchObject({ type: '새이름W' });
    await chipIs('saved');
    expect(field('타입 이름')).toHaveValue('새이름W');
  });

  it.each(['앞', '뒤'])('다시 불러오는 중에 새로 낸 저장의 409 는 불러오기가 끝나기 %s에 와도 창이 뜬다', async (order) => {
    const { user, log } = await saveWhileReloading(409, order);
    await screen.findByRole('alertdialog');
    await unlocked();
    expect(nameInput()).toHaveValue('새이름W');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await noDialog();
    expect(log.resends).toEqual([{ type: '새이름W' }]);
    await chipIs('saved');
    expect(field('타입 이름')).toHaveValue('새이름W');
  });

  it('불러오는 중에 새로 낸 저장이 나가 있어도 입력은 그 값을 지킨다', async () => {
    const reload = slowReload();
    const { gates, patch } = scriptedType([409, { hold: 503 }], []);
    const { user } = await openEntity(2, [reload.read, patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await reload.start(user);
    await user.keyboard('{Escape}');
    await noDialog();
    await saveName(user, '새이름W');
    await waitFor(() => expect(gates).toHaveLength(1));
    await reload.landDismissed();
    expect(field('타입 이름')).toHaveValue('새이름W');
    gates[0]();
    await screen.findByRole('button', { name: '재시도' });
    expect(field('타입 이름')).toHaveValue('새이름W');
  });

  it('불러오는 사이 창에 합쳐 든 더 새 충돌은 창과 입력에 남는다', async () => {
    const failed = countFailures();
    const reload = slowReload();
    const { log, gates, patch } = scriptedType([409, { hold: 409 }], []);
    const { user } = await openEntity(2, [reload.read, patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    await secondSave(() => log.saves.length);
    await reload.start(user);
    gates[0]();
    await waitFor(() => expect(failed.count).toBe(2));
    await reload.land();
    await unlocked();
    expect(nameInput()).toHaveValue('복제타입-A2');
    await chipIs('error');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await noDialog();
    await chipIs('saved');
    expect(log.resends).toEqual([{ type: '복제타입-A2' }]);
  });

  it.each(['앞', '뒤'])('다시 불러오기로 버린 재시도는, 다시 넣은 값의 409 가 전환 %s에 와도 안내를 막지 않는다', async (order) => {
    const failed = countFailures();
    const { log, gates, patch } = scriptedType([409, 409, { hold: 409 }], [503, { hold: 503 }]);
    const { user, dropCurrent, comeBack } = await openWithList([patch]);
    await handOff(user);
    await user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(gates).toHaveLength(1));
    blurName();
    await clickInDialog(user, '다시 불러오기');
    await noDialog();
    await waitFor(() => expect(field('타입 이름')).toHaveValue('Building'));
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(gates).toHaveLength(2));
    if (order === '앞') {
      gates[1]();
      await screen.findByRole('alertdialog');
    }
    await dropCurrent();
    if (order === '뒤') gates[1]();
    expect(await screen.findByText(DROPPED)).toBeInTheDocument();
    // 409 셋과 첫 덮어쓰기 503 뒤, 버린 재시도의 503 까지 받는다
    await waitFor(() => expect(failed.count).toBe(4));
    gates[0]();
    await waitFor(() => expect(failed.count).toBe(5));
    await noChip();
    await comeBack();
    await noChip();
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(2);
  });

  it.each(['창을 닫은 뒤', '창이 열린 채'])('새 창의 덮어쓰기가 503 이어도 %s 나가 있던 재시도가 저장되면 저장됨이다', async (when) => {
    const { user, log, gates } = await windowDuringRetry([503, { hold: 200 }, 503]);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(screen.getAllByText('실패')).toHaveLength(2));
    await unlocked();
    if (when === '창을 닫은 뒤') {
      await clickInDialog(user, '계속 편집');
      await noDialog();
      await chipIs('error');
    }
    gates[0]();
    await noDialog();
    await chipIs('saved');
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(3);
  });

  it('고르지 않은 새 창은 나가 있던 재시도가 같은 값을 저장하면 닫힌다', async () => {
    const { log, gates } = await windowDuringRetry([503, { hold: 200 }]);
    gates[0]();
    await noDialog();
    await chipIs('saved');
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(2);
  });

  /** 「재시도」(이름)가 나가 있는 채 설명·이름이 함께 충돌한 창. gates[0]=재시도, 창의 차례는 설명 → 이름 */
  async function twoCellWindowDuringRetry(resends: Parameters<typeof scriptedType>[1], reads: Parameters<typeof openEntity>[1] = []) {
    const failed = countFailures();
    const script = scriptedType([409, { hold: 409 }, { hold: 409 }], resends);
    const view = await openEntity(2, [...reads, script.patch]);
    await handOff(view.user);
    await view.user.click(await screen.findByRole('button', { name: '재시도' }));
    await waitFor(() => expect(script.gates).toHaveLength(1));
    await fill(view.user, field('설명'), '설명A');
    await view.user.tab();
    blurName();
    await waitFor(() => expect(script.gates).toHaveLength(3));
    script.gates[1]();
    await screen.findByRole('alertdialog');
    script.gates[2]();
    await waitFor(() => expect(failed.count).toBe(4));
    return { ...view, ...script };
  }
  const nameSaved = () => waitFor(() => expect(screen.getByTestId('outline-entity-2')).toHaveTextContent('복제타입-A2'));

  it('나가 있던 재시도가 저장되면 창에서 그 칸만 빠지고 다른 칸은 남는다', async () => {
    const { user, log, gates } = await twoCellWindowDuringRetry([503, { hold: 200 }]);
    gates[0]();
    await nameSaved();
    await chipIs('error');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await noDialog();
    await chipIs('saved');
    expect(log.resends).toHaveLength(3);
    expect(log.resends[2]).toEqual({ description: '설명A' });
  });

  it('두 칸을 덮어쓰는 중 한 칸이 저장돼 창에서 빠져도, 나머지가 끝나면 창이 닫힌다', async () => {
    const { user, gates } = await twoCellWindowDuringRetry([503, { hold: 200 }, { hold: 200 }]);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await waitFor(() => expect(gates).toHaveLength(4));
    gates[0]();
    await nameSaved();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    gates[3]();
    await noDialog();
    await chipIs('saved');
    expect(retryButtons()).toHaveLength(0);
  });

  it('두 칸을 다시 불러오는 중 한 칸이 저장돼 창에서 빠져도, 불러오기가 끝나면 창이 닫힌다', async () => {
    const reload = slowReload();
    const { user, gates } = await twoCellWindowDuringRetry([503, { hold: 200 }], [reload.read]);
    await reload.start(user);
    gates[0]();
    await nameSaved();
    await reload.land();
    await noDialog();
    expect(retryButtons()).toHaveLength(0);
  });

  it('덮어쓰기가 503 인 채 요소가 삭제되면, 창을 닫아도 오류·재시도가 되살아나지 않는다', async () => {
    let release: (() => void) | undefined;
    const del = http.delete(ET, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ schemaVersion: 2, deletedRelationIds: [] });
    });
    const { log, gates, patch } = scriptedType([{ hold: 409 }], [503]);
    const { user } = await openEntity(2, [patch, del]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(gates).toHaveLength(1));
    await user.click(within(screen.getByTestId('entity-inspector')).getByRole('button', { name: /타입 삭제/ }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /삭제/ }));
    await waitFor(() => expect(release).toBeDefined());
    await noDialog();
    gates[0]();
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await screen.findByText('실패');
    await unlocked();
    release!();
    await waitFor(() => expect(screen.queryByTestId('outline-entity-2')).not.toBeInTheDocument());
    await clickInDialog(user, '계속 편집');
    await noDialog();
    await chipIs('deleted');
    expect(retryButtons()).toHaveLength(0);
    expect(log.resends).toHaveLength(1);
  });
});

describe('온톨로지 편집기 — 사라진 요소와 선택 상자의 실패(WD-1734 리뷰 후속)', () => {
  it('다른 사람이 지운 타입의 저장이 404 면 같은 타입의 다른 칸 실패도 「재시도」에서 빠진다', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      bodies.push(body);
      return HttpResponse.json({ message: '실패' }, { status: body.type === undefined ? 404 : 503 });
    });
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await screen.findByRole('button', { name: '재시도' });
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await screen.findByText(/이미 삭제된 요소입니다/);
    await waitFor(() => expect(screen.queryByRole('button', { name: '재시도' })).not.toBeInTheDocument());
    expect(saveChip()).toHaveAttribute('data-state', 'error');
    expect(bodies).toHaveLength(2);
  });

  it('404 보다 먼저 나간 다른 칸의 저장이 뒤늦게 503 이어도 「재시도」가 생기지 않는다', async () => {
    let release: (() => void) | undefined;
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.type === undefined) return HttpResponse.json({ message: '실패' }, { status: 404 });
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ message: '늦은 실패' }, { status: 503 });
    });
    const seen = countFailures();
    const { user } = await openEntity(2, [patch]);
    await saveName(user, '복제타입-A2');
    await waitFor(() => expect(release).toBeDefined());
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await screen.findByText(/이미 삭제된 요소입니다/);
    release!();
    await waitFor(() => expect(seen.count).toBe(2));
    await chipIs('error');
    noRetry();
    expect(screen.queryByText('늦은 실패')).not.toBeInTheDocument();
  });

  it('해상도 정책 저장이 503 이면 고른 값이 남고, 원래 값을 다시 고르면 오류·재시도가 사라진다', async () => {
    const bodies: unknown[] = [];
    const patch = http.patch(ET, async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ message: '실패' }, { status: 503 });
    });
    const { user } = await openEntity(2, [patch]);
    const select = () => screen.getByRole('combobox', { name: '해상도 정책' });
    expect(select()).toHaveTextContent('임베딩 해소');
    await chooseOption(user, select(), '정확 매칭');
    await screen.findByRole('button', { name: '재시도' });
    expect(select()).toHaveTextContent('정확 매칭');
    expect(bodies).toEqual([{ resolution: 'exact', expected: { resolution: 'embedding' } }]);
    await chooseOption(user, select(), '임베딩 해소');
    await noChip();
    expect(bodies).toHaveLength(1);
  });

  it('속성 자료형 저장이 503 이면 고른 값이 남고, 원래 값을 다시 고르면 오류·재시도가 사라진다', async () => {
    const bodies: unknown[] = [];
    const patch = http.patch('/api/v1/ontology/1/entity-types/4/properties/1', async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json({ message: '실패' }, { status: 503 });
    });
    const { user } = await openEntity(4, [patch]);
    const select = () => within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 타입');
    await chooseOption(user, select(), 'date');
    await screen.findByRole('button', { name: '재시도' });
    expect(select()).toHaveTextContent('date');
    await chooseOption(user, select(), 'number');
    await noChip();
    expect(bodies).toEqual([{ dataType: 'date', expected: { dataType: 'number' } }]);
  });

  /** 해상도 정책을 「정확 매칭」으로 바꾼다. 응답은 scriptedType 과 같게 정한다 */
  async function pickExact(...script: Parameters<typeof scriptedType>) {
    const { log, patch } = scriptedType(...script);
    const { user } = await openEntity(2, [patch]);
    const select = () => screen.getByRole('combobox', { name: '해상도 정책' });
    await chooseOption(user, select(), '정확 매칭');
    await waitFor(() => expect(log.saves).toHaveLength(1));
    return { user, log, select };
  }
  const conflict409 = () => HttpResponse.json({ code: 'EDIT_CONFLICT', message: '충돌' }, { status: 409 });

  it('선택 상자 저장이 400 이면 원래 값으로 돌아가 같은 값을 바로 다시 고를 수 있다', async () => {
    const { user, log, select } = await pickExact([400], []);
    await waitFor(() => expect(select()).toHaveTextContent('임베딩 해소'));
    await chipIs('error');
    noRetry();
    await chooseOption(user, select(), '정확 매칭');
    await waitFor(() => expect(log.saves).toHaveLength(2));
  });

  it('선택 상자의 충돌 창을 「계속 편집」으로 닫으면 원래 값으로 돌아가 다시 고를 수 있다', async () => {
    const { user, log, select } = await pickExact([409], []);
    await clickInDialog(user, '계속 편집');
    await noDialog();
    await waitFor(() => expect(select()).toHaveTextContent('임베딩 해소'));
    await chipIs('error');
    await chooseOption(user, select(), '정확 매칭');
    await waitFor(() => expect(log.saves).toHaveLength(2));
  });

  it('선택 상자 충돌을 덮어쓰다 503 인 채 닫으면 고른 값과 「재시도」가 남는다', async () => {
    const { user, select } = await pickExact([409], [503]);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await screen.findByText('실패');
    await clickInDialog(user, '계속 편집');
    await screen.findByRole('button', { name: '재시도' });
    expect(select()).toHaveTextContent('정확 매칭');
  });

  const typeRejected = () =>
    HttpResponse.json({ code: 'ONTOLOGY_PROPERTY_TYPE_CONFLICTS_WITH_MAPPING', message: '매핑과 맞지 않음' }, { status: 409 });
  const PROP1 = '/api/v1/ontology/1/entity-types/4/properties/1';
  const dataType = () => within(screen.getByTestId('property-row-1')).getByLabelText('Damage.피해액 속성 타입');

  it('충돌 창의 덮어쓰기가 매핑 자료형 409 면 선택 상자가 원래 자료형으로 돌아간다', async () => {
    const patch = http.patch(PROP1, async ({ request }) =>
      ((await request.json()) as { expected?: unknown }).expected ? conflict409() : typeRejected(),
    );
    const { user } = await openEntity(4, [patch]);
    await chooseOption(user, dataType(), 'date');
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await screen.findByText('매핑과 맞지 않음');
    await noDialog();
    await waitFor(() => expect(dataType()).toHaveTextContent('number'));
  });

  it('앞서 고른 자료형의 늦은 매핑 409 는 그 뒤에 고른 값을 되돌리지 않는다', async () => {
    const gates: Array<() => void> = [];
    const patch = http.patch(PROP1, async ({ request }) => {
      const body = (await request.json()) as { dataType: string };
      await new Promise<void>((resolve) => gates.push(resolve));
      return body.dataType === 'date' ? typeRejected() : HttpResponse.json({ message: '실패' }, { status: 503 });
    });
    const { user } = await openEntity(4, [patch]);
    await chooseOption(user, dataType(), 'date');
    await waitFor(() => expect(gates).toHaveLength(1));
    await chooseOption(user, dataType(), 'text');
    await waitFor(() => expect(gates).toHaveLength(2));
    gates[0]();
    await screen.findByText('매핑과 맞지 않음');
    await sleep(100);
    expect(dataType()).toHaveTextContent('text');
    gates[1]();
    await screen.findByRole('button', { name: '재시도' });
    expect(dataType()).toHaveTextContent('text');
  });

  it('404 뒤에 나간 덮어쓰기의 503 은 조용히 사라지지 않고 창에 남는다', async () => {
    let release: (() => void) | undefined;
    const patch = http.patch(ET, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.type !== undefined) return body.expected ? conflict409() : HttpResponse.json({ message: '덮어쓰기 실패' }, { status: 503 });
      await new Promise<void>((resolve) => (release = resolve));
      return HttpResponse.json({ message: '없음' }, { status: 404 });
    });
    const { user } = await openEntity(2, [patch]);
    await fill(user, field('설명'), '새 설명');
    await user.tab();
    await waitFor(() => expect(release).toBeDefined());
    await saveName(user, '복제타입-A2');
    await screen.findByRole('alertdialog');
    release!();
    await screen.findByText(/이미 삭제된 요소입니다/);
    await clickInDialog(user, '내 변경으로 덮어쓰기');
    await screen.findByText('덮어쓰기 실패');
    await sleep(100);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
