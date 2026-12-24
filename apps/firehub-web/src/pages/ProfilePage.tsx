import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { PageHeading } from '@/components/PageHeading';
import { FormField } from '@/components/ui/form-field';
import { applyFieldErrors, extractApiError, isWrongCurrentPasswordError } from '@/lib/api-error';
import { isFocusDropped } from '@/lib/focus-lost';

import { usersApi } from '../api/users';
import { PendingSubmitButton } from '../components/PendingSubmitButton';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { Separator } from '../components/ui/separator';
import { useAuth } from '../hooks/useAuth';
import { useRhfDirtyReader } from '../hooks/useRhfDirtyReader';
import { useGuardedSubmit } from '../hooks/useSubmitGuard';
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard';
import { PASSWORD_HELP_TEXT } from '../lib/temp-password';
import type { ChangePasswordFormData,UpdateProfileFormData } from '../lib/validations/user';
import { changePasswordSchema,updateProfileSchema } from '../lib/validations/user';

/**
 * 서버 문구에 한글이 있으면 그대로, 없으면(빈 문구·영어 문구 「Request timed out」 등) 한국어 대체 문구를 쓴다(WD-640).
 * 서버의 구체 문구는 살리되, 한국어 화면에 영어 원문이 새지 않게 한다.
 */
function koreanOr(message: string, fallback: string): string {
  return /[가-힣]/.test(message) ? message : fallback;
}

/**
 * 저장된 프로필 → 폼 값. 이메일이 비어 있으면(null·undefined) 로그인 계정(username)으로 채운다 — 처음 불러올 때와 저장 직후(다시 읽기
 * 실패 시)가 같은 규칙을 쓰게 한곳에 둔다(WD-654).
 */
function toProfileFormValues(name: string, email: string | null | undefined, username: string | undefined): UpdateProfileFormData {
  return { name, email: email ?? username ?? '' };
}

/**
 * 비밀번호 폼의 미저장 판정에서 브라우저가 스스로 채운 「현재 비밀번호」는 빈 칸으로 본다 — 사용자가 입력한 것이 아니고 다시 채워진다 (WD-1801).
 * `:autofill` 을 모르는 환경에서는 matches 가 던지므로, 채워지지 않은 것으로 봐 묻는다(안전한 쪽).
 */
function ignoreAutofilledPassword(values: ChangePasswordFormData): ChangePasswordFormData {
  try {
    if (document.getElementById('current-password')?.matches(':autofill')) return { ...values, currentPassword: '' };
  } catch {
    // 모르는 의사 클래스 — 값을 그대로 둔다
  }
  return values;
}

export default function ProfilePage() {
  const { user, refreshUser, applySavedProfile } = useAuth();

  const profileForm = useForm<UpdateProfileFormData>({
    resolver: zodResolver(updateProfileSchema),
    defaultValues: {
      name: '',
      email: '',
    },
  });

  // 비밀번호 변경 폼은 onChange 모드 — 새/확인 비밀번호 불일치를 입력 시점에 즉시 인라인으로 노출 (이슈 #70)
  const passwordForm = useForm<ChangePasswordFormData>({
    resolver: zodResolver(changePasswordSchema),
    mode: 'onChange',
    defaultValues: {
      currentPassword: '',
      newPassword: '',
      confirmPassword: '',
    },
  });

  // 저장하지 않은 입력이 있으면 떠나기 전에 묻는다 — 저장된 값과 직접 비교한다. 저장 뒤 폼은 resetProfile 로 맞춰야 기준선이 따라간다 (WD-1801)
  const { readIsDirty: readProfileDirty, resetToSaved: resetProfile } = useRhfDirtyReader(profileForm);
  // 비밀번호 칸의 저장된 값은 빈 칸이다 — 변경에 성공하면 reset 으로 다시 빈 칸이 된다. 확인 창은 하나라 두 폼의 판정을 묶는다 (WD-1801)
  const { readIsDirty: readPasswordDirty } = useRhfDirtyReader(passwordForm, { project: ignoreAutofilledPassword });
  const readDirty = useCallback(() => readProfileDirty() || readPasswordDirty(), [readProfileDirty, readPasswordDirty]);
  const { dialog: leaveDialog } = useUnsavedChangesGuard(readDirty);

  // 이메일 칸에 입력(변경 이벤트)이 있었는지 — 값 비교로는 「로그인 계정으로 채워진 채 그대로」와 「같은 값을 일부러 다시 입력」을
  // 가를 수 없고, dirtyFields 도 기본값과 같은 값이면 false 라 같은 한계가 있다. 그래서 입력 이벤트로 가린다(WD-1665 리뷰 후속).
  // 폼 전체를 채울 때만 「손대지 않음」으로 되돌린다 — user 가 바뀌어도 쓰던 이메일은 남으므로 손댄 것도 그대로다 (WD-1856)
  const emailEditedRef = useRef(false);
  // 폼을 마지막으로 맞춘 사용자와 저장된 값 — 다시 조회됐을 때 쓰던 칸을 가른다 (WD-1856)
  const filledRef = useRef<{ userId: number | undefined; values: UpdateProfileFormData } | null>(null);
  const fillProfile = useCallback((userId: number | undefined, values: UpdateProfileFormData) => {
    emailEditedRef.current = false;
    filledRef.current = { userId, values };
    resetProfile(values);
  }, [resetProfile]);

  // 사용자 정보가 다시 조회되면(저장 뒤 다시 읽기·소유권 이전 뒤 세션 갱신) 쓰던 칸은 두고 나머지만 새 값으로 바꾼다 (WD-1856).
  // 폼 전체를 건너뛰지 않는 이유: 손대지 않은 칸이 옛 값으로 남아, 저장할 때 밖에서 바뀐 값을 되돌린다.
  // 처음 채울 때와 다른 사용자로 바뀌었을 때는 모두 채운다.
  const { getValues: getProfileValues, setValue: setProfileValue } = profileForm;
  useEffect(() => {
    if (!user) return;
    const saved = toProfileFormValues(user.name, user.email, user.username);
    const filled = filledRef.current;
    if (filled?.userId !== user.id) {
      fillProfile(user.id, saved);
      return;
    }
    const nameEdited = getProfileValues('name') !== filled.values.name;
    filledRef.current = { userId: user.id, values: saved };
    // 쓰던 칸의 커서와 오류를 건드리지 않게, 미저장 판정의 기준만 옮긴 뒤 손대지 않은 칸만 바꾼다
    resetProfile(saved, { keepValues: true, keepErrors: true });
    if (!nameEdited) setProfileValue('name', saved.name);
    if (!emailEditedRef.current) setProfileValue('email', saved.email);
  }, [user, fillProfile, resetProfile, getProfileValues, setProfileValue]);

  // 저장이 끝나면 폼을 저장된 값으로 다시 채워 그동안 친 글은 사라진다 — 그래서 요청이 도는 동안 잠근다.
  // disabled 는 초점을 잃으므로 readOnly 를 쓴다. formState.isSubmitting 은 쓰지 않는다 — 요청을 보내지 않는 입력 검사 동안에도
  // 켜져 오류 칸이 잠긴 채 초점을 받고, 폼을 다시 채우면(form.reset) 요청이 남아 있어도 꺼진다 (WD-1856)
  const [savingProfile, setSavingProfile] = useState(false);

  const saveProfile = async (data: UpdateProfileFormData) => {
    // 서버에 실제로 보내는 값 — 빈 칸은 ''(빈 문자열)로 보낸다. 서버는 email 을 생략하면 저장된 이메일을 유지하고 ''
    // 일 때만 지우므로, 사용자가 비운 뜻을 전하려면 생략이 아니라 ''를 보내야 한다(WD-1665). 저장 뒤 폼도 이 값 기준으로 맞춘다.
    // 저장된 이메일이 없어 칸이 로그인 계정으로 채워진 채 손대지 않았으면 email 을 보내지 않는다(생략=유지) — 이름만 바꿨는데 로그인
    // 계정이 이메일로 저장되고 감사에 「이메일 변경」이 남지 않게(WD-1665). 사용자가 칸을 고쳤으면 같은 값이어도 보낸다(리뷰 후속).
    const untouchedFallback = !user?.email && !emailEditedRef.current;
    const sent = { name: data.name, email: untouchedFallback ? undefined : (data.email ?? '') };
    // 원래 이메일이 있던 사용자가 비워 저장했을 때만 「삭제했다」고 안내한다 — 원래 없던(칸은 로그인 계정으로 채워짐) 사용자는 지운 것이 없다(WD-1665).
    const clearedEmail = sent.email === '' && !!user?.email;
    // 두 토스트(성공·다시 읽기 실패)에 같은 삭제 안내를 붙인다 — 문구가 두 곳에서 갈라지지 않게 한곳에서 만든다
    const clearedNote = clearedEmail ? ' 이메일을 삭제했습니다.' : '';
    try {
      profileForm.clearErrors();
      await usersApi.updateMe(sent);
    } catch (error) {
      // 검증 400 은 해당 입력 아래로 — 이름 오류가 이메일 칸 밑 폼 오류로 보이던 문제 (WD-275)
      if (applyFieldErrors(error, profileForm.setError, Object.keys(updateProfileSchema.shape))) return;
      // 필드 오류가 없으면 서버의 구체 문구(예: 이메일 중복, 서버 오류 안내)를 그대로 보인다(WD-640). 예전에는 문구가 비거나 영어면
      // 무조건 「입력값을 확인하세요.」라 네트워크 실패처럼 입력과 무관한 실패도 입력 탓으로 안내했다. 응답이 없거나 한국어가 아닌 문구
      // (게이트웨이·프록시의 영어 문구 등)면 일반 문구를 쓴다.
      profileForm.setError('root', {
        message: koreanOr(extractApiError(error, ''), '프로필을 저장하지 못했습니다. 잠시 후 다시 시도하세요.'),
      });
      return;
    }

    // 보낸 값이 이제 저장된 값이다 — 먼저 맞춰 둬야 위 effect 가 쓰던 글로 보지 않고 다시 읽은 user 로 폼을 맞춘다 (WD-1856)
    fillProfile(user?.id, toProfileFormValues(sent.name, sent.email || null, user?.username));

    // 저장은 끝났다 — 다시 읽기 실패를 저장 실패로 안내하지 않는다(WD-654). 안내는 하나만:
    // 성공이면 토스트(폼은 바뀐 user 로 위 effect 가 맞춘다), 실패면 보낸 값 그대로 두고 새로고침 안내.
    try {
      await refreshUser();
      toast.success(`프로필이 업데이트되었습니다.${clearedNote}`);
    } catch (error) {
      console.warn('프로필 저장 후 사용자 정보를 다시 불러오지 못했습니다.', error);
      // 인증 상태의 user 도 저장한 값으로 맞춘다(WD-665) — 폼만 바꾸면 헤더·아바타가 새로고침 전까지 예전 이름을 보였다.
      // 빈 칸은 ''로 보냈고 서버는 이메일을 지웠으므로 null 로 둔다(WD-1665). user 가 바뀌면 위 effect 가 폼도 같은 규칙으로 맞춘다.
      applySavedProfile({ name: sent.name, email: sent.email || null });
      toast.success(`저장은 완료되었습니다.${clearedNote} 최신 정보는 새로고침하면 반영됩니다.`);
    }
  };

  const onProfileSubmit = async (data: UpdateProfileFormData) => {
    setSavingProfile(true);
    try {
      await saveProfile(data);
    } finally {
      setSavingProfile(false);
    }
  };

  // 변경에 성공하면 폼을 비워 그동안 친 글이 사라지므로 비밀번호 칸도 요청이 도는 동안 잠근다 (WD-1856)
  const [changingPassword, setChangingPassword] = useState(false);
  // 잠긴 칸에 초점을 주면 낭독기가 「읽기 전용」으로 읽으므로, 틀린 비밀번호 칸으로는 잠금이 풀린 뒤에 옮긴다.
  // 그동안 다른 칸(이름 등)에 쓰고 있었으면 빼앗지 않는다 — 초점이 이 폼 안에 있거나 아무 데도 없을 때만 (WD-1856)
  const passwordFormRef = useRef<HTMLFormElement>(null);
  const focusCurrentPasswordRef = useRef(false);
  const { setFocus: focusPasswordField } = passwordForm;
  useEffect(() => {
    if (changingPassword || !focusCurrentPasswordRef.current) return;
    focusCurrentPasswordRef.current = false;
    const active = document.activeElement;
    if (isFocusDropped(active) || passwordFormRef.current?.contains(active)) focusPasswordField('currentPassword');
  }, [changingPassword, focusPasswordField]);

  const onPasswordSubmit = async (data: ChangePasswordFormData) => {
    setChangingPassword(true);
    try {
      passwordForm.clearErrors();
      await usersApi.changePassword({
        currentPassword: data.currentPassword,
        newPassword: data.newPassword,
      });
      passwordForm.reset();
      toast.success('비밀번호가 변경되었습니다.');
    } catch (error) {
      // 검증 400 은 해당 입력 아래로 (WD-270). 검증 실패 최상위 문구(「입력값이 올바르지 않습니다.」, 구버전 "Validation failed")는 항상 필드 errors 와 함께 오므로 여기서 끝난다(#72 대체 불필요).
      if (applyFieldErrors(error, passwordForm.setError, Object.keys(changePasswordSchema.shape))) return;
      // 현재 비밀번호 불일치는 서버가 「현재 비밀번호가 올바르지 않습니다」를 보내므로 서버 문구를 쓴다. 응답이 없을 때(네트워크 실패)
      // 대체 문구가 「현재 비밀번호가 올바르지 않습니다.」면 맞는 비밀번호를 넣은 사용자를 오도한다(WD-640).
      passwordForm.setError('root', {
        message: koreanOr(extractApiError(error, ''), '비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도하세요.'),
      });
      // 현재 비밀번호가 틀린 경우에만 그 칸으로 포커스를 옮긴다(WD-572). 그 밖의 오류와 프로필 저장 실패는 다시 누를 버튼에 둔다.
      // 이때는 칸이 아직 잠겨 있어 위 effect 가 풀린 뒤에 옮긴다 (WD-1856)
      focusCurrentPasswordRef.current = isWrongCurrentPasswordError(error);
    } finally {
      setChangingPassword(false);
    }
  };

  // 두 폼은 서로 다른 요청이라 잠금도 따로다
  const submitProfile = useGuardedSubmit(profileForm.handleSubmit, onProfileSubmit);
  const submitPassword = useGuardedSubmit(passwordForm.handleSubmit, onPasswordSubmit);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeading>내 프로필</PageHeading>

      <Card>
        <CardHeader>
          <CardTitle>프로필 정보</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={submitProfile} className="space-y-4">
            {/* 로그인 계정(username)은 변경 불가 — 사용자가 자신의 로그인 이메일을 항상 확인할 수 있도록 읽기 전용으로 표시한다 */}
            <FormField
              label="로그인 계정"
              htmlFor="profile-username"
            >
              <Input
                id="profile-username"
                type="text"
                // 로그인 계정 칸임을 브라우저·비밀번호 관리자에 알려 아래 비밀번호 변경 폼과 계정을 연결하게 한다 (WD-538)
                autoComplete="username"
                value={user?.username ?? ''}
                readOnly
                disabled
                className="bg-muted cursor-not-allowed"
              />
            </FormField>
            <FormField
              label="이름"
              htmlFor="profile-name"
              error={profileForm.formState.errors.name?.message}
            >
              {/* maxLength를 Zod 스키마·DB 컬럼(50자)과 일치시켜 브라우저 레벨에서 입력을 차단한다 (#26, WD-125) */}
              <Input
                id="profile-name"
                type="text"
                maxLength={50}
                // 이름 칸 표준 자동완성 값 — 가입 화면과 같게 맞춘다 (WD-538)
                autoComplete="name"
                readOnly={savingProfile}
                className="read-only:opacity-50"
                {...profileForm.register('name')}
              />
            </FormField>
            <FormField
              label="이메일"
              htmlFor="profile-email"
              error={profileForm.formState.errors.email?.message}
            >
              <Input
                id="profile-email"
                type="email"
                placeholder="email@example.com"
                // 이메일 칸 표준 자동완성 값 — 가입 화면과 같게 맞춘다 (WD-538)
                autoComplete="email"
                readOnly={savingProfile}
                className="read-only:opacity-50"
                {...profileForm.register('email', {
                  onChange: () => { emailEditedRef.current = true; },
                })}
              />
            </FormField>
            {profileForm.formState.errors.root && (
              <p className="text-sm text-destructive">{profileForm.formState.errors.root.message}</p>
            )}
            <PendingSubmitButton pending={savingProfile}>
              {savingProfile ? '저장 중...' : '저장'}
            </PendingSubmitButton>
          </form>
        </CardContent>
      </Card>

      <Separator />

      <Card>
        <CardHeader>
          <CardTitle>비밀번호 변경</CardTitle>
        </CardHeader>
        <CardContent>
          <form ref={passwordFormRef} onSubmit={submitPassword} className="space-y-4">
            <FormField
              label="현재 비밀번호"
              htmlFor="current-password"
              error={passwordForm.formState.errors.currentPassword?.message}
            >
              <Input
                id="current-password"
                type="password"
                // 저장된 현재 비밀번호를 채울 수 있게 한다 — 강제 변경 화면과 같은 값 (WD-538)
                autoComplete="current-password"
                readOnly={changingPassword}
                className="read-only:opacity-50"
                {...passwordForm.register('currentPassword')}
              />
            </FormField>
            <FormField
              label="새 비밀번호"
              htmlFor="new-password"
              error={passwordForm.formState.errors.newPassword?.message}
            >
              {/* 강제 변경 화면과 같은 규칙 안내 (WD-270) */}
              <Input
                id="new-password"
                type="password"
                // 새 비밀번호 칸임을 알려 비밀번호 관리자가 현재 값 대신 새 값 생성·저장을 제안하게 한다 (WD-538)
                autoComplete="new-password"
                aria-invalid={!!passwordForm.formState.errors.newPassword}
                aria-describedby={
                  passwordForm.formState.errors.newPassword ? 'new-password-help new-password-error' : 'new-password-help'
                }
                readOnly={changingPassword}
                className="read-only:opacity-50"
                {...passwordForm.register('newPassword')}
              />
              {/* 상한은 UTF-8 바이트라 한글이 3바이트로 세어짐을 함께 알린다 (WD-605) */}
              <p id="new-password-help" className="text-[13px] text-muted-foreground">
                {PASSWORD_HELP_TEXT}
              </p>
            </FormField>
            <FormField
              label="비밀번호 확인"
              htmlFor="confirm-password"
              error={passwordForm.formState.errors.confirmPassword?.message}
            >
              <Input
                id="confirm-password"
                type="password"
                // 확인 칸도 새 비밀번호와 같은 값으로 묶어 관리자가 같은 생성 값을 채우게 한다 (WD-538)
                autoComplete="new-password"
                readOnly={changingPassword}
                className="read-only:opacity-50"
                {...passwordForm.register('confirmPassword')}
              />
            </FormField>
            {passwordForm.formState.errors.root && (
              <p className="text-sm text-destructive">{passwordForm.formState.errors.root.message}</p>
            )}
            <PendingSubmitButton pending={changingPassword}>
              {changingPassword ? '변경 중...' : '비밀번호 변경'}
            </PendingSubmitButton>
          </form>
        </CardContent>
      </Card>

      {leaveDialog}
    </div>
  );
}
