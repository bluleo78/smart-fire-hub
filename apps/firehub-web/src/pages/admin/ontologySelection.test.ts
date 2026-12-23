import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  detectDeletedOntology,
  lastOntologyStorageKey,
  liveOntologyAddress,
  ONTOLOGY_QUERY_KEY,
  parseOntologyId,
  readLastOntologyId,
  resolveOntologyId,
  withOntology,
  writeLastOntologyId,
} from './ontologySelection';

describe('ontologySelection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('쿼리 이름은 ontology', () => {
    expect(ONTOLOGY_QUERY_KEY).toBe('ontology');
  });

  describe('parseOntologyId', () => {
    it('양의 정수 문자열만 숫자로 바꾼다', () => {
      expect(parseOntologyId('12')).toBe(12);
    });
    it.each(['', 'abc', '-5', '1.5', '0', null, undefined])('%s 는 null', (raw) => {
      expect(parseOntologyId(raw as string | null | undefined)).toBeNull();
    });
  });

  describe('lastOntologyStorageKey', () => {
    it('사용자·테넌트별 키를 만든다', () => {
      expect(lastOntologyStorageKey(1, 2)).toBe('ontology-explore:last:1:2');
    });
    it('하나라도 없으면 null', () => {
      expect(lastOntologyStorageKey(null, 2)).toBeNull();
      expect(lastOntologyStorageKey(1, undefined)).toBeNull();
    });
  });

  describe('read/writeLastOntologyId', () => {
    const key = 'ontology-explore:last:1:2';
    it('저장한 값을 다시 읽는다', () => {
      writeLastOntologyId(key, 7);
      expect(readLastOntologyId(key)).toBe(7);
    });
    it('키가 null 이면 읽지도 쓰지도 않는다', () => {
      writeLastOntologyId(null, 7);
      expect(localStorage.length).toBe(0);
      expect(readLastOntologyId(null)).toBeNull();
    });
    it('id 가 null 이면 항목을 지운다', () => {
      writeLastOntologyId(key, 7);
      writeLastOntologyId(key, null);
      expect(localStorage.getItem(key)).toBeNull();
    });
    it('값이 숫자가 아니면 null', () => {
      localStorage.setItem(key, 'abc');
      expect(readLastOntologyId(key)).toBeNull();
    });
    it('읽기 오류는 무시한다', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      expect(readLastOntologyId(key)).toBeNull();
    });
    it('쓰기 오류는 무시한다', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      expect(() => writeLastOntologyId(key, 3)).not.toThrow();
    });
  });

  describe('resolveOntologyId', () => {
    const list = [{ id: 1 }, { id: 2 }, { id: 3 }];
    it('목록에 있는 주소 id 가 우선', () => {
      expect(resolveOntologyId(list, 2, 3)).toBe(2);
    });
    it('주소 id 가 없으면 기억값', () => {
      expect(resolveOntologyId(list, null, 3)).toBe(3);
      expect(resolveOntologyId(list, 99, 3)).toBe(3);
    });
    it('둘 다 없거나 목록이 undefined 면 null', () => {
      expect(resolveOntologyId(list, 99, 98)).toBeNull();
      expect(resolveOntologyId(list, null, null)).toBeNull();
      expect(resolveOntologyId(undefined, 1, 2)).toBeNull();
    });
  });

  // 보던 온톨로지가 믿을 수 있는 새 목록에서 빠졌는지 가르는 순수 판정(WD-1715)
  describe('detectDeletedOntology (WD-1715)', () => {
    const prev = { id: 1, domain: '화재', scope: 'k' };
    it('목록에서 사라지면 기억한 항목을 돌려준다', () => {
      expect(detectDeletedOntology(prev, [{ id: 2 }], true, 'k')).toBe(prev);
      expect(detectDeletedOntology(prev, [], true, 'k')).toBe(prev);
    });
    it('목록에 아직 있으면 null', () => {
      expect(detectDeletedOntology(prev, [{ id: 1 }, { id: 2 }], true, 'k')).toBeNull();
    });
    it('목록을 믿을 수 없으면(fresh=false) 단정하지 않는다', () => {
      expect(detectDeletedOntology(prev, [{ id: 2 }], false, 'k')).toBeNull();
    });
    it('기억이 없으면 null', () => {
      expect(detectDeletedOntology(null, [{ id: 2 }], true, 'k')).toBeNull();
    });
    it('기억 키(사용자·테넌트)가 다르면 판정하지 않는다', () => {
      expect(detectDeletedOntology(prev, [{ id: 2 }], true, 'other')).toBeNull();
    });
    it('목록이 없으면 null', () => {
      expect(detectDeletedOntology(prev, undefined, true, 'k')).toBeNull();
    });
  });

  describe('liveOntologyAddress (WD-1822)', () => {
    const rendered = { pathname: '/knowledge-graph/model', search: '?ontology=1' };

    it.each(['/knowledge-graph/explore', '/knowledge-graph/explore/'])('실제 주소 %s 는 이 화면이라 그 주소를 쓴다', (pathname) => {
      const actual = { pathname, search: '?ontology=2' };
      expect(liveOntologyAddress(rendered, actual)).toEqual(actual);
    });
    it.each(['/knowledge-graph/review', '/data/datasets'])('실제 주소 %s 는 다른 화면이라 null', (pathname) => {
      expect(liveOntologyAddress(rendered, { pathname, search: '' })).toBeNull();
    });
    it('렌더 주소와 경로가 같으면 모르는 보기여도 이 화면이다', () => {
      const actual = { pathname: '/knowledge-graph/unknown', search: '?ontology=2' };
      expect(liveOntologyAddress({ pathname: '/knowledge-graph/unknown', search: '' }, actual)).toEqual(actual);
    });
  });

  it('withOntology 는 다른 쿼리를 두고 ontology 만 바꾼다 (WD-1822)', () => {
    expect(withOntology({ pathname: '/knowledge-graph/model', search: '?x=1&ontology=1' }, 2)).toBe('/knowledge-graph/model?x=1&ontology=2');
    expect(withOntology({ pathname: '/knowledge-graph/explore', search: '' }, 2)).toBe('/knowledge-graph/explore?ontology=2');
  });
});
