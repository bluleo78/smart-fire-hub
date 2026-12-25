import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeftRight, ChartLine, Clock, Folder, LayoutGrid, Lightbulb, List, Minus, Table, TriangleAlert, Type,
} from 'lucide-react';

import type { SectionType, TemplateSection } from '../api/proactive';

export interface SectionTypeDefinition {
  type: SectionType;
  // WD-893: 이모지는 OS·폰트마다 모양이 달라 lucide 컴포넌트로 통일한다
  icon: LucideIcon;
  label: string;
  description: string;
  color: string; // Tailwind border color class
  snippet: {
    key: string;
    type: SectionType;
    label: string;
    description: string;
  };
}

export const SECTION_TYPES: SectionTypeDefinition[] = [
  {
    type: 'text',
    icon: Type,
    label: 'Text',
    description: '마크다운 서술형 텍스트. 요약, 분석, 인사이트 설명.',
    color: 'border-l-blue-500',
    snippet: { key: 'new_text', type: 'text', label: '새 텍스트 섹션', description: '이 섹션에 대한 설명을 입력하세요' },
  },
  {
    type: 'cards',
    icon: LayoutGrid,
    label: 'Cards',
    description: '핵심 수치 카드. KPI, 통계 요약, 전주/전월 비교.',
    color: 'border-l-amber-500',
    snippet: { key: 'new_cards', type: 'cards', label: '핵심 지표', description: '주요 KPI 수치를 카드로 표시' },
  },
  {
    type: 'list',
    icon: List,
    label: 'List',
    description: '항목 나열. 주요 이슈, 변경사항, 권고사항.',
    color: 'border-l-slate-500',
    snippet: { key: 'new_list', type: 'list', label: '주요 항목', description: '나열할 항목 목록' },
  },
  {
    type: 'table',
    icon: Table,
    label: 'Table',
    description: '행/열 구조 데이터. 순위표, 비교표, 상세 통계.',
    color: 'border-l-indigo-500',
    snippet: { key: 'new_table', type: 'table', label: '데이터 테이블', description: '표 형식 데이터' },
  },
  {
    type: 'comparison',
    icon: ArrowLeftRight,
    label: 'Comparison',
    description: '기간 비교. 전주/전월/전년 대비 변화율 표시.',
    color: 'border-l-purple-500',
    snippet: { key: 'new_comparison', type: 'comparison', label: '기간 비교', description: '이전 기간 대비 변화를 비교' },
  },
  {
    type: 'alert',
    icon: TriangleAlert,
    label: 'Alert',
    description: '경고/알림. 이상치, 임계값 초과, 긴급 권고.',
    color: 'border-l-red-500',
    snippet: { key: 'new_alert', type: 'alert', label: '주요 경고', description: '주의가 필요한 항목' },
  },
  {
    type: 'timeline',
    icon: Clock,
    label: 'Timeline',
    description: '시간순 이벤트 나열. 사건 경과, 작업 히스토리.',
    color: 'border-l-cyan-500',
    snippet: { key: 'new_timeline', type: 'timeline', label: '타임라인', description: '시간순 이벤트 나열' },
  },
  {
    type: 'chart',
    icon: ChartLine,
    label: 'Chart',
    description: '차트/그래프 설명. 데이터 시각화 결과를 서술적으로 설명.',
    color: 'border-l-green-500',
    snippet: { key: 'new_chart', type: 'chart', label: '차트 분석', description: '데이터 시각화 결과 설명' },
  },
  {
    type: 'recommendation',
    icon: Lightbulb,
    label: 'Recommendation',
    description: 'AI 권고사항. 분석 결과를 바탕으로 제안하는 조치/개선 사항.',
    color: 'border-l-emerald-500',
    snippet: { key: 'new_recommendation', type: 'recommendation', label: '권고사항', description: 'AI가 제안하는 조치 사항' },
  },
  {
    type: 'group',
    icon: Folder,
    label: 'Group',
    description: '섹션 그룹/챕터. 하위 섹션을 묶는 컨테이너.',
    color: 'border-l-violet-500',
    snippet: { key: 'new_group', type: 'group', label: '새 그룹', description: '관련 섹션을 그룹으로 묶습니다' },
  },
  {
    type: 'divider',
    icon: Minus,
    label: 'Divider',
    description: '구분선. 섹션 간 시각적 구분.',
    color: 'border-l-gray-500',
    snippet: { key: 'new_divider', type: 'divider', label: '구분선', description: '' },
  },
];

export function getSectionTypeDef(type: string): SectionTypeDefinition | undefined {
  return SECTION_TYPES.find((s) => s.type === type);
}

/**
 * 섹션의 글자 칸(label·key·instruction)을 화면에 쓸 문자열로 읽는다 — 문자열이 아니면 빈 값으로 본다(WD-1992).
 * 왜: JSON 편집기나 옛 양식에는 숫자·객체도 올 수 있어, 그대로 쓰면 trim 이나 React 렌더가 던져 화면이 무너진다.
 */
export function sectionText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * 섹션의 표시·접근 이름 — 라벨이 없거나 공백뿐이면 종류 이름, 그것도 없으면 타입으로 대신한다.
 * 트리 행의 접근 이름·삭제 확인 창·낭독 문구가 같은 규칙을 쓰게 한 곳에서 정한다(WD-1260·WD-1382).
 */
export function sectionDisplayName(section: TemplateSection): string {
  return sectionText(section.label).trim() || getSectionTypeDef(section.type)?.label || section.type;
}

/**
 * 섹션 목록을 JSON 편집기 문서로 만든다 — 문서 모양(최상위는 sections 하나)을 한 곳에서 정한다(WD-1573).
 * 서버 양식은 sections 만 저장하므로 다른 키(옛 output_format 등)를 문서에 두면 저장되지 않는 값을 보이게 된다.
 */
export function serializeTemplateStructure(sections: TemplateSection[]): string {
  return JSON.stringify({ sections }, null, 2);
}

/** Parse JSON string into TemplateSection[]. Returns null on invalid JSON, [] on valid but empty. */
export function parseTemplateSections(json: string): TemplateSection[] | null {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed?.sections) ? (parsed.sections as TemplateSection[]) : [];
  } catch {
    return null;
  }
}

/**
 * 양식 JSON 편집기 내용에서 저장을 막을 첫 문제와 그 줄을 돌려준다(없으면 null).
 * 편집기 아래 안내·저장 차단·빌더 탭 전환 차단이 모두 이 함수 하나를 쓴다.
 * - 구문 오류: 런타임이 알려 준 위치를 줄 번호로 바꿔 안내한다(WD-1540).
 * - 모양 오류(WD-1573): 서버 양식은 최상위 sections(배열)만 저장하므로, 객체가 아닌 최상위·sections 밖 키·
 *   배열이 아닌 sections·두 번 나온 sections 를 막는다 — 그대로 두면 저장 결과가 편집기 내용과 조용히 달라진다.
 */
export function getTemplateJsonParseError(json: string): { line: number; message: string } | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      // 값이 시작하는 줄을 가리킨다 — 앞에 빈 줄이 있어도 엉뚱한 1번째 줄을 가리키지 않게
      return { line: lineAtOffset(json, Math.max(json.search(/\S/), 0)), message: '최상위는 { "sections": [...] } 객체여야 합니다.' };
    }
    // 키 자리의 줄 번호를 붙인 안내를 만든다
    const at = (offset: number, text: string) => {
      const line = lineAtOffset(json, offset);
      return { line, message: `${line}번째 줄${text}` };
    };
    const keys = findTopLevelKeys(json);
    const extra = keys.find((k) => k.key !== 'sections');
    if (extra) return at(extra.offset, `의 "${extra.key}" 는 저장되지 않는 키입니다. 최상위에는 sections 만 둘 수 있습니다.`);
    // JSON.parse 는 같은 키의 마지막 값만 남기므로 앞의 sections 가 조용히 사라진다 — 두 번째 자리를 알린다
    const sectionsKeys = keys.filter((k) => k.key === 'sections');
    if (sectionsKeys.length > 1) return at(sectionsKeys[1].offset, '에 "sections" 가 한 번 더 있습니다. sections 는 하나만 둘 수 있습니다.');
    // 배열이 아닌 sections 는 빈 섹션으로 저장돼 기존 섹션이 모두 지워진다 — 저장 전에 막는다
    if (sectionsKeys.length === 1 && !Array.isArray((parsed as Record<string, unknown>).sections)) {
      return at(sectionsKeys[0].offset, '의 "sections" 는 배열([...])이어야 합니다.');
    }
    return null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;

    const line = getJsonErrorLine(json, error.message);
    return { line, message: `JSON 형식이 올바르지 않습니다. ${line}번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.` };
  }
}

/**
 * 올바른 JSON 객체 문자열의 최상위 키를 문서 순서로(키 문자열 시작 offset 과 함께) 돌려준다.
 * 왜 직접 훑나: JSON.parse 결과로는 키의 줄 위치를 알 수 없고, 중첩 객체의 같은 이름 키와도 구분해야 해서다.
 * 입력은 이미 구문이 올바르다고 보고 오류 처리는 하지 않는다 — 구문이 틀린 입력(닫히지 않은 키 문자열 등)이면 던질 수 있으니
 * JSON.parse 가 성공한 뒤에만 부른다. 키 원문은 JSON.parse 로 풀어 이스케이프를 해소한다.
 */
export function findTopLevelKeys(json: string): { key: string; offset: number }[] {
  const keys: { key: string; offset: number }[] = [];
  let depth = 0;
  // 깊이 1 에서 `{` 또는 `,` 직후면 다음 문자열이 키다.
  let expectKey = false;
  for (let i = 0; i < json.length; i++) {
    const ch = json[i];
    if (ch === '"') {
      const start = i;
      i = skipJsonString(json, i);
      if (depth === 1 && expectKey) {
        keys.push({ key: JSON.parse(json.slice(start, i + 1)) as string, offset: start });
      }
      expectKey = false;
    } else if (ch === '{' || ch === '[') {
      depth++;
      expectKey = ch === '{' && depth === 1;
    } else if (ch === '}' || ch === ']') {
      depth--;
      expectKey = false;
    } else if (ch === ',') {
      expectKey = depth === 1;
    }
  }
  return keys;
}

/**
 * 올바른 양식 JSON 에서 최상위 sections 배열의 index 번째 항목이 시작하는 줄(1부터)을 돌려준다.
 * 왜 직접 훑나: JSON.parse 결과로는 항목의 줄 위치를 알 수 없어서다 — 「섹션 추가」가 객체 아닌 항목을 막을 때
 * 다른 막힘 안내처럼 줄 번호를 알리려고 쓴다(WD-1638 리뷰 후속).
 * getTemplateJsonParseError 가 null 인(구문·모양이 올바른) 입력에만 부른다. 찾지 못하면 sections 키의 줄(없으면 1).
 */
export function findSectionsItemLine(json: string, index: number): number {
  const key = findTopLevelKeys(json).find((k) => k.key === 'sections');
  if (!key) return 1;
  // 키 문자열 "sections" 에는 '[' 가 없으므로 그 뒤 첫 '[' 가 배열의 시작이다
  const start = json.indexOf('[', key.offset);
  let depth = 0; // 배열 안에서의 깊이 — 0 이면 항목 자리
  let item = 0;
  let expectItem = true; // '[' 또는 깊이 0 의 ',' 직후면 다음 글자가 항목의 시작이다
  for (let i = start + 1; i < json.length; i++) {
    const ch = json[i];
    if (' \t\n\r'.includes(ch)) continue;
    if (depth === 0 && expectItem) {
      if (item === index) return lineAtOffset(json, i);
      expectItem = false;
    }
    if (ch === '"') {
      i = skipJsonString(json, i);
    } else if (ch === '{' || ch === '[') {
      depth++;
    } else if (ch === '}' || ch === ']') {
      if (depth === 0) break; // sections 배열이 닫혔다
      depth--;
    } else if (ch === ',' && depth === 0) {
      item++;
      expectItem = true;
    }
  }
  return lineAtOffset(json, key.offset);
}

/**
 * 올바른 JSON 의 문자열 시작(여는 큰따옴표) 자리 start 에서 닫는 큰따옴표 자리를 돌려준다.
 * findTopLevelKeys·findSectionsItemLine 이 문자열 안의 괄호·쉼표를 구조로 읽지 않게 함께 쓴다.
 */
function skipJsonString(json: string, start: number): number {
  let i = start + 1;
  while (i < json.length && json[i] !== '"') {
    if (json[i] === '\\') i++; // 이스케이프된 글자는 건너뛴다
    i++;
  }
  return i;
}

/** 문자열 앞 offset 글자까지의 줄 수(1부터) — CRLF·CR·LF 를 모두 줄바꿈으로 센다. */
function lineAtOffset(json: string, offset: number): number {
  return json.slice(0, offset).split(/\r\n|\r|\n/).length;
}

/**
 * JSON.parse 오류 메시지와 입력으로 오류 줄 번호를 정한다.
 * 런타임마다 메시지 모양이 달라(V8 「(line N column M)」·「position N」, Firefox 「line N column M of the JSON data」,
 * 위치가 없는 「Unexpected token …」·Safari) 위치가 없으면 직접 훑어 첫 오류 자리를 찾는다(WD-1540 리뷰 후속 —
 * 위치 없는 메시지에서 늘 1번째 줄로 잘못 안내하던 문제).
 */
export function getJsonErrorLine(json: string, errorMessage: string): number {
  // 메시지에 인용된 입력과 구분하도록 끝에 붙은 위치 정보만 읽는다.
  const lineMatch = /\bline (\d+) column \d+(?:\)| of the JSON data)?$/i.exec(errorMessage);
  if (lineMatch) return Number(lineMatch[1]);
  const positionMatch = /\bposition (\d+)$/i.exec(errorMessage);
  if (positionMatch) return lineAtOffset(json, Number(positionMatch[1]));
  const offset = findJsonErrorOffset(json);
  return offset === null ? 1 : lineAtOffset(json, offset);
}

/**
 * JSON 문법을 직접 훑어 첫 구문 오류의 글자 위치를 돌려준다(올바르면 null).
 * 런타임 메시지에 위치가 없을 때만 쓰는 보조 — 편집기 번들(CodeMirror 파서)을 이 공용 모듈로 끌어오지 않으려고 작게 직접 쓴다.
 * 입력이 끝나 버린 오류(닫는 괄호 빠짐 등)는 마지막 글자 자리, 빈 입력은 0 이다.
 */
export function findJsonErrorOffset(json: string): number | null {
  let i = 0;
  // 공백(스페이스·탭·줄바꿈)을 건너뛴다.
  const skipWs = () => {
    while (i < json.length && ' \t\n\r'.includes(json[i])) i++;
  };
  // 오류를 위치와 함께 던져 재귀를 한 번에 빠져나온다.
  const fail = (at: number): never => {
    throw new JsonScanError(Math.min(at, json.length));
  };
  const parseString = () => {
    i++; // 여는 큰따옴표
    while (i < json.length) {
      const ch = json[i];
      if (ch === '"') {
        i++;
        return;
      }
      if (ch === '\\') {
        const next = json[i + 1];
        if (next === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(json.slice(i + 2, i + 6))) fail(i);
          i += 6;
        } else if (next !== undefined && '"\\/bfnrt'.includes(next)) {
          i += 2;
        } else {
          fail(i);
        }
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) fail(i); // 문자열 안 제어 문자(줄바꿈 포함)는 JSON 에서 금지
      i++;
    }
    fail(i); // 닫는 큰따옴표 없이 끝남
  };
  const parseValue = (): void => {
    skipWs();
    const ch = json[i];
    if (ch === '{') {
      i++;
      skipWs();
      if (json[i] === '}') {
        i++;
        return;
      }
      for (;;) {
        skipWs();
        if (json[i] !== '"') fail(i);
        parseString();
        skipWs();
        if (json[i] !== ':') fail(i);
        i++;
        parseValue();
        skipWs();
        if (json[i] === ',') {
          i++;
          continue;
        }
        if (json[i] === '}') {
          i++;
          return;
        }
        fail(i);
      }
    }
    if (ch === '[') {
      i++;
      skipWs();
      if (json[i] === ']') {
        i++;
        return;
      }
      for (;;) {
        parseValue();
        skipWs();
        if (json[i] === ',') {
          i++;
          continue;
        }
        if (json[i] === ']') {
          i++;
          return;
        }
        fail(i);
      }
    }
    if (ch === '"') return parseString();
    const literal = /^(?:true|false|null)/.exec(json.slice(i, i + 5));
    if (literal) {
      i += literal[0].length;
      return;
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(json.slice(i));
    if (number) {
      i += number[0].length;
      return;
    }
    fail(i);
  };
  try {
    parseValue();
    skipWs();
    if (i < json.length) fail(i); // 값 뒤에 남은 글자
    return null;
  } catch (e) {
    if (e instanceof JsonScanError) return e.offset;
    // 아주 깊은 중첩의 재귀 한도(RangeError) 등은 위치를 모르는 것으로 본다 — 안내용 보조라 화면을 깨뜨리지 않게.
    return null;
  }
}

/** findJsonErrorOffset 안에서만 쓰는 오류 — 첫 오류 위치를 싣는다. */
class JsonScanError extends Error {
  readonly offset: number;

  constructor(offset: number) {
    super('json-scan');
    this.offset = offset;
  }
}

/** 섹션 트리 최대 깊이(단계) — 깊이 검사·끌어 놓기 자리·하위 추가가 모두 이 값을 쓴다(WD-1261 리뷰 후속) */
export const MAX_SECTION_DEPTH = 3;

/** Validate that section nesting depth does not exceed maxDepth (default MAX_SECTION_DEPTH). */
export function validateSectionDepth(
  sections: TemplateSection[],
  maxDepth = MAX_SECTION_DEPTH,
  currentDepth = 1,
): boolean {
  for (const section of sections) {
    if (currentDepth > maxDepth) return false;
    if (section.children && section.children.length > 0) {
      if (section.type !== 'group') return false;
      if (!validateSectionDepth(section.children, maxDepth, currentDepth + 1)) return false;
    }
  }
  return true;
}

/** Flatten nested sections into a flat array (for counting, iterating). */
export function flattenSections(sections: TemplateSection[]): TemplateSection[] {
  const result: TemplateSection[] = [];
  for (const section of sections) {
    result.push(section);
    if (section.children) {
      result.push(...flattenSections(section.children));
    }
  }
  return result;
}

/**
 * 트리 전체의 key 를 문서 순서로 모은다(겹친 key 는 겹친 만큼).
 *
 * 왜 flattenSections 를 안 쓰는가: JSON 에서 막 파싱한 값이라 `children` 이 배열이 아니거나
 * 요소가 객체가 아닐 수 있는데 flattenSections 는 배열이라 가정해 던진다. 여기서는 배열인
 * `children` 만 내려가고, 객체이면서 `key` 가 문자열인 요소만 수집한다.
 */
function collectSectionKeys(items: unknown, keys: string[] = []): string[] {
  if (!Array.isArray(items)) return keys;
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    const { key, children } = item as { key?: unknown; children?: unknown };
    if (typeof key === 'string') keys.push(key);
    collectSectionKeys(children, keys);
  }
  return keys;
}

/** 이 key 를 쓰는 섹션이 트리 전체에 둘 이상인가 — 저장 검사의 중복 규칙(#361)을 Key 칸 오류에도 쓴다(WD-1992) */
export function isDuplicateSectionKey(key: string, sections: TemplateSection[]): boolean {
  return collectSectionKeys(sections).filter((k) => k === key).length > 1;
}

/**
 * JSON 편집기 「섹션 추가」가 쓸 새 key 를 **트리 전체**에서 겹치지 않게 고른다 (WD-1636).
 *
 * 왜 트리 전체인가: 저장 시 validateSectionKeys 가 그룹 하위까지 중복을 검사하므로, 최상위만
 * 보고 key 를 고르면 그룹 하위의 같은 key 와 겹쳐 저장이 막힌다. 이름 규칙은 그대로다
 * (`<baseKey>` 먼저, 겹치면 `<baseKey>_1`, `_2` …).
 *
 * @param baseKey 섹션 종류의 기본 key
 * @param sections 파싱한 JSON 의 `sections` 값 (배열이 아니면 빈 트리로 본다)
 */
export function nextAvailableSectionKey(baseKey: string, sections: unknown): string {
  const used = new Set(collectSectionKeys(sections));

  let key = baseKey;
  let counter = 1;
  while (used.has(key)) {
    key = `${baseKey}_${counter++}`;
  }
  return key;
}

/** 섹션 Key 허용 형식 — 영문 소문자로 시작, 이후 소문자/숫자/밑줄 */
const SECTION_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

/** 섹션 Key 형식이 맞는가 — 문자열이 아닌 값(없음·숫자)은 정규식이 문자열로 바꿔 통과시키므로 먼저 막는다 */
export function isValidSectionKey(key: unknown): boolean {
  return typeof key === 'string' && SECTION_KEY_PATTERN.test(key);
}

/**
 * 저장을 막는 섹션 문제 하나 — 토스트 문구와 그 문제가 난 섹션·칸을 함께 담는다.
 * 왜 묶나: 문구와 위치를 따로 구하면 토스트가 말하는 섹션과 초점이 가는 섹션이 어긋날 수 있다(WD-1992 리뷰 후속).
 */
export interface SectionProblem {
  message: string;
  /** 문제 섹션의 루트부터의 인덱스 경로 */
  path: number[];
  /** 고칠 수 있는 빌더 칸 — 빌더의 칸으로 고칠 수 없는 문제(형태·타입)는 null */
  field: 'label' | 'key' | null;
}

/**
 * 섹션 Key의 형식·유일성을 **트리 전역**에서 검증한다 (#361).
 *
 * 왜 트리 전역인가: `key`는 트리 전체의 식별자로 쓰인다(선택/삭제/드래그). 그룹 하위만
 * 검증에서 빠지면 중복 키가 저장되고, 이후 삭제 시 같은 키를 가진 무관한 섹션까지
 * 함께 지워지는 무음 데이터 유실이 발생한다.
 *
 * @returns 문제가 없으면 null, 있으면 사용자에게 보여줄 오류 메시지
 */
export function validateSectionKeys(sections: TemplateSection[]): string | null {
  return findKeyProblem(sections)?.message ?? null;
}

/** validateSectionKeys 의 본체 — 첫 문제를 위치와 함께 돌려준다 */
function findKeyProblem(sections: TemplateSection[]): SectionProblem | null {
  // 형태 검사(객체 아닌 섹션·배열 아닌 children·알 수 없는 타입)를 먼저 한 곳(findShapeProblem)에서 한다 —
  // 저장·탭 전환·편집기 아래 안내가 같은 순서(형태 → key)·같은 문구를 보이게 (WD-1626, WD-1625 와 합침)
  const shapeProblem = findShapeProblem(sections);
  if (shapeProblem) return shapeProblem;

  const seen = new Set<string>();

  // 어느 그룹 하위인지 알려주기 위해 조상 라벨을 누적하며 순회한다
  function walk(items: TemplateSection[], parentPath: number[], trail: string[]): SectionProblem | null {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      // 조상 경로 안내는 오류가 날 때만 만든다 — 입력마다 렌더 중 도는 검사라 정상 트리에서 매 항목 join 하지 않게
      const where = (): string => (trail.length > 0 ? ` (${trail.join(' > ')} 하위)` : '');
      const problem = (message: string): SectionProblem => ({ message, path: [...parentPath, i], field: 'key' });
      // key 가 없거나 문자열이 아닌 섹션은 위 형태 검사가 이미 막았다
      if (!isValidSectionKey(item.key)) {
        return problem(`섹션 Key "${item.key}"가 올바르지 않습니다${where()}. 영문 소문자, 숫자, 밑줄만 사용하세요.`);
      }
      if (seen.has(item.key)) return problem(`섹션 Key가 중복되었습니다: "${item.key}"${where()}`);
      seen.add(item.key);
      // children 형태도 형태 검사가 이미 봤다(null·undefined 는 없는 것)
      if (Array.isArray(item.children) && item.children.length > 0) {
        const found = walk(item.children, [...parentPath, i], [...trail, sectionText(item.label).trim() || item.key]);
        if (found) return found;
      }
    }
    return null;
  }

  return walk(sections, [], []);
}

/**
 * 섹션 객체 형태·타입 검증 — 트리 전역으로 순회하며 객체가 아닌 섹션·하위 섹션이 배열이 아닌 섹션·
 * 알 수 없는 타입인 첫 섹션을 막는다. 빌더 탭 전환 시 쓰는 형태 검증(빈 라벨은 막지 않는다).
 * @param sections 검증할 섹션 트리
 * @returns 문제 있으면 "섹션 \"...\"..." 메시지, 없으면 null
 */
export function validateSectionShape(sections: unknown[]): string | null {
  return findShapeProblem(sections)?.message ?? null;
}

/** validateSectionShape 의 본체 — 첫 문제를 위치와 함께 돌려준다. 빠진 key 만 빌더 칸(Key)으로 고칠 수 있다 */
function findShapeProblem(sections: unknown[]): SectionProblem | null {
  function walk(items: unknown[], parentPath: number[], trail: string[]): SectionProblem | null {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const where = (): string => ` (${trail.length > 0 ? `${trail.join(' > ')} 하위, ` : ''}${i + 1}번째 섹션)`;
      const problem = (message: string, field: SectionProblem['field'] = null): SectionProblem => ({
        message,
        path: [...parentPath, i],
        field,
      });
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return problem(`섹션 형식이 올바르지 않습니다${where()}.`);
      }
      const section = item as TemplateSection;
      const key = typeof section.key === 'string' ? section.key.trim() : '';
      if (!key) return problem(`섹션 Key가 없습니다${where()}.`, 'key');
      if (section.children !== undefined && section.children !== null && !Array.isArray(section.children)) {
        return problem(`섹션 "${key}"의 하위 섹션(children)은 목록이어야 합니다${where()}.`);
      }
      if (section.type !== undefined && section.type !== null && !getSectionTypeDef(section.type)) {
        return problem(`섹션 "${key}"${where()}의 타입 "${section.type}"은(는) 알 수 없는 타입입니다.`);
      }
      if (Array.isArray(section.children) && section.children.length > 0) {
        const found = walk(section.children, [...parentPath, i], [...trail, sectionText(section.label).trim() || key]);
        if (found) return found;
      }
    }
    return null;
  }

  return walk(sections, [], []);
}

/** 섹션 이름(label)이 비었는가 — 공백만 있어도, 문자열이 아니어도 빈 것 */
export function isBlankSectionLabel(label: unknown): boolean {
  return !sectionText(label).trim();
}

/**
 * 섹션 라벨·타입 검증 — 트리 전역으로 순회하며 라벨이 비었거나 알 수 없는 타입인 첫 섹션을 막는다.
 * 조용히 저장되면 안 되므로 저장 전 공통 한 곳에서 검사한다 (WD-1625).
 * @param sections 검증할 섹션 트리
 * @returns 문제 있으면 "섹션 \"...\"의 라벨이 비었습니다" / "알 수 없는 타입" 메시지, 없으면 null
 */
export function validateSectionLabelAndType(sections: TemplateSection[]): string | null {
  return findLabelProblem(sections)?.message ?? null;
}

/** validateSectionLabelAndType 의 본체 — 첫 문제를 위치와 함께 돌려준다 */
function findLabelProblem(sections: TemplateSection[]): SectionProblem | null {
  const shapeProblem = findShapeProblem(sections);
  if (shapeProblem) return shapeProblem;

  // 트리 순서(부모 → 하위)로 이름이 빈 첫 섹션을 찾는다
  function walk(items: TemplateSection[], parentPath: number[], trail: string[]): SectionProblem | null {
    for (let i = 0; i < items.length; i++) {
      const section = items[i];
      const path = [...parentPath, i];
      if (isBlankSectionLabel(section.label)) {
        const where = ` (${trail.length > 0 ? `${trail.join(' > ')} 하위, ` : ''}${i + 1}번째 섹션)`;
        return { message: `섹션 "${section.key.trim()}"${where}의 이름(label)이 비어 있습니다.`, path, field: 'label' };
      }
      if (section.children && section.children.length > 0) {
        const found = walk(section.children, path, [...trail, section.label.trim()]);
        if (found) return found;
      }
    }
    return null;
  }

  return walk(sections, [], []);
}

/** checkSectionKeys·findSaveProblem 이 검사 중 예외(중첩이 너무 깊어 RangeError 등)를 만났을 때 보여줄 안내 문구 */
export const SECTION_CHECK_FAILED_MESSAGE =
  '섹션 구조를 검사하지 못했습니다 — 중첩이 너무 깊거나 형식이 올바르지 않습니다.';

/**
 * validateSectionKeys 를 던지지 않게 감싼다.
 *
 * 왜: JSON 편집기 입력 중 렌더·저장·탭 전환에서 부르므로, 재귀가 던지면 화면이 오류 경계로 가 버린다.
 * 던지면 안내 문구를 오류로 돌려 호출부가 같은 방식으로 막게 한다.
 */
export function checkSectionKeys(sections: TemplateSection[]): string | null {
  try {
    return validateSectionKeys(sections);
  } catch {
    return SECTION_CHECK_FAILED_MESSAGE;
  }
}

/**
 * 저장 전 섹션 검사 — 형태·라벨·타입을 먼저, 그다음 key 형식·중복을 본다. 첫 오류 문구, 없으면 null. 던지지 않는다.
 * 왜: 저장 토스트와 JSON 편집기 아래 안내가 같은 순서로 같은 문구를 보이도록 한 곳에서 순서를 정한다(WD-1626 리뷰 후속).
 * 형태 검사를 key 검사 앞에 두는 까닭은 형태 오류를 key 검사가 먼저 삼키면 안내에 닿지 못해서다(WD-1625).
 */
export function checkSectionsForSave(sections: TemplateSection[]): string | null {
  return findSaveProblem(sections)?.message ?? null;
}

/**
 * checkSectionsForSave 와 같은 검사를 하되 문제 섹션의 위치·칸도 함께 돌려준다 — 저장이 막히면 그 칸으로 데려가려고(WD-1992).
 * 검사가 던지면(중첩이 너무 깊음) 데려갈 섹션이 없으므로 field 는 null 이다.
 */
export function findSaveProblem(sections: TemplateSection[]): SectionProblem | null {
  try {
    return findLabelProblem(sections) ?? findKeyProblem(sections);
  } catch {
    return { message: SECTION_CHECK_FAILED_MESSAGE, path: [], field: null };
  }
}
