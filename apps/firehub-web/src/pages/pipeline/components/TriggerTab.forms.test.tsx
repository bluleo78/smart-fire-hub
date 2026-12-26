/**
 * 트리거 추가·편집 창(폼) 시험(WD-1439) — pipeline-triggers.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 대상: 스케줄·웹훅·API·데이터셋 변경 폼의 payload·검증 문구·aria 연결(WD-1225·WD-1229·WD-1232)·「다음 5회」 서버 미리보기(WD-391)·
 *       편집 창의 저장 흐름(WD-107·WD-113·WD-220·WD-366·WD-882·WD-1193). 창은 TriggerTab 을 통해 연다(⋯ 메뉴·「새 트리거」).
 * 목록·메뉴·충돌·연쇄 폼은 TriggerTab.test.tsx 에 있다.
 * 제출 실패 뒤의 포커스 이동·칩 키보드 탐색·포커스 링은 happy-dom 이 거짓으로 통과하기 쉬워 E2E 에 판정 태그로 남겼다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { createTrigger } from '../../../../e2e/factories/pipeline.factory';
import {
  API,
  captureRequests,
  chooseOption,
  expectNoRequest,
  fill,
  findToast,
  noContent,
  renderPipeline,
  triggerTabHandlers,
} from '../pipelineTest.test-helpers';
import TriggerTab from './TriggerTab';

type Tab = ReturnType<typeof renderTab>;

/** 고를 수 있는 데이터셋 */
const FIRE_HISTORY = { id: 42, name: '화재 이력', tableName: 'fire_history' };
const DISPATCH_LOG = { id: 43, name: '출동 기록', tableName: 'dispatch_log' };

/** 트리거 탭을 올린다 */
function renderTab(opts: {
  triggers?: ReturnType<typeof createTrigger>[];
  datasets?: { id: number; name: string; tableName: string }[];
  handlers?: RequestHandler[];
}) {
  return renderPipeline(<TriggerTab pipelineId={1} />, {
    path: '/pipelines/1',
    handlers: [...(opts.handlers ?? []), ...triggerTabHandlers({ triggers: opts.triggers, datasets: opts.datasets })],
  });
}

/** 「새 트리거」→ 유형 선택까지 간다. 열린 창을 돌려준다 */
async function openAdd(user: Tab['user'], type: RegExp) {
  await user.click(await screen.findByRole('button', { name: /새 트리거/ }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('heading', { name: '새 트리거' })).toBeVisible();
  await user.click(within(dialog).getByRole('button', { name: type }));
  return dialog;
}

/** ⋯ 메뉴로 트리거의 편집 창을 연다 */
async function openEdit(user: Tab['user'], name: string) {
  await user.click(await screen.findByRole('button', { name: `트리거 "${name}" 작업` }));
  await user.click(await screen.findByRole('menuitem', { name: '편집' }));
  return screen.findByRole('dialog', { name: /트리거 편집/ });
}

/** 스케줄 폼의 cron 입력 칸 */
const cronInputOf = (dialog: HTMLElement) => dialog.querySelector('input[placeholder*="* * *"]') as HTMLInputElement;

/** IP 형식 오류 문구(IP_INPUT_ERROR 와 같은 문자열) */
const IP_ERROR = '올바른 IPv4 주소 또는 CIDR 표기법을 입력하세요 (예: 192.168.1.1 또는 10.0.0.0/24)';
/** cron 형식 오류 문구 */
const CRON_ERROR = '유효하지 않은 Cron 표현식입니다';

describe('트리거 추가 — 스케줄·웹훅 (pipeline-triggers.spec)', () => {
  it('스케줄 트리거 추가 — cron + concurrencyPolicy 가 POST payload 로 전송된다', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 10, name: '매일 아침 9시', triggerType: 'SCHEDULE', config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /스케줄.*Cron/);

    await fill(user, within(dialog).getByLabelText(/^이름/), '매일 아침 9시');
    await fill(user, within(dialog).getByLabelText('설명'), '오전 배치 실행');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '매일 아침 9시',
      triggerType: 'SCHEDULE',
      description: '오전 배치 실행',
      config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
    });
  });

  it('웹훅 트리거 추가 — secret 을 POST payload 로 전송하고, 만든 뒤에는 평문 시크릿을 칸에서 지운다 (WD-1192)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 11, name: 'GitHub webhook', triggerType: 'WEBHOOK', config: { webhookId: 'abc-123', secret: 'my-secret-key' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /웹훅.*HTTP POST/);

    await fill(user, within(dialog).getByLabelText(/^이름/), 'GitHub webhook');
    await fill(user, within(dialog).getByPlaceholderText('HMAC-SHA256 서명 검증에 사용할 시크릿 키'), 'my-secret-key');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: 'GitHub webhook', triggerType: 'WEBHOOK', config: { secret: 'my-secret-key' } });

    // WD-1192: 만든 뒤에는 입력한 평문 시크릿을 화면 상태에서 지운다 — 비활성 칸에 남지 않는다
    expect(await within(dialog).findByText('웹훅 URL')).toBeVisible();
    expect(within(dialog).getByLabelText('시크릿 키 (선택)')).toHaveValue('');
  });

  it('웹훅 트리거 추가 — 공백만 넣은 시크릿은 서버 응답대로 「시크릿 없음」을 안내한다 (WD-1192)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 12, name: 'Blank secret webhook', triggerType: 'WEBHOOK', config: { webhookId: 'abc-123', hasSecret: false } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /웹훅.*HTTP POST/);

    await fill(user, within(dialog).getByLabelText(/^이름/), 'Blank secret webhook');
    const secretInput = within(dialog).getByPlaceholderText('HMAC-SHA256 서명 검증에 사용할 시크릿 키');
    await fill(user, secretInput, '   ');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText('시크릿 없음 — 서명 없이 수신합니다.')).toBeVisible();
    expect(within(dialog).queryByText('시크릿 설정됨 — 수신 시 서명을 검증합니다.')).toBeNull();
    // 비활성 칸에 ••• 가 남지 않는다
    expect(secretInput).toHaveValue('');
  });

  it('웹훅 트리거 추가 — 생성 후 창이 유지되고 웹훅 URL 이 보이며 칸이 잠기고 닫기로 닫힌다 (refs #28·#656)', async () => {
    // 생성 응답에 webhookId 포함 — WebhookTriggerForm 의 URL 표시 UI 활성화 조건
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 13, name: '슬랙 알림 웹훅', triggerType: 'WEBHOOK', config: { webhookId: 'wh-test-uuid-1234', secret: '' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /웹훅.*HTTP POST/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '슬랙 알림 웹훅');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    // 생성 후 창이 닫히지 않고 유지되어야 함 (버그 #28 회귀 방지) + 웹훅 URL 표시
    expect(await within(dialog).findByText('웹훅 URL')).toBeVisible();
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(within(dialog).getByText(/wh-test-uuid-1234/)).toBeVisible();

    // 생성 완료 후에는 이름뿐 아니라 시크릿 키 입력란도 비활성화되어야 함 (#656 회귀 방지)
    expect(within(dialog).getByLabelText(/^이름/)).toBeDisabled();
    expect(within(dialog).getByPlaceholderText('HMAC-SHA256 서명 검증에 사용할 시크릿 키')).toBeDisabled();
    expect(within(dialog).getByText('시크릿 키는 수정할 수 없습니다', { exact: false })).toBeVisible();

    // 푸터의 텍스트 「닫기」 버튼(X 아이콘의 sr-only 버튼과 구분하기 위해 data-slot="button" 으로 고른다)
    const closeBtn = within(dialog).getAllByRole('button', { name: '닫기' }).find((b) => b.getAttribute('data-slot') === 'button');
    expect(closeBtn).toBeDefined();
    await user.click(closeBtn as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('웹훅 트리거 추가 창이 서명 헤더·값 형식·GitHub 동작을 안내한다 (WD-404)', async () => {
    const { user } = renderTab({});
    const dialog = await openAdd(user, /웹훅.*HTTP POST/);
    expect(within(dialog).getByText('X-Hub-Signature-256', { exact: true })).toBeVisible();
    expect(within(dialog).getByText('X-Hub-Signature', { exact: true })).toBeVisible();
    expect(within(dialog).getByText(/요청 본문 원문을 시크릿으로 HMAC-SHA256 한 16진수/)).toBeVisible();
    expect(within(dialog).getByText(/sha256=5d41402abc4b2a76/)).toBeVisible();
    expect(within(dialog).getByText('GitHub 웹훅은 시크릿만 같게 넣으면 그대로 동작합니다.')).toBeVisible();
  });
});

describe('트리거 편집 — 스케줄·웹훅 저장 (pipeline-triggers.spec)', () => {
  /** 매일 9시 스케줄(편집 대상) */
  const schedule = createTrigger({
    id: 5,
    name: '기존 스케줄',
    triggerType: 'SCHEDULE',
    config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' },
  });

  it('설명을 지우고 저장하면 빈 description 이 PUT 에 실린다 (WD-113)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/6', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 6, name: '설명 있는 스케줄', description: '지울 설명', triggerType: 'SCHEDULE', config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } })],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '설명 있는 스케줄');
    const desc = within(dialog).getByLabelText('설명');
    expect(desc).toHaveValue('지울 설명');
    await fill(user, desc, '');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toHaveProperty('description', '');
    expect(put.calls[0].body).toMatchObject({ name: '설명 있는 스케줄' });
  });

  it('웹훅은 hasSecret 으로 시크릿 설정 상태를 보이고 PUT 에 암호문을 싣지 않는다 (WD-220)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/7', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 7, name: '서명 웹훅', triggerType: 'WEBHOOK', config: { webhookId: 'wh-wd220', hasSecret: true } })],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '서명 웹훅');
    expect(within(dialog).getByText('시크릿 설정됨 — 수신 시 서명을 검증합니다.')).toBeVisible();
    expect(within(dialog).getByPlaceholderText('설정됨 (보안상 표시하지 않습니다)')).toBeDisabled();

    await fill(user, within(dialog).getByLabelText(/^이름/), '서명 웹훅 (수정)');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '서명 웹훅 (수정)', config: { webhookId: 'wh-wd220' } });
    expect((put.calls[0].body as { config: Record<string, unknown> }).config).not.toHaveProperty('secretEncrypted');
  });

  it('웹훅 시크릿이 없으면 「시크릿 없음」을 보인다 (WD-220)', async () => {
    const { user } = renderTab({
      triggers: [createTrigger({ id: 8, name: '서명 없는 웹훅', triggerType: 'WEBHOOK', config: { webhookId: 'wh-wd220-none', hasSecret: false } })],
    });
    const dialog = await openEdit(user, '서명 없는 웹훅');
    expect(within(dialog).getByText('시크릿 없음 — 서명 없이 수신합니다.')).toBeVisible();
  });

  it('이름 변경 후 PUT payload 를 보낸다', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => ({ ...schedule, name: '수정된 스케줄' }));
    const { user } = renderTab({ triggers: [schedule], handlers: [put.handler] });
    const dialog = await openEdit(user, '기존 스케줄');
    expect(within(dialog).getByText('트리거 편집')).toBeVisible();

    await fill(user, within(dialog).getByLabelText(/^이름/), '수정된 스케줄');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '수정된 스케줄' });
  });

  it('유효하지 않은 cron 표현식을 입력하면 에러가 보이고 저장이 차단된다 (refs #641)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({ triggers: [schedule], handlers: [put.handler] });
    const dialog = await openEdit(user, '기존 스케줄');

    await fill(user, cronInputOf(dialog), 'invalid-cron');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    // 에러 메시지 표시, API 미호출 — 잘못된 값이 저장되면 안 된다
    expect(await within(dialog).findByText(CRON_ERROR)).toBeVisible();
    await expectNoRequest(put.calls);
  });

  it('1분보다 잦은 cron 은 안내되고 저장이 차단되며, 매분으로 고치면 저장된다 (WD-366)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({ triggers: [schedule], handlers: [put.handler] });
    const dialog = await openEdit(user, '기존 스케줄');

    const message = /실행 주기는 1분보다 짧게 할 수 없습니다/;
    const cronInput = cronInputOf(dialog);
    await fill(user, cronInput, '* * * * * *');

    // 입력 중 바로 안내, 저장 시도해도 PUT 없음
    expect(await within(dialog).findByText(message)).toBeVisible();
    expect(cronInput).toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(within(dialog).getByText(message)).toBeVisible();
    await expectNoRequest(put.calls);

    // 매분(초 칸 숫자 하나)으로 고치면 안내가 사라지고 그 값으로 저장된다
    await fill(user, cronInput, '0 * * * * *');
    await waitFor(() => expect(within(dialog).queryByText(message)).toBeNull());
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { cron: '0 * * * * *' } });
  });

  it('잘못된 cron 저장 실패 후 값을 고치면 오류 문구가 즉시 사라진다 (refs #638, #641)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({ triggers: [schedule], handlers: [put.handler] });
    const dialog = await openEdit(user, '기존 스케줄');
    const cronInput = cronInputOf(dialog);

    // 1차: 잘못된 cron 으로 저장 시도 → 오류 표시 확인
    await fill(user, cronInput, 'invalid cron here');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText(CRON_ERROR)).toBeVisible();
    await expectNoRequest(put.calls);

    // 값을 유효한 cron 으로 고침 — 재제출 없이도 stale 오류 문구가 사라져야 함
    await fill(user, cronInput, '0 9 * * *');
    await waitFor(() => expect(within(dialog).queryByText(CRON_ERROR)).toBeNull());

    // 재제출 시 정상적으로 저장됨
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
  });

  it('프리셋으로 cron 을 바꿔 저장하면 「다음 실행」이 새 시각으로 갱신된다 (WD-107)', async () => {
    // 서버가 생성 시 정규화해 돌려주는 형태(6필드)와 trigger_state 에서 꺼낸 UTC nextFireTime 을 그대로 흉내 낸다
    const OLD_NEXT = '2026-10-20T18:00:00Z'; // 03:00 Asia/Seoul
    const NEW_NEXT = '2026-10-21T00:00:00Z'; // 09:00 Asia/Seoul
    const existing = createTrigger({
      id: 5, name: '매일새벽', description: '', triggerType: 'SCHEDULE',
      config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' }, nextFireTime: OLD_NEXT,
    });
    const updated = { ...existing, config: { cron: '0 0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' }, nextFireTime: NEW_NEXT };
    // 목록 GET 은 PUT 전후로 응답이 바뀌는 상태형이다 — 고정 응답이면 재조회 여부를 증명하지 못한다
    let saved = false;
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => {
      saved = true;
      return noContent(); // 실제 API 는 204 No Content 를 돌려준다
    });
    const { user } = renderTab({
      triggers: [existing],
      handlers: [http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([saved ? updated : existing])), put.handler],
    });
    // 화면과 같은 방식(ko-KR 로케일)으로 기대 문구를 만든다 — 시각은 UTC epoch 숫자로 넘겨 문자열 파싱 시간대 함정(#691)을 피한다
    const oldText = new Date(Date.UTC(2026, 9, 20, 18)).toLocaleString('ko-KR');
    const newText = new Date(Date.UTC(2026, 9, 21, 0)).toLocaleString('ko-KR');
    expect(await screen.findByText(`다음 실행: ${oldText}`, { exact: false })).toBeVisible();

    const dialog = await openEdit(user, '매일새벽');
    await user.click(within(dialog).getByRole('button', { name: '매일 09:00' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    // 웹 프리셋은 5필드를 보낸다 — 정규화는 서버 책임이다
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { cron: '0 9 * * *' } });
    expect(await findToast('트리거 "매일새벽"이 수정되었습니다.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // 저장 후 재조회로 「다음 실행」이 새 시각으로 바뀌고 옛 시각은 사라져야 한다
    expect(await screen.findByText(`다음 실행: ${newText}`, { exact: false })).toBeVisible();
    expect(screen.queryByText(`다음 실행: ${oldText}`, { exact: false })).toBeNull();
  });

  it('서버가 cron 을 거부하면(400) 서버 오류 문구를 보여 주고 창을 유지한다 (WD-107)', async () => {
    const { user } = renderTab({
      triggers: [createTrigger({ id: 5, name: '매일새벽', triggerType: 'SCHEDULE', config: { cron: '0 0 3 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } })],
      handlers: [
        http.put(`${API}/pipelines/1/triggers/5`, () =>
          HttpResponse.json({ status: 400, error: 'Bad Request', message: '유효하지 않은 cron 표현식입니다: 0 9 * * *' }, { status: 400 }),
        ),
      ],
    });
    const dialog = await openEdit(user, '매일새벽');
    await user.click(within(dialog).getByRole('button', { name: '매일 09:00' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    expect(await findToast('유효하지 않은 cron 표현식입니다: 0 9 * * *')).toBeVisible();
    expect(document.body).not.toHaveTextContent('트리거 "매일새벽"이 수정되었습니다.');
    expect(within(dialog).getByText('트리거 편집')).toBeVisible();
  });
});

describe('트리거 생성·편집 — 이름·cron 검증과 aria 연결 (pipeline-triggers.spec, WD-1225)', () => {
  it('이름 미입력 시 유효성 에러가 표시된다', async () => {
    const { user } = renderTab({});
    const dialog = await openAdd(user, /스케줄/);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('트리거 이름을 입력하세요')).toBeVisible();
  });

  it('이름 비우고 만들면 이름 칸이 오류로 표시되고 문구와 연결되며 요청이 나가지 않는다 (WD-1225)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers');
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /웹훅/);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    const nameInput = dialog.querySelector('#trigger-name') as HTMLInputElement;
    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));
    // 연결 id 값 자체를 고정한다 — 문구 요소와 id 가 어긋나면 잡는다
    expect(nameInput).toHaveAttribute('aria-describedby', 'trigger-name-error');
    expect(dialog.querySelector('#trigger-name-error')).toHaveTextContent('트리거 이름을 입력하세요');
    await expectNoRequest(create.calls);
  });

  it.each([
    ['폭 없는 문자', '\u200b'],
    ['한글 채움 문자', '\u3164'],
  ])('추가·편집 — %s만인 이름은 빈 이름처럼 막고 요청을 보내지 않는다 (WD-2072)', async (_label, invisible) => {
    const create = captureRequests('post', '/pipelines/1/triggers');
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 5, name: '기존 스케줄', triggerType: 'SCHEDULE', config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } })],
      handlers: [create.handler, put.handler],
    });
    const edit = await openEdit(user, '기존 스케줄');
    await fill(user, edit.querySelector('#edit-trigger-name') as HTMLInputElement, invisible);
    await user.click(within(edit).getByRole('button', { name: '저장' }));
    expect(await within(edit).findByText('트리거 이름을 입력하세요')).toBeVisible();
    await expectNoRequest(put.calls);
    // 편집 창에는 취소 버튼이 없다 — Esc 로 닫고 추가 창을 연다
    await user.keyboard('{Escape}');
    await waitFor(() => expect(edit).not.toBeInTheDocument());

    const add = await openAdd(user, /웹훅/);
    await fill(user, add.querySelector('#trigger-name') as HTMLInputElement, invisible);
    await user.click(within(add).getByRole('button', { name: '만들기' }));
    expect(await within(add).findByText('트리거 이름을 입력하세요')).toBeVisible();
    await expectNoRequest(create.calls);
  });

  it('이름을 채우고 cron 만 틀리면 Cron 칸만 오류로 표시된다 (WD-1225)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers');
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /스케줄/);
    await fill(user, dialog.querySelector('#trigger-name') as HTMLElement, '야간');
    const cronInput = cronInputOf(dialog);
    await fill(user, cronInput, 'not a cron');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(cronInput).toHaveAttribute('aria-invalid', 'true'));
    expect(dialog.querySelector('#trigger-name')).not.toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(create.calls);
  });

  it('이름 오류 뒤 이름을 입력하면 오류 연결이 풀린다 (WD-1225)', async () => {
    const { user } = renderTab({});
    const dialog = await openAdd(user, /웹훅/);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    const nameInput = dialog.querySelector('#trigger-name') as HTMLInputElement;
    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));

    await fill(user, nameInput, '웹훅1');
    await waitFor(() => expect(nameInput).not.toHaveAttribute('aria-invalid', 'true'));
    expect(nameInput).not.toHaveAttribute('aria-describedby');
  });

  it('편집 — 이름을 지우고 저장하면 PUT 없이 이름 칸이 오류로 표시되고, 다시 쓰면 풀린다 (WD-1225)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/5', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 5, name: '기존 스케줄', triggerType: 'SCHEDULE', config: { cron: '0 9 * * *', timezone: 'Asia/Seoul', concurrencyPolicy: 'SKIP' } })],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '기존 스케줄');
    const nameInput = dialog.querySelector('#edit-trigger-name') as HTMLInputElement;
    await fill(user, nameInput, '');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));
    expect(nameInput).toHaveAttribute('aria-describedby', 'edit-trigger-name-error');
    expect(dialog.querySelector('#edit-trigger-name-error')).toHaveTextContent('트리거 이름을 입력하세요');
    await expectNoRequest(put.calls);

    await fill(user, nameInput, '다시');
    await waitFor(() => expect(nameInput).not.toHaveAttribute('aria-invalid', 'true'));
    expect(nameInput).not.toHaveAttribute('aria-describedby');
  });

  it('스케줄 트리거 — 유효하지 않은 cron 표현식 입력 시 에러가 표시되고 생성이 차단된다', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers');
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /스케줄.*Cron/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '잘못된 크론 테스트');
    await fill(user, cronInputOf(dialog), 'invalid-cron');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText(CRON_ERROR)).toBeVisible();
    await expectNoRequest(create.calls);
  });

  it('스케줄 트리거 — 잘못된 cron 제출 실패 후 값을 고치면 오류 문구가 즉시 사라진다 (refs #638)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 99 }));
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /스케줄.*Cron/);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'cron stale 테스트');
    const cronInput = cronInputOf(dialog);

    // 1차: 잘못된 cron 으로 제출 → 오류 표시 확인
    await fill(user, cronInput, 'invalid cron here');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText(CRON_ERROR)).toBeVisible();
    await expectNoRequest(create.calls);

    // 값을 유효한 cron 으로 고침 — 재제출 없이도 stale 오류 문구가 사라져야 함
    await fill(user, cronInput, '0 9 * * *');
    await waitFor(() => expect(within(dialog).queryByText(CRON_ERROR)).toBeNull());
    // 정상 해석 문구가 표시됨
    expect(await within(dialog).findByText('시간 09:00')).toBeVisible();

    // 재제출 시 정상적으로 생성됨
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
  });
});

describe('API 트리거 — IP 제한·토큰 (pipeline-triggers.spec)', () => {
  it('추가 — IP 를 추가해 만들면 allowedIps 가 payload 로 가고 one-time 토큰이 보인다', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 12, name: '외부 시스템 API 트리거', triggerType: 'API', config: { allowedIps: ['10.0.0.1/24'], rawToken: 'api-token-abc123' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);

    await fill(user, within(dialog).getByLabelText(/^이름/), '외부 시스템 API 트리거');
    await fill(user, within(dialog).getByPlaceholderText('192.168.1.0/24'), '10.0.0.1/24');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    // IP 배지가 표시되어야 함
    expect(await within(dialog).findByText('10.0.0.1/24 ×')).toBeVisible();

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '외부 시스템 API 트리거', triggerType: 'API', config: { allowedIps: ['10.0.0.1/24'] } });

    // API 타입은 창을 닫지 않고 one-time 토큰을 표시해야 함
    expect(await within(dialog).findByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();
    expect(within(dialog).getByText('api-token-abc123', { exact: true })).toBeVisible();
  });

  it('추가 — 생성 후 IP 제한 칸·추가·칩 삭제가 잠긴다 (WD-1201)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 13, name: 'IP 잠금 API 트리거', triggerType: 'API', config: { allowedIps: ['10.0.0.0/8'], rawToken: 'api-token-lock' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'IP 잠금 API 트리거');
    await fill(user, within(dialog).getByPlaceholderText('192.168.1.0/24'), '10.0.0.0/8');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    expect(await within(dialog).findByText('10.0.0.0/8 ×')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    // 토큰 화면에 진입했는지 먼저 확인한다 — 잠금 단언이 뜻하지 않은 화면에서 돌지 않게
    expect(await within(dialog).findByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();

    // 잠금 1·2: 생성 후에는 IP 입력 칸과 「추가」 버튼이 비활성화되어야 한다
    expect(within(dialog).getByPlaceholderText('192.168.1.0/24')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '추가' })).toBeDisabled();
    // 잠금 3: 이미 붙은 칩은 삭제 표시(×)가 없는 읽기 전용 문구여야 한다 — 잠금이 풀려 있으면 「10.0.0.0/8 ×」 로 보인다
    expect(within(dialog).getByText('10.0.0.0/8', { exact: true })).toBeVisible();
    expect(within(dialog).queryByText('10.0.0.0/8 ×')).toBeNull();

    // 클릭해도 칩이 그대로 남는다(삭제 핸들러 없음)
    await user.click(within(dialog).getByText('10.0.0.0/8', { exact: true }));
    expect(within(dialog).getByText('10.0.0.0/8', { exact: true })).toBeVisible();
    expect(create.calls).toHaveLength(1);
  });

  it('추가 — 「추가」 오류를 낸 채 만들어도 잠긴 토큰 화면에는 오류가 남지 않는다 (WD-1201)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 13, name: '오류 잔존 API 트리거', triggerType: 'API', config: { allowedIps: ['10.0.0.0/8'], rawToken: 'api-token-err' } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '오류 잔존 API 트리거');
    const ipInput = within(dialog).getByPlaceholderText('192.168.1.0/24');
    await fill(user, ipInput, '10.0.0.0/8');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    // 같은 IP 를 다시 「추가」 → 지역 오류
    await fill(user, ipInput, '10.0.0.0/8');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    expect(await within(dialog).findByText('이미 추가된 IP입니다')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText('이 토큰은 다시 볼 수 없습니다')).toBeVisible();
    expect(within(dialog).getByPlaceholderText('192.168.1.0/24')).toBeDisabled();
    expect(within(dialog).queryByText('이미 추가된 IP입니다')).toBeNull();
    expect(within(dialog).getByPlaceholderText('192.168.1.0/24')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('추가 — 잘못된 IP 형식은 「추가」가 차단되고 오류가 보이며, 유효한 CIDR 은 추가된다', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 99 }));
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);
    const ip = within(dialog).getByPlaceholderText('192.168.1.0/24');
    const add = () => user.click(within(dialog).getByRole('button', { name: '추가' }));
    // IP 칩(× 가 붙은 Badge) — 트리거 유형 Badge 는 세지 않는다
    const chips = () => Array.from(dialog.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent?.includes('×'));

    await fill(user, ip, 'invalid-ip');
    await add();
    // 에러 메시지가 표시되어야 하며 목록에 추가되지 않음
    expect(await within(dialog).findByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    expect(chips()).toHaveLength(0);

    // 잘못된 옥텟값 (999.999.999.999)
    await fill(user, ip, '999.999.999.999');
    await add();
    expect(within(dialog).getByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    expect(chips()).toHaveLength(0); // 칩이 생기지 않았다

    // 유효한 CIDR 입력은 정상 추가됨
    await fill(user, ip, '10.0.0.0/24');
    await add();
    expect(await within(dialog).findByText('10.0.0.0/24 ×')).toBeVisible();
    expect(chips()).toHaveLength(1);
    // 에러 메시지 사라짐
    expect(within(dialog).queryByText(/올바른 IPv4 주소 또는 CIDR/)).toBeNull();
    // API 는 아직 호출되지 않아야 함 (트리거 생성 버튼 미클릭)
    await expectNoRequest(create.calls);
  });

  it('추가 — 잘못된 CIDR 프리픽스(/33)는 추가가 차단된다', async () => {
    const { user } = renderTab({});
    const dialog = await openAdd(user, /API.*외부 API/);
    await fill(user, within(dialog).getByPlaceholderText('192.168.1.0/24'), '192.168.1.0/33');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    expect(await within(dialog).findByText(/올바른 IPv4 주소 또는 CIDR/)).toBeVisible();
    expect(Array.from(dialog.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent?.includes('×'))).toHaveLength(0);
  });

  it('추가 — 입력만 하고 만들면 입력값이 allowedIps 에 실려 저장되고 칸은 비고 칩이 남는다 (WD-1193)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 11, name: 'IP미반영', triggerType: 'API', config: { allowedIps: [] } }),
    );
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);
    await fill(user, within(dialog).getByLabelText(/^이름/), 'IP미반영');
    // 「추가」 누르지 않고 칸에만 입력 — 제출 시 반영되어야 한다
    await fill(user, within(dialog).getByLabelText('IP 제한 (선택)'), '10.0.0.0/8');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ config: { allowedIps: ['10.0.0.0/8'] } });
    // 생성 뒤 칸이 비고 칩이 남는다
    expect(await within(dialog).findByText('10.0.0.0/8', { exact: false })).toBeVisible();
    expect(within(dialog).getByLabelText('IP 제한 (선택)')).toHaveValue('');
  });

  it('추가 — 칸에 있는 잘못된 형식은 만들기가 차단되고 오류가 보인다 (WD-1193)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 99 }));
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /API.*외부 API/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '잘못된IP');
    await fill(user, within(dialog).getByLabelText('IP 제한 (선택)'), '999.1.1.1');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText(IP_ERROR)).toBeVisible();
    // POST 가 한 번도 나가지 않았고 창은 그대로 열려 있다
    await expectNoRequest(create.calls);
    expect(within(dialog).getByRole('heading', { name: /새 트리거/ })).toBeVisible();
  });

  it('편집 — allowedIps 가 없는 트리거도 편집 창이 열리고 IP 를 추가해 저장할 수 있다 (WD-109)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/13', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 13, name: 'IP 제한 없는 API 트리거', triggerType: 'API', config: {} })],
      handlers: [put.handler],
    });
    // 오류 화면 대신 편집 창이 열리고 IP 제한 입력이 보인다
    const dialog = await openEdit(user, 'IP 제한 없는 API 트리거');
    expect(within(dialog).getByText('트리거 편집')).toBeVisible();
    expect(within(dialog).getByLabelText('IP 제한 (선택)')).toBeVisible();

    // 빈 목록에서 IP 를 추가하면 배지가 보이고 PUT 에 실린다
    await fill(user, within(dialog).getByLabelText('IP 제한 (선택)'), '10.0.0.0/24');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    expect(await within(dialog).findByText('10.0.0.0/24 ×')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: 'IP 제한 없는 API 트리거', config: { allowedIps: ['10.0.0.0/24'] } });
  });

  it('편집 — 공백뿐인 allowedIps 는 칩 없이 제한 없음으로 보이고 저장 때 빠진다 (WD-882)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/14', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 14, name: '공백 IP API 트리거', triggerType: 'API', config: { allowedIps: [' '] } })],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '공백 IP API 트리거');
    expect(within(dialog).getByLabelText('IP 제한 (선택)')).toBeVisible();
    // IP 칩(× 가 붙은 Badge)이 하나도 없어야 한다 — 트리거 유형 Badge 는 세지 않는다
    const chips = () => Array.from(dialog.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent?.includes('×'));
    expect(chips()).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { allowedIps: [] } });
  });

  it('편집 — 공백 원소가 섞인 allowedIps 는 유효한 칩만 보이고 저장 때 빠진다 (WD-882)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/15', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 15, name: '공백 섞인 IP API 트리거', triggerType: 'API', config: { allowedIps: ['', '\t', '10.0.0.0/8'] } })],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '공백 섞인 IP API 트리거');
    expect(within(dialog).getByText('10.0.0.0/8 ×')).toBeVisible();
    const chips = Array.from(dialog.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent?.includes('×'));
    expect(chips).toHaveLength(1);

    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { config: { allowedIps: string[] } }).config.allowedIps).toEqual(['10.0.0.0/8']);
  });

  it('편집 — 입력만 한 값은 PUT 에 실리고, 형식 오류는 저장을 막고, 고치면 다시 저장된다 (WD-1193)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/16', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 16, name: 'IP 제한 없는 API 트리거', triggerType: 'API', config: {} })],
      handlers: [put.handler],
    });

    // ① 입력만 한 값이 PUT 에 실린다 — allowedIps 없는(빈 config) 트리거를 편집
    const dialog = await openEdit(user, 'IP 제한 없는 API 트리거');
    await fill(user, within(dialog).getByLabelText('IP 제한 (선택)'), '10.0.0.0/8'); // 「추가」 누르지 않고 칸에만 입력
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: 'IP 제한 없는 API 트리거', config: { allowedIps: ['10.0.0.0/8'] } });
    // 저장에 성공하면 편집 창이 닫힌다
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // ② 다시 열어 잘못된 형식을 입력하면 오류가 보이고 저장(PUT)이 막힌다
    const dialog2 = await openEdit(user, 'IP 제한 없는 API 트리거');
    await fill(user, within(dialog2).getByLabelText('IP 제한 (선택)'), '999.1.1.1');
    await user.click(within(dialog2).getByRole('button', { name: '저장' }));
    expect(await within(dialog2).findByText(IP_ERROR)).toBeVisible();
    // PUT 은 한 건도 추가로 나가지 않았으며 편집 창도 그대로 열려 있어야 한다
    await expectNoRequest(put.calls, 300, { from: 1 });
    expect(within(dialog2).getByRole('button', { name: '저장' })).toBeVisible();

    // ③ 막힌 뒤 값을 고쳐 다시 저장하면 오류가 사라지고 새 값이 PUT 에 실린다(차단 → 수정 → 통과)
    await fill(user, within(dialog2).getByLabelText('IP 제한 (선택)'), '10.0.0.0/8');
    await waitFor(() => expect(within(dialog2).queryByText(IP_ERROR)).toBeNull()); // 고친 입력만으로 stale 오류가 즉시 사라진다
    await user.click(within(dialog2).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ config: { allowedIps: ['10.0.0.0/8'] } });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('데이터셋 변경 트리거 (pipeline-triggers.spec)', () => {
  it('추가 — 데이터셋 선택 없이 생성 시 에러가 표시된다', async () => {
    const { user } = renderTab({});
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '데이터셋 변경 트리거');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('감시 대상 데이터셋을 선택하세요')).toBeVisible();
  });

  it('추가 — 감시 대상 칸이 오류로 표시되고 낭독이 연결되며, 폴링 오류와 함께 보이고, 고르면 풀린다 (WD-1229)', async () => {
    const { user } = renderTab({ datasets: [FIRE_HISTORY] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '변경 감지 트리거');
    const watch = within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' });

    // (a) 데이터셋 없이 만들기 → 칸 오류 표시 + 오류 문구 연결
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(watch).toHaveAttribute('aria-invalid', 'true'));
    const describedBy = watch.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent('감시 대상 데이터셋을 선택하세요');

    // (b) 폴링 주기도 잘못(29)이면 두 오류가 함께 보인다
    await fill(user, within(dialog).getByLabelText(/^폴링 주기/), '29');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    expect(watch).toHaveAttribute('aria-invalid', 'true');

    // (c) 데이터셋을 고르면 저장 전이라도 데이터셋 칸 오류가 바로 풀리고, 다시 만들기 → 폴링 오류만 남는다
    await user.click(watch);
    // WD-1256: 팝업·검색 칸 이름이 칸 라벨을 따른다
    expect(await screen.findByRole('dialog', { name: '감시 대상 데이터셋 검색' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: '감시 대상 데이터셋 검색' })).toBeVisible();
    await user.click(await screen.findByRole('option', { name: /화재 이력/ }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(watch).not.toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).queryByText('감시 대상 데이터셋을 선택하세요')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    expect(watch).not.toHaveAttribute('aria-invalid', 'true');
    // 오류 문구 연결은 풀리고, 남은 설명은 고른 데이터셋 이름뿐이다(무엇을 골랐는지 함께 읽힘, WD-1231)
    expect(watch).toHaveAccessibleDescription('화재 이력');
  });

  it('편집 — 감시 데이터셋을 모두 빼고 저장하면 PUT 없이 감시 대상 칸이 오류로 표시되고 낭독이 연결된다 (WD-1229)', async () => {
    const put = captureRequests('put', '/pipelines/1/triggers/31', () => noContent());
    const { user } = renderTab({
      triggers: [createTrigger({ id: 31, name: '감시 트리거', triggerType: 'DATASET_CHANGE', config: { datasetIds: [42], pollingIntervalSeconds: 60, debounceSeconds: 0 } })],
      datasets: [FIRE_HISTORY],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '감시 트리거');
    const watch = within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' });
    expect(await within(dialog).findByRole('list', { name: /^선택한 데이터셋/ })).toHaveTextContent('화재 이력');
    await user.click(within(dialog).getByRole('button', { name: '화재 이력 선택 해제' }));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));

    // 저장 실패 → 칸 오류 표시 + 오류 문구 연결
    await waitFor(() => expect(watch).toHaveAttribute('aria-invalid', 'true'));
    const describedBy = watch.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent('감시 대상 데이터셋을 선택하세요');
    await expectNoRequest(put.calls);
  });

  /** 감시 대상 편집 창을 연다 — datasetIds 는 트리거 값, visible 은 열람할 수 있는 데이터셋(그 밖은 숨김) */
  async function openWatchEdit(datasetIds: number[], visible: typeof FIRE_HISTORY[]) {
    const put = captureRequests('put', '/pipelines/1/triggers/31', () => ({}));
    const tab = renderTab({
      triggers: [createTrigger({ id: 31, name: '감시 트리거', triggerType: 'DATASET_CHANGE', config: { datasetIds, pollingIntervalSeconds: 60, debounceSeconds: 0 } })],
      datasets: visible,
      handlers: [put.handler],
    });
    const dialog = await openEdit(tab.user, '감시 트리거');
    return { ...tab, dialog, put, watch: within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' }) };
  }

  it('감시 데이터셋 칩 — 콤보박스는 요약만 두고 칩은 이름 붙은 목록 안에 있다 (WD-1231)', async () => {
    const { dialog, watch } = await openWatchEdit([42, 43], [FIRE_HISTORY, DISPATCH_LOG]);
    // 콤보박스는 요약만 — 칩 이름·「선택 해제」가 섞이지 않는다
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 2개 선택됨'));
    expect(watch).not.toHaveTextContent('선택 해제');
    // 칩은 이름 붙은 목록 안에 있다
    const list = within(dialog).getByRole('list', { name: /^선택한 데이터셋/ });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // 해제 버튼은 콤보박스의 자손이 아니다
    expect(within(watch).queryAllByRole('button')).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: '화재 이력 선택 해제' })).toBeVisible();
  });

  it('선택 목록 이름은 칸 라벨을 담고, 콤보박스 설명이 목록을 가리키며, 개수는 중복 없는 id 로 센다 (WD-1231 리뷰 후속)', async () => {
    // 같은 id 가 두 번 들어온 값 — 요약이 「3개」로 부풀지 않아야 한다
    const { dialog, watch } = await openWatchEdit([42, 42, 43], [FIRE_HISTORY, DISPATCH_LOG]);
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 2개 선택됨'));
    // 목록 이름에 칸 라벨이 붙는다 — 한 화면의 다중 칸 둘이 같은 이름으로 읽히지 않게
    expect(within(dialog).getByRole('list', { name: '선택한 데이터셋 — 감시 대상 데이터셋' })).toBeVisible();
    // 보조기기가 실제로 읽는 콤보박스 설명에 고른 데이터셋 이름이 들어간다(중복 id 는 한 번)
    expect(watch).toHaveAccessibleDescription('화재 이력 출동 기록');
  });

  it('같은 숨김 id 가 두 번 들어와도 요약과 잠금 칩 개수가 같고 설명에 잠금 개수가 들어간다 (WD-1231 리뷰 후속)', async () => {
    // 99 는 볼 수 없는 데이터셋(목록에 없음), 두 번 들어옴
    const { dialog, watch } = await openWatchEdit([99, 99, 42], [FIRE_HISTORY, DISPATCH_LOG]);
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 2개 선택됨'));
    // 잠금 칩은 1개 — 개수 접미사 없이 「열람 권한 없음」
    expect(within(dialog).getByTestId('dataset-restricted')).toHaveTextContent('열람 권한 없음');
    expect(within(dialog).getAllByTestId('dataset-restricted')).toHaveLength(1);
    expect(watch).toHaveAccessibleDescription('화재 이력 열람 권한 없음');
  });

  it('칩을 지운 뒤 하나를 다시 골라 저장하면 payload 는 그 하나뿐이다 (WD-1231)', async () => {
    const { user, dialog, watch, put } = await openWatchEdit([42, 43], [FIRE_HISTORY, DISPATCH_LOG]);
    await user.click(await within(dialog).findByRole('button', { name: '화재 이력 선택 해제' }));
    await user.click(within(dialog).getByRole('button', { name: '출동 기록 선택 해제' }));
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 선택'));
    expect(within(dialog).queryByRole('list', { name: /^선택한 데이터셋/ })).toBeNull();

    // 하나를 다시 골라 저장하면 payload 는 그 하나뿐
    await user.click(watch);
    await user.click(await screen.findByRole('option', { name: /출동 기록/ }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 1개 선택됨'));
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { config: { datasetIds: number[] } }).config.datasetIds).toEqual([43]);
  });

  it('숨김 감시 대상이 섞여도 보이는 칩을 지우면 숨김 id 는 남는다 (WD-1231)', async () => {
    const { user, dialog, watch, put } = await openWatchEdit([42, 77], [FIRE_HISTORY]);
    // 요약은 숨김을 포함한 전체 수, 잠금 칩은 목록 안에 있고 해제 버튼이 없다
    await waitFor(() => expect(watch).toHaveTextContent('데이터셋 2개 선택됨'));
    const lockChip = within(within(dialog).getByRole('list', { name: /^선택한 데이터셋/ })).getByTestId('dataset-restricted');
    expect(lockChip).toHaveTextContent('열람 권한 없음');
    expect(within(lockChip).queryAllByRole('button')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: '화재 이력 선택 해제' }));
    expect(lockChip).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { config: { datasetIds: number[] } }).config.datasetIds).toEqual([77]);
  });

  it('편집 — 볼 수 없는 감시 대상은 잠금 칩, 주기만 바꿔 저장해도 id 유지', async () => {
    // 볼 수 있는 목록에는 42 만 — 77 은 숨김
    const put = captureRequests('put', '/pipelines/1/triggers/21', () => ({}));
    const { user } = renderTab({
      triggers: [createTrigger({ id: 21, name: '숨김 감시 트리거', triggerType: 'DATASET_CHANGE', config: { datasetIds: [42, 77], pollingIntervalSeconds: 60, debounceSeconds: 0 } })],
      datasets: [FIRE_HISTORY],
      handlers: [put.handler],
    });
    const dialog = await openEdit(user, '숨김 감시 트리거');

    // 칩·잠금 칩은 콤보박스가 아니라 그 아래 선택 목록에 있다 (WD-1231)
    const chipList = await within(dialog).findByRole('list', { name: /^선택한 데이터셋/ });
    await waitFor(() => expect(chipList).toHaveTextContent('화재 이력'));
    const lockChip = within(chipList).getByTestId('dataset-restricted');
    expect(lockChip).toHaveTextContent('열람 권한 없음');
    expect(within(lockChip).queryAllByRole('button')).toHaveLength(0);

    await fill(user, within(dialog).getByLabelText('폴링 주기 (초)'), '120');
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    const payload = put.calls[0].body as { config: { datasetIds: number[]; pollingIntervalSeconds: number } };
    expect(payload.config.pollingIntervalSeconds).toBe(120);
    expect(payload.config.datasetIds).toEqual([42, 77]);
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull();
  });

  it('추가 — 폴링 주기 29초는 유효성 에러가 표시되고 API 호출이 차단된다 (refs #196)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 99 }));
    const { user } = renderTab({ datasets: [{ id: 1, name: '센서 데이터', tableName: 'sensor_data' }], handlers: [create.handler] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '변경 감지 트리거');
    await fill(user, within(dialog).getByLabelText(/^폴링 주기/), '29');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    await expectNoRequest(create.calls);
  });

  it('추가 — 폴링 주기 3601초는 유효성 에러가 표시된다 (refs #196)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () => createTrigger({ id: 99 }));
    const { user } = renderTab({ handlers: [create.handler] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '변경 감지 트리거');
    await fill(user, within(dialog).getByLabelText(/^폴링 주기/), '3601');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('폴링 주기는 30~3600초 사이여야 합니다')).toBeVisible();
    await expectNoRequest(create.calls);
  });

  it('추가 — 폴링 주기 30초·데이터셋 선택 시 정상 생성되고 payload 가 전송된다 (refs #196)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 20, name: '화재 이력 변경 감지', triggerType: 'DATASET_CHANGE', config: { datasetIds: [42], pollingIntervalSeconds: 30, debounceSeconds: 0 } }),
    );
    const { user } = renderTab({ datasets: [FIRE_HISTORY], handlers: [create.handler] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '화재 이력 변경 감지');
    // DatasetCombobox 에서 데이터셋 선택 (콤보박스 버튼 클릭 → 항목 선택)
    await user.click(within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' }));
    await user.click(await screen.findByRole('option', { name: /화재 이력/ }));
    await user.keyboard('{Escape}');
    await fill(user, within(dialog).getByLabelText(/^폴링 주기/), '30');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '화재 이력 변경 감지',
      triggerType: 'DATASET_CHANGE',
      config: expect.objectContaining({ datasetIds: [42], pollingIntervalSeconds: 30 }),
    });
  });

  it('폴링 주기·디바운스에 덜 된 숫자를 치면 기본값으로 바뀌지 않고 칸 오류가 보이며, 오류가 있으면 저장이 막힌다 (WD-906)', async () => {
    const create = captureRequests('post', '/pipelines/1/triggers', () =>
      createTrigger({ id: 21, name: '덜 된 숫자 트리거', triggerType: 'DATASET_CHANGE', config: { datasetIds: [42], pollingIntervalSeconds: 120, debounceSeconds: 5 } }),
    );
    const { user } = renderTab({ datasets: [FIRE_HISTORY], handlers: [create.handler] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '덜 된 숫자 트리거');
    await user.click(within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' }));
    await user.click(await screen.findByRole('option', { name: /화재 이력/ }));
    await user.keyboard('{Escape}');

    const pollingInput = within(dialog).getByLabelText(/^폴링 주기/);
    const debounceInput = within(dialog).getByLabelText(/^디바운스 시간/);

    // 폴링 주기를 비우고 `1e` — 60 으로 튀지 않고 원문이 남으며 칸 오류가 보인다
    await fill(user, pollingInput, '1e');
    expect(pollingInput).toHaveValue('1e');
    await waitFor(() => expect(pollingInput).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getAllByText('정수를 입력하세요')).toHaveLength(1);

    // 디바운스도 `-` 면 같은 오류
    await fill(user, debounceInput, '-');
    expect(debounceInput).toHaveValue('-');
    await waitFor(() => expect(debounceInput).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getAllByText('정수를 입력하세요')).toHaveLength(2);

    // 고쳐 쓰면 오류가 사라지고 요청 본문에 그 값이 실린다
    await fill(user, pollingInput, '120');
    await fill(user, debounceInput, '5');
    await waitFor(() => expect(within(dialog).queryByText('정수를 입력하세요')).toBeNull());

    // 오류가 보이는 채로는 저장이 막힌다 — 마지막 올바른 값(120)이 말없이 저장되지 않는다 (WD-906 후속)
    await fill(user, pollingInput, '120e');
    expect(pollingInput).toHaveValue('120e');
    expect(await within(dialog).findByText('정수를 입력하세요')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    // 요청이 가지 않고 창이 닫히지 않는다 — 창은 이름으로 찾는다(닫히는 중인 데이터셋 팝오버도 role=dialog, WD-911)
    expect(screen.getByRole('dialog', { name: '새 트리거 - 데이터셋 변경' })).toBeVisible();
    await expectNoRequest(create.calls);

    // 칸을 고치면 저장이 풀려 고친 값이 실린다
    await fill(user, pollingInput, '120');
    await waitFor(() => expect(within(dialog).queryByText('정수를 입력하세요')).toBeNull());
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ config: expect.objectContaining({ pollingIntervalSeconds: 120, debounceSeconds: 5 }) });
  });
});

describe('트리거 config 오류는 바뀐 칸만 지운다 (pipeline-triggers.spec, WD-1232)', () => {
  const DATASET_ERROR = '감시 대상 데이터셋을 선택하세요';
  const SELECTABLE = { id: 7, name: '감시용 데이터셋', tableName: 'watch_ds' };

  it('추가 — 데이터셋 오류가 난 뒤 폴링 간격만 고치면 데이터셋 오류는 남고, 데이터셋을 고르면 사라진다', async () => {
    const { user } = renderTab({ datasets: [SELECTABLE] });
    const dialog = await openAdd(user, /데이터셋 변경/);
    await fill(user, within(dialog).getByLabelText(/^이름/), '데이터셋 변경');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText(DATASET_ERROR)).toBeVisible();

    // 다른 칸(폴링 간격)만 고친다 — 데이터셋 오류는 그대로여야 한다
    await fill(user, within(dialog).getByLabelText('폴링 주기 (초)'), '61');
    expect(within(dialog).getByText(DATASET_ERROR)).toBeVisible();

    // 데이터셋을 고르면 그 칸 오류가 사라진다
    await user.click(within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' }));
    await user.click(await screen.findByRole('option', { name: /감시용 데이터셋/ }));
    await waitFor(() => expect(within(dialog).queryByText(DATASET_ERROR)).toBeNull());
  });

  it('편집 — 데이터셋 오류가 난 뒤 폴링 간격만 고치면 데이터셋 오류는 남고, 데이터셋을 고르면 사라진다', async () => {
    const { user } = renderTab({
      triggers: [createTrigger({ id: 5, name: '기존 데이터셋 변경', triggerType: 'DATASET_CHANGE', config: { datasetIds: [], pollingIntervalSeconds: 60, debounceSeconds: 60 } })],
      datasets: [SELECTABLE],
    });
    const dialog = await openEdit(user, '기존 데이터셋 변경');
    expect(within(dialog).getByText('트리거 편집')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '저장' }));
    expect(await within(dialog).findByText(DATASET_ERROR)).toBeVisible();

    await fill(user, within(dialog).getByLabelText('폴링 주기 (초)'), '61');
    expect(within(dialog).getByText(DATASET_ERROR)).toBeVisible();

    await user.click(within(dialog).getByRole('combobox', { name: '감시 대상 데이터셋' }));
    await user.click(await screen.findByRole('option', { name: /감시용 데이터셋/ }));
    await waitFor(() => expect(within(dialog).queryByText(DATASET_ERROR)).toBeNull());
  });
});

describe('트리거 편집 창 — 다음 5회 서버 미리보기 (pipeline-triggers.spec, WD-391)', () => {
  /** 트리거 추가 창을 열고 스케줄(Cron) 유형을 고른다 */
  async function openScheduleForm(handlers: RequestHandler[] = []) {
    const tab = renderTab({ handlers });
    const dialog = await openAdd(tab.user, /스케줄.*Cron/);
    return { ...tab, dialog };
  }

  it('서머타임 시작일 — 서버가 준 3:30 EDT 를 그대로 보이고, cron·시간대·개수를 쿼리로 보낸다', async () => {
    // 뉴욕 시작일(2027-03-14) 매일 2:30 → 그날 3:30 EDT(07:30Z), 다음 날부터 2:30 EDT
    const preview = captureRequests('get', '/triggers/cron-preview', () => ({
      cron: '30 2 * * *',
      timezone: 'America/New_York',
      nextFireTimes: ['2027-03-14T07:30:00Z', '2027-03-15T06:30:00Z', '2027-03-16T06:30:00Z', '2027-03-17T06:30:00Z', '2027-03-18T06:30:00Z'],
    }));
    const { user, dialog } = await openScheduleForm([preview.handler]);

    await chooseOption(user, within(dialog).getByLabelText('타임존'), 'America/New_York');
    await fill(user, cronInputOf(dialog), '30 2 * * *');

    expect(await within(dialog).findByText('1. 2027. 3. 14. 오전 3:30:00 (EDT)')).toBeVisible();
    expect(within(dialog).getByText('2. 2027. 3. 15. 오전 2:30:00 (EDT)')).toBeVisible();
    expect(within(within(dialog).getByRole('list', { name: '다음 5회 실행 예정' })).getAllByRole('listitem')).toHaveLength(5);

    await waitFor(() => expect(preview.calls.at(-1)?.url.searchParams.get('cron')).toBe('30 2 * * *'));
    const last = preview.calls.at(-1);
    expect(last?.url.searchParams.get('timezone')).toBe('America/New_York');
    expect(last?.url.searchParams.get('count')).toBe('5');
  });

  it('입력 중에는 디바운스되어 마지막 값으로 한 번만 묻는다', async () => {
    const preview = captureRequests('get', '/triggers/cron-preview', () => ({
      cron: '0 0 9 * * *', timezone: 'Asia/Seoul', nextFireTimes: ['2026-01-02T00:00:00Z'],
    }));
    const { user, dialog } = await openScheduleForm([preview.handler]);
    // 기본값(0 9 * * *) 미리보기 요청이 끝난 뒤부터 센다
    expect(await within(dialog).findByText(/^1\. /)).toBeVisible();
    const before = preview.calls.length;

    const input = cronInputOf(dialog);
    // 기본값 '0 9 * * *' 의 시(9) 자리를 골라 '1','2' 를 한 글자씩 친다 — 중간 값 '0 1 * * *' 도 유효한 cron 이라
    // 디바운스가 없으면 중간 값으로도 요청이 나가 이 시험이 깨진다(user-event 는 글자 사이를 거의 띄우지 않는다)
    await user.type(input, '12', { initialSelectionStart: 2, initialSelectionEnd: 3 });
    expect(input).toHaveValue('0 12 * * *');

    await waitFor(() => expect(preview.calls.length).toBeGreaterThan(before));
    // 디바운스가 끝날 시간을 충분히 지나도 추가 요청이 없어야 한다(첫 요청 하나만)
    await expectNoRequest(preview.calls, 800, { from: before + 1 });
    const typed = preview.calls.slice(before);
    expect(typed[0].url.searchParams.get('cron')).toBe('0 12 * * *');
  });

  it('서버가 거부하면(400) 그 문구를 목록 자리에 보인다', async () => {
    const { dialog } = await openScheduleForm([
      http.get('/api/v1/triggers/cron-preview', () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: '유효하지 않은 시간대입니다: Asia/Seoul' }, { status: 400 }),
      ),
    ]);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('유효하지 않은 시간대입니다: Asia/Seoul');
    expect(within(dialog).queryByRole('list', { name: '다음 5회 실행 예정' })).toBeNull();
  });

  it('형식 오류는 기존 입력 검사 문구만 보이고 서버에 묻지 않는다', async () => {
    const preview = captureRequests('get', '/triggers/cron-preview', () => ({
      cron: '0 0 9 * * *', timezone: 'Asia/Seoul', nextFireTimes: ['2026-01-02T00:00:00Z'],
    }));
    const { user, dialog } = await openScheduleForm([preview.handler]);
    expect(await within(dialog).findByText(/^1\. /)).toBeVisible();
    const before = preview.calls.length;

    await fill(user, cronInputOf(dialog), 'invalid cron here');

    expect(await within(dialog).findByText('유효하지 않은 cron 표현식입니다')).toBeVisible();
    await expectNoRequest(preview.calls, 600, { from: before });
    expect(within(dialog).queryByText('다음 5회 실행 예정')).toBeNull();
  });
});
