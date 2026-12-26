import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { PendingButton } from '../../../components/PendingButton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../components/ui/alert-dialog';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import {
  bindingKey,
  mappingFreshness,
  mappingKey,
  useActivateMapping,
  useBinding,
  useMapping,
  useMappingInDoubt,
  useOntologyById,
  useOntologyList,
  useSaveMapping,
} from '../../../hooks/queries/useMapping';
import { offlineMessage, useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { useRemovedItemFocus } from '../../../hooks/useRemovedItemFocus';
import { extractApiError, handleApiError } from '../../../lib/api-error';
import type { DraftEntity, DraftRelation } from '../../../lib/mapping-spec';
import { countRelationsReferencing, entityLabel, nextDraftId, removeEntity, toSpec } from '../../../lib/mapping-spec';
import { cn } from '../../../lib/utils';
import type { EntityMappingFormData, RelationMappingFormData } from '../../../lib/validations/mapping';
import type { DatasetDetailResponse } from '../../../types/dataset';
import type { MappingResponse } from '../../../types/mapping';
import OntologyStatusBanner from '../../admin/components/OntologyStatusBanner';
import { EntityMappingDialog } from '../components/EntityMappingDialog';
import { EntityMappingTable } from '../components/EntityMappingTable';
import { OntologyBindingCard } from '../components/OntologyBindingCard';
import { OntologyChangeControl } from '../components/OntologyChangeControl';
import { RelationMappingDialog } from '../components/RelationMappingDialog';
import { RelationMappingTable } from '../components/RelationMappingTable';
import { useMappingDraft } from '../hooks/useMappingDraft';

interface DatasetMappingTabProps {
  dataset: DatasetDetailResponse;
  datasetId: number;
  /**
   * dirty 상태를 부모(DatasetDetailPage)에 보고한다.
   * 이 탭은 다른 탭으로 전환되면 완전히 unmount되므로, 로컬 dirty 상태만으로는
   * 탭 전환·라우트 이탈 가드가 불가능하다(#502) — 부모가 이 값을 받아 이탈을 가로챈다.
   */
  onDirtyChange?: (dirty: boolean) => void;
}

/** 매핑에서 버전(updatedAt)을 뺀 내용 — 강등 확인 창이 물은 것이 아직 맞는지 견준다(WD-1887). */
const contentKey = (mapping: MappingResponse | null | undefined) =>
  JSON.stringify(mapping && { ...mapping, updatedAt: undefined });

/** 탭 바깥 상자 — 코드가 포커스를 옮겨 온 때(키보드) 자리가 보이게 링을 그린다 */
const TAB_ROOT_CLASS = 'rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring';

/**
 * 표 데이터셋의 컬럼 → 온톨로지 매핑 편집 탭.
 * 상태는 (불러옴 여부 × 바인딩 여부 × 매핑 존재 여부)로 갈린다:
 *  0) 불러오지 못함 → 까닭과 「다시 시도」만 — 모르는 연결·매핑을 「없음」으로 보이거나 저장하지 않는다(WD-1845)
 *  1) 미바인딩 → 온톨로지 연결 카드만
 *  2) 바인딩 + 매핑 없음(404) → 빈 편집 상태 (에러 아님)
 *  3) 바인딩 + 매핑 있음 → draft/active 배지와 함께 편집
 * 편집은 전부 로컬 draft(안정 ID 모델)에서 하고, 저장 시에만 인덱스 기반 spec으로 직렬화한다.
 */
export function DatasetMappingTab({ dataset, datasetId, onDirtyChange }: DatasetMappingTabProps) {
  const {
    data: binding,
    isError: bindingFailed,
    fetchStatus: bindingFetchStatus,
    error: bindingError,
    errorUpdateCount: bindingErrorCount,
    refetch: refetchBinding,
  } = useBinding(datasetId);
  const ontologyId = binding?.ontologyId ?? null;
  const { data: ontology } = useOntologyById(ontologyId);
  // status는 useOntologyById(스키마)에는 없고 목록 요약(OntologySummary)에만 있다 — 이 온톨로지가
  // 은퇴(archived)됐다는 걸 이 탭에서 알려주려면 'all' 목록에서 찾아야 한다(#399).
  // 마운트(탭 진입)마다 다시 받는다 — 다른 탭·다른 사용자가 초안에 타입을 만든 뒤에도 5분 캐시의 entityCount 0 이 남아
  // 상태 배너가 「활성화」를 막지 않게(WD-1710 리뷰 후속)
  const { data: ontologiesAll } = useOntologyList('all', { refetchOnMount: 'always' });
  const ontologySummary = ontologiesAll?.find((o) => o.id === ontologyId);
  // 배너의 활성화 판정(entityCount)은 목록 요약과 스키마 중 더 새 것(schemaVersion 이 큰 쪽)의 타입 수로 한다 — 둘은 서버의 같은
  // schema_version 을 쓰고, 어느 쪽이 먼저 새로 받아졌는지는 화면 흐름마다 다르다(WD-1710 리뷰 후속)
  const bannerOntology =
    ontologySummary && ontology && ontology.schemaVersion > ontologySummary.schemaVersion
      ? { ...ontologySummary, entityCount: ontology.entities.length }
      : ontologySummary;
  const {
    data: mapping,
    isError: mappingFailed,
    fetchStatus: mappingFetchStatus,
    error: mappingError,
    errorUpdateCount: mappingErrorCount,
    refetch: refetchMapping,
  } = useMapping(datasetId);
  // 저장·활성화가 밖의 변경과 겹쳐 화면의 매핑이 최신인지 모르는 상태(WD-1845 리뷰 후속)
  const mappingInDoubt = useMappingInDoubt(datasetId);
  // 화면의 매핑이 확인된 최신인가 — 아니면 「활성화」를 막는다(WD-1899)
  const freshness = mappingFreshness({ data: mapping, isError: mappingFailed, fetchStatus: mappingFetchStatus }, mappingInDoubt);
  // 값이 없으면(불러오는 중·실패·오프라인) 연결·매핑을 모르는 것이다 — 「없음」(매핑 null)과 가른다(WD-1845).
  const bindingUnknown = binding === undefined;
  const mappingUnknown = mapping === undefined;
  const loadUnknown = bindingUnknown || mappingUnknown;
  // 값 없이 실패한 적이 있는지. 다시 읽는 동안 쿼리는 pending 으로 돌아가므로 실패 횟수로 안내를 남긴다(WD-1845).
  const bindingLoadFailed = bindingUnknown && bindingErrorCount > 0;
  const mappingLoadFailed = mappingUnknown && mappingErrorCount > 0;
  const loadFailed = bindingLoadFailed || mappingLoadFailed;
  const failedTarget = !bindingLoadFailed ? '매핑을' : mappingLoadFailed ? '지식 모델 연결과 매핑을' : '지식 모델 연결을';
  const retryingLoad =
    (bindingUnknown && bindingFetchStatus !== 'idle') || (mappingUnknown && mappingFetchStatus !== 'idle');
  // 다시 읽는 동안에는 쿼리의 오류도 비므로, 안내의 까닭이 바뀌지 않게 마지막 오류를 들고 있는다(WD-1845).
  const loadError = (bindingUnknown ? bindingError : null) ?? (mappingUnknown ? mappingError : null);
  const [lastLoadError, setLastLoadError] = useState<unknown>(null);
  if (loadError && loadError !== lastLoadError) setLastLoadError(loadError);
  // 값이 있는 쪽은 두고 모르는 쪽만 다시 읽는다.
  const retryLoad = () => {
    if (bindingUnknown) void refetchBinding();
    if (mappingUnknown) void refetchMapping();
  };
  // 매핑 응답의 온톨로지가 지금 연결과 다르면 없는 것으로 본다 — 옛 연결의 매핑이 새 온톨로지 아래 보이지 않게(WD-1792)
  const currentMapping = mapping && mapping.ontologyId === ontologyId ? mapping : null;
  // 매핑의 온톨로지가 불러온 연결과 다르면 둘 중 하나가 낡은 것인데(다른 사용자가 변경) 어느 쪽인지 알 수 없어 둘 다 다시 읽는다.
  // 매핑이 낡은 채면 빈 화면에서 저장해 남의 매핑을 모르고 덮어쓴다.
  // 불일치 값이 바뀔 때만 돌아, 다시 읽어도 그대로면 되풀이하지 않는다(WD-1792).
  const mismatchedOntologyId = binding && mapping && mapping.ontologyId !== ontologyId ? mapping.ontologyId : null;
  const queryClient = useQueryClient();
  const rereadBoth = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: bindingKey(datasetId) });
    void queryClient.invalidateQueries({ queryKey: mappingKey(datasetId) });
  }, [queryClient, datasetId]);
  useEffect(() => {
    if (mismatchedOntologyId !== null) rereadBoth();
    // 매핑 쪽이 그대로여도 연결이 또 바뀌었으면 다시 읽는다 — 읽지 않으면 아래 saveBlocked 가 낡은 매핑을 새로 읽은 것으로 본다
  }, [rereadBoth, mismatchedOntologyId, ontologyId]);
  // 다시 읽는 중이거나(오프라인으로 멈춘 것 포함) 실패했으면 어느 쪽이 낡았는지 몰라 저장을 막는다. 둘 다 새로 읽었는데도 다르면
  // WD-184 전의 재연결이 남긴 옛 매핑 행이다 — 저장하면 서버가 그 행을 지금 온톨로지로 바꾸므로 막지 않는다(WD-1792 리뷰 후속).
  const rereadFailed = bindingFailed || mappingFailed;
  const rereading = bindingFetchStatus !== 'idle' || mappingFetchStatus !== 'idle';
  // 「없음」을 다시 확인하는 중이거나 확인에 실패했으면 그사이 생긴 매핑이 있을 수 있어 「없음」으로 보이지도 저장하지도 않는다(WD-1845).
  const absenceUnverified = mapping === null && (mappingFetchStatus !== 'idle' || mappingFailed);
  const saveBlocked = (mismatchedOntologyId !== null && (rereading || rereadFailed)) || absenceUnverified || mappingInDoubt;
  // 저장·활성화·연결은 서버가 dataset:write 로 막는다 — 권한이 없으면 편집 진입점을 모두 숨기고 조회 전용으로 보인다
  // (WD-131). 최종 판정은 서버이고 여기는 노출 결정용이다.
  const { canWriteDataset: canEdit, isLoading: isPermissionsLoading } = useDatasetPermissions();
  const saveMapping = useSaveMapping(datasetId);
  const activateMapping = useActivateMapping(datasetId);

  // 엔티티 다이얼로그 상태. editingEntity가 null이면 "추가", 값이 있으면 "수정".
  const [entityDialogOpen, setEntityDialogOpen] = useState(false);
  const [editingEntity, setEditingEntity] = useState<DraftEntity | null>(null);
  // 삭제 확인 대상. 참조 관계 수를 고지해야 하므로 별도 상태로 들고 있는다.
  const [deletingEntity, setDeletingEntity] = useState<DraftEntity | null>(null);
  // 활성 매핑을 초안으로 되돌리는 저장 확인 대기 — 물을 때 본 저장 매핑과 연결을 들고 있는다. null 이면 묻고 있지 않다.
  const [demoteTarget, setDemoteTarget] = useState<{ mapping: MappingResponse; ontologyId: number | null } | null>(null);
  // 삭제 확인 다이얼로그의 트리거(행의 '삭제' 버튼)는 확인과 동시에 행째로 사라진다.
  // 그때 복귀할 대체 포커스 지점으로 각 표의 '추가' 버튼을 넘긴다(#328).
  const entityAddRef = useRef<HTMLButtonElement | null>(null);
  const relationAddRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // 탭의 바깥 상자. 불러오는 중·연결 카드·편집 화면이 모두 같은 자리의 div 라, 상태가 바뀌어도 같은 요소로 남아 포커스를 지킨다.
  const rootRef = useRef<HTMLDivElement | null>(null);

  // 다시 읽기 실패 배너. 「다시 시도」로 풀리면 버튼이 사라지며 포커스를 잃으므로 옮긴다. 또 실패하면 다시 누를 수 있게
  // 누를 때가 아니라 배너가 사라질 때 옮긴다(WD-1792 리뷰 후속).
  // 포커스 옮기기는 불러오지 못함 안내와 함께 쓴다 — 둘은 동시에 보이지 않는다(WD-1845).
  // 매핑 다시 읽기가 실패하거나 오프라인 등으로 멈춰 저절로 풀리지 않는 상태. 실패 뒤 다시 시도하는 동안에는 오류가 남아 참으로 남는다.
  const rereadStuck = mappingFailed || freshness === 'paused' || freshness === 'failed';
  // 「없음」 재확인이 실패하거나 오프라인으로 멈추면(WD-1899 리뷰 후속) 조회 전용 사용자도 배지가 '확인 중' 에 머무므로
  // 권한과 무관하게 까닭과 다시 읽을 길을 준다(WD-1845).
  const absenceRereadStuck = mapping === null && rereadStuck;
  const mismatchRereadFailed = canEdit && mismatchedOntologyId !== null && rereadFailed;
  // 보이는 매핑(또는 저장과 겹쳤거나 저장·활성화를 거절시킨(WD-1887) 밖의 변경)을 다시 읽지 못함(실패·오프라인으로 멈춤). 옛 매핑이 보일 수 있어
  // 풀릴 때까지 알린다(WD-1845 리뷰 후속·WD-1899). 잠깐인 다시 읽는 중에는 띄우지 않는다.
  const staleRereadStuck = (currentMapping !== null || mappingInDoubt) && rereadStuck;
  const showRereadBanner = absenceRereadStuck || mismatchRereadFailed || staleRereadStuck;
  const isOnline = useOnlineStatus();
  const rereadReason =
    mappingFetchStatus === 'paused' && !isOnline
      ? offlineMessage('매핑을')
      : extractApiError(mappingError, '잠시 후 다시 시도해 주세요.');
  const retryBannerFocus = useRemovedItemFocus({
    selector: 'button',
    // 옮기는 순간 화면에 있는 것 중 '추가' 버튼, 제목(조회 전용), 바깥 상자(연결 카드·불러오는 중) 순(WD-1845)
    fallbackFocusRef: () => entityAddRef.current ?? headingRef.current ?? rootRef.current,
  });

  const [relationDialogOpen, setRelationDialogOpen] = useState(false);
  const [editingRelation, setEditingRelation] = useState<DraftRelation | null>(null);
  /**
   * 관계 삭제 확인 대상. 엔티티 삭제와 같은 패널·같은 `삭제` 라벨인데 한쪽만 즉시 실행되면
   * 사용자가 엔티티 쪽에서 형성한 "삭제는 확인이 뜬다"는 기대가 깨진다 — 관계도 확인을 거친다. (#299)
   */
  const [deletingRelation, setDeletingRelation] = useState<DraftRelation | null>(null);

  // 편집 초안과 서버 동기화 — 미저장 편집은 밖에서 온 변경에도 지킨다(WD-1792)
  const { draft, dirty, updateDraft, beginSave, clear, reload, conflict, discarded, dismissDiscarded } = useMappingDraft({
    ontologyId,
    serverSpec: currentMapping?.spec ?? null,
    mismatched: mismatchedOntologyId !== null,
    loading: loadUnknown,
    dialogOpen: entityDialogOpen || relationDialogOpen || deletingEntity !== null || deletingRelation !== null,
    // 편집 창은 온톨로지 내용이 있어야 뜬다 — 삭제 확인 창은 없어도 뜬다
    dialogBlocked: !ontology && deletingEntity === null && deletingRelation === null,
    // 초안을 갈면 옛 초안 기준으로 열어 둔 대화상자는 모두 닫는다
    onReset: () => {
      setEntityDialogOpen(false);
      setRelationDialogOpen(false);
      setDeletingEntity(null);
      setDeletingRelation(null);
    },
  });

  // 묻는 동안 밖에서 매핑·연결이 바뀌면 물은 내용이 낡았다 — 창을 닫아 가려진 충돌 배너를 먼저 보게 한다(WD-1792 리뷰 후속).
  // 충돌 여부가 아니라 물을 때의 매핑과 견준다 — 배너를 보고도 저장하겠다고 다시 누르면 창이 떠야 한다.
  // 버전(updatedAt)만 다른 것은 내용이 바뀐 것이 아니라 창을 닫지 않는다(WD-1887) — 저장은 그때의 새 버전을 기준으로 나간다.
  if (demoteTarget && (contentKey(demoteTarget.mapping) !== contentKey(mapping) || demoteTarget.ontologyId !== ontologyId))
    setDemoteTarget(null);

  const handleEntityAdd = () => {
    setEditingEntity(null);
    setEntityDialogOpen(true);
  };

  const handleEntityEdit = (entity: DraftEntity) => {
    setEditingEntity(entity);
    setEntityDialogOpen(true);
  };

  const handleEntitySubmit = (data: EntityMappingFormData) => {
    updateDraft((prev) =>
      editingEntity
        ? { ...prev, entities: prev.entities.map((e) => (e.id === editingEntity.id ? { ...e, ...data } : e)) }
        : { ...prev, entities: [...prev.entities, { id: nextDraftId('e'), ...data }] },
    );
  };

  // 삭제 확인 문구에 쓸 참조 관계 수. 조건 판단과 표시에 같은 값을 쓰므로 한 번만 계산한다.
  const deletingRelationCount = deletingEntity ? countRelationsReferencing(draft, deletingEntity.id) : 0;

  // 엔티티를 지우면 이를 참조하는 관계도 함께 사라진다 — 확인 다이얼로그에서 미리 고지한다.
  const handleEntityDeleteConfirm = () => {
    if (!deletingEntity) return;
    updateDraft((prev) => removeEntity(prev, deletingEntity.id));
    setDeletingEntity(null);
  };

  // dirty 변화를 부모로 실시간 보고한다 — 부모는 이 값으로 탭 전환·라우트 이탈을 가로챈다(#502).
  useEffect(() => {
    onDirtyChange?.(dirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onDirtyChange는 부모의 setState라 항상 안정적 참조
  }, [dirty]);

  // unmount 시(다른 탭으로 전환 등)에도 false로 정리해 부모 쪽 가드가 남지 않게 한다.
  useEffect(() => {
    return () => onDirtyChange?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 최초 마운트 시점의 onDirtyChange로 충분(부모 setState는 안정적)
  }, []);

  const handleRelationAdd = () => {
    setEditingRelation(null);
    setRelationDialogOpen(true);
  };

  const handleRelationEdit = (relation: DraftRelation) => {
    setEditingRelation(relation);
    setRelationDialogOpen(true);
  };

  const handleRelationSubmit = (data: RelationMappingFormData) => {
    updateDraft((prev) =>
      editingRelation
        ? { ...prev, relations: prev.relations.map((r) => (r.id === editingRelation.id ? { ...r, ...data } : r)) }
        : { ...prev, relations: [...prev.relations, { id: nextDraftId('r'), ...data }] },
    );
  };

  // 확인 문구에 쓸 끝점 라벨. 엔티티가 이미 지워졌으면 표와 같은 폴백 표기를 쓴다.
  const endpointLabel = (entityId: string) => {
    const entity = draft.entities.find((e) => e.id === entityId);
    return entity ? entityLabel(entity) : '(삭제됨)';
  };

  const handleRelationDeleteConfirm = () => {
    if (!deletingRelation) return;
    updateDraft((prev) => ({ ...prev, relations: prev.relations.filter((r) => r.id !== deletingRelation.id) }));
    setDeletingRelation(null);
  };

  /**
   * 활성화. 서버는 **저장된** spec만 활성화하므로, 미저장 변경이 있으면 화면과 실제 활성 내용이
   * 어긋난다 — 먼저 저장하도록 막는다.
   */
  const handleActivate = async () => {
    // 활성화할 매핑이 없으면 버튼이 잠겨 있다 — 타입을 좁히는 확인이다.
    if (!currentMapping) return;
    if (dirty) {
      toast.error('저장되지 않은 변경이 있습니다. 먼저 저장하세요.');
      return;
    }
    try {
      // 화면이 보고 있던 매핑을 기준으로 보낸다 — 그사이 바뀌었으면 409 로 거절되고 다시 읽은 매핑이 보인다(WD-1887).
      await activateMapping.mutateAsync(currentMapping);
      toast.success('매핑을 활성화했습니다.');
    } catch (error) {
      handleApiError(error, '매핑 활성화에 실패했습니다.');
    }
  };

  const persistDraft = async () => {
    try {
      // 보낸 초안을 붙잡아 둔다 — 응답을 기다리는 동안 한 편집은 미저장으로 남아야 한다(WD-1792)
      const { sentDraft, markSaved } = beginSave();
      // 화면이 보고 있던 매핑을 기준으로 보낸다(WD-1887). mapping 이 undefined 인 화면에는 저장 버튼이 없다.
      const saved = await saveMapping.mutateAsync({ spec: toSpec(sentDraft), base: mapping ?? null });
      markSaved(saved.spec);
      toast.success('매핑을 초안으로 저장했습니다.');
    } catch (error) {
      // 컨포먼스 위반(400)·편집 충돌(409, WD-1887)은 백엔드가 한국어로 정확한 사유를 준다 — 그대로 노출한다.
      handleApiError(error, '매핑 저장에 실패했습니다.');
    }
  };

  /**
   * 저장은 항상 status를 draft로 되돌리므로, 활성 매핑을 저장하면 그래프 투영이 조용히 멈춘다.
   * 활성 상태에서만 확인 절차를 끼워 넣는다 — 초안 상태 저장은 부작용이 없어 즉시 진행한다.
   */
  const handleSave = async () => {
    // currentMapping 이 아니라 저장본을 본다 — 옛 온톨로지의 활성 매핑 행도 실제로 투영되고 있어, 덮어쓰면 똑같이 멈춘다(WD-1792 리뷰 후속).
    if (mapping?.status === 'active') {
      setDemoteTarget({ mapping, ontologyId });
      return;
    }
    await persistDraft();
  };

  const handleDemoteConfirm = async () => {
    setDemoteTarget(null);
    await persistDraft();
  };

  const rootProps = { ref: rootRef, tabIndex: -1 };

  // 불러오지 못함 안내. OntologyChangeControl 처럼 매핑·연결을 구독하는 것은 여기에 두지 않는다 — 값 없는 쿼리는 새 구독이
  // 마운트될 때마다 다시 읽어, 「불러오는 중」과 번갈아 뜨며 요청이 끝없이 나간다(WD-1845).
  if (loadFailed) {
    return (
      <InlineBanner
        variant="warning"
        icon={<AlertTriangle />}
        title={`${failedTarget} 불러오지 못했습니다`}
        data-testid="mapping-load-error"
        {...retryBannerFocus}
        actions={
          <PendingButton variant="outline" size="sm" pending={retryingLoad} onClick={retryLoad}>
            {retryingLoad ? '다시 시도 중…' : '다시 시도'}
          </PendingButton>
        }
      >
        <p>{extractApiError(lastLoadError, '잠시 후 다시 시도해 주세요.')}</p>
        {canEdit && <p>불러올 때까지 저장할 수 없습니다.</p>}
      </InlineBanner>
    );
  }

  // 오프라인으로 멈춘 것처럼 실패 없이 값만 없는 때도 여기다 — 「없음」으로 떨어지지 않게(WD-1845).
  if (loadUnknown) {
    return (
      <div {...rootProps} className={cn(TAB_ROOT_CLASS, 'text-sm text-muted-foreground')}>
        불러오는 중...
      </div>
    );
  }

  // 상태 1 — 미바인딩.
  if (ontologyId == null) {
    return (
      <div {...rootProps} className={TAB_ROOT_CLASS}>
        <OntologyBindingCard datasetId={datasetId} />
      </div>
    );
  }

  return (
    <div {...rootProps} className={cn(TAB_ROOT_CLASS, 'space-y-4')} data-testid="mapping-tab">
      {/*
        좁은 폭(모바일)에서 제목+설명과 배지/버튼 그룹이 한 줄을 두고 공간을 다투면
        설명 span이 단어 중간에서 강제 줄바꿈되는 문제가 있었다(#506).
        flex-col로 세로 배치하고 sm 이상에서만 가로 배치로 전환한다.
      */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 ref={headingRef} tabIndex={-1} className="text-xl leading-7 font-semibold outline-none">
          지식그래프 매핑{' '}
          {/* WD-1760: CSS 간격만으로는 낭독기가 두 말을 붙여 읽으므로 위에 실제 공백 글자를 둔다. 한 줄일 때는 그 폭만큼 여백을 줄인다(sm:ml-1). */}
          {/* break-keep으로 한국어 단어 단위 줄바꿈을 유지해 단어 중간 절단을 방지한다. */}
          <span className="ml-2 block text-sm font-normal break-keep text-muted-foreground sm:ml-1 sm:inline">
            지식 모델: {ontology?.domain ?? `#${ontologyId}`}
            {/*
              WD-1694: 연결된 온톨로지를 다른 활성 온톨로지로 바꾼다. 사용자가 경고를 보고 직접 바꾼 것이므로
              로컬 초안을 바로 비워 비움 안내(WD-1792)가 뜨지 않게 한다.
            */}
            <OntologyChangeControl
              datasetId={datasetId}
              ontologyId={ontologyId}
              ontologyDomain={ontology?.domain ?? `#${ontologyId}`}
              dirty={dirty}
              onChanged={clear}
            />{' '}
            · 테이블: {dataset.tableName}
          </span>
        </h2>
        <div className="flex items-center gap-2">
          <Badge variant={currentMapping?.status === 'active' ? 'default' : 'outline'} data-testid="mapping-status">
            {currentMapping
              ? currentMapping.status === 'active'
                ? '활성'
                : '초안'
              : absenceUnverified
                ? '확인 중'
                : '없음'}
          </Badge>
          {dirty && (
            <span className="text-sm text-warning" data-testid="mapping-dirty">
              저장되지 않은 변경
            </span>
          )}
          {canEdit && (
          <>
          <Button
            onClick={handleSave}
            // 미변경 상태의 재저장은 status를 draft로 되돌리는 부작용만 남기므로 막는다.
            // 연결과 매핑의 온톨로지가 어긋나 다시 읽는 동안은 저장 매핑의 상태도 충돌도 알 수 없어 막는다(WD-1792 리뷰 후속).
            // 활성화 요청 중에도 막는다 — 활성화가 버전을 올리므로 그 전 버전으로 보낸 저장이 「다른 곳에서 변경」으로 거절된다(WD-1887 리뷰 후속).
            disabled={!dirty || saveMapping.isPending || activateMapping.isPending || saveBlocked}
            data-testid="mapping-save-button"
          >
            {saveMapping.isPending ? '저장 중...' : '초안 저장'}
          </Button>
          <Button
            variant="outline"
            onClick={handleActivate}
            // 저장된 매핑이 없거나 이미 활성 상태면 활성화할 대상 자체가 없다(#400).
            // 편집해 dirty가 되면 초안 저장을 거쳐야 하므로, active 상태에서는 재클릭이 항상 무의미하다.
            // 서버는 화면이 아니라 저장본을 활성화하므로, 화면의 매핑이 최신인지 모르면 보지 못한 매핑이 투영되지 않게 막는다(WD-1845 리뷰 후속).
            disabled={
              !currentMapping || currentMapping.status === 'active' || activateMapping.isPending || freshness !== 'verified'
            }
            data-testid="mapping-activate-button"
          >
            {activateMapping.isPending ? '활성화 중...' : '활성화'}
          </Button>
          </>
          )}
        </div>
      </div>

      {/*
        데이터셋 소유자는 자기 매핑이 의존하는 온톨로지가 은퇴됐다는 사실을 이 화면 밖에서는 알 방법이
        없다(관리 다이얼로그는 ADMIN 전용) — draft/archived 모두 동일한 배너 컴포넌트가 안내한다(#399).
        active면 배너 자체가 null을 반환하므로 평소엔 아무것도 렌더링되지 않는다.
      */}
      {bannerOntology && <OntologyStatusBanner ontology={bannerOntology} />}

      {/* WD-1792: 저장 요청 중에는 내 저장이 만든 변화이므로 충돌로 알리지 않는다. 버튼을 누르면 배너가 사라지므로 포커스를 옮긴다. */}
      {/* 최신인지 모르는 매핑으로는 덮어쓰기·다시 불러오기를 권하지 않는다 — 아래 다시 읽기 배너만 보인다(WD-1845 리뷰 후속). */}
      {conflict && !saveMapping.isPending && !mappingInDoubt && (
        <InlineBanner
          variant="warning"
          icon={<AlertTriangle />}
          title="다른 곳에서 매핑이 변경되었습니다"
          data-testid="mapping-conflict-banner"
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                reload();
                entityAddRef.current?.focus();
              }}
            >
              다시 불러오기
            </Button>
          }
        >
          편집 중인 내용은 그대로 두었습니다. 저장하면 다른 곳에서 변경한 매핑을 덮어씁니다. 다시 불러오면 편집 중인 내용은
          사라집니다.
        </InlineBanner>
      )}
      {/* 다시 읽을 때까지 저장을 막으므로, 다시 읽기가 실패해 저절로 풀리지 않을 때는 까닭과 다시 읽을 길을 준다(WD-1792 리뷰 후속). */}
      {showRereadBanner && (
        <InlineBanner
          variant="warning"
          icon={<AlertTriangle />}
          title={
            mismatchRereadFailed && !absenceRereadStuck
              ? '바뀐 지식 모델 연결을 다시 불러오지 못했습니다'
              : '매핑을 다시 불러오지 못했습니다'
          }
          data-testid="mapping-mismatch-banner"
          {...retryBannerFocus}
          actions={
            <Button variant="outline" size="sm" onClick={rereadBoth}>
              다시 시도
            </Button>
          }
        >
          {(absenceRereadStuck || staleRereadStuck) && <p>{rereadReason}</p>}
          {staleRereadStuck && <p>그사이 다른 곳에서 매핑이 바뀌었을 수 있어, 화면의 매핑이 최신이 아닐 수 있습니다.</p>}
          {/* 최신인지 모름(mappingInDoubt)은 저장도 막지만, 다시 읽기만 실패한 것은 활성화만 막는다 — 활성 매핑은 막을 것이 없다(WD-1899). */}
          {canEdit &&
            (!staleRereadStuck ? (
              <p>연결과 매핑을 모두 불러올 때까지 저장할 수 없습니다.</p>
            ) : mappingInDoubt ? (
              <p>매핑을 다시 불러올 때까지 저장하거나 활성화할 수 없습니다.</p>
            ) : (
              currentMapping?.status === 'draft' && <p>매핑을 다시 불러올 때까지 활성화할 수 없습니다.</p>
            ))}
        </InlineBanner>
      )}
      {discarded && (
        <InlineBanner
          variant="warning"
          icon={<AlertTriangle />}
          title="지식 모델이 변경되어 저장하지 않은 편집을 비웠습니다"
          data-testid="mapping-discarded-banner"
          actions={
            <Button
              variant="outline"
              size="sm"
              aria-label="편집 비움 안내 닫기"
              onClick={() => {
                dismissDiscarded();
                entityAddRef.current?.focus();
              }}
            >
              닫기
            </Button>
          }
        >
          이전 지식 모델 기준 편집은 새 지식 모델에 저장할 수 없습니다. 지금 연결된 지식 모델에 맞춰 다시 매핑해 주세요.
        </InlineBanner>
      )}

      {/* 조회만 가능한 사용자에게 편집 버튼이 없는 이유를 알린다 — 권한을 불러오는 중에는 깜빡이지 않게 숨긴다. */}
      {!isPermissionsLoading && !canEdit && (
        <p className="text-sm text-muted-foreground" data-testid="mapping-readonly-notice">
          매핑을 편집하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.
        </p>
      )}

      <p className="text-sm text-muted-foreground" data-testid="mapping-summary">
        엔티티 {draft.entities.length}개 · 관계 {draft.relations.length}개
      </p>

      {/*
        빈 상태는 서버 저장본(mapping) 유무가 아니라 화면에 실제로 보이는 로컬 draft를 기준으로 판정한다.
        서버 저장 전에 추가한 매핑도 요약·표에는 이미 반영되므로, mapping 기준으로 두면
        "엔티티 1개"와 "아직 매핑이 없습니다"가 동시에 보인다. 저장 여부는 상태 배지가 따로 전달한다. (#298)
      */}
      {!absenceUnverified && draft.entities.length === 0 && draft.relations.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="mapping-empty">
          {canEdit
            ? '아직 매핑이 없습니다. 엔티티 매핑을 추가해 직접 만들거나, AI 채팅으로 자동 추론을 요청할 수 있습니다.'
            : '아직 매핑이 없습니다.'}
        </p>
      )}

      <EntityMappingTable
        entities={draft.entities}
        onAdd={canEdit ? handleEntityAdd : undefined}
        onEdit={canEdit ? handleEntityEdit : undefined}
        onDelete={canEdit ? setDeletingEntity : undefined}
        addButtonRef={entityAddRef}
      />

      {ontology && (
        <EntityMappingDialog
          open={entityDialogOpen}
          onOpenChange={setEntityDialogOpen}
          ontology={ontology}
          columns={dataset.columns}
          initial={editingEntity}
          // 자기 자신(수정 대상)은 제외 — 아니면 수정 다이얼로그를 열자마자 자기 타입이 목록에서 사라진다.
          usedEntityTypes={draft.entities
            .filter((e) => e.id !== editingEntity?.id)
            .map((e) => e.entityType)}
          onSubmit={handleEntitySubmit}
        />
      )}

      <RelationMappingTable
        relations={draft.relations}
        entities={draft.entities}
        onAdd={canEdit ? handleRelationAdd : undefined}
        onEdit={canEdit ? handleRelationEdit : undefined}
        onDelete={canEdit ? setDeletingRelation : undefined}
        addButtonRef={relationAddRef}
      />

      {ontology && (
        <RelationMappingDialog
          open={relationDialogOpen}
          onOpenChange={setRelationDialogOpen}
          ontology={ontology}
          entities={draft.entities}
          initial={editingRelation}
          relations={draft.relations}
          onSubmit={handleRelationSubmit}
        />
      )}

      <AlertDialog open={deletingEntity !== null} onOpenChange={(open) => !open && setDeletingEntity(null)}>
        <AlertDialogContent data-testid="entity-delete-confirm" restoreFocusRef={entityAddRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>엔티티 매핑 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingEntity?.entityType} 매핑을 삭제합니다.
              {deletingRelationCount > 0 && (
                <> 이 엔티티를 참조하는 관계 {deletingRelationCount}건도 함께 삭제됩니다.</>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleEntityDeleteConfirm}>삭제</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deletingRelation !== null} onOpenChange={(open) => !open && setDeletingRelation(null)}>
        <AlertDialogContent data-testid="relation-delete-confirm" restoreFocusRef={relationAddRef}>
          <AlertDialogHeader>
            <AlertDialogTitle>관계 매핑 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {deletingRelation && (
                <>
                  {endpointLabel(deletingRelation.subjectId)} → {deletingRelation.relation} →{' '}
                  {endpointLabel(deletingRelation.objectId)} 관계 매핑을 삭제합니다.
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={handleRelationDeleteConfirm}>삭제</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={demoteTarget !== null} onOpenChange={(open) => !open && setDemoteTarget(null)}>
        <AlertDialogContent data-testid="mapping-demote-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>활성 매핑을 초안으로 되돌립니다</AlertDialogTitle>
            <AlertDialogDescription>
              저장하면 매핑 상태가 활성에서 초안으로 바뀌고, 이 데이터셋의 지식그래프 투영이 중단됩니다. 편집을 반영한
              뒤 다시 활성화해야 투영이 재개됩니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={handleDemoteConfirm}>초안으로 저장</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
