import { describe, it, expect } from 'vitest';
import { normalizeProperty, normalizePropertyChecked } from './property-normalizer.js';

describe('normalizeProperty number', () => {
  it.each([
    ['1억 2천만원', 120_000_000],
    ['약 1억원', 100_000_000],
    ['3,500만원', 35_000_000],
    ['150000000', 150_000_000],
    ['2억', 200_000_000],
  ])('%s → %d', (raw, expected) => {
    expect(normalizeProperty('number', '원', raw)).toBe(expected);
  });
  it('파싱 불가 → null', () => {
    expect(normalizeProperty('number', '원', '피해 규모 큼')).toBeNull();
  });
});

describe('normalizeProperty date', () => {
  it.each([
    ['2024-03-05', '2024-03-05'],
    ['2024년 3월 5일', '2024-03-05'],
    ['2024.3.5', '2024-03-05'],
  ])('%s → %s', (raw, expected) => {
    expect(normalizeProperty('date', undefined, raw)).toBe(expected);
  });
  it('파싱 불가 → null', () => {
    expect(normalizeProperty('date', undefined, '작년 봄')).toBeNull();
  });
  it('윤년 2월 29일은 있는 날짜다', () => {
    expect(normalizePropertyChecked('date', undefined, '2024-02-29')).toEqual({ value: '2024-02-29', status: 'ok' });
  });
  it('날짜 뒤에 시각이나 글자가 이어져도 읽는다', () => {
    expect(normalizeProperty('date', undefined, '2024-03-05 14:30')).toBe('2024-03-05');
    expect(normalizeProperty('date', undefined, '2024년 3월 5일경')).toBe('2024-03-05');
  });
  // 모양만 맞고 달력에 없는 날짜는 저장하지 않고 검수로 보낸다(WD-1860).
  it.each(['2024.13.45', '2024-02-30', '2023-02-29', '2024-04-31', '2024-00-10', '2024-01-00', '2024년 2월 30일', '2024-02-290', '12024-01-10'])(
    '없는 날짜 %s → 검수', (raw) => {
      expect(normalizePropertyChecked('date', undefined, raw)).toEqual({ value: null, status: 'failed' });
    },
  );
});

describe('normalizeProperty text', () => {
  it('트림', () => { expect(normalizeProperty('text', undefined, '  전소  ')).toBe('전소'); });
  it('빈값 → null', () => { expect(normalizeProperty('text', undefined, '   ')).toBeNull(); });
});

describe('normalizePropertyChecked', () => {
  it('정상 파싱은 status=ok', () => {
    expect(normalizePropertyChecked('number', '원', '약 3천만원')).toEqual({ value: 30000000, status: 'ok' });
    expect(normalizePropertyChecked('date', undefined, '2026년 1월 15일')).toEqual({ value: '2026-01-15', status: 'ok' });
  });

  it('빈 문자열은 status=ok(값 없음 — 검수 대상 아님)', () => {
    expect(normalizePropertyChecked('number', '원', '   ')).toEqual({ value: null, status: 'ok' });
  });

  it('비어있지 않은데 파싱 실패면 status=failed', () => {
    expect(normalizePropertyChecked('number', '원', '수천만원대')).toEqual({ value: null, status: 'failed' });
    expect(normalizePropertyChecked('date', undefined, '작년 겨울')).toEqual({ value: null, status: 'failed' });
  });

  it('기존 normalizeProperty는 값만 반환(하위호환)', () => {
    expect(normalizeProperty('number', '원', '약 3천만원')).toBe(30000000);
    expect(normalizeProperty('number', '원', '수천만원대')).toBeNull();
  });
});

// 겹친 단위의 일부만 읽어 틀린 금액을 저장하던 결함(WD-1858)의 회귀 시험.
describe('한글 금액 — 단위가 겹친 표기 (WD-1858)', () => {
  it.each([
    ['3천5백만원', 35_000_000],
    ['1억 2천5백만원', 125_000_000],
    ['1조 2천억', 1_200_000_000_000],
    ['1조 5000억원', 1_500_000_000_000],
    ['5백만원', 5_000_000],
    ['5십만원', 500_000],
    ['2천5백원', 2_500],
    ['1만 5천원', 15_000],
    ['1조 5000만원', 1_000_050_000_000],
    ['천만원', 10_000_000],
    ['1억 천만원', 110_000_000],
    ['1.5억', 150_000_000],
    ['1.1억원', 110_000_000],
    ['총 3천만원', 30_000_000],
    ['대략 3천만원', 30_000_000],
    ['3천만원 상당', 30_000_000],
    ['1억여원', 100_000_000],
    ['3천만원 정도', 30_000_000],
    ['약 3천만원 가량', 30_000_000],
    ['3천만원 내외', 30_000_000],
    ['1억여원 상당', 100_000_000],
    ['약 1억 2천만원', 120_000_000],
    ['5000', 5000],
    ['12.5', 12.5],
    ['0', 0],
    ['30,000,000원', 30_000_000],
    ['1,234.5', 1234.5],
    ['2천500원', 2_500],
    ['약 1억 원 정도', 100_000_000],
    ['5000만원', 50_000_000],
  ])('%s → %d', (raw, expected) => {
    expect(normalizePropertyChecked('number', '원', raw)).toEqual({ value: expected, status: 'ok' });
  });

  // 범위·이어진 금액·뒤집힌 단위·끝수 생략 등 전부 읽을 수 없는 표기는 검수 큐로 보낸다.
  it.each([
    '3천만~5천만원',
    '3천만원 2천만원',
    '2만 3억',
    '1억 3천',
    '1억5000',
    '3천여만원',
    '5명',
    '12.5%',
    '만원',
    '1억 이상',
    '1.2.3억',
    '1억원 2천만원',
    '3천만원, 5백원',
    '3천원 5백원',
    '3000 5000',
    '3000, 5000',
    '1. 5천만원',
    '3,5',
    '3천5000',
    '5십100',
    '1억 20000만',
    '1조 15000억',
  ])('%s → 검수', (raw) => {
    expect(normalizePropertyChecked('number', '원', raw)).toEqual({ value: null, status: 'failed' });
  });

  // '원'이 아닌 속성은 그 속성의 단위를 떼고 읽는다.
  it.each([
    ['명', '3천명', 3000],
    ['명', '5만명', 50_000],
    ['명', '1만 5천명', 15_000],
    ['명', '5명', 5],
    ['명', '약 3천명 정도', 3000],
    ['건', '5천건', 5000],
    ['달러', '2천만 달러', 20_000_000],
    ['%', '12.5%', 12.5],
    ['만원', '3500만원', 35_000_000],
    [undefined, '3천명', 3000],
    [undefined, '3천만원', 30_000_000],
    [undefined, '2만 가구', 20_000],
    [undefined, '5건', 5],
    [undefined, '3천 KRW', 3000],
    ['조', '5', 5],
    ['KRW', '5000원', 5000],
    ['KRW', '3천만원', 30_000_000],
    ['KRW', '5000 KRW', 5000],
    ['원(KRW)', '5000원', 5000],
    ['원(KRW)', '3천만원', 30_000_000],
    ['만㎥', '5만㎥', 50_000],
    ['천kWh', '3천 kWh', 3000],
    ['만개소', '5만개소', 50_000],
    ['천마리', '3천마리', 3000],
    ['대', '30대', 30],
    ['KRW', 'krw 5000', 5000],
    ['원', '5000₩', 5000],
    ['원', '₩5000', 5000],
    ['원화', '3천만 원화', 30_000_000],
    ['(원)', '5000(원)', 5000],
    ['원(₩)', '5000원(₩)', 5000],
    ['krw', '5000 KRW', 5000],
    ['조원', '1조원', 1_000_000_000_000],
    ['원/월', '50만원', 500_000],
    ['원(VAT 포함)', '3천만원', 30_000_000],
    ['MW', '5MW', 5],
    ['조합', '5', 5],
    ['kWh', '5조 kWh', 5_000_000_000_000],
    [undefined, '1조 2천억', 1_200_000_000_000],
    ['시간', '2시간', 2],
    ['만명', '5만명', 50_000],
    ['천톤', '3천톤', 3000],
    ['백만 달러', '2백만 달러', 2_000_000],
    ['명', '3천여명 정도', 3000],
  ])('단위 %s: %s → %d', (unit, raw, expected) => {
    expect(normalizePropertyChecked('number', unit, raw)).toEqual({ value: expected, status: 'ok' });
  });

  // 다른 속성의 값을 잘못 추출한 것이거나, 단위의 수 글자를 값으로 읽으면 틀린 값이 된다.
  it.each([
    ['명', '5건'],
    ['명', '3천만원'],
    ['조각', '5조각'],
    ['조', '5조'],
    ['조합', '5조합'],
    ['백신', '5백신'],
    ['조건', '5조건'],
    ['조회', '5조회'],
    ['건', '5조건'],
    ['명', '5조'],
    [undefined, '5조회'],
    [undefined, '₩5000명'],
    // 원이 아닌 속성에 원화 금액이 오면 다른 값을 잘못 추출한 것이다.
    ['달러', 'KRW 5000'],
    ['달러', '₩5000'],
    ['명', '₩5000'],
    // 대소문자가 다르면 다른 단위다.
    ['MW', '5mW'],
    ['m', '30M'],
    ['만', '5만'],
    // 재는 단위는 속성에 단위가 없으면 무엇으로 잰 값인지 잃으므로 떼지 않는다.
    [undefined, '30분'],
    [undefined, '2시간'],
    [undefined, '5달러'],
    [undefined, '12.5%'],
    [undefined, '30m'],
    [undefined, '100㎡'],
    [undefined, '3천톤'],
    [undefined, '30대'],
    [undefined, '101동'],
  ])('단위 %s: %s → 검수', (unit, raw) => {
    expect(normalizePropertyChecked('number', unit, raw)).toEqual({ value: null, status: 'failed' });
  });

  it.each([
    ['금 3천만원', 30_000_000],
    ['일금 3천만원정', 30_000_000],
    ['총액 3천만원', 30_000_000],
    ['₩3,000만원', 30_000_000],
    ['3천만원.', 30_000_000],
    ['약 총 3천만원', 30_000_000],
    ['1.5천만원', 15_000_000],
  ])('흔한 금액 말: %s → %d', (raw, expected) => {
    expect(normalizePropertyChecked('number', '원', raw)).toEqual({ value: expected, status: 'ok' });
  });

  // 소수가 다른 항과 섞인 표기는 뜻이 분명하지 않다.
  it.each(['1.2억 3천만원', '1.5천5백', '1만 0.5'])('%s → 검수', (raw) => {
    expect(normalizePropertyChecked('number', '원', raw)).toEqual({ value: null, status: 'failed' });
  });
});

// 맨 앞의 빼기 부호를 읽는다. 구분 기호·범위일 수 있는 '-' 는 그대로 검수한다.
describe('음수 (WD-1868)', () => {
  it.each([
    ['℃', '-5', -5],
    ['℃', '-5℃', -5],
    ['℃', '\u22125', -5],
    ['%', '-3.2', -3.2],
    ['%', ' -3.2%', -3.2],
    ['원', '-3천만원', -30_000_000],
    ['원', '-30,000,000원', -30_000_000],
    ['원', '-1.1억', -110_000_000],
    ['원', '-₩5000', -5000],
    ['원', '-KRW 5000', -5000],
    ['원', '-krw 5000', -5000],
    ['원', '-백만원', -1_000_000],
    ['원', '-십만원', -100_000],
    ['원', '-천만원', -10_000_000],
    ['원', '-5000', -5000],
    ['건', '-5건', -5],
    ['℃', '-0', 0],
  ])('단위 %s: %s → %d', (unit, raw, expected) => {
    expect(normalizePropertyChecked('number', unit, raw)).toEqual({ value: expected, status: 'ok' });
  });

  it.each([
    ['원', '3-5'],
    ['원', '3 -5'],
    ['원', '-3-5'],
    ['원', '-5~-3'],
    ['원', '--5'],
    ['원', '- 5천만원'],
    ['원', '총액 - 3천만원'],
    ['원', '총액-3천만원'],
    ['원', '-3 5'],
    ['원', '△3천만원'],
    ['원', '-'],
    ['℃', '영하 5도'],
    ['조합', '-5조합'],
    ['명', '-5건'],
  ])('단위 %s: %s → 검수', (unit, raw) => {
    expect(normalizePropertyChecked('number', unit, raw)).toEqual({ value: null, status: 'failed' });
  });
});
