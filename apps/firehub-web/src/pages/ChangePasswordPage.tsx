import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { authApi } from '../api/auth';
import { usersApi } from '../api/users';
import { PendingSubmitButton } from '../components/PendingSubmitButton';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader } from '../components/ui/card';
import { FormField } from '../components/ui/form-field';
import { PasswordInput } from '../components/ui/password-input';
import { useAuth } from '../hooks/useAuth';
import { useGuardedSubmit } from '../hooks/useSubmitGuard';
import {
  applyFieldErrors,
  extractApiError,
  isUserSwitchedError,
  isWrongCurrentPasswordError,
  PASSWORD_CHANGE_FAILED_MESSAGE,
} from '../lib/api-error';
import { deepLinkPath } from '../lib/deep-link';
import { PASSWORD_HELP_TEXT } from '../lib/temp-password';
import type { ChangePasswordFormData } from '../lib/validations/user';
import { forcedPasswordChangeSchema } from '../lib/validations/user';

/**
 * 첫 로그인 비밀번호 변경 강제 화면(WD-2, 와이어프레임 ⑤).
 *
 * <p>AppLayout 밖의 인증 레이아웃(디자인 시스템 05 §E)이다 — 변경 전에는 사이드바·헤더가 부르는 API 가
 * 전부 403 이므로 레이아웃을 그리지 않는다. 가드 순서는 스펙대로 인증 → 비밀번호 → 테넌트 — 테넌트가 없어도
 * 이 화면에서 변경할 수 있고, 성공 후에는 처음 열려던 주소(없으면 `/`)로 간다(WD-2094). 거기서 ProtectedRoute 가
 * 멤버십 1개면 바로 진입, 여러 개면 워크스페이스 선택 화면을 보여 준다. 화면에서 벗어나는 길은 로그아웃 링크 하나뿐이다.
 */
export default function ChangePasswordPage() {
  const { isLoading, isAuthenticated, user, mustChangePassword, completePasswordChange, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // 변경 뒤 갈 곳(WD-2094) — 아래 navigate 와 Navigate 가 같은 값을 써, 표식이 꺼지는 렌더와 navigate 의 순서에 기대지 않는다.
  // ProtectedRoute 가 실은 사용자와 지금 사용자가 같을 때만 열려던 주소를 쓴다(WD-276).
  const carried = location.state as { userId?: number } | null;
  const redirectTo = user && carried?.userId === user.id ? deepLinkPath(location.state) : '/';
  // 사용자 바뀜으로 `/` 이동 중이면 폼을 잠가 둔다 — 이동이 취소(떠나기 확인 거부)돼도 이미 바뀐 비밀번호를 다시 제출하지 않게(WD-1122)
  const [switchedAway, setSwitchedAway] = useState(false);
  const {
    register,
    handleSubmit,
    setError,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordFormData>({
    resolver: zodResolver(forcedPasswordChangeSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
  });

  const onSubmit = async (data: ChangePasswordFormData) => {
    // 이미 바뀐 비밀번호를 Enter 로 다시 제출하지 않게 한다(WD-1122)
    if (switchedAway) return;
    try {
      await usersApi.changePassword({ currentPassword: data.currentPassword, newPassword: data.newPassword });
    } catch (error) {
      // 검증 400 은 해당 입력 아래로 (WD-270)
      if (applyFieldErrors(error, setError, Object.keys(forcedPasswordChangeSchema.shape))) return;
      // 현재(임시) 비밀번호가 틀리면 서버가 400 + 메시지를 준다 — 폼 상단 alert 로 보인다.
      setError('root', { message: extractApiError(error, PASSWORD_CHANGE_FAILED_MESSAGE) });
      // 현재 비밀번호가 틀린 경우에만 그 칸으로 포커스를 옮긴다(WD-572). 그 밖의 오류(403·429·5xx·네트워크)는 다시 누를 버튼에 둔다.
      if (isWrongCurrentPasswordError(error)) setFocus('currentPassword');
      return;
    }
    // 서버 표식은 이미 내려갔다 — refresh 로 pwc 가 꺼진 토큰을 받아야 다른 API 가 열린다.
    // refresh 는 테넌트를 유지(멤버십 1개면 로그인 때 자동 선택됨)하거나 null(여러 개)로 준다 →
    // 갈 곳(redirectTo)에서 ProtectedRoute 가 바로 진입 또는 선택 화면으로 나눈다.
    try {
      await completePasswordChange();
    } catch (error) {
      // 다른 사용자 감지(WD-1122) — 이미 `/` 로 하드 이동 중이다. 성공 토스트·navigate·로그아웃 어느 것도 하지 않는다.
      if (isUserSwitchedError(error)) {
        setSwitchedAway(true);
        return;
      }
      // 비밀번호는 이미 바뀌어 이 폼을 다시 제출하면 400 이다(데드엔드). refresh 가 실패했다면 세션을
      // 정리하고 새 비밀번호로 다시 로그인하게 보낸다. 변경 자체는 성공했으므로 error 가 아니라 비차단 경고(06 §D),
      // 문구는 토스트 규칙대로 한 문장·마침표 없음.
      // 로그아웃은 /login 하드 리로드라 여기서 띄운 토스트는 사라진다 — 로그인 화면에서 보이게 맡긴다(WD-276).
      // 서버 로그아웃은 여기서 보내지 않는다(serverLogout: false) — 401 이면 서버가 이미 세션을 끝냈고,
      // 401 이 아닌 실패(5xx·네트워크)면 이 시점의 액세스 토큰이 이미 비어 POST 가 401 이 나 리프레시 토큰도
      // 지우지 못하며, 되려 다른 기기의 세션까지 한꺼번에 끊는다(WD-1141 반려 2차 2·반려 3차 3).
      // 세션 종료 표식(sessionEndStarted)은 갱신 실패로 세션을 끝내는 자리에서만 401 자리에 켜지므로, 이 호출이 표식에 기대지 않는다 —
      // 갱신 실패 자리에서도 여기서 표식 읽기·POST 판단을 새로 하지 않고 위 옵션으로 한 번에 가른다.
      // 다만 이 브라우저에 남은 리프레시 쿠키·토큰 패밀리는 서버에서 끝내야 한다 — 그대로 두면 다음 사람이 이 브라우저에서
      // 세션을 되살릴 수 있다. 이 세션 전용 엔드포인트라 다른 기기는 건드리지 않고(WD-1176), 실패해도 로그인 화면 이동은 막지 않는다.
      // 현재 사용자 id 를 함께 보내, 다른 탭의 다른 사용자 로그인으로 공유 쿠키가 바뀌었으면 서버가 아무것도 끊지 않게 한다.
      if (user) {
        await authApi.logoutSession(user.id).catch(() => {});
      }
      await logout({
        notice: '비밀번호가 변경되어 새 비밀번호로 다시 로그인해야 합니다',
        serverLogout: false,
      });
      return;
    }
    toast.success('비밀번호가 변경되었습니다');
    navigate(redirectTo, { replace: true });
  };
  const submitForm = useGuardedSubmit(handleSubmit, onSubmit);

  // 부팅 refresh 가 끝나기 전에는 표식을 모른다 — 성급히 리다이렉트하지 않고 스피너만 보인다.
  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" aria-label="불러오는 중" />
      </div>
    );
  }
  // 세션이 끝난 채 새로고침했다 — 다음에 누가 로그인할지 모르므로 열려던 주소를 넘기지 않는다(WD-276).
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  // 표식이 꺼진 사용자(이미 변경했거나 대상이 아님)는 돌려보낸다 — 주소로 직접 들어오면 state 가 없어 홈이다.
  if (!mustChangePassword) return <Navigate to={redirectTo} replace />;

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-1 text-center">
          {/* CardTitle 은 <div> 라 heading 이 아니다 — 인증 화면은 카드가 곧 페이지이므로 h1 을 직접 쓴다(#433). */}
          <h1 className="text-2xl leading-8 font-semibold tracking-tight">비밀번호 변경</h1>
          <CardDescription className="break-keep">관리자가 발급한 임시 비밀번호입니다. 계속하려면 새 비밀번호를 설정하세요.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submitForm} className="space-y-4" noValidate>
            {errors.root && (
              <p role="alert" className="text-sm text-destructive">
                {errors.root.message}
              </p>
            )}
            <FormField label="현재(임시) 비밀번호" htmlFor="current-password" error={errors.currentPassword?.message} required>
              <PasswordInput
                id="current-password"
                autoComplete="current-password"
                autoFocus
                aria-invalid={!!errors.currentPassword}
                {...register('currentPassword')}
              />
            </FormField>
            <FormField label="새 비밀번호" htmlFor="new-password" error={errors.newPassword?.message} required>
              <PasswordInput
                id="new-password"
                autoComplete="new-password"
                aria-invalid={!!errors.newPassword}
                aria-describedby="new-password-help"
                {...register('newPassword')}
              />
              {/* 상한은 UTF-8 바이트라 한글이 3바이트로 세어짐을 함께 알린다 (WD-605) */}
              <p id="new-password-help" className="text-[13px] text-muted-foreground">
                {PASSWORD_HELP_TEXT}
              </p>
            </FormField>
            <FormField label="새 비밀번호 확인" htmlFor="confirm-password" error={errors.confirmPassword?.message} required>
              <PasswordInput
                id="confirm-password"
                autoComplete="new-password"
                aria-invalid={!!errors.confirmPassword}
                {...register('confirmPassword')}
              />
            </FormField>
            <PendingSubmitButton className="w-full" size="lg" pending={isSubmitting || switchedAway}>
              {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              변경하고 계속
            </PendingSubmitButton>
          </form>
        </CardContent>
        <CardFooter className="flex justify-center">
          {/* 변경 화면의 유일한 탈출 경로 — 로그인 화면 이동은 logout 이 하드 리로드로 한다(WD-276) */}
          <Button variant="link" type="button" onClick={() => void logout()}>
            로그아웃
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
