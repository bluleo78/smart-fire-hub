/**
 * AI 도구 실행 뒤 무효화 키 회귀 테스트 (WD-667 #5)
 *
 * 채팅에서 execute_proactive_job 을 실행하면 예전엔 ['proactive','jobs'] 만 무효화해, 실행 이력 탭의 목록
 * (['proactive','executions',jobId,'list',…])이 최대 30초(staleTime) 낡은 채 남고 실행 중 폴링도 시작되지 않았다.
 * 이제 도구 입력의 작업 id 로 그 작업의 실행 목록을 함께 무효화한다.
 */
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { REVIEW_ITEMS_QUERY_KEY } from '../../../hooks/queries/useReviewItems';
import { getInvalidationKeys } from './invalidationMap';

/** 도구가 돌려준 키들로 실제 캐시를 무효화해, 어떤 캐시가 낡음 표시를 받았는지 본다 */
async function invalidatedAfter(toolName: string, input: Record<string, unknown> | undefined, seed: unknown[][]) {
  const client = new QueryClient();
  for (const key of seed) client.setQueryData(key, {});
  for (const key of getInvalidationKeys(toolName, input)) {
    await client.invalidateQueries({ queryKey: key });
  }
  return (key: unknown[]) => client.getQueryState(key)?.isInvalidated;
}

describe('execute_proactive_job 무효화 (WD-667)', () => {
  const LIST = ['proactive', 'executions', 3, 'list', { limit: 20, offset: 0 }];
  const SINGLE = ['proactive', 'executions', 3, 9];
  const OTHER_JOB_LIST = ['proactive', 'executions', 4, 'list', { limit: 20, offset: 0 }];
  const JOBS = ['proactive', 'jobs'];

  it('그 작업의 실행 목록과 작업 목록을 무효화하고, 단건 실행·다른 작업 목록은 두지 않는다', async () => {
    const isInvalidated = await invalidatedAfter('mcp__firehub__execute_proactive_job', { id: 3 }, [
      LIST,
      SINGLE,
      OTHER_JOB_LIST,
      JOBS,
    ]);
    expect(isInvalidated(LIST)).toBe(true);
    expect(isInvalidated(JOBS)).toBe(true);
    expect(isInvalidated(SINGLE)).toBe(false);
    expect(isInvalidated(OTHER_JOB_LIST)).toBe(false);
  });

  it('작업 id 가 문자열("3")이어도 그 작업의 실행 목록만 무효화한다 (WD-671)', async () => {
    const isInvalidated = await invalidatedAfter('mcp__firehub__execute_proactive_job', { id: '3' }, [
      LIST,
      SINGLE,
      OTHER_JOB_LIST,
      JOBS,
    ]);
    expect(isInvalidated(LIST)).toBe(true);
    expect(isInvalidated(JOBS)).toBe(true);
    expect(isInvalidated(SINGLE)).toBe(false);
    expect(isInvalidated(OTHER_JOB_LIST)).toBe(false);
  });

  it('작업 id 가 형식이 잘못되면("abc"·1e21) 모든 실행 캐시로 넓혀 낡은 목록을 남기지 않는다 (WD-671)', async () => {
    for (const id of ['abc', 1e21]) {
      const isInvalidated = await invalidatedAfter('mcp__firehub__execute_proactive_job', { id }, [LIST, OTHER_JOB_LIST]);
      expect(isInvalidated(LIST)).toBe(true);
      expect(isInvalidated(OTHER_JOB_LIST)).toBe(true);
    }
  });

  it('입력에 작업 id 가 없으면 모든 실행 캐시를 무효화해 낡은 목록을 남기지 않는다', async () => {
    const isInvalidated = await invalidatedAfter('mcp__firehub__execute_proactive_job', undefined, [LIST, JOBS]);
    expect(isInvalidated(LIST)).toBe(true);
    expect(isInvalidated(JOBS)).toBe(true);
  });

  it('입력이 없는 다른 도구는 예전 키 그대로다(대조군)', () => {
    expect(getInvalidationKeys('mcp__firehub__create_dataset')).toEqual([['datasets']]);
  });
});

describe('API 연결 도구 무효화 (WD-1557)', () => {
  it('목록·상세 캐시 키(apiConnections 접두)를 무효화한다 — 예전 키 api-connections 는 캐시와 맞지 않았다', async () => {
    const LIST = ['apiConnections', 'list', { page: 0, size: 20 }];
    const DETAIL = ['apiConnections', 7];
    for (const tool of ['create_api_connection', 'update_api_connection', 'delete_api_connection']) {
      const isInvalidated = await invalidatedAfter(`mcp__firehub__${tool}`, { id: 7 }, [LIST, DETAIL]);
      expect(isInvalidated(LIST)).toBe(true);
      expect(isInvalidated(DETAIL)).toBe(true);
    }
  });
});

describe('delete_dataset 무효화 (WD-1819)', () => {
  it('데이터셋 캐시와 함께 AI 검수 목록을 무효화한다 — 서버가 그 데이터셋의 대기 항목을 지운다', () => {
    expect(getInvalidationKeys('mcp__firehub__delete_dataset')).toEqual([['datasets'], [REVIEW_ITEMS_QUERY_KEY]]);
  });
});

describe('graphrag_bind_ontology 무효화 (WD-1770)', () => {
  const REVIEW = ['reviewItems', 'pending', 'all'];
  const BINDING = ['datasets', 5, 'ontology-binding'];
  const MAPPING = ['datasets', 5, 'mapping'];
  const USAGE = ['ontology-mapping-usage', 2];
  const DETAIL = ['datasets', 5];
  const OTHER_BINDING = ['datasets', 6, 'ontology-binding'];
  const SEED = [REVIEW, BINDING, MAPPING, USAGE, DETAIL, OTHER_BINDING];

  it('검수 목록·사용처와 그 데이터셋의 연결·매핑만 무효화한다(id 는 숫자·숫자 문자열 모두)', async () => {
    for (const datasetId of [5, '5']) {
      const isInvalidated = await invalidatedAfter('mcp__firehub__graphrag_bind_ontology', { datasetId, ontologyId: 2 }, SEED);
      for (const key of [REVIEW, BINDING, MAPPING, USAGE]) expect(isInvalidated(key)).toBe(true);
      expect(isInvalidated(DETAIL)).toBe(false);
      expect(isInvalidated(OTHER_BINDING)).toBe(false);
    }
  });

  it('데이터셋 id 를 모르면 모든 데이터셋 캐시로 넓혀 낡은 연결을 남기지 않는다', async () => {
    for (const input of [undefined, { datasetId: 'abc' }]) {
      const isInvalidated = await invalidatedAfter('mcp__firehub__graphrag_bind_ontology', input, SEED);
      for (const key of SEED) expect(isInvalidated(key)).toBe(true);
    }
  });
});

describe('검수·매핑 도구 무효화 (WD-1794)', () => {
  const REVIEW = ['reviewItems', 'pending', 'all'];
  const GRAPH = ['ontology', 'graph', 2];
  const SCHEMA = ['ontology', 2];
  const MAPPING = ['datasets', 5, 'mapping'];
  const USAGE = ['ontology-mapping-usage', 2];
  const DETAIL = ['datasets', 5];
  const OTHER_MAPPING = ['datasets', 6, 'mapping'];
  const SEED = [REVIEW, GRAPH, SCHEMA, MAPPING, USAGE, DETAIL, OTHER_MAPPING];

  /** SEED 전체를 훑어, 낡음 표시를 받은 캐시가 기대한 것과 정확히 같은지 본다 */
  async function expectOnly(tool: string, input: Record<string, unknown> | undefined, expected: unknown[][]) {
    const isInvalidated = await invalidatedAfter(`mcp__firehub__${tool}`, input, SEED);
    expect(SEED.filter((key) => isInvalidated(key))).toEqual(expected);
  }

  it('승인은 검수 목록과 그래프만 무효화한다', async () => {
    await expectOnly('graphrag_approve_review_item', { id: 9 }, [REVIEW, GRAPH]);
  });

  it('거부는 검수 목록만 무효화한다 — 그래프는 바뀌지 않으니 다시 받지 않는다', async () => {
    await expectOnly('graphrag_reject_review_item', { id: 9 }, [REVIEW]);
  });

  it('추론은 그 데이터셋의 매핑과 사용처만 무효화한다(id 는 숫자·숫자 문자열 모두)', async () => {
    for (const datasetId of [5, '5']) {
      await expectOnly('graphrag_infer_mapping', { datasetId }, [MAPPING, USAGE]);
    }
  });

  it('활성화는 그 데이터셋의 매핑만 무효화한다(id 는 숫자·숫자 문자열 모두)', async () => {
    for (const datasetId of [5, '5']) {
      await expectOnly('graphrag_activate_mapping', { datasetId }, [MAPPING]);
    }
  });

  it('데이터셋 id 를 모르면 모든 데이터셋 캐시로 넓혀 낡은 매핑을 남기지 않는다', async () => {
    for (const input of [undefined, { datasetId: 'abc' }]) {
      await expectOnly('graphrag_infer_mapping', input, [MAPPING, USAGE, DETAIL, OTHER_MAPPING]);
      await expectOnly('graphrag_activate_mapping', input, [MAPPING, DETAIL, OTHER_MAPPING]);
    }
  });
});

describe('적재·온톨로지 생성 도구 무효화 (WD-1847)', () => {
  const REVIEW = ['reviewItems', 'pending', 'all'];
  const GRAPH = ['ontology', 'graph', 2];
  const SCHEMA = ['ontology', 2];
  const ONTOLOGIES_ACTIVE = ['ontologies', 'active'];
  const ONTOLOGIES_ALL = ['ontologies', 'all'];
  const DETAIL = ['datasets', 5];
  const SEED = [REVIEW, GRAPH, SCHEMA, ONTOLOGIES_ACTIVE, ONTOLOGIES_ALL, DETAIL];

  it.each([
    ['graphrag_ingest', [REVIEW, GRAPH]],
    ['graphrag_project_table', [GRAPH]],
    ['graphrag_propose_ontology', [ONTOLOGIES_ACTIVE, ONTOLOGIES_ALL]],
    ['graphrag_infer_ontology', [ONTOLOGIES_ACTIVE, ONTOLOGIES_ALL]],
  ])('%s 는 바꾼 데이터의 캐시만 무효화한다', async (tool, expected) => {
    const isInvalidated = await invalidatedAfter(`mcp__firehub__${tool}`, { datasetId: 5 }, SEED);
    expect(SEED.filter((key) => isInvalidated(key))).toEqual(expected);
  });
});
