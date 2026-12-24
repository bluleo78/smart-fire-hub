/**
 * 폴더별 업로드 묶음 상태 (WD-1905).
 * 업로드를 겹쳐 올리면 뮤테이션은 마지막 호출의 결과만 들고 있어 앞 묶음의 실패가 사라진다. 그래서 묶음을 폴더별로
 * 따로 쌓아 두고, 배너·거부 목록·재시도는 여기서 합쳐 계산한다. 모든 함수는 입력 상태를 바꾸지 않는다.
 */
import type { UploadResult } from '../hooks/queries/useObjects';
import type { UploadItem } from './uploadTree';

/** 업로드 한 번(파일 놓기·선택·재시도)의 상태. error 는 업로드 URL 발급 요청째 실패한 것이다. */
export interface UploadBatch {
  id: number;
  items: UploadItem[];
  status: 'pending' | 'done' | 'error';
  /** 끝난 묶음의 결과 — error 도 「전부 실패」 결과를 가져, 합치는 쪽이 따로 가리지 않는다. */
  result?: UploadResult;
  /**
   * 새 업로드가 대신해 화면에서 물러난 묶음. 지우지 않고 남기는 까닭: 다른 폴더(예: 루트)의 재시도가 이 묶음이
   * 이미 올린 파일을 옛 파일로 덮지 않는지 봐야 한다.
   */
  replaced?: boolean;
}

/** 폴더 하나의 업로드 — 시작한 순서의 묶음들과 서버가 거부한 파일 목록. */
export interface FolderUploads {
  batches: UploadBatch[];
  rejected: UploadResult['rejectedItems'];
}

export type UploadsByFolder = ReadonlyMap<string, FolderUploads>; // 키 = 폴더 경로('' = 루트)

const hasPending = (batches: UploadBatch[]) => batches.some((batch) => batch.status === 'pending');

/** 화면에 결과를 보일 묶음 — 새 업로드가 대신한 것은 뺀다. */
const liveBatches = (state: UploadsByFolder, folderPath: string) =>
  (state.get(folderPath)?.batches ?? []).filter((batch) => !batch.replaced);

/** 그 폴더 값만 바꾼 새 Map 을 돌려준다. */
function withFolder(state: UploadsByFolder, folderPath: string, folder: FolderUploads): UploadsByFolder {
  return new Map(state).set(folderPath, folder);
}

/**
 * 새 업로드가 대신해도 되는 묶음의 id — 파일을 놓거나 고른 순간의 상태로 부른다. 그 폴더가 다 끝나 있으면
 * 사용자가 결과를 본 것이라 모든 묶음이고, 도는 묶음이 있으면 겹친 업로드라 없다.
 */
export function replaceableBatchIds(state: UploadsByFolder, folderPath: string): number[] {
  const batches = liveBatches(state, folderPath);
  if (hasPending(batches)) return [];
  return batches.map((batch) => batch.id);
}

/**
 * 새 묶음을 시작한다. replaces 에 든 묶음(replaceableBatchIds)만 물러나게 하고 나머지 뒤에 붙인다 — 놓은 뒤에 생겨
 * 사용자가 못 본 실패를 잃지 않기 위해서다.
 * 남는 묶음이 없으면 거부 목록도 비운다. 단 append(재시도)는 남긴다 — 재시도가 거부 파일을 다시 올리지 않기 때문이다.
 */
export function startBatch(
  state: UploadsByFolder,
  b: { id: number; folderPath: string; items: UploadItem[]; append: boolean; replaces: readonly number[] },
): UploadsByFolder {
  const prev = state.get(b.folderPath);
  const batches = (prev?.batches ?? []).map((old) => (b.replaces.includes(old.id) ? { ...old, replaced: true } : old));
  const allReplaced = batches.every((old) => old.replaced);
  const batch: UploadBatch = { id: b.id, items: b.items, status: 'pending' };
  return withFolder(state, b.folderPath, {
    batches: [...batches, batch],
    rejected: allReplaced && !b.append ? [] : (prev?.rejected ?? []),
  });
}

/** 묶음의 끝을 기록한다. result 가 null 이면 발급 요청째 실패라 그 묶음의 파일 전부를 실패로 적는다. */
export function settleBatch(
  state: UploadsByFolder,
  folderPath: string,
  id: number,
  result: UploadResult | null,
): UploadsByFolder {
  const folder = state.get(folderPath);
  const target = folder?.batches.find((batch) => batch.id === id);
  if (!folder || !target) return state;
  const settled: UploadBatch = result
    ? { ...target, status: 'done', result }
    : {
        ...target,
        status: 'error',
        result: { total: target.items.length, succeeded: 0, failedItems: target.items, rejectedItems: [] },
      };
  // 같은 경로의 거부는 새 이유 하나만 남긴다.
  const added = result?.rejectedItems ?? [];
  const addedPaths = new Set(added.map((r) => r.item.path));
  return withFolder(state, folderPath, {
    batches: folder.batches.map((batch) => (batch === target ? settled : batch)),
    rejected: [...folder.rejected.filter((r) => !addedPaths.has(r.item.path)), ...added],
  });
}

/** 거부 목록을 닫는다. */
export function dismissRejected(state: UploadsByFolder, folderPath: string): UploadsByFolder {
  const folder = state.get(folderPath);
  if (!folder) return state;
  return withFolder(state, folderPath, { ...folder, rejected: [] });
}

/** 어느 폴더든 아직 도는 묶음이 있는지. */
export function isAnyUploading(state: UploadsByFolder): boolean {
  return [...state.values()].some((folder) => hasPending(folder.batches));
}

/** 데이터셋 안의 전체 경로 — 루트에서 올린 「docs/a.txt」와 docs 폴더에서 올린 「a.txt」가 같은 파일임을 알아본다. */
const fullPath = (folderPath: string, item: UploadItem) => (folderPath ? `${folderPath}/${item.path}` : item.path);

/**
 * 어느 폴더에서든 이 묶음보다 뒤에 시작한 업로드가 맡은 전체 경로(covered)와, 그중 올라간 것(uploaded).
 * 물러난(replaced) 묶음이 못 올린 파일은 맡은 것으로 치지 않는다 — 그 폴더에서도 재시도할 수 없어, 여기서까지 빼면
 * 어느 폴더에도 재시도가 없는 파일이 된다. id 는 시작한 순서라 폴더가 달라도 앞뒤를 가릴 수 있다.
 */
function laterUploads(state: UploadsByFolder, id: number) {
  const covered = new Set<string>();
  const uploaded = new Set<string>();
  for (const [folderPath, folder] of state) {
    for (const batch of folder.batches) {
      if (batch.id <= id) continue;
      if (!batch.replaced) for (const item of batch.items) covered.add(fullPath(folderPath, item));
      if (!batch.result) continue;
      const notUploaded = new Set([...batch.result.failedItems, ...batch.result.rejectedItems.map((r) => r.item)]);
      for (const item of batch.items) if (!notUploaded.has(item)) uploaded.add(fullPath(folderPath, item));
    }
  }
  for (const path of uploaded) covered.add(path);
  return { covered, uploaded };
}

/**
 * 끝난 묶음들의 실패를 합친다 — 도는 묶음을 기다리지 않는다(그동안 앞 실패가 안 보이면 안 된다).
 * 도는 묶음이 있으면 무엇을 다시 올릴지 아직 정해지지 않아 재시도 항목은 비운다.
 * 뒤에 시작한 업로드가 같은 파일을 맡았으면 재시도에서 빼고(옛 파일이 새 파일을 덮지 않게), 그것이 올라갔으면
 * 실패로도 세지 않는다(파일이 있는데 실패라고 하지 않게).
 */
function summarizeFailure(state: UploadsByFolder, folderPath: string, batches: UploadBatch[]) {
  let total = 0;
  let failed = 0;
  const retryItems: UploadItem[] = [];
  for (const { id, result } of batches) {
    if (!result) continue;
    total += result.total;
    if (result.succeeded === result.total) continue;
    const { failedItems } = result;
    const later = laterUploads(state, id);
    failed += result.total - result.succeeded - failedItems.filter((it) => later.uploaded.has(fullPath(folderPath, it))).length;
    retryItems.push(...failedItems.filter((it) => !later.covered.has(fullPath(folderPath, it))));
  }
  if (failed === 0) return null;
  return { total, failed, retryItems: hasPending(batches) ? [] : retryItems };
}

/** 화면이 그 폴더에 그릴 것 — 합친 실패, 발급 요청 실패 여부, 거부 목록. */
export function summarizeFolder(
  state: UploadsByFolder,
  folderPath: string,
): {
  failure: { total: number; failed: number; retryItems: UploadItem[] } | null; // 끝난 묶음에 실패가 없으면 null
  requestFailed: boolean; // 보일 묶음이 모두 발급 요청째 실패했고, 아직 올라가지 않은 파일이 있음
  rejected: UploadResult['rejectedItems'];
} {
  const folder = state.get(folderPath);
  const batches = liveBatches(state, folderPath);
  const failure = summarizeFailure(state, folderPath, batches);
  // 하나도 올리지 못하고 발급 요청째 실패했으면 드롭존 문구도 바꾼다. 배너·재시도는 부분 실패와 똑같이 보인다(WD-1901).
  // failure 가 없으면 다른 폴더에서 이미 올린 것이라 실패라고 하지 않는다.
  const requestFailed = failure !== null && batches.every((batch) => batch.status === 'error');
  return {
    failure,
    requestFailed,
    rejected: folder?.rejected ?? [],
  };
}
