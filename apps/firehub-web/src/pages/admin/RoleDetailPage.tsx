import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { ArrowLeft, ShieldOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate,useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { PageHeading } from '@/components/PageHeading';

import { permissionsApi } from '../../api/permissions';
import { ROLE_LIST_KEY, rolesApi } from '../../api/roles';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
import { PendingSubmitButton } from '../../components/PendingSubmitButton';
import { ResourceNotFound } from '../../components/ResourceNotFound';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { Checkbox } from '../../components/ui/checkbox';
import { FormField } from '../../components/ui/form-field';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { OnceAlertDialogAction } from '../../components/ui/once-alert-dialog-action';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useAuth } from '../../hooks/useAuth';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useIsMounted } from '../../hooks/useIsMounted';
import { guardFormSubmit, useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import {
  extractApiError,
  isBadRequestError,
  isEditConflict,
  isNotFoundError,
  mapFieldErrors,
} from '../../lib/api-error';
import { permissionCategoryLabel } from '../../lib/permission-category';
import { parseRouteId } from '../../lib/route-id';
import type { UpdateRoleFormData } from '../../lib/validations/role';
import { ROLE_DESCRIPTION_RULE, ROLE_NAME_RULE, updateRoleSchema } from '../../lib/validations/role';
import type { ErrorResponse } from '../../types/auth';
import type { RoleDetailResponse } from '../../types/role';
import type { PermissionResponse } from '../../types/role';
import { RoleClearanceCard } from './components/RoleClearanceCard';
import { keepPendingSelection } from './keepPendingSelection';
import { PermissionsReadyGate } from './PermissionsReadyGate';

/**
 * 읽기 범위 안내를 붙일 권한. WD-29 이후 Python 스텝은 우회가 아니라 실행 주체 열람 등급 안에서만 읽으므로
 * 위험 경고 대신 등급 범위·허용 목록 등급 제약을 알린다.
 */
const PYTHON_READ_NOTICE_PERMISSIONS = new Set(['pipeline:python_execute']);
/**
 * 역할이 없을 때(404) 안내 — 서버 RoleNotFoundException.MESSAGE 와 같은 문구(WD-287). 서버 message 를 먼저 쓰고,
 * 본문이 비어 있을 때만 이 문구로 대신한다(TriggerTab 의 파이프라인 없음 안내와 같은 방식).
 */
const ROLE_NOT_FOUND_MESSAGE = '역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';

/**
 * 역할 상세 — 주소의 역할 id 마다 화면을 새로 만든다 (WD-646).
 * 같은 컴포넌트를 다른 id 에 재사용하면 이전 id 의 안내·폼·늦은 응답이 새 id 화면에 섞인다. key 로 다시 만들면 상태가 새로 시작하고,
 * 떠난 화면의 늦은 응답은 진입 조회의 cancelled 와 핸들러의 isMounted 가 버린다.
 */
export default function RoleDetailPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <PermissionsReadyGate>
      <RoleDetailView key={id} />
    </PermissionsReadyGate>
  );
}

function RoleDetailView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const isMounted = useIsMounted();
  // 주소의 id 가 양의 정수가 아니면 null — 요청 없이 「찾을 수 없음」 안내로 다룬다 (WD-581)
  const roleId = parseRouteId(id);
  // 화면 안 조작은 서버가 막는 권한 코드로만 노출한다(WD-121) — 서버에 관리자 우회가 없으므로 역할 이름은 보지 않는다.
  // 이름·설명·권한·열람 등급 저장 = role:write. 권한 체크박스에 쓸 전체 권한 목록(GET /permissions)은 permission:read.
  // 바깥 PermissionsReadyGate 가 권한을 안 뒤에만 그린다(ADMIN 은 가드가 멈춤 중에도 들이므로 — WD-1238).
  const { permissions: myPermissions } = useMyPermissions();
  const { isAdmin: isCallerAdmin } = useAuth();
  const canWriteRole = myPermissions.has('role:write');
  // 전체 목록 조회 여부는 화면에 들어온 시점 값으로 고정한다 — 아래 조회 effect 가 이 값에 걸려 있어, 백그라운드 권한
  // 재조회로 값이 바뀌면 역할을 다시 읽으며 form.reset 으로 입력 중인 이름·설명과 체크가 지워진다. 바뀐 권한은 다음 진입부터
  // 반영된다. (PermissionsReadyGate 가 권한을 안 뒤에 그리므로 첫 렌더 값이 곧 확정값이다 — WD-1238.)
  const [canReadCatalog] = useState(() => myPermissions.has('permission:read'));
  // 전체 목록이 없으면 빠진 권한을 보여 줄 수 없어 고를 수도 없다 — 권한 편집은 목록까지 읽을 수 있을 때만.
  const canEditPermissions = canWriteRole && canReadCatalog;
  const [role, setRole] = useState<RoleDetailResponse | null>(null);
  // 전체 권한 목록. null = 읽지 않음(permission:read 없음) — 이때는 이 역할이 가진 권한만 읽기 전용으로 보인다.
  const [catalog, setCatalog] = useState<PermissionResponse[] | null>(null);
  const [selectedPermissionIds, setSelectedPermissionIds] = useState<number[]>([]);
  // 권한 편집의 기준 목록(WD-440) — 불러올 때·권한을 저장할 때만 바뀐다. 이름 저장 등으로 role 을 다시 읽어도 바꾸지 않아야,
  // 그사이 다른 관리자가 회수한 권한을 옛 체크 상태가 「기준과 같다」로 통과시켜 되살리지 않는다.
  const [permissionBaselineIds, setPermissionBaselineIds] = useState<number[]>([]);
  // 권한 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부됐는가(WD-440)
  const [isPermissionsConflictOpen, setIsPermissionsConflictOpen] = useState(false);
  /**
   * 이름·설명 폼의 편집 기준 버전(WD-575) — 폼 내용을 서버 값으로 채운 시점(불러오기·이름 저장 뒤 재조회·충돌 「다시 불러오기」)의 updatedAt.
   * 저장할 때 expectedUpdatedAt 으로 보내 그사이 다른 관리자가 이름·설명을 바꿨으면 서버가 409 로 거부한다.
   * role 과 따로 두는 이유: 권한 저장 뒤 role 을 다시 읽어도 폼 내용은 그대로라, 그때 기준까지 바꾸면 옛 이름이 「기준과 같다」로 통과해 되살아난다.
   * 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const [roleInfoBaselineUpdatedAt, setRoleInfoBaselineUpdatedAt] = useState<string | null>(null);
  // 이름·설명 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부됐는가(WD-575)
  const [isRoleInfoConflictOpen, setIsRoleInfoConflictOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingRole, setIsSavingRole] = useState(false);
  const [isSavingPermissions, setIsSavingPermissions] = useState(false);
  const [roleError, setRoleError] = useState('');
  // 진입 조회 404 때 화면 안에 보일 안내 문구, null 이면 해당 없음 (WD-581)
  const [notFoundMessage, setNotFoundMessage] = useState<string | null>(null);
  // 권한 전체 해제 확인 다이얼로그 표시 상태 — "권한 저장" 시점에 선택된 권한이 0개일 때만 열린다 (#567)
  // 이 역할을 사용 중인 모든 사용자가 즉시 이 역할의 권한을 전부 잃는 위험한 변경이라 확인을 거친다.
  const [isClearPermissionsDialogOpen, setIsClearPermissionsDialogOpen] = useState(false);

  const form = useForm<UpdateRoleFormData>({
    resolver: zodResolver(updateRoleSchema),
    defaultValues: {
      name: '',
      description: '',
    },
  });

  // 이름·설명 제출 잠금(WD-1974) — 저장 버튼을 disabled 가 아니라 aria-disabled 로 잠그므로(초점 유지),
  // 진행 중 재제출(버튼·입력칸 Enter·「덮어쓰기」)은 여기서 막는다. 훅이라 조기 return 보다 앞에 둔다.
  const guardRoleSubmit = useSubmitGuard();

  // 이름·설명 입력이 바뀌면 지난 저장 실패 서버 오류(roleError)를 지운다(WD-866, 목록 생성 다이얼로그 #558 과 같은 목적).
  // 렌더 중 watch 대신 구독을 써 글자마다 페이지 전체(권한 격자)를 다시 그리지 않는다. reset(불러오기)은 칸 이름이 없어 건너뛴다.
  // 저장 요청 중에 고쳤는지도 함께 적어, 늦게 온 실패가 이미 고친 값 아래에 옛 오류를 띄우지 않게 한다(onRoleSubmit).
  const editedSinceSubmitRef = useRef(false);
  // 서버 400 이 칸에 붙인 오류의 칸 이름 — 고치면 그 칸 오류를 지운다(위 구독).
  const serverFieldErrorsRef = useRef<Set<string>>(new Set());
  // WD-1102: 충돌 창이 열린 채 난 400 의 칸 포커스 — 창이 닫힌 뒤(onCloseAutoFocus)에 옮길 칸을 잠시 담아 둔다.
  const pendingConflictFocusRef = useRef<'name' | 'description' | null>(null);
  // 충돌 창이 「지금」 열려 있는지 — 저장 요청이 끝난 시점에 읽는다. 상태 값은 요청을 보낸 때의 렌더에 묶여 있어,
  // 요청 중에 Escape 로 창을 닫았으면 열림으로 잘못 읽고 포커스 기록만 남겼다(WD-1102 리뷰 후속).
  const roleInfoConflictOpenRef = useRef(false);
  /** 충돌 창 열고 닫기 — 열림 기록을 함께 맞추고, 새로 열 때는 지난 포커스 기록을 비운다(남은 기록이 다음 닫힘에서 포커스를 빼앗지 않게). */
  const setRoleInfoConflictOpen = useCallback((open: boolean) => {
    roleInfoConflictOpenRef.current = open;
    if (open) pendingConflictFocusRef.current = null;
    setIsRoleInfoConflictOpen(open);
  }, []);
  useEffect(() => {
    const subscription = form.watch((_values, { name }) => {
      if (name !== 'name' && name !== 'description') return;
      editedSinceSubmitRef.current = true;
      setRoleError('');
      // 서버가 붙인 칸 오류(WD-865)도 그 칸을 고치면 지운다 — 스키마 오류는 resolver 가 다시 판정하므로 서버 것만 지운다.
      if (serverFieldErrorsRef.current.delete(name)) form.clearErrors(name);
    });
    return () => subscription.unsubscribe();
  }, [form]);

  // 권한 체크박스가 마지막으로 저장된(불러온) 권한과 달라졌는지 (WD-118) — 순서 무관 비교.
  // 이름·설명 폼만 보던 가드가 권한 체크 변경을 몰라, 저장 없이 이동하면 경고 없이 버려졌다.
  // 집합으로 비교해 같은 id 가 두 번 들어가도 변경으로 보지 않는다.
  const permissionsDirty = useMemo(() => {
    const saved = new Set(role?.permissions.map(p => p.id) ?? []);
    const selected = new Set(selectedPermissionIds);
    return selected.size !== saved.size || [...selected].some(id => !saved.has(id));
  }, [selectedPermissionIds, role]);
  // 열람 등급 카드(RoleClearanceCard)는 자기 draft 를 따로 들고 있어 변경 여부를 콜백으로 받아 둔다 (WD-118).
  const [clearanceDirty, setClearanceDirty] = useState(false);

  // 이름/설명 폼·권한 체크·열람 등급이 저장되지 않은 채로 이탈하는 것을 막는 가드 (#636, WD-118) — 목록으로 돌아가기 버튼은
  // navigate() 대신 requestNavigate를 통해서만 이동해야 dirty 시 확인 다이얼로그가 뜬다.
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(
    form.formState.isDirty || permissionsDirty || clearanceDirty,
  );

  /**
   * 열어 둔 역할이 다른 곳에서 삭제된 경우(404, WD-287) — 남은 화면에서 더 저장해도 계속 실패하므로 안내 후 역할 목록으로 돌아간다.
   * 저장 실패 시점엔 폼이 dirty 라 requestNavigate 는 「저장하지 않은 변경사항」 확인을 띄운다 — 지킬 대상이 사라졌으니 navigate 로 바로 이동한다.
   * 화면을 보던 중(저장 시점)의 404 에만 쓴다 — 진입 조회의 404 는 화면 안 안내로 보인다(WD-581).
   */
  const handleRoleNotFound = useCallback(
    (error: unknown) => {
      toast.error(extractApiError(error, ROLE_NOT_FOUND_MESSAGE));
      navigate('/admin/roles');
    },
    [navigate],
  );

  useEffect(() => {
    // 화면을 떠난 뒤 늦게 온 응답은 버린다 (WD-646)
    let cancelled = false;
    const fetchData = async () => {
      // 잘못된 id 는 조회하지 않는다 — 아래 렌더가 화면 안 안내를 그린다 (WD-581)
      if (roleId == null) return;
      setIsLoading(true);
      setNotFoundMessage(null);
      // 일반 불러오기 실패 — 안내 후 역할 목록으로 돌아간다
      const failLoad = () => {
        toast.error('역할 정보를 불러오는 데 실패했습니다.');
        navigate('/admin/roles');
      };
      try {
        // 전체 권한 목록은 permission:read 가 있을 때만 읽는다 — 역할 조회(role:read)만 있는 사람에게도 같이 읽으면
        // 403 이 역할 조회까지 실패로 만들어 화면이 열리지 않고 목록으로 튕겼다(WD-121).
        // 두 요청을 함께 보내되 역할 응답을 먼저 기다려 404 를 판정한다(WD-646) — 「역할 없음」은 역할 조회의 404 만이다.
        const rolePromise = rolesApi.getRoleById(roleId);
        const permPromise = canReadCatalog ? permissionsApi.getPermissions() : Promise.resolve(null);
        // 역할을 기다리는 사이 권한 목록이 먼저 실패해도 처리되지 않은 거부로 남지 않게 한다 — 실제 처리는 아래 await 가 한다
        permPromise.catch(() => {});
        let roleRes;
        try {
          roleRes = await rolePromise;
        } catch (error) {
          if (cancelled) return;
          // 없는(삭제된) 역할이면 「불러오지 못함」 대신 삭제됐을 수 있다고 알린다(WD-287).
          // 진입 시점의 404 는 토스트 + 이동 대신 주소를 그대로 두고 화면 안에 서버 안내를 보인다(WD-581).
          if (isNotFoundError(error)) {
            setNotFoundMessage(extractApiError(error, ROLE_NOT_FOUND_MESSAGE));
            // 역할 목록 캐시에 지워진 역할이 남지 않게 목록만 무효화한다 — 사용자·데이터셋 상세와 같다
            void queryClient.invalidateQueries({ queryKey: ROLE_LIST_KEY });
            return;
          }
          failLoad();
          return;
        }
        let permRes;
        try {
          permRes = await permPromise;
        } catch {
          // 권한 목록 실패(404 포함)는 「역할 없음」이 아니라 일반 실패다
          if (!cancelled) failLoad();
          return;
        }
        if (cancelled) return;
        setRole(roleRes.data);
        setCatalog(permRes?.data ?? null);
        setSelectedPermissionIds(roleRes.data.permissions.map(p => p.id));
        setPermissionBaselineIds(roleRes.data.permissions.map(p => p.id));
        setRoleInfoBaselineUpdatedAt(roleRes.data.updatedAt ?? null);
        form.reset({
          name: roleRes.data.name,
          description: roleRes.data.description ?? '',
        });
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
    };
  }, [roleId, navigate, form, canReadCatalog, queryClient]);

  // 체크박스로 그릴 권한 — 전체 목록을 읽었으면 그것, 아니면 이 역할이 가진 권한만.
  const allPermissions = useMemo(() => catalog ?? role?.permissions ?? [], [catalog, role]);

  // 범위 밖 역할(WD-285) — ADMIN 이 아닌데 이 역할에 자기에게 없는 권한이 붙어 있으면, 서버는 이 역할의 권한 추가·제거를 모두 403 으로 막는다
  // (제거는 보유자 모두에게서의 회수라 삭제와 같은 범위 검사). 화면에서 미리 잠가 「빼 보니 거부」를 겪지 않게 한다. 등급·허용 목록으로 범위 밖인
  // 경우는 화면이 판정할 근거가 없어 서버 403 문구(토스트)로 안내한다.
  const isScopeLocked =
    canEditPermissions && !isCallerAdmin && !!role && role.permissions.some(p => !myPermissions.has(p.code));
  // 열람 등급도 같은 범위 검사를 받는다(WD-444) — 권한 목록(permission:read) 없이 role:write 만 있어도 등급 카드는 편집할 수 있으므로
  // 판정은 역할이 가진 권한(role.permissions)만으로 한다. 등급·허용 목록으로 범위 밖인 경우는 서버 403 문구(미리보기·저장)로 안내한다.
  const isClearanceScopeLocked =
    canWriteRole && !isCallerAdmin && !!role && role.permissions.some(p => !myPermissions.has(p.code));
  // 새로 붙일 수 없는 권한(WD-116 RoleGrantGuard) — ADMIN 이 아니면 자기에게 없는 권한은 역할에 추가할 수 없다. 범위 안 역할은 붙은 권한이
  // 모두 자기 것이라 「이미 저장된 권한」 예외를 따로 둘 필요가 없다.
  const isAddLocked = (perm: PermissionResponse) => !isCallerAdmin && !myPermissions.has(perm.code);
  const hasAddLocked = canEditPermissions && !isScopeLocked && allPermissions.some(isAddLocked);
  // 체크박스가 잠긴 이유(설명 요소 id) — 없으면 잠기지 않는다. disabled 와 aria-describedby 가 같은 판정을 쓰게 한 곳에 둔다.
  const lockHintId = (perm: PermissionResponse) => {
    if (!canEditPermissions) return undefined;
    if (isScopeLocked) return 'perm-scope-lock-hint';
    return isAddLocked(perm) ? 'perm-add-lock-hint' : undefined;
  };

  const permissionsByCategory = useMemo(() => {
    const grouped: Record<string, PermissionResponse[]> = {};
    for (const perm of allPermissions) {
      if (!grouped[perm.category]) {
        grouped[perm.category] = [];
      }
      grouped[perm.category].push(perm);
    }
    return grouped;
  }, [allPermissions]);

  const handlePermissionToggle = (permId: number, checked: boolean) => {
    // 이미 선택된 id 를 다시 넣지 않는다 — 중복 id 가 PUT 에 실리거나 변경 판정을 흐리지 않게.
    setSelectedPermissionIds(prev =>
      checked ? (prev.includes(permId) ? prev : [...prev, permId]) : prev.filter(id => id !== permId)
    );
  };

  /**
   * 이름·설명 저장. 편집 기준 버전을 함께 보내 그사이 다른 관리자가 이름·설명을 바꿨으면 서버가 409 로 거부한다(WD-575) — 예전엔 옛 화면에서
   * 설명만 고쳐 저장하면 옛 이름이 다시 써져 먼저 바꾼 이름이 경고 없이 사라졌다. overwrite 는 충돌 안내의 「내 변경으로 덮어쓰기」다(기준을 뺀다).
   */
  const onRoleSubmit = async (data: UpdateRoleFormData, overwrite = false) => {
    if (!role) return;
    setIsSavingRole(true);
    setRoleError('');
    editedSinceSubmitRef.current = false;
    // 새 저장은 resolver 가 칸 오류를 다시 판정하므로 지난 서버 칸 오류 기록도 비운다.
    serverFieldErrorsRef.current.clear();
    try {
      await rolesApi.updateRole(role.id, {
        name: data.name,
        description: data.description || undefined,
        ...(overwrite ? {} : { expectedUpdatedAt: roleInfoBaselineUpdatedAt }),
      });
      // 목록(같은 ROLE_LIST_KEY 캐시)의 이름·설명이 30초 동안 옛 값으로 남지 않게 낡음 표시한다 (WD-1350).
      // isMounted 검사보다 앞에 둔다 — 응답이 오기 전에 목록으로 돌아가면 isMounted 가 거짓이라 건너뛰어 옛 이름이 남는다.
      void queryClient.invalidateQueries({ queryKey: ROLE_LIST_KEY });
      if (!isMounted()) return;
      setRoleInfoConflictOpen(false);
      // 저장한 값을 폼의 새 기준값으로 삼는다 (WD-119) — 안 하면 isDirty 가 true 로 남아 저장 직후 이동에도
      // 「저장하지 않은 변경사항」 경고가 뜬다. keepValues: 저장 요청 중에 더 입력한 내용은 지우지 않는다 —
      // reset 은 isDirty 를 false 로 두므로, 저장값과 달라진 칸은 setValue 로 다시 dirty 표시한다.
      const saved = { name: data.name, description: data.description ?? '' };
      form.reset(saved, { keepValues: true });
      for (const key of ['name', 'description'] as const) {
        const current = form.getValues(key) ?? '';
        // 이름은 스키마가 앞뒤 공백을 잘라 보낸다(WD-279) — 입력란에 남은 공백만 다르면 더 고친 게 아니므로 잘린 값으로 맞춘다.
        if (key === 'name' && current.trim() === saved.name) {
          form.setValue('name', saved.name);
          continue;
        }
        if (current !== saved[key]) form.setValue(key, current, { shouldDirty: true });
      }
      toast.success('역할 정보가 업데이트되었습니다.');
      try {
        const { data: updatedRole } = await rolesApi.getRoleById(role.id);
        if (!isMounted()) return;
        setRole(updatedRole);
        // 방금 저장한 내용의 새 버전을 다음 저장의 기준으로 삼는다(WD-575) — 옛 기준으로 다시 저장하면 자기 저장과 충돌한다.
        setRoleInfoBaselineUpdatedAt(updatedRole.updatedAt ?? null);
      } catch {
        if (!isMounted()) return;
        // 저장은 이미 됐다 — 재조회만 실패했으면 실패 안내 대신 화면 값을 저장한 값으로 맞춘다.
        setRole(prev => (prev ? { ...prev, name: data.name, description: data.description || null } : prev));
        // 새 버전을 모르면 기준을 비워 다음 저장은 비교 없이 나간다 — 자기 저장과의 거짓 충돌보다 안전한 쪽(차트 화면과 같다).
        setRoleInfoBaselineUpdatedAt(null);
      }
    } catch (error) {
      if (!isMounted()) return;
      // 그새 삭제된 역할이면 입력란 아래 오류로 화면에 남기지 않고 목록으로 돌아간다(WD-287).
      if (isNotFoundError(error)) {
        handleRoleNotFound(error);
        return;
      }
      // 편집 충돌은 입력란 아래 오류 대신 안내 창으로 — 다시 불러올지 덮어쓸지 고른다(WD-575)
      if (isEditConflict(error)) {
        setRoleInfoConflictOpen(true);
        return;
      }
      // WD-1102: 400 은 입력 문제라 덮어쓰기 저장에서 났어도 충돌 안내 창을 먼저 닫는다 — 아래 편집 중 갈래로 넘기는 400 도 같다.
      // 창이 닫히면 Radix 가 포커스를 옛 트리거로 돌려놓으므로, 창이 지금 열려 있었다면 칸 포커스는 닫힘 뒤 onCloseAutoFocus 에서 옮긴다.
      const wasConflictOpen = roleInfoConflictOpenRef.current;
      const isBadRequest = isBadRequestError(error);
      if (isBadRequest) setRoleInfoConflictOpen(false);
      // 입력란 아래 대신 토스트로 알리는 두 경우 — 칸 오류 매핑(WD-865·WD-1102)보다 먼저 봐야 한다.
      // ① 저장 요청 중에 이름·설명을 더 고쳤으면(WD-866): 400 입력 검증 오류는 지금 입력에 대한 것이 아니므로 넘긴다(다음 저장이 새로 판정 —
      //    고친 칸에 옛 오류가 다시 붙지 않게). 그 밖의 실패(500·403·네트워크)는 저장되지 않았다는 사실이 그대로라 토스트로 알린다.
      // ② 덮어쓰기(충돌 창이 열린 채) 저장의 400 밖 실패는 창 뒤 입력란 아래에 쓰면 보이지 않는다 —
      //    창 위에 보이는 토스트로 알리고 창은 그대로 두어 다시 덮어쓰거나 다시 불러올 수 있게 한다(WD-1102 리뷰 후속).
      if (editedSinceSubmitRef.current || (wasConflictOpen && !isBadRequest)) {
        if (!isBadRequest) toast.error(extractApiError(error, '역할 업데이트에 실패했습니다.'));
        return;
      }
      // 400 의 필드별 오류(errors)는 해당 칸(이름·설명)에 붙이고 첫 오류 칸으로 포커스한다(WD-865, WD-1102 에서 이름까지 확대) — 생성 대화상자(RoleListPage)와 같은 규칙.
      // 이 화면은 root 를 그리지 않으므로 이름·설명 외 필드 문구는 기존 역할 오류 영역으로 잇는다(모르는 필드만 있어도 이름 칸에 붙이지 않는다).
      // errors 가 {} 이거나 문구가 모두 빈 400 은 mapFieldErrors 가 null 이라 아래 기존 400 분기로 간다.
      const focusField = (field: 'name' | 'description') => {
        if (wasConflictOpen) pendingConflictFocusRef.current = field;
        else form.setFocus(field);
      };
      const mapped = mapFieldErrors(error, form.setError, ['name', 'description']);
      if (mapped) {
        if (mapped.setFields.length > 0) {
          serverFieldErrorsRef.current = new Set(mapped.setFields);
          focusField(mapped.setFields.includes('name') ? 'name' : 'description');
        }
        if (mapped.unknownMessage) setRoleError(mapped.unknownMessage);
        return;
      }
      const errData = axios.isAxiosError(error) ? (error.response?.data as ErrorResponse | undefined) : undefined;
      // WD-1102: 필드 errors 가 없는 400 은 「이름을 바꿔 저장했고 서버가 사유를 보낸」 경우에만 이름 문제(예: 이름 중복)로 본다 —
      // 생성 대화상자(RoleListPage)와 같은 규칙으로 이름 칸 오류(role=alert·aria-invalid)로 붙이고 포커스를 돌린다. 이름을 고치면 위 구독이 지운다.
      // 이름을 안 바꿨거나(설명만 저장, 시스템 역할 제한 등) 메시지가 비면 이름 탓이 아니므로 아래 공통 오류 영역으로 보낸다.
      if (isBadRequest && errData?.message && data.name !== role.name) {
        form.setError('name', { type: 'server', message: errData.message });
        serverFieldErrorsRef.current = new Set(['name']);
        focusField('name');
        return;
      }
      setRoleError(errData?.message || '역할 업데이트에 실패했습니다.');
    } finally {
      setIsSavingRole(false);
    }
  };

  // 일반 저장과 「내 변경으로 덮어쓰기」가 같은 잠금을 나눠 쓴다(WD-1974).
  // guardFormSubmit 은 값만 넘기므로 제출 이벤트가 overwrite 로 읽혀 기준 없이 저장되는 일이 없다.
  const submitRole = guardFormSubmit(guardRoleSubmit, form.handleSubmit, onRoleSubmit);
  const overwriteRole = guardFormSubmit(guardRoleSubmit, form.handleSubmit, data => onRoleSubmit(data, true));

  // 「다시 불러오기」 조회 중 창을 닫았는지 판정한다 — 창마다 따로 둔다(WD-1740)
  const roleInfoReload = useConflictReload(isRoleInfoConflictOpen);
  const permissionsReload = useConflictReload(isPermissionsConflictOpen);

  /**
   * 이름·설명 충돌 안내의 「다시 불러오기」(WD-575) — 최신 이름·설명으로 폼과 기준 버전을 바꾸고 내 이름·설명 변경은 버린다.
   * 권한 체크(선택·기준)는 건드리지 않는다 — 권한은 따로 저장하고 따로 충돌을 본다(WD-440).
   */
  const reloadRoleInfo = async () => {
    if (!role) return;
    const { isDismissed } = roleInfoReload.capture();
    try {
      const { data: latest } = await rolesApi.getRoleById(role.id);
      // 떠났거나 그사이 창을 닫았으면 입력·기준·새 창을 건드리지 않는다(WD-1740)
      if (isDismissed()) return;
      setRole(latest);
      setRoleInfoBaselineUpdatedAt(latest.updatedAt ?? null);
      form.reset({ name: latest.name, description: latest.description ?? '' });
      setRoleError('');
      setRoleInfoConflictOpen(false);
    } catch (error) {
      if (isDismissed()) return;
      if (isNotFoundError(error)) {
        handleRoleNotFound(error);
        return;
      }
      toast.error('역할 정보를 불러오는 데 실패했습니다.');
    }
  };

  /**
   * "권한 저장" 버튼 클릭 핸들러 — 선택된 권한이 0개(전체 해제)면 확인 다이얼로그를 먼저 띄우고,
   * 그 외에는 바로 저장을 진행한다. 이 역할을 사용 중인 모든 사용자가 즉시 권한을 전부 잃는
   * 파급력 큰 작업이므로 확인 절차를 둔다 (#567).
   */
  const handleSavePermissionsClick = () => {
    if (selectedPermissionIds.length === 0) {
      setIsClearPermissionsDialogOpen(true);
      return;
    }
    void handleSavePermissions();
  };

  /**
   * 서버의 최신 역할·권한으로 체크를 다시 맞춘다 — 권한 저장 뒤와 충돌 안내의 「다시 불러오기」가 쓴다.
   * 저장 뒤에는 보낸 선택(submittedIds)을 받아 요청 뒤 더 바꾼 체크를 남기고 기준만 서버 값으로 바꾼다(WD-1974). 「다시 불러오기」는 내 체크 변경을 버린다.
   * 응답 전에 화면을 떠났거나 충돌 창을 닫았으면(isDismissed, WD-1740) 반영하지 않고 false 를 돌려준다 — 호출처도 뒤처리를 건너뛴다.
   */
  const reloadPermissions = async (
    roleId: number,
    { isDismissed, submittedIds }: { isDismissed?: () => boolean; submittedIds?: number[] } = {},
  ): Promise<boolean> => {
    const { data: updatedRole } = await rolesApi.getRoleById(roleId);
    if (!isMounted() || isDismissed?.()) return false;
    setRole(updatedRole);
    const ids = updatedRole.permissions.map(p => p.id);
    setSelectedPermissionIds(prev => (submittedIds ? keepPendingSelection(ids, submittedIds, prev) : ids));
    setPermissionBaselineIds(ids);
    return true;
  };

  /**
   * 권한 저장. 기준 목록을 함께 보내 그사이 다른 관리자가 권한을 바꿨으면 서버가 409 로 거부한다(WD-440) — 예전엔 옛 화면에서 권한 하나를 더해
   * 저장하면 회수된 권한이 경고 없이 되살아났다. overwrite 는 충돌 안내의 「내 변경으로 덮어쓰기」다.
   */
  const handleSavePermissions = async (overwrite = false) => {
    if (!role) return;
    setIsSavingPermissions(true);
    try {
      await rolesApi.setPermissions(role.id, {
        permissionIds: selectedPermissionIds,
        ...(overwrite ? {} : { expectedPermissionIds: permissionBaselineIds }),
      });
      if (!(await reloadPermissions(role.id, { submittedIds: selectedPermissionIds }))) return;
      setIsPermissionsConflictOpen(false);
      toast.success('권한이 저장되었습니다.');
    } catch (error) {
      if (!isMounted()) return;
      // 그새 삭제된 역할이면 목록으로 돌아간다(WD-287).
      if (isNotFoundError(error)) {
        handleRoleNotFound(error);
        return;
      }
      if (isEditConflict(error)) {
        setIsPermissionsConflictOpen(true);
      } else if (axios.isAxiosError(error) && error.response?.data) {
        const errData = error.response.data as ErrorResponse;
        toast.error(errData.message || '권한 저장에 실패했습니다.');
      } else {
        toast.error('권한 저장에 실패했습니다.');
      }
    } finally {
      setIsSavingPermissions(false);
    }
  };

  // 잘못된 id 또는 진입 조회 404 면 주소를 둔 채 화면 안 안내 + 「목록으로」를 보인다 (WD-581)
  const notFound = roleId == null ? ROLE_NOT_FOUND_MESSAGE : notFoundMessage;
  if (notFound) {
    // WD-1221: 역할 404 문구(서버 RoleNotFoundException.MESSAGE·ROLE_NOT_FOUND_MESSAGE)는 이유를 이미 담고 있다
    return (
      <ResourceNotFound
        icon={ShieldOff}
        message={notFound}
        reasonInMessage
        onBackToList={() => navigate('/admin/roles')}
      />
    );
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <Skeleton className="h-8 w-48" />
        <Card>
          <CardContent className="space-y-4 pt-6">
            <Skeleton className="h-4 w-64" />
            <Skeleton className="h-4 w-48" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!role) return null;

  /** 역할 이름·설명 칸이 잠겼는지(WD-817) — 시스템 역할이거나 role:write 가 없으면 고칠 수 없다. */
  const roleNameLocked = role.isSystem || !canWriteRole;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={role.name} />
      <div className="flex items-center gap-4">
        {/* 역할 목록으로 돌아가는 뒤로가기 버튼 — 접근성 보강 (#102)
            (#636) navigate() 직접 호출 대신 requestNavigate 사용 — dirty 상태면 이탈 가드 다이얼로그를 띄운다 */}
        <Button variant="ghost" size="icon" onClick={() => requestNavigate('/admin/roles')} aria-label="목록으로 돌아가기" title="목록으로 돌아가기">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <PageHeading>역할 상세</PageHeading>
        {role.isSystem && (
          <Badge variant="outline">시스템 역할</Badge>
        )}
      </div>

      <Card>
        <CardHeader>
          {/* 카드 제목: 시맨틱 h2 + 20px. (WD-811 — 제목이 본문 14px 와 같고 h1 다음 h2 없이 h3 가 와서, 데이터셋 상세와 같은 h2 20px + 그룹 h3 16px 로 단계를 잇는다) */}
          <h2 data-slot="card-title" className="text-xl leading-7 font-semibold">
            역할 정보
          </h2>
        </CardHeader>
        <CardContent>
          <form onSubmit={submitRole} className="space-y-4">
            {/* WD-817: 생성 다이얼로그와 같은 스키마(updateRoleSchema = createRoleSchema)라 같은 필수 표시·규칙 안내를 보인다.
                필수 표시·규칙 안내는 고칠 수 있을 때만 보인다 — 시스템 역할·쓰기 권한 없음은 칸이 잠겨 있어,
                고칠 수 없는 칸을 「역할 이름*」로 읽히게 하거나 쓸 수 없는 규칙을 안내하면 헷갈린다(리뷰 반영). */}
            <FormField
              label="역할 이름"
              htmlFor="role-name"
              required={!roleNameLocked}
              error={form.formState.errors.name?.message}
              description={roleNameLocked ? undefined : ROLE_NAME_RULE}
            >
              <Input
                id="role-name"
                aria-required={!roleNameLocked}
                {...form.register('name')}
                disabled={roleNameLocked}
              />
            </FormField>
            {/* WD-865: 설명 255자 한도를 입력 전에 안내하고, 초과 오류(클라이언트·서버 400)는 이 칸 아래에 보인다. */}
            <FormField
              label="설명"
              htmlFor="role-description"
              error={form.formState.errors.description?.message}
              description={role.isSystem || !canWriteRole ? undefined : ROLE_DESCRIPTION_RULE}
            >
              <Input
                id="role-description"
                {...form.register('description')}
                disabled={role.isSystem || !canWriteRole}
              />
            </FormField>
            {roleError && (
              <p className="text-sm text-destructive" role="alert">
                {roleError}
              </p>
            )}
            {/* 시스템 역할은 수정 불가 — isSystem 플래그로 저장 버튼도 비활성화. role:write 가 없으면 버튼 자체를 숨긴다(WD-121).
                저장 중에는 disabled 대신 pending — 누른 버튼의 초점이 body 로 떨어지지 않게 한다(WD-1974). */}
            {canWriteRole && (
              <PendingSubmitButton pending={isSavingRole} disabled={role.isSystem}>
                {isSavingRole ? '저장 중...' : '저장'}
              </PendingSubmitButton>
            )}
          </form>
        </CardContent>
      </Card>

      {/* 데이터 열람 등급 — 권한과 성격이 달라 별도 Card·별도 저장(목업 s3) */}
      <RoleClearanceCard
        roleId={role.id}
        canEdit={canWriteRole}
        scopeLockReason={isClearanceScopeLocked ? '자신에게 없는 권한을 가진 역할이라 열람 등급을 바꿀 수 없습니다' : undefined}
        onDirtyChange={setClearanceDirty}
        onRoleNotFound={handleRoleNotFound}
      />

      <Separator />

      {/* 이름·설명 저장 편집 충돌 안내(WD-575) — 다시 불러오기는 최신 이름·설명으로 폼을 되돌리고, 덮어쓰기는 기준 없이 다시 저장한다 */}
      <EditConflictDialog
        open={isRoleInfoConflictOpen}
        onOpenChange={setRoleInfoConflictOpen}
        resourceLabel="역할 정보"
        onCloseAutoFocus={event => {
          const field = pendingConflictFocusRef.current;
          if (!field) return;
          // Radix 기본 복귀(옛 트리거)를 막고 오류가 붙은 칸으로 포커스를 옮긴다 (WD-1102)
          event.preventDefault();
          pendingConflictFocusRef.current = null;
          form.setFocus(field);
        }}
        pending={isSavingRole}
        onReload={reloadRoleInfo}
        onOverwrite={() => overwriteRole()}
      />

      {/* 권한 전체 해제 확인 AlertDialog — "권한 저장" 시점에 선택된 권한이 0개일 때만 표시된다 (#567) */}
      {/* 권한 저장 편집 충돌 안내(WD-440) — 다시 불러오기는 최신 권한으로 체크를 되돌리고, 덮어쓰기는 기준 없이 다시 저장한다 */}
      <EditConflictDialog
        open={isPermissionsConflictOpen}
        onOpenChange={setIsPermissionsConflictOpen}
        resourceLabel="역할의 권한"
        pending={isSavingPermissions}
        // pending(isSavingPermissions)은 다시 불러오기를 덮지 않는다 — 불러오기 중 잠금은 돌려준 Promise 가 맡는다(WD-678)
        onReload={() => {
          if (!role) return;
          const { isDismissed } = permissionsReload.capture();
          // 돌려준 Promise 로 창이 불러오기 동안 잠기고(WD-678), 떠난 뒤·적용되지 않은 결과는 창을 닫거나 알리지 않는다(WD-646)
          return reloadPermissions(role.id, { isDismissed })
            .then(applied => {
              if (applied) setIsPermissionsConflictOpen(false);
            })
            .catch(error => {
              // 닫은 뒤의 실패는 알리지 않는다(WD-1740)
              if (isDismissed()) return;
              // 그새 삭제된 역할이면 「역할 없음」으로 알리고 목록으로 돌아간다(WD-1746)
              if (isNotFoundError(error)) {
                handleRoleNotFound(error);
                return;
              }
              toast.error('역할 정보를 불러오는 데 실패했습니다.');
            });
        }}
        onOverwrite={() => handleSavePermissions(true)}
      />

      <AlertDialog open={isClearPermissionsDialogOpen} onOpenChange={setIsClearPermissionsDialogOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>권한 전체 해제</AlertDialogTitle>
            <AlertDialogDescription>
              이 역할의 모든 권한을 해제하면 이 역할을 사용 중인 모든 사용자가 해당 권한을 즉시 잃습니다. 계속하시겠습니까?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            {/* 닫히는 동안의 두 번째 클릭이 저장을 또 보내지 않게 한 번만 받는다(WD-1974) */}
            <OnceAlertDialogAction
              variant="destructive"
              onClick={() => {
                setIsClearPermissionsDialogOpen(false);
                void handleSavePermissions();
              }}
            >
              권한 해제
            </OnceAlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Card>
        <CardHeader>
          {/* 카드 제목: 시맨틱 h2 + 20px. (WD-811) */}
          <h2 data-slot="card-title" className="text-xl leading-7 font-semibold">
            권한 할당
          </h2>
        </CardHeader>
        <CardContent className="space-y-6">
          {isScopeLocked && (
            <p id="perm-scope-lock-hint" className="text-[13px] text-muted-foreground">
              자신에게 없는 권한을 가진 역할이라 권한을 바꿀 수 없습니다
            </p>
          )}
          {hasAddLocked && (
            <p id="perm-add-lock-hint" className="text-[13px] text-muted-foreground">
              자신에게 없는 권한은 추가할 수 없습니다
            </p>
          )}
          {Object.entries(permissionsByCategory).map(([category, perms]) => (
            <div key={category} className="space-y-3">
              {/* 권한 그룹 제목: h2 아래 h3 16px, 흐린 색 제거(WD-811). 카테고리 키(소문자)를 한국어 라벨로 보이고(WD-814),
                  라벨 맵에 없는 키는 원시 키 그대로 보인다. 한국어에는 대소문자가 없어 uppercase 는 쓰지 않는다. */}
              <h3 className="text-base leading-6 font-semibold">
                {permissionCategoryLabel(category)}
              </h3>
              <div className="space-y-2">
                {perms.map((perm) => {
                  // 눈에 보이는 설명·Python 범위 안내·잠금 이유를 체크박스의 접근 설명으로 잇는다(WD-1068, WCAG 1.3.1).
                  // 없는 요소의 id 를 가리키지 않도록 해당할 때만 넣고, 하나도 없으면 속성 자체를 뺀다.
                  const descId = perm.description ? `perm-${perm.id}-desc` : undefined;
                  const pythonId = PYTHON_READ_NOTICE_PERMISSIONS.has(perm.code) ? `perm-${perm.id}-python` : undefined;
                  const lockId = lockHintId(perm);
                  const describedBy = [descId, pythonId, lockId].filter(Boolean).join(' ') || undefined;
                  return (
                    // flex-wrap: 범위 안내처럼 긴 보조 문구가 설명을 좁은 칸으로 짜부라뜨리지 않고 다음 줄로 내려가게 한다
                    <div key={perm.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Checkbox
                        id={`perm-${perm.id}`}
                        checked={selectedPermissionIds.includes(perm.id)}
                        onCheckedChange={(checked) => handlePermissionToggle(perm.id, checked === true)}
                        disabled={role.isSystem || !canEditPermissions || lockId !== undefined}
                        aria-describedby={describedBy}
                      />
                      <Label htmlFor={`perm-${perm.id}`} className="text-sm">
                        {perm.code}
                      </Label>
                      {perm.description && (
                        // 「- 」 구분 기호는 장식이라 접근 설명(id)·스크린리더 밖에 둔다
                        <span className="text-sm text-muted-foreground">
                          <span aria-hidden="true">- </span>
                          <span id={descId}>{perm.description}</span>
                        </span>
                      )}
                      {pythonId && (
                        // 더 이상 위험 경고가 아니라 범위 안내라 warning 대신 muted 로 둔다(WD-29).
                        // 한 줄을 다 쓰고(basis-full) 체크박스 폭+간격(pl-7)만큼 들여 권한 이름과 왼쪽을 맞춘다.
                        <span id={pythonId} className="basis-full pl-7 text-xs text-muted-foreground">
                          Python 스크립트는 실행 주체의 열람 등급 안의 데이터만 읽습니다(트리거 실행은 트리거를 만든 사용자
                          기준). 허용 목록이 필요한 등급은 읽을 수 없습니다.
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {allPermissions.length === 0 && (
            <p className="text-sm text-muted-foreground">{catalog ? '등록된 권한이 없습니다.' : '이 역할에 할당된 권한이 없습니다.'}</p>
          )}
          {/* 권한 저장은 role:write + 전체 목록(permission:read)이 있을 때만(WD-121) — 없으면 가진 권한만 읽기 전용으로 보인다.
              저장 중 잠금은 pending(초점 유지, WD-1974), 시스템 역할·범위 밖 역할만 disabled 로 둔다. */}
          {canEditPermissions && (
            <PendingButton
              pending={isSavingPermissions}
              disabled={role.isSystem || isScopeLocked}
              onClick={handleSavePermissionsClick}
            >
              {isSavingPermissions ? '저장 중...' : '권한 저장'}
            </PendingButton>
          )}
        </CardContent>
      </Card>

      {/* 미저장 변경 이탈 확인 다이얼로그 (#636) */}
      {unsavedChangesDialog}
    </div>
  );
}
