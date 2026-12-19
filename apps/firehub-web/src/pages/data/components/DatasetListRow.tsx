import { BarChart3, Download, Eye, Star, Trash2 } from 'lucide-react';
import { memo, type MouseEvent } from 'react';

import { TruncatedLink } from '../../../components/TruncatedLink';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { SecurityLevelBadge } from '../../../components/ui/SecurityLevelBadge';
import { TableCell, TableRow } from '../../../components/ui/table';
import { TruncatedText } from '../../../components/ui/truncated-text';
import {
  describeOriginType,
  describeStorageType,
  formatDateOnly,
  formatDateTimeMinute,
  type TypeLabelInfo,
} from '../../../lib/formatters';
import { rowClickProps } from '../../../lib/row-click';
import { cn } from '../../../lib/utils';
import type { DatasetResponse } from '../../../types/dataset';
import { DatasetDeleteConfirmDialog } from './DatasetDeleteConfirmDialog';

/** 이름 옆 상태 배지 — 상태별 문구·색 (NONE 은 배지 없음) */
const STATUS_BADGES: Partial<Record<DatasetResponse['status'], { label: string; variant: 'success' | 'destructive' }>> = {
  CERTIFIED: { label: '✓ Certified', variant: 'success' },
  DEPRECATED: { label: 'Deprecated', variant: 'destructive' },
};

/**
 * 유형 칸 배지 (WD-650)
 * - 알려진 유형은 짧은 한글 라벨(「테이블」·「원본」 등)이라 잘리지 않게 그대로 둔다(WD-517: 짧은 값은 자르지 않는다).
 * - 알 수 없는 유형(서버 enum 원본)만 줄어들며 TruncatedText 로 말줄임·title(WD-658).
 */
function DatasetTypeBadge({ info: { label, known }, className }: { info: TypeLabelInfo; className: string }) {
  return (
    <Badge className={cn('border-0', !known && 'min-w-0 shrink', className)}>
      {known ? label : <TruncatedText value={label} className="min-w-0" />}
    </Badge>
  );
}

/**
 * 데이터셋 목록 한 행의 props (WD-1394)
 * 페이지 상태(모달·필터)를 직접 보지 않고 값·콜백만 받아, 행이 페이지 재렌더와 분리될 수 있게 한다.
 */
export interface DatasetListRowProps {
  dataset: DatasetResponse;
  canDelete: boolean;
  onOpen: (id: number) => void;
  onToggleFavorite: (e: MouseEvent, id: number, name: string, isFavorite: boolean) => void;
  onPreview: (id: number, name: string) => void;
  onProfile: (id: number) => void;
  onExport: (id: number, name: string) => void;
  onDelete: (id: number, name: string) => void;
  /** 가상화 중 전체 목록 안 위치(0부터) — aria-rowindex·data-index 에 쓴다. 가상화하지 않으면 비워 지금과 같은 DOM 을 둔다(WD-1415) */
  windowIndex?: number;
  /** 가상화 중 실제 행 높이를 재는 ref 콜백(참조가 바뀌지 않아 memo 를 깨지 않는다, WD-1415) */
  measureRow?: (el: Element | null) => void;
}

/**
 * 데이터셋 목록 한 행 (WD-1394)
 * DatasetListPage 의 행 JSX 를 동작·마크업 그대로 옮긴 컴포넌트.
 * memo 로 감싸 dataset 참조·canDelete·콜백이 그대로면 건너뛴다 — 페이지의 모달·필터 같은 상태 변경이 100행을 다시 그리지 않게(WD-1394).
 * 그래서 페이지는 안정된 콜백을 넘겨야 한다(id·name 인자를 받는 useCallback).
 */
export const DatasetListRow = memo(function DatasetListRow({
  dataset,
  canDelete,
  onOpen,
  onToggleFavorite,
  onPreview,
  onProfile,
  onExport,
  onDelete,
  windowIndex,
  measureRow,
}: DatasetListRowProps) {
  const statusBadge = STATUS_BADGES[dataset.status];
  return (
    <TableRow
      // WD-1415: 가상화 중에만 행 번호(헤더 줄이 1이라 +2)·실제 높이 측정을 붙인다
      data-index={windowIndex}
      aria-rowindex={windowIndex === undefined ? undefined : windowIndex + 2}
      ref={measureRow}
      className="row-hover cursor-pointer hover:bg-muted/50 transition-colors group relative"
      // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290).
      // 같은 탭 이동은 페이지가 넘긴 onOpen 으로 해 memo 행의 콜백 참조를 그대로 둔다(WD-1394)
      {...rowClickProps(`/data/datasets/${dataset.id}`, () => onOpen(dataset.id))}
    >
      {/* Favorite star */}
      {/* 칸 여백의 가운데 클릭(auxclick)도 행까지 올라가 새 탭이 열리지 않도록 click 과 함께 막는다(WD-1290) */}
      <TableCell
        onClick={(e) => e.stopPropagation()}
        onAuxClick={(e) => e.stopPropagation()}
        className="pr-0"
      >
        <button
          type="button"
          // WD-880: 최소 클릭 대상 32×32 — p-2(아이콘 16 + 16 = 32)로 상자를 넓히고 -m-1 로 레이아웃 차지는 기존(24)과 같게 유지해 행 높이가 변하지 않는다
          className="-m-1 p-2 rounded hover:bg-muted transition-colors"
          // WD-1649: 행마다 같은 「즐겨찾기 추가/해제」면 스크린리더가 행을 구분할 수 없어 데이터셋 이름을 앞에 붙인다
          aria-label={`${dataset.name} ${dataset.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}`}
          onClick={(e) => onToggleFavorite(e, dataset.id, dataset.name, dataset.isFavorite)}
        >
          <Star
            className={`h-4 w-4 transition-colors ${
              dataset.isFavorite
                ? 'fill-yellow-400 text-yellow-400'
                : 'text-muted-foreground hover:text-yellow-400'
            }`}
          />
        </button>
      </TableCell>

      {/* 이름 칸 — WD-658: 안쪽 w-0 min-w-full 로 고유 폭 0(td max-width 는 자동 레이아웃에서 정의되지 않음), 남는 폭을 다 쓰고 넘치면 말줄임. 22rem 상한 */}
      <TableCell className="font-medium">
        <div className="w-0 min-w-full">
          <div className="flex items-center gap-2 flex-wrap max-w-[22rem]">
            <TruncatedLink to={`/data/datasets/${dataset.id}`} value={dataset.name} className="min-w-0" />
            {statusBadge && (
              // 고정 문구라 title 없이 칸 폭에서만 말줄임 — 좁은 칸에서 옆 칸으로 넘치지 않게(WD-658)
              <Badge variant={statusBadge.variant} className="block max-w-full min-w-0 truncate text-xs">
                {statusBadge.label}
              </Badge>
            )}
          </div>
        </div>
      </TableCell>

      {/* Security level column — 등급이 비어 오면(생성 직후 등) 빈 칸.
          WD-650: 등급 이름은 관리자가 정해 길이 제한이 없다 — 선언 폭(6.25rem, --k 에 포함) − 칸 여백으로 배지 상한을 두고 말줄임(전체는 title) */}
      <TableCell>
        {dataset.securityLevel && (
          <SecurityLevelBadge level={dataset.securityLevel} truncate className="max-w-[5.25rem]" />
        )}
      </TableCell>

      {/* 태그 칸 — WD-658: 상한 = 바닥 4rem(--k 안) + R × 0.35(최대 12rem). w-max 로 한 줄 폭(상한까지)을 받아 세로로 쌓이지 않는다. data-long-value-cap 은 E2E 표식 */}
      <TableCell>
        <div
          data-long-value-cap
          className="flex w-max max-w-[max(4rem,min(12rem,calc(4rem_+_(100cqw_-_var(--k))_*_0.35)))] items-center gap-1 flex-wrap"
        >
          {(dataset.tags || []).slice(0, 3).map((tag) => (
            <Badge key={tag} variant="secondary" className="max-w-full text-xs">
              <TruncatedText value={tag} className="min-w-0" />
            </Badge>
          ))}
          {(dataset.tags || []).length > 3 && (
            <Badge variant="secondary" className="text-xs">
              +{dataset.tags.length - 3}
            </Badge>
          )}
        </div>
      </TableCell>

      {/* 저장 방식 + 출처를 두 배지로 분리 표시.
          WD-650: 선언 폭(7rem, --k 에 포함) − 칸 여백으로 상한을 둔다. 가장 넓은 「테이블」+「원본」(약 88px)은 그대로 들어가고,
          알 수 없는 유형(원본 enum)만 이 안에서 말줄임된다. */}
      <TableCell>
        <div className="flex max-w-[6rem] gap-1">
          <DatasetTypeBadge
            info={describeStorageType(dataset.storageType)}
            className="bg-secondary text-secondary-foreground"
          />
          <DatasetTypeBadge info={describeOriginType(dataset.originType)} className="bg-primary/10 text-primary" />
        </div>
      </TableCell>
      {/* 카테고리 — WD-634: 선언 폭(6rem, --k 에 포함) 안에서 말줄임 */}
      <TableCell>
        <TruncatedText value={dataset.category?.name} className="max-w-[5rem]" />
      </TableCell>
      <TableCell className="tabular-nums" title={formatDateTimeMinute(dataset.createdAt)}>
        {formatDateOnly(dataset.createdAt)}
      </TableCell>
      <TableCell>
        {/* WD-1581: 호버 툴바를 띄우지(absolute) 않고 작업 칸(폭 9.75rem) 안의 flex 흐름에 둔다.
            떠 있던 때(WD-1117)는 툴바가 칸 밖으로 나가 생성일 칸을 덮었다. 흐름 배치면 버튼 수(권한·내보내기 가능 여부)와
            무관하게 항상 칸 안, 오른쪽 끝에 놓이고 서로 겹치지 않는다. 행 높이는 버튼 32px 로 그대로다. */}
        <div className="flex items-center justify-end gap-1">
          {/* 행 작업 버튼 — 마우스를 올리거나 키보드 포커스가 안에 들어오면 보인다(WD-412: Tab 으로 와도 보이지 않던 문제) */}
          {/* WD-880: 아래 버튼들은 최소 클릭 대상 32×32(size="icon-sm"). 보임만 opacity 로 바꿔 자리는 늘 차지한다 */}
          <div className="flex gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <Button
              variant="ghost"
              size="icon-sm"
              title="미리보기"
              // WD-1647: 행마다 같은 「미리보기」·「프로파일」·「내보내기」면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다(아래 두 버튼도 같다, title 은 짧은 동사 그대로)
              aria-label={`${dataset.name} 미리보기`}
              onClick={(e) => {
                e.stopPropagation();
                onPreview(dataset.id, dataset.name);
              }}
            >
              <Eye size={14} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              title="프로파일"
              aria-label={`${dataset.name} 프로파일`}
              onClick={(e) => {
                e.stopPropagation();
                onProfile(dataset.id);
              }}
            >
              <BarChart3 size={14} />
            </Button>
            {/* 보조 다운로드 아이콘은 조회자 기준 내보내기 불가면 숨긴다(S4, 스펙 §5-4) — true 일 때만(fail-closed) */}
            {dataset.exportAllowed === true && (
              <Button
                variant="ghost"
                size="icon-sm"
                title="내보내기"
                aria-label={`${dataset.name} 내보내기`}
                onClick={(e) => {
                  // refs #95: navigate 가 아닌 ExportDialog 오픈 — 라벨/아이콘과 동작 일치
                  e.stopPropagation();
                  onExport(dataset.id, dataset.name);
                }}
              >
                <Download size={14} />
              </Button>
            )}
          </div>

          {/* Delete button — 창을 열면 이 데이터셋을 쓰는 곳(파이프라인·대시보드 등)을 먼저 보여 준다(WD-143).
              삭제 권한(dataset:delete)이 있을 때만 보인다(WD-144). */}
          {canDelete && (
            <DatasetDeleteConfirmDialog
              datasetId={dataset.id}
              itemName={dataset.name}
              onConfirm={() => onDelete(dataset.id, dataset.name)}
              trigger={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  // WD-1639: 행마다 같은 「삭제」면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다
                  aria-label={`${dataset.name} 삭제`}
                  onClick={(e) => e.stopPropagation()}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              }
            />
          )}
        </div>
      </TableCell>
    </TableRow>
  );
});
