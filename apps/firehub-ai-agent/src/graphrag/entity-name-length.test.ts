// WD-1724: 500자를 넘는 엔티티 이름의 검수 항목 승인은 적재 전에 사유가 담긴 EntityNameTooLongError(→ 409)로 거절돼야 한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VerifiedOntologyId } from './verified-ontology-id.js';

const runMock = vi.fn();
const closeMock = vi.fn().mockResolvedValue(undefined);
vi.mock('./neo4j-client.js', () => ({ getSession: () => ({
  run: runMock, executeWrite: (work: (tx: unknown) => unknown) => work({ run: runMock }), close: closeMock,
}) }));

import { addEntity } from './entity-add.js';
import { assertEntityNameLength, EntityNameTooLongError, GraphMutationRejectedError } from './graph-mutation-guard.js';
import { CORE_ONTOLOGY } from './ontology.js';

const ONTOLOGY_ID = 9 as VerifiedOntologyId;

describe('긴 엔티티 이름 거절 (WD-1724)', () => {
  beforeEach(() => {
    runMock.mockReset();
    closeMock.mockClear();
  });

  it('500자는 통과한다', () => {
    expect(() => assertEntityNameLength('가'.repeat(500))).not.toThrow();
  });

  it('501자는 409 계열로 거절하고 사유에 길이만 싣는다', () => {
    const err = (() => {
      try {
        assertEntityNameLength('가'.repeat(501));
      } catch (e) {
        return e;
      }
    })();
    // 라우트가 409 로 매핑하는 상위 타입이어야 한다.
    expect(err).toBeInstanceOf(GraphMutationRejectedError);
    // 전체 문구를 대조해 긴 이름이 토스트에 실리지 않음을 함께 확인한다.
    expect((err as Error).message).toBe('엔티티 이름이 너무 깁니다(501자, 최대 500자). 항목을 거부해 주세요.');
  });

  it('addEntity: 501자 이름이면 그래프를 건드리기 전에 거절한다', async () => {
    await expect(
      addEntity(CORE_ONTOLOGY, ONTOLOGY_ID, {
        entityType: 'Building', name: '가'.repeat(501), sourceChunkIds: [], datasetId: 1, relations: [],
      }),
    ).rejects.toThrow(EntityNameTooLongError);
    expect(runMock).not.toHaveBeenCalled();
  });

  it('addEntity: 원문은 상한을 넘어도 공백을 접은 이름이 500자면 적재한다', async () => {
    const name = `${'가'.repeat(250)}${' '.repeat(50)}${'나'.repeat(249)}`; // 원문 549자 → 접으면 500자
    const stored = `${'가'.repeat(250)} ${'나'.repeat(249)}`;
    // 첫 질의는 병합 표 읽기다(WD-1909).
    runMock.mockResolvedValueOnce({ records: [] });
    runMock.mockResolvedValue({ records: [{ get: (k: string) => (k === 'gone' ? 0 : stored) }] });

    await expect(
      addEntity(CORE_ONTOLOGY, ONTOLOGY_ID, { entityType: 'Building', name, sourceChunkIds: [], datasetId: 1, relations: [] }),
    ).resolves.toEqual({ mergedIntoName: null, skippedRelations: 0 });
    expect(runMock.mock.calls[1][1]).toMatchObject({ alias: stored });
  });
});
