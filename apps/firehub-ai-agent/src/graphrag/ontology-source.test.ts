import { describe, it, expect, vi } from 'vitest';
import {
  OntologyNotBoundError, previousOntologyIds, resolveDatasetOntology, resolveOntologyById, resolveReadableOntologyById,
} from './ontology-source.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';

// 백엔드 OntologyResponse 최소 형태 — deserializeOntology 가 받아들이는 모양.
const BOUND_RESPONSE = {
  domain: '건축물 안전점검',
  schemaVersion: 3,
  entities: [
    { id: 10, type: 'Inspection', description: '점검', naming: '표기 그대로', resolution: 'embedding', properties: [] },
  ],
  relations: [],
};

describe('resolveDatasetOntology', () => {
  it('바인딩이 있으면 바인딩된 온톨로지를 쓴다', async () => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: 42 }),
      getOntologyById: vi.fn().mockResolvedValue(BOUND_RESPONSE),
    };
    const result = await resolveDatasetOntology(apiClient as never, 7);
    expect(result.ontologyId).toBe(42);
    expect(result.ontology.domain).toBe('건축물 안전점검');
    // getOntologyById 가 ontologyId(42)로 호출됐는지 확인 — datasetId(7)로 잘못 호출해도
    // mock 이 인자와 무관하게 같은 값을 돌려주므로, 인자 없는 단언만으로는 이 실수를 못 잡는다.
    expect(apiClient.getOntologyById).toHaveBeenCalledWith(42);
  });

  it('미바인딩 데이터셋은 명확한 에러로 거부한다', async () => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: null }),
      getOntologyById: vi.fn(),
    };

    await expect(resolveDatasetOntology(apiClient as never, 7)).rejects.toThrow(/지식 모델에 연결되어 있지 않습니다/);
    expect(apiClient.getOntologyById).not.toHaveBeenCalled();
  });

  // WD-807: 미연결은 사람이 고칠 설정 문제라 그래프 변경 라우트가 골라 409 + 사유로 돌릴 수 있게 전용 타입이어야 한다
  // (일반 Error 면 502 → api 가 「잠시 후 다시 시도」로 바꿔 조치 안내가 사라진다). 문구는 검수 UI 에 그대로 보이므로
  // 내부 도구 이름이 없어야 한다.
  it('미바인딩 거부는 OntologyNotBoundError 이고 사람이 따라 할 조치만 담는다', async () => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: null }),
      getOntologyById: vi.fn(),
    };

    const err = await resolveDatasetOntology(apiClient as never, 7).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OntologyNotBoundError);
    expect((err as Error).message).toContain('먼저 지식 모델을 연결하세요');
    expect((err as Error).message).not.toContain('graphrag_');
  });

  // WD-1677: 미연결 안내가 대상 데이터셋을 이름(과 번호)으로 가리켜, 검수 UI 토스트만 봐도 어느 데이터셋인지 안다.
  it('미바인딩 안내에 데이터셋 이름과 번호를 넣는다', async () => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: null }),
      getDataset: vi.fn().mockResolvedValue({ name: '미연결409 확인용' }),
      getOntologyById: vi.fn(),
    };

    const err = await resolveDatasetOntology(apiClient as never, 7).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OntologyNotBoundError);
    // 검수 목록의 「처리 불가」 사유(firehub-api ReviewItemService.UNBOUND_SUFFIX)와 같은 문구여야 한다 — 바꾸면 둘 다 바꾼다(WD-1770).
    expect((err as Error).message).toBe(
      '「미연결409 확인용」 데이터셋(번호 7)은(는) 지식 모델에 연결되어 있지 않습니다. '
        + '데이터셋 상세 화면의 「지식 모델 연결」에서 먼저 지식 모델을 연결하세요.',
    );
    expect(apiClient.getDataset).toHaveBeenCalledWith(7);
  });

  // 이름 조회는 부가 정보 — 실패하거나 이름이 비어도 미연결 안내(409)는 그대로 나가야 한다.
  it.each([
    ['이름 조회 reject', () => vi.fn().mockRejectedValue(new Error('boom'))],
    ['이름이 공백', () => vi.fn().mockResolvedValue({ name: '  ' })],
  ])('미바인딩 안내는 %s 면 번호만으로 폴백한다', async (_label, makeGetDataset) => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: null }),
      getDataset: makeGetDataset(),
      getOntologyById: vi.fn(),
    };

    const err = await resolveDatasetOntology(apiClient as never, 7).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OntologyNotBoundError);
    expect((err as Error).message).toContain('데이터셋 7은(는) 지식 모델에 연결되어 있지 않습니다');
  });

  it('바인딩 조회 자체가 실패하면 폴백하지 않고 그대로 전파한다', async () => {
    const apiClient = {
      getDatasetOntology: vi.fn().mockRejectedValue(new Error('boom')),
      getOntologyById: vi.fn(),
    };

    await expect(resolveDatasetOntology(apiClient as never, 7)).rejects.toThrow('boom');
  });

  it('바인딩은 있는데 온톨로지 본체 조회가 실패하면 폴백하지 않고 throw 한다', async () => {
    // 여기서 조용히 넘어가면 이 함수가 막으려는 버그(엉뚱한 온톨로지로 적재)가
    // 오류 경로로 되살아난다. 적재가 실패하는 편이 잘못 적재되는 것보다 낫다.
    const apiClient = {
      getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: 42 }),
      getOntologyById: vi.fn().mockRejectedValue(new Error('boom')),
    };
    await expect(resolveDatasetOntology(apiClient as never, 7)).rejects.toThrow('boom');
  });
});

// WD-28: 판정은 읽기 지점에서만 한다. 쓰기·스키마 경로(적재·표 투영·추론·describe·검수 반영 라우트)는 모두 아래 두
// 해소 함수를 쓰므로, 여기서 판정 API 미호출을 못박으면 쓰기 경로 전체가 판정 장애·왕복과 무관함이 보장된다.
describe('쓰기·스키마 해소는 그래프 읽기 판정을 묻지 않는다(WD-28)', () => {
  const writerClient = () => ({
    hasDelegatedUser: true,
    getDatasetOntology: vi.fn().mockResolvedValue({ datasetId: 7, ontologyId: 42 }),
    getOntologyById: vi.fn().mockResolvedValue(BOUND_RESPONSE),
    getOntologyGraphAccess: vi.fn().mockResolvedValue({ graphReadable: true }),
  });

  it('resolveOntologyById 는 getOntologyGraphAccess 를 호출하지 않는다', async () => {
    const apiClient = writerClient();
    const r = await resolveOntologyById(apiClient as never, 42);
    expect(r.ontologyId).toBe(42);
    expect(r).not.toHaveProperty('readable');
    expect(apiClient.getOntologyGraphAccess).not.toHaveBeenCalled();
  });

  it('resolveDatasetOntology 는 getOntologyGraphAccess 를 호출하지 않는다', async () => {
    const apiClient = writerClient();
    const r = await resolveDatasetOntology(apiClient as never, 7);
    expect(r.ontologyId).toBe(42);
    expect(apiClient.getOntologyGraphAccess).not.toHaveBeenCalled();
  });
});

describe('resolveReadableOntologyById — 그래프 읽기 판정(WD-28)', () => {
  const readableClient = (access: unknown) => ({
    hasDelegatedUser: true,
    getOntologyById: vi.fn().mockResolvedValue(BOUND_RESPONSE),
    getOntologyGraphAccess: vi.fn().mockResolvedValue(access),
  });

  it('graphReadable=true 면 읽기 타입을 발급한다', async () => {
    const apiClient = readableClient({ graphReadable: true });
    const r = await resolveReadableOntologyById(apiClient as never, 42);
    expect(r.ontologyId).toBe(42);
    expect(r.readable).toBe(42);
    expect(r.ontology.domain).toBe('건축물 안전점검');
    expect(apiClient.getOntologyGraphAccess).toHaveBeenCalledWith(42);
  });

  it("graphReadable=false 면 'restricted'(권한 없음)이다", async () => {
    const r = await resolveReadableOntologyById(readableClient({ graphReadable: false }) as never, 42);
    expect(r.ontologyId).toBe(42);
    expect(r.readable).toBe('restricted');
  });

  // api 가 답은 했는데 형식이 이상하면(구버전 필드 없음 등) 권한 없음으로 본다(fail-closed) — `=== true` 만 통과.
  it.each([[{}], [{ graphReadable: 'true' }], [{ graphReadable: 1 }], [null]])(
    "판정 응답이 %j 이면 'restricted' 다",
    async (access) => {
      const r = await resolveReadableOntologyById(readableClient(access) as never, 42);
      expect(r.readable).toBe('restricted');
    },
  );

  // 판정 조회 자체가 실패하면(네트워크·5xx·타임아웃·404) 읽기는 막되 '권한 없음'과 구분한다.
  it.each([['404'], ['Request failed with status code 503'], ['timeout of 10000ms exceeded'], ['ECONNREFUSED']])(
    "판정 조회 실패(%s)는 'unavailable' 이고 로그를 남긴다",
    async (message) => {
      const apiClient = {
        hasDelegatedUser: true,
        getOntologyById: vi.fn().mockResolvedValue(BOUND_RESPONSE),
        getOntologyGraphAccess: vi.fn().mockRejectedValue(new Error(message)),
      };
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const r = await resolveReadableOntologyById(apiClient as never, 42);
      expect(r.ontologyId).toBe(42);
      expect(r.readable).toBe('unavailable');
      // 무로그 실패 금지(#308) — 판정 실패는 로그로 남아야 한다.
      expect(errSpy).toHaveBeenCalled();
      errSpy.mockRestore();
    },
  );

  // 테넌트 경계(getOntologyById) 실패는 판정 결과로 뭉개지 않고 그대로 전파한다 — 판정도 묻지 않는다.
  it('온톨로지 해소가 실패하면 예외를 전파하고 판정을 묻지 않는다', async () => {
    const apiClient = { ...readableClient({ graphReadable: true }), getOntologyById: vi.fn().mockRejectedValue(new Error('없음')) };
    await expect(resolveReadableOntologyById(apiClient as never, 42)).rejects.toThrow('없음');
    expect(apiClient.getOntologyGraphAccess).not.toHaveBeenCalled();
  });

  // 사용자 신원(X-On-Behalf-Of) 없는 클라이언트에는 판정할 주체가 없다 — api 에 묻지도 않고 발급하지 않는다.
  it("대행 사용자가 없는 클라이언트는 판정을 묻지 않고 'restricted' 다", async () => {
    const apiClient = { ...readableClient({ graphReadable: true }), hasDelegatedUser: false };
    const r = await resolveReadableOntologyById(apiClient as never, 42);
    expect(r.readable).toBe('restricted');
    expect(apiClient.getOntologyGraphAccess).not.toHaveBeenCalled();
  });
});

describe('previousOntologyIds (WD-1880)', () => {
  it('지금 온톨로지와 중복을 뺀다', () => {
    expect(previousOntologyIds([1, 2, 2, 3], 2 as VerifiedOntologyId)).toEqual([1, 3]);
  });

  it('목록이 없거나 비었으면 앞 온톨로지도 없다', () => {
    expect(previousOntologyIds(undefined, 2 as VerifiedOntologyId)).toEqual([]);
    expect(previousOntologyIds([], 2 as VerifiedOntologyId)).toEqual([]);
  });
});
