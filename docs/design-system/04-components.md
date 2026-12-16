# 04. 컴포넌트 사용 가이드

Smart Fire Hub 프론트엔드(`apps/firehub-web`)에서 사용하는 UI 컴포넌트의 목록, 스펙, 사용 규칙을 정의한다.

---

## A. shadcn/ui Primitives

`src/components/ui/` 아래 24개 파일로 구성된 기반 컴포넌트 라이브러리다.
모든 컴포넌트는 Radix UI 프리미티브를 기반으로 하며, Tailwind CSS v4로 스타일링된다.

| Component | File | Variants / Sizes | Project Default | Notes |
|-----------|------|------------------|-----------------|-------|
| AlertDialog | `alert-dialog.tsx` | size: `sm`, `default` | `default` | 파괴적 작업 확인 전용 모달 |
| Avatar | `avatar.tsx` | — | — | fallback initials + status badge 조합 사용 |
| Badge | `badge.tsx` | `default`, `secondary`, `destructive`, `outline` | `secondary` | **확장 필요: `success`, `warning`, `info` variant** |
| Button | `button.tsx` | variants: `default`, `destructive`, `outline`, `secondary`, `ghost`, `link` / sizes: `xs`, `sm`, `default`, `lg`, `icon`, `icon-xs`, `icon-sm`, `icon-lg` | `variant=default size=default` | 프로젝트 주요 인터랙션 요소 |
| Card | `card.tsx` | — | `p-6` padding | Header / Title / Description / Action / Content / Footer 서브 컴포넌트 포함 |
| Checkbox | `checkbox.tsx` | — | — | 폼 입력 |
| Collapsible | `collapsible.tsx` | — | — | 사이드바 내비게이션 섹션 접기/펼치기 |
| Command | `command.tsx` | — | — | 커맨드 팔레트 (cmdk 기반) |
| Dialog | `dialog.tsx` | — | `sm:max-w-lg` | 모달 다이얼로그 |
| DropdownMenu | `dropdown-menu.tsx` | — | — | 컨텍스트 메뉴, UserNav |
| Input | `input.tsx` | — | `h-9` | 텍스트 입력, `aria-invalid` 지원 |
| Label | `label.tsx` | — | — | 폼 레이블 |
| Popover | `popover.tsx` | — | `w-72` | 태그/상태 인라인 편집기 |
| RadioGroup | `radio-group.tsx` | — | — | 폼 라디오 버튼 |
| ScrollArea | `scroll-area.tsx` | — | — | 스크롤 가능한 컨테이너 |
| Select | `select.tsx` | — | — | 드롭다운 선택 |
| Separator | `separator.tsx` | `horizontal`, `vertical` | `horizontal` | 구분선 |
| Skeleton | `skeleton.tsx` | — | — | 로딩 플레이스홀더 |
| Sonner | `sonner.tsx` | — | — | Toast 알림 컨테이너 |
| Switch | `switch.tsx` | — | — | 토글 스위치 |
| Table | `table.tsx` | — | — | Table / Header / Body / Row / Head / Cell / Caption 서브 컴포넌트 포함 |
| Tabs | `tabs.tsx` | — | — | 탭 내비게이션 |
| Textarea | `textarea.tsx` | — | — | 멀티라인 텍스트 입력 |
| Tooltip | `tooltip.tsx` | — | — | 호버 툴팁 (접힌 사이드바 아이콘에 필수) |

---

## B. Custom Components

`src/components/ui/` 아래 7개의 프로젝트 전용 컴포넌트다.
반복 패턴을 추상화하여 일관성을 확보한다.

---

### 1. FormField (`form-field.tsx`)

**목적**: 레이블 + 자식 입력 요소 + 에러 메시지를 하나의 블록으로 묶는 래퍼.

**Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `label` | `string` | 필수 | 레이블 텍스트 |
| `error` | `string` | 선택 | 에러 메시지 (표시 시 빨간색) |
| `children` | `ReactNode` | 필수 | 입력 요소 (Input, Textarea, Select 등) |
| `required` | `boolean` | 선택 | `*` 표시 여부 |

**사용 예시**:

```tsx
<FormField label="데이터셋 이름" error={errors.name?.message} required>
  <Input {...register("name")} placeholder="이름을 입력하세요" />
</FormField>
```

---

### 2. SearchInput (`search-input.tsx`)

**목적**: 돋보기 아이콘이 내장된 검색 입력 필드. 목록 페이지 상단 검색 바에 공통 사용.

**Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `value` | `string` | 필수 | 현재 검색어 |
| `onChange` | `(value: string) => void` | 필수 | 이벤트가 아니라 문자열을 받는다 |
| `debounceMs` | `number` | 선택 | 입력이 멈춘 뒤 한 번만 전달한다(WD-513). 서버 검색이면 300 |
| `placeholder` | `string` | 선택 | 기본값: "검색..." |
| `aria-label` | `string` | 선택 | 접근 이름 (기본값: placeholder) |
| `className` | `string` | 선택 | 바깥 요소의 클래스. 기본 `flex-1 max-w-sm` 이라 폭을 고정하려면 `flex-none` 을 함께 준다 |

**구현 특징**: 돋보기·지우기 버튼 내장. 한글 조합 중인 입력은 조합이 끝난 뒤에 전달한다.

**사용 예시**:

```tsx
<SearchInput
  placeholder="데이터셋 검색..."
  value={search}
  onChange={setSearch}
  debounceMs={300}
/>
```

---

### 3. DeleteConfirmDialog (`delete-confirm-dialog.tsx`)

**목적**: 되돌릴 수 없는 삭제 전 확인을 받는 AlertDialog 래퍼. 제목은 `{entityName} 삭제`, 본문은 `"{itemName}" {entityName}을/를 정말 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.` 로 고정이다.

**클릭 전파**: 창 안과 배경(overlay)을 누른 click 은 조상으로 번지지 않으므로 호출처가 그 click 을 따로 막을 필요가 없다(WD-943). 다만 제어형(`open`)으로 쓸 때 창을 여는 버튼의 click 은 호출처가 막고, 키보드 이벤트는 그대로 조상(메뉴 항목 등)까지 올라간다. 트리거 옆에 상자 없는 `<span>`(`display: contents`)이 함께 렌더되므로 `tr`·`tbody`·`ul` 바로 아래에는 두지 않고, `:last-child`·`space-*` 계산에는 형제로 잡힌다는 점에 유의한다.

**확인 버튼**: 항상 `variant="destructive"`(§D — 삭제/제거), 취소는 `outline`. 되돌릴 수 있는 동작(정지·비활성화)은 이 컴포넌트를 쓰지 않고 범위·되돌림을 설명하는 전용 AlertDialog 를 쓴다.

**Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `entityName` | `string` | 필수 | 대상 종류(예: `역할`). 제목·조사에 쓰인다 |
| `itemName` | `string` | 필수 | 대상 이름 |
| `onConfirm` | `() => void` | 필수 | 확인 클릭 콜백 |
| `trigger` | `ReactNode` | `open` 과 택1 | 클릭으로 여는 트리거 |
| `open` / `onOpenChange` | `boolean` / `(open) => void` | `trigger` 와 택1 | 트리거 없이 여는 제어형(예: Delete 키) |
| `restoreFocusRef` | `RefObject<HTMLElement>` | 선택 | 닫힌 뒤 포커스 복귀 대상 |
| `extraDetail` | `string` | 선택 | 이름이 겹칠 수 있을 때 ID/URL 등 보조 식별 정보 |

**사용 예시**:

```tsx
<DeleteConfirmDialog
  entityName="역할"
  itemName={role.name}
  onConfirm={() => handleDelete(role)}
  trigger={
    <Button variant="outline" size="sm" aria-label={`${role.name} 역할 삭제`}>
      <Trash2 className="h-4 w-4" />
    </Button>
  }
/>
```

---

### 4. SimplePagination (`simple-pagination.tsx`)

**목적**: 페이지 이동(처음·이전·번호·다음·마지막) + 선택적으로 건수·페이지 크기 선택. 목록 페이지 하단에 공통 사용.

**Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `page` | `number` | 필수 | 현재 페이지 (0부터) |
| `totalPages` | `number` | 필수 | 전체 페이지 수 |
| `onPageChange` | `(page: number) => void` | 필수 | 페이지 변경 콜백 |
| `totalElements` | `number` | 선택 | 전체 건수 |
| `pageSize` | `number` | 선택 | 조회에 쓴 페이지 크기 |
| `onPageSizeChange` | `(size: number) => void` | 선택 | 페이지 크기 변경 콜백 |
| `pageSizeOptions` | `number[]` | 선택 | 크기 선택지 (기본값: 10·20·50·100) |

**표시 조건**: 건수(보이고 읽어 준다, WD-931)는 `totalElements`·`pageSize`, 크기 선택은 `onPageSizeChange`·`pageSize` 를 함께 넘길 때 보인다. `totalPages` 가 1 이하이고 `onPageSizeChange` 가 없으면 부품 전체가 그려지지 않는다. 조회 중·실패로 `data` 가 없을 때 `totalPages` 에 0 을 넘기면 쪽 이동 버튼이 사라져(`onPageSizeChange` 가 없으면 부품 전체, 있으면 크기 선택만 남는다) 앞 쪽으로 돌아갈 수 없다 — 마지막 성공 값을 넘긴다([05 A 절](./05-page-patterns.md#a-list-page-목록-페이지), WD-956).

**사용 예시**:

```tsx
<SimplePagination
  page={page}
  totalPages={totalPages}
  onPageChange={setPage}
  totalElements={totalElements}
  pageSize={pageSize}
/>
```

---

### 5. TableEmptyRow · TableErrorRow (`table-empty.tsx`)

**목적**: 테이블의 빈 상태·조회 실패 행. 문구를 라이브 리전으로 낭독한다(WD-815·930).

**TableEmptyRow Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `colSpan` | `number` | 필수 | 테이블 컬럼 수 (전체 너비 병합) |
| `message` | `string` | 선택 | 기본값: "데이터가 없습니다." |
| `searchKeyword` | `string` | 선택 | 있으면 검색 결과 0건 안내를 대신 표시 |
| `onResetSearch` | `() => void` | 선택 | 검색 0건일 때 "검색 초기화" 버튼 |
| `resetFocusRef` | `RefObject<HTMLElement \| null>` | `onResetSearch` 와 함께 필수 | 「검색 초기화」 뒤 초점을 받을 검색 입력의 ref. 버튼이 빈 행과 함께 사라지므로 이 ref 가 요소에 붙어 있지 않으면 초점이 body 로 떨어진다(WD-985) |
| `description` | `string` | 선택 | 검색어 없는 0건에서 문구 아래 작은 안내. status 안이라 문구와 함께 낭독된다(WD-1242) |
| `icon` | `LucideIcon` | 선택 | 검색어 없는 0건에서 status 밖 `h-8 w-8` 아이콘을 그리고 문구를 굵은 제목으로 바꾼다. 검색 0건에서는 무시한다(WD-1579) |
| `emptyAction` | `ReactNode` | 선택 | 검색어가 없는 0건일 때의 동작 |
| `announceKey` | `string` | 선택 | 바뀌면 같은 문구도 다시 낭독 |

**TableErrorRow Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `colSpan` | `number` | 필수 | 테이블 컬럼 수 |
| `message` | `string` | 선택 | 기본값: "데이터를 불러오는 데 실패했습니다." |
| `tone` | `'error' \| 'muted'` | 선택 | 기본값: `error`. 권한 없음은 `muted` |
| `action` | `ReactNode` | 선택 | "다시 시도" 같은 동작 |
| `className` | `string` | 선택 | 셀에 더할 클래스 |

**사용 예시** (빈 상태·실패 갈래만 — 로딩·오프라인까지 포함한 순서는 [05 A 절](./05-page-patterns.md#a-list-page-목록-페이지)):

```tsx
<TableBody>
  {isError && !data ? (
    <TableErrorRow colSpan={5} />
  ) : data?.content.length === 0 ? (
    <TableEmptyRow colSpan={5} message="등록된 파이프라인이 없습니다." />
  ) : null}
</TableBody>
```

---

### 6. TableSkeletonRows (`table-skeleton.tsx`)

**목적**: 데이터 로딩 중 테이블 형태의 Skeleton 플레이스홀더 행을 표시. 그려진 동안 표에 aria-busy 를 건다(WD-518).

**Props API**:

| Prop | Type | Required | Description |
|------|------|----------|-------------|
| `columns` | `number` | 필수 | 표시할 컬럼 수 |
| `rows` | `number` | 선택 | 표시할 행 수 (기본값: 5) |
| `widths` | `string[]` | 선택 | 컬럼별 폭 클래스 (기본값: `w-full`) |

**사용 예시**:

```tsx
<TableBody>
  {isLoading ? (
    <TableSkeletonRows columns={5} />
  ) : (
    data?.content.map(item => <TableRow key={item.id}>...</TableRow>)
  )}
</TableBody>
```

---

### 7. InlineBanner (`inline-banner.tsx`)

**목적**: 맥락 안에서 지속되는 상태를 알리는 배너. 토스트와 인라인 에러 사이를 메운다.

```tsx
<InlineBanner icon={<AlertTriangle />} title="제목(선택)" actions={<Button size="sm">액션</Button>}>
  본문
</InlineBanner>
```

| Prop | 타입 | 설명 |
|------|------|------|
| `variant` | `"warning" \| "info" \| "success" \| "caution"` | 기본 `warning` |
| `icon` | `ReactNode` | 선택. Lucide 아이콘을 넘기면 `h-4 w-4` + variant 색이 적용된다 |
| `title` | `ReactNode` | 선택. `font-medium` 별도 노드로 렌더된다 |
| `actions` | `ReactNode` | 선택. 우측 정렬 버튼 그룹 |

상세 규칙은 [06-feedback-states.md §E](06-feedback-states.md)를 따른다.

---

## C. 컴포넌트 조합 패턴

프로젝트 전반에서 반복 사용되는 컴포넌트 조합 패턴이다.
새 페이지 개발 시 아래 패턴을 우선 참고한다.

---

### 패턴 1. Status Badge

현재(As-Is): 컬러 클래스를 직접 하드코딩하여 일관성 없음.
권장(To-Be): `variant` prop 기반으로 통일.

```tsx
// As-Is (하드코딩 — 지양)
<Badge className="bg-green-100 text-green-800 text-xs border-0">✓ 인증됨</Badge>
<Badge className="bg-red-100 text-red-800 text-xs border-0">사용 중단</Badge>
<Badge className="bg-yellow-100 text-yellow-800 text-xs border-0">검토 중</Badge>

// To-Be (variant 기반 — 권장)
<Badge variant="success">✓ 인증됨</Badge>
<Badge variant="destructive">사용 중단</Badge>
<Badge variant="warning">검토 중</Badge>
```

> Badge의 `success`, `warning`, `info` variant는 `badge.tsx`에 추가가 필요하다.
> 현재(As-Is) 방식은 신규 코드에서 사용하지 않는다.

---

### 패턴 2. Icon Button

아이콘 단독 버튼의 표준 조합이다.

```tsx
// 편집 버튼
<Button variant="ghost" size="icon-sm" aria-label="수정">
  <Pencil className="h-4 w-4" />
</Button>

// 삭제 버튼
<Button variant="ghost" size="icon-sm" aria-label="삭제" className="text-destructive hover:text-destructive">
  <Trash2 className="h-4 w-4" />
</Button>

// 더보기 버튼
<Button variant="ghost" size="icon-sm" aria-label="더보기">
  <MoreHorizontal className="h-4 w-4" />
</Button>
```

---

### 패턴 3. Table Row with Hover Actions

테이블 행에 마우스를 올리거나 키보드 초점이 오면 액션 버튼이 나타나는 패턴이다.
상세로 가는 키보드 경로는 이름 링크다 — [05 §A](./05-page-patterns.md#a-list-page-목록-페이지).

```tsx
<TableRow
  className="cursor-pointer hover:bg-muted/50 transition-colors group"
  onClick={() => navigate(`/xxx/${item.id}`)}
>
  <TableCell>
    <TruncatedLink to={`/xxx/${item.id}`} value={item.name} className="max-w-xs" />
  </TableCell>
  <TableCell>{item.status}</TableCell>
  {/* 액션 컬럼: 기본 투명, hover·초점 시 표시 */}
  <TableCell>
    <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex gap-1 justify-end">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`${item.name} 수정`}
        onClick={(e) => {
          e.stopPropagation();
          navigate(`/xxx/${item.id}/edit`);
        }}
      >
        <Pencil className="h-4 w-4" />
      </Button>
      {/* 트리거·확인 창의 클릭은 DeleteConfirmDialog 가 행으로 번지지 않게 막는다 */}
      <DeleteConfirmDialog
        entityName="항목"
        itemName={item.name}
        onConfirm={() => handleDelete(item.id)}
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label={`${item.name} 삭제`} className="text-destructive hover:text-destructive">
            <Trash2 className="h-4 w-4" />
          </Button>
        }
      />
    </div>
  </TableCell>
</TableRow>
```

---

### 패턴 4. Search + Filter Toolbar

목록 페이지 상단의 검색/필터 툴바 표준 레이아웃이다.

```tsx
<div className="flex items-center gap-3 flex-wrap">
  {/* 검색 */}
  <SearchInput placeholder="검색..." value={search} onChange={setSearch} debounceMs={300} />

  {/* 상태 필터 */}
  <Select value={statusFilter} onValueChange={setStatusFilter}>
    <SelectTrigger className="w-36" aria-label="상태 필터">
      <SelectValue placeholder="상태" />
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="all">전체</SelectItem>
      <SelectItem value="active">활성</SelectItem>
      <SelectItem value="inactive">비활성</SelectItem>
    </SelectContent>
  </Select>

  {/* 추가 필터 버튼 (선택) */}
  <Button variant="outline" size="sm">
    <Filter className="h-4 w-4" />
    필터
  </Button>
</div>
```

---

## D. Button 사용 규칙

Button의 `variant`는 사용 맥락에 따라 엄격히 구분한다.

| Variant | 사용 맥락 | 예시 |
|---------|-----------|------|
| `default` | 페이지/폼의 주요 액션 | 저장, 만들기, 확인, 실행 |
| `destructive` | 삭제/제거 액션 | 삭제, 초기화 |
| `outline` | 보조 액션, 취소 | 취소, 닫기, 내보내기 |
| `secondary` | 3순위 액션 | 필터, 정렬, 미리보기 |
| `ghost` | 인라인/아이콘 액션 | 편집 아이콘, 더보기, 행 내 액션 |
| `link` | 텍스트 내비게이션 링크 | "자세히 보기", 외부 링크 |

**예외 — 접근 차단 조치**: 다른 사람의 접근을 막는 조치(테넌트 정지·멤버십 정지·전역 계정 비활성화)는 되돌릴 수 있어도 확인 다이얼로그의 실행 버튼에 `destructive` 를 쓴다. 영향이 조작자 본인 밖(다른 사용자·조직 전체)에 미치고, 당사자는 스스로 되돌릴 수 없기 때문이다. 다이얼로그를 여는 버튼은 자리에 맞춘다 — 페이지 헤더의 단독 버튼(테넌트 정지)은 `destructive`, 표의 행 액션(계정 비활성화)은 `outline` `sm`, 스위치(멤버십 활성)는 스위치 그대로다. 복구 방향(활성화·재활성화)과 그 밖의 되돌릴 수 있는 상태 전환(보관·은퇴)은 이 예외가 아니다. (WD-15)

**Size 선택 기준**:

| Size | 사용 맥락 |
|------|-----------|
| `lg` | 인증 페이지(로그인/회원가입) 주 CTA |
| `default` | 페이지 헤더 주 액션 |
| `sm` | 툴바, 카드 내 액션 |
| `xs` | 인라인 텍스트 레벨 액션 |
| `icon` | 독립 아이콘 버튼 (기본) |
| `icon-sm` | 테이블 행 액션, 밀도 높은 UI |
| `icon-xs` | 태그 삭제 버튼 등 매우 작은 아이콘 |
| `icon-lg` | 강조 아이콘 버튼 |

**버튼 문구 — 만들기·저장·추가** (WD-516): 같은 동작은 화면이 달라도 같은 말로 쓴다. 목록 버튼 → 만들기 화면 제목 → 제출 버튼이 한 흐름으로 읽혀야 한다.

| 동작 | 여는 버튼 | 화면·창 제목 | 제출 버튼(진행 중) |
|------|-----------|--------------|--------------------|
| 새 대상을 만든다 | 「새 X」 (예: 새 데이터셋, 새 파이프라인, 새 역할) | 「새 X」 | 「만들기」(「만드는 중...」) |
| 이미 있는 것을 고친다 | 「편집」·「수정」 아이콘 등 | 「X 수정」·「X 편집」 | 「저장」(「저장 중...」) |
| 이미 있는 것을 넣는다 | 「X 추가」 (예: 멤버 추가, 대시보드에 차트 추가) | 「X 추가」 | 「추가」 |

- 「생성」은 쓰지 않는다 — 만들기로 통일한다(감사 로그의 동작 이름 「생성」처럼 기록을 가리키는 낱말은 예외).
- 한 화면이 만들기와 고치기를 함께 하면(같은 편집기·창) 새 대상일 때만 「만들기」, 이미 있는 대상이면 「저장」이다.
- 편집기 도구 막대의 「저장」(쿼리·차트 편집기)은 작업 중 내용을 저장하는 버튼이라 그대로 두는 것만 예외다. 그 버튼이 여는 저장 창은 새 대상일 때 제목 「새 쿼리」·「새 차트」, 제출 「만들기」로 위 표를 따른다(WD-1357). 파이프라인 편집기는 저장 창이 없어 도구 막대 버튼이 새 파이프라인일 때 「만들기」다.

---

## E. AI 위젯 컴포넌트 (`components/ai/widgets/`)

AI 챗에서 인터랙티브 데이터를 렌더링하는 위젯 시스템. WidgetRegistry 패턴으로 MCP 도구명 → React 컴포넌트를 매핑한다.

### 1. 위젯 인프라

| Component | File | 역할 |
|-----------|------|------|
| WidgetRegistry | `widgets/WidgetRegistry.ts` | 도구명 → lazy 컴포넌트 매핑 |
| WidgetShell | `widgets/WidgetShell.tsx` | 공통 카드 래퍼 (헤더/액션/딥링크/반응형 높이) |
| WidgetErrorBoundary | `widgets/WidgetErrorBoundary.tsx` | 렌더링 실패 폴백 UI |
| WidgetSkeleton | `widgets/WidgetSkeleton.tsx` | 로딩 스켈레톤 |

**WidgetProps 인터페이스** (모든 위젯 공통):
```typescript
interface WidgetProps<T> {
  input: T;                          // MCP 도구 입력 데이터
  onNavigate?: (path: string) => void; // 딥링크 이동 콜백
  displayMode: AIMode;               // 'side' | 'floating' | 'fullscreen'
}
```

**반응형 높이** (WidgetShell):
- side / floating: `max-h-[250px]` (내부 스크롤)
- fullscreen: `max-h-[450px]`

### 2. 위젯 목록

| Widget | 도구명 | 데이터 패턴 | 설명 |
|--------|--------|------------|------|
| DatasetWidget | `show_dataset` | Reference (FE fetch) | 데이터셋 메타 + 데이터 테이블 |
| TableWidget | `show_table` | Passthrough (AI 전달) | SQL 쿼리 결과 리치 테이블 |
| ChartWidgetAdapter | `show_chart` | Passthrough | 기존 InlineChartWidget 어댑터 |
| NavigateToWidget | `navigate_to` | — | 딥링크 자동 이동 카드 |

### 3. 테이블 공통 서브 컴포넌트 (`widgets/table/`)

DatasetWidget과 TableWidget이 공유하는 테이블 UI 컴포넌트.

| Component | File | 역할 |
|-----------|------|------|
| CellRenderer | `table/CellRenderer.tsx` | 데이터 타입별 셀 렌더링 |
| ColumnFilterDropdown | `table/ColumnFilterDropdown.tsx` | 컬럼 헤더 필터 드롭다운 |
| ActiveFilterChips | `table/ActiveFilterChips.tsx` | 활성 필터 칩 표시 |
| Pagination | `table/Pagination.tsx` | 번호 기반 페이지네이션 |
| ExportDropdown | `table/ExportDropdown.tsx` | CSV/JSON 내보내기 드롭다운 |

### 4. 테이블 UX 규칙

**데이터 타입별 렌더링** (CellRenderer):
- 숫자: `text-right font-medium` + `font-variant-numeric: tabular-nums`
- 상태 키워드: 컬러 도트 `●` + 색상 텍스트 (정상=green, 점검중=yellow, 오류=red)
- null/undefined: `—` (`text-muted-foreground/50`)
- 긴 텍스트: `max-w-[160px] truncate`

**컬럼 헤더**:
- 컬럼명 클릭 → 정렬 토글 (asc → desc → none)
- ▼ 아이콘 클릭 → 필터 드롭다운 (텍스트 검색 + 유니크 값 체크박스)
- 활성 필터는 테이블 위에 pill 칩으로 표시

**페이지네이션**:
- 번호 버튼 (`w-6 h-6 rounded text-xs`)
- 현재 페이지: `bg-primary text-primary-foreground`
- 5페이지 초과: `‹ 1 ... 4 [5] 6 ... 10 ›` 말줄임

**행 스타일**:
- 패딩: `py-2` (8px)
- hover: `hover:bg-muted/20 transition-colors duration-150` (상태 표시라 알파 허용 — 단 놓인 바탕과 구분돼야 한다)
- 구분선: `row-divider` (`--divider` 색). 구조 경계에 알파를 붙인 `border-border/50`은 쓰지 않는다 — `boundary-alpha-gate.test.ts`가 막는다 ([01 §1-7](./01-design-tokens.md#1-7-영역-경계-단계-boundary-scale), WD-755)

**내보내기**:
- 헤더 액션 영역에 다운로드 아이콘 → CSV / JSON 드롭다운
- CSV: BOM(`\uFEFF`) + 콤마 구분, 따옴표/줄바꿈 이스케이프
- JSON: `JSON.stringify(data, null, 2)`

---

## F. 아직 구현되지 않은 확장 항목 (To-Be)

아래 항목은 현재(As-Is) 코드베이스에 없으며, 향후 구현이 권장된다.

| 항목 | 우선순위 | 설명 |
|------|----------|------|
| ~~Badge `success` variant~~ | ~~높음~~ | ~~상태 뱃지 일관성 확보를 위해 필요~~ → **완료** (`badge.tsx`) |
| ~~Badge `warning` variant~~ | ~~높음~~ | ~~동일~~ → **완료** (`badge.tsx`) |
| ~~Badge `info` variant~~ | ~~중간~~ | ~~정보성 상태 표시~~ → **완료** (`badge.tsx`) |
| Toast 유틸 함수 표준화 | 중간 | `toast.success()`, `toast.error()` 래퍼 |
| ~~DataTable 공통 컴포넌트~~ | ~~낮음~~ | ~~정렬/페이지네이션 통합 테이블~~ → **완료** (AI 위젯 `table/` 서브 컴포넌트로 구현) |
