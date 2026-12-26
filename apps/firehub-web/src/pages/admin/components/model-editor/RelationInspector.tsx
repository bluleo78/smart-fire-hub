import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { PendingSubmitButton } from '@/components/PendingSubmitButton';
import { RequiredMark } from '@/components/RequiredMark';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { type OntologyElementMutations, useInspectorMappingUsage } from '@/hooks/queries/useOntologyElement';
import { useSubmitGuard } from '@/hooks/useSubmitGuard';
import type { ReportDirty } from '@/hooks/useUnsavedChangesGuard';
import { FOCUS_RING } from '@/lib/focus-ring';
import { mappingUsageFor } from '@/lib/ontology-mapping-usage';
import { countRelationEdges } from '@/lib/ontology-type-nodes';
import {
  ONTOLOGY_NAME_MAX_LENGTH,
  validateRelationName,
  validateTripleUniqueness,
} from '@/lib/ontology-validation';
import { cn } from '@/lib/utils';
import type { GraphData, OntologySchema, Triple } from '@/types/ontology';

import MappingUsageWarning from './MappingUsageWarning';
import RelationEdgeImpact from './RelationEdgeImpact';
import { useAutosaveText } from './useAutosaveText';

interface Props {
  schema: OntologySchema;
  // relation=null이면 "새 관계 만들기" 폼을 보여준다(ModelOutline의 "관계 추가" 버튼이 진입점).
  // 기존 관계 선택은 항상 id를 가진다(ModelOutline이 id 없는 관계를 이미 걸러낸다).
  relation: (Triple & { id: number }) | null;
  // OntologyPage가 한 번만 호출한 useOntologyElementMutations의 반환값 — 여기서 훅을 다시
  // 호출하면 saveState가 갈라져 툴바 칩이 조용히 멈춘다(EntityInspector와 동일한 규칙, Task 4 리뷰 IMP-1).
  mutations: OntologyElementMutations;
  // WD-1674: 관계 삭제 확인 창이 함께 지워질 적재 간선 수를 세는 인스턴스 그래프(못 받았으면 undefined). 편집 모드에서만 쓴다.
  graph?: GraphData;
  // 생성 성공 시 호출 — 부모가 새로 만들어진 관계를 선택 상태로 전환한다.
  // 제출 직전 onSubmitStart 가 반환한 "그 제출 전용" 토큰을 함께 넘긴다 — 응답에 실려 오면 부모가
  // 현재 카운터와 비교해 같은 맥락의 응답인지 판정한다(맥락이 바뀌면 무시 — WD-1420).
  onCreated?: (relationId: number, submitToken?: number) => void;
  // 생성 폼 제출 직전 호출 — 카운터를 한 칸 올린 그 제출의 토큰을 반환한다(useCallback 안정 참조,
  // 미전달 시 토큰 없이 제출 → 응답이 실패-세이프로 무시되므로 생성 폼이 뜨는 곳은 반드시 넘긴다).
  onSubmitStart?: () => number;
  // 생성 폼을 취소했을 때 호출 — 부모가 "생성 중" 상태를 끈다.
  onCancel?: () => void;
  // 생성 요청이 시작되는 순간 호출(WD-1384) — 응답을 기다리는 동안 초점이 움직이기 전에
  // 부모(OntologyPage)가 인스펙터 안 초점을 기억해 두고, 지연 인스펙터 전환 뒤 그 초점으로 복구한다.
  onCreateRequestStart?: () => void;
  // 생성 요청이 실패해 끝나지 않았을 때 호출(WD-1384 리뷰 지적 1) — 기억한 복구 표식은 성공한 onCreated 가
  // 여는 대기 사이클에서만 쓰이는 것이므로 실패하면 부모가 지운다(EntityInspector 와 같은 규칙).
  onCreateFailed?: (submitToken?: number) => void;
  // 삭제 성공 시 호출 — 부모가 선택 상태를 비워 더 이상 존재하지 않는 관계를 계속 지목하지 않게 한다.
  onDeleted?: () => void;
  // 삭제 성공 시 포커스 복귀 폴백 대상(I-1, S2 최종 리뷰) — 닫히는 대화상자의 트리거가 onDeleted 로
  // 인스펙터가 갈아치워지며 함께 사라질 수 있어, 대화상자가 current 를 읽어 폴백으로 돌려준다.
  // 삭제 성공 때의 초점 복귀는 부모의 clearModelSelection 이 "지운 요소가 아직 현재 선택일 때만" 조건부로
  // 한다(WD-1376) — 이 ref 는 대화상자 닫힘 폴백에만 쓰인다. OntologyPage가 ModelOutline의 "타입 추가"
  // 버튼을 그대로 내려준다(타입 삭제와 동일한 대체 대상).
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  // (#484) 이름/설명 필드 중 하나라도 dirty면 알려준다 — OntologyPage가 useDirtyAggregator로
  // 다른 인스펙터/아웃라인과 OR-합산해 useUnsavedChangesGuard에 연결한다. relation===null(생성 폼)은
  // 자동저장이 아니므로 보고하지 않는다.
  onDirtyChange?: ReportDirty;
}

// 끝점(주어/목적어) 선택 — 생성 폼 전용. 엔티티 타입 목록에서 고른다. id 없는 타입(이론상 없어야
// 하지만 방어적으로)은 대상이 될 수 없으므로 제외한다 — ModelOutline/EntityInspector와 동일한 가드.
// Label을 htmlFor로 SelectTrigger에 연결한다(리뷰 M-1) — 이전에는 연결 없이 aria-label만으로
// 접근성 이름을 이중 선언해, 시각 라벨 클릭으로 포커스가 가지 않았다. htmlFor로 묶으면 aria-label
// 없이도 접근성 이름이 Label 텍스트로 정해져(getByLabel 셀렉터는 그대로 동작) — 다만 "<label for>가
// button(SelectTrigger)을 이름 짓는가"는 브라우저별 검증 없이 남아 있었고(I-3, S2 최종 리뷰), 이제는
// 이 두 컨트롤의 유일한 이름 원천이라 미검증에 기대는 위험이 커졌다. aria-labelledby로 이름을 직접
// 못박아 그 의존을 없앤다 — aria-label 이중 선언(M-1이 지적한 문제)은 다시 만들지 않는다.
function EndpointSelect({
  id,
  label,
  entities,
  value,
  onChange,
  required = false,
  invalid = false,
  describedBy,
  triggerRef,
}: {
  id: string;
  label: string;
  entities: Array<{ id: number; type: string }>;
  value: number | null;
  onChange: (id: number) => void;
  // WD-1208: 필수 칸이면 라벨에 별표(aria-hidden)를 보이고 트리거에 aria-required 를 단다.
  // invalid/describedBy 는 비운 끝점을 폼 오류 문구와 잇는다. 기본값이면 기존 동작 그대로.
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  // WD-1563: 트리거를 초점 이동 대상으로만 잡기 위한 참조 — 호출부(생성 폼)가 검증 실패 때 focus() 하도록
  // 넘긴다. 값 선택 등 다른 동작은 여기서 하지 않는다.
  triggerRef?: React.Ref<HTMLButtonElement>;
}) {
  const labelId = `${id}-label`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label id={labelId} htmlFor={id}>
        {required ? (
          <span>
            {label} <RequiredMark />
          </span>
        ) : (
          label
        )}
      </Label>
      <Select value={value != null ? String(value) : undefined} onValueChange={(v) => onChange(Number(v))}>
        <SelectTrigger
          ref={triggerRef}
          id={id}
          aria-labelledby={labelId}
          aria-required={required ? 'true' : undefined}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? describedBy : undefined}
        >
          <SelectValue placeholder="타입 선택" />
        </SelectTrigger>
        <SelectContent>
          {entities.map((e) => (
            <SelectItem key={e.id} value={String(e.id)}>
              {e.type}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// 새 관계 생성 폼 — 끝점(주어/목적어)은 오직 생성 시점에만 정할 수 있다. UpdateRelationRequest가
// 끝점을 아예 받지 않는 이유(수정 폼 쪽 주석 참고)와 대칭인 지점: 이 폼은 CreateRelationRequest가
// 요구하는 subjectTypeId/objectTypeId를 반드시 채워야 제출할 수 있다.
function CreateRelationForm({
  schema,
  mutations,
  onCreated,
  onSubmitStart,
  onCancel,
  onCreateRequestStart,
  onCreateFailed,
}: {
  schema: OntologySchema;
  mutations: OntologyElementMutations;
  onCreated?: (relationId: number, submitToken?: number) => void;
  onSubmitStart?: () => number;
  onCancel?: () => void;
  onCreateRequestStart?: () => void;
  onCreateFailed?: (submitToken?: number) => void;
}) {
  const entities = schema.entities.filter((e): e is typeof e & { id: number } => e.id != null);
  // 기본값을 entities[0]으로 미리 채우지 않는다(리뷰 M-2) — 그러면 주어=목적어=첫 타입인 자기 루프가
  // 화면에 보이지도 않게(placeholder가 값에 가려짐) 기본 선택되어, 사용자가 목적어 선택을 잊으면
  // 조용히 자기 루프 관계가 만들어진다. null로 시작해 placeholder("타입 선택")를 실제로 보여주고,
  // 아래 handleCreate가 미선택을 명시적으로 막는다.
  const [subjectTypeId, setSubjectTypeId] = useState<number | null>(null);
  const [objectTypeId, setObjectTypeId] = useState<number | null>(null);
  const [relationName, setRelationName] = useState('');
  const [description, setDescription] = useState('');
  // 에러를 둘로 나눈다(리뷰 N-3) — 이전에는 하나의 error state를 관계명 Input의 aria-invalid/
  // aria-describedby에 그대로 실어, "끝점을 선택하세요"처럼 실제 원인이 Select인 에러까지 관계명
  // 입력에 붙는 오귀속이 있었다. formError는 폼 전체(끝점 미선택) 문제, nameError는 관계명 자체
  // (공백/중복) 문제 — nameError만 관계명 Input의 접근성 속성과 연결한다.
  const [formError, setFormError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // 제출 중 버튼을 잠근다(리뷰 M-5) — 없으면 연타 시 POST가 두 번 나가고 두 번째는 (첫 번째가 만든)
  // 같은 트리플과 충돌해 400이 뜬다.
  // 버튼은 aria-disabled 로만 잠가 누른 초점을 지키고(WD-1988), 입력칸 Enter 로 하는 제출까지 guardSubmit 이 막는다.
  const guardSubmit = useSubmitGuard();
  const [submitting, setSubmitting] = useState(false);

  // WD-1563: 검증 실패 때 오류 칸으로 초점을 옮기기 위한 참조 — 옮기지 않으면 초점이 「관계 만들기」 버튼에
  // 남아 키보드·스크린리더 사용자가 고칠 칸을 Tab 으로 찾아야 한다(EntityInspector CreateEntityTypeForm WD-1546과 같은 까닭).
  const nameInputRef = useRef<HTMLInputElement>(null);
  const subjectSelectRef = useRef<HTMLButtonElement>(null);
  const objectSelectRef = useRef<HTMLButtonElement>(null);

  const subjectName = entities.find((e) => e.id === subjectTypeId)?.type ?? '';
  const objectName = entities.find((e) => e.id === objectTypeId)?.type ?? '';

  // 끝점을 바꾸면 두 에러 모두 지운다(리뷰 N-2) — 중복 에러는 끝점 조합에 의존하므로, 끝점을 바꿔서
  // 더 이상 중복이 아니게 됐는데도 이전 메시지가 남아있으면(사용자가 관계명 필드를 건드리기 전까지)
  // 이미 해결된 문제를 계속 경고하는 셈이 된다.
  const handleEndpointChange = (setter: (id: number) => void) => (id: number) => {
    setter(id);
    setFormError(null);
    setNameError(null);
  };

  const handleCreate = async () => {
    setFormError(null);
    setNameError(null);
    if (subjectTypeId == null || objectTypeId == null) {
      setFormError('주어/목적어 타입을 선택하세요.');
      // WD-1563: 첫 미선택 끝점으로 초점 이동 — 폼 오류 <p> 는 이미 role="alert" 라 WD-1208에서 낭독은 되어 있고,
      // 여기서는 "어느 칸이 문제인지"를 초점으로 가리킨다.
      (subjectTypeId == null ? subjectSelectRef : objectSelectRef).current?.focus();
      return;
    }
    // trim(리뷰 M-7) — EntityInspector의 타입/속성 이름과 동일한 이유: 앞뒤 공백이 있는 이름이
    // 검증은 통과하고 서버(trim하지 않음)엔 공백째 저장되면, 트리플 키가 화면에 보이는 이름과
    // 미묘하게 어긋난다. 검증·중복 비교·전송 모두 같은 trim된 값을 기준으로 한다.
    const trimmedName = relationName.trim();
    const relationError = validateRelationName(trimmedName, subjectName, objectName);
    if (relationError) {
      setNameError(relationError);
      // WD-1563: 포커스는 이 검증 실패 분기 안에서만 — onCreateRequestStart() 이후(서버 통신·WD-1384 부모
      // 초점 복구)에서는 절대 건드리지 않는다.
      nameInputRef.current?.focus();
      return;
    }
    // 트리플 중복(subject|relation|object)은 이제 여기서 먼저 막는다(리뷰 I-1) — 서버 400 문구
    // (파이프 구분)가 정상 사용 경로에 노출되면 이 파일 전역 제약을 어긴다. 서버 400은 동시 편집
    // 레이스(다른 세션이 먼저 같은 트리플을 만든 경우)에 대한 최종 방어선으로만 남는다.
    const duplicateError = validateTripleUniqueness(schema.relations, subjectName, trimmedName, objectName);
    if (duplicateError) {
      setNameError(duplicateError);
      nameInputRef.current?.focus(); // WD-1563: 위와 같은 이유 — 검증 실패 분기에서만
      return;
    }
    // 제출 순간 초점이 인스펙터 안에 있었는지 부모가 기억한다(WD-1384) — 성공하면 새 인스펙터의 첫 칸으로 초점을 이어 준다.
    onCreateRequestStart?.();
    setSubmitting(true);
    // 제출 토큰을 이 요청 전용으로 잡는다 — 검증을 통과해 실제로 POST 가 나가는 순간에만 잡는다.
    // 응답이 이 토큰을 그대로 되돌려 주므로, 제출 사이에 맥락이 바뀌어도 응답은 자기 제출의 자리에서만
    // 인정된다(공유 자격을 나눠 쓰지 않고 제출마다 새 토큰을 준다 — EntityInspector와 대칭, WD-1420).
    const submitToken = onSubmitStart?.();
    try {
      const result = await mutations.addRelation({
        subjectTypeId,
        relation: trimmedName,
        objectTypeId,
        description,
      });
      // relation.id는 타입상 optional(Triple)이지만 서버가 방금 생성한 관계라 항상 채워져 온다.
      if (result?.relation.id != null) {
        onCreated?.(result.relation.id, submitToken);
      } else {
        // 실패 응답(400 등) — 뮤테이션 공통 실행기가 오류를 삼켜 여기까지 undefined 로 온다. 생성이 끝나지
        // 않았으니 제출 순간 남긴 복구 표식을 함께 지운다(WD-1384 리뷰 지적 1, EntityInspector 와 동일).
        onCreateFailed?.(submitToken);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const errorId = 'new-relation-error';
  const formErrorId = 'new-relation-form-error';

  return (
    <div className="flex flex-col gap-4" data-testid="relation-inspector-create">
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium">새 관계 만들기</p>
        <p className="text-xs text-muted-foreground">
          끝점(주어/목적어)은 생성 후에는 바꿀 수 없습니다 — 다른 끝점이 필요하면 삭제하고 다시 만드세요.
        </p>
      </div>

      {entities.length === 0 ? (
        // 폼이 없어 초점을 받을 칸도 없다 — OntologyPage 가 data-form-notice 로 찾아 초점을 이 문구로 옮긴다(WD-2051).
        <p
          tabIndex={-1}
          data-form-notice
          className={cn('rounded-sm text-sm text-muted-foreground', FOCUS_RING)}
        >
          관계를 만들려면 먼저 타입을 하나 이상 정의하세요.
        </p>
      ) : (
        // <form>으로 감싸 Enter로도 제출된다(리뷰 M-6) — 버튼 클릭만 되던 이전에는 다른 폼들과
        // 상호작용 패턴이 어긋났다.
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void guardSubmit(handleCreate)();
          }}
        >
          <EndpointSelect
            id="new-relation-subject"
            label="주어 타입"
            entities={entities}
            value={subjectTypeId}
            onChange={handleEndpointChange(setSubjectTypeId)}
            required
            invalid={formError != null && subjectTypeId == null}
            describedBy={formErrorId}
            triggerRef={subjectSelectRef}
          />
          <EndpointSelect
            id="new-relation-object"
            label="목적어 타입"
            entities={entities}
            value={objectTypeId}
            onChange={handleEndpointChange(setObjectTypeId)}
            required
            invalid={formError != null && objectTypeId == null}
            describedBy={formErrorId}
            triggerRef={objectSelectRef}
          />

          {/* 폼 전체 에러(끝점 미선택) — 원인인 빈 끝점 select 에만 잇는다(WD-1208). 관계명 Input 에는
              묶지 않아 관계명 오귀속(리뷰 N-3)은 그대로 피한다. */}
          {formError && (
            <p id={formErrorId} role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            {/* WD-1208: 관계명은 필수 칸 — 별표(aria-hidden)와 aria-required 로 알린다. 관계 설명은 선택이라 표시 없음. */}
            <Label htmlFor="new-relation-name">
              <span>
                관계명 <RequiredMark />
              </span>
            </Label>
            <Input
              id="new-relation-name"
              ref={nameInputRef}
              maxLength={ONTOLOGY_NAME_MAX_LENGTH}
              aria-required="true"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? errorId : undefined}
              value={relationName}
              onChange={(e) => {
                setRelationName(e.target.value);
                setNameError(null);
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-relation-description">관계 설명</Label>
            <Input
              id="new-relation-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {nameError && (
            // WD-1563: role="alert" — 오류가 등장하는 즉시 스크린리더가 문구를 낭독한다(위 formError 와 같은 방식).
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {nameError}
            </p>
          )}

          <div className="flex gap-1.5">
            <PendingSubmitButton size="sm" className="gap-1.5" pending={submitting}>
              <Plus className="h-3.5 w-3.5" />
              관계 만들기
            </PendingSubmitButton>
            <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={submitting}>
              취소
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

// 편집 모드 우측 인스펙터 — 선택된 관계의 이름/설명을 편집하고 삭제한다. 끝점(주어/목적어)은 이
// 컴포넌트 안에서 절대 편집 가능한 입력으로 렌더되지 않는다 — 서버 계약(UpdateRelationRequest)
// 자체가 끝점을 받지 않는다: "끝점이 바뀌면 다른 관계"이기 때문이다(types/ontology.ts 주석 참고).
// 그래서 여기서는 끝점을 읽기 전용 텍스트로 보여주고, 바꾸고 싶다면 삭제 후 재생성하라고 안내한다.
export default function RelationInspector({
  schema,
  relation,
  mutations,
  graph,
  onCreated,
  onSubmitStart,
  onCancel,
  onCreateRequestStart,
  onCreateFailed,
  onDeleted,
  restoreFocusRef,
  onDirtyChange,
}: Props) {
  // relation === null: ModelOutline의 "관계 추가" 버튼으로 진입한 생성 폼.
  if (relation === null) {
    return (
      <CreateRelationForm
        schema={schema}
        mutations={mutations}
        onCreated={onCreated}
        onSubmitStart={onSubmitStart}
        onCancel={onCancel}
        onCreateRequestStart={onCreateRequestStart}
        onCreateFailed={onCreateFailed}
      />
    );
  }

  return (
    <EditRelationForm
      schema={schema}
      relation={relation}
      mutations={mutations}
      graph={graph}
      onDeleted={onDeleted}
      restoreFocusRef={restoreFocusRef}
      onDirtyChange={onDirtyChange}
    />
  );
}

// 기존 관계 편집 폼 — 별도 함수로 분리한 이유: relation이 non-null로 좁혀진 상태에서 훅(useAutosaveText)을
// 호출해야 하는데, 위 RelationInspector 본문에서 조기 return 뒤에 훅을 호출하면 렌더마다 훅 호출 개수가
// 달라져 react-hooks 규칙을 위반한다(생성 폼과 편집 폼은 같은 렌더에서 동시에 존재하지 않는다).
// schema는 트리플 중복 검사(validateTripleUniqueness)에 필요하다(리뷰 I-1) — 관계명을 리네임할 때
// 서버(OntologyElementService)도 PATCH에서 중복을 거부하는데, 로컬에서 막지 않으면 실패한 PATCH가
// useAutosaveText의 committed를 prevServerValue로 되돌리고 draft는 중복 이름 그대로 남아 그 필드가
// 영구 dirty가 된다(매 blur/디바운스마다 같은 PATCH가 재발사).
function EditRelationForm({
  schema,
  relation,
  mutations,
  graph,
  onDeleted,
  restoreFocusRef,
  onDirtyChange,
}: {
  schema: OntologySchema;
  relation: Triple & { id: number };
  mutations: OntologyElementMutations;
  graph?: GraphData;
  onDeleted?: () => void;
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  onDirtyChange?: ReportDirty;
}) {
  const nameField = useAutosaveText(
    relation.relation,
    (value, { baseline, options }) =>
      mutations.updateRelation(relation.id, { relation: value, expected: { relation: baseline } }, options),
    // blank 차단 다음에 중복 차단 — 끝점(주어/목적어)은 이 폼에서 고정이므로 트리플 중 관계명만
    // 바뀐다. excludeId로 관계 자기 자신을 목록에서 빼야 이름을 바꾸지 않는 편집(원래 이름 재입력)이
    // 스스로와 충돌해 중복으로 오진단되지 않는다.
    (value) =>
      validateRelationName(value, relation.subject, relation.object) ??
      validateTripleUniqueness(schema.relations, relation.subject, value, relation.object, relation.id),
    true, // trim(리뷰 M-7) — EntityInspector M-1과 동일한 이유: 검증·중복 비교·전송을 같은 정규화된 값으로.
  );
  const descriptionField = useAutosaveText(relation.description, (value, { baseline, options }) =>
    mutations.updateRelation(relation.id, { description: value, expected: { description: baseline } }, options),
  );
  // WD-129: 이 관계(트리플)를 쓰는 데이터셋 매핑 — 있으면 삭제 확인 창이 안내하고 삭제를 막는다(서버도 409 로 거부).
  // WD-1741: 캐시를 쓰는 대신 삭제 확인 창을 열 때 다시 묻는다(아래 onOpenChange).
  const { mappingUsage: ontologyMappingUsage, refetchOnOpen } = useInspectorMappingUsage(mutations.ontologyId);
  const mappingUsage = mappingUsageFor(ontologyMappingUsage, 'relation', relation.id);
  // WD-1674: 삭제 확인 창에 알릴 적재 간선 수. 간선 전체를 훑는 계산이라 이름 입력 키마다 다시 돌지 않게 메모한다
  // (그래프·관계·타입 목록이 바뀔 때만 다시 센다).
  const loadedEdgeCount = useMemo(
    () => countRelationEdges(graph, relation, schema.entities),
    [graph, relation, schema.entities],
  );

  // (#484) 이름/설명 필드 중 하나라도 dirty면 부모에 보고하고, 언마운트 시(다른 관계 선택으로
  // key={relation.id}가 바뀌거나 다른 종류 선택/생성 폼 전환) false로 되돌려 유령 dirty를 막는다
  // (EntityInspector의 EditEntityForm과 동일한 패턴).
  const isAnyDirty = nameField.isDirty || descriptionField.isDirty;
  useEffect(() => {
    onDirtyChange?.(isAnyDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAnyDirty]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const nameErrorId = `relation-name-error-${relation.id}`;

  return (
    <div className="flex flex-col gap-4" data-testid="relation-inspector">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`relation-endpoint-subject-${relation.id}`}>주어 타입</Label>
        {/* 읽기 전용 — Input이 아니라 정적 텍스트로 렌더해 편집 가능하다는 인상을 주지 않는다. */}
        <p
          id={`relation-endpoint-subject-${relation.id}`}
          className="rounded-md border bg-muted px-3 py-2 text-sm"
          data-testid="relation-endpoint-subject"
        >
          {relation.subject}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`relation-endpoint-object-${relation.id}`}>목적어 타입</Label>
        <p
          id={`relation-endpoint-object-${relation.id}`}
          className="rounded-md border bg-muted px-3 py-2 text-sm"
          data-testid="relation-endpoint-object"
        >
          {relation.object}
        </p>
      </div>

      <p className="text-xs text-muted-foreground" data-testid="relation-endpoint-hint">
        끝점(주어/목적어)은 수정할 수 없습니다. 다른 끝점으로 바꾸려면 이 관계를 삭제하고 새로 만드세요.
      </p>

      <div className="flex flex-col gap-1.5">
        {/* WD-1214: 편집 폼의 관계명도 생성 폼(WD-1208)과 같이 필수 칸 — 별표(aria-hidden)와 aria-required 로 알린다. 접근 이름은 「관계명」 그대로, 관계 설명은 선택이라 표시 없음. */}
        <Label htmlFor={`relation-name-${relation.id}`}>
          <span>
            관계명 <RequiredMark />
          </span>
        </Label>
        <Input
          id={`relation-name-${relation.id}`}
          aria-required="true"
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          aria-invalid={nameField.error ? true : undefined}
          aria-describedby={nameField.error ? nameErrorId : undefined}
          value={nameField.value}
          onChange={(e) => nameField.onChange(e.target.value)}
          onBlur={nameField.onBlur}
        />
        {nameField.error && (
          // WD-1684: role="alert" — 이름 오류가 생기는 즉시 스크린리더가 낭독한다(타입 이름 WD-1683 과 동일)
          <p id={nameErrorId} role="alert" className="text-xs text-destructive">
            {nameField.error}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`relation-description-${relation.id}`}>설명</Label>
        <Input
          id={`relation-description-${relation.id}`}
          value={descriptionField.value}
          onChange={(e) => descriptionField.onChange(e.target.value)}
          onBlur={descriptionField.onBlur}
        />
      </div>

      {/* FK CASCADE로 함께 사라지는 다른 요소는 없지만(엔티티 타입 삭제와 달리 파급 목록은 없다),
          실수 클릭 시 확인 절차·복구 수단이 전혀 없다는 결함(#419)을 막기 위해 범용
          DeleteConfirmDialog(엔티티 타입 삭제의 DeleteTypeConfirm과 같은 AlertDialog 패턴)를
          적용한다. 커스텀 본문(함께 지워질 목록)이 필요 없으므로 전용 컴포넌트 대신 범용을 그대로 쓴다. */}
      <DeleteConfirmDialog
        entityName="관계"
        itemName={`${relation.subject} → ${relation.relation} → ${relation.object}`}
        // WD-1674: 서버가 관계를 지울 때 Neo4j 에 적재된 간선도 함께 지운다 — 되돌릴 수 없으므로 확정 전에 수를 알린다.
        // 안내일 뿐이라 confirmDisabled 는 매핑 사용처만으로 정한다(그래프 조회 실패가 삭제를 막지 않는다).
        details={
          <>
            <MappingUsageWarning subject="이 관계는" usage={mappingUsage} />
            <RelationEdgeImpact loadedEdgeCount={loadedEdgeCount} />
          </>
        }
        confirmDisabled={mappingUsage != null}
        // WD-1741: 창을 열 때 사용처를 다시 묻는다 — 낡은 「사용 중」이 스스로 풀리게.
        onOpenChange={refetchOnOpen}
        // 닫힘 시 자동 복귀의 폴백 대상(use-dialog-focus-restore — 트리거가 닫힘과 함께 사라진 경우) —
        // 성공 핸들러의 무조건 focus() 는 부모의 조건부 복귀로 옮겼어도(WD-1376) 이 안전망은 그대로 쓴다
        // (EntityInspector의 DeleteTypeConfirm이 이미 이 ref 를 대화상자에 넘기는 것과 동일하다).
        restoreFocusRef={restoreFocusRef}
        onConfirm={() =>
          void mutations.deleteRelation(relation.id).then((result) => {
            if (!result) return;
            // 포커스 복귀는 부모가 한다(WD-1376) — 여기서 늘 focus() 를 불러도, 삭제 응답을 기다리는 사이
            // 다른 요소를 골라 입력 중이면 그 초점을 빼앗는다. 부모의 clearModelSelection 이 "지운 요소가 아직
            // 현재 선택일 때만" 초점을 옮기고 선택을 푼다(#328류 <body> 유실 회피 순서도 거기서 지킨다).
            onDeleted?.();
          })
        }
        trigger={
          <Button variant="outline" size="sm" className="gap-1.5 text-destructive" data-testid="relation-delete-trigger">
            <Trash2 className="h-3.5 w-3.5" />
            관계 삭제
          </Button>
        }
      />
    </div>
  );
}
