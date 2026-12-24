import { describe, it, expect, vi } from 'vitest';
import { extractGraph } from './extractor.js';
import { CORE_ONTOLOGY } from './ontology.js';
import type { CompleteFn } from './llm-completer.js';

describe('extractGraph', () => {
  it('온톨로지 유효 엔티티/관계만 반환하고 무효분은 폐기한다', async () => {
    const jsonPayload = JSON.stringify({
      entities: [
        { type: 'Incident', name: '2026-001' },
        { type: 'Cause', name: '전기적 요인' },
        { type: 'Person', name: '홍길동' },          // 온톨로지 밖 → 폐기
      ],
      relations: [
        { subject: '2026-001', type: 'CAUSED_BY', object: '전기적 요인' }, // 유효
        { subject: '전기적 요인', type: 'CAUSED_BY', object: '2026-001' }, // 방향 위반 → 폐기
      ],
    });
    const complete: CompleteFn = vi.fn().mockResolvedValue('```json\n' + jsonPayload + '\n```');

    const result = await extractGraph('화재 보고서 본문...', { complete, ontology: CORE_ONTOLOGY });
    expect(result.entities).toEqual([
      { type: 'Incident', name: '2026-001' },
      { type: 'Cause', name: '전기적 요인' },
    ]);
    expect(result.relations).toEqual([
      { subject: '2026-001', type: 'CAUSED_BY', object: '전기적 요인' },
    ]);
  });

  it('깨진 JSON이면 빈 결과를 반환한다(배치 중단 없이)', async () => {
    const complete: CompleteFn = vi.fn().mockResolvedValue('no json here');
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toEqual({ entities: [], relations: [], failed: true });
  });

  // WD-1764: 읽지 못한 응답은 "이 묶음에 뽑을 것이 없다"와 구분해 표시한다 — 적재가 근거 정리를 건너뛰는 기준이다.
  it.each([
    ['빈 객체', '{}'],
    ['relations 없이 일부만 답함', '{"entities":[]}'],
    ['entities 없이 일부만 답함', '{"relations":[]}'],
    ['배열이 아닌 값', '{"entities":{},"relations":[]}'],
    ['원소에 이름이 없음', '{"entities":[{"type":"Cause","label":"누전"}],"relations":[]}'],
    ['원소가 null', '{"entities":[null],"relations":[]}'],
    ['관계에 목적어가 없음', '{"entities":[],"relations":[{"subject":"a","type":"CAUSED_BY"}]}'],
  ])('%s 이면 failed 를 표시한다 (WD-1764)', async (_label, response) => {
    const complete: CompleteFn = vi.fn().mockResolvedValue(response);
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toEqual({ entities: [], relations: [], failed: true });
  });

  it('일부만 읽혀도 읽힌 엔티티는 남기고 failed 를 표시한다 (WD-1764)', async () => {
    const complete: CompleteFn = vi.fn().mockResolvedValue('{"entities":[{"type":"Cause","name":"누전"}]}');
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toEqual({ entities: [{ type: 'Cause', name: '누전' }], relations: [], failed: true });
  });

  it('온톨로지에 없는 타입만 답하면 정상 응답이라 failed 키가 없다 (WD-1764)', async () => {
    const complete: CompleteFn = vi.fn().mockResolvedValue('{"entities":[{"type":"Person","name":"홍길동"}],"relations":[]}');
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toStrictEqual({ entities: [], relations: [] });
  });

  it('온톨로지가 허용하지 않는 관계만 버렸으면 정상 응답이라 failed 키가 없다 (WD-1764)', async () => {
    const complete: CompleteFn = vi.fn().mockResolvedValue(
      '{"entities":[{"type":"Cause","name":"누전"}],"relations":[{"subject":"누전","type":"NO_SUCH","object":"누전"}]}',
    );
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toStrictEqual({ entities: [{ type: 'Cause', name: '누전' }], relations: [] });
  });

  it('두 배열을 모두 비워 답하면 정상 응답이라 failed 키가 없다 (WD-1764)', async () => {
    const complete: CompleteFn = vi.fn().mockResolvedValue('{"entities":[],"relations":[]}');
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toStrictEqual({ entities: [], relations: [] });
  });

  // #711: 자격증명 실패는 청크마다 반복될 뿐이라 빈 결과로 삼키지 않고 다시 던진다(원인이 드러나게).
  it('자격증명 실패(AiCredentialFailureError)는 빈 결과로 삼키지 않고 전파한다', async () => {
    const { AiCredentialFailureError, AUTH_FAILURE_KOREAN_MESSAGE } = await import('../agent/ai-auth-failure.js');
    const complete: CompleteFn = vi.fn().mockRejectedValue(new AiCredentialFailureError(AUTH_FAILURE_KOREAN_MESSAGE));
    await expect(extractGraph('text', { complete, ontology: CORE_ONTOLOGY })).rejects.toThrow(AUTH_FAILURE_KOREAN_MESSAGE);
  });

  it('complete가 예외를 던지면 빈 결과를 반환한다(fail-soft)', async () => {
    const complete: CompleteFn = vi.fn().mockRejectedValue(new Error('claude CLI 실패'));
    const result = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    expect(result).toEqual({ entities: [], relations: [], failed: true });
  });

  // D.2 회귀: 관리자가 지식 모델(DB)에 새 타입을 추가하면, 하드코딩 ENTITY_TYPES/RELATION_TYPES에
  // 없어도(Witness/TESTIFIED_BY는 CORE_ONTOLOGY 번들에 없음) 로드된 ontology 인자만 보고 통과해야 한다.
  it('DB에서 추가된(번들 상수엔 없는) 새 타입도 로드된 ontology에 있으면 폐기하지 않는다', async () => {
    const extendedOntology = {
      ...CORE_ONTOLOGY,
      entities: [
        ...CORE_ONTOLOGY.entities,
        { id: 999, type: 'Witness', description: '목격자', naming: '본문 표기 보존', resolution: 'embedding' as const },
      ],
      relations: [
        ...CORE_ONTOLOGY.relations,
        { subject: 'Incident', relation: 'TESTIFIED_BY', object: 'Witness', description: '사건을 증언한 목격자' },
      ],
    };
    const jsonPayload = JSON.stringify({
      entities: [
        { type: 'Incident', name: '2026-001' },
        { type: 'Witness', name: '김철수' },
      ],
      relations: [{ subject: '2026-001', type: 'TESTIFIED_BY', object: '김철수' }],
    });
    const complete: CompleteFn = vi.fn().mockResolvedValue('```json\n' + jsonPayload + '\n```');

    const result = await extractGraph('화재 보고서 본문...', { complete, ontology: extendedOntology });

    expect(result.entities).toEqual([
      { type: 'Incident', name: '2026-001' },
      { type: 'Witness', name: '김철수' },
    ]);
    expect(result.relations).toEqual([
      { subject: '2026-001', type: 'TESTIFIED_BY', object: '김철수' },
    ]);
  });
});

describe('extractGraph 속성 추출', () => {
  it('정의된 속성은 정규화, 미정의 키는 폐기', async () => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: '2024 서울 창고 화재', properties: { 피해액: '약 1억 2천만원', 헛것: 'x' } }],
      relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.entities[0].properties).toEqual({ 피해액: 120_000_000 });
  });

  it('정규화 실패 속성은 제외', async () => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: '큼' } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.entities[0].properties).toBeUndefined();
  });

  it.each([
    ['객체', { 값: 1 }, true],
    ['배열', [5000], true],
    ['참거짓', true, true],
    ['null(값 없음)', null, undefined],
  ])('정의된 속성 값이 %s 일 때 읽지 못한 값만 failed 로 센다 (WD-1764)', async (_label, value, failed) => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: value } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.entities).toEqual([{ type: 'Incident', name: 'X' }]);
    expect(res.failed).toBe(failed);
  });

  // 숫자 속성은 모델이 글자가 아닌 숫자로 답할 수 있다 — 값을 쓰고 묶음을 실패로 세지 않는다(WD-1764 리뷰 후속).
  it('속성 값을 숫자로 답하면 글자와 똑같이 정규화하고 failed 로 세지 않는다 (WD-1764)', async () => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: 5000 } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res).toEqual({ entities: [{ type: 'Incident', name: 'X', properties: { 피해액: 5000 } }], relations: [] });
  });

  it('숫자로 답한 값을 정규화하지 못하면 글자 원문으로 검수에 넘긴다 (WD-1764)', async () => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: 1e21 } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.propertyReviewCandidates).toEqual([
      { entityType: 'Incident', entityName: 'X', propertyName: '피해액', dataType: 'number', rawText: '1e+21', unit: '원' },
    ]);
    expect(res.failed).toBeUndefined();
  });

  it.each([-5000, '-5000'])('음수는 숫자로 답해도 글자로 답해도 음수로 저장한다 (WD-1868): %j', async (answered) => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 피해액: answered } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.entities[0].properties).toEqual({ 피해액: -5000 });
    expect(res.propertyReviewCandidates).toBeUndefined();
  });

  // 글자·날짜 속성을 숫자로 답하면 글자로 쓰되, JSON 을 읽을 때 표기가 바뀌는 소수(1.10 → 1.1)와 긴 번호는 틀린 값이라 쓰지 않는다.
  it.each([
    ['text', '20240115', { 사건번호: '20240115' }, undefined],
    ['text', '12345678901234567890', undefined, true],
    ['text', '1.10', undefined, true],
    ['date', '2024.10', undefined, true],
  ] as const)('%s 속성을 숫자 %s 로 답한 경우 (WD-1764)', async (dataType, answered, properties, failed) => {
    const [incident, ...rest] = CORE_ONTOLOGY.entities;
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: [{ ...incident, properties: [{ name: '사건번호', description: '사건 번호', dataType }] }, ...rest],
    };
    const complete: CompleteFn = async () => `{"entities":[{"type":"Incident","name":"X","properties":{"사건번호":${answered}}}],"relations":[]}`;
    const res = await extractGraph('...', { complete, ontology });
    expect(res.entities[0].properties).toEqual(properties);
    expect(res.propertyReviewCandidates).toBeUndefined();
    expect(res.failed).toBe(failed);
  });

  it('날짜 속성을 구분자 없는 정수로 답하면 원문을 검수에 넘긴다 (WD-1764)', async () => {
    const [incident, ...rest] = CORE_ONTOLOGY.entities;
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: [{ ...incident, properties: [{ name: '발생일', description: '발생일', dataType: 'date' as const }] }, ...rest],
    };
    const complete: CompleteFn = async () => '{"entities":[{"type":"Incident","name":"X","properties":{"발생일":20240115}}],"relations":[]}';
    const res = await extractGraph('...', { complete, ontology });
    expect(res.propertyReviewCandidates).toEqual([
      { entityType: 'Incident', entityName: 'X', propertyName: '발생일', dataType: 'date', rawText: '20240115' },
    ]);
    expect(res.failed).toBeUndefined();
  });

  // Incident 가 주어진 자료형의 속성 「값」 하나만 갖는 온톨로지 — 자료형마다 값이 어떻게 저장되는지 보려는 것이다.
  const withIncidentProperty = (dataType: 'text' | 'number' | 'date') => {
    const [incident, ...rest] = CORE_ONTOLOGY.entities;
    return {
      ...CORE_ONTOLOGY,
      entities: [{ ...incident, properties: [{ name: '값', description: '값', dataType }] }, ...rest],
    };
  };

  // WD-1844: 프롬프트대로 글자로 답하면 글자 속성은 표기 그대로, 숫자 속성은 지금처럼 숫자로 저장된다.
  it.each([
    ['text', '2.0', { 값: '2.0' }],
    ['text', '1.10', { 값: '1.10' }],
    ['text', '1e3', { 값: '1e3' }],
    ['text', '007', { 값: '007' }],
    ['number', '5000', { 값: 5000 }],
    ['number', '12.5', { 값: 12.5 }],
  ] as const)('%s 속성을 글자 "%s" 로 답한 경우 (WD-1844)', async (dataType, answered, properties) => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 값: answered } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: withIncidentProperty(dataType) });
    expect(res.entities[0].properties).toEqual(properties);
    expect(res.propertyReviewCandidates).toBeUndefined();
    expect(res.failed).toBeUndefined();
  });

  it('날짜 속성을 글자 "2024.10" 으로 답하면 버리지 않고 원문을 검수에 넘긴다 (WD-1844)', async () => {
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Incident', name: 'X', properties: { 값: '2024.10' } }], relations: [],
    });
    const res = await extractGraph('...', { complete, ontology: withIncidentProperty('date') });
    expect(res.propertyReviewCandidates).toEqual([
      { entityType: 'Incident', entityName: 'X', propertyName: '값', dataType: 'date', rawText: '2024.10' },
    ]);
    expect(res.failed).toBeUndefined();
  });

  it('숫자 속성의 소수는 그대로 쓴다 (WD-1764)', async () => {
    const complete: CompleteFn = async () => '{"entities":[{"type":"Incident","name":"X","properties":{"피해액":12.5}}],"relations":[]}';
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res.entities[0].properties).toEqual({ 피해액: 12.5 });
    expect(res.failed).toBeUndefined();
  });

  it('유한하지 않은 숫자는 읽지 못한 값으로 센다 (WD-1764)', async () => {
    // JSON 의 1e999 는 파싱하면 Infinity 가 된다.
    const complete: CompleteFn = async () => '{"entities":[{"type":"Incident","name":"X","properties":{"피해액":1e999}}],"relations":[]}';
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res).toEqual({ entities: [{ type: 'Incident', name: 'X' }], relations: [], failed: true });
  });

  it.each([
    ['배열', [{ 피해액: '큼' }]],
    ['문자열', '피해액: 큼'],
  ])('properties 가 %s 이면 failed 로 센다 (WD-1764)', async (_label, properties) => {
    const complete: CompleteFn = async () => JSON.stringify({ entities: [{ type: 'Incident', name: 'X', properties }], relations: [] });
    const res = await extractGraph('...', { complete, ontology: CORE_ONTOLOGY });
    expect(res).toEqual({ entities: [{ type: 'Incident', name: 'X' }], relations: [], failed: true });
  });

  it('정규화 실패 속성을 propertyReviewCandidates로 수집한다', async () => {
    // complete를 목킹해 Incident.피해액에 파싱 불가한 원문("수천만원대")을 반환하도록 한다.
    const complete: CompleteFn = vi.fn().mockResolvedValue(JSON.stringify({
      entities: [{ type: 'Incident', name: '창고 화재', properties: { 피해액: '수천만원대' } }],
      relations: [],
    }));
    const result = await extractGraph('창고 화재 원문', { complete, ontology: CORE_ONTOLOGY });
    expect(result.propertyReviewCandidates).toEqual([
      { entityType: 'Incident', entityName: '창고 화재', propertyName: '피해액', dataType: 'number', rawText: '수천만원대', unit: '원' },
    ]);
    // 파싱 실패값은 노드 properties에는 실리지 않는다(기존 동작 유지).
    expect(result.entities[0].properties?.피해액).toBeUndefined();
  });

  // WD-1900: 검수 화면·AI 챗이 정정값의 기준을 알 수 있게 number 속성의 단위만 후보에 싣는다.
  it.each([
    ['number 속성에 단위가 있으면 다듬어 싣는다', 'number' as const, ' 만원 ', '수천만원대', '만원'],
    ['number 속성에 단위가 없으면 키가 없다', 'number' as const, undefined, '수천만원대', undefined],
    ['number 속성의 단위가 공백뿐이면 키가 없다', 'number' as const, '  ', '수천만원대', undefined],
    ['「(단위: …)」 꾸밈말은 뗀다', 'number' as const, '(단위: 만원)', '수천만원대', '만원'],
    ['「… 단위」 꾸밈말은 뗀다', 'number' as const, '원 단위', '수천만원대', '원'],
    ['꾸밈말만 떼고 단위 속 공백·대소문자는 그대로 둔다', 'number' as const, '단위: 톤 krw', '수천만원대', '톤 krw'],
    ['꾸밈말뿐이면 키가 없다', 'number' as const, '(단위: )', '수천만원대', undefined],
    ['단위 이름의 일부인 「단위」는 둔다', 'number' as const, '원/생산 단위', '수천만원대', '원/생산 단위'],
    ['date 속성에 단위가 있어도 키가 없다', 'date' as const, '만원', '2024.13.45', undefined],
  ])('검수 후보의 단위 — %s (WD-1900)', async (_label, dataType, unit, raw, expected) => {
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: [
        { id: 999, type: 'Event', description: '사건', naming: '본문 표기 보존', resolution: 'exact' as const,
          properties: [{ name: '값', description: '값', dataType, unit }] },
      ],
    };
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Event', name: '창고 화재', properties: { 값: raw } }], relations: [],
    });
    const res = await extractGraph('본문', { complete, ontology });
    expect(res.propertyReviewCandidates).toHaveLength(1);
    const candidate = res.propertyReviewCandidates![0];
    if (expected === undefined) expect(candidate).not.toHaveProperty('unit');
    else expect(candidate.unit).toBe(expected);
  });

  // WD-1920: 승인이 지금 속성 이름을 찾도록 후보에 속성 id 를 싣는다. id 를 모르면(옛 api 응답·번들) 키가 없다.
  it.each([
    ['속성 정의에 id 가 있으면 싣는다', 8],
    ['속성 정의에 id 가 없으면 키가 없다', undefined],
  ])('검수 후보의 속성 id — %s (WD-1920)', async (_label, id) => {
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: [
        { id: 999, type: 'Event', description: '사건', naming: '본문 표기 보존', resolution: 'exact' as const,
          properties: [{ name: '값', description: '값', dataType: 'number' as const, ...(id !== undefined ? { id } : {}) }] },
      ],
    };
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Event', name: '창고 화재', properties: { 값: '수천만원대' } }], relations: [],
    });
    const res = await extractGraph('본문', { complete, ontology });
    expect(res.propertyReviewCandidates).toHaveLength(1);
    const candidate = res.propertyReviewCandidates![0];
    if (id === undefined) expect(candidate).not.toHaveProperty('propertyId');
    else expect(candidate.propertyId).toBe(id);
  });

  it('달력에 없는 날짜는 속성에서 빼고 원문을 검수 후보로 넘긴다 (WD-1860)', async () => {
    // 번들 온톨로지에는 date 속성이 없어, date 속성 하나를 가진 타입을 더해 쓴다.
    const ontology = {
      ...CORE_ONTOLOGY,
      entities: [
        { id: 999, type: 'Event', description: '사건', naming: '본문 표기 보존', resolution: 'exact' as const,
          properties: [{ name: '발생일', description: '사건이 발생한 날', dataType: 'date' as const }] },
      ],
    };
    const complete: CompleteFn = async () => JSON.stringify({
      entities: [{ type: 'Event', name: '창고 화재', properties: { 발생일: '2024.13.45' } }], relations: [],
    });
    const res = await extractGraph('본문', { complete, ontology });
    expect(res.entities).toEqual([{ type: 'Event', name: '창고 화재' }]);
    expect(res.propertyReviewCandidates).toEqual([
      { entityType: 'Event', entityName: '창고 화재', propertyName: '발생일', dataType: 'date', rawText: '2024.13.45' },
    ]);
  });

  it('엔티티 confidence/reason을 통과시키고 범위 밖 confidence는 버린다', async () => {
    const complete = async () => '```json\n{"entities":[' +
      '{"type":"Cause","name":"누전","confidence":0.3,"reason":"추론"},' +
      '{"type":"Cause","name":"과부하","confidence":9}' + // 범위 밖 → 미신고
      '],"relations":[]}\n```';
    const res = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    const 누전 = res.entities.find((e) => e.name === '누전')!;
    const 과부하 = res.entities.find((e) => e.name === '과부하')!;
    expect(누전.confidence).toBe(0.3);
    expect(누전.reason).toBe('추론');
    expect(과부하.confidence).toBeUndefined();
  });

  it('관계 confidence/reason을 통과시키고 범위 밖 confidence는 버린다', async () => {
    // CORE_ONTOLOGY의 허용 트리플은 Incident -CAUSED_BY-> Cause 방향만 존재하므로
    // 두 관계 모두 subject=Incident 타입, object=Cause 타입으로 구성한다.
    const complete = async () => '```json\n{"entities":[' +
      '{"type":"Incident","name":"누전"},{"type":"Incident","name":"합선"},{"type":"Cause","name":"과부하"}' +
      '],"relations":[' +
      '{"subject":"누전","type":"CAUSED_BY","object":"과부하","confidence":0.3,"reason":"추론"},' +
      '{"subject":"합선","type":"CAUSED_BY","object":"과부하","confidence":9}' +
      ']}\n```';
    const res = await extractGraph('본문', { complete, ontology: CORE_ONTOLOGY });
    const r1 = res.relations.find((r) => r.subject === '누전')!;
    const r2 = res.relations.find((r) => r.subject === '합선')!;
    expect(r1.confidence).toBe(0.3);
    expect(r1.reason).toBe('추론');
    expect(r2.confidence).toBeUndefined();
  });
});
