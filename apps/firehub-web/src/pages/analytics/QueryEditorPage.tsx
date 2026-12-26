import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, historyKeymap } from '@codemirror/commands';
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  FileCode2,
  Loader2,
  Play,
  Save,
} from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo,useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { InlineBanner } from '@/components/ui/inline-banner';

import { analyticsApi } from '../../api/analytics';
import { exportsApi } from '../../api/exports';
import { SharedReadOnlyNotice } from '../../components/analytics/SharedReadOnlyNotice';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { DetailPageTitle } from '../../components/PageTitleSync';
import { PendingButton } from '../../components/PendingButton';
import { ResourceEntryFailure } from '../../components/ResourceEntryFailure';
import { TruncatedTitle } from '../../components/TruncatedTitle';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { ExportBlockedTooltip } from '../../components/ui/ExportBlockedTooltip';
import { FormField } from '../../components/ui/form-field';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import {
  hasFolder,
  SAVED_QUERY_LIST_KEY,
  useCloneSavedQuery,
  useCreateSavedQuery,
  useExecuteAnalyticsQuery,
  useQueryFolders,
  useSavedQuery,
  useSchemaInfo,
  useUpdateSavedQuery,
} from '../../hooks/queries/useAnalytics';
import { useInvalidateListsOnEntryNotFound } from '../../hooks/queries/useInvalidateListsOnEntryNotFound';
import { useRefetchErrorToast } from '../../hooks/queries/useRefetchErrorToast';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useIsOwner } from '../../hooks/useIsOwner';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useRouteRemount } from '../../hooks/useRouteRemount';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { extractApiError, handleApiError, handleApiErrorAsync, isDuplicateName, isEditConflict, isNotFoundError, isUserSwitchedError } from '../../lib/api-error';
import { readableOneDark } from '../../lib/codemirror-contrast';
import { externallySyncedHistory, isExternalSync, replaceDocFromOutside, toLf } from '../../lib/codemirror-external-sync';
import { editorFocusRing } from '../../lib/codemirror-focus';
import { downloadBlob, filenameFromContentDisposition, localDateStamp } from '../../lib/download';
import { ignoreEnterRepeat } from '../../lib/ignoreEnterRepeat';
import { parseRouteId } from '../../lib/route-id';
import { sqlRunShortcut } from '../../lib/sql-run-shortcut';
import { RUN_SHORTCUT_LABEL } from '../../lib/sql-run-shortcut-label';
import { CELL_MAX_PX, CELL_PAD_PX, cellText, cellWidth, ROW_ESTIMATE_PX, WIDTH_SCAN_LIMIT } from '../../lib/table-cell-width';
import { hasVisibleText } from '../../lib/text-rules';
import { cn } from '../../lib/utils';
import { MAX_DESCRIPTION_LENGTH } from '../../lib/validations/description';
import { hiddenSafeVirtualOptions } from '../../lib/virtual-row-measure';
import type { AnalyticsQueryResult, SavedQuery, SchemaInfo } from '../../types/analytics';
import type { ExportFormat } from '../../types/export';
import { FolderCombobox } from './components/FolderCombobox';
import { qualifiedName } from './components/schema-explorer-utils';
import { SchemaExplorer } from './components/SchemaExplorer';
import { describeQueryResult } from './query-result-summary';

// ============================================================
// Inline SQL Editor with schema-aware autocomplete
// ============================================================

/**
 * CodeMirror SQL 방언 선택 — MySQL 은 백틱·MySQL 키워드를 쓰고,
 * Tibero 를 포함한 그 밖은 기존처럼 PostgreSQL 방언을 유지한다(Tibero 동작 불변).
 */
function codeMirrorDialect(dialect?: SchemaInfo['dialect']) {
  return dialect === 'MYSQL' ? MySQL : PostgreSQL;
}

interface AnalyticsSqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  onExecute: () => void;
  schema: Record<string, string[]>;
  /** 테넌트 저장소 방언 — 스키마 응답이 늦게 와도 반영되도록 언어 확장을 다시 설정한다 */
  dialect?: SchemaInfo['dialect'];
  onViewReady?: (view: EditorView | null) => void;
}

function AnalyticsSqlEditor({
  value,
  onChange,
  onExecute,
  schema,
  dialect,
  onViewReady,
}: AnalyticsSqlEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // 방언·스키마는 스키마 응답이 편집기 생성 뒤에 도착할 수 있어 Compartment 로 갈아 끼운다
  const languageCompartmentRef = useRef(new Compartment());
  // 편집기에 마지막으로 적용한 방언·스키마 — 마운트 직후 같은 값으로 다시 reconfigure 하는 불필요한 디스패치를 건너뛴다
  const appliedLanguageRef = useRef<{
    dialect?: SchemaInfo['dialect'];
    schema: Record<string, string[]>;
  } | null>(null);
  const onChangeRef = useRef(onChange);
  const onExecuteRef = useRef(onExecute);
  const onViewReadyRef = useRef(onViewReady);

  onChangeRef.current = onChange;
  onExecuteRef.current = onExecute;
  onViewReadyRef.current = onViewReady;

  useEffect(() => {
    if (!containerRef.current) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        languageCompartmentRef.current.of(sql({ dialect: codeMirrorDialect(dialect), schema })),
        // WD-1558: oneDark 주석 색 대비 보정 포함
        readableOneDark,
        externallySyncedHistory,
        autocompletion(),
        // WD-420: 실제 입력 요소(.cm-content, role=textbox)에 이름이 없어 스크린리더가 「편집 가능한 텍스트」로만 읽는다.
        EditorView.contentAttributes.of({ 'aria-label': 'SQL 쿼리 편집' }),
        // 실행 단축키 — 기본 키맵보다 우선해야 Mod-Enter 가 빈 줄 대신 실행된다(WD-87)
        sqlRunShortcut(() => onExecuteRef.current()),
        keymap.of([
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          // 부모의 값을 넣은 변경은 사용자 편집이 아니다(WD-1761)
          if (update.docChanged && !isExternalSync(update)) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        EditorView.theme({
          '&': {
            fontSize: '13px',
            border: '1px solid var(--border)',
            borderRadius: '6px',
            cursor: 'text',
          },
          '.cm-editor': {
            minHeight: '200px',
            maxHeight: '350px',
          },
          '.cm-scroller': {
            overflow: 'auto',
            minHeight: '200px',
            maxHeight: '350px',
          },
          '.cm-content': {
            minHeight: '190px',
          },
        }),
        // WD-1591: 기본 1px 점선 대신 3px --ring 초점 링
        editorFocusRing,
      ],
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;
    appliedLanguageRef.current = { dialect, schema };
    onViewReadyRef.current?.(view);

    return () => {
      onViewReadyRef.current?.(null);
      view.destroy();
      viewRef.current = null;
      appliedLanguageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 방언·스키마가 바뀌면(스키마 응답 도착 등) 언어 확장만 교체한다
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const applied = appliedLanguageRef.current;
    // 마운트 때 이미 이 값으로 만들었으면 건너뛴다
    if (applied && applied.dialect === dialect && applied.schema === schema) return;
    appliedLanguageRef.current = { dialect, schema };
    view.dispatch({
      effects: languageCompartmentRef.current.reconfigure(
        sql({ dialect: codeMirrorDialect(dialect), schema }),
      ),
    });
  }, [dialect, schema]);

  // 부모의 value 를 편집기에 맞춘다. 저장본 반영은 applySavedQuery 가 바로 넣고, 여기는 편집기가 아직 없었던 때 등의 대비다
  useEffect(() => {
    const view = viewRef.current;
    if (view) replaceDocFromOutside(view, value);
  }, [value]);

  return <div ref={containerRef} />;
}

// ============================================================
// Result Table
// ============================================================

/**
 * 결과 표(성공 갈래) — 보이는 행만 그린다(WD-1283).
 * 최대 1000행을 모두 DOM 에 그리면 결과 도착·스크롤에서 긴 작업이 생겨 @tanstack/react-virtual 로 행을 가상화한다.
 * 위·아래 spacer tr 로 전체 높이를 유지해 sticky 머리·320px 스크롤 상자 배치는 그대로다(DatasetDataTab 과 같은 관례).
 * 훅은 조건부로 부를 수 없어 ResultTable 의 오류·빈 결과 분기 뒤 이 컴포넌트로 분리했다.
 */
function VirtualResultTable({ result }: { result: AnalyticsQueryResult }) {
  const { columns, rows, exactValues } = result;
  const scrollRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: 10,
    ...hiddenSafeVirtualOptions, // 본문이 숨은 동안의 0 크기를 재지 않는다(WD-1786)
  });

  // 열 폭 고정: 전체 행의 칸 문자열 길이로 열마다 min-width 를 잡아, 보이는 행이 바뀌어도(아래쪽 긴 값이 나타나도) 열이 흔들리지 않게 한다.
  // result 가 바뀔 때 한 번만 계산한다. 칸 내용은 200px 상한 그대로.
  const colMinWidths = useMemo(
    () =>
      columns.map((col) => {
        let max = 0;
        rows.forEach((row, i) => {
          const w = cellWidth(row[col], exactValues?.[i]?.[col], WIDTH_SCAN_LIMIT);
          if (w > max) max = w;
        });
        // th 는 text-xs(12px), td 는 text-sm(14px) 라 th 의 ch 는 td 글자보다 작다 — 14/12 를 곱해 td 글자 기준 폭으로 맞춘다(WD-1283).
        return `min(calc(${max}ch * 14 / 12 + ${CELL_PAD_PX}px), ${CELL_MAX_PX}px)`;
      }),
    [columns, rows, exactValues],
  );

  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  const topPad = virtualItems[0]?.start ?? 0;
  const lastItem = virtualItems.at(-1);
  const bottomPad = lastItem ? totalSize - lastItem.end : 0;

  return (
    /* scroll-pt-10: sticky thead 뒤로 행이 숨지 않도록.
       WD-1547: 가로·세로로 스크롤되는 상자는 키보드로도 닿아야 한다(WCAG 2.1.1) — Tab 으로 포커스를 받고(tabIndex=0)
       화살표로 스크롤한다. 포커스를 받는 스크롤 영역은 이름이 있어야 하므로 role=region + aria-label 을 준다(WD-416 관례). */
    <div
      ref={scrollRef}
      tabIndex={0}
      role="region"
      aria-label="결과 표"
      className="rounded-md border overflow-auto overscroll-contain scroll-pt-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      style={{ maxHeight: 320 }}
    >
      <table className="w-full text-sm border-collapse" aria-rowcount={rows.length + 1}>
        <thead className="sticky top-0 bg-muted/80 backdrop-blur-sm">
          <tr aria-rowindex={1}>
            {columns.map((col, c) => (
              <th
                key={col}
                className="px-3 py-2 text-left font-semibold whitespace-nowrap border-b text-xs"
                style={{ minWidth: colMinWidths[c] }}
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {topPad > 0 && (
            <tr aria-hidden="true">
              <td colSpan={columns.length} style={{ height: topPad, padding: 0 }} />
            </tr>
          )}
          {virtualItems.map((vr) => {
            const row = rows[vr.index];
            // 이 행에서 브라우저 double 로 깎이는 칸의 서버 원문(WD-105). 가상 인덱스 = 원래 행 인덱스.
            const exactRow = exactValues?.[vr.index];
            return (
              <tr
                key={vr.key}
                data-index={vr.index}
                aria-rowindex={vr.index + 2}
                ref={rowVirtualizer.measureElement}
                className="hover:bg-muted/40 transition-colors"
              >
                {columns.map((col) => {
                  const text = cellText(row[col], exactRow?.[col]);
                  return (
                    <td
                      key={col}
                      className="px-3 py-1.5 border-b whitespace-nowrap max-w-[200px] truncate"
                      title={text}
                    >
                      {text === undefined ? (
                        // null 값은 시각적으로 구분되는 dash로 표시 (빈 셀과 달리 null임을 명시)
                        <span className="text-muted-foreground italic text-xs select-none">-</span>
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {bottomPad > 0 && (
            <tr aria-hidden="true">
              <td colSpan={columns.length} style={{ height: bottomPad, padding: 0 }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

interface ResultTableProps {
  result: AnalyticsQueryResult;
  /** 실행 번호 — 오류 패널의 key 로만 쓴다. 같은 오류로 다시 실행해도 alert 가 새로 붙어 다시 읽히게 한다(WD-1264). */
  runSeq: number;
}

// WD-1075: SQL 입력(부모 상태)마다 큰 결과 표를 다시 그리지 않도록 memo — result 참조가 같으면 건너뛴다.
const ResultTable = memo(function ResultTable({ result, runSeq }: ResultTableProps) {
  if (result.error) {
    return (
      // role="alert": 오류 패널은 실행 뒤 새로 붙는 요소라 스크린리더가 포커스 이동 없이 바로 읽는다(WD-1264, WidgetErrorBox 와 같은 수준).
      // key={runSeq}: 같은 오류로 다시 실행해도 오류 패널을 새로 붙여 다시 읽히게 한다(성공 표도 아래에서 key={runSeq} 로 실행마다 새로 그린다 — WD-1283).
      <div key={runSeq} role="alert" className="rounded-md border border-destructive/50 bg-destructive/10 p-4">
        <p className="text-sm font-medium text-destructive">쿼리 오류</p>
        <p className="text-sm text-destructive/80 mt-1 font-mono whitespace-pre-wrap">
          {result.error}
        </p>
      </div>
    );
  }

  // WD-1190: 컬럼이 없거나, SELECT 인데 0행이면 헤더만 있는 빈 표 대신 빈 상태 안내를 보인다.
  // 서버는 0행이어도 컬럼명을 내려주므로 columns.length 만으로는 걸러지지 않는다.
  if (result.columns.length === 0 || (result.queryType === 'SELECT' && result.rows.length === 0)) {
    return (
      <div className="rounded-md border p-4 text-center text-sm text-muted-foreground">
        {result.queryType === 'SELECT'
          ? '결과가 없습니다.'
          : `${result.affectedRows}개 행이 처리되었습니다. (${result.executionTimeMs}ms)`}
      </div>
    );
  }

  // key={runSeq}: 실행마다 가상 표를 새로 마운트해 스크롤이 맨 위에서 시작한다(effect 로 되돌리면 한 프레임 빈 화면이 생긴다, WD-1283).
  return <VirtualResultTable key={runSeq} result={result} />;
});

// ============================================================
// Save Dialog
// ============================================================

interface SaveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  onNameChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  folder: string;
  onFolderChange: (v: string) => void;
  isShared: boolean;
  onIsSharedChange: (v: boolean) => void;
  folders: string[];
  onSave: () => void;
  isSaving: boolean;
  isEdit: boolean;
  /** 저장 시 발생한 오류 메시지 — 다이얼로그 내 인라인 표시용 */
  error?: string | null;
  /** 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보인다 */
  nameError?: string | null;
  /** 저장 오류가 새로 생길 때마다 올라가는 번호 — alert 노드의 key 로 써서 같은 문구여도 스크린리더가 다시 읽게 한다(WD-1370) */
  errorSeq?: number;
}

function SaveDialog({
  open,
  onOpenChange,
  name,
  onNameChange,
  description,
  onDescriptionChange,
  folder,
  onFolderChange,
  isShared,
  onIsSharedChange,
  folders,
  onSave,
  isSaving,
  isEdit,
  error,
  nameError,
  errorSeq,
}: SaveDialogProps) {
  // 버튼을 끄는 규칙과 안내를 보이는 규칙이 어긋나지 않게 한 값으로 쓴다(WD-828).
  const nameMissing = !hasVisibleText(name);
  // 이름이 비어 만들기·저장 버튼이 꺼진 이유를 이름 칸 아래에 알린다. FormField 는 오류와 안내를 함께 그리므로
  // 중복 오류(WD-824)가 보이면 안내를 빼서 한 번에 한 메시지만 둔다.
  const nameHint =
    nameMissing && !nameError
      ? `이름을 입력하면 ${isEdit ? '저장할' : '만들'} 수 있습니다.`
      : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          {/* 새 쿼리 창은 제출 버튼 「만들기」·WD-516 표와 같은 동사(「새 X」·「만듭니다」)로 맞춘다(WD-1357) */}
          <DialogTitle>{isEdit ? '쿼리 수정' : '새 쿼리'}</DialogTitle>
          <DialogDescription className="sr-only">
            {isEdit ? '쿼리 설정을 수정하여 저장합니다.' : '쿼리 이름과 설정을 입력하여 만듭니다.'}
          </DialogDescription>
        </DialogHeader>
        {/* 저장 실패 오류 메시지 인라인 표시 — 사용자가 다이얼로그 내에서 원인을 즉시 인지하도록 (이슈 #195) */}
        {/* WD-1370: 다이얼로그 안에서 포커스 이동 없이 새로 붙는 오류라 role="alert" 로 스크린리더가 즉시 읽게 한다.
            이름 칸 오류는 FormField 가 이미 alert 이므로 여기서는 저장 오류 한 줄만 alert 로 둔다 */}
        {error && (
          <p key={errorSeq} role="alert" className="text-sm text-destructive -mt-2">{error}</p>
        )}
        <div className="space-y-4 py-2">
          {/* WD-828: 이름이 비면 만들기·저장 버튼이 꺼지는데 이유가 안 보였다. FormField 가 안내(hint)를 칸 아래에 보이고
              aria-describedby 로 잇는다(WD-809·812 와 같은 방식). 중복 409 오류(WD-824)가 있으면 오류만 보인다.
              오류 id `query-name-error`·role=alert·aria-invalid 는 FormField 가 같은 규칙으로 잇는다. */}
          <FormField
            label="이름"
            htmlFor="query-name"
            // 같은 다이얼로그의 설명·폴더 칸과 라벨-입력 간격(space-y-1.5)을 맞춘다
            className="space-y-1.5"
            required
            error={nameError ?? undefined}
            hint={nameHint}
          >
            <Input
              id="query-name"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="쿼리 이름을 입력하세요"
              maxLength={200}
            />
          </FormField>
          <div className="space-y-1.5">
            <Label htmlFor="query-description">설명</Label>
            <Input
              id="query-description"
              value={description}
              onChange={(e) => onDescriptionChange(e.target.value)}
              placeholder="선택사항"
              maxLength={MAX_DESCRIPTION_LENGTH}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="query-folder">폴더</Label>
            {/* WD-1517: 기존 폴더만 고르던 Select 대신, 검색·새 폴더 이름 직접 입력이 되는 콤보박스 */}
            <FolderCombobox id="query-folder" value={folder} onChange={onFolderChange} folders={folders} />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="query-shared" className="cursor-pointer">
              공유 쿼리
            </Label>
            <Switch
              id="query-shared"
              checked={isShared}
              onCheckedChange={onIsSharedChange}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          {/* (WD-1977) 저장 중 잠금은 pending(aria-disabled) — disabled 면 누른 버튼의 초점이 body 로 떨어져 실패 뒤에도 안 돌아온다. */}
          <PendingButton onClick={onSave} onKeyDown={ignoreEnterRepeat} pending={isSaving} disabled={nameMissing}>
            {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
            {isEdit ? '저장' : '만들기'}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// QueryEditorPage
// ============================================================

/**
 * 실행 기록(runId) 없는 결과의 내보내기 안내 — 애드혹·저장 쿼리 실행 모두 서버가 실행 기록을 남기지만(code-review 4), 구버전 응답 등
 * runId 가 없으면 서버로 보낼 근거가 없다. 서버 404(QUERY_RUN_NOT_FOUND) 문구와 같은 흐름으로 다시 실행을 안내한다.
 */
/** 휴대폰 폭(Tailwind md 미만) — 테이블 목록을 접은 채로 시작하고 편집기 위에 쌓는 기준(WD-326) */
const NARROW_MQ = '(max-width: 767px)';

const QUERY_RUN_MISSING_MESSAGE = '실행 기록이 없습니다. 쿼리를 다시 실행한 뒤 내보내세요.';

/**
 * 실행 실패를 결과 영역에 남길 오류 결과로 바꾼다(WD-1189) — 토스트는 4초면 없어져 실패 흔적이 없고,
 * 이전 실행 결과를 그대로 두면 방금 실행한 SQL 의 결과로 오인된다. HTTP 200 + error 로 오는 오류와
 * 403 거부가 같은 자리(「쿼리 오류」 패널)에 같은 형태로 보이게 ResultTable 의 result.error 갈래를 그대로 쓴다.
 */
function executionFailureResult(error: unknown, fallback: string): AnalyticsQueryResult {
  return {
    queryType: 'SELECT',
    columns: [],
    rows: [],
    affectedRows: 0,
    executionTimeMs: 0,
    totalRows: 0,
    truncated: false,
    error: extractApiError(error, fallback),
  };
}

/** 서버 쿼리를 저장 창의 입력값으로 옮긴다 */
function toSaveForm(query: SavedQuery) {
  return {
    name: query.name,
    description: query.description ?? '',
    // WD-889: 옛 공백 폴더("  ")는 고를 항목이 없어 폴더 칸이 빈 채로 보이므로 「폴더 없음」('')으로 읽는다
    folder: hasFolder(query.folder) ? query.folder : '',
    isShared: query.isShared,
  };
}

/**
 * 쿼리 편집 화면 — 다른 쿼리로 옮기면 본문을 다시 마운트해 앞 쿼리의 편집·충돌 창·늦은 응답을 이어받지 않는다(WD-1746).
 * 본문은 `?sql=` 을 첫 마운트에만 읽으므로, 그 값이 바뀌어도 다시 마운트해 새 SQL 을 보인다(WD-1761, 차트 빌더와 같은 방식).
 * 새 쿼리 저장·복제 직후의 이동은 같은 작업의 연속이라 keepFor 로 예외를 둔다(실행 결과 유지, useRouteRemount 참고).
 */
export default function QueryEditorPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { key, keepFor } = useRouteRemount(`${id ?? 'new'}|${searchParams.get('sql') ?? ''}`, id);
  return <QueryEditorContent key={key} onCreated={keepFor} />;
}

function QueryEditorContent({ onCreated }: { onCreated: (id: number) => void }) {
  // 응답을 기다린 뒤 화면을 떠났는지 판정한다(WD-1746)
  const isMounted = useIsMounted();
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();

  // 이슈 #569: 쿼리 목록에서 "실행" 클릭 시 navigate(..., { state: { executionResult } })로
  // 전달된 실행 결과. 있으면 편집기 진입 시 재실행 없이 바로 결과 패널을 렌더링한다.
  const navigationExecutionResult =
    (location.state as { executionResult?: AnalyticsQueryResult } | null)?.executionResult ?? null;

  // 주소 id 는 숫자만 받는다(WD-434) — parseInt 는 'abc' 를 NaN(새 쿼리로), '15abc' 를 15(다른 쿼리)로 읽었다
  const queryId = parseRouteId(id);
  const isInvalidId = queryId === null;
  const isNew = id === undefined;

  // URL params for "open from DatasetDataTab"
  // WD-1571: searchParams.get 은 이미 퍼센트 디코드한 값이다. 여기서 decodeURIComponent 를 또 하면
  // SQL 의 리터럴 %(LIKE '%seoul%')가 URIError 로 화면을 깨고 '%20' 같은 글자가 바뀌므로 그대로 쓴다.
  const initialSql = searchParams.get('sql') ?? '';

  const [sql, setSql] = useState(initialSql);
  const [result, setResult] = useState<AnalyticsQueryResult | null>(navigationExecutionResult);
  // 화면의 결과를 만든 SQL — 실행할 때마다 기록한다(WD-1331). 목록 「실행」 결과는 저장본 로드 시 저장 SQL 로 채운다. null 은 결과 없음/저장본 로드 전.
  const [lastExecutedSql, setLastExecutedSql] = useState<string | null>(null);
  // 마지막 실행 시각(epoch ms) — 이전 실행 결과 안내 배너에 함께 표시한다(WD-1535). 실행 성공·실패 어느 갈래에서든 갱신하며, null 은 아직 실행한 적 없음.
  const [lastExecutedAt, setLastExecutedAt] = useState<number | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  // 저장 다이얼로그 내 인라인 오류 메시지 상태 (이슈 #195)
  const [saveError, setSaveError] = useState<string | null>(null);
  // 저장 오류가 새로 생길 때마다 올린다 — 같은 문구가 되풀이돼도 alert 노드를 새로 만들어 다시 읽히게 한다(WD-1370)
  const [saveErrorSeq, setSaveErrorSeq] = useState(0);
  // 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보이고 이름을 고치면 사라진다. saveError(창 위 한 줄)와 따로 둔다
  const [nameError, setNameError] = useState<string | null>(null);
  const [saveForm, setSaveForm] = useState({
    name: '',
    description: '',
    folder: '',
    isShared: false,
  });
  const editorViewRef = useRef<EditorView | null>(null);

  // 테이블 목록 패널(WD-326) — 휴대폰 폭(md 미만)에서는 접은 채로 시작한다. 펼쳐 둔 채 시작하면 고정 폭 패널이
  // SQL 편집기·결과를 100px 남짓으로 눌러 아무것도 읽을 수 없다. 사용자가 한 번 접거나 펼치면 그 선택을 따른다(null = 아직 안 고름).
  const isNarrow = useMediaQuery(NARROW_MQ);
  const [sidebarChoice, setSidebarChoice] = useState<boolean | null>(null);
  const sidebarOpen = sidebarChoice ?? !isNarrow;

  // 사용자 상호작용 후 변경 여부 추적 (이슈 #57)
  // - 초기 로드(savedQuery로부터 setState)는 변경이 아니므로 사용자 입력 핸들러에서만 markDirty()를 호출
  // - SQL 텍스트 변경(에디터 입력)만 dirty=true — 저장 창 입력은 재조회 보호용 formEditedRef 로 따로 센다
  const [isDirty, setIsDirty] = useState(false);

  // 미저장 변경사항 이탈 가드 (#639) — 사이드바 링크(<a> 클릭)·브라우저 뒤로가기·탭 닫기/새로고침을
  // 모두 포괄하는 공용 훅으로 교체. 기존에는 "목록으로 돌아가기" 버튼 전용 수동 가드만 있어
  // 사이드바 네비게이션 등 다른 이탈 경로가 경고 없이 뚫려 있었다.
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(isDirty, {
    // `?sql=` 만 바뀌는 링크도 본문을 다시 마운트해 편집을 버리므로 이탈로 묻는다(WD-1761)
    interceptSamePathSearch: true,
  });

  // 저장하지 않은 편집이 있는지(WD-1761) — 재조회가 화면을 덮어도 되는지 판정한다. isDirty 와 달리 남의 쿼리의 편집도 센다.
  // SQL 은 사용자 편집마다 번호를 올리고, 서버 내용과 맞춘 시점의 번호와 다르면 편집이 있는 것이다.
  const sqlEditSeqRef = useRef(0);
  const cleanSeqRef = useRef(0);
  // 저장 창 입력(이름·설명·폴더·공유)을 고쳤는가 — 창을 열고 닫거나 서버 내용으로 채우면 되돌린다
  const formEditedRef = useRef(false);
  /** 저장하지 않은 SQL 편집이 있는가 */
  const hasSqlEdits = useCallback(() => sqlEditSeqRef.current !== cleanSeqRef.current, []);

  // 조회 결과 전체 — 조회 실패 화면(ResourceEntryFailure)이 오류·재조회 진행·실패 시각을 함께 쓴다 (WD-1228)
  const savedQueryResult = useSavedQuery(queryId);
  // isError: 존재하지 않는 쿼리 ID(404 등) 접근 시 에러 상태를 감지한다.
  const {
    data: savedQuery,
    isLoading: queryLoading,
    isError: queryError,
    isLoadingError: isQueryLoadingError,
    error: queryFetchError,
  } = savedQueryResult;
  // 이미 불러온 쿼리의 재조회 실패는 편집기를 두고 토스트로만 알린다 (WD-1233)
  useRefetchErrorToast(savedQueryResult, '쿼리 정보를 불러오지 못했습니다.');

  // 저장(덮어쓰기)·이름 변경은 작성자만 — 서버가 남의 수정 요청을 404 로 거절한다(WD-196). 남이 공유한 쿼리는 저장 버튼 대신
  // 「복제」 안내를 둔다. SQL 을 고쳐 실행해 보는 것(읽기)은 그대로 허용하고, 보안 등급 판정도 실행 경로가 기존대로 한다.
  const isOwner = useIsOwner();
  const canEdit = isNew || (savedQuery != null && isOwner(savedQuery.createdBy));
  // WD-1331: 「차트로 만들기」는 저장된 SQL 로 차트 빌더를 여므로, 화면의 결과가 저장본과 다른 SQL 로 실행된 것이면 어긋난다.
  // 비교 대상은 편집기의 현재 SQL 이 아니라 화면 결과를 만든 SQL(lastExecutedSql)이다 — 실행(A)→수정(B)→저장(B) 뒤에도
  // 화면 결과는 A 의 것이고, 남의 공유 쿼리는 markDirty 가 (복제 직후가 아니면) no-op 이라 isDirty 로는 이 어긋남을 알 수 없다.
  // 목록 「실행」으로 넘어온 결과는 아래 effect 가 저장본을 불러오는 즉시 저장 SQL 로 채운다(null 이면 비교하지 않는다).
  // CodeMirror 는 줄바꿈을 LF 로 정규화하므로 양쪽 모두 CRLF→LF 로 맞춘 뒤 비교한다(공백 trim 은 하지 않는다 — 공백 편집도 변경이다).
  const executedSqlDiffersFromSaved =
    savedQuery != null &&
    lastExecutedSql != null &&
    toLf(lastExecutedSql) !== toLf(savedQuery.sqlText ?? '');
  // WD-1535: 편집기의 현재 SQL 이 화면 결과를 만든 SQL 과 다르면(저장 포함) 직전 실행 결과를 현재 실행의 것처럼
  // 오인한다 — 결과 영역 상단에 「이전 실행 결과」 안내를 띄운다. 비교는 위 executedSqlDiffersFromSaved 와 같이
  // CodeMirror 의 LF 정규화를 따라 CRLF→LF 로 맞춘다(공백 trim 없음 — 공백 편집도 변경). 결과가 없으면(실행 전) 자리 자체가 없다.
  const resultStaleFromEditor =
    result != null &&
    lastExecutedSql != null &&
    toLf(lastExecutedSql) !== toLf(sql);
  // 「차트로 만들기」를 막을지 — 저장 전(queryId 없음)·저장 안 한 변경(isDirty, 실행 전 편집 포함)·실행한 SQL 이 저장본과 다름 중 하나라도 해당하면 막는다.
  const chartBlocked = !queryId || isDirty || executedSqlDiffersFromSaved;
  const cloneSavedQuery = useCloneSavedQuery();
  // WD-912: 테이블 목록이 로딩/오류/빈 상태를 구분하도록 조회 상태도 SchemaExplorer 로 넘긴다.
  const {
    data: schemaInfo,
    isPending: schemaLoading,
    error: schemaError,
    isFetching: schemaFetching,
    refetch: refetchSchema,
  } = useSchemaInfo();
  const { data: foldersData } = useQueryFolders();

  const executeQuery = useExecuteAnalyticsQuery();
  const createSavedQuery = useCreateSavedQuery();
  const updateSavedQuery = useUpdateSavedQuery();
  const savingRef = useRef(false);
  useInvalidateListsOnEntryNotFound({ isLoadingError: isQueryLoadingError, error: queryFetchError }, SAVED_QUERY_LIST_KEY);

  /**
   * 지금 화면 내용의 기준본 — 그 내용을 불러온(또는 저장한) 서버 쿼리. updatedAt 이 낙관적 잠금의 기준 버전(WD-364)이라,
   * 저장할 때 expectedUpdatedAt 으로 보내 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다.
   * 화면 내용과 항상 함께 바꾼다(불러오기·저장 성공) — 내용과 기준이 어긋나면 다른 탭의 저장을 조용히 덮어쓴다.
   * updatedAt 은 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const baseQueryRef = useRef<SavedQuery | null>(null);
  /** 기준본을 바꾸고 seq 번까지의 편집을 반영된 것으로 센다 — 셋이 따로 바뀌지 않게 여기서만 바꾼다 */
  const setBaseline = useCallback((query: SavedQuery | null, seq: number) => {
    baseQueryRef.current = query;
    cleanSeqRef.current = seq;
    formEditedRef.current = false;
  }, []);
  // 저장할 수 없는 사용자는 변경을 추적하지 않는다 — 저장 못 할 「미저장 변경사항」 경고·이탈 확인이 뜨지 않게(WD-196).
  // 기준본이 내 것이면 추적한다(WD-1777) — 복제 직후 화면이 아직 원본(남의 쿼리)일 때 친 글은 이미 내 복제본의 편집이다
  const markDirty = useCallback(() => {
    if (canEdit || isOwner(baseQueryRef.current?.createdBy)) setIsDirty(true);
  }, [canEdit, isOwner]);
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 저장 창 위에 띄운다
  const [editConflict, setEditConflict] = useState(false);
  // 마지막 렌더의 값 — 실행·저장 응답을 기다린 뒤에는 요청한 때의 클로저가 낡았으므로 여기서 읽는다(WD-1761)
  const latestRef = useRef({ savedQuery, saveDialogOpen, editConflict });
  useLayoutEffect(() => {
    latestRef.current = { savedQuery, saveDialogOpen, editConflict };
  }, [savedQuery, saveDialogOpen, editConflict]);
  // 「다시 불러오기」 조회 중 충돌 창을 닫으면 늦게 온 결과를 버린다(WD-1740)
  const { fetchLatest } = useConflictReload(editConflict);
  // 충돌 창의 「다시 불러오기」 진행 중 — 저장 중과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);

  // 빈/공백 폴더는 useQueryFolders 가 이미 걸러 준다 (WD-889)
  const folders = foldersData ?? [];
  // WD-1075: 스키마 미로딩 시 매 렌더 새 [] 가 되면 memo 된 SchemaExplorer 가 입력마다 다시 그려진다 — 참조를 고정한다.
  const tables = useMemo(() => schemaInfo?.tables ?? [], [schemaInfo?.tables]);

  // Build CodeMirror schema map: { tableName: [columnName, ...] }
  const cmSchema = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const table of tables) {
      // Tibero 는 `schema.table` 로 참조하므로 자동완성 키도 한정 이름으로 맞춘다(WD-76)
      const key = qualifiedName(table.tableName, schemaInfo ?? {});
      map[key] = table.columns.map((c) => c.columnName);
    }
    return map;
  }, [schemaInfo, tables]);

  /** 서버 쿼리로 편집기 내용과 기준본을 함께 채운다 — 초기 로드·재조회·충돌 후 「다시 불러오기」가 같은 길을 쓴다 */
  const applySavedQuery = useCallback((query: SavedQuery) => {
    setSql(query.sqlText);
    // 기준본과 같은 때에 편집기도 바꾼다(WD-1761) — 다음 렌더까지 옛 SQL 이 남으면 그 틈의 입력이 옛 SQL 을 새 버전으로 저장시킨다
    const view = editorViewRef.current;
    if (view) replaceDocFromOutside(view, query.sqlText);
    setSaveForm(toSaveForm(query));
    setBaseline(query, sqlEditSeqRef.current);
    // 서버 내용으로 채운 직후는 dirty가 아님 (이슈 #57)
    setIsDirty(false);
  }, [setBaseline]);

  // 목록 「실행」으로 결과가 넘어온 경우(navigationExecutionResult) 그 결과는 저장 SQL 로 실행한 것이므로,
  // 저장본이 처음 로드될 때 실행 SQL 로 기록해 둔다 — 안 그러면 이후 수정→저장해도 비교가 안 돼 어긋난 채 열린다(WD-1331).
  // 이미 값이 있으면(이 화면에서 실행함) 건드리지 않는다.
  useEffect(() => {
    if (savedQuery && navigationExecutionResult) {
      setLastExecutedSql((prev) => prev ?? savedQuery.sqlText);
    }
  }, [savedQuery, navigationExecutionResult]);

  // 조회한 저장본을 화면에 채운다. 저장하지 않은 편집이 있으면 건드리지 않는다(WD-1761) — 기준본도 옛 것 그대로라
  // 저장하면 편집 충돌로 알린다. 기준본과 다른 쿼리도 채우지 않는다(WD-1777) — 다른 쿼리로 옮기면 본문이 다시 마운트돼
  // 기준본이 비므로, 어긋나는 것은 복제 직후·주소가 바뀌기 전에 도착한 원본 재조회뿐이다. 채우면 기준본이 원본으로 돌아간다.
  // 편집 상태는 의존성에 넣지 않는다(ref) — 저장 직후 캐시가 아직 옛 값일 때 다시 돌면 옛 내용으로 덮는다.
  useEffect(() => {
    if (!savedQuery || initialSql) return;
    if (hasSqlEdits() || formEditedRef.current) return;
    if (baseQueryRef.current && baseQueryRef.current.id !== savedQuery.id) return;
    applySavedQuery(savedQuery);
  }, [savedQuery, initialSql, applySavedQuery, hasSqlEdits]);

  // SQL 텍스트 변경 핸들러 — CodeMirror onChange에 전달, 사용자 입력 시 dirty 마킹 (이슈 #57)
  // - 편집기는 사용자 변경에만 onChange 를 부른다(불러온 내용을 넣는 변경은 제외).
  const handleSqlChange = useCallback(
    (next: string) => {
      setSql(next);
      sqlEditSeqRef.current += 1;
      markDirty();
    },
    [markDirty],
  );

  // Pre-fill save form name for new queries
  useEffect(() => {
    if (isNew && !saveForm.name) {
      setSaveForm((prev) => ({ ...prev, name: '새 쿼리' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNew]);

  // 실행 중 표시. 단축키 재입력·키 반복으로 같은 SQL 이 또 나가지 않게 막는다 — 버튼만 비활성이라 DML 이 두 번 적용될 수
  // 있다(WD-87). isPending 은 다시 그려져야 바뀌어 빠른 연타를 놓치므로 렌더와 무관한 ref 로 판정한다.
  const runningRef = useRef(false);

  // 실행 횟수 — 안내 span 의 key 로 써서 같은 결과로 재실행해도 span 이 새로 만들어져 스크린리더가 다시 읽게 한다(WD-1264).
  const [runSeq, setRunSeq] = useState(0);

  const handleExecute = useCallback(async () => {
    if (runningRef.current) return;
    if (!hasVisibleText(sql)) {
      toast.error('실행할 SQL을 입력하세요.');
      return;
    }
    runningRef.current = true;
    // 응답 전에 화면을 떠나면 어느 쿼리의 결과인지 알 수 없으므로 토스트 앞에 이름을 붙인다(WD-1761).
    // 실행 중에 이름을 붙여 저장할 수 있어 응답이 온 때 읽는다 — 기준본은 상세 조회 전에도 방금 저장한 쿼리다
    const lateLabel = () =>
      `쿼리 "${baseQueryRef.current?.name ?? latestRef.current.savedQuery?.name ?? '새 쿼리'}" — `;
    try {
      const res = await executeQuery.mutateAsync({ sql, maxRows: 1000 });
      const prefix = isMounted() ? '' : lateLabel();
      setResult(res);
      setLastExecutedSql(sql);
      // 실행 시각도 기록한다 — 이전 실행 결과 안내에 표시하며, 재실행하면 갱신되어 안내가 사라진다(WD-1535)
      setLastExecutedAt(Date.now());
      setRunSeq((n) => n + 1);
      if (res.error) {
        // 떠난 뒤에는 이유를 보일 결과 영역이 없어 토스트에 함께 적는다
        toast.error(prefix ? `${prefix}쿼리 실행 오류. ${res.error}` : '쿼리 실행 오류.');
      } else {
        const summary =
          res.queryType === 'SELECT'
            ? `${res.rows.length}행 반환 (${res.executionTimeMs}ms)`
            : `${res.affectedRows}행 처리됨 (${res.executionTimeMs}ms)`;
        toast.success(prefix + summary);
      }
    } catch (error) {
      const fallback = '쿼리 실행에 실패했습니다.';
      // 실패는 결과 영역에 오류 상태로 남긴다 — 토스트만 남으면 없어진 뒤 화면에 실패 흔적이 없다(WD-1189).
      setResult(executionFailureResult(error, fallback));
      setLastExecutedSql(sql);
      // 실패도 실행의 끝이다 — 성공과 같이 시각을 기록해 안내 배너에 함께 보인다(WD-1535)
      setLastExecutedAt(Date.now());
      setRunSeq((n) => n + 1);
      if (isMounted()) {
        handleApiError(error, fallback);
      } else if (!isUserSwitchedError(error)) {
        // 떠난 뒤의 실패는 결과 영역이 없으므로 이름을 붙여 토스트로만 알린다. 사용자 전환으로 끊긴 요청은 조용히 둔다
        toast.error(lateLabel() + extractApiError(error, fallback));
      }
    } finally {
      runningRef.current = false;
    }
  }, [sql, executeQuery, isMounted]);

  const handleSaveClick = () => {
    if (!canEdit) return; // 남의 쿼리는 저장 창을 열지 않는다(WD-196)
    // 기준본에서 채운다 — 편집 중이라 건너뛴 재조회의 새 메타데이터를 옛 기준 버전과 섞지 않는다(WD-1761)
    const source = baseQueryRef.current ?? savedQuery;
    if (source) setSaveForm(toSaveForm(source));
    formEditedRef.current = false;
    // 다이얼로그 열 때 이전 오류 초기화 (이슈 #195)
    setSaveError(null);
    setNameError(null);
    setSaveDialogOpen(true);
  };

  /** 저장 창 입력 변경 — 고친 입력이 재조회에 덮이지 않게 표시한다 */
  const editSaveForm = (patch: Partial<typeof saveForm>) => {
    formEditedRef.current = true;
    setSaveForm((p) => ({ ...p, ...patch }));
  };

  /**
   * 저장 창 입력을 버린다. SQL 편집도 없는데 그사이 새 값이 와 있었으면 건너뛴 재조회를 지금 반영한다(WD-1761).
   * 저장 응답 뒤에도 부르므로 저장본은 최신 렌더의 값으로 읽는다.
   */
  const discardFormEdits = () => {
    formEditedRef.current = false;
    const { savedQuery: latest } = latestRef.current;
    const base = baseQueryRef.current;
    if (!hasSqlEdits() && latest && base && latest.updatedAt !== base.updatedAt) {
      applySavedQuery(latest);
    }
  };

  /** 사용자가 저장 창을 닫으면(취소·Esc·X) 창 입력은 버린 것이다 */
  const handleSaveDialogOpenChange = (open: boolean) => {
    setSaveDialogOpen(open);
    // 저장 요청 중이면 입력을 그대로 둔다 — 충돌로 끝나면 「내 변경으로 덮어쓰기」가 이 입력을 다시 보낸다.
    // 그 저장이 실패하거나 충돌 창을 닫을 때 버린다
    if (!open && !savingRef.current) discardFormEdits();
  };

  /** 충돌 창을 그냥 닫을 때 — 저장 창도 이미 닫혀 있으면 입력을 쓸 곳이 더 없으므로 버린다(WD-1761) */
  const handleConflictOpenChange = (open: boolean) => {
    if (open) return;
    setEditConflict(false);
    if (!saveDialogOpen && !savingRef.current) discardFormEdits();
  };

  /** force: 기준 버전을 보내지 않아 서버가 비교하지 않는다 — 편집 충돌 뒤 「내 변경으로 덮어쓰기」(WD-364) */
  const handleSave = async (force = false) => {
    if (savingRef.current || !hasVisibleText(saveForm.name)) return;

    // 클라이언트 측 SQL 빈값 검증 — 서버 400 이전에 인라인 오류를 표시하여 UX 개선 (이슈 #195)
    if (!hasVisibleText(sql)) {
      // WD-1370: 앞선 이름 중복 오류가 남아 있으면 alert 이 둘이 되므로 함께 지운다.
      // 트레이드오프: 이름이 여전히 중복이면 SQL 을 채워 다시 저장할 때 같은 409 이름 오류가 이름 칸에 다시 뜬다(한 번 더 왕복) — 동시에 alert 두 개를 읽히는 것보다 낫다고 본다
      setNameError(null);
      setSaveError('SQL을 입력해야 저장할 수 있습니다.');
      setSaveErrorSeq((n) => n + 1);
      return;
    }

    savingRef.current = true;
    setSaveError(null);
    setNameError(null);
    // 요청에 실린 SQL 의 편집 번호 — 저장 중에 더 고친 것은 저장되지 않은 채로 남아야 한다(WD-1761)
    const sentSeq = sqlEditSeqRef.current;
    /** 저장 성공 뒤 — 새 기준본을 잡고, 보낸 뒤 편집이 없을 때만 미저장 표시를 끈다(이슈 #57) */
    const markSaved = (saved: SavedQuery | null) => {
      setBaseline(saved, sentSeq);
      if (!hasSqlEdits()) setIsDirty(false);
    };

    try {
      if (isNew) {
        const created = await createSavedQuery.mutateAsync({
          name: saveForm.name,
          description: saveForm.description || undefined,
          sqlText: sql,
          folder: saveForm.folder || null,
          isShared: saveForm.isShared,
        });
        toast.success(`쿼리 "${created.name}" 저장 완료`);
        // 그사이 다른 쿼리로 옮겼으면 알리기만 하고 화면을 끌고 오지 않는다(WD-1746)
        if (!isMounted()) return;
        setSaveDialogOpen(false);
        // 저장 성공 → dirty 해제 후 신규 쿼리 상세로 replace (이슈 #57)
        markSaved(created);
        onCreated(created.id);
        navigate(`/analytics/queries/${created.id}`, { replace: true });
      } else {
        const saved = await updateSavedQuery.mutateAsync({
          id: queryId!,
          data: {
            name: saveForm.name,
            // 지운 설명·"폴더 없음"은 빈 문자열로 보낸다. undefined/null 은 서버가 "변경 없음"으로 보고
            // 옛 설명·폴더를 그대로 남긴다 — 빈 문자열이어야 서버가 NULL 로 비운다(WD-197).
            description: saveForm.description,
            sqlText: sql,
            folder: saveForm.folder,
            isShared: saveForm.isShared,
            // 편집 기준 버전(WD-364) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다
            ...(force ? {} : { expectedUpdatedAt: baseQueryRef.current?.updatedAt ?? null }),
          },
        });
        // 저장 응답을 바로 기준본으로 삼는다 — 재조회를 기다리면 그 사이 다시 저장할 때 자기 저장과 충돌한다.
        // 응답이 없으면(옛 서버·모킹) null — 다음 저장은 비교 없이 나간다(자기 충돌보다 안전한 쪽)
        markSaved(saved ?? null);
        setEditConflict(false);
        toast.success('쿼리가 수정되었습니다.');
        setSaveDialogOpen(false);
      }
    } catch (error) {
      // 떠난 뒤의 실패(충돌·이름 중복 포함)는 보여 줄 창이 없으므로 서버 문구를 토스트로만 알린다(WD-1746)
      if (!isMounted()) {
        handleApiError(error, '쿼리 저장에 실패했습니다.');
        return;
      }
      // 편집 충돌은 인라인 오류·토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-364)
      if (isEditConflict(error)) {
        setEditConflict(true);
        return;
      }
      // 저장 요청 중에 창을 닫았는가(WD-1761) — 인라인 오류를 볼 창이 없으므로 토스트로 알리고, 남겨 둔 창 입력을 버린다.
      // 충돌 창이 떠 있으면 「덮어쓰기」가 입력을 다시 보내므로 그 창을 닫을 때까지 둔다
      const { saveDialogOpen: formOpen, editConflict: conflictOpen } = latestRef.current;
      // 대상이 지워졌으면(404) 덮어쓰기는 성공할 수 없으므로 충돌 창을 닫고, 입력을 다시 보낼 일이 없으니 창이 떠 있었어도 버린다(WD-2063)
      const gone = isNotFoundError(error);
      if (gone) setEditConflict(false);
      if (!formOpen && (gone || !conflictOpen)) discardFormEdits();
      // 저장 창이 닫혔거나 충돌 창에 가려(aria-hidden) 인라인 오류가 안 보인다 — 이때만 토스트로도 알린다
      const inlineHidden = force || editConflict || !formOpen;
      // 이름 중복(409 DUPLICATE_NAME, WD-824)은 서버 문구를 이름 칸 아래에 보이고 토스트는 생략한다 — 같은 문구가 두 번 보이지 않게
      if (isDuplicateName(error)) {
        const message = extractApiError(error, '이미 있는 쿼리 이름입니다. 다른 이름을 입력하세요.');
        setNameError(message);
        if (inlineHidden) toast.error(message);
        return;
      }
      // API 오류 발생 시 다이얼로그 내에 인라인으로 오류 메시지를 표시한다 (이슈 #195)
      // toast만으로는 다이얼로그 내 사용자가 오류를 인지하기 어려우므로 saveError 로 표시한다.
      // WD-1370: 인라인 role=alert 가 이미 읽히므로 같은 문구의 토스트는 띄우지 않는다(스크린리더가 두 번 읽지 않게)
      setSaveError(extractApiError(error, '쿼리 저장에 실패했습니다.'));
      setSaveErrorSeq((n) => n + 1);
      if (inlineHidden) handleApiError(error, '쿼리 저장에 실패했습니다.');
    } finally {
      savingRef.current = false;
    }
  };

  /**
   * 편집 충돌의 「다시 불러오기」(WD-364) — 최신 쿼리를 서버에서 새로 받아 편집기를 그것으로 바꾸고 내 변경을 버린다.
   * 캐시의 쿼리가 재조회 결과와 같으면(구조 공유로 같은 참조) 로드 effect 가 다시 돌지 않으므로 applySavedQuery 로 직접 채운다.
   * 저장 창은 닫는다 — 편집기에서 최신 SQL 을 확인한 뒤 다시 저장하게 한다.
   */
  const handleReloadLatest = async () => {
    if (!queryId) return;
    setIsReloading(true);
    try {
      const latest = await fetchLatest(['analytics', 'queries', queryId], () =>
        analyticsApi.getQuery(queryId).then((r) => r.data),
      );
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      applySavedQuery(latest);
      setEditConflict(false);
      setSaveError(null);
      setSaveDialogOpen(false);
    } catch (error) {
      // 대상이 지워졌으면(404) 충돌 창에 남을 선택지가 없으므로 그냥 닫을 때와 같게 닫는다(WD-2063)
      if (isNotFoundError(error)) handleConflictOpenChange(false);
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    } finally {
      setIsReloading(false);
    }
  };

  /**
   * 남이 공유한 쿼리를 내 쿼리로 복제하고 그 편집기로 옮긴다(WD-196) — 서버 복제(POST /queries/{id}/clone)는 비공개·내 소유 사본을
   * 만든다(이름 「… (복사본)」). 복제본은 내 것이라 바로 저장·이름 변경을 할 수 있다.
   * 서버는 원본의 저장된 SQL 을 복제하므로, 화면에서 SQL 을 고친 채 복제하면 복제본을 기준본으로 삼되 고친 SQL 은
   * 미저장 변경으로 남긴다(WD-1777) — 그대로 두면 복제본 조회가 편집기를 덮어 고친 것이 사라진다.
   */
  const handleClone = async () => {
    if (!queryId || cloneSavedQuery.isPending) return;
    try {
      const cloned = await cloneSavedQuery.mutateAsync(queryId);
      toast.success(`복사본을 만들었습니다: ${cloned.name}`);
      // 떠났으면 이동하지 않는다. 남아 있으면 방금 실행한 결과를 복제본에도 둔다(WD-1746)
      if (!isMounted()) return;
      // 기준본을 바로 복제본으로 바꾼다(WD-1777) — 화면이 바뀌기 전 틈에 친 글이 원본 기준에 묶이지 않게.
      if (hasSqlEdits()) {
        // 편집 번호는 맞추지 않아야 고친 SQL 을 복제본 조회가 덮지 않는다.
        // 원본일 때 고친 것은 표시하지 않았으므로 여기서 표시한다
        setBaseline(cloned, cleanSeqRef.current);
        setIsDirty(true);
      } else {
        // 편집기도 함께 바꾼다 — 그사이 작성자가 원본을 고쳤으면 화면의 옛 SQL 에 이어 친 글이 복제본의 새 SQL 을 덮는다
        applySavedQuery(cloned);
      }
      onCreated(cloned.id);
      navigate(`/analytics/queries/${cloned.id}`);
    } catch (error) {
      handleApiError(error, '쿼리 복제에 실패했습니다.');
    }
  };

  const handleQueryExport = async (format: ExportFormat) => {
    if (!result || result.error || result.columns.length === 0) return;
    // 내보내기는 화면 rows 가 아니라 실행 기록 id 로 서버가 다시 판정·실행한다(S4) — 기록이 없는 결과(구버전 응답 등)는
    // 서버로 보낼 근거가 없으므로 다시 실행하도록 안내한다. 버튼도 비활성이지만 방어적으로 한 번 더 막는다.
    if (!result.runId) {
      toast.error(QUERY_RUN_MISSING_MESSAGE);
      return;
    }

    // 결과가 서버 maxRows 캡으로 잘린 경우, 메모리상의 result.rows는 전체가 아니라
    // 상위 N행뿐이다. 이를 그대로 내보내면 사용자가 전체 데이터를 받았다고
    // 오인할 수 있으므로, 내보내기 진행 전 명확히 확인받는다. (#658)
    if (result.truncated) {
      const confirmed = window.confirm(
        `결과가 ${result.rows.length}행으로 제한되어 있어 전체 데이터가 아닌 일부만 내보내집니다. 계속하시겠습니까?`,
      );
      if (!confirmed) return;
    }

    try {
      const response = await exportsApi.exportQueryRun(result.runId, format);
      // 파일 이름은 서버가 정한다(Content-Disposition) — 서버가 다시 실행한 결과 기준이라 잘림 접미사(_상위N행, #658)도 화면 상태가
      // 아니라 실제 파일 내용과 맞는다. 헤더가 없을 때만 같은 규칙의 이름을 화면 상태로 만든다.
      const ext = format === 'CSV' ? 'csv' : 'xlsx';
      const suffix = result.truncated ? `_상위${result.rows.length}행` : '';
      const fallback = `query_result_${localDateStamp()}${suffix}.${ext}`;
      const disposition = response.headers['content-disposition'];
      const filename = filenameFromContentDisposition(typeof disposition === 'string' ? disposition : null, fallback);
      downloadBlob(filename, response.data as Blob);
      if (result.truncated) {
        toast.warning(`상위 ${result.rows.length}행만 내보내졌습니다. 전체 결과가 아닙니다.`);
      } else {
        toast.success('파일이 다운로드되었습니다.');
      }
    } catch (error) {
      // blob 응답이라 오류 본문도 Blob 으로 온다 — 비동기로 풀어 서버 문구(404 QUERY_RUN_NOT_FOUND·403 정책 거부)를 보인다.
      await handleApiErrorAsync(error, '내보내기에 실패했습니다.');
    }
  };

  const handleInsertAtCursor = useCallback((text: string) => {
    const view = editorViewRef.current;
    if (!view) {
      setSql((prev) => {
        const trimmed = prev.trimEnd();
        return trimmed ? `${trimmed}\n${text}` : text;
      });
      return;
    }

    const cursor = view.state.selection.main.head;
    view.dispatch({
      changes: { from: cursor, insert: text },
      selection: { anchor: cursor + text.length },
    });
    view.focus();
  }, []);

  // WD-1075: 인라인 화살표는 렌더마다 새 함수라 memo SchemaExplorer 를 무력화한다 — 참조를 고정한다.
  const handleSchemaRetry = useCallback(() => {
    void refetchSchema();
  }, [refetchSchema]);

  // 복제본을 불러오는 중·조회 실패에도 미저장 편집이 있을 수 있다(WD-1777) — 가드 창을 함께 그려야 이동이 먹통이 되지 않는다
  if (!isNew && queryLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
        {unsavedChangesDialog}
      </div>
    );
  }

  // 404·잘못된 id 만 찾을 수 없음, 그 밖은 다시 시도할 수 있는 조회 실패 (WD-1228)
  // 데이터가 이미 있으면(저장 뒤 재조회 실패 등) 실패 화면으로 바꾸지 않는다 — 저장 안 한 편집을 잃지 않게 (WD-1233)
  if (!isNew && ((queryError && !savedQuery) || isInvalidId)) {
    return (
      <>
        <ResourceEntryFailure
          icon={FileCode2}
          noun="쿼리"
          notFoundMessage="쿼리를 찾을 수 없습니다."
          query={savedQueryResult}
          notFound={isInvalidId}
          // 고친 SQL 을 확인 없이 버리지 않게 가드를 거친다(WD-1777) — 편집이 없으면 바로 이동한다
          onBackToList={() => requestNavigate('/analytics/queries')}
        />
        {unsavedChangesDialog}
      </>
    );
  }

  const isSaving = createSavedQuery.isPending || updateSavedQuery.isPending;
  const isRunning = executeQuery.isPending;

  return (
    <div className="flex flex-col h-[calc(100vh-120px)] min-h-0 gap-0">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={savedQuery?.name} />
      {/* Toolbar */}
      <div className="flex items-center gap-3 pb-4 flex-wrap">
        <Button
          variant="ghost"
          size="icon"
          aria-label="목록으로 돌아가기"
          onClick={() => requestNavigate('/analytics/queries')}
        >
          <ArrowLeft className="h-4 w-4" />
        </Button>

        <div className="flex-1 min-w-0 flex flex-col">
          {savedQuery ? (
            <div className="flex items-center gap-2">
              {/* 문서 개요에 페이지 heading 이 하나는 있어야 한다(02-typography §2.2, #433).
                  툴바 내 제목이라 시각 크기(text-lg)는 그대로 두고 태그만 h1 으로 올린다.
                  긴 이름은 한 줄 말줄임되고, 잘렸을 때만 title 로 전체 이름을 보인다(WD-663, WD-517 원칙). */}
              <TruncatedTitle as="h1" className="text-lg font-semibold" text={savedQuery.name} />
              {/* WD-889: 옛 공백 폴더는 빈 뱃지로 보이지 않게 내용이 있을 때만 그린다 */}
              {hasFolder(savedQuery.folder) && (
                <Badge variant="outline" className="text-xs">
                  {savedQuery.folder}
                </Badge>
              )}
              {savedQuery.isShared && (
                <Badge variant="secondary" className="text-xs">
                  공유됨
                </Badge>
              )}
            </div>
          ) : (
            /* WD-1210: 형제 편집기 제목과 같은 18px(text-lg) */
            <h1 className="text-lg font-semibold text-muted-foreground">새 쿼리</h1>
          )}
          {/* 미저장 변경사항 표시 — ChartBuilderPage와 동일한 시각 패턴 (이슈 #57) */}
          {isDirty && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <span className="text-muted-foreground">●</span>
              미저장 변경사항
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* 저장은 작성자에게만(WD-196) — 실행은 누구나 */}
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleSaveClick}
              disabled={isSaving}
              className="gap-1.5"
            >
              {isSaving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              저장
            </Button>
          )}
          {/* (WD-1977) 실행 중 잠금은 pending(aria-disabled) — disabled 는 누른 버튼의 초점을 body 로 떨어뜨린다.
              초점이 남으므로 누르고 있던 Enter 의 반복이 또 실행하지 않게 버린다. */}
          <PendingButton
            size="sm"
            onClick={handleExecute}
            onKeyDown={ignoreEnterRepeat}
            pending={isRunning}
            disabled={!hasVisibleText(sql)}
            className="gap-1.5"
          >
            {isRunning ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            실행
          </PendingButton>
        </div>
      </div>

      {/* 남이 공유한 쿼리 — 저장 버튼이 없는 이유와 복제 경로를 알린다(WD-196). 서버에 복제 기능이 있어 안내 옆에 버튼을 둔다. */}
      {!canEdit && savedQuery && (
        <SharedReadOnlyNotice
          className="mb-3"
          testId="query-shared-readonly"
          message={`${savedQuery.createdByName}님이 공유한 쿼리입니다 — 실행해 볼 수 있고, 고치려면 복제해서 내 쿼리로 만드세요.`}
          action={
            // (WD-1977) 복제 중 잠금은 pending — 실패해도 초점이 「복제」에 남고, 누르고 있던 Enter 반복은 버린다
            <PendingButton
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void handleClone()}
              onKeyDown={ignoreEnterRepeat}
              pending={cloneSavedQuery.isPending}
            >
              {cloneSavedQuery.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              복제
            </PendingButton>
          }
        />
      )}

      {/* Main area: sidebar + editor + results */}
      {/* 휴대폰 폭(md 미만)에서는 테이블 목록을 편집기 위에 쌓는다(WD-326) — 옆에 두면 편집기 칸이 화면 폭에서 패널 폭만큼 줄어든다 */}
      <div className="flex flex-1 min-h-0 flex-col gap-3 md:flex-row">
        {/* Schema Explorer Sidebar */}
        <div
          data-testid="query-schema-panel"
          className={cn(
            'border rounded-md bg-card flex flex-col overflow-hidden transition-all duration-200',
            sidebarOpen
              ? 'max-h-60 w-full shrink-0 md:max-h-none md:w-56'
              : 'hidden md:flex md:w-0 md:border-0'
          )}
        >
          <div className="flex items-center justify-between px-3 py-2 border-b bg-muted shrink-0">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
              테이블 목록
            </span>
          </div>
          <SchemaExplorer
            tables={tables}
            dialect={schemaInfo?.dialect}
            schema={schemaInfo?.schema}
            onInsertAtCursor={handleInsertAtCursor}
            isLoading={schemaLoading}
            // WD-912: 데이터를 한 번이라도 받았으면(0건 성공 포함) 배경 재조회 실패로 빈 상태를 오류로 덮지 않는다.
            error={schemaInfo ? null : schemaError}
            onRetry={handleSchemaRetry}
            isFetching={schemaFetching}
          />
        </div>

        {/* Editor + Results */}
        <div className="flex-1 min-w-0 flex flex-col gap-3">
          {/* Toggle sidebar button */}
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="px-2 text-xs text-muted-foreground"
              onClick={() => setSidebarChoice(!sidebarOpen)}
            >
              {sidebarOpen ? (
                <>
                  <ChevronDown className="h-3 w-3" />
                  테이블 숨기기
                </>
              ) : (
                <>
                  <ChevronRight className="h-3 w-3" />
                  테이블 보기
                </>
              )}
            </Button>
            <span className="text-xs text-muted-foreground">
              {RUN_SHORTCUT_LABEL}
            </span>
          </div>

          {/* CodeMirror Editor */}
          <AnalyticsSqlEditor
            value={sql}
            onChange={handleSqlChange}
            onExecute={handleExecute}
            schema={cmSchema}
            dialect={schemaInfo?.dialect}
            onViewReady={(view) => {
              editorViewRef.current = view;
            }}
          />

          {/* 실행 결과 안내(WD-1264): live region 은 처음부터 DOM 에 있어야 변경이 읽히므로 결과 블록 밖에 늘 그린다.
              오류 문장은 ResultTable 의 role="alert" 가 맡아 여기서는 비운다(describeQueryResult 가 ''). */}
          <div role="status" className="sr-only">
            {result && <span key={runSeq}>{describeQueryResult(result)}</span>}
          </div>

          {/* Results */}
          {result && (
            <div role="region" aria-label="쿼리 결과" className="space-y-2">
              {/* WD-1535: 편집기 SQL 이 결과를 만든 SQL 과 다르면 직전 실행 결과(오류 포함)를 현재 실행의
                  결과처럼 오인하지 않게 결과 맨 위에 알린다. 목록 「실행」 결과로 들어와 편집만 한 경우에도
                  같은 기준으로 뜬다 — 이 화면에서 실행한 적이 없어도 결과(저장 SQL 실행본)와 편집본이
                  다르면 어긋나기 때문이다(게이트 없음: lastExecutedAt 은 안내 문구가 아니라 시각 표시용).
                  재실행하면 lastExecutedSql 이 갱신되어 즉시 사라지고, 실행 전(result 없음)·SQL 이 실행
                  시점과 같으면 뜨지 않는다. 실행 시각은 이 화면에서 실행한 적이 있을 때만 존재하므로
                  조건부로 보인다(없으면 안내 문구만 뜬다).
                  InlineBanner 기본 role="status"+aria-live=polite 로 스크린리더에 읽힌다. */}
              {resultStaleFromEditor && (
                <InlineBanner variant="warning" icon={<AlertTriangle />}>
                  이전 실행 결과 — SQL 이 바뀌어 다시 실행하세요.
                  {lastExecutedAt != null && (
                    <>
                      {' '}
                      {/* hour12: false 만 쓰면 이 환경 ICU 는 ko-KR 기본 패턴을 골라 "2시 23분 15초" 를 준다 —
                          자릿을 못 박아 "14:23:15" 로 읽히게 한다(WD-1535 계획의 실행 시각 형식) */}
                      {/* eslint-disable-next-line no-restricted-syntax -- epoch ms 숫자(실행 시각)를 시각으로 바꿀 뿐 문자열 파싱이 아니다 */}
                      {new Date(lastExecutedAt).toLocaleTimeString('ko-KR', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                        hour12: false,
                      })}{' '}
                      실행
                    </>
                  )}
                </InlineBanner>
              )}
              {/* 좁은 화면에서는 배지·버튼 묶음이 다음 줄로 내려간다(WD-326) — 한 줄에 몰면 「결과」가 「결/과」로 쪼개지고
                  「차트로 만들기」가 화면 밖으로 밀린다 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium whitespace-nowrap">결과</span>
                  {!result.error && result.queryType === 'SELECT' && (
                    <>
                      <Badge variant="secondary" className="text-xs">
                        {result.rows.length}행
                        {result.truncated && ` (상위 ${result.rows.length}행)`}
                      </Badge>
                      <Badge variant="outline" className="text-xs">
                        {result.executionTimeMs}ms
                      </Badge>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {/* 내보내기 — 조회자 기준 정책 차단(exportAllowed !== true)이나 실행 기록 없음(runId 없음)이면 드롭다운 대신
                      비활성 버튼+사유 툴팁만 그린다(주 버튼 → 비활성, 스펙 §5-4). DropdownMenuTrigger 안쪽을 감싸면 트리거가
                      span 이 되어 동작이 꼬이므로 분기로 나눈다. */}
                  {!result.error && result.queryType === 'SELECT' && result.rows.length > 0 && (
                    result.exportAllowed === true && result.runId ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="gap-1.5">
                            <Download className="h-4 w-4" />
                            내보내기
                            <ChevronDown className="h-3 w-3" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => handleQueryExport('CSV')}>
                            CSV로 내보내기
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => handleQueryExport('EXCEL')}>
                            Excel로 내보내기
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <ExportBlockedTooltip
                        blocked
                        message={result.exportAllowed === true ? QUERY_RUN_MISSING_MESSAGE : undefined}
                      >
                        <Button variant="outline" size="sm" className="gap-1.5">
                          <Download className="h-4 w-4" />
                          내보내기
                          <ChevronDown className="h-3 w-3" />
                        </Button>
                      </ExportBlockedTooltip>
                    )
                  )}
                  {/* Phase 2: Create Chart button */}
                  {/* WD-1330: 저장 전(queryId 없음)에는 disabled 버튼이 pointer-events:none 이라 title 툴팁이 뜨지 않는다.
                      내보내기와 같이 ExportBlockedTooltip 으로 감싸 hover·키보드 포커스로 비활성 이유를 알린다
                      (blocked 가 false 면 래퍼는 버튼을 그대로 돌려준다). 비활성일 때 title 은 툴팁과 겹쳐 뺀다.
                      WD-1331: 차트 빌더는 저장된 SQL 로 열리므로, 화면 결과를 만든 SQL(lastExecutedSql)이 저장본과 다르거나
                      저장 안 한 변경(isDirty)이 있으면 막는다. 안내 우선순위는 저장 전 > 남의 쿼리(복제 권유, 저장 불가라
                      복제만 가능) > 저장 안 한 변경(저장 권유) > 실행 SQL 이 저장본과 다름(재실행 권유). */}
                  <ExportBlockedTooltip
                    blocked={chartBlocked}
                    label="차트로 만들기"
                    message={
                      !queryId
                        ? '쿼리를 저장한 후 차트를 만들 수 있습니다.'
                        : !canEdit
                          ? '저장된 쿼리와 SQL 이 달라 차트를 만들 수 없습니다. 복제해서 내 쿼리로 저장한 후 만들 수 있습니다.'
                          : isDirty
                            ? '저장하지 않은 변경이 있습니다. 저장한 후 차트를 만들 수 있습니다.'
                            : '화면의 결과는 저장된 SQL 과 다른 SQL 로 실행한 것입니다. 다시 실행하면 차트를 만들 수 있습니다.'
                    }
                  >
                    <Button
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => navigate(`/analytics/charts/new?queryId=${queryId}`)}
                      title={chartBlocked ? undefined : '이 쿼리로 차트 만들기'}
                    >
                      <BarChart2 className="h-4 w-4" />
                      차트로 만들기
                    </Button>
                  </ExportBlockedTooltip>
                </div>
              </div>
              <ResultTable result={result} runSeq={runSeq} />
            </div>
          )}
        </div>
      </div>

      {/* Save Dialog */}
      <SaveDialog
        open={saveDialogOpen}
        onOpenChange={handleSaveDialogOpenChange}
        name={saveForm.name}
        onNameChange={(v) => {
          editSaveForm({ name: v });
          // 이름을 고치면 중복 안내는 낡은 것이다(WD-824)
          setNameError(null);
        }}
        description={saveForm.description}
        onDescriptionChange={(v) => editSaveForm({ description: v })}
        folder={saveForm.folder}
        onFolderChange={(v) => editSaveForm({ folder: v })}
        isShared={saveForm.isShared}
        onIsSharedChange={(v) => editSaveForm({ isShared: v })}
        folders={folders}
        onSave={() => handleSave()}
        isSaving={isSaving}
        isEdit={!isNew}
        error={saveError}
        errorSeq={saveErrorSeq}
        nameError={nameError}
      />

      {/* 편집 충돌 안내 창(WD-364) — 저장이 409 EDIT_CONFLICT 로 거부되면 저장 창 위에 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={handleConflictOpenChange}
        resourceLabel="쿼리"
        onReload={handleReloadLatest}
        onOverwrite={() => handleSave(true)}
        pending={isSaving || isReloading}
      />

      {/* 미저장 변경사항 이탈 가드 다이얼로그 (#639) — useUnsavedChangesGuard가 렌더 */}
      {unsavedChangesDialog}
    </div>
  );
}
