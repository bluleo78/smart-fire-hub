import { Plus, Trash2 } from 'lucide-react';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { RequiredMark } from '@/components/RequiredMark';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  type OntologyElementMutations,
  type UpdateOptions,
  useInspectorMappingUsage,
} from '@/hooks/queries/useOntologyElement';
import { useProgressiveReveal } from '@/hooks/useProgressiveReveal';
import { type ReportDirty,useDirtyAggregator } from '@/hooks/useUnsavedChangesGuard';
import { mappingUsageFor } from '@/lib/ontology-mapping-usage';
import { countTypeNodes } from '@/lib/ontology-type-nodes';
import {
  affectedRelationsFor,
  DATA_TYPES,
  isLastActiveEntityType,
  ONTOLOGY_NAME_MAX_LENGTH,
  RESERVED_PROPERTY_NAMES,
  RESOLUTIONS,
  validateEntityTypeName,
  validatePropertyName,
} from '@/lib/ontology-validation';
import type { ElementMappingUsage, EntityTypeDef, GraphData, OntologySchema, OntologyStatus, Property } from '@/types/ontology';

import DeleteTypeConfirm from './DeleteTypeConfirm';
import { InspectorPendingContext } from './inspectorPendingContext';
import MappingUsageWarning from './MappingUsageWarning';
import { useAutosaveText } from './useAutosaveText';

// 속성 행을 나눠 그리는 묶음 크기(WD-1742) — 첫 묶음이 화면에 바로 보이는 만큼이다.
const PROPERTY_ROW_BATCH = 8;
// 아직 안 그린 행 n 개의 자리 높이(WD-1742) — 행 하나는 안쪽 13.375rem(라벨 세 줄 포함) + 테두리 2px, 목록 간격(gap-2)은 0.5rem 이다. 브라우저 글꼴
// 크기를 바꿔도 맞게 rem 으로 둔다. 실제 화면에서 잰 값이라 PropertyRow 의 모양을 바꾸면 함께 고친다
// (ontology-property-rows.spec.ts 가 추가 폼이 밀리는지 지킨다).
const pendingRowsHeight = (rows: number) => `calc(${rows} * (13.875rem + 2px) - 0.5rem)`;
// 저장된 이름이 예약어인 행의 안내 문구(WD-1879) — 자리 상자도 같은 문구를 쓴다.
const RESERVED_NAME_NOTICE = '저장된 이름이 예약어라 값이 적재되지 않습니다. 이름을 바꿔 주세요.';

interface Props {
  schema: OntologySchema;
  // entity=null이면 "새 타입 만들기" 폼을 보여준다(ModelOutline의 "타입 추가" 버튼이 진입점,
  // RelationInspector의 relation=null 패턴과 대칭). 기존 타입 선택은 ModelOutline이 이미 id 없는
  // 엔티티 타입을 걸러내므로 항상 id를 가진다.
  entity: (EntityTypeDef & { id: number }) | null;
  // OntologyPage가 한 번만 호출한 useOntologyElementMutations의 반환값 — 여기서 훅을 다시
  // 호출하면 saveState가 갈라져 툴바 칩이 조용히 멈춘다(Task 4 리뷰 IMP-1).
  mutations: OntologyElementMutations;
  // 타입 삭제 성공 시 호출 — 부모가 선택 상태를 비워 더 이상 존재하지 않는 타입을 계속 지목하지 않게 한다.
  // 서버가 이 타입의 관계(FK CASCADE)도 함께 지우므로 삭제 결과의 지운 관계 id 를 함께 넘긴다 — 부모가
  // 기다리는 사이 그 관계를 골랐으면 같이 풀어야 한다(WD-1376 리뷰 후속 ②).
  onDeleted?: (removedRelationIds?: number[]) => void;
  // WD-1646: 삭제 확인 창이 「함께 삭제될 적재 노드」를 알리는 데 쓰는 인스턴스 그래프. 못 받았으면(불러오는 중·오류·읽기 제한) undefined.
  graph?: GraphData;
  // 생성 성공 시 호출 — 부모가 새로 만들어진 타입을 선택 상태로 전환한다(RelationInspector와 대칭).
  // 제출 직전 onSubmitStart 가 반환한 "그 제출 전용" 토큰을 함께 넘긴다 — 응답에 실려 오면 부모가
  // 현재 카운터와 비교해 같은 맥락의 응답인지 판정한다(맥락이 바뀌면 무시 — WD-1420).
  onCreated?: (entityTypeId: number, submitToken?: number) => void;
  // 생성 폼 제출 직전 호출 — 카운터를 한 칸 올린 그 제출의 토큰을 반환한다(useCallback 안정 참조,
  // 미전달 시 토큰 없이 제출 → 응답이 실패-세이프로 무시되므로 생성 폼이 뜨는 곳은 반드시 넘긴다).
  onSubmitStart?: () => number;
  // 생성 폼을 취소했을 때 호출 — 부모가 "생성 중" 상태를 끈다.
  onCancel?: () => void;
  // 생성 요청이 시작되는 순간 호출(WD-1384) — 제출 버튼이 disabled 되며 초점이 body 로 떨어지기 전에
  // 부모(OntologyPage)가 인스펙터 안 초점을 기억해 두고, 지연 인스펙터 전환 뒤 그 초점으로 복구한다.
  onCreateRequestStart?: () => void;
  // 생성 요청이 실패해 끝나지 않았을 때 호출(WD-1384 리뷰 지적 1) — 기억한 복구 표식은 성공한 onCreated 가
  // 여는 대기 사이클에서만 쓰이는 것이므로 실패하면 부모가 지운다. 남겨 두면 다음 선택의 대기 사이클이 그 표식을
  // 복구 근거로 읽어, 초점을 받지 않는 곳(캔버스 노드 등)을 눌렀는데도 초점을 인스펙터로 빼앗는다.
  onCreateFailed?: (submitToken?: number) => void;
  // 타입 삭제 확인 다이얼로그 닫힘 시 포커스 복귀 폴백 대상(M-2, Task 6 리뷰) — 트리거가 닫힘과 함께
  // 사라질 수 있어 DeleteTypeConfirm.tsx로 그대로 전달한다. 삭제 성공 때의 초점 복귀는 부모의
  // clearModelSelection 이 "지운 요소가 아직 현재 선택일 때만" 조건부로 한다(WD-1376) — 이 ref 는
  // 대화상자 닫힘 폴백에만 쓰인다.
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  // 선택된 온톨로지의 생명주기 상태(M-4.2, S2 최종 리뷰) — active 온톨로지의 마지막 엔티티 타입은
  // 서버(OntologyElementService.deleteEntityType)가 "엔티티 타입은 최소 1개 이상이어야 합니다."
  // 400으로 거부한다. 로컬에서 이 조건을 몰라 삭제 트리거를 그대로 활성화해 두면 이 파일 전역
  // 제약(서버 문구가 정상 사용에 노출되면 안 된다)을 어긴다. 생성 폼(entity===null)에는 필요 없다.
  status?: OntologyStatus;
  // (#484) 이 타입의 모든 자동저장 필드(타입명/설명/명명규칙 + 속성 행들) 중 하나라도 dirty면
  // 알려준다 — OntologyPage가 useDirtyAggregator로 다른 인스펙터/아웃라인과 OR-합산해
  // useUnsavedChangesGuard에 연결한다. entity===null(생성 폼)은 자동저장이 아니므로 보고하지 않는다.
  onDirtyChange?: ReportDirty;
}

interface PropertyRowProps {
  entityType: string;
  property: Property & { id: number };
  existingNames: string[];
  // 반환값(성공 시 데이터, 실패 시 undefined)을 그대로 되돌려줘야 한다 — useAutosaveText의 commit()이
  // 이 값을 보고 실패한 편집을 dirty로 되돌린다(Task 4 리뷰 C-1). void로 삼켜버리면 실패가 안 보인다.
  // 속성 id 를 인자로 받는 하나의 안정 콜백이다(WD-1355) — 행마다 인라인 함수를 만들면 memo 가 매번 깨진다.
  onUpdate: (
    propertyId: number,
    req: {
      name?: string;
      description?: string;
      dataType?: 'text' | 'number' | 'date';
      unit?: string;
      // WD-1671: 이 칸에서 마지막으로 본 서버 값 — 서버가 지금 값과 비교해 다르면 409 충돌이다.
      expected?: { name?: string; description?: string; dataType?: string; unit?: string };
    },
    // WD-1671·WD-1734: 충돌 창 「다시 불러오기」 뒤 입력값 맞춤과 「값을 들고 있음」 알림.
    opts?: UpdateOptions,
  ) => unknown;
  onDelete: (propertyId: number) => void;
  // WD-129: 이 속성을 쓰는 데이터셋 매핑 — 있으면 삭제 확인 창이 안내하고 삭제를 막는다(서버도 409 로 거부).
  mappingUsage: ElementMappingUsage | null;
  // WD-1741: 삭제 확인 창의 열림·닫힘 — 열 때 사용처를 다시 묻는다. 행이 memo 라 안정적인 콜백을 넘긴다.
  onDeleteOpenChange: (open: boolean) => void;
  // (#484) 이 행(이름/단위/설명 3필드 OR)의 dirty 상태를 부모(EditEntityForm)의 useDirtyAggregator에
  // 보고한다 — 행마다 key(property.id)로 makeReporter를 받아 독립적으로 보고한다.
  onDirtyChange: ReportDirty;
}

// 속성 행의 자료형 칸(WD-1742) — Radix Select 는 닫혀 있어도 목록을 문서 밖 조각에 그려 둔다. 속성이 많은 타입에서는 이 목록들이
// 타입 전환을 멈추게 하므로, 초점·포인터가 처음 닿을 때 만든다. 열 때가 아니라 초점 때인 까닭: 닫힌 채 글자를 쳐 고르는
// 키보드 조작이 목록 항목을 읽는다.
function PropertyTypeSelect({
  id,
  label,
  dataType,
  onChange,
}: {
  // 보이는 라벨(htmlFor)이 가리키는 id(WD-1780)
  id: string;
  label: string;
  dataType: 'text' | 'number' | 'date';
  onChange: (dataType: 'text' | 'number' | 'date') => void;
}) {
  const [listReady, setListReady] = useState(false);
  const prepareList = () => setListReady(true);

  return (
    <Select value={dataType} onValueChange={onChange} onOpenChange={prepareList}>
      <SelectTrigger id={id} aria-label={label} className="w-full" onFocus={prepareList} onPointerEnter={prepareList}>
        {/* 값을 직접 준다 — 목록이 없으면 Radix 가 선택 항목의 글자를 채우지 못한다 */}
        <SelectValue>{dataType}</SelectValue>
      </SelectTrigger>
      {listReady && (
        <SelectContent>
          {DATA_TYPES.map((dt) => (
            <SelectItem key={dt} value={dt}>
              {dt}
            </SelectItem>
          ))}
        </SelectContent>
      )}
    </Select>
  );
}

// 속성 삭제 버튼과 확인 창(WD-1742) — 행마다 닫힌 창을 들고 있지 않도록 처음 누른 뒤부터만 창을 만든다. 만든 창은 닫힘
// 애니메이션을 위해 남긴다. 창을 여는 Radix Trigger 가 없으므로 트리거가 알려 주던 aria 속성과 초점 복귀 대상을 직접 준다.
function PropertyDeleteButton({
  label,
  itemName,
  mappingUsage,
  onConfirm,
  onOpenChange,
}: {
  label: string;
  itemName: string;
  mappingUsage: ElementMappingUsage | null;
  onConfirm: () => void;
  // WD-1741: 창의 열림·닫힘 — 열 때 사용처를 다시 묻는다.
  onOpenChange: (open: boolean) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [dialogReady, setDialogReady] = useState(false);
  // 이 버튼은 창을 직접 열어 Radix 가 열림을 알리지 않으므로, 여닫는 길을 하나로 모아 부모에도 알린다(WD-1741).
  const changeOpen = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        size="icon"
        className="shrink-0"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setDialogReady(true);
          changeOpen(true);
        }}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
      {dialogReady && (
        <DeleteConfirmDialog
          entityName="속성"
          itemName={itemName}
          open={open}
          onOpenChange={changeOpen}
          restoreFocusRef={buttonRef}
          onConfirm={onConfirm}
          details={<MappingUsageWarning subject="이 속성은" usage={mappingUsage} />}
          confirmDisabled={mappingUsage != null}
        />
      )}
    </>
  );
}

// 속성 한 행 — 이름/타입/단위/설명을 각각 독립적으로 자동 저장한다. 배열 안에서 훅을 쓰므로
// 반드시 별도 컴포넌트로 분리해야 한다(같은 렌더에서 훅 호출 횟수가 배열 길이에 따라 달라지면
// react-hooks 규칙 위반) — key={property.id}로 속성이 추가/삭제될 때만 마운트/언마운트된다.
// memo 로 감싸 props 가 바뀐 행만 다시 그린다(WD-1355) — 행마다 입력칸·자동 저장 훅이 여럿이라, 부모(EditEntityForm)가
// 다른 이유(타입 이름 입력, 매핑 사용처 조회 상태)로 다시 그려질 때 모든 행이 함께 그려지면 클릭 응답이 막힌다.
const PropertyRow = memo(function PropertyRow({
  entityType,
  property,
  existingNames,
  onUpdate,
  onDelete,
  mappingUsage,
  onDeleteOpenChange,
  onDirtyChange,
}: PropertyRowProps) {
  const nameField = useAutosaveText(
    property.name,
    (name, { baseline, options }) =>
      onUpdate(property.id, { name, expected: { name: baseline } }, options),
    (name) => validatePropertyName(name, entityType, existingNames, property.name),
    true, // trim(M-1) — 검증(validatePropertyName)의 예약어/중복 비교가 trim된 값 기준이므로 전송도 맞춘다.
  );
  // 단위는 PATCH 3-값 의미론(types/ontology.ts의 UpdatePropertyRequest 주석 참고: null=변경 없음,
  // ''=지우기)이라 빈 문자열을 그대로 커밋해야 "지우기"가 된다 — 다른 텍스트 필드처럼 값 그대로
  // onUpdate에 실어 보낸다.
  const unitField = useAutosaveText(property.unit ?? '', (unit, { baseline, options }) =>
    onUpdate(property.id, { unit, expected: { unit: baseline } }, options),
  );
  const descriptionField = useAutosaveText(property.description, (description, { baseline, options }) =>
    onUpdate(property.id, { description, expected: { description: baseline } }, options),
  );
  // WD-1734: 선택 상자도 고른 값을 들고 있는다 — 「재시도」할 수 있는 실패면 고른 값이 남아 보이고, 원래 값을 다시 고르면 그 실패가
  // 거둬진다. 거부된 값은 되돌아간다(commitValue).
  const dataTypeField = useAutosaveText(property.dataType ?? 'text', (dataType, { baseline, options }) =>
    onUpdate(property.id, { dataType: dataType as NonNullable<Property['dataType']>, expected: { dataType: baseline } }, options),
  );

  // (#484) 이 행의 네 필드 중 하나라도 dirty면 부모에 OR로 보고한다. property.id가 key라
  // 행이 삭제/재정렬돼도 makeReporter가 안정적으로 같은 슬롯을 갱신한다.
  const rowIsDirty = nameField.isDirty || unitField.isDirty || descriptionField.isDirty || dataTypeField.isDirty;
  useEffect(() => {
    onDirtyChange(rowIsDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowIsDirty]);
  // 행 삭제로 언마운트될 때 슬롯을 false로 비워, 삭제 당시 dirty였던 값이 aggregator에 유령으로
  // 남아 다른 행이 모두 clean인데도 이탈 가드가 계속 뜨는 것을 막는다.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const nameErrorId = `property-name-error-${property.id}`;
  // WD-1879: 예약 전에 저장된 이름은 저장을 막지 않지만 값이 적재되지 않으므로, 오류가 아닌 안내로 이름 변경을 권한다.
  const reservedNoticeId = `property-name-reserved-${property.id}`;
  const showReservedNotice = !nameField.error && RESERVED_PROPERTY_NAMES.has(property.name);
  // WD-1989: 접근 이름과 삭제 확인 창에 쓰는 대상 표기. 속성이 여럿이면 타입 이름만으로는 어느 행의 칸·삭제 버튼인지
  // 가릴 수 없어 속성 이름을 넣는다. 입력 중 값(nameField.value)이 아니라 저장된 이름을 써, 글자를 칠 때마다
  // 접근 이름이 바뀌거나 빈 칸에서 대상이 사라지지 않게 한다.
  const target = `${entityType}.${property.name}`;

  return (
    <div className="flex flex-col gap-3 rounded border p-2" data-testid={`property-row-${property.id}`}>
      {/* WD-188: 편집 패널은 320px 고정이라 이름·자료형·단위·삭제를 한 줄에 두면 이름 칸 글자 영역이
          17px 만 남아 「floors」가 「flo」로, 자료형이 「numbe」로 잘렸다. 그래서 두 줄로 나눈다 —
          1줄 = 이름(남는 폭 전부) + 삭제, 2줄 = 자료형 + 단위(반씩). DOM 순서를 화면 순서와 같게 둬
          Tab 이 이름 → 삭제 → 자료형 → 단위 → 설명으로 보이는 대로 흐른다(CSS 로 위치만 옮기면
          포커스 순서가 화면과 어긋난다). 삭제는 확인 창을 거치므로 Tab 길목에 있어도 바로 지워지지 않는다. */}
      {/* WD-1780: 값이 차 있어도 칸의 뜻을 알 수 있게 보이는 라벨을 둔다. 삭제 버튼은 이름 입력과 한 줄에 두고 오류는 그 아래에
          내어, 오류가 떠도 버튼이 입력 옆에 남는다. 필드 간격(gap-3)은 라벨~입력(space-y-2)보다 넓어 라벨이 자기 칸에 붙어 보인다. */}
      <div className="min-w-0 space-y-2">
        {/* 필수 칸은 타입 이름과 같이 별표(aria-hidden)로 보이고 aria-required 로 알린다 */}
        <Label htmlFor={`property-name-${property.id}`}>
          <span>
            이름 <RequiredMark />
          </span>
        </Label>
        <div className="flex items-center gap-1.5">
          <Input
            id={`property-name-${property.id}`}
            className="min-w-0 flex-1"
            aria-required="true"
            aria-label={`${target} 속성 이름`}
            aria-invalid={nameField.error ? true : undefined}
            aria-describedby={nameField.error ? nameErrorId : showReservedNotice ? reservedNoticeId : undefined}
            maxLength={ONTOLOGY_NAME_MAX_LENGTH}
            value={nameField.value}
            onChange={(e) => nameField.onChange(e.target.value)}
            onBlur={nameField.onBlur}
          />
          {/* 확인 없이 즉시 삭제되던 결함(#419) — 엔티티 타입 삭제(DeleteTypeConfirm)와 동일한
              AlertDialog 패턴을 범용 DeleteConfirmDialog로 적용한다. 속성 삭제는 FK CASCADE 파급이
              없어(커스텀 목록 불필요) 전용 컴포넌트 대신 범용을 그대로 쓴다. */}
          <PropertyDeleteButton
            label={`${target} 속성 삭제`}
            itemName={target}
            mappingUsage={mappingUsage}
            onConfirm={() => onDelete(property.id)}
            onOpenChange={onDeleteOpenChange}
          />
        </div>
        {/* WD-1683: role="alert" — 오류가 생기는 즉시 스크린리더가 낭독한다(생성 폼 WD-1546 과 동일) */}
        {nameField.error && (
          <p id={nameErrorId} role="alert" className="text-xs text-destructive">
            {nameField.error}
          </p>
        )}
        {showReservedNotice && (
          <p id={reservedNoticeId} className="text-xs text-warning">
            {RESERVED_NAME_NOTICE}
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`property-type-${property.id}`}>타입</Label>
          <PropertyTypeSelect
            id={`property-type-${property.id}`}
            label={`${target} 속성 타입`}
            dataType={dataTypeField.value as NonNullable<Property['dataType']>}
            onChange={dataTypeField.commitValue}
          />
        </div>
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`property-unit-${property.id}`}>단위</Label>
          <Input
            id={`property-unit-${property.id}`}
            aria-label={`${target} 속성 단위`}
            value={unitField.value}
            onChange={(e) => unitField.onChange(e.target.value)}
            onBlur={unitField.onBlur}
          />
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        <Label htmlFor={`property-description-${property.id}`}>설명</Label>
        <Input
          id={`property-description-${property.id}`}
          aria-label={`${target} 속성 설명`}
          value={descriptionField.value}
          onChange={(e) => descriptionField.onChange(e.target.value)}
          onBlur={descriptionField.onBlur}
        />
      </div>
    </div>
  );
});

// 새 엔티티 타입 생성 폼 — RelationInspector의 CreateRelationForm과 대칭. 전체 문서 모달이 유일한
// 생성 경로였는데(Task 6에서 제거), 그 자리를 대체한다. 관계와 달리 끝점 개념이 없어 필드는 편집
// 폼과 거의 같다 — 다만 자동 저장 대상이 아니라(아직 서버에 없는 대상을 PATCH할 수 없다) 명시적
// "타입 만들기" 버튼으로만 커밋된다.
function CreateEntityTypeForm({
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
  onCreated?: (entityTypeId: number, submitToken?: number) => void;
  onSubmitStart?: () => number;
  onCancel?: () => void;
  onCreateRequestStart?: () => void;
  onCreateFailed?: (submitToken?: number) => void;
}) {
  const existingTypeNames = schema.entities.map((e) => e.type);
  const [type, setType] = useState('');
  const [description, setDescription] = useState('');
  const [naming, setNaming] = useState('');
  const [resolution, setResolution] = useState<'embedding' | 'exact'>('embedding');
  // WD-1546: 검증 실패 때 오류 칸으로 초점을 옮기기 위한 참조 — 옮기지 않으면 초점이 「타입 만들기」 버튼에
  // 남아 키보드·스크린리더 사용자가 고칠 칸을 Tab 으로 찾아야 한다(OntologyCreateDialog WD-818과 같은 까닭).
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // 제출 중 버튼을 잠근다(RelationInspector M-5와 동일한 이유) — 연타 시 같은 이름으로 두 번
  // POST되면 두 번째는 첫 번째가 만든 타입과 이름이 충돌해 400이 뜬다.
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async () => {
    setNameError(null);
    // trim(EntityInspector M-1과 동일한 이유) — validateEntityTypeName도 trim 기준으로 검증하므로
    // 전송도 맞춘다.
    const trimmedType = type.trim();
    const error = validateEntityTypeName(trimmedType, existingTypeNames);
    if (error) {
      setNameError(error);
      // WD-1546: 포커스는 이 검증 실패 분기 안에서만 — onCreateRequestStart() 이후(서버 통신·WD-1384 부모
      // 초점 복구)에서는 절대 건드리지 않는다.
      nameInputRef.current?.focus();
      return;
    }
    // 제출 버튼이 disabled 되기 전 순간에만 인스펙터 안 초점을 읽을 수 있다(WD-1384) — setSubmitting(true)
    // 뒤에는 브라우저가 비활성화된 버튼의 초점을 body 로 빼가 기록이 불가능하다.
    onCreateRequestStart?.();
    setSubmitting(true);
    // 제출 토큰을 이 요청 전용으로 잡는다 — 검증을 통과해 실제로 POST 가 나가는 순간에만 잡는다.
    // 응답이 이 토큰을 그대로 되돌려 주므로, 제출 사이에 맥락이 바뀌어도 응답은 자기 제출의 자리에서만
    // 인정된다(공유 자격을 나눠 쓰지 않고 제출마다 새 토큰을 준다 — WD-1420).
    const submitToken = onSubmitStart?.();
    try {
      const result = await mutations.addEntityType({ type: trimmedType, description, naming, resolution });
      if (result?.entityType.id != null) {
        onCreated?.(result.entityType.id, submitToken);
      } else {
        // 실패 응답(400 등) — 뮤테이션 공통 실행기가 오류를 삼켜 여기까지 undefined 로 온다. 생성이 끝나지
        // 않았으니 제출 순간 남긴 복구 표식을 함께 지운다(WD-1384 리뷰 지적 1) — 성공 경로의 대기 사이클이
        // 돌지 않아 표식이 남고, 다음 선택 때 초점을 인스펙터로 빼앗기기 때문이다.
        onCreateFailed?.(submitToken);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const errorId = 'new-entity-type-error';

  return (
    <div className="flex flex-col gap-4" data-testid="entity-inspector-create">
      <p className="text-sm font-medium">새 타입 만들기</p>

      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void handleCreate();
        }}
      >
        <div className="flex flex-col gap-1.5">
          {/* WD-1208: 타입 이름은 필수 칸이라 별표를 보이고(aria-hidden 이라 접근 이름은 그대로 「타입 이름」),
              필수 여부는 aria-required 로 보조기술에 따로 알린다. 설명·명명 규칙·해상도 정책은 선택이라 표시하지 않는다. */}
          <Label htmlFor="new-entity-type-name">
            <span>
              타입 이름 <RequiredMark />
            </span>
          </Label>
          <Input
            id="new-entity-type-name"
            ref={nameInputRef}
            aria-required="true"
            maxLength={ONTOLOGY_NAME_MAX_LENGTH}
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? errorId : undefined}
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setNameError(null);
            }}
          />
          {/* WD-1546: role="alert" 라이브 리전 — 등장 즉시 스크린리더가 오류를 낭독한다
              (RelationInspector 관계 만들기 폼 274행과 같은 방식). */}
          {nameError && (
            <p id={errorId} role="alert" className="text-xs text-destructive">
              {nameError}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="new-entity-description">설명</Label>
          <Textarea id="new-entity-description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="new-entity-naming">명명 규칙</Label>
          <Textarea id="new-entity-naming" value={naming} onChange={(e) => setNaming(e.target.value)} />
        </div>

        <div className="flex flex-col gap-1.5">
          {/* aria-labelledby로 이름을 직접 못박는다(I-3, S2 최종 리뷰) — htmlFor만으로는 "<label
              for>가 button(SelectTrigger)을 이름 짓는가"가 브라우저별 검증 없는 채로 유일한 이름
              원천이 된다(RelationInspector의 EndpointSelect와 동일한 이유). */}
          <Label id="new-entity-resolution-label" htmlFor="new-entity-resolution">
            해상도 정책
          </Label>
          <Select value={resolution} onValueChange={(v: 'embedding' | 'exact') => setResolution(v)}>
            <SelectTrigger id="new-entity-resolution" aria-labelledby="new-entity-resolution-label">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RESOLUTIONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {r === 'exact' ? '정확 매칭' : '임베딩 해소'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex gap-1.5">
          <Button type="submit" size="sm" className="gap-1.5" disabled={submitting}>
            <Plus className="h-3.5 w-3.5" />
            타입 만들기
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={submitting}>
            취소
          </Button>
        </div>
      </form>
    </div>
  );
}

// 편집 모드 우측 인스펙터 — 선택된 엔티티 타입의 필드와 속성을 편집한다. 필드마다 독립적으로
// 자동 저장하며(문서 전체를 왕복시키던 모달과 달리), 저장 상태는 툴바의 SaveStatusChip이 보여준다.
// entity===null이면 생성 폼(CreateEntityTypeForm)으로 분기한다(RelationInspector와 동일한 패턴) —
// 훅 호출 개수가 렌더마다 달라지면 안 되므로(react-hooks 규칙) 편집 전용 훅은 별도 함수(EditEntityForm)
// 안에서만 호출한다.
export default function EntityInspector({
  schema,
  entity,
  mutations,
  onDeleted,
  graph,
  onCreated,
  onSubmitStart,
  onCancel,
  onCreateRequestStart,
  onCreateFailed,
  restoreFocusRef,
  status,
  onDirtyChange,
}: Props) {
  if (entity === null) {
    return (
      <CreateEntityTypeForm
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
    <EditEntityForm
      schema={schema}
      entity={entity}
      mutations={mutations}
      onDeleted={onDeleted}
      graph={graph}
      restoreFocusRef={restoreFocusRef}
      status={status}
      onDirtyChange={onDirtyChange}
    />
  );
}

// ontologyId는 prop으로 받지 않는다(Task 4 리뷰 M-4) — mutations가 이미 특정 ontologyId로 바인딩된
// 채로 내려오는데, 별도 ontologyId prop을 함께 두면 둘이 서로 다른 id를 가리켜도(호출부 실수) 타입이
// 이를 걸러내지 못한다. mutations 하나만 진실의 원천으로 둔다.
function EditEntityForm({
  schema,
  entity,
  mutations,
  onDeleted,
  graph,
  restoreFocusRef,
  status,
  onDirtyChange,
}: {
  schema: OntologySchema;
  entity: EntityTypeDef & { id: number };
  mutations: OntologyElementMutations;
  onDeleted?: (removedRelationIds?: number[]) => void;
  // WD-1646: 삭제 확인 창이 「함께 삭제될 적재 노드」를 알리는 데 쓰는 인스턴스 그래프. 못 받았으면(불러오는 중·오류·읽기 제한) undefined.
  graph?: GraphData;
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
  status?: OntologyStatus;
  onDirtyChange?: ReportDirty;
}) {
  const existingTypeNames = schema.entities.map((e) => e.type);

  const typeField = useAutosaveText(
    entity.type,
    (type, { baseline, options }) =>
      mutations.updateEntityType(entity.id, { type, expected: { type: baseline } }, options),
    (type) => validateEntityTypeName(type, existingTypeNames, entity.type),
    true, // trim(M-1) — validateEntityTypeName도 trim 기준으로 검증하므로 전송도 맞춘다.
  );
  const descriptionField = useAutosaveText(entity.description, (description, { baseline, options }) =>
    mutations.updateEntityType(entity.id, { description, expected: { description: baseline } }, options),
  );
  const namingField = useAutosaveText(entity.naming, (naming, { baseline, options }) =>
    mutations.updateEntityType(entity.id, { naming, expected: { naming: baseline } }, options),
  );
  // 선택 상자 — PropertyRow 의 자료형과 같은 이유로 고른 값을 들고 있는다(WD-1734).
  const resolutionField = useAutosaveText(entity.resolution, (resolution, { baseline, options }) =>
    mutations.updateEntityType(
      entity.id,
      { resolution: resolution as EntityTypeDef['resolution'], expected: { resolution: baseline } },
      options,
    ),
  );

  // (#484) 타입명/설명/명명규칙/해상도 4필드 + 속성 행들(가변 개수)의 dirty를 한데 OR-합산한다.
  // 속성 행은 key(property.id)로 makeReporter를 받아 독립 슬롯을 유지하므로, 행이 추가/삭제돼도
  // 다른 행의 보고와 충돌하지 않는다.
  const { isAnyDirty: isAnyRowDirty, makeReporter: makePropertyReporter } = useDirtyAggregator();
  const isAnyDirty =
    typeField.isDirty || descriptionField.isDirty || namingField.isDirty || resolutionField.isDirty || isAnyRowDirty;
  useEffect(() => {
    onDirtyChange?.(isAnyDirty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAnyDirty]);
  // 언마운트 시(다른 타입 선택으로 key={entity.id}가 바뀌거나, 생성 폼/다른 종류 선택으로 전환될 때)
  // 반드시 false로 되돌린다 — 그렇지 않으면 이미 사라진 이 폼의 마지막 dirty 값이 OntologyPage의
  // 합산에 계속 남아, 실제로는 저장할 게 없는데도 이탈 가드가 계속 뜨는 유령 dirty가 된다.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // 속성 행을 나눠 그린다(WD-1742) — 속성이 많은 타입은 행을 한 번에 그리면 타입 전환이 멈춘다. 다른 타입으로 바꾸면
  // key={entity.id} 리마운트로 처음부터 다시 시작한다. 다른 요소를 골라 인스펙터가 바뀌기를 기다리는 동안에는 멈춘다 —
  // 채우기가 인스펙터 전환(useDeferredValue)보다 먼저 처리돼, 곧 버릴 행을 다 그린 뒤에야 새 타입이 열리기 때문이다.
  const propertyRows = entity.properties.filter((p): p is Property & { id: number } => p.id != null);
  const { visibleCount: visibleRowCount } = useProgressiveReveal(propertyRows.length, PROPERTY_ROW_BATCH, {
    paused: useContext(InspectorPendingContext),
  });
  const pendingRows = propertyRows.slice(visibleRowCount);

  // 새 속성 추가 폼 — 자동 저장 대상이 아니라 명시적 버튼 클릭으로만 커밋되는 별도 상태.
  const [newProp, setNewProp] = useState({ name: '', dataType: 'text' as 'text' | 'number' | 'date', unit: '', description: '' });
  // fromServer: 서버 실패는 이름 탓이 아닐 수 있어(500·403·통신 오류) 이름 칸 아래가 아니라 폼 맨 아래에 보인다(WD-1780).
  const [newPropError, setNewPropError] = useState<{ message: string; fromServer: boolean } | null>(null);
  // 제출 중 버튼을 잠근다(I-2, S2 최종 리뷰) — CreateEntityTypeForm/CreateRelationForm은 이 가드를
  // 이미 갖고 있는데(리뷰 M-5) 이 폼만 빠져 있었다. 로컬 중복 검사만으로는 연타를 막지 못한다:
  // 두 번째 클릭 시점의 entity.properties는 첫 번째 응답이 아직 캐시를 갱신하기 전이라 새 이름이
  // 목록에 없어 검증을 통과하고, 서버가 "중복된 속성명(...)" 400을 내 이 파일 전역 제약(서버 문구가
  // 정상 사용에 노출되면 안 된다)을 실제로 깬다.
  const [addingProperty, setAddingProperty] = useState(false);
  // 속성 삭제 성공 시 포커스를 옮길 대상(I-1, S2 최종 리뷰) — PropertyRow가 언마운트되면서 삭제
  // 버튼 자신이 사라지는데, 포커스를 옮기는 코드가 전혀 없어 <body>로 떨어졌다. 삭제된 행 대신
  // 이 폼을 계속 대표하는 안정적인 위치(속성 추가 버튼)로 되돌린다.
  const addPropertyButtonRef = useRef<HTMLButtonElement>(null);
  // addPropertyButtonRef의 백업 대상(N-1, S2 최종 리뷰) — I-1(포커스 복귀)과 I-2(이중 제출 가드)가
  // 같은 버튼을 겨냥하면서 생긴 상호작용: 속성 추가가 진행 중(addingProperty)일 때 다른 속성의
  // 삭제가 성공하면 addPropertyButtonRef는 disabled라 focus()가 no-op이 되어 포커스가 다시 <body>로
  // 떨어진다 — I-1이 막으려던 바로 그 회귀다. "속성" 섹션 라벨은 절대 disabled되지 않으므로
  // tabIndex=-1로 프로그램적 포커스만 허용해 안전망으로 둔다.
  const propertiesLabelRef = useRef<HTMLLabelElement>(null);

  // 속성 행(memo)에 넘기는 값·콜백을 안정적으로 둔다(WD-1355) — 매 렌더 새 배열·인라인 함수면 행 memo 가 깨져
  // 이 폼이 다시 그려질 때마다 모든 행이 함께 다시 그려진다.
  const { updateProperty, deleteProperty } = mutations;
  const existingPropertyNames = useMemo(() => entity.properties.map((p) => p.name), [entity.properties]);
  const handleUpdateProperty = useCallback<PropertyRowProps['onUpdate']>(
    (propertyId, req, opts) => updateProperty(entity.id, propertyId, req, opts),
    [updateProperty, entity.id],
  );
  const handleDeleteProperty = useCallback(
    (propertyId: number) =>
      void deleteProperty(entity.id, propertyId).then((result) => {
        // 삭제 성공 시에만 옮긴다 — 실패하면 행이 그대로 남아 있으므로 포커스를 옮길
        // 이유가 없다(I-1, S2 최종 리뷰).
        if (!result) return;
        // 속성 추가가 진행 중이면 addPropertyButtonRef는 disabled라 focus()가 no-op이다
        // (N-1) — 그 경우 항상 활성인 propertiesLabelRef로 대신 옮긴다.
        if (addPropertyButtonRef.current && !addPropertyButtonRef.current.disabled) {
          addPropertyButtonRef.current.focus();
        } else {
          propertiesLabelRef.current?.focus();
        }
      }),
    [deleteProperty, entity.id],
  );

  const handleAddProperty = async () => {
    const name = newProp.name.trim();
    const error = validatePropertyName(name, entity.type, entity.properties.map((p) => p.name));
    if (error) {
      setNewPropError({ message: error, fromServer: false });
      return;
    }
    setNewPropError(null);
    setAddingProperty(true);
    // 리뷰 후속(#2155): 칩 「재시도」는 실패 당시의 요청을 그대로 다시 보내므로, 사용자가 그 사이 칸을
    // 고쳐 두었다면 성공 때 지금 입력까지 지우면 안 된다 — 지금 값이 제출한 값과 모두 같을 때(아무것도
    // 고치지 않았을 때)만 폼을 비우고, 하나라도 다르면 그대로 남긴다. 비교용 스냅샷은 제출 순간의 값이라
    // 재시도 클로저가 붙들고 있어도 최신 입력과 어긋나지 않는다.
    const submitted = {
      name,
      description: newProp.description,
      dataType: newProp.dataType,
      unit: newProp.unit.trim(),
    };
    try {
      // WD-1693: 서버가 거절하면(400 중복 등) 사유를 지역 검증 오류 자리에 인라인으로 남긴다 —
      // 토스트만으로는 왜 실패했는지 입력칸 옆에서 확인할 수 없었다. 입력값은 실패해도 지우지 않고,
      // 성공에서만 인라인 오류를 지운다(오류가 남은 채 「저장됨」 칩이 함께 보이는 모순이 막힌다).
      // 입력값은 제출한 값과 지금 값이 같을 때만 비운다 — 재시도가 옛 요청으로 성공해도 사용자가
      // 그 사이 고쳐 둔 값은 남긴다(리뷰 후속 #2155). 칩 「재시도」로 성공하는 경로도 같은
      // onSucceeded 를 탄다.
      await mutations.addProperty(
        entity.id,
        {
          name,
          description: newProp.description,
          dataType: newProp.dataType,
          unit: newProp.unit.trim() || null,
        },
        {
          onFailed: (message) => setNewPropError({ message, fromServer: true }),
          onSucceeded: () => {
            // 인라인 오류는 그 요청이 성공한 이상 언제나 지운다 — 재시도가 옛 값으로 성공해도 지금 입력이
            // 남아 있으면 오류만 치워, 사용자가 고친 값을 바로 다시 제출할 수 있게 한다.
            setNewPropError(null);
            setNewProp((prev) =>
              prev.name.trim() === submitted.name &&
              prev.description === submitted.description &&
              prev.dataType === submitted.dataType &&
              prev.unit.trim() === submitted.unit
                ? { name: '', dataType: 'text', unit: '', description: '' }
                : prev,
            );
          },
        },
      );
    } finally {
      setAddingProperty(false);
    }
  };

  // 이 타입을 끝점으로 쓰는 관계 — 삭제 확인 다이얼로그가 "함께 지워질 관계"로 보여준다(FK CASCADE).
  // OntologyPage(캔버스 Delete 키 삭제)와 계산이 완전히 같아 ontology-validation.ts로 옮겼다(리뷰 M-3).
  const affectedRelations = affectedRelationsFor(schema, entity.id);
  // WD-129: 이 타입·속성을 쓰는 데이터셋 매핑 — 삭제 확인 창이 확정 전에 보여 주고 막는다. 요소 id 키라 리네임으로 낡지 않는다.
  // WD-1741: 캐시를 쓰는 대신 삭제 확인 창을 열 때 다시 묻는다.
  const { mappingUsage, refetchOnOpen } = useInspectorMappingUsage(mutations.ontologyId);

  const typeErrorId = `entity-type-name-error-${entity.id}`;
  // active 온톨로지의 마지막 엔티티 타입인지(M-4.2, S2 최종 리뷰) — 서버가 이 조합을 400으로
  // 거부하므로(OntologyElementService.deleteEntityType) 삭제 트리거를 미리 비활성화해 그 400
  // 문구가 정상 사용 경로에 노출되지 않게 한다. OntologyPage와 조건이 같아 ontology-validation.ts로
  // 옮겼다(리뷰 M-3).
  const isLastActiveType = isLastActiveEntityType(schema, status);

  // WD-1683: role="alert" — 새 속성 추가 오류를 즉시 낭독. 자리는 원인에 따라 둘 중 하나다.
  const newPropErrorText = newPropError && (
    <p id="new-property-error" role="alert" className="text-xs text-destructive">
      {newPropError.message}
    </p>
  );

  const newPropNameInvalid = newPropError?.fromServer === false;

  return (
    <div className="flex flex-col gap-4" data-testid="entity-inspector">
      <div className="flex flex-col gap-1.5">
        {/* WD-1214: 편집 폼의 타입 이름도 생성 폼(WD-1208)과 같이 필수 칸 — 별표(aria-hidden)로 보이고 aria-required 로 알린다. 접근 이름은 「타입 이름」 그대로. 설명·명명 규칙·해상도 정책은 선택이라 표시하지 않는다. */}
        <Label htmlFor={`entity-type-${entity.id}`}>
          <span>
            타입 이름 <RequiredMark />
          </span>
        </Label>
        <Input
          id={`entity-type-${entity.id}`}
          aria-required="true"
          maxLength={ONTOLOGY_NAME_MAX_LENGTH}
          aria-invalid={typeField.error ? true : undefined}
          aria-describedby={typeField.error ? typeErrorId : undefined}
          value={typeField.value}
          onChange={(e) => typeField.onChange(e.target.value)}
          onBlur={typeField.onBlur}
        />
        {/* WD-1683: role="alert" — 타입 이름 오류를 즉시 낭독 */}
        {typeField.error && (
          <p id={typeErrorId} role="alert" className="text-xs text-destructive">
            {typeField.error}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`entity-description-${entity.id}`}>설명</Label>
        <Textarea
          id={`entity-description-${entity.id}`}
          value={descriptionField.value}
          onChange={(e) => descriptionField.onChange(e.target.value)}
          onBlur={descriptionField.onBlur}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`entity-naming-${entity.id}`}>명명 규칙</Label>
        <Textarea
          id={`entity-naming-${entity.id}`}
          value={namingField.value}
          onChange={(e) => namingField.onChange(e.target.value)}
          onBlur={namingField.onBlur}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        {/* aria-labelledby(I-3, S2 최종 리뷰) — new-entity-resolution과 동일한 이유. */}
        <Label id={`entity-resolution-label-${entity.id}`} htmlFor={`entity-resolution-${entity.id}`}>
          해상도 정책
        </Label>
        <Select value={resolutionField.value} onValueChange={resolutionField.commitValue}>
          <SelectTrigger id={`entity-resolution-${entity.id}`} aria-labelledby={`entity-resolution-label-${entity.id}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RESOLUTIONS.map((r) => (
              <SelectItem key={r} value={r}>
                {r === 'exact' ? '정확 매칭' : '임베딩 해소'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label ref={propertiesLabelRef} tabIndex={-1}>
            속성
          </Label>
          <Button
            ref={addPropertyButtonRef}
            variant="outline"
            size="sm"
            className="gap-1 px-2 text-xs"
            onClick={handleAddProperty}
            disabled={addingProperty}
            aria-label={`${entity.type} 속성 추가`}
          >
            <Plus className="h-3.5 w-3.5" />
            속성 추가
          </Button>
        </div>

        {propertyRows.slice(0, visibleRowCount).map((prop) => (
          <PropertyRow
            key={prop.id}
            entityType={entity.type}
            property={prop}
            existingNames={existingPropertyNames}
            onUpdate={handleUpdateProperty}
            onDirtyChange={makePropertyReporter(String(prop.id))}
            mappingUsage={mappingUsageFor(mappingUsage, 'property', prop.id)}
            onDelete={handleDeleteProperty}
            onDeleteOpenChange={refetchOnOpen}
          />
        ))}
        {/* 아직 안 그린 행의 자리(WD-1742) — 행이 채워지는 동안 아래의 추가 폼·타입 삭제 버튼이 밀리지 않게 한다. */}
        {pendingRows.length > 0 && (
          <div aria-hidden="true" className="shrink-0" data-testid="property-rows-placeholder">
            <div style={{ height: pendingRowsHeight(pendingRows.length) }} />
            {/* 예약 이름 안내는 패널 폭에 따라 한 줄·두 줄이 되므로(WD-1879) 높이를 셈하지 않고 같은 문구를 보이지 않게 그린다.
                좌우 여백은 행의 p-2 + 테두리, 위 간격은 행 안의 space-y-2 와 같다. */}
            {pendingRows
              .filter((p) => RESERVED_PROPERTY_NAMES.has(p.name))
              .map((p) => (
                <p key={p.id} className="invisible mt-2 px-[calc(0.5rem+1px)] text-xs">
                  {RESERVED_NAME_NOTICE}
                </p>
              ))}
          </div>
        )}

        {/* 새 속성 추가 폼 — 예약어/중복은 API 호출 없이 여기서 막는다(#329 이식: aria-invalid/describedby). */}
        {/* WD-188: 기존 속성 행과 같은 두 줄 배치 — 1줄 = 이름(전체 폭), 2줄 = 자료형 + 단위(반씩).
            삭제 버튼이 없으니 1줄은 이름만 둔다. */}
        <div className="flex flex-col gap-3 rounded border border-dashed p-2" data-testid="add-property-form">
          <div className="min-w-0 space-y-2">
            <Label htmlFor="new-property-name">
              <span>
                이름 <RequiredMark />
              </span>
            </Label>
            <Input
              id="new-property-name"
              aria-required="true"
              aria-label="새 속성 이름"
              maxLength={ONTOLOGY_NAME_MAX_LENGTH}
              aria-invalid={newPropNameInvalid ? true : undefined}
              aria-describedby={newPropNameInvalid ? 'new-property-error' : undefined}
              value={newProp.name}
              onChange={(e) => {
                setNewProp((p) => ({ ...p, name: e.target.value }));
                // 이전 검증 실패 표시가 이름을 고친 뒤에도 다음 "속성 추가" 클릭까지 남아있지
                // 않도록 입력이 바뀌는 즉시 지운다(Task 4 리뷰 M-2).
                setNewPropError(null);
              }}
            />
            {newPropNameInvalid && newPropErrorText}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="new-property-type">타입</Label>
              <Select
                value={newProp.dataType}
                onValueChange={(v: 'text' | 'number' | 'date') => setNewProp((p) => ({ ...p, dataType: v }))}
              >
                <SelectTrigger id="new-property-type" aria-label="새 속성 타입" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATA_TYPES.map((dt) => (
                    <SelectItem key={dt} value={dt}>
                      {dt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-0 space-y-2">
              <Label htmlFor="new-property-unit">단위</Label>
              <Input
                id="new-property-unit"
                aria-label="새 속성 단위"
                value={newProp.unit}
                onChange={(e) => setNewProp((p) => ({ ...p, unit: e.target.value }))}
              />
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="new-property-description">설명</Label>
            <Input
              id="new-property-description"
              aria-label="새 속성 설명"
              value={newProp.description}
              onChange={(e) => setNewProp((p) => ({ ...p, description: e.target.value }))}
            />
          </div>
          {!newPropNameInvalid && newPropErrorText}
        </div>
      </div>

      <DeleteTypeConfirm
        entity={entity}
        affectedRelations={affectedRelations}
        mappingUsage={mappingUsageFor(mappingUsage, 'entityType', entity.id)}
        loadedNodeCount={countTypeNodes(graph, entity.id)}
        restoreFocusRef={restoreFocusRef}
        onOpenChange={refetchOnOpen}
        onConfirm={() => {
          void mutations.deleteEntityType(entity.id).then((result) => {
            if (!result) return;
            // 포커스 복귀는 부모가 한다(WD-1376) — 여기서 늘 focus() 를 불러도, 삭제 응답을 기다리는 사이
            // 다른 요소를 골라 입력 중이면 그 초점을 빼앗는다. 부모의 clearModelSelection 이 "지운 요소가 아직
            // 현재 선택일 때만" 초점을 옮기고 선택을 푼다(#328류 <body> 유실 회피 순서도 거기서 지킨다).
            // 서버가 함께 지운 관계(FK CASCADE) id 도 넘겨, 기다리는 사이 그 관계를 골랐으면 같이 푼다
            // (WD-1376 리뷰 후속 ②).
            onDeleted?.(result.deletedRelationIds);
          });
        }}
        trigger={
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-destructive"
            data-testid="entity-delete-trigger"
            disabled={isLastActiveType}
          >
            <Trash2 className="h-3.5 w-3.5" />
            타입 삭제
          </Button>
        }
      />
      {/* disabled 버튼은 pointer-events-none이라(components/ui/button.tsx) title 툴팁이 hover로도
          안 뜨고, disabled 요소는 포커스도 못 받아 키보드/스크린리더 사용자도 이유를 알 방법이
          없었다(N-2, S2 최종 리뷰) — title 대신 눈에 보이는 문구로 옮긴다. */}
      {isLastActiveType && (
        <p className="text-xs text-muted-foreground" data-testid="entity-delete-disabled-reason">
          활성 온톨로지는 엔티티 타입이 최소 1개 있어야 합니다.
        </p>
      )}
    </div>
  );
}
