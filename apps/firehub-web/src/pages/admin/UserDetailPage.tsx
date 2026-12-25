import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, UserX } from 'lucide-react';
import { useCallback,useEffect,useId,useMemo,useRef,useState } from 'react';
import { useLocation, useNavigate,useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { CardSectionHeading } from '@/components/CardSectionHeading';
import { PageHeading } from '@/components/PageHeading';

import { rolesApi } from '../../api/roles';
import { usersApi } from '../../api/users';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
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
import { InlineBanner } from '../../components/ui/inline-banner';
import { Label } from '../../components/ui/label';
import { OnceAlertDialogAction } from '../../components/ui/once-alert-dialog-action';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../../components/ui/tooltip';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useAuth } from '../../hooks/useAuth';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import {
  extractApiError,
  handleApiError,
  isEditConflict,
  isMemberGoneError,
  isNotFoundError,
  isRoleReferenceGone,
  MEMBER_GONE_MESSAGE,
} from '../../lib/api-error';
import { formatDateOnly } from '../../lib/formatters';
import { parseRouteId } from '../../lib/route-id';
import type { RoleResponse } from '../../types/role';
import type { UserDetailResponse } from '../../types/user';
import { AccountDisabledBadge } from './components/AccountDisabledBadge';
import { MemberDangerZone } from './components/MemberDangerZone';
import { isSystemUserRole, memberLockReason, roleLockReason } from './components/memberLockReason';
import { WorkspaceOwnerCard } from './components/WorkspaceOwnerCard';
import { keepPendingSelection } from './keepPendingSelection';
import { PermissionsReadyGate } from './PermissionsReadyGate';

/** 들어올 때 사용자가 없거나(코드 없는 404) 주소의 id 가 잘못됐을 때의 화면 안 안내 (WD-581) */
const USER_NOT_FOUND_MESSAGE = '사용자를 찾을 수 없습니다.';

/**
 * 사용자 상세 — 주소의 사용자 id 마다 화면을 새로 만든다 (WD-646).
 * 같은 컴포넌트를 다른 id 에 재사용하면 이전 id 의 안내·화면·늦은 응답이 새 id 화면에 섞인다. key 로 다시 만들면 상태가 새로 시작하고,
 * 떠난 화면의 늦은 응답은 진입 조회의 cancelled 와 핸들러의 isMounted 가 버린다.
 */
export default function UserDetailPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <PermissionsReadyGate>
      <UserDetailView key={id} />
    </PermissionsReadyGate>
  );
}

function UserDetailView() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMounted = useIsMounted();
  // 목록에서 넘겨준 그 목록의 page·검색어(?page=·?q=) — 돌아갈 때 보던 위치로 간다(WD-283). 주소로 바로 들어오면 없다.
  const listSearch = (useLocation().state as { listSearch?: string } | null)?.listSearch ?? '';
  const listPath = `/admin/users${listSearch === '?' ? '' : listSearch}`;
  // 주소의 id 가 양의 정수가 아니면 null — 요청 없이 「찾을 수 없음」 안내로 다룬다 (WD-581)
  const userId = parseRouteId(id);
  const queryClient = useQueryClient();
  const { user: currentUser, isAdmin: isCallerAdmin } = useAuth();
  // 화면 안 조작은 서버가 막는 권한 코드로만 노출한다(WD-121) — 서버에 관리자 우회가 없으므로 역할 이름은 보지 않는다.
  // 정지/재활성·멤버 제거 = user:write, 역할 할당 = role:assign(+ 고를 역할 목록 GET /roles = role:read).
  // 바깥 PermissionsReadyGate 가 권한을 안 뒤에만 그린다(ADMIN 은 가드가 멈춤 중에도 들이므로 — WD-1238).
  const { permissions } = useMyPermissions();
  const canWriteUser = permissions.has('user:write');
  // 역할 할당 가능 여부는 화면에 들어온 시점 값으로 고정한다 — 아래 조회 effect 가 이 값에 걸려 있어, 백그라운드 권한
  // 재조회로 값이 바뀌면 사용자 정보를 다시 읽으며 고르던 체크박스가 초기화된다. 바뀐 권한은 다음 진입부터 반영되고,
  // 그 사이에도 최종 판정은 서버가 한다. (PermissionsReadyGate 가 권한을 안 뒤에 그리므로 첫 렌더 값이 곧 확정값이다 — WD-1238.)
  const [canAssignRoles] = useState(() => permissions.has('role:assign') && permissions.has('role:read'));
  const [user, setUser] = useState<UserDetailResponse | null>(null);
  const [allRoles, setAllRoles] = useState<RoleResponse[]>([]);
  const [selectedRoleIds, setSelectedRoleIds] = useState<number[]>([]);
  // 저장 없이 이탈 시 유실 경고를 위한 dirty 비교 기준 스냅샷 — 로드/저장 성공 시마다 갱신 (#636)
  const [initialRoleIds, setInitialRoleIds] = useState<number[]>([]);
  // 역할 저장 중 사용자가 더 바꾼 체크를 가려낼 기준(WD-1974) — 저장 요청을 보낼 때의 선택이고, 저장이 끝나기 전에 소유권 넘기기의
  // 재조회가 선택을 서버 값으로 바꾸면 그 값으로 옮긴다. 그대로 두면 재조회가 뺀 체크를 사용자가 끈 것으로 잘못 읽는다.
  const toggleBaseRoleIdsRef = useRef<number[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingRoles, setIsSavingRoles] = useState(false);
  const [isTogglingActive, setIsTogglingActive] = useState(false);
  /** 요청한 활성 값 — 요청이 끝나기 전에 스위치에 바로 보여 낙관 상태를 만든다(WD-1168). 실패하면 null 로 되돌아 서버 값을 쓴다. */
  const [pendingActive, setPendingActive] = useState<boolean | null>(null);
  // 요청 중 토글을 막는 **동기** 깃발(WD-1168 리뷰 후속) — 값이 바뀌는 즉시 읽힌다
  const toggleActiveBusyRef = useRef(false);
  // 두 진입점(handleToggleActive·handleSwitchChange)이 함께 쓰는 요청 중 판정 — 주된 가드는 위 깃발이고
  // 렌더 값(isTogglingActive)은 예비다. 렌더 값만으로는 setState 후 다음 렌더 전에 들어온 두 번째
  // 트리거(정지→활성 방향은 확인 창이 없어 핸들러까지 바로 온다)를 막지 못한다.
  const isActiveToggleBusy = () => toggleActiveBusyRef.current || isTogglingActive;
  // 비활성화 확인 다이얼로그 표시 상태 — 활성→비활성 방향일 때만 열린다
  const [isDeactivateDialogOpen, setIsDeactivateDialogOpen] = useState(false);
  // 역할 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부됐는가 — 그사이 다른 관리자가 이 사용자의 역할을 바꿨다(WD-440)
  const [isRolesConflictOpen, setIsRolesConflictOpen] = useState(false);
  // 「다시 불러오기」 조회 중 창을 닫았는지 판정한다(WD-1740)
  const rolesReload = useConflictReload(isRolesConflictOpen);
  // 접근성: 활성 상태 스위치의 라벨↔컨트롤 연결용 id (#432). 조기 return 이 아래에 있으므로 훅 구간에서 호출.
  const activeSwitchId = useId();
  // 진입 조회 404 때 화면 안에 보일 안내 문구, null 이면 해당 없음 (WD-581)
  const [notFoundMessage, setNotFoundMessage] = useState<string | null>(null);

  /**
   * 열어 둔 사이 이 멤버가 워크스페이스에서 제거됐으면(404) 서버 안내를 띄우고 목록으로 돌아간다(WD-288) — 예전엔 영어 「User not found: 26」
   * 토스트만 뜨고 제거된 멤버의 편집 화면이 그대로 남았다. 제거된 멤버라 남은 역할 변경은 저장할 곳이 없으므로 이탈 가드 없이 바로 이동한다.
   * 그런 404 가 아니면 false 를 돌려 호출처가 원래 오류 처리를 이어 가게 한다. 저장·정지 등 화면을 보던 중의 실패에만 쓴다 —
   * 진입 조회의 404 는 화면 안 안내로 보인다(WD-581).
   */
  const leaveIfMemberGone = useCallback(
    (error: unknown, toastId?: string): boolean => {
      if (!isMemberGoneError(error)) return false;
      toast.error(extractApiError(error, MEMBER_GONE_MESSAGE), { id: toastId });
      // 목록 캐시(staleTime 30s)에 제거된 멤버가 남아 보이지 않게 한다
      void queryClient.invalidateQueries({ queryKey: ['users'] });
      // 들어온 목록(페이지·검색어)으로 돌아간다 — 「목록으로 돌아가기」와 같은 곳
      navigate(listPath);
      return true;
    },
    [queryClient, navigate, listPath],
  );

  useEffect(() => {
    // 화면을 떠난 뒤 늦게 온 응답은 버린다 (WD-646)
    let cancelled = false;
    const fetchData = async () => {
      // 잘못된 id 는 조회하지 않는다 — 아래 렌더가 화면 안 안내를 그린다 (WD-581)
      if (userId == null) return;
      setIsLoading(true);
      setNotFoundMessage(null);
      // 그 밖의 실패(500·네트워크·역할 목록 실패 등)는 기존대로 일반 안내 후 목록에 돌아간다.
      // 조회가 겹쳐(개발 StrictMode 의 effect 두 번 실행 등) 실패해도 토스트는 하나만 보이게 id 를 준다.
      const failLoad = () => {
        toast.error('사용자 정보를 불러오는 데 실패했습니다.', { id: 'user-detail-load-failed' });
        navigate(listPath);
      };
      try {
        // 역할 목록(GET /roles, role:read)은 역할을 할당할 수 있을 때만 읽는다 — 사용자 조회 권한(user:read)만 있는
        // 사람에게도 같이 읽으면 403 이 사용자 조회까지 실패로 만들어 화면이 열리지 않고 목록으로 튕겼다(WD-121).
        // 두 요청을 함께 보내되 사용자 응답을 먼저 기다려 404 를 판정한다(WD-646) — 「사용자 없음」은 사용자 조회의 404 만이다.
        const userPromise = usersApi.getUserById(userId);
        const rolesPromise = canAssignRoles ? rolesApi.getRoles() : Promise.resolve(null);
        // 사용자를 기다리는 사이 역할 목록이 먼저 실패해도 처리되지 않은 거부로 남지 않게 한다 — 실제 처리는 아래 await 가 한다
        rolesPromise.catch(() => {});
        let userRes;
        try {
          userRes = await userPromise;
        } catch (error) {
          if (cancelled) return;
          // 없는(제거된) 멤버면 주소를 그대로 두고 화면 안에 안내한다(WD-581) — 공유받은 링크의 멤버가 이미 제거된 경우 등.
          // 제거된 멤버(USER_NOT_IN_WORKSPACE)면 서버 안내(WD-288)를, 코드 없는 404 면 일반 「찾을 수 없습니다」를 보인다.
          if (isNotFoundError(error)) {
            setNotFoundMessage(
              isMemberGoneError(error) ? extractApiError(error, MEMBER_GONE_MESSAGE) : USER_NOT_FOUND_MESSAGE,
            );
            // 목록 캐시(staleTime 30s)에 없는 멤버가 남아 「목록으로」를 눌렀을 때 다시 보이지 않게 한다 — 코드 없는 404 도 같다
            void queryClient.invalidateQueries({ queryKey: ['users'] });
            return;
          }
          failLoad();
          return;
        }
        let rolesRes;
        try {
          rolesRes = await rolesPromise;
        } catch {
          // 역할 목록 실패(404 포함)는 「사용자 없음」이 아니라 일반 실패다
          if (!cancelled) failLoad();
          return;
        }
        if (cancelled) return;
        setUser(userRes.data);
        setAllRoles(rolesRes?.data ?? []);
        const roleIds = userRes.data.roles.map(r => r.id);
        setSelectedRoleIds(roleIds);
        setInitialRoleIds(roleIds);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchData();
    return () => {
      cancelled = true;
    };
  }, [userId, navigate, canAssignRoles, listPath, queryClient]);

  const handleRoleToggle = (roleId: number, checked: boolean) => {
    setSelectedRoleIds(prev =>
      checked ? [...prev, roleId] : prev.filter(id => id !== roleId)
    );
  };

  // 역할 체크박스가 로드된 초기값과 달라졌는지 여부 (#636) — 순서 무관 비교를 위해 정렬 후 비교
  const rolesDirty = useMemo(() => {
    if (selectedRoleIds.length !== initialRoleIds.length) return true;
    const a = [...selectedRoleIds].sort((x, y) => x - y);
    const b = [...initialRoleIds].sort((x, y) => x - y);
    return a.some((v, i) => v !== b[i]);
  }, [selectedRoleIds, initialRoleIds]);

  // "역할 저장" 없이 이탈 시 경고를 위한 가드 — 목록으로 돌아가기 버튼은 navigate() 대신
  // requestNavigate를 통해서만 이동해야 dirty 시 확인 다이얼로그가 뜬다 (#636).
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(rolesDirty);

  /**
   * 서버의 최신 사용자·역할로 화면을 다시 맞춘다 — 저장 뒤와 충돌 안내의 「다시 불러오기」가 쓴다.
   * 저장 뒤(keepToggles)에는 요청 뒤 더 바꾼 체크를 남기고 기준만 서버 값으로 바꾼다(WD-1974). 그 밖에는 내 체크 변경을 버린다.
   * 응답 전에 화면을 떠났거나 충돌 창을 닫았으면(isDismissed, WD-1740) 반영하지 않고 false 를 돌려준다 — 호출처도 뒤처리를 건너뛴다.
   */
  const reloadUserRoles = async (
    userId: number,
    { isDismissed, keepToggles = false }: { isDismissed?: () => boolean; keepToggles?: boolean } = {},
  ): Promise<boolean> => {
    const { data: updatedUser } = await usersApi.getUserById(userId);
    if (!isMounted() || isDismissed?.()) return false;
    setUser(updatedUser);
    const roleIds = updatedUser.roles.map(r => r.id);
    const toggleBase = toggleBaseRoleIdsRef.current;
    setSelectedRoleIds(prev => (keepToggles ? keepPendingSelection(roleIds, toggleBase, prev) : roleIds));
    toggleBaseRoleIdsRef.current = roleIds;
    setInitialRoleIds(roleIds);
    return true;
  };

  /**
   * 역할 저장. 화면이 처음 읽은 역할 목록(initialRoleIds)을 기준으로 함께 보내, 그사이 다른 관리자가 역할을 바꿨으면 서버가 409 로 거부한다(WD-440) —
   * 예전엔 옛 화면에서 다른 역할 하나를 더해 저장하면 회수된 ADMIN 이 경고 없이 다시 붙었다. overwrite 는 충돌 안내의 「내 변경으로 덮어쓰기」다.
   */
  const handleSaveRoles = async (overwrite = false) => {
    if (!user) return;
    setIsSavingRoles(true);
    toggleBaseRoleIdsRef.current = selectedRoleIds;
    try {
      // USER 는 기본 역할이라 늘 남는다(WD-1197) — 서버도 같은 규칙으로 보태지만, USER 를 못 받은 옛 회원도 화면에 체크로 보이는 대로
      // 보내 화면과 저장 결과가 어긋나지 않게 payload 에 USER id 를 (없으면) 더한다. dirty 비교(rolesDirty)에는 넣지 않는다.
      const userRoleIds = allRoles.filter(isSystemUserRole).map(r => r.id);
      const roleIds = [...selectedRoleIds, ...userRoleIds.filter(id => !selectedRoleIds.includes(id))];
      await usersApi.setUserRoles(user.id, {
        roleIds,
        ...(overwrite ? {} : { expectedRoleIds: initialRoleIds }),
      });
      if (!isMounted()) return;
      setIsRolesConflictOpen(false);
      // 저장은 끝났으므로 다시 읽기 전에 알린다 — 그 사이 멤버가 제거돼 다시 읽기가 404 여도 저장된 사실은 보인다(WD-288)
      toast.success('역할이 저장되었습니다.');
      await reloadUserRoles(user.id, { keepToggles: true });
    } catch (error) {
      if (!isMounted()) return;
      if (isEditConflict(error)) {
        setIsRolesConflictOpen(true);
      } else if (isRoleReferenceGone(error)) {
        // WD-1322: 열어 둔 사이 다른 관리자가 역할을 지웠다 — 옛 id 를 계속 보내면 저장이 늘 막히므로 역할 목록을 다시 읽어
        // 지워진 역할의 체크를 없앤다. 나머지 선택은 그대로 둬 바로 이어 저장할 수 있다.
        // 충돌 안내의 「덮어쓰기」에서 온 경우 창을 닫는다 — 토스트가 모달 뒤에 가려지지 않게.
        setIsRolesConflictOpen(false);
        try {
          // 덮어쓰기에서 왔으면 기준(initialRoleIds)이 이미 낡았다(그래서 충돌 창이 떴다) — 사용자 역할도 다시 읽어 기준을 새로 잡는다.
          // 그러지 않으면 다음 일반 저장이 낡은 기준으로 충돌 창을 다시 연다(WD-1322 리뷰 후속).
          // 사용자 다시 읽기가 실패해도 받은 역할 목록은 버리지 않는다 — 그때는 일반 경로처럼 기준에서 지워진 역할만 뺀다.
          // 멤버 제거(404)만은 아래 catch 로 보내 목록으로 돌아간다.
          const [rolesResult, userResult] = await Promise.allSettled([
            rolesApi.getRoles(),
            overwrite ? usersApi.getUserById(user.id).then(r => r.data) : Promise.resolve(null),
          ]);
          if (!isMounted()) return;
          if (rolesResult.status === 'rejected') throw rolesResult.reason;
          if (userResult.status === 'rejected' && isMemberGoneError(userResult.reason)) throw userResult.reason;
          const freshRoles = rolesResult.value.data;
          const freshUser = userResult.status === 'fulfilled' ? userResult.value : null;
          const freshIds = new Set(freshRoles.map(r => r.id));
          const dropGone = (ids: number[]) => ids.filter(id => freshIds.has(id));
          setAllRoles(freshRoles);
          setSelectedRoleIds(dropGone);
          if (freshUser) {
            setUser(freshUser);
            setInitialRoleIds(freshUser.roles.map(r => r.id));
          } else {
            // 기준(expectedRoleIds)에서도 지운다 — 대상이 갖고 있던 역할이 지워졌으면 서버의 지금 역할에서도 CASCADE 로 빠졌으므로,
            // 기준에 남겨 두면 다음 저장이 편집 충돌로 다시 막히고 「저장 안 한 변경」 표시도 풀리지 않는다.
            // 기준을 서버 값으로 다시 읽지 않는 것은 그사이 다른 관리자의 변경을 충돌 확인(WD-440) 없이 덮지 않기 위해서다.
            setInitialRoleIds(dropGone);
            // user.roles(역할 잠금 판정·읽기 전용 목록이 읽는다)에도 지워진 역할이 남지 않게 같은 기준으로 거른다.
            setUser(prev => (prev ? { ...prev, roles: prev.roles.filter(r => freshIds.has(r.id)) } : prev));
          }
          // 다시 읽은 뒤에 알린다 — 다시 읽기가 실패했는데 「새로 불러왔습니다」가 먼저 뜨면 두 안내가 서로 어긋난다.
          toast.error('선택한 역할 중 다른 곳에서 삭제된 역할이 있어 역할 목록을 새로 불러왔습니다. 확인한 뒤 다시 저장하세요.');
        } catch (reloadError) {
          if (!isMounted()) return;
          // 사용자를 다시 읽다가 멤버가 제거된 것을 알았으면 그 안내로 목록에 돌아간다.
          if (leaveIfMemberGone(reloadError)) return;
          // 저장이 왜 막혔는지와 무엇을 할지를 한 안내로 — 목록을 못 읽었으니 새로고침만 남는다.
          toast.error('선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 불러오지 못했으니 새로고침해 주세요.');
        }
      } else if (!leaveIfMemberGone(error)) {
        handleApiError(error, '역할 저장에 실패했습니다.');
      }
    } finally {
      setIsSavingRoles(false);
    }
  };

  /**
   * 활성 상태 토글 실행 — AlertDialog 확인 후 호출되거나, 활성화(비활성→활성) 방향에서 직접 호출된다.
   * 자기 자신의 계정은 비활성화할 수 없다.
   */
  const handleToggleActive = async () => {
    // 요청 중 토글 무시 — WD-1168. disabled 를 쓰지 않으므로 진입이 막히지 않는다(클릭·Enter 모두 여기서 걸린다).
    if (isActiveToggleBusy()) return;
    if (!user) return;
    // 자기 자신의 멤버십 정지 차단 (#73)
    if (currentUser?.id === user.id && user.isActive) {
      toast.error('자기 자신은 정지할 수 없습니다');
      return;
    }
    toggleActiveBusyRef.current = true;
    setIsTogglingActive(true);
    // 요청한 값을 바로 보여 낙관 상태로 만든다 — 응답을 기다리는 동안 스위치·라벨이 같은 값을 가리키게(WD-1168).
    // 목표값을 미리 잡아 두어, 완료 시점의 갱신도 같은 값으로 확정한다(prev 반전은 요청 중 재조회가 서버 값을 먼저
    // 반영한 뒤 도착하면 한 번 더 뒤집는다 — WD-1168 리뷰 후속).
    const targetActive = !user.isActive;
    setPendingActive(targetActive);
    try {
      await usersApi.setUserActive(user.id, { active: targetActive });
      if (!isMounted()) {
        // 화면은 떠났지만 목록 캐시의 상태 열은 바뀌었으니 무효화만 한다
        void queryClient.invalidateQueries({ queryKey: ['users'] });
        return;
      }
      // 요청 중 저장한 역할 등 최신 값이 놓이지 않게 함수형으로 갱신한다 — 스프레드는 클릭 시점의 user 로 덮어써
      // 그 사이 바뀐 값(예: 요청 중 저장한 역할)을 되돌릴 수 있다(WD-1168 리뷰 후속). isActive 만 목표값으로 확정.
      setUser((prev) => (prev ? { ...prev, isActive: targetActive } : prev));
      // 목록 캐시(staleTime 30s)의 상태 열이 낡지 않도록 무효화
      await queryClient.invalidateQueries({ queryKey: ['users'] });
      toast.success(user.isActive ? '멤버십이 정지되었습니다' : '멤버십이 재활성화되었습니다');
    } catch (error) {
      if (!isMounted()) return;
      if (!leaveIfMemberGone(error)) handleApiError(error, '상태 변경에 실패했습니다.');
    } finally {
      // 낙관 값은 여기서 정리한다 — 실패면 null 로 되돌아 서버 값을 다시 보고, 성공은 위 setUser 값과 같아
      // 표시가 어긋나지 않는다. invalidateQueries 를 기다린 뒤라 같은 프레임 배치는 아니다(WD-1168 리뷰 후속).
      setPendingActive(null);
      setIsTogglingActive(false);
      toggleActiveBusyRef.current = false;
    }
  };

  /**
   * Switch onCheckedChange 핸들러 — 비활성화 방향(활성→비활성)일 때 AlertDialog를 열고,
   * 활성화 방향(비활성→활성)일 때는 즉시 API를 호출한다. (#50)
   */
  const handleSwitchChange = () => {
    // 요청 중 토글 무시 — 확인 창을 띄우지 않게(WD-1168). 같은 요청 중 판정을 쓴다(리뷰 후속 —
    // 비활성→활성 방향은 확인 창이 없어 렌더 전의 두 번째 트리거가 여기까지 바로 온다).
    if (isActiveToggleBusy()) return;
    if (!user) return;
    if (user.isActive) {
      // 활성 → 비활성: 파괴적 액션이므로 확인 다이얼로그 표시
      setIsDeactivateDialogOpen(true);
    } else {
      // 비활성 → 활성: 즉시 처리
      void handleToggleActive();
    }
  };

  // 잘못된 id 또는 진입 조회 404 면 주소를 둔 채 화면 안 안내 + 「목록으로」를 보인다 (WD-581)
  const notFound = userId == null ? USER_NOT_FOUND_MESSAGE : notFoundMessage;
  if (notFound) {
    // WD-1221: 제거된 멤버 안내(MEMBER_GONE_MESSAGE·서버 문구)는 이유를 이미 담고 있다 — 이유 없는 일반 문구만 기본 설명을 쓴다
    return (
      <ResourceNotFound
        icon={UserX}
        message={notFound}
        reasonInMessage={notFound !== USER_NOT_FOUND_MESSAGE}
        onBackToList={() => navigate(listPath)}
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
            <Skeleton className="h-4 w-56" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!user) return null;

  // 요청 중에는 요청한 값을, 그 밖에는 서버 값을 보인다 — 스위치와 옆 라벨이 같은 값을 가리키게(WD-1168).
  const shownActive = isTogglingActive && pendingActive !== null ? pendingActive : user.isActive;

  // 정지·제거 잠금 사유(자기 자신/OWNER/마지막 활성 ADMIN/비 ADMIN 이 ADMIN 대상 — WD-277) — 표시용 안내이며 최종 판정은 서버
  const suspendLock = memberLockReason(user, currentUser?.id, '정지', isCallerAdmin);
  const removeLock = memberLockReason(user, currentUser?.id, '제거', isCallerAdmin);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={user.name} />
      <div className="flex items-center gap-4">
        {/* 사용자 목록으로 돌아가는 뒤로가기 버튼 — 접근성 보강 (#102)
            (#636) navigate() 직접 호출 대신 requestNavigate 사용 — dirty 상태면 이탈 가드 다이얼로그를 띄운다 */}
        <Button variant="ghost" size="icon" onClick={() => requestNavigate(listPath)} aria-label="목록으로 돌아가기" title="목록으로 돌아가기">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <PageHeading>사용자 상세</PageHeading>
      </div>

      <Card>
        <CardHeader>
          <CardSectionHeading>기본 정보</CardSectionHeading>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
            <span className="text-muted-foreground">아이디</span>
            <span>{user.username}</span>
            <span className="text-muted-foreground">이름</span>
            <span>{user.name}</span>
            <span className="text-muted-foreground">이메일</span>
            <span>{user.email ?? '-'}</span>
            <span className="text-muted-foreground">가입일</span>
            {/* WD-1523: 관리 영역 공통 표기(zero-pad YYYY-MM-DD) — 로케일 점 표기(formatDateShort) 대신 공통 포매터로 통일 */}
            <span>{formatDateOnly(user.createdAt)}</span>
            <span className="text-muted-foreground">상태</span>
            <span className="inline-flex items-center gap-2">
              {/* 목록과 같은 멤버십 상태 표기(활성/정지, WD-2) + 전역 계정 비활성 배지(WD-3).
                  요청 중에도 스위치·라벨과 같은 값을 보이게 한다(WD-1168). */}
              <Badge variant={shownActive ? 'success' : 'secondary'}>{shownActive ? '활성' : '정지'}</Badge>
              {user.accountActive === false && <AccountDisabledBadge />}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* 비활성화 확인 AlertDialog — 활성→비활성 방향 토글 시에만 표시된다 (#50) */}
      <AlertDialog open={isDeactivateDialogOpen} onOpenChange={setIsDeactivateDialogOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>멤버십 정지</AlertDialogTitle>
            <AlertDialogDescription>
              이 워크스페이스에서만 접근이 막힙니다. 다른 워크스페이스와 계정은 영향이 없습니다. 계속하시겠습니까?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            {/* WD-522: 더블클릭해도 정지 요청은 한 번만 — 창이 열린 동안 확인을 한 번만 받는다 */}
            <OnceAlertDialogAction
              variant="destructive"
              onClick={() => {
                setIsDeactivateDialogOpen(false);
                void handleToggleActive();
              }}
            >
              정지
            </OnceAlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 정지/재활성은 user:write — 없으면 카드째 숨긴다. 현재 상태는 기본 정보의 상태 배지로 이미 보인다(WD-121). */}
      {canWriteUser && (
        <Card>
          <CardHeader>
            <CardSectionHeading>이 워크스페이스에서 활성</CardSectionHeading>
          </CardHeader>
          <CardContent className="space-y-2">
            {/* WD-3: 스위치는 멤버십만 바꾼다 — 전역 비활성 계정은 켜 둬도 로그인할 수 없다는 사실을 조작 전에 읽히도록
                스위치 위 InlineBanner(info: 이 화면에서 바꿀 수 없는 지속 상태, 06 §E)로 말한다. */}
            {user.accountActive === false && (
              <InlineBanner variant="info" icon={<UserX />}>
                운영자가 이 계정을 비활성화해 지금은 어느 워크스페이스에도 로그인할 수 없습니다. 이 스위치는 이 워크스페이스 멤버십만 바꿉니다.
              </InlineBanner>
            )}
            <div className="flex items-center gap-3">
              {/* 끄는 방향만 잠근다 — 정지된 사람을 다시 켜는 건 언제나 허용(잠금 규칙은 정지·제거에만 적용).
                  disabled 스위치는 포인터/포커스 이벤트를 못 받으므로 span(tabIndex=0)으로 감싸 툴팁을 띄운다.
                  포커스 가능한 래퍼라 이름(잠금 사유)이 필요하고, role 없는 span 엔 aria-label 이 금지라 group 으로 단다. */}
              {user.isActive && suspendLock ? (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={0}
                        role="group"
                        aria-label={suspendLock}
                        data-testid="suspend-lock-trigger"
                        className="inline-flex rounded-full focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
                        <Switch id={activeSwitchId} checked disabled aria-label="이 워크스페이스에서 활성" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{suspendLock}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : (
                <Switch
                  id={activeSwitchId}
                  checked={shownActive}
                  onCheckedChange={handleSwitchChange}
                  // 요청 중에는 disabled 를 쓰지 않는다 — 고대비에서 GrayText 로 깜빡여 상태가 바뀐 것처럼 읽힌다(WD-1150·WD-1168).
                  // 진짜 비활성(정지 잠금)은 위 suspendLock 갈래의 disabled 가 담당한다.
                  aria-busy={isTogglingActive || undefined}
                  aria-disabled={isTogglingActive || undefined}
                  // 요청 중임을 색이 아니라 커서로만 알린다(불투명도·GrayText 없음)
                  className="aria-busy:cursor-progress"
                  aria-label="이 워크스페이스에서 활성"
                />
              )}
              <Label htmlFor={activeSwitchId}>{shownActive ? '활성' : '정지'}</Label>
            </div>
            <p className="text-[13px] text-muted-foreground">
              끄면 이 워크스페이스에만 접근할 수 없습니다. 다른 워크스페이스와 계정 자체는 영향 없음.
            </p>
          </CardContent>
        </Card>
      )}

      <Separator />

      {/* 역할 저장 편집 충돌 안내(WD-440) — 다시 불러오기는 최신 역할로 체크를 되돌리고, 덮어쓰기는 기준 없이 다시 저장한다 */}
      <EditConflictDialog
        open={isRolesConflictOpen}
        onOpenChange={setIsRolesConflictOpen}
        resourceLabel="사용자의 역할"
        pending={isSavingRoles}
        // pending(isSavingRoles)은 다시 불러오기를 덮지 않는다 — 불러오기 중 잠금은 돌려준 Promise 가 맡는다(WD-678)
        onReload={() => {
          if (!user) return;
          const { isDismissed } = rolesReload.capture();
          // 돌려준 Promise 로 창이 불러오기 동안 잠기고(WD-678), 적용되지 않은(떠난 뒤) 결과는 창을 닫지 않는다(WD-646)
          return reloadUserRoles(user.id, { isDismissed })
            .then(applied => {
              if (applied) setIsRolesConflictOpen(false);
            })
            .catch(error => {
              // 닫은 뒤의 실패는 알리거나 목록으로 옮기지 않는다(WD-1740)
              if (!isMounted() || isDismissed()) return;
              // 그사이 제거된 멤버면 충돌 창째 목록으로 돌아간다(WD-288)
              if (!leaveIfMemberGone(error)) toast.error('사용자 정보를 불러오는 데 실패했습니다.');
            });
        }}
        onOverwrite={() => handleSaveRoles(true)}
      />

      {/* 소유권 넘기기(WD-1132) — 성공하면 옛·새 소유자 표시가 바뀌므로 상세를 다시 읽어 카드·배지를 갱신한다 */}
      <WorkspaceOwnerCard
        user={user}
        onTransferred={() => {
          // 재조회가 실패해도 처리되지 않은 거부로 새지 않게 안내한다(이전 자체는 이미 성공했다)
          // 소유권을 넘기면 서버가 대상에게 ADMIN 을 부여하므로, 역할 체크 상태도 새 역할로 다시 맞춘다
          // (user 만 갈아끼우면 체크박스 상태가 첫 로드 값에 머물러 ADMIN 이 해제·비활성으로 남는다. 넘기기는 명시적 동작이라 미저장 체크는 버려도 된다)
          reloadUserRoles(user.id)
            .catch(error => handleApiError(error, '최신 정보를 불러오지 못했습니다. 새로고침해 주세요.'));
        }}
      />

      {canAssignRoles ? (
        <Card>
          <CardHeader>
            <CardSectionHeading>역할 할당</CardSectionHeading>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              {allRoles.map((role) => {
                // 자기 자신의 ADMIN 은 뺄 수 없음(#57, WD-867), 시스템 ADMIN 은 ADMIN 만(WD-116), 소유자의 ADMIN 은 뺄 수 없음(WD-282)
                // — 열어 두면 저장 시점에야 403/409 를 받는다. 잠그는 이유도 함께 보인다.
                const lockReason = roleLockReason(role, user, isCallerAdmin, currentUser?.id);
                return (
                <div key={role.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Checkbox
                    id={`role-${role.id}`}
                    checked={isSystemUserRole(role) || selectedRoleIds.includes(role.id)}
                    disabled={lockReason !== null}
                    aria-describedby={lockReason ? `role-${role.id}-lock` : undefined}
                    onCheckedChange={(checked) => handleRoleToggle(role.id, checked === true)}
                  />
                  <Label htmlFor={`role-${role.id}`} className="flex items-center gap-2">
                    {role.name}
                    {role.isSystem && (
                      <Badge variant="outline" className="text-xs">시스템</Badge>
                    )}
                  </Label>
                  {role.description && (
                    <span className="text-sm text-muted-foreground">{role.description}</span>
                  )}
                  {lockReason && (
                    // 한 줄을 다 쓰고(basis-full) 체크박스 폭+간격(pl-7)만큼 들여 역할 이름과 왼쪽을 맞춘다(역할 상세 범위 안내와 같은 배치).
                    <span id={`role-${role.id}-lock`} className="basis-full pl-7 text-xs text-muted-foreground">
                      {lockReason}
                    </span>
                  )}
                </div>
              );
              })}
            </div>
            {/* 저장 중에는 disabled 대신 pending — 누른 버튼의 초점이 body 로 떨어지지 않게 한다(WD-1974). */}
            <PendingButton pending={isSavingRoles} onClick={() => void handleSaveRoles()}>
              {isSavingRoles ? '저장 중...' : '역할 저장'}
            </PendingButton>
          </CardContent>
        </Card>
      ) : (
        // 역할 할당 권한이 없으면 체크박스·저장 대신 지금 가진 역할만 읽기 전용으로 보인다(WD-121) — 저장하면 서버가 403 이다.
        <Card>
          <CardHeader>
            <CardSectionHeading>역할</CardSectionHeading>
          </CardHeader>
          <CardContent>
            {user.roles.length > 0 ? (
              <ul className="flex flex-wrap gap-2" aria-label="보유 역할">
                {user.roles.map((role) => (
                  <li key={role.id}>
                    <Badge variant="secondary">{role.name}</Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">역할이 없습니다.</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* 위험 구역 — 제거 후엔 저장할 역할 변경이 무의미하므로 이탈 가드(requestNavigate) 대신 navigate 직접 사용.
          멤버 제거(DELETE /users/{id}/membership)는 user:write — 없으면 구역째 숨긴다(WD-121). */}
      {canWriteUser && (
        <MemberDangerZone
          user={user}
          lockReason={removeLock}
          onConfirm={async () => {
            try {
              await usersApi.removeMember(user.id);
              // 이동 전에 목록 캐시를 무효화해 제거된 멤버가 30초간 남아 보이지 않게 한다
              await queryClient.invalidateQueries({ queryKey: ['users'] });
              toast.success('워크스페이스에서 제거되었습니다');
              navigate(listPath);
            } catch (error) {
              if (!leaveIfMemberGone(error)) handleApiError(error, '제거하지 못했습니다');
            }
          }}
        />
      )}

      {/* 미저장 변경 이탈 확인 다이얼로그 (#636) */}
      {unsavedChangesDialog}
    </div>
  );
}
