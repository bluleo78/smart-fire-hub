// 적재·표 투영 마무리 맞추기(WD-1657, 간선은 WD-1672): 쓰기가 다 끝난 뒤 온톨로지를 캐시 없이 다시 읽어,
// 적재 도중 타입·관계가 지워지거나 이름이 바뀌었다면 이번 실행이 쓴 노드·간선을 새 스키마에 맞춘다.
// 적재는 시작 시점의 온톨로지 스냅샷으로 도는데, 수 분 걸리는 동안 UI 에서 온톨로지가 바뀌면
// 이미 지워진 타입의 노드·지워진 관계의 간선이 새로 만들어지거나 옛 이름으로 남기 때문이다.
import type { Ontology } from './ontology.js';
import type { EdgeReconcileCounts, WrittenEdge } from './relation-reconcile.js';

// 노드 맞추기 결과 — failed: 맞추는 도중 실패(그때까지의 건수만 정확).
export interface NodeReconcileCounts { deleted: number; renamed: number; failed?: true }
// 마무리 결과 — 노드·간선 건수는 항상 숫자이고, failed 는 재조회·맞추기가 실패해 다 맞추지 못했을 때만 싣는다
// (「바뀐 것 없음」과 가르려는 것이다).
export interface ReconcileCounts extends NodeReconcileCounts, EdgeReconcileCounts {}

export interface ReconcileDeps {
  // 캐시를 우회해 "지금" 온톨로지를 읽는다.
  refetchOntology(): Promise<Ontology>;
  // 이번 실행이 쓴 노드 key 를 새 온톨로지에 맞춘다(지운 타입 → 삭제, 바뀐 이름 → 갱신).
  reconcile(keys: string[], current: Ontology): Promise<NodeReconcileCounts>;
  // 이번 실행이 쓴 간선을 새 온톨로지에 맞춘다(지운 관계 → 삭제, 바뀐 이름 → 갱신). 옛 호출부는 주지 않을 수 있어 선택이다.
  reconcileEdges?(edges: WrittenEdge[], current: Ontology): Promise<EdgeReconcileCounts>;
}

// 맞춘 것 없음 — 호출부가 결과를 고쳐도 서로 영향이 없게 매번 새 객체를 만든다.
const nothing = (): ReconcileCounts => ({ deleted: 0, renamed: 0, edgesDeleted: 0, edgesRenamed: 0 });
// 맞추지 못함 — 경고 로그만으로는 도구 결과를 보는 쪽이 알 수 없어 결과에 표시한다.
const failed = (): ReconcileCounts => ({ ...nothing(), failed: true });

/**
 * 적재 끝에 호출한다. 스키마 버전이 시작 때와 같으면 맞출 것이 없으므로 아무것도 하지 않는다.
 * 다르면 노드를 맞추고 이어서 간선을 맞춘다 — 한쪽이 실패해도 다른 쪽은 시도하고, 건수는 합쳐 돌려준다.
 * 보조 단계라 어떤 실패도 적재 결과를 막지 않는다 — 경고를 남기고 `failed: true` 를 실어 돌려준다.
 * @param tag 경고 로그 접두(`ingest`·`project-table`).
 */
export async function reconcileAfterWrite(
  deps: ReconcileDeps | undefined, keys: Iterable<string>, edges: Iterable<WrittenEdge>,
  schemaVersionAtIngest: number, tag: string,
): Promise<ReconcileCounts> {
  if (!deps) return nothing();

  let fresh: Ontology;
  try {
    fresh = await deps.refetchOntology();
  } catch (err) {
    console.warn(`[${tag}] 적재 마무리 맞추기 — 온톨로지 재조회 실패(무시하고 계속):`, err);
    return failed();
  }
  // 버전이 같으면 적재 중 온톨로지가 바뀌지 않았다 — 건드릴 노드·간선이 없다.
  if (fresh.schemaVersion === schemaVersionAtIngest) return nothing();

  const out = nothing();
  // 노드가 실패해도 간선은 맞춘다 — 둘은 서로 독립이고, 하나가 막혔다고 다른 쪽 정리까지 건너뛰면 유령 데이터가 더 남는다.
  try {
    const nodes = await deps.reconcile([...keys], fresh);
    out.deleted = nodes.deleted;
    out.renamed = nodes.renamed;
    if (nodes.failed) out.failed = true;
  } catch (err) {
    console.warn(`[${tag}] 적재 마무리 맞추기 — 노드 맞추기 실패(무시하고 계속):`, err);
    out.failed = true;
  }
  if (deps.reconcileEdges) {
    try {
      const edgeCounts = await deps.reconcileEdges([...edges], fresh);
      out.edgesDeleted = edgeCounts.edgesDeleted;
      out.edgesRenamed = edgeCounts.edgesRenamed;
      if (edgeCounts.failed) out.failed = true;
    } catch (err) {
      console.warn(`[${tag}] 적재 마무리 맞추기 — 간선 맞추기 실패(무시하고 계속):`, err);
      out.failed = true;
    }
  }
  return out;
}
