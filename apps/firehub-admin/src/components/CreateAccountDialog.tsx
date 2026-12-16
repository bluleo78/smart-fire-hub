import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { Info, Loader2 } from 'lucide-react';
import { type RefObject, startTransition, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { accountsApi, PLATFORM_ACCOUNTS_KEY } from '@/api/accounts';
import { CredentialsResult } from '@/components/CredentialsResult';
import { TemporaryPasswordField } from '@/components/TemporaryPasswordField';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { PLATFORM_USER_SEARCH_KEY } from '@/hooks/usePlatformUserSearch';
import { applyServerFieldErrors, isForbidden, serverMessage } from '@/lib/http-errors';
import { generateTemporaryPassword } from '@/lib/temp-password';
import type { CreateAccountFormData } from '@/lib/validations/account';
import { createAccountSchema } from '@/lib/validations/account';
import type { ErrorResponse, PlatformAccountResponse } from '@/types/platform';

interface CreateAccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 이메일 입력 초기값(예: Owner 검색어가 이메일 형태일 때). 없으면 빈 칸. */
  initialEmail?: string;
  /** 결과 화면의 완료 버튼 문구 — 계정 화면 "확인", 테넌트 생성 "Owner로 선택하고 닫기". */
  finishLabel: string;
  /** 결과 화면에서 완료 버튼을 누를 때 만든 계정을 넘긴다. 다이얼로그는 그 뒤 닫힌다. */
  onCreated?: (account: PlatformAccountResponse) => void;
  /** 다이얼로그를 연 요소가 닫힘과 함께 사라질 때 포커스를 대신 받을 요소(예: Owner 선택 상태). */
  restoreFocusRef?: RefObject<HTMLElement | null>;
}

/**
 * 운영자 콘솔 계정 생성 다이얼로그(WD-46). 웹 멤버 추가(`AddMemberDialog`, WD-2)의 두 단계 구조를 따른다:
 * 입력 폼 → 자격 증명 1회 표시.
 *
 * 열릴 때마다 **새로 마운트**한다(`open=false` 면 아무것도 그리지 않는다). 이유: 결과 화면의 임시 비밀번호·입력값·오류가
 * 다음 열림에 남지 않아야 하고(비밀번호 재노출 방지), 열릴 때마다 새 임시 비밀번호와 prefill 이메일로 시작해야 한다.
 * 상태를 effect 로 되돌리는 것보다 마운트 경계가 확실하다.
 */
export function CreateAccountDialog(props: CreateAccountDialogProps) {
  if (!props.open) return null;
  return <CreateAccountDialogBody {...props} />;
}

function CreateAccountDialogBody({
  onOpenChange,
  initialEmail,
  finishLabel,
  onCreated,
  restoreFocusRef,
}: CreateAccountDialogProps) {
  const queryClient = useQueryClient();
  // 결과 화면 상태: 만든 계정 + 방금 쓴 임시 비밀번호. 닫으면(언마운트) 버린다 — 어디에도 저장·로그하지 않는다.
  const [created, setCreated] = useState<{ account: PlatformAccountResponse; password: string } | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  // 지연 초점의 rAF·timeout id — 언마운트(열자마자 닫기)되면 취소해 사라진 입력에 focus() 하지 않게 한다(WD-1559).
  const focusRafRef = useRef<number | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current);
    },
    [],
  );
  // 열 때(마운트) 한 번만 만든다 — useForm 의 defaultValues 인자는 렌더마다 평가되므로 거기서 바로 만들면 렌더마다 버려지는 비밀번호를 생성한다.
  const [initialPassword] = useState(generateTemporaryPassword);

  const form = useForm<CreateAccountFormData>({
    resolver: zodResolver(createAccountSchema),
    mode: 'onBlur',
    reValidateMode: 'onChange',
    // 열 때마다 새로 마운트되므로 열 때마다 새 비밀번호다.
    defaultValues: { email: initialEmail ?? '', name: '', temporaryPassword: initialPassword },
  });
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = form;
  const emailField = register('email');
  const nameField = register('name');

  // WD-1597: 닫기를 전환으로 예약한 뒤 커밋 전 틈에 제출이 들어오면 계정이 만들어지고 곧 언마운트돼 임시 비밀번호를 못 본다.
  // 예약 시점에 true 로 두고 onSubmit 이 이를 보고 요청을 보내지 않는다. 열릴 때마다 새로 마운트되므로 되돌릴 필요 없다.
  const closingRef = useRef(false);

  /** 닫기 요청 — 제출 중(응답이 닫힌 뒤 도착)이거나 결과 화면(비밀번호를 다시 볼 수 없음)이면 무시한다. */
  const requestClose = (next: boolean) => {
    if (next) return;
    if (isSubmitting || created) return;
    // WD-1597: Esc keydown 안에서 동기로 닫으면 대화상자 언마운트·상위 재렌더 커밋이 keydown 처리에 들어가
    // 저사양(CPU 4x)에서 200ms 를 넘긴다. 전환으로 감싸 입력 처리를 먼저 끝내고 닫기는 뒤로 미룬다.
    closingRef.current = true;
    startTransition(() => onOpenChange(false));
  };

  /** 결과 화면 완료 — 호출자에게 계정을 넘기고 닫는다. 이 버튼만이 결과 화면을 닫는다. */
  const finish = () => {
    if (created) onCreated?.(created.account);
    onOpenChange(false);
  };

  const onSubmit = async (values: CreateAccountFormData) => {
    // 닫기가 예약된 상태(커밋 전)의 제출은 무시한다 — 만든 뒤 바로 사라져 비밀번호를 못 보는 일을 막는다(WD-1597).
    if (closingRef.current) return;
    try {
      const { data } = await accountsApi.create({
        email: values.email.trim(),
        name: values.name.trim(),
        temporaryPassword: values.temporaryPassword,
      });
      // 계정 목록과 Owner 검색 캐시를 둘 다 무효화한다 — 남아 있으면 방금 만든 계정이 검색에 안 보여 중복 생성을 시도하게 된다.
      void queryClient.invalidateQueries({ queryKey: [PLATFORM_ACCOUNTS_KEY] });
      void queryClient.invalidateQueries({ queryKey: [PLATFORM_USER_SEARCH_KEY] });
      setCreated({ account: data, password: values.temporaryPassword });
    } catch (error) {
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const body = response?.data as ErrorResponse | undefined;
      // 이 이메일을 아이디로 쓰는 계정이 이미 있다 — 이메일 입력의 문제다. 기존 계정은 서버가 건드리지 않았다.
      if (response?.status === 409) {
        setError(
          'email',
          { message: body?.message ?? '이미 이 이메일을 아이디로 쓰는 계정이 있습니다' },
          { shouldFocus: true },
        );
        return;
      }
      // Bean Validation 400(코드 없음 또는 VALIDATION_FAILED, 필드별 errors)은 해당 필드 아래로 돌려 준다(WD-640).
      // 폼 칸이 없는 키(`_global`, 모르는 필드)의 문구는 폼 상단 오류로 보인다(WD-654).
      const rest = applyServerFieldErrors(error, setError, ['email', 'name', 'temporaryPassword']);
      if (rest !== undefined) {
        if (rest) setError('root', { message: rest });
        return;
      }
      if (isForbidden(error)) {
        setError('root', { message: '이 작업을 수행할 권한이 없습니다.' });
        return;
      }
      setError('root', { message: serverMessage(error) ?? '계정을 만들지 못했습니다.' });
    }
  };

  return (
    <Dialog open onOpenChange={requestClose}>
      <DialogContent
        className="flex max-h-[85vh] flex-col"
        restoreFocusRef={restoreFocusRef}
        // 결과 화면에는 X 를 두지 않는다 — 완료 버튼 하나로만 닫힌다(비밀번호를 다시 볼 수 없다).
        showCloseButton={!created}
        onInteractOutside={(e) => {
          if (created || isSubmitting) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (created || isSubmitting) e.preventDefault();
        }}
        // 열릴 때 첫 빈 입력으로 포커스 — 이메일이 미리 채워졌으면 이름부터 입력한다.
        // WD-1559: 마운트와 focus() 의 강제 스타일 재계산이 클릭 한 번에 몰리면 저사양 4x 에서 464ms 가 걸린다.
        // 초점을 첫 페인트 뒤(rAF → setTimeout 0)로 미뤄 긴 작업을 쪼갠다. 대상은 지금 잡아 두고, 언마운트되면 cleanup 이 취소한다.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const target = (initialEmail ? nameRef : emailRef).current;
          // 미루는 동안 사용자가 초점을 옮겼는지 가르려고 지금 초점을 적어 둔다(대화상자 밖 포털의 팝업으로 옮겨도 잡힌다).
          const activeAtOpen = document.activeElement;
          focusRafRef.current = requestAnimationFrame(() => {
            focusRafRef.current = null;
            focusTimerRef.current = setTimeout(() => {
              focusTimerRef.current = null;
              // 그 사이 사용자가 초점을 옮겼다면 덮어쓰지 않는다 — 대화상자 안 요소든, 대화상자에서 연 포털 팝업이든.
              // body 로 떨어진 것은 아직 아무도 안 잡은 것으로 본다.
              const active = document.activeElement;
              if (active && active !== document.body && active !== activeAtOpen) return;
              target?.focus();
            }, 0);
          });
        }}
      >
        {created ? (
          <CredentialsResult
            title="계정을 만들었습니다"
            description="새 계정의 아이디와 임시 비밀번호입니다."
            warningTitle="이 화면을 닫으면 비밀번호를 다시 볼 수 없습니다."
            idLabel="아이디"
            idValue={created.account.username}
            password={created.password}
            finishLabel={finishLabel}
            onFinish={finish}
          />
        ) : (
          <form
            // 다이얼로그는 포털로 그려지지만 React 이벤트는 React 트리를 따라 올라간다 — 테넌트 생성 폼 안의 OwnerPicker 에서
            // 열리면 여기 submit 이 바깥 폼의 handleSubmit 까지 깨운다(테넌트 검증 오류 표시·생성 요청). 여기서 끊는다.
            onSubmit={(e) => {
              e.stopPropagation();
              void handleSubmit(onSubmit)(e);
            }}
            noValidate
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle>계정 생성</DialogTitle>
              <DialogDescription className="break-keep">
                임시 비밀번호로 새 계정을 만듭니다. 첫 로그인 시 비밀번호를 바꿔야 합니다.
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
              <InlineBanner variant="info" icon={<Info />}>
                <span className="break-keep">
                  이 계정은 아직 어느 워크스페이스에도 속하지 않습니다. 테넌트 Owner로 지정하거나 워크스페이스 관리자가
                  멤버로 추가해야 사용할 수 있습니다.
                </span>
              </InlineBanner>
              {errors.root && (
                <p role="alert" className="text-sm text-destructive">
                  {errors.root.message}
                </p>
              )}
              <FormField label="이메일(로그인 아이디)" htmlFor="account-email" error={errors.email?.message} required>
                <Input
                  id="account-email"
                  type="email"
                  autoComplete="off"
                  maxLength={50}
                  aria-invalid={!!errors.email}
                  aria-describedby={errors.email ? 'account-email-error' : undefined}
                  {...emailField}
                  ref={(el) => {
                    emailField.ref(el);
                    emailRef.current = el;
                  }}
                />
              </FormField>
              <FormField label="이름" htmlFor="account-name" error={errors.name?.message} required>
                <Input
                  id="account-name"
                  autoComplete="off"
                  maxLength={50}
                  aria-invalid={!!errors.name}
                  aria-describedby={errors.name ? 'account-name-error' : undefined}
                  {...nameField}
                  ref={(el) => {
                    nameField.ref(el);
                    nameRef.current = el;
                  }}
                />
              </FormField>
              <TemporaryPasswordField idPrefix="account" form={form} error={errors.temporaryPassword?.message} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => requestClose(false)}>
                취소
              </Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                계정 생성
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
