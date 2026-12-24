import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart2,
  ChevronLeft,
  ChevronRight,
  Database,
  FileCode,
  Pencil,
  Plus,
  Shield,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { Breadcrumb } from '../../components/layout/Breadcrumb';
import { PageHeading } from '../../components/PageHeading';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
import { ResourceNotFound } from '../../components/ResourceNotFound';
import { TruncatedTitle } from '../../components/TruncatedTitle';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { InlineBanner } from '../../components/ui/inline-banner';
import { Input } from '../../components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../components/ui/popover';
import { SecurityLevelBadge } from '../../components/ui/SecurityLevelBadge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Skeleton } from '../../components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { schemaInfoQueryOptions } from '../../hooks/queries/useAnalytics';
import {
  DATASET_LIST_KEY,
  useAddTag,
  useCategories,
  useDataset,
  useDatasetPermissions,
  useRemoveTag,
  useSetFavorite,
  useTags,
  useUpdateStatus,
} from '../../hooks/queries/useDatasets';
import { useDataStoreFeatures } from '../../hooks/queries/useDataStoreCapabilities';
import { useInvalidateListsOnEntryNotFound } from '../../hooks/queries/useInvalidateListsOnEntryNotFound';
import { useGuardedNavigate } from '../../hooks/useGuardedNavigate';
import { useHorizontalOverflow } from '../../hooks/useHorizontalOverflow';
import { useImeSafeEnter } from '../../hooks/useImeSafeEnter';
import { keepOpenOnImeEscape } from '../../hooks/useOverlayEscape';
import { useRecentDatasets } from '../../hooks/useRecentDatasets';
import { useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { handleApiError, isNotFoundError } from '../../lib/api-error';
import { parseRouteId } from '../../lib/route-id';
import { scrollIntoViewNearest } from '../../lib/scroll-into-view-nearest';
import { resolveTabParam } from '../../lib/tab-param';
import type { DatasetDetailResponse } from '../../types/dataset';
import { previewQuery } from '../analytics/components/schema-explorer-utils';
import { ChangeSecurityLevelDialog } from './components/ChangeSecurityLevelDialog';
import { CloneDatasetDialog } from './components/CloneDatasetDialog';
import { DatasetStatusNote } from './components/DatasetStatusNote';
import { LinkedPipelineStatus } from './components/LinkedPipelineStatus';
import { DatasetColumnsTab } from './tabs/DatasetColumnsTab';
import { DatasetDataTab } from './tabs/DatasetDataTab';
import { DatasetDocumentsTab } from './tabs/DatasetDocumentsTab';
import { DatasetHistoryTab } from './tabs/DatasetHistoryTab';
import { DatasetInfoTab } from './tabs/DatasetInfoTab';
import { DatasetMappingTab } from './tabs/DatasetMappingTab';
import { DatasetMapTab } from './tabs/DatasetMapTab';
import { DatasetObjectsTab } from './tabs/DatasetObjectsTab';
import { DatasetSearchTab } from './tabs/DatasetSearchTab';
import { DatasetSecurityTab } from './tabs/DatasetSecurityTab';

// 백엔드 dataset_tag.tag_name 컬럼 제약(VARCHAR(50))과 동일한 길이 제한.
// 클라이언트에서 사전에 제한하여 불필요한 400 요청/토스트 혼란을 방지한다 (#530)
const TAG_NAME_MAX_LENGTH = 50;
/** 상태 노트 최대 길이(WD-381) — api UpdateStatusRequest.NOTE_MAX_LENGTH 와 같은 값. 머리에 보이는 짧은 사유라 길게 받지 않는다. */
const STATUS_NOTE_MAX_LENGTH = 500;
/** 「이미 복제되었습니다」 안내 토스트 id (WD-1802) — 같은 id 로 다시 띄워 겹치지 않게 하고, 데이터셋이 바뀌면 이 id 로 치운다 */
const CLONE_NOTICE_TOAST_ID = 'dataset-detail-cloned-notice';
/** 떠난 뒤 띄우는 복제본 바로가기 토스트 id (WD-1862) — 그 복제본 화면에 오면 이 id 로 치운다 */
const clonedShortcutToastId = (datasetId: number) => `dataset-cloned-${datasetId}`;
// 서버(DatasetController.validateTagName)와 같은 허용 문자 — 한글·영문·숫자·밑줄·하이픈 (WD-145)
const TAG_NAME_PATTERN = /^[a-zA-Z0-9가-힣_-]+$/;
const TAG_NAME_HINT = '한글·영문·숫자·밑줄(_)·하이픈(-), 50자 이하';

/**
 * 태그 이름이 서버 규칙을 어기면 사유를 돌려준다(통과면 null). 문구는 서버 응답과 같다 —
 * 예전에는 띄어쓰기 태그가 서버에서 빈 400 으로 거절돼 「태그 추가에 실패했습니다」만 보였다(WD-145).
 */
function tagNameError(tag: string): string | null {
  if (tag.length > TAG_NAME_MAX_LENGTH) return '태그는 50자 이하로 입력하세요.';
  if (!TAG_NAME_PATTERN.test(tag)) {
    return '태그에는 한글·영문·숫자·밑줄(_)·하이픈(-)만 쓸 수 있습니다. 띄어쓰기는 밑줄(_)이나 하이픈(-)으로 바꿔 입력하세요.';
  }
  return null;
}

/**
 * 저장 유형별 유효 탭 — 초기 탭 결정과 ?tab= 동기화가 같은 목록을 쓰도록 한 곳에 둔다. 유형을 모르면(로드 전) 표 데이터셋 목록이다.
 * rowSearch 는 저장소 기능 판정이다 — undefined(아직 조회 중)는 검색 탭을 유효로 둬 ?tab=search 를 미리 info 로 바꾸지 않는다
 * (PG 는 조회가 끝나면 그대로 검색 탭이어야 해서, 미리 바꾸면 info → search 로 깜빡인다). (WD-80)
 */
function tabsFor(storageType: 'TABLE' | 'DOCUMENT' | 'FILE' | undefined, rowSearch?: boolean): string[] {
  if (storageType === 'DOCUMENT') return ['info', 'security', 'documents'];
  if (storageType === 'FILE') return ['info', 'security', 'objects'];
  // 행 검색 미지원 저장소(Tibero)는 검색 탭을 뺀다 — ?tab=search 로 와도 기본 탭으로 대체된다. (WD-80)
  return ['info', 'security', 'columns', 'data', ...(rowSearch !== false ? ['search'] : []), 'map', 'mapping', 'history'];
}

/** 활성 탭을 탭 줄의 보이는 자리로 끌어오고 그 탭을 돌려준다 — 탭이 바뀔 때와, 탭 이동을 취소해 초점을 되돌릴 때 함께 쓴다 */
function revealActiveTab(tabsList: HTMLElement) {
  const active = tabsList.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
  if (active) scrollIntoViewNearest(tabsList, active, 'x');
  return active;
}

export default function DatasetDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  /**
   * 쿼리/차트 바로가기에 넣을 미리보기 SQL.
   * 방언(PG/Tibero)은 스키마 응답에 있으므로 클릭 시점에 조회한다 — useSchemaInfo 와 같은 캐시 키라
   * 쿼리 화면을 한 번이라도 열었다면 재요청 없이 쓰고, 이 페이지에는 상시 fetch 를 추가하지 않는다.
   * 조회 실패 시에는 기존 PG 문자열로 대체해 바로가기 자체는 막지 않는다.
   */
  const buildPreviewSql = async (tableName: string) => {
    try {
      const info = await queryClient.fetchQuery(schemaInfoQueryOptions);
      return previewQuery(tableName, info);
    } catch {
      return previewQuery(tableName);
    }
  };
  const [searchParams, setSearchParams] = useSearchParams();
  // id가 양의 정수가 아닌 경우('abc'·'1.5'·'0'·'3x') — 'abc'는 NaN이라 useDataset의 enabled:!!id가 false가 되어
  // 무한 로딩 스켈레톤에 갇혔고(#543), '0'도 같은 이유로 갇혔으며, '1.5'는 요청이 400으로 실패해 목록으로 튕겼다.
  // 요청 없이 곧바로 없는 id(404)와 같은 화면 안 안내로 다룬다 (WD-581). 판정은 공용 parseRouteId(WD-434)를 쓴다.
  const parsedDatasetId = parseRouteId(id);
  const isInvalidId = parsedDatasetId == null;
  const datasetId = parsedDatasetId ?? 0;

  // isError: 존재하지 않는 데이터셋 ID(404 등) 접근 시 에러 상태를 감지한다 (#96)
  // isLoadingError: 받아 둔 데이터 없이 실패했다(첫 조회 실패) — 재조회 실패와 가르는 데 쓴다 (WD-581)
  // dataset을 먼저 선언하여 하위 탭 타입 판별(isDocument)·useEffect 의존성에 활용한다.
  const { data: dataset, isLoading, isError, isLoadingError, error: fetchError, refetch, isFetching } = useDataset(datasetId);

  // URL ?tab= 파라미터로 초기 탭 설정 — 직접 URL 접근·새로고침 시에도 올바른 탭이 활성화되어야 함
  // dataset 로드 전에는 isDocument=false이므로 validTabs는 전체 목록. 로드 후 useEffect가 재계산.
  const isDocument = dataset?.storageType === 'DOCUMENT';
  const isFile = dataset?.storageType === 'FILE';
  // 행 검색 지원 여부의 세 상태(WD-80, 규칙은 useDataStoreFeatures): 조회 중 undefined, 실패 시 PG 기본값 true, 성공 시 응답 값.
  // 조회 중에 PG 기본값으로 검색 탭을 띄우면 Tibero 는 GET /search-index 가 422 로 실패해 오류 토스트와 탭 깜빡임이 생겨서,
  // 판정이 날 때까지 검색 탭 본문을 띄우지 않는다.
  const { rowSearch } = useDataStoreFeatures();
  const validTabs = tabsFor(dataset?.storageType, rowSearch);
  const tabParam = searchParams.get('tab');
  // 허용 목록 밖(없는 탭·빈 값)이면 기본 탭 — 리포트·AI 작업 상세와 같은 공용 규칙(WD-871)
  const initialTab = resolveTabParam(tabParam, validTabs, 'info');
  const [activeTab, setActiveTab] = useState(initialTab);
  // 매핑 탭의 미저장 편집 여부. DatasetMappingTab은 탭 전환 시 완전히 unmount되어 자체적으론
  // 이탈을 막을 수 없으므로, 부모인 이 페이지가 값을 받아 탭 전환·라우트 이탈을 가로챈다(#502).
  const [mappingDirty, setMappingDirty] = useState(false);
  // "기본 정보" 카드 인라인 편집 폼의 미저장 변경 여부. DatasetInfoTab도 매핑 탭과 동일하게
  // 탭 전환 시 unmount되므로 자체적으론 이탈을 막을 수 없어 부모가 값을 받아 가드에 합류시킨다(#635).
  const [infoDirty, setInfoDirty] = useState(false);
  // 필드 탭 설명 칸의 저장하지 않은 글(저장 실패로 남은 것 포함) — 필드 탭도 전환 시 unmount 되어 부모가 지킨다 (WD-1789)
  const [columnsDirty, setColumnsDirty] = useState(false);
  // 탭 이탈 확인(매핑·기본 정보·필드 설명)을 방금 「취소」했는가 — Radix 탭은 한 번 눌러도 mousedown·focus 로 두 번 바꾸려 해서,
  // 같은 누름의 두 번째 시도는 다시 묻지 않고 막는다 (WD-1789, WD-1815)
  const leaveDeclinedRef = useRef(false);
  // 확인 창이 복제본 이동 때문에 열려 있을 때만 그 경로를 든다 (WD-1802) — 다른 이탈을 「취소」할 때 복제 안내가 뜨지 않게
  const clonedPathRef = useRef<string | null>(null);
  // handleStay 는 가드 훅보다 앞서 정의해 onStay 로 넘기므로 requestNavigate 는 ref 로 부른다 (WD-1802)
  const requestNavigateRef = useRef<((to: string) => boolean) | null>(null);
  // 복제본으로 이동 — 미저장 편집이 있으면 가드가 먼저 확인한다 (WD-1802)
  const goToClone = useCallback((path: string) => {
    if (requestNavigateRef.current?.(path)) clonedPathRef.current = path;
  }, []);
  // 확인 창에서 「취소」로 남으면 복제는 이미 끝났음을 알리고 바로가기를 남긴다 (WD-1802) — 모르면 같은 데이터셋을 또 복제한다.
  // 변경을 정리하는 데 시간이 걸리므로 닫을 때까지 둔다. 바로가기에서 또 「취소」해도 goToClone 이 표식을 다시 둬 안내가 다시 뜬다.
  const handleStay = useCallback(() => {
    const path = clonedPathRef.current;
    if (!path) return;
    clonedPathRef.current = null;
    // 저장하지 않은 변경은 말하지 않는다 — 확인 창이나 이 안내가 떠 있는 동안 저장이 끝나면 없는 변경을 정리하라는 말이 된다 (WD-1802 리뷰 후속)
    toast.info('데이터셋은 이미 복제되었습니다.', {
      id: CLONE_NOTICE_TOAST_ID,
      duration: Infinity,
      closeButton: true,
      action: {
        label: '복제본 보기',
        onClick: (event) => {
          goToClone(path);
          // 확인 창이 열렸으면 토스트를 닫지 않는다 — sonner 는 action 을 누른 토스트를 200ms 뒤 id 로 지워,
          // 그 안에 「취소」해 같은 id 로 다시 띄운 안내까지 사라진다
          if (clonedPathRef.current) event.preventDefault();
        },
      },
    });
  }, [goToClone]);
  const handleLeave = useCallback(() => {
    clonedPathRef.current = null;
  }, []);
  const guardedNavigate = useGuardedNavigate();
  // 제출한 화면을 아직 보고 있을 때만 복제본으로 옮긴다(판정은 데이터셋별로 새로 만드는 복제 창이 한다).
  // 떠났으면 화면은 그대로 두고 바로가기만 띄운다 (WD-1862)
  const handleCloned = (clone: DatasetDetailResponse, stillViewing: boolean) => {
    const clonePath = `/data/datasets/${clone.id}`;
    if (stillViewing) {
      toast.success('데이터셋이 복제되었습니다.');
      goToClone(clonePath);
      return;
    }
    const message = `'${clone.name}' 데이터셋이 복제되었습니다.`;
    // 응답보다 먼저 목록에서 복제본을 열었으면 바로가기가 할 일이 없다
    if (window.location.pathname === clonePath) {
      toast.success(message);
      return;
    }
    // 닫을 때까지 둔다 — 시간 제한은 이탈 확인 창이 열린 동안에도 흘러 「취소」 뒤 바로가기가 사라진다
    toast.success(message, {
      id: clonedShortcutToastId(clone.id),
      duration: Infinity,
      closeButton: true,
      action: {
        label: '복제본 보기',
        onClick: (event) => {
          // 지금 화면의 미저장 편집을 먼저 확인한다 — 확인 창이 떴으면 「취소」해도 바로가기가 남게 토스트를 닫지 않는다
          if (!guardedNavigate(clonePath)) event.preventDefault();
        },
      },
    });
  };
  // 복제본 화면에 왔으면(바로가기·「이탈」·목록 어느 길이든) 그 바로가기는 할 일이 끝났다 (WD-1862)
  useEffect(() => {
    toast.dismiss(clonedShortcutToastId(datasetId));
  }, [datasetId]);
  // 이 화면은 데이터셋이 바뀌어도 언마운트되지 않으므로 id 가 바뀔 때도 옛 복제 안내를 치운다 (WD-1802)
  useEffect(
    () => () => {
      toast.dismiss(CLONE_NOTICE_TOAST_ID);
    },
    [datasetId],
  );
  // 사이드바 링크 클릭 등 SPA 라우트 이탈·브라우저 뒤로가기·새로고침/탭 닫기를 가드한다.
  // 매핑 탭·기본 정보 탭·필드 설명 중 하나라도 dirty면 가드를 발동한다(#635, WD-1789).
  // 같은 데이터셋의 다른 탭 주소(검색만 다름)로 가는 링크·프로그램 이동도 이탈로 본다 — 탭이 바뀌며 편집 중인 탭이 unmount 되어
  // 확인 없이 버려지기 때문이다. 화면 자신의 탭 전환은 setSearchParams 라 이 가드를 거치지 않는다 (WD-1802).
  // 탭이 그대로인 주소(?tab=info → 기본 주소 등)는 편집이 남으므로 묻지 않는다 — 물으면 「이탈」 뒤 다음 이동 때 또 묻는다 (WD-1802 리뷰 후속).
  const changesTab = (url: URL) => resolveTabParam(url.searchParams.get('tab'), validTabs, 'info') !== activeTab;
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(
    mappingDirty || infoDirty || columnsDirty,
    { interceptSamePathSearch: changesTab, onStay: handleStay, onLeave: handleLeave },
  );
  requestNavigateRef.current = requestNavigate;
  // 자체 스크롤러를 가진 탭 — 페이지가 뷰포트 높이에 정확히 맞아야 이중 스크롤이 생기지 않는다.
  // 현재는 데이터 탭(가상 스크롤 테이블)뿐이다.
  const fillsHeight = activeTab === 'data';

  // 탭 바 가로 스크롤 상태 — 잘린 쪽 페이드·화살표를 "스크롤 가능할 때만" 보이기 위해 추적한다(표 Table 과 같은 훅).
  // 탭 바는 데이터셋 로드 뒤에 마운트되므로 콜백 ref(상태)로 받아 훅·효과가 마운트 시점에 다시 돌게 한다.
  const [tabsListEl, setTabsListEl] = useState<HTMLDivElement | null>(null);
  const tabsOverflow = useHorizontalOverflow(tabsListEl);
  /** 화살표 배지 클릭 — 보이는 폭의 70% 만큼 넘긴다(마지막으로 보던 탭 일부가 남아 위치를 잃지 않게). */
  const scrollTabs = (direction: -1 | 1) => {
    tabsListEl?.scrollBy({ left: direction * tabsListEl.clientWidth * 0.7, behavior: 'smooth' });
  };
  // 활성 탭 끌어오기 — ?tab=history 로 바로 들어오거나 키보드로 뒤쪽 탭을 고르면 가로 스크롤 밖일 수 있다.
  // 탭 바만 가로로 스크롤하고(이미 보이면 그대로) 본문 세로 스크롤은 건드리지 않는다. scroll-px-10 이 페이드 폭만큼 여유를 둬 활성 탭이 페이드 밑에 숨지 않는다.
  // scrollIntoView 대신 — 이유는 scrollIntoViewNearest 참고(WD-530)
  useEffect(() => {
    if (tabsListEl) revealActiveTab(tabsListEl);
  }, [tabsListEl, activeTab]);

  // URL ?tab= 이 바뀌면(외부 링크 #170·뒤로 가기) 또는 유효 탭 집합이 바뀌면(데이터셋 로드 후 ?tab=documents 복원) activeTab 을 맞춘다.
  // 의존성은 객체(searchParams·dataset)가 아니라 값으로 둔다(WD-851) — 탭 클릭 뒤 라우터 transition 이 끝나기 전에 다른 조회
  // 갱신으로 효과가 다시 돌면 낡은 URL 로 방금 고른 탭을 되돌렸다. 남은 좁은 창: 그 사이 유효 탭 집합 자체가 바뀌면(Tibero
  // 첫 조회가 rowSearch=false 로 끝나는 순간) 여전히 URL 값으로 맞춘다 — 드물고 결과도 유효한 탭이다. 페인트 전 보정으로 깜빡임 방지.
  const validTabsKey = validTabs.join(',');
  useLayoutEffect(() => {
    setActiveTab(resolveTabParam(tabParam, validTabsKey.split(','), 'info'));
  }, [tabParam, validTabsKey]);
  const { data: categoriesData } = useCategories();
  const { addRecent, removeRecent } = useRecentDatasets();

  const setFavorite = useSetFavorite();
  const updateStatus = useUpdateStatus(datasetId);
  const addTag = useAddTag(datasetId);
  const removeTag = useRemoveTag(datasetId);
  const { data: allTags = [] } = useTags();

  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState('');
  // 태그 추가의 중복 요청 잠금 — isPending 은 렌더 뒤에야 바뀌어 같은 순간의 두 번째 누름을 못 막는다 (WD-1755)
  const guardAddTag = useSubmitGuard();
  // 추가가 끝난 시점에 입력칸의 지금 글자를 읽는다 — 기다리는 동안 친 다음 태그를 지우지 않게 (WD-1755)
  const tagInputRef = useRef<HTMLInputElement>(null);
  // 입력 중인 태그가 규칙을 어기면 그 사유 — 입력창 아래에 보이고 「추가」를 막는다 (WD-145)
  const tagInputError = tagInput.trim() ? tagNameError(tagInput.trim()) : null;
  const [statusEditOpen, setStatusEditOpen] = useState(false);
  const [statusValue, setStatusValue] = useState<string>('NONE');
  const [statusNote, setStatusNote] = useState('');
  // 입력 칸 maxLength 는 붙여 넣기·타이핑만 막는다 — 상한 이전에 저장된 긴 노트를 불러온 경우를 따로 본다(WD-381)
  const statusNoteTooLong = statusNote.length > STATUS_NOTE_MAX_LENGTH;
  // 보안 등급 변경(✎)은 dataset:classify 보유자에게만(스펙 §5-2). 최종 판정은 서버.
  // 복제·태그 추가/제거·상태 변경은 서버가 dataset:write 로 막는다 — 없으면 진입점을 숨긴다(WD-139). 즐겨찾기는 dataset:read 라 그대로 둔다.
  const { canClassify, canWriteDataset } = useDatasetPermissions();
  const [levelDialogOpen, setLevelDialogOpen] = useState(false);

  const categories = categoriesData || [];

  // 들어오자마자 대상이 없는 경우(첫 조회 404 또는 숫자가 아닌 id) — 화면 안 안내로 그린다 (WD-581).
  // 예전엔 토스트 + 목록 이동이라 주소가 바뀌어 토스트가 사라지면 이유를 알 수 없었다. 쿼리·차트 상세처럼 주소를 그대로 둔다.
  // 이미 데이터셋을 보고 있다가 재조회가 404 가 된 경우(isLoadingError=false)는 아래 effect 의 기존 토스트 + 이동을 그대로 쓴다.
  const isEntryNotFound = isInvalidId || (isLoadingError && isNotFoundError(fetchError));
  // 첫 조회 404 면 「목록으로」에서 지워진 행이 다시 보이지 않게 목록 캐시를 무효화한다 (WD-581)
  useInvalidateListsOnEntryNotFound({ isLoadingError, error: fetchError }, DATASET_LIST_KEY);

  // 조회 실패 처리 (#96) — isError 분기가 없던 시절엔 스켈레톤에 갇혀 무한 표시되었다.
  // 첫 조회 404(isEntryNotFound)는 화면 안 안내가 맡고(WD-581), 그 밖의 실패(500·네트워크·재조회 중 404)는 토스트 후 떠나기 가드(requestNavigate)를 거쳐 목록으로 간다 — 편집 중(dirty)이면 확인 창을 먼저 띄운다 (WD-1174).
  // 이번 실패 구간을 이미 알렸는가 (WD-1174 리뷰 후속) — 「취소」로 남은 뒤 재시도(포커스·태그 추가 등)가 또 실패해 새 오류 객체가 와도
  // 토스트·확인 창을 다시 띄우지 않는다. 알린 데이터셋 id 를 들어, 같은 화면에서 다른 데이터셋(이미 실패가 캐시된 것 포함)으로 옮기면 새로 알린다. 조회가 성공해 isError 가 풀려도 새로 알린다.
  const fetchErrorNotifiedRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isError) {
      fetchErrorNotifiedRef.current = null;
      return;
    }
    // 지워졌거나 볼 수 없게 된(404) 데이터셋은 「최근 접근」에서도 뺀다 — 카드가 남아 눌러도 같은 오류만 반복되지 않게 (WD-390).
    // 네트워크 오류 등 일시적 실패는 이력을 지우지 않는다. 화면 안 안내(WD-581)로 바뀐 뒤에도 그대로 지운다.
    if (isNotFoundError(fetchError)) {
      removeRecent(datasetId);
    }
    if (isEntryNotFound || fetchErrorNotifiedRef.current === datasetId) return;
    fetchErrorNotifiedRef.current = datasetId;
    // 재조회 중 404 만 「찾을 수 없음」이다 — 일시적 실패(500·네트워크)에는 다시 시도를 권한다(WD-646)
    toast.error(
      isNotFoundError(fetchError)
        ? '데이터셋을 찾을 수 없습니다.'
        : '데이터셋을 불러오지 못했습니다. 잠시 후 다시 시도하세요.',
    );
    // (WD-1174) 편집 중 재조회 실패로 직접 navigate 하면 가드를 우회해 편집 내용이 사라진다 — 가드를 거친다.
    // 「취소」로 남으면 아래 낡은 데이터 안내(isStale)가 이 상태를 계속 알리고 목록·다시 불러오기를 맡는다.
    requestNavigate('/data/datasets');
    // datasetId 를 넣어 404 데이터셋에서 다른 404 데이터셋으로 옮겨 가도 두 번째 것도 「최근 접근」에서 빠지게 한다 (WD-581).
    // removeRecent 는 useCallback 으로 고정돼 있고 fetchError 는 새 실패 때만 바뀌어 반복 실행되지 않는다.
  }, [isError, isEntryNotFound, fetchError, requestNavigate, datasetId, removeRecent]);
  // 재조회가 실패해 마지막으로 받은 내용을 보여 주는 중 (WD-1174 리뷰 후속) — 확인 창에서 「취소」해 남았거나 다른 가드가 막아 남은 경우다.
  // 리다이렉트를 편집 상태 변화에 묶으면 값을 되돌리는 순간·저장 직후 재조회 전에 엉뚱하게 떠나므로, 상태를 화면에 알리고 사용자가 고르게 한다.
  // 조회가 다시 성공하면(저장 뒤 무효화·다시 불러오기) isError 가 풀려 사라진다.
  const isStale = isError && !!dataset && !isEntryNotFound;
  // 그중 재조회 404 — 지워졌거나 볼 수 없게 됐다. 다시 불러와도 같으므로 안내 문구·버튼을 가른다.
  const isStaleGone = isStale && isNotFoundError(fetchError);

  useEffect(() => {
    if (dataset) {
      addRecent({
        id: dataset.id,
        name: dataset.name,
        tableName: dataset.tableName,
        accessedAt: new Date().toISOString(),
      });
      setStatusValue(dataset.status || 'NONE');
      setStatusNote(dataset.statusNote || '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataset?.id]);

  const handleToggleFavorite = async () => {
    if (!dataset) return;
    try {
      // 화면에 보이는 반대 상태를 원하는 상태로 보내고, 안내는 서버가 돌려준 실제 결과로 고른다(WD-388)
      const { favorited } = await setFavorite.mutateAsync({ id: dataset.id, favorite: !dataset.isFavorite });
      toast.success(favorited ? '즐겨찾기에 추가되었습니다.' : '즐겨찾기 해제되었습니다.');
    } catch {
      toast.error('즐겨찾기 변경에 실패했습니다.');
    }
  };

  // 태그 하나를 추가한다 — 입력칸의 Enter 와 추천 클릭이 함께 쓴다. 앞선 추가가 끝나기 전의 Enter·클릭은 잠금이 버린다 (WD-1755)
  const submitTag = (tag: string) =>
    guardAddTag(async () => {
      // 이 잠금을 거치지 않는 「되돌리기」 추가가 도는 동안에도 버린다
      if (addTag.isPending) return;
      // 태그 중복 검사는 대소문자를 구분하지 않는다 — "Test"와 "test"는 동일 태그로 취급 (#671)
      if (dataset?.tags?.some((t) => t.toLowerCase() === tag.toLowerCase())) {
        toast.error('이미 추가된 태그입니다.');
        return;
      }
      const typed = tagInputRef.current?.value;
      try {
        await addTag.mutateAsync(tag);
        // 기다리는 동안 다음 태그를 쳤으면 그 글자와 팝오버를 남긴다 — 위에서 Enter 를 버렸으므로 지우면 말없이 사라진다 (WD-1755)
        if (!tagInputRef.current || tagInputRef.current.value === typed) {
          setTagInput('');
          setTagInputOpen(false);
        }
        toast.success(`태그 "${tag}" 추가`);
      } catch (error) {
        // 백엔드 검증 오류(예: 길이 초과) 메시지를 우선 노출한다
        handleApiError(error, '태그 추가에 실패했습니다.');
      }
    })();

  // raw 는 상태가 아니라 호출부가 넘긴 값이다 — 조합이 끝나는 순간에는 상태가 아직 옛 값일 수 있다 (WD-1755)
  const handleAddTag = async (raw: string) => {
    // 상태를 보낼 값에 맞춘다 — 실패해 팝오버가 남을 때 옛 상태가 마지막 글자를 되돌리지 않게 (WD-1755)
    setTagInput(raw);
    const tag = raw.trim();
    // 허용 문자·길이를 먼저 알려 준다 — 서버에 보내 일반 실패 문구를 받는 일이 없게 (WD-145)
    if (!tag || tagNameError(tag)) return;
    await submitTag(tag);
  };

  // 태그 입력의 한글 조합 중 Enter 한 번이 확정된 값으로 한 번만 추가되게 한다 (WD-1755)
  const tagIme = useImeSafeEnter(handleAddTag);

  const handleRemoveTag = async (tag: string) => {
    try {
      await removeTag.mutateAsync(tag);
      // 확인 창 대신 「되돌리기」를 둔다(WD-395) — 자주 하는 동작이라 매번 한 번 더 누르게 하지 않고, 잘못 누른 경우만 바로 되살린다.
      toast.success(`태그 "${tag}" 제거`, {
        action: {
          label: '되돌리기',
          onClick: () => {
            addTag
              .mutateAsync(tag)
              .then(() => toast.success(`태그 "${tag}" 되돌림`))
              .catch((error) => handleApiError(error, '태그를 되돌리지 못했습니다.'));
          },
        },
      });
    } catch (error) {
      // 이미 지워진 태그면 서버의 「태그를 찾을 수 없습니다…」(404)를 그대로 보인다 (WD-242)
      handleApiError(error, '태그 제거에 실패했습니다.');
    }
  };

  const handleUpdateStatus = async () => {
    try {
      await updateStatus.mutateAsync({ status: statusValue, note: statusNote || undefined });
      setStatusEditOpen(false);
      toast.success('상태가 변경되었습니다.');
    } catch (error) {
      // 서버 검증 사유(예: 「상태 노트는 500자 이하여야 합니다.」)를 그대로 보인다(WD-381)
      handleApiError(error, '상태 변경에 실패했습니다.');
    }
  };

  // 자동완성 제안 목록에서도 이미 추가된 태그를 대소문자 무시로 걸러낸다 (#671)
  const filteredTagSuggestions = allTags.filter(
    (t) =>
      t.toLowerCase().includes(tagInput.toLowerCase()) &&
      !dataset?.tags?.some((existing) => existing.toLowerCase() === t.toLowerCase())
  );

  const hasGeometry = dataset?.columns.some(c => c.dataType === 'GEOMETRY') ?? false;

  // 첫 조회에서 데이터셋이 없으면 주소는 그대로 두고 화면 안에 안내 + 「목록으로」를 보인다 (WD-581).
  // 지킬 편집 내용이 없으므로 이탈 가드(requestNavigate) 없이 바로 이동한다.
  if (isEntryNotFound) {
    return (
      <ResourceNotFound
        icon={Database}
        message="데이터셋을 찾을 수 없습니다."
        onBackToList={() => navigate('/data/datasets')}
      />
    );
  }
  // 빈 컨테이너는 첫 조회 실패(dataset 없음)일 때만 그린다. 이동은 위 useEffect 가 떠나기 가드(requestNavigate)를 거쳐 처리한다 (WD-1174).
  // 로딩 또는 dataset 미도착 시에만 스켈레톤 표시 (#96).
  // (WD-1174) 재조회 실패는 이전 데이터가 남아 있다 — 빈 화면으로 바꾸면 편집 중인 정보 탭과 확인 창이 함께 사라지므로,
  // 데이터가 없을 때(첫 조회 실패)만 빈 컨테이너로 두고 재조회 실패는 그대로 그려 가드 확인 창이 뜰 수 있게 한다.
  if (isError && !dataset) {
    return <div />;
  }
  if (isLoading || !dataset) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  return (
    /*
     * `fillsHeight`인 탭만 뷰포트를 꽉 채우는 flex 컬럼이 된다.
     * 데이터 탭은 가상 스크롤 테이블이 자체 스크롤러를 가지므로 남는 높이를 정확히 받아야
     * 이중 스크롤이 생기지 않는다. 반면 정보·필드처럼 문서 흐름으로 길어지는 탭까지 함께 바꾸면
     * 높이가 main에 고정돼 내용이 잘린다 — 그래서 탭별로 갈라 적용한다.
     */
    <div className={fillsHeight ? 'flex h-full min-h-0 flex-col gap-6' : 'space-y-6'}>
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={dataset.name} />
      {/* 낡은 데이터 안내 (WD-1174 리뷰 후속) — 재조회 실패 뒤 남은 화면은 서버와 다르거나(500) 이미 지워진(404) 데이터셋이다.
          목록 이동은 편집 중이면 떠나기 확인을 거친다. 404 는 다시 불러와도 같으므로 다시 불러오기를 두지 않는다. */}
      {isStale && (
        <InlineBanner
          variant="warning"
          icon={<AlertTriangle />}
          className={fillsHeight ? 'shrink-0' : undefined}
          actions={
            <>
              {!isStaleGone && (
                // 진행 중 잠금은 pending — disabled 면 누른 버튼의 포커스가 body 로 떨어진다(WD-637)
                <PendingButton
                  size="sm"
                  variant="outline"
                  pending={isFetching}
                  // 사용자가 누른 재시도의 실패는 직접 알린다 — 실패 알림은 실패 구간당 한 번이라 effect 가 다시 알리지 않는다
                  onClick={() =>
                    void refetch().then((result) => {
                      if (result.isError) toast.error('데이터셋을 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.');
                    })
                  }
                >
                  다시 불러오기
                </PendingButton>
              )}
              <Button size="sm" variant="outline" onClick={() => requestNavigate('/data/datasets')}>
                목록으로
              </Button>
            </>
          }
        >
          {isStaleGone
            ? '이 데이터셋은 삭제되었거나 볼 수 없게 되었습니다. 화면은 마지막으로 불러온 내용입니다.'
            : '최신 데이터셋 정보를 불러오지 못했습니다. 화면이 실제 내용과 다를 수 있습니다.'}
        </InlineBanner>
      )}
      <div className={fillsHeight ? 'shrink-0' : undefined}>
        {/* 상위 경로 표시용 breadcrumb (#101) — 사용자가 현재 위치를 인지하고 상위 목록으로 빠르게 이동할 수 있도록 함 */}
        <Breadcrumb
          className="mb-3"
          items={[
            { label: '데이터', to: '/data/datasets' },
            { label: '데이터셋', to: '/data/datasets' },
            { label: dataset.name },
          ]}
        />
        {/* Header with name and favorite */}
        <div className="flex items-start gap-3">
          {/* 데이터셋 목록으로 돌아가는 뒤로가기 버튼 — 스크린리더/마우스 사용자 모두를 위해 aria-label·title 명시 (#102)
              (#634) navigate() 직접 호출은 이탈 가드(<a> 클릭 캡처)를 우회하므로 requestNavigate로 대체 —
              매핑 탭(mappingDirty)·기본 정보 인라인 편집(infoDirty)·필드 설명(columnsDirty)이 dirty면 이탈 확인 다이얼로그를 띄운다 (#635, WD-1789) */}
          <Button
            variant="ghost"
            size="icon"
            className="mt-0.5 flex-shrink-0"
            onClick={() => requestNavigate('/data/datasets')}
            aria-label="목록으로 돌아가기"
            title="목록으로 돌아가기"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <button
            type="button"
            // WD-1342: 최소 클릭 대상 32×32 — 20px 별 아이콘은 그대로 두고 p-1.5(20 + 12 = 32)로 상자만 넓힌다.
            // mt-0.5 -mx-0.5 로 가로 점유(기존 28)와 아이콘 중심 y=18 을 같게 유지해 제목 위치가 변하지 않는다(헤더 높이는 이전 버튼이 정한다).
            // 포커스 링은 공통 Button 과 같은 ring(3px)을 키보드 포커스(focus-visible)에서만 보인다.
            className="mt-0.5 -mx-0.5 p-1.5 rounded hover:bg-muted transition-colors flex-shrink-0 outline-none focus-visible:ring-ring focus-visible:ring-[3px]"
            onClick={handleToggleFavorite}
            aria-label={dataset.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
            title={dataset.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
          >
            <Star
              className={`h-5 w-5 transition-colors ${
                dataset.isFavorite
                  ? 'fill-yellow-400 text-yellow-400'
                  : 'text-muted-foreground hover:text-yellow-400'
              }`}
            />
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              {/* 띄어쓰기 없는 긴 이름도 머리글 안에서 줄바꿈한다(WD-656) */}
              <PageHeading className="min-w-0 wrap-anywhere">{dataset.name}</PageHeading>
              {/* 보안 등급 배지 — Certified 배지 앞, 같은 위계(목업 s2). 생성 응답 등에서 비어 올 수 있어 있을 때만 그린다. */}
              {dataset.securityLevel && (
                <span className="inline-flex items-center gap-1">
                  <SecurityLevelBadge level={dataset.securityLevel} />
                  {canClassify && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="보안 등급 변경"
                      title="보안 등급 변경"
                      onClick={() => setLevelDialogOpen(true)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </span>
              )}
              {/* Status badge */}
              {dataset.status === 'CERTIFIED' && (
                <Badge variant="success">
                  ✓ Certified
                </Badge>
              )}
              {dataset.status === 'DEPRECATED' && (
                <Badge variant="destructive">
                  Deprecated
                </Badge>
              )}
              {/* TEMP badge */}
              {dataset.originType === 'TEMP' && (
                <Badge variant="secondary" className="text-xs">임시</Badge>
              )}
              {/* 데이터셋 → 분석 워크플로우 단축 진입점 (#98)
                  쿼리/차트 에디터로 이동하면서 ?datasetId=, ?sql= 파라미터로
                  현재 데이터셋을 prefill — 사용자가 메뉴 → 새 차트 → 데이터 소스 검색 우회를 피한다.
                  DOCUMENT 유형은 SQL 쿼리/차트 기능이 없으므로 버튼 숨김 (#287) */}
              {!isDocument && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1 text-xs"
                    onClick={async () => {
                      const sql = await buildPreviewSql(dataset.tableName);
                      // (WD-1174) 직접 navigate 는 편집 중 떠나기 가드를 우회한다 — requestNavigate 로 확인을 거친다
                      requestNavigate(
                        `/analytics/queries/new?datasetId=${dataset.id}&sql=${encodeURIComponent(sql)}`
                      );
                    }}
                  >
                    <FileCode className="h-3 w-3" />
                    쿼리 작성
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1 text-xs"
                    onClick={async () => {
                      const sql = await buildPreviewSql(dataset.tableName);
                      // (WD-1174) 직접 navigate 는 편집 중 떠나기 가드를 우회한다 — requestNavigate 로 확인을 거친다
                      requestNavigate(
                        `/analytics/charts/new?queryId=adhoc&sql=${encodeURIComponent(sql)}&datasetId=${dataset.id}`
                      );
                    }}
                  >
                    <BarChart2 className="h-3 w-3" />
                    차트 만들기
                  </Button>
                </>
              )}
              {/* Clone button — 복제는 새 데이터셋을 만드는 쓰기(dataset:write)라 권한이 있을 때만 (WD-139) */}
              {canWriteDataset && (
                <CloneDatasetDialog key={dataset.id} dataset={dataset} onCloned={handleCloned} />
              )}
              {/* 상태 변경 — 서버(PUT /status)는 역할이 아니라 dataset:write 만 요구하므로 그 권한으로만 보인다 (WD-139, WD-121 권한 기반과 같은 규칙) */}
              {canWriteDataset && (
                <Popover open={statusEditOpen} onOpenChange={setStatusEditOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground">
                      <Shield className="h-3 w-3" />
                      상태 변경
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-72 space-y-3" onEscapeKeyDown={keepOpenOnImeEscape}>
                    <p className="text-sm font-medium">데이터셋 상태 변경</p>
                    <Select value={statusValue} onValueChange={setStatusValue}>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE">상태 없음</SelectItem>
                        <SelectItem value="CERTIFIED">인증됨 (Certified)</SelectItem>
                        <SelectItem value="DEPRECATED">사용 중단 (Deprecated)</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="space-y-1">
                      <Input
                        placeholder="상태 노트 (선택)"
                        aria-label="상태 노트"
                        value={statusNote}
                        onChange={(e) => setStatusNote(e.target.value)}
                        maxLength={STATUS_NOTE_MAX_LENGTH}
                        aria-invalid={statusNoteTooLong ? true : undefined}
                        aria-describedby="status-note-count"
                      />
                      {/* 글자 수 안내(WD-381) — 상한 이전에 저장된 긴 노트를 고칠 때는 넘친 만큼 빨갛게 보이고 저장을 막는다 */}
                      <p
                        id="status-note-count"
                        className={`text-right text-xs ${statusNoteTooLong ? 'text-destructive' : 'text-muted-foreground'}`}
                      >
                        {statusNote.length.toLocaleString('ko-KR')}/{STATUS_NOTE_MAX_LENGTH}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={handleUpdateStatus} disabled={updateStatus.isPending || statusNoteTooLong}>
                        저장
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setStatusEditOpen(false)}>
                        취소
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {/* 긴 테이블명도 머리글 안에서 줄바꿈한다(WD-656) */}
            <p className="text-sm text-muted-foreground mt-1 wrap-anywhere">
              테이블: <span className="font-mono">{dataset.tableName}</span>
            </p>
            {dataset.statusNote && <DatasetStatusNote key={dataset.statusNote} note={dataset.statusNote} />}

            {/* Tags */}
            <div className="flex items-center gap-1.5 flex-wrap mt-2">
              {(dataset.tags || []).map((tag) => (
                // 긴 태그는 칩 안에서 말줄임하고 잘렸을 때만 title 을 단다 — 제거 버튼은 줄지 않고 보인다(WD-656)
                <Badge key={tag} variant="secondary" className="text-xs gap-1 pr-1 max-w-full">
                  <TruncatedTitle text={tag} />
                  {/* 태그 제거도 dataset:write — 조회 전용이면 태그는 이름만 보인다 (WD-139) */}
                  {canWriteDataset && (
                    // 이름에 태그를 넣어 스크린리더가 어느 태그인지 읽게 하고, 누르는 영역은 24×24px(WCAG 2.5.8)로 넓힌다 —
                    // 아이콘은 12px 그대로 두고 음수 여백으로 칩 높이가 커지지 않게 한다 (WD-395)
                    // shrink-0: 긴 태그 글자에 밀려 24px 아래로 줄지 않게 한다 (WD-663)
                    <button
                      type="button"
                      className="-my-1 -mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-muted-foreground/20 transition-colors"
                      onClick={() => handleRemoveTag(tag)}
                      aria-label={`${tag} 태그 제거`}
                      title={`${tag} 태그 제거`}
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  )}
                </Badge>
              ))}

              {/* Linked pipelines */}
              <LinkedPipelineStatus pipelines={dataset.linkedPipelines ?? []} />

              {/* Add tag popover — 태그 추가는 dataset:write 보유자만 (WD-139) */}
              {canWriteDataset && (
              // 조합·거르기 표시는 닫을 때가 아니라 열 때 비운다 — 추가 성공의 setTagInputOpen(false) 직접 호출은 onOpenChange 를 거치지 않는다 (WD-1755)
              <Popover
                open={tagInputOpen}
                onOpenChange={(open) => {
                  if (open) tagIme.reset();
                  setTagInputOpen(open);
                }}
              >
                <PopoverTrigger asChild>
                  <Button variant="ghost" size="sm" className="w-8 p-0 rounded-full" title="태그 추가">
                    <Plus className="h-3 w-3" />
                  </Button>
                </PopoverTrigger>
                {/* 한글 조합 중 Esc 는 팝오버를 닫지 않는다(WD-1751, 공용 처리기 WD-1754) */}
                <PopoverContent className="w-64 p-2 space-y-2" onEscapeKeyDown={keepOpenOnImeEscape}>
                  <p className="text-xs font-medium text-muted-foreground px-1">태그 추가</p>
                  <Input
                    ref={tagInputRef}
                    placeholder="태그 입력..."
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={tagIme.onKeyDown}
                    onCompositionStart={tagIme.onCompositionStart}
                    onCompositionEnd={tagIme.onCompositionEnd}
                    onKeyUp={tagIme.onKeyUp}
                    onBlur={tagIme.onBlur}
                    className="h-8 text-sm"
                    maxLength={TAG_NAME_MAX_LENGTH}
                    aria-invalid={tagInputError ? true : undefined}
                    aria-describedby="tag-input-hint"
                    autoFocus
                  />
                  {/* 허용 문자 안내 — 규칙을 어기면 같은 자리에서 사유로 바뀐다 (WD-145) */}
                  <p
                    id="tag-input-hint"
                    className={`px-1 text-xs ${tagInputError ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {tagInputError ?? TAG_NAME_HINT}
                  </p>
                  {filteredTagSuggestions.length > 0 && (
                    <div className="space-y-0.5">
                      {filteredTagSuggestions.slice(0, 6).map((suggestion) => (
                        <button
                          key={suggestion}
                          // 추가가 도는 동안의 클릭은 submitTag 가 버리므로 「추가」처럼 잠겼음을 보인다. disabled 는 누른 버튼의 초점을 떨어뜨려 쓰지 않는다 (WD-1755)
                          aria-disabled={addTag.isPending || undefined}
                          // 공용 ARIA_DISABLED_CLASS 는 클릭을 뒤의 팝오버로 흘려 두 번 누를 때 초점이 옮겨 가므로 모양만 맞춘다
                          className="w-full text-left text-sm px-2 py-1 rounded hover:bg-muted transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
                          onClick={() => submitTag(suggestion)}
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  )}
                  <Button size="sm" onClick={() => handleAddTag(tagInput)} disabled={!tagInput.trim() || !!tagInputError || addTag.isPending} className="w-full">
                    추가
                  </Button>
                </PopoverContent>
              </Popover>
              )}
            </div>
          </div>
        </div>
      </div>

      <Tabs
        className={fillsHeight ? 'flex min-h-0 flex-1 flex-col' : undefined}
        value={activeTab}
        onValueChange={(tab) => {
          // 탭 본문은 전환 시 unmount 되어 미저장 편집이 경고 없이 사라진다(매핑 #502, 기본 정보 #635, 필드 설명 WD-1789).
          // 탭 전환은 라우팅이 아니라 로컬 state 변경이라 useUnsavedChangesGuard의 링크/popstate 가로채기로는
          // 잡히지 않으므로, 지금 탭이 dirty 면 여기서 직접 확인한다. 취소 처리는 세 탭이 같다(WD-1815).
          const leave = {
            mapping: { dirty: mappingDirty, label: '매핑', clear: () => setMappingDirty(false) },
            info: { dirty: infoDirty, label: '기본 정보', clear: () => setInfoDirty(false) },
            columns: { dirty: columnsDirty, label: '필드 설명', clear: () => setColumnsDirty(false) },
          }[activeTab];
          if (tab !== activeTab && leave?.dirty) {
            if (leaveDeclinedRef.current) return;
            if (!window.confirm(`저장하지 않은 ${leave.label} 변경사항이 있습니다. 이동하면 편집 내용이 사라집니다. 이동하시겠습니까?`)) {
              // 두 시도는 같은 태스크에서 이어지므로 다음 태스크에 풀면 새로 누른 것은 다시 묻는다
              leaveDeclinedRef.current = true;
              window.setTimeout(() => {
                leaveDeclinedRef.current = false;
                // 누른 탭에 남은 초점을 지금 탭으로 돌린다 — 다른 창에 다녀오면 브라우저가 focus 를 다시 보내고,
                // Radix 탭은 focus 만으로도 탭을 바꾸려 해 누르지 않은 확인이 또 뜬다
                if (tabsListEl) revealActiveTab(tabsListEl)?.focus({ preventScroll: true });
              }, 0);
              return;
            }
            // 이탈 확정 → 가드 해제. 실제 편집 소실은 탭 본문의 unmount 로 일어난다.
            leave.clear();
          }
          // 탭 전환 시 URL ?tab= 파라미터도 동기화 (뒤로 가기·북마크·링크 공유 지원)
          setActiveTab(tab);
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            if (tab === 'info') {
              // 기본 탭(info)은 URL에서 파라미터 제거
              next.delete('tab');
            } else {
              next.set('tab', tab);
            }
            return next;
          }, { replace: true });
        }}
      >
        {/* 탭 바 — 좁은 화면(<sm)은 tabs.tsx 기본대로 줄바꿈(#345 Reflow)하고, sm 이상에서 탭이 본문 폭을 넘으면(지도 탭이 있는
            표 데이터셋을 640px 근처에서 열 때 등) 가로 스크롤한다. 잘린 쪽에만 페이드 + 화살표 배지를 띄워 뒤에 탭이 더 있음을 알린다
            (표 Table 의 #505 인디케이터와 같은 모양). 스크롤바는 이 41px 띠 안에서 탭 높이를 잠식하므로 숨기고, 화살표 배지를 눌러
            넘길 수 있게 한다(키보드는 Radix 탭 목록의 좌우 화살표 + 아래 활성 탭 끌어오기).
            overflow-x-auto 는 세로 넘침도 자르므로, 활성 밑줄(after:, 트리거 아래 5px)이 잘리지 않게 아래 여백을 1px 늘리고(pb-1)
            세로 스크롤러가 되지 않게 overflow-y-hidden 을 둔다. */}
        <div className="relative min-w-0 max-w-full shrink-0">
          <TabsList
            ref={setTabsListEl}
            className={
              'border-b justify-start shrink-0 max-w-full overflow-x-auto overflow-y-hidden scroll-px-10 pb-1 ' +
              // WD-883: 트리거는 공용 min-h-8 로 이미 32px 다. 다만 공용 h-10 그대로면 pb-1·border-b 가 내용 높이를 31px 로 깎아
              // 32px 트리거가 1px 넘치고, overflow-y-hidden 이 그만큼 활성 밑줄(트리거 아래 5px)의 끝을 자른다 — 이 목록만 41px 로 키운다.
              'group-data-[orientation=horizontal]/tabs:h-[41px] ' +
              '[scrollbar-width:none]! [&::-webkit-scrollbar]:hidden'
            }
          >
            <TabsTrigger value="info">정보</TabsTrigger>
            {/* 「보안」 탭 — 표·문서·파일 모든 유형 공통(목업 s2) */}
            <TabsTrigger value="security">
              <ShieldCheck className="h-4 w-4" />
              보안
            </TabsTrigger>
            {isDocument ? (
              <TabsTrigger value="documents">문서</TabsTrigger>
            ) : isFile ? (
              <TabsTrigger value="objects">오브젝트</TabsTrigger>
            ) : (
              <>
                <TabsTrigger value="columns">필드</TabsTrigger>
                <TabsTrigger value="data">데이터</TabsTrigger>
                {rowSearch !== false && <TabsTrigger value="search">검색</TabsTrigger>}
                {hasGeometry && <TabsTrigger value="map">지도</TabsTrigger>}
                <TabsTrigger value="mapping">매핑</TabsTrigger>
                <TabsTrigger value="history">이력</TabsTrigger>
              </>
            )}
          </TabsList>
          {tabsOverflow.canScrollLeft && <TabsScrollEdge side="left" onScroll={() => scrollTabs(-1)} />}
          {tabsOverflow.canScrollRight && <TabsScrollEdge side="right" onScroll={() => scrollTabs(1)} />}
        </div>

        {/* 탭 본문은 TabsContent 로 그린다(WD-514) — Radix 가 role=tabpanel·id·aria-labelledby 를 달아 각 탭의 aria-controls 가
            실제 패널을 가리키게 한다. 비활성 탭은 Radix 기본대로 언마운트되어 이전 조건부 렌더(미저장 경고 #502·#635 전제)와 같다. */}
        <TabsContent value="info" className="mt-6">
          {/* 데이터셋이 바뀌면 새로 마운트한다 — 앞 데이터셋의 수정 상태가 이어지지 않게 (WD-1862) */}
          <DatasetInfoTab
            key={datasetId}
            dataset={dataset}
            categories={categories}
            datasetId={datasetId}
            onDirtyChange={setInfoDirty}
          />
        </TabsContent>
        <TabsContent value="security" className="mt-6">
          <DatasetSecurityTab dataset={dataset} />
        </TabsContent>
        <TabsContent value="columns" className="mt-6">
          <DatasetColumnsTab dataset={dataset} datasetId={datasetId} onDirtyChange={setColumnsDirty} />
        </TabsContent>
        <TabsContent value="data" className="mt-6 flex min-h-0 flex-1 flex-col">
          <DatasetDataTab dataset={dataset} datasetId={datasetId} />
        </TabsContent>
        {hasGeometry && (
          <TabsContent value="map" className="mt-6">
            <DatasetMapTab dataset={dataset} datasetId={datasetId} />
          </TabsContent>
        )}
        {/* 판정 전(undefined)에는 본문을 띄우지 않는다 — 색인 조회가 미지원 저장소로 나가지 않게(WD-80). */}
        {rowSearch === true && (
          <TabsContent value="search" className="mt-6">
            <DatasetSearchTab dataset={dataset} datasetId={datasetId} />
          </TabsContent>
        )}
        <TabsContent value="mapping" className="mt-6">
          {/* 데이터셋이 바뀌면 새로 마운트한다 — 옛 데이터셋의 편집·대화상자가 새 데이터셋 위에 남지 않게(WD-1792) */}
          <DatasetMappingTab key={datasetId} dataset={dataset} datasetId={datasetId} onDirtyChange={setMappingDirty} />
        </TabsContent>
        <TabsContent value="history" className="mt-6">
          <DatasetHistoryTab dataset={dataset} datasetId={datasetId} />
        </TabsContent>
        <TabsContent value="documents" className="mt-6">
          {/* 데이터셋이 바뀌면 새로 마운트한다 — 옛 데이터셋의 연결 조회 실패 까닭이 새 데이터셋 위에 남지 않게(WD-1886) */}
          <DatasetDocumentsTab key={datasetId} dataset={dataset} datasetId={datasetId} />
        </TabsContent>
        <TabsContent value="objects" className="mt-6">
          {/* 데이터셋이 바뀌면 새로 마운트한다 — 옛 데이터셋의 실패한 업로드 파일을 새 데이터셋에 다시 올리지 않게(WD-1901) */}
          <DatasetObjectsTab key={datasetId} datasetId={dataset.id} exportAllowed={dataset.exportAllowed === true} />
        </TabsContent>
      </Tabs>

      {/* 보안 등급 변경 다이얼로그(dataset:classify 보유자만 마운트) — 등급이 바뀌면 key 로 새로 마운트해 초기 선택을 현재 등급에 맞춘다 */}
      {dataset.securityLevel && canClassify && (
        <ChangeSecurityLevelDialog
          key={dataset.securityLevel.id}
          datasetId={dataset.id}
          current={dataset.securityLevel}
          open={levelDialogOpen}
          onOpenChange={setLevelDialogOpen}
        />
      )}

      {/* 매핑 탭·기본 정보 인라인 편집·필드 설명 미저장 변경 이탈 가드 — 사이드바 링크 클릭/뒤로가기 등 라우트 이탈 시 확인 (#502, #635, WD-1789) */}
      {unsavedChangesDialog}
    </div>
  );
}

/** 탭 바 가장자리의 방향별 클래스·아이콘 — Tailwind 가 클래스를 찾도록 문자열을 통째로 둔다. */
const TABS_SCROLL_EDGE = {
  left: {
    fade:
      'pointer-events-none absolute top-0 bottom-px left-0 w-10 ' +
      'bg-gradient-to-r from-background via-background/80 to-transparent',
    button:
      'absolute left-0.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center ' +
      'rounded-full border bg-background shadow-sm',
    Icon: ChevronLeft,
  },
  right: {
    fade:
      'pointer-events-none absolute top-0 bottom-px right-0 w-10 ' +
      'bg-gradient-to-l from-background via-background/80 to-transparent',
    button:
      'absolute right-0.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center ' +
      'rounded-full border bg-background shadow-sm',
    Icon: ChevronRight,
  },
} as const;

/**
 * 탭 바가 넘칠 때 한쪽 가장자리의 페이드와 넘기기 버튼 — 왼쪽·오른쪽이 방향만 다른 같은 마크업이라 한 컴포넌트로 그린다.
 * 마우스 사용자용 넘기기라 키보드 탭 순서에서 뺀다(키보드는 탭 목록 화살표로 이동한다).
 */
function TabsScrollEdge({ side, onScroll }: { side: 'left' | 'right'; onScroll: () => void }) {
  const { fade, button, Icon } = TABS_SCROLL_EDGE[side];
  return (
    <>
      <div aria-hidden="true" data-slot={`tabs-fade-${side}`} className={fade} />
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        data-slot={`tabs-scroll-${side}`}
        onClick={onScroll}
        className={button}
      >
        <Icon className="h-3.5 w-3.5 text-foreground" />
      </button>
    </>
  );
}
