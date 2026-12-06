import { describe, expect, it } from 'vitest';

import { clearChangedConfigErrors } from './configErrors';

// 트리거 대화상자 config 검증 오류 정리 — 바뀐 칸의 오류만 지운다 (WD-1232)
describe('clearChangedConfigErrors', () => {
  it('폴링 간격만 바뀌면 폴링 오류만 지우고 데이터셋 오류는 남긴다', () => {
    const errors = { datasetIds: 'x', pollingIntervalSeconds: 'y' };
    const prev = { datasetIds: [], pollingIntervalSeconds: 10 };
    const next = { datasetIds: [], pollingIntervalSeconds: 61 };
    expect(clearChangedConfigErrors(errors, prev, next)).toEqual({ datasetIds: 'x' });
  });

  it('datasetIds 가 같은 내용의 새 배열이면 오류를 유지한다', () => {
    const errors = { datasetIds: 'x' };
    const result = clearChangedConfigErrors(errors, { datasetIds: [1, 2] }, { datasetIds: [1, 2] });
    expect(result).toEqual({ datasetIds: 'x' });
  });

  it('datasetIds 가 바뀌면 그 칸 오류를 지운다', () => {
    const errors = { datasetIds: 'x', pollingIntervalSeconds: 'y' };
    const result = clearChangedConfigErrors(errors, { datasetIds: [] }, { datasetIds: [3] });
    expect(result).toEqual({ pollingIntervalSeconds: 'y' });
  });

  it('name 오류는 어떤 변경에도 유지한다', () => {
    const errors = { name: '이름 필요', datasetIds: 'x' };
    const result = clearChangedConfigErrors(errors, { name: 'a', datasetIds: [] }, { name: 'b', datasetIds: [1] });
    expect(result).toEqual({ name: '이름 필요' });
  });

  it('바뀐 오류 키가 없으면 같은 참조를 돌려준다', () => {
    const errors = { datasetIds: 'x' };
    const result = clearChangedConfigErrors(errors, { a: 1, datasetIds: [] }, { a: 2, datasetIds: [] });
    expect(result).toBe(errors);
  });
});
