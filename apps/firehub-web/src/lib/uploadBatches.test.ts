import { describe, expect, it } from 'vitest';

import type { UploadResult } from '../hooks/queries/useObjects';
import {
  dismissRejected,
  isAnyUploading,
  replaceableBatchIds,
  settleBatch,
  startBatch,
  summarizeFolder,
  type UploadsByFolder,
} from './uploadBatches';
import type { UploadItem } from './uploadTree';

const item = (path: string): UploadItem => ({ file: new File(['x'], path), path });

/** 서버 응답까지 받은 묶음의 결과 — 실패·거부를 뺀 나머지가 성공이다. */
function result(
  items: UploadItem[],
  failedItems: UploadItem[] = [],
  rejectedItems: UploadResult['rejectedItems'] = [],
): UploadResult {
  return {
    total: items.length,
    succeeded: items.length - failedItems.length - rejectedItems.length,
    failedItems,
    rejectedItems,
  };
}

/** 기본값: 루트 폴더에서 지금 끝나 있는 결과를 보고 새로 올린 묶음. */
function start(
  state: UploadsByFolder,
  id: number,
  items: UploadItem[],
  opts: { folderPath?: string; append?: boolean; replaces?: readonly number[] } = {},
) {
  const folderPath = opts.folderPath ?? '';
  return startBatch(state, {
    id,
    items,
    folderPath,
    append: opts.append ?? false,
    replaces: opts.replaces ?? replaceableBatchIds(state, folderPath),
  });
}

const empty: UploadsByFolder = new Map();
const a = item('a.txt');
const b = item('b.txt');

describe('uploadBatches', () => {
  it('묶음 하나의 부분 실패는 그 결과 그대로다', () => {
    let s = start(empty, 1, [a, b]);
    s = settleBatch(s, '', 1, result([a, b], [a]));

    expect(summarizeFolder(s, '')).toEqual({
      failure: { total: 2, failed: 1, retryItems: [a] },
      requestFailed: false,
      rejected: [],
    });
    expect(empty.size).toBe(0);
  });

  it('겹친 묶음 중 앞 것이 나중에 실패해도 합쳐 센다', () => {
    let s = start(empty, 1, [a]);
    s = start(s, 2, [b]);
    s = settleBatch(s, '', 2, result([b]));
    expect(summarizeFolder(s, '').failure).toBeNull();

    s = settleBatch(s, '', 1, result([a], [a]));
    expect(summarizeFolder(s, '').failure).toEqual({ total: 2, failed: 1, retryItems: [a] });
  });

  it('뒤 묶음이 도는 중에도 끝난 실패는 보이고, 재시도 항목은 다 끝난 뒤에 준다', () => {
    let s = start(empty, 1, [a]);
    s = start(s, 2, [b]);
    s = settleBatch(s, '', 1, result([a], [a]));
    expect(summarizeFolder(s, '').failure).toEqual({ total: 1, failed: 1, retryItems: [] });

    s = settleBatch(s, '', 2, result([b]));
    expect(summarizeFolder(s, '').failure).toEqual({ total: 2, failed: 1, retryItems: [a] });
  });

  it('같은 경로를 뒤에 다시 올려 올라갔으면 실패로 세지 않는다', () => {
    const newer = item('a.txt');
    let s = start(empty, 1, [a, b]);
    s = start(s, 2, [newer]);
    s = settleBatch(s, '', 1, result([a, b], [a, b]));
    s = settleBatch(s, '', 2, result([newer]));

    expect(summarizeFolder(s, '').failure).toEqual({ total: 3, failed: 1, retryItems: [b] });
  });

  it('같은 경로가 앞뒤 모두 실패하면 새 파일만 재시도한다', () => {
    const newer = item('a.txt');
    let s = start(empty, 1, [a]);
    s = start(s, 2, [newer]);
    s = settleBatch(s, '', 1, result([a], [a]));
    s = settleBatch(s, '', 2, result([newer], [newer]));

    const failure = summarizeFolder(s, '').failure;
    expect(failure).toMatchObject({ total: 2, failed: 2 });
    expect(failure?.retryItems).toHaveLength(1);
    expect(failure?.retryItems[0]).toBe(newer);
  });

  it('루트에서 실패한 파일을 하위 폴더에서 다시 올렸으면, 그 폴더에서 또 올린 뒤에도 재시도로 덮지 않는다', () => {
    const inDocs = item('docs/a.txt');
    let s = start(empty, 1, [inDocs, b]);
    s = settleBatch(s, '', 1, result([inDocs, b], [inDocs, b]));
    const newer = item('a.txt');
    s = start(s, 2, [newer], { folderPath: 'docs' });
    s = settleBatch(s, 'docs', 2, result([newer]));
    // docs 의 새 업로드가 2번 묶음을 대신해도, 2번이 docs/a.txt 를 올렸다는 것은 잊지 않는다
    s = start(s, 3, [item('c.txt')], { folderPath: 'docs' });
    s = settleBatch(s, 'docs', 3, result([item('c.txt')]));

    expect(summarizeFolder(s, '').failure).toEqual({ total: 2, failed: 1, retryItems: [b] });
  });

  it('뒤 업로드도 실패한 채 새 업로드로 물러났으면, 재시도할 곳이 없어지지 않게 앞 폴더에서 재시도한다', () => {
    const inDocs = item('docs/a.txt');
    let s = start(empty, 1, [inDocs]);
    s = settleBatch(s, '', 1, result([inDocs], [inDocs]));
    const newer = item('a.txt');
    s = start(s, 2, [newer], { folderPath: 'docs' });
    // 도는 중이거나 docs 에서 재시도할 수 있는 동안에는 루트에서 뺀다
    expect(summarizeFolder(s, '').failure).toEqual({ total: 1, failed: 1, retryItems: [] });
    s = settleBatch(s, 'docs', 2, result([newer], [newer]));
    expect(summarizeFolder(s, '').failure).toEqual({ total: 1, failed: 1, retryItems: [] });
    expect(summarizeFolder(s, 'docs').failure?.retryItems).toEqual([newer]);

    const c = item('c.txt');
    s = start(s, 3, [c], { folderPath: 'docs' });
    s = settleBatch(s, 'docs', 3, result([c]));
    expect(summarizeFolder(s, 'docs').failure).toBeNull();
    expect(summarizeFolder(s, '').failure).toEqual({ total: 1, failed: 1, retryItems: [inDocs] });
  });

  it('발급 요청째 실패는 모든 파일을 실패로 세고, 성공한 묶음이 없으면 requestFailed 도 켠다', () => {
    const alone = settleBatch(start(empty, 1, [a, b]), '', 1, null);
    expect(summarizeFolder(alone, '')).toEqual({
      failure: { total: 2, failed: 2, retryItems: [a, b] },
      requestFailed: true,
      rejected: [],
    });

    const c = item('c.txt');
    let s = start(empty, 1, [a, b]);
    s = start(s, 2, [c]);
    s = settleBatch(s, '', 1, null);
    s = settleBatch(s, '', 2, result([c]));
    expect(summarizeFolder(s, '')).toEqual({
      failure: { total: 3, failed: 2, retryItems: [a, b] },
      requestFailed: false,
      rejected: [],
    });
  });

  it('겹친 묶음이 모두 발급 요청째 실패하면 requestFailed 를 켠다', () => {
    let s = start(empty, 1, [a]);
    s = start(s, 2, [b]);
    s = settleBatch(s, '', 1, null);
    expect(summarizeFolder(s, '').requestFailed).toBe(false);
    s = settleBatch(s, '', 2, null);
    expect(summarizeFolder(s, '')).toMatchObject({ failure: { total: 2, failed: 2 }, requestFailed: true });
  });

  it('발급 요청째 실패한 파일을 다른 폴더에서 올렸으면 requestFailed 를 끈다', () => {
    let s = settleBatch(start(empty, 1, [item('docs/a.txt')]), '', 1, null);
    const newer = item('a.txt');
    s = start(s, 2, [newer], { folderPath: 'docs' });
    s = settleBatch(s, 'docs', 2, result([newer]));

    expect(summarizeFolder(s, '')).toMatchObject({ failure: null, requestFailed: false });
  });

  it('도는 것이 없고 보고 있던 폴더에서 새로 시작하면 지난 실패·거부를 비운다', () => {
    let s = start(empty, 1, [a, b]);
    s = settleBatch(s, '', 1, result([a, b], [a], [{ item: b, reason: '거부' }]));
    s = start(s, 2, [item('c.txt')]);

    expect(summarizeFolder(s, '').rejected).toEqual([]);
    s = settleBatch(s, '', 2, result([item('c.txt')]));
    expect(summarizeFolder(s, '').failure).toBeNull();
  });

  it('append 면 거부 목록은 남는다', () => {
    const rejected = [{ item: b, reason: '거부' }];
    let s = start(empty, 1, [a, b]);
    s = settleBatch(s, '', 1, result([a, b], [a], rejected));
    s = start(s, 2, [a], { append: true });

    expect(summarizeFolder(s, '').rejected).toEqual(rejected);
    s = settleBatch(s, '', 2, result([a]));
    expect(summarizeFolder(s, '').failure).toBeNull();

    expect(summarizeFolder(dismissRejected(s, ''), '').rejected).toEqual([]);
    expect(summarizeFolder(s, '').rejected).toEqual(rejected);
  });

  it('파일을 놓은 뒤에 생긴 실패는 그 업로드가 지우지 않는다', () => {
    let s = start(empty, 1, [a]);
    const atDrop = replaceableBatchIds(s, '');
    s = settleBatch(s, '', 1, result([a], [a]));
    s = start(s, 2, [b], { replaces: atDrop });
    s = settleBatch(s, '', 2, result([b]));

    expect(summarizeFolder(s, '').failure).toEqual({ total: 2, failed: 1, retryItems: [a] });
  });

  it('파일을 놓을 때 이미 본 실패만 지우고, 그 뒤에 생긴 묶음은 남긴다', () => {
    const c = item('c.txt');
    let s = start(empty, 1, [a]);
    s = settleBatch(s, '', 1, result([a], [a]));
    const atDrop = replaceableBatchIds(s, '');
    s = start(s, 2, [b], { replaces: [] });
    s = settleBatch(s, '', 2, result([b], [b]));
    s = start(s, 3, [c], { replaces: atDrop });
    s = settleBatch(s, '', 3, result([c]));

    expect(summarizeFolder(s, '').failure).toEqual({ total: 2, failed: 1, retryItems: [b] });
  });

  it('replaceableBatchIds 는 도는 묶음이 있으면 비고, 다 끝났으면 그 폴더의 모든 묶음이다', () => {
    expect(replaceableBatchIds(empty, '')).toEqual([]);
    let s = start(empty, 1, [a]);
    s = start(s, 2, [b]);
    s = settleBatch(s, '', 1, result([a], [a]));
    expect(replaceableBatchIds(s, '')).toEqual([]);

    s = settleBatch(s, '', 2, null);
    expect(replaceableBatchIds(s, '')).toEqual([1, 2]);
    expect(replaceableBatchIds(s, 'docs/')).toEqual([]);
  });

  it('다른 폴더에서 시작해도 이 폴더의 실패·거부는 남는다', () => {
    let s = start(empty, 1, [a, b]);
    s = settleBatch(s, '', 1, result([a, b], [a], [{ item: b, reason: '거부' }]));
    const before = summarizeFolder(s, '');
    s = start(s, 2, [item('c.txt')], { folderPath: 'docs/' });

    expect(summarizeFolder(s, '')).toEqual(before);
  });

  it('겹친 묶음의 거부 파일은 모두 남고 같은 경로는 새 이유로 바뀐다', () => {
    let s = start(empty, 1, [a]);
    s = start(s, 2, [a, b]);
    s = settleBatch(s, '', 1, result([a], [], [{ item: a, reason: '옛 이유' }]));
    s = settleBatch(
      s,
      '',
      2,
      result([a, b], [], [
        { item: a, reason: '새 이유' },
        { item: b, reason: '거부' },
      ]),
    );

    expect(summarizeFolder(s, '').rejected).toEqual([
      { item: a, reason: '새 이유' },
      { item: b, reason: '거부' },
    ]);
  });

  it('모르는 id 의 결과는 상태를 바꾸지 않는다', () => {
    const s = start(empty, 1, [a]);

    expect(settleBatch(s, '', 9, null)).toBe(s);
    expect(settleBatch(s, 'docs/', 1, null)).toBe(s);
  });

  it('isAnyUploading 은 어느 폴더든 도는 묶음이 있으면 참이다', () => {
    expect(isAnyUploading(empty)).toBe(false);
    let s = start(empty, 1, [a]);
    s = start(s, 2, [b], { folderPath: 'docs/' });
    s = settleBatch(s, '', 1, result([a]));
    expect(isAnyUploading(s)).toBe(true);

    s = settleBatch(s, 'docs/', 2, null);
    expect(isAnyUploading(s)).toBe(false);
  });
});
