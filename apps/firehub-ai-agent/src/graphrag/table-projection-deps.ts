// 표 투영(projectTableDataset)의 의존성 조립 — 채팅 도구(graphrag_project_table)와 자동 반영 실행(table-projection-run,
// WD-1833)이 함께 쓴다. 다른 것은 표·매핑·온톨로지를 「어디서 읽는가」뿐이라, 그 셋만 호출부가 주고 Neo4j 쪽은 여기서 잇는다.
import type { ReconcileDeps } from './ingest-reconcile.js';
import type { Ontology } from './ontology.js';
import type { ProjectTableDeps } from './table-projection.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';
import { previousOntologyIds } from './ontology-source.js';
import { reconcileIngestedNodes } from './entity-type-nodes.js';
import { reconcileIngestedEdges } from './relation-reconcile.js';
import { loadTableGraph } from './loader.js';
import { loadMergeRedirects } from './merge-redirects.js';
import { moveRenamedCorrections } from './corrected-rename.js';
import { findStale, removeStale, type StaleItems } from './table-cleanup.js';

/** 호출부가 주는 읽기 — 채팅은 api 를 요청자 권한으로 부르고, 자동 반영은 api 에 「요청」해 답을 받는다. */
export interface TableProjectionIo {
  fetchRows: ProjectTableDeps['fetchRows'];
  /** 캐시를 우회해 지금의 온톨로지를 읽는다(마무리 맞추기). */
  refetchOntology: ReconcileDeps['refetchOntology'];
  /** 지금의 매핑 — 없어졌으면 null. 확인을 못 한 것은 던진다(정리 failed). */
  readMapping: NonNullable<ProjectTableDeps['cleanup']>['readMapping'];
}

/** 투영을 멈춰야 하는지와 진행 — 채팅은 임대, 자동 반영은 취소 표시와 progress 를 잇는다. */
export interface TableProjectionGuard {
  /** 그래프 쓰기·병합 표 읽기·온톨로지 재조회 직전과 맞추기·정리 묶음 사이 — 멈춰야 하면 던진다. */
  assertActive(): void;
  /** 지우기 직전 — 거부하면 지우지 않는다. */
  beforeDelete(): void | Promise<void>;
  /** 진행했다 — rows 는 그래프에 반영을 마친 행 수(확인 읽기·맞추기 묶음·정리 조회와 묶음은 0). */
  progressed(rows?: number): void;
}

/**
 * 적재·투영 마무리 맞추기(WD-1657) 의존성. 맞추기는 테넌트 경계를 통과한 id 로만 한다.
 * guard(선택, 표 투영 — WD-1833): 맞추기 전에 assertActive 로 확인하고 묶음마다 onBatch 를 부른다.
 * 앞 단계의 취소 오류는 failed 로 삼켜지므로, 뒤 단계가 다시 확인해야 그래프에 더 쓰지 않는다.
 */
export function reconcileDepsFor(
  ontologyId: VerifiedOntologyId, refetchOntology: () => Promise<Ontology>,
  guard?: { assertActive(): void; onBatch(): void },
): ReconcileDeps {
  return {
    refetchOntology,
    reconcile: async (keys, cur) => {
      guard?.assertActive();
      return reconcileIngestedNodes(ontologyId, keys, cur, guard?.onBatch);
    },
    reconcileEdges: async (edges, cur) => {
      guard?.assertActive();
      return reconcileIngestedEdges(ontologyId, edges, cur, guard?.onBatch);
    },
  };
}

/**
 * 표 투영 의존성 — 정정값 이름 옮기기(WD-1912)·적재·마무리 맞추기·병합한 이름 돌려 쓰기·사라진 것 정리(WD-1832, 앞 온톨로지 포함 WD-1880)를 검증된 온톨로지와 이 데이터셋으로 묶는다.
 * 쓰기 전 확인과 진행 알림(guard)을 여기 한 곳에서 감싼다 — 두 호출부가 따로 감싸면 한쪽에서 빠뜨린다.
 */
export function tableProjectionDeps(
  ontologyId: VerifiedOntologyId, datasetId: number, io: TableProjectionIo, guard: TableProjectionGuard,
  /** 이 데이터셋이 그래프에 썼던 온톨로지 전부(api 가 준 graphOntologyIds, WD-1880) — 지금 것을 뺀 나머지에서도 정리한다. */
  graphOntologyIds?: readonly number[],
) {
  // 표를 끝까지 한 번 읽었는가 — 그 뒤의 행 쪽은 확인 읽기라 진행으로 친다(첫 읽기의 진행은 쪽을 다 쓴 때 알린다).
  let firstReadDone = false;
  // 맞추기 묶음·정리 조회·정리 묶음 하나를 마쳤다 — 던지면 다음 것을 조회하거나 쓰지 않는다.
  const onBatch = () => {
    guard.progressed();
    guard.assertActive();
  };
  // 지우기는 어느 온톨로지든 직전에 확인한다.
  const removeFrom = async (target: VerifiedOntologyId, stale: StaleItems) => {
    await guard.beforeDelete();
    return removeStale(target, datasetId, stale, undefined, onBatch);
  };
  return {
    fetchRows: async (id, page, size) => {
      const data = await io.fetchRows(id, page, size);
      if (firstReadDone) guard.progressed();
      else if (page + 1 >= data.totalPages) firstReadDone = true;
      return data;
    },
    load: async (...args: Parameters<typeof loadTableGraph>) => { guard.assertActive(); return loadTableGraph(...args); },
    // 멈춘 뒤에는 오류 경로의 맞추기도 그래프에 쓰지 않게 재조회에서 막는다.
    reconcile: reconcileDepsFor(
      ontologyId, async () => { guard.assertActive(); return io.refetchOntology(); },
      { assertActive: () => guard.assertActive(), onBatch },
    ),
    loadRedirects: async () => { guard.assertActive(); return loadMergeRedirects(ontologyId); },
    moveRenamedCorrections: async (ontology) => {
      guard.assertActive();
      await moveRenamedCorrections(ontologyId, ontology, onBatch);
    },
    cleanup: {
      findStale: (written, unwritten, propertyNames) =>
        findStale(ontologyId, datasetId, written, unwritten, undefined, onBatch, propertyNames),
      removeStale: (stale) => removeFrom(ontologyId, stale),
      readMapping: io.readMapping,
      assertActive: () => guard.assertActive(),
      // 이번에 쓴 것이 없으므로 이 데이터셋 출처 전부가 후보다. 속성은 비우지 않는다(다른 출처의 노드는 출처만 뺀다).
      previous: previousOntologyIds(graphOntologyIds, ontologyId).map((previousId) => ({
        findStale: () => findStale(
          previousId, datasetId, { nodeKeys: new Set(), edgeIds: new Set() }, [], undefined, onBatch,
        ),
        removeStale: (stale: StaleItems) => removeFrom(previousId, stale),
      })),
    },
    onPageProjected: (rows) => guard.progressed(rows),
  } satisfies ProjectTableDeps;
}
