import { useMutationState, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, Boxes, PanelLeft, PanelLeftClose, PenLine, Plus, X } from 'lucide-react';
import {
  type ComponentProps,
  memo,
  type RefObject,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { ConnectionWaitingNotice } from '@/components/ConnectionWaitingNotice';
import { EditConflictDialog } from '@/components/EditConflictDialog';
import { PageHeading } from '@/components/PageHeading';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { InlineBanner } from '@/components/ui/inline-banner';
import { RestrictedNotice } from '@/components/ui/restricted-notice';
import { SearchInput } from '@/components/ui/search-input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { graphRequestedAt } from '@/hooks/queries/graphRequestMemory';
import { useGraphSyncs, useRetryGraphSyncs } from '@/hooks/queries/useGraphSyncs';
import {
  DELETE_ONTOLOGY_MUTATION_KEY,
  ONTOLOGY_POLL_MS,
  ontologyGraphKey,
  type OntologySyncOptions,
  useCanWriteOntology,
  useOntologyById,
  useOntologyGraph,
  useOntologyList,
} from '@/hooks/queries/useOntology';
import {
  type OntologyElementMutations,
  useOntologyElementMutations,
  useOntologyMappingUsage,
} from '@/hooks/queries/useOntologyElement';
import { useAfterPaint } from '@/hooks/useAfterPaint';
import { useAuth } from '@/hooks/useAuth';
import { focusFirstEditField } from '@/hooks/useEditModeFocus';
import { offlineMessage, useOfflinePaused, useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useTabReselect } from '@/hooks/useTabReselect';
import { type ReportDirty, useDirtyAggregator, useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import {
  GRAPH_READ_RESTRICTED_MESSAGE,
  isForbiddenError,
  isGraphReadRestricted,
  isNotFoundError,
  isRetryableLoadError,
} from '@/lib/api-error';
import { isFocusDropped, isFocusLost } from '@/lib/focus-lost';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';
import { createTypePalette } from '@/lib/ontology-colors';
import { mappingUsageFor } from '@/lib/ontology-mapping-usage';
import { countRelationEdges, countTypeNodes } from '@/lib/ontology-type-nodes';
import { affectedRelationsFor, isLastActiveEntityType } from '@/lib/ontology-validation';
import { cn } from '@/lib/utils';
import type {
  EntityTypeDef,
  GraphData,
  GraphNode,
  OntologySchema,
  OntologyStatus,
} from '@/types/ontology';

import { GRAPH_FRESHNESS_SLOT_CLASS, GraphFreshnessControl } from './components/GraphFreshnessControl';
import { GraphSyncBanner } from './components/GraphSyncBanner';
import { createNameMatcher } from './components/instance-graph-filter';
import InstanceGraph from './components/InstanceGraph';
import DeleteTypeConfirm from './components/model-editor/DeleteTypeConfirm';
import EntityInspector from './components/model-editor/EntityInspector';
import { InspectorPendingContext } from './components/model-editor/inspectorPendingContext';
import MappingUsageWarning from './components/model-editor/MappingUsageWarning';
import ModelOutline, { ModelOutlineRail } from './components/model-editor/ModelOutline';
import RelationEdgeImpact from './components/model-editor/RelationEdgeImpact';
import RelationInspector from './components/model-editor/RelationInspector';
import SaveStatusChip from './components/model-editor/SaveStatusChip';
import TypeDetailPanel from './components/model-editor/TypeDetailPanel';
import NodeDetailDrawer from './components/NodeDetailDrawer';
import OntologyCreateDialog from './components/OntologyCreateDialog';
import OntologyEmptyState from './components/OntologyEmptyState';
import OntologyManageDialog from './components/OntologyManageDialog';
import OntologySelect from './components/OntologySelect';
import OntologyStatusBanner from './components/OntologyStatusBanner';
import SchemaGraph, { type SchemaGraphSelection } from './components/SchemaGraph';
import { typeFilterPanelRootClass } from './components/type-filter-panel-root';
import TypeFilterPanel from './components/TypeFilterPanel';
import { recallGraphDenial, rememberGraphDenial } from './graphDenialMemory';
import {
  detectDeletedOntology,
  lastOntologyStorageKey,
  liveOntologyAddress,
  ONTOLOGY_QUERY_KEY,
  parseOntologyId,
  readLastOntologyId,
  resolveOntologyId,
  type ShownOntology,
  withOntology,
  writeLastOntologyId,
} from './ontologySelection';
import { noteSchemaVersion, schemaChangedAt } from './schemaChangeMemory';
import { useGraphSchemaResync } from './useGraphSchemaResync';
import { useGraphSyncRefresh } from './useGraphSyncRefresh';

// 그래프 탐색 전용 조회 옵션(WD-1691) — staleTime 0 으로 재진입·온톨로지 왕복 때 캐시를 보이며 다시 받는다.
// 창 포커스 재조회는 전역 기본(lib/query-client.ts)이 이미 꺼 두었다(낡음은 툴바 새로고침·승인 무효화·탭 전환 재조회로 다룬다).
// 그래프 탐색 탭에만 준다 — 지식 모델 탭은 범위 밖이고, 거기서 매번 다시 받으면 삭제 확인 창의 노드 수가 진입 직후
// 「확인하지 못함」이 된다(WD-1691 리뷰). 탭만 바뀌어 옵션이 달라지면 TanStack 은 다시 받지 않으므로(같은 쿼리)
// 탭이 그래프 탐색으로 바뀔 때는 아래 effect 가 직접 다시 받는다(WD-1691 리뷰 후속). 단 방금 받은 그래프는 다시 받지 않는다(WD-1741).
const EXPLORE_GRAPH_OPTIONS = { staleTime: 0 } as const;

// 탭 전환 때 「방금 받았다」로 보는 시간(WD-1741) — 지식 모델 ↔ 그래프 탐색을 오갈 때마다 수 MB 그래프를 다시 받지 않게 한다.
const TAB_SWITCH_GRAPH_FRESH_MS = 30_000;
// 스키마가 바뀐 뒤 적재 그래프가 따라오기를 기다리는 시간(WD-1741) — 서버는 관계 이름·삭제를 대기열로 Neo4j 에 반영하므로,
// 편집 직후 받은 그래프에는 옛 간선이 남아 있을 수 있다. 이 시간 안에 받은 그래프는 「방금 받았다」로 믿지 않는다.
// 동기화 작업의 보조 폴링(30초)과 첫 재시도(30초)가 모두 끝나고도 남게 잡는다.
const GRAPH_SYNC_SETTLE_MS = 120_000;

// 캔버스 로딩 중 표시하는 스켈레톤 — 컨테이너를 꽉 채워 레이아웃 시프트를 막는다.
// testid 를 붙인 이유: "로딩 중에는 빈 상태를 단정하지 않는다"를 검증할 때 문구 부재(toHaveCount(0))로
// 단언하면 렌더 이전 시점에 즉시 통과해 버리는 경쟁 조건이 생긴다 — 실제로 그렇게 만들어 공허한
// 테스트를 한 번 겪었다. 로딩 상태를 긍정으로 지목할 수 있는 선택자가 필요하다.
function GraphLoading() {
  return <Skeleton className="h-full w-full" data-testid="graph-loading" />;
}

// 목록 로딩 구간의 타입 필터 자리 표시(WD-1041) — 루트 클래스는 TypeFilterPanel 이 쓰는
// typeFilterPanelRootClass 한 원본을 그대로 받으므로 폭·테두리가 언제나 같고, 응답이 와서 실제
// 패널로 갈아타는 순간에도 레이아웃이 밀리지 않는다.
// 예전엔 로딩 중엔 패널·토글이 아예 없었다가 응답과 함께 생겨, 토글 등장이 제목 h1 을, 패널 등장이
// 그래프 영역을 밀어 진입 때 0.134 레이아웃 시프트가 났다 — 로딩은 "숨김"이 아니라 "자리 유지"다.
// 라이브 리전·inert 없음: 포커스·낭독 대상이 아니라 자리만 차지하는 장식이므로(DS 스켈레톤 관례) 그대로 둔다.
function TypeFilterPanelSkeleton({ collapsed }: { collapsed: boolean }) {
  return (
    <div className={typeFilterPanelRootClass(collapsed)} data-testid="type-filter-panel-skeleton">
      {/* 헤더·검색칸·목록 세 자리를 잡는 자리 표시 — 실제 패널의 상단 배치와 같은 높이 층을 만든다. */}
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-3 w-3/4" />
      </div>
    </div>
  );
}

// 캔버스 에러 상태 — 아이콘 + 메시지 + 재시도 버튼(하우스 error 패턴). 재시도는 해당 쿼리 refetch를 호출한다.
// 메시지는 role="alert" 다(WD-529) — 로딩에서 오류로 바뀌어도 포커스·읽기 위치는 그대로라, 알림 역할이 없으면 스크린리더
// 사용자는 실패를 알 수 없다. 알림은 메시지 문단에만 둔다 — 「다시 시도」 버튼까지 알림 영역에 넣으면 버튼 이름이 알림 문장에
// 섞여 읽힌다. 아이콘은 장식이라 숨긴다.
function GraphError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
      <AlertCircle className="h-10 w-10 text-destructive" aria-hidden="true" />
      <p role="alert" className="text-sm font-medium">
        {message}
      </p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        다시 시도
      </Button>
    </div>
  );
}

// 그래프 조회가 오프라인으로 보류된 상태(WD-1704) — 받은 그래프 없이 paused 인 쿼리는 isLoading·isError 모두 거짓이라
// 안내가 없으면 스켈레톤만 계속 보인다. 다른 화면의 오프라인 자리와 같은 공용 연결 대기 칸(ConnectionWaitingNotice — 지연 낭독 포함)을
// 그래프 영역 가운데 둔다. 오류가 아니므로 재시도 버튼은 두지 않는다(연결되면 TanStack 이 자동 재조회).
function GraphOffline() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <ConnectionWaitingNotice message={offlineMessage('그래프를')} className="max-w-md" data-testid="graph-offline" />
    </div>
  );
}

// 그래프 읽기 제한(WD-28) — 출처 데이터셋 중 볼 수 없는 것이 있어 서버가 그래프를 내려주지 않은 상태.
// 오류가 아니므로 GraphError(빨간 아이콘·재시도) 대신 실행 기록 가림과 같은 muted 자물쇠 박스를 쓴다.
// 어느 데이터셋 때문인지는 밝히지 않는다(스펙 §2). 문구는 스펙 원문 상수(api-error.ts)이며 서버 message 를 쓰지 않는다.
function GraphReadRestricted() {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <RestrictedNotice
        message={GRAPH_READ_RESTRICTED_MESSAGE}
        className="max-w-md"
        data-testid="graph-read-restricted"
      />
    </div>
  );
}

// "볼 온톨로지 자체가 없는" 상태 — 아직 지식 모델을 하나도 만들지 않은 테넌트다. 두 탭이 함께 쓴다.
// 그래프는 온톨로지 스코프로만 조회되므로(useOntologyGraph) 고를 온톨로지가 없으면 조회할 대상도 없고,
// 지식 모델 탭도 편집할 스키마가 없다 — 예전엔 지식 모델 탭이 이 경우를 로딩으로 취급해 스켈레톤만
// 덩그러니 남았다(끝나지 않는 로딩 = 빈 캔버스).
// 별도 컴포넌트를 둔 이유: 스키마 탭의 OntologyEmptyState 는 "온톨로지는 있는데 엔티티 타입이 0개"라는
// 다른 상태를 말한다 — 같은 화면을 재사용하면 "첫 타입 만들기"가 있지도 않은 온톨로지를 가리키게 된다.
// onCreate 는 생성 권한(ADMIN)이 있을 때만 넘긴다 — 없으면 CTA 대신 관리자 안내 문구를 보여준다.
function GraphEmptyNoOntology({ description, onCreate }: { description: string; onCreate?: () => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 py-16 text-center">
      <Boxes className="h-10 w-10 text-muted-foreground" />
      <p className="text-sm font-medium">아직 지식 모델이 없습니다</p>
      <p className="max-w-sm text-xs text-muted-foreground">{description}</p>
      {onCreate ? (
        <Button onClick={onCreate} className="gap-1.5">
          <Plus className="h-4 w-4" />
          새 지식 모델
        </Button>
      ) : (
        <p className="max-w-sm text-xs text-muted-foreground">지식 모델 생성은 관리자에게 요청해 주세요.</p>
      )}
    </div>
  );
}

// 조회가 오프라인으로 보류된 자리(WD-1705) — 받은 데이터 없이 paused 인 쿼리는 로딩·오류 어느 쪽도 아니라,
// 목록은 「지식 모델 없음」으로, 스키마는 끝없는 스켈레톤으로 오인된다. 오류가 아니므로 재시도 버튼 없이
// 다른 화면 오프라인 자리와 같은 공용 연결 대기 칸(ConnectionWaitingNotice — 지연 낭독 포함)을 그린다.
// 연결되면 TanStack Query 가 자동 재조회해 분기가 스스로 풀린다. target 은 조사까지 붙인 대상(offlineMessage 와 같다).
function OfflineSlot({ target, testId }: { target: string; testId: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <ConnectionWaitingNotice message={offlineMessage(target)} className="max-w-md" data-testid={testId} />
    </div>
  );
}

// WD-129·WD-1355: 캔버스 Delete 확인 창이 매핑 사용처를 보여 주고 막는다 — 조회는 창과 함께 마운트될 때만 한다(인스펙터와 같은 캐시 키).
// 페이지가 이 쿼리를 늘 구독하면 인스펙터가 같은 키를 조회할 때마다 useSyncExternalStore 가 페이지 전체를 동기 재렌더했다.
function CanvasDeleteEntityDialog({
  ontologyId,
  entityTypeId,
  ...props
}: Omit<ComponentProps<typeof DeleteTypeConfirm>, 'mappingUsage' | 'open' | 'trigger' | 'loadedNodeCount'> & {
  // WD-1646: 인스펙터 경로와 같은 기준으로 센 적재 노드 수(그래프를 못 받았으면 null).
  loadedNodeCount: number | null;
  ontologyId: number;
  entityTypeId: number | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: mappingUsage } = useOntologyMappingUsage(ontologyId);
  return <DeleteTypeConfirm {...props} mappingUsage={mappingUsageFor(mappingUsage, 'entityType', entityTypeId)} open />;
}

// 관계 쪽 캔버스 Delete 확인 창 — 위 CanvasDeleteEntityDialog 와 같은 이유로 창과 함께만 조회한다.
function CanvasDeleteRelationDialog({
  ontologyId,
  relationId,
  loadedEdgeCount,
  ...props
}: Omit<ComponentProps<typeof DeleteConfirmDialog>, 'details' | 'confirmDisabled' | 'open' | 'trigger'> & {
  // WD-1674: 인스펙터 경로와 같은 기준으로 센 적재 간선 수(그래프를 못 받았거나 끝점 타입을 못 찾으면 null).
  loadedEdgeCount: number | null;
  ontologyId: number;
  relationId: number | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: mappingUsage } = useOntologyMappingUsage(ontologyId);
  const relationMappingUsage = mappingUsageFor(mappingUsage, 'relation', relationId);
  return (
    <DeleteConfirmDialog
      {...props}
      // 서버가 관계 삭제 때 적재 간선도 지우므로(되돌릴 수 없음) 수를 미리 알린다 — 안내일 뿐 삭제 버튼은 막지 않는다(WD-1674).
      details={
        <>
          <MappingUsageWarning subject="이 관계는" usage={relationMappingUsage} />
          <RelationEdgeImpact loadedEdgeCount={loadedEdgeCount} />
        </>
      }
      confirmDisabled={relationMappingUsage != null}
      open
    />
  );
}

// 인스펙터가 보여 줄 것. restoring 은 편집기가 막 보이기 시작해 아직 본문을 붙이지 않은 상태다(WD-1741).
interface InspectorView {
  selected: SchemaGraphSelection | null;
  creatingRelation: boolean;
  creatingEntity: boolean;
  restoring: boolean;
}

// 편집 패널을 붙이기 전의 값(WD-1741) — 모듈 상수라 참조가 그대로여서 지연 값이 헛돌지 않는다.
const RESTORING_INSPECTOR_VIEW: InspectorView = {
  selected: null,
  creatingRelation: false,
  creatingEntity: false,
  restoring: true,
};

interface ModelInspectorContentProps {
  // 스키마가 아직 없으면(첫 로드 등) 인스펙터·생성 폼은 그리지 않는다.
  schema: OntologySchema | undefined;
  // 지연된 인스펙터 상태(선택·생성 폼 여부) — 페이지의 긴급 상태가 아니라 useDeferredValue 결과다(WD-1355).
  view: InspectorView;
  // 긴급 상태에 보여 줄 것(선택·생성 폼)이 있는가 — 편집 패널 부착과 같은 값이다. 지연 view 가 아직 못 따라왔을 때 그릴 것을 정한다.
  hasContent: boolean;
  mutations: OntologyElementMutations;
  // WD-1646: 타입 삭제 확인 창이 함께 지워질 적재 노드 수를 세는 인스턴스 그래프(못 받았으면 undefined).
  graph: GraphData | undefined;
  status: OntologyStatus | undefined;
  restoreFocusRef: React.RefObject<HTMLElement | null>;
  // 삭제 성공 알림 — 지운 요소(kind·id)를 함께 넘긴다. 지연 인스펙터가 더 오래 살아 있어, 삭제 응답이 오기 전에 다른 요소를
  // 골랐다면 그 새 선택을 지우면 안 되기 때문이다(WD-1355). 타입 삭제는 서버가 관계(FK CASCADE)도 함께 지우므로
  // 삭제 결과의 지운 관계 id 도 함께 넘긴다 — 기다리는 사이 그 관계를 골랐으면 같이 풀어야 한다(WD-1376 리뷰 후속 ②).
  onDeleted: (kind: 'entity' | 'relation', id: number, removedRelationIds?: number[]) => void;
  // 생성 성공 — 응답에 그 제출의 토큰을 함께 받는다. 페이지 핸들러가 현재 카운터와 비교해
  // 같은 맥락의 응답인지 판정한다. 토큰이 undefined 면 실패-세이프로 무시된다.
  onRelationCreated: (id: number, submitToken?: number) => void;
  onEntityCreated: (id: number, submitToken?: number) => void;
  // 생성 폼 제출 직전 — 카운터를 한 칸 올린 그 제출 전용 토큰을 반환한다(useCallback 안정 참조).
  onRelationSubmitStart: () => number;
  onEntitySubmitStart: () => number;
  onCancelRelation: () => void;
  onCancelEntity: () => void;
  // 생성 요청이 시작되는 순간 호출(WD-1384) — 응답을 기다리는 동안 초점이 움직이기 전에
  // 인스펙터 안 초점을 기억한다(rememberInspectorFocus). 생성 폼이 아닌 선택 인스펙터에는 쓰지 않는다.
  onCreateRequestStart?: () => void;
  // 생성 요청이 실패해 끝나지 않았을 때 호출(WD-1384 리뷰 지적 1) — rememberInspectorFocus 가 남긴 복구
  // 표식을 지운다. 표식은 성공한 onCreated 가 여는 대기 사이클에서만 쓰는 것이어야 한다 — 남아 있으면 다음
  // 선택의 대기 사이클이 그것을 복구 근거로 읽어, 초점을 받지 않는 곳(캔버스 노드·빈 곳)을 눌렀는데도
  // 초점을 인스펙터 첫 편집 칸으로 빼앗는다(WD-1355 가 막으려던 초점 도둑질 재발).
  // 실패한 제출의 토큰을 함께 받아, 그 폼이 더는 응답을 기다리지 않음을 안다(WD-1869).
  onCreateFailed?: (submitToken?: number) => void;
  onEntityDirtyChange: ReportDirty;
  onRelationDirtyChange: ReportDirty;
}

// 편집 패널 본문(타입/관계 인스펙터·생성 폼) — memo 로 감싸, 선택 클릭의 긴급 렌더(지연 값은 아직 이전 것)에서는
// 다시 그려지지 않고 지연 렌더에서만 새 내용을 그리게 한다(WD-1355). 타입·관계 선택 클릭의 긴급 렌더에서는 props 가 바뀌지 않는다
// (메모된 mutations·useCallback·같은 schema 참조, hasContent 는 선택→선택에서 그대로) — 뮤테이션 때는 당연히 다시 그린다.
const ModelInspectorContent = memo(function ModelInspectorContent({
  schema,
  view,
  hasContent,
  mutations,
  graph,
  status,
  restoreFocusRef,
  onDeleted,
  onRelationCreated,
  onEntityCreated,
  onRelationSubmitStart,
  onEntitySubmitStart,
  onCancelRelation,
  onCancelEntity,
  onCreateRequestStart,
  onCreateFailed,
  onEntityDirtyChange,
  onRelationDirtyChange,
}: ModelInspectorContentProps) {
  const { selected } = view;
  // 편집 패널을 붙이기 전(WD-1741) — 고른 것·생성 폼이 있으면 자리 표시만 그린다. 보여 줄 것이 없으면 패널이 숨으므로
  // 아래에서 아무것도 그리지 않는다.
  if (view.restoring && hasContent) {
    return (
      <div className="space-y-3" aria-hidden="true" data-testid="model-inspector-restoring">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  // 지연된 선택이 가리키는 타입/관계 — ModelOutline과 마찬가지로 id 없는 항목은 편집 대상이 될 수 없으므로 걸러낸다
  // (요소 단위 편집 API가 id로 대화한다). ModelOutline/SchemaGraph가 id 없는 관계를 이미 걸러내 관계는 항상 id를 가진다.
  const entity =
    selected?.kind === 'entity'
      ? schema?.entities.find((e): e is typeof e & { id: number } => e.id === selected.id && e.id != null)
      : undefined;
  const relation =
    selected?.kind === 'relation'
      ? schema?.relations.find((r): r is typeof r & { id: number } => r.id === selected.id && r.id != null)
      : undefined;
  if (entity && schema) {
    return (
      <EntityInspector
        key={entity.id}
        schema={schema}
        entity={entity}
        mutations={mutations}
        graph={graph}
        onDeleted={(removedRelationIds) => onDeleted('entity', entity.id, removedRelationIds)}
        restoreFocusRef={restoreFocusRef}
        status={status}
        onDirtyChange={onEntityDirtyChange}
      />
    );
  }
  if (relation && schema) {
    return (
      <RelationInspector
        key={relation.id}
        schema={schema}
        relation={relation}
        mutations={mutations}
        graph={graph}
        onDeleted={() => onDeleted('relation', relation.id)}
        restoreFocusRef={restoreFocusRef}
        onDirtyChange={onRelationDirtyChange}
      />
    );
  }
  if (view.creatingRelation && schema) {
    return (
      <RelationInspector
        schema={schema}
        relation={null}
        mutations={mutations}
        onCreated={onRelationCreated}
        onSubmitStart={onRelationSubmitStart}
        onCancel={onCancelRelation}
        onCreateRequestStart={onCreateRequestStart}
        onCreateFailed={onCreateFailed}
      />
    );
  }
  if (view.creatingEntity && schema) {
    return (
      <EntityInspector
        schema={schema}
        entity={null}
        mutations={mutations}
        onCreated={onEntityCreated}
        onSubmitStart={onEntitySubmitStart}
        onCancel={onCancelEntity}
        onCreateRequestStart={onCreateRequestStart}
        onCreateFailed={onCreateFailed}
      />
    );
  }
  // 선택된 id가 더 이상 스키마에 없는 경우(동시 편집으로 삭제됨 등) — 어느 종류였는지 구분할 수 없으므로 종류 무관 안내 문구로 대체한다.
  // 긴급 상태가 비었다면(방금 삭제해 선택이 풀림) 지연 값이 따라오는 중일 뿐이라 「찾을 수 없음」을 내지 않는다.
  if (selected && hasContent) {
    return <p className="text-sm text-muted-foreground">선택한 요소를 찾을 수 없습니다.</p>;
  }
  // 그릴 것이 없다 — 보여 줄 것이 없으면 패널 자체가 숨고, hasContent 가 참인데 여기 왔다면 지연 view 가 아직 새 선택·생성 폼을
  // 못 그린 것이라(첫 선택·생성 폼 열기 직후, WD-1355) 빈 본문으로 둔다(WD-1961).
  return null;
});

// 온톨로지 시각화 페이지 — 풀하이트 에디터 셸(툴바 + 좌측 타입 필터/아웃라인 + 캔버스 + 리사이즈
// 인스펙터). 인스턴스 탭(그래프 탐색)은 여전히 읽기 전용이지만, 스키마 탭은 이제 이 페이지가 요소
// 단위 편집기(수정 모드 토글, ModelOutline/EntityInspector/RelationInspector)를 직접 소유한다
// (M-1, S2 최종 리뷰 — 전체 문서 모달을 제거한 Task 6부터 더 이상 "읽기 전용"이 아니었다).
/**
 * 타입 필터 정규화(WD-1641) — 고른 타입이 현재 타입 목록을 모두 담으면 「전체」를 뜻하는 null 로 돌린다.
 * 칩 토글과 #412 타입 목록 동기화가 같은 규칙을 쓰도록 한 곳에 둔다. 빈 Set(0개 선택)은 그대로 남긴다.
 */
function normalizeActiveTypes(selected: Set<string>, allTypes: string[]): Set<string> | null {
  // 타입이 0개면(타입 없는 스키마) 걸 필터가 없으므로 every 가 참이 되어 null 이 된다(WD-1641 리뷰 후속).
  return allTypes.every((t) => selected.has(t)) ? null : selected;
}

/**
 * 타입 목록이 바뀔 때 켜짐/꺼짐 이어받기(WD-1653) — 먼저 타입(엔티티 id, 없으면 이름) 단위로 본다.
 * 이전 목록에 같은 키가 있으면 그때 이름의 켜짐/꺼짐을 물려받는다(이름 변경·맞바꾸기).
 * 다른 온톨로지로 바뀌어 키가 하나도 겹치지 않으면 같은 이름의 켜짐/꺼짐을 물려받는다(WD-1653 리뷰 후속) — 실제 DB 에서는
 * 온톨로지마다 같은 이름 타입도 id 가 달라, id 만 보면 필터가 전체로 풀린다(기존 동작은 이름 기준 이어받기).
 * 둘 다 없으면 새 타입이라 켠다. 결과는 normalizeActiveTypes 로 정규화한다 — 모든 타입이 켜지면 null(전체).
 */
function carryOverActiveTypes(
  prevEntities: EntityTypeDef[],
  nextEntities: EntityTypeDef[],
  activeTypes: Set<string>,
): Set<string> | null {
  const keyOf = (e: EntityTypeDef): number | string => e.id ?? e.type;
  const prevOn = new Map(prevEntities.map((e) => [keyOf(e), activeTypes.has(e.type)]));
  // 이름으로 물려받기는 앞뒤 목록에 같은 id 가 하나도 없을 때(다른 온톨로지로 전환)만 쓴다 — 같은 온톨로지 안에서
  // 지우고 같은 이름으로 다시 만든 타입은 새 타입이라 켜야 한다(id 없는 타입은 이미 이름이 키라 해당 없음).
  const switched = !nextEntities.some((e) => e.id != null && prevOn.has(e.id));
  const goneOnByName = new Map(switched ? prevEntities.map((e) => [e.type, activeTypes.has(e.type)]) : []);
  const kept = nextEntities
    .filter((e) => prevOn.get(keyOf(e)) ?? goneOnByName.get(e.type) ?? true)
    .map((e) => e.type);
  return normalizeActiveTypes(new Set(kept), nextEntities.map((e) => e.type));
}

/**
 * 무효 요청 안내(WD-1706)를 이어 가는 이동에 싣는 표시 state — 주소 정규화의 replace·탭 전환이 단다.
 * 이어 갈 요청 원문을 함께 싣는다(WD-1706 수정 요청 1) — 뜻 없는 표시만 실으면 그 기록 항목으로 뒤로가기해
 * 돌아왔을 때 그 뒤 다른 링크가 띄운 안내까지 이어 가 버린다. 원문이 지금 떠 있는 안내와 같을 때만 이어 간다.
 * @param request 이어 갈 안내의 요청 원문 — null 이면 이어 갈 안내가 없다(그 항목으로 돌아오면 떠 있는 안내를 지운다)
 */
const ontologyNoticeCarry = (request: string | null) => ({ ontologyNoticeCarry: request });

export default function OntologyPage() {
  // 요소 단위 편집기(모드 토글) — 3-pane(아웃라인/캔버스/인스펙터) 편집 셸을 켠다. 전체 문서를
  // 왕복시키던 모달(OntologyEditDialog)은 Task 6에서 제거됐고, 이 토글이 유일한 편집 진입점이다.
  // 아래 목록·스키마 조회의 폴링 on/off 에 쓰므로 그 조회들보다 먼저 선언한다(WD-1601).
  const [modelEditMode, setModelEditMode] = useState(false);
  // 다른 세션 변경 반영(WD-1601) — 목록·스키마를 체류 중 60초마다, 메뉴 재진입(재마운트) 때는 5분 staleTime
  // 안이어도 즉시 다시 조회한다. 이 화면만 켠다(다른 호출처는 그대로). 편집기가 보이는 동안(스키마 탭 + 수정 모드)만 멈춘다 —
  // 자동저장 중 늦게 온 GET 이 화면을 되돌릴 수 있어서다(폴백 선택은 WD-1605 로 고정돼 목록이 바뀌어도 안 튄다.
  // 편집 중 남의 변경은 기존 버전 불일치 재조회가 맡는다). 그래프 탭도 타입 필터·구버전 배지가
  // 같은 데이터를 쓰므로 거기서도 돈다. 인스턴스 그래프(useOntologyGraph)는 응답이 수 MB 라 폴링하지 않고,
  // 스키마와 타입 이름이 어긋날 때만 다시 받는다(useGraphSchemaResync, WD-1700).
  // 탭 상태는 URL(:view)에서 파생 — 사이드바 '그래프 탐색'(explore)/'지식 모델'(model) 항목과 하이라이트를 동기화한다.
  // explore↔instance, model↔schema. view가 없거나 알 수 없으면 그래프 탐색(instance)으로 폴백.
  // 폴링 정지 조건(편집기 표시 = 스키마 탭 + 수정 모드)에 쓰므로 폴링 옵션보다 먼저 파생한다(WD-1605).
  const { view } = useParams<{ view?: string }>();
  const navigate = useNavigate();
  // 렌더된 주소 — 이동 직후에는 옛 주소라, 이동을 만들 때는 liveOntologyAddress 로 실제 주소를 쓴다(WD-1822)
  const location = useLocation();
  const tab = view === 'model' ? 'schema' : 'instance';
  // 편집 진입점(새 온톨로지·관리·수정 모드)은 역할 이름이 아니라 서버와 같은 ontology:write 권한으로 연다 (WD-128).
  // 폴링 정지 조건에도 쓰므로 폴링 옵션보다 먼저 읽는다 — 수정 모드 중 쓰기 권한을 잃으면 편집기가 닫히니 폴링도 다시 돌아야 한다
  // (WD-1605 리뷰 후속). 토글(modelEditMode)은 그대로 둔다 — 권한 조회가 잠깐 비는 경우 초안을 지키려는 것이다(아래 canEdit 주석).
  const canWriteOntology = useCanWriteOntology();
  // 편집기 표시 조건(showEditor)과 같게 — archived 는 그때 토글을 꺼서 맞춘다(아래 canEdit).
  // 이 동안은 폴링뿐 아니라 어긋남에 의한 스키마 재조회도 멈춘다(늦게 온 GET 이 화면을 되돌리지 않게).
  const schemaSyncPaused = tab === 'schema' && modelEditMode && canWriteOntology;
  const ontologySyncOptions: OntologySyncOptions = {
    refetchInterval: schemaSyncPaused ? false : ONTOLOGY_POLL_MS,
    refetchOnMount: 'always',
  };
  // 목록만 창으로 돌아올 때마다 다시 받아 다른 세션의 삭제를 빨리 알아챈다(WD-1715). 삭제 판정에는 목록이면 충분해
  // 스키마(큰 응답)는 포커스마다 받지 않는다. 스키마 편집 중에는 폴링과 같이 멈춘다(늦게 온 응답이 편집 화면을 되돌리지 않게).
  // 'always' — staleTime(5분) 안이어도 포커스마다 다시 받는다. true 면 거의 재조회되지 않아 알아채기가 늦다.
  const ontologyListSyncOptions: OntologySyncOptions = {
    ...ontologySyncOptions,
    refetchOnWindowFocus: schemaSyncPaused ? false : 'always',
  };
  // 온톨로지 목록 — schema/graph 훅보다 먼저 선언해야 그 파생값을 바로 아래에서 쓸 수 있다.
  // 로딩/에러 상태도 함께 받는다: 그래프 탐색 탭의 "지식 모델 없음" 판정이 이 목록에서 파생되므로
  // (effectiveOntologyId), 목록이 아직 도착하지 않았거나 실패한 것을 "0개"와 구분하지 못하면
  // 매 첫 진입마다 없다고 단정해 보였다가 뒤늦게 그래프로 바뀌고, 실패 시엔 재시도 경로도 없이
  // "없음"에 영구히 갇힌다(그래프 쿼리의 isError/refetch 는 그 쿼리가 아예 실행되지 않아 무용).
  const {
    data: ontologies,
    isLoading: isOntologyListLoading,
    isError: isOntologyListError,
    isPaused: isOntologyListPaused,
    error: ontologyListError,
    refetch: refetchOntologyList,
    // WD-1706: 캐시(5분)의 옛 목록으로 「목록에 없는 id」를 단정하지 않으려고 다시 받는 중인지 본다
    isFetching: isOntologyListFetching,
  } = useOntologyList('all', ontologyListSyncOptions);
  // 이 세션에서 지우는 중이거나 지운 온톨로지 id(WD-1715) — 관리 창에서 스스로 지운 것은 다른 세션의 삭제 안내 대상이 아니다.
  // 실패한 삭제는 빼고(그 온톨로지는 남아 있다), 진행 중도 넣는다(무효화 재조회가 성공 표시보다 먼저 끝날 수 있어서).
  const selfDeletedOntologyIds = useMutationState({
    filters: { mutationKey: DELETE_ONTOLOGY_MUTATION_KEY, predicate: (m) => m.state.status !== 'error' },
    select: (m) => m.state.variables as number,
  });
  // 콤보 열기·404 계기의 목록 재조회(WD-1715). 스키마 편집 중에는 폴링·포커스처럼 멈춘다 — 늦게 온 목록이 편집 화면의
  // 선택·주소를 바꾸지 않게.
  const refetchOntologyListForDeletion = useCallback(() => {
    if (!schemaSyncPaused) void refetchOntologyList();
  }, [schemaSyncPaused, refetchOntologyList]);
  // 받은 목록 없이 실제 오프라인으로 조회가 보류됐는지(WD-1705) — 보류(paused) 쿼리는 isLoading·isError 가
  // 모두 거짓이라 그대로 두면 effectiveOntologyId == null 로 떨어져 「아직 지식 모델이 없습니다」(없음)으로 오인된다.
  // 캐시된 목록이 있으면 false 라 보던 화면을 그대로 둔다. 온라인인데 멈춘 경우(탭 숨김 중 재시도 보류)도 false 다 —
  // 연결 끊김이 아니라 탭이 다시 보이면 재조회가 이어지는 일시 상태라 연결 대기 안내를 띄우지 않는다.
  const { offline: ontologyListOffline } = useOfflinePaused({ data: ontologies, isPaused: isOntologyListPaused });
  // 지금 연결 상태 — 조회가 오류로 끝난 뒤 오프라인이 되면(WD-1705 리뷰 후속) 「다시 시도」는 눌러도 보류만 되므로
  // 오류 안내 대신 연결 대기 안내를 보이는 데 쓴다. 연결되면 TanStack 이 오류 난 쿼리를 다시 불러온다.
  const isOnline = useOnlineStatus();
  // 목록 조회가 일시 오류로 끝난 뒤 오프라인 — 받은 목록이 없을 때만, 다시 해도 같은 오류(403·404 등)는 뺀다.
  const listErrorOffline =
    isOntologyListError && !isOnline && ontologies === undefined && isRetryableLoadError(ontologyListError);
  // NodeDetailDrawer의 "구버전" 배지 기준(#678) — 그래프 인스턴스 노드가 여러 온톨로지에 걸쳐 있을 수
  // 있으므로 더 이상 "기본 온톨로지" 하나의 schema만 보는 게 아니라, 노드별 ontologyId로 그 노드가
  // 실제로 속한 온톨로지의 최신 schema_version을 찾아 비교한다. ontologies 목록이 이미 각 온톨로지의
  // schemaVersion을 담고 있으므로 별도 쿼리 없이 파생 가능하다.
  const schemaVersionByOntologyId = useMemo(
    () => new Map((ontologies ?? []).map((o) => [o.id, o.schemaVersion])),
    [ontologies],
  );
  // 생성 응답 가드 — 공유 카운터(creationEpochRef)에 응답별 제출 토큰을 겹쳐 쓴다(WD-1420).
  // 생긴 까닭: 생성 POST 가 진행 중일 때 다른 요소를 고르거나 온톨로지를 바꿔도 늦게 도착한 성공
  // 응답이 그 뒤의 선택·초점을 덮어, 사용자가 이미 간 자리로 화면을 되돌려 놨다. 지금의 규칙은
  // "응답은 자기 제출이 잡은 토큰 === 현재 카운터일 때만 같은 맥락으로 인정한다" — 맥락이 바뀌면
  // invalidateCreations 가 카운터를 올려 앞 응답을 무효로 만든다. 캔버스 생성은 클로저 토큰으로
  // 같은 원리를 쓰고, 취소·✕는 카운터를 올리지 않으므로 응답이 오면 다시 여는 기존 동작(#1798)이
  // 그대로다.
  const creationEpochRef = useRef(0);
  // 폼 제출 직전 호출(생성 폼의 onSubmitStart) — 카운터를 한 칸 올린 뒤 그 값을 제출 토큰으로
  // 반환한다. 토큰은 공유 ref 가 아니라 폼이 자기 제출 전용으로 들고, 응답에 되돌려 준다.
  // ModelInspectorContent 메모(WD-1355)를 위해 useCallback([])로 안정 참조 — 렌더마다 새 참조면
  // 메모가 깨진다. entity·relation 두 제출 경로가 하는 일이 같아 하나로 모았다(종류별 분리는
  // prop 이름 대칭뿐 — 로직은 공유 카운터 하나).
  const beginSubmit = useCallback((): number => {
    creationEpochRef.current += 1;
    return creationEpochRef.current;
  }, []);
  // 같은 종류 폼이 열려 있는 동안 그 폼이 마지막으로 잡은 제출 토큰 — 무효화로 토큰이 어긋난
  // 응답이 "지금 열려 있는 그 폼"의 응답인지 가르는 데 쓴다(WD-1420 리뷰 후속 1). 폼이 닫혔다
  // 다시 열리면 다른 폼 인스턴스라 열 때 비운다.
  const entityFormSubmitTokenRef = useRef<number | null>(null);
  const relationFormSubmitTokenRef = useRef<number | null>(null);
  // 복구 표식(createMarkPendingRef)이 붙은 그 제출의 토큰 — 무시된 응답이 표식의 주인과 같을 때
  // 만 표식을 지운다(새 표식을 덮어쓰지 않기 위해)(WD-1420 리뷰 후속).
  const markOwnerTokenRef = useRef<number | null>(null);
  // 맥락 변경용 단일 진입점 — 요소 선택·온톨로지 전환·수정 모드 초기화·반대 폼 열기·스키마 탭
  // 이탈에서 호출해 진행 중인 모든 생성 응답을 한 번에 무효화한다(값은 반환하지 않는 제출과 동일
  // 증가 — beginSubmit 위임).
  const invalidateCreations = () => {
    beginSubmit();
  };
  // WD-1706: 주소에 목록에 없는 id(오타·삭제됨·숫자 아님)가 요청됐을 때, 그 원문을 화면에 알릴 동안
  // 잠시 들고 있는 안내 상태다. 아래 주소 정규화(WD-1692)가 주소를 폴백 id 로 고쳐 버리므로 무엇이
  // 요청됐는지는 주소가 아니라 여기에 남긴다. null 이면 안내 없음 — 목록 로드 전(판단 불가)·쿼리 없는
  // 진입은 null 유지, 사용자가 직접 고르면 setSelectedOntologyId 가 지운다.
  const [invalidOntologyRequest, setInvalidOntologyRequest] = useState<string | null>(null);
  // 보던 온톨로지가 다른 세션에서 삭제됐다는 안내(WD-1715) — domain 은 지워진 온톨로지 이름, shownId 는 안내를 띄울 때
  // 대신 보여 준 온톨로지 id(남은 것이 없으면 null). 사용자가 주소 이동(앱 안 링크·뒤로가기)으로 다른 온톨로지로 옮기면
  // 안내가 더는 맞지 않아 지우는 데 shownId 를 쓴다(WD-1715 리뷰 후속 2). 둘이 따로 놀지 않게 한 state 로 든다.
  // 「다른 지식 모델을 표시합니다」/「삭제되었습니다」 문구는 렌더 때 남은 목록 수로 고른다.
  const [deletedNotice, setDeletedNotice] = useState<{ domain: string; shownId: number | null } | null>(null);
  // 직전에 믿을 수 있는 목록에서 실제로 보여 준 온톨로지 기억(WD-1715) — 렌더 값이 아니라 판정용이라 ref 로 둔다.
  const shownOntologyRef = useRef<ShownOntology | null>(null);
  // (탭 전환이 이어 갈 안내로 읽으므로 setTab 보다 먼저 선언한다 — WD-1706 수정 요청)
  // 탭 클릭 → 해당 뷰 URL로 이동. 동일 라우트(:view 파라미터만 변경)이므로 리마운트 없이 필터/선택 state가 보존된다.
  const setTab = (next: string) => {
    // 스키마 탭 이탈 무효화는 아래 prevTabRef diff 가 URL 변화로 처리한다 — 여기서 하면 클릭일 때만
    // 걸리고 브라우저 뒤로/앞으로는 새지 않았다(WD-1420 리뷰 후속 2).
    // 고른 온톨로지(?ontology=)를 유지한다 — 탭만 바꿨는데 다른 온톨로지로 튀지 않게(WD-1692)
    // 탭 전환은 같은 주소의 다른 보기일 뿐이라 무효 요청 안내(WD-1706)를 이어 간다 — 표시 state 로 알린다
    const pathname = `/knowledge-graph/${next === 'schema' ? 'model' : 'explore'}`;
    // 탭을 마우스로 누르면 Radix 가 누름과 초점에서 한 번씩, 다시 그리기 전에 두 번 부른다. 그대로 두면 같은 주소가 이력에 두 번 쌓여
    // 뒤로 가기를 한 번 눌러도 이 탭에 머문다(WD-1749). 렌더 값(location)은 아직 옛 주소라 바로 바뀌는 실제 주소로 가린다.
    // 끝에 / 가 붙었거나 모르는 보기인 주소는 이 비교로 못 거른다 — 옮기는 중이 아닌데 이미 선택된 탭이면 옮길 것이 없다(WD-1757)
    const current = window.location.pathname;
    // 다른 화면으로 떠나는 중(live 가 null)에 이미 선택된 탭을 누르면 그대로 떠난다 — 옮기면 떠나는 이동이 취소된다(WD-1823 리뷰 후속)
    const live = liveOntologyAddress(location, window.location);
    if (current === pathname || (next === tab && (live === null || current === location.pathname))) return;
    // 방금 고른 온톨로지가 아직 렌더 전이어도 이어 간다(WD-1822)
    const { search } = live ?? location;
    navigate(`${pathname}${search}`, {
      state: ontologyNoticeCarry(invalidOntologyRequest),
    });
  };
  // 누른 탭을 직접 반영한다(WD-1757 — 까닭은 useTabReselect). setTab 은 실제 주소와 같으면 넘긴다.
  // 탭이 경로에 있어 지금 주소의 탭은 여기서 푼다(렌더의 tab 과 같은 규칙) — 밖에서 돌아온 초점을 거르는 데 쓴다(WD-1850)
  const liveTab = () => {
    const live = liveOntologyAddress(location, window.location);
    if (live === null) return null;
    return /\/model\/?$/.test(live.pathname) ? 'schema' : 'instance';
  };
  const { onListKeyDown: handleTabListKeyDown, tabReselectProps } = useTabReselect<'instance' | 'schema'>(
    setTab,
    undefined,
    liveTab,
  );
  // 타입 필터 상태 — null = 전체, 빈 Set = 0개 선택(아무 타입도 보이지 않음), 그 외 = 부분 선택.
  // WD-1641: 예전엔 빈 Set 이 「전체」라 마지막 칩을 끄면 전체로 튀어 0개를 고를 수 없었다 — 「전체」를 null 로 나눈다.
  const [activeTypes, setActiveTypes] = useState<Set<string> | null>(null);
  // 좁은 화면 필터 배너(WD-1642)의 보이는 이름·title 이 같은 문자열을 쓰도록 한 번만 만든다(null=전체면 배너가 없어 빈 문자열)
  const activeTypeNames = activeTypes ? [...activeTypes].join(', ') : '';
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<GraphNode | null>(null);
  // 관계 클릭으로 옮길 때마다 오르는 이동 순번 — 같은 키 재이동도 effect 가 다시 돌게 한다(WD-1398).
  // 옮길 노드 키(WD-1748)는 선택과 따로 둔다: 좁은 화면은 모달을 닫아 선택이 비어도 그 노드로 옮겨야 한다.
  // 둘을 한 상태로 묶어, 순번만 오르고 옛 키가 남아 엉뚱한 노드로 가는 일이 없게 한다.
  const [focus, setFocus] = useState<{ key: string | null; seq: number }>({ key: null, seq: 0 });
  const requestFocus = (key: string) => setFocus((f) => ({ key, seq: f.seq + 1 }));
  // 목록·캔버스에서 노드를 열 때마다 오르는 순번 — 이미 보이는 노드를 다시 열어도 인스펙터가 닫을 때 돌아갈 자리를 갱신하게 한다(WD-1732).
  const [openSeq, setOpenSeq] = useState(0);
  const openNode = useCallback((n: GraphNode) => {
    setSelected(n);
    setOpenSeq((seq) => seq + 1);
  }, []);
  const [filterCollapsed, setFilterCollapsed] = useState(false); // 좌측 타입 필터 패널 접기
  // WD-1697: 지식 모델 캔버스(SchemaGraph)에 내려 줄 검색어 — 읽기 모드는 타입 필터 패널의 「타입 검색」, 편집 모드는
  // 아웃라인의 「타입 검색」·「관계 검색」이 채운다. 입력을 가진 컴포넌트가 사라지면 그쪽 cleanup 이 ''로 되돌린다.
  const [modelTypeSearch, setModelTypeSearch] = useState('');
  const [modelRelationSearch, setModelRelationSearch] = useState('');
  // 아웃라인 콜백 — 렌더마다 새 참조면 아웃라인의 cleanup·effect 가 매번 돌아 비웠다 다시 채우므로 고정한다.
  const handleOutlineSearchChange = useCallback((s: { type: string; relation: string }) => {
    setModelTypeSearch(s.type);
    setModelRelationSearch(s.relation);
  }, []);
  const [grouped, setGrouped] = useState(false); // 타입 묶기(compound 번들)
  // 편집기에서 선택된 요소(타입/관계) — 아웃라인 클릭과 캔버스 클릭이 이 하나의 state를 공유해 동기화된다.
  const [modelSelected, setModelSelected] = useState<SchemaGraphSelection | null>(null);
  // WD-1680: 읽기 모드에서 상세 패널로 보고 있는 타입 id. 편집 선택(modelSelected)과 섞지 않는다.
  // 이름이 아니라 id 로 들어 타입 이름이 바뀌어도 따라가고, 스키마에서 사라지면 아래 readEntity 가 null 이 돼 저절로 닫힌다.
  const [readSelectedTypeId, setReadSelectedTypeId] = useState<number | null>(null);
  // WD-1738: 타입을 연 횟수. 이미 열린 타입을 다시 열면 id 가 그대로라, 패널이 「다시 열었다」를 이 번호로 안다.
  const [readOpenSeq, setReadOpenSeq] = useState(0);
  // WD-1376: 삭제 응답은 비동기라 그 시점의 "현재 선택"을 알아야 한다 — 확인 누른 렌더에 잡아 둔
  // modelSelected 클로저와 비교하면 그 사이에 고른 다른 요소의 선택까지 지운다(WD-1355 와 같은 기준을
  // 캔버스 경로에도 적용).
  // (리뷰 후속 ①·④) 렌더마다 ref 에 대입하면 버려진 렌더(동시성 렌더에서 확정되지 않은 렌더)의 값이
  // ref 에 남아, React 밖 이벤트(cytoscape tap)의 갱신이 반영되기 전에 삭제 응답이 오면 옛 선택으로
  // 판정한다. 그래서 ref 는 setModelSelected 를 부르는 모든 곳을 applyModelSelection 하나로 통일해
  // 상태와 같은 값으로 같이 쓴다. 렌더 단계에서 대입하는 유일한 곳은 아래 온톨로지 교체 리셋
  // (effectiveOntologyId 가 바뀐 그 순간)인데, 거기서는 렌더의 state 를 ref 로 옮기는 것이 아니라 prop
  // 변화를 봤을 때 "선택을 푼다"는 값을 명시적으로 쓰므로 ①·④ 의 버려진 렌더 값 오염과는 무관하다.
  const modelSelectedRef = useRef<SchemaGraphSelection | null>(null);
  // 선택을 바꾸는 유일한 통로 — ref 와 state 를 항상 한 값으로 쓴다(WD-1376 리뷰 후속 ①·④).
  const applyModelSelection = useCallback((next: SchemaGraphSelection | null) => {
    modelSelectedRef.current = next;
    setModelSelected(next);
  }, []);
  // "새 관계 만들기" 폼이 열려 있는지(Task 5) — 새 관계는 끝점(주어/목적어)을 생성 시점에 정해야 해서
  // 기존 요소를 지목하는 modelSelected(항상 실존하는 id)와 같은 모델에 담을 수 없다. ModelOutline의
  // "관계 추가" 버튼이 이 state를 켠다.
  const [creatingRelation, setCreatingRelation] = useState(false);
  // "새 타입 만들기" 폼이 열려 있는지(S2 Task 6 백로그, Task 5 리뷰 M-8 이관) — creatingRelation과
  // 대칭. 전체 문서 모달이 유일한 엔티티 타입 생성 경로였는데, 그 모달을 지우면서 이 상태가 그
  // 자리를 대체한다.
  const [creatingEntity, setCreatingEntity] = useState(false);
  // 좁은 본문(지식 모델 본문 컨테이너 폭 856px 미만)에서 목록(ModelOutline)이 펼쳐져 있는지(WD-130).
  // 넓은 본문에서는 목록이 항상 펼쳐져 있어 이 값은 화면에 아무 영향이 없다 — 그래서 본문 폭을 JS로
  // 재지 않고도, 편집 패널에 내용이 생기는 모든 경로(요소 선택·생성 폼 열기)에서 무조건 false로 되돌려
  // "좁을 때는 목록과 편집 패널 중 하나만" 규칙을 지킨다(좁을 때 둘 다 펼치면 캔버스 280px이 안 남는다).
  const [outlineExpanded, setOutlineExpanded] = useState(false);
  // 캔버스 Delete 키로 요청된 엔티티 타입 삭제 확인(S3 Task 4) — EntityInspector가 이미 같은
  // DeleteTypeConfirm을 트리거 버튼(entity-delete-trigger)으로 여는 인스턴스를 갖고 있지만, 그 트리거는
  // 편집 패널이 닫혀 있거나(선택·생성 폼이 있을 때만 붙는다 — WD-130·WD-1961)
  // 생성 폼 등 다른 내용을 보여주는 중일 수 있어 캔버스 요청이 그 트리거에 기댈 수 없다 — controlled open(entity id 자체를 상태로 둔다)의
  // 별도 인스턴스를 둔다.
  const [canvasDeleteEntityId, setCanvasDeleteEntityId] = useState<number | null>(null);
  // 캔버스/아웃라인 Delete 키로 요청된 관계 삭제 확인(#420) — RelationInspector의 "관계 삭제" 버튼도
  // 같은 DeleteConfirmDialog(범용)를 트리거 기반으로 이미 갖고 있지만(#419), 그 트리거 역시 인스펙터
  // pane이 숨겨지거나 다른 내용을 보여주는 중일 수 있어 캔버스/아웃라인 요청이 기댈 수 없다 —
  // canvasDeleteEntityId와 대칭인 controlled open 인스턴스를 별도로 둔다.
  const [canvasDeleteRelationId, setCanvasDeleteRelationId] = useState<number | null>(null);
  // (#484) 지식 모델 3-pane 인스펙터(아웃라인 도메인명 + 타입/관계 인스펙터의 자동저장 필드)에
  // useUnsavedChangesGuard를 연결한다. 파이프라인 에디터 등 이슈 #86에서 도입된 다른 5개 편집기와
  // 동일한 패턴(SettingsPage의 useDirtyAggregator 재사용) — 필드별 draft!==committed(디바운스
  // 대기/PATCH in-flight 포함)를 'outline'/'entity'/'relation' 세 슬롯으로 OR-합산해, 자동저장이
  // 아직 서버에 반영되지 않은 상태로 사이드바 링크·뒤로가기·새로고침으로 이탈하면 확인 다이얼로그를
  // 띄운다. 각 인스펙터는 언마운트 시 자기 슬롯을 false로 되돌려(EntityInspector/RelationInspector/
  // ModelOutline 내부 cleanup) 선택 전환·생성 폼 전환 뒤에 유령 dirty가 남지 않는다.
  const { isAnyDirty: isModelEditorDirty, makeReporter: makeModelDirtyReporter } = useDirtyAggregator();
  const { dialog: unsavedChangesDialog } = useUnsavedChangesGuard(modelEditMode && isModelEditorDirty);

  // 지금 보고 있는 온톨로지 — 지식 모델(스키마) 탭뿐 아니라 그래프 탐색(인스턴스) 탭도 이 선택을
  // 공유한다(#677 후속). 그래야 "지식 모델처럼 온톨로지를 고를 수 있어야 한다"는 요구대로 두 탭이
  // 항상 같은 온톨로지 어휘(타입 필터)를 보여준다. 인스턴스 탭에서는 여기서 고른 온톨로지 id가
  // 그대로 그래프 조회의 스코프가 된다(아래 useOntologyGraph).
  //
  // WD-1692: 고른 온톨로지의 원천은 useState 가 아니라 주소 쿼리(?ontology=<id>)다 — 뒤로가기·새로고침·공유 링크에서도
  // 같은 온톨로지가 열리게 한다. 쿼리가 없거나 목록에 없는 id 면 사용자·테넌트별 기억값(localStorage)을, 그것도 없으면
  // 아래 기존 폴백(WD-1605 고정 → 첫 활성 → 첫 항목)을 쓴다. 우선순위 판단은 ontologySelection.ts 가 맡는다.
  const [searchParams] = useSearchParams();
  const { user: authUser, activeTenantId } = useAuth();
  const lastOntologyKey = lastOntologyStorageKey(authUser?.id, activeTenantId);
  const urlOntologyId = parseOntologyId(searchParams.get(ONTOLOGY_QUERY_KEY));
  // 주소의 id 가 지금 목록에 있는가(WD-1706) — 주소 정규화와 무효 요청 안내가 같은 판정을 쓰게 한 곳에서 계산한다
  const urlIdInList = urlOntologyId != null && (ontologies?.some((o) => o.id === urlOntologyId) ?? false);
  // 주소 쿼리 원문(WD-1706 리뷰 후속) — 숫자가 아닌 값(abc·-5·0)은 parse 가 null 이라 urlOntologyId 로는 「쿼리 있음」을 알 수 없다
  const rawOntologyParam = searchParams.get(ONTOLOGY_QUERY_KEY);
  // 지금 목록을 「없다」의 근거로 믿을 수 있는가 — 다시 받는 중(캐시의 옛 목록)·재조회 실패·오프라인 보류(paused)면
  // 화면에 남은 목록이 옛것일 수 있어, 그 목록만으로 「없는 id」를 단정하지 않는다(WD-1706 리뷰 후속 2).
  const ontologyListFresh = !isOntologyListFetching && !isOntologyListError && !isOntologyListPaused;
  // 주소 id 판정 — 'missing'(없음 확정)·'pending'(판정 보류)·null(쿼리 없음 또는 목록에 있음).
  // 숫자로 볼 수 없는 원문은 어떤 목록에도 있을 수 없으므로 목록 상태와 무관하게 바로 없음이다(WD-1706 리뷰 후속 1).
  const urlIdVerdict: 'missing' | 'pending' | null =
    rawOntologyParam == null || urlIdInList
      ? null
      : urlOntologyId == null || ontologyListFresh
        ? 'missing'
        : 'pending';
  // 렌더마다 읽는다 — 값이 작고, 다른 곳(이 화면의 선택·정규화)이 쓴 직후에도 최신 값을 보려면 캐시하지 않는 편이 단순하다
  const storedOntologyId = readLastOntologyId(lastOntologyKey);
  const selectedOntologyId = resolveOntologyId(ontologies, urlOntologyId, storedOntologyId);
  // 이 이동이 안내를 이어 가는 이동인가(주소 정규화가 쓴 폴백 주소·탭 전환) — 이동에 실린 표시 state 로 가른다(WD-1706 리뷰 후속).
  // 공유 ref 로 「정규화가 쓴 주소」를 기억하면 라우터 transition 으로 렌더가 합쳐질 때 사용자의 이동과 헷갈린다.
  // 실린 원문이 지금 떠 있는 안내와 같을 때만 이어 간다(WD-1706 수정 요청 1) — 뒤로가기로 옛 탭 전환 항목에 돌아오면
  // 그 항목이 실은 원문(그때의 안내)과 지금 안내(그 뒤 다른 링크가 띄움)가 달라 이어 가지 않고 지운다.
  const carriedNoticeRequest = (location.state as { ontologyNoticeCarry?: unknown } | null)?.ontologyNoticeCarry;
  const carriesOntologyNotice =
    typeof carriedNoticeRequest === 'string' && carriedNoticeRequest === invalidOntologyRequest;
  // 사용자가 직접 고를 때의 통로(콤보박스·새로 만들기·관리 창) — 주소를 replace 로 바꿔(뒤로가기 기록을 쌓지 않음)
  // 선택을 옮기고, 다음에 쿼리 없이 들어와도 이 온톨로지가 열리도록 기억값을 쓴다.
  // setSearchParams 는 렌더된 옛 경로로 옮겨 방금 누른 탭을 되돌리므로 쓰지 않는다(WD-1822).
  // 이미 다른 화면으로 떠났으면(떠난 뒤 늦게 끝난 온톨로지 생성) 끌고 돌아오지 않게 기억값만 쓴다 — 다음에 들어오면 그 온톨로지가 열린다.
  const setSelectedOntologyId = useCallback(
    (id: number) => {
      const live = liveOntologyAddress(location, window.location);
      if (live) navigate(withOntology(live, id), { replace: true });
      writeLastOntologyId(lastOntologyKey, id);
      // 직접 고른 선택은 무효 요청이 아니므로, 떠 있던 안내(WD-1706)를 함께 지운다
      setInvalidOntologyRequest(null);
      // 사용자가 직접 골랐으니 삭제 안내도 함께 지운다(WD-1715)
      setDeletedNotice(null);
    },
    [location, navigate, lastOntologyKey],
  );
  const [createOpen, setCreateOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  // WD-1652: 관리 창이 닫힐 때 초점을 돌려줄 온톨로지 선택 콤보박스.
  const ontologySelectRef = useRef<HTMLButtonElement>(null);
  // 선택 중이던 온톨로지가 관리 다이얼로그에서 삭제되면 목록에서 사라진다 — selectedOntologyId가
  // 죽은 id를 그대로 들고 있으면 useOntologyById가 계속 404를 내 캔버스가 GraphError로 굳는다.
  // setState+effect 대신 파생 계산으로 처리한다: 객체를 먼저 찾고 그 id를 파생시키면, 목록에 없는
  // selectedOntologyId(삭제됨/미선택)는 find가 자연히 undefined를 반환해 폴백(첫 활성/첫 항목)으로
  // 넘어간다 — 존재 여부를 별도로 추적할 필요가 없다.
  //
  // 직접 고르지 않아 폴백으로 보여 주는 온톨로지는 한 번 정해지면 ref 에 고정한다(WD-1605). 60초 폴링
  // 응답 앞쪽에 다른 세션이 만든 활성 온톨로지가 끼어들어도 "첫 활성"을 매번 다시 계산하면 보던
  // 온톨로지가 저절로 바뀌고 타입 선택이 풀린다. 고정한 id 가 목록에서 사라지면 다시 폴백한다.
  const fallbackOntologyIdRef = useRef<number | null>(null);
  // 직접 고른 온톨로지 — 아래 폴백 고정을 비울지도 이 값으로 정한다(같은 탐색을 두 번 하지 않게)
  const pickedOntology = ontologies?.find((o) => o.id === selectedOntologyId);
  const selectedOntology =
    pickedOntology ??
    ontologies?.find((o) => o.id === fallbackOntologyIdRef.current) ??
    ontologies?.find((o) => o.status === 'active') ??
    ontologies?.[0] ??
    null;
  // 직접 고른 id 로 찾지 못한 경우(미선택·삭제)에만 폴백 결과를 기록한다.
  // 직접 고른 id 로 찾았으면 고정을 비운다 — 그 온톨로지가 나중에 삭제되면 옛 폴백이 아니라 첫 활성으로 간다.
  // WD-1692: 선택이 주소 쿼리로 옮겨 가며 선택 변경이 라우터 전환(startTransition)으로 늦게 반영된다. 렌더 중에 ref 를
  // 쓰면, 확정되지 않고 버려진 전환 렌더(주소 반영 → 고정 비움)의 값이 남은 채 폴링 응답이 옛 주소로 다시 렌더해
  // 고정 없이 「첫 활성」으로 튄다. 그래서 확정된 렌더의 결과만 layout effect 에서 기록한다(매 커밋, 화면 그리기 전).
  const nextFallbackOntologyId = pickedOntology ? null : (selectedOntology?.id ?? null);
  useLayoutEffect(() => {
    fallbackOntologyIdRef.current = nextFallbackOntologyId;
  });
  const effectiveOntologyId = selectedOntology?.id ?? null;
  // 보던 온톨로지가 믿을 수 있는 새 목록에서 빠졌으면 안내를 띄운다(WD-1715) — 이 세션에서 지운 것은 빼고. 판정 뒤에 기억을 갱신한다:
  // 믿을 수 있는 목록이거나 사용자가 직접 고른 온톨로지면 지금 보여 주는 것으로 덮고(재조회 중에 고른 것도 놓치지 않게.
  // 진입 첫 판정엔 기억이 없어 WD-1706 무효 요청과 겹치지 않는다), 믿을 수 있는 목록이 0건이면 비운다.
  // 그 밖(fetch 중·실패·보류 목록의 폴백)에서는 기억을 유지한다.
  useEffect(() => {
    const gone = detectDeletedOntology(shownOntologyRef.current, ontologies, ontologyListFresh, lastOntologyKey);
    if (gone && !selfDeletedOntologyIds.includes(gone.id)) {
      setDeletedNotice({ domain: gone.domain, shownId: selectedOntology?.id ?? null });
    }
    if (selectedOntology && (ontologyListFresh || selectedOntology === pickedOntology)) {
      shownOntologyRef.current = { id: selectedOntology.id, domain: selectedOntology.domain, scope: lastOntologyKey };
      return;
    }
    if (ontologyListFresh && ontologies?.length === 0) shownOntologyRef.current = null;
  }, [ontologies, ontologyListFresh, lastOntologyKey, selectedOntology, pickedOntology, selfDeletedOntologyIds]);
  // 삭제 안내가 뜬 뒤 보여 주는 온톨로지가 안내를 띄울 때의 것과 달라지면 안내를 지운다(WD-1715 리뷰 후속 2) — 콤보 선택은
  // setSelectedOntologyId 가 지우지만, 주소 이동(앱 안 링크·뒤로가기)으로 다른 온톨로지를 고르면 「보고 있던 지식 모델이 삭제되어…」가 남았다.
  // 주소 정규화가 삭제된 id 를 폴백 id 로 고치는 것은 안내를 띄울 때 이미 보여 주던 온톨로지라 지우지 않는다.
  // 남은 온톨로지가 없을 때 띄운 안내(shownId null)는 다른 세션이 새로 만든 온톨로지가 폴링으로 보이면 지우지 않고 그것을
  // 기준으로 삼는다 — 사용자가 옮긴 것이 아니라 왜 다른 온톨로지가 보이는지 알려야 하기 때문이다.
  // 함수형 갱신이라 같은 커밋에서 위 판정 effect 가 새 안내를 세웠으면 그 새 안내를 기준으로 본다(새 안내를 바로 지우지 않게).
  useEffect(() => {
    setDeletedNotice((prev) => {
      if (prev == null || prev.shownId === effectiveOntologyId) return prev;
      if (prev.shownId == null) return effectiveOntologyId == null ? prev : { ...prev, shownId: effectiveOntologyId };
      return null;
    });
  }, [effectiveOntologyId]);
  // 주소 정규화(WD-1692) — 목록이 도착해 실제로 보여 줄 온톨로지가 정해지면 주소를 그 id 로 맞춘다(replace).
  // 쿼리 없음·숫자 아님·목록에 없는 id 를 폴백 id 로 고쳐, 이 주소를 복사·새로고침해도 같은 온톨로지가 열리게 한다.
  // 목록이 아직 없거나(로딩·실패) 비었으면 아무것도 하지 않는다 — 그때 고치면 유효한 주소·기억값을 잘못 지운다.
  // 기억값은 「사용자가 고른 것」만 담는다: 폴백을 보는 것만으로는 쓰지 않고, 기억된 id 가 목록에서 사라졌을 때만
  // (다른 세션의 삭제·폴링) 지금 보여 주는 id 로 덮는다 — 남겨 두면 다음 진입도 매번 같은 죽은 id 를 거쳐 폴백한다.
  // 목록은 사용자가 막 옮긴 직후(렌더는 아직 옛 주소)에 도착할 수 있다(WD-1822). 실제 주소가 다른 화면이거나 그 ontology
  // 원문이 렌더 값과 다르면 고치지 않는다 — 전환이 그려지면 location 이 바뀌어 이 effect 가 다시 본다.
  useEffect(() => {
    if (!ontologies || ontologies.length === 0 || effectiveOntologyId == null) return;
    // WD-1706: 주소의 id 가 지금 목록에 없어도 목록을 믿을 수 없으면(다시 받는 중·재조회 실패·오프라인 보류) 고치지 않고
    // 기다린다 — 캐시의 옛 목록에는 그 사이 다른 세션이 만든 온톨로지가 없을 수 있어, 여기서 고치면 공유받은 주소를 잃는다.
    if (urlIdVerdict === 'pending') return;
    if (urlOntologyId !== effectiveOntologyId) {
      const live = liveOntologyAddress(location, window.location);
      if (live && new URLSearchParams(live.search).get(ONTOLOGY_QUERY_KEY) === rawOntologyParam) {
        // 정규화가 쓴 주소임을 표시해 아래 안내 effect 가 이 이동으로 안내를 지우지 않게 한다(WD-1706).
        // 이어 갈 원문은 지금 고치는 주소의 원문이다 — 없는 id 라 고치면 같은 렌더의 안내 effect 가 그 원문으로 안내를 띄운다.
        // 그 밖(쿼리 없음 등)은 이어 갈 안내가 없다.
        navigate(withOntology(live, effectiveOntologyId), {
          replace: true,
          state: ontologyNoticeCarry(urlIdVerdict === 'missing' ? rawOntologyParam : null),
        });
      }
    }
    if (storedOntologyId != null && !ontologies.some((o) => o.id === storedOntologyId)) {
      writeLastOntologyId(lastOntologyKey, effectiveOntologyId);
    }
  }, [ontologies, urlIdVerdict, rawOntologyParam, effectiveOntologyId, urlOntologyId, storedOntologyId, lastOntologyKey, location, navigate]);

  // WD-1706: 주소에 목록에 없는 id 가 있으면(오타·삭제됨·숫자 아님) 폴백으로 다른 온톨로지를 보여 주기 전에
  // 그 사실을 알린다 — 조용한 대체로 공유·북마크 링크를 받은 사용자가 모르는 모델을 열지 않게 한다.
  // 위 주소 정규화 effect 가 주소를 폴백 id 로 고쳐 버리므로 무엇이 요청됐는지는 여기서 잡아 state 로 남긴다.
  // 목록이 오기 전엔 "목록에 없는지" 판단할 수 없으므로 로드 후에만 본다. 쿼리가 없는 진입은 알리지 않는다.
  //
  // 안내는 「사용자가 들고 온 주소(진입·뒤로가기 등 주소 이동)」에 대해서만 한 번 판정한다. 같은 주소 값에 대해
  // 목록이 다시 올 때(폴링·다른 세션/관리 창의 삭제)는 다시 보지 않는다 — 그때 주소의 id 가 목록에 없는 것은
  // 사용자가 요청해서가 아니라 선택 중이던 온톨로지가 사라져서이므로 안내하면 거짓이다. 판정한 값은 evaluatedRawRef 에 둔다.
  // 판정 기록은 「주소 이동(location.key) + 원문」으로 적는다 — 앱 안 링크로 같은 ?ontology=1 로 다시 이동해도
  // 새 이동이므로 다시 판정해 옛 안내를 지운다(WD-1706 리뷰 후속 3). 폴링은 이동이 아니라 key 가 그대로다.
  // 정규화 effect 가 쓴 폴백 주소와 탭 전환은 사용자가 다른 온톨로지를 요청한 것이 아니므로(carriesOntologyNotice) 안내를 지우지 않는다.
  const evaluatedRawRef = useRef<string | null>(null);
  useEffect(() => {
    const raw = rawOntologyParam;
    if (raw == null) {
      evaluatedRawRef.current = null;
      setInvalidOntologyRequest(null);
      return;
    }
    if (!ontologies || ontologies.length === 0) return;
    const evaluationKey = `${location.key}|${raw}`;
    if (evaluatedRawRef.current === evaluationKey) return; // 이미 판정한 이동 — 목록 갱신만으로는 다시 판정하지 않는다
    // 「없다」는 믿을 수 있는 목록으로만 단정한다(urlIdVerdict) — 캐시의 옛 목록에는 방금 만들어진 온톨로지가 없을 수 있다.
    // 보류면 판정을 미루고(판정한 값으로 적지 않는다) 새 목록이 오거나 연결되면 이 effect 가 다시 본다.
    // 다만 새 이동이면 옛 요청을 말하는 안내는 먼저 지운다(WD-1706 수정 요청 2) — 판정을 미루는 동안 주소는 새 값인데
    // 안내는 옛 원문을 말하면 틀린 안내다. 안내를 이어 가는 이동(탭 전환)이면 그대로 둔다.
    if (urlIdVerdict === 'pending') {
      if (!carriesOntologyNotice) setInvalidOntologyRequest(null);
      return;
    }
    evaluatedRawRef.current = evaluationKey;
    if (urlIdVerdict === 'missing') {
      setInvalidOntologyRequest(raw);
      return;
    }
    if (carriesOntologyNotice) return; // 정규화가 쓴 폴백 주소·탭 전환 — 떠 있는 안내(원래 요청)를 유지한다
    // 사용자가 유효한 id 로 이동했다(앱 안 링크·뒤로가기 등) — 옛 요청을 말하는 안내는 지운다.
    setInvalidOntologyRequest(null);
  }, [rawOntologyParam, location.key, carriesOntologyNotice, ontologies, urlIdVerdict]);

  // 인스턴스 그래프(Neo4j 적재분) — 선택된 온톨로지로 **서버가** 좁혀 내려준다. 그래서 이 훅 호출은
  // effectiveOntologyId 아래에 있어야 한다. 스코프를 서버로 옮긴 근거는 OntologyService.getGraph 참고.
  // 타입 삭제·이름 바꾸기는 서버가 적재 노드도 지우거나 고치므로 그 뮤테이션이 이 키를 무효화한다(WD-1646, useOntologyElement).
  // 그 밖의 요소 편집(속성·관계 등)은 적재 노드를 다시 쓰지 않는다. 이 결과는 타입 삭제 확인 창의 노드 수 안내에도 쓰인다.
  // 폴링은 하지 않고, 다른 세션의 타입 이름 변경은 useGraphSchemaResync 가 어긋남을 보고 다시 받는다(WD-1700).
  const queryClient = useQueryClient();
  const {
    data: graph,
    isLoading: isGraphLoading,
    isFetching: isGraphFetching,
    isError: isGraphError,
    isPaused: isGraphPaused,
    error: graphError,
    dataUpdatedAt: graphDataUpdatedAt,
    refetch: refetchGraph,
  } = useOntologyGraph(effectiveOntologyId, tab === 'instance' ? EXPLORE_GRAPH_OPTIONS : undefined);
  // 다시 해도 같은 실패(403 등)로 조회가 거절된 상태 — 일시 오류(5xx·네트워크)는 해당하지 않는다(WD-1700).
  const graphDenied = isGraphError && !isRetryableLoadError(graphError);
  // 받은 그래프 없이 실제 오프라인으로 보류됐는지(WD-1704) — 캐시된 그래프가 있으면 false 라 보던 그래프를 유지한다.
  // 온라인인데 paused(탭 숨김)면 false 라 기존 스켈레톤을 그대로 쓴다.
  const { offline: graphOffline } = useOfflinePaused({ data: graph, isPaused: isGraphPaused });
  // 삭제 확인 창의 적재 건수(타입 노드 수·관계 간선 수)용 그래프(WD-1674). 관계 삭제·이름 변경 직후처럼 무효화돼
  // 다시 받는 중에는 캐시가 옛 이름·옛 간선을 그대로 들고 있어 0 으로 세어 경고가 사라질 수 있다 — 그 사이는
  // 「모름」(undefined → 「확인하지 못했습니다」 안내)으로 두어 파괴 작업 앞에서 안전한 쪽으로 보인다.
  const countGraph = isGraphFetching ? undefined : graph;

  const {
    data: selectedSchema,
    isError: isSelectedSchemaError,
    error: selectedSchemaError,
    isPaused: isSchemaPaused,
    refetch: refetchSelectedSchema,
  } = useOntologyById(effectiveOntologyId, ontologySyncOptions);
  // 지금 온톨로지의 그래프·스키마 조회가 404 면 다른 세션이 지웠을 수 있다 — 폴링 주기를 기다리지 않고
  // 목록을 바로 다시 받아 삭제 여부를 확인한다(WD-1715). 같은 온톨로지에서는 한 번만 부른다 — 목록에 남아 있는데도 404 가
  // 이어지면(서버 불일치) 재시도·폴링마다 목록을 다시 받지 않게. 404 가 아닌 오류(500·403 등)는 삭제 신호가 아니므로 부르지 않는다.
  // 스키마 편집 중(schemaSyncPaused)에는 재조회가 멈추므로 기록도 하지 않는다 — 기록하면 편집을 끝낸 뒤 같은 온톨로지에서
  // 즉시 재확인이 다시 일어나지 않고 60초 폴링까지 늦어진다. 의존성에 넣어 편집이 끝나면 다시 본다(WD-1715 리뷰 후속 1).
  const notFoundRefetchedIdRef = useRef<number | null>(null);
  useEffect(() => {
    const notFound = [graphError, selectedSchemaError].some(isNotFoundError);
    if (!notFound || schemaSyncPaused || effectiveOntologyId == null || notFoundRefetchedIdRef.current === effectiveOntologyId) return;
    notFoundRefetchedIdRef.current = effectiveOntologyId;
    refetchOntologyListForDeletion();
  }, [graphError, selectedSchemaError, effectiveOntologyId, schemaSyncPaused, refetchOntologyListForDeletion]);
  // 스키마 조회가 오프라인으로 보류됐는지(WD-1705) — 받은 스키마 없이 paused 인 쿼리는 isLoading·isError
  // 어느 쪽도 아니라 아래 삼항에서 !selectedSchema 로 떨어져 끝없는 스켈레톤(GraphLoading)을 그린다.
  // 캐시된 스키마가 있으면 false 라 보던 스키마를, 온라인인데 멈춤(탭 숨김)이면 false 라 기존 스켈레톤을 그대로 쓴다.
  const { offline: schemaOffline } = useOfflinePaused({ data: selectedSchema, isPaused: isSchemaPaused });
  // 스키마 조회가 일시 오류로 끝난 뒤 오프라인이 됐는지(WD-1705 리뷰 후속) — 「다시 시도」는 눌러도 보류만 되므로 연결 대기로 보인다.
  // 받은 스키마가 없을 때만(재연결 때 TanStack 이 다시 조회한다), 다시 해도 같은 오류(404 등)는 빼고 기존 오류 안내를 둔다.
  const schemaErrorOffline =
    isSelectedSchemaError && !isOnline && selectedSchema === undefined && isRetryableLoadError(selectedSchemaError);
  // 스키마를 기다리는 중 — 캐시 없는 오프라인 보류 또는 오류 뒤 오프라인.
  const schemaPending = schemaOffline || schemaErrorOffline;

  // 다른 세션이 타입 이름을 바꾸면 칩(스키마)과 노드 타입(그래프)이 갈라지므로 다시 받는다(WD-1700).
  // 로딩 중은 「모름」이어야 하므로 [] 폴백(filterEntities)이나 countGraph(재조회마다 undefined)가 아니라 원본을 넘긴다.
  useGraphSchemaResync({
    ontologyId: effectiveOntologyId,
    entities: selectedSchema?.entities,
    nodes: graph?.nodes,
    paused: schemaSyncPaused,
    refetchGraph: ({ fresh }) => {
      // 받은 데이터 없이 거절된 상태(읽기 제한 등)에서 다시 받으면 조회가 pending 으로 돌아가 안내 위에 스켈레톤·컨트롤이 번쩍인다.
      if (!graph && graphDenied) return;
      // 이름 변경 직후에는 변경 전에 시작한 요청에 합류하면 옛 이름을 받고 끝나므로 버린다. refetch 의 cancelRefetch 는 받은 데이터가
      // 없으면(첫 로드 중) 합류해 버려서 cancelQueries 를 쓴다.
      // 단, 이 세션의 뮤테이션이 이미 무효화해 다시 받는 중이면 그 요청은 변경 뒤에 출발했으므로 합류한다(수 MB 를 두 번 받지 않는다).
      // 받은 데이터가 없을 때의 무효화는 옛 요청에 합류하고, 실패한 조회도 무효화 표시를 남기므로 status 가 success 일 때만 믿는다.
      if (fresh) {
        const graphKey = ontologyGraphKey(effectiveOntologyId);
        const state = queryClient.getQueryState(graphKey);
        const refetchingAfterChange = state?.status === 'success' && state.isInvalidated;
        if (!refetchingAfterChange) void queryClient.cancelQueries({ queryKey: graphKey, exact: true });
      }
      // 그래프는 수 MB 이고 HTTP 요청은 중단되지 않아, 그 밖의 재시도는 cancelRefetch 를 꺼서 진행 중인 느린 요청에 합류한다.
      void refetchGraph({ cancelRefetch: false });
    },
    refetchSchema: () => {
      if (!schemaSyncPaused) void refetchSelectedSchema();
    },
  });

  // 지식 모델 → 그래프 탐색으로 탭을 바꾸면 그래프를 다시 받는다(WD-1691 리뷰 후속). 탭만 바뀌면 같은 쿼리라 staleTime 0 옵션이
  // 들어와도 TanStack 이 다시 받지 않아, 지식 모델 탭에서 5분 캐시로 받아 둔 낡은 그래프를 그대로 보인다.
  // 처음 그린 탭(마운트)은 쿼리 마운트가 받으므로 「바뀐 때」만 본다. 캐시는 그대로 보이고(스켈레톤 없음) 진행 중인 요청에는 합류한다.
  // 단, 받은 지 30초 안이고 마지막 조회가 성공했으며 무효화(승인 등)되지 않은 그래프는 다시 받지 않는다(WD-1741).
  // 스키마가 바뀐 직후에 받은 그래프는 서버 반영 전의 것일 수 있어 예외다(GRAPH_SYNC_SETTLE_MS).
  // graph·graphDenied 가 바뀔 때도 effect 가 돌지만, 탭 기억값을 맨 앞에서 갱신하므로 실제 탭 전환에서만 다시 받는다 —
  // 기억값 갱신을 아래 이른 반환 뒤로 옮기면 그래프가 바뀔 때마다 수 MB 를 다시 받는 고리가 생긴다.
  const schemaVersion = selectedSchema?.schemaVersion;
  // 탭 전환 때 「방금 받았다」고 보고 재조회를 건너뛴 온톨로지 — 뒤늦게 그 온톨로지의 스키마 변경이 도착하면 그때 받는다.
  // 불리언이면 탭을 둔 채 온톨로지를 바꿨을 때 건너뛴 적 없는 그래프까지 다시 받으므로 id 로 기억한다(WD-1741 리뷰 후속).
  const graphRefetchSkippedRef = useRef<number | null>(null);
  // 스키마 버전이 바뀐 시각을 적는다(내 편집·다른 세션 편집 모두). 아래 탭 전환 effect 보다 먼저 선언해 먼저 돈다.
  // 수정 모드에서는 스키마 폴링이 멈춰 있어, 다른 세션의 변경은 그래프 탐색으로 바꾼 뒤에야 올 수 있다 — 건너뛴 재조회를 그때 한다.
  useEffect(() => {
    // 다른 온톨로지로 옮기면 건너뛴 기록은 끝난다 — 돌아올 때는 쿼리가 새로 붙으며 그래프를 다시 받는다.
    if (graphRefetchSkippedRef.current !== effectiveOntologyId) graphRefetchSkippedRef.current = null;
    if (schemaVersion === undefined || effectiveOntologyId == null) return;
    if (!noteSchemaVersion(queryClient, effectiveOntologyId, schemaVersion)) return;
    if (tab !== 'instance' || graphRefetchSkippedRef.current === null) return;
    graphRefetchSkippedRef.current = null;
    // 받은 데이터 없이 거절된 상태(읽기 제한 등)는 다시 받지 않는다 — 아래 탭 전환 재조회와 같은 까닭. 건너뛴 기록은 그래프를
    // 받은 온톨로지에만 남으므로 지금은 닿지 않는 방어 조건이다.
    if (!graph && graphDenied) return;
    void refetchGraph({ cancelRefetch: false });
  }, [tab, effectiveOntologyId, schemaVersion, graph, graphDenied, refetchGraph, queryClient]);
  const graphPrevTabRef = useRef(tab);
  useEffect(() => {
    const prevTab = graphPrevTabRef.current;
    graphPrevTabRef.current = tab;
    if (tab !== 'instance' || prevTab === 'instance') return;
    graphRefetchSkippedRef.current = null;
    // refetch 는 enabled(온톨로지 있음)를 무시하므로 고른 온톨로지가 없으면(목록 없음·로딩·실패) 묻지 않는다 — /ontology/null/graph 방지.
    if (effectiveOntologyId == null) return;
    // 받은 데이터 없이 거절된 상태(읽기 제한 등)는 다시 받아도 같은 답이고, pending 으로 돌아가 안내 위에 스켈레톤이 번쩍인다.
    if (!graph && graphDenied) return;
    // 방금 받은 그래프는 그대로 쓴다(WD-1741). 신선도는 전환 순간의 캐시 상태로 판단한다 —
    // 직전 재조회가 실패했으면 status 가 error, 무효화됐으면 isInvalidated 라 30초 안이어도 다시 받는다.
    const state = queryClient.getQueryState(ontologyGraphKey(effectiveOntologyId));
    const settled = (state?.dataUpdatedAt ?? 0) - schemaChangedAt(queryClient, effectiveOntologyId) >= GRAPH_SYNC_SETTLE_MS;
    if (state?.status === 'success' && !state.isInvalidated && settled && Date.now() - state.dataUpdatedAt < TAB_SWITCH_GRAPH_FRESH_MS) {
      graphRefetchSkippedRef.current = effectiveOntologyId;
      return;
    }
    void refetchGraph({ cancelRefetch: false });
  }, [tab, effectiveOntologyId, graph, graphDenied, refetchGraph, queryClient]);

  // 편집 가능 여부 — 편집 버튼과 빈 상태 CTA가 동일 조건을 각각 조합하던 것을 하나로 합쳤다.
  // archived는 서버가 409로 거부하므로 애초에 진입점을 보여주지 않는다. 모드 토글도 같은 조건을 재사용한다.
  const canEdit = canWriteOntology && selectedOntology?.status !== 'archived';
  // 보관(archived) 전이로 편집기가 닫히면 토글도 꺼서, 폴링 정지 조건(스키마 탭 + 수정 모드)을 편집기 표시와 맞춘다.
  // 안 그러면 편집기는 닫혔는데 토글이 켜진 채라 폴링이 영영 멈춘다(WD-1605). 권한 조회가 잠깐 비어 canEdit 이
  // 한 번 거짓이 되는 경우엔 끄지 않는다 — 수정 모드와 저장 안 한 초안이 날아가면 안 되므로 archived 일 때만 끈다.
  if (modelEditMode && selectedOntology?.status === 'archived') setModelEditMode(false);

  // 요소 단위 편집 뮤테이션(Task 1) — 이 훅은 OntologyPage에서 "단 한 번만" 호출하고 반환 객체
  // 전체를 인스펙터(Task 4/5)에 prop으로 내려준다. 인스펙터가 이 훅을 다시 호출하면 saveState가
  // 인스턴스마다 갈라져, 실제 뮤테이션은 인스펙터 쪽에서 일어나는데 이 saveState를 구독하는 툴바의
  // SaveStatusChip은 영원히 idle에 머문다 — 자동 저장이 조용히 침묵한 것처럼 보인다(Task 3 리뷰
  // IMP-1). effectiveOntologyId가 아직 null인 순간(목록 로딩 중)에도 훅 호출 자체는 규칙상 항상
  // 실행되어야 하므로 더미 id(-1)를 넣는다 — canEdit이 selectedOntology 존재를 전제하므로 실제
  // 저장 버튼/인스펙터는 그 시점엔 어차피 렌더되지 않아 무해하다.
  const elementMutations = useOntologyElementMutations(effectiveOntologyId ?? -1);
  // 캔버스 이름 입력 — 열려 있을 때만 값이 있다(WD-1734).
  const renameInputRef = useRef<HTMLInputElement>(null);
  const { saveState, retry, canRetry } = elementMutations;
  // WD-1671: 충돌 창의 대상 이름. 창이 닫히는 애니메이션 동안 editConflict 가 이미 null 이라 라벨이 비면 문구가 깜빡이므로
  // 마지막으로 열린 충돌의 라벨을 렌더 중 파생 state 로 들고 있는다(React 공식 「이전 렌더 정보」 패턴).
  // 초기값은 창이 한 번도 열리지 않았을 때 쓰이지 않는 자리값이다 — open=false 라 보이지 않고, 열릴 때는 같은 렌더에서 실제 라벨로 바뀐다.
  const [conflictLabel, setConflictLabel] = useState('엔티티 타입');
  if (elementMutations.editConflict && elementMutations.editConflict.label !== conflictLabel) {
    setConflictLabel(elementMutations.editConflict.label);
  }
  // 생성 제출 가드는 응답별 토큰 스레딩으로 — 래퍼 없이 자식에 elementMutations 를 그대로 넘기고,
  // 제출 토큰은 onSubmitStart(beginSubmit 계열)로 잡아 폼 → onCreated 경로를 되돌려 받는다.
  // 공용 자격 대신 제출마다 카운터를 올려 그 값을 토큰으로 주므로, 뒤 제출이 앞 응답의 통과를
  // 대신할 수 없다(WD-1420).
  // 3-pane 요소 편집기가 실제로 보여야 하는지 — 스키마 탭 + 토글 켜짐 + 권한까지 모두 갖춰야 한다.
  // canEdit이 꺼지면(예: 관리 다이얼로그에서 archived로 전이) 토글 state와 무관하게 즉시 닫혀야 하므로
  // modelEditMode를 곱해 파생시킨다(별도 effect로 끄는 대신).
  // 편집기는 목록 게이트로 닫지 않는다 — 편집 중 목록 배경 재조회가 실패해도 캐시에 남은 selectedSchema 로 편집기가
  // 유지되어 저장 대기 초안을 잃지 않게 한다. 첫 진입 게이트(로딩·오류·403·없음)에선 selectedSchema 가 없어 원래 들어갈 수 없다(WD-915).
  const showEditor = tab === 'schema' && modelEditMode && canEdit;
  // 목록 게이트(목록 오류·403·로딩·지식 모델 없음)의 단일 판정 — 두 탭 공통이며 renderOntologyListGate 도 이 값이 거짓이면 null 을 준다.
  const ontologyListGated =
    isOntologyListError || isOntologyListLoading || effectiveOntologyId == null;
  // 그래프 탐색 탭이 읽기 제한(WD-28) 상태인가 — 한 번만 계산해 본문·툴바·좌측 패널이 같은 판정을 쓴다.
  // 제한 상태에선 그래프가 없어 이름 검색·타입 묶기·타입 필터가 죽은 컨트롤이 되고, 색색의 타입 목록이
  // "표시할 수 없습니다" 옆에 있으면 필터만 바꾸면 보일 것처럼 읽힌다(디자인 검토 M-2) — 숨긴다.
  // 온톨로지 선택기는 제한에서 벗어나는 유일한 출구라 유지한다. 인스턴스 탭 전용 판정이다.
  // 그래프 읽기 거절 기억(WD-1700) — TanStack 은 조회가 실패해도 옛 데이터를 남기고 error 에는 마지막 것만 담는다. 그래서 403 뒤의
  // 재시도(자동·「다시 시도」)가 5xx·네트워크로 끝나면 마지막 오류만으로는 숨긴 그래프가 되살아난다. 다시 해도 같은 실패가 났을 때의
  // dataUpdatedAt 을 온톨로지별로 적어 두고, 조회가 성공해 그 값이 바뀔 때까지 숨긴다. 화면을 떠났다 돌아와도 캐시가 남아 있으므로
  // 컴포넌트 상태가 아니라 쿼리 캐시와 수명이 같은 곳에 적는다(graphDenialMemory). 지식 모델 탭에서 난 거절도 기억한다.
  // 받아 둔 데이터가 있을 때만 적는다 — 없으면 되살아날 것이 없다.
  if (effectiveOntologyId != null && graph && graphDenied) {
    rememberGraphDenial(queryClient, effectiveOntologyId, {
      dataUpdatedAt: graphDataUpdatedAt,
      restricted: isGraphReadRestricted(graphError),
    });
  }
  const graphDenial =
    effectiveOntologyId == null ? undefined : recallGraphDenial(queryClient, effectiveOntologyId, graphDataUpdatedAt);
  const graphRestricted = tab === 'instance' && (isGraphReadRestricted(graphError) || !!graphDenial?.restricted);

  // 표 데이터 변경의 그래프 반영 상태(WD-1834) — 그래프를 보일 수 있는 그래프 탐색 탭에서만 묻고 보인다.
  const graphSyncEnabled = tab === 'instance' && !ontologyListGated && !graphRestricted;
  const graphSyncs = useGraphSyncs(effectiveOntologyId, { enabled: graphSyncEnabled });
  const retryGraphSyncs = useRetryGraphSyncs(effectiveOntologyId);
  useGraphSyncRefresh({
    ontologyId: effectiveOntologyId,
    // 캐시에 남은 옛 상태를 기준으로 삼으면 진입 때 그래프를 두 번 받으므로, 이 화면에서 새로 받은 것만 넘긴다
    // (조회가 실패하면 data 는 옛 상태로 남는다).
    // 다른 탭에서는 보이지 않는 그래프를 받지 않게 넘기지 않는다.
    syncs: graphSyncEnabled && graphSyncs.isFetchedAfterMount && !graphSyncs.isError ? (graphSyncs.data ?? undefined) : undefined,
    syncsUpdatedAt: graphSyncs.dataUpdatedAt,
    graphUpdatedAt: graphDataUpdatedAt,
    graphRequestedAt: effectiveOntologyId == null ? 0 : graphRequestedAt(queryClient, effectiveOntologyId, graphDataUpdatedAt),
    graphFetching: isGraphFetching,
    // 보일 그래프가 없으면 되풀이하지 않는다 — 다시 받을 때마다 오류 안내가 스켈레톤으로 바뀌어 번쩍인다(「다시 시도」 단추가 있다).
    canRetry: !!graph && !graphDenied,
    refetchGraph: () => {
      // 받은 데이터 없이 거절된 상태는 다시 받아도 같은 답이고, 안내 위에 스켈레톤이 번쩍인다.
      if (!graph && graphDenied) return;
      void refetchGraph({ cancelRefetch: false });
    },
  });

  // 목록 게이트가 "끝난" 상태(오류·403·지식 모델 없음) — 그래프가 없어 컨트롤을 완전히 숨긴다(WD-894·WD-915).
  // 로딩 중에도 effectiveOntologyId 는 null 이라서 "없음"으로 보이지만, 그건 아직 끝나지 않은 게이트다 —
  // 여기에 로딩까지 집어넣으면 아래 reservingControlSpace 가 영원히 거짓이 되어 자리를 못 잡는다(WD-1041).
  // 목록을 아직 받지 못한 기다림 — 로딩, 또는 캐시 없이 오프라인으로 보류된 조회(WD-1705).
  // 오프라인 보류도 확정 상태가 아니라 기다림이다 — 연결되면 자동 재조회로 돌아오므로 컨트롤을 영구히 숨기지 않고
  // 로딩과 같이 자리만 지킨다(빈 필터 패널·검색이 연결 대기 안내 옆에 살아 있으면 두 상태가 한 화면에 섞인다).
  // 오류 뒤 오프라인(listErrorOffline)도 연결되면 다시 불러오는 기다림이라 확정(오류)이 아니라 대기로 센다(리뷰 후속).
  const ontologyListPending = isOntologyListLoading || ontologyListOffline || listErrorOffline;
  const ontologyListSettled =
    (isOntologyListError && !listErrorOffline) || (!ontologyListPending && effectiveOntologyId == null);
  // 그래프가 없어 눌려도 반응 없는 컨트롤(이름 검색·타입 묶기·타입 필터·접기 토글)을 숨기는 판정.
  // 로딩은 여기서 뺀다 — 로딩은 "숨김"이 아니라 "자리 유지"다(WD-1041): 로딩 중 토글·패널이 없었다가
  // 응답과 함께 생기면 토글 등장이 제목을, 패널 등장이 그래프 영역을 밀어 진입 레이아웃 시프트가 났다.
  // 사유: 목록 게이트의 확정 상태(두 탭, WD-894·WD-915) / 인스턴스 탭의 읽기 제한·조회 실패(WD-870, 재시도 중 isError 가 유지되는 동안도 숨김) / 인스턴스 탭의 그래프 0건(WD-1354).
  // 본문 분기(renderInstanceTab)는 제한/오류를 계속 구분하므로 graphRestricted 는 그대로 두고 컨트롤 숨김 판정에만 이 값을 쓴다.
  // 적재 그래프 0건 — 응답이 온 뒤(graph 존재)에만 판정해 로딩 중 깜빡임을 막는다.
  // 원본 graph.nodes 기준이라 검색·필터로 걸러진 0건(WD-1127)과는 무관하다.
  const graphEmpty = tab === 'instance' && !!graph && graph.nodes.length === 0;
  // 그래프를 보여 줄 수 없는 조회 실패(WD-1700). 자동 재조회가 일시 오류(5xx·네트워크)로 실패하면 TanStack 은 받아 둔
  // 데이터를 남긴 채 isError 만 켜므로, 그때는 보던 그래프를 유지한다. 다시 해도 같은 실패(403 등)는 캐시가 있어도 숨기고,
  // 그 뒤의 오류가 일시 오류여도 조회가 성공할 때까지 계속 숨긴다(graphDenial).
  const graphFailed = !!graphDenial || graphDenied || (isGraphError && !graph);
  const graphUnavailable =
    ontologyListSettled || (tab === 'instance' && (graphRestricted || graphFailed || graphEmpty));
  // 그래프 0건(WD-1354 리뷰 후속) — 컨트롤은 보이지 않게 하되 자리는 남긴다. 그래프 응답을 기다리는 동안에는 패널·토글·
  // 검색·타입 묶기가 그대로 그려지므로, 0건 응답에 이들을 지우면 그래프 영역이 옆(패널)·위(툴바 줄바꿈)로, 제목이 옆(토글)으로
  // 밀렸다(WD-1041 이 막던 시프트). 그래서 패널 자리는 같은 폭 빈 칸으로, 토글·검색·타입 묶기는 visibility:hidden(invisible)으로
  // 자리만 지킨다 — 보이지 않고 포커스·낭독 대상도 아니라 「눌러도 반응 없는 컨트롤」로 남지 않는다.
  // 목록 게이트 확정(오류·403·지식 모델 없음)은 그래프 자체가 없는 다른 상태라 자리를 남기지 않는다.
  // (WD-1372) 조회 실패(5xx)·읽기 제한(403)도 같다 — 응답 전에 그려지던 패널·토글·검색·타입 묶기가 오류·403 응답에 지워지면
  // 0건 응답과 똑같이 그래프 영역·제목이 밀린다. 그래서 세 경우 모두 자리를 지킨다(WD-870·WD-915 의 「눌려도 반응 없는 컨트롤 없음」
  // 계약은 invisible·aria-hidden 으로 유지). 인스턴스 탭 한정 — 지식 모델 탭의 타입 필터는 그래프 응답과 무관해 계속 보여야 한다.
  const keepGraphSlot =
    tab === 'instance' && (graphEmpty || graphRestricted || graphFailed) && !ontologyListSettled;
  // 그래프 컨트롤(접기 토글·검색·타입 묶기)을 그릴 상태인가 — 숨김 사유가 없거나, 0건·조회 실패·읽기 제한이라 자리만 지킬 때(WD-1354·WD-1372).
  const showFilterChrome = !graphUnavailable || keepGraphSlot;
  // 자리 지킴(0건·조회 실패·읽기 제한)일 때 컨트롤에 붙이는 클래스 — 보이지 않고 포커스·낭독 대상에서도 빠진다.
  const slotHidden = keepGraphSlot && 'invisible';
  // 타입 필터가 그릴 데이터를 기다리는 중 — 목록 대기에 더해 캐시 없는 스키마의 오프라인 보류(타입 목록은 selectedSchema 에서 온다).
  // 패널은 두 탭 모두 스키마를 기다린다 — 그래프 탐색 탭에서도 빈 타입 목록이 「타입 0개」로 읽히지 않게(리뷰 후속).
  const filterDataPending = ontologyListPending || schemaPending;
  // 좁은 화면 필터 칩은 지식 모델 탭에서만 스키마를 기다린다 — 그래프 탐색 탭은 받아 둔 그래프에 걸린 필터를
  // 검색·타입 묶기와 함께 계속 보여 줘야 「전체 보기」로 풀 수단이 남는다(리뷰 후속 1).
  const filterChipPending = ontologyListPending || (tab === 'schema' && schemaPending);
  // 그 기다림 동안 — 확정으로 숨길 상태가 아닐 때 컨트롤 자리만 잡는다(WD-1041·WD-1705).
  const reservingControlSpace = filterDataPending && !graphUnavailable;
  // 인스턴스 탭 그래프 도구(검색·타입 묶기)를 그릴지 — 목록 게이트(WD-894)·숨김 사유는 graphUnavailable 주석 참고.
  // 목록 로딩 중에는 숨는다(그래프 응답 대기 중에는 그려진다). 그래프 0건이면 그리되 자리만 지킨다(keepGraphSlot).
  const showGraphTools =
    tab === 'instance' && showFilterChrome && !ontologyListPending;

  // 온톨로지를 바꾸면 이전 선택/편집 상태가 새 컨텍스트에 잘못 남지 않도록 초기화한다.
  // useEffect 대신 렌더 중 이전 값 비교(React 권장 패턴)로 처리한다 — setState-in-effect의
  // 연쇄 렌더 없이 같은 커밋 안에서 리셋이 반영된다.
  // 타입 삭제 확인 다이얼로그의 포커스 복귀 대상(M-2, Task 6 리뷰) — ModelOutline의 "타입 추가"
  // 버튼에 붙는다(DeleteTypeConfirm.tsx 주석 참고). 선택이 바뀌어도 리마운트되지 않는 안정적인
  // 대상이어야 하므로 훅 최상단에서 한 번만 만든다.
  // (WD-1127) 그래프 0건 오버레이의 「검색 초기화」 뒤 초점을 돌려줄 「이름 검색」 입력.
  const searchInputRef = useRef<HTMLInputElement>(null);
  // (WD-1641) 지식 모델 「선택한 타입이 없습니다」 안내의 「타입 필터 초기화」 뒤 초점 후보 — 안내가 사라지면 버튼의 초점이 body 로 떨어진다.
  // 1순위는 필터 패널의 「타입 검색」 입력, 패널이 없거나(수정 모드·접힘·640px 미만) 못 쓰면 늘 보이는 「지식 모델」 탭이다.
  const typeFilterInputRef = useRef<HTMLInputElement>(null);
  const schemaTabRef = useRef<HTMLButtonElement>(null);
  const modelResetFocusRef = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      // ResetButton 이 클릭 시점에 .current 를 읽으므로 getter 로 그 순간 초점을 받을 수 있는 후보를 고른다 —
      // inert(접힌 패널)·display:none(좁은 화면, checkVisibility)인 요소는 focus() 가 조용히 무시되기 때문이다.
      get current() {
        const input = typeFilterInputRef.current;
        const usable = input !== null && input.closest('[inert]') === null && input.checkVisibility?.() !== false;
        return usable ? input : schemaTabRef.current;
      },
      // RefObject 모양을 맞추기 위한 자리 — 읽기 전용이라 대입은 무시한다
      set current(_value) {},
    }),
    [],
  );
  const addEntityTypeButtonRef = useRef<HTMLButtonElement>(null);
  // 「관계 추가」 버튼(WD-1384) — 관계 생성 폼을 취소했을 때 초점을 돌려줄 트리거라, addEntityTypeButtonRef와
  // 대칭으로 페이지가 소유하고 ModelOutline의 버튼에만 붙인다.
  const addRelationButtonRef = useRef<HTMLButtonElement>(null);
  // 아웃라인에서 지금 고른 타입·관계의 목록 버튼 — 편집 패널을 ✕ 로 닫을 때 초점을 돌려줄 곳이다(WD-1961).
  const outlineSelectedItemRef = useRef<HTMLButtonElement>(null);
  // 좁은 본문의 목록 접기 막대 「목록 펼치기」 버튼(WD-130) — 아래 editorFocusRestoreRef의 대체 대상.
  const outlineRailButtonRef = useRef<HTMLButtonElement>(null);
  // 삭제 확인 창이 닫힌 뒤 포커스를 돌려줄 곳(WD-130). 원래는 언제나 아웃라인의 「타입 추가」 버튼이었지만,
  // 좁은 본문에서는 목록이 접기 막대로 접혀 그 버튼이 display:none이다 — 숨은 요소의 focus()는 조용히
  // 실패해 포커스가 body로 떨어진다. 그래서 읽는 순간 보이는 쪽(「타입 추가」, 아니면 「목록 펼치기」)을
  // 돌려주는 getter 객체로 둔다. 다이얼로그는 닫힐 때 current를 읽으므로 그 시점의 배치를 따른다.
  const editorFocusRestoreRef = useMemo<React.RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const add = addEntityTypeButtonRef.current;
        if (add && add.offsetParent !== null) return add;
        return outlineRailButtonRef.current ?? add;
      },
    }),
    [],
  );
  // 관계 생성 폼의 취소 시 초점 복귀 대상(WD-1384) — editorFocusRestoreRef와 같은 모양의 getter다.
  // 읽는 순간 보이는 쪽(「관계 추가」, 아니면 좁은 본문의 「목록 펼치기」 막대)을 돌려주고, 둘 다 없으면
  // 원래 트리거를 마지막으로 시도한다 — 폼을 연 트리거가 사라진 뒤 focus()가 조용히 실패해 초점이
  // body 로 떨어지지 않게 하기 위함이다.
  const relationFocusRestoreRef = useMemo<React.RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        const add = addRelationButtonRef.current;
        if (add && add.offsetParent !== null) return add;
        return outlineRailButtonRef.current ?? add;
      },
    }),
    [],
  );
  // 캔버스 Delete의 in-flight 중복 요청 차단(리뷰 I-2) — SchemaGraph의 keydown 가드는 e.repeat와
  // 모달 존재로 대부분을 막지만, 두 구멍이 남는다: (1) Radix AlertDialogAction은 클릭 즉시 다이얼로그를
  // 닫으므로(exit 애니메이션이 끝나면 DOM에서도 사라진다) DELETE 응답을 기다리는 동안은 "모달이 열려
  // 있다" 가드가 더 이상 성립하지 않는다. (2) 관계 삭제는 확인 다이얼로그 자체가 없어(브리프
  // §상호작용) 응답을 기다리는 내내 아무 모달 가드도 없다. 두 경우 모두 응답 대기 중 같은 대상에
  // 대한 재요청은 조용히 무시한다 — 키를 굳이 auto-repeat 없이 두 번 눌러도 마찬가지다.
  const deletingElementKeysRef = useRef<Set<string>>(new Set());
  // 인스펙터 초점 복구 표식 — 아래 온톨로지 전환 블록이 이전 온톨로지의 표식을 지워야 하므로
  // 그 블록보다 먼저 선언한다(선언을 블록 뒤에 두면 렌더 중 접근 시 TDZ 오류가 난다 — WD-1420).
  const inspectorFocusDroppedRef = useRef(false);
  // 복구 표식의 주인이 지금 만든 생성인지 — 그 생성의 응답을 기다리는 중이라는 뜻(WD-1384 리뷰 후속).
  // 생성이 주인이면 소비를 그 생성이 끝난 대기 사이클로 미룬다: 그 전에 다른 선택(POST 진행 중의 캔버스
  // 노드 클릭 등)이 만든 대기 사이클이 소비하면 초점을 인스펙터로 빼앗고, 그 소비 때문에 이어지는 성공
  // 복구가 굶는다. 대기 시작 때 기록한 표식(주인 없는 표식)은 바로 소비한다 — 표식과 짝이라 한쪽만
  // 남기지 않도록 생성 성공은 여기를 내려 소비를 열고, 실패·취소(clearInspectorFocusMark)는 둘 다 지운다.
  const createMarkPendingRef = useRef(false);
  // 스키마 탭 이탈을 URL(:view) 변화로 잡는다(WD-1420 리뷰 후속 2) — 탭 클릭(setTab)뿐 아니라
  // 브라우저 뒤로/앞으로 같은 :view 변경으로 떠나도 진행 중 생성 응답을 무효화한다. prevOntologyIdRef
  // 와 같은 렌더 중 diff 패턴(이벤트 핸들러에 두면 그 밖의 이동이 빠진다). 스키마 안 이동·스키마로
  // 들어오기는 같은 맥락이라 무효화하지 않는다.
  const prevTabRef = useRef(tab);
  if (prevTabRef.current !== tab) {
    const leftSchemaTab = prevTabRef.current === 'schema' && tab !== 'schema';
    prevTabRef.current = tab;
    if (leftSchemaTab) {
      invalidateCreations();
      // 읽기 상세 패널도 닫는다 — 안 닫으면 돌아올 때 패널이 다시 마운트돼 포커스를 제목으로 빼앗는다(WD-1680)
      if (readSelectedTypeId != null) setReadSelectedTypeId(null);
      // 스키마 탭의 생성 폼은 그 자리의 일 — 떠나는 순간 닫는다(요소 선택·온톨로지 전환과 같은 맥락
      // 변경). 닫지 않으면 무효화로 응답이 무시돼, 돌아왔을 때 제출한 이름을 담은 폼이 남는다
      // (WD-1420 리뷰 후속 1 — 재제출하면 중복 오류).
      if (creatingEntity) {
        setCreatingEntity(false);
        entityFormSubmitTokenRef.current = null;
      }
      if (creatingRelation) {
        setCreatingRelation(false);
        relationFormSubmitTokenRef.current = null;
      }
    }
  }
  const prevOntologyIdRef = useRef(effectiveOntologyId);
  if (prevOntologyIdRef.current !== effectiveOntologyId) {
    prevOntologyIdRef.current = effectiveOntologyId;
    if (modelEditMode) setModelEditMode(false);
    if (modelSelected) applyModelSelection(null);
    // 다른 온톨로지의 타입 id 를 가리키지 않도록 읽기 상세 패널도 닫는다(WD-1680)
    if (readSelectedTypeId != null) setReadSelectedTypeId(null);
    // 스키마 탭과 대칭으로 인스턴스 탭 노드 선택도 전환 때 정리 — 이전 온톨로지의 인스펙터가 남지 않는다(WD-1678)
    if (selected) setSelected(null);
    if (creatingRelation) setCreatingRelation(false);
    if (creatingEntity) setCreatingEntity(false);
    if (outlineExpanded) setOutlineExpanded(false);
    if (canvasDeleteEntityId != null) setCanvasDeleteEntityId(null);
    if (canvasDeleteRelationId != null) setCanvasDeleteRelationId(null);
    // 온톨로지가 바뀌었다 — 진행 중이던 생성 POST 응답은 이전 온톨로지의 선택을 되살릴 자격이 없다(WD-1420).
    invalidateCreations();
    // 이전 온톨로지의 복구 표식을 지운다 — 남아 있으면 다음 대기 사이클이 훔칠 수 있다(WD-1420)
    inspectorFocusDroppedRef.current = false;
    // 표식의 주인 표시도 짝이라 함께 지운다(WD-1384) — 한쪽만 남으면 다음 선택의 소비가 막힌다.
    createMarkPendingRef.current = false;
    markOwnerTokenRef.current = null;
  }

  // (#412) activeTypes 자동 동기화 — TypeFilterPanel이 실제로 렌더링하는 스키마(탭에 따라
  // selectedSchema 또는 schema)의 타입 목록이 바뀌면, "부분 선택·0개 선택"(activeTypes가 null이 아닌)
  // 상태일 때만 새로 추가된 타입을 activeTypes에 합류시킨다(WD-1641: 0개 선택=빈 Set 도 포함). 그러지 않으면 사용자가 건드린 적
  // 없는 새 타입이 "구체화된 activeTypes 목록에 없다"는 이유만으로 첫 등장부터 꺼진 채 나타난다
  // (TypeFilterPanel.isActive는 activeTypes===null || activeTypes.has(t)로 판정). null(전체
  // 표시) 상태에서는 그대로 둔다 — null 자체가 이미 "새 타입 포함 전체 표시"를 의미하므로 손댈
  // 필요가 없다. allTypes 정의(entities.map(e => e.type))는 TypeFilterPanel.tsx의 계산과 반드시
  // 같아야 새 타입 판별이 어긋나지 않는다.
  // 렌더 중 이전 값 비교 패턴(useEffect 대신, 위 prevOntologyIdRef와 동일한 취지)이지만, "이전 엔티티
  // 목록"을 diff에 실제로 써야 해서(단순 비교·리셋이 아니라 추가분 계산) ref가 아니라 state로 이전
  // 값을 들고 있는다 — react-hooks/refs 린트 규칙이 렌더 중 ref.current 값을 콜백/파생 계산에
  // 재사용하는 것을 금지하기 때문이다(순수 비교·대입만 허용). React 공식 문서의 "이전 props/state를
  // 저장" 패턴을 그대로 따른다.
  // selectedSchema?.entities가 없을 때의 [] 폴백이 매 렌더 새 배열이 되어 useMemo 의존성을 매번
  // 바꾸지 않도록(#412 자동 동기화가 매 렌더 "새 타입 추가"로 오판) filterEntities 자체를 메모이즈한다.
  // 두 탭이 selectedOntologyId를 공유하므로(#677 후속) tab에 따라 다른 소스를 고를 필요가 없다.
  const filterEntities = useMemo(() => selectedSchema?.entities ?? [], [selectedSchema]);
  const currentTypeNames = useMemo(() => filterEntities.map((e) => e.type), [filterEntities]);
  const [prevFilterEntities, setPrevFilterEntities] = useState(filterEntities);
  // WD-1641 리뷰 후속: 스키마가 아직 없으면(로딩 중·온톨로지 전환 중) 이전 목록도 갱신하지 않는다 — 폴백 [] 을
  // 이전 목록으로 삼으면 모든 타입이 「새 타입」으로 보여 부분·0개 선택이 전체로 풀린다.
  if (selectedSchema && filterEntities !== prevFilterEntities) {
    setPrevFilterEntities(filterEntities);
    // WD-1641: 부분 선택·0개 선택(null 이 아닌 Set)이면 목록 변화를 Set 에 반영한다 — 새 타입은 켜진 채 합류시키고,
    // 사라진 타입(삭제·온톨로지 전환)의 이름은 뺀다. 빼지 않으면 지워진 타입 이름만 남은 Set 이 「전체」 버튼·
    // 좁은 화면 배너에 필터로 남는다. 합친 결과가 모든 타입을 담으면 null(전체)로 정규화한다.
    // 타입이 정말 0개가 되면 정규화가 null(전체)로 돌려 옛 이름이 「전체」 버튼·좁은 화면 배너에 남지 않는다.
    // null(전체)은 이미 "새 타입 포함 전체 표시"라 손대지 않는다.
    // WD-1653: 켜짐/꺼짐은 타입(엔티티 id) 단위로 이어받는다(규칙은 carryOverActiveTypes 주석) — 이름만 보면
    // 꺼 둔 타입이 이름만 바꿔도 「새 타입」으로 켜지고, 한 번의 갱신에 온 맞바꾸기·「삭제 + 그 이름으로 변경」이 꼬인다.
    if (activeTypes !== null) {
      const next = carryOverActiveTypes(prevFilterEntities, filterEntities, activeTypes);
      // 이름 변경은 크기가 같아도 원소가 바뀌므로 원소까지 비교한다. null(전체)로 돌아간 경우도 바뀐 것이다.
      const changed = next === null || next.size !== activeTypes.size || [...next].some((t) => !activeTypes.has(t));
      if (changed) setActiveTypes(next);
    }
  }

  // (#396) 타입 색 팔레트 — 현재 탭이 실제로 보여주는 온톨로지의 전체 타입 목록(currentTypeNames)
  // 하나로 만들어 캔버스(SchemaGraph/InstanceGraph)·타입 필터 패널·인스펙터에 그대로 내려준다.
  // 소비처가 각자 타입 목록을 모아 팔레트를 만들면 같은 타입이 화면마다 다른 색이 된다(특히
  // SchemaGraph는 필터로 걸러진 목록만 알고, TypeFilterPanel은 검색으로 더 걸러진 목록만 안다).
  // createTypePalette가 입력을 정렬해 색을 배정하므로 배열 순서에는 의존하지 않는다.
  // 두 탭이 이제 같은 selectedOntologyId를 공유하므로(#677 후속) 탭을 바꿔도 같은 타입은 항상
  // 같은 색을 유지한다.
  const typePalette = useMemo(() => createTypePalette(currentTypeNames), [currentTypeNames]);

  const instanceTabRef = useRef<HTMLButtonElement>(null);
  // (WD-1796) 노드 상세 패널의 DOM id — 대체 목록의 행을 눌러 패널이 열려도 스크린리더에 신호가 없어, 행의 aria-controls 와 패널을 잇는다.
  const nodeDetailPanelId = useId();
  // 타입 상세 패널의 DOM id — 지식 모델 읽기 모드도 같은 까닭으로, 타입 목록 항목의 aria-controls 와 패널을 잇는다(WD-1806).
  const typeDetailPanelId = useId();
  const nodesByKey = useMemo(
    () => new Map((graph?.nodes ?? []).map((n) => [n.key, n])),
    [graph],
  );
  // 다시 받은 그래프에서 고른 노드가 사라졌으면(타입 삭제 등) 옛 노드·옛 타입 이름이 남지 않게 선택을 푼다(WD-1700).
  // 조회 실패 때는 TanStack 이 옛 데이터를 남기므로 노드가 그대로 있어 풀리지 않는다.
  // 상세 안에 초점이 있었다면 body 로 떨어지므로(트리거인 그 노드의 목록 항목도 사라진다) 지금 탭으로 보낸다. 부모가 닫는 다른 경로
  // (온톨로지 전환 등)에서는 초점을 옮기지 않아야 해서(WD-1681) 서랍이 아니라 여기서, 사라진 경우만 센다.
  const [vanishedCount, setVanishedCount] = useState(0);
  if (selected && graph && !nodesByKey.has(selected.key)) {
    setSelected(null);
    setVanishedCount((n) => n + 1);
  }
  useEffect(() => {
    if (vanishedCount && isFocusDropped()) instanceTabRef.current?.focus();
  }, [vanishedCount]);

  // 인스펙터가 보여 줄 것(선택·생성 폼 여부)을 한 값으로 묶어 지연시킨다(WD-1355). 인스펙터 마운트(속성 행·Select 들)가
  // 무거워 클릭과 같은 렌더에서 그리면 클릭 뒤 첫 페인트가 수백 ms 막힌다. 그래서 아웃라인·캔버스·모드 버튼은 긴급 값으로
  // 곧바로 바뀌고, 인스펙터만 useDeferredValue 로 다음(양보 가능한) 렌더에서 새 내용을 그린다. 셋을 따로 지연시키면
  // 「생성 폼 → 요소 선택」 사이에 생성 플래그만 먼저 꺼져 빈 본문이 잠깐 비치므로 한 덩어리로 지연시킨다.
  // 연달아 고르면 지연 렌더는 마지막 값으로 다시 시작하므로 인스펙터는 항상 마지막 선택을 보인다.
  // 편집기가 보이기 시작한 커밋에서는 본문을 붙이지 않고 다음 페인트 뒤에 붙인다(WD-1741). 지식 모델 탭으로 돌아오는
  // 이동은 라우터 transition 안에서 렌더돼 아래 useDeferredValue 가 미루지 않으므로, 그대로 두면 무거운 인스펙터가
  // 탭 전환을 막는다. 준비된 뒤의 갱신은 긴급이라 아래 지연 경로를 그대로 탄다(WD-1355 의 대기·초점 복구 유지).
  const inspectorReady = useAfterPaint(showEditor);
  // 편집 패널(인스펙터)에 보여줄 것이 있는가(WD-130) — 선택(사라진 요소의 안내 포함)이나 생성 폼.
  // 본문 폭과 무관하게 이 값이 참일 때만 편집 패널이 붙는다 — 빈 패널이 도식 폭을 줄이지 않게 한다(WD-1961).
  const inspectorHasContent = modelSelected != null || creatingRelation || creatingEntity;
  // 보여줄 것이 없으면 미룰 무거운 본문도 없다 — 준비 전후로 값이 바뀌지 않게 해 대기 표시가 헛돌지 않는다.
  const inspectorRestoring = !inspectorReady && inspectorHasContent;
  const inspectorView = useMemo<InspectorView>(
    () =>
      inspectorRestoring
        ? RESTORING_INSPECTOR_VIEW
        : { selected: modelSelected, creatingRelation, creatingEntity, restoring: false },
    [inspectorRestoring, modelSelected, creatingRelation, creatingEntity],
  );
  const deferredInspectorView = useDeferredValue(inspectorView);
  // 인스펙터가 아직 이전 선택을 보이는 중인가 — 본문 래퍼의 aria-busy 로 쓴다.
  const inspectorPending = deferredInspectorView !== inspectorView;

  // 대기 중 inert 가 떨어뜨린 초점을 따라잡은 뒤 새 인스펙터로 옮긴다(WD-1355 리뷰 후속).
  // inert 는 래퍼 안에 있던 초점을 body 로 떨어뜨리는데, 그대로 두면 키보드 사용자는 탭 순서 처음부터 다시 와야 한다.
  // 인스펙터 안에서 선택이 바뀌는 경로(새 타입·관계 폼을 Enter 로 만들기 등)가 여기에 든다 — 아웃라인·캔버스를 마우스로
  // 누르면 mousedown 에서 이미 초점이 인스펙터 밖으로 나가므로 해당하지 않는다.
  // 대기가 켜진 커밋의 layout effect 는 브라우저가 inert 로 초점을 빼기(focus fixup) 전에 돌므로, 그때 초점이
  // 래퍼 안인지만 본다 — 지난 초점을 따로 기억하지 않아 오래된 기록으로 엉뚱하게 초점을 끌어오지 않는다.
  const inspectorContentRef = useRef<HTMLDivElement>(null);
  // inspectorFocusDroppedRef 선언은 온톨로지 전환 블록(prevOntologyIdRef 부근)으로 옮겼다 —
  // 전환 블록이 표식을 지워야 하는데 선언 위치가 뒤면 렌더 중 TDZ 오류가 나기 때문이다(WD-1420).
  // createMarkPendingRef 선언도 같은 까닭으로 inspectorFocusDroppedRef 옆(온톨로지 전환 블록 앞)에 둔다 —
  // 전환 블록이 표식과 그 주인 표시를 함께 지운다(WD-1420·WD-1384 손 머지).
  useLayoutEffect(() => {
    if (!inspectorPending) return;
    // 생성 시작 때 이미 기억해 둔 초점이 있으면 덮지 않는다(WD-1384) — 응답을 기다리는 사이
    // 초점이 body 로 빠졌어도 그 기록이 복구 대상을 말해주기 때문이다.
    if (inspectorFocusDroppedRef.current) return;
    const active = document.activeElement;
    inspectorFocusDroppedRef.current = !!active && !!inspectorContentRef.current?.contains(active);
    // 이 표식의 주인은 지금 도는 대기 사이클이다 — 생성의 것이라면 위에서 이미 덧써져 여기까지 오지 않는다.
    createMarkPendingRef.current = false;
  }, [inspectorPending]);
  // 표식 소멸 경로(WD-1384 리뷰): 성공 경로에서는 아래 복구 effect(소비)가 표식을 지우고, 생성 POST 가
  // 실패하면 폼이 onCreateFailed 콜백으로 표식을 지운다(리뷰 지적 1). 표식을 실패 때 지우는 것이 본질적인
  // 방어다 — 소비 effect 의 isFocusLost() 게이트는 사용자가 이미 초점을 옮긴 경우(아웃라인 행처럼 초점을
  // 받는 곳)의 빼앗기만 막을 뿐, 초점이 body 에 남은 경로(캔버스 노드·빈 곳)는 막지 못한다. 그 경로에서
  // 표식이 남아 있으면 다음 선택의 대기 사이클이 초점을 인스펙터 첫 편집 칸으로 빼앗는다(WD-1355 재발).
  // 표식의 주인이 생성이면(createMarkPendingRef) 그 생성이 끝난 대기 사이클에서만 소비한다(WD-1384 리뷰
  // 후속) — 진행 중인 다른 선택이 만든 대기 사이클이 소비해 두 증상(초점 훔침·성공 복구 소실)이 났다.
  useEffect(() => {
    if (inspectorPending || !inspectorFocusDroppedRef.current || createMarkPendingRef.current) return;
    inspectorFocusDroppedRef.current = false;
    // 그사이 사용자가 다른 곳에 초점을 줬으면 빼앗지 않는다.
    if (!isFocusLost()) return;
    focusFirstEditField(inspectorContentRef.current);
  }, [inspectorPending]);

  // 생성 폼을 연 조작의 초점 요청 — 폼은 지연 view 로 뒤따라 그려져 클릭 직후에는 없으므로, 열 때
  // 요청만 남기고 폼이 보이는 커밋에서 첫 칸으로 옮긴다. seq 는 폼이 이미 열린 재클릭에도 effect 를 다시 돌린다(WD-2051).
  const createFocusRequestRef = useRef<{ kind: 'entity' | 'relation'; from: Element | null } | null>(null);
  const [createFocusSeq, setCreateFocusSeq] = useState(0);
  const requestCreateFormFocus = (kind: 'entity' | 'relation') => {
    createFocusRequestRef.current = { kind, from: document.activeElement };
    setCreateFocusSeq((seq) => seq + 1);
  };
  // useLayoutEffect — 폼이 보이는 커밋에서 곧바로 옮겨, 폼을 본 사용자가 옮긴 초점과 겨루지 않게 한다(WD-2051).
  useLayoutEffect(() => {
    const request = createFocusRequestRef.current;
    if (!request) return;
    // 아직 그려지기 전이면 요청을 남겨 두고 다음 커밋에서 다시 본다(WD-2051).
    if (inspectorPending || deferredInspectorView.restoring) return;
    createFocusRequestRef.current = null;
    // 그사이 다른 선택 등으로 요청한 폼이 아니게 됐으면 버린다(WD-2051).
    const shown =
      request.kind === 'entity' ? deferredInspectorView.creatingEntity : deferredInspectorView.creatingRelation;
    if (!shown) return;
    // 좁은 본문은 폼을 열며 목록을 접고, 갈 곳을 잃은 초점을 ModelOutline 이 「목록 펼치기」 막대로 옮긴다 — 막대는
    // 목록이 접혔을 때만 보이므로, 여기 있는 초점은 사용자가 옮긴 것이 아니라 그 자동 이동이다(WD-2051).
    const movedByCollapse = document.activeElement === outlineRailButtonRef.current;
    // 사용자가 이미 다른 곳으로 옮긴 초점은 빼앗지 않는다(WD-2051).
    if (document.activeElement !== request.from && !movedByCollapse && !isFocusLost()) return;
    const region = inspectorContentRef.current;
    // 타입이 없으면 관계 폼 대신 안내 문구만 나온다 — 왜 폼이 없는지 화면 낭독기가 읽도록 그 문구로 옮긴다(WD-2051).
    if (!focusFirstEditField(region)) region?.querySelector<HTMLElement>('[data-form-notice]')?.focus();
  }, [createFocusSeq, inspectorPending, deferredInspectorView]);

  // 아웃라인/캔버스에서 요소를 선택하면 "새 관계 만들기"/"새 타입 만들기" 폼이 열려 있어도 닫는다 —
  // 셋을 동시에 보여줄 자리가 없다(인스펙터는 한 번에 하나만 보여준다).
  // 좁은 본문에서는 선택과 함께 펼쳐 둔 목록을 접는다(WD-130) — 편집 패널이 붙을 자리를 내준다.
  // 선택 상태는 긴급 갱신으로 둔다 — 아웃라인 강조(aria-current)·캔버스 선택처럼 가벼운 소비처는 클릭 직후 첫 페인트에
  // 바뀌어야 한다(WD-1355). 무거운 인스펙터만 아래 deferredInspectorView(지연 값)로 뒤따라 그린다.
  const selectModelElement = (selection: SchemaGraphSelection) => {
    // 요소 선택 = 맥락 변경 — 그 사이에 날아온 생성 POST 응답은 이 선택·초점을 덮을 자격이 없다(WD-1420)
    invalidateCreations();
    setCreatingRelation(false);
    setCreatingEntity(false);
    setOutlineExpanded(false);
    applyModelSelection(selection);
  };

  // 편집 패널 ✕(WD-130, 모든 폭 — WD-1961) — 패널만 따로 숨기는 상태를 두지 않고 선택·생성 폼을 함께 푼다.
  // 편집 패널은 늘 "지금 선택된 것"을 보여주는 자리라, 선택을 남긴 채 패널만 닫으면 캔버스엔 선택 표시가
  // 남았는데 편집할 곳은 없는 어중간한 상태가 된다. 다시 열려면 타입/관계를 다시 고르면 된다.
  // 복구 표식은 지우지 않는다(취소 cancelCreating* 와의 차이) — ✕ 뒤에도 생성 응답은 그대로 와 성공이
  // 요소를 다시 여는 동작을 그대로 두기 때문이다(WD-1384 이전부터 같음). 표식도 성공이 지우므로 남지 않는다.
  // 다만 ✕ 가 초점을 목록으로 옮겨 두므로(아래), 응답이 와 다시 열려도 초점은 인스펙터로 끌려가지 않고 목록에 남는다(WD-1961).
  const closeInspector = () => {
    // 상태를 풀기 전에 초점을 옮긴다 — 먼저 풀면 ✕ 버튼이 패널과 함께 숨어 초점이 body 로 떨어진다(WD-1961).
    // 고르고 있던 목록 항목이 보이면 그곳, 없거나(생성 폼·검색에 걸러짐) 숨었으면 「타입 추가」(좁은 본문은 「목록 펼치기」).
    const item = outlineSelectedItemRef.current;
    const target = item && item.offsetParent !== null ? item : editorFocusRestoreRef.current;
    target?.focus();
    // ✕·취소는 무효화하지 않는다 — 응답이 오면 다시 여는 기존 동작(#1798) 유지(WD-1420)
    applyModelSelection(null);
    setCreatingRelation(false);
    setCreatingEntity(false);
  };
  // 인스펙터(메모 컴포넌트)에 넘기는 콜백 — 매 렌더 새 함수면 메모가 깨져, 선택 클릭의 긴급 렌더가 지연 중인 이전
  // 인스펙터 전체(속성 행 포함)를 다시 그리게 된다(WD-1355). 상태 setter 와 안정적인 ref 만 쓰므로 한 번만 만든다.
  // 지워질 요소를 가리키던 자리(아웃라인 줄·인스펙터 트리거 등)가 스키마 캐시 갱신으로 DOM에서
  // 사라지면 초점은 갈 곳 없이 <body> 로 떨어진다(#328 류). 살아 있는 요소의 초점은 빼앗지 않되
  // (아래 프리 체크), 떨어진 뒤에만 복귀 대상(「타입 추가」↔「목록 펼치기」)으로 옮긴다 — 리뷰 후속 C-1.
  // focusWhenLost(focus-lost.ts) 와 같은 매 프레임 재시도이나, 그 함수는 CSS 선택자로 대상을 찾는
  // 반면 여기 대상은 "읽는 순간 보이는 쪽"을 고르는 ref getter 라 선택자 대신 쓴다.
  // 판정 순서: 초점을 한 번도 잃지 않았으면(사용자가 다른 곳에 둔 것) 개입하지 않고 기한만 넘긴다.
  // 한 번 떨어진 뒤에는 복귀 대상이 뜰 때까지 되풀이해 되돌리고, 그 사이 사용자가 직접 다시 잡으면
  // 빼앗지 않고 멈춘다. 루치(latch) 방식이라 건 뒤 초점을 잃지 않으면 아무것도 하지 않는다.
  // 감시를 거는 시점(WD-1376 리뷰 지적 1): 이미 떨어진 초점에는 아예 걸지 않는다 — 캔버스 tap 은
  // DOM 초점을 옮기지 않아 캔버스 작업 중 초점은 거의 늘 <body> 이고, 그 상태에서 감시를 걸면 첫
  // 프레임에 곧장 「잃음」으로 잡아 「타입 추가」로 초점을 끌어당긴다. 방금 고른 다른 요소에서 초점을
  // 빼앗는 것이라, 그 뒤 Space·Enter 는 새 타입 폼을 연다. 살아 있는 자리에서 떨어지는 경우(곧 지워질
  // 아웃라인 줄에 초점이 있던 C-1)에만 개입한다.
  // 그 성립 전제: 이 호출이 스키마 캐시 갱신(setQueryData) 이후에 오지만 그 렌더(아웃라인 줄 제거)가
  // 아직 플러시되기 전이라는 순서다 — useOntologyElement.runMutation 이 onSuccess(캐시 갱신)를 반환
  // 전에 부르고, .then 의 clearModelSelection 은 마이크로태스크라 React 렌더(매크로태스크)보다 먼저다.
  // 이 순서가 바뀌면 감시를 거는 순간 이미 줄이 사라져 C-1 복구가 못 걸린다.
  // 기한은 유실이 관측된 순간부터 센다 — 감시를 건 때(응답 처리 시점) 기준으로 500ms 를 걸어 두면
  // 저사양에서 아웃라인 줄 제거가 늦게 끝날 때 C-1 복구를 놓친다(리뷰 참고). 유실이 오지 않아도
  // rAF 가 영원히 돌지 않게 감시 자체에는 준비 기한을 둔다.
  const restoreEditorFocusIfDropped = useCallback(() => {
    if (isFocusLost()) return;
    const armDeadline = performance.now() + 1000;
    let dropped = false;
    let deadline = 0;
    const attempt = () => {
      const lost = isFocusLost();
      if (lost && !dropped) {
        dropped = true;
        deadline = performance.now() + 500;
      }
      // 떨어뜨린 뒤 누가 다시 잡은 것(직접 클릭·탭 이동) — 개입을 멈춘다.
      if (dropped && !lost) return;
      if (dropped) {
        const target = editorFocusRestoreRef.current;
        if (target) {
          target.focus({ preventScroll: true });
          if (document.activeElement === target) return;
        }
        if (performance.now() >= deadline) return;
      } else if (performance.now() >= armDeadline) {
        return;
      }
      requestAnimationFrame(attempt);
    };
    requestAnimationFrame(attempt);
  }, [editorFocusRestoreRef]);
  // 삭제된 요소가 아직 현재 선택일 때만 초점을 돌려주고 선택을 푼다 — 삭제 요청이 도는 사이 다른 요소를
  // 골랐다면 그 선택과 초점을 그대로 둔다(WD-1355 · WD-1376). 초점 복귀를 여기로 옮긴 까닭: 인스펙터는
  // "현재 선택"을 모르므로 무조건 focus() 를 불러 다른 요소의 입력에서 초점을 빼앗았다.
  const clearModelSelection = useCallback(
    (kind: 'entity' | 'relation', id: number, removedRelationIds: number[] = []) => {
      // 유실 감시를 가장 먼저 건다(리뷰 후속 C-1) — 아래 "지운 요소가 지금 선택이 아니다" 조기 return
      // 에서도 지운 요소의 아웃라인 줄은 스키마 캐시에서 빠지며 사라지기 때문이다(선택과 무관하다).
      // 초점을 그 줄에 두고 있으면(예: 클릭 없이 Tab 으로만 표를 건넌 경우) activeElement 가 <body> 로
      // 떨어지는데, 감시 없이는 아무것도 되돌리지 않는다. 루치 방식이라 초점을 잃지 않으면 개입하지
      // 않으므로, 다른 선택을 지키느라 return 하는 경로에 두어도 초점을 빼앗지 않는다.
      // 다만 감시를 거는 순간 이미 떨어져 있으면(캔버스 작업 중 <body>) 아예 걸지 않는다 — 그 초점은
      // 지우는 중에 떨어진 게 아니라 원래 거기 있던 자리라 되돌릴 것이 없다(WD-1376 리뷰 지적 1).
      restoreEditorFocusIfDropped();
      const current = modelSelectedRef.current;
      // 서버는 타입 삭제와 함께 그 타입의 관계(FK CASCADE)도 지운다 — 기다리는 사이 그 관계를 골랐으면
      // 선택이 남아 인스펙터가 「선택한 요소를 찾을 수 없습니다」 를 보이고 초점이 <body> 로 떨어진다.
      // 삭제 결과가 알려 준 지운 관계면 같은 규칙으로 함께 푼다(WD-1376 리뷰 후속 ②).
      const isDeletedElement = current?.kind === kind && current.id === id;
      const isCascadeRemovedRelation =
        kind === 'entity' && current?.kind === 'relation' && removedRelationIds.includes(current.id);
      if (!isDeletedElement && !isCascadeRemovedRelation) return;
      // 초점은 기다리는 사이 다른 곳(툴바 「이름 검색」 등)으로 옮겼으면 빼앗지 않는다 — 초점이 갈 곳
      // 없이 떨어졌거나(inert·대화상자 닫힘으로 인한 유실) 인스펙터 안(곧 지워질 대상)에 있을 때만
      // 복귀 대상으로 옮긴다(WD-1376 리뷰 후속 ③).
      // (③ 지문의 「대화상자 안」) 확인 창은 확인 클릭과 같은 순간에 닫히므로 응답이 올 때는 이미 닫혀
      // 초점이 남아 있지 않다 — 설령 남아 있더라도 그 창이 곧 닫히며 초점이 떨어질 수 있는데, 아래
      // restoreEditorFocusIfDropped 가 그 유실을 500ms 동안 보고 되돌린다. 그 밖의 대화상자를 사용자가
      // 따로 연 경우에는 옮기지 않는 편이 ③의 취지(연 자리 건드리지 않기)에 맞다.
      const active = document.activeElement;
      const activeInInspector = !!active && !!inspectorContentRef.current?.contains(active);
      if (isFocusLost(active) || activeInInspector) {
        // 초점을 먼저 옮긴 뒤 선택을 푼다 — 선택이 풀리면 인스펙터·트리거가 즉시 언마운트돼
        // 그 뒤의 focus() 는 대상을 찾지 못한다(#328류 <body> 유실). React 18 자동 배칭이라
        // 아래 setState 는 이 핸들러가 끝난 뒤 적용된다.
        editorFocusRestoreRef.current?.focus();
      }
      applyModelSelection(null);
      // 위 프리 체크가 잡지 못한 한 갈래(초점이 아직 살아 있는 아웃라인 줄에 있을 때)는, 지운 요소의
      // 줄이 스키마 캐시 갱신으로 빠지며 초점이 떨어지는 것을 함수 맨 위에 건 감시가 되돌린다(C-1) —
      // 그때까지 초점을 잃지 않았다면 사용자의 자리라 개입하지 않는다.
    },
    // editorFocusRestoreRef 는 useMemo(..., []) 안정값, inspectorContentRef 는 ref — identity 가
    // 바뀌지 않으므로 exhaustive-deps 경고 제거용으로만 명시한다.
    [editorFocusRestoreRef, inspectorContentRef, applyModelSelection, restoreEditorFocusIfDropped],
  );
  // 무시된 생성 응답의 뒷정리(WD-1420 리뷰 후속) — 표식만 정리한다. 표식의 주인 토큰이 이 응답과
  // 같으면 복구 표식과 주인 표시를 함께 지운다 — 무시된 생성이 남긴 표식이 다음 선택의 대기 사이클까지
  // 초점 따라잡기를 막지 않게. 주인이 다르면 새 표식이라 건드리지 않는다.
  // (폼은 닫지 않는다 — POST 대기 중 캔버스 응답까지 기다리는 동안에는 폼이 살아 있어야 한다
  //  (ontology-canvas 스펙), 재클릭은 무효화를 아예 하지 않으므로(위 onAdd*) 응답이 그대로 적용된다.
  //  캔버스 생성이 실패해 카운터만 오른 경우만 아래 closeStaleCreateForm 이 폼을 닫는다.)
  const settleIgnoredCreate = useCallback((token: number) => {
    if (createMarkPendingRef.current && markOwnerTokenRef.current === token) {
      inspectorFocusDroppedRef.current = false;
      createMarkPendingRef.current = false;
      markOwnerTokenRef.current = null;
    }
  }, []);
  // 캔버스 생성 시도가 카운터를 올린 뒤 실패했을 때 — 같은 종류 아웃라인 폼이 이미 제출을 마쳐 그
  // 응답이 무시될 판이면 폼만 닫는다(WD-1420 리뷰 후속 1 — 제출한 이름을 담은 채 남아 재제출하면
  // 중복 오류가 나는 폼을 막는다). 아직 제출하지 않은 폼(token 없음)이나 그 뒤에 제출해 토큰이
  // 살아 있는 폼은 건드리지 않는다.
  const closeStaleCreateForm = useCallback((kind: 'entity' | 'relation') => {
    const isEntity = kind === 'entity';
    const open = isEntity ? creatingEntity : creatingRelation;
    const ownToken = isEntity ? entityFormSubmitTokenRef.current : relationFormSubmitTokenRef.current;
    if (!open || ownToken == null || ownToken === creationEpochRef.current) return;
    if (isEntity) {
      setCreatingEntity(false);
      entityFormSubmitTokenRef.current = null;
    } else {
      setCreatingRelation(false);
      relationFormSubmitTokenRef.current = null;
    }
  }, [creatingEntity, creatingRelation]);
  // 생성 폼의 제출 토큰 — beginSubmit 위에 그 폼의 마지막 제출 토큰과 표식의 주인을 함께 남긴다.
  // (onCreateRequestStart 가 표식을 세운 뒤 바로 이어 부르므로, 이 제출이 표식의 주인이다.)
  const beginEntitySubmit = useCallback(() => {
    const token = beginSubmit();
    entityFormSubmitTokenRef.current = token;
    if (createMarkPendingRef.current) markOwnerTokenRef.current = token;
    return token;
  }, [beginSubmit]);
  const beginRelationSubmit = useCallback(() => {
    const token = beginSubmit();
    relationFormSubmitTokenRef.current = token;
    if (createMarkPendingRef.current) markOwnerTokenRef.current = token;
    return token;
  }, [beginSubmit]);
  const handleRelationCreated = useCallback((id: number, submitToken?: number) => {
    // 응답에 실려 온 제출 토큰과 현재 카운터를 비교한다 — 토큰은 제출 때 폼이 잡아 응답에 되돌려
    // 준 "그 제출 전용" 값이라, 맥락이 바뀌어(요소 선택·온톨로지 변경·반대 폼 열기 등) 카운터가
    // 오르면 이 응답은 무시하고 뒤의 선택·초점을 덮지 않는다. 토큰이 없는 응답(호출처가 못 준 경우)은
    // 실패-세이프로 무시한다.
    if (submitToken == null || submitToken !== creationEpochRef.current) {
      if (submitToken != null) settleIgnoredCreate(submitToken);
      return;
    }
    // 표식의 주인인 생성이 성공으로 끝났다 — 이제 그 표식을 이 대기 사이클에서 소비할 수 있다.
    // 표식 없이도 내려도 무방하다(createMarkPendingRef 는 표식이 있을 때만 켜져 있다).
    createMarkPendingRef.current = false;
    markOwnerTokenRef.current = null;
    setCreatingRelation(false);
    applyModelSelection({ kind: 'relation', id });
  }, [applyModelSelection, settleIgnoredCreate]);
  const handleEntityCreated = useCallback((id: number, submitToken?: number) => {
    // 위 handleRelationCreated 와 같은 이유 — 제출 토큰 확인(WD-1420)과 표식 소비(WD-1384 리뷰 후속).
    if (submitToken == null || submitToken !== creationEpochRef.current) {
      if (submitToken != null) settleIgnoredCreate(submitToken);
      return;
    }
    createMarkPendingRef.current = false;
    markOwnerTokenRef.current = null;
    setCreatingEntity(false);
    applyModelSelection({ kind: 'entity', id });
  }, [applyModelSelection, settleIgnoredCreate]);
  // 복구 표식을 지운다(WD-1384 리뷰) — 성공한 대기 사이클 밖에서 표식을 비울 때 쓴다: 끝나지 않은 생성
  // (onCreateFailed, POST 실패)과 취소(아래 cancelCreating*)가 그 두 경로다. 표식의 주인 표시도 함께
  // 비운다 — 표식과 짝이라 한쪽만 남으면 다음 생성의 성공이 아닌 곳에서 소비될 수 있다.
  const clearInspectorFocusMark = useCallback(() => {
    inspectorFocusDroppedRef.current = false;
    createMarkPendingRef.current = false;
    markOwnerTokenRef.current = null;
  }, []);
  // 생성이 실패하면 복구 표식을 지우고 그 폼의 제출 토큰도 비운다(WD-1869) — 고쳐서 다시 내려고 남은 폼이라, 응답이 무시될 폼만
  // 닫는 closeStaleCreateForm 이 캔버스를 누를 때 닫으면 적어 둔 값이 사라진다.
  const handleCreateFailed = useCallback((submitToken?: number) => {
    clearInspectorFocusMark();
    if (submitToken == null) return;
    for (const formToken of [entityFormSubmitTokenRef, relationFormSubmitTokenRef]) {
      if (formToken.current === submitToken) formToken.current = null;
    }
  }, [clearInspectorFocusMark]);
  // 취소하면 폼이 사라지며 초점이 body 로 떨어진다(WD-1384) — 폼을 연 트리거로 바로 돌려준다.
  // 동기로 옮기는 까닭: 취소로 인스펙터가 갈아치워지는 대기 사이클의 소비 effect 가 표식이 남아 있으면
  // isFocusLost() 를 물어 초점을 인스펙터로 빼앗으므로, 트리거에 먼저 초점을 줘 빼앗기지 않게 한다.
  // 표식도 그때 함께 지운다(지적 2) — 취소는 인스펙터 안으로 복구할 초점이 남지 않으니 표식을 들고 있을
  // 일이 없는 경로다. 지금은 실패 때 표식을 지우는 onCreateFailed 가 있어 여기에 남아 있을 표식이 없지만,
  // 표식의 수명을 「성공한 대기 사이클까지」로 못박아 두는 방어다(지우는 경로가 새로 생겨도 취소가 새지 않게).
  const cancelCreatingRelation = useCallback(() => {
    setCreatingRelation(false);
    clearInspectorFocusMark();
    relationFocusRestoreRef.current?.focus();
  }, [clearInspectorFocusMark, relationFocusRestoreRef]);
  const cancelCreatingEntity = useCallback(() => {
    setCreatingEntity(false);
    clearInspectorFocusMark();
    editorFocusRestoreRef.current?.focus();
  }, [clearInspectorFocusMark, editorFocusRestoreRef]);
  // 생성을 시작하는 순간 초점이 인스펙터 안에 있었는지 기억한다(WD-1384) — 응답을 기다리는 동안에는
  // 초점이 움직일 수 있어 제출 시점에 읽는다(만들기 버튼은 aria-disabled 라 잠겨도 초점을 지킨다, WD-1988). 표식의 주인도 이 생성으로
  // 못박는다(createMarkPendingRef) — 그 생성이 끝난 대기 사이클에서만 소비되도록(WD-1384 리뷰 후속).
  const rememberInspectorFocus = useCallback(() => {
    const active = document.activeElement;
    if (!active || !inspectorContentRef.current?.contains(active)) return;
    inspectorFocusDroppedRef.current = true;
    createMarkPendingRef.current = true;
  }, []);
  // ✕(closeInspector)·취소(cancelCreating*)는 무효화하지 않는다 — 응답이 오면 다시 여는 기존 동작(#1798) 유지(WD-1420)

  // 인스펙터 관계 클릭 → 대상 노드를 인스펙터에 로드하고 캔버스에서 포커싱한다.
  const navigateTo = (key: string) => {
    const target = nodesByKey.get(key);
    if (!target) return;
    setSelected(target);
    requestFocus(key);
  };

  // 상세에 보일 노드 — 재조회 뒤 옛 타입 이름이 남지 않게 최신 그래프의 노드를 쓰고,
  // 그래프를 숨기는 상태(읽기 제한·조회 실패)에서는 캐시에 남은 노드 상세도 함께 숨긴다(WD-1700).
  const detailNode = selected && !graphFailed ? (nodesByKey.get(selected.key) ?? null) : null;

  // (WD-1748) 상세의 노드가 이름 검색·타입 필터로 그래프에 숨었는지와 그 까닭. 「타입 묶기」로 접힌 것만으로는 숨김으로 보지 않지만,
  // 안내를 낼 때는 버튼이 묶기도 끄므로 까닭 끝에 미리 알린다(WD-1808).
  const hiddenByName = detailNode !== null && !createNameMatcher(search)(detailNode.name);
  const hiddenByType = detailNode !== null && activeTypes !== null && !activeTypes.has(detailNode.type);
  const filterReason =
    [hiddenByName && `이름 검색 「${search.trim()}」`, hiddenByType && `타입 필터 「${detailNode.type}」 꺼짐`]
      .filter(Boolean)
      .join(' · ') || null;
  const hiddenReason = filterReason && grouped ? `${filterReason} · 타입 묶기 켜짐` : filterReason;

  // 읽기 상세 패널 닫기 — TypeDetailPanel 의 Esc 훅이 리스너를 다시 걸지 않도록 안정 참조로 둔다.
  const closeReadPanel = useCallback(() => setReadSelectedTypeId(null), []);

  // 노드 인스펙터 닫기 — 인스펙터의 Esc 훅(WD-1725)이 렌더마다 리스너를 다시 걸지 않도록 안정 참조로 둔다.
  const closeNodeDetail = useCallback(() => setSelected(null), []);

  // 타입 필터 리셋(WD-1641) — 패널 「전체」·「타입 필터 초기화」·좁은 화면 「전체 보기」가 모두 null(전체)로 돌린다.
  const resetTypes = useCallback(() => setActiveTypes(null), []);

  // 범례 클릭 → 타입 필터 토글.
  // (#404) "전체 표시(예전엔 빈 Set, WD-1641 이후 null)" 관례와 "add/remove만 하는 toggle"이 결합하면, 기본(전체 표시)
  // 상태에서 이미 pressed인 버튼 하나를 클릭했을 때 "그것만 끔"이 아니라 "그것만 남기고 전부
  // 끔"이 되어버렸다(빈 Set에 클릭한 타입 하나만 add되므로). 이를 막으려면 null(전체 활성)
  // 상태에서의 첫 클릭은 "전체 타입 목록으로 채운 뒤 클릭한 타입만 제거"해야 사용자 기대("이
  // 타입 하나만 끈다")와 일치한다. allTypes는 TypeFilterPanel이 실제로 렌더링 중인(현재
  // 탭·스키마 기준) 전체 타입 목록을 그대로 넘겨준다 — 여기서 별도로 재계산하면 두 곳의
  // "전체 타입" 정의가 어긋날 위험이 있다.
  // WD-1281: useCallback 으로 고정 — TypeFilterPanel 의 칩 행(memo)이 칩 토글마다 새 콜백 때문에 다시 렌더되지 않게 한다.
  const toggleType = useCallback(
    (t: string, allTypes: string[]) =>
      setActiveTypes((prev) => {
        // WD-1641: null(전체)에서 첫 클릭은 전체 목록에서 그 타입만 뺀 Set, 그 외엔 현재 선택에서 토글한다.
        const base = prev === null ? new Set(allTypes) : new Set(prev);
        if (base.has(t)) base.delete(t);
        else base.add(t);
        // 토글 결과 전체 타입이 다시 모두 포함되면 "전체" 를 뜻하는 null 로 되돌린다.
        // 마지막 칩을 꺼서 빈 Set 이 되면 0개 선택으로 그대로 남긴다(전체로 튀지 않는다).
        return normalizeActiveTypes(base, allTypes);
      }),
    [],
  );

  // (WD-1748) 「그래프에서 보기」 — 걸린 조건만 풀고(다른 꺼진 타입·검색어는 그대로) 캔버스를 그 노드로 옮긴다.
  // (WD-1808) 「타입 묶기」도 끈다 — 접힌 채로는 그 노드가 묶음 안에 있어 가운데로 옮겨도 보이지 않는다(이미 꺼져 있으면 아무 일 없음).
  const showInGraph = () => {
    if (!detailNode) return;
    if (hiddenByName) setSearch('');
    if (hiddenByType) toggleType(detailNode.type, currentTypeNames); // 꺼져 있을 때만 부르므로 늘 켜기다
    setGrouped(false);
    requestFocus(detailNode.key);
  };

  // 읽기 상세 패널이 닫힌 뒤 초점을 되살릴지 정하는 기록(WD-1762) — 패널이 초점을 쥔 채 사라졌는지, 사용자가 다른 화면으로 옮겨 가는 중인지.
  const readPanelHeldFocusRef = useRef(false);
  const readPanelLeavingRef = useRef(false);

  // 스키마 탭에서 타입 클릭 → 인스턴스 탭으로 이동하며 해당 타입만 필터(드릴다운 브리지).
  const drillDown = (type: string) => {
    // 패널에서 넘어온 경우 돌아왔을 때 옛 패널이 남지 않게 읽기 선택을 비운다(WD-1680)
    setReadSelectedTypeId(null);
    // 탭 이동은 한 박자 늦게 반영돼 그 사이 패널만 닫힌 렌더가 생긴다 — 저절로 닫힌 것으로 세지 않게 표시한다(WD-1762)
    readPanelLeavingRef.current = true;
    // WD-1654: 타입이 하나뿐이면 그 타입만 고르는 것이 곧 「전부 켬」이다. 정규화하지 않으면
    // 필터가 걸린 것으로 보여 「전체」 버튼·필터 배너가 불필요하게 뜨므로 null(전체)로 되돌린다.
    setActiveTypes(normalizeActiveTypes(new Set([type]), currentTypeNames));
    setTab('instance');
  };

  // 읽기 상세 패널 대상 — 매 렌더 현재 스키마에서 id 로 파생한다(다른 세션이 삭제하면 null 이 돼 오류 없이 닫힘).
  // 수정 모드(showEditor)에서는 편집 인스펙터가 그 자리를 쓰므로 패널을 만들지 않는다.
  const readEntity =
    tab === 'schema' && !showEditor && readSelectedTypeId != null
      ? (selectedSchema?.entities.find((e): e is typeof e & { id: number } => e.id === readSelectedTypeId) ?? null)
      : null;
  // 보던 타입이 사라져(다른 세션이 타입이나 온톨로지를 삭제) 패널이 저절로 닫히면, 패널 안에 있던 초점이 body 로 떨어지므로
  // 지금 탭으로 보낸다(WD-1762). 까닭을 가리지 않고 「지식 모델 읽기 화면에 남은 채 패널이 닫혔고 초점을 잃었다」로 본다 —
  // X·Esc 와 온톨로지 고르기는 초점이 이미 다른 자리에 있어 걸리지 않고, 패널 밖에 둔 초점도 옮기지 않는다.
  const readPanelOpen = readEntity !== null;
  const onReadView = tab === 'schema' && !showEditor;
  useEffect(() => {
    if (readPanelOpen) return;
    // 어느 길로 닫혔든 기록은 그때 쓰고 비운다 — 남겨 두면 다른 탭·수정 모드에서 돌아올 때 옛 기록으로 초점을 옮긴다.
    const closedByItself = readPanelHeldFocusRef.current && !readPanelLeavingRef.current;
    readPanelHeldFocusRef.current = false;
    readPanelLeavingRef.current = false;
    if (closedByItself && onReadView && isFocusDropped()) schemaTabRef.current?.focus();
  }, [readPanelOpen, onReadView]);
  // (WD-1785) 마지막 타입이 삭제돼 캔버스가 빈 상태 화면으로 바뀌면 타입 목록도 함께 사라져, 목록에 있던 초점이 body 로
  // 떨어진다 — 「지식 모델」 탭으로 보낸다. 온톨로지·탭 전환으로 목록이 사라진 때는 옮기지 않는다.
  const typeListHeldFocusRef = useRef(false);
  const committedOntologyIdRef = useRef(effectiveOntologyId);
  const schemaEmptied = tab === 'schema' && selectedSchema?.entities.length === 0;
  // 의존성 없이 매 커밋 돈다 — 다른 까닭(로딩·탭 이동)으로 사라진 때의 기록도 그때 비워야 나중에 잘못 쓰이지 않는다.
  useEffect(() => {
    const sameOntology = committedOntologyIdRef.current === effectiveOntologyId;
    committedOntologyIdRef.current = effectiveOntologyId;
    if (!typeListHeldFocusRef.current) return;
    typeListHeldFocusRef.current = false;
    if (sameOntology && schemaEmptied && isFocusDropped()) schemaTabRef.current?.focus();
  });
  // 그 타입이 주어이거나 목적어인 관계만 — 타입 id 가 있으면 id 로, 없으면 이름으로 맞춘다.
  const readRelations = readEntity
    ? (selectedSchema?.relations.filter(
        (r) =>
          r.subjectTypeId === readEntity.id ||
          r.objectTypeId === readEntity.id ||
          (r.subjectTypeId == null && r.subject === readEntity.type) ||
          (r.objectTypeId == null && r.object === readEntity.type),
      ) ?? [])
    : [];

  // 읽기 모드 타입 클릭 — 이름으로 id 를 찾아 읽기 선택에 올린다. 스키마에 없으면 무시한다.
  const openTypeDetail = (typeName: string) => {
    const id = selectedSchema?.entities.find((e) => e.type === typeName)?.id;
    if (id == null) return;
    setReadSelectedTypeId(id);
    setReadOpenSeq((n) => n + 1);
  };

  // 캔버스 Delete 키가 요청한 엔티티 타입 삭제 확인 대상(S3 Task 4) — id만 상태로 들고 있고 실제
  // entity/affectedRelations는 매 렌더 selectedSchema에서 파생한다(동시 편집으로 그 사이 타입이
  // 사라지면 find가 undefined를 내 다이얼로그가 조용히 안 뜬다). affectedRelationsFor는
  // EntityInspector와 공유하는 계산이다(ontology-validation.ts, 리뷰 M-3).
  const canvasDeleteEntity =
    canvasDeleteEntityId != null ? selectedSchema?.entities.find((e) => e.id === canvasDeleteEntityId) : undefined;
  // entity.id가 아니라 canvasDeleteEntityId(상태로 들고 있던 number)를 쓴다 — EntityTypeDef.id는
  // 레거시 폴백(엔티티에 id가 없는 스키마)을 감안해 타입상 optional이라 여기서 타입 좁히기가 안 된다.
  const canvasDeleteAffectedRelations =
    canvasDeleteEntity && selectedSchema && canvasDeleteEntityId != null
      ? affectedRelationsFor(selectedSchema, canvasDeleteEntityId)
      : [];
  // 캔버스/아웃라인 Delete 키가 요청한 관계 삭제 확인 대상(#420) — canvasDeleteEntity와 대칭으로 id만
  // 상태로 들고 실제 relation은 매 렌더 selectedSchema에서 파생한다(동시 편집으로 그 사이 관계가
  // 사라지면 find가 undefined를 내 다이얼로그가 조용히 안 뜬다).
  const canvasDeleteRelation =
    canvasDeleteRelationId != null ? selectedSchema?.relations.find((r) => r.id === canvasDeleteRelationId) : undefined;

  // 캔버스에서 Delete로 엔티티 타입 삭제를 요청 — EntityInspector의 isLastActiveType과 같은 조건
  // (isLastActiveEntityType, ontology-validation.ts, 리뷰 M-3)을 선반영한다(서버가 400으로 거부하는
  // "active 온톨로지의 마지막 타입" 삭제를 확인 다이얼로그까지 열어놓고 서버 문구로 되돌리면 이
  // 파일 전역 제약을 어긴다). 통과하면 확인 다이얼로그를 연다 — 실제 삭제는 그 다이얼로그의
  // onConfirm에서 일어난다(타입 삭제는 확인이 필수, 브리프 §상호작용).
  const requestDeleteEntity = (entityTypeId: number) => {
    if (!selectedSchema) return;
    if (isLastActiveEntityType(selectedSchema, selectedOntology?.status)) return;
    if (!selectedSchema.entities.some((e) => e.id === entityTypeId)) return;
    // 같은 타입에 대한 삭제가 이미 진행 중이면(확인 다이얼로그가 닫힌 뒤 응답을 기다리는 구간,
    // 리뷰 I-2) 다이얼로그를 다시 열지 않는다 — 다시 열면 사용자가 또 확인해 두 번째 DELETE가 나간다.
    if (deletingElementKeysRef.current.has(`entity:${entityTypeId}`)) return;
    setCanvasDeleteEntityId(entityTypeId);
  };

  // 캔버스/아웃라인에서 Delete로 관계 삭제를 요청 — requestDeleteEntity와 대칭(#420, 이전에는
  // 여기서 확인 없이 곧바로 deleteRelation을 호출했으나, 인스펙터 "관계 삭제" 버튼(#419)과 같은
  // DeleteConfirmDialog 확인 절차를 거치도록 통일한다). 통과하면 확인 다이얼로그를 연다 — 실제
  // 삭제는 그 다이얼로그의 onConfirm에서 일어난다.
  const requestDeleteRelation = (relationId: number) => {
    // 동시 편집으로 그 사이 관계가 이미 사라졌다면 조용히 무시한다. 없어도 치명적이진 않다(서버가
    // 404 → "이미 삭제된 요소입니다" 토스트로 설계된 경로를 타므로) — 다만 이 검사가 없으면 같은
    // 조작의 두 갈래(타입/관계)가 서로 다른 UX를 낸다.
    if (!selectedSchema?.relations.some((r) => r.id === relationId)) return;
    // 같은 관계에 대한 삭제가 이미 진행 중이면(확인 다이얼로그가 닫힌 뒤 응답을 기다리는 구간,
    // 리뷰 I-2) 다이얼로그를 다시 열지 않는다 — 다시 열면 사용자가 또 확인해 두 번째 DELETE가 나간다.
    if (deletingElementKeysRef.current.has(`relation:${relationId}`)) return;
    setCanvasDeleteRelationId(relationId);
  };

  /**
   * 두 탭이 공유하는 온톨로지 목록 게이트 — 목록에 따라 결정되는 상태면 그 화면을, 아니면 null 을 준다.
   * **순서가 곧 계약**이다: "지식 모델 없음"은 목록이 도착해서 실제로 비어 있을 때만 말할 수 있다 —
   * 목록의 로딩·에러도 effectiveOntologyId 를 null 로 만들기 때문에, 그 둘을 먼저 걸러내지 않으면
   * 매 첫 진입마다 없다고 단정했다가 뒤늦게 바뀌고, 목록이 실패하면 재시도 경로도 없이 그 오답에 갇힌다.
   * 지식 모델 탭이 예전에 이 게이트 없이 selectedOntology 만 봐서, 0개 테넌트에서 스켈레톤에 갇혔다.
   * 게이트를 띄울지는 위쪽 `ontologyListGated` 하나로 정한다 — 컨트롤 숨김(graphUnavailable)과는
   * 목록 로딩 구간만 어긋난다: 본문은 로딩 스켈레톤을 띄우지만(게이트), 컨트롤은 그 구간에 자리를
   * 미리 잡는다(자리 유지 WD-1041). 확정 상태(오류·403·없음)에서는 둘 다 숨김으로 다시 일치한다(WD-894).
   */
  const renderOntologyListGate = (emptyDescription: string) => {
    if (!ontologyListGated) return null;
    // 조회 권한이 없으면(403) 다시 시도해도 같다 — 재시도 버튼 대신 권한 안내를 보인다 (WD-126).
    if (isOntologyListError && isForbiddenError(ontologyListError)) {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <RestrictedNotice
            message="지식그래프를 볼 권한이 없습니다. 관리자에게 권한을 요청하세요."
            className="max-w-md"
            data-testid="ontology-forbidden"
          />
        </div>
      );
    }
    // 오류 뒤 오프라인 — 재시도는 보류만 되니 연결 대기로 보인다(WD-1705 리뷰 후속). 403 은 위에서 이미 걸렀다.
    if (listErrorOffline) {
      return <OfflineSlot target="지식 모델 목록을" testId="ontology-list-offline" />;
    }
    if (isOntologyListError) {
      return (
        <GraphError message="지식 모델 목록을 불러오지 못했습니다." onRetry={() => refetchOntologyList()} />
      );
    }
    if (isOntologyListLoading) return <GraphLoading />;
    // 오프라인 보류(WD-1705) — 로딩 다음, 「없음」보다 먼저 본다: 오류도 빈 목록도 아니라 기다림이라서
    // 순서를 뒤로 밀면 받은 목록 없는 오프라인 진입이 「아직 지식 모델이 없습니다」로 오인된다.
    if (ontologyListOffline) return <OfflineSlot target="지식 모델 목록을" testId="ontology-list-offline" />;
    if (effectiveOntologyId == null) {
      return (
        <GraphEmptyNoOntology
          description={emptyDescription}
          onCreate={canWriteOntology ? () => setCreateOpen(true) : undefined}
        />
      );
    }
    return null;
  };

  /**
   * 그래프 탐색(인스턴스) 탭 본문. 조기 반환의 **순서가 곧 계약**이라 JSX 인라인 삼항 대신 함수로 둔다.
   * 목록 게이트가 먼저고, 그래프 쿼리의 로딩·에러는 조회가 실제로 일어난 뒤에만 의미가 있으니 마지막이다.
   */
  const renderInstanceTab = () => {
    const gate = renderOntologyListGate(
      '그래프는 지식 모델에 적재된 데이터를 보여줍니다. 먼저 지식 모델을 만들어 주세요.',
    );
    if (gate) return gate;
    // 제한은 오류보다 먼저 본다 — 같은 isError 이지만 사용자에게는 다른 상태다(재시도로 풀리지 않는다).
    if (graphRestricted) return <GraphReadRestricted />;
    if (graphFailed) {
      return <GraphError message="그래프를 불러오지 못했습니다." onRetry={() => refetchGraph()} />;
    }
    // 제한·오류 다음, 로딩 앞 — 목록 게이트 뒤에서만 판정한다(WD-1704)
    if (graphOffline) return <GraphOffline />;
    if (isGraphLoading || !graph) return <GraphLoading />;
    return (
      <InstanceGraph
        graph={graph}
        activeTypes={activeTypes}
        search={search}
        onNodeSelect={openNode}
        // (WD-1398) 서랍이 보여 주는 노드(selected)가 캔버스 선택의 단일 원본 — 서랍 닫힘은 null 로 표현된다.
        selectedKey={selected?.key ?? null}
        detailPanelId={nodeDetailPanelId}
        focusKey={focus.key}
        focusSeq={focus.seq}
        grouped={grouped}
        palette={typePalette}
        onResetSearch={() => setSearch('')}
        onResetTypes={resetTypes}
        resetFocusRef={searchInputRef}
        // (WD-1353) 그래프는 지식 모델에 연결한 데이터가 적재돼야 채워진다 — 0건 빈 상태에서
        // 지금 할 수 있는 다음 행동이 지식 모델 탭이므로 그쪽으로 보내는 버튼을 연결한다.
        onOpenModel={() => setTab('schema')}
      />
    );
  };

  return (
    // 풀하이트 에디터 셸(디자인 시스템 Pattern D) — 고정 h-[600px] 대신 뷰포트를 채워 페이지 스크롤 클립을 없앤다.
    // Radix Tabs로 감싸 탭 a11y(role=tab)와 기존 E2E 셀렉터를 보존한다. 높이 체인 전 구간 min-h-0.
    <Tabs value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-col">
      {/* 툴바 — 좌: 패널 토글 + 제목 + 탭 전환, 우: 검색(인스턴스 탭 한정). */}
      {/* 모든 폭에서 줄바꿈을 허용한다 — 자리가 있으면 한 줄 48px(min-h-12), 모자라면 오른쪽 묶음이
          둘째 줄로 내려간다(WD-840). 이전에는 md 이상에서 flex-nowrap + h-12 로 강제해 768~1279px 에서
          오른쪽 컨트롤(선택기·버튼)이 툴바 밖으로 밀려 가려졌다. 좁은 폭의 줄바꿈은 320px 리플로우
          (#345 SC 1.4.10)와 640~768px 겹침(#402)도 함께 막는다.
          WD-883·WD-891: 공용 탭 줄이 40px(트리거 33px — tabs.tsx)로 커져 py-1 이면 8+40+1=49px 로 한 줄 48px(min-h-12,
          WD-813)를 넘는다 — 세로 여백을 py-0.5(2px)로 줄이면 40+4+1=45px 로 되어 48px 가 고정되고,
          items-center 덕분에 탭과 툴바 모서리 간격도 3.5px 로 같다. */}
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-0.5">
        {/* (리뷰 MIN-5) 편집 모드에서는 숨긴다 — ModelOutline이 TypeFilterPanel과 달리 collapsed prop을
            받지 않아, 편집 모드에서 이 버튼을 누르면 aria-pressed만 바뀌고 화면은 그대로였다(무력한 컨트롤).
            (#414) sm(640px) 미만에서는 TypeFilterPanel 자체가 collapsed 상태와 무관하게 항상 숨으므로
            이 토글도 함께 숨긴다 — 안 그러면 눌러도 아무 효과가 없는 죽은 컨트롤이 된다.
            그래프가 없는 상태(graphUnavailable 주석 참고)에서도 눌러도 소용없으니 숨긴다.
            로딩 구간(WD-1041)에는 숨기지 않고 자리만 잡으려고 비활성으로 그린다 — 응답과 함께 토글이
            새로 생기면 그 등장이 제목 h1 을 밀어 진입 레이아웃 시프트가 났다.
            그래프 0건(WD-1354)·조회 실패·읽기 제한(WD-1372)에는 보이지 않게(invisible) 자리만 지킨다 — 그 응답에 토글이 사라지면 제목이 밀린다. */}
        {!showEditor && showFilterChrome && (
          <Button
            variant="ghost"
            size="icon"
            className={cn('hidden h-8 w-8 sm:inline-flex', slotHidden)}
            onClick={() => setFilterCollapsed((v) => !v)}
            aria-label={filterCollapsed ? '타입 필터 펼치기' : '타입 필터 접기'}
            aria-pressed={!filterCollapsed}
            disabled={reservingControlSpace}
          >
            {filterCollapsed ? <PanelLeft className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </Button>
        )}
        {/* whitespace-nowrap 없으면 640~900px 대역에서 한글(CJK) 텍스트가 글자 단위로
            줄바꿈 기회를 허용해 min-content가 사실상 "1글자 폭"이 되고, 형제 요소(탭·아이콘)에
            밀려 h1이 세로로 찌그러진다(#402). shrink-0으로 다른 flex item에 밀려 줄어드는 것도 막는다. */}
        {/* WD-813: 문구는 사이드바 그룹 이름 — 탭 이름이면 옆 활성 탭과 겹친다. */}
        <PageHeading className="shrink-0 whitespace-nowrap">
          지식그래프
        </PageHeading>
        <TabsList onKeyDown={handleTabListKeyDown}>
          <TabsTrigger ref={instanceTabRef} value="instance" {...tabReselectProps('instance')}>그래프 탐색</TabsTrigger>
          <TabsTrigger ref={schemaTabRef} value="schema" {...tabReselectProps('schema')}>지식 모델</TabsTrigger>
        </TabsList>
        {/* 온톨로지 선택기(고정 220px)까지 들어오며 항목이 늘었다 — 이 그룹도 outer 툴바처럼 모든 폭에서
            줄바꿈을 허용해야 320px 리플로우(#345)·640~900px 겹침(#402)·768~1279px 넘침(WD-840)이 깨지지 않는다. */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
          {/* 온톨로지 선택기 — 두 탭이 공유한다(#677 후속). 편집 권한(ontology:write)이 없으면 관리 진입점은 없다. */}
          {ontologies && ontologies.length > 0 && (
            <OntologySelect
              ontologies={ontologies}
              value={effectiveOntologyId}
              onChange={setSelectedOntologyId}
              onManage={canWriteOntology ? () => setManageOpen(true) : undefined}
              triggerRef={ontologySelectRef}
              onOpenChange={(open) => {
                // 콤보를 여는 순간 목록을 다시 받아 지워진 온톨로지가 항목에 남지 않게 한다(WD-1715).
                if (open) refetchOntologyListForDeletion();
              }}
            />
          )}
          {tab === 'schema' && canWriteOntology && (
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              새 지식 모델
            </Button>
          )}
          {/* 요소 단위 편집기 모드 토글(S2) — 전체 문서를 왕복시키던 모달(OntologyEditDialog)은
              Task 6에서 제거됐고, 이 토글이 유일한 편집 진입점이다. 라벨은 "편집"이 아니라 "수정
              모드"를 그대로 유지한다 — 원래는 모달의 "편집" 버튼과 Playwright getByRole 부분 일치
              strict mode 충돌을 피하기 위한 이름이었지만, 지금은 순전히 하위 호환 때문이다: 다수의
              기존 E2E가 이미 "수정 모드" 텍스트로 이 버튼을 찾으므로 이름을 바꾸면 그 셀렉터가 전부
              깨진다. 같은 canEdit 조건을 재사용한다: 편집 권한이 없거나 archived 온톨로지에는 노출되지 않는다. */}
          {tab === 'schema' && canEdit && selectedSchema && (
            <Button
              variant={modelEditMode ? 'secondary' : 'outline'}
              size="sm"
              className="gap-1.5"
              onClick={() => {
                // 껐다 다시 켰을 때 이전 세션의 선택이 새어 나오지 않도록 토글 자체에서 초기화한다
                // (온톨로지 전환 리셋과 별개 경로 — 저건 effectiveOntologyId가 바뀔 때만 돈다).
                setModelEditMode((v) => !v);
                // 읽기 상세 패널은 수정 모드 진입 때 닫고, 끌 때도 선택 없음으로 돌아온다(WD-1680)
                setReadSelectedTypeId(null);
                applyModelSelection(null);
                setCreatingRelation(false);
                setCreatingEntity(false);
                setOutlineExpanded(false);
                // 초기화 경로라 응답 자격도 함께 잃는다 — 카운터를 올려 진행 중인 생성 응답을 무효화(WD-1420)
                invalidateCreations();
              }}
              aria-pressed={modelEditMode}
            >
              <PenLine className="h-4 w-4" />
              수정 모드
            </Button>
          )}
          {/* showEditor 여부와 무관하게 항상 마운트한다(IMP-2) — 편집기를 껐다 켤 때 saveState가
              이미 idle이 아닌 채로 컴포넌트가 새로 생기면(리전과 초기 내용이 같은 순간에 나타나면)
              스크린리더가 그 내용을 낭독하지 않는다. state가 계속 idle이면 시각적으로도 아무 것도
              그리지 않으므로 편집 모드 밖에서 툴바에 잡음이 늘지 않는다. */}
          {/* 404 실패는 saveState를 'error'로 만들지만 재시도 대상이 아니다(대상이 이미 삭제됨) —
              canRetry로 그 경우만 걸러 dead 버튼을 그리지 않는다(Task 4 리뷰 I-2). */}
          <SaveStatusChip
            state={saveState}
            onRetry={canRetry ? retry : undefined}
            // 캔버스 이름 입력은 초점을 잃으면 취소돼 그 실패가 거둬진다 — 「재시도」를 누르는 동안에는 초점을 입력에 둔다(WD-1734)
            onRetryMouseDown={(e) => {
              if (renameInputRef.current) e.preventDefault();
            }}
          />
          {/* search-first: 검색을 캔버스 위 별도 줄이 아닌 툴바로 승격(인스턴스 탭에서만 의미 있음, WD-28). */}
          {showGraphTools && (
            <>
              {/* 최소 폭(min-w-48)을 둬 좁은 화면(md 미만)에서는 온톨로지 선택 상자 옆에서 90px 로 줄지 않고 다음 줄로 내려간다(WD-373).
                  다음 줄에서는 flex-1 로 넓어져(최대 max-w-sm) 검색어가 보인다.
                  md~xl 은 128px(w-32, 최소도 같게)로 두고 2xl 부터 256px — 1280px(사이드바 펼침, 툴바 약 992px)에서
                  기준 시각·새로고침 자리(112px, WD-1691)까지 한 줄에 들어가도록 줄였다(WD-840·WD-1691). */}
              <SearchInput placeholder="이름 검색" value={search} onChange={setSearch} inputRef={searchInputRef} className={cn('min-w-48 md:min-w-32 md:w-32 2xl:w-64', slotHidden)} />
              {/* 타입 묶기 토글 — 타입별 compound 번들로 접어 밀집을 줄인다. */}
              <Button
                variant={grouped ? 'secondary' : 'ghost'}
                size="sm"
                className={cn('gap-1.5', slotHidden)}
                onClick={() => setGrouped((v) => !v)}
                aria-pressed={grouped}
              >
                <Boxes className="h-4 w-4" />
                타입 묶기
              </Button>
              {/* WD-1691: 기준 시각·새로고침 — 낡은 그래프를 최신으로 오인하지 않게. 그래프가 있고 읽을 수 있으며 온라인일 때만(숨김 사유는 graphUnavailable 주석 참고) */}
              {/* 보이지 않는 동안(응답 대기·0건·조회 실패·읽기 제한·오프라인)에는 같은 폭의 빈 자리를 둬, 응답이 와서
                  컨트롤이 생기거나 사라질 때 툴바가 줄바꿈되며 그래프 영역·제목이 밀리지 않게 한다(WD-1354 와 같은 이유). */}
              {!!graph && !graphUnavailable && isOnline ? (
                <GraphFreshnessControl
                  dataUpdatedAt={graphDataUpdatedAt}
                  isFetching={isGraphFetching}
                  isError={isGraphError}
                  onRefresh={() => void refetchGraph({ cancelRefetch: false })}
                />
              ) : (
                <div aria-hidden="true" className={GRAPH_FRESHNESS_SLOT_CLASS} />
              )}
            </>
          )}
        </div>
      </div>

      {/* WD-1706: 무효 요청 안내 — 두 탭이 공유하는 툴바 아래 자리라 어느 탭에서 열어도 보인다. */}
      {invalidOntologyRequest != null && (
        <div className="px-3 pt-2 [overflow-wrap:anywhere]" data-testid="ontology-request-missing-banner">
          <InlineBanner variant="warning" icon={<AlertTriangle />}>
            요청한 지식 모델({invalidOntologyRequest})을 찾을 수 없어 다른 지식 모델을 표시합니다.
          </InlineBanner>
        </div>
      )}

      {/* WD-1715: 보던 온톨로지가 다른 세션에서 삭제됨 — 위 무효 요청 안내와 같은 자리(툴바 아래, 두 탭 공유)다. */}
      {deletedNotice != null && (
        <div className="px-3 pt-2 [overflow-wrap:anywhere]" data-testid="ontology-deleted-banner">
          <InlineBanner variant="warning" icon={<AlertTriangle />}>
            {/* 문구는 지금 목록으로 고른다 — 그 뒤 다른 세션이 온톨로지를 만들면 문구도 따라간다 */}
            {(ontologies?.length ?? 0) > 0
              ? `보고 있던 지식 모델(${deletedNotice.domain})이 삭제되어 다른 지식 모델을 표시합니다.`
              : `보고 있던 지식 모델(${deletedNotice.domain})이 삭제되었습니다.`}
          </InlineBanner>
        </div>
      )}

      {/* WD-1834: 표 데이터 변경이 아직 그래프에 반영되지 않았음을 알린다. 오프라인이면 낡은 상태를 단정하지 않도록 감춘다. */}
      {graphSyncEnabled && isOnline && (
        <GraphSyncBanner
          syncs={graphSyncs.data ?? undefined}
          retrying={retryGraphSyncs.retrying}
          onRetry={retryGraphSyncs.mutate}
          focusFallbackRef={instanceTabRef}
        />
      )}

      {/* 본문 — [좌측 타입 필터] · [그래프 캔버스 + 인스펙터].
          @container/kg-body(WD-130): 편집 모드의 목록·편집 패널 배치를 창 폭이 아니라 이 본문의 실제 폭으로
          정한다 — 사이드바·AI 챗 패널이 열리면 같은 창 폭에서도 본문이 수백 px 줄어들기 때문이다.
          기준 폭(856/640/536px)의 근거는 ModelOutline.tsx와 아래 인스펙터 pane 주석 참고. */}
      <div className="@container/kg-body flex min-h-0 flex-1">
        {/* 좌측 패널 — 편집 모드(showEditor)에서는 타입 필터 대신 아웃라인(타입/관계 목록)을 보여준다.
            아웃라인은 selectedSchema만 다룬다(편집 대상이 항상 선택된 온톨로지이므로 bare schema 분기가 없다).
            읽기 모드는 기존 그대로: resolution 그룹핑 + 개수 + 토글 필터(접기 가능).
            두 탭이 selectedOntologyId를 공유하므로(#677 후속) filterEntities(=selectedSchema.entities)가
            어느 탭에서나 캔버스가 실제로 보여주는 것과 같은 온톨로지의 타입 어휘다. */}
        {/* 좁은 본문에서 목록 대신 남는 접기 막대(WD-130) — 넓은 본문·목록 펼침 중에는 스스로 숨는다. */}
        {showEditor && selectedSchema && (
          <ModelOutlineRail
            expanded={outlineExpanded}
            onExpand={() => setOutlineExpanded(true)}
            buttonRef={outlineRailButtonRef}
          />
        )}
        {showEditor && selectedSchema ? (
          <ModelOutline
            schema={selectedSchema}
            selected={modelSelected}
            onSelect={selectModelElement}
            // elementMutations 를 그대로 넘긴다 — 제출 토큰은 래퍼가 아니라 폼의 onSubmitStart
            // 경로로 잡으므로 공용 래퍼가 필요 없다.
            mutations={elementMutations}
            // 생성 폼을 열 때도 좁은 본문의 펼친 목록을 접어 편집 패널 자리를 내준다(WD-130, selectModelElement와 같은 규칙).
            onAddRelation={() => {
              // onAddEntityType 과 같이 조기 return 앞에서 요청한다 — 첫 칸은 「주어 타입」(WD-2051).
              requestCreateFormFocus('relation');
              // 같은 폼이 이미 열려 있으면(POST 대기 중 재클릭 포함) 무효화하지 않는다 — 무효화하면
              // 진행 중 응답의 토큰이 카운터와 어긋나 응답이 무시돼, 폼이 제출한 이름을 담은 채 남고
              // 사용자는 같은 이름을 다시 제출해 중복 오류를 만든다(WD-1420 리뷰 후속 1).
              // 다만 좁은 본문에서 목록을 펼친 채 재클릭하면 폼이 가려 있으므로 목록만 다시 접는다
              // (무효화 없이도 바꿀 수 있는 상태 — 재클릭이 「아무 일도 안 함」이 되지 않게 한다).
              if (creatingRelation) {
                setOutlineExpanded(false);
                return;
              }
              applyModelSelection(null);
              setCreatingEntity(false);
              // 반대 폼 열기 = 맥락 변경 — 진행 중이던 entity 생성 응답의 자격을 잃는다(WD-1420).
              // 새 폼의 자격은 제출할 때 beginSubmit 이 잡는다 — 열기에서 잡지 않는다
              // (열기에서 살리면 앞 응답이 새 폼을 덮는 결함이 그대로다).
              invalidateCreations();
              setOutlineExpanded(false);
              setCreatingRelation(true);
              relationFormSubmitTokenRef.current = null;
            }}
            onAddEntityType={() => {
              // 연 폼의 첫 칸으로 초점을 옮긴다 — 이미 열려 있는 재클릭도 포함해 조기 return 앞에서 요청(WD-2051).
              requestCreateFormFocus('entity');
              // 위 onAddRelation 과 같은 이유 — 같은 폼 재클릭은 무효화하지 않고, 좁은 본문에서
              // 목록만 다시 접어 가려 있던 폼을 드러낸다(WD-1420 리뷰 후속 1).
              if (creatingEntity) {
                setOutlineExpanded(false);
                return;
              }
              applyModelSelection(null);
              setCreatingRelation(false);
              // 반대 폼 열기 = 맥락 변경 — 진행 중이던 relation 생성 응답의 자격을 잃는다(WD-1420).
              // 자격은 제출 때만 잡는다(onAddRelation과 대칭).
              invalidateCreations();
              setOutlineExpanded(false);
              setCreatingEntity(true);
              entityFormSubmitTokenRef.current = null;
            }}
            addEntityTypeButtonRef={addEntityTypeButtonRef}
            addRelationButtonRef={addRelationButtonRef}
            selectedItemRef={outlineSelectedItemRef}
            onDirtyChange={makeModelDirtyReporter('outline')}
            expanded={outlineExpanded}
            onExpandedChange={setOutlineExpanded}
            railButtonRef={outlineRailButtonRef}
            onSearchChange={handleOutlineSearchChange}
          />
        ) : keepGraphSlot ? (
          // 그래프 0건(WD-1354)·조회 실패·읽기 제한(WD-1372) — 패널은 숨기고 같은 폭의 빈 칸만 남겨, 응답 전 패널에서 넘어올 때 그래프 영역이 밀리지 않게 한다.
          // 꾸밈 자리라 낭독·포커스 대상이 아니다.
          <div
            className={typeFilterPanelRootClass(filterCollapsed)}
            data-testid="type-filter-panel-empty-slot"
            aria-hidden="true"
          />
        ) : graphUnavailable ? null : reservingControlSpace ? (
          // graphUnavailable(사유는 그 주석 참고)이면 숨기고, 로딩 중에는 자리만 스켈레톤으로 잡는다(WD-1041) —
          // 패널이 응답과 함께 새로 생기면 그 등장이 오른쪽 그래프 영역을 밀어 진입 레이아웃 시프트가 났다.
          <TypeFilterPanelSkeleton collapsed={filterCollapsed} />
        ) : (
          // 숨김 사유(graphUnavailable 주석 참고)가 없을 때만 그린다.
          <TypeFilterPanel
            entities={filterEntities}
            graph={graph}
            activeTypes={activeTypes}
            onToggle={toggleType}
            onReset={resetTypes}
            collapsed={filterCollapsed}
            // (#413) 이름 검색 배지 반영 — 검색 UI가 인스턴스 탭에만 있으므로 그 탭에서만 전달한다.
            // 스키마 탭은 검색어 입력 자체가 불가능하니 항상 빈 문자열(=전체 개수)로 둔다.
            search={tab === 'instance' ? search : ''}
            palette={typePalette}
            // WD-1722: 온톨로지가 바뀌면 캐시된 목록이라도 앞쪽 행부터 그린다.
            listKey={effectiveOntologyId}
            searchInputRef={typeFilterInputRef}
            // (WD-1785) 남은 칩이 없으면 「지식 모델」 탭으로. 그래프 탐색 탭에서는 그 탭으로 보내지 않는다.
            fallbackFocusRef={tab === 'instance' ? undefined : schemaTabRef}
            // WD-1697: 지식 모델 탭에서만 검색어를 받는다 — 그래프 탐색 탭에는 SchemaGraph 가 없어 쓸 데가 없고,
            // 입력마다 페이지 전체를 다시 그릴 이유도 없다. 탭을 떠나면 콜백이 사라지며 패널이 ''로 정리하고,
            // 돌아오면 새 콜백으로 지금 검색어를 다시 알린다.
            onSearchChange={tab === 'schema' ? setModelTypeSearch : undefined}
          />
        )}

        {/* 그래프 캔버스 + 인스펙터(도킹) 영역 — 드로어 도킹 검증용 testid 유지.
            본문이 536px(목록 256 + 캔버스 280) 미만인데 좁은 본문에서 목록을 펼치면 목록과 캔버스가 나란히
            들어갈 수 없어, 목록이 이 영역 자리를 대신 차지한다(WD-130 — 겹치는 서랍 대신 같은 줄의 패널). */}
        <div
          className={cn(
            // kg-canvas 컨테이너: 읽기 상세 패널의 시트 전환을 본문 폭이 아니라 이 영역 자체 폭으로 판단한다(WD-1680)
            // group/kg-canvas: 노드 상세 시트가 있을 때 키보드 목록이 그 위로 줄어들게 한다(WD-1763)
            // container 를 size 로 두는 까닭: 시트와 그 위로 비키는 목록·버튼이 부모 높이가 달라도 같은 값(cqh)을 쓰게 한다.
            // --kg-sheet-height: 기본 65%. 낮은 영역에서는 화면 조절 버튼 자리(7.5rem)를 남기되 절반보다 낮아지지 않는다.
            '[container:kg-canvas/size] [--kg-sheet-height:clamp(50cqh,calc(100cqh-7.5rem),65cqh)]',
            'group/kg-canvas relative flex min-w-0 flex-1 overflow-hidden',
            showEditor && outlineExpanded && '@max-[536px]/kg-body:hidden',
          )}
          data-testid="instance-graph-panel"
        >
          {/* min-w-[280px]: flex 기본 min-width:auto 때문에 그래프가 안 줄어들어 인스펙터가 밖으로
              잘리는 것을 막으면서(원래 min-w-0의 목적), 동시에 캔버스 자체가 280px 밑으로는 줄어들지
              않게 하한을 둔다(#403 방어 가드). 편집 모드의 목록·편집 패널은 본문 폭(@container/kg-body)
              기준으로 이 하한이 지켜질 때만 캔버스 옆에 붙는다(WD-130). 읽기 모드의 TypeFilterPanel은
              창 폭 sm(640px) 미만에서 숨는다(#414).
              편집 모드에서 본문이 640px(접기 막대 40 + 캔버스 280 + 편집 패널 320) 미만이면 편집 패널을
              캔버스 옆에 붙일 폭이 없다 — 그때는 편집 패널이 캔버스 자리를 대신 차지하고(✕로 닫으면 캔버스가
              돌아온다), 캔버스 혼자일 때는 하한을 풀어 접기 막대 옆 남은 폭을 다 쓴다(320px 창에서 280px
              하한이 본문 밖으로 밀려 잘리던 것을 막는다). */}
          <div
            className={cn(
              'relative min-w-[280px] flex-1',
              showEditor && '@max-[640px]/kg-body:min-w-0',
              showEditor && inspectorHasContent && !outlineExpanded && '@max-[640px]/kg-body:hidden',
            )}
          >
            {/* 타입 필터가 걸려 있는데 필터 패널이 숨는 좁은 화면(sm=640px 미만, #414)에서는 걸린 필터를 알리고 풀 수단이 없었다 —
                「지식 모델」에서 타입을 눌러(드릴다운) 넘어오면 그 타입만 걸러진 채 「노드 N개, 관계 0개」처럼만 보였다(WD-384).
                그 폭에서만 캔버스 위에 칩과 「전체 보기」를 둔다. sm 이상은 왼쪽 패널에 눌린 칩이 보이므로 그대로 둔다. */}
            {/* 데이터를 기다리는 동안(목록·스키마 오프라인 보류 포함)은 걸 대상이 없어 칩이 연결 대기 안내 위에 뜨지 않게 뺀다(WD-1705 코드 리뷰). */}
            {!showEditor && !graphUnavailable && !filterChipPending && activeTypes !== null && (
              <div
                className="absolute left-2 top-2 z-10 flex max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-full border bg-background/95 py-0.5 pl-3 pr-1 text-xs shadow-sm sm:hidden"
                data-testid="active-type-filter-chip"
                data-graph-overlay // (WD-1896) 접기 버튼을 화면 안으로 옮길 때 이 칩 아래는 피한다
              >
                {/* 타입 이름(최대 2개)이 길면 한 덩어리 truncate 가 꼬리의 「만 보는 중」부터 잘라 무슨 배너인지 알 수 없었다(WD-1642).
                    이름과 접미사를 나눠 이름만 말줄임(min-w-0 truncate)하고 접미사(shrink-0)는 늘 보이게 한다. 잘린 이름은 title 로 전체를 남긴다.
                    둘 사이에 공백·gap 을 두지 않는다 — 한국어 조사처럼 붙여 읽히도록 「Building만 보는 중」으로 이어 붙인다. */}
                <span className="flex min-w-0">
                  <span
                    className="min-w-0 truncate"
                    title={activeTypeNames}
                    data-testid="active-type-filter-label"
                  >
                    {activeTypes.size === 0 ? '선택한 타입 없음' : activeTypes.size <= 2 ? activeTypeNames : `${activeTypes.size}개 타입`}
                  </span>
                  {/* 0개 선택이면 「만 보는 중」이 어색하므로(「선택한 타입 없음만 보는 중」) 접미사를 뺀다 — WD-1641 */}
                  {activeTypes.size > 0 && (
                    <span className="shrink-0" data-testid="active-type-filter-suffix">
                      만 보는 중
                    </span>
                  )}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0 rounded-full px-2 text-xs"
                  onClick={resetTypes}
                >
                  전체 보기
                </Button>
              </div>
            )}
            <TabsContent value="schema" className="m-0 h-full">
              {/* 목록 게이트(renderOntologyListGate)를 먼저 통과해야 선택된 온톨로지의 스키마 상태를 본다. */}
              {renderOntologyListGate(
                '지식 모델은 무엇을 추출할지(타입)와 어떻게 이어질지(관계)를 정의합니다.',
              ) ?? (isSelectedSchemaError && !schemaErrorOffline ? (
                <GraphError message="지식 모델을 불러오지 못했습니다." onRetry={() => refetchSelectedSchema()} />
              ) : schemaPending ? (
                // 오프라인 보류(WD-1705) — 스켈레톤 앞: 보류는 오류도 빈 스키마도 아니라 기다림이라서 스켈레톤에 두면
                // 받은 스키마 없는 오프라인 진입이 끝없는 로딩으로 오인된다. 일시 오류 뒤 오프라인도 여기로 온다 —
                // 「다시 시도」는 눌러도 보류만 되므로 연결 대기를 보인다(리뷰 후속).
                <OfflineSlot target="지식 모델을" testId="ontology-schema-offline" />
              ) : !selectedSchema || !selectedOntology ? (
                <GraphLoading />
              ) : (
                <div className="flex h-full flex-col p-3">
                  {/* 비-active 상태 안내 — active면 null을 반환해 아무것도 차지하지 않는다. */}
                  {/* 목록 요약 entityCount 는 요소 CRUD 뒤 낡으므로, 살아 있는 스키마의 타입 수로 활성화 가능 여부를 판정한다(WD-1710). */}
                  <OntologyStatusBanner ontology={{ ...selectedOntology, entityCount: selectedSchema.entities.length }} />
                  <div className="min-h-0 flex-1">
                    {selectedSchema.entities.length === 0 ? (
                      <OntologyEmptyState
                        // 전체 문서 모달이 사라졌으므로(Task 6) CTA("첫 타입 만들기")는 수정 모드를
                        // 켠다. S3 Task 4부터는 생성 폼(creatingEntity)까지 함께 열어 CTA 한 번으로
                        // 첫 타입을 만드는 곳까지 도달한다 — 모드만 켜면 사용자가 아웃라인의 "타입
                        // 추가"를 다시 찾아야 했다(OntologyEmptyState.tsx 주석 참고). 예전엔 인스펙터
                        // pane이 창 폭 1280px 미만에서 통째로 숨어(xl:block, 리뷰 M-4) 1024px 창에서는
                        // 생성 폼이 열려도 보이지 않아 "수정 모드만 켜진" 것처럼 보였다(WD-130). 이제 좁은
                        // 본문에서도 생성 폼이 있으면 편집 패널이 붙으므로 CTA가 약속한 폼이 실제로 보인다.
                        onDefine={
                          canEdit
                            ? () => {
                                setModelEditMode(true);
                                setOutlineExpanded(false);
                                // 반대 폼 열기와 같은 규칙 — 맥락을 무효화하고 자격은 제출 때만
                                // 잡는다(대칭 — 빈 스키마라 사실상 도달하지 않아도 CTA 가 비대칭으로
                                // 남으면 나중에 깨지기 쉽다)(WD-1420). 같은 폼이 이미 열려 있으면
                                // 무효화하지 않는다 — 재클릭이 진행 중 응답을 무시하게 만들지 않는다
                                // (WD-1420 리뷰 후속 1, onAddEntityType과 동일).
                                // CTA 도 「타입 추가」처럼 「타입 이름」으로 초점을 옮긴다(WD-2051).
                                requestCreateFormFocus('entity');
                                if (creatingEntity) return;
                                invalidateCreations();
                                // 빈 모델에서 「관계 추가」를 먼저 눌렀으면 관계 안내가 떠 있다 — 닫아야 타입 폼이 보인다(WD-2051).
                                setCreatingRelation(false);
                                setCreatingEntity(true);
                                entityFormSubmitTokenRef.current = null;
                              }
                            : undefined
                        }
                      />
                    ) : (
                      <SchemaGraph
                        schema={selectedSchema}
                        // 읽기 모드: 타입을 누르면 상세 패널을 연다(그래프 탐색은 패널 버튼으로, WD-1680).
                        // 편집 모드의 SchemaGraph 는 onTypeClick 을 쓰지 않아 동작 변화가 없다.
                        onTypeClick={showEditor ? drillDown : openTypeDetail}
                        detailTypeId={readEntity?.id ?? null}
                        detailOpenSeq={readOpenSeq}
                        // 타입 필터 패널(#411) — 인스턴스 탭(InstanceGraph)에만 전달되던 activeTypes를
                        // 스키마 탭에도 흘려보낸다. 칩을 꺼서 필터를 걸면 스키마 캔버스에서도 해당
                        // 타입 노드/트리플이 실제로 숨어야 한다(그전엔 칩 상태만 바뀌고 캔버스는 무반응).
                        activeTypes={activeTypes}
                        // 0개 선택 안내의 「타입 필터 초기화」 — 전체(null)로 되돌린다(WD-1641)
                        onResetTypes={resetTypes}
                        // WD-1697: 패널·아웃라인의 검색어 — 검색 결과 개수 낭독과 sr-only 요약에 반영한다.
                        typeSearch={modelTypeSearch}
                        relationSearch={modelRelationSearch}
                        // WD-1722: 온톨로지가 바뀌면 큰 스키마의 첫 채우기를 다시 프레임마다 나눈다.
                        ontologyId={effectiveOntologyId}
                        // 상세 패널이 열린 타입을 목록 항목의 펼침으로 알린다 — readEntity 에서 파생해 이름 변경·삭제를 따라간다(WD-1806).
                        detailType={readEntity?.type ?? null}
                        detailPanelId={typeDetailPanelId}
                        resetFocusRef={modelResetFocusRef}
                        // (WD-1785) 칩·검색으로 타입 목록이 비면(캔버스는 남음) 「지식 모델」 탭으로 초점을 보낸다.
                        fallbackFocusRef={schemaTabRef}
                        // 타입이 0개가 되면 캔버스째 사라지므로 위 effect 가 이 기록을 보고 옮긴다.
                        listHeldFocusRef={typeListHeldFocusRef}
                        editing={showEditor}
                        selected={modelSelected}
                        onSelectEntity={(id) => selectModelElement({ kind: 'entity', id })}
                        onSelectRelation={(id) => selectModelElement({ kind: 'relation', id })}
                        // 선택 알림을 늦추는 사이 온 생성 응답이 방금 누른 것을 덮지 않게 누른 즉시 무효로 한다(WD-1420·WD-1869).
                        // 늦춘 선택은 버려질 수도 있어, 응답이 무시될 폼은 여기서 닫는다 — 남으면 같은 이름을 다시 제출하게 된다.
                        onCanvasPick={() => {
                          invalidateCreations();
                          closeStaleCreateForm('entity');
                          closeStaleCreateForm('relation');
                        }}
                        // 늦춘 캔버스 선택이 방금 연 만들기 폼이나 목록을 닫지 않게 알린다(WD-1869)
                        createForm={creatingEntity ? 'entity' : creatingRelation ? 'relation' : null}
                        outlineExpanded={outlineExpanded}
                        // 캔버스 핸들 드래그 관계 생성(S3 Task 2) — SchemaGraph는 read 모드에도 쓰이는
                        // 유일한 캔버스라 API 계층에 직접 묶지 않는다(팀 확인, task-2-brief 설계 노트
                        // 논의). 제스처 감지·인라인 입력·로컬 검증은 SchemaGraph가 맡고, 실제 저장은
                        // 여기서 mutations.addRelation을 호출해 처리한다 — RelationInspector의
                        // CreateRelationForm과 정확히 같은 API 호출·응답 처리(성공 시 id로 선택 전환).
                        // description은 빈 문자열로 시작한다(캔버스 드래그는 이름만 빠르게 정하는
                        // 경로라 브리프가 그렇게 설계했다) — 필요하면 선택된 인스펙터에서 이어 쓴다.
                        onConnect={async (subjectTypeId, objectTypeId, relationName) => {
                          // 캔버스 경로도 같은 가드를 쓴다 — 제출 직전 카운터를 한 칸 올려 토큰으로
                          // 잡고, 응답 시점의 카운터와 비교해 맥락이 바뀌었으면 선택을 덮지 않는다(WD-1420)
                          const token = beginSubmit();
                          const result = await elementMutations.addRelation({
                            subjectTypeId,
                            relation: relationName,
                            objectTypeId,
                            description: '',
                          });
                          // 실패하면 그냥 끝 — 남는 상태가 없다. 토큰은 이 클로저에만 있고 전역 표식을
                          // 남기지 않으므로, 실패한 요청이 다음 맥락의 응답을 살려주지 않는다(리뷰 5).
                          if (result?.relation.id == null) {
                            // 캔버스 관계 생성 실패 — 이 시도가 카운터를 올려 아웃라인 관계 폼 응답이
                            // 무시될 판이면 폼만 닫는다(WD-1420 리뷰 후속 1).
                            closeStaleCreateForm('relation');
                            return false;
                          }
                          // 대기 중 요소 선택·온톨로지 변경·새 생성 제출로 카운터가 오르면 선택만
                          // 바꾸지 않는다 — 인라인 입력은 닫고(true) 기존 선택·초점을 그대로 둔다(WD-1420)
                          if (token !== creationEpochRef.current) return true;
                          // selectModelElement가 creatingRelation/creatingEntity/기존 modelSelected를
                          // 함께 정리해 준다 — 아웃라인·캔버스 클릭 선택과 동일한 사후 정리.
                          selectModelElement({ kind: 'relation', id: result.relation.id });
                          return true;
                        }}
                        conflictOpen={elementMutations.editConflict != null}
                        resending={elementMutations.resending}
                        renameInputRef={renameInputRef}
                        // 캔버스 인라인 리네임(S3 Task 3) — EntityInspector의 이름 필드(useAutosaveText)와
                        // 정확히 같은 API 호출을 쓴다. 값이 안 바뀐 경우·중복 이름은 SchemaGraph가 이미
                        // 걸러(validateEntityTypeName) 여기 도달하지 않으므로, 이 콜백은 호출·응답 처리만
                        // 담당한다. 선택 상태는 건드리지 않는다 — 리네임은 이미 선택돼 있던(또는 아무것도
                        // 선택 안 된) 노드의 이름만 바꾸는 조작이라, 관계 생성·타입 생성과 달리 "결과를
                        // 이어서 편집하러 인스펙터를 열어야 한다"는 요구가 없다.
                        onRenameEntity={async (entityTypeId, nextName, currentName, options) => {
                          // 기준값을 싣는다 — 실패가 칩에 남아 나중에 「재시도」해도 남이 바꾼 이름을 경고 없이 덮지 않게(WD-1734)
                          const result = await elementMutations.updateEntityType(
                            entityTypeId,
                            { type: nextName, expected: { type: currentName } },
                            options,
                          );
                          return result != null;
                        }}
                        // 빈 캔버스 더블클릭 생성(S3 Task 3) — description/naming 빈 문자열 + resolution
                        // 'embedding' 기본값은 CreateEntityTypeForm(EntityInspector.tsx)과 동일해야 한다는
                        // 브리프 설계 노트를 그대로 따른다(두 생성 경로가 다른 기본값을 쓰면 안 된다).
                        onCreateEntityAt={async (name) => {
                          // 캔버스 경로도 같은 가드를 쓴다 — 제출 직전 카운터를 한 칸 올려 토큰으로
                          // 잡고, 응답 시점의 카운터와 비교해 맥락이 바뀌었으면 선택을 덮지 않는다(WD-1420)
                          const token = beginSubmit();
                          const result = await elementMutations.addEntityType({
                            type: name,
                            description: '',
                            naming: '',
                            resolution: 'embedding',
                          });
                          // 실패하면 그냥 끝 — 남는 상태가 없다. 토큰은 이 클로저에만 있고 전역 표식을
                          // 남기지 않으므로, 실패한 요청이 다음 맥락의 응답을 살려주지 않는다(리뷰 5).
                          if (result?.entityType.id == null) {
                            // 캔버스 타입 생성 실패 — 위와 같은 이유로 아웃라인 타입 폼을 닫는다
                            // (WD-1420 리뷰 후속 1).
                            closeStaleCreateForm('entity');
                            return false;
                          }
                          // 대기 중 요소 선택·온톨로지 변경·새 생성 제출로 카운터가 오르면 선택만
                          // 바꾸지 않는다 — 인라인 입력은 닫고(true) 기존 선택·초점을 그대로 둔다(WD-1420)
                          if (token !== creationEpochRef.current) return true;
                          selectModelElement({ kind: 'entity', id: result.entityType.id });
                          return true;
                        }}
                        // 캔버스 Delete 키 삭제(S3 Task 4) — 확인 여부가 다르고(타입=확인 필수,
                        // 관계=즉시) 그 확인 다이얼로그도 API 계층 안에 있어 SchemaGraph는 요청만
                        // 올려보낸다. 실제 처리는 위 requestDeleteEntity/requestDeleteRelation(이
                        // 함수 스코프)이 맡는다.
                        onRequestDeleteEntity={requestDeleteEntity}
                        onRequestDeleteRelation={requestDeleteRelation}
                        palette={typePalette}
                      />
                    )}
                  </div>
                </div>
              ))}
            </TabsContent>
            <TabsContent value="instance" className="m-0 h-full">
              {renderInstanceTab()}
            </TabsContent>
          </div>
          {/* 인스펙터는 인스턴스 탭에서만 도킹(스키마 탭은 노드 선택 개념 없음). */}
          {tab === 'instance' && (
            <NodeDetailDrawer
              id={nodeDetailPanelId}
              node={detailNode}
              edges={graph?.edges ?? []}
              nodesByKey={nodesByKey}
              onClose={closeNodeDetail}
              onNavigate={navigateTo}
              hiddenReason={hiddenReason}
              onShowInGraph={showInGraph}
              openSeq={openSeq}
              // 돌아갈 노드 항목이 없으면 지금 탭(「그래프 탐색」)으로 보낸다(WD-1745).
              fallbackFocusRef={instanceTabRef}
              schemaVersionByOntologyId={schemaVersionByOntologyId}
              palette={typePalette}
            />
          )}
          {/* 편집 모드 세 번째 pane — 타입/관계 인스펙터. 타입 선택은 Task 4의 EntityInspector, 관계
              선택·생성은 Task 5의 RelationInspector가 채운다.
              배치 기준은 창 폭이 아니라 본문 폭(@container/kg-body, WD-130)이다. 예전엔 창 폭 xl(1280px)
              미만에서 통째로 숨겨(#403 — 목록 w-64 + 편집 w-80이 캔버스를 짓누르던 것을 막으려고) 1024px
              창에서는 편집 수단이 아예 없었고, 넓은 창 + AI 챗 패널처럼 본문만 좁아진 경우는 막지 못했다.
              - 모든 폭: 선택이나 생성 폼이 있을 때만 붙고, ✕(편집 패널 닫기)로 닫는다(WD-1961 — 빈 패널이
                도식 폭을 줄이지 않게). 숨긴 동안에도 DOM 에는 남긴다(초점·지연 렌더 배선 유지).
              - 본문 < 856px(목록 256 + 캔버스 최소 280 + 편집 320): 목록을 펼친
                동안에는 숨는다(둘 다 붙이면 캔버스 280px이 안 남는다 — 선택하면 목록이 접히며 다시 붙는다).
              - 본문 < 640px(접기 막대 40 + 캔버스 280 + 편집 320): 캔버스 옆에 붙일 폭이 없어 캔버스 자리를
                대신 차지한다(겹치는 서랍이 아니라 같은 줄의 패널 — AI 챗과 나란히 보는 배치를 유지한다). */}
          {/* 읽기 전용 타입 상세 패널(WD-1680). 데스크톱은 캔버스 옆 w-80 칸, 캔버스 영역 폭 600px 미만은 캔버스 위에 겹치는
              아래 시트다(높이는 --kg-sheet-height, 전환 기준은 캔버스 영역 폭 600px 미만) — 시트 높이·테두리는 패널이 갖고, 여기서는 부모(relative) 기준 자리만 잡는다.
              빈 곳 클릭이 캔버스로 통하도록 래퍼는 pointer-events-none, 패널만 받는다. */}
          {readEntity && (
            <div
              className={cn(
                'flex shrink-0',
                '@max-[600px]/kg-canvas:pointer-events-none @max-[600px]/kg-canvas:absolute @max-[600px]/kg-canvas:inset-0 @max-[600px]/kg-canvas:z-10',
                '@max-[600px]/kg-canvas:flex-col @max-[600px]/kg-canvas:justify-end',
              )}
            >
              <TypeDetailPanel
                id={typeDetailPanelId}
                entity={readEntity}
                openSeq={readOpenSeq}
                relations={readRelations}
                onClose={closeReadPanel}
                onDrillDown={drillDown}
                // 돌아갈 타입 항목이 없으면 지금 탭으로 보낸다(WD-1743) — 칩·검색에 걸러져 항목이 사라졌거나 캔버스로 연 경우.
                fallbackFocusRef={schemaTabRef}
                // 저절로 닫힐 때 초점이 패널 안이었는지 받아 둔다(WD-1762).
                heldFocusRef={readPanelHeldFocusRef}
              />
            </div>
          )}
          {showEditor && (
            <div
              className={cn(
                'w-80 shrink-0 overflow-y-auto border-l p-4',
                inspectorHasContent ? 'block' : 'hidden',
                outlineExpanded && '@max-[856px]/kg-body:hidden',
                '@max-[640px]/kg-body:w-auto @max-[640px]/kg-body:flex-1 @max-[640px]/kg-body:border-l-0',
              )}
              data-testid="model-inspector"
            >
              {/* 머리줄(WD-130) — 어느 폭에서나 ✕ 로 패널을 닫는다(WD-1961). */}
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-medium uppercase text-muted-foreground">편집</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={closeInspector}
                  aria-label="편집 패널 닫기"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              {/* 대기 중(WD-1355) — 인스펙터가 아직 이전 선택(A)의 폼을 보이는 동안은 inert 로 막고 흐리게 한다.
                  막지 않으면 A 폼에 입력한 값이 A 에 저장되거나, 지연 렌더가 B 의 인스펙터(다른 key)로 갈아끼울 때
                  blur 저장 없이 사라진다. 아웃라인 항목 클릭은 mousedown 에서 이미 blur 가 일어나 A 의 편집이 저장된 뒤
                  선택이 바뀌므로 inert 가 그 저장을 막지 않는다. inert 로 빠진 초점은 따라잡은 뒤 새 인스펙터로 옮긴다(위 effect). */}
              <div
                data-testid="model-inspector-content"
                ref={inspectorContentRef}
                aria-busy={inspectorPending || inspectorRestoring || undefined}
                inert={inspectorPending}
                // 누르고 있는 Enter 의 반복은 막는다 — 폼을 연 Enter 가 방금 초점을 받은 칸으로 이어져 폼이 저절로 제출되거나
                // 「주어 타입」 목록이 열린다. Radix 가 먼저 처리하지 않게 capture 로 받고, 여러 줄 칸의 줄바꿈은 둔다(WD-2051).
                onKeyDownCapture={(e) => {
                  if (!(e.target instanceof HTMLTextAreaElement)) ignoreEnterRepeat(e);
                }}
                className="aria-busy:pointer-events-none aria-busy:opacity-60"
              >
                <InspectorPendingContext value={inspectorPending}>
                  <ModelInspectorContent
                    schema={selectedSchema}
                    view={deferredInspectorView}
                    hasContent={inspectorHasContent}
                    // elementMutations 를 그대로 넘긴다 — 제출 토큰은
                    // onSubmitStart/onEntityCreated·onRelationCreated 경로가 맡는다.
                    mutations={elementMutations}
                    graph={countGraph}
                    status={selectedOntology?.status}
                    restoreFocusRef={editorFocusRestoreRef}
                    onDeleted={clearModelSelection}
                    onRelationCreated={handleRelationCreated}
                    onEntityCreated={handleEntityCreated}
                    onRelationSubmitStart={beginRelationSubmit}
                    onEntitySubmitStart={beginEntitySubmit}
                    onCancelRelation={cancelCreatingRelation}
                    onCancelEntity={cancelCreatingEntity}
                    onCreateRequestStart={rememberInspectorFocus}
                    onCreateFailed={handleCreateFailed}
                    onEntityDirtyChange={makeModelDirtyReporter('entity')}
                    onRelationDirtyChange={makeModelDirtyReporter('relation')}
                  />
                </InspectorPendingContext>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* WD-1671: 같은 칸을 다른 세션이 먼저 저장했을 때(409 EDIT_CONFLICT) 뜨는 공용 충돌 창 — 한 번에 하나만 열린다.
          「계속 편집」은 창만 닫고 입력값을 남긴다(다음 저장 때 같은 충돌이 다시 난다). */}
      <EditConflictDialog
        open={elementMutations.editConflict != null}
        onOpenChange={(open) => {
          if (!open) elementMutations.dismissConflict();
        }}
        resourceLabel={conflictLabel}
        onReload={elementMutations.reloadConflict}
        onOverwrite={elementMutations.overwriteConflict}
        // 캔버스 이름 저장의 충돌이면 창이 뜰 때 입력이 잠겨 있어 돌아갈 초점이 없다 — 남아 있는 입력으로 옮긴다(WD-1734)
        onCloseAutoFocus={(e) => {
          if (!renameInputRef.current) return;
          e.preventDefault();
          renameInputRef.current.focus();
        }}
      />

      {/* 캔버스 Delete 키로 요청된 엔티티 타입 삭제 확인(S3 Task 4) — EntityInspector의 트리거 기반
          인스턴스와 별개인 controlled 인스턴스다(위 canvasDeleteEntity 주석 참고). trigger를 넘기지
          않으므로 AlertDialog가 open/onOpenChange로만 제어된다(DeleteTypeConfirm.tsx 참고) — Cancel/
          Esc/바깥 클릭도 Radix가 onOpenChange(false)로 알려주므로 여기서 상태만 비우면 된다. */}
      {canvasDeleteEntity && (
        <CanvasDeleteEntityDialog
          ontologyId={elementMutations.ontologyId}
          entityTypeId={canvasDeleteEntityId ?? undefined}
          entity={canvasDeleteEntity}
          loadedNodeCount={canvasDeleteEntityId == null ? null : countTypeNodes(graph, canvasDeleteEntityId)}
          affectedRelations={canvasDeleteAffectedRelations}
          onOpenChange={(o) => {
            if (!o) setCanvasDeleteEntityId(null);
          }}
          restoreFocusRef={editorFocusRestoreRef}
          onConfirm={() => {
            // entity.id가 아니라 canvasDeleteEntityId(상태로 들고 있던 number)를 쓴다 — EntityTypeDef.id는
            // 레거시 폴백(엔티티에 id가 없는 스키마)을 감안해 타입상 optional이지만, 이 다이얼로그는
            // requestDeleteEntity가 이미 id 있는 엔티티만 세운 상태라 실질적으로 항상 존재한다.
            const entityTypeId = canvasDeleteEntityId;
            if (entityTypeId == null) return;
            // in-flight 중복 방지(리뷰 I-2) — AlertDialogAction은 클릭 즉시 다이얼로그를 닫으므로
            // (canvasDeleteEntityId는 응답이 올 때까지 그대로 남지만) DELETE 응답을 기다리는 동안
            // requestDeleteEntity가 다시 불려도 다이얼로그를 또 열지 않는다(위 requestDeleteEntity의
            // 같은 키 검사). 여기서는 그 사이 이 onConfirm 자체가 다시 호출되는 경로(예: 같은
            // AlertDialogAction을 빠르게 두 번 클릭)까지 막는다.
            const key = `entity:${entityTypeId}`;
            if (deletingElementKeysRef.current.has(key)) return;
            deletingElementKeysRef.current.add(key);
            void elementMutations.deleteEntityType(entityTypeId).then((result) => {
              if (!result) return;
              setCanvasDeleteEntityId(null);
              // 선택 판정은 clearModelSelection 한 곳에서만 한다(WD-1376) — 여기선 클로저를 비교하지 않는다.
              // 삭제 결과의 deletedRelationIds 를 함께 넘겨, 기다리는 사이 지워진 관계를 골랐으면 그것도
              // 함께 푼다(WD-1376 리뷰 후속 ②).
              clearModelSelection('entity', entityTypeId, result.deletedRelationIds);
            }).finally(() => {
              deletingElementKeysRef.current.delete(key);
            });
          }}
        />
      )}

      {/* 캔버스/아웃라인 Delete 키로 요청된 관계 삭제 확인(#420) — RelationInspector의 트리거 기반
          인스턴스(#419)와 별개인 controlled 인스턴스다(위 canvasDeleteRelation 주석 참고). trigger를
          넘기지 않으므로 AlertDialog가 open/onOpenChange로만 제어된다 — Cancel/Esc/바깥 클릭도 Radix가
          onOpenChange(false)로 알려주므로 여기서 상태만 비우면 된다. */}
      {canvasDeleteRelation && (
        <CanvasDeleteRelationDialog
          ontologyId={elementMutations.ontologyId}
          relationId={canvasDeleteRelationId ?? undefined}
          loadedEdgeCount={selectedSchema ? countRelationEdges(countGraph, canvasDeleteRelation, selectedSchema.entities) : null}
          entityName="관계"
          itemName={`${canvasDeleteRelation.subject} → ${canvasDeleteRelation.relation} → ${canvasDeleteRelation.object}`}
          onOpenChange={(o) => {
            if (!o) setCanvasDeleteRelationId(null);
          }}
          restoreFocusRef={editorFocusRestoreRef}
          onConfirm={() => {
            const relationId = canvasDeleteRelationId;
            if (relationId == null) return;
            // in-flight 중복 방지(리뷰 I-2, canvasDeleteEntity의 onConfirm과 동일 패턴) —
            // AlertDialogAction은 클릭 즉시 다이얼로그를 닫으므로 DELETE 응답을 기다리는 동안 이
            // onConfirm이 다시 호출되는 경로까지 막는다.
            const key = `relation:${relationId}`;
            if (deletingElementKeysRef.current.has(key)) return;
            deletingElementKeysRef.current.add(key);
            void elementMutations.deleteRelation(relationId).then((result) => {
              if (!result) return;
              setCanvasDeleteRelationId(null);
              // 선택 판정은 clearModelSelection 한 곳에서만 한다(WD-1376) — 여기선 클로저를 비교하지 않는다.
              clearModelSelection('relation', relationId);
            }).finally(() => {
              deletingElementKeysRef.current.delete(key);
            });
          }}
        />
      )}

      {/* 생성 성공 시 새 온톨로지를 곧바로 선택 상태로 만든다 — 사용자가 다시 찾아 고르지 않아도 되게. */}
      <OntologyCreateDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(id) => setSelectedOntologyId(id)}
      />

      {/* 관리 다이얼로그 — 행 클릭 시 해당 온톨로지를 선택 상태로 만들고 닫는다. */}
      <OntologyManageDialog
        open={manageOpen}
        onOpenChange={setManageOpen}
        onSelect={(id) => setSelectedOntologyId(id)}
        restoreFocusRef={ontologySelectRef}
      />

      {/* (#484) 지식 모델 편집기 자동저장 이탈 가드 — 다이얼로그 자체는 useUnsavedChangesGuard가
          소유하며 여기서는 렌더 위치만 정한다. */}
      {unsavedChangesDialog}
    </Tabs>
  );
}
