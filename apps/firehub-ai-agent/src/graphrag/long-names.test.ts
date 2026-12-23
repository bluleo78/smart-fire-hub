// 긴 이름 건너뛰기 도우미 단위 테스트(WD-1726).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createLongNameSkips, dropLongNames, skippedLongNamesPart, warnLongNameSkips } from './long-names.js';
import type { ResolvedGraph } from './resolver.js';

const ent = (key: string, name: string) => ({ key, type: 'Cause', name });
const rel = (subjectKey: string, objectKey: string) => ({ subjectKey, type: 'CAUSED_BY', objectKey });

describe('dropLongNames', () => {
  // 단언이 실패해도 console spy 가 다음 테스트로 새지 않게 되돌린다.
  afterEach(() => vi.restoreAllMocks());

  it('500자는 남기고 501자는 뺀다', () => {
    const g = dropLongNames(
      { entities: [ent('1:ok', '가'.repeat(500)), ent('1:long', '가'.repeat(501))], relations: [] },
      createLongNameSkips(),
    );
    expect(g.entities.map((e) => e.key)).toEqual(['1:ok']);
  });

  it('원문이 500자를 넘어도 공백을 접어 500자면 남긴다', () => {
    const name = `  ${'가'.repeat(249)}     ${'나'.repeat(250)}  `;
    const g = dropLongNames({ entities: [ent('1:a', name)], relations: [] }, createLongNameSkips());
    expect(g.entities).toHaveLength(1);
  });

  it('빠진 엔티티가 주어든 목적어든 관계를 빼고 나머지 관계는 남긴다', () => {
    const graph: ResolvedGraph = {
      entities: [ent('1:a', 'a'), ent('1:b', 'b'), ent('1:long', '가'.repeat(501))],
      relations: [rel('1:long', '1:a'), rel('1:a', '1:long'), rel('1:a', '1:b')],
    };
    const skips = createLongNameSkips();
    expect(dropLongNames(graph, skips).relations).toEqual([rel('1:a', '1:b')]);
    expect(skippedLongNamesPart(skips)).toEqual({ skippedLongNames: { entities: 1, relations: 2 } });
  });

  it('같은 skips 로 두 번 불러도 한 번으로 센다', () => {
    const graph: ResolvedGraph = {
      entities: [ent('1:a', 'a'), ent('1:long', '가'.repeat(501))],
      relations: [rel('1:a', '1:long')],
    };
    const skips = createLongNameSkips();
    dropLongNames(graph, skips);
    dropLongNames(graph, skips);
    expect(skippedLongNamesPart(skips)).toEqual({ skippedLongNames: { entities: 1, relations: 1 } });
  });

  it('건너뛴 것이 없으면 요약 조각이 비고 경고가 없으며, 있으면 이름 없는 경고 1회', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const skips = createLongNameSkips();
    dropLongNames({ entities: [ent('1:a', 'a')], relations: [] }, skips);
    warnLongNameSkips(skips, 'ingest');
    expect(skippedLongNamesPart(skips)).toEqual({});
    expect(warn).not.toHaveBeenCalled();

    const long = '가'.repeat(501);
    dropLongNames({ entities: [ent(`1:${long}`, long)], relations: [] }, skips);
    warnLongNameSkips(skips, 'ingest');
    expect(warn.mock.calls).toEqual([
      ['[ingest] 이름이 500자를 넘는 엔티티 1개와 그 관계 0개를 적재하지 않고 건너뛰었습니다.'],
    ]);
  });
});
