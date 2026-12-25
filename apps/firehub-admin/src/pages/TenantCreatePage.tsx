import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Controller, FormProvider, useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { tenantsApi } from '@/api/tenants';
import { OwnerPicker } from '@/components/OwnerPicker';
import { DataStoreFields } from '@/components/tenant/DataStoreFields';
import { DataStoreScriptDialog } from '@/components/tenant/DataStoreScriptDialog';
import { VectorStoreFields } from '@/components/tenant/VectorStoreFields';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { useAuth } from '@/hooks/useAuth';
import { DEFAULT_BACKEND, defaultPortFor } from '@/lib/data-store-labels';
import { applyServerFieldErrors, errorCode, isForbidden, serverFieldErrors, serverMessage } from '@/lib/http-errors';
import {
  DATA_STORE_PROVISIONING_FAILED_CODE,
  isStaleStoreResponse,
  staleServerFieldKeys,
  toCreateTenantRequest,
} from '@/lib/tenant-create-request';
import type { CreateTenantFormData } from '@/lib/validations/tenant';
import { createTenantSchema } from '@/lib/validations/tenant';
import type { CreateTenantRequest, PlatformUserResponse } from '@/types/platform';

// FormField 는 오류 문구를 `${htmlFor}-error` id 로 그린다 — 입력의 aria-describedby 가 같은 규칙으로 가리키도록 id 를 한 곳에 둔다.
const NAME_ID = 'tenant-name';
const SLUG_ID = 'tenant-slug';
// 서버 필드 단위 400 이 닿는 세 칸 — 보낸 값과 지금 값을 비교하는 목록과 `applyServerFieldErrors` 의 knownFields 가
// 같은 출처를 쓰게 한 곳에 둔다(WD-1217) — 칸을 하나 더 늘리면 여기만 고치면 된다.
const SERVER_ERROR_FIELDS = ['name', 'slug', 'ownerUserId'] as const;

/**
 * 테넌트 생성. 서버는 테넌트 행 + 초기 Owner + 기본 시드를 한 트랜잭션으로 만든다.
 *
 * 서버 필드 단위 400(`{ message: '입력값이 올바르지 않습니다.', errors: { slug | ownerUserId | name: 문구 }, code: 'VALIDATION_FAILED' }`)의
 * 필드 문구(`존재하지 않는 사용자입니다: {id}` / `이미 사용 중인 식별자입니다: {slug}`)는 해당 칸 아래에 **그대로** 표시하고 칸에 aria-invalid 를 단다(WD-1200) — 프런트가 문구를 다시 쓰면 두 판정이 갈라진다. Owner 를 검색으로 골라도
 * 이 처리를 남겨 두는 이유: 고른 뒤 제출 전에 그 사용자가 삭제될 수 있다.
 */

export default function TenantCreatePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // 라우트 게이트가 이미 platform:tenant:create 를 요구하지만, 픽커의 "새 계정 만들기"(WD-46)는 권한 판정을 명시적으로 내려준다 —
  // 게이트 구성이 바뀌어도 권한 없는 사람에게 생성 버튼이 보이지 않게.
  const { hasPermission } = useAuth();
  // `owner` 는 **표시 전용** 상태다(픽커가 이름·이메일을 그리는 데 필요). 검증에 쓰이는 값은
  // 폼 필드 `ownerUserId` 이고, 그 판정자는 zod 하나다.
  const [owner, setOwner] = useState<PlatformUserResponse | null>(null);
  const [serverFieldError, setServerFieldError] = useState<string | null>(null);
  // 서버 오류로 Owner 선택을 풀 때마다 올린다 — OwnerPicker 의 key 로 써서 다시 마운트(검색어 초기화)하고 초점을 준다.
  const [ownerRevealSignal, setOwnerRevealSignal] = useState(0);

  // SCRIPT 모드로 만들면 응답에 스크립트가 온다 — 운영자가 확인할 때까지 상세로 이동하지 않고 여기 보관한다.
  const [created, setCreated] = useState<{ id: number; script: string } | null>(null);

  const form = useForm<CreateTenantFormData>({
    resolver: zodResolver(createTenantSchema),
    // 저장소 기본값: PostgreSQL(기존 흐름). Tibero 를 고르면 포트 8629·테이블스페이스 USR·DBA 자동 생성이 미리 채워진다. 종류를 바꾸면 DataStoreFields 가 포트를 그 백엔드 기본값(MySQL 3306)으로 바꾼다(WD-1514).
    defaultValues: {
      dataStore: {
        backend: DEFAULT_BACKEND,
        host: '',
        port: defaultPortFor('TIBERO'),
        database: '',
        tablespace: 'USR',
        mode: 'DBA_AUTO',
        dbaUsername: '',
        dbaPassword: '',
      },
      // 벡터 저장소 기본값: 공유 Qdrant(WD-742). 전용을 켜면 gRPC 기본 포트 6334 가 미리 채워져 있다.
      vectorStore: { enabled: false, host: '', grpcPort: '6334', tls: false, apiKey: '' },
    },
  });
  const {
    register,
    handleSubmit,
    setValue,
    setError,
    subscribe,
    formState: { errors },
  } = form;

  // 서버 오류 문구는 그 제출에 대한 답이다 — 입력을 고치면 지운다(WD-311: 식별자를 고쳐도 옛 「이미 사용 중」이 남았다).
  useEffect(() => {
    return subscribe({ formState: { values: true }, callback: () => setServerFieldError(null) });
  }, [subscribe]);

  /**
   * 픽커의 선택/해제를 표시 상태와 폼 값에 **동시에** 반영한다.
   * 해제 시 폼 값을 비우지 않으면 낡은 id 로 POST 가 나가는 조용한 오기록이 된다.
   */
  const handleOwnerChange = (user: PlatformUserResponse | null) => {
    setOwner(user);
    if (user) {
      setValue('ownerUserId', user.id, { shouldValidate: true });
    } else {
      // 해제도 선택과 같이 `setValue` 로 쓴다(`resetField` 는 오류·touched 상태까지 되돌린다).
      // shouldValidate 는 false 다 — 해제 직후가 아니라 제출 시점에 오류를 띄운다.
      setValue('ownerUserId', undefined as unknown as number, { shouldValidate: false });
    }
  };

  // gcTime: 0 — 응답(스크립트 = 계정 비밀번호)과 변수(DBA 비밀번호)가 관찰자가 없어지는 즉시 TanStack 캐시에서 사라지게 한다.
  const createMutation = useMutation({
    gcTime: 0,
    mutationFn: (data: CreateTenantRequest) => tenantsApi.create(data).then((r) => r.data),
    onSuccess: (tenant) => {
      toast.success('테넌트가 생성되었습니다.');
      // 전역 staleTime(30_000)이 있어 무효화 없이 목록으로 돌아가면 방금 만든 테넌트가
      // 최대 30초간 안 보인다 — 운영자는 생성이 실패했다고 오판해 중복 생성을 시도할 수 있다.
      // TenantDetailPage 의 정지/활성화 무효화와 같은 대상(`platform-tenants`)을 쓴다.
      // `platform-tenant`(상세, id 별)는 무효화하지 않는다 — 방금 만든 id 는 캐시에
      // 존재한 적이 없는 새 쿼리 키라 무효화할 대상이 없다(정지/활성화는 이미 캐시된
      // 기존 상세를 갱신하는 경우라 다르다).
      void queryClient.invalidateQueries({ queryKey: ['platform-tenants'] });
      if (tenant.dataStoreSetupScript) {
        // 스크립트는 다시 볼 수 없다 — 대화상자 "확인" 이 이동을 맡는다.
        setCreated({ id: tenant.id, script: tenant.dataStoreSetupScript });
        return;
      }
      navigate(`/tenants/${tenant.id}`, { replace: true });
    },
    onError: (error, variables) => {
      // 늦게 온 필드 400 은 **보낸 값**에 대한 답이다 — 응답이 오기 전에 값을 바꿨으면
      // 지금 입력한 값에 붙이지 않는다(WD-1217). WD-1200 이 Owner 에 한 판정을 name·slug 로 넓힌다.
      // name 은 zod 가 trim 하므로 지금 값도 같은 방식으로 잘라 비교한다.
      const staleFields: string[] = [];
      if (String(form.getValues('name') ?? '').trim() !== variables.name) staleFields.push('name');
      if (form.getValues('slug') !== variables.slug) staleFields.push('slug');
      if (form.getValues('ownerUserId') !== variables.ownerUserId) staleFields.push('ownerUserId');
      // 칸이 없는 서버 키(dataStore.*·vectorStore.*)도 보낸 요청과 지금 폼 값이 다르면 낡은 문구라 버린다(WD-1235).
      const fieldErrors = serverFieldErrors(error);
      const errorKeys = Object.keys(fieldErrors ?? {});
      staleFields.push(
        ...staleServerFieldKeys(errorKeys, variables, toCreateTenantRequest(form.getValues()), SERVER_ERROR_FIELDS),
      );

      // Bean Validation 400 은 필드별 한국어 문구를 해당 칸에 단다(WD-311) — 일반 문구 message(「입력값이 올바르지 않습니다.」, 구버전 「Validation failed」)는 쓰지 않는다.
      // 폼 칸이 없는 필드(dataStore.* 등)의 문구는 폼 아래 한 줄로 모아 보인다.
      // shouldFocus 는 **바꾼 칸이 Owner 밖에 없을 때만** 켠다 — 입력 중이던 글자가 갈라지지 않게(예: 이름을 치는 중
      // slug 오류가 커서를 끌고 간다) 하면서도, Owner 만 바꾼 경우에는 남은 오류 칸으로 초점을 옮길 수 있게 한다.
      // (Owner 는 제출 중에도 쓰는 픽커라 글상자 입력이 아니고, 거부된 Owner 는 아래에서 초점을 따로 준다 — 리뷰 후속 #1548 사소.)
      // applyServerFieldErrors 가 실제로 몇 개의 칸에 문구를 올렸는지도 센다 — 「전부 버려졌다」를 dropFields
      // 목록으로 짐작하지 않고 화면에 보인 결과로 판정하기 위해서다(리뷰 후속 #1548 2번).
      let setErrorCount = 0;
      const countingSetError: typeof setError = (name, fieldError, options) => {
        setErrorCount += 1;
        setError(name, fieldError, options);
      };
      const rest = applyServerFieldErrors(error, countingSetError, SERVER_ERROR_FIELDS, {
        shouldFocus: staleFields.every((field) => field === 'ownerUserId'),
        dropFields: staleFields,
      });
      // 아래 Owner 처리는 문구가 drop 됐어도 그대로 돈다 — 서버가 Owner 를 거부했다는 사실은 그대로라
      // 판정은 응답의 errors 맵과 지금 값을 비교해 계속 한다.
      // 서버가 Owner 를 거부했다(없는/비활성 사용자, WD-1200) — 고른 사용자 칩 상태에서는 검색 입력도 오류 문구도 그려지지 않아
      // 오류가 보이지 않는다. 그 사용자로는 다시 제출해도 같은 거부이므로 선택을 풀어 입력으로 돌려보내 문구·aria-invalid 를 보이게 한다.
      // (setValue 는 검증을 돌리지 않으므로 방금 단 서버 오류는 남는다.)
      // 판정은 **이번 응답**의 errors 맵으로 한다 — 폼 상태의 옛 오류로 보면 slug 만 거부된 응답이 새로 고른 Owner 를 지운다.
      // 요청이 도는 동안 Owner 를 다른 사람으로 바꿨으면(픽커는 제출 중에도 열려 있다) 늦게 온 거부는 **보낸** Owner 에 대한 것이다 —
      // 새로 고른 Owner 를 풀지 않고, 그 사람에게 붙은 것처럼 보이는 옛 문구도 지운다(WD-1200 리뷰 후속).
      if (rest !== undefined) {
        if (fieldErrors?.ownerUserId !== undefined) {
          if (form.getValues('ownerUserId') === variables.ownerUserId) {
            handleOwnerChange(null);
            setOwnerRevealSignal((n) => n + 1);
          } else {
            form.clearErrors('ownerUserId');
          }
        }
        // 서버가 보낸 필드 오류가 화면에 하나도 남지 않으면(칸 문구 0개 + 폼 아래 줄 없음) 생성은 실패했는데
        // 흔적이 없어 "결과가 아직 안 나왔다"와 섞인다 — 이때만 폼 아래에 일반 안내를 둔다.
        // **보인 것**으로 판정한다 — dropFields 목록으로 짐작하면 WD-1235 가 칸 밖 키까지 버리는 것과 어긋난다.
        if (setErrorCount === 0 && rest === '') {
          setServerFieldError('보낸 값이 거절됐습니다 — 고친 값으로 다시 제출해 주세요');
        } else if (rest) setServerFieldError(rest);
        return;
      }
      // 422(DATA_STORE_PROVISIONING_FAILED)도 서버 문구를 그대로 보인다 — 접속 실패 사유를 프런트가 재현할 수 없다.
      const message = serverMessage(error, [400, 422]);
      if (message) {
        // 제출 중 값을 바꿨다면 이 문구는 보낸 값에 대한 답이다 — 지금 값 아래 줄에 두면 방금 고친 값이 거절된 것처럼 읽힌다(WD-1237).
        // 저장소 접속 실패 422 는 저장소 설정만, 그 밖(메시지만 있는 400·다른 422)은 요청 전체를 비교한다(isStaleStoreResponse).
        // 바뀌었으면 문구를 버리지 않고 어느 제출에 대한 답인지 밝혀 토스트로 알린다 — 제목도 응답 코드로 가른다(리뷰 후속).
        const code = errorCode(error);
        if (isStaleStoreResponse(code, variables, toCreateTenantRequest(form.getValues()))) {
          toast.error(
            code === DATA_STORE_PROVISIONING_FAILED_CODE
              ? '제출한 저장소 설정으로 만들지 못했습니다'
              : '제출한 값으로 만들지 못했습니다',
            { description: message },
          );
          return;
        }
        setServerFieldError(message);
        return;
      }
      // 라우트 게이트(App.tsx)가 열린 뒤(폼을 보고 있는 동안) 권한이 회수되는 경합처럼,
      // 게이트를 통과했는데도 서버가 403 을 주는 경우를 대비한 심층방어(M-1). 일반 실패
      // 토스트로 뭉뚱그리면 운영자가 서버 장애로 오인해 재시도를 반복한다 —
      // PermissionDeniedBanner 와 같은 문구를 쓴다.
      if (isForbidden(error)) {
        toast.error('이 작업을 수행할 권한이 없습니다.');
        return;
      }
      toast.error('테넌트 생성에 실패했습니다.');
    },
  });

  // zod 가 이미 `ownerUserId` 를 포함해 전부 통과시킨 뒤에만 호출된다 — 여기서 다시 검사하지 않는다.
  const onSubmit = (data: CreateTenantFormData) => {
    setServerFieldError(null);
    // 변환은 lib 로 분리했다 — onError 가 지금 폼 값을 같은 변환으로 비교하기 위해서다(WD-1235).
    createMutation.mutate(toCreateTenantRequest(data));
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button
          variant="ghost"
          size="icon"
          onClick={() => navigate('/tenants')}
          aria-label="목록으로 돌아가기"
          title="목록으로 돌아가기"
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">테넌트 생성</h1>
      </div>

      <FormProvider {...form}>
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6" noValidate>
        <Card>
          <CardContent className="space-y-4 pt-6">
            {/* 이름·식별자·초기 Owner 는 zod 가 비면 거절하는 필수 칸이라 라벨에 별표를 표시한다(WD-1253). */}
            <FormField label="이름" required htmlFor={NAME_ID} error={errors.name?.message}>
              <Input
                id={NAME_ID}
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? `${NAME_ID}-error` : undefined}
                {...register('name')}
              />
              <p className="mt-1.5 text-sm text-muted-foreground">조직에 표시될 이름입니다.</p>
            </FormField>

            <Separator />

            <FormField label="식별자" required htmlFor={SLUG_ID} error={errors.slug?.message}>
              <Input
                id={SLUG_ID}
                className="font-mono"
                aria-invalid={!!errors.slug}
                aria-describedby={errors.slug ? `${SLUG_ID}-error` : undefined}
                {...register('slug')}
              />
              <p className="mt-1.5 text-sm text-muted-foreground">테넌트를 구분하는 고유한 영문 이름입니다. 소문자·숫자·하이픈만 사용합니다.</p>
              <p className="text-sm text-muted-foreground">생성 후에는 변경할 수 없습니다.</p>
            </FormField>

            <Separator />

            {/* 오류 문구의 출처는 zod 하나다 — 별도 ownerError state 는 두지 않는다. */}
            {/* Owner 를 폼에 등록해 제출 오류 초점을 react-hook-form 이 화면 순서대로 주게 한다(WD-1976) — 이미 떠 있는 오류는 alert 가
                반복되지 않아 초점이 알림이다. 등록 순서가 곧 초점 순서라 useController 를 페이지 본문에서 부르지 않는다. */}
            <Controller
              name="ownerUserId"
              control={form.control}
              render={({ field }) => (
                <OwnerPicker
                  value={owner}
                  onChange={handleOwnerChange}
                  error={errors.ownerUserId?.message}
                  key={ownerRevealSignal}
                  autoFocusInput={ownerRevealSignal > 0}
                  canCreateAccount={hasPermission('platform:tenant:create')}
                  inputRef={field.ref}
                />
              )}
            />

            <Separator />

            {/* 생성이 성공하면 연결 테스트 뮤테이션(DBA 비밀번호를 변수로 보관)을 비운다. */}
            <DataStoreFields submitted={createMutation.isSuccess} />

            {/* WD-742: 설치가 Qdrant 일 때만 그려진다(아니면 null). 성공 시 연결 확인 변수(API 키)를 비운다. */}
            <VectorStoreFields submitted={createMutation.isSuccess} />

            {/* 칸 아래가 아닌 폼 아래 한 줄 — E2E 가 스타일 클래스가 아니라 이 test id 로 찾는다(스타일이 바뀌어도 헛통과하지 않는다).
                role=alert: 이 자리가 이 경로의 유일한 실패 신호라(늦은 필드 오류는 전부 버려져 토스트도 없다) 읽기 프로그램이 알리게 한다. */}
            {serverFieldError && (
              <p className="text-sm text-destructive" data-testid="server-field-error" role="alert">
                {serverFieldError}
              </p>
            )}
          </CardContent>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => navigate('/tenants')}>
            취소
          </Button>
          <Button type="submit" disabled={createMutation.isPending}>
            테넌트 생성
          </Button>
        </div>
      </form>
      </FormProvider>

      <DataStoreScriptDialog
        script={created?.script ?? null}
        onConfirm={() => {
          if (!created) return;
          const { id } = created;
          // 생성 응답(스크립트 = 계정 비밀번호)을 뮤테이션 상태와 화면 상태에서 지운 뒤 이동한다(캐시는 gcTime: 0 이 비운다).
          createMutation.reset();
          setCreated(null);
          navigate(`/tenants/${id}`, { replace: true });
        }}
      />
    </div>
  );
}
