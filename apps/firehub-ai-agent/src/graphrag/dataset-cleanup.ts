// 삭제한 표 데이터셋이 그래프에 남긴 것을 지운다(WD-2041). api 워커가 내부 끝점으로 부른다.
// 「쓴 것 없음」으로 찾아 지우므로(WD-1880 과 같은 함수) 다른 출처가 함께 쓰는 노드·관계는 남는다.
// 같은 정리를 다시 해도 안전하다 — 실패하거나 남은 것이 있으면 api 가 나중에 다시 부른다.
import { ontologyIdsFromSystem } from './ontology-source.js';
import { removeTableSourcedProperties } from './property-cleanup.js';
import { findStale, removeStale, type WrittenItems } from './table-cleanup.js';
import { causeForLog, datasetKey, tableProjectionRuns } from './table-projection-run.js';
import type { VerifiedOntologyId } from './verified-ontology-id.js';

/** 온톨로지 하나의 정리 결과 — clean 은 이 데이터셋 출처의 노드·관계가 하나도 남지 않았다는 확인이다. */
export interface DatasetCleanupResult { ontologyId: number; clean: boolean }

/** 삭제한 데이터셋은 이번에 쓴 것이 없다. */
const NOTHING_WRITTEN: WrittenItems = { nodeKeys: new Set(), edgeIds: new Set() };

/**
 * 온톨로지 하나를 정리하고, 다시 찾아 남은 것이 없는지 확인한다.
 * 지운 표의 내용이 남았는지 가릴 수 없는 노드는 출처를 떼지 않는다 — 그래야 clean 이 되지 않아 일반 사용자에게 계속 막힌다(fail-closed).
 * 이 판단은 removeStale 이 노드를 잠근 뒤에 한다 — 미리 찾아 두면 그 뒤에 끼어든 반영·병합이 남긴 것을 놓친 채 열린다.
 */
async function cleanupOntology(
  ontologyId: VerifiedOntologyId, datasetId: number, otherDeletedIds: readonly number[],
): Promise<boolean> {
  const stale = await findStale(ontologyId, datasetId, NOTHING_WRITTEN);
  const removed = await removeStale(ontologyId, datasetId, stale, undefined, undefined, otherDeletedIds);
  await removeTableSourcedProperties(ontologyId, datasetId);
  // 다른 출처의 관계가 붙어 남긴 노드나 그사이 병합으로 건너뛴 것이 있으면 여기서 다시 나온다.
  const left = await findStale(ontologyId, datasetId, NOTHING_WRITTEN);
  const clean = left.nodes.length === 0 && left.edges.length === 0;
  if (!clean) {
    // 끝나지 않는 정리는 예외가 없어 여기서 남기지 않으면 아무 데도 보이지 않는다. key·이름에는 행 값이 섞일 수 있어 수만 남긴다.
    console.warn(
      `[dataset-cleanup] 정리 미완료(datasetId=${datasetId}, ontologyId=${ontologyId}): 남은 노드=${left.nodes.length}, `
        + `남은 간선=${left.edges.length}, nodesKept=${removed.nodesKept}, mergeSkipped=${removed.mergeSkipped ?? 0}, `
        + `출처를 가릴 수 없는 노드=${removed.nodesHeld ?? 0}`,
    );
  }
  return clean;
}

/** 지금 도는 정리(datasetKey 로 찾는다). */
const running = new Map<string, Promise<DatasetCleanupResult[]>>();

/**
 * 삭제한 데이터셋을 정리한다. 같은 데이터셋의 정리가 돌고 있으면 새로 시작하지 않고 그 결과를 함께 기다린다 —
 * api 는 30초 만에 끊고 나중에 다시 부르는데, 큰 그래프에서 정리 둘이 겹쳐 같은 노드의 락을 다투지 않게.
 * deletedDatasetIds 는 함께 삭제돼 정리를 기다리는 다른 데이터셋이다 — 서로를 살아 있는 출처로 보아 둘 다 끝나지 않는 일을 막는다.
 */
export function cleanupDeletedDataset(
  tenantId: number, datasetId: number, ontologyIds: readonly number[], deletedDatasetIds: readonly number[] = [],
): Promise<DatasetCleanupResult[]> {
  const key = datasetKey(tenantId, datasetId);
  const joined = running.get(key);
  if (joined) return joined;
  const started = cleanupAll(tenantId, datasetId, ontologyIds, deletedDatasetIds).finally(() => running.delete(key));
  running.set(key, started);
  return started;
}

/**
 * 데이터셋의 자동 실행을 멈춘 뒤 온톨로지를 차례로 정리한다. 한 온톨로지의 실패는 그 온톨로지만 clean=false 로 하고 이어 한다.
 * ontologyIds 는 api 가 RLS 로 읽은 출처 목록이어야 한다(ontologyIdsFromSystem).
 */
async function cleanupAll(
  tenantId: number, datasetId: number, ontologyIds: readonly number[], deletedDatasetIds: readonly number[],
): Promise<DatasetCleanupResult[]> {
  // 멈추지 않으면 돌던 실행이 정리 뒤에 노드를 되살릴 수 있다.
  await tableProjectionRuns.stopDataset(tenantId, datasetId);
  const results: DatasetCleanupResult[] = [];
  for (const ontologyId of ontologyIdsFromSystem(ontologyIds)) {
    let clean = false;
    try {
      clean = await cleanupOntology(ontologyId, datasetId, deletedDatasetIds);
    } catch (err) {
      // 오류 메시지에는 행 값이 섞일 수 있어 종류·코드·위치만 남긴다.
      console.warn(`[dataset-cleanup] 정리 실패(datasetId=${datasetId}, ontologyId=${ontologyId}): ${causeForLog(err)}`);
    }
    results.push({ ontologyId, clean });
  }
  return results;
}
