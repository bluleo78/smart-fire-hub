import { ChevronDown, ChevronRight, MoreHorizontal, Plus, Search, Table2, X } from 'lucide-react';
import {
  type KeyboardEvent,
  memo,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { PendingButton } from '../../../components/PendingButton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';
import { Input } from '../../../components/ui/input';
import { extractApiError } from '../../../lib/api-error';
import { cn } from '../../../lib/utils';
import type { SchemaInfo, SchemaTable } from '../../../types/analytics';
import {
  columnReference,
  generateSnippets,
  getTypeBadge,
  tableReference,
} from './schema-explorer-utils';

interface SchemaExplorerProps {
  tables: SchemaTable[];
  /** 테넌트 방언·스키마 — 삽입 텍스트를 방언에 맞춘다(없으면 PG) */
  dialect?: SchemaInfo['dialect'];
  schema?: string;
  onInsertAtCursor: (text: string) => void;
  /** 스키마 조회 진행 중(데이터 없음) — WD-912: 빈 목록과 로딩을 구분한다 */
  isLoading?: boolean;
  /** 스키마 조회 오류 — 목록이 비어 있을 때만 오류 UI 로 보인다 */
  error?: unknown;
  /** 오류 UI 의 「다시 시도」 */
  onRetry?: () => void;
  /** 스키마를 지금 (재)조회 중인지 — 「다시 시도」 잠금과 기억한 오류를 보일지 정한다(WD-912 리뷰 후속) */
  isFetching?: boolean;
}

/**
 * 검색으로 컬럼이 걸린 테이블을 자동으로 펼치는 최대 개수(WD-1284).
 *
 * 왜: 데이터셋이 120개처럼 많을 때 검색 글자 하나(예: 「p」)에 거의 모든 테이블이 걸리면, 걸린 테이블을 전부 펼치느라
 * 컬럼 수백~수천 줄이 한 번에 그려져 첫 글자에서 화면이 멈췄다. 앞의 10개까지만 자동으로 펼치고, 나머지는
 * 사용자가 눌러 펼친다(직접 펼친 테이블은 expandedTables 에 남는다).
 */
const MAX_AUTO_EXPAND = 10;

/** 테이블 한 줄(SchemaTableRow)이 받는 props — 원시값·안정된 핸들러만 받아 다른 줄의 펼침이 바뀌어도 memo 가 유지된다(WD-1395) */
interface SchemaTableRowProps {
  table: SchemaTable;
  /** 이 줄의 펼침(직접 펼침 || (자동 펼침 && !접음)) — Set 이 아니라 불리언으로 받는다 */
  expanded: boolean;
  /** 활성 줄이면 Tab 정지(tabIndex 0) */
  isActive: boolean;
  dialectInfo: { dialect?: SchemaInfo['dialect']; schema?: string };
  onInsertAtCursor: (text: string) => void;
  registerToggleRef: (tableName: string, el: HTMLButtonElement | null) => void;
  onToggle: (tableName: string, expanded: boolean) => void;
  onActivate: (tableName: string) => void;
  /** 방향키·Home·End — 위치는 핸들러가 테이블 이름으로 찾는다(WD-1395, 목록이 바뀌어도 핸들러 참조가 고정) */
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>, tableName: string) => void;
}

/**
 * E2E 전용 줄 커밋 카운터(WD-1395) — 줄이 커밋될 때마다 window.__schemaRowRenders[이름] 을 1 올린다.
 * 왜 effect: MutationObserver 는 DOM 이 안 바뀐 재렌더를 못 세고, Profiler 는 줄 단위 이름을 못 준다.
 * 왜 layout effect: DOM 반영과 같은 동기 커밋 안에서 세야, 테스트가 바뀐 DOM 을 본 순간 카운트도 이미 올라 있다
 * (passive effect 는 미뤄진 렌더에서 DOM 반영 뒤 늦게 돌아 그 사이에 읽으면 「다시 그리지 않음」이 증명 없이 통과한다 — WD-1395 리뷰 후속).
 * 렌더 본문에서 window 를 고치지 않는다(렌더 중 부수효과 금지).
 * __E2E__ 는 빌드 때 정해지는 상수라 운영 빌드에서는 빈 함수가 되어 줄마다 effect 를 걸지 않는다.
 */
const useE2ERowRenderCount = __E2E__
  ? (tableName: string) => {
      // deps 없는 effect — 커밋마다 정확히 한 번 돈다
      useLayoutEffect(() => {
        const w = window as unknown as { __schemaRowRenders?: Record<string, number> };
        const counts = (w.__schemaRowRenders ??= {});
        counts[tableName] = (counts[tableName] ?? 0) + 1;
      });
    }
  : () => {};

/**
 * 테이블 한 줄 + 펼친 컬럼 — memo 컴포넌트(WD-1395).
 *
 * 왜: 줄을 SchemaTableList 안에서 직접 그리면 테이블 하나를 펼칠 때마다 새 expandedTables Set 이 내려가
 * 목록이 다시 그려지며 150개 줄이 전부 다시 그려졌다. 줄마다 불리언(expanded·isActive)만 받는 memo 로 나누면
 * 펼침·활성이 바뀐 줄만 다시 그려진다.
 */
const SchemaTableRow = memo(function SchemaTableRow({
  table,
  expanded,
  isActive,
  dialectInfo,
  onInsertAtCursor,
  registerToggleRef,
  onToggle,
  onActivate,
  onKeyDown,
}: SchemaTableRowProps) {
  useE2ERowRenderCount(table.tableName);

  // 활성 줄만 Tab 순서에 남긴다(나머지는 방향키로 닿는다)
  const tabIndex = isActive ? 0 : -1;
  // ref 콜백을 줄 안에서 고정해 줄이 다시 그려질 때 ref 가 해제·재등록되지 않게 한다
  const toggleRef = useCallback(
    (el: HTMLButtonElement | null) => registerToggleRef(table.tableName, el),
    [registerToggleRef, table.tableName],
  );
  return (
    <div>
      <div className="group flex items-center gap-1.5 px-3 text-xs hover:bg-muted/50 transition-colors">
        <button
          type="button"
          ref={toggleRef}
          tabIndex={tabIndex}
          aria-expanded={expanded}
          className="flex h-8 min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => onToggle(table.tableName, expanded)}
          onFocus={() => onActivate(table.tableName)}
          onKeyDown={(e) => onKeyDown(e, table.tableName)}
        >
          {expanded ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
          )}
          <Table2 className="h-3 w-3 shrink-0 text-info" />
          <span className="truncate font-medium" title={table.tableName}>
            {table.tableName}
          </span>
        </button>

        {!expanded && (
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {table.columns.length}
          </span>
        )}

        {/* 버튼 클릭 타깃을 32×32 로 키운다(WD-1211). 행에는 위·아래 패딩이 없어 행 높이 = 버튼 높이 32px 이므로
            버튼이 자기 행 밖으로 넘치지 않고 이웃 행의 (보이지 않는) 버튼과 겹치지 않는다. 테이블 이름 버튼도 h-8 로 행 전체가 눌린다. */}
        <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={() => onInsertAtCursor(tableReference(table, dialectInfo))}
            tabIndex={tabIndex}
            title="테이블명 삽입"
            aria-label={`${table.tableName} 테이블명 삽입`}
          >
            <Plus className="h-3 w-3" />
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                tabIndex={tabIndex}
                title="빠른 쿼리"
                aria-label={`${table.tableName} 빠른 쿼리`}
              >
                <MoreHorizontal className="h-3 w-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="right"
              sideOffset={4}
              className="w-56"
            >
              {generateSnippets(table, dialectInfo).map((snippet) => (
                <DropdownMenuItem
                  key={snippet.label}
                  onClick={() => onInsertAtCursor(snippet.sql)}
                >
                  <span className="font-mono text-xs">{snippet.label}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => onInsertAtCursor(tableReference(table, dialectInfo))}
              >
                테이블명 삽입
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {expanded && (
        <div className="pl-7">
          {table.columns.map((column) => {
            const badge = getTypeBadge(column.dataType);
            return (
              <div
                key={column.columnName}
                className="group/col flex items-center gap-1.5 px-3 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/30 hover:text-foreground"
              >
                <span
                  className={cn(
                    'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[10px] font-bold leading-none',
                    badge.color
                  )}
                  title={column.dataType}
                >
                  {badge.letter}
                </span>
                <span className="flex-1 truncate" title={column.columnName}>
                  {column.displayName || column.columnName}
                </span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {column.dataType}
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-all hover:bg-muted hover:text-foreground group-hover/col:opacity-100 focus-visible:opacity-100"
                  onClick={() => onInsertAtCursor(columnReference(column.columnName, dialectInfo.dialect))}
                  title="컬럼명 삽입"
                >
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

/** 테이블 목록(SchemaTableList)이 받는 props — 검색 입력 중에는 값이 바뀌지 않아야 memo 가 유지된다 */
interface SchemaTableListProps {
  /** 검색으로 걸러진 테이블(지연된 검색어 기준) */
  tables: SchemaTable[];
  /** 사용자가 직접 펼친 테이블 */
  expandedTables: Set<string>;
  /** 검색으로 자동 펼쳐진 테이블(앞의 MAX_AUTO_EXPAND 개) */
  searchExpandedTables: Set<string>;
  /** 검색 중 사용자가 눌러 접은 자동 펼침 테이블 — 자동 펼침이어도 접힌 채 보인다(WD-1299) */
  collapsedSearchTables: Set<string>;
  /** Tab 정지가 되는 활성 테이블 */
  currentActive: string | null;
  /** 테넌트 방언·스키마 — 삽입 텍스트(테이블·컬럼 참조)를 방언에 맞춘다 */
  dialectInfo: { dialect?: SchemaInfo['dialect']; schema?: string };
  onInsertAtCursor: (text: string) => void;
  /** 테이블 이름 버튼 ref 등록·해제 — 방향키 이동이 포커스를 옮길 때 쓴다 */
  registerToggleRef: (tableName: string, el: HTMLButtonElement | null) => void;
  /** 테이블 이름 버튼 클릭 — 활성 줄로 삼고 펼침을 바꾼다(expanded: 지금 화면의 펼침, WD-1299) */
  onToggle: (tableName: string, expanded: boolean) => void;
  /** 테이블 이름 버튼에 포커스가 들어옴 — 활성 줄로 삼는다 */
  onActivate: (tableName: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>, tableName: string) => void;
}

/**
 * 테이블 목록(role="group") — 검색 입력칸과 분리한 memo 자식(WD-1284).
 *
 * 왜: 이 목록을 SchemaExplorer 본문에 그대로 그리면, 글자를 칠 때마다(searchQuery 가 바뀔 때마다) 부모가 긴급 우선순위로
 * 다시 그려지며 테이블 120개 줄이 같이 다시 그려져 입력이 막힌다. useDeferredValue 는 filteredTables 계산만 뒤로 미룰 뿐
 * 부모가 다시 그려질 때 이 JSX 까지 건너뛰어 주지 않는다. 그래서 목록을 memo 자식으로 빼고, props(지연된 검색 결과·
 * 안정된 핸들러)가 그대로면 입력 키 입력 렌더에서 목록을 건너뛰게 한다. 지연된 값이 바뀔 때만 목록이 낮은 우선순위로 다시 그려진다.
 */
const SchemaTableList = memo(function SchemaTableList({
  tables,
  expandedTables,
  searchExpandedTables,
  collapsedSearchTables,
  currentActive,
  dialectInfo,
  onInsertAtCursor,
  registerToggleRef,
  onToggle,
  onActivate,
  onKeyDown,
}: SchemaTableListProps) {
  return (
    <div role="group" aria-label="테이블 목록 — 위·아래 방향키로 테이블을 옮깁니다">
      {tables.map((table) => {
        // WD-1299: 자동 펼침 줄도 사용자가 접었으면(collapsedSearchTables) 접힌 채 보인다
        const expanded =
          expandedTables.has(table.tableName)
          || (searchExpandedTables.has(table.tableName) && !collapsedSearchTables.has(table.tableName));
        // WD-1395: 줄에는 Set 이 아니라 불리언만 넘긴다 — 새 Set 이 생겨도 펼침이 안 바뀐 줄은 다시 그리지 않는다
        return (
          <SchemaTableRow
            key={table.tableName}
            table={table}
            expanded={expanded}
            isActive={table.tableName === currentActive}
            dialectInfo={dialectInfo}
            onInsertAtCursor={onInsertAtCursor}
            registerToggleRef={registerToggleRef}
            onToggle={onToggle}
            onActivate={onActivate}
            onKeyDown={onKeyDown}
          />
        );
      })}
    </div>
  );
});

// WD-1075: 부모(쿼리 편집기)가 SQL 입력마다 다시 그려져도 props 가 같으면 테이블 목록을 건너뛴다.
export const SchemaExplorer = memo(function SchemaExplorer({
  tables,
  dialect,
  schema,
  onInsertAtCursor,
  isLoading,
  error,
  onRetry,
  isFetching,
}: SchemaExplorerProps) {
  const dialectInfo = useMemo(() => ({ dialect, schema }), [dialect, schema]);
  const [searchQuery, setSearchQuery] = useState('');
  // 「검색어 지우기」 뒤 초점을 돌려줄 검색 입력 (WD-1276) — X 버튼은 값이 비면 사라져 초점이 body 로 떨어지기 때문
  const searchInputRef = useRef<HTMLInputElement>(null);
  // WD-1284: 입력칸(value·X 버튼)은 searchQuery 로 즉시 반응하고, 목록 필터링(filteredTables)·자동 펼침 계산은
  // 지연된 값(deferredQuery)으로 한다 — 이 두 값은 입력 렌더에서는 이전 결과(같은 참조)로 남는다.
  // 왜: 테이블 목록은 memo 자식(SchemaTableList)이라, props 가 그대로인 입력 렌더에서는 120개 줄을 다시 그리지 않고
  // 건너뛴다. 지연된 값이 따라잡을 때만 목록이 낮은 우선순위로 다시 그려진다. (useDeferredValue 만으로는 부모가 그릴 때
  // 인라인 JSX 가 같이 그려지므로 입력이 막히는 것을 못 막는다 — memo 자식이 있어야 효과가 난다.)
  const deferredQuery = useDeferredValue(searchQuery);
  // 마지막 조회 오류 — 데이터 없이 재조회하는 동안에도 오류 UI 를 유지하는 데 쓴다(WD-912)
  const [lastError, setLastError] = useState<unknown>(null);
  const [expandedTables, setExpandedTables] = useState<Set<string>>(new Set());

  const searchExpandedTables = useMemo(() => {
    if (!deferredQuery.trim()) return new Set<string>();
    const q = deferredQuery.toLowerCase();
    const autoExpand = new Set<string>();

    for (const table of tables) {
      // 상한에 닿으면 더 찾지 않고 멈춘다 — 나머지 테이블은 접힌 채 보인다(DOM 폭증 방지)
      if (autoExpand.size >= MAX_AUTO_EXPAND) break;
      const hasColumnMatch = table.columns.some(
        (column) =>
          column.columnName.toLowerCase().includes(q)
          || (column.displayName?.toLowerCase().includes(q) ?? false)
      );
      if (hasColumnMatch) {
        autoExpand.add(table.tableName);
      }
    }

    return autoExpand;
  }, [tables, deferredQuery]);

  // WD-1299: 검색 중 사용자가 눌러 접은 자동 펼침 테이블과, 그 집합이 속한 검색어.
  // 왜: 자동 펼침 줄을 눌러도 expandedTables 에만 더해져 화면이 그대로였고 검색을 비우면 펼친 채 남았다.
  // 접힘을 따로 기억해 펼침 = 직접 펼침 || (자동 펼침 && !접음) 으로 판정한다.
  // 지연 검색어가 바뀌면(자동 펼침 집합이 새로 계산되므로) 접음 기록을 비워 다시 자동으로 펼친다 —
  // lastError 와 같은 렌더 중 상태 맞추기(이펙트로 하면 한 프레임 묵은 접힘이 보인다).
  // 비교는 거르기와 같은 소문자 검색어로 한다 — 대소문자만 바뀌어 같은 줄이 걸리면 접음을 지우지 않는다.
  const [collapsedSearchTables, setCollapsedSearchTables] = useState<Set<string>>(new Set());
  const [collapsedForQuery, setCollapsedForQuery] = useState('');
  const normalizedQuery = deferredQuery.toLowerCase();
  if (normalizedQuery !== collapsedForQuery) {
    setCollapsedForQuery(normalizedQuery);
    // 이미 비었으면 같은 참조를 돌려 다시 그리기·memo 목록 props 변화를 만들지 않는다
    setCollapsedSearchTables((prev) => (prev.size ? new Set() : prev));
  }
  const filteredTables = useMemo(() => {
    if (!deferredQuery.trim()) return tables;
    const q = deferredQuery.toLowerCase();

    return tables
      .map((table) => {
        const tableMatch = table.tableName.toLowerCase().includes(q)
          || (table.datasetName?.toLowerCase().includes(q) ?? false);
        const matchingColumns = table.columns.filter(
          (column) =>
            column.columnName.toLowerCase().includes(q)
            || (column.displayName?.toLowerCase().includes(q) ?? false)
        );

        if (tableMatch) return table;
        if (matchingColumns.length > 0) return { ...table, columns: matchingColumns };
        return null;
      })
      .filter(Boolean) as SchemaTable[];
  }, [tables, deferredQuery]);

  /**
   * 테이블 목록 키보드 이동 — 목록 전체를 Tab 정지 하나로 묶는다(roving tabindex, WD-526).
   *
   * 왜: 예전에는 테이블마다 「테이블 이름」「테이블명 삽입」「빠른 쿼리」 버튼이 모두 Tab 을 받아,
   * 데이터셋이 125개면 SQL 편집기까지 Tab 을 400번 넘게 눌러야 했다. 이제 Tab 은 지금 고른(활성) 테이블 한 줄에만
   * 멈추고, 테이블 사이는 위·아래 방향키(Home·End)로 옮긴다. 활성 줄의 삽입·빠른 쿼리 버튼과 펼친 컬럼은 그대로
   * Tab 으로 닿는다.
   */
  const [activeTable, setActiveTable] = useState<string | null>(null);
  const toggleRefs = useRef(new Map<string, HTMLButtonElement>());
  // 고른 테이블이 검색으로 사라지면 첫 테이블로 돌아가 Tab 정지가 늘 하나 남게 한다.
  const currentActive =
    activeTable && filteredTables.some((t) => t.tableName === activeTable)
      ? activeTable
      : (filteredTables[0]?.tableName ?? null);

  // 아래 핸들러는 memo 자식(SchemaTableList)에 넘기므로 useCallback 으로 참조를 고정한다 — 그래야 입력 렌더에서 목록을 건너뛴다.
  // 테이블 이름 버튼 ref 등록·해제(방향키 이동이 포커스를 옮길 때 쓴다)
  const registerToggleRef = useCallback((tableName: string, el: HTMLButtonElement | null) => {
    if (el) toggleRefs.current.set(tableName, el);
    else toggleRefs.current.delete(tableName);
  }, []);

  // 테이블 이름 클릭: 그 줄을 활성 줄로 삼고, 목록이 그린 지금 펼침(expanded)을 뒤집는다.
  // WD-1299: 접을 때는 직접 펼침에서 빼고 「검색 중 접음」에 넣어 자동 펼침 줄도 한 번에 접히게 하고,
  // 펼칠 때는 접음을 풀고 직접 펼침에 넣어 검색을 비워도 펼친 채 남긴다(자동 펼침이든 아니든 같은 규칙).
  // 자동 펼침이 아닌 줄이 접음 집합에 들어가도 판정에 쓰이지 않고 검색어가 바뀌면 비워진다.
  // 지금 펼침을 목록에서 받으므로 최신 상태를 읽으려 ref 를 둘 필요가 없고 참조(deps [])도 고정된다(memo 목록 유지, WD-1284).
  const handleToggle = useCallback((tableName: string, expanded: boolean) => {
    setActiveTable(tableName);
    const flip = (prev: Set<string>, add: boolean) => {
      const next = new Set(prev);
      if (add) next.add(tableName);
      else next.delete(tableName);
      return next;
    };
    setCollapsedSearchTables((prev) => flip(prev, expanded));
    setExpandedTables((prev) => flip(prev, !expanded));
  }, []);

  // 방향키·Home·End 로 걸러진 목록 안에서 포커스를 옮긴다.
  // WD-1395: 핸들러가 filteredTables 에 의존하면 검색어가 바뀔 때마다 새 참조가 모든 memo 줄로 내려가 남은 줄이 전부 다시 그려진다.
  // 그래서 최신 목록은 ref 로 읽고(deps []) 위치는 줄이 넘기는 테이블 이름으로 찾는다.
  // ref 는 렌더 중에 쓰지 않고 useLayoutEffect 로 갱신한다 — 렌더 중 ref 쓰기는 중단·재시도되는 렌더에서 값이 어긋날 수 있고,
  // layout effect 는 커밋 직후(브라우저가 키 입력을 받기 전)에 돌아 키 입력이 항상 화면에 보이는 목록을 따른다.
  const filteredTablesRef = useRef(filteredTables);
  useLayoutEffect(() => {
    filteredTablesRef.current = filteredTables;
  }, [filteredTables]);
  const handleTableKeyDown = useCallback((e: KeyboardEvent<HTMLButtonElement>, tableName: string) => {
    const list = filteredTablesRef.current;
    const index = list.findIndex((t) => t.tableName === tableName);
    if (index < 0) return;
    const last = list.length - 1;
    const next =
      e.key === 'ArrowDown' ? Math.min(index + 1, last)
      : e.key === 'ArrowUp' ? Math.max(index - 1, 0)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    const target = list[next];
    if (!target) return;
    setActiveTable(target.tableName);
    toggleRefs.current.get(target.tableName)?.focus();
  }, []);

  // WD-912: 목록이 비었을 때 오류 / 로딩 / 빈 상태를 구분한다 — 예전에는 무조건 「불러오는 중」이라 0건 응답과
  // 조회 실패도 영원히 로딩처럼 보였다. 데이터가 있으면(재조회 실패 포함) 아래 목록을 그대로 유지한다.
  // react-query 는 데이터 없는 오류에서 다시 조회를 시작하면 error 를 비우고 pending 으로 돌린다 — 그러면 다시 시도를
  // 누르는 순간 버튼(과 포커스)이 사라지므로, 마지막 오류를 기억해 재조회 동안 오류 UI 를 유지한다.
  // DashboardWidgetCard 의 lastError 와 같은 렌더 중 상태 맞추기(WD-912 리뷰 후속):
  // - 오류가 오면 늘 새 오류로 바꾼다 — 다시 실패한 뒤 자동 재조회(창 포커스 등) 동안 옛 문구가 보이지 않게.
  // - 조회가 성공하면(pending 아님·오류 없음) 지운다 — 남겨 두면 나중에 쿼리가 데이터 없이 다시 pending 이 될 때
  //   (쿼리 reset·캐시 제거) 로딩 대신 옛 오류가 보인다. 오프라인으로 멈춘(paused) 재조회는 pending 이라 지우지 않는다.
  // 기억은 오류가 있을 때만, 지우기는 오류가 없을 때만 해 두 갈래가 서로 배타적이다(끝없이 다시 그리지 않음).
  if (error != null) {
    if (error !== lastError) setLastError(error);
  } else if (!isLoading && lastError !== null) {
    setLastError(null);
  }
  const shownError = error ?? lastError;
  if (tables.length === 0) {
    if (shownError) {
      const detail = extractApiError(shownError, '');
      return (
        <div role="alert" className="flex flex-col items-start gap-2 p-3 text-xs">
          <p className="font-medium text-destructive">테이블 정보를 불러오지 못했습니다.</p>
          {detail && <p className="text-muted-foreground">{detail}</p>}
          {onRetry && (
            // WD-912: 진행 중 잠금은 native disabled 가 아니라 PendingButton(aria-disabled)으로 —
            // disabled 면 키보드로 누른 버튼의 포커스가 body 로 떨어진다(WD-637·WD-678).
            <PendingButton
              variant="outline"
              size="sm"
              className="h-8"
              // 잠금은 재조회 중 여부로 정한다 — 오프라인으로 멈춘 재조회는 잠그지 않아 다시 누를 수 있다.
              // isFetching 을 넘기지 않는 호출부는 「오류가 비었는데 오류 UI 가 보임 = 재조회 중」으로 추론한다.
              pending={isFetching ?? !error}
              onClick={onRetry}
            >
              다시 시도
            </PendingButton>
          )}
        </div>
      );
    }
    if (isLoading) {
      return (
        <div role="status" className="p-3 text-xs text-muted-foreground">
          테이블 정보를 불러오는 중...
        </div>
      );
    }
    return (
      <div className="p-3 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">표시할 테이블이 없습니다.</p>
        <p className="mt-1">볼 수 있는 데이터셋이 생기면 여기에 테이블과 컬럼이 보입니다.</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="px-2 py-1.5 border-b">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            // placeholder 는 접근 가능 이름이 아니라 입력이 이름 없는 텍스트 상자로 읽히므로
            // 입력 목적을 aria-label 로 명시한다 (WD-1288)
            aria-label="테이블 · 컬럼 검색"
            placeholder="테이블 · 컬럼 검색..."
            className="h-7 border-0 bg-transparent text-xs pl-7 pr-6 focus-visible:ring-1"
          />
          {searchQuery && (
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              onClick={() => {
                setSearchQuery('');
                // 버튼이 사라져도 키보드·스크린리더 사용자가 위치를 잃지 않게 검색 입력으로 초점을 옮긴다 (WD-1276, WCAG 2.4.3)
                searchInputRef.current?.focus();
              }}
              aria-label="검색어 지우기"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {filteredTables.length === 0 ? (
        <div className="p-4 text-center text-xs text-muted-foreground">
          일치하는 테이블이 없습니다
        </div>
      ) : (
        <SchemaTableList
          tables={filteredTables}
          expandedTables={expandedTables}
          searchExpandedTables={searchExpandedTables}
          collapsedSearchTables={collapsedSearchTables}
          currentActive={currentActive}
          dialectInfo={dialectInfo}
          onInsertAtCursor={onInsertAtCursor}
          registerToggleRef={registerToggleRef}
          onToggle={handleToggle}
          onActivate={setActiveTable}
          onKeyDown={handleTableKeyDown}
        />
      )}
    </div>
  );
});
