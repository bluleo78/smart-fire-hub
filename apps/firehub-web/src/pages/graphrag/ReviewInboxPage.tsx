import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { FilterX } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { PageHeading } from '@/components/PageHeading';
import { PendingButton } from '@/components/PendingButton';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LoadMoreFailure, LoadMoreOfflineNotice } from '@/components/ui/load-more-failure';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { ResetButton, TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { Tabs, TabsControlsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LIST_SYNC_INTERVAL_MS } from '@/hooks/queries/listSync';
import { useMyPermissions } from '@/hooks/queries/useMyPermissions';
import {
  flattenUniquePending, REVIEW_ITEMS_QUERY_KEY, reviewItemsPendingKey, splitMissingPendingIds,
  useApproveReviewItem, useRejectReviewItem, useReviewItemEvidence, useReviewItemsPending,
} from '@/hooks/queries/useReviewItems';
import { TABLE_FOCUS_RETURN_CLASS, useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useNextPageFailure } from '@/hooks/useNextPageFailure';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { useTabReselect } from '@/hooks/useTabReselect';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { useWindowedRows } from '@/hooks/useWindowedRows';
import { handleApiError, isForbiddenError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { isFocusLost, LOAD_FAILURE_FOCUS_SELECTOR } from '@/lib/focus-lost';
import { validatePropertyCorrection } from '@/lib/property-correction';
import { hasVisibleText, stripEdgeSpace } from '@/lib/text-rules';
import { eulReul, euroRo, waGwa } from '@/lib/utils';
import type {
  EntityPayload, PropertyDefinition, PropertyPayload, RelationPayload, ReviewItemResponse, ReviewItemType, SynonymPayload,
} from '@/types/reviewItem';

// signal_type(DB enum) → 검수자용 한국어 레이블(#314).
// 신호 컬럼은 종류마다 표기 수준이 달라선 안 되므로, 점수가 없는 신호도 반드시 이 표를 거쳐 한국어로 나간다.
const SIGNAL_LABEL: Record<string, string> = {
  similarity: '유사도',
  low_confidence: '신뢰도',
  normalization_failure: '정규화 실패',
};

/**
 * 신호 셀 문구를 만든다. 점수가 있으면 `{레이블} {점수}`, 없으면 레이블만.
 * 미지의 signalType은 원시 enum을 그대로 노출하지 않고 '기타'로 폴백해, 신호 종류가 늘어나도
 * 영문 스네이크케이스가 한국어 UI에 새는 것을 구조적으로 막는다(#314).
 */
function formatSignal(signalType: string | null, signalScore: number | null): string {
  if (signalType == null) return '-';
  const label = SIGNAL_LABEL[signalType] ?? '기타';
  // 점수가 없을 때 레이블만 남으면 "신뢰도가 낮다"와 "값 자체가 없다"를 구분할 수 없다(#478).
  // "정보 없음"을 덧붙여 값 부재를 명시적으로 표시한다.
  if (signalScore == null) return `${label} 정보 없음`;
  // 유사도는 소수 3자리, 그 외 신뢰도류는 2자리 — 기존 표기 관례 유지.
  return `${label} ${signalScore.toFixed(signalType === 'similarity' ? 3 : 2)}`;
}

/**
 * getPendingOrThrow가 던지는 "이미 처리된 항목입니다(status=...): {id}" 메시지만 식별한다(#398).
 * 같은 409라도 관계 끝점 누락·정정값 형식 위반 같은 다른 원인은 서버가 알려준 구체 사유를
 * 그대로 보여줘야 하므로(#310, #311 회귀 가드) 이 접두사로만 좁혀 판단한다.
 */
function isAlreadyProcessedConflict(err: unknown): boolean {
  return (
    axios.isAxiosError(err)
    && err.response?.status === 409
    && typeof err.response.data?.message === 'string'
    && err.response.data.message.startsWith('이미 처리된 항목입니다')
  );
}

/**
 * 승인·거부하려는 검수 항목이 더는 없는가(404 + code, WD-1759) — 문서를 다시 적재하면 근거를 잃은 대기 항목은
 * 지워지고 새 번호로 등록돼, 열어 둔 목록의 옛 번호가 이 응답을 받는다. 다른 404(데이터셋 없음 등)와 코드로 구분한다.
 * 코드는 api ReviewItemService.NOT_FOUND_CODE 와 같은 값이다.
 */
function isReviewItemGone(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 404 && err.response.data?.code === 'REVIEW_ITEM_NOT_FOUND';
}

/** URL의 `type` 쿼리 파라미터가 유효한 ReviewItemType인지 검증한다(#495). 낯선/오염된 값은 '전체'로 폴백. */
const REVIEW_ITEM_TYPES: ReviewItemType[] = [
  'synonym_merge', 'property_normalization', 'entity_extraction', 'relation_extraction',
];
function parseFilterParam(value: string | null): ReviewItemType | undefined {
  return REVIEW_ITEM_TYPES.find((t) => t === value);
}

/** 확인 다이얼로그가 제어하는 대상 — 어떤 행을, 어떤 조치로, (속성이면) 어떤 정정값으로 확정할지. */
type ConfirmTarget = {
  row: ReviewItemResponse;
  action: 'approve' | 'reject';
  /** 다이얼로그를 연 시점의 정정값 스냅샷 — 사용자가 그래프에 무엇을 쓰는지 그대로 에코하고, 확정 시에도 이 값을 보낸다. */
  correctedValue?: string;
  /** 행에 보이던 정의 변경 알림 — 확인 창도 같은 문구로 다시 확인받는다. 바뀐 것이 없으면 null(WD-1927 리뷰 후속). */
  definitionNotice?: string | null;
};

/**
 * 행 하나의 정정값과, 빈 칸에서 시작해 지금 값이 되기까지 고칠 때마다 보이던 속성 정의들(오래된 순, WD-1927 리뷰 후속).
 * 하나만 들면 만원 → 원(값을 고침) → 만원처럼 정의가 되돌아왔을 때 원 기준으로 고친 값을 놓친다.
 */
type Correction = { value: string; definitions: PropertyDefinition[] };

/** 행에서 누른 동사를 확인 버튼 라벨로 그대로 재사용한다(중립어 '확인' 금지 — 오클릭 방지 어포던스). */
function actionVerb(row: ReviewItemResponse, action: 'approve' | 'reject'): string {
  if (action === 'reject') return '거부';
  if (row.itemType === 'property_normalization') return '정정 적용';
  if (row.itemType === 'entity_extraction' || row.itemType === 'relation_extraction') return '적재';
  return '승인';
}

/**
 * 엔티티 키(`<온톨로지 타입 id>:<정규화 이름>`, ai-agent resolver)에서 사람이 읽을 이름 부분만 꺼낸다.
 * 앞의 타입 id(예: 「3:」)는 사용자에게 뜻이 없어 화면·접근 이름에 내지 않는다(WD-1637 리뷰 후속).
 */
function entityKeyName(entityKey: string): string {
  const i = entityKey.indexOf(':');
  return i >= 0 ? entityKey.slice(i + 1) : entityKey;
}

/**
 * 속성 행에 보일 엔티티 이름 — 추출된 그대로의 원래 표기(entityName)를 우선한다(WD-1643).
 * entityKey 의 이름은 소문자 정규화 등으로 원문과 달라질 수 있어서다. entityName 이 없는 옛 항목은 키의 이름으로 대체한다.
 */
function entityDisplayName(p: PropertyPayload): string {
  // 서버 TextRules 와 같은 판정으로 다듬은 이름을 돌려준다 — 앞뒤 공백(NBSP·NEL 포함)이 저장된 옛 항목도
  // 괄호·접근 이름에 공백이 끼지 않게(WD-1643 리뷰 후속). JS trim 은 U+0085 를 남긴다.
  const name = stripEdgeSpace(p.entityName ?? '');
  return hasVisibleText(name) ? name : entityKeyName(p.entityKey);
}

/**
 * 속성 행이 보일 payload — 이름·타입·단위는 등록 때 값이 아니라 지금 지식 모델의 값이다(WD-1920).
 * 승인은 지금 정의로 저장하므로, 등록 때 이름을 보이면 두 속성의 이름을 맞바꾼 경우 확인한 것과 다른 속성에 저장된다.
 * 지금 정의를 찾지 못한 항목(삭제·온톨로지 미연결)은 등록 때 값 그대로다.
 * 타입은 소문자로 맞춘다 — 서버는 옛 항목의 'NUMBER' 도 숫자로 보고 단위를 견주므로, 화면도 숫자로 보여야 단위가 가려지지 않는다(WD-1927).
 */
function propertyPayload(row: ReviewItemResponse): PropertyPayload {
  const p = row.payload as PropertyPayload;
  const cur = row.currentProperty;
  const dataType = (cur ?? p).dataType?.toLowerCase() as PropertyPayload['dataType'];
  // 단위가 없어졌으면 등록 때 단위가 남지 않게 undefined 로 덮는다
  return cur ? { ...p, propertyName: cur.name, dataType, unit: cur.unit } : { ...p, dataType };
}

/**
 * 승인 요청에 실을 「사람이 본 속성 정의」 — 속성 항목이 아니면 없음(WD-1927).
 * 화면·확인 창과 같은 propertyPayload 에서 뽑아, 보인 것과 보내는 것이 갈라지지 않게 한다.
 */
function shownDefinition(row: ReviewItemResponse): PropertyDefinition | undefined {
  return row.itemType === 'property_normalization' ? definitionOf(propertyPayload(row)) : undefined;
}

/** 화면에 보이는 속성 payload 에서 정의(이름·타입·단위)만 꺼낸다 */
function definitionOf(p: PropertyPayload): PropertyDefinition {
  return { name: p.propertyName, dataType: p.dataType, unit: p.unit };
}

/** 정의가 바뀐 것을 알릴 때 쓰는 타입 이름 — 서버 409 문구와 같은 낱말이다 */
const DATA_TYPE_LABEL: Record<string, string> = { text: '텍스트', number: '숫자', date: '날짜' };

/**
 * 두 정의에서 다른 것만 [항목, 앞, 뒤] 로 — 같으면 빈 배열.
 * 단위는 화면에 보이던 것(숫자 속성의 단위)끼리 견줘, 보인 적 없는 차이는 넣지 않는다.
 */
function definitionChanges(before: PropertyDefinition, after: PropertyDefinition): string[][] {
  const typeLabel = (d: PropertyDefinition) => DATA_TYPE_LABEL[d.dataType] ?? d.dataType;
  return [
    ['이름', before.name, after.name],
    ['타입', typeLabel(before), typeLabel(after)],
    ['단위', numberUnit(before) ?? '없음', numberUnit(after) ?? '없음'],
  ].filter(([, a, b]) => a !== b);
}

/**
 * 입력할 때의 정의(typed)에서 지금 정의로 무엇이 바뀌었는지 알리는 문구 — 바뀐 것이 없으면 null(WD-1927 리뷰 후속).
 * 「만원」을 보고 넣은 3000 이 재조회로 「원」이 된 행에 남으면, 확인 창도 서버 비교도 새 정의로 맞아
 * 3000원이 저장된다. 그래서 입력할 때의 정의와 지금 정의를 견줘 무엇이 바뀌었는지 보인다.
 */
function definitionChangeNotice(typed: PropertyDefinition, now: PropertyDefinition): string | null {
  const changes = definitionChanges(typed, now);
  if (changes.length === 0) return null;
  const list = changes.map(([label, before, after]) => `${label} ${before} → ${after}`).join(', ');
  return `정정값을 입력한 뒤 속성 정의가 바뀌었습니다: ${list}. 값이 맞는지 다시 확인해 주세요.`;
}

/** 입력하는 동안 보인 정의들 가운데 지금 정의와 다른 가장 최근 것으로 만든 알림 — 모두 같으면 null(WD-1927 리뷰 후속) */
function correctionNotice(typed: readonly PropertyDefinition[], now: PropertyDefinition): string | null {
  return typed.map((d) => definitionChangeNotice(d, now)).filter((n) => n !== null).at(-1) ?? null;
}

/**
 * 정정값 옆에 보일 속성 단위 — 숫자 속성에 단위가 있을 때만, 아니면 null(WD-1900).
 * 화면과 확인 창이 같은 조건을 쓰도록 한 곳에 둔다. 옛 항목에는 unit 이 없다.
 */
function numberUnit(p: Pick<PropertyDefinition, 'dataType' | 'unit'>): string | null {
  const unit = stripEdgeSpace(p.unit ?? '');
  return p.dataType === 'number' && hasVisibleText(unit) ? unit : null;
}

/**
 * 행의 출처 데이터셋 한 줄 — 데이터셋이 없으면 null(줄도 접미사도 내지 않는다).
 * 이름이 조회되지 않으면(삭제 등) 번호로 대체해 다른 데이터셋의 같은 행과 구분되게 한다(WD-1643).
 */
function datasetLine(row: ReviewItemResponse): string | null {
  if (row.datasetId == null) return null;
  return row.datasetName ? `데이터셋: ${row.datasetName}` : `데이터셋 #${row.datasetId}`;
}

/**
 * 거부 다이얼로그의 대상 요약 한 줄 — item_type별 표기는 승인 카피의 대상 표기를 재사용한다.
 * 행 버튼·입력칸의 접근 이름(targetSummary)도 여기서 나오므로, 데이터셋 접미사를 끝에 한 번만 붙여 모두 따라오게 한다(WD-1643).
 * 데이터셋만 다른 같은 이름의 행이 화면·음성조작·스크린리더에서 구분되게 하기 위해서다.
 */
function rejectSummary(row: ReviewItemResponse): string {
  const base = rejectTarget(row);
  const line = datasetLine(row);
  return base && line ? `${base} · ${line}` : base;
}

/** item_type별 대상 표기(데이터셋 접미사 제외). */
function rejectTarget(row: ReviewItemResponse): string {
  switch (row.itemType) {
    case 'synonym_merge': {
      const p = row.payload as SynonymPayload;
      return `대상: “${p.nameA}” ↔ “${p.nameB}” (${p.entityType})`;
    }
    case 'property_normalization': {
      const p = propertyPayload(row);
      // 엔티티 키를 넣는다 — 종류·속성·원문이 같은 서로 다른 엔티티 두 행의 버튼·입력칸 이름이 겹치지 않게(WD-1637 리뷰 후속)
      return `대상: ${p.entityType}.${p.propertyName} (${entityDisplayName(p)}) — 원문 “${p.rawText}”`;
    }
    case 'entity_extraction': {
      const p = row.payload as EntityPayload;
      return `대상: “${p.name}” (${p.entityType})`;
    }
    case 'relation_extraction': {
      const p = row.payload as RelationPayload;
      return `대상: “${p.subjectName}” → ${p.relType} → “${p.objectName}”`;
    }
    default:
      return '';
  }
}

/**
 * 확인 다이얼로그 카피를 만든다. 다이얼로그는 페이지에 1개만 두고 item_type × action으로 문구만 스위칭한다.
 * destructive는 되돌리기 난이도가 실제로 높은 경우(동의어 병합 승인 / 모든 거부)에만 준다 —
 * 전부 빨강이면 경고가 무의미해지기 때문.
 */
function buildConfirmCopy(target: ConfirmTarget): {
  title: string; body: string; summary: string | null; confirmLabel: string; destructive: boolean;
} {
  const { row, action } = target;
  const confirmLabel = actionVerb(row, action);

  if (action === 'reject') {
    return {
      title: '검수를 거부합니다',
      body: '이 항목을 거부 처리하면 그래프에 반영되지 않고 검수 목록에서 사라집니다. 현재 화면에서 다시 조회하거나 되돌릴 수 없습니다.',
      summary: rejectSummary(row),
      confirmLabel,
      destructive: true,
    };
  }

  switch (row.itemType) {
    case 'synonym_merge': {
      const p = row.payload as SynonymPayload;
      return {
        title: '동의어를 병합합니다',
        // WD-1135: 조사는 이름·유형의 마지막 글자 받침에 따라 고른다(고정 "와/를/로"는 받침 있는 이름에서 어색했다).
        body: `“${p.nameA}”${waGwa(p.nameA)} “${p.nameB}”${eulReul(p.nameB)} 같은 ${p.entityType}${euroRo(p.entityType)} 병합합니다. 그래프의 두 노드가 하나로 합쳐지며, 이 작업은 되돌릴 수 없습니다.`,
        summary: null, confirmLabel, destructive: true,
      };
    }
    case 'property_normalization': {
      const p = propertyPayload(row);
      // WD-1135: 정정값 끝소리에 맞춰 "로/으로"를 고르고, 조사는 따옴표 바로 뒤에 붙인다.
      const v = target.correctedValue ?? '';
      // WD-1900: 값은 환산 없이 저장되므로 확정 전에 어떤 단위의 숫자인지 다시 알린다
      const unit = numberUnit(p);
      // WD-1927 리뷰 후속: 입력한 뒤 정의가 바뀌었으면 제목과 첫 문장으로 알려 값을 다시 확인받는다
      const notice = target.definitionNotice;
      return {
        title: notice ? '바뀐 속성 정의로 정정값을 반영합니다' : '속성 정정값을 반영합니다',
        body: `${notice ? `${notice} ` : ''}${p.entityType}.${p.propertyName} 속성을 원문 “${p.rawText}”에서 “${v}”${euroRo(v)} 정정해 그래프에 기록합니다.${unit ? ` 이 속성의 단위는 ${unit}입니다.` : ''}`,
        summary: null, confirmLabel, destructive: false,
      };
    }
    case 'entity_extraction': {
      const p = row.payload as EntityPayload;
      const relCount = p.relations?.length ?? 0;
      const base = `“${p.name}”(${p.entityType}) 엔티티를 그래프에 적재합니다.`;
      return {
        title: '엔티티를 그래프에 적재합니다',
        body: relCount > 0 ? `${base} 이 엔티티에 연결된 관계 ${relCount}건도 함께 적재됩니다.` : base,
        summary: null, confirmLabel, destructive: false,
      };
    }
    case 'relation_extraction': {
      const p = row.payload as RelationPayload;
      return {
        title: '관계를 그래프에 적재합니다',
        body: `“${p.subjectName}” → ${p.relType} → “${p.objectName}” 관계를 그래프 엣지로 적재합니다.`,
        summary: null, confirmLabel, destructive: false,
      };
    }
    default:
      return { title: '검수를 확정합니다', body: '이 항목을 확정합니다.', summary: null, confirmLabel, destructive: false };
  }
}

/** 주소의 탭을 푼다(필터 없음은 「전체」) — 렌더 값과 지금 브라우저 주소를 같은 규칙으로 본다 */
const tabOf = (params: URLSearchParams) => parseFilterParam(params.get('type')) ?? 'all';

// AI가 수행한 불확실한 작업(동의어 병합·속성 정규화)을 사람이 원문 근거와 함께 검수·판단하는 인박스.
export default function ReviewInboxPage() {
  // 탭 필터 — undefined면 전체, 아니면 해당 item_type만.
  // 로컬 useState로만 관리하면 라우트 이동(언마운트) 후 뒤로가기·새로고침 시 초기값(전체)으로
  // 조용히 리셋된다(#495). URL 쿼리 파라미터(`?type=`)에 반영해 브라우저 히스토리/새로고침에서도
  // 유지되게 한다 — 데이터셋 목록(#94)에서 이미 쓰인 것과 동일한 패턴.
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = parseFilterParam(searchParams.get('type'));
  // 탭 값 — 필터 없음은 「전체」 탭(Tabs·패널이 같은 값을 쓴다)
  const filterTab = tabOf(searchParams);
  const setFilter = (next: ReviewItemType | undefined) => {
    setSearchParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next) params.set('type', next);
        else params.delete('type');
        return params;
      },
      { replace: true },
    );
  };
  // 전환이 끝나기 전에 원래 탭을 다시 눌러도 마지막 누름이 이기게 한다(WD-1823)
  const { selectTab, onListKeyDown, tabReselectProps } = useTabReselect(
    (value) => setFilter(value === 'all' ? undefined : (value as ReviewItemType)),
    tabOf,
  );
  // 확인 다이얼로그는 페이지에 1개만 둔다(행마다 렌더하면 DOM이 부풀고, 확정 후 행이 사라질 때 언마운트 레이스가 생긴다).
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  // WD-1717: 머무는 동안 60초마다 다시 조회해 다른 세션의 처리·등록을 반영한다.
  // 확인 다이얼로그가 열린 동안은 멈춘다(형제 목록 관례) — 대상 행이 폴링으로 사라져 다이얼로그 초점·확정 대상을 잃지 않게.
  // pauseOnError: 행 없이 첫 조회가 실패한 동안 같은 실패를 주기마다 되풀이해 오류 행이 깜빡이지 않게 한다.
  const {
    data, isLoading, isError, error, hasNextPage, fetchNextPage, isFetchingNextPage,
    isFetchNextPageError, isPaused, isPending, isFetching, refetch, errorUpdatedAt, dataUpdatedAt, isStale,
  } = useReviewItemsPending(filter, {
    refetchInterval: confirmTarget ? undefined : LIST_SYNC_INTERVAL_MS,
    pauseOnError: true,
  });
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 「검수 대기 중인 항목이 없습니다」 대신 연결 대기로 그린다(WD-971)
  const { waiting, offline } = useOfflinePaused({ data, isPaused });
  // 승인·적재·정정·거부는 서버가 dataset:write 로 막는다 — 권한이 없으면 누르면 늘 실패하는 버튼을 그리지 않는다 (WD-127).
  // 최종 판정은 서버이고 여기는 노출 결정용이다. 조치 열을 통째로 빼므로 표의 열 수도 함께 바뀐다.
  const { permissions, isLoading: isPermissionsLoading } = useMyPermissions();
  const canDecide = permissions.has('dataset:write');
  const colCount = canDecide ? 4 : 3;
  // 무한스크롤 페이지 배열을 표가 쓰는 단일 목록으로 펼친다(#422).
  // 같은 data 면 같은 배열을 돌려준다 — 대화상자 여닫기 같은 다른 상태 변경에 행 목록(memo)이 다시 그려지지 않게(WD-1688)
  // WD-1717 리뷰 후속: 페이지 응답이 겹쳐 같은 id 가 두 번 와도 한 줄만 그리게 id 로 거른다(키셋 커서라 보통은 겹치지 않는다, WD-1721).
  const pending = useMemo(() => flattenUniquePending(data?.pages), [data]);
  // 조회 권한 부족(403)으로 목록을 아예 못 본 상태 — 「항목 없음」 대신 권한 안내를 보이는 기준 (WD-126).
  // WD-1711 리뷰 후속: 행이 보이는 채 재조회만 403 이면 표 위 낡은 목록 배너가 권한을 알리므로 여기서 뺀다 —
  // 넣으면 조회 전용 안내(review-readonly-notice)가 사라져, 보이는 행을 왜 처리할 수 없는지 알 길이 없어진다.
  const isForbidden = isError && isForbiddenError(error) && !pending?.length;
  // WD-1708: 첫 조회가 재시도할 만한 오류(5xx·네트워크)로 실패하면 실패 행에 「다시 시도」를 둔다.
  // 누르면 쿼리가 pending 으로 돌아가 버튼이 사라지므로, 공용 훅이 초점을 표로 옮겼다가 재실패 시 버튼으로 되돌린다.
  // data 는 펼친 배열(pending)을 넘겨 빈 페이지 캐시도 「보이는 행 없음」으로 본다.
  // WD-1711: 행이 보이는 채 재조회가 실패하면 공용 훅이 만드는 staleBanner 를 표 위에 보인다.
  // WD-1712: 무한 조회라 infinite 인자를 넘긴다 — 전체 재조회 실패 뒤 「더 보기」가 성공해도 배너를 남기는 기억의 동작은 훅 JSDoc 참고.
  // 데이터가 없는 동안은 일반 목록으로 둔다. resetKey 는 탭 필터 쿼리 키에서 만든다.
  const { tableProps: retryTableProps, retryAction, staleBanner, staleError } = useListRetryFocus({
    isPending, isError, isFetching, isPaused, data: pending, error, errorUpdatedAt, refetch,
    infinite: data
      ? { pageCount: data.pages.length, dataUpdatedAt, resetKey: reviewItemsPendingKey(filter).join('/'), isFetchNextPageError }
      : undefined,
  });
  // 다음 쪽을 부를 수 없는 동안 — 재조회 중에 부르면 그 조회가 취소돼 방금 처리한 항목이 목록에 남고,
  // 오프라인으로 멈춘 조회는 연결되면 저절로 이어진다 (WD-1878)
  const loadMoreLocked = isFetching || isPaused;
  // 「더 보기」 실패 안내는 배경 재조회가 쿼리의 실패 표시를 지워도 다음 쪽이 붙거나 탭이 바뀔 때까지 남긴다 (WD-1878)
  const loadMoreFailure = useNextPageFailure({
    isFetchNextPageError, settled: !loadMoreLocked, error, errorUpdatedAt,
    pageCount: data?.pages.length ?? 0, hasNextPage, resetKey: filterTab,
  });
  // 초점을 가진 「더 보기」·「다시 시도」·안내 상자가 사라지면(실패·성공·배경 재조회) 그 자리에 새로 온 버튼이나 안내가 받고,
  // 누른 요청으로 마지막 쪽이 와서 자리째 없어지면 첫 새 행의 첫 조작 요소가 받는다. 누르지 않았는데 없어졌거나(배경 재조회),
  // 새 행이 없거나 창 렌더링으로 그려지지 않았으면 표(복귀 지점, #337)다.
  // 사용자가 다른 곳으로 옮긴 초점은 훅이 빼앗지 않는다 (WD-1878)
  const seenIdsRef = useRef<ReadonlySet<number> | null>(null);
  const loadMoreFocus = useRemovedItemFocus({
    selector: `button, ${LOAD_FAILURE_FOCUS_SELECTOR}`,
    preventScroll: true, // 기다리는 사이 사용자가 스크롤한 자리를 지킨다
    fallbackFocusRef: () => {
      const seen = seenIdsRef.current;
      const firstNew = seen && pending?.find((r) => !seen.has(r.id));
      return retryTableProps.ref.current?.querySelector<HTMLElement>(
        `[data-review-id="${firstNew?.id}"] :is(input, button:not(:disabled))`,
      ) ?? retryTableProps.ref.current;
    },
  });
  /** 「더 보기」·「다시 시도」 공용 — 지금 보이는 행을 적어 두고(첫 새 행을 가리려고) 다음 쪽을 받는다 */
  const loadNextPage = () => {
    seenIdsRef.current = new Set(pending?.map((r) => r.id));
    void fetchNextPage();
  };
  // 누른 요청이 끝나면 적어 둔 행을 버린다 — 남겨 두면 나중의 배경 재조회가 초점을 엉뚱한 행으로 보낸다.
  // 초점은 같은 커밋의 layout effect(useRemovedItemFocus)가 먼저 옮긴다. 오프라인으로 멈춘 요청은 아직 기다리는 중이다 (WD-1878)
  useEffect(() => {
    if (!isFetchingNextPage && !isPaused) seenIdsRef.current = null;
  }, [isFetchingNextPage, isPaused]);
  const approve = useApproveReviewItem();
  const reject = useRejectReviewItem();
  const queryClient = useQueryClient();
  // 「더 보기」 성공은 쿼리의 무효화 표시(isInvalidated)를 지워, 낡은 앞 페이지를 아는 곳이 훅의 컴포넌트 state 뿐이 된다.
  // 탭 전환·재마운트로 그 state 가 사라진 뒤 staleTime 안에 돌아오면 낡은 page 0 이 배너 없이 보이므로,
  // 배너가 보이는데 쿼리가 낡지 않았다면 무효화 표시만 되살린다(refetchType 'none' — 다시 받지는 않는다).
  // 한계: 다시 마운트되면 무효화 표시 덕에 전체를 다시 받는다; 그 재조회 중(또는 오프라인 멈춤)에는 배너 없이 낡은 행이 보일 수 있다 — 기억이 컴포넌트 state 라서다.
  useEffect(() => {
    if (staleError && !isStale) {
      void queryClient.invalidateQueries({ queryKey: reviewItemsPendingKey(filter), exact: true, refetchType: 'none' });
    }
  }, [staleError, isStale, filter, queryClient]);
  // WD-1719: 처리 중인 항목 id 집합 — 단일값이면 여러 항목을 잇달아 확정할 때 먼저 끝난 요청이
  // 아직 요청 중인 다른 항목의 처리 중 표시(버튼 비활성·고정)를 지워 버린다. 항목별로 넣고 뺀다.
  const [processingIds, setProcessingIds] = useState<ReadonlySet<number>>(() => new Set());
  // WD-1655: 속성 정정값(행 id → 입력값)을 행이 아니라 페이지가 든다. 행은 탭을 옮기면 언마운트돼
  // 행 안 state 로는 탭 왕복에 입력이 사라졌다. 값은 처리 성공·이미 처리됨(409)·항목 없음(404)으로 행이 사라질 때만 지운다.
  const [corrections, setCorrections] = useState<Record<number, Correction>>({});
  // 행에 내려주는 콜백은 참조가 바뀌지 않게 useCallback — 행이 memo 라 인라인 콜백이면 매번 모든 행이 다시 그려진다(WD-1688)
  // 정의는 빈 칸에서 입력을 시작할 때 새로 기억하고, 고치는 동안 달라졌으면 덧붙인다 — 바꿔치기하면 한 글자만 고쳐도 알림이 사라진다(WD-1927 리뷰 후속)
  const setCorrection = useCallback((id: number, value: string, definition: PropertyDefinition) => setCorrections((prev) => {
    const cur = prev[id];
    const seen = cur && cur.value.trim() !== '' ? cur.definitions : [];
    const last = seen.at(-1);
    const definitions = last && definitionChanges(last, definition).length === 0 ? seen : [...seen, definition];
    return { ...prev, [id]: { value, definitions } };
  }), []);
  // WD-1688: 근거 펼침도 페이지가 행 id 집합으로 든다 — 가상화로 화면 밖 행이 언마운트됐다 돌아와도 펼친 채 남게(정정값과 같은 이유)
  const [openEvidence, setOpenEvidence] = useState<ReadonlySet<number>>(() => new Set());
  const toggleEvidence = useCallback((id: number) => setOpenEvidence((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  /**
   * 그 행의 정정값만 지운다(다른 행 값은 그대로).
   * 값 비교 없이 지운다 — 서버가 그 행의 처리를 확인한 뒤(승인·거부 성공, 409 이미 처리됨, 404 항목 없음)에만 부르고,
   * 행이 사라지므로 요청 중에 더 고친 값도 남길 이유가 없다(남기면 보이지 않는 입력이 이탈 확인 창을 띄운다, WD-1655).
   */
  const clearCorrection = (id: number) => setCorrections((prev) => {
    if (!(id in prev)) return prev;
    const rest = { ...prev };
    delete rest[id];
    return rest;
  });
  // 공백만 든 칸은 사실상 입력이 없으므로 가드 대상이 아니다. 형식 위반 값은 입력한 것이라 가드 대상이다.
  // interceptSamePathSearch 는 넘기지 않는다 — 탭 전환(?type=)은 확인 없이 바뀌어야 한다(정정값은 상태로 남는다).
  const isDirty = Object.values(corrections).some((c) => c.value.trim() !== '');
  const { dialog: leaveDialog } = useUnsavedChangesGuard(isDirty);
  // WD-1717: 폴링이 다른 세션이 처리한 행을 조용히 빼면 그 행의 정정값·근거 펼침이 보이지 않는 채 남아
  // 이탈 확인 창(isDirty)을 띄운다. 같은 탭 필터에서 직전 성공 목록에 있다가 새 목록에서 빠진 id 만 지운다.
  // 현재 탭 목록에 없다는 이유만으로는 지우지 않는다 — 다른 탭 항목의 정정값은 탭을 오가며 유지해야 한다(WD-1655).
  // 필터가 바뀐 직후의 첫 데이터는 비교 기준이 아니므로 기준만 새로 잡는다.
  // ids 는 목록 순서대로 든다 — 다음 페이지가 남은 경우 페이지 경계로 밀렸을 수 있는 꼬리를 가려내려고 순서가 필요하다.
  // uncertain 은 처리됐는지 다음 페이지로 밀렸는지 아직 모르는 id — 버리지 않고 다음 비교로 넘겨 다시 판정한다.
  const prevPendingRef = useRef<{ filter: ReviewItemType | undefined; ids: number[]; uncertain: number[] } | null>(null);
  // WD-1717 리뷰 후속: 표 안에서 초점을 받은 요소(표 자체·표 밖이면 null) — 폴링이 그 행을 빼면 초점이 body 로 떨어진다.
  // 「표 안에 초점이 있었다」는 참/거짓만 들면, 행이 blur 없이 언마운트돼 참으로 남은 뒤
  // 무관한 행이 빠질 때 초점·스크롤을 표로 옮겨 버린다. 그래서 그 요소가 실제로 문서에서 빠졌을 때만 옮긴다.
  const focusedInTableRef = useRef<HTMLElement | null>(null);
  // 목록이 바뀐 뒤 초점 든 요소가 사라졌으면(처리됨이든 다음 페이지로 밀렸든) 표(#337 복귀 지점)로 옮긴다 —
  // 키보드 사용자가 페이지 맨 위로 튕기지 않게. 초점이 표 밖에 있었거나 다른 행이 빠졌으면 건드리지 않는다.
  useEffect(() => {
    const el = focusedInTableRef.current;
    if (!el || el.isConnected) return;
    focusedInTableRef.current = null;
    const active = document.activeElement;
    if (!active || active === document.body) retryTableProps.ref.current?.focus();
  }, [pending, retryTableProps.ref]);
  useEffect(() => {
    if (!pending) return;
    const ids = pending.map((r) => r.id);
    const prev = prevPendingRef.current;
    if (!prev || prev.filter !== filter) {
      prevPendingRef.current = { filter, ids, uncertain: [] };
      return;
    }
    const { removed, uncertain } = splitMissingPendingIds(prev, ids, hasNextPage);
    prevPendingRef.current = { filter, ids, uncertain };
    if (removed.length === 0) return;
    setCorrections((cur) => {
      if (!removed.some((id) => id in cur)) return cur;
      const rest = { ...cur };
      for (const id of removed) delete rest[id];
      return rest;
    });
    setOpenEvidence((cur) => {
      if (!removed.some((id) => cur.has(id))) return cur;
      const next = new Set(cur);
      for (const id of removed) next.delete(id);
      return next;
    });
  }, [pending, filter, hasNextPage]);
  // 확정 시 대상 행(=트리거 버튼)이 목록에서 사라지므로 포커스가 돌아갈 곳이 없다.
  // 표를 대체 복귀 지점으로 넘겨 키보드 사용자가 페이지 맨 위로 튕기지 않게 한다 (#337).
  // WD-1708: 「다시 시도」 초점 훅(useListRetryFocus)의 표 ref 를 그대로 쓴다 — 같은 표를 두 ref 로 따로 들지 않게.
  // 훅의 onMouseDown(tabindex 떼기)·className·aria-busy 는 펼치지 않는다 — 이 표의 tabIndex=-1 은 늘 복귀 지점이어야 한다.
  const tableRef = retryTableProps.ref;
  // 가상화 훅이 스크롤 조상·표 위치를 잡을 표 요소(상태) — tableRef 와 같은 요소를 가리킨다. 참조가 바뀌지 않는 콜백이라 렌더마다 다시 달리지 않는다
  const [tableEl, setTableEl] = useState<HTMLTableElement | null>(null);
  const setTableRef = useCallback((el: HTMLTableElement | null) => {
    tableRef.current = el;
    setTableEl(el);
  }, [tableRef]);
  // 열 폭을 정하는 행 모양(종류·신호)마다 첫 행 — 가상화로 넓은 행(「정정 적용」 등)이 드나들 때 열 폭이 바뀌면
  // 넘침 경계 폭에서 머리글 고정이 풀렸다 돌아온다. 모양마다 한 행을 늘 그려 표 폭을 일정하게 둔다(WD-1735).
  const widthRowIds = useMemo(() => {
    const firstByShape = new Map<string, number>();
    for (const r of pending ?? []) {
      const shape = `${r.itemType}|${r.signalType}|${r.signalScore == null}`;
      if (!firstByShape.has(shape)) firstByShape.set(shape, r.id);
    }
    return [...firstByShape.values()];
  }, [pending]);
  // 화면 밖이어도 늘 그릴 행 — 폭을 정하는 행, 확인 대화상자를 연 행(닫을 때 초점이 돌아갈 「거부」 버튼, #337), 처리 중인 행
  const pinnedIds = useMemo(() => {
    // 처리 중인 모든 행을 고정한다(WD-1719) — Set 으로 모아 다른 고정 행과 겹쳐도 한 번만 들어간다
    const ids = new Set([...widthRowIds, ...processingIds]);
    if (confirmTarget) ids.add(confirmTarget.row.id);
    return [...ids];
  }, [confirmTarget, processingIds, widthRowIds]);
  // 「필터 초기화」 뒤 빈 행(버튼)이 사라져 초점이 body 로 떨어지지 않게 「전체」 탭으로 옮긴다(WD-1635, WD-985)
  const allTabRef = useRef<HTMLButtonElement>(null);
  // 0건 빈 행 — 종류 필터가 걸린 0건은 전체 0건과 갈라 「조건에 맞는 …」과 필터 초기화를 둔다.
  // 같은 문구면 다른 종류에는 항목이 있는데 없다고 오해한다(WD-1635, 데이터셋 목록 WD-879 규칙)
  const emptyRowProps = filter
    ? {
        message: '조건에 맞는 검수 대기 항목이 없습니다.',
        icon: FilterX,
        emptyAction: <ResetButton label="필터 초기화" onReset={() => setFilter(undefined)} focusRef={allTabRef} />,
      }
    : { message: '검수 대기 중인 항목이 없습니다.' };

  /**
   * 확정 후 목록이 갱신되어 대상 행이 사라지면, 그 행의 트리거 버튼을 잡고 있던 포커스가
   * <body>로 떨어진다. 다이얼로그가 닫히는 시점에는 행이 아직 살아 있어
   * 복귀 훅의 restoreFocusRef 폴백이 타지 않으므로 여기서 직접 표로 되돌린다 (#337).
   * 실패(409 등)로 행이 남은 경우엔 포커스가 트리거에 그대로 있으므로 아무 것도 하지 않는다.
   */
  const restoreFocusIfRowGone = () => {
    // 목록 재조회 후 React 리렌더가 언제 flush 될지는 프레임 단위로 보장되지 않는다.
    // 첫 프레임에 아직 행이 살아 있으면 다음 프레임에 다시 확인한다(최대 3프레임).
    // 그래도 포커스가 살아 있으면 실패로 행이 잔존한 경우이므로 손대지 않는다.
    let frames = 0;
    const check = () => {
      const active = document.activeElement;
      // body 뿐 아니라 건너뛰기 뒤 본문(main)에 떨어진 포커스도 잃음으로 본다(WD-980).
      if (active && !isFocusLost(active) && active.isConnected) {
        if (frames++ < 2) requestAnimationFrame(check);
        return;
      }
      tableRef.current?.focus();
    };
    requestAnimationFrame(check);
  };

  /**
   * 다른 세션이 같은 항목을 먼저 처리해 409(이미 처리됨)가 나면, 백엔드 원문 메시지에 담긴
   * 내부 DB row id를 그대로 노출하지 않고 검수자 친화적 문구로 대체한다. 또한 목록 쿼리를
   * invalidate해 stale 행을 제거한다 — 무효화하지 않으면 같은 행을 다시 눌러도 항상 같은
   * 409만 반복되는 죽은 UI로 남는다(#398). 그 외 409(끝점 누락·정정값 형식 위반 등)는
   * 서버가 준 구체 사유를 그대로 보여줘야 하므로 기존 handleApiError 경로를 유지한다(#310, #311).
   * 다시 적재로 옛 항목이 새 번호로 바뀌어 404(항목 없음)가 나는 경우도 같게 다룬다(WD-1759) — 문구만 다르다.
   */
  const reportFailure = (err: unknown, fallback: string, id: number) => {
    // (WD-1695) 「이미 처리됨」이 아닌 409(대상 노드 없음 등)는 서버 문구를 그대로 알리고, 목록을 다시 받아
    // 그 행이 「처리 불가」로 바뀌게 한다 — 다시 받지 않으면 같은 승인을 눌러 같은 409 만 반복한다.
    if (axios.isAxiosError(err) && err.response?.status === 409 && !isAlreadyProcessedConflict(err)) {
      void queryClient.invalidateQueries({ queryKey: reviewItemsPendingKey(filter) });
    }
    const itemGone = isReviewItemGone(err);
    if (itemGone || isAlreadyProcessedConflict(err)) {
      // 다른 세션이 먼저 처리했거나 새 항목으로 바뀌어 행이 사라질 것이므로 입력값도 함께 지운다(WD-1655). 그 밖 실패는 값을 남겨 다시 고쳐 보내게 한다.
      clearCorrection(id);
      toast.error(
        itemGone
          ? '새 항목으로 바뀌었거나 없어진 항목입니다. 목록을 새로고침했습니다.'
          : '이미 다른 사용자가 처리한 항목입니다. 목록을 새로고침했습니다.',
      );
      void queryClient.invalidateQueries({ queryKey: [REVIEW_ITEMS_QUERY_KEY] });
      return;
    }
    handleApiError(err, fallback);
  };

  // 처리 중인 검수 항목 id (WD-1718) — 확인 버튼을 같은 틱에 두 번 누르면 두 번째 클릭이 다시 그리기 전의
  // 같은 confirmTarget 으로 들어와 요청이 두 번 나가고(둘째는 409) 실패 토스트가 함께 뜬다.
  // state 는 다시 그려져야 반영되므로 동기로 읽고 쓰는 ref 로 막는다. id 단위라 다른 항목의 확정은 막지 않는다.
  const inFlightIdsRef = useRef<Set<number> | null>(null);
  inFlightIdsRef.current ??= new Set();

  /**
   * 한 항목의 확정 요청을 한 번만 보내는 공통 틀(WD-1718) — 같은 id 가 처리 중이면 아무것도 하지 않고,
   * 끝나면(성공·실패 모두) id 를 빼 실패 뒤 같은 항목을 다시 확정할 수 있게 한다. 승인·거부가 같은 틀을 쓴다.
   */
  const runDecision = async (id: number, decide: () => Promise<void>) => {
    const inFlight = inFlightIdsRef.current!;
    if (inFlight.has(id)) return;
    inFlight.add(id);
    setProcessingIds((prev) => new Set(prev).add(id));
    try {
      await decide();
    } finally {
      inFlight.delete(id);
      // 이 항목만 뺀다(WD-1719) — 다른 항목의 요청이 아직 진행 중일 수 있다
      setProcessingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const doApprove = (id: number, correctedValue?: string, shownProperty?: PropertyDefinition) =>
    runDecision(id, async () => {
      try {
        const result = await approve.mutateAsync({ id, correctedValue, shownProperty });
        // 성공 응답 뒤에 지운다 — 요청 전에 지우면 실패 때 입력이 유실된다(WD-1655)
        clearCorrection(id);
        // (WD-1668) 이름이 다른 기존 노드에 합쳐졌으면(mergedIntoName) 새 노드가 생기지 않았음을 알려 「적재했는데 안 보임」 혼동을 막는다.
        toast.success(result?.mergedIntoName ? `기존 노드 '${result.mergedIntoName}'에 합쳤습니다.` : '검수를 승인했습니다.');
        restoreFocusIfRowGone();
      } catch (err) { reportFailure(err, '승인 처리에 실패했습니다.', id); }
    });
  const doReject = (id: number) =>
    runDecision(id, async () => {
      try {
        await reject.mutateAsync(id);
        clearCorrection(id);
        toast.success('검수를 거부했습니다.');
        restoreFocusIfRowGone();
      } catch (err) { reportFailure(err, '거부 처리에 실패했습니다.', id); }
    });

  // 확인 클릭 → 다이얼로그를 먼저 닫고 → 기존 mutation 경로를 그대로 호출한다.
  // 닫기를 먼저 하는 이유: 실패(409) 시 사유 토스트와 잔존 행이 오버레이 뒤에 가려지면 안 된다(#310 동작 보존).
  // 같은 틱의 두 번째 클릭은 아직 닫히기 전의 confirmTarget 으로 다시 들어오지만 doApprove/doReject 의 처리 중 id 가드가 막는다(WD-1718).
  const handleConfirm = () => {
    const target = confirmTarget;
    if (!target) return;
    setConfirmTarget(null);
    // (WD-1927) 정의는 확인 창을 연 때의 행에서 뽑는다 — 최신 목록에서 다시 찾으면 사람이 보지 않은 정의가 실린다
    if (target.action === 'approve') void doApprove(target.row.id, target.correctedValue, shownDefinition(target.row));
    else void doReject(target.row.id);
  };

  const copy = confirmTarget ? buildConfirmCopy(confirmTarget) : null;

  return (
    // 페이지 여백은 AppLayout main(p-6, 위쪽은 폭별 pt)이 맡는다 — 본문에 패딩을 더하면 좌우 48px 로 밀려
    // 다른 목록 페이지와 정렬이 어긋난다(WD-1709). 좁은 폭(320px 리플로우, #345)도 main p-6 만으로 여유가 충분해
    // 따로 패딩을 두지 않는다. 섹션 간격은 페이지 패턴대로 space-y-6.
    <div className="space-y-6">
      <div>
        <PageHeading>AI 검수</PageHeading>
        <p className="text-muted-foreground text-sm">
          AI가 수행한 불확실한 작업을 원문 근거와 함께 검수합니다. 동의어 병합은 승인 시 그래프에 병합되고,
          속성 정규화는 정정값을 입력해 반영합니다. 저신뢰 엔티티는 승인 시 관계와 함께 그래프에 적재됩니다.
          저신뢰 관계는 승인 시 그래프 엣지로 적재됩니다.
        </p>
        {/* 조회만 가능한 사용자에게 조치 버튼이 없는 이유를 알린다 — 권한을 불러오는 중에는 깜빡이지 않게 숨긴다. */}
        {!isPermissionsLoading && !canDecide && !isForbidden && (
          <p data-testid="review-readonly-notice" className="text-muted-foreground mt-2 text-sm">
            검수 항목을 승인·거부하려면 데이터셋 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.
          </p>
        )}
      </div>

      {/* 필터형 탭 — 표를 TabsControlsContent 로 감싸 선택 탭이 실제 패널을 가리킨다(WD-514, ui/tabs.tsx). gap-4(16px)는 탭바↔표 패널 간격 — 바깥 섹션 간격(space-y-6, 24px)과 별개 */}
      <Tabs className="gap-4" value={filterTab} onValueChange={selectTab}>
        <TabsList onKeyDown={onListKeyDown}>
          <TabsTrigger ref={allTabRef} value="all" {...tabReselectProps('all')}>전체</TabsTrigger>
          <TabsTrigger value="synonym_merge" {...tabReselectProps('synonym_merge')}>동의어</TabsTrigger>
          <TabsTrigger value="property_normalization" {...tabReselectProps('property_normalization')}>속성</TabsTrigger>
          <TabsTrigger value="entity_extraction" {...tabReselectProps('entity_extraction')}>엔티티</TabsTrigger>
          <TabsTrigger value="relation_extraction" {...tabReselectProps('relation_extraction')}>관계</TabsTrigger>
        </TabsList>

        <TabsControlsContent value={filterTab} className="space-y-4">
        {/* WD-1711: 낡은 행이 최신처럼 보이지 않게 재조회 실패를 알린다. 「더 보기」 실패는 LoadMoreFailure 가 알리므로
            훅이 배너를 만들지 않고(WD-1712), 전체 재조회 실패 기억이 있을 때만 「더 보기」 뒤에도 배너가 남는다. */}
        {staleBanner}
        {/* tabIndex=-1: Tab 순서는 건드리지 않으면서 프로그램적으로 포커스를 받을 수 있게 한다(#337 복귀 지점).
            포커스 링은 지우지 않는다 — 복귀 지점이 보이지 않으면 SC 2.4.7 위반으로 결함을 바꿔 심는 셈이다. */}
        {/* 고대비 초점 복귀 지점 표지 — 이유는 index.css 참조(WD-949) */}
        {/* WD-1020: 보통 모드에서는 브라우저 기본 바깥 outline(auto 1px)이 표 래퍼(overflow:auto)에 잘려
            복귀 지점이 안 보인다. TABLE_FOCUS_RETURN_CLASS(안쪽 outline)로 그린다. */}
        {/* WD-1735: 행이 많아 내려 보는 표라 머리글을 위에 고정한다(가로로 넘치는 폭에서는 Table 이 스스로 끈다). */}
        <Table
          stickyHeader
          ref={setTableRef}
          tabIndex={-1}
          data-focus-return
          data-testid="review-inbox-table"
          className={TABLE_FOCUS_RETURN_CLASS}
          onFocus={(e) => { focusedInTableRef.current = e.target === e.currentTarget ? null : (e.target as HTMLElement); }}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusedInTableRef.current = null; }}
        >
          <TableHeader>
            <TableRow>
              <TableHead>종류</TableHead>
              <TableHead>내용</TableHead>
              <TableHead>신호</TableHead>
              {canDecide && <TableHead className="text-right">조치</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {(isLoading || waiting) && (
              // 로딩은 공용 스켈레톤만 쓴다 — 표 aria-busy 와 0건·오프라인 안내와의 모양 통일(WD-1134)
              <TableSkeletonRows columns={colCount} rows={5} />
            )}
            {/* 조회 실패를 「항목 없음」으로 그리지 않는다 (WD-126) — 403 이면 권한 안내, 그 밖은 불러오기 실패 안내.
                이미 받은 행이 있는 상태에서 「더 보기」만 실패한 경우는 행을 그대로 둔다. */}
            {!isLoading && isError && (pending?.length ?? 0) === 0 && (
              <TableErrorRow
                colSpan={colCount}
                // 문구·tone 은 다른 목록과 같은 공용 규칙으로 정한다(WD-990).
                {...listLoadErrorProps(error, 'AI 검수 항목')}
                // WD-1708: 4xx·사용자 전환·목록 상한 오류는 다시 해도 같으므로 버튼을 두지 않는다(403 은 기존 권한 안내 그대로)
                action={isRetryableLoadError(error) ? retryAction : undefined}
              />
            )}
            {offline && (
              <TableEmptyRow colSpan={colCount} message={offlineListMessage('AI 검수')} />
            )}
            {!isLoading && !waiting && !offline && !isError && (pending?.length ?? 0) === 0 && (
              // 0건 안내는 공용 TableEmptyRow 만 쓴다 — role="status" 낭독과 오프라인 안내와의 모양 통일(WD-1134)
              // announceKey: 캐시된 0건 종류 탭끼리 옮기면 같은 문구 행이 그대로 남아 다시 낭독되지 않으므로 탭을 키로 준다(WD-1635 리뷰 후속)
              <TableEmptyRow colSpan={colCount} announceKey={filterTab} {...emptyRowProps} />
            )}
          </TableBody>
          {/* WD-1688: 항목(본 행 + 근거 행)마다 tbody 로 묶어 행이 30개를 넘으면 화면 근처만 그린다 */}
          {pending && pending.length > 0 && (
            <ReviewRowsWindow
              rows={pending} table={tableEl} pinnedIds={pinnedIds} processingIds={processingIds} canDecide={canDecide}
              corrections={corrections} openEvidence={openEvidence}
              onRequestConfirm={setConfirmTarget} onCorrectedValueChange={setCorrection} onToggleEvidence={toggleEvidence}
            />
          )}
        </Table>

        {/* 페이지당 50건씩 무한스크롤(#422) — pending 큐가 커져도 한 번에 전량을 불러오지 않는다.
            hasNextPage는 직전 페이지가 꽉 찼는지로 추론되므로(useReviewItemsPending), 마지막 페이지가
            정확히 50건으로 끝나면 "더 보기"가 한 번 더 보이고 빈 응답으로 사라진다(더 보기 UX 표준 트레이드오프). */}
        {/* 「더 보기」 조회가 실패해도 이미 받은 행은 남는다(WD-956) — 실패를 알리고 「다시 시도」로 이어 받게 한다.
            여기서는 클릭해도 블록이 남아(성공해야 사라짐) 겹침 요청이 생길 수 있어 pending 으로 잠근다(초점 유지). */}
        {hasNextPage && (
          <div {...loadMoreFocus} className="space-y-2">
            {loadMoreFailure ? (
              <LoadMoreFailure
                error={loadMoreFailure.error}
                noun="AI 검수 항목"
                announceKey={loadMoreFailure.errorUpdatedAt}
                pending={loadMoreLocked}
                onRetry={loadNextPage}
              />
            ) : (
              // 받는 동안 disabled 로 잠그면 초점이 body 로 떨어져 PendingButton(aria-disabled)을 쓴다 (WD-1878).
              // ghost 에 덧씌운 클래스는 예전 버튼의 테두리·크기·글자 모양을 그대로 두려는 것.
              <PendingButton
                pending={loadMoreLocked}
                variant="ghost"
                className="mx-auto flex h-auto w-fit rounded-md border px-4 py-2 font-normal hover:bg-accent dark:hover:bg-accent"
                onClick={loadNextPage}
              >
                {isFetchingNextPage ? '불러오는 중…' : '더 보기'}
              </PendingButton>
            )}
            <LoadMoreOfflineNotice waiting={loadMoreLocked} isPaused={isPaused} label="AI 검수" />
          </div>
        )}
        </TabsControlsContent>
      </Tabs>

      {/* 4개 조치(승인·적재·정정 적용·거부) 전부가 거치는 단일 확인 게이트. 그래프 변경/목록 소멸이 모두 비가역이라 조건부 스킵은 두지 않는다. */}
      <AlertDialog open={confirmTarget !== null} onOpenChange={(open) => !open && setConfirmTarget(null)}>
        <AlertDialogContent
          restoreFocusRef={tableRef}
          data-testid="review-decide-confirm"
          data-action={confirmTarget?.action}
          data-item-type={confirmTarget?.row.itemType}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{copy?.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy?.body}</AlertDialogDescription>
            {copy?.summary && <div className="text-muted-foreground text-sm">{copy.summary}</div>}
          </AlertDialogHeader>
          <AlertDialogFooter>
            {/* 취소가 좌측·기본 포커스 — 비가역 조치에서 Enter 오입력이 곧바로 확정되지 않게 한다.
                기본 포커스는 Radix AlertDialog 가 onOpenAutoFocus 에서 Cancel 로 옮겨 주므로 별도 지정이 불필요하다.
                여기에 `autoFocus` 를 두면 React 가 commit 단계에서 먼저 포커스를 옮겨
                포커스 복귀 훅이 트리거 대신 이 버튼을 캡처한다 (이슈 #337). */}
            <AlertDialogCancel data-testid="review-decide-confirm-cancel">취소</AlertDialogCancel>
            <AlertDialogAction
              data-testid="review-decide-confirm-action"
              // WD-13: 거부·동의어 병합(되돌릴 수 없는 제거)만 destructive — className 흉내 대신 variant(data-variant 일치)
              variant={copy?.destructive ? 'destructive' : 'default'}
              onClick={handleConfirm}
            >
              {copy?.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* 저장하지 않은 정정값이 있을 때 화면을 떠나려 하면 뜨는 공용 확인 창(WD-1655) */}
      {leaveDialog}
    </div>
  );
}

/**
 * 검수 항목 목록(WD-1688) — 행이 30개를 넘으면 스크롤 화면 근처 항목만 그리고 위·아래·사이를 빈 tbody 로 채운다.
 * 왜: 300건 이상 적재하면 탭 복귀·확인 대화상자 열기가 행 수에 비례해 느려져서다. 스크롤 때마다 이 컴포넌트만 다시 그려지고 행은 memo 로 건너뛴다.
 * 30행 이하는 가상화하지 않고 전부 그린다.
 */
function ReviewRowsWindow(props: {
  rows: ReviewItemResponse[];
  table: HTMLTableElement | null;
  /** 화면 밖이어도 그려 둘 행 id(열 폭을 정하는 행(WD-1735)·대화상자를 연 행·처리 중인 행) */
  pinnedIds: readonly number[];
  /** 요청 중인 항목 id 집합(WD-1719) */
  processingIds: ReadonlySet<number>;
  canDecide: boolean;
  corrections: Record<number, Correction>;
  openEvidence: ReadonlySet<number>;
  onRequestConfirm: (target: ConfirmTarget) => void;
  onCorrectedValueChange: (id: number, value: string, definition: PropertyDefinition) => void;
  onToggleEvidence: (id: number) => void;
}) {
  const { rows, table, pinnedIds, processingIds, canDecide, corrections, openEvidence } = props;
  // 행 키를 항목 id 로 — 목록이 바뀌어도 잰 높이·초점이 그 행을 따라간다
  const getItemKey = useCallback((i: number) => rows[i]?.id ?? i, [rows]);
  // 표 요소를 넘긴다(항목마다 tbody 라 하나의 tbody 가 없다). 표 시작 오프셋에 머리 행 높이가 빠지지만 덧그림(OVERSCAN) 안이라 가려지지 않는다
  const windowed = useWindowedRows(rows.length, table, getItemKey, pinnedIds);
  const colCount = canDecide ? 4 : 3;
  return (
    <>
      {windowed.padTop > 0 && <ReviewSpacer height={windowed.padTop} colSpan={colCount} />}
      {windowed.items.flatMap(({ index, gapBefore }) => {
        const row = rows[index];
        return [
          // 초점 행을 범위 밖에 남긴 경우에만 그 사이 높이를 채운다
          gapBefore > 0 && <ReviewSpacer key={`gap-${row.id}`} height={gapBefore} colSpan={colCount} />,
          <ReviewRow
            key={row.id} row={row} processing={processingIds.has(row.id)} canDecide={canDecide}
            onRequestConfirm={props.onRequestConfirm}
            correctedValue={corrections[row.id]?.value ?? ''}
            typedDefinitions={corrections[row.id]?.definitions}
            onCorrectedValueChange={props.onCorrectedValueChange}
            showEvidence={openEvidence.has(row.id)}
            onToggleEvidence={props.onToggleEvidence}
            // 가상화 중에만 번호·실제 높이 측정을 붙인다
            windowIndex={windowed.virtual ? index : undefined}
            measureRow={windowed.virtual ? windowed.measureRow : undefined}
          />,
        ];
      })}
      {windowed.padBottom > 0 && <ReviewSpacer height={windowed.padBottom} colSpan={colCount} />}
    </>
  );
}

/**
 * 가상화 빈 줄 — 그리지 않은 항목의 높이만 채운다. 보조기술에는 숨긴다.
 * overflow-anchor: none — 브라우저가 빈 줄을 스크롤 고정 기준으로 삼아 새 행이 그려질 때 본문을 밀지 않게 한다(WD-1987, WindowSpacerRow 와 같다).
 */
function ReviewSpacer({ height, colSpan }: { height: number; colSpan: number }) {
  return (
    <tbody aria-hidden="true" style={{ overflowAnchor: 'none' }}>
      <tr>
        <td colSpan={colSpan} style={{ height, padding: 0, border: 0 }} />
      </tr>
    </tbody>
  );
}

// 항목 1행 — item_type별 내용/조치 렌더러 + 확장형 근거 패널. memo: 자기 props 가 바뀐 행만 다시 그린다(WD-1688).
const ReviewRow = memo(function ReviewRow(props: {
  row: ReviewItemResponse;
  processing: boolean;
  /** dataset:write 가 있어야 조치 열·정정값 입력을 그린다 (WD-127). */
  canDecide: boolean;
  /** 즉시 확정하지 않고 페이지 레벨 확인 다이얼로그를 연다(정정값은 이 시점 스냅샷). */
  onRequestConfirm: (target: ConfirmTarget) => void;
  /** 정정값 입력 — 탭 왕복에 남도록 페이지가 들고 내려준다(WD-1655). */
  correctedValue: string;
  /** 정정값을 입력하는 동안 보인 속성 정의들 — 아직 입력한 적이 없으면 없음(WD-1927 리뷰 후속) */
  typedDefinitions?: PropertyDefinition[];
  onCorrectedValueChange: (id: number, value: string, definition: PropertyDefinition) => void;
  /** 근거 펼침 — 페이지가 든다(화면 밖으로 나갔다 와도 유지, WD-1688). */
  showEvidence: boolean;
  onToggleEvidence: (id: number) => void;
  /** 가상화 중일 때만 — 행 묶음(tbody)의 위치 번호와 높이 측정 ref */
  windowIndex?: number;
  measureRow?: (el: Element | null) => void;
}) {
  const { row, processing, canDecide, onRequestConfirm, correctedValue, typedDefinitions, onCorrectedValueChange, showEvidence, onToggleEvidence, windowIndex, measureRow } = props;
  const isProperty = row.itemType === 'property_normalization';
  // 정정값 형식 검증(#311) — 위반이면 [정정 적용]을 막고 사유를 인라인으로 알린다.
  // 서버 왕복 후 실패 토스트로 알던 것을 입력 시점으로 당긴다. 아직 아무것도 입력하지 않은 상태에서는
  // 사유를 띄우지 않는다(빈 값은 오류가 아니라 미입력) — 대신 버튼은 그대로 비활성이다.
  const property = isProperty ? propertyPayload(row) : null;
  const propertyDataType = property?.dataType ?? null;
  const correctionError = propertyDataType ? validatePropertyCorrection(propertyDataType, correctedValue) : null;
  // 입력한 값이 있을 때만 알린다 — 빈 칸은 새 정의를 보고 처음부터 입력하므로 다시 확인할 값이 없다(WD-1927 리뷰 후속).
  // 처리 불가 행은 승인할 수 없고, 속성이 삭제됐으면 등록 때 정의로 보여 「바뀌었다」가 사실이 아니므로 사유만 보인다.
  const definitionNotice = property && typedDefinitions && correctedValue.trim() !== '' && !row.blockedReason
    ? correctionNotice(typedDefinitions, definitionOf(property)) : null;
  const isSynonym = row.itemType === 'synonym_merge';
  const isEntity = row.itemType === 'entity_extraction';
  const isRelation = row.itemType === 'relation_extraction';

  // 행마다 반복되는 컨트롤(근거 토글·조치 버튼)의 접근 가능한 이름에 붙일 대상 요약(#338, #342).
  // 시각 라벨은 표 밀도를 위해 짧게 두고 aria-label로만 대상을 덧붙인다. rejectSummary가 이미
  // item_type별 대상 표기를 만들고 있으므로 '대상: ' 접두만 떼어 재사용한다(카피 중복 방지).
  const targetSummary = rejectSummary(row).replace(/^대상: /, '');
  // 내용 칸 맨 아래에 보일 출처 데이터셋 줄(없으면 null) — 접근 이름 접미사와 같은 문구다(WD-1643).
  const dsLine = datasetLine(row);
  // 근거 패널은 다음 <tr>에 삽입되므로 토글과 aria-controls로 명시적으로 묶는다. id는 행 단위로 유일해야 한다.
  const evidencePanelId = `review-evidence-${row.id}`;
  const approveVerb = actionVerb(row, 'approve');
  // (WD-1695) 처리 불가 사유 — 처리 중처럼 곧 풀리는 잠금이 아니라 승인 쪽 버튼은 aria-disabled 가 아닌 disabled 로 둔다.
  // 미연결 사유(WD-1770)는 온톨로지를 연결하고 목록을 다시 읽으면 풀린다
  const blockedReason = row.blockedReason;
  const approveLabel = blockedReason
    ? `${targetSummary} — ${approveVerb} — 처리 불가: ${blockedReason}`
    : `${targetSummary} — ${approveVerb}`;

  return (
    // 항목(본 행 + 근거 행)을 한 tbody 로 묶어 두 행을 한 단위로 잰다(WD-1688)
    <tbody data-index={windowIndex} data-review-id={row.id} ref={measureRow}>
      <TableRow>
        <TableCell>
          <Badge variant="secondary">{isSynonym ? '동의어' : isProperty ? '속성' : isEntity ? '엔티티' : isRelation ? '관계' : row.itemType}</Badge>
        </TableCell>
        {/* WD-1133: 공용 TableCell 은 whitespace-nowrap 이라 공백 없는 긴 토큰이 칸을 넘쳐 옆(신호·조치) 칸을 덮는다.
            이 칸만 줄바꿈을 허용하고 어디서든 끊어 칸 안에서 감기게 한다(공용 table.tsx 는 건드리지 않는다).
            배지(공용 Badge 는 whitespace-nowrap)도 같은 이유로 넘치므로, 이 칸 안의 배지는 칸에서 한 번에 감기게 한다
            (data-slot=badge 하위 선택자 — 배지가 새로 생겨도 개별로 클래스를 달지 않아 회귀하지 않는다).
            min-w-48: 375px 에서 칸이 가장 넓은 배지 폭까지 줄면 속성 보정 입력창이 너무 좁아지므로 폭 하한을 둔다. */}
        <TableCell className="min-w-48 whitespace-normal [overflow-wrap:anywhere] [&_[data-slot=badge]]:max-w-full [&_[data-slot=badge]]:whitespace-normal [&_[data-slot=badge]]:[overflow-wrap:anywhere]">
          {isSynonym && <SynonymContent payload={row.payload as SynonymPayload} rationale={row.reason} datasetText={dsLine} />}
          {property && (
            <PropertyContent
              itemId={row.id} targetSummary={targetSummary}
              payload={property} reason={row.reason} datasetText={dsLine}
              value={correctedValue} onChange={(v) => onCorrectedValueChange(row.id, v, definitionOf(property))} editable={canDecide}
              error={correctedValue.trim() === '' ? null : correctionError} notice={definitionNotice}
            />
          )}
          {isEntity && <EntityContent payload={row.payload as EntityPayload} reason={row.reason} datasetText={dsLine} />}
          {isRelation && <RelationContent payload={row.payload as RelationPayload} reason={row.reason} datasetText={dsLine} />}
          {blockedReason && (
            <div className="mt-1 space-y-1">
              <Badge variant="caution">처리 불가</Badge>
              <div className="text-xs text-caution break-words">{blockedReason}</div>
            </div>
          )}
        </TableCell>
        {/* tabular-nums: 점수 숫자에 따라 열 폭이 달라지지 않게 한다(WD-1735) */}
        <TableCell className="text-sm text-muted-foreground tabular-nums">
          {formatSignal(row.signalType, row.signalScore)}
          <div>
            {/* aria-expanded/aria-controls로 접힘·펼침 상태와 대상 패널을 노출한다(#338, SC 4.1.2).
                시각 라벨은 행마다 같지만 aria-label로 대상을 붙여 버튼 목록에서 구분되게 한다(SC 2.4.6).
                aria-controls는 패널이 실제로 있을 때만 붙인다 — 없는 id를 가리키면 무효 참조가 된다.
                최소 클릭 대상 32px — 글자·밑줄은 그대로 두고 상자만 키운다(WD-900). */}
            <button
              type="button"
              className="inline-flex min-h-8 items-center text-primary underline text-xs"
              aria-expanded={showEvidence}
              aria-controls={showEvidence ? evidencePanelId : undefined}
              aria-label={`${targetSummary} — ${showEvidence ? '근거 숨기기' : '원문 근거 보기'}`}
              onClick={() => onToggleEvidence(row.id)}
            >
              {showEvidence ? '근거 숨기기' : '원문 근거 보기'}
            </button>
          </div>
        </TableCell>
        {canDecide && (
        <TableCell className="text-right space-x-2 whitespace-nowrap">
          {/* #311 회귀 가드 — 정정값이 비었거나 형식 위반이면 트리거 자체가 비활성이라 다이얼로그도 열리지 않는다. */}
          {/* 조치는 전부 비가역이므로 접근 가능한 이름이 어떤 행인지 식별해야 한다(#342, SC 2.4.6/4.1.2).
              시각 라벨(승인/적재/정정 적용/거부)은 유지하고 aria-label로만 대상 요약을 덧붙인다. */}
          <Button size="sm" disabled={processing || !!blockedReason || (isProperty && correctionError !== null)}
            aria-label={approveLabel}
            onClick={() => onRequestConfirm({ row, action: 'approve', ...(isProperty && { correctedValue, definitionNotice }) })}>
            {approveVerb}
          </Button>
          <Button size="sm" variant="outline" disabled={processing}
            aria-label={`${targetSummary} — 거부`}
            onClick={() => onRequestConfirm({ row, action: 'reject' })}>거부</Button>
        </TableCell>
        )}
      </TableRow>
      {showEvidence && (
        <TableRow>
          {/* 토글이 aria-controls로 가리키는 패널 컨테이너. 로딩 → 결과 전환이 비동기로 조용히 일어나므로
              aria-live/aria-busy로 고지한다(#338, SC 4.1.3). */}
          {/* WD-1133: 공용 TableCell 의 whitespace-nowrap 을 풀어 긴 근거 문장이 칸 밖으로 밀리지 않게 한다. */}
          <TableCell colSpan={canDecide ? 4 : 3} className="bg-muted whitespace-normal">
            {/* id/live region은 <td>가 아니라 내부 div에 둔다 — td에 role을 덮으면 표 셀 시맨틱이 깨진다. */}
            <div id={evidencePanelId} aria-label={`${targetSummary} 원문 근거`} role="group">
              <EvidencePanel id={row.id} />
            </div>
          </TableCell>
        </TableRow>
      )}
    </tbody>
  );
});

// WD-1133: 내용 칸 배지는 공용 Badge 의 whitespace-nowrap 때문에 공백 없는 긴 타입·관계명이 칸을 밀어 넓힌다.
// 감기는 처리를 아래 4개 Content 의 배지 className 에 두지 않고 부모 TableCell(위)의
// `[&_[data-slot=badge]]` 선택자로 한 번에 준다 — 배지가 새로 생겨도 빠지지 않는다.
function SynonymContent({ payload, rationale, datasetText }: { payload: SynonymPayload; rationale: string | null; datasetText: string | null }) {
  return (
    <div className="space-y-1">
      <div><span className="font-medium">{payload.nameA}</span> ↔ <span className="font-medium">{payload.nameB}</span> <Badge variant="outline">{payload.entityType}</Badge></div>
      {rationale && <div className="text-xs text-muted-foreground">{rationale}</div>}
      <DatasetLine line={datasetText} />
    </div>
  );
}

function PropertyContent(props: {
  /** 오류 노드 id를 행 단위로 유일화하기 위해 필요 — 같은 표에 여러 행이 동시에 렌더된다(#340). */
  itemId: number;
  payload: PropertyPayload; reason: string | null; datasetText: string | null; value: string; onChange: (v: string) => void; error: string | null;
  /** 입력한 뒤 속성 정의가 바뀌었다는 알림 — 없으면 null(WD-1927 리뷰 후속) */
  notice: string | null;
  /** 정정값 입력은 적용 권한이 있을 때만 그린다 — 적용할 수 없는 입력칸은 할 수 있는 일처럼 보인다 (WD-127). */
  editable: boolean;
  /** 행 대상 요약(엔티티.속성 — 원문 “…”) — 버튼 aria-label 과 같은 규칙으로 입력칸 이름에 붙인다 (WD-1637). */
  targetSummary: string;
}) {
  const { itemId, payload, reason, datasetText, value, onChange, error, notice, editable, targetSummary } = props;
  // aria-invalid만으로는 "유효하지 않음"까지만 낭독된다. 사유 노드에 id를 주고 aria-describedby로 묶어야
  // 무엇이 잘못됐는지가 전달된다(#340, SC 3.3.1/1.3.1). #300 매핑 다이얼로그와 같은 배선 패턴.
  const errorId = `review-correction-error-${itemId}`;
  const noticeId = `review-correction-notice-${itemId}`;
  // 오류와 정의 변경 알림이 함께 보일 수 있어(예: 숫자 → 날짜) 있는 것만 모두 잇는다
  const describedBy = [error && errorId, notice && noticeId].filter(Boolean).join(' ') || undefined;
  // 보이는 라벨(htmlFor)과 입력칸을 잇는 id — 여러 행이 동시에 있어 itemId 로 유일화한다(WD-1782).
  const inputId = `review-correction-${itemId}`;
  // WD-1637: 이름이 속성명만이면 같은 속성 행이 여럿일 때 이름이 겹치고, 보이는 안내 문구(placeholder)가
  // 이름에 없어 음성조작이 지목하지 못한다(SC 2.4.6·2.5.3·4.1.2). 행 버튼과 같은 targetSummary 에 용도(정정값)와 보이는 문구를 이어 붙인다
  // — 날짜 행의 「YYYY-MM-DD」처럼 문구만으로는 입력칸 용도가 드러나지 않아서다(리뷰 후속).
  // 보이는 라벨 「정정값:」은 행마다 같아 이 이름을 대신하지 못한다(WD-1782).
  // WD-1900: 고정 예시 숫자는 단위가 다른 속성에서 오해를 부르므로 쓰지 않고, 단위는 입력칸 옆에 보이고 이름 끝에도 붙인다
  const unit = numberUnit(payload);
  const placeholder = payload.dataType === 'number' ? '정정 숫자(쉼표·단위 없이)' : payload.dataType === 'date' ? 'YYYY-MM-DD' : '정정 텍스트';
  return (
    <div className="space-y-1">
      {/* 엔티티 이름을 화면에도 보인다 — 종류·속성·원문이 같은 행을 눈으로·음성조작으로 구분하게(접근 이름과 같은 낱말, WD-1637 리뷰 후속) */}
      <div><Badge variant="outline">{payload.entityType}.{payload.propertyName}</Badge> <span className="text-muted-foreground">({entityDisplayName(payload)})</span> 원문: <span className="font-medium">“{payload.rawText}”</span></div>
      {reason && <div className="text-xs text-muted-foreground">{reason}</div>}
      <DatasetLine line={datasetText} />
      {editable && (
      // WD-1782: placeholder 는 값을 넣으면 사라지므로 용도를 알리는 라벨을 늘 보인다.
      // 넓으면 라벨과 한 줄이고, 라벨 옆에 14rem(basis-56 — 가장 긴 안내 문구가 다 보이는 폭)이 남지 않으면(휴대폰) 라벨이 윗줄로 가고 입력칸이 칸 폭을 다 쓴다.
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Label htmlFor={inputId} className="shrink-0">정정값:</Label>
        <Input
          id={inputId}
          className="max-w-xs flex-1 basis-56" placeholder={placeholder}
          value={value} onChange={(e) => onChange(e.target.value)}
          aria-invalid={error !== null} aria-label={`${targetSummary} — 정정값: ${placeholder}${unit ? `, 단위 ${unit}` : ''}`}
          aria-describedby={describedBy}
        />
        {/* WD-1900: 입력칸 뒤에 둬 좁으면 입력칸을 줄이지 않고 다음 줄로 간다. 긴 단위는 칸 폭 안에서 감긴다(감기 규칙은 TableCell 상속). */}
        {unit && <span className="max-w-full shrink-0 text-sm text-muted-foreground">단위: {unit}</span>}
      </div>
      )}
      {/* role="alert": 입력 도중 뒤늦게 등장하는 오류라 포커스를 옮기지 않고도 즉시 고지되어야 한다. */}
      {error && <div id={errorId} role="alert" className="text-xs text-destructive">{error}</div>}
      {/* role="status": 재조회로 뒤늦게 나타나는 알림이라 하던 입력을 끊지 않고 차례가 되면 낭독한다. */}
      {notice && <div id={noticeId} role="status" className="text-xs text-caution">{notice}</div>}
    </div>
  );
}

/** 내용 칸 맨 아래 출처 데이터셋 줄 — line 이 null(데이터셋 없음)이면 그리지 않는다(WD-1643). */
function DatasetLine({ line }: { line: string | null }) {
  return line ? <div className="text-xs text-muted-foreground">{line}</div> : null;
}

// 저신뢰 엔티티 — 이름·타입·연결관계수·사유 표시(정정 입력 없음, 승인 시 as-extracted 그대로 적재).
function EntityContent({ payload, reason, datasetText }: { payload: EntityPayload; reason: string | null; datasetText: string | null }) {
  const relCount = payload.relations?.length ?? 0;
  return (
    <div className="space-y-1">
      <div><span className="font-medium">{payload.name}</span> <Badge variant="outline">{payload.entityType}</Badge></div>
      {relCount > 0 && <div className="text-xs text-muted-foreground">연결 관계 {relCount}건 (승인 시 함께 적재)</div>}
      {reason && <div className="text-xs text-muted-foreground">{reason}</div>}
      <DatasetLine line={datasetText} />
    </div>
  );
}

// 저신뢰 관계 — 주어→[관계]→목적어·사유 표시(정정 입력 없음, 승인 시 엣지 적재).
function RelationContent({ payload, reason, datasetText }: { payload: RelationPayload; reason: string | null; datasetText: string | null }) {
  return (
    <div className="space-y-1">
      <div>
        <span className="font-medium">{payload.subjectName}</span>
        {' '}<Badge variant="outline">{payload.relType}</Badge>{' → '}
        <span className="font-medium">{payload.objectName}</span>
      </div>
      {reason && <div className="text-xs text-muted-foreground">{reason}</div>}
      <DatasetLine line={datasetText} />
    </div>
  );
}

// 원문 근거 패널 — 펼칠 때만 조회(enabled). 분기: 로딩 → 실패 → 근거 없음 → 목록.
// WD-872: 조회 실패를 「근거 없음」으로 그리면 AI 가 원문을 못 찾은 것으로 오해하므로 실패를 따로 알린다 — 목록 표(WD-126)와 같이
// 받은 데이터가 없을 때만 실패로 보고(승인·거부 뒤 재조회 실패가 보이던 근거를 가리지 않게), 403 은 재시도가 소용없어 권한 안내만 둔다.
// live region 래퍼는 분기마다 새로 만들지 않고 늘 유지해 결과·오류 전환을 낭독한다(#338, SC 4.1.3) — 그래서 role="alert" 는 따로 달지 않는다.
// WD-872 리뷰 후속: 「다시 시도」 뒤 포커스가 body 로 떨어지지 않게 한다 — 규칙은 아래 retry.
function EvidencePanel({ id }: { id: number }) {
  const { data, isLoading, isError, error, refetch } = useReviewItemEvidence(id, true);
  const liveRef = useRef<HTMLDivElement>(null);
  // 수동 재시도 중 — 실패 뒤 다시 받으면 TanStack Query v5 는 상태를 pending 으로 되돌리고(isLoading) error 도 비워 버튼이
  // 사라진다. 재시도가 끝날 때까지 실패 화면(버튼)을 그대로 두려고 따로 든다.
  const [retrying, setRetrying] = useState(false);
  // 거듭 누름 가드는 ref 로 — state 는 다음 렌더 전에 들어온 두 번째 누름(Enter 자동 반복 등)을 막지 못한다.
  const retryingRef = useRef(false);
  // 재조회 중 잠금은 disabled 대신 PendingButton(aria-disabled) — disabled 는 누른 버튼의 포커스를 body 로 떨군다.
  // 재조회 뒤 버튼이 사라지면 포커스를 늘 있는 live region 래퍼로 옮긴다(같은 페이지 #337 복귀 지점과 같은 방식).
  const retry = async (button: HTMLButtonElement) => {
    if (retryingRef.current) return;
    retryingRef.current = true;
    setRetrying(true);
    let result;
    try {
      result = await refetch();
    } finally {
      // 재조회가 던져도 잠금이 영영 남지 않게 늘 푼다
      retryingRef.current = false;
      setRetrying(false);
    }
    // 다시 실패하면 버튼이 남아 포커스도 그대로다. 버튼이 사라지는 경우(성공·권한 없음 확정)에만, 그사이 사용자가 다른 곳으로
    // 옮기지 않았을 때 패널로 옮긴다. 다른 행 승인·거부의 무효화로 취소된(pending) 결과는 새 로딩이 이어지므로 옮기지 않는다.
    const buttonGone = result.isSuccess || (result.isError && isForbiddenError(result.error));
    // 버튼에 남았거나, 사라진 버튼 자리에서 body·본문 main 으로 떨어졌으면(isFocusLost, WD-968) 잃은 것으로 본다
    const focusLost = document.activeElement === button || isFocusLost();
    if (buttonGone && focusLost) liveRef.current?.focus();
  };
  let body;
  if (isLoading && !retrying) {
    body = <span className="text-muted-foreground text-sm">근거 불러오는 중...</span>;
  } else if (!retrying && isError && !data && isForbiddenError(error)) {
    body = <span className="text-muted-foreground text-sm">원문 근거를 볼 권한이 없습니다.</span>;
  } else if (retrying || (isError && !data)) {
    body = (
      <div className="flex items-center gap-2 text-sm">
        <span className="text-destructive">원문 근거를 불러오지 못했습니다.</span>
        {/* 행마다 반복되는 버튼이라 접근 이름에 대상(「원문 근거」)을 숨김 글자로 붙인다 — 보이는 글자가 이름에 그대로 들어간다(WCAG 2.5.3). */}
        <PendingButton pending={retrying} variant="outline" size="sm" onClick={(e) => void retry(e.currentTarget)}>
          <span className="sr-only">원문 근거 </span>
          {retrying ? '불러오는 중…' : '다시 시도'}
        </PendingButton>
      </div>
    );
  } else if (!data || data.length === 0) {
    body = <span className="text-muted-foreground text-sm">이 항목에는 연결된 원문 근거가 없습니다.</span>;
  } else {
    body = (
      <div className="space-y-2">
        {data.map((c) => (
          <div key={c.chunkId} className="text-sm">
            <span className="text-muted-foreground text-xs">청크 #{c.chunkId}</span>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{c.content}</p>
          </div>
        ))}
      </div>
    );
  }
  // 조용한 백그라운드 재조회(근거가 이미 보이는 중)에는 busy 를 켜지 않는다 — 처음 로딩·실패 화면의 재시도 중만.
  return (
    // tabIndex=-1: Tab 순서는 그대로 두고 재시도 뒤 포커스를 받을 수 있게 한다(위 retry).
    <div
      ref={liveRef}
      tabIndex={-1}
      // 고대비 초점 복귀 지점 표지 — 이유는 index.css 참조(WD-949)
      data-focus-return
      aria-live="polite"
      aria-busy={isLoading || retrying}
      className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      data-testid={`review-evidence-live-${id}`}
    >
      {body}
    </div>
  );
}
