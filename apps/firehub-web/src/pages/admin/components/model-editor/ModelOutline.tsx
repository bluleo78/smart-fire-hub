import { PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchInput } from '@/components/ui/search-input';
import { SearchNoResult } from '@/components/ui/table-empty';
import type { OntologyElementMutations } from '@/hooks/queries/useOntologyElement';
import type { ReportDirty } from '@/hooks/useUnsavedChangesGuard';
import { isFocusLost } from '@/lib/focus-lost';
import { ONTOLOGY_NAME_MAX_LENGTH, validateDomain } from '@/lib/ontology-validation';
import { cn } from '@/lib/utils';
import type { OntologySchema } from '@/types/ontology';

import type { SchemaGraphSelection } from '../SchemaGraph';
import { useAutosaveText } from './useAutosaveText';

// 아웃라인이 처음 뜰 때 섹션마다 먼저 그리는 행 수(WD-1699) — 나머지는 이어지는 렌더에서 붙는다.
const INITIAL_OUTLINE_ROWS = 40;

interface Props {
  schema: OntologySchema;
  selected: SchemaGraphSelection | null;
  onSelect: (selection: SchemaGraphSelection) => void;
  // OntologyPage가 한 번만 호출한 useOntologyElementMutations의 반환값(EntityInspector/
  // RelationInspector와 동일한 규칙, Task 4 리뷰 IMP-1) — 도메인명 자동 저장(I-1, Task 6 리뷰)에 쓴다.
  mutations: OntologyElementMutations;
  // 관계 섹션 헤더의 "관계 추가" 버튼(Task 5) — 새 관계는 끝점(주어/목적어)을 생성 시점에 정해야 해서
  // (RelationInspector.tsx 주석 참고) 기존 요소 선택과는 다른 진입점이 필요하다. 미전달 시 버튼을
  // 숨긴다(현재는 항상 showEditor에서만 렌더돼 항상 전달되지만, 선택 방어를 남겨 둔다).
  onAddRelation?: () => void;
  // 타입 섹션 헤더의 "타입 추가" 버튼(S2 Task 6 백로그, Task 5 리뷰 M-8 이관) — 전체 문서 모달이
  // 유일한 엔티티 타입 생성 경로였는데, 모달을 지우면서 이 진입점이 새 편집기에 하나도 남지 않게
  // 되는 것을 막는다. onAddRelation과 대칭 — 생성 폼은 기존 요소 선택과 별개의 상태(모달 없음,
  // id 없음)이므로 같은 패턴으로 부모가 소유한다.
  onAddEntityType?: () => void;
  // 타입 삭제 확인 다이얼로그(DeleteTypeConfirm)의 포커스 복귀 대상(M-2, Task 6 리뷰) — 삭제
  // 트리거가 삭제 성공과 함께 사라지므로, 선택과 무관하게 항상 남아 있는 이 버튼이 대신 받는다
  // (DatasetMappingTab의 entityAddRef와 같은 패턴). OntologyPage가 소유하고 여기서는 ref만 붙인다.
  addEntityTypeButtonRef?: React.RefObject<HTMLButtonElement | null>;
  // 관계 생성 폼의 취소 시 초점 복귀 대상(WD-1384) — 폼을 연 「관계 추가」 버튼이 폼과 동시에
  // 사라지지 않는 유일한 상주 트리거라, 취소하면 이 버튼으로 바로 돌려준다(위 addEntityTypeButtonRef와
  // 대칭). OntologyPage가 소유하고 여기서는 ref만 붙인다.
  addRelationButtonRef: React.RefObject<HTMLButtonElement | null>;
  // 지금 고른 타입·관계의 목록 버튼에 붙는다(WD-1961) — 편집 패널을 닫을 때 OntologyPage 가 초점을 돌려준다.
  // 고른 것이 없거나 검색으로 걸러져 안 그려졌으면 current 는 null.
  selectedItemRef: React.RefObject<HTMLButtonElement | null>;
  // 도메인명 필드의 dirty(#484) — OntologyPage가 useDirtyAggregator로 다른 인스펙터 필드들과
  // OR-합산해 useUnsavedChangesGuard에 연결한다. 미전달 시(선택 안 함) 그냥 보고를 건너뛴다.
  onDirtyChange?: ReportDirty;
  // 좁은 본문에서 목록이 펼쳐져 있는지(WD-130) — 본문 폭이 넉넉하면(@min-[856px]/kg-body) 이 값과
  // 무관하게 항상 펼쳐진 패널이 보이고, 좁으면 false=얇은 접기 막대(ModelOutlineRail)·true=이 패널로
  // 바뀐다. 편집 패널과 한 번에 하나만 열리도록(좁을 때 둘 다 들어갈 폭이 없다) OntologyPage가 소유한다.
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  // 접기 막대의 「목록 펼치기」 버튼 ref(WD-130) — 접을 때 포커스를 돌려줄 곳이다(아래 포커스 관리 참고).
  railButtonRef: React.RefObject<HTMLButtonElement | null>;
  // WD-1697: 「타입 검색」·「관계 검색」 입력값을 페이지에 알린다 — 캔버스(SchemaGraph)가 검색 결과 개수를 낭독하고
  // sr-only 요약에 반영하기 위해서다. 아웃라인이 사라지면(읽기 모드 전환·온톨로지 전환) 둘 다 ''로 정리한다. 멱등이어야 한다.
  onSearchChange?: (search: { type: string; relation: string }) => void;
}

// 좁은 본문용 목록 접기 막대(WD-130) — 지식 모델 본문(@container/kg-body) 폭이 856px 미만이면 목록 패널
// 대신 이 얇은 막대만 남긴다. 「목록 펼치기」를 누르면 목록 패널이 겹치지 않고 붙어 캔버스를 밀어낸다.
// 넓은 본문에서는 목록이 항상 펼쳐져 있으므로 막대는 숨는다. w-10(40px)은 856px 미만 대역에서 캔버스
// 최소 280px + 편집 패널 320px과 함께 들어가도록(40+280+320=640) 가능한 한 얇게 둔 값이다.
// 목록 패널과 형제로 렌더해야 하므로(둘 다 본문 flex 줄의 항목) 별도 컴포넌트로 둔다.
export function ModelOutlineRail({
  expanded,
  onExpand,
  buttonRef,
}: {
  expanded: boolean;
  onExpand: () => void;
  buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div
      className={cn(
        'w-10 shrink-0 flex-col items-center border-r py-2',
        expanded ? 'hidden' : 'flex @min-[856px]/kg-body:hidden',
      )}
      data-testid="model-outline-rail"
    >
      <Button
        ref={buttonRef}
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        onClick={onExpand}
        aria-label="목록 펼치기"
        aria-expanded={false}
      >
        <PanelLeftOpen className="h-4 w-4" />
      </Button>
    </div>
  );
}

// 편집 모드 좌측 아웃라인 — 타입/관계를 목록으로 보여주고 클릭 시 선택 상태를 갱신한다.
// OntologyPage가 이 selected를 SchemaGraph에도 그대로 내려줘 캔버스 선택과 양방향으로 동기화된다.
// 요소 단위 편집 API가 id로 대화하므로(이름 지목은 리네임과 경합), id가 없는 요소(이론상 없어야 하지만
// 방어적으로)는 목록에서 제외한다 — 클릭해도 어느 요소를 저장해야 할지 알 수 없기 때문이다.
export default function ModelOutline({
  schema,
  selected,
  onSelect,
  mutations,
  onAddRelation,
  onAddEntityType,
  addEntityTypeButtonRef,
  addRelationButtonRef,
  selectedItemRef,
  onDirtyChange,
  expanded,
  onExpandedChange,
  railButtonRef,
  onSearchChange,
}: Props) {
  const entities = schema.entities.filter((e): e is typeof e & { id: number } => e.id != null);
  const relations = schema.relations.filter((r): r is typeof r & { id: number } => r.id != null);

  // 타입/관계 검색어(#415) — TypeFilterPanel과 동일한 패턴(SearchInput + 클라이언트 부분일치
  // 필터). 온톨로지가 커지면(수십~수백 타입/관계) 스크롤만으로 탐색하기 어려워, 아웃라인에도
  // 같은 검색 UX를 제공한다. 타입/관계는 서로 다른 텍스트 축(이름 vs subject→relation→object)을
  // 대상으로 하므로 검색어 state를 분리한다.
  const [entityFilter, setEntityFilter] = useState('');
  const [relationFilter, setRelationFilter] = useState('');
  // WD-1178: 0건 안내의 「검색 초기화」 뒤 초점을 자기 섹션 검색 입력으로 돌려주기 위한 ref
  // (SearchInput 의 inputRef + SearchNoResult 의 resetFocusRef). 섹션마다 따로 둬야 버튼이 자기 입력으로 간다.
  const entityInputRef = useRef<HTMLInputElement>(null);
  const relationInputRef = useRef<HTMLInputElement>(null);
  // WD-1697: 두 검색어가 바뀔 때마다 페이지에 현재 값을 알린다(캔버스 낭독·요약용).
  useEffect(() => {
    onSearchChange?.({ type: entityFilter, relation: relationFilter });
  }, [entityFilter, relationFilter, onSearchChange]);
  // WD-1697: 언마운트(또는 콜백 교체) 때 두 검색어를 비워, 사라진 아웃라인의 검색어가 캔버스에 남지 않게 한다.
  // 검색어마다 비웠다 다시 채우지 않도록 deps 는 콜백만 둔다(onDirtyChange 정리와 같은 패턴).
  useEffect(() => () => onSearchChange?.({ type: '', relation: '' }), [onSearchChange]);
  const entityQuery = entityFilter.trim().toLowerCase();
  const relationQuery = relationFilter.trim().toLowerCase();
  const filteredEntities = useMemo(
    () => entities.filter((e) => entityQuery === '' || e.type.toLowerCase().includes(entityQuery)),
    [entities, entityQuery],
  );
  const filteredRelations = useMemo(
    () =>
      relations.filter(
        (r) =>
          relationQuery === '' ||
          `${r.subject} → ${r.relation} → ${r.object}`.toLowerCase().includes(relationQuery),
      ),
    [relations, relationQuery],
  );
  // WD-1699: 타입이 많으면 「수정 모드」 클릭 안에서 행 수백 개를 한꺼번에 마운트·레이아웃해 클릭이 느려진다.
  // 마운트 첫 렌더(false)는 앞쪽 행만 그리고, React 가 이어서 돌리는 렌더(true)에서 전부 그린다.
  // 검색·개수·0건 안내는 전체 목록 기준이고, 여기서는 그리는 행만 자른다(앞쪽 행의 DOM·초점은 유지된다).
  const rowsReady = useDeferredValue(true, false);
  const visibleEntities = rowsReady ? filteredEntities : filteredEntities.slice(0, INITIAL_OUTLINE_ROWS);
  const visibleRelations = rowsReady ? filteredRelations : filteredRelations.slice(0, INITIAL_OUTLINE_ROWS);

  // 도메인명 자동 저장(I-1, Task 6 리뷰) — 전체 문서 모달이 유일한 도메인 편집 경로였는데, 모달을
  // 지우면서 편집 수단이 통째로 사라졌었다(patchDomain 뮤테이션·API는 있었지만 부르는 UI가 없었음).
  // 다른 필드(타입 이름 등)와 동일하게 useAutosaveText로 배선한다 — trim=true는 EntityInspector의
  // 타입 이름과 같은 이유(validateDomain도 trim 기준으로 검증하므로 전송도 맞춘다).
  const domainField = useAutosaveText(
    schema.domain,
    // WD-1716: 화면이 본 서버 값(baseline)을 기준값으로 실어 남의 변경을 덮어쓰지 않게 하고,
    // 충돌 창의 「다시 불러오기」가 도메인 칸을 서버 값으로 되돌리고 실패한 입력이 남는지 알 수 있게 options 를 넘긴다.
    (domain, { baseline, options }) =>
      mutations.patchDomain({ domain, expected: { domain: baseline } }, options),
    validateDomain,
    true,
  );

  // (#484) 도메인 필드가 dirty해지는 순간(입력 중/디바운스 대기/PATCH in-flight)을 부모에 보고한다.
  useEffect(() => {
    onDirtyChange?.(domainField.isDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domainField.isDirty]);
  // 언마운트 시(온톨로지 전환으로 아웃라인 자체가 사라질 때) false로 되돌려, 이미 사라진 필드의
  // dirty가 부모의 OR-합산에 계속 남아 있는 것을 막는다(마운트마다 재구독하지 않도록 deps=[]).
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const isSelected = (kind: SchemaGraphSelection['kind'], id: number) =>
    selected?.kind === kind && selected.id === id;

  // 접기/펼치기 포커스 관리(WD-130) — 포커스가 있던 쪽(막대 또는 패널)이 display:none이 되면 포커스가
  // body로 떨어져 키보드 사용자가 위치를 잃는다. 펼침 상태가 바뀐 직후 포커스를 잃었거나 숨은 쪽에
  // 남아 있으면 지금 보이는 쪽의 토글 버튼(펼치면 「목록 접기」, 접으면 「목록 펼치기」)으로 옮긴다.
  // 넓은 본문에서는 두 토글 버튼이 모두 숨어 있어(offsetParent=null) 아무것도 하지 않는다. 마운트가
  // 아니라 "값이 바뀐 때"만 돌도록 이전 값을 비교한다(StrictMode의 effect 이중 실행에도 마운트 직후
  // 포커스를 빼앗지 않게).
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const prevExpandedRef = useRef(expanded);
  useEffect(() => {
    if (prevExpandedRef.current === expanded) return;
    prevExpandedRef.current = expanded;
    const active = document.activeElement;
    const hiddenHas = (el: HTMLElement | null | undefined) =>
      !!el && el.offsetParent === null && el.contains(active);
    // 없음·body·건너뛰기 뒤 본문 main 도 잃음으로 본다(WD-980)
    const lost =
      isFocusLost(active) ||
      hiddenHas(railButtonRef.current?.parentElement) ||
      hiddenHas(panelRef.current);
    if (!lost) return;
    const target = expanded ? collapseButtonRef.current : railButtonRef.current;
    if (target && target.offsetParent !== null) target.focus();
  }, [expanded, railButtonRef]);

  return (
    // 원래는 창 폭 기준 `hidden xl:flex`(1280px 미만 통째로 숨김, #403 — 목록 w-64 + 편집 패널 w-80이
    // 캔버스를 짓누르던 것을 막으려고)였다. 그러면 1024px 노트북·태블릿에서 목록·편집 패널이 모두 사라져
    // 「첫 타입 만들기」가 수정 모드만 켜고 아무것도 열지 못했고(WD-130), 반대로 넓은 창에서 AI 챗
    // 패널(380px)을 열어 본문만 좁아지면 그대로 나와 캔버스를 짓눌렀다. 그래서 창 폭이 아니라 실제 남은
    // 본문 폭(OntologyPage의 @container/kg-body)을 기준으로 삼는다.
    // 기준 856px = 목록 w-64(256) + 캔버스 최소(280) + 편집 패널 w-80(320). 그 이상이면 지금처럼 항상
    // 펼쳐 두고, 미만이면 expanded일 때만 보인다(접혀 있으면 ModelOutlineRail). 본문이 536px(=256+280)
    // 미만이라 캔버스와 나란히 들어갈 수 없으면 펼친 목록이 캔버스 자리를 대신 차지한다(OntologyPage가
    // 캔버스 쪽을 숨긴다 — 겹치는 서랍이 아니라 같은 줄의 패널을 유지한다).
    <div
      ref={panelRef}
      className={cn(
        'w-64 shrink-0 flex-col overflow-hidden border-r',
        expanded
          ? 'flex @max-[536px]/kg-body:w-auto @max-[536px]/kg-body:flex-1 @max-[536px]/kg-body:border-r-0'
          : 'hidden @min-[856px]/kg-body:flex',
      )}
      data-testid="model-outline"
    >
      <div className="flex flex-col gap-1.5 px-4 pt-4 pb-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium uppercase text-muted-foreground">지식 모델</span>
          {/* 좁은 본문에서만 보이는 접기 버튼(WD-130) — 넓은 본문에서는 목록이 항상 펼쳐져 있어 숨긴다. */}
          <Button
            ref={collapseButtonRef}
            variant="ghost"
            size="icon-sm"
            className="@min-[856px]/kg-body:hidden"
            onClick={() => onExpandedChange(false)}
            aria-label="목록 접기"
            aria-expanded
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </Button>
        </div>
        <Label htmlFor="model-outline-domain" className="sr-only">
          도메인
        </Label>
        <Input
          id="model-outline-domain"
          className="h-8 text-sm font-medium"
          aria-invalid={domainField.error ? true : undefined}
          aria-describedby={domainField.error ? 'model-outline-domain-error' : undefined}
          // 도메인명 100자 상한(WD-1495) — 타입·속성·관계 이름 입력 칸과 같다. 서버가 최종 방어선.
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          value={domainField.value}
          onChange={(e) => domainField.onChange(e.target.value)}
          onBlur={domainField.onBlur}
        />
        {domainField.error && (
          // WD-1684: role="alert" — 도메인명 오류를 즉시 낭독(오류가 있을 때만 렌더되므로 평소엔 alert 가 없다)
          <p id="model-outline-domain-error" role="alert" className="text-xs text-destructive">
            {domainField.error}
          </p>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {/* 타입 섹션 */}
        <div className="mb-3">
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-xs font-medium uppercase text-muted-foreground">타입 {entities.length}개</span>
            {onAddEntityType && (
              <Button
                ref={addEntityTypeButtonRef}
                variant="ghost"
                size="icon-sm"
                onClick={onAddEntityType}
                aria-label="타입 추가"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          {entities.length > 0 && (
            <div className="px-2 pb-1.5">
              <SearchInput
                placeholder="타입 검색"
                aria-label="타입 검색"
                value={entityFilter}
                onChange={setEntityFilter}
                inputRef={entityInputRef}
                // WD-1519: 최소 클릭 타겟 32px. className 은 바깥 래퍼에만 걸려 안쪽 Input 이 h-9(36px)로 래퍼 밖으로 넘쳤으므로 [&_input]:h-8 로 함께 맞춘다
                // WD-1520: 래퍼용 text-xs 를 정리 — 입력 글자(자체 text-base md:text-sm)에 닿지 않고, 목록 행은 text-sm 이라 12px 은 의도가 아니다
                className="h-8 w-full [&_input]:h-8"
              />
            </div>
          )}
          <div className="space-y-0.5" data-testid="model-outline-entities">
            {visibleEntities.map((e) => {
              const active = isSelected('entity', e.id);
              return (
                <button
                  key={e.id}
                  ref={active ? selectedItemRef : undefined}
                  type="button"
                  onClick={() => onSelect({ kind: 'entity', id: e.id })}
                  aria-current={active ? 'true' : undefined}
                  data-testid={`outline-entity-${e.id}`}
                  className={cn(
                    'flex w-full items-center rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]',
                    active && 'bg-accent text-accent-foreground',
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{e.type}</span>
                </button>
              );
            })}
            {entities.length > 0 && filteredEntities.length === 0 && (
              <OutlineSearchNoResult label="타입 검색 결과" keyword={entityFilter.trim()} onReset={() => setEntityFilter('')} inputRef={entityInputRef} />
            )}
          </div>
        </div>

        {/* 관계 섹션 */}
        <div>
          <div className="flex items-center justify-between px-2 py-1">
            <span className="text-xs font-medium uppercase text-muted-foreground">관계 {relations.length}개</span>
            {onAddRelation && (
              <Button
                ref={addRelationButtonRef}
                variant="ghost"
                size="icon-sm"
                onClick={onAddRelation}
                aria-label="관계 추가"
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>
          {relations.length > 0 && (
            <div className="px-2 pb-1.5">
              <SearchInput
                placeholder="관계 검색"
                aria-label="관계 검색"
                value={relationFilter}
                onChange={setRelationFilter}
                inputRef={relationInputRef}
                // WD-1519: 타입 검색칸과 같은 이유로 래퍼·안쪽 Input 을 함께 32px 로 맞춘다
                // WD-1520: 타입 검색칸과 같은 이유로 래퍼용 text-xs 를 정리한다(입력 글자·목록 행 크기와 무관한 자리 표기)
                className="h-8 w-full [&_input]:h-8"
              />
            </div>
          )}
          <div className="space-y-0.5" data-testid="model-outline-relations">
            {visibleRelations.map((r) => {
              const active = isSelected('relation', r.id);
              return (
                <button
                  key={r.id}
                  ref={active ? selectedItemRef : undefined}
                  type="button"
                  onClick={() => onSelect({ kind: 'relation', id: r.id })}
                  aria-current={active ? 'true' : undefined}
                  data-testid={`outline-relation-${r.id}`}
                  className={cn(
                    // WD-1509: text-xs(28px)는 최소 32×32px 클릭 타겟 미달 — 같은 패널 타입 행(text-sm)과 높이·클릭 타겟을 맞춘다
                    'flex w-full items-center rounded px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-ring focus-visible:ring-[3px]',
                    active && 'bg-accent text-accent-foreground',
                  )}
                >
                  {/* WD-1962: 말줄임하면 도착 타입이 잘려 관계를 구별할 수 없어 줄바꿈한다(공백 없는 긴 이름 포함) */}
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {r.subject} → {r.relation} → {r.object}
                  </span>
                </button>
              );
            })}
            {relations.length > 0 && filteredRelations.length === 0 && (
              <OutlineSearchNoResult label="관계 검색 결과" keyword={relationFilter.trim()} onReset={() => setRelationFilter('')} inputRef={relationInputRef} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 개요 섹션(타입·관계) 검색 0건 안내 (WD-1178) — 읽기 모드 TypeFilterPanel(WD-1128)과 같은 공용 SearchNoResult
 * (검색어 인용 + 「검색 초기화」 + role=status 낭독)를 쓴다. 타입·관계가 동시에 0건일 수 있어 role=group + 이름으로
 * 어느 검색의 초기화 버튼인지 구분하고, 초기화 뒤 초점은 그 섹션 검색 입력(inputRef)으로 간다.
 * 좁은 개요 섹션 안이라 위아래 여백은 py-4(읽기 패널 pt-8 보다 작게) — 섹션 사이가 벌어지지 않게.
 */
function OutlineSearchNoResult({
  label,
  keyword,
  onReset,
  inputRef,
}: {
  label: string;
  keyword: string;
  onReset: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div role="group" aria-label={label} className="flex max-w-full flex-col items-center gap-3 px-2 py-4 text-center text-muted-foreground">
      <SearchNoResult searchKeyword={keyword} onResetSearch={onReset} resetFocusRef={inputRef} />
    </div>
  );
}
