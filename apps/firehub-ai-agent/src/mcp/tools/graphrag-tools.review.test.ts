// AI 검수 인박스 소비 도구 + 적재 이력 도구 단위 테스트.
// 배경: 에이전트는 검수 항목을 큐에 "등록"만 할 수 있고 조회·승인·거부는 웹 UI 전용이었다(HITL 비대칭).
// 승인은 Neo4j 를 비가역적으로 바꾸므로, 가드(항목별 확인·property 정정값 필수)를 여기서 고정한다.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../graphrag/loader.js', () => ({
  loadGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
  loadTableGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
}));

import { registerGraphragTools, summarizeReviewItem } from './graphrag-tools.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const safeTool = (name: string, description: string, _s: unknown, handler: (a: any) => Promise<any>) =>
  ({ name, description, handler });
const jsonResult = (data: unknown) => data;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findTool(apiClient: any, name: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools = registerGraphragTools(apiClient, safeTool as any, jsonResult as any) as any[];
  const tool = tools.find((t) => t.name === name);
  expect(tool, `${name} 미등록`).toBeDefined();
  return tool!;
}

// summarizeReviewItem 은 도구 핸들러 안에서 normalizeReviewItem(짧은 이름 변환) 뒤에만 호출되므로,
// 여기서는 이미 짧은 이름으로 정규화된 입력을 직접 검증한다.
const ITEMS = [
  {
    id: 1, itemType: 'synonym', status: 'pending', datasetId: 5, signalType: 'similarity',
    signalScore: 0.72, reason: '동일 대상 추정', createdAt: '2026-01-01T00:00:00',
    payload: { entityType: 'Incident', nameA: '가산동 화재', nameB: '가산동火災' },
  },
  {
    id: 2, itemType: 'property', status: 'pending', datasetId: 5, signalType: 'normalize_fail',
    signalScore: null, reason: '숫자 변환 실패', createdAt: '2026-01-01T00:00:00',
    payload: { entityKey: 'k1', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '약 1억 2천만원' },
  },
  {
    id: 3, itemType: 'entity', status: 'pending', datasetId: 5, signalType: 'confidence',
    signalScore: 0.41, reason: '추정 서술', createdAt: '2026-01-01T00:00:00',
    payload: { entityType: 'Building', name: '○○빌딩', relations: [] },
  },
  {
    id: 4, itemType: 'relation', status: 'pending', datasetId: 5, signalType: 'confidence',
    signalScore: 0.38, reason: '암시적 서술', createdAt: '2026-01-01T00:00:00',
    payload: { subjectKey: 'a', relType: 'CAUSED_BY', objectKey: 'b', subjectName: '화재A', objectName: '누전' },
  },
];

// 백엔드(ReviewItemService)가 실제로 item_type 컬럼에 쓰는 긴 이름 — apiClient.listReviewItems 목의
// 반환값은 이 형태여야 normalizeReviewItem 의 변환 자체를 테스트할 수 있다(ITEMS 의 짧은 이름을 그대로
// 쓰면 우연히 통과해 이 매핑이 깨져도 회귀를 못 잡는다 — 과거 #427 인접 결함이 바로 이 형태로 숨어 있었다).
const RAW_ITEMS = ITEMS.map((item, i) => ({
  ...item, itemType: ['synonym_merge', 'property_normalization', 'entity_extraction', 'relation_extraction'][i],
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function baseClient(overrides: Partial<any> = {}) {
  return {
    listReviewItems: vi.fn().mockResolvedValue(RAW_ITEMS),
    getReviewItemEvidence: vi.fn().mockResolvedValue([{ chunkId: 11, content: '원문 스니펫' }]),
    approveReviewItem: vi.fn().mockImplementation(async (id: number) => ({
      ...RAW_ITEMS.find((i) => i.id === id)!, status: 'approved',
    })),
    rejectReviewItem: vi.fn().mockImplementation(async (id: number) => ({
      ...RAW_ITEMS.find((i) => i.id === id)!, status: 'rejected',
    })),
    listGraphIngests: vi.fn().mockResolvedValue([
      { id: 1, datasetId: 5, ingestedAt: '2026-01-01T00:00:00', schemaVersionAtIngest: 2, chunkCount: 10, nodeCount: 30, edgeCount: 20, extractionFailures: 0, status: 'SUCCESS' },
    ]),
    listStaleGraphIngests: vi.fn().mockResolvedValue([
      { datasetId: 5, latestIngestedAt: '2026-01-01T00:00:00', schemaVersionAtIngest: 2, currentSchemaVersion: 3 },
    ]),
    // S3: 적재·추론 도구는 등록 시 withPurpose('share') 클라이언트를 만든다 — 목은 자기 자신을 돌려준다.
    withPurpose: vi.fn(function (this: unknown) {
      return this;
    }),
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe('summarizeReviewItem', () => {
  // payload 를 그대로 흘리면 모델이 타입별 필드명을 추측(환각)하거나 프롬프트에 하드코딩한다.
  it('4개 itemType 을 모두 사람이 읽을 수 있는 summary 로 환원한다', () => {
    const summaries = ITEMS.map((i) => summarizeReviewItem(i).summary as string);
    expect(summaries[0]).toContain('가산동 화재');
    expect(summaries[1]).toContain('약 1억 2천만원');
    expect(summaries[2]).toContain('○○빌딩');
    expect(summaries[3]).toContain('CAUSED_BY');
    // 어떤 타입도 "[object Object]" 나 빈 요약으로 새지 않아야 한다
    for (const s of summaries) expect(s).not.toMatch(/object Object|undefined/);
  });

  it('알 수 없는 itemType 도 throw 하지 않고 표기한다', () => {
    const out = summarizeReviewItem({
      id: 9, itemType: 'unknown_kind', status: 'pending', datasetId: null,
      signalScore: null, reason: null, payload: {},
    });
    expect(out.summary).toContain('unknown_kind');
  });

  it('property 항목은 정정값 입력을 위해 rawText 를 별도 노출한다', () => {
    expect(summarizeReviewItem(ITEMS[1]).rawText).toBe('약 1억 2천만원');
    expect(summarizeReviewItem(ITEMS[0]).rawText).toBeUndefined();
  });
});

// WD-1900: 정정값의 기준 단위를 모델이 알아야 사용자에게 올바르게 물을 수 있다.
describe('summarizeReviewItem — 속성 단위 (WD-1900)', () => {
  const withPayload = (extra: Record<string, unknown>) =>
    summarizeReviewItem({ ...ITEMS[1], payload: { ...ITEMS[1].payload, ...extra } });

  it('number 속성의 단위를 summary 와 unit 필드에 보인다', () => {
    const out = withPayload({ unit: '만원' });
    expect(out.summary).toContain('피해액(number, 단위 만원)');
    expect(out.unit).toBe('만원');
  });

  it('단위가 없으면 summary 는 그대로이고 unit 키가 없다', () => {
    const out = withPayload({});
    expect(out.summary).toContain('피해액(number)');
    expect(out).not.toHaveProperty('unit');
  });

  // WD-1920: 승인은 지금 정의로 저장하므로 요약도 등록 때 이름·타입·단위가 아니라 지금 것을 보인다.
  it('등록 뒤 이름·단위가 바뀌었으면 지금 이름과 단위를 보인다', () => {
    const payload = { ...ITEMS[1].payload, unit: '만원' };
    const out = summarizeReviewItem({ ...ITEMS[1], payload, currentProperty: { name: '손해액', dataType: 'number', unit: '원' } });
    expect(out.summary).toContain('Incident 손해액(number, 단위 원)');
    expect(out.summary).not.toContain('피해액');
    expect(out.unit).toBe('원');
  });

  it('지금 정의에 단위가 없으면 등록 때 단위를 보이지 않는다', () => {
    const payload = { ...ITEMS[1].payload, unit: '만원' };
    const out = summarizeReviewItem({ ...ITEMS[1], payload, currentProperty: { name: '손해액', dataType: 'number' } });
    expect(out.summary).toContain('손해액(number)');
    expect(out).not.toHaveProperty('unit');
  });

  it('number 가 아닌 속성의 단위는 보이지 않는다', () => {
    const out = withPayload({ dataType: 'date', unit: '만원' });
    expect(out.summary).toContain('피해액(date)');
    expect(out).not.toHaveProperty('unit');
  });
});

// WD-1927: 승인에 "사용자가 본 정의"를 실어 보내야 하므로 요약이 그 정의를 구조화해 노출한다.
describe('summarizeReviewItem — 속성 정의 property (WD-1927)', () => {
  const payload = { ...ITEMS[1].payload, unit: '만원' };

  it('지금 정의가 있으면 지금 정의를 싣는다', () => {
    const out = summarizeReviewItem({ ...ITEMS[1], payload, currentProperty: { name: '손해액', dataType: 'number', unit: '원' } });
    expect(out.property).toStrictEqual({ name: '손해액', dataType: 'number', unit: '원' });
  });

  it('지금 정의가 없으면 등록 때 값을 싣는다', () => {
    const out = summarizeReviewItem({ ...ITEMS[1], payload });
    expect(out.property).toStrictEqual({ name: '피해액', dataType: 'number', unit: '만원' });
  });

  it('숫자가 아니면 unit 키가 없다', () => {
    const out = summarizeReviewItem({ ...ITEMS[1], payload: { ...payload, dataType: 'date' } });
    expect(out.property).toStrictEqual({ name: '피해액', dataType: 'date' });
  });

  // api 는 타입을 대소문자 구분 없이 견주고 숫자면 단위도 본다 — 옛 항목에서 단위를 빠뜨리면 승인이 계속 막힌다.
  it('대문자 타입의 옛 숫자 항목도 단위를 싣는다', () => {
    const out = summarizeReviewItem({ ...ITEMS[1], payload: { ...payload, dataType: 'NUMBER' } });
    expect(out.property).toStrictEqual({ name: '피해액', dataType: 'NUMBER', unit: '만원' });
  });

  it('속성이 아닌 항목에는 property 키가 없다', () => {
    for (const item of [ITEMS[0], ITEMS[2], ITEMS[3]]) expect(summarizeReviewItem(item)).not.toHaveProperty('property');
  });
});

describe('graphrag_list_review_items', () => {
  it('필터를 그대로 전달하고 정규화된 항목을 반환한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_list_review_items').handler({ status: 'pending', itemType: 'synonym' });
    // 도구는 LLM이 쓰는 짧은 이름('synonym')을 백엔드 item_type 컬럼값('synonym_merge')으로 변환해 보낸다(#427 인접 결함).
    expect(client.listReviewItems).toHaveBeenCalledWith('pending', 'synonym_merge', { checkTargets: true });
    expect(out.items[0].summary).toContain('동의어');
    // 원본 payload 는 흘리지 않는다
    expect(out.items[0].payload).toBeUndefined();
  });

  it('blockedReason 이 있는 항목은 items 에 그대로 싣는다', async () => {
    const client = baseClient({
      listReviewItems: vi.fn().mockResolvedValue([{ ...RAW_ITEMS[2], blockedReason: '그래프에 「○○빌딩」 노드가 없습니다' }, RAW_ITEMS[0]]),
    });
    const out = await findTool(client, 'graphrag_list_review_items').handler({});
    expect(out.items[0].blockedReason).toBe('그래프에 「○○빌딩」 노드가 없습니다');
    expect(out.items[1].blockedReason).toBeUndefined();
  });

  it('도구 설명에 blockedReason 안내가 있다', () => {
    expect(findTool(baseClient(), 'graphrag_list_review_items').description).toContain('blockedReason');
  });

  // WD-1770: 온톨로지 미연결은 연결만 하면 처리할 수 있다. "그 밖의 사유 → 거부 권유"에 묻히면 멀쩡한 항목이 버려진다.
  it('도구 설명은 온톨로지 미연결 사유에 거부 대신 연결을 먼저 제안하라고 한다', () => {
    expect(findTool(baseClient(), 'graphrag_list_review_items').description).toMatch(
      /지식 모델에 연결되어 있지 않습니다.*거부를 권하지 말고.*지식 모델 연결을 먼저 제안하라/,
    );
  });

  // 백엔드가 긴 이름('synonym_merge' 등)으로 돌려줘도 도구 출력은 LLM 스키마와 일치하는 짧은 이름이어야
  // summary switch(짧은 이름 기준)가 제대로 걸린다 — 안 걸리면 전 항목이 "알 수 없는 항목 타입"으로 샌다.
  it('백엔드가 돌려준 긴 itemType 을 짧은 이름으로 정규화해 반환한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_list_review_items').handler({});
    expect(out.items.map((i: { itemType: string }) => i.itemType)).toEqual(['synonym', 'property', 'entity', 'relation']);
    for (const item of out.items) expect(item.summary).not.toContain('알 수 없는 항목 타입');
  });

  // 조용한 절단은 "전부 처리했다"는 오답으로 이어진다.
  it('limit 초과 시 truncated 를 표면화한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_list_review_items').handler({ limit: 2 });
    expect(out.total).toBe(4);
    expect(out.returned).toBe(2);
    expect(out.truncated).toBe(true);
  });

  it('항목 수가 limit 이하면 truncated=false', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_list_review_items').handler({});
    expect(out.truncated).toBe(false);
  });
});

describe('graphrag_review_evidence', () => {
  it('원문 청크를 반환하고 비었으면 empty 로 표시한다', async () => {
    const client = baseClient();
    expect((await findTool(client, 'graphrag_review_evidence').handler({ id: 1 })).empty).toBe(false);

    const noEvidence = baseClient({ getReviewItemEvidence: vi.fn().mockResolvedValue([]) });
    expect((await findTool(noEvidence, 'graphrag_review_evidence').handler({ id: 1 })).empty).toBe(true);
  });
});

describe('graphrag_approve_review_item', () => {
  it('비-property 항목은 정정값 없이 승인한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_approve_review_item').handler({ id: 1 });
    expect(client.approveReviewItem).toHaveBeenCalledWith(1, undefined, undefined);
    // 승인 내부의 대상 확인 조회는 판정(checkTargets)을 켜지 않는다 — 인자 둘만.
    expect(client.listReviewItems).toHaveBeenCalledWith('pending');
    expect(out.status).toBe('approved');
  });

  // 백엔드도 400 으로 막지만, 여기서 걸러야 모델이 같은 턴에 원문을 보고 정정값을 물을 수 있다.
  it('property 항목을 정정값 없이 승인하면 원문과 함께 거부한다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_approve_review_item').handler({ id: 2 }),
    ).rejects.toThrow(/약 1억 2천만원/);
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  // WD-1927 리뷰 후속: 오류에 정의를 실으면 모델이 사용자에게 보이지 않고 shownProperty 로 옮겨 적는다.
  it('정정값 누락 오류는 속성 정의를 싣지 않고 목록을 다시 보라고 한다 (WD-1927)', async () => {
    const item = {
      ...RAW_ITEMS[1],
      payload: { ...RAW_ITEMS[1].payload, unit: '천달러' },
      currentProperty: { name: '손해액', dataType: 'number', unit: '백유로' },
    };
    const client = baseClient({ listReviewItems: vi.fn().mockResolvedValue([item]) });
    const message = await findTool(client, 'graphrag_approve_review_item').handler({ id: 2 })
      .then(() => '', (e: Error) => e.message);
    expect(message).toMatch(/correctedValue.*graphrag_list_review_items.*사용자에게 보이고.*shownProperty/);
    // 등록 때 정의든 지금 정의든 이름·타입·단위가 하나도 없어야 한다
    for (const leaked of ['피해액', '손해액', 'number', '천달러', '백유로']) expect(message).not.toContain(leaked);
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  it('property 항목도 정정값과 보인 정의가 있으면 승인한다', async () => {
    const client = baseClient();
    const shownProperty = { name: '피해액', dataType: 'number' };
    await findTool(client, 'graphrag_approve_review_item').handler({ id: 2, correctedValue: '120000000', shownProperty });
    expect(client.approveReviewItem).toHaveBeenCalledWith(2, '120000000', shownProperty);
  });

  // WD-1927: 방금 읽은 목록의 정의로 채우면 사용자가 보지 않은 정의가 실려 서버 비교가 무의미해진다.
  it('지금 정의가 달라도 사용자에게 보인 정의를 그대로 보낸다 (WD-1927)', async () => {
    const item = { ...RAW_ITEMS[1], currentProperty: { name: '피해액', dataType: 'number', unit: '원' } };
    const client = baseClient({ listReviewItems: vi.fn().mockResolvedValue([item]) });
    const shownProperty = { name: '피해액', dataType: 'number' };
    await findTool(client, 'graphrag_approve_review_item').handler({ id: 2, correctedValue: '120000000', shownProperty });
    expect(client.approveReviewItem).toHaveBeenCalledWith(2, '120000000', shownProperty);
  });

  it('property 항목에 shownProperty 가 없으면 저장하지 않고 목록을 다시 보라고 한다 (WD-1927)', async () => {
    const client = baseClient();
    const approval = findTool(client, 'graphrag_approve_review_item').handler({ id: 2, correctedValue: '120000000' });
    await expect(approval).rejects.toThrow(/shownProperty.*graphrag_list_review_items/);
    // 오류에 정의를 실으면 모델이 사용자 확인 없이 옮겨 적는다.
    await expect(approval).rejects.toThrow(expect.objectContaining({ message: expect.not.stringContaining('"dataType"') }));
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  it('property 가 아닌 항목의 shownProperty 는 보내지 않는다 (WD-1927)', async () => {
    const client = baseClient();
    await findTool(client, 'graphrag_approve_review_item').handler({ id: 1, shownProperty: { name: 'x', dataType: 'text' } });
    expect(client.approveReviewItem).toHaveBeenCalledWith(1, undefined, undefined);
  });

  // WD-1935: 서버 409 의 message 는 지금 정의를 담고 있다 — 그대로 흘리면 모델이 사용자 확인 없이 옮겨 적는다.
  const CHANGED_MESSAGE = '확인하는 사이 속성 정의가 바뀌어 저장하지 않았습니다. 지금 정의는 「손해액」(숫자, 단위 백유로)입니다. 정정값을 다시 확인해 주세요.';
  const shownProperty = { name: '피해액', dataType: 'number', unit: '천달러' };
  // api-client 인터셉터가 던지는 모양(status·response.data)을 흉내 낸다.
  const apiError = (status: number, message: string, code?: string) =>
    Object.assign(new Error(message), { status, response: { data: { code, message } } });
  const approveRejecting = (error: unknown) => {
    const client = baseClient({ approveReviewItem: vi.fn().mockRejectedValue(error) });
    return findTool(client, 'graphrag_approve_review_item').handler({ id: 2, correctedValue: '120000000', shownProperty });
  };

  it('서버의 정의 변경 409 는 지금 정의를 빼고 목록을 다시 보라고 한다 (WD-1935)', async () => {
    const error: Error = await approveRejecting(apiError(409, CHANGED_MESSAGE, 'REVIEW_PROPERTY_CHANGED'))
      .then(() => new Error('승인이 성공했다'), (e: Error) => e);
    expect(error.message).toMatch(/정의가 바뀌었거나 shownProperty 가 .*저장하지 않았습니다.*graphrag_list_review_items.*사용자에게 보이고/);
    // 등록 때 정의·보인 정의·지금 정의의 이름·타입·단위가 하나도 없어야 한다
    for (const leaked of ['피해액', '손해액', '숫자', 'number', '천달러', '백유로']) expect(error.message).not.toContain(leaked);
    // cause 로 원래 오류를 달면 정의가 다시 실린다
    expect(error.cause).toBeUndefined();
  });

  it.each([
    ['이미 처리된 항목 409', apiError(409, '이미 처리된 항목입니다')],
    ['코드 없는 옛 서버의 정의 변경 409', apiError(409, CHANGED_MESSAGE)],
    ['429', apiError(429, '요청이 너무 많습니다')],
    ['status 없는 네트워크 오류', new Error('socket hang up')],
  ])('그 밖의 승인 실패는 받은 오류를 그대로 던진다: %s (WD-1935)', async (_label, error) => {
    await expect(approveRejecting(error)).rejects.toBe(error);
  });

  it('도구 설명에 shownProperty 와 정정값 재확인 안내가 있다 (WD-1927)', () => {
    const { description } = findTool(baseClient(), 'graphrag_approve_review_item');
    expect(description).toContain('shownProperty');
    expect(description).toContain('정정값을 다시 확인');
  });

  it('공백만 있는 정정값은 누락으로 취급한다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_approve_review_item').handler({ id: 2, correctedValue: '   ' }),
    ).rejects.toThrow();
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  // 배치 승인 중 정정값을 다음 항목까지 끌고 가는 실수는 흔하다. 백엔드는 synonym 분기에서
  // correctedValue 를 무시한 채 엔티티를 병합하므로, 조용한 오적재가 된다.
  it('비-property 항목에 정정값을 주면 오적재 위험을 알리고 거부한다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_approve_review_item').handler({ id: 1, correctedValue: '120000000' }),
    ).rejects.toThrow(/correctedValue|정정값/);
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  it('pending 목록에 없는 id 는 승인 시도 전에 거부한다', async () => {
    const client = baseClient({ listReviewItems: vi.fn().mockResolvedValue([]) });
    await expect(
      findTool(client, 'graphrag_approve_review_item').handler({ id: 1 }),
    ).rejects.toThrow(/이미 처리|찾을 수 없/);
    expect(client.approveReviewItem).not.toHaveBeenCalled();
  });

  it('도구 설명이 비가역성과 일괄 승인 금지를 명시한다', () => {
    const tool = findTool(baseClient(), 'graphrag_approve_review_item');
    expect(tool.description).toMatch(/되돌릴 수 없|비가역/);
    expect(tool.description).toMatch(/일괄 승인 금지/);
  });
});

describe('graphrag_reject_review_item', () => {
  it('거부는 상태만 바꾼다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_reject_review_item').handler({ id: 3 });
    expect(client.rejectReviewItem).toHaveBeenCalledWith(3);
    expect(out.status).toBe('rejected');
  });
});

describe('graphrag_ingest_history', () => {
  it('datasetId 지정 시 해당 데이터셋 이력을 반환한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_ingest_history').handler({ datasetId: 5 });
    expect(client.listGraphIngests).toHaveBeenCalledWith(5);
    expect(out.mode).toBe('history');
    expect(out.count).toBe(1);
  });

  it('datasetId 생략 시 stale 목록을 반환한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_ingest_history').handler({});
    expect(client.listStaleGraphIngests).toHaveBeenCalledTimes(1);
    expect(client.listGraphIngests).not.toHaveBeenCalled();
    expect(out.mode).toBe('stale');
    expect(out.staleDatasets[0]).toMatchObject({ datasetId: 5, currentSchemaVersion: 3 });
  });
});
