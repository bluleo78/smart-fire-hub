import type { TemplateSection } from '@/api/proactive';

/**
 * 트리 행 id — 섹션 객체에 붙는 안정된 id (WD-1263).
 * 섹션 key 는 겹칠 수 있고(#361) 이동하면 자리(path)도 바뀌므로 끌기 id·React key 로 쓸 수 없다.
 * 데이터 모델·저장 본문에 id 를 넣지 않으려고 WeakMap 으로 객체에 붙인다.
 */
const rowIdMap = new WeakMap<TemplateSection, string>();
let rowIdCounter = 0;

/** 섹션 객체의 행 id — 같은 객체는 늘 같은 id 를 받고 key 와는 무관하다 */
export function rowIdOf(section: TemplateSection): string {
  let id = rowIdMap.get(section);
  if (!id) {
    id = `row-${++rowIdCounter}`;
    rowIdMap.set(section, id);
  }
  return id;
}

/**
 * 섹션 객체가 이미 행 id 를 받았는지 — rowIdOf 는 부르면 id 가 생기므로 상태 확인용으로 따로 둔다 (WD-1265).
 */
export function hasRowId(section: TemplateSection): boolean {
  return rowIdMap.has(section);
}

/**
 * 불변 갱신으로 새로 만든 섹션 객체가 원래 객체의 행 id 를 이어받게 한다.
 * 라벨 수정·하위 추가·이동으로 조상 그룹 객체가 다시 만들어져도 행이 다시 그려지지 않고
 * 포커스·끌기 등록이 같은 섹션에 남게 하려는 것이다.
 */
export function keepRowId(prev: TemplateSection, next: TemplateSection): TemplateSection {
  rowIdMap.set(next, rowIdOf(prev));
  return next;
}
