// 추출된 원시 속성값(문자열)을 온톨로지 data_type 에 맞는 타입값으로 정규화한다.
// 순수 함수 — 실패 시 null(속성 누락). 실문서 추출 품질 증명은 A1 게이트로 이연(여기선 배관).

// [몇 개, 단위] 항을 앞에서부터 더한다. 뒤에 오는 값이 앞 단위보다 작지 않으면 null —
// '3천5000'·'1억 20000만' 은 두 금액이 이어졌거나 잘못 추출된 것이라 합치지 않는다.
function sumDescending(terms: Array<[number, number]>): number | null {
  let total = 0;
  let limit = Infinity;
  for (const [count, unit] of terms) {
    const value = count * unit;
    if (value >= limit) return null;
    total += value;
    limit = unit;
  }
  return total;
}

// 만 미만 한 묶음('2천5백', '3500', '천')을 전체 일치로 읽는다. 다 읽지 못하면 null.
// 천·백·십 앞에 수가 없으면 1로 본다('천만원' → 천 묶음 × 만).
function parseBelowMan(part: string): number | null {
  const m = part.match(
    /^(?:(\d+(?:\.\d+)?)?(천))?(?:(\d+(?:\.\d+)?)?(백))?(?:(\d+(?:\.\d+)?)?(십))?(\d+(?:\.\d+)?)?$/,
  );
  // 빈 문자열은 모든 자리가 생략된 채로도 정규식에 맞으므로 따로 거른다.
  if (part === '' || !m) return null;
  const [, th, thUnit, hu, huUnit, te, teUnit, one] = m;
  const terms: Array<[number, number]> = [];
  if (thUnit) terms.push([Number(th ?? 1), 1000]);
  if (huUnit) terms.push([Number(hu ?? 1), 100]);
  if (teUnit) terms.push([Number(te ?? 1), 10]);
  if (one) terms.push([Number(one), 1]);
  return sumDescending(terms);
}

// 천 단위 구분 쉼표를 쓴 수('30,000,000'). 이 모양이 아닌 쉼표는 두 값의 구분일 수 있어 남긴다.
const THOUSANDS_GROUPED = /(?<![\d.,])\d{1,3}(?:,\d{3})+(?!\d)/g;

// 세는 말. 속성에 단위가 없을 때 값 뒤에서 뗀다. '30분'·'2시간' 같은 재는 단위는 무엇으로 잰 값인지
// 잃어 크기가 섞이고, '30대'(나이)·'101동'(이름)은 개수가 아닐 수 있어 넣지 않는다.
const COUNT_UNITS = ['명', '인', '건', '개', '곳', '채', '회', '가구', '세대'];

// 원과 같은 단위인가('KRW'·'원화'·'원(KRW)'·'(원)').
const WON_UNIT = /^\(?(?:원화?|KRW|₩)\)?(?:\((?:원화?|KRW|₩)\))?$/;
const WON_NOTATIONS = ['원', '원화', 'KRW', '₩', '원(KRW)'];

// 앞에 수 글자가 붙어 '만㎥'·'천마리'처럼 쓰일 수 있는 단위. 목록에 없는 말은 수로 읽지 않는다 —
// '조합'·'백신'처럼 수 글자로 시작할 뿐인 말의 '5조합'이 5조로 저장되는 것보다 검수가 낫다.
const CURRENCY_UNITS = ['달러', '유로', '엔', '위안'];
const SCALABLE_UNITS = [
  ...COUNT_UNITS, ...CURRENCY_UNITS, '대', '동', '층', '호', '석', '권', '척', '주', '매', '개소', '마리', '필지',
  '시간', '분', '초', '일', '년', '개월', '평', '톤', '배럴', '리터', '미터', '킬로미터', '그램', '킬로그램',
];
// '㎥'·'kWh'처럼 한글이 없는 단위는 수 글자로 시작하는 낱말의 일부일 수 없다.
const NON_HANGUL_UNIT = /^[^가-힣]+$/;

// 값에서 뗄 단위. won 이면 앞에 붙은 'KRW'·'₩'도 뗀다.
// notations 가 null 이면 단위 속 수 글자를 값과 가를 수 없어 수 글자가 든 값은 읽지 않는다.
interface RemovableUnit { won: boolean; notations: string[] | null; }

// '조'를 1조로 읽어도 되는 단위인가. 세는 말 앞의 '조'는 '5조건'·'5조회'처럼 낱말의 일부이거나 팀 수다.
function allowsTrillion(notation: string): boolean {
  return WON_UNIT.test(notation) || CURRENCY_UNITS.includes(notation) || NON_HANGUL_UNIT.test(notation);
}

// 속성 단위가 있으면 그것만 뗀다 — 인원 속성에 금액이 들어오면 다른 값을 잘못 추출한 것이라 검수로 가야 한다.
function removableUnit(unit: string | undefined, raw: string): RemovableUnit {
  const u = upperKrw(unit ?? '').replace(/\s/g, '');
  // 단위가 없으면 원이나 세는 말로 본다. 다만 '₩5000명'처럼 원 표기가 있으면 세는 말은 떼지 않는다.
  if (!u) return { won: true, notations: /₩|KRW/.test(raw) ? WON_NOTATIONS : [...WON_NOTATIONS, ...COUNT_UNITS] };
  // '만원'·'만명'을 통째로 떼면 '3500만원'이 3500 이 되므로 '원'·'명'만 떼고 '만'은 값으로 읽는다.
  const tail = u.replace(/^[조억만천백십]+/, '');
  // '원/월'·'원(VAT 포함)'처럼 조건이 붙은 원 단위도 원문에는 보통 '50만원'으로 적힌다.
  if (WON_UNIT.test(tail) || WON_UNIT.test(tail.replace(/[/(].*$/, ''))) return { won: true, notations: [...WON_NOTATIONS, tail] };
  if (tail === u) return { won: false, notations: [u] };
  const known = u.startsWith('조') ? allowsTrillion(tail) : SCALABLE_UNITS.includes(tail) || NON_HANGUL_UNIT.test(tail);
  return { won: false, notations: known ? [tail] : null };
}

// 'krw'를 'KRW'로 맞춘다. 다른 단위는 대소문자가 다르면 다른 단위다('mW'와 'MW').
function upperKrw(s: string): string {
  return s.replace(/krw/gi, 'KRW');
}

// 값을 바꾸지 않는 덧말을 떼고 문법에 넣을 문자열로 만든다. 값의 경계가 사라질 상황이면 null.
function stripAmountDecorations(raw: string, unit: string | undefined): string | null {
  const s = upperKrw(raw).replace(THOUSANDS_GROUPED, (n) => n.replace(/,/g, '')).trim();
  // '3000 5000'·'1. 5천만원'(목록 번호)처럼 공백으로 떨어진 두 수는 붙이면 다른 수가 된다.
  if (/\d\.?\s+\.?\d/.test(s)) return null;
  const { won, notations } = removableUnit(unit, s);
  // '이상'·'미만' 같은 범위 표현은 떼지 않는다. '1억여원 상당'처럼 덧말은 겹칠 수 있다.
  const bare = s
    .replace(/\s/g, '')
    .replace(won ? /^(총액|총|대략|약|일금|금|₩|KRW)+/ : /^(총액|총|대략|약)+/, '')
    .replace(/\.$/, '')
    .replace(/원정$/, '원');
  // 단위는 맨 끝(뒤 덧말 앞 포함) 하나만 뗀다 — 안쪽 '원'을 지우면 '1억원 2천만원'이 한 금액이 된다.
  // '%' 같은 단위가 정규식 문법으로 읽히지 않게 이스케이프한다.
  const unitPattern = notations?.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const found = unitPattern ? bare.match(new RegExp(`(${unitPattern})(?:여|정도|가량|상당|내외)*$`)) : null;
  const amount = (found ? bare.slice(0, found.index) : bare).replace(/(여|정도|가량|상당|내외)+$/, '');
  if (notations === null && /[조억만천백십]/.test(amount)) return null;
  // 값에 단위가 없으면 속성 단위로 본다(단위 없는 속성은 '원' — '1조 2천억'은 금액이다).
  const notation = found?.[1] ?? notations?.[0];
  return notation && amount.includes('조') && !allowsTrillion(notation) ? null : amount;
}

// 한국어 수량 표현을 숫자로 환산한다. '1억 2천5백만원' → 125000000. 실패 시 null.
// 표기 전체가 문법에 맞을 때만 성공한다 — 일부만 맞아도 성공으로 돌리면 틀린 금액이
// 검수 없이 저장되므로(WD-1858), 조금이라도 남으면 null 로 검수 큐에 보낸다.
function parseUnsignedNumber(raw: string, unit?: string): number | null {
  const s = stripAmountDecorations(raw, unit);
  if (!s) return null;
  // 순수 숫자면 그대로.
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  // 소수는 '1.5억'·'1.5천만'처럼 혼자일 때만 읽는다 — '1.2억 3천만'처럼 다른 항이 섞이면 뜻이 분명하지 않다.
  if (s.includes('.') && !/^\d+\.\d+[천백십]?[조억만]?$/.test(s)) return null;
  // 조 → 억 → 만 → 끝수 순서로 나눈다. 순서가 뒤집히거나 같은 단위가 두 번 나오면 맞지 않는다.
  const m = s.match(/^(?:([^조억만]+)조)?(?:([^조억만]+)억)?(?:([^조억만]+)만)?([^조억만]*)$/);
  if (!m) return null;
  const [, jo, eok, man, rest] = m;
  // '1억 3천'·'1억5000' 은 끝의 '만'을 생략한 말인지 알 수 없어, 어느 쪽으로도 단정하지 않고 검수한다.
  if (rest && (jo || eok) && !man) return null;
  const groups: Array<[string | undefined, number]> = [[jo, 1e12], [eok, 1e8], [man, 1e4], [rest, 1]];
  const terms: Array<[number, number]> = [];
  for (const [part, unit] of groups) {
    if (!part) continue;
    const count = parseBelowMan(part);
    if (count === null) return null;
    terms.push([count, unit]);
  }
  const total = sumDescending(terms);
  // '1.1억' 처럼 소수 단위를 곱할 때 생기는 부동소수점 찌꺼기를 없앤다.
  return total === null ? null : Math.round(total);
}

// 맨 앞의 빼기 부호('-'·'−'). 수·원 표기·자릿말이 바로 붙어 있을 때만 부호로 본다.
const LEADING_MINUS = /^[-\u2212](?=\d|₩|KRW|[천백십])/i;

// 음수까지 읽는다(WD-1868). 부호는 공백을 지우기 전 원문에서 판정한다 — '- 5천만원'이나
// 덧말 뒤의 '-'('총액-3천만원')는 구분 기호일 수 있어 부호로 보지 않고 검수로 보낸다.
function parseKoreanNumber(raw: string, unit?: string): number | null {
  const trimmed = raw.trim();
  if (!LEADING_MINUS.test(trimmed)) return parseUnsignedNumber(raw, unit);
  const value = parseUnsignedNumber(trimmed.slice(1), unit);
  // '-0'은 -0 이 아니라 0 으로 저장한다.
  return value === null || value === 0 ? value : -value;
}

// 날짜 표기의 모양만 읽어 'YYYY-MM-DD' 로 바꾼다. 실패 시 null. 달력에 있는 날짜인지는 보지 않는다 —
// 검수 정정이 「형식 오류」와 「없는 날짜」를 나눠 안내하도록 isRealDate 와 따로 둔다.
export function readDateShape(raw: string): string | null {
  // 앞뒤에 숫자가 더 있으면 읽지 않는다 — '2024-02-290' 을 잘라 있는 날짜 2024-02-29 로 읽지 않게 한다.
  const m = raw.match(/(?<!\d)(\d{4})\s*[-.년]\s*(\d{1,2})\s*[-.월]\s*(\d{1,2})(?!\d)/);
  if (!m) return null;
  const [, y, mo, d] = m;
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

/** YYYY-MM-DD로 정규화된 날짜가 달력상 실재하는지 확인한다(2026-02-31 같은 논리적 무효 날짜 배제). */
export function isRealDate(normalized: string): boolean {
  const [y, m, d] = normalized.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  // 존재하지 않는 날짜는 JS Date가 다음 달로 굴려버리므로(2026-02-31 → 3-03) 구성요소 왕복으로 판별한다.
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// 날짜 표기를 'YYYY-MM-DD' 로 정규화한다. 읽지 못하거나 달력에 없는 날짜면 null —
// 없는 날짜를 저장하지 않고 원문을 검수 큐로 보내기 위해서다(WD-1860).
function parseDate(raw: string): string | null {
  const date = readDateShape(raw);
  return date !== null && isRealDate(date) ? date : null;
}

// 정규화 결과 + 파싱 상태. status='failed'는 검수 큐(HITL) 탐지 트리거로 쓰인다.
export interface NormalizeResult { value: number | string | null; status: 'ok' | 'failed'; }

// raw를 dataType에 맞게 정규화하고, 실패 여부까지 반환한다(검수 큐 탐지용).
// 빈 입력(공백/빈문자)은 값 없음이지만 status=ok — 원문에 값이 없었던 것이므로 검수 대상이 아니다.
// 비어있지 않은데 파싱이 실패하면 status=failed — 사람이 정정할 수 있게 검수 큐로 보낸다.
export function normalizePropertyChecked(
  dataType: 'text' | 'number' | 'date', unit: string | undefined, raw: string,
): NormalizeResult {
  if (typeof raw !== 'string') return { value: null, status: 'ok' };
  const isBlank = raw.trim() === '';
  let value: number | string | null;
  switch (dataType) {
    case 'number': value = parseKoreanNumber(raw, unit); break;
    case 'date': value = parseDate(raw); break;
    case 'text': { const t = raw.trim().replace(/\s+/g, ' '); value = t === '' ? null : t; break; }
    default: value = null;
  }
  const status: 'ok' | 'failed' = value === null && !isBlank ? 'failed' : 'ok';
  return { value, status };
}

// 하위호환 래퍼 — 값만 필요한 기존 호출부용.
export function normalizeProperty(
  dataType: 'text' | 'number' | 'date', unit: string | undefined, raw: string,
): number | string | null {
  return normalizePropertyChecked(dataType, unit, raw).value;
}
