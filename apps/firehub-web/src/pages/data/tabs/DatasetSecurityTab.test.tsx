/**
 * 데이터셋 상세 「보안」 화면 시험 (WD-1436 기타 탭) — dataset-security.spec.ts 를 옮겼다.
 * 헤더 등급 배지·등급 변경 대화상자·「보안」 탭(정책 칩·자동 상향 배너·허용 목록·추가 대화상자)이 한 화면 흐름이라 파일 하나에 모았다.
 * 남긴 것: 헤더 배지·변경 버튼 대표 흐름 1건(@wiring) — 말줄임 title 이 없다는 단언(expectNoTitle)과 배지 tone 도 그 E2E 에 있다.
 * 보안 탭은 상세 화면(DatasetDetailPage) 안의 탭이라 renderDatasetDetail 로 올린다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { useDataset } from '@/hooks/queries/useDatasets';
import { recentDatasetsStorageKey } from '@/hooks/useRecentDatasets';
import { renderScreen } from '@/test/renderScreen';

import { createAdminUserDetail, createRole, createUser } from '../../../../e2e/factories/auth.factory';
import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createLevels, createLevelSummary } from '../../../../e2e/factories/security-level.factory';
import { chooseOption, sleep } from '../../admin/adminShared.test-helpers';
import { SecurityLevelControl } from '../components/ChangeSecurityLevelDialog';
import { API,captureRequests, datasetDetailHandlers, renderDatasetDetail, securityLevelHandlers } from '../dataTest.test-helpers';

/** classify·grant 권한 — E2E setupAdminAuth 의 데이터셋 관련 코드 */
const ADMIN_PERMS = ['dataset:read', 'dataset:classify', 'dataset:grant'];
/** E2E setupAdminAuth 의 사용자(id 2, ADMIN 역할 id 2) — 본인 항목 판정에 쓴다 */
const me = createAdminUserDetail();
const ADMIN_AUTH = { user: createUser({ id: me.id, name: me.name }), roles: [createRole({ id: 2, name: 'ADMIN' })], isAdmin: true };

type Level = '공개' | '내부' | '민감' | '기밀';
type Grant = Record<string, unknown>;

/** 허용 목록 한 건 — 서버가 주는 열람 자격 필드는 clearance 로 준다(안 주면 이전 서버 응답처럼 판단하지 않는다) */
function grant(id: number, type: 'ROLE' | 'USER', subjectId: number, subjectName: string, clearance?: { levelId: number; levelName: string; rank: number }): Grant {
  return {
    id, type, subjectId, subjectName, grantedByName: '관리자', grantedAt: '2026-10-07T10:00:00',
    ...(clearance ? { subjectClearance: clearance, sufficientClearance: clearance.rank >= 4 } : {}),
  };
}
const SECRET = { levelId: 4, levelName: '기밀', rank: 4 };
const INTERNAL = { levelId: 2, levelName: '내부', rank: 2 };

/** 상세(id 1)의 보안 화면을 올린다 — 등급·자동 상향 시각·허용 목록·권한을 시험이 정한다 */
function renderSecurity(
  level: Level,
  opts: { autoRaised?: boolean; myRank?: number; grants?: Grant[] | (() => Grant[]); admin?: boolean; path?: string; handlers?: RequestHandler[]; detail?: ReturnType<typeof createDatasetDetail> } = {},
) {
  const detail = opts.detail ?? createDatasetDetail({
    id: 1, name: '인사_평가_2026', securityLevel: createLevelSummary(level),
    securityLevelAutoRaisedAt: opts.autoRaised ? '2026-10-07T09:00:00' : null,
  });
  const grants = opts.grants;
  return renderDatasetDetail(1, {
    path: opts.path ?? '/data/datasets/1?tab=security',
    permissions: opts.admin === false ? ['dataset:read'] : ADMIN_PERMS,
    auth: opts.admin === false ? undefined : ADMIN_AUTH,
    handlers: [
      ...(opts.handlers ?? []),
      ...(grants ? [http.get(API + '/datasets/1/access-grants', () => HttpResponse.json(typeof grants === 'function' ? grants() : grants))] : []),
      ...securityLevelHandlers({ myRank: opts.myRank }),
      ...datasetDetailHandlers(1, { detail }),
    ],
  });
}

const changeButton = () => screen.findByRole('button', { name: '보안 등급 변경' });

describe('데이터셋 상세 — 보안 등급 변경', () => {
  it('classify 권한이 없으면 변경 버튼이 없다', async () => {
    renderSecurity('내부', { admin: false, path: '/data/datasets/1' });
    expect((await screen.findAllByTestId('security-level-badge'))[0]).toHaveTextContent('내부');
    expect(screen.queryByRole('button', { name: '보안 등급 변경' })).not.toBeInTheDocument();
  });

  it('하향은 사유 필수, 본인 자격 초과 등급은 선택 불가 → PUT payload', async () => {
    const put = captureRequests('put', '/datasets/1/security-level', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderSecurity('민감', { myRank: 3, path: '/data/datasets/1', handlers: [put.handler] });
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    expect(within(dialog).getByRole('radio', { name: /기밀/ })).toBeDisabled();
    expect(within(dialog).getByText('본인 열람 등급보다 높아 선택 불가')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /내부/ }));
    const submit = within(dialog).getByRole('button', { name: '변경' });
    expect(submit).toBeDisabled();
    await user.type(await within(dialog).findByLabelText(/^하향 사유/), '공개 보고서 반영으로 하향');
    await user.click(submit);

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ securityLevelId: 2, reason: '공개 보고서 반영으로 하향', expectedSecurityLevelId: 3 });
  });

  /** 편집 충돌 시험 공통 — PUT 은 409 를 내고, 그 뒤 상세 GET 은 afterConflict 가 정한다 (WD-2062) */
  const conflictMessage = '그사이 보안 등급이 바뀌었습니다. 지금 등급을 확인하고 다시 변경해 주세요.';
  function conflictHandlers(afterConflict: () => Response) {
    let conflicted = false;
    const put = captureRequests('put', '/datasets/1/security-level', () => {
      conflicted = true;
      return HttpResponse.json({ status: 409, code: 'EDIT_CONFLICT', message: conflictMessage }, { status: 409 });
    });
    const reread = { count: 0 };
    const detail = http.get(API + '/datasets/1', () => {
      if (!conflicted) return HttpResponse.json(createDatasetDetail({ id: 1, securityLevel: createLevelSummary('내부') }));
      reread.count += 1;
      return afterConflict();
    });
    return { put, reread, handlers: [put.handler, detail] };
  }

  /** 창에서 '공개'를 고르고 사유를 적어 제출한다 — 내부 → 공개는 하향이라 사유가 필수다 */
  async function submitDowngrade(user: ReturnType<typeof renderSecurity>['user'], dialog: HTMLElement) {
    await user.click(within(dialog).getByRole('radio', { name: /^공개/ }));
    await user.type(await within(dialog).findByLabelText(/^하향 사유/), '공개 보고서 반영으로 하향');
    await user.click(within(dialog).getByRole('button', { name: '변경' }));
  }

  it('열어 둔 사이 등급이 바뀌면 409 안내 후 지금 등급을 보여 준다 (WD-2062)', async () => {
    const { put, handlers } = conflictHandlers(() =>
      HttpResponse.json(createDatasetDetail({ id: 1, securityLevel: createLevelSummary('민감') })),
    );
    const { user } = renderSecurity('내부', { myRank: 4, path: '/data/datasets/1', handlers });
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await submitDowngrade(user, dialog);

    expect(await screen.findByText(conflictMessage)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: '민감 (현재)' })).toBeChecked());
    // 같은 노드여야 창이 닫혔다 다시 열린 것이 아니다
    expect(screen.getByRole('dialog', { name: '보안 등급 변경' })).toBe(dialog);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();
    expect(put.calls[0].body).toMatchObject({ expectedSecurityLevelId: 2 });

    // 새 기준값으로 다시 시도 — 사유는 비워진 채로 시작한다
    await user.click(within(dialog).getByRole('radio', { name: /^공개/ }));
    const reason = await within(dialog).findByLabelText(/^하향 사유/);
    expect(reason).toHaveValue('');
    await user.type(reason, '공개 보고서 반영으로 하향');
    await user.click(within(dialog).getByRole('button', { name: '변경' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ expectedSecurityLevelId: 3 });
  });

  /** 상세 화면은 재조회가 500 이면 목록으로 떠나므로(WD-1174), 창의 동작만 보도록 실제 상세 조회와 변경 컨트롤만 올린다 */
  function ControlOnly() {
    const { data } = useDataset(1);
    return data?.securityLevel ? <SecurityLevelControl datasetId={1} current={data.securityLevel} /> : null;
  }

  it('409 뒤 재조회가 실패하면 창·입력·기준 등급을 그대로 둔다 (WD-2062)', async () => {
    const { put, reread, handlers } = conflictHandlers(() => HttpResponse.json({ message: 'boom' }, { status: 500 }));
    const { user } = renderScreen(<ControlOnly />, { handlers: [...handlers, ...securityLevelHandlers()] });
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await submitDowngrade(user, dialog);

    await waitFor(() => expect(reread.count).toBeGreaterThanOrEqual(1));
    await sleep(100);
    expect(screen.getByRole('dialog', { name: '보안 등급 변경' })).toBe(dialog);
    expect(within(dialog).getByRole('radio', { name: '내부 (현재)' })).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /^공개/ })).toBeChecked();
    expect(within(dialog).getByLabelText(/^하향 사유/)).toHaveValue('공개 보고서 반영으로 하향');

    await user.click(within(dialog).getByRole('button', { name: '변경' }));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].body).toMatchObject({ expectedSecurityLevelId: 2 });
  });

  it('409 뒤 등급 목록도 다시 읽어 새로 생긴 등급을 「(현재)」로 보여 준다 (WD-2062 리뷰 후속)', async () => {
    const added = { ...createLevels()[0], id: 99, name: '대외비', rank: 3 };
    const { put, handlers } = conflictHandlers(() =>
      HttpResponse.json(
        createDatasetDetail({ id: 1, securityLevel: { ...createLevelSummary('민감'), id: 99, name: '대외비' } }),
      ),
    );
    const levels = http.get(API + '/security-levels', () =>
      HttpResponse.json(put.calls.length > 0 ? [...createLevels(), added] : createLevels()),
    );
    const { user } = renderSecurity('내부', { myRank: 4, path: '/data/datasets/1', handlers: [...handlers, levels] });
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await submitDowngrade(user, dialog);

    await waitFor(() => expect(within(dialog).getByRole('radio', { name: '대외비 (현재)' })).toBeChecked());
    // 409 토스트가 이미 알렸으므로 배너를 겹쳐 띄우지 않는다
    expect(within(dialog).queryByText(/다시 선택해 주세요/)).not.toBeInTheDocument();
  });

  it('창이 열린 채 재조회로 등급이 바뀌면 입력이 초기화된 이유를 알리고, 다시 열면 지운다 (WD-2062 리뷰 후속)', async () => {
    let name: Level = '내부';
    const detail = http.get(API + '/datasets/1', () =>
      HttpResponse.json(createDatasetDetail({ id: 1, securityLevel: createLevelSummary(name) })),
    );
    const { user, queryClient } = renderScreen(<ControlOnly />, { handlers: [detail, ...securityLevelHandlers()] });
    await user.click(await changeButton());
    let dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await user.click(within(dialog).getByRole('radio', { name: /^공개/ }));
    expect(within(dialog).queryByText(/다시 선택해 주세요/)).not.toBeInTheDocument();

    name = '민감';
    await act(() => queryClient.invalidateQueries({ queryKey: ['datasets'] }));
    expect(await within(dialog).findByText(/다시 선택해 주세요/)).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: '민감 (현재)' })).toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await user.click(await changeButton());
    dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    expect(within(dialog).queryByText(/다시 선택해 주세요/)).not.toBeInTheDocument();
  });

  it('409 뒤 재조회가 실패했다가 다시 입력한 뒤 등급이 바뀌면 배너로 알린다 (WD-2062 리뷰 후속)', async () => {
    let fail = true;
    const { reread, handlers } = conflictHandlers(() =>
      fail
        ? HttpResponse.json({ message: 'boom' }, { status: 500 })
        : HttpResponse.json(createDatasetDetail({ id: 1, securityLevel: createLevelSummary('민감') })),
    );
    const { user, queryClient } = renderScreen(<ControlOnly />, { handlers: [...handlers, ...securityLevelHandlers()] });
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await submitDowngrade(user, dialog);
    await waitFor(() => expect(reread.count).toBeGreaterThanOrEqual(1));
    await sleep(100);

    await user.type(within(dialog).getByLabelText(/^하향 사유/), ' 추가');
    fail = false;
    await act(() => queryClient.invalidateQueries({ queryKey: ['datasets'] }));
    expect(await within(dialog).findByText(/다시 선택해 주세요/)).toBeInTheDocument();
  });

  it('내가 바꾼 직후 재조회 전에 다시 열어도 「바뀌었습니다」를 띄우지 않는다 (WD-2062 리뷰 후속)', async () => {
    let changed = false;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const put = captureRequests('put', '/datasets/1/security-level', () => {
      changed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const detail = http.get(API + '/datasets/1', async () => {
      const name: Level = changed ? '민감' : '내부';
      if (changed) await held;
      return HttpResponse.json(createDatasetDetail({ id: 1, securityLevel: createLevelSummary(name) }));
    });
    const { user } = renderScreen(<ControlOnly />, { handlers: [put.handler, detail, ...securityLevelHandlers()] });
    await user.click(await changeButton());
    let dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await user.click(within(dialog).getByRole('radio', { name: /민감/ }));
    await user.click(within(dialog).getByRole('button', { name: '변경' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '보안 등급 변경' })).not.toBeInTheDocument());

    await user.click(await changeButton());
    dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    release();
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: '민감 (현재)' })).toBeChecked());
    expect(within(dialog).queryByText(/다시 선택해 주세요/)).not.toBeInTheDocument();
  });

  it('등급 변경 성공 후 다시 열면 새 등급이 선택되고 변경 버튼은 비활성 (CR6)', async () => {
    // PUT 이 성공하면 상세 GET 이 새 등급(민감)을 돌려준다 — 실제 서버처럼 무효화 후 재조회에 반영된다
    let changed = false;
    const put = captureRequests('put', '/datasets/1/security-level', () => {
      changed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const detail = http.get(API + '/datasets/1', () =>
      HttpResponse.json(createDatasetDetail({ id: 1, name: '인사_평가_2026', securityLevel: createLevelSummary(changed ? '민감' : '내부') })),
    );
    const { user } = renderSecurity('내부', { myRank: 4, path: '/data/datasets/1', handlers: [put.handler, detail] });
    await user.click(await changeButton());
    let dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await user.click(within(dialog).getByRole('radio', { name: /민감/ }));
    await user.click(within(dialog).getByRole('button', { name: '변경' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '보안 등급 변경' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getAllByTestId('security-level-badge')[0]).toHaveTextContent('민감'));

    await user.click(await changeButton());
    dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    expect(within(dialog).getByRole('radio', { name: '민감 (현재)' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /^내부/ })).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();
  });

  it('수동 등급 변경 후 재조회에서 자동 상향 배너가 사라진다', async () => {
    // 서버는 수동 등급 변경 시 securityLevelAutoRaisedAt 을 지운다 — 웹은 재조회 값을 따라 배너를 거둬야 한다
    let changed = false;
    const put = captureRequests('put', '/datasets/1/security-level', () => {
      changed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const detail = http.get(API + '/datasets/1', () =>
      HttpResponse.json(
        createDatasetDetail({
          id: 1, name: '인사_평가_2026', securityLevel: createLevelSummary(changed ? '기밀' : '민감'),
          securityLevelAutoRaisedAt: changed ? null : '2026-10-07T09:00:00',
        }),
      ),
    );
    const { user } = renderSecurity('민감', { myRank: 4, handlers: [put.handler, detail], grants: [] });
    expect(await screen.findByText(/자동 상향되었습니다/)).toBeInTheDocument();
    await user.click(await changeButton());
    const dialog = await screen.findByRole('dialog', { name: '보안 등급 변경' });
    await user.click(within(dialog).getByRole('radio', { name: /기밀/ }));
    await user.click(within(dialog).getByRole('button', { name: '변경' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '보안 등급 변경' })).not.toBeInTheDocument());
    expect(changed).toBe(true);
    await waitFor(() => expect(screen.getAllByTestId('security-level-badge')[0]).toHaveTextContent('기밀'));
    await waitFor(() => expect(screen.queryByText(/자동 상향되었습니다/)).not.toBeInTheDocument());
  });
});

describe('데이터셋 상세 — 보안 탭', () => {
  it('정책 칩, 자동 상향 배너, 허용 목록 카드', async () => {
    renderSecurity('기밀', { autoRaised: true, grants: [grant(11, 'ROLE', 5, '인사팀'), grant(12, 'USER', 99, '김OO')] });
    expect(await screen.findByText("입력 데이터셋의 등급에 따라 '기밀'(으)로 자동 상향되었습니다", { exact: false })).toBeInTheDocument();
    for (const chip of ['내보내기 차단', '자체 호스팅 AI만', '외부 공유 차단', '감사 기록 중']) {
      expect(screen.getByText(chip)).toBeInTheDocument();
    }
    const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
    await waitFor(() => expect(rowOf('인사팀')).toHaveTextContent('역할'));
    expect(rowOf('김OO')).toHaveTextContent('사용자');
  });

  it('허용 목록 작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async () => {
    renderSecurity('기밀', { grants: [grant(11, 'ROLE', 5, '인사팀')] });
    await screen.findByRole('row', { name: /인사팀/ });
    const header = document.querySelector('thead') as HTMLElement;
    expect(within(header).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('허용 목록이 필요 없는 등급이면 카드 대신 안내 문장', async () => {
    renderSecurity('내부');
    expect(await screen.findByText("열람 등급이 '내부' 이상인 역할은 누구나 볼 수 있습니다.")).toBeInTheDocument();
    expect(screen.queryByText('허용 목록')).not.toBeInTheDocument();
  });

  it('마지막 항목 제거 불가 + 본인 제거는 확인', async () => {
    // 항목이 하나뿐이면 본인 항목이어도 제거 버튼이 비활성이다
    const only = [grant(21, 'USER', me.id, me.name)];
    const onlyView = renderSecurity('기밀', { grants: only });
    expect(await screen.findByRole('button', { name: me.name + ' 제거' })).toBeDisabled();
    onlyView.unmount();

    const del = captureRequests('delete', '/datasets/1/access-grants/21', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderSecurity('기밀', { grants: [grant(21, 'USER', me.id, me.name), grant(22, 'ROLE', 5, '인사팀')], handlers: [del.handler] });
    await user.click(await screen.findByRole('button', { name: me.name + ' 제거' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('더 이상 접근할 수 없습니다');
    await user.click(within(confirm).getByRole('button', { name: '제거' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
  });

  it('자격이 충분한 마지막 항목은 제거 버튼이 비활성이고 이유를 안내한다 (WD-1408)', async () => {
    renderSecurity('기밀', { grants: [grant(21, 'USER', me.id, me.name, SECRET), grant(22, 'ROLE', 3, 'USER', INTERNAL)] });
    const mine = await screen.findByRole('button', { name: me.name + ' 제거' });
    expect(mine).toBeDisabled();
    expect(mine).toHaveAttribute('title', '자격이 충분한 마지막 항목은 제거할 수 없습니다');
    // 자격 미달 항목은 지워도 충분 항목 수가 줄지 않으므로 활성
    expect(screen.getByRole('button', { name: 'USER 제거' })).toBeEnabled();
    expect(screen.getByText('열람 자격이 충분한 마지막 항목은 제거할 수 없습니다. 먼저 자격이 충분한 대상을 추가하세요.')).toBeInTheDocument();
  });

  it('자격이 충분한 항목이 둘 이상이면 모두 제거할 수 있다 (WD-1408)', async () => {
    renderSecurity('기밀', { grants: [grant(31, 'ROLE', 5, '인사팀', SECRET), grant(32, 'USER', 99, '김OO', SECRET)] });
    expect(await screen.findByRole('button', { name: '인사팀 제거' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '김OO 제거' })).toBeEnabled();
    expect(screen.queryByText('열람 자격이 충분한 마지막 항목은 제거할 수 없습니다', { exact: false })).not.toBeInTheDocument();
  });

  it('낡은 목록에서 누른 제거가 409 로 거부되면 목록을 다시 읽어 버튼을 비활성으로 맞춘다 (WD-1408 리뷰 후속)', async () => {
    const sufficient = (id: number, subjectId: number, name: string) => grant(id, 'USER', subjectId, name, SECRET);
    const demoted = (id: number, subjectId: number, name: string) => grant(id, 'USER', subjectId, name, INTERNAL);
    // 처음 읽은 목록은 둘 다 자격 충분. 그 사이 다른 곳에서 B 의 열람 등급이 내려가 서버 기준으로는 A 가 마지막 충분 항목이다
    let reads = 0;
    const list = (): Grant[] => {
      reads += 1;
      return reads === 1 ? [sufficient(51, 7, '가나다'), sufficient(52, 8, '라마바')] : [sufficient(51, 7, '가나다'), demoted(52, 8, '라마바')];
    };
    const del = captureRequests('delete', '/datasets/1/access-grants/51', () =>
      HttpResponse.json(
        { status: 409, error: 'Conflict', code: 'ALLOWLIST_LAST_SUFFICIENT_ENTRY', message: '열람 자격이 충분한 마지막 허용 목록 항목은 제거할 수 없습니다. 먼저 자격이 충분한 다른 대상을 추가해 주세요.' },
        { status: 409 },
      ),
    );
    const { user } = renderSecurity('기밀', { grants: list, handlers: [del.handler] });
    const a = await screen.findByRole('button', { name: '가나다 제거' });
    expect(a).toBeEnabled();

    await user.click(a);
    // 서버 거부 안내가 토스트로 보이고, 목록을 다시 읽어 A 의 제거 버튼이 비활성으로 바뀐다
    expect((await screen.findAllByText('열람 자격이 충분한 마지막 허용 목록 항목은 제거할 수 없습니다.', { exact: false }))[0]).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '가나다 제거' })).toBeDisabled());
    expect(screen.getByRole('button', { name: '가나다 제거' })).toHaveAttribute('title', '자격이 충분한 마지막 항목은 제거할 수 없습니다');
    expect(del.calls).toHaveLength(1);
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  it('항목이 하나뿐이면 기존 「마지막 항목」 문구를 그대로 쓴다 (WD-1408)', async () => {
    renderSecurity('기밀', { grants: [grant(41, 'ROLE', 5, '인사팀', SECRET)] });
    const only = await screen.findByRole('button', { name: '인사팀 제거' });
    expect(only).toBeDisabled();
    expect(only).toHaveAttribute('title', '마지막 항목은 제거할 수 없습니다');
    expect(screen.getByText('마지막 항목은 제거할 수 없습니다.', { exact: true })).toBeInTheDocument();
  });

  it('본인 제거 후 데이터셋이 숨겨지면(404) 목록으로 이동하고 안내한다', async () => {
    // 제거 이후의 상세 조회는 숨김 데이터셋과 같은 404 를 돌려준다(백엔드 규칙)
    let removed = false;
    const del = captureRequests('delete', '/datasets/1/access-grants/21', () => {
      removed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const hidden = http.get(API + '/datasets/1', () => (removed ? HttpResponse.json({ message: 'not found' }, { status: 404 }) : undefined));
    const view = renderSecurity('기밀', { grants: [grant(21, 'USER', me.id, me.name), grant(22, 'ROLE', 5, '인사팀')], handlers: [del.handler, hidden] });
    // 최근 접근 이력은 사용자·테넌트 단위 키에 저장된다 — 제거 전에는 기록돼 있어야 아래 단언이 공허하지 않다
    const recentKey = recentDatasetsStorageKey(me.id, 1) as string;
    await waitFor(() => expect(JSON.parse(localStorage.getItem(recentKey) ?? '[]').map((d: { id: number }) => d.id)).toContain(1));
    await view.user.click(await screen.findByRole('button', { name: me.name + ' 제거' }));
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '제거' }));

    await waitFor(() => expect(view.location()).toBe('/data/datasets'));
    expect(await screen.findByText('더 이상 이 데이터셋에 접근할 수 없습니다', { exact: false })).toBeInTheDocument();
    // 이동 뒤 늦게 도는 재조회가 일반 「찾을 수 없습니다」 토스트를 띄우지 않는다
    await sleep(200);
    expect(screen.queryByText('데이터셋을 찾을 수 없습니다.')).not.toBeInTheDocument();
    // 접근을 잃은 데이터셋은 최근 본 데이터셋 바로가기에서도 빠진다
    expect(JSON.parse(localStorage.getItem(recentKey) ?? '[]').map((d: { id: number }) => d.id)).not.toContain(1);
  });

  it('본인이 가진 역할 항목 제거는 확인을 받고, 다른 항목은 바로 제거한다', async () => {
    // 본인은 ADMIN 역할(id 2)을 가진다 — 같은 역할 항목은 본인 항목이다
    const delRole = captureRequests('delete', '/datasets/1/access-grants/31', () => new HttpResponse(null, { status: 204 }));
    const delOther = captureRequests('delete', '/datasets/1/access-grants/32', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderSecurity('기밀', {
      grants: [grant(31, 'ROLE', 2, 'ADMIN'), grant(32, 'USER', 99, '김OO'), grant(33, 'ROLE', 5, '인사팀')],
      handlers: [delRole.handler, delOther.handler],
    });
    await user.click(await screen.findByRole('button', { name: 'ADMIN 제거' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('본인이 속한 역할');
    expect(confirm).toHaveTextContent('더 이상 접근할 수 없습니다');
    await user.click(within(confirm).getByRole('button', { name: '제거' }));
    await waitFor(() => expect(delRole.calls).toHaveLength(1));

    await user.click(await screen.findByRole('button', { name: '김OO 제거' }));
    await waitFor(() => expect(delOther.calls).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('데이터셋 상세 — 허용 목록 추가', () => {
  it('사용자 후보는 이메일로 구분되고 POST payload 는 userId', async () => {
    const candidates = http.get(API + '/datasets/1/access-grants/candidates', () =>
      HttpResponse.json({
        users: [
          { id: 99, name: '김OO', email: 'kim1@example.com' },
          { id: 100, name: '김OO', email: 'kim2@example.com' },
        ],
        roles: [{ id: 5, name: '인사팀' }],
      }),
    );
    const post = captureRequests('post', '/datasets/1/access-grants', () =>
      HttpResponse.json({ id: 40, type: 'USER', subjectId: 100, subjectName: '김OO', grantedByName: '관리자', grantedAt: '2026-10-08T10:00:00' }),
    );
    const { user } = renderSecurity('기밀', { grants: [grant(11, 'ROLE', 5, '인사팀')], handlers: [candidates, post.handler] });
    await user.click(await screen.findByRole('button', { name: '추가' }));
    const dialog = await screen.findByRole('dialog', { name: '허용 목록 추가' });
    await chooseOption(user, within(dialog).getByRole('combobox', { name: '유형' }), '사용자');
    await chooseOption(user, within(dialog).getByRole('combobox', { name: '대상' }), '김OO (kim2@example.com)');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toEqual({ userId: 100 });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '허용 목록 추가' })).not.toBeInTheDocument());
  });

  it('등급 부족 대상은 경고, 충분한 대상은 경고 없음, 추가는 허용 (WD-292)', async () => {
    const candidates = http.get(API + '/datasets/1/access-grants/candidates', () =>
      HttpResponse.json({
        users: [
          { id: 99, name: '김OO', email: 'kim1@example.com', clearance: INTERNAL, sufficientClearance: false },
          { id: 100, name: '박OO', email: 'park@example.com', clearance: null, sufficientClearance: false },
        ],
        roles: [
          { id: 3, name: 'USER', clearance: INTERNAL, sufficientClearance: false },
          { id: 5, name: '인사팀', clearance: SECRET, sufficientClearance: true },
        ],
      }),
    );
    const post = captureRequests('post', '/datasets/1/access-grants', () => HttpResponse.json(grant(41, 'ROLE', 3, 'USER', INTERNAL)));
    const { user } = renderSecurity('기밀', { grants: [grant(11, 'ROLE', 5, '인사팀', SECRET)], handlers: [candidates, post.handler] });
    await user.click(await screen.findByRole('button', { name: '추가' }));
    const dialog = await screen.findByRole('dialog', { name: '허용 목록 추가' });
    // 설명은 허용 목록만으로 볼 수 있다고 말하지 않고 등급 조건을 데이터셋 등급 이름과 함께 밝힌다
    expect(dialog).toHaveTextContent('이 데이터셋을 볼 수 있게 할 역할 또는 사용자를 추가합니다. 열람 등급이 데이터셋 등급(기밀) 이상인 대상만 실제로 볼 수 있습니다.');
    expect(dialog).not.toHaveTextContent('이 데이터셋을 볼 수 있는 역할 또는 사용자를 추가합니다.');
    const target = () => within(dialog).getByRole('combobox', { name: '대상' });
    const warning = () => within(dialog).queryByTestId('grant-insufficient-clearance');

    // 등급 충분한 역할 — 후보에 등급이 보이고 경고 없음
    await user.click(target());
    expect(await screen.findByRole('option', { name: 'USER · 열람 등급 내부 (등급 부족)' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '인사팀 · 열람 등급 기밀' }));
    expect(warning()).not.toBeInTheDocument();

    // 등급 부족 역할 — 경고 문장(현재 등급·데이터셋 등급·고칠 방법)
    await chooseOption(user, target(), 'USER · 열람 등급 내부 (등급 부족)');
    expect(warning()).toHaveTextContent(
      'USER 역할의 열람 등급은 「내부」라 허용 목록에 있어도 이 역할만으로는 이 데이터셋(「기밀」)을 볼 수 없습니다. 역할의 열람 등급을 「기밀」 이상으로 올려야 합니다.',
    );

    // 사용자 유형 — 유효 열람 등급이 부족한 사용자, 역할이 없는 사용자 각각의 경고
    await chooseOption(user, within(dialog).getByRole('combobox', { name: '유형' }), '사용자');
    expect(warning()).not.toBeInTheDocument(); // 유형을 바꾸면 대상 선택이 비워지고 경고도 사라진다
    await chooseOption(user, target(), '김OO (kim1@example.com) · 열람 등급 내부 (등급 부족)');
    expect(warning()).toHaveTextContent(
      '김OO 님의 열람 등급은 「내부」라 허용 목록에 있어도 이 데이터셋(「기밀」)을 볼 수 없습니다. 보유 역할 중 하나의 열람 등급을 「기밀」 이상으로 올려야 합니다.',
    );
    await chooseOption(user, target(), '박OO (park@example.com) · 열람 등급 없음 (등급 부족)');
    expect(warning()).toHaveTextContent('박OO 님은 열람 등급이 있는 역할이 없어');

    // 경고가 있어도 추가는 막지 않는다 — 역할로 돌아가 등급 부족 역할을 추가하면 roleId 로 POST
    await chooseOption(user, within(dialog).getByRole('combobox', { name: '유형' }), '역할');
    await chooseOption(user, target(), 'USER · 열람 등급 내부 (등급 부족)');
    expect(within(dialog).getByRole('button', { name: '추가' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toEqual({ roleId: 3 });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '허용 목록 추가' })).not.toBeInTheDocument());
  });

  it('허용 목록 표 — 등급 부족 항목에만 「등급 부족 — 볼 수 없음」 배지 (WD-292)', async () => {
    renderSecurity('기밀', {
      grants: [
        grant(11, 'ROLE', 5, '인사팀', SECRET),
        grant(12, 'ROLE', 3, 'USER', INTERNAL),
        grant(13, 'USER', 99, '김OO', INTERNAL),
        // 이전 서버 응답(필드 없음)은 판단하지 않는다 — 배지 없음
        grant(14, 'USER', 98, '이OO'),
      ],
    });
    await screen.findByRole('row', { name: /인사팀/ });
    const badge = '등급 부족 — 볼 수 없음';
    const rowOf = (name: RegExp) => screen.getByRole('row', { name });
    expect(rowOf(/역할\s*USER/)).toHaveTextContent(badge);
    expect(rowOf(/김OO/)).toHaveTextContent(badge);
    expect(rowOf(/인사팀/)).not.toHaveTextContent(badge);
    expect(rowOf(/이OO/)).not.toHaveTextContent(badge);
    expect(screen.getAllByText(badge)).toHaveLength(2);
    // 보충 설명 — 사용자 항목은 열람 등급이 데이터셋 등급보다 낮다는 사실을 밝힌다
    expect(within(rowOf(/김OO/)).getByText(badge)).toHaveAttribute('title', '열람 등급(내부)이 데이터셋 등급(기밀)보다 낮아 볼 수 없습니다.');
  });
});

describe('문서형 데이터셋 — 보안 탭', () => {
  it('문서형 데이터셋에도 보안 탭이 있다', async () => {
    const detail = createDatasetDetail({ id: 1, storageType: 'DOCUMENT', securityLevel: createLevelSummary('내부') });
    renderSecurity('내부', {
      path: '/data/datasets/1',
      detail,
      handlers: [
        http.get(API + '/datasets/1/documents', () => HttpResponse.json([])),
        http.get(API + '/datasets/1/ontology', () => HttpResponse.json({ datasetId: 1, ontologyId: null })),
        http.get(API + '/ontologies', () => HttpResponse.json([])),
        http.get(API + '/platform-db/capabilities', () => HttpResponse.json({})),
      ],
    });
    expect(await screen.findByRole('tab', { name: '보안' })).toBeInTheDocument();
  });
});
