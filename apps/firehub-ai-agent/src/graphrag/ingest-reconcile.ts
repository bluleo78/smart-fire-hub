// 적재·표 투영 마무리 맞추기(WD-1657): 쓰기가 다 끝난 뒤 온톨로지를 캐시 없이 다시 읽어,
// 적재 도중 타입이 지워지거나 이름이 바뀌었다면 이번 실행이 쓴 노드를 새 스키마에 맞춘다.
// 적재는 시작 시점의 온톨로지 스냅샷으로 도는데, 수 분 걸리는 동안 UI 에서 온톨로지가 바뀌면
// 이미 지워진 타입의 노드가 새로 만들어지거나 옛 이름으로 남기 때문이다.
import type { Ontology } from './ontology.js';

// failed: 재조회·맞추기가 실패해 맞추지 못했다(WD-1657) — 「바뀐 것 없음」({0,0})과 가르려고 실패 때만 싣는다.
export interface ReconcileCounts { deleted: number; renamed: number; failed?: true }

export interface ReconcileDeps {
  // 캐시를 우회해 "지금" 온톨로지를 읽는다.
  refetchOntology(): Promise<Ontology>;
  // 이번 실행이 쓴 노드 key 를 새 온톨로지에 맞춘다(지운 타입 → 삭제, 바뀐 이름 → 갱신).
  reconcile(keys: string[], current: Ontology): Promise<ReconcileCounts>;
}

// 맞춘 것 없음 — 호출부가 결과를 고쳐도 서로 영향이 없게 매번 새 객체를 만든다.
const nothing = (): ReconcileCounts => ({ deleted: 0, renamed: 0 });
// 맞추지 못함 — 경고 로그만으로는 도구 결과를 보는 쪽이 알 수 없어 결과에 표시한다.
const failed = (): ReconcileCounts => ({ ...nothing(), failed: true });

/**
 * 적재 끝에 호출한다. 스키마 버전이 시작 때와 같으면 맞출 것이 없으므로 아무것도 하지 않는다.
 * 보조 단계라 어떤 실패도 적재 결과를 막지 않는다 — 경고를 남기고 `failed: true` 를 실어 돌려준다.
 * @param tag 경고 로그 접두(`ingest`·`project-table`).
 */
export async function reconcileAfterWrite(
  deps: ReconcileDeps | undefined, keys: Iterable<string>, schemaVersionAtIngest: number, tag: string,
): Promise<ReconcileCounts> {
  if (!deps) return nothing();

  let fresh: Ontology;
  try {
    fresh = await deps.refetchOntology();
  } catch (err) {
    console.warn(`[${tag}] 적재 마무리 맞추기 — 온톨로지 재조회 실패(무시하고 계속):`, err);
    return failed();
  }
  // 버전이 같으면 적재 중 온톨로지가 바뀌지 않았다 — 건드릴 노드가 없다.
  if (fresh.schemaVersion === schemaVersionAtIngest) return nothing();

  try {
    return await deps.reconcile([...keys], fresh);
  } catch (err) {
    console.warn(`[${tag}] 적재 마무리 맞추기 — 맞추기 실패(무시하고 계속):`, err);
    return failed();
  }
}
