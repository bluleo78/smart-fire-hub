/**
 * 데이터셋 기본 정보 편집 충돌(DatasetInfoTab, WD-575) 화면 시험 (WD-1436) — E2E dataset-info-edit-conflict.spec.ts 의 앞 3건을 옮겼다.
 * 저장이 받은 updatedAt 을 expectedUpdatedAt 으로 싣고, 서버가 409 EDIT_CONFLICT 로 거부하면 충돌 안내 창이 뜨는 흐름.
 * 서버는 상태를 가진 모킹이다 — 기준이 지금 서버 값과 다르면 실제 서버처럼 409 를 돌려준다.
 * 충돌 창 진행 중 포커스 유지(WD-678) 2건은 포커스·키보드 시험이라 E2E(@input)에 남는다.
 * 정보 탭은 상세 화면 안에서 재조회(저장 뒤 updatedAt 갱신)까지 같이 봐야 해서 상세 화면 전체를 올린다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { server as mswServer } from '@/test/msw/server';
import { renderScreen } from '@/test/renderScreen';
import { findGuardDialog } from '@/test/screenAssertions';
import type { UpdateDatasetRequest } from '@/types/dataset';

import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createGate, fill } from '../../admin/adminShared.test-helpers';
import DatasetDetailPage from '../DatasetDetailPage';
import { API, captureRequests, dataBaseHandlers, datasetDetailHandlers, renderDatasetDetail } from '../dataTest.test-helpers';


/** 이름·설명을 가진 가짜 데이터셋 서버(id 1) — 요청 본문을 puts 에 쌓는다 */
function mockDatasetInfoServer() {
  let name = '테스트 데이터셋';
  let description = '처음 설명';
  // 서버처럼 마이크로초까지 둔 문자열 — 화면은 받은 값을 그대로 돌려보내야 한다
  let updatedAt = '2026-01-01T09:00:00.123456';
  let version = 0;
  const bump = () => {
    version += 1;
    updatedAt = '2026-01-01T09:00:0' + version + '.654321';
  };
  const puts: UpdateDatasetRequest[] = [];
  const handlers = [
    http.get(API + '/datasets/1', () => HttpResponse.json(createDatasetDetail({ id: 1, name, description, updatedAt }))),
    http.put(API + '/datasets/1', async ({ request }) => {
      const body = (await request.json()) as UpdateDatasetRequest;
      puts.push(body);
      if (body.expectedUpdatedAt && body.expectedUpdatedAt !== updatedAt) {
        return HttpResponse.json(
          { status: 409, code: 'EDIT_CONFLICT', message: '이 데이터셋은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
          { status: 409 },
        );
      }
      name = body.name;
      description = body.description ?? '';
      bump();
      return new HttpResponse(null, { status: 204 });
    }),
  ];
  return {
    puts,
    handlers,
    state: () => ({ name, description, updatedAt }),
    /** 다른 사용자가 먼저 데이터셋 이름을 바꿨다 */
    otherUserRenames: () => {
      name = 'A 가 바꾼 이름';
      bump();
    },
  };
}

const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

/** 기본 정보 카드의 보기 화면에서 항목 값(dd)을 찾는다 — 헤더 제목과 겹치지 않게 dt 이름으로 좁힌다 */
function infoValue(label: string): HTMLElement {
  const dt = screen.getAllByText(label, { selector: 'dt' }).find((el) => el.textContent === label);
  return dt!.parentElement!.querySelector('dd') as HTMLElement;
}

/** 상세를 올리고, 다른 사용자가 이름을 바꾼 뒤 설명만 고친 저장으로 충돌 안내 창을 띄운다 */
async function openAndStartEditing(description: string, server: ReturnType<typeof mockDatasetInfoServer>, rename: boolean) {
  const view = renderDatasetDetail(1, { handlers: [...server.handlers, ...datasetDetailHandlers(1)] });
  await waitFor(() => expect(infoValue('이름')).toHaveTextContent('테스트 데이터셋'));
  if (rename) server.otherUserRenames();
  await view.user.click(screen.getByRole('button', { name: '수정' }));
  await fill(view.user, screen.getByLabelText('설명'), description);
  return view;
}

describe('데이터셋 기본 정보 — 동시 편집 충돌 (WD-575)', () => {
  it('저장이 받은 updatedAt 을 싣고, 그사이 이름이 바뀌었으면 충돌 안내 후 다시 불러오면 최신 이름이 보인다', async () => {
    const server = mockDatasetInfoServer();
    const { user } = await openAndStartEditing('B 가 고친 설명', server, true);
    await user.click(screen.getByRole('button', { name: '저장' }));

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('데이터셋');
    expect(server.puts[0]).toMatchObject({
      name: '테스트 데이터셋',
      description: 'B 가 고친 설명',
      expectedUpdatedAt: '2026-01-01T09:00:00.123456',
    });
    // 먼저 바꾼 이름이 옛 이름으로 되돌려지지 않았다
    expect(server.state().name).toBe('A 가 바꾼 이름');
    // 충돌은 토스트(서버 문구)가 아니라 안내 창으로만 알린다 — 안내 창 문구도 「이 데이터셋은 편집을 시작한 뒤」로 시작하므로(WD-1444)
    // 창에는 없고 서버 문구에만 있는 끝 문장으로 토스트 노출을 가린다
    expect(screen.queryByText(/다시 불러온 뒤 저장하세요/)).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // 편집을 닫고 최신 내용을 보여 준다(내 변경은 버린다)
    await waitFor(() => expect(infoValue('이름')).toHaveTextContent('A 가 바꾼 이름'));
    expect(infoValue('설명')).toHaveTextContent('처음 설명');

    // 새 기준으로 다시 수정하면 통과한다
    await user.click(screen.getByRole('button', { name: '수정' }));
    expect(screen.getByRole('textbox', { name: '데이터셋 이름' })).toHaveValue('A 가 바꾼 이름');
    await fill(user, screen.getByLabelText('설명'), '다시 고친 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(await screen.findByText('데이터셋 정보가 업데이트되었습니다.')).toBeInTheDocument();
    expect(server.puts[1]).toMatchObject({
      name: 'A 가 바꾼 이름',
      description: '다시 고친 설명',
      expectedUpdatedAt: '2026-01-01T09:00:01.654321',
    });
  });

  it('「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답이 입력·캐시·새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    const server = mockDatasetInfoServer();
    const { user } = await openAndStartEditing('B 가 고친 설명', server, true);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await conflictDialog();

    const held = await reloadThenDismiss(user, dialog, API + '/datasets/1');
    await fill(user, screen.getByLabelText('설명'), '닫은 뒤 새로 친 설명');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await conflictDialog();

    await releaseHeldReload(held.release);

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByLabelText('설명')).toHaveValue('닫은 뒤 새로 친 설명');
    // 고치지 않은 칸·머리글(캐시)도 옛 값이다
    expect(screen.getByLabelText(/데이터셋 이름/)).toHaveValue('테스트 데이터셋');
    expect(screen.queryByText('A 가 바꾼 이름')).not.toBeInTheDocument();
  });

  it('「다시 불러오기」가 404 면 상세를 다시 읽어 「찾을 수 없음」을 알린다 (WD-1740)', async () => {
    const server = mockDatasetInfoServer();
    const { user } = await openAndStartEditing('B 가 고친 설명', server, true);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await conflictDialog();

    // 첫 404 는 「다시 불러오기」, 그다음은 상세를 다시 읽는 조회 — 두 번째를 붙잡아 그동안의 창 잠금을 본다
    let gets = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mswServer.use(
      http.get(API + '/datasets/1', async () => {
        gets += 1;
        if (gets > 1) await held;
        return HttpResponse.json({ status: 404, message: '데이터셋이 없습니다.' }, { status: 404 });
      }),
    );
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));

    // 토스트는 바로 뜨고, 화면이 바뀔 때까지 「덮어쓰기」는 잠겨 있다
    expect(await screen.findByText('데이터셋이 없습니다.')).toBeInTheDocument();
    await waitFor(() => expect(gets).toBe(2));
    expect(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기', hidden: true })).toHaveAttribute('aria-disabled', 'true');
    release();

    expect(await screen.findByText('데이터셋을 찾을 수 없습니다.')).toBeInTheDocument();
  });

  it('「내 변경으로 덮어쓰기」는 expectedUpdatedAt 없이 다시 저장한다', async () => {
    const server = mockDatasetInfoServer();
    const { user } = await openAndStartEditing('내 설명', server, true);
    await user.click(screen.getByRole('button', { name: '저장' }));
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await screen.findByText('데이터셋 정보가 업데이트되었습니다.')).toBeInTheDocument();
    expect(server.puts).toHaveLength(2);
    expect(server.puts[1]).not.toHaveProperty('expectedUpdatedAt');
    expect(server.state()).toMatchObject({ name: '테스트 데이터셋', description: '내 설명' });
  });

  it('저장 뒤 다시 읽은 updatedAt 으로 다음 저장을 보내 자기 저장과 충돌하지 않는다', async () => {
    const server = mockDatasetInfoServer();
    const { user } = await openAndStartEditing('첫 저장', server, false);
    await user.click(screen.getByRole('button', { name: '저장' }));
    // 저장 뒤 상세를 다시 읽어 보기 화면에 새 설명이 보인다
    await waitFor(() => expect(infoValue('설명')).toHaveTextContent('첫 저장'));

    await user.click(screen.getByRole('button', { name: '수정' }));
    await fill(user, screen.getByLabelText('설명'), '두 번째 저장');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(infoValue('설명')).toHaveTextContent('두 번째 저장'));

    expect(server.puts.map((p) => p.expectedUpdatedAt)).toEqual(['2026-01-01T09:00:00.123456', '2026-01-01T09:00:01.654321']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('데이터셋 기본 정보 — 저장 응답을 기다리는 동안과 떠난 뒤 (WD-1894)', () => {
  const CONFLICT_NOTICE = '데이터셋 「테스트 데이터셋」 정보가 저장되지 않았습니다 — 사유: 그사이 다른 곳에서 먼저 변경되었습니다.';
  const conflict = () =>
    HttpResponse.json(
      { status: 409, code: 'EDIT_CONFLICT', message: '이 데이터셋은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
      { status: 409 },
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** 1번 상세에서 설명(newName 을 주면 이름도)을 고쳐 저장을 보낸 채로 둔다 — 응답은 gate 를 풀 때까지 붙잡는다. 3번은 옮겨 갈 다른 데이터셋 */
  async function saveAndHold(respond: () => Response = conflict, newName?: string) {
    const gate = createGate();
    const put = captureRequests('put', '/datasets/1', async () => {
      await gate.promise;
      return respond();
    });
    const other = createDatasetDetail({ id: 3, name: '다른 데이터셋 3', tableName: 'other_table' });
    const view = renderScreen(
      <>
        <Routes>
          <Route path="/data/datasets/:id" element={<DatasetDetailPage />} />
          <Route path="/data/datasets" element={<p>목록 화면</p>} />
        </Routes>
        <Link to="/data/datasets/1">원본 링크</Link>
        <Link to="/data/datasets/3">다른 데이터셋</Link>
        <Link to="/data/datasets">목록 링크</Link>
      </>,
      {
        path: '/data/datasets/1',
        handlers: [put.handler, ...datasetDetailHandlers(1), ...datasetDetailHandlers(3, { detail: other }), ...dataBaseHandlers()],
      },
    );
    await view.user.click(await screen.findByRole('button', { name: '수정' }));
    await fill(view.user, screen.getByLabelText('설명'), '저장할 설명');
    if (newName) await fill(view.user, screen.getByRole('textbox', { name: '데이터셋 이름' }), newName);
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    return { ...view, gate, put };
  }

  /** 링크를 누르고 미저장 확인 창에서 「이탈」을 고른다 */
  async function leave(user: Awaited<ReturnType<typeof saveAndHold>>['user'], link: string) {
    fireEvent.click(screen.getByText(link));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
  }

  it.each([
    ['목록 링크', () => screen.findByText('목록 화면')],
    ['다른 데이터셋', () => screen.findByRole('heading', { name: '다른 데이터셋 3' })],
  ])('저장을 보내고 「이탈」로 떠난 뒤 충돌하면 이름과 저장되지 않았음을 알린다 — %s', async (link, arrived) => {
    const { user, gate } = await saveAndHold();
    await leave(user, link);
    await arrived();

    gate.release();

    expect(await screen.findByText(CONFLICT_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('저장을 보내고 같은 데이터셋의 다른 탭으로 바꾼 뒤 충돌해도 알린다', async () => {
    // 탭 전환의 미저장 확인은 window.confirm 이다 — 「이동」을 고른다
    vi.stubGlobal('confirm', () => true);
    const { user, gate } = await saveAndHold();
    await user.click(screen.getByRole('tab', { name: '필드' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: '필드' })).toHaveAttribute('data-state', 'active'));

    gate.release();

    expect(await screen.findByText(CONFLICT_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('떠났다 돌아온 뒤 충돌하면 알림만 뜨고 새 화면에 충돌 창은 뜨지 않는다', async () => {
    const { user, gate } = await saveAndHold();
    await leave(user, '목록 링크');
    await screen.findByText('목록 화면');
    fireEvent.click(screen.getByText('원본 링크'));
    await screen.findByRole('button', { name: '수정' });

    gate.release();

    expect(await screen.findByText(CONFLICT_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('떠난 뒤 다른 까닭으로 실패하면 이름과 서버 사유를 알린다', async () => {
    const { user, gate } = await saveAndHold(() => HttpResponse.json({ message: '서버 사유' }, { status: 500 }));
    await leave(user, '목록 링크');
    await screen.findByText('목록 화면');

    gate.release();

    expect(await screen.findByText('데이터셋 「테스트 데이터셋」 정보 저장에 실패했습니다 — 사유: 서버 사유')).toBeInTheDocument();
  });

  it.each([
    ['설명만 고침', undefined, '테스트 데이터셋'],
    // 저장에 성공했으니 목록에 보일 새 이름으로 말한다
    ['이름도 고침', '새로 지은 이름', '새로 지은 이름'],
  ])('떠난 뒤 저장에 성공하면 어느 데이터셋인지 이름으로 알린다 — %s', async (_case, newName, shown) => {
    const { user, gate } = await saveAndHold(() => new HttpResponse(null, { status: 204 }), newName);
    await leave(user, '다른 데이터셋');
    await screen.findByRole('heading', { name: '다른 데이터셋 3' });

    gate.release();

    expect(await screen.findByText(`데이터셋 「${shown}」 정보가 업데이트되었습니다.`)).toBeInTheDocument();
    expect(screen.queryByText('데이터셋 정보가 업데이트되었습니다.')).not.toBeInTheDocument();
  });

  it('저장 응답을 기다리는 동안 「취소」를 눌러도 편집이 그대로고, 충돌 뒤 덮어쓰기는 내가 고친 값을 보낸다', async () => {
    const { user, gate, put } = await saveAndHold();
    const cancel = screen.getByRole('button', { name: '취소' });
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    await user.click(cancel);
    expect(screen.getByLabelText('설명')).toHaveValue('저장할 설명');

    gate.release();

    const dialog = await conflictDialog();
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ description: '저장할 설명' });
  });

  it('저장이 실패하면 「취소」가 다시 눌려 편집을 닫는다', async () => {
    const { user, gate } = await saveAndHold(() => HttpResponse.json({ message: '서버 사유' }, { status: 500 }));
    gate.release();
    expect(await screen.findByText('서버 사유')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '취소' }));

    expect(await screen.findByRole('button', { name: '수정' })).toBeInTheDocument();
  });
});
