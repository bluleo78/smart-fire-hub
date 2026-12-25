/**
 * useSmtpSettingsForm 단위 테스트 — 워크스페이스 전용 SMTP 6키 폼(#712).
 *
 * 이 훅의 계약 중 틀리면 조용한 사고가 되는 것들:
 * - "설정됨"은 <b>서버 응답</b>의 호스트로만 판정한다(입력 중인 폼 값으로 판정하면 저장 전에 해제
 *   버튼이 뜬다).
 * - 저장은 6키를 한 벌로 보낸다(빠진 키는 저장되지 않아 발송 코드의 폴백에 기대게 된다).
 *   예외는 비밀번호 하나: 저장된 비밀번호가 있고 칸이 비었으면 키를 빼서 서버가 유지하게 한다.
 * - 서버 마스크(`****…`)는 절대 편집 가능한 입력에 들어가지 않는다(덧붙이면 진짜 비밀번호로 저장된다).
 * - 해제는 `DELETE /settings/smtp` 한 번이고, 성공했을 때만 화면을 미설정으로 바꾼다.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosResponse } from 'axios';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { settingsApi } from '../api/settings';
import type { ResolvedSettingResponse } from '../types/settings';
import { useSmtpSettingsForm } from './useSmtpSettingsForm';

vi.mock('../api/settings', () => ({
  settingsApi: {
    getByPrefix: vi.fn(),
    update: vi.fn(),
    clearSmtp: vi.fn(),
  },
}));

// 토스트는 이 훅의 계약이 아니다 — jsdom 에서 sonner 가 DOM 을 건드리지 않게 막는다.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const saved = (key: string, value: string): ResolvedSettingResponse => ({
  key,
  value,
  description: null,
  updatedAt: null,
  overridden: true,
  tenantEditable: true,
});

const CONFIGURED = [
  saved('smtp.host', 'smtp.gmail.com'),
  saved('smtp.port', '2525'),
  saved('smtp.username', 'user@example.com'),
  saved('smtp.password', '****3f2a'),
  saved('smtp.starttls', 'false'),
  saved('smtp.from_address', 'noreply@example.com'),
];

const mockedGet = vi.mocked(settingsApi.getByPrefix);
const mockedUpdate = vi.mocked(settingsApi.update);
const mockedClear = vi.mocked(settingsApi.clearSmtp);

async function renderLoaded() {
  const hook = renderHook(() => useSmtpSettingsForm());
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGet.mockResolvedValue({ data: CONFIGURED } as never);
  mockedUpdate.mockResolvedValue({ data: CONFIGURED } as never);
  mockedClear.mockResolvedValue({} as never);
});

describe('useSmtpSettingsForm', () => {
  it('빈 응답이면 미설정이고, 폼은 빈 값 + 포트 587 + STARTTLS 켜짐으로 시작하며 dirty 가 아니다', async () => {
    mockedGet.mockResolvedValue({ data: [] } as never);
    const { result } = await renderLoaded();

    expect(mockedGet).toHaveBeenCalledWith('smtp');
    expect(result.current.configured).toBe(false);
    expect(result.current.form).toEqual({
      'smtp.host': '',
      'smtp.port': '587',
      'smtp.username': '',
      'smtp.password': '',
      'smtp.starttls': 'true',
      'smtp.from_address': '',
    });
    expect(result.current.hasChanges).toBe(false);
    expect(result.current.testNotice).toContain('저장된 SMTP 설정이 없어');
  });

  it('저장된 응답은 값 그대로 시드되지만 비밀번호 마스크는 시드하지 않는다', async () => {
    const { result } = await renderLoaded();

    expect(result.current.configured).toBe(true);
    expect(result.current.form['smtp.port']).toBe('2525');
    // 마스크 대신 빈 칸 + "저장됨" 플래그다.
    expect(result.current.form['smtp.password']).toBe('');
    expect(result.current.passwordSaved).toBe(true);
    expect(result.current.form['smtp.starttls']).toBe('false');
    expect(result.current.testNotice).toBeNull();
  });

  // WD-537: 서버가 소문자 true/false 만 받으므로, 예전에 저장된 값은 발송 시점 판정과 같게 정규화해
  // 시드한다 — 그대로 다시 보내면 저장이 400 으로 막힌다.
  it.each([
    ['yes', 'false'],
    ['TRUE', 'true'],
    ['false', 'false'],
  ])('저장된 STARTTLS 값 %s 는 폼에 %s 로 시드된다(WD-537)', async (stored, expected) => {
    mockedGet.mockResolvedValue({
      data: CONFIGURED.map((s) => (s.key === 'smtp.starttls' ? saved(s.key, stored) : s)),
    } as never);
    const { result } = await renderLoaded();

    expect(result.current.form['smtp.starttls']).toBe(expected);
    // 정규화는 원본에도 같이 반영돼 불러온 직후에는 dirty 가 아니다.
    expect(result.current.hasChanges).toBe(false);
  });

  it('설정됨 판정은 폼이 아니라 서버 응답을 본다 — 호스트를 입력해도 저장 전에는 미설정이다', async () => {
    mockedGet.mockResolvedValue({ data: [] } as never);
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.host', 'smtp.ourcompany.com'));
    expect(result.current.hasChanges).toBe(true);
    expect(result.current.configured).toBe(false);
  });

  it('저장은 손대지 않은 키까지 6키를 한 벌로 보내고, 저장 응답으로 설정됨·새 마스크를 반영한다', async () => {
    mockedGet.mockResolvedValueOnce({ data: [] } as never);
    const { result } = await renderLoaded();

    act(() => {
      result.current.updateField('smtp.host', 'smtp.ourcompany.com');
      result.current.updateField('smtp.password', 'app-secret');
      result.current.updateField('smtp.from_address', 'noreply@ourcompany.com');
    });
    mockedUpdate.mockResolvedValue({
      data: [
        saved('smtp.host', 'smtp.ourcompany.com'),
        saved('smtp.port', '587'),
        saved('smtp.username', ''),
        saved('smtp.password', '****cret'),
        saved('smtp.starttls', 'true'),
        saved('smtp.from_address', 'noreply@ourcompany.com'),
      ],
    } as never);
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).toHaveBeenCalledWith({
      settings: {
        'smtp.host': 'smtp.ourcompany.com',
        'smtp.port': '587',
        'smtp.username': '',
        'smtp.password': 'app-secret',
        'smtp.starttls': 'true',
        'smtp.from_address': 'noreply@ourcompany.com',
      },
      // 미설정 화면에서 저장하면 빈 기준을 보낸다 — 그사이 남이 먼저 등록했으면 서버가 충돌로 안다(WD-1985).
      expectedUpdatedAt: {},
    });
    expect(result.current.configured).toBe(true);
    // 평문은 폼에 남지 않는다 — 칸이 비워지고 "저장됨"으로 바뀌며 dirty 도 풀린다.
    expect(result.current.form['smtp.password']).toBe('');
    expect(result.current.passwordSaved).toBe(true);
    expect(result.current.hasChanges).toBe(false);
  });

  it('저장된 비밀번호가 있을 때 칸을 비워 두면 페이로드에서 smtp.password 를 뺀다(서버가 유지)', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.host', 'smtp.ourcompany.com'));
    await act(async () => {
      await result.current.handleSave();
    });

    const sent = mockedUpdate.mock.calls[0][0].settings;
    expect(sent).not.toHaveProperty('smtp.password');
    // 마스크도, 빈 문자열도 실리지 않는다 — 나머지 5키는 그대로 간다.
    expect(Object.keys(sent).sort()).toEqual([
      'smtp.from_address',
      'smtp.host',
      'smtp.port',
      'smtp.starttls',
      'smtp.username',
    ]);
    for (const value of Object.values(sent)) expect(value.startsWith('****')).toBe(false);
  });

  it('저장된 비밀번호가 있어도 새 값을 입력하면 그 값을 보낸다', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.password', 'new-secret'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate.mock.calls[0][0].settings['smtp.password']).toBe('new-secret');
  });

  it('저장된 비밀번호가 없으면 빈 비밀번호를 빈 문자열로 보낸다 — 인증 없는 릴레이', async () => {
    mockedGet.mockResolvedValue({
      data: CONFIGURED.map((r) => (r.key === 'smtp.password' ? { ...r, value: '' } : r)),
    } as never);
    const { result } = await renderLoaded();
    expect(result.current.passwordSaved).toBe(false);

    act(() => result.current.updateField('smtp.host', 'relay.internal'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate.mock.calls[0][0].settings['smtp.password']).toBe('');
  });

  it('필수 키(호스트·포트·발신자 주소)가 비면 PUT 을 보내지 않고 필드 오류를 단다', async () => {
    const { result } = await renderLoaded();

    act(() => {
      result.current.updateField('smtp.host', '  ');
      result.current.updateField('smtp.port', '');
      result.current.updateField('smtp.from_address', '');
      // 양성 대조군: 비워도 되는 키는 오류가 없다.
      result.current.updateField('smtp.username', '');
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(Object.keys(result.current.errors).sort()).toEqual([
      'smtp.from_address',
      'smtp.host',
      'smtp.port',
    ]);
    // 조사는 라벨의 받침에 맞는다 — "포트을(를)" 같은 병기 표기가 아니다(#728 겸사 수정).
    expect(result.current.errors['smtp.host']).toBe('SMTP 호스트를 입력하세요');
    expect(result.current.errors['smtp.port']).toBe('포트를 입력하세요');
    expect(result.current.errors['smtp.from_address']).toBe('발신자 주소를 입력하세요');
  });

  it('발신자 주소가 이메일 형식이 아니면 PUT 을 보내지 않고 그 칸에 오류를 단다(#728)', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.from_address', 'not-an-email'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(result.current.errors).toEqual({
      'smtp.from_address': '올바른 이메일 주소를 입력하세요 (예: noreply@example.com 또는 표시명 <noreply@example.com>)',
    });
  });

  it('"표시명 <주소>" 형태의 발신자는 그대로 저장된다 — 발송 코드가 받는 형태다(#728)', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.from_address', 'Fire Hub <noreply@example.com>'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate.mock.calls[0][0].settings['smtp.from_address']).toBe(
      'Fire Hub <noreply@example.com>',
    );
  });

  it('호스트 중간에 공백이 있으면 PUT 을 보내지 않는다(#728)', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.host', 'smtp example.com'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(result.current.errors['smtp.host']).toBe('SMTP 호스트에는 공백을 넣을 수 없습니다');
  });

  // #728 회귀 — 서버만 거부하던 값(도메인의 `_`·`?`)과 `\\s` 가 놓치던 보이지 않는 문자.
  // 문법 전체의 대조는 lib/smtp-address.test.ts 가 서버와 함께 읽는 픽스처로 한다 — 여기서는 그
  // 문법이 저장 경로에 배선돼 있는지만 본다.
  it.each([
    ['smtp.from_address', 'a@b_c.com'],
    ['smtp.from_address', 'noreply@example.com?x=1'],
    ['smtp.from_address', 'Fire Hub <noreply@exam_ple.com>'],
    ['smtp.from_address', 'a\u200Bb@example.com'],
    ['smtp.host', 'smtp\u200Bexample.com'],
    ['smtp.host', 'smtp\u00A0example.com'],
  ] as const)('%s = %j 은 칸 오류로 막고 PUT 을 보내지 않는다(#728)', async (key, value) => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField(key, value));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(Object.keys(result.current.errors)).toEqual([key]);
  });

  it('호스트·발신자 주소는 앞뒤 공백을 떼어 보내고, 사용자 이름은 입력 그대로 보낸다(#728)', async () => {
    const { result } = await renderLoaded();

    act(() => {
      result.current.updateField('smtp.host', '  smtp.ourcompany.com ');
      result.current.updateField('smtp.from_address', ' noreply@ourcompany.com  ');
      // 음성 대조군: 선택 칸의 빈 값 의미(#661)를 건드리지 않으려고 다듬지 않는다.
      result.current.updateField('smtp.username', ' mailer ');
    });
    // 칸과 원본이 저장된 값으로 맞아야 한다 — 다듬기 전 문자열이 칸에 남으면 저장 직후에도 dirty 로 남는다.
    const stored: Record<string, string> = {
      'smtp.host': 'smtp.ourcompany.com',
      'smtp.from_address': 'noreply@ourcompany.com',
      'smtp.username': ' mailer ',
    };
    mockedUpdate.mockResolvedValue({
      data: CONFIGURED.map((r) => saved(r.key, stored[r.key] ?? r.value)),
    } as never);
    await act(async () => {
      await result.current.handleSave();
    });

    const sent = mockedUpdate.mock.calls[0][0].settings;
    expect(sent['smtp.host']).toBe('smtp.ourcompany.com');
    expect(sent['smtp.from_address']).toBe('noreply@ourcompany.com');
    expect(sent['smtp.username']).toBe(' mailer ');
    expect(result.current.form['smtp.host']).toBe('smtp.ourcompany.com');
    expect(result.current.form['smtp.from_address']).toBe('noreply@ourcompany.com');
    expect(result.current.hasChanges).toBe(false);
  });

  it('포트가 범위를 벗어나면 PUT 을 보내지 않는다', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.port', '0'));
    await act(async () => {
      await result.current.handleSave();
    });

    expect(mockedUpdate).not.toHaveBeenCalled();
    expect(result.current.errors['smtp.port']).toBe('1~65535 사이의 정수를 입력하세요');
  });

  it('저장 요청이 도는 사이 다시 고친 칸은 저장 응답이 덮지 않는다', async () => {
    const { result } = await renderLoaded();
    let respond = () => {};
    mockedUpdate.mockReturnValue(
      new Promise((resolve) => {
        respond = () => resolve({ data: CONFIGURED } as never);
      }),
    );

    act(() => result.current.updateField('smtp.port', '465'));
    let saving: Promise<void> = Promise.resolve();
    act(() => {
      saving = result.current.handleSave();
    });
    act(() => result.current.updateField('smtp.host', 'smtp.later.example.com'));
    await act(async () => {
      respond();
      await saving;
    });

    expect(result.current.form['smtp.host']).toBe('smtp.later.example.com');
    // 양성 대조군: 보낸 값 그대로인 칸은 응답 값으로 맞는다
    expect(result.current.form['smtp.port']).toBe('2525');
    expect(result.current.hasChanges).toBe(true);
  });

  it('해제는 clearSmtp 한 번으로 6키를 지우고 미설정 빈 폼으로 돌아간다(미저장 편집 포함)', async () => {
    const { result } = await renderLoaded();

    act(() => result.current.updateField('smtp.username', 'someone-else'));
    await act(async () => {
      await result.current.handleClear();
    });

    expect(mockedClear).toHaveBeenCalledTimes(1);
    expect(result.current.configured).toBe(false);
    expect(result.current.form['smtp.host']).toBe('');
    expect(result.current.form['smtp.username']).toBe('');
    expect(result.current.form['smtp.password']).toBe('');
    expect(result.current.hasChanges).toBe(false);
  });

  it('해제가 실패하면 설정된 상태를 그대로 둔다', async () => {
    mockedClear.mockRejectedValue(new Error('boom'));
    const { result } = await renderLoaded();

    await act(async () => {
      await result.current.handleClear();
    });

    expect(result.current.configured).toBe(true);
    expect(result.current.form['smtp.host']).toBe('smtp.gmail.com');
    expect(result.current.passwordSaved).toBe(true);
    expect(result.current.isClearing).toBe(false);
  });

  it('최초 조회가 실패하면 loadFailed 를 세우고 재시도로 복구된다', async () => {
    mockedGet.mockRejectedValueOnce(new Error('boom'));
    const { result } = await renderLoaded();
    expect(result.current.loadFailed).toBe(true);

    await act(async () => {
      await result.current.retryInitialLoad();
    });
    expect(result.current.loadFailed).toBe(false);
    expect(result.current.form['smtp.host']).toBe('smtp.gmail.com');
  });
});

describe('useSmtpSettingsForm — 편집 충돌 (WD-1985)', () => {
  /** 서버가 준 수정 시각 — 마이크로초까지 문자열 그대로 되돌려 보내야 한다 */
  const stamped = (at: string, host = 'smtp.gmail.com'): ResolvedSettingResponse[] =>
    CONFIGURED.map((r) => ({
      ...r,
      value: r.key === 'smtp.host' ? host : r.value,
      updatedAt: at,
    }));
  const FIRST = '2026-12-25T01:02:03.123456';
  const SECOND = '2026-12-25T04:05:06.654321';
  const baselineOf = (at: string) => Object.fromEntries(CONFIGURED.map((r) => [r.key, at]));

  const conflict409 = (code: string) =>
    new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 409,
      data: { status: 409, code, message: '충돌 사유' },
    } as AxiosResponse);

  beforeEach(() => {
    mockedGet.mockResolvedValue({ data: stamped(FIRST) } as never);
    mockedUpdate.mockResolvedValue({ data: stamped(FIRST) } as never);
  });

  /** 호스트를 고쳐 저장한다 */
  async function editAndSave(result: Awaited<ReturnType<typeof renderLoaded>>['result'], host: string) {
    act(() => result.current.updateField('smtp.host', host));
    await act(async () => {
      await result.current.handleSave();
    });
  }

  /** 첫 저장이 409 EDIT_CONFLICT 로 거부돼 충돌 창이 열린 상태 */
  async function renderConflicted() {
    mockedUpdate.mockRejectedValueOnce(conflict409('EDIT_CONFLICT'));
    const hook = await renderLoaded();
    await editAndSave(hook.result, 'smtp.mine.example.com');
    expect(hook.result.current.conflictOpen).toBe(true);
    return hook;
  }

  it('덮어쓰기 때 입력값이 틀렸으면 PUT 을 보내지 않고 창을 닫아 칸 오류를 보인다', async () => {
    const { result } = await renderConflicted();
    act(() => result.current.updateField('smtp.host', ''));
    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(mockedUpdate).toHaveBeenCalledTimes(1);
    expect(result.current.conflictOpen).toBe(false);
    expect(result.current.errors['smtp.host']).toBeTruthy();
  });

  it('저장은 스냅숏의 updatedAt 을 기준으로 보낸다 — 보내지 않는 비밀번호 키도 기준에는 있다', async () => {
    const { result } = await renderLoaded();

    await editAndSave(result, 'smtp.mine.example.com');

    const sent = mockedUpdate.mock.calls[0][0];
    expect(sent.expectedUpdatedAt).toEqual(baselineOf(FIRST));
    expect(sent.settings).not.toHaveProperty('smtp.password');
  });

  it('저장 응답의 새 시각이 다음 저장의 기준이 되고 다시 조회하지 않는다 — 자기 저장과 충돌하지 않는다', async () => {
    const { result } = await renderLoaded();
    mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);
    mockedGet.mockRejectedValue(new Error('boom'));

    await editAndSave(result, 'smtp.mine.example.com');
    await editAndSave(result, 'smtp.next.example.com');

    expect(mockedUpdate.mock.calls[1][0].expectedUpdatedAt).toEqual(baselineOf(SECOND));
    expect(mockedGet).toHaveBeenCalledTimes(1);
  });

  it('처음 등록한 뒤 이어서 저장해도 방금 등록한 비밀번호를 지우지 않는다', async () => {
    mockedGet.mockResolvedValue({ data: [] } as never);
    const { result } = await renderLoaded();
    mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);

    act(() => {
      result.current.updateField('smtp.password', 'app-secret');
      result.current.updateField('smtp.from_address', 'noreply@example.com');
    });
    await editAndSave(result, 'smtp.mine.example.com');
    expect(result.current.passwordSaved).toBe(true);

    await editAndSave(result, 'smtp.next.example.com');
    expect(mockedUpdate.mock.calls[1][0].settings).not.toHaveProperty('smtp.password');
  });

  it('409 EDIT_CONFLICT 면 토스트 없이 충돌 창을 열고 편집을 남긴다', async () => {
    const { result } = await renderConflicted();

    expect(result.current.form['smtp.host']).toBe('smtp.mine.example.com');
    expect(result.current.hasChanges).toBe(true);
    expect(result.current.isSaving).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('코드가 다른 409 는 창 없이 토스트로 알린다', async () => {
    mockedUpdate.mockRejectedValueOnce(conflict409('OTHER'));
    const { result } = await renderLoaded();

    await editAndSave(result, 'smtp.mine.example.com');

    expect(result.current.conflictOpen).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('충돌 사유');
  });

  it('다시 불러오기는 최신 값으로 바꾸고 편집을 버린 뒤 창을 닫으며, 다음 저장은 새 기준을 보낸다', async () => {
    const { result } = await renderConflicted();
    mockedGet.mockResolvedValue({ data: stamped(SECOND, 'smtp.new.example.com') } as never);

    await act(async () => {
      await result.current.handleConflictReload();
    });

    expect(result.current.form['smtp.host']).toBe('smtp.new.example.com');
    expect(result.current.hasChanges).toBe(false);
    expect(result.current.conflictOpen).toBe(false);

    await editAndSave(result, 'smtp.next.example.com');
    expect(mockedUpdate.mock.calls[1][0].expectedUpdatedAt).toEqual(baselineOf(SECOND));
  });

  it('다시 불러오기가 실패하면 창과 편집을 남기고 알린다', async () => {
    const { result } = await renderConflicted();
    mockedGet.mockRejectedValue(new Error('boom'));

    await act(async () => {
      await result.current.handleConflictReload();
    });

    expect(result.current.conflictOpen).toBe(true);
    expect(result.current.form['smtp.host']).toBe('smtp.mine.example.com');
    expect(toast.error).toHaveBeenCalledWith('최신 내용을 불러오지 못했습니다.');
  });

  it.each(['성공', '실패'])('다시 불러오기 조회 중 창을 닫으면 늦은 %s 는 무시한다', async (outcome) => {
    const { result } = await renderConflicted();
    let settle = () => {};
    mockedGet.mockReturnValue(
      new Promise((resolve, reject) => {
        settle = () =>
          outcome === '성공'
            ? resolve({ data: stamped(SECOND, 'smtp.new.example.com') } as never)
            : reject(new Error('boom'));
      }),
    );

    let reloading: Promise<void> = Promise.resolve();
    act(() => {
      reloading = result.current.handleConflictReload();
    });
    act(() => result.current.setConflictOpen(false));
    await act(async () => {
      settle();
      await reloading;
    });

    expect(result.current.form['smtp.host']).toBe('smtp.mine.example.com');
    expect(result.current.hasChanges).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('덮어쓰기는 기준 키 없이 같은 값을 보내고 창을 닫는다', async () => {
    const { result } = await renderConflicted();

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    const sent = mockedUpdate.mock.calls[1][0];
    expect(sent).not.toHaveProperty('expectedUpdatedAt');
    expect(sent.settings).toEqual(mockedUpdate.mock.calls[0][0].settings);
    expect(result.current.conflictOpen).toBe(false);
    expect(toast.success).toHaveBeenCalledWith('설정이 저장되었습니다.');
  });

  it('그사이 설정이 해제돼 비밀번호 없이 덮어썼으면 다시 입력하라고 지속 안내와 토스트로 알린다', async () => {
    const { result } = await renderConflicted();
    mockedUpdate.mockResolvedValue({
      data: stamped(SECOND, 'smtp.mine.example.com').filter((row) => row.key !== 'smtp.password'),
    } as never);

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(mockedUpdate.mock.calls[1][0].settings).not.toHaveProperty('smtp.password');
    expect(result.current.passwordSaved).toBe(false);
    expect(result.current.passwordNotice).toContain('저장된 비밀번호가 없습니다');
    expect(toast.error).toHaveBeenCalledWith(result.current.passwordNotice);
  });

  it('그사이 다른 관리자가 비밀번호를 바꿨으면 덮어쓴 뒤 내 비밀번호를 다시 입력하라고 알린다', async () => {
    const { result } = await renderConflicted();
    mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(result.current.passwordSaved).toBe(true);
    expect(result.current.passwordNotice).toContain('다른 관리자가 비밀번호를 바꿨습니다');
    expect(toast.error).toHaveBeenCalledWith(result.current.passwordNotice);
  });

  it('비밀번호 안내는 비밀번호 없이 다시 저장해도 남고, 비밀번호를 넣어 저장하면 사라진다', async () => {
    const { result } = await renderConflicted();
    mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);
    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    await editAndSave(result, 'smtp.next.example.com');
    expect(result.current.passwordNotice).toContain('다른 관리자가 비밀번호를 바꿨습니다');

    act(() => result.current.updateField('smtp.password', 'my-secret'));
    await editAndSave(result, 'smtp.next.example.com');
    expect(result.current.passwordNotice).toBeNull();
  });

  it('비밀번호가 그대로면 덮어쓴 뒤 비밀번호 안내를 하지 않는다', async () => {
    const { result } = await renderConflicted();

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(result.current.passwordNotice).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('덮어쓰기가 실패하면 창을 둔 채 토스트로 알린다', async () => {
    const { result } = await renderConflicted();
    mockedUpdate.mockRejectedValueOnce(new Error('boom'));

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(result.current.conflictOpen).toBe(true);
    expect(toast.error).toHaveBeenCalledWith('설정 저장에 실패했습니다.');
  });

  it('새 비밀번호를 넣어 덮어썼으면 비밀번호 안내를 하지 않는다', async () => {
    const { result } = await renderConflicted();
    mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);
    act(() => result.current.updateField('smtp.password', 'new-secret'));

    await act(async () => {
      await result.current.handleConflictOverwrite();
    });

    expect(mockedUpdate.mock.calls[1][0].settings['smtp.password']).toBe('new-secret');
    expect(result.current.passwordNotice).toBeNull();
  });

  describe('비밀번호가 없던 화면의 덮어쓰기 (리뷰 후속)', () => {
    /** 비밀번호 행이 없는 설정을 연 화면에서 저장이 충돌한 상태 */
    async function renderConflictedWithoutPassword() {
      mockedGet.mockResolvedValue({
        data: stamped(FIRST).filter((row) => row.key !== 'smtp.password'),
      } as never);
      const hook = await renderConflicted();
      // 양성 대조군: 비교하는 첫 저장은 「비밀번호 없음」을 빈 값으로 보낸다
      expect(mockedUpdate.mock.calls[0][0].settings['smtp.password']).toBe('');
      return hook;
    }

    it('손대지 않은 빈 비밀번호는 보내지 않고, 남이 등록한 비밀번호가 쓰인다고 알린다', async () => {
      const { result } = await renderConflictedWithoutPassword();
      mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(mockedUpdate.mock.calls[1][0].settings).not.toHaveProperty('smtp.password');
      expect(result.current.passwordSaved).toBe(true);
      expect(result.current.passwordNotice).toContain('다른 관리자가 비밀번호를 바꿨습니다');
    });

    it('사용자 이름이 없으면 인증을 하지 않으므로 비밀번호 안내를 하지 않는다', async () => {
      const { result } = await renderConflictedWithoutPassword();
      act(() => result.current.updateField('smtp.username', ''));
      mockedUpdate.mockResolvedValue({ data: stamped(SECOND, 'smtp.mine.example.com') } as never);

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(result.current.passwordNotice).toBeNull();
    });

    it('여전히 비밀번호가 없으면 지워졌다는 안내를 하지 않는다', async () => {
      const { result } = await renderConflictedWithoutPassword();
      mockedUpdate.mockResolvedValue({
        data: stamped(SECOND).filter((row) => row.key !== 'smtp.password'),
      } as never);

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(result.current.passwordNotice).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  describe('설정 해제 (리뷰 후속)', () => {
    async function renderClearConflicted() {
      mockedClear.mockRejectedValueOnce(conflict409('EDIT_CONFLICT'));
      const hook = await renderLoaded();
      act(() => hook.result.current.updateField('smtp.username', 'someone-else'));
      await act(async () => {
        await hook.result.current.handleClear();
      });
      return hook;
    }

    it('해제도 기준을 보내고, 409 EDIT_CONFLICT 면 화면과 편집을 둔 채 해제 충돌 창을 연다', async () => {
      const { result } = await renderClearConflicted();

      expect(mockedClear).toHaveBeenCalledWith(baselineOf(FIRST));
      expect(result.current.conflictOpen).toBe(true);
      expect(result.current.conflictAction).toBe('clear');
      expect(result.current.configured).toBe(true);
      expect(result.current.form['smtp.username']).toBe('someone-else');
      expect(result.current.isClearing).toBe(false);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it('해제 충돌 창의 덮어쓰기는 저장이 아니라 기준 없는 해제다', async () => {
      const { result } = await renderClearConflicted();

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(mockedClear).toHaveBeenLastCalledWith(undefined);
      expect(mockedUpdate).not.toHaveBeenCalled();
      expect(result.current.conflictOpen).toBe(false);
      expect(result.current.configured).toBe(false);
    });

    it('기준 없는 해제가 실패하면 창을 둔 채 토스트로 알린다', async () => {
      const { result } = await renderClearConflicted();
      mockedClear.mockRejectedValueOnce(new Error('boom'));

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(result.current.conflictOpen).toBe(true);
      expect(result.current.configured).toBe(true);
      expect(toast.error).toHaveBeenCalledWith('SMTP 설정 해제에 실패했습니다.');
    });

    it('해제 충돌 뒤 저장이 충돌하면 덮어쓰기는 다시 저장이다', async () => {
      const { result } = await renderClearConflicted();
      act(() => result.current.setConflictOpen(false));
      mockedUpdate.mockRejectedValueOnce(conflict409('EDIT_CONFLICT'));
      await editAndSave(result, 'smtp.mine.example.com');
      expect(result.current.conflictAction).toBe('save');

      await act(async () => {
        await result.current.handleConflictOverwrite();
      });

      expect(mockedUpdate).toHaveBeenCalledTimes(2);
      expect(mockedClear).toHaveBeenCalledTimes(1);
    });
  });
});
