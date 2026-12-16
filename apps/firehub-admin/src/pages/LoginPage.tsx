import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import axios from 'axios';
import { Flame } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';

import { platformAuthApi } from '@/api/platform-auth';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { useAuth } from '@/hooks/useAuth';
import type { LoginFormData } from '@/lib/validations/auth';
import { loginSchema } from '@/lib/validations/auth';
import type { ErrorResponse } from '@/types/platform';

/**
 * 운영자 로그인.
 *
 * **D-1**: 오류 문구는 자격증명 오류와 "플랫폼 롤 없음"을 구별하지 않는다. 백엔드가 두 경우를
 * 같은 예외·같은 메시지로 던지는 것은 의도된 반(反)열거 설계이고, 프런트가 전용 문구를 만들면
 * 그 오라클을 다시 연다. 콘솔 정체성은 전부 로그인 **전** 화면(고정 라벨·안내문·문서 제목)에 둔다.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const { login } = useAuth();
  // 사용자 0명일 때만 첫 운영자 가입 진입점을 보인다(WD-749). 조회 실패는 "없음"으로 취급해
  // 진입점을 숨긴다 — 일시 장애로 가입 문을 잘못 열어 보이지 않게 하고, 로그인은 그대로 쓸 수 있다.
  const bootstrap = useQuery({
    queryKey: ['platform-auth', 'bootstrap-status'],
    queryFn: async () => (await platformAuthApi.bootstrapStatus()).data,
    retry: false,
  });
  const [serverError, setServerError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginFormData>({ resolver: zodResolver(loginSchema) });

  const onSubmit = async (data: LoginFormData) => {
    setServerError(null);
    setIsSubmitting(true);
    try {
      await login(data.username, data.password);
      navigate('/tenants', { replace: true });
    } catch (error) {
      // 401(자격증명 오류·비활성)과 429(시도 횟수 초과로 계정 잠금, WD-312)는 서버 메시지를 그대로 쓴다 —
      // 잠금을 고정 문구로 바꾸면 사용자가 잠긴 줄 모르고 서버 장애로 오해한다.
      // 5xx/네트워크만 고정 문구로 대체한다(서버 메시지가 없거나 내부 사정이라 쓸모없다).
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (axios.isAxiosError(error) && (status === 401 || status === 429)) {
        const message = (error.response?.data as ErrorResponse | undefined)?.message;
        setServerError(
          message ??
            (status === 429
              ? '로그인 시도 횟수를 초과하였습니다. 잠시 후 다시 시도해 주세요.'
              : '아이디 또는 비밀번호가 올바르지 않습니다.'),
        );
      } else {
        setServerError('로그인 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-2">
            <Flame className="h-6 w-6" aria-hidden />
            <span className="text-lg font-semibold">Smart Fire Hub</span>
          </div>
          {/* 평면 라벨(고정). 테넌트 브랜딩을 읽지 않는다 — 운영자 토큰에는 테넌트가 없다. */}
          <span className="text-sm text-muted-foreground">운영자 콘솔</span>
        </div>

        <Card>
          <CardContent className="pt-6">
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
              <FormField label="아이디" htmlFor="username" error={errors.username?.message}>
                <Input
                  id="username"
                  autoComplete="username"
                  // 모바일이 첫 글자를 대문자로 바꾸거나 자동 수정하지 않게 한다(WD-269).
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={isSubmitting}
                  // 오류 문구와의 aria 연결은 화면이 만든다(admin 공통 규칙) — FormField 는 error(=errors.x?.message) 가 truthy 일 때만 오류 노드를 그리므로, 노드가 그려질 때만 `${htmlFor}-error` 를 가리키고 없을 때는 속성 자체를 긋지 않는다(WD-1576).
                  aria-invalid={errors.username?.message ? true : undefined}
                  aria-describedby={errors.username?.message ? 'username-error' : undefined}
                  {...register('username')}
                />
              </FormField>

              <FormField label="비밀번호" htmlFor="password" error={errors.password?.message}>
                <PasswordInput
                  id="password"
                  autoComplete="current-password"
                  disabled={isSubmitting}
                  aria-invalid={errors.password?.message ? true : undefined}
                  aria-describedby={errors.password?.message ? 'password-error' : undefined}
                  {...register('password')}
                />
              </FormField>

              {serverError && <InlineBanner variant="warning">{serverError}</InlineBanner>}

              <Button type="submit" size="lg" className="w-full" disabled={isSubmitting}>
                {isSubmitting ? '로그인 중...' : '로그인'}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* 비밀번호 찾기 링크는 두지 않는다. 가입 링크는 사용자가 한 명도 없을 때(첫 운영자 부트스트랩)만 보이고,
            그 뒤 운영자 계정은 승격으로만 생긴다. */}
        {bootstrap.data?.available === true && (
          <p className="text-center text-sm text-muted-foreground">
            아직 운영자 계정이 없습니다.{' '}
            <Link to="/signup" className="font-medium text-foreground underline">
              첫 운영자 계정 만들기
            </Link>
          </p>
        )}
        <p className="text-center text-sm text-muted-foreground">
          이 콘솔은 플랫폼 운영자 전용입니다. 워크스페이스 사용자는 조직 주소로 로그인하세요.
        </p>
      </div>
    </main>
  );
}
