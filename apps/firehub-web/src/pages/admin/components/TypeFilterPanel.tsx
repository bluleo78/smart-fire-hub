import { memo, type RefObject, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import { SearchInput } from '@/components/ui/search-input';
import { SearchNoResult } from '@/components/ui/table-empty';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import type { TypePalette } from '@/lib/ontology-colors';
import { cn } from '@/lib/utils';
import type { EntityTypeDef, GraphData } from '@/types/ontology';

import { createNameMatcher, normalizeNameSearch } from './instance-graph-filter';
import { typeFilterPanelRootClass } from './type-filter-panel-root';

// 목록 식별자의 useDeferredValue 초기값 — 어떤 실제 식별자(숫자·null·undefined)와도 다른 고정 값이라 첫 렌더가 «아직 안 따라온 상태»가 된다.
const NO_LIST_KEY = '__unset__';

interface Props {
  // (#677 정리) 이 패널은 entities만 읽으므로 스키마 전체(domain/schemaVersion/relations)를 받을
  // 필요가 없다 — 호출부가 여러 온톨로지를 합친 목록을 넘길 때도 가짜 스키마 객체를 만들지 않아도 된다.
  entities?: EntityTypeDef[];
  graph?: GraphData;
  // WD-1641: null = 전체, 빈 Set = 0개 선택.
  activeTypes: Set<string> | null;
  // (#404) 클릭한 타입뿐 아니라 이 패널이 알고 있는 전체 타입 목록(allTypes)도 함께 넘긴다 —
  // 전체 표시(null) 상태에서 하나를 끄려면 호출자가 "전체 목록 - 클릭한 타입"을 계산해야
  // 하는데, 그 전체 목록의 단일 원본은 이 패널의 groups다(빈 스키마 폴백 등 예외를 이미 알고 있음).
  onToggle: (type: string, allTypes: string[]) => void;
  onReset: () => void;
  collapsed: boolean;
  // (#413) 툴바의 이름 검색어 — InstanceGraph가 캔버스에 적용하는 것과 같은 값을 받아 타입별
  // 개수 배지에도 반영한다. 스키마 탭처럼 검색 UI가 없는 호출부는 넘기지 않아도 되며, 그 경우
  // 배지는 지금처럼 전체 개수를 보여준다(생략 시 빈 문자열과 동일하게 동작).
  search?: string;
  // (#396) 현재 온톨로지 전체 타입에 색을 고정한 팔레트 — OntologyPage가 한 번 만들어 캔버스·
  // 인스펙터와 공유한다. 이 패널이 자체적으로 타입 목록을 모아 팔레트를 만들면(패널은 검색·
  // 그룹핑으로 목록을 걸러 렌더하므로) 같은 타입이 캔버스와 다른 색이 된다.
  palette: TypePalette;
  // WD-1641: 지식 모델의 「선택한 타입이 없습니다」 안내(SchemaGraph)가 「타입 필터 초기화」 뒤 초점을 돌려줄 수 있도록
  // 페이지가 이 패널의 「타입 검색」 입력 ref 를 소유해 넘긴다. 안 넘기면 패널이 자체 ref 를 쓴다(기존 동작 그대로).
  searchInputRef?: RefObject<HTMLInputElement | null>;
  // WD-1697: 「타입 검색」 입력값을 페이지에 알린다 — 지식 모델 캔버스(SchemaGraph)가 검색 결과 개수를 낭독하고
  // sr-only 요약에 반영하려면 이 패널의 로컬 검색어를 알아야 한다. 패널이 사라지면(편집 모드 전환·언마운트·콜백 교체)
  // ''로 정리해 낡은 검색어가 캔버스에 남지 않게 한다. 같은 값으로 여러 번 불려도 안전해야 한다(멱등).
  onSearchChange?: (q: string) => void;
  // WD-1722: 목록이 어느 온톨로지 것인지(식별자). 캐시된 온톨로지 A 에서 캐시된 B 로 바뀌면 목록은 비지 않은 채 통째로 교체되므로
  // «미뤄진 목록이 비어 있다»만으로는 처음 채우기를 알 수 없다 — 식별자가 미뤄진 값과 다르면 처음 채우기로 보고 앞 행만 먼저 그린다.
  // 같은 온톨로지의 재조회(식별자 동일)는 줄이지 않는다. 생략하면 식별자 비교는 하지 않는다.
  listKey?: number | null;
  // (WD-1785) 초점 칩이 사라지고 남은 칩도 없을 때 초점을 둘 자리. 안 넘기면 옮기지 않는다.
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}

// WD-1722: 목록이 처음 들어온 렌더에서 먼저 그리는 칩 수. 유형이 수백 개인 온톨로지에서 칩 전체를 한 렌더에 그리면
// 진입 직후 메인 스레드가 오래 막히므로 앞쪽만 먼저 그리고 나머지는 미뤄진 렌더에서 채운다(ModelOutline WD-1699 과 같은 방식).
const INITIAL_FILTER_ROWS = 40;

/** 그룹을 앞에서부터 합쳐 최대 n 행만 남긴다(WD-1722) — 비는 그룹은 버린다. */
function takeRows(groups: { label: string; visible: string[] }[], n: number) {
  const out: { label: string; visible: string[] }[] = [];
  let left = n;
  for (const g of groups) {
    if (left <= 0) break;
    const part = g.visible.slice(0, left);
    out.push({ label: g.label, visible: part });
    left -= part.length;
  }
  return out;
}

// resolution(임베딩/정확) 코드 → 표시 라벨. 그룹 헤더로 사용한다.
const RESOLUTION_LABEL: Record<string, string> = {
  embedding: '임베딩 해소',
  exact: '정확 매칭',
};

/**
 * 타입 필터 칩 한 줄 — WD-1281: 칩 하나를 토글하면 activeTypes 가 바뀌어 패널 전체가 다시 렌더되는데,
 * 100타입 모델에서는 바뀌지 않은 나머지 칩까지 매번 다시 그리게 된다. memo 로 감싸 props(활성 여부·색·개수)가
 * 그대로인 칩은 건너뛴다. count 가 undefined 면(그래프 미로드) 개수 배지를 그리지 않는다.
 */
const TypeFilterChip = memo(function TypeFilterChip({
  type,
  active,
  color,
  count,
  onToggle,
}: {
  type: string;
  active: boolean;
  color: string;
  count: number | undefined;
  onToggle: (type: string) => void;
}) {
  return (
    <button
      type="button"
      data-type-chip
      onClick={() => onToggle(type)}
      aria-pressed={active}
      className={cn(
        'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]',
        !active && 'opacity-35',
      )}
    >
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
      <span className="min-w-0 flex-1 truncate">{type}</span>
      {count !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );
});

// 좌측 타입 필터 패널 — flat 칩 범례(TypeLegend)를 대체.
// resolution별 그룹핑 + 패널 내 검색 + 개수 표시 + 토글 필터(activeTypes null = 전체 활성, 빈 Set = 0개 선택).
// 접기(collapsed) 시 폭 0으로 트랜지션해 캔버스를 넓힌다.
export default function TypeFilterPanel({ entities: entityList, graph, activeTypes, onToggle, onReset, collapsed, search = '', palette, searchInputRef, onSearchChange, listKey, fallbackFocusRef }: Props) {
  const [filter, setFilter] = useState('');
  // WD-1697: 검색어가 바뀔 때(또는 콜백이 새로 주어질 때) 페이지에 현재 값을 알린다.
  useEffect(() => {
    onSearchChange?.(filter);
  }, [filter, onSearchChange]);
  // WD-1697: 언마운트되거나 콜백이 바뀌면(예: 지식 모델 탭을 떠나 페이지가 콜백을 거둘 때) 이전 콜백에 ''를 알려
  // 사라진 입력의 검색어가 캔버스 요약·낭독에 남지 않게 한다. 검색어마다 비우지 않도록 deps 에 filter 를 넣지 않는다.
  useEffect(() => () => onSearchChange?.(''), [onSearchChange]);
  // WD-1128: 「검색 초기화」 뒤 초점을 타입 검색 입력으로 돌려주기 위한 ref(SearchNoResult 의 resetFocusRef).
  const ownFilterInputRef = useRef<HTMLInputElement>(null);
  const filterInputRef = searchInputRef ?? ownFilterInputRef;
  // (WD-1785) 다른 세션의 삭제 등으로 초점 칩이 사라지면 이웃 칩(없으면 대체 자리)으로 초점을 옮긴다.
  const removedChipFocus = useRemovedItemFocus({ selector: '[data-type-chip]', fallbackFocusRef });

  // resolution별로 타입을 그룹화.
  // (#407) entities는 왔지만 빈 배열인 경우는 "정상적으로 비어있는 온톨로지"이므로 데모
  // 타입으로 대체하지 않고 빈 그룹(= 빈 목록)을 그대로 반환해야 한다 — 예전엔 두 상태를
  // entities.length===0 하나로 뭉뚱그려 판별해, 방금 만든 빈 초안 온톨로지에서도 이전 온톨로지의
  // 데모 타입 6종이 실재하는 것처럼 표시됐다.
  // (#396) 로딩 중(entities === undefined)에도 마찬가지로 빈 목록을 반환한다 — 예전엔 색상표의 키
  // (데모 타입 6종)를 스켈레톤으로 보여줬는데, 그 색상표 자체가 사라졌을 뿐 아니라 실재하지 않는
  // 타입 이름을 잠시라도 보여주는 것은 #407이 막으려던 오인과 같은 부류다.
  const groups = useMemo(() => {
    const entities = entityList ?? [];
    const byResolution = new Map<string, string[]>();
    for (const e of entities) {
      const list = byResolution.get(e.resolution) ?? [];
      list.push(e.type);
      byResolution.set(e.resolution, list);
    }
    return [...byResolution.entries()].map(([resolution, types]) => ({
      label: RESOLUTION_LABEL[resolution] ?? resolution,
      types,
    }));
  }, [entityList]);

  // groups에 속한 전체 타입(검색 필터와 무관) — onToggle 호출 시 "null=전체" 해석에 쓸
  // 전체 타입 목록으로 그대로 전달한다(#404).
  const allTypes = useMemo(() => groups.flatMap((g) => g.types), [groups]);

  // 타입별 노드 개수(그래프 로드 후에만 표시).
  // (#413) InstanceGraph가 캔버스에 적용하는 이름 검색(name 부분일치, 대소문자 무시)과 동일한
  // 조건으로 세어야 한다 — 그렇지 않으면 검색 결과가 0건인데 배지만 전체 개수를 그대로 보여줘
  // 사용자가 데이터가 존재한다고 오인한다.
  // WD-1281: 타입마다 노드 전체를 다시 훑던(타입 수 × 노드 수) 계산을 그래프·검색어가 바뀔 때 한 번만 세는
  // Map 으로 바꾼다 — 칩 토글(activeTypes 변경)마다 다시 세지 않는다.
  // (WD-1748) 판정이 무시하는 공백·대소문자만 달라진 검색어로 다시 세지 않게, 다듬은 검색어를 의존성으로 쓴다.
  const normalizedSearch = normalizeNameSearch(search);
  const countsByType = useMemo(() => {
    const matchesName = createNameMatcher(normalizedSearch); // (WD-1748) 캔버스 필터와 같은 판정
    const counts = new Map<string, number>();
    for (const n of graph?.nodes ?? []) {
      if (!matchesName(n.name)) continue;
      counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
    }
    return counts;
  }, [graph, normalizedSearch]);
  // 칩에 넘길 토글 콜백 — 칩 행이 memo 로 렌더를 건너뛸 수 있도록 onToggle·allTypes 가 같으면 같은 함수를 준다.
  const handleToggle = useCallback((t: string) => onToggle(t, allTypes), [onToggle, allTypes]);
  // 필터 활성 여부 — activeTypes 가 null 이면 전체 활성, 빈 Set 이면 모두 꺼짐(WD-1641).
  const isActive = (t: string) => activeTypes === null || activeTypes.has(t);
  // 패널 내 검색어로 타입 이름을 부분일치 필터.
  const trimmedFilter = filter.trim();
  const q = trimmedFilter.toLowerCase();
  const matches = (t: string) => q === '' || t.toLowerCase().includes(q);
  // WD-1128: 그룹별 보이는 타입을 한 번만 계산해 렌더와 0건 판정이 같은 집합을 보게 한다
  // (따로 계산하면 두 조건이 어긋나 빈 패널이나 잘못된 0건 안내가 날 수 있다).
  const visibleGroups = groups
    .map((group) => ({ label: group.label, visible: group.types.filter(matches) }))
    .filter((group) => group.visible.length > 0);
  // 검색어(공백 제외)가 있는데 보이는 타입이 하나도 없으면 빈 패널 대신 공용 0건 안내를 띄운다.
  // 그룹이 0개(빈 온톨로지·로딩 중)면 검색 탓이 아니므로 allTypes.length > 0 일 때만 판정한다.
  const noResult = q !== '' && allTypes.length > 0 && visibleGroups.length === 0;

  // WD-1722: 처음 목록이 들어온 렌더(미뤄진 값이 아직 비어 있고 현재 목록에는 행이 있는 렌더)에서만 그룹을 앞에서부터 합쳐
  // INITIAL_FILTER_ROWS 개까지만 그린다. 이미 행이 떠 있는 뒤의 목록 교체(승인·편집 뒤 재조회)에서는 줄이지 않는다 —
  // 줄이면 목록이 깜박이고 40행 아래로 스크롤한 위치가 잘린다.
  // useDeferredValue(true,false) 대신 «행이 있는지»를 미루는 이유: 패널이 목록 도착 전에 이미 마운트돼 있어도 도착 렌더가 「처음」이 되어야 하기 때문.
  // 검색·0건 판정·allTypes·countsByType 는 위에서 전체 목록 기준으로 이미 계산했으므로 영향이 없다.
  // 초기값 false 를 주어, 이미 캐시된 목록으로 마운트한 경우에도 첫 렌더는 앞 40행만 그린다.
  const hasRows = (entityList?.length ?? 0) > 0;
  const deferredHasRows = useDeferredValue(hasRows, false);
  // 식별자도 미뤄서, 온톨로지가 바뀐 긴급 렌더(미뤄진 식별자 ≠ 현재 식별자)를 처음 채우기로 취급한다 — 미뤄진 렌더에서 전체를 채운다.
  const deferredKey = useDeferredValue<number | null | undefined | typeof NO_LIST_KEY>(listKey, NO_LIST_KEY);
  const firstPopulate = hasRows && (!deferredHasRows || (listKey !== undefined && deferredKey !== listKey));
  // 비용이 작아(그룹 수 × 40 이하) 메모하지 않고 렌더마다 계산한다.
  const renderedGroups = firstPopulate ? takeRows(visibleGroups, INITIAL_FILTER_ROWS) : visibleGroups;

  return (
    <div
      // 루트 클래스의 단일 원본은 typeFilterPanelRootClass — 목록 로딩 스켈레톤이 같은 함수로 같은
      // 폭·보더에 서야 교체 시 레이아웃이 밀리지 않으므로(WD-1041) 여기에 문자열을 따로 두지 않는다.
      className={typeFilterPanelRootClass(collapsed)}
      data-testid="type-filter-panel"
      // inert: 접힌 패널의 내부 컨트롤을 포커스 순서와 접근성 트리에서 동시에 제거한다(#327).
      // aria-hidden만으로는 접근성 트리에서만 빠지고 탭 스톱이 남아, 보이지 않는 곳에 포커스가 갇혔다.
      // w-0(+overflow-hidden)은 display:none/visibility:hidden이 아니라 포커스를 막지 못한다.
      inert={collapsed}
    >
      {/* 헤더 — 타이틀 + 전체 리셋(활성 필터가 있을 때만 노출). */}
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <span className="text-xs font-medium uppercase text-muted-foreground">타입 필터</span>
        {activeTypes !== null && (
          // WD-1986: 누르면 이 버튼이 사라져 초점이 body 로 빠지므로, 같은 패널의 「타입 검색」 입력으로 옮긴다
          // (table-empty 의 ResetButton 과 같은 순서 — 초기화 뒤 focus).
          <button
            type="button"
            onClick={() => {
              onReset();
              filterInputRef.current?.focus();
            }}
            className="text-xs text-primary hover:underline focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]"
          >
            전체
          </button>
        )}
      </div>

      {/* 패널 내 타입 검색(타입 다수 대비). */}
      <div className="px-4 pb-3">
        <SearchInput placeholder="타입 검색" aria-label="타입 검색" value={filter} onChange={setFilter} className="w-full" inputRef={filterInputRef} />
      </div>

      {/* resolution 그룹별 타입 목록. */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-4"
        data-testid="type-filter-list"
        onFocus={removedChipFocus.onFocus}
        onBlur={removedChipFocus.onBlur}
      >
        {noResult && (
          // WD-1128: InstanceGraph·TableEmptyRow 와 같은 래퍼 — 글자색 text-muted-foreground, max-w-full.
          // 긴 검색어는 SearchNoResultText 의 overflow-wrap:anywhere 가 줄바꿈하므로 break-all 은 쓰지 않는다.
          // role=group + 이름: 그래프 탐색 탭에선 InstanceGraph 도 자기 0건 안내(「검색 초기화」)를 함께 띄우므로,
          // 스크린리더가 이 버튼이 어느 검색(패널의 타입 검색)을 초기화하는지 구분하도록 영역에 이름을 준다.
          <div
            role="group"
            aria-label="타입 검색 결과"
            className="flex max-w-full flex-col items-center gap-3 px-2 pt-8 text-center text-muted-foreground"
          >
            <SearchNoResult searchKeyword={trimmedFilter} onResetSearch={() => setFilter('')} resetFocusRef={filterInputRef} />
          </div>
        )}
        {renderedGroups.map(({ label, visible }) => {
          return (
            <div key={label} className="mb-3">
              <div className="px-2 py-1 text-xs font-medium uppercase text-muted-foreground">{label}</div>
              <div className="space-y-0.5">
                {visible.map((t) => {
                  return (
                    <TypeFilterChip
                      key={t}
                      type={t}
                      active={isActive(t)}
                      color={palette.color(t)}
                      count={graph ? (countsByType.get(t) ?? 0) : undefined}
                      onToggle={handleToggle}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
