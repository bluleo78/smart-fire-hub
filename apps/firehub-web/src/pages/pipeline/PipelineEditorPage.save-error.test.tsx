/**
 * 파이프라인 편집기 — 서버 저장 거절 사유의 영구 안내 시험 (WD-1503)
 *
 * 저장을 서버가 거절(400·500 등)하면 사유는 Sonner 토스트(~4.6초)로만 나와 곧 사라졌다.
 * WD-1491(데이터셋 만들기)의 선례처럼, 토스트 경로(handleApiError)는 그대로 두고 헤더 아래
 * role="alert" 한 줄이 토스트가 사라진 뒤에도 남는지 확인한다. 아울러 409 편집 충돌은 배너 없이
 * 충돌 창만 띄우는지, 다시 저장하면 이전 사유가 먼저 지워지고 성공하면 사라지는지,
 * 사유 없는 실패는 일반 문구만 남는지, 신규 모드(/pipelines/new)에서도 같은 자리를 본다.
 *
 * 안내는 텍스트로 찾고 role=alert 속성을 단언한다 — 이 화면엔 다른 role=alert 자리가 있어
 * getByRole('alert') 단독은 우연히 다른 요소에 걸 수 있기 때문이다.
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import PipelineEditorPage from './PipelineEditorPage';

const API = '/api/v1';

/** 서버가 거절하며 준 사유 — 안내 문구 끝에 붙는지 확인하는 데 쓴다(WD-1491 와 같은 케이스) */
const REASON = '같은 이름의 파이프라인이 이미 있습니다';

/** 안내 문구 앞부분 — 배너를 찾는 데 쓴다(거절 사유 없는 실패도 이 문구로 남는다) */
const BANNER_PREFIX = '파이프라인 저장에 실패했습니다';

/**
 * 내 권한 조회 응답 — 값은 **문자열 배열**이다(`{ permissions: [...] }` 가 아니다).
 * pipeline:write 가 있어야 화면이 「수정」 버튼을 그린다(WD-219).
 */
const MY_PERMISSIONS = [
  'pipeline:read',
  'pipeline:write',
  'pipeline:execute',
  'trigger:read',
  'trigger:write',
  'pipeline:delete',
  'trigger:delete',
];

/** 빈 페이지 응답 — 실행 이력·데이터셋 목록 조회가 쓴다(내용은 없어도 페이지 모양은 지켜야 한다) */
const emptyPage = () =>
  HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

/** 화면이 읽는 조회 API 기본 응답 — 핸들러가 없으면 시험이 실패하므로 페이지가 부르는 조회는 모두 채운다 */
const readHandlers: RequestHandler[] = [
  http.get(`${API}/pipelines/1`, () =>
    HttpResponse.json({
      id: 1,
      name: 'QA 파이프라인',
      description: '',
      isActive: true,
      createdBy: 'tester',
      updatedBy: null,
      steps: [],
      createdAt: '2026-12-13T00:00:00',
      updatedAt: '2026-12-13T00:00:00',
    }),
  ),
  http.get(`${API}/pipelines/1/executions`, () => emptyPage()),
  http.get(`${API}/datasets`, () => emptyPage()),
  http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([])),
  http.get(`${API}/auth/me/permissions`, () => HttpResponse.json(MY_PERMISSIONS)),
];

/** 기존 파이프라인 화면(조회모드에서 시작)을 올린다 — route 로 붙여 useParams 가 id 를 읽는다 */
function renderExistingPipeline(handlers: RequestHandler[]) {
  return renderScreen(<PipelineEditorPage />, {
    route: '/pipelines/:id',
    path: '/pipelines/1',
    handlers: [...readHandlers, ...handlers],
  });
}

/**
 * 기존 파이프라인을 편집 모드로 바꾸고 스텝 하나를 채운다.
 * 기존 파이프라인은 조회모드에서 시작하므로 「수정」을 눌러야 캔버스의 「스텝 추가」가 보이고 편집이 열린다.
 */
async function startEditing(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '수정' }));
  await addFirstStep(user);
}

/**
 * 스텝을 하나 만들어 이름·스크립트를 채운다.
 * 저장 검증(usePipelineValidation)이 최소 1개 스텝과 스텝 이름·스크립트 필수를 요구하므로,
 * 이 시험이 보려는 서버 거절(4xx/5xx)에 닿으려면 먼저 스텝을 채워 검증을 통과해야 한다.
 * 스텝을 추가하면 isDirty 도 켜져 저장 버튼이 눌린다.
 */
async function addFirstStep(user: UserEvent) {
  // 빈 편집기에는 「스텝 추가」 버튼이 하나뿐이다 — 도구 모음 쪽 버튼은 스텝이 생긴 뒤에야 그린다
  await user.click(await screen.findByRole('button', { name: '스텝 추가' }));
  await user.type(await screen.findByRole('textbox', { name: '이름' }), '스텝 하나');
  // 스크립트 칸은 지연 로드되는 CodeMirror(.cm-content) — 준비될 때까지 기다린 뒤 입력한다
  const script = await waitFor(() => {
    const el = document.querySelector('.cm-content');
    expect(el, 'CodeMirror 스크립트 칸').not.toBeNull();
    return el as HTMLElement;
  });
  await user.click(script);
  await user.keyboard('select 1');
}

describe('파이프라인 저장 거절 사유 영구 안내 (WD-1503)', () => {
  /**
   * 시험 A — 400 거절 사유가 헤더 아래 role=alert 로 남고, 토스트를 걷어도(자동 소멸 모사) 유지된다.
   * 이 이슈의 본질: 사유가 잠깐뿐인 토스트에만 실려 있었기 때문이다(WD-1491 와 같은 케이스).
   */
  it('400 사유가 role=alert 로 남고 토스트가 사라져도 유지된다', async () => {
    let saveCalls = 0;
    const { user } = renderExistingPipeline([
      http.put(`${API}/pipelines/1`, () => {
        saveCalls += 1;
        return HttpResponse.json({ status: 400, error: 'Bad Request', message: REASON }, { status: 400 });
      }),
    ]);
    await startEditing(user);
    // 문자열 name 은 전체 일치로 비교되므로 「저장 후 실행」과 구분된다(TL 의 role 조회엔 exact 옵션이 없다)
    await user.click(screen.getByRole('button', { name: '저장' }));
    // 저장 요청이 실제로 나갔는지 먼저 확인 — 뒤의 안내 단언 실패가 환경 문제인지 결함인지 가른다
    await waitFor(() => expect(saveCalls).toBe(1));

    const banner = await screen.findByText(/파이프라인 저장에 실패했습니다\. 같은 이름의 파이프라인이 이미 있습니다/);
    expect(banner).toHaveAttribute('role', 'alert');
    // 토스트를 걷어도(자동 소멸 모사) 화면 안 안내는 남는다
    const { toast } = await import('sonner');
    toast.dismiss();
    await waitFor(() =>
      expect(
        screen.getByText(/파이프라인 저장에 실패했습니다\. 같은 이름의 파이프라인이 이미 있습니다/),
      ).toHaveAttribute('role', 'alert'),
    );
  });

  /**
   * 시험 B — 사유 없는 실패(500 빈 본문): 안내가 `…실패했습니다. undefined` 처럼 되면 안 된다.
   * saveError 는 빈 문자열이고 배너는 일반 문구만 남아야 한다. 실패 토스트가 같은 문구를 담고
   * 페이지에 다른 role=alert 자리도 있어, text 로 찾은 요소가 role=alert 인지를 확인한다.
   */
  it('사유 없는 실패(500)는 일반 문구만 role=alert 로 남는다', async () => {
    let saveCalls = 0;
    const { user } = renderExistingPipeline([
      http.put(`${API}/pipelines/1`, () => {
        saveCalls += 1;
        return new HttpResponse(null, { status: 500 });
      }),
    ]);
    await startEditing(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(saveCalls).toBe(1));

    await waitFor(() => {
      const banner = screen
        .queryAllByRole('alert')
        .find((el) => (el.textContent ?? '').includes(BANNER_PREFIX));
      expect(banner, 'role=alert 안내').toBeDefined();
      expect(banner).toHaveAttribute('role', 'alert');
      // 공백 뒤 서버 사유가 없어야 한다 — undefined·null 이 문자열로 새어 나가지 않는지 함께 본다
      expect(banner).toHaveTextContent(/^파이프라인 저장에 실패했습니다\.$/);
      expect(banner?.textContent).not.toMatch(/undefined|null/);
    });
  });

  /**
   * 시험 C — 편집 충돌(409 EDIT_CONFLICT)은 충돌 창(WD-353)이 담당한다.
   * 배너까지 뜨면 두 안내가 겹치므로 saveError 를 채우지 않는지 확인한다.
   * (충돌 창은 AlertDialog 계열이라 role=alertdialog 로 그려진다.)
   */
  it('편집 충돌(409)은 충돌 창만 띄우고 배너는 없다', async () => {
    let saveCalls = 0;
    const { user } = renderExistingPipeline([
      http.put(`${API}/pipelines/1`, () => {
        saveCalls += 1;
        return HttpResponse.json({ code: 'EDIT_CONFLICT', message: '편집 충돌 안내' }, { status: 409 });
      }),
    ]);
    await startEditing(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(saveCalls).toBe(1));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.queryByText(/파이프라인 저장에 실패했습니다/)).toBeNull();
  });

  /**
   * 시험 D — 첫 저장은 400 으로 막히고(배너 뜸) 곧바로 한 번 더 저장하면 성공한다.
   * 새 저장 시도가 시작되면 이전 거절 사유가 먼저 지워져야 하고, 성공 뒤에도 배너가 남으면
   * 사용자가 계속 실패로 착각한다 — 재시도 사이의 사유 정리와 성공 후 제거를 한 흐름으로 본다.
   */
  it('다시 저장이 성공하면 배너가 사라진다', async () => {
    let saveCalls = 0;
    const { user } = renderExistingPipeline([
      http.put(`${API}/pipelines/1`, () => {
        saveCalls += 1;
        if (saveCalls === 1) {
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: REASON }, { status: 400 });
        }
        return HttpResponse.json({ updatedAt: '2026-12-13T10:00:00' });
      }),
    ]);
    await startEditing(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(saveCalls).toBe(1));
    await screen.findByText(/파이프라인 저장에 실패했습니다\. 같은 이름의 파이프라인이 이미 있습니다/);

    // 실패로 끝난 뒤에도 편집 모드·isDirty 가 남아 두 번째 저장이 그대로 간다
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(saveCalls).toBe(2));
    await waitFor(() => expect(screen.queryByText(/파이프라인 저장에 실패했습니다/)).toBeNull());
  });

  /**
   * 시험 E — 신규 모드(/pipelines/new): 탭 없는 레이아웃에서도 헤더 바로 아래 배너가 보여야 한다.
   * POST /pipelines 가 사유와 함께 400 으로 거절된 경우를 확인한다(수정 버튼 없이 바로 편집).
   */
  it('신규 모드에서도 헤더 아래 배너가 보인다', async () => {
    let createCalls = 0;
    const { user } = renderScreen(<PipelineEditorPage />, {
      route: '/pipelines/new',
      path: '/pipelines/new',
      handlers: [
        http.get(`${API}/datasets`, () => emptyPage()),
        http.get(`${API}/auth/me/permissions`, () => HttpResponse.json(MY_PERMISSIONS)),
        http.post(`${API}/pipelines`, () => {
          createCalls += 1;
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: '중복된 이름입니다' }, { status: 400 });
        }),
      ],
    });
    await user.type(await screen.findByRole('textbox', { name: '파이프라인 이름' }), '새 파이프라인');
    await addFirstStep(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(createCalls).toBe(1));

    const banner = await screen.findByText(/파이프라인 저장에 실패했습니다\. 중복된 이름입니다/);
    expect(banner).toHaveAttribute('role', 'alert');
  });
});
