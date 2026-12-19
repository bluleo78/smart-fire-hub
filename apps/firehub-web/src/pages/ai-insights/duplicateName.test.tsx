/**
 * 스마트 작업·리포트 양식 이름 중복(409 DUPLICATE_NAME) 시험 — E2E duplicate-name(WD-824·WD-837·WD-842)을 옮겼다(WD-1438).
 * - 생성 폼(react-hook-form)은 서버 문구를 이름 칸 오류로 보이고 토스트는 띄우지 않는다.
 * - 복제는 서버 복제 API 없이 일반 생성 API 로 이름만 만들어 보내므로 이미 복사본이 있으면 409 가 난다 — 「(복사본)」 → 「(복사본 2)」 … 로 번호를 올려 다시 보낸다.
 * - 양식 커스텀 카드에 수정 일시가 보인다(vitest 는 TZ=Asia/Seoul 이라 E2E 의 시간대 고정과 같은 조건이다).
 * 여러 화면(작업 목록·작업 상세·양식 상세·양식 목록)에 걸치므로 화면별 파일이 아니라 spec 과 같은 단위로 둔다.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type JsonBodyType, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { cloneSuccessMessage } from '@/hooks/queries/useProactiveMessages';
import { expectNoRequest, expectNoToast, findToast } from '@/test/screenAssertions';

import { createJob, createTemplate } from '../../../e2e/factories/ai-insight.factory';
import { fill } from '../admin/adminShared.test-helpers';
import AiInsightJobsPage from './AiInsightJobsPage';
import {
  createButton,
  jobDetailHandlers,
  jobsList,
  newJobHandlers,
  PROACTIVE,
  renderAiInsight,
  renderNewJob as renderNewJobScreen,
  stubBrowserApis,
} from './aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';
import ReportsPage from './ReportsPage';
import ReportTemplateDetailPage from './ReportTemplateDetailPage';

const TEMPLATE_MSG = '이미 있는 리포트 양식 이름입니다. 다른 이름을 입력하세요.';
const JOB_MSG = '이미 있는 스마트 작업 이름입니다. 다른 이름을 입력하세요.';
const CLONE_EXHAUSTED_MSG = '복사본 이름을 정하지 못했습니다. 쓰지 않는 복사본을 지우거나 원본 이름을 바꾼 뒤 다시 복제하세요.';

stubBrowserApis();

const duplicateBody = (message: string) => ({ status: 409, error: 'Conflict', code: 'DUPLICATE_NAME', message });

/**
 * POST 를 가로채 앞의 rejectFirst 번은 409 DUPLICATE_NAME, 그 뒤는 okBody 로 응답한다. 받은 요청 본문을 모두 기록한다.
 */
function postRejectingFirst(path: string, rejectFirst: number, message: string, okBody: JsonBodyType) {
  const bodies: { name: string }[] = [];
  const handler = http.post(PROACTIVE + path, async ({ request }) => {
    bodies.push((await request.json()) as { name: string });
    return bodies.length <= rejectFirst ? HttpResponse.json(duplicateBody(message), { status: 409 }) : HttpResponse.json(okBody);
  });
  return { handler, bodies };
}

/** 새 작업 화면 — 양식 자동 생성은 502 로 실패시켜 결정적으로 만든다 */
const renderNewJob = (handlers: RequestHandler[]) => renderNewJobScreen(<ProactiveJobDetailPage />, { handlers });

/** 목표 기반 모드로 질문을 쓰고 양식 자동 생성을 누른 뒤 만들기를 누른다 */
async function submitByGoal(view: ReturnType<typeof renderNewJob>) {
  await view.user.click(await waitForEl('mode-goal'));
  await view.user.type(await screen.findByLabelText('비즈니스 질문'), '주간 화재 추이');
  await view.user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
  await view.user.click(createButton());
}

async function waitForEl(id: string): Promise<HTMLElement> {
  await waitFor(() => expect(document.getElementById(id)).not.toBeNull());
  return document.getElementById(id) as HTMLElement;
}

describe('이름 중복 409 — 스마트 작업·리포트 양식 (WD-824)', () => {
  it('새 양식: 서버 문구가 이름 칸 아래에 한 번 보이고 이동하지 않는다', async () => {
    const post = postRejectingFirst('/templates', 99, TEMPLATE_MSG, {});
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/new',
      route: '/ai-insights/templates/:id',
      handlers: [post.handler, http.get(PROACTIVE + '/templates', () => HttpResponse.json([])), http.get(PROACTIVE + '/jobs', () => HttpResponse.json([]))],
    });
    await screen.findByRole('heading', { name: '새 리포트 양식' });

    await fill(view.user, document.getElementById('tpl-name') as HTMLElement, '겹치는 양식');
    await view.user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({ name: '겹치는 양식' });
    // 서버 문구가 이름 칸 영역 안에 보인다
    const nameField = (document.getElementById('tpl-name') as HTMLElement).parentElement!.parentElement!;
    expect(await screen.findAllByText(TEMPLATE_MSG)).toHaveLength(1);
    expect(nameField).toHaveTextContent(TEMPLATE_MSG);
    // 토스트로 같은 문구가 또 뜨지 않고 새 양식 화면에 머문다
    await expectNoToast(200);
    expect(screen.getAllByText(TEMPLATE_MSG)).toHaveLength(1);
    expect(view.location()).toBe('/ai-insights/templates/new');
  });

  it('새 작업: 서버 문구가 이름 칸 아래에 한 번 보인다', async () => {
    const post = postRejectingFirst('/jobs', 99, JOB_MSG, {});
    const view = renderNewJob([post.handler]);
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await fill(view.user, document.getElementById('job-name') as HTMLElement, '겹치는 작업');
    await view.user.click(await waitForEl('mode-manual'));
    await fill(view.user, document.getElementById('job-prompt') as HTMLElement, '어제 결과를 요약하세요');
    await view.user.click(createButton());

    await waitFor(() => expect(post.bodies).toHaveLength(1));
    expect(post.bodies[0]).toMatchObject({ name: '겹치는 작업' });
    await waitFor(() => expect(document.getElementById('job-name-error')).toHaveTextContent(JOB_MSG));
    await expectNoToast(200);
    expect(screen.getAllByText(JOB_MSG)).toHaveLength(1);
    expect(view.location()).toBe('/ai-insights/jobs/new');
  });

  it('목표 기반 새 작업: 자동 양식 이름이 겹치면 「양식 (2)」로 다시 저장해 연결하고 작업을 만든다', async () => {
    // 작업을 지워도 양식은 남아 있어 같은 작업 이름을 다시 쓰면 사용자가 입력한 적 없는 양식 이름이 겹친다(WD-824)
    const tpl = postRejectingFirst('/templates', 1, TEMPLATE_MSG, createTemplate({ id: 78 }));
    const job = postRejectingFirst('/jobs', 0, JOB_MSG, createJob({ id: 99, name: '주간 화재 추이' }));
    const view = renderNewJob([tpl.handler, job.handler]);
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await submitByGoal(view);

    await waitFor(() => expect(tpl.bodies).toHaveLength(2));
    expect(tpl.bodies.map((b) => b.name)).toEqual(['주간 화재 추이 양식', '주간 화재 추이 양식 (2)']);
    await waitFor(() => expect(job.bodies).toHaveLength(1));
    expect(job.bodies[0]).toMatchObject({ name: '주간 화재 추이', templateId: 78 });
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/99'));
    // 사용자가 정하지 않은 이름의 겹침이라 오류 문구를 보이지 않는다
    // location() 은 렌더 전에 바뀐다(WD-1659) — 이 시험은 새 작업 경로만 올려 /jobs/99 엔 그릴 화면이 없다.
    // 옛 화면의 「새 스마트 작업」 제목이 사라질 때까지(= 이동 뒤 렌더가 끝날 때까지) 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '새 스마트 작업' })).not.toBeInTheDocument());
    expect(screen.queryByText(TEMPLATE_MSG)).not.toBeInTheDocument();
  });

  it('목표 기반 새 작업: 자동 양식 이름이 20번까지 쓰였으면 한 번 읽은 목록으로 「양식 (21)」을 바로 보낸다 (WD-837)', async () => {
    // 「<작업> 양식」~「(20)」은 이미 있다 — 서버는 그 이름 모두에 409 를 낸다
    const used = ['주간 화재 추이 양식', ...Array.from({ length: 19 }, (_, i) => '주간 화재 추이 양식 (' + (i + 2) + ')')];
    let listReads = 0;
    // POST 를 받는 순간의 목록 읽기 수 — 첫 POST(409)와 둘째 POST 사이의 읽기는 이름 읽기뿐이다
    const readsAtPost: number[] = [];
    const templateNames: string[] = [];
    const templates = [
      http.get(PROACTIVE + '/templates', () => {
        listReads += 1;
        return HttpResponse.json(used.map((name, i) => createTemplate({ id: 100 + i, name })));
      }),
      http.post(PROACTIVE + '/templates', async ({ request }) => {
        const { name } = (await request.json()) as { name: string };
        templateNames.push(name);
        readsAtPost.push(listReads);
        return used.includes(name) ? HttpResponse.json(duplicateBody(TEMPLATE_MSG), { status: 409 }) : HttpResponse.json(createTemplate({ id: 78 }));
      }),
    ];
    const job = postRejectingFirst('/jobs', 0, JOB_MSG, createJob({ id: 99, name: '주간 화재 추이' }));
    const view = renderNewJob([...templates, job.handler]);
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await submitByGoal(view);

    await waitFor(() => expect(job.bodies).toHaveLength(1));
    // 첫 409 뒤 목록을 한 번 읽고 비어 있는 가장 작은 번호(21)로 바로 간다 — 2 부터 20 까지 순차로 두드리지 않는다
    expect(templateNames).toEqual(['주간 화재 추이 양식', '주간 화재 추이 양식 (21)']);
    // 첫 409 와 다음 POST 사이에 이름 읽기는 정확히 한 번
    expect(readsAtPost[1] - readsAtPost[0]).toBe(1);
    expect(job.bodies[0]).toMatchObject({ templateId: 78 });
  });

  it('목표 기반 새 작업: 이름 읽기 중 한 페이지가 실패해도 읽은 이름으로 빈 번호를 고른다 (WD-842)', async () => {
    const base = '주간 화재 추이 양식';
    const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => base + ' (' + (from + i) + ')');
    const others = (tag: string, count: number) => Array.from({ length: count }, (_, i) => '기타 양식 ' + tag + '-' + i);
    // page 0 = 기타 180건 +「양식」+「(2)~(20)」, page 2 는 실패 — 성공한 page 3(221~420) 이름은 살아야 한다
    const byPage: Record<number, string[]> = {
      0: [...others('A', 180), base, ...numbered(2, 20)],
      1: numbered(21, 220),
      3: numbered(221, 420),
      4: others('B', 200),
      5: others('C', 200),
    };
    const used = new Set(Object.values(byPage).flat());
    const readPages: number[] = [];
    const templateNames: string[] = [];
    const templates = [
      http.get(PROACTIVE + '/templates', ({ request }) => {
        const params = new URL(request.url).searchParams;
        // 화면 자신의 목록 조회(기본 크기)는 빈 목록 — 이름 읽기(size=200)만 page 로 가른다
        if (params.get('size') !== '200') return HttpResponse.json([]);
        const pageNo = Number(params.get('page'));
        readPages.push(pageNo);
        if (pageNo === 2) return HttpResponse.json({ message: 'boom' }, { status: 500 });
        return HttpResponse.json((byPage[pageNo] ?? []).map((name, i) => createTemplate({ id: 1000 + pageNo * 200 + i, name })));
      }),
      http.post(PROACTIVE + '/templates', async ({ request }) => {
        const { name } = (await request.json()) as { name: string };
        templateNames.push(name);
        return used.has(name) ? HttpResponse.json(duplicateBody(TEMPLATE_MSG), { status: 409 }) : HttpResponse.json(createTemplate({ id: 78 }));
      }),
    ];
    const job = postRejectingFirst('/jobs', 0, JOB_MSG, createJob({ id: 99, name: '주간 화재 추이' }));
    const view = renderNewJob([...templates, job.handler]);
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await submitByGoal(view);

    await waitFor(() => expect(job.bodies).toHaveLength(1));
    // 실패한 page 2 만 빠지고 page 3(221~420) 이름은 살아 있어 421 로 바로 간다
    expect(templateNames).toEqual([base, base + ' (421)']);
    expect(job.bodies[0]).toMatchObject({ templateId: 78 });
    // 병렬 묶음(2~5)에 실패가 있었으니 page 6 이상은 읽지 않고, page 1 은 묶음보다 먼저 읽는다
    expect(Math.max(...readPages)).toBeLessThanOrEqual(5);
    expect(readPages.indexOf(1)).toBeLessThan(readPages.indexOf(2));
    expect(readPages.indexOf(1)).toBeLessThan(readPages.indexOf(5));
  });

  it('목표 기반 새 작업: 자동 양식 이름을 끝내 못 정하면 안내를 토스트로 보이고 작업을 만들지 않는다 (WD-837)', async () => {
    const tpl = postRejectingFirst('/templates', 999, TEMPLATE_MSG, {});
    const job = postRejectingFirst('/jobs', 0, JOB_MSG, createJob({ id: 99 }));
    const view = renderNewJob([tpl.handler, job.handler]);
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await submitByGoal(view);

    await findToast('자동 양식 이름을 정하지 못했습니다. 쓰지 않는 「주간 화재 추이 양식」 양식을 지우거나 작업 이름을 바꾼 뒤 다시 저장하세요.');
    // 사용자 입력이 아닌 이름이라 이름 칸 오류로 가지 않고, 작업도 만들지 않는다
    expect(screen.queryByText(TEMPLATE_MSG)).not.toBeInTheDocument();
    await expectNoRequest(job.bodies);
  });

  it('작업 복제: 목록을 열어 둔 캐시가 있으면 409 뒤 작업 목록을 다시 읽지 않는다 (WD-837)', async () => {
    let jobListReads = 0;
    let posts = 0;
    let readsAtRetry = -1;
    const cloned = createJob({ id: 2, name: '잡 1 (복사본 2)', enabled: false });
    const bodies: { name: string }[] = [];
    const view = renderAiInsight(<AiInsightJobsPage />, {
      path: '/ai-insights/jobs',
      handlers: [
        http.get(PROACTIVE + '/jobs', () => {
          jobListReads += 1;
          return HttpResponse.json([createJob({ id: 1, name: '잡 1', enabled: true })]);
        }),
        // 재시도(두 번째) POST 를 받는 순간의 목록 GET 수 — 성공 뒤 목록 무효화 GET 과 섞이지 않게 한다.
        // 캐시가 없으면 재시도 POST 전에 목록 GET 이 한 번 더 나가 2 가 되므로 회귀를 그대로 잡는다.
        http.post(PROACTIVE + '/jobs', async ({ request }) => {
          posts += 1;
          bodies.push((await request.json()) as { name: string });
          if (posts === 2) readsAtRetry = jobListReads;
          return posts === 1 ? HttpResponse.json(duplicateBody(JOB_MSG), { status: 409 }) : HttpResponse.json(cloned);
        }),
      ],
    });

    await view.user.click(await screen.findByRole('button', { name: '잡 1 복제' }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    // 목록을 연 1회가 전부 — 409 뒤 이름을 얻으려고 목록을 또 읽지 않는다(캐시 재사용)
    expect(readsAtRetry).toBe(1);
  });

  it('양식 복제: 「(복사본)」이 겹치면 「(복사본 2)」로 다시 보내 성공한다', async () => {
    const created = createTemplate({ id: 10, name: '기본 리포트 템플릿 (복사본 2)', builtin: false });
    const post = postRejectingFirst('/templates', 1, TEMPLATE_MSG, created);
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/1',
      route: '/ai-insights/templates/:id',
      handlers: [
        post.handler,
        http.get(PROACTIVE + '/templates/10', () => HttpResponse.json(created)),
        http.get(PROACTIVE + '/templates/1', () => HttpResponse.json(createTemplate({ id: 1, builtin: true }))),
        http.get(PROACTIVE + '/templates', () => HttpResponse.json([createTemplate({ id: 1, builtin: true })])),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });
    await screen.findByRole('heading', { name: '기본 리포트 템플릿' });

    await view.user.click(screen.getByRole('button', { name: '복제' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/10'));
    expect(post.bodies.map((b) => b.name)).toEqual(['기본 리포트 템플릿 (복사본)', '기본 리포트 템플릿 (복사본 2)']);
  });

  it('작업 복제: 「(복사본)」이 겹치면 「(복사본 2)」로 다시 보내 성공한다', async () => {
    const cloned = createJob({ id: 2, name: '잡 1 (복사본 2)', enabled: false });
    const post = postRejectingFirst('/jobs', 1, JOB_MSG, cloned);
    const view = renderAiInsight(<AiInsightJobsPage />, {
      path: '/ai-insights/jobs',
      handlers: [post.handler, jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])],
    });

    await view.user.click(await screen.findByRole('button', { name: '잡 1 복제' }));

    await waitFor(() => expect(view.location()).toMatch(/\/ai-insights\/jobs\/2/));
    expect(post.bodies.map((b) => b.name)).toEqual(['잡 1 (복사본)', '잡 1 (복사본 2)']);
    // 실패한 첫 시도는 사용자에게 보이지 않는다
    // 목록 화면은 이동 뒤에도 그대로라 새 화면 요소가 없다 — 복제 성공 토스트(첫 시도 실패보다 뒤에 나온다)를 먼저 기다린 뒤 부재를 본다 (WD-1663)
    await findToast(cloneSuccessMessage('잡 1 (복사본 2)'));
    expect(screen.queryByText(JOB_MSG)).not.toBeInTheDocument();
  });

  it('양식 복제: 계속 겹쳐 시도 상한(20)을 넘기면 복사본 안내를 토스트로 보인다', async () => {
    const post = postRejectingFirst('/templates', 999, TEMPLATE_MSG, {});
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/1',
      route: '/ai-insights/templates/:id',
      handlers: [
        post.handler,
        http.get(PROACTIVE + '/templates/1', () => HttpResponse.json(createTemplate({ id: 1, builtin: true }))),
        http.get(PROACTIVE + '/templates', () => HttpResponse.json([createTemplate({ id: 1, builtin: true })])),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });
    await screen.findByRole('heading', { name: '기본 리포트 템플릿' });

    await view.user.click(screen.getByRole('button', { name: '복제' }));

    // 서버 문구 대신 「쓰지 않는 복사본을 지우거나 원본 이름을 바꾸라」는 안내가 보인다
    await findToast(CLONE_EXHAUSTED_MSG);
    expect(screen.queryByText(TEMPLATE_MSG)).not.toBeInTheDocument();
    expect(post.bodies).toHaveLength(20);
    expect(post.bodies[19].name).toBe('기본 리포트 템플릿 (복사본 20)');
  });

  it('양식 복제: 「(복사본)」~「(복사본 20)」이 있으면 목록을 읽어 「(복사본 21)」로 만든다', async () => {
    // 이미 있는 사본 이름 — 「(복사본)」, 「(복사본 2)」 ... 「(복사본 20)」
    const taken = ['기본 리포트 템플릿 (복사본)', ...Array.from({ length: 19 }, (_, i) => '기본 리포트 템플릿 (복사본 ' + (i + 2) + ')')];
    const created = createTemplate({ id: 10, name: '기본 리포트 템플릿 (복사본 21)', builtin: false });
    const bodies: { name: string }[] = [];
    const view = renderAiInsight(<ReportTemplateDetailPage />, {
      path: '/ai-insights/templates/1',
      route: '/ai-insights/templates/:id',
      handlers: [
        http.post(PROACTIVE + '/templates', async ({ request }) => {
          const { name } = (await request.json()) as { name: string };
          bodies.push({ name });
          return taken.includes(name) ? HttpResponse.json(duplicateBody(TEMPLATE_MSG), { status: 409 }) : HttpResponse.json(created);
        }),
        http.get(PROACTIVE + '/templates/10', () => HttpResponse.json(created)),
        http.get(PROACTIVE + '/templates/1', () => HttpResponse.json(createTemplate({ id: 1, builtin: true }))),
        // 목록은 페이지 자체 조회와 복제 로더가 함께 쓰므로 원본 양식도 같이 돌려준다
        http.get(PROACTIVE + '/templates', () =>
          HttpResponse.json([createTemplate({ id: 1 }), ...taken.map((name, i) => createTemplate({ id: 100 + i, name, builtin: false }))]),
        ),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });
    await screen.findByRole('heading', { name: '기본 리포트 템플릿' });

    await view.user.click(screen.getByRole('button', { name: '복제' }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/templates/10'));
    expect(bodies.map((b) => b.name)).toEqual(['기본 리포트 템플릿 (복사본)', '기본 리포트 템플릿 (복사본 21)']);
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 양식 상세에만 있는 제목(복사본 21)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByRole('heading', { name: '기본 리포트 템플릿 (복사본 21)' })).toBeInTheDocument();
    expect(screen.queryByText(TEMPLATE_MSG)).not.toBeInTheDocument();
    expect(screen.queryByText(CLONE_EXHAUSTED_MSG)).not.toBeInTheDocument();
  });

  it('작업 복제: 「(복사본)」~「(복사본 20)」이 있으면 목록을 읽어 「(복사본 21)」로 만든다', async () => {
    const taken = ['잡 1 (복사본)', ...Array.from({ length: 19 }, (_, i) => '잡 1 (복사본 ' + (i + 2) + ')')];
    const cloned = createJob({ id: 2, name: '잡 1 (복사본 21)', enabled: false });
    const bodies: { name: string }[] = [];
    const view = renderAiInsight(<AiInsightJobsPage />, {
      path: '/ai-insights/jobs',
      handlers: [
        http.post(PROACTIVE + '/jobs', async ({ request }) => {
          const { name } = (await request.json()) as { name: string };
          bodies.push({ name });
          return taken.includes(name) ? HttpResponse.json(duplicateBody(JOB_MSG), { status: 409 }) : HttpResponse.json(cloned);
        }),
        jobsList([createJob({ id: 1, name: '잡 1', enabled: true }), ...taken.map((name, i) => createJob({ id: 100 + i, name, enabled: false }))]),
      ],
    });

    // 목록에는 원본 외에 사본 행도 있어 「잡 1」 행의 복제 버튼만 누른다
    await view.user.click(await screen.findByRole('button', { name: '잡 1 복제' }));

    await waitFor(() => expect(view.location()).toMatch(/\/ai-insights\/jobs\/2/));
    expect(bodies.map((b) => b.name)).toEqual(['잡 1 (복사본)', '잡 1 (복사본 21)']);
    // 목록 화면은 이동 뒤에도 그대로라 새 화면 요소가 없다 — 복제 성공 토스트(첫 시도 실패보다 뒤에 나온다)를 먼저 기다린 뒤 부재를 본다 (WD-1663)
    await findToast(cloneSuccessMessage('잡 1 (복사본 21)'));
    expect(screen.queryByText(JOB_MSG)).not.toBeInTheDocument();
  });

  it('작업 수정: 이름을 겹치는 이름으로 바꾸면 이름 칸 아래에 보인다', async () => {
    // 수정 저장(PUT)이 409 DUPLICATE_NAME 으로 거부된다 — 이미 되는 동작(onError 의 applyDuplicateNameError)을 고정한다
    let putCount = 0;
    const view = renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/1',
      route: '/ai-insights/jobs/:id',
      handlers: [
        http.put(PROACTIVE + '/jobs/1', () => {
          putCount += 1;
          return HttpResponse.json(duplicateBody(JOB_MSG), { status: 409 });
        }),
        ...newJobHandlers(),
        ...jobDetailHandlers(1),
      ],
    });

    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await fill(view.user, await screen.findByRole('textbox', { name: '작업 이름' }), '겹치는 이름');
    await view.user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(putCount).toBe(1));
    // 문구는 이름 칸 아래에 한 번만 보이고, 같은 문구의 토스트는 뜨지 않는다
    await waitFor(() => expect(document.getElementById('job-name-error')).toHaveTextContent(JOB_MSG));
    await expectNoToast(200);
    expect(screen.getAllByText(JOB_MSG)).toHaveLength(1);
  });

  it('양식 목록: 커스텀 카드에 수정 일시가 보인다 (서울 시간대)', async () => {
    // 서버 시각(UTC LocalDateTime)을 브라우저 시간대로 바꿔 보인다 — vitest 는 TZ=Asia/Seoul 이다(WD-839)
    renderAiInsight(<ReportsPage />, {
      path: '/ai-insights/reports?tab=templates',
      handlers: [
        http.get(PROACTIVE + '/templates', () =>
          HttpResponse.json([
            createTemplate({ id: 1, name: '기본 양식', builtin: true }),
            createTemplate({ id: 2, name: '내 양식', builtin: false, updatedAt: '2026-03-15T01:07:00' }),
          ]),
        ),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });

    // UTC 01:07 → KST 10:07
    const name = await screen.findByText('내 양식');
    const card = name.closest('[data-slot="card"]') as HTMLElement;
    expect(card).toHaveTextContent('수정 2026-03-15 10:07');
  });
});
