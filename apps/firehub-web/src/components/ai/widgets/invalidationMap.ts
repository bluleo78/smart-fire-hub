import type { QueryKey } from '@tanstack/react-query';

import { API_CONNECTIONS_QUERY_KEY } from '../../../hooks/queries/useApiConnections';
import { MAPPING_USAGE_QUERY_PREFIX, ontologyGraphKey } from '../../../hooks/queries/useOntology';
import { executionListPrefix } from '../../../hooks/queries/useProactiveMessages';
import { REVIEW_ITEMS_QUERY_KEY } from '../../../hooks/queries/useReviewItems';
import { toValidId } from '../../../lib/route-id';

/** 도구 입력(tool_use input)을 받아 키를 만드는 항목 — 입력의 id 로 특정 작업의 캐시만 고를 때 쓴다 */
type InvalidationEntry = QueryKey[] | ((input: Record<string, unknown> | undefined) => QueryKey[]);

/**
 * 도구 입력의 datasetId 로 그 데이터셋 아래 캐시 키들을 만든다(WD-1794) — 예: leaves 'mapping' → ['datasets', 5, 'mapping'].
 * id 는 숫자·숫자 문자열 모두 받고, 알 수 없으면 낡은 값이 남지 않게 모든 데이터셋 캐시로 넓힌다.
 */
function datasetKeys(input: Record<string, unknown> | undefined, ...leaves: string[]): QueryKey[] {
  const id = toValidId(input?.datasetId);
  return id != null ? leaves.map((leaf) => ['datasets', id, leaf]) : [['datasets']];
}

// MCP 도구 실행 후 invalidate할 TanStack Query 키 매핑
// 키: mcp__firehub__ 접두사 제거한 도구 이름
// 값: invalidateQueries에 전달할 queryKey 배열들, 또는 도구 입력으로 그 배열을 만드는 함수
const TOOL_INVALIDATION_MAP: Record<string, InvalidationEntry> = {
  create_dataset: [['datasets']],
  update_dataset: [['datasets']],
  // 서버가 그 데이터셋의 AI 검수 대기 항목도 지우므로 검수 목록도 함께 무효화한다(WD-1819)
  delete_dataset: [['datasets'], [REVIEW_ITEMS_QUERY_KEY]],
  truncate_dataset: [['datasets']],
  add_row: [['datasets']],
  add_rows: [['datasets']],
  update_row: [['datasets']],
  delete_rows: [['datasets']],
  replace_dataset_data: [['datasets']],
  create_pipeline: [['pipelines']],
  update_pipeline: [['pipelines']],
  delete_pipeline: [['pipelines']],
  execute_pipeline: [['pipelines']],
  create_trigger: [['pipelines']],
  update_trigger: [['pipelines']],
  delete_trigger: [['pipelines']],
  create_chart: [['charts'], ['dashboards']],
  create_dashboard: [['dashboards']],
  add_chart_to_dashboard: [['dashboards']],
  create_category: [['categories']],
  update_category: [['categories']],
  create_api_connection: [[API_CONNECTIONS_QUERY_KEY]],
  update_api_connection: [[API_CONNECTIONS_QUERY_KEY]],
  delete_api_connection: [[API_CONNECTIONS_QUERY_KEY]],
  create_proactive_job: [['proactive', 'jobs']],
  update_proactive_job: [['proactive', 'jobs']],
  delete_proactive_job: [['proactive', 'jobs']],
  // 채팅에서 실행해도 실행 이력 탭이 바로 「실행 중」을 보이고 폴링을 시작하게 그 작업의 실행 목록도 무효화한다(WD-667).
  // 화면의 「지금 실행」과 같이 목록 접두사만 — 단건 실행 캐시는 다시 읽지 않는다. id 를 모르면 모든 실행 캐시로 넓힌다.
  // 키 모양은 훅의 executionListPrefix 를 그대로 쓰고, 도구 입력 id 는 숫자·숫자 문자열 모두 받는다(WD-671) —
  // 에이전트가 id 를 "3" 처럼 문자열로 넘기면 예전엔 모든 실행 캐시로 넓혀 무효화했다.
  execute_proactive_job: (input) => {
    const id = toValidId(input?.id);
    return [['proactive', 'jobs'], id != null ? executionListPrefix(id) : ['proactive', 'executions']];
  },
  create_report_template: [['proactive', 'templates']],
  // 채팅에서 온톨로지를 연결해도 옆에 열린 AI 검수의 「지식 모델을 연결하세요」 잠금이 바로 풀리게 검수 목록을 무효화한다(WD-1770).
  // 화면의 연결(useBindOntology)과 같은 키다. 다만 여기서는 응답의 mappingRemoved 를 보지 않으므로 매핑·사용처도 늘 무효화한다.
  // 데이터셋 id 를 모르면 모든 데이터셋 캐시로 넓힌다.
  graphrag_bind_ontology: (input) => [
    [REVIEW_ITEMS_QUERY_KEY],
    [MAPPING_USAGE_QUERY_PREFIX],
    ...datasetKeys(input, 'ontology-binding', 'mapping'),
  ],
  // 채팅에서 검수·매핑을 바꿔도 옆에 열린 AI 검수·매핑 탭이 바로 다시 읽게 한다(WD-1794). 키는 화면 훅과 같다.
  // 승인은 Neo4j 그래프를 바꾸므로 그래프 탐색 캐시도 함께, 거부는 그래프가 그대로라 검수 목록만 — 큰 그래프를 다시 받지 않는다.
  graphrag_approve_review_item: [[REVIEW_ITEMS_QUERY_KEY], ontologyGraphKey()],
  graphrag_reject_review_item: [[REVIEW_ITEMS_QUERY_KEY]],
  // 추론은 매핑 초안과 요소별 사용처를 바꾸고, 활성화는 그 매핑의 상태만 바꾼다.
  graphrag_infer_mapping: (input) => [...datasetKeys(input, 'mapping'), [MAPPING_USAGE_QUERY_PREFIX]],
  graphrag_activate_mapping: (input) => datasetKeys(input, 'mapping'),
  // 적재는 검수 항목을 새로 만들고 정리하며 그래프도 바꾼다. 도구는 적재가 끝까지 끝난 뒤에 응답하므로 결과가 온 때 한 번이면 된다(WD-1847).
  // 스트림이 끊겨 결과 이벤트를 못 받으면 useAIChat 이 서버 상태의 도구 목록으로 이 표를 적용한다(WD-1876).
  graphrag_ingest: [[REVIEW_ITEMS_QUERY_KEY], ontologyGraphKey()],
  // 투영은 그래프만 바꾸고 검수 항목은 만들지 않으므로 검수 목록은 다시 읽지 않는다(WD-1847).
  graphrag_project_table: [ontologyGraphKey()],
  // 온톨로지 생성은 목록 캐시를 바꾼다. 화면의 useCreateOntology 와 같은 ['ontologies'] 접두사라 상태별 캐시(active·all)가 모두 낡음 표시를 받는다.
  // 초안 스키마·그래프는 여기서 다시 받지 않는다 — 편집 중인 화면과 수 MB 응답을 건드리지 않기 위해서다(WD-1847).
  graphrag_propose_ontology: [['ontologies']],
  graphrag_infer_ontology: [['ontologies']],
};

/** 도구 이름(과 입력)으로 무효화할 쿼리 키들을 돌려준다. 입력은 함수형 항목만 쓴다. */
export function getInvalidationKeys(toolName: string, input?: Record<string, unknown>): QueryKey[] {
  const cleanName = toolName.replace(/^mcp__firehub__/, '');
  const entry = TOOL_INVALIDATION_MAP[cleanName];
  if (!entry) return [];
  return typeof entry === 'function' ? entry(input) : entry;
}
