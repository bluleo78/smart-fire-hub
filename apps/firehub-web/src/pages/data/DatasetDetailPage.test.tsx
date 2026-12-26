/**
 * 데이터셋 상세 화면(DatasetDetailPage) 화면 시험 (WD-1436) — E2E 를 옮겼다.
 *  - dataset-detail.spec.ts: 탭·?tab= URL 동기화, 뒤로 가기, 404 안내, 즐겨찾기(WD-388), 태그 추가·제거·되돌리기(WD-145·#530·#671·WD-242·WD-395 되돌리기),
 *    지도 탭·상태 배지, 상태 변경, 복제 다이얼로그(WD-95), 정보 편집 떠나기 가드(#635).
 *    남긴 것: 렌더링 대표 흐름(@wiring), WD-851 CPU 지연 경쟁(@platform), 즐겨찾기 별 크기·포커스 링·태그 제거 버튼 크기(@layout·@input).
 *  - dataset-detail-shortcuts.spec.ts(5건 전부), dataset-detail-invalid-id.spec.ts(5건 전부), dataset-detail-direct-navigate-guard.spec.ts(7건 전부),
 *    dataset-detail-not-found.spec.ts(목록 캐시 무효화 1건 제외 4건), dataset-status-note.spec.ts(서버 거절·길이 4건; 두 줄 줄임 2건은 @layout 으로 남김),
 *    dataset-detail-readonly.spec.ts(권한별 진입점 전부).
 * 상세는 데이터·검색·문서 탭까지 같은 화면이므로 화면당 파일 하나에 모은다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '@/api/client';
import { datasetDetailKey, useColumnStats, useDataset } from '@/hooks/queries/useDatasets';
import { useGuardedNavigate } from '@/hooks/useGuardedNavigate';
import { recentDatasetsStorageKey } from '@/hooks/useRecentDatasets';
import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { installPopstateGuardInterceptor } from '@/lib/unsaved-changes-guard-registry';
import { COMPOSING_ESCAPES, expectKeptOnComposingEscape, PLAIN_ENTER, pressEnterWhileComposing } from '@/test/ime';
import { leaveTo } from '@/test/leaveTo';
import { renderScreen } from '@/test/renderScreen';
import { expectSelectedTabControlsPanel, findGuardDialog } from '@/test/screenAssertions';
import { pressTab, pressTabThenReturnFocus } from '@/test/tabPress';

import { createAdminUserDetail, createUser } from '../../../e2e/factories/auth.factory';
import { createCategory, createColumn, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createDocument } from '../../../e2e/factories/document.factory';
import { createSearchIndexStatus } from '../../../e2e/factories/search-index.factory';
import { createLevelSummary } from '../../../e2e/factories/security-level.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { DATASET_WRITE_PERMISSIONS } from '../../../e2e/fixtures/dataset.fixture';
import { chooseOption, createGate, fill, sleep } from '../admin/adminShared.test-helpers';
import { DatasetStatusControl } from './components/DatasetStatusControl';
import DatasetDetailPage from './DatasetDetailPage';
import { API, captureRequests, dataBaseHandlers, datasetDetailHandlers, expectNoRequest, expectNoToast,expectQueriesSettled, renderDatasetDetail, securityLevelHandlers, stubVirtualizerSize } from './dataTest.test-helpers';


/** 상세(id 1)를 올린다 — 기본 조회 핸들러 + 시험별 핸들러(먼저 본다) */
function renderDetail(opts: Parameters<typeof renderDatasetDetail>[1] & { detail?: ReturnType<typeof createDatasetDetail> } = {}) {
  const { detail, handlers = [], ...rest } = opts;
  return renderDatasetDetail(1, { ...rest, handlers: [...handlers, ...datasetDetailHandlers(1, { detail })] });
}

/** 헤더 제목(데이터셋 이름)이 그려질 때까지 기다린다 */
async function waitForHeading(name = '테스트 데이터셋') {
  return screen.findByRole('heading', { name });
}

/** 「태그 추가」 팝오버를 열고 입력 칸을 돌려준다 */
async function openTagInput(user: ReturnType<typeof renderDetail>['user']) {
  await user.click(screen.getByTitle('태그 추가'));
  return screen.findByPlaceholderText('태그 입력...');
}

beforeEach(() => {
  localStorage.clear();
});

describe('데이터셋 상세 — 탭·URL', () => {
  it('탭이 올바르게 렌더링되고 전환된다', async () => {
    const { user } = renderDetail();
    await waitForHeading();
    for (const name of ['정보', '필드', '데이터', '이력']) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('tab', { name: '필드' }));
    expect(screen.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');
  });

  it('?tab=data URL 파라미터로 직접 접근 시 데이터 탭이 활성화된다 (issue #14)', async () => {
    renderDetail({ path: '/data/datasets/1?tab=data' });
    await waitForHeading();
    expect(screen.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active');
    expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'inactive');
  });

  it('?tab=columns URL 파라미터로 직접 접근 시 필드 탭이 활성화된다 (issue #14)', async () => {
    renderDetail({ path: '/data/datasets/1?tab=columns' });
    await waitForHeading();
    expect(screen.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');
  });

  it('탭 클릭 시 URL ?tab= 파라미터가 동기화된다 — 기본 탭(정보)은 파라미터를 지운다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('tab', { name: '데이터' }));
    await waitFor(() => expect(location()).toMatch(/[?&]tab=data/));
    await user.click(screen.getByRole('tab', { name: '정보' }));
    await waitFor(() => expect(location()).not.toMatch(/[?&]tab=/));
  });

  it('페이지 로드 후 URL ?tab= 파라미터 변경 시 activeTab 이 동기화된다 (issue #170)', async () => {
    renderDetail();
    await waitForHeading();
    expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
    // 외부 링크 클릭 시나리오 — 같은 화면 안에서 주소만 바뀐다
    act(() => {
      window.history.pushState({}, '', '/data/datasets/1?tab=data');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: '데이터' })).toHaveAttribute('data-state', 'active'));
    expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'inactive');
  });

  it('뒤로 가기 버튼을 누르면 목록 주소로 이동한다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('GEOMETRY 컬럼이 있는 데이터셋은 「지도」 탭을 표시하고, 없으면 표시하지 않는다', async () => {
    const withGeom = createDatasetDetail({
      id: 1,
      columns: [
        createColumn(),
        createColumn({ id: 99, columnName: 'geom', displayName: 'Geometry', dataType: 'GEOMETRY', isPrimaryKey: false, columnOrder: 1 }),
      ],
    });
    const first = renderDetail({ detail: withGeom });
    await waitForHeading();
    expect(screen.getByRole('tab', { name: '지도' })).toBeInTheDocument();
    first.unmount();

    renderDetail();
    await waitForHeading();
    expect(screen.queryByRole('tab', { name: '지도' })).not.toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 상태 배지', () => {
  it('CERTIFIED 는 인증 배지와 상태 노트를, DEPRECATED 는 사용 중단 배지를 표시한다', async () => {
    const first = renderDetail({ detail: createDatasetDetail({ id: 1, status: 'CERTIFIED', statusNote: '공식 인증 데이터셋' }) });
    await waitForHeading();
    expect(screen.getByText(/Certified/)).toBeInTheDocument();
    expect(screen.getByText('공식 인증 데이터셋')).toBeInTheDocument();
    first.unmount();

    renderDetail({ detail: createDatasetDetail({ id: 1, status: 'DEPRECATED', statusNote: '더 이상 사용되지 않는 데이터셋' }) });
    await waitForHeading();
    expect(screen.getByText('Deprecated')).toBeInTheDocument();
  });

  it('TEMP 타입 데이터셋은 임시 배지를 표시한다', async () => {
    renderDetail({ detail: createDatasetDetail({ id: 1, storageType: 'TABLE', originType: 'TEMP' }) });
    await waitForHeading();
    expect(screen.getAllByText('임시').length).toBeGreaterThan(0);
  });

  it('관리자 권한(dataset:write)이 있으면 상태 변경으로 CERTIFIED 를 저장하고, 취소하면 팝오버가 닫힌다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json({ id: 1, status: 'CERTIFIED', statusNote: '공식 데이터셋' }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();

    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    expect(await screen.findByText('데이터셋 상태 변경')).toBeInTheDocument();
    // 취소 버튼 → 팝오버가 닫힌다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByText('데이터셋 상태 변경')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await chooseOption(user, await screen.findByRole('combobox'), /인증됨|CERTIFIED/);
    await fill(user, screen.getByPlaceholderText('상태 노트 (선택)'), '공식 데이터셋');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ status: 'CERTIFIED' });
  });
});

describe('데이터셋 상세 — 즐겨찾기 원하는 상태 보내기 (WD-388)', () => {
  it('빈 별을 누르면 PUT 으로 추가를 보내고(예전 POST 토글은 부르지 않는다), 서버 결과대로 안내한다', async () => {
    const put = captureRequests('put', '/datasets/1/favorite', () => HttpResponse.json({ favorited: true }));
    const post = captureRequests('post', '/datasets/1/favorite');
    const { user } = renderDetail({ handlers: [put.handler, post.handler] });
    await waitForHeading();

    await user.click(screen.getByRole('button', { name: '즐겨찾기 추가' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].url.pathname).toBe('/api/v1/datasets/1/favorite');
    expect(await screen.findByText('즐겨찾기에 추가되었습니다.')).toBeInTheDocument();
    await expectNoRequest(post.calls, 100);
  });

  it('채워진 별을 누르면 DELETE 로 해제를 보내고, 서버 결과대로 안내한다', async () => {
    const del = captureRequests('delete', '/datasets/1/favorite', () => HttpResponse.json({ favorited: false }));
    const { user } = renderDetail({ detail: createDatasetDetail({ id: 1, isFavorite: true }), handlers: [del.handler] });
    await waitForHeading();

    await user.click(screen.getByRole('button', { name: '즐겨찾기 해제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await screen.findByText('즐겨찾기 해제되었습니다.')).toBeInTheDocument();
  });

  it('안내 문구는 클릭 전 화면 값이 아니라 서버가 돌려준 결과를 따른다', async () => {
    const put = captureRequests('put', '/datasets/1/favorite', () => HttpResponse.json({ favorited: false }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();

    await user.click(screen.getByRole('button', { name: '즐겨찾기 추가' }));
    expect(await screen.findByText('즐겨찾기 해제되었습니다.')).toBeInTheDocument();
    expect(screen.queryByText('즐겨찾기에 추가되었습니다.')).not.toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 태그', () => {
  it('태그 추가는 입력한 이름으로 POST 한다', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ id: 1, tags: ['테스트', '샘플', '신규태그'] }));
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '신규태그{Enter}');
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ tagName: '신규태그' });
  });

  it('태그 입력창은 50자까지만 받는다 (#530)', async () => {
    const { user } = renderDetail();
    await waitForHeading();
    const input = await openTagInput(user);
    expect(input).toHaveAttribute('maxlength', '50');
    await fill(user, input, '가'.repeat(100));
    expect(input).toHaveValue('가'.repeat(50));
  });

  it('태그 추가 실패 시 백엔드 검증 메시지를 토스트로 보이고 고정 문구는 보이지 않는다 (#530)', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ message: '태그 이름은 50자를 초과할 수 없습니다.' }, { status: 400 }));
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '신규태그{Enter}');
    expect(await screen.findByText('태그 이름은 50자를 초과할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('태그 추가에 실패했습니다.')).not.toBeInTheDocument();
  });

  it('띄어쓰기·특수문자 태그는 입력창 아래에 사유를 보이고 요청을 보내지 않는다 (WD-145)', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => new Response(null, { status: 201 }));
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    const hint = () => document.getElementById('tag-input-hint');
    const HINT = '한글·영문·숫자·밑줄(_)·하이픈(-), 50자 이하';
    expect(hint()).toHaveTextContent(HINT);

    await user.type(input, '데이터 분석');
    expect(hint()).toHaveTextContent(
      '태그에는 한글·영문·숫자·밑줄(_)·하이픈(-)만 쓸 수 있습니다. 띄어쓰기는 밑줄(_)이나 하이픈(-)으로 바꿔 입력하세요.',
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: '추가' })).toBeDisabled();

    // Enter 로도 보내지 않는다 — 늦은 요청까지 기다려 본다
    await user.type(input, '{Enter}');
    await expectNoRequest(post.calls, 300);
    expect(screen.queryByText('태그 추가에 실패했습니다.')).not.toBeInTheDocument();

    // HTML 같은 특수문자도 같은 사유
    await fill(user, input, '<b>x</b>');
    expect(hint()).toHaveTextContent('만 쓸 수 있습니다');

    // 밑줄로 바꾸면 안내가 돌아오고 추가할 수 있다
    await fill(user, input, '데이터_분석');
    expect(hint()).toHaveTextContent(HINT);
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: '추가' })).toBeEnabled();
  });

  it('밑줄·하이픈이 든 태그는 그대로 보낸다 (WD-145)', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => new Response(null, { status: 201 }));
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, 'fire-2026_통계');
    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toEqual({ tagName: 'fire-2026_통계' });
  });

  it('서버가 중복(409)으로 거절하면 그 사유를 보인다 (WD-145)', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () =>
      HttpResponse.json({ status: 409, error: 'Conflict', message: '이미 추가된 태그입니다: 신규태그' }, { status: 409 }),
    );
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '신규태그{Enter}');
    expect(await screen.findByText('이미 추가된 태그입니다: 신규태그')).toBeInTheDocument();
    expect(screen.queryByText('태그 추가에 실패했습니다.')).not.toBeInTheDocument();
  });

  it('이미 추가된 태그를 입력하면 요청 없이 중복 안내를 보인다', async () => {
    const post = captureRequests('post', '/datasets/1/tags');
    const { user } = renderDetail({ handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '테스트{Enter}');
    expect(await screen.findByText(/이미 추가된 태그/)).toBeInTheDocument();
    await expectNoRequest(post.calls, 300);
  });

  it('대소문자만 다른 태그도 중복으로 보고 요청하지 않는다 (#671)', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ message: '중복 검사를 우회하여 addTag API가 호출되었습니다.' }, { status: 500 }));
    const { user } = renderDetail({ detail: createDatasetDetail({ id: 1, tags: ['Test'] }), handlers: [post.handler] });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, 'test{Enter}');
    expect(await screen.findByText(/이미 추가된 태그/)).toBeInTheDocument();
    await expectNoRequest(post.calls, 300);
  });

  describe('태그 입력 — 한글 조합 중 Enter 와 겹친 요청 (WD-1755)', () => {
    const added = () => HttpResponse.json({ id: 1, tags: ['테스트', '샘플', '화재출동'] });

    /** 태그 입력 칸을 열고 text 를 친다 */
    async function typeTag(respond: Parameters<typeof captureRequests>[2], text: string) {
      const post = captureRequests('post', '/datasets/1/tags', respond);
      const { user } = renderDetail({ handlers: [post.handler] });
      await waitForHeading();
      const input = (await openTagInput(user)) as HTMLInputElement;
      fireEvent.change(input, { target: { value: text } });
      return { input, post };
    }

    it('조합 중 Enter 한 번이 태그를 한 번만 추가한다 (WD-1755)', async () => {
      const { input, post } = await typeTag(added, '화재출');

      pressEnterWhileComposing(input, '화재출동');

      await waitFor(() => expect(input).not.toBeInTheDocument());
      await expectNoRequest(() => post.calls.slice(1));
      expect(post.calls[0].body).toEqual({ tagName: '화재출동' });
    });

    it('추가 요청이 도는 동안 다시 누른 Enter 는 요청을 더 보내지 않는다 (WD-1755)', async () => {
      const gate = createGate();
      const { input, post } = await typeTag(async () => {
        await gate.promise;
        return added();
      }, '화재출동');

      fireEvent.keyDown(input, PLAIN_ENTER);
      await waitFor(() => expect(screen.getByRole('button', { name: '추가' })).toHaveAttribute('aria-disabled', 'true'));
      fireEvent.keyUp(input, PLAIN_ENTER);
      fireEvent.keyDown(input, PLAIN_ENTER);

      await expectNoRequest(() => post.calls.slice(1));
      gate.release();
      await waitFor(() => expect(input).not.toBeInTheDocument());
    });

    it('같은 순간에 잇달아 두 번 누른 Enter 도 요청을 한 번만 보낸다 (WD-1755)', async () => {
      const { input, post } = await typeTag(added, '화재출동');

      // 바깥 act 로 묶어 두 누름 사이에 렌더(isPending 갱신)가 끼지 않게 한다
      act(() => {
        fireEvent.keyDown(input, PLAIN_ENTER);
        fireEvent.keyUp(input, PLAIN_ENTER);
        fireEvent.keyDown(input, PLAIN_ENTER);
      });

      await waitFor(() => expect(input).not.toBeInTheDocument());
      await expectNoRequest(() => post.calls.slice(1));
    });

    it('추가가 실패하면 다시 누른 Enter 가 요청을 보낸다 (WD-1755)', async () => {
      const { input, post } = await typeTag(() => HttpResponse.json({ message: '서버 오류' }, { status: 500 }), '화재출');

      pressEnterWhileComposing(input, '화재출동');
      expect(await screen.findByText('서버 오류')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: '추가' })).not.toHaveAttribute('aria-disabled'));
      fireEvent.keyUp(input, PLAIN_ENTER);
      fireEvent.keyDown(input, PLAIN_ENTER);

      await waitFor(() => expect(post.calls).toHaveLength(2));
      // 다시 보낸 값에 조합으로 확정한 마지막 글자가 남아 있어야 한다
      expect(post.calls[1].body).toEqual({ tagName: '화재출동' });
    });

    it('조합 중에 팝오버가 닫혔어도 다시 열어 누른 Enter 는 태그를 추가한다 (WD-1755)', async () => {
      const gate = createGate();
      const post = captureRequests('post', '/datasets/1/tags', async () => {
        await gate.promise;
        return added();
      });
      const { user } = renderDetail({ handlers: [post.handler] });
      await waitForHeading();
      const input = await openTagInput(user);
      fireEvent.change(input, { target: { value: '화재출동' } });
      fireEvent.keyDown(input, PLAIN_ENTER);
      await waitFor(() => expect(post.calls).toHaveLength(1));

      // 요청 중에 시작한 조합은 입력칸이 사라지면 compositionend 를 받지 못한다
      fireEvent.compositionStart(input);
      gate.release();
      await waitFor(() => expect(input).not.toBeInTheDocument());

      const reopened = await openTagInput(user);
      fireEvent.change(reopened, { target: { value: '구조' } });
      fireEvent.keyDown(reopened, PLAIN_ENTER);

      await waitFor(() => expect(post.calls).toHaveLength(2));
      expect(post.calls[1].body).toEqual({ tagName: '구조' });
    });

    it('추천 태그 추가가 도는 동안 누른 Enter 는 요청을 더 보내지 않고 친 글자를 남긴다 (WD-1755)', async () => {
      const gate = createGate();
      const post = captureRequests('post', '/datasets/1/tags', async () => {
        await gate.promise;
        return added();
      });
      const { user } = renderDetail({
        handlers: [post.handler, http.get(API + '/datasets/tags', () => HttpResponse.json(['화재']))],
      });
      await waitForHeading();
      const input = await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '화재' }));
      await waitFor(() => expect(post.calls).toHaveLength(1));

      fireEvent.change(input, { target: { value: '구조' } });
      // 「추가」가 잠긴 것으로 isPending 이 렌더에 반영됐음을 확인한다
      await waitFor(() => expect(screen.getByRole('button', { name: '추가' })).toHaveAttribute('aria-disabled', 'true'));
      fireEvent.keyDown(input, PLAIN_ENTER);

      await expectNoRequest(() => post.calls.slice(1));
      gate.release();
      expect(await screen.findByText('태그 "화재" 추가')).toBeInTheDocument();
      expect(input).toHaveValue('구조');

      await waitFor(() => expect(screen.getByRole('button', { name: '추가' })).not.toHaveAttribute('aria-disabled'));
      fireEvent.keyUp(input, PLAIN_ENTER);
      fireEvent.keyDown(input, PLAIN_ENTER);
      await waitFor(() => expect(post.calls).toHaveLength(2));
      expect(post.calls[1].body).toEqual({ tagName: '구조' });
    });

    it('추천 태그 추가가 도는 동안 추천 버튼은 disabled 없이 잠긴 것으로 보이고, 끝나면 풀린다 (WD-1755)', async () => {
      const gate = createGate();
      // 실패로 끝내 팝오버를 남긴다 — 성공하면 닫혀 잠금이 풀린 것을 볼 수 없다
      const post = captureRequests('post', '/datasets/1/tags', async () => {
        await gate.promise;
        return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
      });
      const { user } = renderDetail({
        handlers: [post.handler, http.get(API + '/datasets/tags', () => HttpResponse.json(['화재', '구조']))],
      });
      await waitForHeading();
      await openTagInput(user);
      const pressed = await screen.findByRole('button', { name: '화재' });
      const other = screen.getByRole('button', { name: '구조' });
      expect(other).not.toHaveAttribute('aria-disabled');

      await user.click(pressed);
      await waitFor(() => expect(other).toHaveAttribute('aria-disabled', 'true'));
      expect(pressed).toHaveAttribute('aria-disabled', 'true');
      // disabled 면 브라우저가 누른 버튼의 초점을 떨어뜨린다(happy-dom 은 재지 못해 속성으로 본다)
      expect(pressed).not.toBeDisabled();
      await user.click(other);
      await expectNoRequest(() => post.calls.slice(1));

      gate.release();
      expect(await screen.findByText('서버 오류')).toBeInTheDocument();
      await waitFor(() => expect(other).not.toHaveAttribute('aria-disabled'));
    });

    it('추천 태그를 잇달아 두 번 눌러도 요청을 한 번만 보낸다 (WD-1755)', async () => {
      const post = captureRequests('post', '/datasets/1/tags', added);
      const { user } = renderDetail({
        handlers: [post.handler, http.get(API + '/datasets/tags', () => HttpResponse.json(['화재']))],
      });
      await waitForHeading();
      const input = await openTagInput(user);
      const suggestion = await screen.findByRole('button', { name: '화재' });

      // 두 클릭 사이에 렌더가 끼지 않게 묶는다
      act(() => {
        fireEvent.click(suggestion);
        fireEvent.click(suggestion);
      });

      await waitFor(() => expect(input).not.toBeInTheDocument());
      await expectNoRequest(() => post.calls.slice(1));
    });

    it('조합이 끝난 값이 이미 있는 태그면 요청하지 않고 알린다 (WD-1755)', async () => {
      const { input, post } = await typeTag(added, '테스');

      pressEnterWhileComposing(input, '테스트');

      expect(await screen.findByText('이미 추가된 태그입니다.')).toBeInTheDocument();
      await expectNoRequest(post.calls);
    });
  });

  it('자동완성 제안을 누르면 그 이름으로 POST 한다', async () => {
    const post = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ id: 1, tags: ['테스트', '샘플'] }));
    const { user } = renderDetail({
      detail: createDatasetDetail({ id: 1, tags: ['테스트'] }),
      handlers: [post.handler, http.get(API + '/datasets/tags', () => HttpResponse.json(['샘플', 'production']))],
    });
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '샘');
    await user.click(await screen.findByRole('button', { name: '샘플' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ tagName: '샘플' });
  });

  // 한글 조합 중 Esc 는 조합 취소용이라 팝오버를 닫지 않아야 한다.
  it.each(COMPOSING_ESCAPES)('태그 입력의 조합 중 Esc($form)는 닫지 않고, 이어지는 보통 Esc 는 닫는다 (WD-1751)', async ({ event }) => {
    const { user } = renderDetail();
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '화재출');

    fireEvent.keyDown(input, event);
    expect(screen.getByPlaceholderText('태그 입력...')).toHaveValue('화재출');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByPlaceholderText('태그 입력...')).not.toBeInTheDocument());
  });

  it('태그 팝오버의 「추가」 버튼에 초점이 있을 때의 Esc 도 팝오버를 닫는다 (WD-1751)', async () => {
    const { user } = renderDetail();
    await waitForHeading();
    const input = await openTagInput(user);
    await user.type(input, '화재출동');
    const addButton = screen.getByRole('button', { name: '추가' });
    act(() => addButton.focus());
    expect(addButton).toHaveFocus();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByPlaceholderText('태그 입력...')).not.toBeInTheDocument());
  });

  it('기존 태그 X 버튼을 누르면 DELETE 를 보낸다', async () => {
    const del = captureRequests('delete', '/datasets/1/tags/:tag'.replace(':tag', encodeURIComponent('테스트')), () => new Response(null, { status: 204 }));
    const { user } = renderDetail({ handlers: [del.handler] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '테스트 태그 제거' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
  });

  it('이미 지워진 태그를 제거하면 서버 사유를 보이고 상세를 다시 읽는다 (WD-242)', async () => {
    const del = captureRequests('delete', '/datasets/1/tags/' + encodeURIComponent('테스트'), () =>
      HttpResponse.json({ status: 404, error: 'Not Found', message: '태그를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' }, { status: 404 }),
    );
    // 상세 조회 횟수를 센다 — 실패 뒤 다시 읽는지 본다
    const detailGets = captureRequests('get', '/datasets/1', () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const { user } = renderDetail({ handlers: [del.handler, detailGets.handler] });
    await waitForHeading();
    expect(detailGets.calls).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: '테스트 태그 제거' }));
    expect(await screen.findByText('태그를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText('태그 제거에 실패했습니다.')).not.toBeInTheDocument();
    await waitFor(() => expect(detailGets.calls.length).toBeGreaterThan(1));
  });

  it('제거 토스트의 「되돌리기」를 누르면 같은 태그를 다시 추가한다 (WD-395)', async () => {
    const del = captureRequests('delete', '/datasets/1/tags/' + encodeURIComponent('샘플'), () => new Response(null, { status: 204 }));
    const post = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ id: 1, tags: ['테스트', '샘플'] }));
    // 지운 뒤의 다시 읽기에는 그 태그가 없어야 한다 — 있으면 되돌릴 것이 없어 보내지 않는다 (WD-1778)
    const detail = http.get(API + '/datasets/1', () =>
      HttpResponse.json(createDatasetDetail({ id: 1, tags: del.calls.length ? ['테스트'] : ['테스트', '샘플'] })),
    );
    const { user } = renderDetail({ handlers: [del.handler, post.handler, detail] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '샘플 태그 제거' }));
    expect(await screen.findByText('태그 "샘플" 제거')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '되돌리기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ tagName: '샘플' });
    expect(await screen.findByText('태그 "샘플" 되돌림')).toBeInTheDocument();
  });

  describe('태그 추가 — 초점·중복·잠금 (WD-1778)', () => {
    /**
     * 태그 POST·DELETE 를 반영하는 서버를 올린다.
     * @param opts.refetch 첫 상세 조회 뒤의 GET 응답 — 안 주면 서버에 지금 있는 태그를 돌려준다
     * @param opts.post 태그 POST 응답을 늦추거나 실패시킬 때
     */
    async function openServer(
      opts: { refetch?: () => Promise<Response | undefined>; post?: (tagName: string) => Promise<unknown> } = {},
    ) {
      let tags = ['테스트', '샘플'];
      let gets = 0;
      const detail = () => HttpResponse.json(createDatasetDetail({ id: 1, tags }));
      const detailGet = http.get(API + '/datasets/1', async () => {
        gets += 1;
        return (gets > 1 ? await opts.refetch?.() : undefined) ?? detail();
      });
      const post = captureRequests('post', '/datasets/1/tags', async (call) => {
        const { tagName } = call.body as { tagName: string };
        const failure = await opts.post?.(tagName);
        if (failure instanceof Response) return failure;
        tags = [...tags, tagName];
        return new Response(null, { status: 201 });
      });
      const del = captureRequests('delete', '/datasets/1/tags/:tag', (call) => {
        const removed = decodeURIComponent(call.url.pathname.split('/').pop() ?? '');
        tags = tags.filter((t) => t !== removed);
        return new Response(null, { status: 204 });
      });
      const allTags = captureRequests('get', '/datasets/tags', () => HttpResponse.json(['테스트', '샘플', '화재', '구조']));
      const { user } = renderDetail({ handlers: [detailGet, post.handler, del.handler, allTags.handler] });
      await waitForHeading();
      return { user, post, allTags };
    }
    type User = Awaited<ReturnType<typeof openServer>>['user'];

    const suggestion = (name: string) => screen.queryByRole('button', { name });
    /** 팝오버가 닫혀 있으면 연다 */
    const ensureTagInput = async (user: User) => screen.queryByPlaceholderText('태그 입력...') ?? openTagInput(user);

    /** 추천 「화재」를 눌러 성공 토스트를 본 뒤 팝오버를 다시 연다 */
    async function addSuggested(user: User) {
      await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '화재' }));
      expect(await screen.findByText('태그 "화재" 추가')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByPlaceholderText('태그 입력...')).not.toBeInTheDocument());
      await openTagInput(user);
      await screen.findByRole('button', { name: '구조' });
    }

    /** 「샘플」을 지우고 토스트의 「되돌리기」가 뜰 때까지 기다린다 */
    async function removeSample(user: User) {
      await user.click(screen.getByRole('button', { name: '샘플 태그 제거' }));
      expect(await screen.findByText('태그 "샘플" 제거')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('button', { name: '샘플 태그 제거' })).not.toBeInTheDocument());
    }

    it('추가에 성공한 태그는 다시 읽기 전에도 칩으로 보이고 추천에 나오지 않는다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ refetch: () => gate.promise.then(() => undefined) });

      await addSuggested(user);

      expect(screen.getByRole('button', { name: '화재 태그 제거', hidden: true })).toBeInTheDocument();
      expect(suggestion('화재')).not.toBeInTheDocument();
      expect(post.calls).toHaveLength(1);
      gate.release();
    });

    it('다시 읽기가 실패해도 추가한 태그는 추천에 나오지 않는다', async () => {
      const { user, post } = await openServer({
        refetch: async () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }),
      });
      // 다시 읽기 실패는 목록으로 보낸다(WD-1174) — 편집 중이면 확인 창에서 「취소」해 남을 수 있다
      await user.click(screen.getByRole('button', { name: '수정' }));
      await fill(user, screen.getByLabelText('설명'), '고친 설명');

      await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '화재' }));
      const dialog = await findGuardDialog();
      await user.click(within(dialog).getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      await ensureTagInput(user);
      await screen.findByRole('button', { name: '구조' });

      expect(screen.getByRole('button', { name: '화재 태그 제거', hidden: true })).toBeInTheDocument();
      expect(suggestion('화재')).not.toBeInTheDocument();
      expect(post.calls).toHaveLength(1);
    });

    it('추가한 태그를 지우고 다시 읽으면 추천에 돌아온다', async () => {
      const gate = createGate();
      // 지우기 전까지의 다시 읽기는 모두 붙잡는다 — 추가한 태그를 다시 읽기 전에 지운다
      let hold = true;
      const { user } = await openServer({ refetch: () => (hold ? gate.promise : Promise.resolve()).then(() => undefined) });
      await addSuggested(user);
      expect(suggestion('화재')).not.toBeInTheDocument();
      await user.keyboard('{Escape}');

      hold = false;
      await user.click(screen.getByRole('button', { name: '화재 태그 제거' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '화재 태그 제거' })).not.toBeInTheDocument());
      await openTagInput(user);

      expect(await screen.findByRole('button', { name: '화재' })).toBeInTheDocument();
      gate.release();
    });

    it('지우는 데 성공한 태그는 다시 읽기 전에도 칩에서 빠지고 다시 추가할 수 있다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ refetch: () => gate.promise.then(() => undefined) });
      await removeSample(user);

      await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '샘플' }));

      expect(await screen.findByText('태그 "샘플" 추가')).toBeInTheDocument();
      expect(post.calls).toHaveLength(1);
      gate.release();
    });

    it('태그를 추가하거나 지우면 추천 목록을 다시 읽는다', async () => {
      const { user, allTags } = await openServer();
      await waitFor(() => expect(allTags.calls).toHaveLength(1));
      await addSuggested(user);
      await waitFor(() => expect(allTags.calls).toHaveLength(2));
      await user.keyboard('{Escape}');
      await removeSample(user);
      await waitFor(() => expect(allTags.calls).toHaveLength(3));
    });

    it('지운 태그를 다시 추가하는 중이거나 추가한 뒤에 누른 「되돌리기」는 요청을 보내지 않는다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ post: () => gate.promise });
      // 추가하는 중에 누른다
      await removeSample(user);
      await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '샘플' }));
      await waitFor(() => expect(post.calls).toHaveLength(1));
      await user.click(screen.getByRole('button', { name: '되돌리기' }));
      await expectNoRequest(() => post.calls.slice(1));
      gate.release();
      expect(await screen.findByText('태그 "샘플" 추가')).toBeInTheDocument();

      // 추가한 뒤에 누른다
      await user.click(await screen.findByRole('button', { name: '테스트 태그 제거' }));
      const undo = await screen.findByRole('button', { name: '되돌리기' });
      await ensureTagInput(user);
      await user.click(await screen.findByRole('button', { name: '테스트' }));
      expect(await screen.findByText('태그 "테스트" 추가')).toBeInTheDocument();
      await user.click(undo);
      await expectNoRequest(() => post.calls.slice(2));
    });

    it('되돌리기가 먼저 끝나도 앞선 추가가 끝날 때까지 추천은 잠긴 것으로 보이고, 끝나면 눌러 요청이 나간다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ post: async (tagName) => tagName === '화재' && gate.promise });
      await removeSample(user);
      await openTagInput(user);
      await user.click(await screen.findByRole('button', { name: '화재' }));
      await waitFor(() => expect(post.calls).toHaveLength(1));

      await user.click(screen.getByRole('button', { name: '되돌리기' }));
      expect(await screen.findByText('태그 "샘플" 되돌림')).toBeInTheDocument();
      await ensureTagInput(user);
      expect(await screen.findByRole('button', { name: '구조' })).toHaveAttribute('aria-disabled', 'true');

      gate.release();
      expect(await screen.findByText('태그 "화재" 추가')).toBeInTheDocument();
      await ensureTagInput(user);
      const other = await screen.findByRole('button', { name: '구조' });
      expect(other).not.toHaveAttribute('aria-disabled');
      await user.click(other);
      await waitFor(() => expect(post.calls).toHaveLength(3));
      expect(post.calls[2].body).toEqual({ tagName: '구조' });
    });

    it('되돌리기만 도는 동안 추천은 잠기지 않고 누르면 요청이 나간다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ post: async (tagName) => tagName === '샘플' && gate.promise });
      await removeSample(user);
      await user.click(screen.getByRole('button', { name: '되돌리기' }));
      await waitFor(() => expect(post.calls).toHaveLength(1));
      await ensureTagInput(user);

      const other = await screen.findByRole('button', { name: '화재' });
      expect(other).not.toHaveAttribute('aria-disabled');
      // 되돌리는 중인 태그를 누르면 중복 오류가 나므로 추천에 두지 않는다
      expect(suggestion('샘플')).not.toBeInTheDocument();
      await user.click(other);
      await waitFor(() => expect(post.calls).toHaveLength(2));
      expect(post.calls[1].body).toEqual({ tagName: '화재' });
      gate.release();
      expect(await screen.findByText('태그 "샘플" 되돌림')).toBeInTheDocument();
    });

    /** 「테스트」「샘플」을 지우고 토스트마다의 「되돌리기」를 지운 순서대로 누른다 */
    async function removeAndRestoreBoth(user: User) {
      const names = ['테스트', '샘플'];
      for (const name of names) {
        await user.click(screen.getByRole('button', { name: `${name} 태그 제거` }));
        expect(await screen.findByText(`태그 "${name}" 제거`)).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('button', { name: `${name} 태그 제거` })).not.toBeInTheDocument());
      }
      for (const name of names) {
        const item = screen.getByText(`태그 "${name}" 제거`).closest('li') as HTMLElement;
        await user.click(within(item).getByRole('button', { name: '되돌리기' }));
      }
    }

    it('태그 둘을 잇달아 되돌리는 동안 둘 다 추천에 없고, 나중 것이 먼저 끝나도 앞 태그는 추천에 없다', async () => {
      const gates = { 테스트: createGate(), 샘플: createGate() };
      const { user, post } = await openServer({ post: (tagName) => gates[tagName as keyof typeof gates].promise });
      await removeAndRestoreBoth(user);
      await waitFor(() => expect(post.calls).toHaveLength(2));
      await ensureTagInput(user);
      await screen.findByRole('button', { name: '화재' });
      expect(suggestion('테스트')).not.toBeInTheDocument();
      expect(suggestion('샘플')).not.toBeInTheDocument();

      gates.샘플.release();
      expect(await screen.findByText('태그 "샘플" 되돌림')).toBeInTheDocument();
      await ensureTagInput(user);
      await screen.findByRole('button', { name: '화재' });
      expect(suggestion('테스트')).not.toBeInTheDocument();

      gates.테스트.release();
      expect(await screen.findByText('태그 "테스트" 되돌림')).toBeInTheDocument();
    });

    it('실패한 되돌리기는 끝나면 추천에 돌아온다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({
        post: async () => {
          await gate.promise;
          return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
        },
      });
      await removeSample(user);
      await user.click(screen.getByRole('button', { name: '되돌리기' }));
      await waitFor(() => expect(post.calls).toHaveLength(1));
      await ensureTagInput(user);
      await screen.findByRole('button', { name: '화재' });
      expect(suggestion('샘플')).not.toBeInTheDocument();

      gate.release();
      expect(await screen.findByText('서버 오류')).toBeInTheDocument();
      await ensureTagInput(user);
      expect(await screen.findByRole('button', { name: '샘플' })).toBeInTheDocument();
    });

    it('추가하는 동안 「추가」는 disabled 없이 잠긴 것으로 보이고, 빈 값·잘못된 값은 disabled 로 잠근다', async () => {
      const gate = createGate();
      const { user, post } = await openServer({ post: () => gate.promise });
      const input = await openTagInput(user);
      const add = screen.getByRole('button', { name: '추가' });
      expect(add).toBeDisabled();
      fireEvent.change(input, { target: { value: '띄어 쓰기' } });
      expect(add).toBeDisabled();

      fireEvent.change(input, { target: { value: '화재' } });
      await user.click(add);

      await waitFor(() => expect(add).toHaveAttribute('aria-disabled', 'true'));
      // disabled 면 브라우저가 누른 버튼의 초점을 떨어뜨린다
      expect(add).not.toBeDisabled();
      await user.click(add);
      await expectNoRequest(() => post.calls.slice(1));
      gate.release();
      expect(await screen.findByText('태그 "화재" 추가')).toBeInTheDocument();
    });
  });
});

describe('데이터셋 상세 — 복제 다이얼로그', () => {
  it('복제 버튼으로 다이얼로그가 열리고 기본 이름·테이블명이 POST payload 로 전송된다', async () => {
    const copy = createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy', tableName: 'test_dataset_copy' });
    const post = captureRequests('post', '/datasets/1/clone', () => HttpResponse.json(copy));
    const { user } = renderDetail({ handlers: [post.handler, ...datasetDetailHandlers(2, { detail: copy })] });
    await waitForHeading();

    await user.click(screen.getByRole('button', { name: '복제' }));
    const dialog = await screen.findByRole('dialog');
    expect(screen.getByRole('heading', { name: '데이터셋 복제' })).toBeInTheDocument();
    // 기본값 — 이름에 "_copy" 접미사
    expect(screen.getByRole('textbox', { name: '데이터셋 이름' })).toHaveValue('테스트 데이터셋_copy');

    await user.click(within(dialog).getByRole('button', { name: '복제' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '테스트 데이터셋_copy', tableName: 'test_dataset_copy' });
  });

  it('테이블명에 대문자를 넣으면 유효성 오류가 보인다', async () => {
    const { user } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '복제' }));
    const dialog = await screen.findByRole('dialog');
    await fill(user, screen.getByRole('textbox', { name: '테이블 이름' }), 'InvalidTable');
    await user.click(within(dialog).getByRole('button', { name: '복제' }));
    expect(await screen.findByText(/영소문자로 시작/)).toBeInTheDocument();
  });

  it('57자 테이블명은 메시지가 보이고 요청하지 않으며 56자는 요청한다 (WD-95)', async () => {
    const copy = createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy' });
    const post = captureRequests('post', '/datasets/1/clone', () => HttpResponse.json(copy));
    const { user } = renderDetail({ handlers: [post.handler, ...datasetDetailHandlers(2, { detail: copy })] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '복제' }));
    const dialog = await screen.findByRole('dialog');
    const tableName = screen.getByRole('textbox', { name: '테이블 이름' });

    await fill(user, tableName, 't_' + 'x'.repeat(55));
    await user.click(within(dialog).getByRole('button', { name: '복제' }));
    expect(await screen.findByText('테이블명은 56자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(post.calls, 300);

    // 경계값 56자는 통과해 그대로 전송된다
    const ok = 't_' + 'x'.repeat(54);
    await fill(user, tableName, ok);
    await user.click(within(dialog).getByRole('button', { name: '복제' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ tableName: ok });
  });
});

describe('데이터셋 상세 — 기본 정보 편집 미저장 변경 이탈 가드 (#635)', () => {
  /** 「수정」으로 편집 모드에 들어가 설명을 고친다 */
  async function startEditing(user: ReturnType<typeof renderDetail>['user'], text: string) {
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), text);
  }

  it('설명을 고치고 저장하지 않은 채 「목록으로 돌아가기」를 누르면 이탈 확인이 뜨고, 「이탈」하면 목록으로 간다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await startEditing(user, '저장 안 한 변경된 설명');

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
    // 경고 없이 즉시 이동하지 않고 상세 페이지에 머문다
    expect(location()).toBe('/data/datasets/1');

    await user.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('편집 중이 아니면 「목록으로 돌아가기」는 확인 없이 즉시 이동한다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 목록 주소에는 그릴 화면이 없다(route 는 상세뿐) — 상세 제목이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '테스트 데이터셋' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('편집 중 다른 탭으로 전환하면 확인을 요구하고, 취소하면 편집 모드가 유지된다', async () => {
    // happy-dom 에는 window.confirm 이 없어 spyOn 대신 전역을 바꿔 끼운다
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    try {
      const { user } = renderDetail();
      await waitForHeading();
      await startEditing(user, '탭 전환 테스트용 변경');

      await user.click(screen.getByRole('tab', { name: '필드' }));
      // Radix 탭은 한 번 눌러도 mousedown·focus 로 두 번 바꾸려 한다 — 취소한 사용자에게 다시 묻지 않는다 (WD-1815)
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0]).toContain('저장하지 않은 기본 정보 변경사항이 있습니다');
      // 취소했으므로 여전히 「정보」 탭 + 편집 모드(입력값 보존)에 머문다
      expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
      expect(screen.getByLabelText('설명')).toHaveValue('탭 전환 테스트용 변경');

      // 다시 누르면 새로 묻는다
      await user.click(screen.getByRole('tab', { name: '필드' }));
      expect(confirm).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('탭 전환을 「취소」하면 초점이 지금 탭으로 돌아와, 창에 다녀와도 다시 묻지 않는다 (WD-1815)', async () => {
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    try {
      const { user } = renderDetail();
      await waitForHeading();
      await startEditing(user, '초점 복귀 확인');

      await user.click(screen.getByRole('tab', { name: '필드' }));
      await waitFor(() => expect(screen.getByRole('tab', { name: '정보' })).toHaveFocus());

      // 다른 창에 다녀오면 브라우저가 초점 있던 요소에 blur·focus 를 다시 보낸다
      const focused = document.activeElement as HTMLElement;
      fireEvent.blur(focused);
      fireEvent.focus(focused);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText('설명')).toHaveValue('초점 복귀 확인');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('탭 전환 확인에서 이동을 고르면 한 번만 묻고 그 탭으로 간다 (WD-1815)', async () => {
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    try {
      const { user } = renderDetail();
      await waitForHeading();
      await startEditing(user, '버릴 변경');

      await user.click(screen.getByRole('tab', { name: '필드' }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active');

      // 가드가 풀렸으므로 돌아왔다 다시 나갈 때는 묻지 않는다
      await user.click(screen.getByRole('tab', { name: '정보' }));
      await user.click(screen.getByRole('tab', { name: '필드' }));
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('토스트에 초점이 있을 때 다른 탭을 눌러 「취소」하면 한 번만 묻고 지금 탭에 남는다 (WD-1902)', async () => {
    const confirm = vi.fn().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
    try {
      const { user } = renderDetail();
      await waitForHeading();
      await startEditing(user, '토스트 뒤 취소');

      act(() => screen.getByRole('button', { name: '목록으로 돌아가기' }).focus());
      act(() => pressTab(screen.getByRole('tab', { name: '필드' })));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: '정보' })).toHaveFocus();
      expect(screen.getByLabelText('설명')).toHaveValue('토스트 뒤 취소');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  /** 지금 카테고리와 옮길 카테고리를 고를 수 있게 올리고 「수정」을 누른다 */
  async function openCategoryEditing() {
    const categories = [createCategory(), createCategory({ id: 7, name: '옮길 카테고리' })];
    const view = renderDetail({ handlers: [http.get(API + '/dataset-categories', () => HttpResponse.json(categories))] });
    await waitForHeading();
    await view.user.click(screen.getByRole('button', { name: '수정' }));
    return { ...view, original: categories[0].name };
  }

  it('카테고리만 바꾸고 떠나려 하면 확인을 묻는다', async () => {
    const { user, location } = await openCategoryEditing();
    await chooseOption(user, screen.getByRole('combobox', { name: '카테고리' }), '옮길 카테고리');

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/1');
  });

  it('카테고리를 바꿨다 되돌리면 묻지 않고 이동한다', async () => {
    const { user, location, original } = await openCategoryEditing();
    await chooseOption(user, screen.getByRole('combobox', { name: '카테고리' }), '옮길 카테고리');
    await chooseOption(user, screen.getByRole('combobox', { name: '카테고리' }), original);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    await waitFor(() => expect(location()).toBe('/data/datasets'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: '테스트 데이터셋' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('저장 버튼으로 정상 저장하면 이탈 가드가 해제된다', async () => {
    const put = captureRequests('put', '/datasets/1', () => HttpResponse.json(createDatasetDetail({ id: 1, description: '저장된 설명' })));
    const { user, location } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    await startEditing(user, '저장된 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('데이터셋 정보가 업데이트되었습니다.')).toBeInTheDocument();
    expect(put.calls).toHaveLength(1);

    // 저장 완료 후에는 dirty 가 해제되어 확인 없이 즉시 이동한다
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    // 상세 제목이 사라질 때까지(= 이동 뒤 화면이 그려질 때까지) 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '테스트 데이터셋' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 직접 이동도 떠나기 가드를 거친다 (WD-1174)', () => {
  /** 상세 GET 을 실패로 바꿀 수 있는 서버 — status 를 바꾸면 그 응답을 낸다(0 이면 정상) */
  function openGuardDetail() {
    const control = { status: 0 };
    const tagPost = captureRequests('post', '/datasets/1/tags', () => HttpResponse.json({ id: 1, tags: ['신규태그'] }));
    const detailGet = http.get(API + '/datasets/1', () =>
      control.status
        ? HttpResponse.json({ status: control.status, message: control.status === 404 ? '데이터셋을 찾을 수 없습니다' : '서버 오류' }, { status: control.status })
        : HttpResponse.json(createDatasetDetail({ id: 1 })),
    );
    const view = renderDetail({ handlers: [tagPost.handler, detailGet] });
    return { ...view, control };
  }
  const guardDialog = () => screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' });
  const staleBanner = (re: RegExp) =>
    waitFor(() => {
      const found = screen.getAllByRole('status').find((el) => re.test(el.textContent ?? ''));
      expect(found).toBeDefined();
      return found as HTMLElement;
    });
  async function startEditing(user: ReturnType<typeof renderDetail>['user']) {
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), '고친 설명');
  }
  /** 태그를 추가해 상세 재조회를 일으킨다 */
  async function addTagToRefetch(user: ReturnType<typeof renderDetail>['user']) {
    const input = await openTagInput(user);
    await user.type(input, '신규태그{Enter}');
  }

  it('편집 중 「쿼리 작성」을 누르면 확인 창이 뜨고, 취소하면 상세에 남아 편집이 유지된다', async () => {
    const { user, location } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    await user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    const dialog = await guardDialog();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toMatch(/\/data\/datasets\/\d+$/);
    expect(screen.getByLabelText('설명')).toHaveValue('고친 설명');
  });

  it('편집 중 「차트 만들기」에서 이탈을 고르면 차트 새로 만들기로 간다', async () => {
    const { user, location } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    await user.click(screen.getByRole('button', { name: '차트 만들기' }));
    const dialog = await guardDialog();
    await user.click(within(dialog).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/charts\/new/));
  });

  it('편집 중 재조회가 실패하면 토스트는 뜨고 바로 떠나지 않고 확인 창을 띄운다', async () => {
    const { user, control, location } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    control.status = 500;
    await addTagToRefetch(user);

    expect(await screen.findByText(/데이터셋을 불러오지 못했습니다/)).toBeInTheDocument();
    const dialog = await guardDialog();
    expect(location()).toMatch(/\/data\/datasets\/\d+$/);

    // 취소하면 상세에 남고 편집 중이던 값도 유지된다
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toMatch(/\/data\/datasets\/\d+$/);
    expect(screen.getByLabelText('설명')).toHaveValue('고친 설명');
  });

  it('재조회 실패 확인 창에서 「취소」하면 낡은 데이터 안내가 남고, 편집을 끝내도 저절로 떠나지 않으며 안내의 「목록으로」로 간다', async () => {
    const { user, control, location } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    control.status = 500;
    await addTagToRefetch(user);
    const dialog = await guardDialog();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    const banner = await staleBanner(/최신 데이터셋 정보를 불러오지 못했습니다/);

    // 편집을 끝내도(깨끗해져도) 저절로 떠나지 않는다 — 늦은 이동까지 기다려 본다
    await user.click(screen.getByRole('button', { name: '취소' }));
    await sleep(300);
    expect(location()).toMatch(/\/data\/datasets\/\d+$/);

    await user.click(within(banner).getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('낡은 데이터 안내의 「다시 불러오기」가 실패하면 알리고, 성공하면 안내가 사라지며 편집 값은 남는다', async () => {
    const { user, control } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    control.status = 500;
    await addTagToRefetch(user);
    await user.click(within(await guardDialog()).getByRole('button', { name: '취소' }));
    const banner = await staleBanner(/최신 데이터셋 정보를 불러오지 못했습니다/);

    // 다시 불러오기가 또 실패하면 그 사실을 알린다(실패 알림은 구간당 한 번이라 따로 알려야 한다)
    await user.click(within(banner).getByRole('button', { name: '다시 불러오기' }));
    expect(await screen.findByText('데이터셋을 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(banner).toBeInTheDocument();

    control.status = 0;
    await waitFor(() => expect(within(banner).getByRole('button', { name: '다시 불러오기' })).not.toHaveAttribute('aria-disabled', 'true'));
    await user.click(within(banner).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(banner).not.toBeInTheDocument());
    expect(screen.getByLabelText('설명')).toHaveValue('고친 설명');
  });

  it('재조회가 404 면 삭제 안내를 띄우고 「다시 불러오기」는 두지 않는다', async () => {
    const { user, control } = openGuardDetail();
    await waitForHeading();
    await startEditing(user);
    control.status = 404;
    await addTagToRefetch(user);
    await user.click(within(await guardDialog()).getByRole('button', { name: '취소' }));

    const banner = await staleBanner(/이 데이터셋은 삭제되었거나 볼 수 없게 되었습니다/);
    expect(within(banner).queryByRole('button', { name: '다시 불러오기' })).not.toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: '목록으로' })).toBeInTheDocument();
  });

  it('깨끗한 상태에서 재조회가 실패하면 바로 목록으로 간다', async () => {
    const { user, control, location } = openGuardDetail();
    await waitForHeading();
    control.status = 500;
    await addTagToRefetch(user);
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });
});

describe('데이터셋 상세 — 차트/쿼리 단축 액션 (#98, WD-76)', () => {
  /** 이동한 주소의 쿼리 파라미터 */
  const params = (loc: string) => new URL('http://x' + loc).searchParams;

  it('「쿼리 작성」은 datasetId/sql 파라미터로 쿼리 에디터로 이동한다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/queries\/new\?datasetId=1&sql=/));
    expect(params(location()).get('datasetId')).toBe('1');
    expect(params(location()).get('sql')).toContain('test_dataset');
  });

  it('「차트 만들기」는 queryId=adhoc·datasetId·sql 파라미터로 차트 빌더로 이동한다', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '차트 만들기' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/charts\/new\?queryId=adhoc/));
    expect(params(location()).get('queryId')).toBe('adhoc');
    expect(params(location()).get('datasetId')).toBe('1');
    expect(params(location()).get('sql')).toContain('test_dataset');
  });

  it('Tibero: 「쿼리 작성」은 스키마 한정 이름 + ROWNUM 으로, 「차트 만들기」도 Tibero 문법으로 prefill 한다', async () => {
    const schema = { tables: [], dialect: 'TIBERO', schema: 'genia_t5' };
    const expected = 'SELECT *\nFROM genia_t5.test_dataset\nWHERE ROWNUM <= 100';
    const first = renderDetail({ handlers: [http.get(API + '/analytics/queries/schema', () => HttpResponse.json(schema))] });
    await waitForHeading();
    await first.user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    await waitFor(() => expect(first.location()).toMatch(/\/analytics\/queries\/new\?datasetId=1&sql=/));
    expect(params(first.location()).get('sql')).toBe(expected);
    expect(params(first.location()).get('sql')).not.toContain('LIMIT');
    first.unmount();

    window.history.replaceState(null, '', '/data/datasets/1');
    const second = renderDetail({ handlers: [http.get(API + '/analytics/queries/schema', () => HttpResponse.json(schema))] });
    await waitForHeading();
    await second.user.click(screen.getByRole('button', { name: '차트 만들기' }));
    await waitFor(() => expect(second.location()).toMatch(/\/analytics\/charts\/new\?queryId=adhoc/));
    expect(params(second.location()).get('sql')).toBe(expected);
  });

  it('MySQL: 「쿼리 작성」은 백틱 식별자 + LIMIT 100 한 줄로 prefill 한다', async () => {
    const schema = { tables: [], dialect: 'MYSQL' };
    const { user, location } = renderDetail({ handlers: [http.get(API + '/analytics/queries/schema', () => HttpResponse.json(schema))] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/queries\/new\?datasetId=1&sql=/));
    expect(params(location()).get('sql')).toBe('SELECT * FROM `test_dataset` LIMIT 100');
  });

  it('PG(dialect 없음): 테이블명을 큰따옴표로 감싼 SQL 로 prefill 한다 (WD-2130)', async () => {
    const { user, location } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/queries\/new\?datasetId=1&sql=/));
    expect(params(location()).get('sql')).toBe('SELECT * FROM "test_dataset" LIMIT 100');
  });

  it('MySQL: 스키마 조회가 500 이어도 저장소 종류를 보고 백틱 SQL 로 prefill 한다 (WD-2130)', async () => {
    const { user, location } = renderDetail({
      handlers: [
        http.get(API + '/analytics/queries/schema', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
        http.get(API + '/data-store/capabilities', () =>
          HttpResponse.json({ backend: 'MYSQL', geometry: false, rowSearch: true, maxVarcharLength: 4000, defaultVarcharLength: 255 }),
        ),
      ],
    });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '쿼리 작성' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/queries\/new\?datasetId=1&sql=/));
    expect(params(location()).get('sql')).toBe('SELECT * FROM `test_dataset` LIMIT 100');
  });

  it('스키마 조회가 500 이어도 「차트 만들기」는 같은 PG 인용 SQL 로 prefill 한다 (WD-2130)', async () => {
    const { user, location } = renderDetail({
      handlers: [http.get(API + '/analytics/queries/schema', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '차트 만들기' }));
    await waitFor(() => expect(location()).toMatch(/\/analytics\/charts\/new\?queryId=adhoc/));
    expect(params(location()).get('sql')).toBe('SELECT * FROM "test_dataset" LIMIT 100');
  });
});

describe('데이터셋 상세 — 존재하지 않는 ID (#96, WD-581)', () => {
  const notFound = () => HttpResponse.json({ message: '데이터셋을 찾을 수 없습니다.' }, { status: 404 });
  const heading = () => screen.queryByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' });
  /** 「최근 접근」 이력 저장 키 — 인증 컨텍스트의 사용자(1)·테넌트(1) 기준 */
  const RECENT_KEY = recentDatasetsStorageKey(1, 1) as string;
  const seedRecent = (items: { id: number; name: string; tableName: string }[]) =>
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.map((item) => ({ ...item, accessedAt: new Date().toISOString() }))));
  const readRecentIds = () => (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as { id: number }[]).map((d) => d.id);

  it('404 면 주소를 그대로 두고 화면 안 안내를 보이며, 토스트는 없고 「목록으로」로 목록에 간다', async () => {
    const { user, location } = renderDatasetDetail(999999, { handlers: [http.get(API + '/datasets/999999', notFound)] });
    expect(await screen.findByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeInTheDocument();
    // 주소가 그대로 남는다 — 목록으로 튕기지 않는다
    expect(location()).toBe('/data/datasets/999999');
    // 같은 내용의 토스트는 띄우지 않는다
    await expectNoToast();

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    expect(heading()).not.toBeInTheDocument();
  });

  it('404 면 그 데이터셋은 「최근 접근」 이력에서 빠진다 (WD-390)', async () => {
    seedRecent([
      { id: 999999, name: '지워진 데이터셋', tableName: 'gone_ds' },
      { id: 2, name: '데이터셋 2', tableName: 'dataset_2' },
    ]);
    renderDatasetDetail(999999, { handlers: [http.get(API + '/datasets/999999', notFound)] });
    expect(await screen.findByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeInTheDocument();
    await waitFor(() => expect(readRecentIds()).toEqual([2]));
  });

  it('404 데이터셋에서 다른 404 데이터셋으로 옮겨 가도 두 번째 것도 「최근 접근」에서 빠진다 (WD-581)', async () => {
    seedRecent([
      { id: 801, name: '지워진 1', tableName: 'gone_1' },
      { id: 802, name: '지워진 2', tableName: 'gone_2' },
      { id: 2, name: '데이터셋 2', tableName: 'dataset_2' },
    ]);
    renderDatasetDetail(801, {
      handlers: [http.get(API + '/datasets/801', notFound), http.get(API + '/datasets/802', notFound)],
    });
    expect(await screen.findByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeInTheDocument();
    await waitFor(() => expect(readRecentIds()).toEqual([802, 2]));

    // 새로고침 없이(같은 페이지 컴포넌트 그대로) 다른 없는 데이터셋 주소로 옮긴다
    act(() => {
      window.history.pushState({}, '', '/data/datasets/802');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(readRecentIds()).toEqual([2]));
  });

  it('404 가 아닌 실패(500)는 다시 시도 안내 토스트 후 목록으로 이동하고 이력은 지우지 않는다 (WD-646)', async () => {
    seedRecent([{ id: 5, name: '데이터셋 5', tableName: 'dataset_5' }]);
    const { location } = renderDatasetDetail(5, {
      handlers: [http.get(API + '/datasets/5', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    });
    // 일시적 실패에 「찾을 수 없습니다」는 거짓 안내다 — 다시 시도를 권하는 문구를 보인다
    expect(await screen.findByText('데이터셋을 불러오지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(screen.queryByText('데이터셋을 찾을 수 없습니다.')).not.toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    expect(heading()).not.toBeInTheDocument();
    // 일시적 실패는 「최근 접근」에서 빼지 않는다 (WD-390)
    expect(readRecentIds()).toEqual([5]);
  });
});

describe('데이터셋 상세 — 양의 정수가 아닌 ID 처리 (#543, WD-581, WD-568)', () => {
  it.each(['abc', '1.5', '0', '3x', '%20'])('/data/datasets/%s 는 요청 없이 화면 안 안내를 보인다', async (rawId) => {
    // 상세 조회(/datasets/<rawId> 및 숫자로 잘린 /datasets/3 등)가 나가지 않아야 한다 — 태그 목록(/datasets/tags)은 제외
    const detailRequests: string[] = [];
    const { user, location } = renderDatasetDetail(0, {
      path: '/data/datasets/' + rawId,
      handlers: [
        http.get(API + '/datasets/:id', ({ request, params }) => {
          if (params.id === 'tags') return undefined;
          detailRequests.push(new URL(request.url).pathname);
          return HttpResponse.json({}, { status: 400 });
        }),
      ],
    });

    expect(await screen.findByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/' + rawId);
    await expectNoToast();
    await expectNoRequest(detailRequests, 200);

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });
});

describe('데이터셋 상태 변경 팝오버 한글 조합 Esc (WD-1754)', () => {
  it.each(COMPOSING_ESCAPES)('상태 노트의 조합 중 Esc($form)는 팝오버와 친 글자를 남기고, 이어 누른 보통 Esc 는 닫는다 (WD-1754)', async ({ event }) => {
    const { user } = renderDetail();
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    const input = await screen.findByRole('textbox', { name: '상태 노트' });
    await user.click(input);

    expectKeptOnComposingEscape(input, event);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(input).not.toBeInTheDocument());
  });
});

describe('데이터셋 상태 노트 — 길이 상한 500자 (WD-381, WD-640)', () => {
  const LONG_NOTE = '사용 중단 사유 '.repeat(400); // 약 3,600자 — 상한 이전에 저장된 긴 노트
  const count = () => document.getElementById('status-note-count') as HTMLElement;

  it('입력 칸은 500자까지만 받고 글자 수를 보이며, 저장 요청에 500자가 실린다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json(createDatasetDetail({ id: 1, status: 'DEPRECATED' })));
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    const input = await screen.findByRole('textbox', { name: '상태 노트' });
    await fill(user, input, '가'.repeat(600));
    expect(input).toHaveValue('가'.repeat(500));
    expect(count()).toHaveTextContent('500/500');

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect((put.calls[0].body as { note: string }).note).toHaveLength(500);
  });

  it('상한 이전에 저장된 긴 노트를 열면 글자 수가 빨갛게 보이고 저장이 막힌다', async () => {
    const put = captureRequests('put', '/datasets/1/status');
    const { user } = renderDetail({
      detail: createDatasetDetail({ id: 1, status: 'DEPRECATED', statusNote: LONG_NOTE }),
      handlers: [put.handler],
    });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await screen.findByRole('textbox', { name: '상태 노트' });

    expect(count()).toHaveTextContent(LONG_NOTE.length.toLocaleString('ko-KR') + '/500');
    expect(count().className).toMatch(/text-destructive/);
    expect(screen.getByRole('textbox', { name: '상태 노트' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    await expectNoRequest(put.calls, 300);
  });

  it('서버가 노트 길이로 거절하면(400) 그 사유를 토스트로 보인다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message: 'Validation failed', errors: { note: '상태 노트는 500자 이하여야 합니다.' } }, { status: 400 }),
    );
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await fill(user, await screen.findByRole('textbox', { name: '상태 노트' }), '짧은 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('상태 노트는 500자 이하여야 합니다.')).toBeInTheDocument();
    expect(screen.queryByText('상태 변경에 실패했습니다.')).not.toBeInTheDocument();
  });

  it('서버 필드 오류가 여럿이면 토스트에 첫 문구와 나머지 개수를 보이고 필드 키는 붙이지 않는다 (WD-640)', async () => {
    const put = captureRequests('put', '/datasets/1/status', () =>
      HttpResponse.json(
        {
          status: 400, error: 'Bad Request', code: 'VALIDATION_FAILED', message: '입력값이 올바르지 않습니다.',
          errors: { status: '필수 입력값입니다.', note: '상태 노트는 500자 이하여야 합니다.' },
        },
        { status: 400 },
      ),
    );
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await fill(user, await screen.findByRole('textbox', { name: '상태 노트' }), '짧은 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));

    // 서버는 필수값 오류를 먼저 싣는다(WD-640) — 토스트는 그 첫 문구를 보인다
    expect(await screen.findByText('필수 입력값입니다. (외 1건)')).toBeInTheDocument();
    // 필드 키(note·status)는 영어 식별자라 토스트에 붙이지 않는다
    expect(screen.queryByText(/note:|status:/)).not.toBeInTheDocument();
  });
});

/** 「상태 변경」 창 시험 도우미 — WD-1906·WD-1914 블록이 함께 쓴다 */
/** 상태 노트 입력 칸 — 창이 닫혀 있으면 null */
const noteBox = () => screen.queryByRole('textbox', { name: '상태 노트' });

/** 「상태 변경」 창을 열고 노트·상태 칸을 돌려준다 */
async function openStatusPopover(user: ReturnType<typeof renderDetail>['user']) {
  await user.click(screen.getByRole('button', { name: '상태 변경' }));
  const note = await screen.findByRole('textbox', { name: '상태 노트' });
  return { note, status: screen.getByRole('combobox') };
}

/** 「취소」로 창을 닫고 사라질 때까지 기다린다 */
async function cancelPopover(user: ReturnType<typeof renderDetail>['user']) {
  await user.click(screen.getByRole('button', { name: '취소' }));
  await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
}

/** 저장 응답을 관문에 붙잡는다 */
function heldPut(status = 200) {
  const gate = createGate();
  const put = captureRequests('put', '/datasets/1/status', async () => {
    await gate.promise;
    return HttpResponse.json(status === 200 ? createDatasetDetail({ id: 1 }) : {}, { status });
  });
  return { ...put, release: gate.release };
}

/** 첫 조회는 상태·노트가 없고, 그 뒤 조회는 다른 사람이 바꾼 값을 준다 */
function changedDetailGet(changed: Parameters<typeof createDatasetDetail>[0] = { status: 'CERTIFIED', statusNote: '새 노트' }) {
  let gets = 0;
  return http.get(`${API}/datasets/1`, () => {
    gets += 1;
    return HttpResponse.json(createDatasetDetail({ id: 1, status: 'NONE', statusNote: null, ...(gets > 1 ? changed : {}) }));
  });
}

/** 상세를 다시 읽어 바뀐 값이 머리글에 반영될 때까지 기다린다 */
async function refetchDetail(queryClient: ReturnType<typeof renderDetail>['queryClient']) {
  await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
  expect(await screen.findByText(/Certified/, { selector: '[data-slot="badge"]' })).toBeInTheDocument();
}

/** 첫 조회만 바로 답하고 그 뒤(저장 뒤 재조회)는 관문에 붙잡는다 */
function heldRefetchGet(overrides: Parameters<typeof createDatasetDetail>[0]) {
  const refetch = createGate();
  let gets = 0;
  const handler = http.get(`${API}/datasets/1`, async () => {
    gets += 1;
    if (gets > 1) await refetch.promise;
    return HttpResponse.json(createDatasetDetail({ id: 1, ...overrides }));
  });
  return { handler, release: refetch.release };
}

describe('데이터셋 상태 변경 창 — 접근 가능한 이름 (WD-2112)', () => {
  it('창은 제목으로, 선택 상자는 「상태」로 읽히고 상태를 골라도 이름이 남는다', async () => {
    const { user } = renderDetail();
    await waitForHeading();
    await openStatusPopover(user);

    const dialog = screen.getByRole('dialog', { name: '데이터셋 상태 변경' });
    const status = within(dialog).getByRole('combobox', { name: '상태' });
    expect(status).toHaveTextContent('상태 없음');
    await chooseOption(user, status, /인증됨/);
    // 고른 뒤에도 이름은 「상태」 그대로이고 값은 따로 읽힌다
    expect(within(dialog).getByRole('combobox', { name: '상태' })).toHaveTextContent('인증됨 (Certified)');
  });
});

describe('데이터셋 상태 변경 창 — 최신 값과 늦은 저장 응답 (WD-1906)', () => {
  it('저장한 상태와 노트는 재조회가 끝나기 전에도 화면과 다시 연 창에 보인다', async () => {
    const detailGet = heldRefetchGet({ status: 'NONE', statusNote: null });
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const { user } = renderDetail({ handlers: [detailGet.handler, put.handler] });
    await waitForHeading();

    const { note, status } = await openStatusPopover(user);
    await chooseOption(user, status, /인증됨/);
    await fill(user, note, '공식 데이터셋');
    await user.click(screen.getByRole('button', { name: '저장' }));

    // 창이 닫힌 뒤에 본다 — 창 안의 고른 값이 아니라 머리글의 배지·노트를 확인한다
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
    expect(await screen.findByText(/Certified/)).toBeInTheDocument();
    expect(screen.getByText('공식 데이터셋')).toBeInTheDocument();

    const reopened = await openStatusPopover(user);
    expect(reopened.status).toHaveTextContent('인증됨');
    expect(reopened.note).toHaveValue('공식 데이터셋');
    detailGet.release();
  });

  it('노트를 비우고 저장하면 재조회가 끝나기 전에도 머리글의 노트가 사라진다', async () => {
    const detailGet = heldRefetchGet({ status: 'CERTIFIED', statusNote: '지울 노트' });
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const { user } = renderDetail({ handlers: [detailGet.handler, put.handler] });
    await waitForHeading();
    expect(screen.getByText('지울 노트')).toBeInTheDocument();

    const { note } = await openStatusPopover(user);
    await user.clear(note);
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
    expect(screen.queryByText('지울 노트')).not.toBeInTheDocument();
    detailGet.release();
  });

  it('화면을 연 뒤 바뀐 상태와 노트가 창을 열 때 보이고, 노트만 고쳐 저장해도 바뀐 상태로 저장된다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    await refetchDetail(queryClient);

    const { note, status } = await openStatusPopover(user);
    expect(status).toHaveTextContent('인증됨');
    expect(note).toHaveValue('새 노트');
    await fill(user, note, '고친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ status: 'CERTIFIED', note: '고친 노트', expected: { status: 'CERTIFIED', note: '새 노트' } });
  });

  it('저장 중에 창을 닫고 다시 열면 보낸 값이 보이고, 친 내용은 앞 저장의 응답이 와도 남는다', async () => {
    const put = heldPut();
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();

    const first = await openStatusPopover(user);
    await chooseOption(user, first.status, /사용 중단/);
    await fill(user, first.note, '첫 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await cancelPopover(user);

    const second = await openStatusPopover(user);
    expect(second.status).toHaveTextContent('사용 중단');
    expect(second.note).toHaveValue('첫 노트');
    await fill(user, second.note, '둘째 노트');
    put.release();
    expect(await screen.findByText('상태가 변경되었습니다.')).toBeInTheDocument();
    await act(() => sleep(100));
    expect(noteBox()).toHaveValue('둘째 노트');

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({ status: 'DEPRECATED', note: '둘째 노트', expected: { status: 'DEPRECATED', note: '첫 노트' } });
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
  });

  it('노트를 비워 저장하는 중에 창을 다시 열면 지운 노트가 되살아나지 않는다', async () => {
    const put = heldPut();
    const { user } = renderDetail({ detail: createDatasetDetail({ id: 1, statusNote: '지울 노트' }), handlers: [put.handler] });
    await waitForHeading();

    await user.clear((await openStatusPopover(user)).note);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await cancelPopover(user);

    expect((await openStatusPopover(user)).note).toHaveValue('');
    put.release();
    expect(await screen.findByText('상태가 변경되었습니다.')).toBeInTheDocument();
  });

  it('저장을 누른 뒤 더 친 내용은 저장이 끝나도 창과 함께 남는다', async () => {
    const put = heldPut();
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();

    const { note } = await openStatusPopover(user);
    await fill(user, note, '첫 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.type(note, ' 더');
    put.release();
    expect(await screen.findByText('상태가 변경되었습니다.')).toBeInTheDocument();
    await act(() => sleep(100));

    expect(noteBox()).toHaveValue('첫 노트 더');
  });

  it('저장 중에 닫은 창의 저장이 실패하면 다시 열 때 보낸 값이 보이고, 그 창을 취소하면 버린다', async () => {
    const put = heldPut(500);
    const { user } = renderDetail({ detail: createDatasetDetail({ id: 1, statusNote: '원래 노트' }), handlers: [put.handler] });
    await waitForHeading();

    const first = await openStatusPopover(user);
    await chooseOption(user, first.status, /사용 중단/);
    await fill(user, first.note, '긴 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await cancelPopover(user);
    put.release();
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();

    const second = await openStatusPopover(user);
    expect(second.status).toHaveTextContent('사용 중단');
    expect(second.note).toHaveValue('긴 노트');
    await cancelPopover(user);

    expect((await openStatusPopover(user)).note).toHaveValue('원래 노트');
  });

  /** 저장을 곧바로 500 으로 실패시킨다 */
  const failingPut = () => captureRequests('put', '/datasets/1/status', () => HttpResponse.json({}, { status: 500 }));

  /** 상태와 노트를 고쳐 저장하고 실패 알림을 기다린다 — 창은 열린 채다 */
  async function failSave(user: ReturnType<typeof renderDetail>['user']) {
    const { note, status } = await openStatusPopover(user);
    await chooseOption(user, status, /사용 중단/);
    await fill(user, note, '친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    return note;
  }

  const closeWithEscape = async (user: ReturnType<typeof renderDetail>['user']) => {
    await user.keyboard('{Escape}');
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
  };

  it.each<[string, (user: ReturnType<typeof renderDetail>['user']) => Promise<void>]>([
    ['Esc', (user) => user.keyboard('{Escape}')],
    ['바깥 클릭', (user) => user.click(document.body)],
    ['「상태 변경」 버튼', (user) => user.click(screen.getByRole('button', { name: '상태 변경' }))],
  ])('저장이 실패한 창을 %s 로 닫으면 더 고친 글까지 다시 열 때 보이고, 「취소」하면 버린다', async (_how, close) => {
    const put = failingPut();
    const { user } = renderDetail({ detail: createDatasetDetail({ id: 1, statusNote: '원래 노트' }), handlers: [put.handler] });
    await waitForHeading();
    await user.type(await failSave(user), ' 더');

    await close(user);
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());

    const reopened = await openStatusPopover(user);
    expect(reopened.note).toHaveValue('친 노트 더');
    expect(reopened.status).toHaveTextContent('사용 중단');
    await cancelPopover(user);
    expect((await openStatusPopover(user)).note).toHaveValue('원래 노트');
  });

  it('저장 중에 더 치고 Esc 로 닫은 뒤 저장이 실패하면 더 친 글까지 다시 열 때 보인다', async () => {
    const put = heldPut(500);
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    const { note } = await openStatusPopover(user);
    await fill(user, note, '첫 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.type(note, ' 더');
    await closeWithEscape(user);
    put.release();
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();

    expect((await openStatusPopover(user)).note).toHaveValue('첫 노트 더');
  });

  it('저장이 실패한 뒤 다른 사람이 상태를 바꿨으면 상태는 바뀐 값, 노트는 친 글로 열리고, 그 뒤 고른 상태는 다시 열어도 남는다', async () => {
    const put = failingPut();
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    await failSave(user);
    await closeWithEscape(user);
    await refetchDetail(queryClient);

    const reopened = await openStatusPopover(user);
    expect(reopened.status).toHaveTextContent('인증됨');
    expect(reopened.note).toHaveValue('친 노트');
    await user.type(reopened.note, ' 더');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    // 친 노트를 남겨 연 창은 본 적 없는 새 노트를 expected 로 보내지 않는다 — 덮기 전에 서버가 409 로 알린다(WD-1914)
    expect(put.calls[1].body).toEqual({ status: 'CERTIFIED', note: '친 노트 더', expected: { status: 'CERTIFIED', note: null } });

    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());
    await chooseOption(user, screen.getByRole('combobox'), /사용 중단/);
    await closeWithEscape(user);
    expect((await openStatusPopover(user)).status).toHaveTextContent('사용 중단');
  });

  it('저장 중에 더 치고 「취소」한 뒤 저장이 실패하면 보낸 입력만 다시 열 때 보인다', async () => {
    const put = heldPut(500);
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    const { note } = await openStatusPopover(user);
    await fill(user, note, '첫 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.type(note, ' 더');
    await cancelPopover(user);
    put.release();
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();

    expect((await openStatusPopover(user)).note).toHaveValue('첫 노트');
  });

  it('창을 연 동안 다른 사람이 상태를 바꾼 뒤 저장이 실패해도 다시 열면 바뀐 상태로 채운다', async () => {
    const put = failingPut();
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    const { note } = await openStatusPopover(user);
    await fill(user, note, '친 노트');
    await refetchDetail(queryClient);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await closeWithEscape(user);

    const reopened = await openStatusPopover(user);
    expect(reopened.status).toHaveTextContent('인증됨');
    expect(reopened.note).toHaveValue('친 노트');
  });

  it('저장이 실패한 창에서 바뀐 상태를 본 뒤 고른 상태는 다시 열어도 남고, 손대지 않은 노트는 새 값으로 채운다', async () => {
    const put = failingPut();
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    const { status } = await openStatusPopover(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await refetchDetail(queryClient);
    await chooseOption(user, status, /사용 중단/);
    await closeWithEscape(user);

    const reopened = await openStatusPopover(user);
    expect(reopened.status).toHaveTextContent('사용 중단');
    expect(reopened.note).toHaveValue('새 노트');
  });

  it('저장이 실패한 뒤 다른 사람이 노트만 바꿨으면 내가 고른 상태와 친 노트가 남는다', async () => {
    const put = failingPut();
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet({ statusNote: '남의 노트' }), put.handler] });
    await waitForHeading();
    await failSave(user);
    await closeWithEscape(user);
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    expect(await screen.findByText(/남의 노트/)).toBeInTheDocument();

    const reopened = await openStatusPopover(user);
    expect(reopened.status).toHaveTextContent('사용 중단');
    expect(reopened.note).toHaveValue('친 노트');
  });

  it('창을 연 채 데이터셋이 다시 읽혀도 치던 내용은 남는다', async () => {
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet()] });
    await waitForHeading();

    const { note } = await openStatusPopover(user);
    await fill(user, note, '치던 노트');
    await refetchDetail(queryClient);

    expect(noteBox()).toHaveValue('치던 노트');
  });

  it('저장이 실패하면 창과 친 내용이 남는다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json({}, { status: 500 }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();

    const { note } = await openStatusPopover(user);
    await fill(user, note, '친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    expect(noteBox()).toHaveValue('친 노트');
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
  });

  it('고치다 취소하고 다시 열면 데이터셋의 값이 보인다', async () => {
    const detail = createDatasetDetail({ id: 1, statusNote: '원래 노트' });
    const { user } = renderDetail({ detail });
    await waitForHeading();

    const { note } = await openStatusPopover(user);
    await fill(user, note, '버릴 노트');
    await cancelPopover(user);

    expect((await openStatusPopover(user)).note).toHaveValue('원래 노트');
  });
});

describe('데이터셋 상태 변경 창 — 다른 곳에서 바뀐 상태 (WD-1914)', () => {
  const CONFLICT_MESSAGE =
    '이 데이터셋의 상태나 노트가 다른 곳에서 변경되었습니다. 바뀐 내용을 확인한 뒤 다시 저장하세요.';

  /** 첫 저장은 409 편집 충돌, 그 뒤 저장은 성공 */
  function conflictOncePut() {
    let puts = 0;
    return captureRequests('put', '/datasets/1/status', () => {
      puts += 1;
      return puts === 1
        ? HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 })
        : HttpResponse.json(createDatasetDetail({ id: 1 }));
    });
  }

  /** 저장을 누르고 충돌 안내가 뜬 뒤 저장 버튼이 다시 눌릴 때까지 기다린다 */
  async function saveIntoConflict(user: ReturnType<typeof renderDetail>['user']) {
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText(CONFLICT_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());
  }

  it('저장은 창을 채운 때의 상태·노트를 expected 로 보낸다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    await openStatusPopover(user);
    await refetchDetail(queryClient);

    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ status: 'NONE', expected: { status: 'NONE', note: null } });
  });

  it('409 면 안내를 보이고 친 노트를 남기며 바뀐 상태를 따른다', async () => {
    const put = conflictOncePut();
    const { user } = renderDetail({ handlers: [changedDetailGet({ status: 'CERTIFIED' }), put.handler] });
    await waitForHeading();
    const { note, status } = await openStatusPopover(user);
    await fill(user, note, '친 노트');

    await saveIntoConflict(user);
    expect(noteBox()).toHaveValue('친 노트');
    await waitFor(() => expect(status).toHaveTextContent('인증됨'));

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({
      status: 'CERTIFIED',
      note: '친 노트',
      expected: { status: 'CERTIFIED', note: null },
    });
  });

  it('고른 상태는 409 뒤에도 남고, 손대지 않은 노트는 새 값을 따른다', async () => {
    const put = conflictOncePut();
    const { user } = renderDetail({ handlers: [changedDetailGet(), put.handler] });
    await waitForHeading();
    const { status } = await openStatusPopover(user);
    await chooseOption(user, status, /사용 중단/);

    await saveIntoConflict(user);
    expect(status).toHaveTextContent('사용 중단');
    await waitFor(() => expect(noteBox()).toHaveValue('새 노트'));

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({
      status: 'DEPRECATED',
      note: '새 노트',
      expected: { status: 'CERTIFIED', note: '새 노트' },
    });
  });

  it('409 를 기다리는 동안 닫은 창은 닫힌 채고, 다시 열면 친 노트와 바뀐 상태로 채워 최신 값을 보낸다', async () => {
    const gate = createGate();
    let puts = 0;
    const put = captureRequests('put', '/datasets/1/status', async () => {
      puts += 1;
      if (puts > 1) return HttpResponse.json(createDatasetDetail({ id: 1 }));
      await gate.promise;
      return HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 });
    });
    const { user } = renderDetail({ handlers: [changedDetailGet({ status: 'CERTIFIED' }), put.handler] });
    await waitForHeading();
    await fill(user, (await openStatusPopover(user)).note, '친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
    gate.release();
    expect(await screen.findByText(CONFLICT_MESSAGE)).toBeInTheDocument();
    expect(noteBox()).not.toBeInTheDocument();

    const reopened = await openStatusPopover(user);
    expect(reopened.note).toHaveValue('친 노트');
    expect(reopened.status).toHaveTextContent('인증됨');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({
      status: 'CERTIFIED',
      note: '친 노트',
      expected: { status: 'CERTIFIED', note: null },
    });
  });

  /**
   * 상세 화면은 재조회가 실패하면 목록으로 보내므로, 남는 경우(이탈 확인에서 「취소」)처럼 컨트롤이 살아 있는 상태를
   * 컨트롤만 올려 본다.
   */
  function StatusControlHarness() {
    const { data } = useDataset(1);
    return data ? <DatasetStatusControl dataset={data} /> : null;
  }

  it('409 뒤 재조회가 실패하면 앞서 읽힌 값으로 옮기지 않고 창을 채운 때의 값을 그대로 보낸다', async () => {
    let gets = 0;
    const detailGet = http.get(`${API}/datasets/1`, () => {
      gets += 1;
      return gets > 2
        ? HttpResponse.json({}, { status: 500 })
        : HttpResponse.json(createDatasetDetail({ id: 1, status: gets > 1 ? 'CERTIFIED' : 'NONE', statusNote: null }));
    });
    const put = conflictOncePut();
    const { user, queryClient } = renderScreen(
      <StatusControlHarness />,
      { handlers: [detailGet, put.handler] },
    );
    await screen.findByRole('button', { name: '상태 변경' });
    await fill(user, (await openStatusPopover(user)).note, '친 노트');
    // 창을 연 뒤 한 번 새로 읽혀 캐시는 새 값이지만 창의 기준은 옛 값이다
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));

    await saveIntoConflict(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({ status: 'NONE', note: '친 노트', expected: { status: 'NONE', note: null } });
  });

  it('실패한 창을 다시 열어 친 노트를 남기면, 그 사이 남이 쓴 노트는 본 값이 아니어서 저장이 충돌한다', async () => {
    let puts = 0;
    const put = captureRequests('put', '/datasets/1/status', () => {
      puts += 1;
      return puts === 1
        ? HttpResponse.json({}, { status: 500 })
        : HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 });
    });
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet({ statusNote: '남의 노트' }), put.handler] });
    await waitForHeading();
    await fill(user, (await openStatusPopover(user)).note, '친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    expect(await screen.findByText(/남의 노트/)).toBeInTheDocument();

    expect((await openStatusPopover(user)).note).toHaveValue('친 노트');
    await saveIntoConflict(user);
    expect(put.calls[1].body).toEqual({ status: 'NONE', note: '친 노트', expected: { status: 'NONE', note: null } });
  });

  it('응답만 잃고 저장된 내 노트는, 다시 열어 저장할 때 본 값으로 보낸다', async () => {
    let puts = 0;
    const put = captureRequests('put', '/datasets/1/status', () => {
      puts += 1;
      return puts === 1 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({});
    });
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet({ statusNote: '친 노트' }), put.handler] });
    await waitForHeading();
    await fill(user, (await openStatusPopover(user)).note, '친 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    expect(await screen.findByText(/친 노트/)).toBeInTheDocument();

    await openStatusPopover(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({ status: 'NONE', note: '친 노트', expected: { status: 'NONE', note: '친 노트' } });
  });

  it('창을 연 채 남이 바꾼 뒤 상태를 골라도, 창을 채운 때의 상태를 expected 로 보낸다', async () => {
    const put = captureRequests('put', '/datasets/1/status', () => HttpResponse.json({}));
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet({ status: 'CERTIFIED' }), put.handler] });
    await waitForHeading();
    await openStatusPopover(user);
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    await chooseOption(user, screen.getByRole('combobox'), /사용 중단/);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ status: 'DEPRECATED', expected: { status: 'NONE', note: null } });
  });

  it('409 안내는 상세만 다시 읽히면 뜬다 — 데이터·통계 재조회는 기다리지 않는다', async () => {
    const stats = createGate();
    let statGets = 0;
    const statsGet = http.get(`${API}/datasets/1/stats`, async () => {
      statGets += 1;
      if (statGets > 1) await stats.promise;
      return HttpResponse.json([]);
    });
    const detailGet = http.get(`${API}/datasets/1`, () => HttpResponse.json(createDatasetDetail({ id: 1 })));
    const put = conflictOncePut();
    function Harness() {
      useColumnStats(1);
      return <StatusControlHarness />;
    }
    const { user } = renderScreen(<Harness />, { handlers: [detailGet, statsGet, put.handler] });
    await screen.findByRole('button', { name: '상태 변경' });
    await waitFor(() => expect(statGets).toBe(1));
    await openStatusPopover(user);

    await saveIntoConflict(user);

    expect(statGets).toBe(2);
    stats.release();
  });

  it('저장 중 더 친 창에서 다시 저장해도 방금 저장한 값을 expected 로 보낸다', async () => {
    const put = heldPut();
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    const { note } = await openStatusPopover(user);
    await fill(user, note, '첫 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.type(note, ' 더');
    put.release();
    expect(await screen.findByText('상태가 변경되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '저장' })).toBeEnabled());

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({
      status: 'NONE',
      note: '첫 노트 더',
      expected: { status: 'NONE', note: '첫 노트' },
    });
  });

  /** 창을 연 채 남이 상태를 바꿔 다시 읽힌 뒤 상태를 골라 저장하고, 실패한 창을 닫았다 다시 열어 저장한다 */
  async function saveAfterFailedPick(option: RegExp) {
    let puts = 0;
    const put = captureRequests('put', '/datasets/1/status', () => {
      puts += 1;
      return puts === 1 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json({});
    });
    const { user, queryClient } = renderDetail({ handlers: [changedDetailGet({ status: 'CERTIFIED' }), put.handler] });
    await waitForHeading();
    await openStatusPopover(user);
    await refetchDetail(queryClient);
    await chooseOption(user, screen.getByRole('combobox'), option);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('상태 변경에 실패했습니다.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(noteBox()).not.toBeInTheDocument());

    await openStatusPopover(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    return put.calls[1].body;
  }

  it('실패한 창을 다시 열어 고른 상태를 남기면, 상태 기준도 옛 값으로 보낸다', async () => {
    expect(await saveAfterFailedPick(/사용 중단/)).toEqual({
      status: 'DEPRECATED',
      expected: { status: 'NONE', note: null },
    });
  });

  it('고른 상태가 지금 저장된 값과 같으면 새 값을 기준으로 보낸다', async () => {
    expect(await saveAfterFailedPick(/인증됨/)).toEqual({
      status: 'CERTIFIED',
      expected: { status: 'CERTIFIED', note: null },
    });
  });

  it('409 뒤 재조회가 늦으면 안내는 바로 뜨고, 저장 버튼은 정한 시간 뒤 풀리며, 늦게 온 값은 그때 반영한다', async () => {
    const refetch = createGate();
    let gets = 0;
    const detailGet = http.get(`${API}/datasets/1`, async () => {
      gets += 1;
      if (gets > 1) await refetch.promise;
      return HttpResponse.json(
        createDatasetDetail({ id: 1, status: gets > 1 ? 'CERTIFIED' : 'NONE', statusNote: null }),
      );
    });
    const put = conflictOncePut();
    const { user } = renderDetail({ handlers: [detailGet, put.handler] });
    await waitForHeading();
    const { note, status } = await openStatusPopover(user);
    await fill(user, note, '친 노트');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await user.click(screen.getByRole('button', { name: '저장' }));
      expect(await screen.findByText(CONFLICT_MESSAGE)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
    refetch.release();
    await waitFor(() => expect(status).toHaveTextContent('인증됨'));

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toEqual({
      status: 'CERTIFIED',
      note: '친 노트',
      expected: { status: 'CERTIFIED', note: null },
    });
  });
});

/** 새로고침 없이 같은 상세 라우트 안에서 옮긴다 — 라우터가 주소 변화를 읽어 화면이 다시 마운트되지 않는다(뒤로 가기와 같은 상황) */
function spaNavigate(path: string) {
  act(() => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

describe('데이터셋 변경 이력 탭 — 다른 데이터셋으로 이동 (WD-535)', () => {
  it('다른 데이터셋으로 이동하면 응답이 오기 전에도 이전 데이터셋의 이력을 보이지 않는다', async () => {
    const imports = (datasetId: number, names: string[]) =>
      names.map((fileName, i) => ({
        id: i + 1, datasetId, fileName, fileSize: 1024, fileType: 'text/csv', status: 'COMPLETED', totalRows: 1, successRows: 1,
        errorRows: 0, errorDetails: null, errorMessage: null, importedBy: 'testuser',
        startedAt: '2024-01-01T01:00:00Z', completedAt: '2024-01-01T01:00:05Z', createdAt: '2024-01-01T01:00:00Z',
      }));
    // B(2)의 이력 응답은 검증이 끝날 때까지 붙잡아 둔다 — 그 사이 화면이 A 의 이력을 보이는지 본다
    const gate = createGate();
    const otherRequests = captureRequests('get', '/datasets/2/imports', async () => {
      await gate.promise;
      return HttpResponse.json(createPageResponse(imports(2, ['other-dataset.csv'])));
    });
    // B 상세를 먼저 열어(기본 탭) 캐시에 올린다 — 상세 페이지가 다시 마운트되지 않아야 이전 이력이 자리 표시로 남는 결함을 잡는다
    const { location } = renderDatasetDetail(2, {
      handlers: [
        otherRequests.handler,
        http.get(API + '/datasets/1/imports', () => HttpResponse.json(createPageResponse(imports(1, ['history-03.csv', 'history-02.csv', 'history-01.csv'])))),
        ...datasetDetailHandlers(1),
        ...datasetDetailHandlers(2),
      ],
    });
    expect(await screen.findByRole('tab', { name: '이력' })).toBeInTheDocument();

    // A 의 이력 탭
    spaNavigate('/data/datasets/1?tab=history');
    expect(await screen.findByText(/history-03\.csv/)).toBeInTheDocument();

    // B 의 이력 탭으로 이동 — B 응답은 아직 붙잡혀 있다
    spaNavigate('/data/datasets/2?tab=history');
    await waitFor(() => expect(otherRequests.calls.length).toBeGreaterThan(0));
    expect(location()).toBe('/data/datasets/2?tab=history');
    // 옛 화면(A 이력)에 이 글자가 있어 waitFor 가 실제로 기다린다 — 새 화면이 그려지고도 남아 있으면(붙잡힌 B 응답은 안 풀린다) 끝내 실패한다 (WD-1663)
    await waitFor(() => expect(screen.queryByText(/history-03\.csv/)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('testuser님이 데이터를 임포트했습니다')).not.toBeInTheDocument());

    // 응답이 오면 B 의 이력이 보인다
    gate.release();
    expect(await screen.findByText(/other-dataset\.csv/)).toBeInTheDocument();
    expect(screen.getAllByText('testuser님이 데이터를 임포트했습니다')).toHaveLength(1);
  });
});

describe('데이터셋 상세 — 실패한 업로드 묶음은 데이터셋을 넘지 않는다 (WD-1901)', () => {
  const fileDataset = (id: number) => createDatasetDetail({ id, storageType: 'FILE', columns: [], rowCount: null });
  const objects = (id: number) =>
    http.get(API + `/datasets/${id}/objects`, () =>
      HttpResponse.json({
        objects: [{ key: `d${id}/only-${id}.txt`, name: `only-${id}.txt`, size: 1, lastModified: '2026-07-20T00:00:00Z' }],
        nextToken: null,
        hasMore: false,
      }),
    );
  /** 오브젝트 탭으로 옮겨 그 데이터셋의 목록이 보일 때까지 기다린다 */
  const goToObjects = async (id: number) => {
    spaNavigate(`/data/datasets/${id}?tab=objects`);
    expect(await screen.findByText(`only-${id}.txt`)).toBeInTheDocument();
  };
  /**
   * A(1)의 오브젝트 탭에서 파일 하나를 올린다. B(2)를 먼저 열어 상세를 캐시에 올린다 —
   * 옮길 때 로딩 자리표시로 빠지지 않아 탭이 마운트된 채 남는 상황을 만든다.
   */
  const uploadOnA = async (uploadUrls: RequestHandler) => {
    const { user } = renderDatasetDetail(2, {
      path: '/data/datasets/2?tab=objects',
      handlers: [
        uploadUrls,
        objects(1),
        objects(2),
        ...datasetDetailHandlers(1, { detail: fileDataset(1) }),
        ...datasetDetailHandlers(2, { detail: fileDataset(2) }),
      ],
    });
    expect(await screen.findByText('only-2.txt')).toBeInTheDocument();
    await goToObjects(1);
    await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, new File(['x'], 'mine.txt', { type: 'text/plain' }));
  };

  it('A 에서 업로드가 통째로 실패한 뒤 B 의 오브젝트 탭으로 옮기면 A 의 실패 배너가 보이지 않는다', async () => {
    await uploadOnA(http.post(API + '/datasets/1/objects/upload-urls', () => HttpResponse.error()));
    expect(await screen.findByTestId('upload-failure')).toBeInTheDocument();

    await goToObjects(2);
    expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument();
  });

  it('A 에서 올리는 중에 B 로 옮긴 뒤 실패해도 토스트로 알린다', async () => {
    const gate = createGate();
    const upload = captureRequests('post', '/datasets/1/objects/upload-urls', async () => {
      await gate.promise;
      return HttpResponse.error();
    });
    await uploadOnA(upload.handler);
    await waitFor(() => expect(upload.calls).toHaveLength(1));

    await goToObjects(2);
    gate.release();
    expect(await screen.findByText('업로드에 실패했습니다.')).toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 권한별 쓰기 진입점 노출 (WD-139, WD-977)', () => {
  /** 기본 USER 역할의 데이터셋 관련 권한 — 조회 전용 */
  const READ_ONLY = ['dataset:read', 'data:read'];

  // 데이터 탭 표는 happy-dom 에서 높이 0 이라 행이 안 그려진다 — 권한별 노출만 보므로 크기만 돌려 둔다(helpers 참고)
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = stubVirtualizerSize();
  });
  afterEach(() => {
    restoreSize();
  });
  // 문자열 name 은 testing-library 기본이 정확 일치다(Playwright 의 exact: true 와 같다)
  const btn = (name: string | RegExp) => screen.queryByRole('button', { name });
  const expectAbsent = (...names: string[]) => names.forEach((n) => expect(btn(n)).not.toBeInTheDocument());
  const expectPresent = (...names: string[]) => names.forEach((n) => expect(btn(n)).toBeInTheDocument());

  /**
   * 권한을 주고 상세를 연다 — 「없음」 단언이 공허하지 않도록 권한 응답이 실제로 나가 반영될 때까지 기다린다.
   * 권한은 네트워크(GET /auth/me/permissions)로 오므로, 그 요청이 붙잡힌 것(양의 앵커)과 진행 중 조회가 없는 것(반영 끝)을 조건으로 본다.
   */
  async function openDetail(permissions: string[], tab?: string, extra: Parameters<typeof renderDetail>[0] = {}) {
    const perm = captureRequests('get', '/auth/me/permissions', () => HttpResponse.json(permissions));
    const view = renderDetail({ permissions, path: '/data/datasets/1' + (tab ? '?tab=' + tab : ''), ...extra, handlers: [perm.handler, ...(extra.handlers ?? [])] });
    await waitForHeading();
    await waitFor(() => expect(perm.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(view.queryClient);
    return view;
  }
  /** 데이터 탭 — 모킹한 행 값이 셀에 그려질 때까지 기다린다 */
  async function expectRowsRendered() {
    expect(await screen.findByRole('cell', { name: '항목 1' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '항목 2' })).toBeInTheDocument();
  }

  // 기본 fixture 의 필드(id·name) 행 버튼 이름 — 조회 전용의 「없음」과 쓰기 권한의 「있음」이 같은 목록을 써 공허한 단언을 막는다
  const ROW_ACTION_NAMES = ['id', 'name'].flatMap((col) => ['위로 이동', '아래로 이동', '편집', '삭제'].map((action) => `${col} ${action}`));

  it('조회 전용 — 헤더·정보 탭: 값은 보이고 복제·태그 추가/제거·수정은 없으며 즐겨찾기는 된다', async () => {
    const favorite = captureRequests('put', '/datasets/1/favorite', () => HttpResponse.json({ favorited: true }));
    const { user } = await openDetail(READ_ONLY, undefined, { handlers: [favorite.handler] });
    // 조회 값은 그대로 — 테이블명·태그·기본 정보
    expect(screen.getAllByText('test_dataset').length).toBeGreaterThan(0);
    expect(document.querySelector('[data-slot="badge"]')).toHaveTextContent('테스트');
    expect(screen.getByRole('heading', { name: '기본 정보' })).toBeInTheDocument();
    expect(screen.getByText('테스트용 데이터셋')).toBeInTheDocument();
    // 쓰기 진입점(서버 dataset:write)은 없다
    expectAbsent('복제', '태그 추가', '태그 제거', '수정');
    expect(screen.queryByRole('button', { name: /태그 제거$/ })).not.toBeInTheDocument();
    // 즐겨찾기는 dataset:read 로 허용 — 그대로 동작한다
    await user.click(screen.getByRole('button', { name: '즐겨찾기 추가' }));
    await waitFor(() => expect(favorite.calls).toHaveLength(1));
    expect(favorite.calls[0].url.pathname).toBe('/api/v1/datasets/1/favorite');
  });

  it('조회 전용 — 필드 탭: 필드는 보이고 기본 키 설정·필드 추가·행 작업이 없으며 설명 칸을 눌러도 편집되지 않는다', async () => {
    const { user } = await openDetail(READ_ONLY, 'columns');
    expect(await screen.findByRole('heading', { name: /필드 목록 \(2개\)/ })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '이름' })).toBeInTheDocument();
    // 설명 값은 글로 보인다(두 필드 모두 설명이 '기본 키'라 첫 행을 쓴다)
    const description = screen.getAllByRole('cell', { name: '기본 키' })[0];
    expectAbsent('기본 키 설정', '필드 추가');
    expect(screen.queryByRole('columnheader', { name: '작업' })).not.toBeInTheDocument();
    expectAbsent(...ROW_ACTION_NAMES);
    // 설명 인라인 편집(PUT 컬럼=dataset:write)도 열리지 않는다 — 연필만 숨기고 클릭 편집이 남는 회귀를 막는다
    await user.click(description);
    expect(within(screen.getByRole('table')).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('조회 전용 — 데이터 탭: 행은 보이고 SQL·행 추가·임포트·API 가져오기·행 수정·선택 삭제가 없으며 내보내기·선택은 된다', async () => {
    const { user } = await openDetail(READ_ONLY, 'data');
    await expectRowsRendered();
    expect(btn('내보내기')).toBeInTheDocument();
    expectAbsent('SQL', '행 추가', '임포트', 'API 가져오기');
    // 더블클릭 행 수정(PUT 행=data:import)은 열리지 않는다
    await user.dblClick(screen.getByRole('cell', { name: '항목 1' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // 조회 권한만이면 키보드용 행 수정 버튼과 「작업」 열 머리도 없다 (WD-977)
    expect(btn(/^행 \d+ 수정$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '작업' })).not.toBeInTheDocument();
    // 선택은 CSV 내보내기에 쓰이므로 남지만 삭제(data:delete)는 없다
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(await screen.findByText('1개 행 선택됨')).toBeInTheDocument();
    expect(btn('선택 행 CSV 내보내기')).toBeInTheDocument();
    expectAbsent('삭제');
  });

  it('조회 전용 — 검색 탭: 색인 상태·선택 필드는 보이고 체크는 잠기며 저장·다시 색인이 없다', async () => {
    await openDetail(READ_ONLY, 'search', {
      handlers: [
        http.get(API + '/datasets/1/search-index', () =>
          HttpResponse.json(createSearchIndexStatus({ enabled: true, fields: ['name'], status: 'IDLE', indexedRows: 2, totalRows: 2 })),
        ),
      ],
    });
    expect(await screen.findByTestId('search-index-status')).toHaveTextContent(/사용 가능/);
    // 고를 수 없는 사용자에게 "선택할 수 있습니다" 같은 행동 안내 대신 현재 설정을 설명한다
    expect(screen.getByText(/체크된 필드가 현재 검색 대상이며/)).toBeInTheDocument();
    expect(screen.queryByText(/필드만 선택할 수 있습니다/)).not.toBeInTheDocument();
    // 저장된 검색 필드(name=이름)는 체크된 채 보이되 잠긴다
    const nameField = screen.getByRole('checkbox', { name: '이름' });
    expect(nameField).toBeChecked();
    expect(nameField).toBeDisabled();
    expectAbsent('저장', '다시 색인');
  });

  it('상태 변경은 역할이 아니라 dataset:write 로 판정한다 — ADMIN 역할이어도 권한이 없으면 보이지 않는다', async () => {
    // 인증 컨텍스트가 ADMIN 이어도 권한 코드(내 권한 응답)가 조회 전용이면 쓰기 진입점은 없다
    await openDetail(READ_ONLY, undefined, { auth: { isAdmin: true, hasRole: vi.fn().mockReturnValue(true) } });
    expectAbsent('상태 변경');
  });

  it('쓰기 권한 — 모든 쓰기 진입점이 보이고 태그 추가는 입력한 이름으로 요청된다', async () => {
    const addTag = captureRequests('post', '/datasets/1/tags', () => new Response(null, { status: 201 }));
    const { user } = await openDetail(DATASET_WRITE_PERMISSIONS, undefined, { handlers: [addTag.handler] });
    expectPresent('복제', '수정');
    expect(screen.getAllByRole('button', { name: /태그 제거$/ }).length).toBeGreaterThan(0);
    const input = await openTagInput(user);
    await user.type(input, '신규태그{Enter}');
    await waitFor(() => expect(addTag.calls).toHaveLength(1));
    expect(addTag.calls[0].body).toEqual({ tagName: '신규태그' });
  });

  it('쓰기 권한 — 필드 탭: 기본 키 설정·필드 추가·행 작업이 보이고 설명 칸을 누르면 편집 입력이 열린다', async () => {
    const { user } = await openDetail(DATASET_WRITE_PERMISSIONS, 'columns');
    expect(await screen.findByRole('button', { name: '기본 키 설정' })).toBeInTheDocument();
    expectPresent('필드 추가');
    expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument();
    expectPresent(...ROW_ACTION_NAMES);
    await user.click(screen.getAllByText('기본 키', { exact: true })[0]);
    expect(within(screen.getByRole('table')).getByRole('textbox')).toHaveValue('기본 키');
  });

  it('쓰기 권한 — 데이터 탭: SQL·행 추가·임포트·API 가져오기가 보이고 더블클릭은 행 편집, 선택하면 삭제가 보인다', async () => {
    const { user } = await openDetail(DATASET_WRITE_PERMISSIONS, 'data');
    await expectRowsRendered();
    expectPresent('SQL', '행 추가', '임포트', 'API 가져오기');
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(await screen.findByRole('button', { name: '삭제' })).toBeInTheDocument();
    await user.dblClick(screen.getByRole('cell', { name: '항목 2' }));
    expect(await within(await screen.findByRole('dialog')).findByText('행 편집 (ID: 2)')).toBeInTheDocument();
  });

  it('부분 권한 — dataset:write 가 있으면 ADMIN 이 아니어도 상태 변경이 보이고 선택한 상태로 저장된다', async () => {
    const status = captureRequests('put', '/datasets/1/status');
    const { user } = await openDetail([...READ_ONLY, 'dataset:write'], undefined, { handlers: [status.handler] });
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await chooseOption(user, await screen.findByRole('combobox'), /사용 중단/);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(status.calls).toHaveLength(1));
    expect(status.calls[0].body).toMatchObject({ status: 'DEPRECATED' });
  });

  it('부분 권한 — dataset:write 만 있으면 정의 편집은 되고 행 적재·삭제·API 가져오기는 숨는다', async () => {
    const { user } = await openDetail([...READ_ONLY, 'dataset:write'], 'columns');
    expect(await screen.findByRole('button', { name: '필드 추가' })).toBeInTheDocument();
    expectPresent('복제');

    await user.click(screen.getByRole('tab', { name: '데이터' }));
    await expectRowsRendered();
    expectAbsent('SQL', '행 추가', '임포트', 'API 가져오기');
    // dataset:write 는 행 수정(data:import)이 아니므로 행 수정 버튼이 없다 (WD-977)
    expect(btn(/^행 \d+ 수정$/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expectAbsent('삭제');
  });

  it('부분 권한 — data:import 만 있으면 행 추가·임포트·SQL·행 수정은 되고 선택 삭제·API 가져오기·정의 편집은 숨는다', async () => {
    const { user } = await openDetail([...READ_ONLY, 'data:import'], 'data');
    await expectRowsRendered();
    expectPresent('SQL', '행 추가', '임포트');
    expectAbsent('API 가져오기', '복제');

    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(await screen.findByText('1개 행 선택됨')).toBeInTheDocument();
    expectAbsent('삭제');

    await user.dblClick(screen.getByRole('cell', { name: '항목 1' }));
    expect(await within(await screen.findByRole('dialog')).findByText('행 편집 (ID: 1)')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 키보드로 닿는 행 수정 버튼과 「작업」 열 머리가 보이고 클릭하면 같은 편집 창이 열린다 (WD-977)
    expect(screen.getByRole('columnheader', { name: '작업' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '행 1 수정' }));
    expect(await within(await screen.findByRole('dialog')).findByText('행 편집 (ID: 1)')).toBeInTheDocument();
  });

  it('부분 권한 — data:delete 만 있으면 선택 삭제만 보이고 행 추가·임포트는 숨는다', async () => {
    const { user } = await openDetail([...READ_ONLY, 'data:delete'], 'data');
    await expectRowsRendered();
    expectAbsent('행 추가', '임포트');
    // data:delete 만으로는 행 수정 버튼이 없다 (WD-977)
    expect(btn(/^행 \d+ 수정$/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(await screen.findByRole('button', { name: '삭제' })).toBeInTheDocument();
  });

  it('부분 권한 — pipeline:write 만 있으면 API 가져오기만 보인다', async () => {
    await openDetail([...READ_ONLY, 'pipeline:write'], 'data');
    await expectRowsRendered();
    expect(screen.getByRole('button', { name: 'API 가져오기' })).toBeInTheDocument();
    expectAbsent('행 추가', '임포트');
  });

  describe('문서·오브젝트 탭', () => {
    /** 문서 데이터셋 상세를 연다 */
    async function openDocuments(permissions: string[], documents = [createDocument({ id: 7, originalName: 'manual.pdf' })]) {
      const detail = createDatasetDetail({ id: 1, storageType: 'DOCUMENT', originType: 'SOURCE', columns: [], rowCount: null });
      return openDetail(permissions, 'documents', {
        detail,
        handlers: [
          http.get(API + '/datasets/1/documents', () => HttpResponse.json(documents)),
          // 문서 탭이 마운트 때 읽는 온톨로지 연결·플랫폼 DB 기능(연결 없음)
          http.get(API + '/datasets/1/ontology', () => HttpResponse.json({ datasetId: 1, ontologyId: null })),
          http.get(API + '/ontologies', () => HttpResponse.json([])),
          http.get(API + '/platform-db/capabilities', () => HttpResponse.json({})),
        ],
      });
    }

    it('문서: data:import 만 있으면 업로드는 보이고 삭제(dataset:write)는 숨는다', async () => {
      await openDocuments([...READ_ONLY, 'data:import']);
      expect(await screen.findByRole('cell', { name: 'manual.pdf' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: '문서 업로드' })).toBeInTheDocument();
      expectAbsent('manual.pdf 삭제');
    });

    it('문서: dataset:write 만 있으면 삭제는 보이고 업로드는 숨는다', async () => {
      await openDocuments([...READ_ONLY, 'dataset:write']);
      expect(await screen.findByRole('cell', { name: 'manual.pdf' })).toBeInTheDocument();
      expectPresent('manual.pdf 삭제');
      expect(screen.queryByRole('heading', { name: '문서 업로드' })).not.toBeInTheDocument();
    });

    it('문서: 조회 전용이면 빈 목록에 업로드를 권하는 안내도 없다', async () => {
      await openDocuments(READ_ONLY, []);
      expect(await screen.findByTestId('documents-empty-state')).toHaveTextContent('업로드된 문서가 없습니다');
      expect(screen.queryByText(/위의 업로드 영역에서/)).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: '문서 업로드' })).not.toBeInTheDocument();
    });

    it('오브젝트: 조회 전용이면 목록은 보이고 업로드 드롭존·폴더 선택이 없다', async () => {
      const detail = createDatasetDetail({ id: 1, storageType: 'FILE', columns: [], rowCount: null });
      await openDetail(READ_ONLY, 'objects', {
        detail,
        handlers: [
          http.get(API + '/datasets/1/objects', () =>
            HttpResponse.json({
              objects: [{ key: 'equip/보고서.md', name: '보고서.md', size: 2048, lastModified: '2026-07-20T00:00:00Z' }],
              nextToken: null,
              hasMore: false,
            }),
          ),
        ],
      });
      expect(await screen.findByText('보고서.md', { exact: true })).toBeInTheDocument();
      expect(screen.queryByText('파일·폴더를 드래그하거나 클릭하여 업로드')).not.toBeInTheDocument();
      expectAbsent('또는 폴더 선택');
    });
  });
});

/** 이름 규칙 검증 — 정보 수정(WD-502)·복제(WD-523·WD-699)가 만들기와 같은 공용 이름 스키마를 쓰는지 본다. */
describe('데이터셋 상세 — 정보 수정 이름 공백 검증 (WD-502)', () => {
  // (WD-2067) 보이지 않는 글자(U+200B)만인 이름도 공백과 같이 막는다
  it.each([
    { title: '공백만', value: '   ' },
    { title: '보이지 않는 글자만', value: '\u200B' },
  ])('$title 넣은 이름은 한국어 안내를 보이고 영어 서버 메시지 없이 저장 요청을 보내지 않는다', async ({ value }) => {
    const put = captureRequests('put', '/datasets/1', () => HttpResponse.json({}, { status: 400 }));
    const { user } = renderDetail({ handlers: [put.handler] });
    await waitForHeading();
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByRole('textbox', { name: '데이터셋 이름' }), value);
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('데이터셋 이름을 입력하세요')).toBeInTheDocument();
    expect(screen.queryByText('Validation failed')).not.toBeInTheDocument();
    await expectNoRequest(put.calls);
  });
});

describe('데이터셋 상세 — 복제 이름 검증 (WD-523·WD-699)', () => {
  /** 복제 성공 응답(새 데이터셋 2)과 이동할 상세 화면 조회를 깔고, 복제 다이얼로그를 열어 돌려준다 */
  async function openCloneDialog(detail = createDatasetDetail({ id: 1 })) {
    const copy = createDatasetDetail({ id: 2, name: '사본' });
    const clone = captureRequests('post', '/datasets/1/clone', () => HttpResponse.json(copy));
    const view = renderDetail({ detail, handlers: [clone.handler, ...datasetDetailHandlers(2, { detail: copy })] });
    await waitForHeading(detail.name);
    await view.user.click(screen.getByRole('button', { name: '복제' }));
    const dialog = await screen.findByRole('dialog');
    return { ...view, clone, dialog, nameBox: within(dialog).getByRole('textbox', { name: '데이터셋 이름' }) };
  }

  // (WD-2067) 보이지 않는 글자(U+200B)만인 이름도 공백과 같이 막는다
  it.each([
    { title: '공백만', value: '   ' },
    { title: '보이지 않는 글자만', value: '\u200B' },
  ])('$title 넣은 이름은 이름 칸에 안내하고 복제 요청을 보내지 않는다', async ({ value }) => {
    const { user, clone, dialog, nameBox } = await openCloneDialog();
    await fill(user, nameBox, value);
    await user.click(within(dialog).getByRole('button', { name: '복제' }));

    // 이름 칸 아래 한국어 안내가 입력에 연결되고, 서버 영어 메시지는 없다
    expect(await within(dialog).findByText('데이터셋 이름을 입력하세요')).toBeInTheDocument();
    expect(nameBox).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('must not be blank')).not.toBeInTheDocument();
    await expectNoRequest(clone.calls);
  });

  it('이름 앞뒤 공백은 잘라서 보낸다', async () => {
    const { user, clone, dialog, nameBox } = await openCloneDialog();
    await fill(user, nameBox, '  매출 복사본  ');
    await user.click(within(dialog).getByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    expect(clone.calls[0].body).toMatchObject({ name: '매출 복사본' });
  });

  it('원래 이름이 길어도 기본 사본 이름은 100자 안이라 그대로 복제된다', async () => {
    const { user, clone, dialog } = await openCloneDialog(createDatasetDetail({ id: 1, name: '가'.repeat(98) }));
    await user.click(within(dialog).getByRole('button', { name: '복제' }));

    // 자르는 셈(UTF-16 단위·경계, WD-699)은 clone-name 단위 테스트가 고정한다 — 여기서는 기본값이 상한 안으로 폼에 들어가는지만 본다
    await waitFor(() => expect(clone.calls).toHaveLength(1));
    const name = (clone.calls[0].body as { name: string }).name;
    expect(name.length).toBeLessThanOrEqual(100);
    expect(name.endsWith('_copy')).toBe(true);
  });

  it('이모지가 든 긴 이름도 기본 사본 이름 그대로 복제된다 (WD-699)', async () => {
    // 이모지 50개 = 코드 포인트 50·UTF-16 100단위 — 코드 포인트로 자르던 때는 기본값이 105단위가 되어 「100자 이하」에 막혔다
    const { user, clone, dialog } = await openCloneDialog(createDatasetDetail({ id: 1, name: '😀'.repeat(50) }));
    await user.click(within(dialog).getByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    expect((clone.calls[0].body as { name: string }).name).toBe(`${'😀'.repeat(47)}_copy`);
    expect(within(dialog).queryByText('이름은 100자 이하여야 합니다')).not.toBeInTheDocument();
  });

  it('100자를 넘는 이름은 이름 칸에 안내하고 복제 요청을 보내지 않는다', async () => {
    const { user, clone, dialog, nameBox } = await openCloneDialog();
    await fill(user, nameBox, 'a'.repeat(101));
    await user.click(within(dialog).getByRole('button', { name: '복제' }));

    expect(await within(dialog).findByText('이름은 100자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(clone.calls);
  });
});

/**
 * 탭 aria-controls → tabpanel 연결 (WD-514) — e2e/pages/tabs-aria-controls.spec.ts 의 「데이터셋 상세」 2건 을 옮긴 것이다.
 * 선택된 탭은 존재하는 role=tabpanel 을 가리키고, 그 패널의 aria-labelledby 는 탭의 id 여야 한다.
 */
describe('데이터셋 상세 — 탭 aria-controls (WD-514)', () => {
  it('기본 탭과 전환한 탭 모두 실제 탭 패널을 가리킨다', async () => {
    const { user, location } = renderDetail({ handlers: [http.get(`${API}/datasets/1/imports`, () => HttpResponse.json(createPageResponse([])))] });
    await waitForHeading();
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '정보' }));
    // 패널은 하나만 그려진다(비활성 탭 내용은 이전처럼 언마운트)
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);

    await user.click(screen.getByRole('tab', { name: '필드' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(location()).toMatch(/[?&]tab=columns/));

    await user.click(screen.getByRole('tab', { name: '이력' }));
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '이력' }));
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  });

  it('?tab=columns 로 바로 열어도 선택 탭이 패널을 가리킨다', async () => {
    renderDetail({ path: '/data/datasets/1?tab=columns' });
    await waitForHeading();
    expectSelectedTabControlsPanel(screen.getByRole('tab', { name: '필드' }));
  });
});

/**
 * 설명을 저장하면 상세 재조회가 돌아오기 전·실패한 뒤에도 다시 연 칸에는 저장한 값이 있어야 한다 (WD-1789).
 * 옛 값이 보이면 그대로 Enter 를 눌러 방금 저장한 설명을 덮어쓰게 된다.
 */
describe('데이터셋 상세 — 필드 설명 저장 직후 다시 열기 (WD-1789)', () => {
  const detail = createDatasetDetail({
    id: 1,
    columns: [createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '옛 설명' })],
  });

  /** 필드 탭을 연다. 상세 조회는 첫 번째만 바로 data 로 답하고 재조회는 refetch 가 정한다. */
  async function openColumns(
    refetch: () => Response | Promise<Response>,
    put: ReturnType<typeof captureRequests>,
    data: typeof detail = detail,
  ) {
    let gets = 0;
    const get = http.get(`${API}/datasets/1`, () => {
      gets += 1;
      return gets === 1 ? HttpResponse.json(data) : refetch();
    });
    const view = renderDetail({ detail: data, path: '/data/datasets/1?tab=columns', handlers: [get, put.handler] });
    await screen.findByText('옛 설명');
    return { ...view, getCount: () => gets };
  }

  /** 「필드 수정」 창을 열어(column 필드의 행) 설명을 text 로 바꾸고 「수정」을 누른다 */
  async function submitColumnDialog(user: ReturnType<typeof renderDetail>['user'], text: string, column = 'title') {
    const { dialog, field } = await openColumnDialog(user, column);
    await user.clear(field);
    if (text) await user.type(field, text);
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
  }

  /**
   * 설명을 저장해 입력(설명 칸 또는 「필드 수정」 창)이 닫히고 재조회가 나간 상태까지 만든다.
   * via 는 저장하는 갈래, text 는 새로 적을 설명이다.
   */
  async function saveDescription(
    refetch: () => Response | Promise<Response>,
    { via = 'cell', text = '새 설명' }: { via?: 'cell' | 'dialog'; text?: string } = {},
  ) {
    const put = captureRequests('put', '/datasets/1/columns/1');
    const view = await openColumns(refetch, put);
    if (via === 'cell') {
      await view.user.click(screen.getByText('옛 설명'));
      const input = screen.getByRole('textbox', { name: 'title 설명' });
      await view.user.clear(input);
      await view.user.type(input, `${text}{Enter}`);
      await waitFor(() => expect(input).not.toBeInTheDocument());
    } else {
      await submitColumnDialog(view.user, text);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    await waitFor(() => expect(view.getCount()).toBe(2));
    return { ...view, put };
  }

  it('재조회가 끝나기 전에 같은 칸을 다시 열어도 저장한 설명이 들어 있다', async () => {
    const gate = createGate();
    const { user, queryClient } = await saveDescription(async () => {
      await gate.promise;
      return HttpResponse.json(detail);
    });

    await user.click(await screen.findByText('새 설명'));
    expect(screen.getByRole('textbox', { name: 'title 설명' })).toHaveValue('새 설명');
    // 본 값(expected)은 고친 값이 아니다 — 설명만 저장했는데 「필드 수정」 창이 재조회까지 잠기면 안 된다 (WD-1953)
    const cached = queryClient.getQueryData<typeof detail>(datasetDetailKey(1));
    expect(cached?.columns[0].awaitingRefetch).toBeUndefined();
    gate.release();
  });

  it('재조회가 실패해도 상세 캐시에는 저장한 설명이 남는다', async () => {
    // 지킬 편집이 없으면 화면은 재조회 실패를 알리고 목록으로 간다(WD-1174) — 칸을 눌러 다시 열 수 없으므로,
    // 이 화면에 남거나 돌아왔을 때 설명 칸이 읽는 상세 캐시를 본다.
    const { queryClient, location } = await saveDescription(() => HttpResponse.json({ message: '조회 실패' }, { status: 500 }));
    await expectQueriesSettled(queryClient);
    await waitFor(() => expect(location()).toBe('/data/datasets'));

    const cached = queryClient.getQueryData<typeof detail>(datasetDetailKey(1));
    expect(cached?.columns[0].description).toBe('새 설명');
  });

  it('필드 수정 창에서 설명을 고친 직후 칸을 열면 고친 설명이 들어 있다 (WD-1803)', async () => {
    const gate = createGate();
    const { user } = await saveDescription(
      async () => {
        await gate.promise;
        return HttpResponse.json(detail);
      },
      { via: 'dialog', text: '창에서 고친 설명' },
    );

    await user.click(screen.getByRole('button', { name: /^title 설명 편집/ }));
    expect(screen.getByRole('textbox', { name: 'title 설명' })).toHaveValue('창에서 고친 설명');
    gate.release();
  });

  it('저장 중에 다른 필드의 창을 열어도 고친 설명은 원래 필드에만 반영된다 (WD-1803)', async () => {
    const twoColumns = createDatasetDetail({
      id: 1,
      columns: [
        ...detail.columns,
        createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', description: '본문 설명', isPrimaryKey: false, columnOrder: 1 }),
      ],
    });
    const saveGate = createGate();
    const refetchGate = createGate();
    const put = captureRequests('put', '/datasets/1/columns/1', async () => {
      await saveGate.promise;
      return HttpResponse.json({});
    });
    const { user, queryClient, getCount } = await openColumns(
      async () => {
        await refetchGate.promise;
        return HttpResponse.json(twoColumns);
      },
      put,
      twoColumns,
    );

    await submitColumnDialog(user, '창에서 고친 설명');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    // 저장이 끝나기 전에 창을 닫고 body 의 창을 연다
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'body 편집' }));
    await screen.findByRole('dialog', { name: '필드 수정' });

    saveGate.release();
    await waitFor(() => expect(getCount()).toBe(2));
    const cached = queryClient.getQueryData<typeof detail>(datasetDetailKey(1));
    expect(cached?.columns.map((column) => column.description)).toEqual(['창에서 고친 설명', '본문 설명']);
    refetchGate.release();
  });

  /** title·body 두 필드 — 늦게 끝난 저장 시험(WD-1870)의 준비 */
  const lateDetail = createDatasetDetail({
    id: 1,
    columns: [
      ...detail.columns,
      createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', description: '본문 설명', isPrimaryKey: false, columnOrder: 1 }),
    ],
  });

  /**
   * title 의 저장(PUT)을 붙잡아 둔 채 「필드 수정」 창을 Esc 로 닫은 상태까지 만든다 (WD-1870).
   * respond 는 gate 를 푼 뒤 보낼 응답이고, handlers 는 더 걸 핸들러다.
   */
  async function closeWhileSavingTitle(
    respond: () => Response = () => HttpResponse.json({}),
    handlers: ReturnType<typeof captureRequests>[] = [],
  ) {
    const gate = createGate();
    const put = captureRequests('put', '/datasets/1/columns/1', async () => {
      await gate.promise;
      return respond();
    });
    const view = renderDetail({
      detail: lateDetail,
      path: '/data/datasets/1?tab=columns',
      handlers: [put.handler, ...handlers.map((captured) => captured.handler)],
    });
    await screen.findByText('옛 설명');
    await submitColumnDialog(view.user, '보낸 설명');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return { ...view, gate, put };
  }

  /** 「필드 수정」 창을 열고 창·설명 칸을 돌려준다 */
  async function openColumnDialog(user: ReturnType<typeof renderDetail>['user'], column: string) {
    await user.click(screen.getByRole('button', { name: `${column} 편집` }));
    const dialog = await screen.findByRole('dialog', { name: '필드 수정' });
    return { dialog, field: within(dialog).getByRole('textbox', { name: '설명' }) };
  }

  it('저장이 늦게 끝나도 그사이 연 다른 필드의 창과 입력이 남는다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileSavingTitle();
    const { field } = await openColumnDialog(user, 'body');
    await user.clear(field);
    await user.type(field, '새 본문');

    gate.release();

    expect(await screen.findByText('「title」 필드가 수정되었습니다.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '필드 수정' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('새 본문');
  });

  it('앞 저장이 끝나기 전에 다른 필드의 「수정」을 누르면 그 필드의 요청이 바로 나간다 (WD-1870)', async () => {
    const bodyPut = captureRequests('put', '/datasets/1/columns/2');
    const { user, gate, queryClient } = await closeWhileSavingTitle(undefined, [bodyPut]);
    const { dialog, field } = await openColumnDialog(user, 'body');
    await user.clear(field);
    await user.type(field, '새 본문');

    // 고치기 전에는 버튼 글자가 「수정 중...」이라 앞머리로 찾는다
    await user.click(within(dialog).getByRole('button', { name: /^수정/ }));

    await waitFor(() => expect(bodyPut.calls).toHaveLength(1));
    expect(bodyPut.calls[0].body).toMatchObject({ description: '새 본문' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    gate.release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  });

  it('닫은 뒤 저장이 실패하면 어느 필드인지 알리고 열린 창은 그대로다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileSavingTitle(() =>
      HttpResponse.json({ message: '저장할 수 없습니다.' }, { status: 409 }),
    );
    const { field } = await openColumnDialog(user, 'body');
    await user.clear(field);
    await user.type(field, '새 본문');

    gate.release();

    expect(await screen.findByText('「title」 필드 수정에 실패했습니다 — 사유: 저장할 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '필드 수정' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '설명' })).toHaveValue('새 본문');
  });

  /** 데이터가 없어 필드명을 바꿀 수 있는 데이터셋 */
  const emptyDetail = { ...lateDetail, rowCount: 0 };

  it('이름을 바꾸는 저장이 닫은 뒤 실패하면 표에 남아 있는 이름으로 알린다 (WD-1870)', async () => {
    const gate = createGate();
    const put = captureRequests('put', '/datasets/1/columns/1', async () => {
      await gate.promise;
      return HttpResponse.json({ message: '저장할 수 없습니다.' }, { status: 409 });
    });
    const { user } = renderDetail({ detail: emptyDetail, path: '/data/datasets/1?tab=columns', handlers: [put.handler] });
    await screen.findByText('옛 설명');
    const { dialog } = await openColumnDialog(user, 'title');
    await fill(user, within(dialog).getByRole('textbox', { name: /^필드명/ }), 'headline');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    gate.release();

    expect(await screen.findByText('「title」 필드 수정에 실패했습니다 — 사유: 저장할 수 없습니다.')).toBeInTheDocument();
  });

  it('열어 둔 창에 새 필드 값이 들어와도 고치지 않은 칸의 오류는 남는다 (WD-1870)', async () => {
    const { user, queryClient } = renderDetail({ detail: emptyDetail, path: '/data/datasets/1?tab=columns' });
    await screen.findByText('옛 설명');
    const { dialog } = await openColumnDialog(user, 'title');
    await fill(user, within(dialog).getByRole('textbox', { name: /^필드명/ }), 'Bad Name');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    const message = /^영문 소문자, 숫자, 밑줄만 사용 가능합니다/;
    expect(await within(dialog).findByText(message)).toBeInTheDocument();

    act(() => {
      queryClient.setQueryData<typeof emptyDetail>(datasetDetailKey(1), (cached) => cached && {
        ...cached,
        columns: cached.columns.map((column) => (column.id === lateDetail.columns[0].id ? { ...column, description: '남이 고친 설명' } : column)),
      });
    });

    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: '설명' })).toHaveValue('남이 고친 설명'));
    expect(within(dialog).getByRole('textbox', { name: /^필드명/ })).toHaveValue('Bad Name');
    expect(within(dialog).getByText(message)).toBeInTheDocument();
    // 바르게 고치면 다시 제출하지 않아도 오류가 사라진다
    await fill(user, within(dialog).getByRole('textbox', { name: /^필드명/ }), 'good_name');
    await waitFor(() => expect(within(dialog).queryByText(message)).not.toBeInTheDocument());
  });

  it('저장 중에 같은 필드를 다시 열면 보낸 값이 보이고 끝나면 닫힌다 (WD-1870)', async () => {
    const { user, gate, put } = await closeWhileSavingTitle();
    const { dialog, field } = await openColumnDialog(user, 'title');

    expect(field).toHaveValue('보낸 설명');
    await user.click(within(dialog).getByRole('button', { name: '수정 중...' }));
    await expectNoRequest(() => put.calls.slice(1));

    gate.release();

    expect(await screen.findByText('「title」 필드가 수정되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // 「옛 설명」은 저장 전 값으로 되돌린 경우 — 처음 채운 값과 같아 고치지 않은 칸으로 보이기 쉽다
  it.each(['또 고친 설명', '옛 설명'])('저장 중에 다시 연 같은 필드의 창에서 새로 고친 값은 앞 저장이 끝나도 남고 다시 저장할 수 있다 — %s (WD-1870)', async (edited) => {
    // 저장이 끝난 뒤의 재조회는 보낸 값을 돌려준다
    let saved = false;
    const get = captureRequests('get', '/datasets/1', () => HttpResponse.json(saved
      ? { ...lateDetail, columns: lateDetail.columns.map((column) => (column.columnName === 'title' ? { ...column, description: '보낸 설명' } : column)) }
      : lateDetail));
    const { user, gate, put, queryClient } = await closeWhileSavingTitle(() => {
      saved = true;
      return HttpResponse.json({});
    }, [get]);
    const { dialog, field } = await openColumnDialog(user, 'title');
    await user.clear(field);
    await user.type(field, edited);

    gate.release();

    expect(await screen.findByText('「title」 필드가 수정되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(get.calls.length).toBeGreaterThan(1));
    await expectQueriesSettled(queryClient);
    const submit = await within(dialog).findByRole('button', { name: '수정' });
    expect(within(dialog).getByRole('textbox', { name: '설명' })).toHaveValue(edited);

    await user.click(submit);
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ description: edited });
  });

  it('저장 중에 다시 연 같은 필드의 저장이 실패하면 입력이 남는다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileSavingTitle(() => HttpResponse.json({}, { status: 500 }));
    await openColumnDialog(user, 'title');

    gate.release();

    expect(await screen.findByText('「title」 필드 수정에 실패했습니다.')).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: '필드 수정' });
    expect(within(dialog).getByRole('textbox', { name: '설명' })).toHaveValue('보낸 설명');
    expect(within(dialog).getByRole('button', { name: '수정' })).toBeInTheDocument();
  });

  it('다른 필드의 창을 거쳐 다시 연 창은 앞 저장이 끝날 때까지 잠기고, 끝나면 고친 칸만 남기고 새 값이 된다 (WD-1870)', async () => {
    const saved = {
      ...lateDetail,
      columns: lateDetail.columns.map((column) =>
        column.columnName === 'title' ? { ...column, description: '보낸 설명' } : column,
      ),
    };
    const refetchGate = createGate();
    let done = false;
    const get = captureRequests('get', '/datasets/1', async () => {
      if (!done) return HttpResponse.json(lateDetail);
      await refetchGate.promise;
      return HttpResponse.json(saved);
    });
    const { user, gate, put } = await closeWhileSavingTitle(() => {
      done = true;
      return HttpResponse.json({});
    }, [get]);
    await openColumnDialog(user, 'body');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const { dialog, field } = await openColumnDialog(user, 'title');
    const displayName = within(dialog).getByRole('textbox', { name: '표시명' });

    expect(within(dialog).getByRole('button', { name: '수정 중...' })).toBeInTheDocument();
    await user.clear(displayName);
    await user.type(displayName, '고친 표시명{Enter}');
    // 팩토리 필드는 인덱스가 켜져 있다 — 끈 것이 고친 값이다
    await user.click(within(dialog).getByRole('checkbox', { name: '인덱스 생성' }));
    expect(within(dialog).getByRole('checkbox', { name: '인덱스 생성' })).not.toBeChecked();
    await expectNoRequest(() => put.calls.slice(1));

    gate.release();
    // 재조회가 끝나기 전에는 옛 값이 남아 있을 수 있어 계속 잠근다
    await waitFor(() => expect(get.calls).toHaveLength(2));
    await sleep(50);
    expect(within(dialog).getByRole('button', { name: '수정 중...' })).toBeInTheDocument();
    refetchGate.release();

    const submit = await within(dialog).findByRole('button', { name: '수정' });
    expect(field).toHaveValue('보낸 설명');
    expect(displayName).toHaveValue('고친 표시명');
    expect(within(dialog).getByRole('checkbox', { name: '인덱스 생성' })).not.toBeChecked();
    await user.click(submit);

    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ description: '보낸 설명', displayName: '고친 표시명', isIndexed: false });
  });

  it('저장 중에 다른 데이터셋으로 옮겨도 고친 설명은 원래 데이터셋에만 반영된다 (WD-1803)', async () => {
    // 필드 id 가 같은 둘째 데이터셋 — 저장 대상 데이터셋이 바뀌면 이쪽 설명이 덮인다
    const other = createDatasetDetail({
      id: 2,
      columns: [createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '둘째 설명' })],
    });
    const saveGate = createGate();
    const put = captureRequests('put', '/datasets/1/columns/1', async () => {
      await saveGate.promise;
      return HttpResponse.json({});
    });
    // 둘째 데이터셋을 먼저 열어 캐시에 올린다 — 캐시에 있어야 옮길 때 상세 화면과 필드 탭이 다시 마운트되지 않는다(뒤로 가기 상황)
    const { user, queryClient, location } = renderDatasetDetail(2, {
      path: '/data/datasets/2?tab=columns',
      handlers: [put.handler, ...datasetDetailHandlers(1, { detail }), ...datasetDetailHandlers(2, { detail: other })],
    });
    await screen.findByText('둘째 설명');
    spaNavigate('/data/datasets/1?tab=columns');
    await screen.findByText('옛 설명');

    await submitColumnDialog(user, '창에서 고친 설명');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 저장이 끝나기 전에 같은 라우트의 둘째 데이터셋으로 돌아간다
    spaNavigate('/data/datasets/2?tab=columns');
    expect(await screen.findByText('둘째 설명')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/2?tab=columns');

    saveGate.release();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    const description = (id: number) =>
      queryClient.getQueryData<typeof detail>(datasetDetailKey(id))?.columns[0].description;
    expect(description(1)).toBe('창에서 고친 설명');
    expect(description(2)).toBe('둘째 설명');
    expect(queryClient.getQueryState(datasetDetailKey(1))?.isInvalidated).toBe(true);
  });

  it('추가를 저장하는 중에 다른 데이터셋으로 옮기면 「필드 추가」 창은 빈 폼이고, 늦은 실패는 알리기만 한다 (WD-1870)', async () => {
    const other = createDatasetDetail({
      id: 2,
      columns: [createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '둘째 설명' })],
    });
    const saveGate = createGate();
    const post = captureRequests('post', '/datasets/1/columns', async () => {
      await saveGate.promise;
      return HttpResponse.json({ message: '저장할 수 없습니다.' }, { status: 409 });
    });
    // 둘째 데이터셋을 캐시에 올려 둔다 — 옮길 때 필드 탭이 다시 마운트되지 않는 상황
    const { user } = renderDatasetDetail(2, {
      path: '/data/datasets/2?tab=columns',
      handlers: [post.handler, ...datasetDetailHandlers(1, { detail }), ...datasetDetailHandlers(2, { detail: other })],
    });
    await screen.findByText('둘째 설명');
    spaNavigate('/data/datasets/1?tab=columns');
    await screen.findByText('옛 설명');

    await user.click(await screen.findByRole('button', { name: '필드 추가' }));
    // 지연 로딩되는 창이라 넉넉히 기다린다
    const first = await screen.findByRole('dialog', { name: '필드 추가' }, { timeout: 5000 });
    await user.type(within(first).getByRole('textbox', { name: '필드명' }), 'score');
    await user.click(within(first).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    spaNavigate('/data/datasets/2?tab=columns');
    await screen.findByText('둘째 설명');
    await user.click(screen.getByRole('button', { name: '필드 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '필드 추가' });
    const name = within(dialog).getByRole('textbox', { name: '필드명' });
    expect(name).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: '추가' })).toBeInTheDocument();
    await user.type(name, 'mine');

    saveGate.release();

    expect(await screen.findByText('「score」 필드 추가에 실패했습니다 — 사유: 저장할 수 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '필드 추가' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '필드명' })).toHaveValue('mine');
  });

  it('표시명 저장 뒤 재조회만 도는 사이 새로 연 창은 고친 표시명을 담는다 (WD-1870)', async () => {
    const refetchGate = createGate();
    const put = captureRequests('put', '/datasets/1/columns/1');
    const { user, getCount } = await openColumns(
      async () => {
        await refetchGate.promise;
        return HttpResponse.json(lateDetail);
      },
      put,
      lateDetail,
    );

    const first = await openColumnDialog(user, 'title');
    const firstName = within(first.dialog).getByRole('textbox', { name: '표시명' });
    await user.clear(firstName);
    await user.type(firstName, '고친 표시명');
    await user.click(within(first.dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(getCount()).toBe(2));
    // 다른 필드의 창을 거쳐야 title 의 창이 새로 만들어진다
    await openColumnDialog(user, 'body');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const { dialog } = await openColumnDialog(user, 'title');
    expect(within(dialog).getByRole('textbox', { name: '표시명' })).toHaveValue('고친 표시명');
    refetchGate.release();
  });

  /** title 의 인덱스를 끄고 저장해 창이 닫히고 재조회가 나간 상태까지 만든다 — 인덱스는 재조회가 성공해야 새 값이 보이는 칸이다 (WD-1870) */
  async function saveTitleIndexOff(refetch: () => Response | Promise<Response>, beforeSave?: (user: ReturnType<typeof renderDetail>['user']) => Promise<void>) {
    const put = captureRequests('put', '/datasets/1/columns/1');
    const view = await openColumns(refetch, put, lateDetail);
    await beforeSave?.(view.user);
    const { dialog } = await openColumnDialog(view.user, 'title');
    await view.user.click(within(dialog).getByRole('checkbox', { name: '인덱스 생성' }));
    await view.user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(view.getCount()).toBe(2));
    return { ...view, put };
  }
  /** 저장이 반영된 서버 응답 — title 의 인덱스가 꺼져 있다 */
  const indexOffDetail = {
    ...lateDetail,
    columns: lateDetail.columns.map((column) => (column.columnName === 'title' ? { ...column, isIndexed: false } : column)),
  };

  it('재조회 중에 다른 필드의 창을 거쳐 다시 연 창은 재조회가 성공할 때까지 잠기고 새 값으로 열린다 (WD-1870)', async () => {
    const refetchGate = createGate();
    const { user, put } = await saveTitleIndexOff(async () => {
      await refetchGate.promise;
      return HttpResponse.json(indexOffDetail);
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openColumnDialog(user, 'body');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const { dialog } = await openColumnDialog(user, 'title');
    await user.click(within(dialog).getByRole('button', { name: '수정 중...' }));
    await expectNoRequest(() => put.calls.slice(1));

    refetchGate.release();
    await user.click(await within(dialog).findByRole('button', { name: '수정' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ isIndexed: false });
  });

  it('저장 뒤 재조회가 실패하면 다시 연 창이 잠긴 채 다시 불러올 길을 주고, 불러오면 새 값으로 풀린다 (WD-1870)', async () => {
    let failing = true;
    const { user, put } = await saveTitleIndexOff(
      () => (failing ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(indexOffDetail)),
      // 재조회 실패는 목록으로 보낸다(WD-1174) — 설명 칸에 친 글이 있으면 확인 창에서 「취소」해 남을 수 있다
      async (user) => {
        await user.click(screen.getByText('본문 설명'));
        await user.type(screen.getByRole('textbox', { name: 'body 설명' }), ' 고침');
      },
    );
    const guard = await findGuardDialog();
    await user.click(within(guard).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    const { dialog } = await openColumnDialog(user, 'title');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await expectNoRequest(() => put.calls.slice(1));
    const reload = within(dialog).getByRole('button', { name: '다시 불러오기' });
    await user.click(reload);
    expect(await screen.findByText('필드 정보를 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();

    failing = false;
    await user.click(reload);
    await waitFor(() => expect(reload).not.toBeInTheDocument());
    expect(within(dialog).getByRole('checkbox', { name: '인덱스 생성' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: '수정' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ isIndexed: false });
  });

  it('저장 직후 연결이 끊겨 재조회가 멈추면 다시 연 창이 까닭을 알리고, 다시 연결되면 풀린다 (WD-1870)', async () => {
    const { user } = await openColumns(() => HttpResponse.json(indexOffDetail), captureRequests('put', '/datasets/1/columns/1', () => {
      // 저장은 성공하고 재조회가 나가기 전에 끊긴다
      onlineManager.setOnline(false);
      return HttpResponse.json({});
    }), lateDetail);
    try {
      const first = await openColumnDialog(user, 'title');
      await user.click(within(first.dialog).getByRole('checkbox', { name: '인덱스 생성' }));
      await user.click(within(first.dialog).getByRole('button', { name: '수정' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      const { dialog } = await openColumnDialog(user, 'title');
      const notice = within(dialog).getByText(/^인터넷 연결이 없어 저장한 뒤의/);
      act(() => onlineManager.setOnline(true));
      await waitFor(() => expect(notice).not.toBeInTheDocument());
      // 안내는 재조회가 다시 나갈 때 사라지고, 새 값은 응답이 온 뒤에 들어온다
      await waitFor(() => expect(within(dialog).getByRole('checkbox', { name: '인덱스 생성' })).not.toBeChecked());
      expect(within(dialog).getByRole('button', { name: '수정' })).not.toHaveAttribute('aria-disabled', 'true');
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('저장 뒤 재조회에 그 필드가 없으면 다시 연 창이 잠긴 채 남지 않는다 (WD-1870)', async () => {
    const refetchGate = createGate();
    const { user } = await saveTitleIndexOff(async () => {
      await refetchGate.promise;
      return HttpResponse.json({ ...lateDetail, columns: lateDetail.columns.slice(1) });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const { dialog } = await openColumnDialog(user, 'title');
    expect(within(dialog).getByRole('button', { name: '수정 중...' })).toBeInTheDocument();

    refetchGate.release();
    expect(await within(dialog).findByRole('button', { name: '수정' })).toBeInTheDocument();
  });

  it('저장 중에 다시 연 창에서 친 글을 「취소」로 버리면 또 열어도 보낸 값이다 (WD-1870)', async () => {
    const { user, gate } = await closeWhileSavingTitle();
    const { dialog, field } = await openColumnDialog(user, 'title');
    await user.clear(field);
    await user.type(field, '버릴 글');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const reopened = await openColumnDialog(user, 'title');
    expect(reopened.field).toHaveValue('보낸 설명');
    expect(within(reopened.dialog).getByRole('button', { name: '수정 중...' })).toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('창에서 설명을 비우면 빈 값을 보내고 화면에서도 비워진다 (WD-1870)', async () => {
    const gate = createGate();
    const { put } = await saveDescription(
      async () => {
        await gate.promise;
        return HttpResponse.json(detail);
      },
      { via: 'dialog', text: '' },
    );

    expect(put.calls[0].body).toMatchObject({ description: '' });
    // 재조회는 막혀 있다 — 상세 캐시에 반영한 값으로 화면이 비워졌는지 본다
    expect(screen.queryByText('옛 설명')).not.toBeInTheDocument();
    gate.release();
  });

  // 멈춘 저장은 오류 없이 기다리다가, 창을 닫은 뒤에도 연결되면 뒤늦게 나간다 (WD-1803 리뷰 후속)
  it.each([
    ['설명 칸', 'cell', '설명 저장에 실패했습니다.'],
    ['필드 수정 창', 'dialog', '필드 수정에 실패했습니다.'],
  ] as const)('인터넷 연결이 없으면 %s의 저장은 멈추지 않고 바로 실패하며 글이 남는다', async (_name, via, message) => {
    const put = captureRequests('put', '/datasets/1/columns/1', () => HttpResponse.error());
    const { user, queryClient } = await openColumns(() => HttpResponse.json(detail), put);
    try {
      act(() => onlineManager.setOnline(false));
      if (via === 'cell') {
        await user.click(screen.getByText('옛 설명'));
        const input = screen.getByRole('textbox', { name: 'title 설명' });
        await user.clear(input);
        await user.type(input, '새 설명{Enter}');
      } else {
        await submitColumnDialog(user, '새 설명');
      }

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: via === 'cell' ? 'title 설명' : '설명' })).toHaveValue('새 설명');
      expect(queryClient.isMutating()).toBe(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    // 연결돼도 실패한 저장이 뒤늦게 나가지 않는다
    expect(put.calls).toHaveLength(1);
    await expectNoRequest(() => put.calls.slice(1));
  });
});

/**
 * 필드 순서를 바꾼 뒤 재조회가 끝나지 않았거나 실패했을 때 설명을 저장해도 바꾼 순서가 남아야 한다 (WD-1789 리뷰 후속).
 * 옛 순서로 돌아간 표에서 다시 옮기면 앞서 저장한 순서를 덮어쓴다.
 */
describe('데이터셋 상세 — 필드 순서를 바꾼 뒤 설명 저장 (WD-1789)', () => {
  const detail = createDatasetDetail({
    id: 1,
    columns: [
      createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '제목 설명', isPrimaryKey: false }),
      createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', description: '본문 설명', isPrimaryKey: false, columnOrder: 1 }),
    ],
  });
  /** 화면에 보이는 필드 순서 — 설명 글이나 입력칸이 아니라 필드명 셀로 읽는다 */
  const shownOrder = () => screen.getAllByText(/^(title|body)$/).map((el) => el.textContent);

  /** 필드 탭을 열어 body 를 위로 옮긴다. 상세 조회는 첫 번째만 바로 답하고 재조회는 refetch 가, 순서 저장은 reorder 가 정한다. */
  async function moveBodyUp(refetch: () => Response | Promise<Response>, reorder: () => Response | Promise<Response>) {
    let gets = 0;
    const get = http.get(`${API}/datasets/1`, () => {
      gets += 1;
      return gets === 1 ? HttpResponse.json(detail) : refetch();
    });
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', reorder);
    const titlePut = captureRequests('put', '/datasets/1/columns/1');
    const view = renderDetail({
      detail,
      path: '/data/datasets/1?tab=columns',
      handlers: [get, reorderPut.handler, titlePut.handler],
    });
    await screen.findByText('제목 설명');
    await view.user.click(screen.getByRole('button', { name: 'body 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(1));
    return { ...view, refetched: () => gets > 1 };
  }

  it('순서 저장 중에도, 저장 뒤 재조회 중에도 설명을 저장한 표는 바꾼 순서 그대로다', async () => {
    const reorderGate = createGate();
    const refetchGate = createGate();
    const { user, queryClient } = await moveBodyUp(
      async () => {
        await refetchGate.promise;
        return HttpResponse.json({ ...detail, columns: [...detail.columns].reverse() });
      },
      async () => {
        await reorderGate.promise;
        return HttpResponse.json({});
      },
    );
    expect(shownOrder()).toEqual(['body', 'title']);

    await user.click(screen.getByText('제목 설명'));
    const input = screen.getByRole('textbox', { name: 'title 설명' });
    await user.clear(input);
    await user.type(input, '새 설명{Enter}');
    expect(await screen.findByText('새 설명')).toBeInTheDocument();
    expect(shownOrder()).toEqual(['body', 'title']);

    // 순서 저장이 끝나 재조회를 기다리는 동안 설명을 한 번 더 저장한다
    reorderGate.release();
    await waitFor(() => expect(queryClient.getQueryData<typeof detail>(datasetDetailKey(1))?.columns[0].columnName).toBe('body'));
    await user.click(screen.getByText('새 설명'));
    await user.type(screen.getByRole('textbox', { name: 'title 설명' }), ' 둘{Enter}');
    expect(await screen.findByText('새 설명 둘')).toBeInTheDocument();
    expect(shownOrder()).toEqual(['body', 'title']);

    // 재조회가 끝나 화면이 서버 값으로 바뀌어도 순서는 그대로다
    refetchGate.release();
    await expectQueriesSettled(queryClient);
    await waitFor(() => expect(screen.getByRole('button', { name: 'title 위로 이동' })).not.toHaveAttribute('aria-disabled'));
    expect(shownOrder()).toEqual(['body', 'title']);
  });

  it('순서를 바꾼 뒤 재조회가 실패해도 상세 캐시에는 바꾼 순서가 남는다', async () => {
    // 지킬 편집이 없으면 재조회 실패 뒤 목록으로 가므로(WD-1174) 표 대신 표가 읽는 상세 캐시를 본다
    const { queryClient, refetched } = await moveBodyUp(
      () => HttpResponse.json({ message: '조회 실패' }, { status: 500 }),
      () => HttpResponse.json({}),
    );
    await waitFor(() => expect(refetched()).toBe(true));
    await expectQueriesSettled(queryClient);

    const cached = queryClient.getQueryData<typeof detail>(datasetDetailKey(1));
    // 검색 탭은 배열 순서가 아니라 columnOrder 로 늘어놓는다
    expect(cached?.columns.map((c) => [c.columnName, c.columnOrder])).toEqual([['body', 0], ['title', 1]]);
  });
});

/**
 * 순서 저장이 끝나기 전에 필드 탭을 벗어나거나 다른 데이터셋으로 옮겨도, 저장 중인 순서와 잠금은 그 데이터셋의 것이어야 한다 (WD-1816).
 * 옛 순서로 풀린 표에서 다시 옮기면 앞서 저장한 순서를 덮어쓴다.
 */
describe('데이터셋 상세 — 필드 순서 저장 중 화면 이동·실패 (WD-1816)', () => {
  const column = (id: number, columnName: string, columnOrder: number) =>
    createColumn({ id, columnName, displayName: `${columnName} 필드`, columnOrder, isPrimaryKey: false });
  const detail = createDatasetDetail({ id: 1, columns: [column(1, 'a', 0), column(2, 'b', 1), column(3, 'c', 2)] });
  /** 화면에 보이는 필드 순서 — 필드명 셀로 읽는다 */
  const shownOrder = () => screen.getAllByText(/^(a|b|c|d|x|y)$/).map((el) => el.textContent);
  /** 이동 버튼이 잠겼는지 — 잠그는 방식(disabled·aria-disabled)에 매이지 않게 둘 다 본다 */
  const isLocked = (button: HTMLElement) => button.matches(':disabled, [aria-disabled="true"]');

  it('순서 저장 중에 다른 탭에 갔다 와도 바꾼 순서가 보이고, 끝날 때까지 이동 버튼이 잠겨 있다', async () => {
    const gate = createGate();
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', async () => {
      await gate.promise;
      return HttpResponse.json({});
    });
    // 저장이 끝난 뒤의 재조회는 새 순서(a, c, b)로 답한다
    let saved = false;
    const get = http.get(`${API}/datasets/1`, () =>
      HttpResponse.json(saved ? { ...detail, columns: [column(1, 'a', 0), column(3, 'c', 1), column(2, 'b', 2)] } : detail),
    );
    const { user } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [get, reorderPut.handler] });
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(1));

    await user.click(screen.getByRole('tab', { name: '정보' }));
    expect(screen.queryByRole('button', { name: 'c 위로 이동' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '필드' }));

    expect(shownOrder()).toEqual(['a', 'c', 'b']);
    for (const button of screen.getAllByRole('button', { name: /(위|아래)로 이동$/ })) expect(isLocked(button)).toBe(true);

    saved = true;
    gate.release();
    await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'c 위로 이동' }))).toBe(false));
    await user.click(screen.getByRole('button', { name: 'c 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(2));
    // 옛 순서에서 만들었다면 [1, 3, 2] 다
    expect(reorderPut.calls[1].body).toEqual({ columnIds: [3, 1, 2] });
  });

  it('순서 저장 중에 다른 데이터셋으로 옮기면 그 표는 잠기지 않고 자기 순서로 보인다', async () => {
    const other = createDatasetDetail({ id: 2, columns: [column(11, 'x', 0), column(12, 'y', 1)] });
    const gate = createGate();
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', async () => {
      await gate.promise;
      return HttpResponse.json({});
    });
    const { user, queryClient } = renderDetail({
      detail,
      path: '/data/datasets/1?tab=columns',
      handlers: [reorderPut.handler, ...datasetDetailHandlers(2, { detail: other })],
    });
    // B 상세를 미리 캐시에 넣는다 — 필드 탭이 다시 마운트되지 않고 그대로 B 를 그리는 경로를 지난다
    queryClient.setQueryData(datasetDetailKey(2), other);
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(1));

    act(() => {
      window.history.pushState({}, '', '/data/datasets/2?tab=columns');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'y 위로 이동' }))).toBe(false));
    expect(shownOrder()).toEqual(['x', 'y']);
    gate.release();
    await expectQueriesSettled(queryClient);
  });

  it('순서 변경이 실패하면 바로 알리고, 다시 받은 목록으로 다음 순서를 보낸다', async () => {
    const serverMessage = '필드 순서 요청이 데이터셋의 필드 목록과 일치하지 않습니다.';
    let puts = 0;
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', () =>
      ++puts === 1 ? HttpResponse.json({ message: serverMessage }, { status: 400 }) : HttpResponse.json({}),
    );
    // 실패 뒤의 재조회는 붙들었다가, 그사이 더해진 필드 d(맨 뒤)를 담아 답한다
    const refetchGate = createGate();
    const get = http.get(`${API}/datasets/1`, async () => {
      if (puts === 0) return HttpResponse.json(detail);
      await refetchGate.promise;
      return HttpResponse.json({ ...detail, columns: [...detail.columns, column(4, 'd', 3)] });
    });
    const { user, queryClient } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [get, reorderPut.handler] });
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));

    // 오류는 재조회를 기다리지 않고 뜨고, 버튼은 재조회가 끝날 때까지 잠겨 있다
    expect(await screen.findByText(serverMessage)).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: /(위|아래)로 이동$/ })) expect(isLocked(button)).toBe(true);

    refetchGate.release();
    await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'd 위로 이동' }))).toBe(false));
    expect(shownOrder()).toEqual(['a', 'b', 'c', 'd']);
    await user.click(screen.getByRole('button', { name: 'd 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(2));
    expect(reorderPut.calls[1].body).toEqual({ columnIds: [1, 2, 4, 3] });
    await expectQueriesSettled(queryClient);
  });

  it('순서 변경이 실패한 뒤 잠금은 필드 목록만 기다린다 — 느린 필드 통계까지 기다리지 않는다', async () => {
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', () =>
      HttpResponse.json({ message: '필드 순서를 바꿀 수 없습니다.' }, { status: 400 }),
    );
    const statsGate = createGate();
    const statsRefetched = vi.fn();
    const stats = http.get(`${API}/datasets/1/stats`, async () => {
      if (reorderPut.calls.length > 0) {
        statsRefetched();
        await statsGate.promise;
      }
      return HttpResponse.json([]);
    });
    const withRows = { ...detail, rowCount: 10 };
    const { user, queryClient } = renderDetail({ detail: withRows, path: '/data/datasets/1?tab=columns', handlers: [stats, reorderPut.handler] });
    await screen.findByRole('button', { name: 'c 위로 이동' });
    await expectQueriesSettled(queryClient);
    await user.click(screen.getByRole('button', { name: 'c 위로 이동' }));

    await waitFor(() => expect(statsRefetched).toHaveBeenCalled());
    await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'c 위로 이동' }))).toBe(false));
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    statsGate.release();
    await expectQueriesSettled(queryClient);
  });

  // 서버 장애 때 다시 받으면 재조회까지 실패해, 버튼 한 번에 상세 화면을 잃고 목록으로 밀려난다
  it.each([
    ['서버 장애(503)', () => HttpResponse.json({}, { status: 503 })],
    ['응답 없음', () => HttpResponse.error()],
  ])('%s로 순서 변경이 실패하면 목록을 다시 받지 않고 화면에 남아 다시 시도할 수 있다', async (_name, fail) => {
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', fail);
    const refetch = vi.fn();
    const get = http.get(`${API}/datasets/1`, () => {
      if (reorderPut.calls.length === 0) return HttpResponse.json(detail);
      refetch();
      return fail();
    });
    const { user, queryClient, location } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [get, reorderPut.handler] });
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));

    expect(await screen.findByText('필드 순서 변경에 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'c 위로 이동' }))).toBe(false));
    await expectQueriesSettled(queryClient);
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    expect(refetch).not.toHaveBeenCalled();
    expect(location()).toBe('/data/datasets/1?tab=columns');
  });

  it('순서 저장의 응답이 끝내 오지 않으면 제한 시간 뒤 실패를 알리고 잠금을 푼다', async () => {
    const gate = createGate();
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', async () => {
      await gate.promise;
      return HttpResponse.json({});
    });
    // happy-dom 의 XHR 은 제한 시간을 재지 않는다 — 요청에 제한 시간이 걸려 있을 때만 짧은 중단 신호로 바꿔 끊는다.
    // 걸려 있지 않으면 요청이 그대로 매달려 시험이 실패한다
    const timeouts: (number | undefined)[] = [];
    const shorten = client.interceptors.request.use((config) => {
      if (config.method === 'put') timeouts.push(config.timeout);
      if (config.timeout) config.signal = AbortSignal.timeout(50);
      return config;
    });
    try {
      const { user, queryClient } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [reorderPut.handler] });
      await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));

      expect(await screen.findByText('필드 순서 변경에 실패했습니다.')).toBeInTheDocument();
      await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'c 위로 이동' }))).toBe(false));
      expect(reorderPut.calls).toHaveLength(1);
      // 느린 저장을 실패로 잘못 알리지 않을 만큼 넉넉한 값인지(단위 실수 방지)
      expect(timeouts).toEqual([30_000]);
      expect(shownOrder()).toEqual(['a', 'b', 'c']);
      await expectQueriesSettled(queryClient);
    } finally {
      client.interceptors.request.eject(shorten);
      gate.release();
    }
  });

  it('저장은 됐는데 응답만 잃으면 바로 다시 받지는 않고, 화면을 떠났다 돌아오면 저장된 순서를 보여 준다', async () => {
    const other = createDatasetDetail({ id: 2, columns: [column(11, 'x', 0), column(12, 'y', 1)] });
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', () => HttpResponse.json({}, { status: 504 }));
    const refetch = vi.fn();
    const get = http.get(`${API}/datasets/1`, () => {
      if (reorderPut.calls.length === 0) return HttpResponse.json(detail);
      refetch();
      return HttpResponse.json({ ...detail, columns: [column(1, 'a', 0), column(3, 'c', 1), column(2, 'b', 2)] });
    });
    const { user, queryClient } = renderDetail({
      detail,
      path: '/data/datasets/1?tab=columns',
      handlers: [get, reorderPut.handler, ...datasetDetailHandlers(2, { detail: other })],
    });
    const dataKey = [...datasetDetailKey(1), 'data', {}];
    queryClient.setQueryData(dataKey, {});
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));
    expect(await screen.findByText('필드 순서 변경에 실패했습니다.')).toBeInTheDocument();
    await expectQueriesSettled(queryClient);
    expect(refetch).not.toHaveBeenCalled();
    expect(shownOrder()).toEqual(['a', 'b', 'c']);
    // 열 순서를 따로 든 데이터 탭 조회도 다음에 열 때 다시 받는다
    expect(queryClient.getQueryState(dataKey)?.isInvalidated).toBe(true);

    leaveTo('/data/datasets/2?tab=columns');
    await screen.findByRole('button', { name: 'y 위로 이동' });
    leaveTo('/data/datasets/1?tab=columns');

    await waitFor(() => expect(shownOrder()).toEqual(['a', 'c', 'b']));
    await expectQueriesSettled(queryClient);
  });

  it('다른 탭에 있는 동안 순서 변경이 실패해도 알린다', async () => {
    const gate = createGate();
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', async () => {
      await gate.promise;
      return HttpResponse.json({ message: '필드 순서를 바꿀 수 없습니다.' }, { status: 400 });
    });
    const { user, queryClient } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [reorderPut.handler] });
    await user.click(await screen.findByRole('button', { name: 'c 위로 이동' }));
    await waitFor(() => expect(reorderPut.calls).toHaveLength(1));

    await user.click(screen.getByRole('tab', { name: '정보' }));
    gate.release();

    expect(await screen.findByText('필드 순서를 바꿀 수 없습니다.')).toBeInTheDocument();
    await expectQueriesSettled(queryClient);
  });

  it('인터넷 연결이 없으면 순서 변경은 멈추지 않고 바로 실패하며, 연결돼도 뒤늦게 나가지 않는다', async () => {
    const reorderPut = captureRequests('put', '/datasets/1/columns/reorder', () => HttpResponse.error());
    const { user, queryClient } = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [reorderPut.handler] });
    const moveUp = await screen.findByRole('button', { name: 'c 위로 이동' });
    try {
      act(() => onlineManager.setOnline(false));
      await user.click(moveUp);

      expect(await screen.findByText('필드 순서 변경에 실패했습니다.')).toBeInTheDocument();
      await waitFor(() => expect(isLocked(screen.getByRole('button', { name: 'c 위로 이동' }))).toBe(false));
      expect(shownOrder()).toEqual(['a', 'b', 'c']);
      expect(queryClient.isMutating()).toBe(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await expectNoRequest(() => reorderPut.calls.slice(1));
    expect(reorderPut.calls).toHaveLength(1);
    await expectQueriesSettled(queryClient);
  });
});

/**
 * 저장에 실패해 칸에 남은 설명은 탭·화면을 옮기면 사라진다 — 매핑·기본 정보 탭과 같이 떠나기 전에 확인한다 (WD-1789).
 */
describe('데이터셋 상세 — 저장하지 못한 필드 설명 이탈 가드 (WD-1789)', () => {
  const detail = createDatasetDetail({
    id: 1,
    columns: [
      createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '제목 설명' }),
      createColumn({ id: 2, columnName: 'body', displayName: '본문', dataType: 'TEXT', description: '본문 설명', isPrimaryKey: false, columnOrder: 1 }),
    ],
  });

  // happy-dom 에는 window.confirm 이 없어 spyOn 대신 전역을 바꿔 끼운다
  const confirm = vi.fn<(message?: string) => boolean>();
  beforeEach(() => {
    confirm.mockReset().mockReturnValue(false);
    vi.stubGlobal('confirm', confirm);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** 필드 탭으로 상세를 연다 — title 설명 저장(PUT)은 늘 500 이다. beforeFail 을 주면 그것을 기다린 뒤 답한다 */
  async function openColumns(handlers: NonNullable<Parameters<typeof renderDetail>[0]>['handlers'] = [], beforeFail?: Promise<unknown>) {
    const put = captureRequests('put', '/datasets/1/columns/1', async () => {
      await beforeFail;
      return HttpResponse.json({ message: '저장 실패' }, { status: 500 });
    });
    const view = renderDetail({ detail, path: '/data/datasets/1?tab=columns', handlers: [put.handler, ...handlers] });
    await screen.findByText('제목 설명');
    return view;
  }
  type User = Awaited<ReturnType<typeof openColumns>>['user'];
  const cell = (column: 'title' | 'body') => screen.getByRole('textbox', { name: `${column} 설명` });
  const tab = (name: '정보' | '필드') => screen.getByRole('tab', { name });

  /** 칸을 열어 글을 바꾼다(저장은 하지 않는다) */
  async function typeDescription(user: User, column: 'title' | 'body', text: string) {
    await user.click(screen.getByText(column === 'title' ? '제목 설명' : '본문 설명'));
    await user.clear(cell(column));
    await user.type(cell(column), text);
  }

  /** title 설명 저장이 실패해 친 글이 칸에 남은 상태 */
  async function failToSaveTitle(user: User) {
    await typeDescription(user, 'title', '새 설명{Enter}');
    expect(await screen.findByText('저장 실패')).toBeInTheDocument();
    await waitFor(() => expect(cell('title')).not.toHaveAttribute('readonly'));
  }

  it('저장에 실패해 남은 설명이 있으면 탭을 옮길 때 확인하고, 취소하면 글이 남는다', async () => {
    const { user } = await openColumns();
    await failToSaveTitle(user);

    await user.click(tab('정보'));
    // Radix 탭은 한 번 눌러도 mousedown·focus 로 두 번 바꾸려 한다 — 취소한 사용자에게 같은 것을 다시 묻지 않는다
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain('저장하지 않은 필드 설명 변경사항이 있습니다');
    expect(tab('필드')).toHaveAttribute('data-state', 'active');
    expect(cell('title')).toHaveValue('새 설명');

    // 다시 누르면 새로 묻는다
    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('「취소」하면 초점이 지금 탭으로 돌아와, 창에 다녀와도 다시 묻지 않는다', async () => {
    const { user } = await openColumns();
    await typeDescription(user, 'title', '새 설명');

    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(tab('필드')).toHaveFocus());

    // 다른 창에 다녀오면 브라우저가 초점 있던 요소에 blur·focus 를 다시 보낸다 — Radix 탭은 focus 만으로 탭을 바꾸려 한다
    const focused = document.activeElement as HTMLElement;
    fireEvent.blur(focused);
    fireEvent.focus(focused);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(cell('title')).toHaveValue('새 설명');
  });

  /** 상세를 연 뒤 다른 사용자가 title 설명을 바꾼 것처럼, 두 번째 조회부터 '남이 고친 설명' 을 준다 */
  function changedByOthers() {
    let gets = 0;
    return http.get(`${API}/datasets/1`, () => {
      gets += 1;
      if (gets === 1) return HttpResponse.json(detail);
      return HttpResponse.json({ ...detail, columns: detail.columns.map((c) => (c.id === 1 ? { ...c, description: '남이 고친 설명' } : c)) });
    });
  }

  it('열어만 둔 칸은 그사이 바뀐 서버 설명을 따라가고 탭을 옮길 때 묻지 않는다', async () => {
    const { user, queryClient } = await openColumns([changedByOthers()]);
    await user.click(screen.getByText('제목 설명'));
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    await waitFor(() => expect(cell('title')).toHaveValue('남이 고친 설명'));

    await user.click(tab('정보'));
    expect(confirm).not.toHaveBeenCalled();
    expect(tab('정보')).toHaveAttribute('data-state', 'active');
  });

  it('고친 칸은 그사이 서버 설명이 바뀌어도 친 글을 지키고 탭을 옮길 때 묻는다', async () => {
    const { user, queryClient } = await openColumns([changedByOthers()]);
    await typeDescription(user, 'title', '새 설명');
    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    await expectQueriesSettled(queryClient);
    expect(cell('title')).toHaveValue('새 설명');

    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(cell('title')).toHaveValue('새 설명');
  });

  it('고치지 않고 저장한 글도 저장 중 서버 설명이 바뀌면 보낸 글을 지키고, 실패하면 탭을 옮길 때 묻는다', async () => {
    const saveGate = createGate();
    const { user, queryClient } = await openColumns([changedByOthers()], saveGate.promise);
    await user.click(screen.getByText('제목 설명'));
    await user.type(cell('title'), '{Enter}');
    await waitFor(() => expect(cell('title')).toHaveAttribute('readonly'));

    await act(() => queryClient.invalidateQueries({ queryKey: datasetDetailKey(1) }));
    await expectQueriesSettled(queryClient);
    expect(cell('title')).toHaveValue('제목 설명');

    saveGate.release();
    expect(await screen.findByText('저장 실패')).toBeInTheDocument();
    await waitFor(() => expect(cell('title')).not.toHaveAttribute('readonly'));
    expect(cell('title')).toHaveValue('제목 설명');
    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('Enter 를 누르지 않은 글도 탭을 옮길 때 확인하고, 취소하면 글이 남는다', async () => {
    const { user } = await openColumns();
    await typeDescription(user, 'title', '새 설명');

    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalled();
    expect(tab('필드')).toHaveAttribute('data-state', 'active');
    expect(cell('title')).toHaveValue('새 설명');
  });

  it('확인에서 이동을 고르면 탭이 바뀌고, 돌아와 다시 나갈 때는 묻지 않는다', async () => {
    confirm.mockReturnValue(true);
    const { user } = await openColumns();
    await failToSaveTitle(user);

    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalled();
    expect(tab('정보')).toHaveAttribute('data-state', 'active');

    confirm.mockClear();
    await user.click(tab('필드'));
    await user.click(tab('정보'));
    expect(tab('정보')).toHaveAttribute('data-state', 'active');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('저장에 실패해 남은 설명이 있으면 화면을 옮길 때 확인 창이 뜨고, 취소하면 글이 남는다', async () => {
    const { user, location } = await openColumns();
    await failToSaveTitle(user);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/data/datasets/1?tab=columns');
    expect(cell('title')).toHaveValue('새 설명');
  });

  it('글을 원래대로 돌리거나 Esc 로 버리면 묻지 않는다', async () => {
    const { user } = await openColumns();
    await typeDescription(user, 'title', '새 설명');
    await user.clear(cell('title'));
    await user.type(cell('title'), '제목 설명');
    await user.click(tab('정보'));
    expect(tab('정보')).toHaveAttribute('data-state', 'active');

    await user.click(tab('필드'));
    await typeDescription(user, 'title', '버릴 설명{Escape}');
    await user.click(tab('정보'));
    expect(tab('정보')).toHaveAttribute('data-state', 'active');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('남은 칸이 둘일 때 하나만 버리면 여전히 확인한다', async () => {
    const { user } = await openColumns();
    await failToSaveTitle(user);
    await typeDescription(user, 'body', '본문 새 설명{Escape}');

    await user.click(tab('정보'));
    expect(confirm).toHaveBeenCalled();
    expect(tab('필드')).toHaveAttribute('data-state', 'active');
    expect(cell('title')).toHaveValue('새 설명');
  });

  /** title 에 저장 못 한 글이 남은 채 body 를 저장했는데 재조회가 실패해, 확인 창에서 「취소」로 화면에 남은 상태 */
  async function stayAfterRefetchFailure() {
    let gets = 0;
    // 첫 조회만 성공하고 body 저장 뒤의 재조회는 모두 실패한다 — 곧바로 답하면 「다시 받는 중」이 그려지지 않아 조금 늦춘다
    const get = http.get(`${API}/datasets/1`, async () => {
      gets += 1;
      if (gets === 1) return HttpResponse.json(detail);
      await sleep(50);
      return HttpResponse.json({ message: '조회 실패' }, { status: 500 });
    });
    const bodyPut = captureRequests('put', '/datasets/1/columns/2');
    const view = await openColumns([get, bodyPut.handler]);
    await failToSaveTitle(view.user);
    await typeDescription(view.user, 'body', '본문 새 설명{Enter}');

    // 재조회 실패로 떠나려 하지만(WD-1174) 남은 글이 있어 확인 창이 막는다
    const dialog = await screen.findByRole('alertdialog');
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    return { ...view, getCount: () => gets };
  }

  it('남은 글이 있어 화면에 머물면 재조회가 실패해도 다시 연 칸에는 저장한 설명이 들어 있다', async () => {
    const { user, location } = await stayAfterRefetchFailure();
    expect(location()).toBe('/data/datasets/1?tab=columns');

    await user.click(screen.getByText('본문 새 설명'));
    expect(cell('body')).toHaveValue('본문 새 설명');
    expect(cell('title')).toHaveValue('새 설명');
  });

  it('낡은 화면에 남아 설명을 또 저장해도 같은 실패를 다시 묻지 않고 안내가 남는다', async () => {
    const { user, location, queryClient, getCount } = await stayAfterRefetchFailure();
    const before = getCount();

    await user.click(screen.getByText('본문 새 설명'));
    await user.clear(cell('body'));
    await user.type(cell('body'), '본문 더 새 설명{Enter}');
    expect(await screen.findByText('본문 더 새 설명')).toBeInTheDocument();
    await waitFor(() => expect(getCount()).toBeGreaterThan(before));
    await expectQueriesSettled(queryClient);

    // 캐시를 고치며 조회의 실패 상태까지 지우면 새 실패로 보고 확인 창을 다시 띄운다
    await sleep(300);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe('/data/datasets/1?tab=columns');
    expect(screen.getByText(/최신 데이터셋 정보를 불러오지 못했습니다/)).toBeInTheDocument();
  });
});

/**
 * 같은 데이터셋의 다른 탭 주소로 가면 경로는 같고 검색만 바뀐다 — 그대로 두면 탭이 바뀌며 저장하지 않은 편집이 확인 없이 버려진다 (WD-1802).
 */
describe('데이터셋 상세 — 같은 데이터셋 링크·복제 이탈 가드 (WD-1802)', () => {
  const detail = createDatasetDetail({
    id: 1,
    columns: [createColumn({ columnName: 'title', displayName: '제목', dataType: 'TEXT', description: '제목 설명' })],
  });
  const TARGET = '/data/datasets/1';

  // 「이탈」 뒤 헛확인이 남지 않는지 보려고 탭 전환 확인을 바꿔 끼운다 (happy-dom 에는 window.confirm 이 없다)
  const confirm = vi.fn(() => false);
  beforeEach(() => {
    confirm.mockClear();
    vi.stubGlobal('confirm', confirm);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** 화면 밖에서 같은 데이터셋 기본 주소로 가는 두 길 — <a> 링크와 프로그램 이동(AI 위젯이 쓰는 useGuardedNavigate) */
  function Elsewhere() {
    const guardedNavigate = useGuardedNavigate();
    return (
      <>
        <Link to={TARGET}>바깥 링크</Link>
        <button type="button" onClick={() => guardedNavigate(TARGET)}>
          바깥 이동
        </button>
      </>
    );
  }

  const ways = [
    ['링크 클릭', 'link', '바깥 링크'],
    ['프로그램 이동', 'button', '바깥 이동'],
  ] as const;

  /** tab 탭으로 상세를 열고 바깥 링크·버튼을 함께 그린다 */
  async function openDetail(tabParam: 'columns' | 'info') {
    const view = renderScreen(
      <>
        <Routes>
          <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
        </Routes>
        <Elsewhere />
      </>,
      { path: `${TARGET}?tab=${tabParam}`, handlers: [...datasetDetailHandlers(1, { detail }), ...dataBaseHandlers()] },
    );
    await waitForHeading();
    return view;
  }
  async function openColumns() {
    const view = await openDetail('columns');
    await screen.findByText('제목 설명');
    return view;
  }
  const cell = () => screen.getByRole('textbox', { name: 'title 설명' });
  const tab = (name: '정보' | '필드') => screen.getByRole('tab', { name });

  /** 설명 칸에 글을 치고 저장하지 않는다 */
  async function typeDescription(user: Awaited<ReturnType<typeof openColumns>>['user']) {
    await user.click(screen.getByText('제목 설명'));
    await user.clear(cell());
    await user.type(cell(), '새 설명');
  }

  it.each(ways)('%s: 미저장 편집이 있으면 확인하고 「취소」하면 주소·탭·편집이 남는다', async (_way, role, name) => {
    const { user, location } = await openColumns();
    await typeDescription(user);

    await user.click(screen.getByRole(role, { name }));
    const dialog = await findGuardDialog();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    expect(location()).toBe(`${TARGET}?tab=columns`);
    expect(tab('필드')).toHaveAttribute('data-state', 'active');
    expect(cell()).toHaveValue('새 설명');
  });

  it.each(ways)('%s: 「이탈」하면 옮기고 다시 묻지 않는다', async (_way, role, name) => {
    const { user, location } = await openColumns();
    await typeDescription(user);

    await user.click(screen.getByRole(role, { name }));
    const dialog = await findGuardDialog();
    await user.click(within(dialog).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(tab('정보')).toHaveAttribute('data-state', 'active'));
    expect(location()).toBe(TARGET);
    await user.click(tab('필드'));
    await user.click(tab('정보'));
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(ways)('%s: 미저장 편집이 없으면 바로 옮긴다', async (_way, role, name) => {
    const { user, location } = await openColumns();

    await user.click(screen.getByRole(role, { name }));

    await waitFor(() => expect(tab('정보')).toHaveAttribute('data-state', 'active'));
    expect(location()).toBe(TARGET);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  // 탭이 바뀌지 않으면 편집이 버려지지 않는다 — 물으면 「이탈」해도 편집이 남아 다음 이동 때 또 묻는다 (리뷰 후속)
  it.each(ways)('%s: 탭이 그대로인 주소로 옮기면 묻지 않고 편집이 남는다', async (_way, role, name) => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    await user.click(screen.getByRole(role, { name }));

    await waitFor(() => expect(location()).toBe(TARGET));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  // 앱(main.tsx)처럼 화면을 그리기 전에 설치해야 라우터보다 먼저 popstate 를 듣는다 (WD-1883)
  beforeAll(() => {
    installPopstateGuardInterceptor();
  });

  it('뒤로 가기: 탭이 그대로면 묻지 않고 편집이 남는다', async () => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    leaveTo(TARGET);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe(TARGET);
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  it('뒤로 가기: 필드 탭에서 다른 검색 값만 바뀌면 묻지 않고 편집이 남는다', async () => {
    const { user, location } = await openColumns();
    await typeDescription(user);

    leaveTo(`${TARGET}?tab=columns&x=1`);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe(`${TARGET}?tab=columns&x=1`);
    expect(cell()).toHaveValue('새 설명');
  });

  // 「취소」가 되돌릴 곳은 처음 주소가 아니라 묻지 않고 통과한 주소다
  it('뒤로 가기: 통과한 뒤 탭이 바뀌면 묻고, 「취소」하면 통과한 주소와 편집이 남는다', async () => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    leaveTo(TARGET);
    leaveTo(`${TARGET}?tab=columns`);
    await answer(user, '취소');

    expect(location()).toBe(TARGET);
    expect(tab('정보')).toHaveAttribute('data-state', 'active');
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  // 창이 열린 채 화면만 옮겨지면 「이탈」의 뒤로 가기가 엉뚱한 기록으로 간다
  it('뒤로 가기: 확인 창이 열려 있으면 탭이 그대로인 이동도 막는다', async () => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    leaveTo(`${TARGET}?tab=columns`);
    leaveTo(TARGET);

    expect(location()).toBe(`${TARGET}?tab=info`);
    await answer(user, '취소');
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  // 라우터가 첫 이동을 화면에 반영하기 전에 두 번째 이동이 오는 경우
  it('뒤로 가기: 연달아 눌러도 「취소」하면 통과한 주소와 편집이 남는다', async () => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    act(() => {
      leaveTo(TARGET);
      leaveTo(`${TARGET}?tab=columns`);
    });
    await answer(user, '취소');

    expect(location()).toBe(TARGET);
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  it('뒤로 가기: 다른 데이터셋이면 탭이 같아도 묻는다', async () => {
    const { user, location } = await openDetail('info');
    await editInfo(user);

    leaveTo('/data/datasets/2');
    await answer(user, '취소');

    expect(location()).toBe(`${TARGET}?tab=info`);
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
  });

  const CLONE_NOTICE = '데이터셋은 이미 복제되었습니다.';
  const COPY_PATH = '/data/datasets/2';

  /** 복제 성공 응답(새 데이터셋 2)을 깔고 정보 탭을 연다 — 복제본으로 옮긴 뒤를 보려고 2번 조회도 둔다 */
  async function openInfoForClone(handlers: RequestHandler[] = []) {
    const copy = createDatasetDetail({ id: 2, name: '테스트 데이터셋_copy', tableName: 'test_dataset_copy' });
    const clone = captureRequests('post', '/datasets/1/clone', () => HttpResponse.json(copy));
    const view = renderScreen(
      <>
        <Routes>
          <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
        </Routes>
        <Link to={COPY_PATH}>사본 링크</Link>
      </>,
      {
        path: TARGET,
        handlers: [...handlers, clone.handler, ...datasetDetailHandlers(1), ...datasetDetailHandlers(2, { detail: copy }), ...dataBaseHandlers()],
      },
    );
    await waitForHeading();
    return view;
  }
  type View = Awaited<ReturnType<typeof openInfoForClone>>;

  /** 「수정」으로 설명을 고치고 저장하지 않는다 */
  async function editInfo(user: View['user']) {
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), '저장 안 한 설명');
  }

  /** 복제 대화상자를 열어 기본값 그대로 복제한다 */
  async function cloneNow(user: View['user']) {
    await user.click(screen.getByRole('button', { name: '복제' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '복제' }));
  }

  /** 이탈 확인 창에서 고른 버튼을 누르고 창이 닫힐 때까지 기다린다 */
  async function answer(user: View['user'], name: '취소' | '이탈') {
    const dialog = await findGuardDialog();
    await user.click(within(dialog).getByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  }

  const noticeGone = () => waitFor(() => expect(screen.queryByText(CLONE_NOTICE)).not.toBeInTheDocument());

  it('복제 뒤 확인 창에서 「취소」하면 편집이 남고 복제본을 알린다', async () => {
    const { user, location } = await openInfoForClone();
    await editInfo(user);
    await cloneNow(user);

    await findGuardDialog();
    expect(location()).toBe(TARGET);
    await answer(user, '취소');

    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
    expect(location()).toBe(TARGET);
    expect(await screen.findByText(CLONE_NOTICE)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '복제본 보기' })).toBeInTheDocument();
  });

  it('확인 창이 떠 있는 동안 저장이 끝나면 「취소」 안내에 변경을 정리하라는 말이 없고, 「복제본 보기」가 바로 옮긴다', async () => {
    const gate = createGate();
    const save = captureRequests('put', '/datasets/1', async () => {
      await gate.promise;
      return HttpResponse.json({});
    });
    const { user, location } = await openInfoForClone([save.handler]);
    await editInfo(user);
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(save.calls).toHaveLength(1));
    await cloneNow(user);
    await findGuardDialog();

    gate.release();
    await screen.findByText('데이터셋 정보가 업데이트되었습니다.');
    await answer(user, '취소');

    // 글 전체가 같아야 찾는다 — 뒤에 변경을 정리하라는 말이 붙으면 실패한다
    expect(await screen.findByText(CLONE_NOTICE)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '복제본 보기' }));
    await waitFor(() => expect(location()).toBe(COPY_PATH));
  });

  it('「복제본 보기」도 확인하고, 또 「취소」하면 안내가 다시 뜨며 「이탈」하면 복제본으로 간다', async () => {
    const { user, location } = await openInfoForClone();
    await editInfo(user);
    await cloneNow(user);
    await answer(user, '취소');

    await user.click(await screen.findByRole('button', { name: '복제본 보기' }));
    await findGuardDialog();
    expect(location()).toBe(TARGET);
    await answer(user, '취소');

    // sonner 는 action 을 누른 토스트를 200ms 뒤 지운다 — 다시 띄운 안내까지 지워지지 않는지 그 뒤에 본다
    await sleep(400);
    expect(screen.getByText(CLONE_NOTICE)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '복제본 보기' }));
    await answer(user, '이탈');

    await waitFor(() => expect(location()).toBe(COPY_PATH));
    await noticeGone();
  });

  it('안내를 치운 뒤 다른 이탈을 「취소」해도 안내가 다시 뜨지 않는다', async () => {
    const { user } = await openInfoForClone();
    await editInfo(user);
    await cloneNow(user);
    await answer(user, '취소');
    await screen.findByText(CLONE_NOTICE);
    await user.click(screen.getByRole('button', { name: '알림 닫기' }));
    await noticeGone();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await answer(user, '취소');

    await sleep(100);
    expect(screen.queryByText(CLONE_NOTICE)).not.toBeInTheDocument();
  });

  it('안내가 남은 채 다른 데이터셋으로 옮기면 옛 안내를 치운다', async () => {
    const { user, location } = await openInfoForClone();
    await editInfo(user);
    await cloneNow(user);
    await answer(user, '취소');
    await screen.findByText(CLONE_NOTICE);

    await user.click(screen.getByRole('link', { name: '사본 링크' }));
    await answer(user, '이탈');

    await waitFor(() => expect(location()).toBe(COPY_PATH));
    await noticeGone();
  });

  it('복제 뒤 확인 창에서 바로 「이탈」하면 안내 없이 복제본으로 간다', async () => {
    const { user, location } = await openInfoForClone();
    await editInfo(user);
    await cloneNow(user);
    await answer(user, '이탈');

    await waitFor(() => expect(location()).toBe(COPY_PATH));
    expect(screen.queryByText(CLONE_NOTICE)).not.toBeInTheDocument();
  });

  it('미저장 편집이 없으면 확인 없이 복제본으로 간다', async () => {
    const { user, location } = await openInfoForClone();
    await cloneNow(user);

    await waitFor(() => expect(location()).toBe(COPY_PATH));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByText(CLONE_NOTICE)).not.toBeInTheDocument();
  });

  it('복제와 상관없는 이탈을 「취소」하면 복제 안내가 뜨지 않는다', async () => {
    const { user } = await openInfoForClone();
    await editInfo(user);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await answer(user, '취소');

    await expectNoToast();
  });
});

/**
 * 상세 화면은 데이터셋이 바뀌어도 언마운트되지 않는다 — 앞 데이터셋의 늦은 복제 응답·복제 창·수정 상태가 다음 화면에 작용하면 안 된다 (WD-1862).
 */
describe('데이터셋 상세 — 늦은 복제 응답과 앞 데이터셋의 상태 (WD-1862)', () => {
  const COPY_NAME = '테스트 데이터셋_copy';
  const LEFT_NOTICE = `'${COPY_NAME}' 데이터셋이 복제되었습니다.`;

  /**
   * 1번(원본) 상세를 올린다 — 2번은 사본, 3번은 옮겨 갈 다른 데이터셋. 복제 응답은 gate 를 풀 때까지 붙잡는다.
   * cached3 이면 3번에서 시작해 1번으로 옮겨, 3번 조회가 캐시된 상태로 만든다.
   */
  async function open({ cached3 = false, respond }: { cached3?: boolean; respond?: () => Response } = {}) {
    const copy = createDatasetDetail({ id: 2, name: COPY_NAME, tableName: 'test_dataset_copy' });
    const other = createDatasetDetail({ id: 3, name: '다른 데이터셋 3', tableName: 'other_table' });
    const gate = createGate();
    const clone = captureRequests('post', '/datasets/1/clone', async () => {
      await gate.promise;
      return respond ? respond() : HttpResponse.json(copy);
    });
    const view = renderScreen(
      <>
        <Routes>
          <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
          <Route path="/data/datasets" element={<p>목록 화면</p>} />
        </Routes>
        <Link to="/data/datasets/1">원본 링크</Link>
        <Link to="/data/datasets/3">다른 데이터셋</Link>
        <Link to="/data/datasets">목록 링크</Link>
        <Link to="/data/datasets/2">사본 링크</Link>
      </>,
      {
        path: cached3 ? '/data/datasets/3' : '/data/datasets/1',
        handlers: [
          clone.handler,
          ...datasetDetailHandlers(1),
          ...datasetDetailHandlers(2, { detail: copy }),
          ...datasetDetailHandlers(3, { detail: other }),
          ...dataBaseHandlers(),
        ],
      },
    );
    if (cached3) {
      await waitForHeading('다른 데이터셋 3');
      go('원본 링크');
    }
    await waitForHeading();
    return { ...view, gate, clone };
  }

  /** 복제 창이 열려 있어도 옮기도록 fireEvent 로 링크를 누른다 */
  const go = (name: '원본 링크' | '다른 데이터셋' | '목록 링크' | '사본 링크') => fireEvent.click(screen.getByText(name));
  const nameInput = () => screen.getByLabelText(/데이터셋 이름/);

  /** 「복제」로 창을 연다 */
  async function openDialog() {
    fireEvent.click(await screen.findByRole('button', { name: '복제' }));
    return screen.findByRole('dialog');
  }
  /** 창의 「복제」로 보내고 요청이 붙잡힐 때까지 기다린다 */
  async function submit(calls: unknown[]) {
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '복제' }));
    await waitFor(() => expect(calls).toHaveLength(1));
  }
  const closeDialog = async (user: ReturnType<typeof renderDetail>['user']) => {
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  };
  const shortcut = () => screen.findByRole('button', { name: '복제본 보기' });
  /** 서버가 복제를 거절하는 응답 */
  const conflict = () => HttpResponse.json({ message: '이미 있는 테이블명입니다' }, { status: 409 });

  it('복제 중 목록으로 떠나면 화면이 그대로이고 바로가기로 복제본에 간다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('목록 링크');
    await screen.findByText('목록 화면');

    gate.release();

    const button = await shortcut();
    expect(screen.getByText(LEFT_NOTICE)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets');
    await user.click(button);
    await waitFor(() => expect(location()).toBe('/data/datasets/2'));
  });

  it('복제 중 다른 데이터셋으로 떠나면 그곳에서 연 복제 창과 친 값이 남는다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('다른 데이터셋');
    await waitForHeading('다른 데이터셋 3');
    await openDialog();
    await fill(user, nameInput(), '치던 이름');

    gate.release();

    expect(await screen.findByText(LEFT_NOTICE)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/3');
    expect(nameInput()).toHaveValue('치던 이름');
  });

  it('바로가기는 미저장 편집을 먼저 확인하고 「취소」하면 편집과 바로가기가 남는다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('다른 데이터셋');
    await waitForHeading('다른 데이터셋 3');
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), '저장 안 한 설명');
    gate.release();

    await user.click(await shortcut());
    const dialog = await findGuardDialog();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // sonner 는 action 을 누른 토스트를 200ms 뒤 지운다 — 그 뒤에도 남는지 본다
    await sleep(400);
    expect(screen.getByLabelText('설명')).toHaveValue('저장 안 한 설명');
    expect(location()).toBe('/data/datasets/3');

    await user.click(screen.getByRole('button', { name: '복제본 보기' }));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/data/datasets/2'));
    await waitFor(() => expect(screen.queryByRole('button', { name: '복제본 보기' })).not.toBeInTheDocument());
  });

  it('바로가기는 닫을 때까지 남고 복제본 화면에 오면 사라진다', async () => {
    const success = vi.spyOn(toast, 'success');
    const { location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('목록 링크');
    await screen.findByText('목록 화면');

    gate.release();

    await shortcut();
    expect(success).toHaveBeenCalledWith(LEFT_NOTICE, expect.objectContaining({ duration: Infinity, closeButton: true }));
    success.mockRestore();

    // 바로가기가 아닌 길로 복제본에 온다
    go('사본 링크');
    await waitFor(() => expect(location()).toBe('/data/datasets/2'));
    await waitFor(() => expect(screen.queryByRole('button', { name: '복제본 보기' })).not.toBeInTheDocument());
  });

  it('창만 닫고 원본에 남아 있으면 응답 뒤 복제본으로 간다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    await closeDialog(user);

    gate.release();

    await waitFor(() => expect(location()).toBe('/data/datasets/2'));
    expect(screen.queryByRole('button', { name: '복제본 보기' })).not.toBeInTheDocument();
  });

  it('원본을 떠났다 돌아오면 응답이 와도 옮기지 않고 바로가기만 띄운다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('다른 데이터셋');
    await waitForHeading('다른 데이터셋 3');
    go('원본 링크');
    await waitForHeading();
    await openDialog();
    await fill(user, nameInput(), '치던 이름');

    gate.release();

    expect(await screen.findByText('복제본 보기')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/1');
    expect(nameInput()).toHaveValue('치던 이름');
  });

  it('응답을 기다리는 중 다시 열면 진행 중인 폼이 보이고 다시 보내지 않는다', async () => {
    const { user, location, gate, clone } = await open();
    await openDialog();
    await fill(user, nameInput(), '기다리는 이름');
    await submit(clone.calls);
    await closeDialog(user);

    const dialog = await openDialog();

    expect(nameInput()).toHaveValue('기다리는 이름');
    fireEvent.click(within(dialog).getByRole('button', { name: /복제 중/ }));
    await expectNoRequest(() => clone.calls.slice(1));
    gate.release();
    await waitFor(() => expect(location()).toBe('/data/datasets/2'));
  });

  it('복제 창은 다시 열 때마다 기본값이다', async () => {
    const { user } = await open();
    await openDialog();
    await fill(user, nameInput(), '버릴 이름');
    await closeDialog(user);

    await openDialog();

    expect(nameInput()).toHaveValue(COPY_NAME);
  });

  it('복제 창을 연 채 다른 데이터셋으로 옮기면 창이 닫히고, 다시 열면 그 데이터셋의 기본값이다', async () => {
    await open();
    await openDialog();

    go('다른 데이터셋');
    await waitForHeading('다른 데이터셋 3');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await openDialog();
    expect(nameInput()).toHaveValue('다른 데이터셋 3_copy');
    expect(screen.getByLabelText(/테이블 이름/)).toHaveValue('other_table_copy');
  });

  it('복제에 실패하면 창과 친 값이 남는다', async () => {
    const { user, gate, clone } = await open({ respond: conflict });
    await openDialog();
    await fill(user, nameInput(), '겹치는 이름');
    await submit(clone.calls);

    gate.release();

    expect(await screen.findByText('이미 있는 테이블명입니다')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('겹치는 이름');
  });

  it('복제 중 다른 데이터셋으로 떠난 뒤 실패하면 그곳의 복제 창을 연 채여도 원본 이름으로 알린다 (WD-1894)', async () => {
    const { user, gate, clone } = await open({ respond: conflict });
    await openDialog();
    await submit(clone.calls);
    go('다른 데이터셋');
    await waitForHeading('다른 데이터셋 3');
    await openDialog();
    await fill(user, nameInput(), '치던 이름');

    gate.release();

    expect(
      await screen.findByText('데이터셋 「테스트 데이터셋」 복제에 실패했습니다 — 사유: 이미 있는 테이블명입니다'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('치던 이름');
  });

  it('복제 중 목록으로 떠난 뒤 서버 사유 없이 실패하면 원본 이름만 알린다 (WD-1894)', async () => {
    const { gate, clone } = await open({ respond: () => HttpResponse.error() });
    await openDialog();
    await submit(clone.calls);
    go('목록 링크');
    await screen.findByText('목록 화면');

    gate.release();

    expect(await screen.findByText('데이터셋 「테스트 데이터셋」 복제에 실패했습니다.')).toBeInTheDocument();
  });

  it('창을 닫은 사이 실패하면 다시 열 때 친 값이 남고, 그 뒤로는 다시 기본값이다', async () => {
    const { user, gate, clone } = await open({ respond: conflict });
    await openDialog();
    await fill(user, nameInput(), '겹치는 이름');
    await submit(clone.calls);
    await closeDialog(user);
    gate.release();
    await screen.findByText('이미 있는 테이블명입니다');

    await openDialog();
    expect(nameInput()).toHaveValue('겹치는 이름');

    await closeDialog(user);
    await openDialog();
    expect(nameInput()).toHaveValue(COPY_NAME);
  });

  it('응답보다 먼저 복제본에 와 있으면 바로가기 없이 알리기만 한다', async () => {
    const { location, gate, clone } = await open();
    await openDialog();
    await submit(clone.calls);
    go('사본 링크');
    await waitForHeading(COPY_NAME);

    gate.release();

    expect(await screen.findByText(LEFT_NOTICE)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/2');
    expect(screen.queryByRole('button', { name: '복제본 보기' })).not.toBeInTheDocument();
  });

  it('정보 탭을 수정하다 「이탈」로 다른 데이터셋에 가면 보기 상태다', async () => {
    const { user } = await open({ cached3: true });
    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), '저장 안 한 설명');

    go('다른 데이터셋');
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));

    await waitForHeading('다른 데이터셋 3');
    expect(screen.getByRole('button', { name: '수정' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
  });
});

/**
 * 상세 화면은 데이터셋이 바뀌어도 언마운트되지 않는다 — 앞 데이터셋에서 고른 행·연 창·고친 선택이 다음 데이터셋에 작용하면 안 된다 (WD-1893).
 * 두 데이터셋의 조회가 캐시돼 있어야 스켈레톤 없이 곧바로 그려져 결함이 드러난다.
 */
describe('데이터셋 상세 — 옮긴 뒤 앞 데이터셋의 상태 (WD-1893)', () => {
  const OTHER_NAME = '다른 데이터셋 3';
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = stubVirtualizerSize();
  });
  afterEach(() => restoreSize());

  /**
   * 1번과 3번 상세를 오갈 수 있게 올린다 — 3번에서 시작해 조회를 캐시에 올린 뒤 1번으로 옮긴 상태를 돌려준다.
   * ready 는 화면마다 그 탭의 내용이 그려졌는지 기다린다(캐시에 올리려면 3번에서도 기다려야 한다).
   */
  async function open({
    tab,
    detail = {},
    handlers = [],
    permissions,
    auth,
    ready,
  }: {
    /** 본인 항목 판정처럼 로그인 사용자가 필요한 시험만 준다 */
    auth?: NonNullable<Parameters<typeof renderScreen>[1]>['auth'];
    tab?: string;
    /** 두 데이터셋 상세에 똑같이 덮어쓸 값 */
    detail?: Parameters<typeof createDatasetDetail>[0];
    handlers?: RequestHandler[];
    permissions?: string[];
    ready?: () => Promise<unknown>;
  } = {}) {
    const query = tab ? `?tab=${tab}` : '';
    const view = renderScreen(
      <>
        <Routes>
          <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
          {/* 떠난 곳의 자리표시 — 목록·쿼리·차트로 가는 이동이 「맞는 route 없음」 경고를 내지 않게 한다 */}
          <Route path="/data/datasets" element={<p>목록 화면</p>} />
          <Route path="/analytics/*" element={<p>분석 화면</p>} />
          <Route path="/pipelines/*" element={<p>파이프라인 화면</p>} />
        </Routes>
        <Link to={`/data/datasets/1${query}`}>원본 링크</Link>
        <Link to={`/data/datasets/3${query}`}>다른 데이터셋</Link>
      </>,
      {
        path: `/data/datasets/3${query}`,
        auth,
        handlers: [
          ...handlers,
          ...datasetDetailHandlers(1, { detail: createDatasetDetail({ ...detail, id: 1 }) }),
          ...datasetDetailHandlers(3, {
            detail: createDatasetDetail({ ...detail, id: 3, name: OTHER_NAME, tableName: 'other_table' }),
          }),
          ...dataBaseHandlers({ permissions }),
        ],
      },
    );
    await arrived(OTHER_NAME);
    await ready?.();
    await go('원본 링크');
    await ready?.();
    return view;
  }

  /** 창이 열려 있으면 제목이 접근성 트리에서 가려지므로 가려진 것도 찾는다 */
  const arrived = (name: string) => screen.findByRole('heading', { name, hidden: true });
  /** 창이 열려 있어도 옮기도록 fireEvent 로 링크를 누르고 옮긴 화면의 제목을 기다린다 */
  async function go(link: '원본 링크' | '다른 데이터셋') {
    fireEvent.click(screen.getByText(link));
    await arrived(link === '원본 링크' ? '테스트 데이터셋' : OTHER_NAME);
  }

  /** 데이터 탭의 행이 그려졌는지 */
  const rowsRendered = () => screen.findByRole('checkbox', { name: '행 1 선택', hidden: true });

  it('데이터 탭에서 고른 행은 다른 데이터셋으로 옮기면 풀린다', async () => {
    const { user } = await open({ tab: 'data', ready: rowsRendered });
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    expect(await screen.findByText('1개 행 선택됨')).toBeInTheDocument();

    await go('다른 데이터셋');

    await rowsRendered();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    expect(screen.queryByText(/개 행 선택됨/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
  });

  it('행 수정 창을 연 채 다른 데이터셋으로 옮기면 창이 닫힌다', async () => {
    const { user } = await open({ tab: 'data', ready: rowsRendered });
    await user.click(await screen.findByRole('button', { name: '행 1 수정' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await go('다른 데이터셋');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('보안 등급 창을 연 채 등급이 같은 데이터셋으로 옮기면 닫히고, 돌아와도 열리지 않는다', async () => {
    const { user } = await open({
      detail: { securityLevel: createLevelSummary('내부') },
      permissions: [...DATASET_WRITE_PERMISSIONS, 'dataset:classify'],
      handlers: securityLevelHandlers(),
    });
    const openLevelDialog = async () => {
      await user.click(await screen.findByRole('button', { name: '보안 등급 변경' }));
      return screen.findByRole('dialog');
    };
    await openLevelDialog();
    await user.click(await screen.findByRole('radio', { name: '민감' }));

    await go('다른 데이터셋');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await go('원본 링크');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await openLevelDialog();
    expect(await screen.findByRole('radio', { name: '내부 (현재)' })).toBeChecked();
  });

  it('검색 탭에서 바꾼 필드 선택은 다른 데이터셋으로 옮기면 남지 않는다', async () => {
    const saved = createSearchIndexStatus({ enabled: true, fields: ['name'], status: 'IDLE', indexedRows: 2, totalRows: 2 });
    const nameField = () => screen.findByRole('checkbox', { name: '이름' });
    const { user } = await open({
      tab: 'search',
      handlers: [1, 3].map((id) => http.get(`${API}/datasets/${id}/search-index`, () => HttpResponse.json(saved))),
      ready: nameField,
    });
    await user.click(await nameField());
    expect(await nameField()).not.toBeChecked();

    await go('다른 데이터셋');

    expect(await nameField()).toBeChecked();
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
  });

  it('필드 탭에서 연 「필드 추가」 창은 다른 데이터셋으로 옮기면 닫힌다', async () => {
    const addButton = () => screen.findByRole('button', { name: '필드 추가', hidden: true });
    const { user } = await open({ tab: 'columns', ready: addButton });
    await user.click(await addButton());
    expect(await screen.findByRole('dialog')).toBeInTheDocument();

    await go('다른 데이터셋');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  /** 태그 입력 칸을 돌려준다 — 팝오버가 이미 열려 있으면 그대로 쓴다(트리거를 다시 누르면 닫힌다) */
  const tagInputOf = async (user: ReturnType<typeof renderDetail>['user']) =>
    screen.queryByPlaceholderText('태그 입력...') ?? openTagInput(user);

  it('치던 태그 글자와 팝오버는 다른 데이터셋으로 옮기면 남지 않는다', async () => {
    const { user } = await open();
    fireEvent.change(await openTagInput(user), { target: { value: '치던태그' } });

    await go('다른 데이터셋');

    expect(screen.queryByPlaceholderText('태그 입력...')).not.toBeInTheDocument();
    expect(await openTagInput(user)).toHaveValue('');
  });

  /** 쿼리 화면에 넣을 SQL 의 방언을 정하는 스키마 조회를 붙잡는다 — release 로 늦은 응답을 흉내낸다 */
  function holdSchema() {
    const gate = createGate();
    const request = captureRequests('get', '/analytics/queries/schema', async () => {
      await gate.promise;
      return HttpResponse.json({ tables: [], dialect: 'POSTGRESQL' });
    });
    return { ...request, release: gate.release };
  }

  /** 바로가기를 누르고 스키마 요청이 나간 것까지 확인한다 */
  async function pressShortcut(user: ReturnType<typeof renderDetail>['user'], name: string, calls: unknown[]) {
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(calls).toHaveLength(1));
  }

  /** 붙잡은 응답을 풀고, 그 뒤의 처리(이동)가 일어날 시간을 흘려보낸다 */
  async function releaseAndSettle(release: () => void, queryClient: ReturnType<typeof renderDetail>['queryClient']) {
    release();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await act(() => sleep(100));
  }

  it.each(['쿼리 작성', '차트 만들기'])('「%s」을 누르고 다른 데이터셋으로 옮기면 응답이 와도 화면이 바뀌지 않는다', async (name) => {
    const schema = holdSchema();
    const { user, location, queryClient } = await open({ handlers: [schema.handler] });
    await pressShortcut(user, name, schema.calls);

    await go('다른 데이터셋');
    await releaseAndSettle(schema.release, queryClient);

    expect(location()).toBe('/data/datasets/3');
  });

  it('「쿼리 작성」을 누르고 떠났다 돌아오면 응답이 와도 옮기지 않는다', async () => {
    const schema = holdSchema();
    const { user, location, queryClient } = await open({ handlers: [schema.handler] });
    await pressShortcut(user, '쿼리 작성', schema.calls);

    await go('다른 데이터셋');
    await go('원본 링크');
    await releaseAndSettle(schema.release, queryClient);

    expect(location()).toBe('/data/datasets/1');
  });

  it('「쿼리 작성」을 누르고 목록으로 떠나면 응답이 와도 목록에 남는다', async () => {
    const schema = holdSchema();
    const { user, location, queryClient } = await open({ handlers: [schema.handler] });
    await pressShortcut(user, '쿼리 작성', schema.calls);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByText('목록 화면')).toBeInTheDocument();
    await releaseAndSettle(schema.release, queryClient);

    expect(location()).toBe('/data/datasets');
  });

  it('「쿼리 작성」을 누르고 같은 데이터셋의 다른 탭으로 바꿔도 쿼리 화면으로 간다', async () => {
    const schema = holdSchema();
    const { user, location } = await open({ handlers: [schema.handler] });
    await pressShortcut(user, '쿼리 작성', schema.calls);

    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(location()).toBe('/data/datasets/1?tab=columns'));
    schema.release();

    await waitFor(() => expect(location()).toMatch(/^\/analytics\/queries\/new\?datasetId=1&sql=/));
  });

  it('태그를 지우고 옮긴 뒤 「되돌리기」를 누르면 지웠던 데이터셋에 돌아간다', async () => {
    const added = () => HttpResponse.json({ id: 1, tags: ['테스트', '샘플'] });
    const del = captureRequests('delete', `/datasets/1/tags/${encodeURIComponent('샘플')}`, () => new Response(null, { status: 204 }));
    const post1 = captureRequests('post', '/datasets/1/tags', added);
    const post3 = captureRequests('post', '/datasets/3/tags', added);
    // 지운 뒤의 다시 읽기에는 그 태그가 없어야 한다 — 있으면 되돌릴 것이 없어 보내지 않는다 (WD-1778)
    const detail1 = http.get(API + '/datasets/1', () =>
      HttpResponse.json(createDatasetDetail({ id: 1, tags: del.calls.length ? ['테스트'] : ['테스트', '샘플'] })),
    );
    const { user } = await open({ handlers: [del.handler, post1.handler, post3.handler, detail1] });
    await user.click(screen.getByRole('button', { name: '샘플 태그 제거' }));
    expect(await screen.findByText('태그 "샘플" 제거')).toBeInTheDocument();

    await go('다른 데이터셋');
    await user.click(screen.getByRole('button', { name: '되돌리기' }));

    expect(await screen.findByText('태그 "샘플" 되돌림')).toBeInTheDocument();
    expect(post1.calls).toHaveLength(1);
    expect(post3.calls).toHaveLength(0);
  });

  it('앞 데이터셋의 태그 추가가 도는 중에도 옮긴 데이터셋에 태그를 추가할 수 있고, 늦은 응답이 치던 글자를 지우지 않는다', async () => {
    const gate = createGate();
    const post1 = captureRequests('post', '/datasets/1/tags', async () => {
      await gate.promise;
      return HttpResponse.json({ id: 1, tags: ['테스트', '샘플', '같은태그'] });
    });
    const post3 = captureRequests('post', '/datasets/3/tags', () => HttpResponse.json({ id: 3, tags: ['같은태그'] }));
    const { user } = await open({ handlers: [post1.handler, post3.handler] });
    // 두 데이터셋에서 같은 글자를 친다 — 늦은 응답은 「보낸 뒤 글자가 그대로인가」로 칸을 비우므로 다르면 결함이 드러나지 않는다
    fireEvent.change(await openTagInput(user), { target: { value: '같은태그' } });
    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post1.calls).toHaveLength(1));

    await go('다른 데이터셋');
    const input = await tagInputOf(user);
    fireEvent.change(input, { target: { value: '같은태그' } });
    expect(screen.getByRole('button', { name: '추가' })).toBeEnabled();

    gate.release();
    expect(await screen.findByText('태그 "같은태그" 추가')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('태그 입력...')).toHaveValue('같은태그');

    await user.click(screen.getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post3.calls).toHaveLength(1));
    expect(post3.calls[0].body).toEqual({ tagName: '같은태그' });
  });

  /**
   * 보안 탭에서 본인 항목을 제거하는 요청을 붙잡은 채 올린다 — 응답(release) 뒤 1번은 숨김 데이터셋처럼 404 다.
   * 확인 창의 「제거」까지 누른 상태를 돌려준다.
   */
  async function pressSelfRemoval() {
    const gate = createGate();
    const me = createAdminUserDetail();
    let removed = false;
    const del = captureRequests('delete', '/datasets/1/access-grants/21', async () => {
      await gate.promise;
      removed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const hidden = http.get(`${API}/datasets/1`, () =>
      removed ? HttpResponse.json({ message: 'not found' }, { status: 404 }) : undefined,
    );
    const grants = [1, 3].map((id) =>
      http.get(`${API}/datasets/${id}/access-grants`, () =>
        HttpResponse.json([
          { id: id === 1 ? 21 : 41, type: 'USER', subjectId: me.id, subjectName: me.name, grantedByName: '관리자', grantedAt: '2026-10-07T10:00:00' },
          { id: id === 1 ? 22 : 42, type: 'ROLE', subjectId: 5, subjectName: '인사팀', grantedByName: '관리자', grantedAt: '2026-10-07T10:00:00' },
        ]),
      ),
    );
    const view = await open({
      tab: 'security',
      detail: { securityLevel: createLevelSummary('기밀') },
      permissions: ['dataset:read', 'dataset:grant'],
      auth: { user: createUser({ id: me.id, name: me.name }) },
      handlers: [del.handler, hidden, ...grants, ...securityLevelHandlers()],
      ready: () => screen.findByRole('button', { name: `${me.name} 제거` }),
    });
    await view.user.click(screen.getByRole('button', { name: `${me.name} 제거` }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '제거' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    return { ...view, release: gate.release };
  }

  const LOST_ACCESS_TOAST = '더 이상 이 데이터셋에 접근할 수 없습니다';

  it('보안 탭에서 본인을 제거하고 다른 데이터셋으로 옮기면 늦은 응답은 안내만 하고 화면을 옮기지 않는다', async () => {
    const { location, queryClient, release } = await pressSelfRemoval();

    await go('다른 데이터셋');
    release();

    expect(await screen.findByText(LOST_ACCESS_TOAST, { exact: false })).toBeInTheDocument();
    await act(() => sleep(100));
    expect(location()).toBe('/data/datasets/3?tab=security');
    // 접근을 잃은 1번의 캐시는 바로 지운다 — 다시 방문할 때 낡은 상세가 잠깐 보이지 않게
    expect(queryClient.getQueryData(datasetDetailKey(1))).toBeUndefined();
  });

  it('보안 탭에서 본인을 제거하고 같은 데이터셋의 다른 탭으로 바꿔도 목록으로 가고 캐시를 지운다', async () => {
    const { user, location, queryClient, release } = await pressSelfRemoval();

    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(location()).toBe('/data/datasets/1?tab=columns'));
    release();

    await waitFor(() => expect(location()).toBe('/data/datasets'));
    expect(await screen.findByText(LOST_ACCESS_TOAST, { exact: false })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryData(datasetDetailKey(1))).toBeUndefined());
    // 마운트된 상세를 지우면 404 로 다시 조회해 이 토스트가 뜬다
    await act(() => sleep(200));
    expect(screen.queryByText('데이터셋을 찾을 수 없습니다.')).not.toBeInTheDocument();
  });

  it.each([
    { result: '성공', status: 200, body: { deletedCount: 1 }, message: '1개 행이 삭제되었습니다.' },
    { result: '실패', status: 409, body: { message: '서버가 거부한 이유' }, message: '서버가 거부한 이유' },
  ])('행 삭제가 도는 중에 다른 데이터셋으로 옮겨도 $result 안내가 뜬다', async ({ status, body, message }) => {
    const gate = createGate();
    const del = captureRequests('post', '/datasets/1/data/delete', async () => {
      await gate.promise;
      return HttpResponse.json(body, { status });
    });
    const { user } = await open({
      tab: 'data',
      permissions: [...DATASET_WRITE_PERMISSIONS, 'data:delete'],
      handlers: [del.handler],
      ready: rowsRendered,
    });
    await user.click(screen.getByRole('checkbox', { name: '행 1 선택' }));
    await user.click(await screen.findByRole('button', { name: '삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));

    await go('다른 데이터셋');
    gate.release();

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('다시 색인이 도는 중에 다른 데이터셋으로 옮겨도 실패 안내가 뜬다', async () => {
    const gate = createGate();
    const saved = createSearchIndexStatus({ enabled: true, fields: ['name'], status: 'IDLE', indexedRows: 2, totalRows: 2 });
    const reindex = captureRequests('post', '/datasets/1/search-index/reindex', async () => {
      await gate.promise;
      return HttpResponse.json({ message: '색인을 시작할 수 없습니다' }, { status: 409 });
    });
    const { user } = await open({
      tab: 'search',
      handlers: [
        reindex.handler,
        ...[1, 3].map((id) => http.get(`${API}/datasets/${id}/search-index`, () => HttpResponse.json(saved))),
      ],
      ready: () => screen.findByRole('button', { name: '다시 색인' }),
    });
    await user.click(screen.getByRole('button', { name: '다시 색인' }));
    await waitFor(() => expect(reindex.calls).toHaveLength(1));

    await go('다른 데이터셋');
    gate.release();

    expect(await screen.findByText('색인을 시작할 수 없습니다')).toBeInTheDocument();
  });

  it('API 가져오기 만들기가 도는 중에 다른 데이터셋으로 옮기면 안내만 하고 파이프라인 화면으로 옮기지 않는다', async () => {
    const gate = createGate();
    const create = captureRequests('post', '/datasets/1/api-import', async () => {
      await gate.promise;
      return HttpResponse.json({ pipelineId: 11, triggerId: null, executionId: null });
    });
    const { user, location } = await open({ tab: 'data', handlers: [create.handler], ready: rowsRendered });
    await user.click(screen.getByRole('button', { name: /API 가져오기/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByPlaceholderText(API_FULL_URL_PLACEHOLDER));
    await user.paste('https://api.example.com/v1/data');
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(await within(dialog).findByRole('button', { name: '매핑 추가' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(await within(dialog).findByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));

    await go('다른 데이터셋');
    gate.release();

    expect(await screen.findByText('API 임포트 파이프라인이 생성되었습니다.')).toBeInTheDocument();
    await act(() => sleep(100));
    expect(location()).toBe('/data/datasets/3?tab=data');
  });

  it('API 가져오기 만들기가 도는 중에 창을 닫고 다시 열면, 늦은 응답이 새 창과 친 값을 지우지 않는다', async () => {
    const gate = createGate();
    const create = captureRequests('post', '/datasets/1/api-import', async () => {
      await gate.promise;
      return HttpResponse.json({ pipelineId: 11, triggerId: null, executionId: null });
    });
    const { user, location } = await open({ tab: 'data', handlers: [create.handler], ready: rowsRendered });
    await user.click(screen.getByRole('button', { name: /API 가져오기/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByPlaceholderText(API_FULL_URL_PLACEHOLDER));
    await user.paste('https://api.example.com/v1/data');
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(await within(dialog).findByRole('button', { name: '매핑 추가' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(within(dialog).getByRole('button', { name: '다음' }));
    await user.click(await within(dialog).findByRole('button', { name: '완료' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /API 가져오기/ }));
    const reopened = await screen.findByRole('dialog');
    await user.click(within(reopened).getByPlaceholderText(API_FULL_URL_PLACEHOLDER));
    await user.paste('https://api.example.com/v2/next');
    gate.release();

    expect(await screen.findByText('API 임포트 파이프라인이 생성되었습니다.')).toBeInTheDocument();
    await act(() => sleep(100));
    expect(within(screen.getByRole('dialog')).getByPlaceholderText(API_FULL_URL_PLACEHOLDER)).toHaveValue('https://api.example.com/v2/next');
    expect(location()).toBe('/data/datasets/1?tab=data');
  });

  it('「상태 변경」 팝오버는 다른 데이터셋으로 옮기면 닫히고, 앞 데이터셋의 늦은 응답이 새로 연 팝오버를 닫지 않는다', async () => {
    const gate = createGate();
    const save = captureRequests('put', '/datasets/1/status', async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 204 });
    });
    const { user } = await open({ handlers: [save.handler] });
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    await fill(user, await screen.findByRole('textbox', { name: '상태 노트' }), '원본 노트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(save.calls).toHaveLength(1));

    await go('다른 데이터셋');
    await waitFor(() => expect(screen.queryByText('데이터셋 상태 변경')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '상태 변경' }));
    const note = await screen.findByRole('textbox', { name: '상태 노트' });
    expect(note).toHaveValue('');
    await fill(user, note, '옮긴 곳의 노트');
    gate.release();

    expect(await screen.findByText('상태가 변경되었습니다.')).toBeInTheDocument();
    await act(() => sleep(100));
    expect(screen.getByRole('textbox', { name: '상태 노트' })).toHaveValue('옮긴 곳의 노트');
  });

  describe('파일 임포트가 도는 중에 다른 데이터셋으로 옮기면', () => {
    const SUBJECT = "'테스트 데이터셋' 데이터셋의 파일 임포트";
    const job = (stage: string, extra: Record<string, unknown> = {}) => ({
      jobId: 'job-9', jobType: 'IMPORT', stage, progress: 50, metadata: {}, message: '', errorMessage: null, ...extra,
    });

    /** 1번 데이터셋에서 파일을 올려 「임포트」까지 누른다 — status 는 옮긴 뒤 상태 조회의 응답, gate 를 주면 업로드 응답을 붙잡는다 */
    async function startImport(status: () => Response, gate?: ReturnType<typeof createGate>) {
      const upload = captureRequests('post', '/datasets/1/imports', async () => {
        await gate?.promise;
        return HttpResponse.json({ jobId: 'job-9', status: 'PENDING' });
      });
      const preview = {
        fileHeaders: ['id', 'name'],
        sampleRows: [{ id: '1', name: '가' }],
        suggestedMappings: ['id', 'name'].map((c) => ({ fileColumn: c, datasetColumn: c, matchType: 'EXACT', confidence: 1 })),
        totalRows: 1,
      };
      const statusCalls = captureRequests('get', '/jobs/job-9/status', status);
      const view = await open({
        tab: 'data',
        handlers: [
          upload.handler,
          statusCalls.handler,
          http.post(`${API}/datasets/1/imports/preview`, () => HttpResponse.json(preview)),
          http.get(`${API}/datasets/1/imports`, () => HttpResponse.json(createPageResponse([]))),
          // 끝나지 않는 진행 스트림 — 결과는 창이 사라진 뒤의 상태 조회로만 온다
          http.get(`${API}/jobs/job-9/progress`, () =>
            new HttpResponse(
              new ReadableStream({
                start: (c) => c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(job('VALIDATING'))}\n\n`)),
              }),
              { headers: { 'Content-Type': 'text/event-stream' } },
            ),
          ),
        ],
        ready: rowsRendered,
      });
      const { user } = view;
      await user.click(screen.getByRole('button', { name: '임포트' }));
      const dialog = await screen.findByRole('dialog');
      await user.upload(dialog.querySelector('input[type="file"]') as HTMLElement, new File(['id,name\n1,가\n'], 'a.csv', { type: 'text/csv' }));
      await within(dialog).findByRole('heading', { name: '컬럼 매핑' });
      await user.click(within(dialog).getByRole('button', { name: '임포트' }));
      await waitFor(() => expect(upload.calls).toHaveLength(1));
      if (!gate) await within(dialog).findByText('검증 중…');
      return { ...view, statusCalls };
    }

    it.each([
      { title: '완료를', stage: 'COMPLETED', extra: {}, message: `${SUBJECT}가 완료되었습니다.` },
      { title: '제외된 오류 행 수를', stage: 'COMPLETED', extra: { metadata: { errorRows: 3 } }, message: `${SUBJECT}가 완료되었습니다. 오류 3행은 제외되었습니다.` },
      { title: '실패 이유를', stage: 'FAILED', extra: { errorMessage: '3행 값이 너무 깁니다' }, message: `${SUBJECT}에 실패했습니다: 3행 값이 너무 깁니다` },
    ])('$title 알리고 원래 데이터셋의 조회를 낡음으로 표시한다', async ({ stage, extra, message }) => {
      const { queryClient } = await startImport(() => HttpResponse.json(job(stage, extra)));
      await go('다른 데이터셋');
      expect(queryClient.getQueryState(datasetDetailKey(1))?.isInvalidated).toBe(false);

      expect(await screen.findByText(message, undefined, { timeout: 5000 })).toBeInTheDocument();
      expect(queryClient.getQueryState(datasetDetailKey(1))?.isInvalidated).toBe(true);
    });

    it('업로드 응답이 옮긴 뒤에 와도 결과를 알린다', async () => {
      const gate = createGate();
      await startImport(() => HttpResponse.json(job('COMPLETED')), gate);
      await go('다른 데이터셋');
      gate.release();

      expect(await screen.findByText(`${SUBJECT}가 완료되었습니다.`, undefined, { timeout: 5000 })).toBeInTheDocument();
    });

    it('상태 조회가 한 번 500 이어도 다시 물어 결과를 알린다', async () => {
      let first = true;
      const { statusCalls } = await startImport(() => {
        if (!first) return HttpResponse.json(job('COMPLETED'));
        first = false;
        return HttpResponse.json({ message: '일시 장애' }, { status: 500 });
      });
      await go('다른 데이터셋');

      expect(await screen.findByText(`${SUBJECT}가 완료되었습니다.`, undefined, { timeout: 8000 })).toBeInTheDocument();
      expect(statusCalls.calls).toHaveLength(2);
    }, 15000);
  });

  it.each([
    { title: '일부가 거부되면', status: 200, body: { targets: [{ error: '이름이 너무 깁니다' }], expiresInSeconds: 900 }, message: '1개 중 1개 업로드 실패' },
    { title: '요청이 실패하면', status: 409, body: { message: '서버가 거부한 이유' }, message: '서버가 거부한 이유' },
  ])('파일을 올리는 중에 다른 데이터셋으로 옮겨도 $title 안내가 뜬다', async ({ status, body, message }) => {
    const gate = createGate();
    const urls = captureRequests('post', '/datasets/1/objects/upload-urls', async () => {
      await gate.promise;
      return HttpResponse.json(body, { status });
    });
    const dropzone = () => screen.findByRole('button', { name: /파일·폴더를 드래그하거나 클릭하여 업로드/ });
    const { user } = await open({
      tab: 'objects',
      detail: { storageType: 'FILE' },
      handlers: [
        urls.handler,
        ...[1, 3].map((id) =>
          http.get(`${API}/datasets/${id}/objects`, () => HttpResponse.json({ objects: [], folders: [], nextToken: null, hasMore: false })),
        ),
      ],
      ready: dropzone,
    });
    await user.upload((await dropzone()).querySelector('input[type="file"]') as HTMLElement, new File(['x'], 'a.txt'));
    await waitFor(() => expect(urls.calls).toHaveLength(1));

    await go('다른 데이터셋');
    gate.release();

    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 탭 초점 가드 (WD-1902)', () => {
  it('토스트가 되돌린 초점이 누른 탭을 되돌리지 않는다 (WD-1902)', async () => {
    const { location } = renderDetail();
    await waitForHeading();
    const info = screen.getByRole('tab', { name: '정보' });
    const columns = screen.getByRole('tab', { name: '필드' });
    pressTabThenReturnFocus(screen.getByRole('button', { name: '목록으로 돌아가기' }), columns, info);
    expect(columns).toHaveAttribute('aria-selected', 'true');
    expect(columns).toHaveFocus();
    await waitFor(() => expect(location()).toMatch(/[?&]tab=columns/));
  });
});
