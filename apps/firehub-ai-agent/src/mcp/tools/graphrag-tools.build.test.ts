// 지식그래프 구축 파이프라인 보강 도구 단위 테스트.
// 대상: graphrag_list_ontologies / graphrag_describe_ontology / graphrag_bind_ontology /
//       graphrag_activate_mapping + graphrag_structured_query 의 동적 스키마 검증.
// 왜: 바인딩·활성화 수단이 없으면 infer_mapping(바인딩 필수)·project_table(active 필수)이
//     서로를 막아 에이전트 단독으로는 파이프라인을 완결할 수 없는 데드엔드가 된다.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../graphrag/neo4j-client.js', () => ({ bootstrapConstraints: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../graphrag/loader.js', () => ({
  loadGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
  loadTableGraph: vi.fn().mockResolvedValue({ nodes: 0, relations: 0 }),
}));
// Neo4j 실행부는 스텁 — 본 테스트는 화이트리스트 검증까지만 다룬다.
const structuredQueryMock = vi.fn();
vi.mock('../../graphrag/structured-query.js', () => ({
  structuredQuery: (...a: unknown[]) => structuredQueryMock(...a),
}));

// registerGraphragTools 가 내부에서 createCompleter() 를 부르므로 주입 지점이 없다.
// 모듈을 mock 해서 추론 프롬프트에 대한 LLM 응답을 테스트가 제어한다.
const completeMock = vi.fn();
vi.mock('../../graphrag/llm-completer.js', () => ({
  createCompleter: () => (...a: unknown[]) => completeMock(...a),
}));

import { registerGraphragTools } from './graphrag-tools.js';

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

// 온톨로지 wire 포맷(SerializedOntology). Incident 에 필터 가능 속성 1개.
const ontologyWire = {
  domain: 'fire',
  schemaVersion: 3,
  entities: [
    {
      type: 'Incident', description: '사건', naming: '', resolution: 'exact', id: 1,
      properties: [{ name: '피해액', description: '재산 피해', dataType: 'number', unit: '원' }],
    },
    { type: 'Building', description: '건물', naming: '', resolution: 'exact', id: 2, properties: [] },
  ],
  relations: [{ subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '발생 장소' }],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function baseClient(overrides: Partial<any> = {}) {
  return {
    listOntologies: vi.fn().mockResolvedValue([
      { id: 1, domain: 'fire', schemaVersion: 3 },
      { id: 2, domain: 'safety', schemaVersion: 1 },
    ]),
    getOntologyById: vi.fn().mockResolvedValue(ontologyWire),
    bindDatasetOntology: vi.fn().mockResolvedValue(undefined),
    getDatasetMapping: vi.fn().mockResolvedValue({ status: 'draft', ontologyId: 1, spec: {} }),
    activateDatasetMapping: vi.fn().mockResolvedValue({ datasetId: 900, ontologyId: 1, status: 'active' }),
    createOntology: vi.fn().mockResolvedValue(7),
    listReviewItems: vi.fn().mockResolvedValue([]),
    // 실제 ontology-source 를 쓰므로 그래프 읽기 판정(WD-28)도 기본은 "읽기 가능"으로 둔다.
    hasDelegatedUser: true,
    getOntologyGraphAccess: vi.fn().mockResolvedValue({ graphReadable: true }),
    // S3: 적재·추론 도구는 등록 시 withPurpose('share') 클라이언트를 만든다 — 목은 자기 자신을 돌려준다.
    withPurpose: vi.fn(function (this: unknown) {
      return this;
    }),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  structuredQueryMock.mockResolvedValue({ entities: [], sourceChunkIds: [], truncated: false });
});

describe('graphrag_list_ontologies', () => {
  it('온톨로지 요약 목록을 반환한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_list_ontologies').handler({});
    expect(client.listOntologies).toHaveBeenCalledTimes(1);
    expect(client.listOntologies).toHaveBeenCalledWith(undefined);
    expect(out.ontologies).toHaveLength(2);
    expect(out.ontologies[0]).toMatchObject({ id: 1, domain: 'fire' });
  });

  // #426: status 인자가 apiClient 로 그대로 전달돼야 archived/draft 온톨로지도 조회할 수 있다.
  // 인자 없는 호출은 서버 기본값(active만)에 묶여 있어, 이름이 일치하는 archived 온톨로지가
  // 있어도 "존재하지 않음"으로 오답하는 게 근본 원인이었다.
  it('status 인자를 apiClient.listOntologies 로 그대로 전달한다', async () => {
    const client = baseClient();
    await findTool(client, 'graphrag_list_ontologies').handler({ status: 'all' });
    expect(client.listOntologies).toHaveBeenCalledWith('all');

    await findTool(client, 'graphrag_list_ontologies').handler({ status: 'archived' });
    expect(client.listOntologies).toHaveBeenCalledWith('archived');
  });
});

describe('graphrag_describe_ontology', () => {
  it('ontologyId 지정 시 by-id 로 로드해 엔티티 타입·필터 가능 속성을 노출한다(source 필드 없음)', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_describe_ontology').handler({ ontologyId: 7 });
    expect(client.getOntologyById).toHaveBeenCalledWith(7);
    expect(out.domain).toBe('fire');
    expect(out).not.toHaveProperty('source');
    const incident = out.entityTypes.find((e: { type: string }) => e.type === 'Incident');
    expect(incident.filterableProperties).toEqual([
      expect.objectContaining({ name: '피해액', dataType: 'number', unit: '원' }),
    ]);
    expect(out.relationTypes[0]).toMatchObject({ subject: 'Incident', relation: 'OCCURRED_AT' });
  });

  // WD-28: describe 는 스키마 조회(쓰기·스키마 경로)라 그래프 읽기 판정을 묻지 않는다 — 판정 장애·읽기 제한과 무관하게 동작한다.
  it('그래프 읽기 판정 API 를 호출하지 않고, 판정 조회가 실패하는 상황에서도 동작한다', async () => {
    const client = baseClient({ getOntologyGraphAccess: vi.fn().mockRejectedValue(new Error('503')) });
    const out = await findTool(client, 'graphrag_describe_ontology').handler({ ontologyId: 7 });
    expect(out.domain).toBe('fire');
    expect(client.getOntologyGraphAccess).not.toHaveBeenCalled();
  });
});

describe('graphrag_bind_ontology', () => {
  it('존재하는 온톨로지에 바인딩한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_bind_ontology').handler({ datasetId: 900, ontologyId: 2 });
    expect(client.bindDatasetOntology).toHaveBeenCalledWith(900, 2);
    expect(out).toMatchObject({ datasetId: 900, ontologyId: 2, domain: 'safety', bound: true, mappingRemoved: false });
    expect(out.notice).toBeUndefined();
  });

  // WD-184: 다른 온톨로지로 재연결해 백엔드가 이전 온톨로지 기준 매핑을 지웠으면, 답에 그 사실과 안내 문구를 싣는다.
  // 싣지 않으면 에이전트가 매핑이 그대로 있다고 여겨 곧장 활성화·투영으로 넘어간다.
  it('다른 온톨로지로 재연결해 매핑이 지워지면 이전 모델 이름과 함께 삭제를 알린다', async () => {
    const client = baseClient({
      bindDatasetOntology: vi.fn().mockResolvedValue({
        datasetId: 900, ontologyId: 2, mappingRemoved: true, previousOntologyId: 1, previousOntologyName: 'fire',
      }),
    });
    const out = await findTool(client, 'graphrag_bind_ontology').handler({ datasetId: 900, ontologyId: 2 });
    expect(out).toMatchObject({ mappingRemoved: true, previousOntologyId: 1, previousOntologyName: 'fire' });
    expect(out.notice).toContain('이전 모델(fire) 기준 매핑을 삭제했습니다');
    expect(out.notice).toContain('safety');
    // WD-1880: 새 모델로 반영하면 이전 모델 그래프의 이 데이터셋 것도 정리된다는 것까지 알린다.
    expect(out.notice).toContain('이전 모델 그래프에 있는 이 데이터셋의 노드·관계도 정리되며');
    expect(out.notice).toContain('연결을 되돌려도 돌아오지 않습니다');
  });

  // 잘못된 id 로 바인딩하면 뒤늦게 추론 단계에서 실패한다 — 사전 거부 + 후보 안내로 자체 정정 유도.
  it('없는 온톨로지 id 는 사용 가능 목록과 함께 거부하고 바인딩하지 않는다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_bind_ontology').handler({ datasetId: 900, ontologyId: 99 }),
    ).rejects.toThrow(/1\(fire\)|사용 가능/);
    expect(client.bindDatasetOntology).not.toHaveBeenCalled();
  });
});

describe('graphrag_activate_mapping', () => {
  it('draft 매핑을 활성화한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_activate_mapping').handler({ datasetId: 900 });
    expect(client.activateDatasetMapping).toHaveBeenCalledWith(900);
    expect(out).toMatchObject({ status: 'active', alreadyActive: false });
  });

  it('이미 active 면 재활성화하지 않고 조기 반환한다', async () => {
    const client = baseClient({
      getDatasetMapping: vi.fn().mockResolvedValue({ status: 'active', ontologyId: 1, spec: {} }),
    });
    const out = await findTool(client, 'graphrag_activate_mapping').handler({ datasetId: 900 });
    expect(client.activateDatasetMapping).not.toHaveBeenCalled();
    expect(out).toMatchObject({ status: 'active', alreadyActive: true });
  });

  // conformance 위반은 백엔드(400)가 판정한다 — 삼키지 말고 그대로 표면화해야 사용자가 고칠 수 있다.
  it('백엔드 활성화 실패를 전파한다', async () => {
    const client = baseClient({
      activateDatasetMapping: vi.fn().mockRejectedValue(new Error('conformance 위반: 알 수 없는 엔티티 타입')),
    });
    await expect(
      findTool(client, 'graphrag_activate_mapping').handler({ datasetId: 900 }),
    ).rejects.toThrow(/conformance/);
  });
});

describe('graphrag_structured_query — 동적 스키마 검증', () => {
  it('도구 설명에 특정 속성을 하드코딩하지 않고 describe 도구를 가리킨다', () => {
    const tool = findTool(baseClient(), 'graphrag_structured_query');
    expect(tool.description).not.toContain('피해액');
    expect(tool.description).toContain('graphrag_describe_ontology');
  });

  it('알 수 없는 엔티티 타입은 사용 가능 목록과 함께 거부한다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_structured_query').handler({ ontologyId: 1, entityType: 'Nope', filters: [] }),
    ).rejects.toThrow(/Incident.*Building|사용 가능/s);
    expect(structuredQueryMock).not.toHaveBeenCalled();
  });

  it('정의되지 않은 속성은 해당 타입의 필터 가능 속성 목록과 함께 거부한다', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '없는속성', operator: 'gt', value: 1 }],
      }),
    ).rejects.toThrow(/피해액/);
    expect(structuredQueryMock).not.toHaveBeenCalled();
  });

  // WD-28: 출처 데이터셋 중 하나라도 못 보는 사용자에게는 구조 질의도 거부한다 — 실제 ontology-source 로 판정이 흐른다.
  it('읽기 제한 온톨로지면 스펙 문구로 거부하고 구조 질의를 실행하지 않는다', async () => {
    const client = baseClient({ getOntologyGraphAccess: vi.fn().mockResolvedValue({ graphReadable: false }) });
    await expect(
      findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 2,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 1 }],
      }),
    ).rejects.toThrow('이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 조회할 수 없습니다.');
    expect(client.getOntologyGraphAccess).toHaveBeenCalledWith(2);
    expect(structuredQueryMock).not.toHaveBeenCalled();
  });

  // 판정 조회 자체가 실패하면(네트워크·5xx 등) 읽기는 막되 "권한 없음" 대신 재시도 안내로 거부한다 — 실제 ontology-source 경유.
  it('판정 조회가 실패하면 재시도 안내 문구로 거부하고 구조 질의를 실행하지 않는다', async () => {
    const client = baseClient({ getOntologyGraphAccess: vi.fn().mockRejectedValue(new Error('Request failed with status code 503')) });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 2,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 1 }],
      }),
    ).rejects.toThrow('지식그래프 열람 권한을 확인하지 못했습니다. 잠시 후 다시 시도하세요.');
    errSpy.mockRestore();
    expect(structuredQueryMock).not.toHaveBeenCalled();
  });

  // 온톨로지가 기본(id=1)으로 고정돼 있으면 다른 온톨로지에 바인딩된 데이터셋의
  // 정당한 속성이 "필터 불가"로 거부된다 → ontologyId 를 항상 명시해 타겟팅한다(필수 파라미터).
  it('ontologyId 로 지정한 온톨로지를 화이트리스트로 사용한다', async () => {
    const client = baseClient();
    await findTool(client, 'graphrag_structured_query').handler({
      ontologyId: 2,
      entityType: 'Incident',
      filters: [{ property: '피해액', operator: 'gt', value: 1 }],
    });
    expect(client.getOntologyById).toHaveBeenCalledWith(2);
    expect(structuredQueryMock).toHaveBeenCalledTimes(1);
  });

  it('필터 불가 속성 거부 오류는 온톨로지 id를 명시한다(기본 온톨로지 안내 없음)', async () => {
    const client = baseClient();
    await expect(
      findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '없는속성', operator: 'gt', value: 1 }],
      }),
    ).rejects.toThrow(/지식 모델 id=1/);
  });

  it('온톨로지에 정의된 속성이면 실행한다', async () => {
    const client = baseClient();
    await findTool(client, 'graphrag_structured_query').handler({
      ontologyId: 1,
      entityType: 'Incident',
      filters: [{ property: '피해액', operator: 'gte', value: 100000000 }],
    });
    expect(structuredQueryMock).toHaveBeenCalledTimes(1);
  });

  // WD-1863: 값은 속성에 정한 단위 기준이라, 단위를 함께 주지 않으면 3500(만원)을 「3,500원」으로 답할 수 있다.
  describe('숫자 속성의 단위(units, WD-1863)', () => {
    const withProperties = (properties: unknown[]) => baseClient({
      getOntologyById: vi.fn().mockResolvedValue({
        ...ontologyWire, entities: [{ ...ontologyWire.entities[0], properties }, ontologyWire.entities[1]],
      }),
    });
    const query = (client: ReturnType<typeof baseClient>) =>
      findTool(client, 'graphrag_structured_query').handler({ ontologyId: 1, entityType: 'Incident', filters: [] });

    it('조회한 타입의 숫자 속성 단위만 싣는다 — 단위가 없는 속성과 숫자가 아닌 속성은 뺀다', async () => {
      const entities = [{ key: '1:창고 화재', type: 'Incident', name: '창고 화재', properties: { 피해액: 3500 } }];
      structuredQueryMock.mockResolvedValueOnce({ entities, sourceChunkIds: [1], truncated: false });
      const out = await query(withProperties([
        { name: '피해액', description: '', dataType: 'number', unit: '만원' },
        { name: '사상자', description: '', dataType: 'number', unit: '명' },
        { name: '출동 횟수', description: '', dataType: 'number', unit: null },
        { name: '발생일', description: '', dataType: 'date', unit: 'YYYY' },
      ]));
      expect(out).toEqual({ entities, sourceChunkIds: [1], truncated: false, units: { 피해액: '만원', 사상자: '명' } });
    });

    it('단위가 정해진 숫자 속성이 없으면 units 를 싣지 않는다', async () => {
      const out = await query(withProperties([{ name: '출동 횟수', description: '', dataType: 'number', unit: null }]));
      expect(out).not.toHaveProperty('units');
    });

    it('도구 설명은 units 의 단위를 붙여 답하라고 한다', () => {
      expect(findTool(baseClient(), 'graphrag_structured_query').description).toContain('units 에 적힌 단위 기준이다 — 답할 때 그 단위를 붙여라');
    });
  });

  // #427: 빈 결과가 "데이터 없음"인지 "정규화 실패로 검수 대기 중"인지 구분 안 되는 결함.
  // property_normalization pending 항목이 요청된 entityType+property 와 일치하면
  // 빈 entities 와 함께 pendingReview 신호를 실어야 LLM 이 오답("없음")을 내지 않는다.
  describe('빈 결과 + 검수 대기(pendingReview) 신호(#427)', () => {
    it('일치하는 property pending 항목이 있으면 pendingReview 로 알린다', async () => {
      const client = baseClient({
        listReviewItems: vi.fn().mockResolvedValue([
          {
            id: 1, itemType: 'property', status: 'pending', datasetId: 122,
            signalScore: null, reason: "'180000000' 값을 date 타입으로 정규화하지 못했습니다.",
            payload: { entityType: 'Incident', propertyName: '피해액', dataType: 'date', rawText: '180000000' },
            createdAt: '2026-09-01T00:00:00Z', decidedBy: null, decidedAt: null,
          },
          {
            id: 2, itemType: 'property', status: 'pending', datasetId: 122,
            signalScore: null, reason: "'250000000' 값을 date 타입으로 정규화하지 못했습니다.",
            payload: { entityType: 'Incident', propertyName: '피해액', dataType: 'date', rawText: '250000000' },
            createdAt: '2026-09-01T00:00:01Z', decidedBy: null, decidedAt: null,
          },
          // 다른 엔티티/속성 조합은 매칭에서 제외돼야 한다.
          {
            id: 3, itemType: 'property', status: 'pending', datasetId: 122,
            signalScore: null, reason: '무관',
            payload: { entityType: 'Building', propertyName: '높이', dataType: 'date', rawText: '10' },
            createdAt: '2026-09-01T00:00:02Z', decidedBy: null, decidedAt: null,
          },
        ]),
      });
      const out = await findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 100000000 }],
      });
      // toDbItemType('property') → 'property_normalization' — 백엔드 item_type 컬럼의 실제 값(#427 인접 결함).
      expect(client.listReviewItems).toHaveBeenCalledWith('pending', 'property_normalization');
      expect(out.entities).toEqual([]);
      expect(out.pendingReview).toEqual({ count: 2, properties: ['피해액'] });
    });

    // WD-1920: 질의는 지금 이름으로 온다 — 등록 뒤 이 이름이 된 항목은 찾고, 이 이름이었다가 바뀐 항목은 빼야 한다.
    it('속성 이름이 바뀐 항목은 지금 이름으로 찾는다', async () => {
      const item = (id: number, registered: string, now: string) => ({
        id, itemType: 'property_normalization', status: 'pending', datasetId: 122, signalScore: null, reason: null,
        payload: { entityType: 'Incident', propertyName: registered, dataType: 'number', rawText: '수천만원대' },
        currentProperty: { name: now, dataType: 'number' },
        createdAt: '2026-09-01T00:00:00Z', decidedBy: null, decidedAt: null,
      });
      const client = baseClient({
        listReviewItems: vi.fn().mockResolvedValue([item(1, '손실액', '피해액'), item(2, '피해액', '복구비')]),
      });
      const out = await findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1, entityType: 'Incident', filters: [{ property: '피해액', operator: 'gt', value: 1 }],
      });
      expect(out.pendingReview).toEqual({ count: 1, properties: ['피해액'] });
    });

    it('일치하는 pending 항목이 없으면 pendingReview 를 넣지 않는다', async () => {
      const client = baseClient({ listReviewItems: vi.fn().mockResolvedValue([]) });
      const out = await findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 100000000 }],
      });
      expect(out).not.toHaveProperty('pendingReview');
    });

    it('결과가 이미 있으면 검수 목록을 조회하지 않는다(불필요한 API 호출 방지)', async () => {
      structuredQueryMock.mockResolvedValue({
        entities: [{ key: 'k1', type: 'Incident', name: '사건1', properties: { 피해액: 180000000 } }],
        sourceChunkIds: [1], truncated: false,
      });
      const client = baseClient({ listReviewItems: vi.fn().mockResolvedValue([]) });
      const out = await findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 100000000 }],
      });
      expect(client.listReviewItems).not.toHaveBeenCalled();
      expect(out).not.toHaveProperty('pendingReview');
    });

    it('검수 목록 조회가 실패해도 주 결과는 그대로 반환한다(부가 신호이므로 조용히 무시)', async () => {
      const client = baseClient({ listReviewItems: vi.fn().mockRejectedValue(new Error('down')) });
      const out = await findTool(client, 'graphrag_structured_query').handler({
        ontologyId: 1,
        entityType: 'Incident',
        filters: [{ property: '피해액', operator: 'gt', value: 100000000 }],
      });
      expect(out.entities).toEqual([]);
      expect(out).not.toHaveProperty('pendingReview');
    });
  });
});

describe('graphrag_propose_ontology', () => {
  const validArgs = {
    domain: '건축물 안전점검',
    entities: [
      { type: 'Inspection', description: '점검 이벤트', naming: '문서마다 고유', resolution: 'exact', properties: [] },
      { type: 'Facility', description: '점검 대상 시설', naming: '본문 표기 보존', resolution: 'embedding', properties: [] },
    ],
    relations: [{ subject: 'Inspection', relation: 'TARGETS', object: 'Facility', description: '점검 대상' }],
  };

  it('항상 draft 상태로 생성한다', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_propose_ontology').handler(validArgs);

    // status를 모델이 고르게 두면 안 된다 — 사람 검토 없이 운영에 들어간다.
    expect(client.createOntology).toHaveBeenCalledWith(
      expect.objectContaining({ domain: '건축물 안전점검', status: 'draft' }),
    );
    expect(out).toMatchObject({ ontologyId: 7, domain: '건축물 안전점검', status: 'draft' });
  });

  it('사람이 활성화해야 함을 반환값으로 안내한다', async () => {
    const client = baseClient();
    const out = (await findTool(client, 'graphrag_propose_ontology').handler(validArgs)) as { nextStep: string };
    expect(out.nextStep).toMatch(/지식 모델/);
  });

  it('이미 같은 도메인이 있으면 사전 거부하고 생성하지 않는다', async () => {
    // 백엔드도 409로 막지만, 여기서 막으면 에이전트가 같은 턴에 정정할 수 있다.
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([{ id: 1, domain: '건축물 안전점검', schemaVersion: 1 }]),
    });
    await expect(
      findTool(client, 'graphrag_propose_ontology').handler(validArgs),
    ).rejects.toThrow(/이미/);
    expect(client.createOntology).not.toHaveBeenCalled();
  });

  it('같은 도메인이 archived 상태뿐이면 이름을 선점한 것으로 보지 않고 생성한다', async () => {
    // 백엔드 부분 유니크 인덱스(WHERE status <> 'archived')와 정합 — archived는 이름을 선점하지 않는다.
    // baseClient()의 listOntologies 목킹은 status 필드가 없어 undefined !== 'archived'로 우연히 통과했었다(갭).
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([
        { id: 1, domain: '건축물 안전점검', schemaVersion: 1, status: 'archived' },
      ]),
    });
    const out = await findTool(client, 'graphrag_propose_ontology').handler(validArgs);

    expect(client.createOntology).toHaveBeenCalledWith(
      expect.objectContaining({ domain: '건축물 안전점검', status: 'draft' }),
    );
    expect(out).toMatchObject({ ontologyId: 7, domain: '건축물 안전점검', status: 'draft' });
  });

  // 서버는 도메인 앞뒤 공백을 걷어 저장한다 — 도구도 먼저 걷어야 사전 중복 검사와 보고 값이 어긋나지 않는다(WD-2070).
  it('앞뒤 공백만 다른 기존 도메인은 사전 거부하고 생성하지 않는다 (WD-2070)', async () => {
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([{ id: 1, domain: '건축물 안전점검', schemaVersion: 1 }]),
    });
    await expect(
      findTool(client, 'graphrag_propose_ontology').handler({ ...validArgs, domain: '\u3000건축물 안전점검\u00A0' }),
    ).rejects.toThrow(/이미 "건축물 안전점검" 도메인/);
    expect(client.createOntology).not.toHaveBeenCalled();
  });

  it('공백이 붙은 새 도메인은 다듬은 값을 보내고 보고한다 (WD-2070)', async () => {
    const client = baseClient();
    const out = await findTool(client, 'graphrag_propose_ontology').handler({
      ...validArgs,
      domain: '\t 건축물 안전점검\u0085',
    });

    expect(client.createOntology).toHaveBeenCalledWith(expect.objectContaining({ domain: '건축물 안전점검' }));
    expect(out).toMatchObject({ domain: '건축물 안전점검' });
  });

  it('백엔드 권한 오류(403)를 그대로 전파한다', async () => {
    const client = baseClient({
      createOntology: vi.fn().mockRejectedValue(new Error('API 오류 (403): 권한이 없습니다')),
    });
    await expect(
      findTool(client, 'graphrag_propose_ontology').handler(validArgs),
    ).rejects.toThrow(/403/);
  });
});

describe('graphrag_infer_ontology', () => {
  // 엔티티 1개짜리 최소 정상 LLM 응답.
  const entityJson = (type: string) =>
    '```json\n' +
    JSON.stringify({
      entities: [{ type, description: '', naming: '', resolution: 'embedding', properties: [] }],
      relations: [],
    }) +
    '\n```';

  it('문서 데이터셋 근거로 draft 온톨로지를 생성한다', async () => {
    completeMock.mockResolvedValue(entityJson('Inspection'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: '점검보고서', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: '2026년 정기점검 결과 …' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({
      domain: '건축물 안전점검',
      datasetIds: [2],
    });
    // status 를 모델이 고르게 두면 안 된다 — 사람 검토 없이 운영에 들어간다.
    expect(client.createOntology).toHaveBeenCalledWith(
      expect.objectContaining({ domain: '건축물 안전점검', status: 'draft' }),
    );
    expect(out).toMatchObject({ ontologyId: 7, status: 'draft', entityCount: 1 });
    expect(out.basedOn).toEqual([{ datasetId: 2, name: '점검보고서', kind: 'document' }]);
    // 근거가 실제로 프롬프트에 실렸는지 — 안 실리면 "데이터 근거" 라는 기능의 전제가 무너진다.
    expect(completeMock.mock.calls[0][0]).toContain('2026년 정기점검 결과');
  });

  it('공백이 붙은 기존 도메인은 LLM 호출 전에 거부한다 (WD-2070)', async () => {
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([{ id: 1, domain: '건축물 안전점검', schemaVersion: 1 }]),
    });
    await expect(
      findTool(client, 'graphrag_infer_ontology').handler({ domain: ' 건축물 안전점검\u3000', datasetIds: [2] }),
    ).rejects.toThrow(/이미 "건축물 안전점검" 도메인/);
    expect(completeMock).not.toHaveBeenCalled();
    expect(client.createOntology).not.toHaveBeenCalled();
  });

  it('공백이 붙은 새 도메인은 다듬은 값을 보내고 보고한다 (WD-2070)', async () => {
    completeMock.mockResolvedValue(entityJson('Inspection'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: '점검보고서', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: '2026년 정기점검 결과' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({
      domain: '\u00A0건축물 안전점검 ',
      datasetIds: [2],
    });

    expect(client.createOntology).toHaveBeenCalledWith(expect.objectContaining({ domain: '건축물 안전점검' }));
    expect(out).toMatchObject({ domain: '건축물 안전점검' });
  });

  it('살아있는 동일 도메인이 있으면 생성하지 않는다', async () => {
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([{ id: 9, domain: '건축물 안전점검', status: 'draft' }]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: 'x', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    await expect(
      findTool(client, 'graphrag_infer_ontology').handler({ domain: '건축물 안전점검', datasetIds: [2] }),
    ).rejects.toThrow(/id=9/);
    expect(client.createOntology).not.toHaveBeenCalled();
  });

  it('같은 도메인이 archived 뿐이면 이름을 선점한 것으로 보지 않는다', async () => {
    // 백엔드 부분 유니크 인덱스(WHERE status <> 'archived')와 정합.
    completeMock.mockResolvedValue(entityJson('A'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([{ id: 9, domain: 'D', status: 'archived' }]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: 'x', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [2] });
    expect(out.ontologyId).toBe(7);
  });

  it('TABLE 데이터셋 하나만 주면 경고를 낸다', async () => {
    // 표 하나만 보면 컬럼을 그대로 옮긴 온톨로지가 되기 쉽다 — 차단은 하지 않고 경고만.
    completeMock.mockResolvedValue(entityJson('Building'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 3, name: '건축물대장', storageType: 'TABLE' }),
      queryDatasetData: vi.fn().mockResolvedValue({
        columns: [{ columnName: 'bld_name', dataType: 'VARCHAR', isPrimaryKey: false }],
        rows: [{ bld_name: '○○아파트' }],
        totalPages: 1,
      }),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [3] });
    expect(out.warnings.join(' ')).toContain('표 데이터셋 하나');
    expect(completeMock.mock.calls[0][0]).toContain('bld_name');
  });

  it('FILE 데이터셋은 스킵하고 skipped 에 기록한다', async () => {
    completeMock.mockResolvedValue(entityJson('A'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockImplementation(async (id: number) =>
        id === 4
          ? { id: 4, name: '첨부파일', storageType: 'FILE' }
          : { id: 2, name: '보고서', storageType: 'DOCUMENT' },
      ),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [4, 2] });
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0]).toMatchObject({ datasetId: 4 });
    expect(out.basedOn).toHaveLength(1);
  });

  it('추론 결과가 비면 저장하지 않고 실패한다', async () => {
    // 무용한 빈 draft 를 조용히 만들지 않는다.
    completeMock.mockResolvedValue('설명뿐, JSON 없음');
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: 'x', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    await expect(
      findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [2] }),
    ).rejects.toThrow(/비었습니다/);
    expect(client.createOntology).not.toHaveBeenCalled();
  });

  it('청크 0건인 DOCUMENT 데이터셋만 주면 근거로 인정하지 않고 실패한다', async () => {
    // 청크가 없는데 "근거 있음"으로 통과시키면, LLM 이 도메인명만 보고 지어낸 온톨로지가
    // basedOn 에 그 데이터셋을 달고 데이터 기반인 것처럼 반환된다 — 이 도구의 존재 이유가 무너진다.
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: '빈문서', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue([]),
    });
    await expect(
      findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [2] }),
    ).rejects.toThrow(/근거로 쓸 수 있는 데이터셋이 없습니다/);
    expect(client.createOntology).not.toHaveBeenCalled();
    expect(completeMock).not.toHaveBeenCalled();
  });

  // review#2: 컬럼은 있는데 행이 0건이면 profileColumns가 nullRatio=0을 돌려줘 "근거 있음"으로
  // 잘못 통과한다 — DOCUMENT의 빈 청크 스킵과 대칭으로 스킵해야 한다.
  it('TABLE 데이터셋의 행이 0건이면 근거로 인정하지 않고 skipped에 기록한다', async () => {
    completeMock.mockResolvedValue(entityJson('A'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockImplementation(async (id: number) => (id === 3
        ? { id: 3, name: '빈테이블', storageType: 'TABLE' }
        : { id: 2, name: '보고서', storageType: 'DOCUMENT' })),
      queryDatasetData: vi.fn().mockResolvedValue({
        columns: [{ columnName: 'bld_name', dataType: 'VARCHAR', isPrimaryKey: false }],
        rows: [],
        totalPages: 1,
      }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [3, 2] });
    expect(out.skipped).toContainEqual(expect.objectContaining({ datasetId: 3 }));
    expect(out.basedOn).toEqual([{ datasetId: 2, name: '보고서', kind: 'document' }]);
  });

  // review#3: 중복 id를 넘겨도 같은 데이터셋을 두 번 세면 안 된다 — 특히 단일 TABLE 경고가
  // evidence.length로 판정되므로, 중복 제거를 안 하면 이 경고가 조용히 안 걸린다.
  it('중복된 datasetId를 넘겨도 한 번만 수집하고 단일 TABLE 경고가 뜬다', async () => {
    completeMock.mockResolvedValue(entityJson('Building'));
    const queryDatasetDataMock = vi.fn().mockResolvedValue({
      columns: [{ columnName: 'bld_name', dataType: 'VARCHAR', isPrimaryKey: false }],
      rows: [{ bld_name: '○○아파트' }],
      totalPages: 1,
    });
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 3, name: '건축물대장', storageType: 'TABLE' }),
      queryDatasetData: queryDatasetDataMock,
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [3, 3] });
    expect(out.basedOn).toHaveLength(1);
    expect(out.warnings.join(' ')).toContain('표 데이터셋 하나');
    expect(queryDatasetDataMock).toHaveBeenCalledTimes(1);
  });

  // review#4: 모델이 지어낸 id 하나(404) 때문에 여러 데이터셋짜리 요청 전체가 죽으면 안 된다 —
  // FILE 등 스킵 경로와 비대칭이었다.
  it('데이터셋 1건 조회 오류는 skipped로 넘기고 나머지로 계속 진행한다', async () => {
    completeMock.mockResolvedValue(entityJson('A'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockImplementation(async (id: number) => {
        if (id === 999) throw new Error('데이터셋을 찾을 수 없습니다(404)');
        return { id: 2, name: '보고서', storageType: 'DOCUMENT' };
      }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [999, 2] });
    expect(out.skipped).toContainEqual(expect.objectContaining({ datasetId: 999 }));
    expect(out.basedOn).toEqual([{ datasetId: 2, name: '보고서', kind: 'document' }]);
    expect(client.createOntology).toHaveBeenCalled();
  });

  // S3(WD-39·WD-31⑤): 근거 수집은 share 목적 클라이언트로만 읽고, 정책 차단 데이터셋은 등급과 함께 skipped·출처 제외.
  it('근거는 share 클라이언트로 읽고, POLICY_BLOCKED 데이터셋은 skipped 로 남기며 출처에서 뺀다', async () => {
    completeMock.mockResolvedValue(entityJson('A'));
    const share = {
      getDataset: vi.fn().mockImplementation(async (id: number) => {
        if (id === 2) {
          throw Object.assign(new Error('API 오류 (403): 차단'), {
            status: 403,
            policyBlocked: { action: 'SHARE', levelName: '기밀', policyKey: 'share_policy', message: '공유 불가' },
          });
        }
        return { id: 1, name: '보고서', storageType: 'DOCUMENT' };
      }),
      listDocumentChunks: vi.fn().mockResolvedValue([{ chunkId: 1, content: 'a' }]),
    };
    // 기본(채팅) 클라이언트의 데이터 읽기는 쓰이면 안 된다 — 목적 헤더 없이 읽으면 SHARE 판정이 빠진다.
    const chatGetDataset = vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 읽음'));
    const chatListChunks = vi.fn().mockRejectedValue(new Error('채팅 클라이언트로 읽음'));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: chatGetDataset,
      listDocumentChunks: chatListChunks,
      withPurpose: vi.fn().mockReturnValue(share),
    });
    const out = await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [1, 2] });

    expect(client.withPurpose).toHaveBeenCalledWith('share');
    expect(share.getDataset).toHaveBeenCalledWith(1);
    expect(chatGetDataset).not.toHaveBeenCalled();
    expect(chatListChunks).not.toHaveBeenCalled();
    expect(out.skipped).toEqual([
      { datasetId: 2, reason: expect.stringContaining("정책 차단: '기밀' 등급(share_policy)") },
    ]);
    expect(client.createOntology).toHaveBeenCalledWith(expect.objectContaining({ sourceDatasetIds: [1] }));
  });

  it('graphrag_propose_ontology 는 출처 없이(빈 배열) 생성한다', async () => {
    const client = baseClient({ listOntologies: vi.fn().mockResolvedValue([]) });
    await findTool(client, 'graphrag_propose_ontology').handler({
      domain: 'P',
      entities: [{ type: 'A', description: '', naming: '', resolution: 'exact', properties: [] }],
      relations: [],
    });
    expect(client.createOntology).toHaveBeenCalledWith(expect.objectContaining({ sourceDatasetIds: [] }));
  });

  it('청크가 상한(40)보다 많으면 앞뒤 청크를 고르게 포함해 40건을 표본으로 뽑는다', async () => {
    // i % step 방식은 상한을 살짝 넘는 구간(41건/상한40)에서 표본이 21건까지 급감한다.
    // 인덱스를 직접 계산해 min(len, cap) 건이 항상 뽑히고, 뒤쪽 청크도 표본에 들어가야 한다.
    completeMock.mockResolvedValue(entityJson('A'));
    const chunks = Array.from({ length: 41 }, (_, i) => ({ chunkId: i, content: `청크내용${i}` }));
    const client = baseClient({
      listOntologies: vi.fn().mockResolvedValue([]),
      getDataset: vi.fn().mockResolvedValue({ id: 2, name: '대용량문서', storageType: 'DOCUMENT' }),
      listDocumentChunks: vi.fn().mockResolvedValue(chunks),
    });
    await findTool(client, 'graphrag_infer_ontology').handler({ domain: 'D', datasetIds: [2] });
    const prompt = completeMock.mock.calls[0][0] as string;
    // Math.floor((i*41)/40) 은 i=0..39 에서 0..39 를 고르게 훑는다(끝단은 39, 41건 중 마지막
    // 청크 40은 반올림 특성상 빠지지만 바로 앞인 39까지는 포함돼 뒤쪽 편중 없이 골고루 뽑힌다).
    expect(prompt).toContain('청크내용0'); // 앞쪽
    expect(prompt).toContain('청크내용39'); // 뒤쪽 부근까지 포함
  });
});
