import { describe, it, expect, afterEach, vi } from 'vitest';
import nock from 'nock';
import axios from 'axios';
import { createReviewApi } from './review-api.js';
import { FireHubApiClient } from '../api-client.js';
import { isReviewPropertyChangedError } from '../api-errors.js';

afterEach(() => {
  nock.cleanAll();
  vi.restoreAllMocks();
});

describe('review-api', () => {
  it('lookupSynonymDecision은 approved/rejected 상태만 반환하고 그 외는 undefined다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items/synonym/lookup')
      .query({ entityType: 'PERSON', nameA: '홍길동', nameB: '홍 길동' })
      .reply(200, { status: 'approved' });
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    const status = await api.lookupSynonymDecision('PERSON', '홍길동', '홍 길동');
    expect(status).toBe('approved');
  });

  it('lookupSynonymDecision은 결정이 없으면(pending 등) undefined를 반환한다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items/synonym/lookup')
      .query({ entityType: 'PERSON', nameA: 'a', nameB: 'b' })
      .reply(200, { status: 'pending' });
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    const status = await api.lookupSynonymDecision('PERSON', 'a', 'b');
    expect(status).toBeUndefined();
  });

  it('recordPendingSynonym은 synonym/pending 엔드포인트로 POST한다', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/synonym/pending', {
        entityType: 'PERSON', nameA: 'a', nameB: 'b', similarity: 0.8, rationale: '유사 표기',
      })
      .reply(200);
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    await api.recordPendingSynonym('PERSON', 'a', 'b', 0.8, '유사 표기');
    expect(scope.isDone()).toBe(true);
  });

  it('recordPropertyReview는 property/pending 엔드포인트로 POST한다', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/property/pending', {
        datasetId: 7, chunkId: 3, entityKey: 'PERSON:홍길동', entityType: 'PERSON',
        propertyName: '생년월일', dataType: 'date', rawText: '1990년 5월',
      })
      .reply(200);
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    await api.recordPropertyReview(7, 3, 'PERSON:홍길동', 'PERSON', '생년월일', 'date', '1990년 5월');
    expect(scope.isDone()).toBe(true);
  });

  it('recordPropertyReview 는 entityName 을 POST body 에 담아 보낸다 (WD-1643)', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/property/pending', {
        datasetId: 7, chunkId: 3, entityKey: 'PERSON:홍길동', entityType: 'PERSON',
        propertyName: '생년월일', dataType: 'date', rawText: '1990년 5월', entityName: 'Fire Station A',
      })
      .reply(200);
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    await api.recordPropertyReview(7, 3, 'PERSON:홍길동', 'PERSON', '생년월일', 'date', '1990년 5월', 'Fire Station A');
    expect(scope.isDone()).toBe(true);
  });

  it('recordPropertyReview 는 unit 을 POST body 에 담아 보낸다 (WD-1900)', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/property/pending', {
        datasetId: 7, chunkId: 3, entityKey: '3:화재', entityType: 'Incident',
        propertyName: '피해액', dataType: 'number', rawText: '수천만원대', entityName: '창고 화재', unit: '만원',
      })
      .reply(200);
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    await api.recordPropertyReview(7, 3, '3:화재', 'Incident', '피해액', 'number', '수천만원대', '창고 화재', '만원');
    expect(scope.isDone()).toBe(true);
  });

  it('recordPropertyReview 는 propertyId 를 POST body 에 담아 보낸다 (WD-1920)', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/property/pending', {
        datasetId: 7, chunkId: 3, entityKey: '3:화재', entityType: 'Incident',
        propertyName: '피해액', dataType: 'number', rawText: '수천만원대', entityName: '창고 화재', unit: '만원', propertyId: 8,
      })
      .reply(200);
    const client = axios.create({ baseURL: 'http://api.test' });
    const api = createReviewApi(client);
    await api.recordPropertyReview(7, 3, '3:화재', 'Incident', '피해액', 'number', '수천만원대', '창고 화재', '만원', 8);
    expect(scope.isDone()).toBe(true);
  });
});

describe('review-api — 검수 대기 기록의 타입 id·relationId (WD-1672)', () => {
  const api = () => createReviewApi(axios.create({ baseURL: 'http://api.test' }));

  it('recordPendingEntity 는 entityTypeId 와 관계별 relationId 를 POST 본문에 싣는다', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/entity/pending', {
        datasetId: 7, entityType: 'Incident', entityTypeId: 1, name: '본관화재', sourceChunkIds: [1], confidence: 0.3,
        relations: [{ relType: 'OCCURRED_AT', direction: 'out', otherKey: '2:본관', relationId: 1 }],
      })
      .reply(200);
    await api().recordPendingEntity({
      datasetId: 7, entityType: 'Incident', entityTypeId: 1, name: '본관화재', sourceChunkIds: [1], confidence: 0.3,
      relations: [{ relType: 'OCCURRED_AT', direction: 'out', otherKey: '2:본관', relationId: 1 }],
    });
    expect(scope.isDone()).toBe(true);
  });

  it('recordPendingRelation 은 relationId 를 POST 본문에 싣는다', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/relation/pending', {
        datasetId: 7, subjectKey: '1:a', relType: 'OCCURRED_AT', objectKey: '2:b',
        subjectName: 'a', objectName: 'b', sourceChunkIds: [1], confidence: 0.3, relationId: 1,
      })
      .reply(200);
    await api().recordPendingRelation({
      datasetId: 7, subjectKey: '1:a', relType: 'OCCURRED_AT', objectKey: '2:b',
      subjectName: 'a', objectName: 'b', sourceChunkIds: [1], confidence: 0.3, relationId: 1,
    });
    expect(scope.isDone()).toBe(true);
  });
});

// 검수 인박스 소비측(목록·근거·승인·거부) — 기존에는 firehub-web 전용이라 계약 테스트가 없었다.
describe('review-api — 검수 인박스 소비', () => {
  const api = () => createReviewApi(axios.create({ baseURL: 'http://api.test' }));

  it('listReviewItems 는 status/itemType 을 쿼리로 전달한다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items')
      .query({ status: 'pending', itemType: 'entity' })
      .reply(200, [{ id: 1, itemType: 'entity', status: 'pending' }]);
    const items = await api().listReviewItems('pending', 'entity');
    expect(items).toHaveLength(1);
  });

  it('listReviewItems 는 필터 없이도 호출된다(서버 기본 pending)', async () => {
    nock('http://api.test').get('/graphrag/review-items').reply(200, []);
    expect(await api().listReviewItems()).toEqual([]);
  });

  it('listReviewItems 는 checkTargets 옵션이 없으면 쿼리에 키를 싣지 않는다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items')
      .query((q) => !('checkTargets' in q))
      .reply(200, []);
    expect(await api().listReviewItems('pending', undefined, {})).toEqual([]);
  });

  it('listReviewItems 는 checkTargets=true 면 쿼리로 전달한다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items')
      .query({ status: 'pending', checkTargets: 'true' })
      .reply(200, [{ id: 1, blockedReason: '그래프에 「A」 노드가 없습니다' }]);
    const items = await api().listReviewItems('pending', undefined, { checkTargets: true });
    expect(items[0].blockedReason).toBe('그래프에 「A」 노드가 없습니다');
  });

  it('getReviewItemEvidence 는 GET /{id}/evidence 를 호출한다', async () => {
    nock('http://api.test')
      .get('/graphrag/review-items/8/evidence')
      .reply(200, [{ chunkId: 3, content: '원문' }]);
    expect(await api().getReviewItemEvidence(8)).toEqual([{ chunkId: 3, content: '원문' }]);
  });

  it('approveReviewItem 은 correctedValue 를 본문으로 전달한다', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/8/approve', { correctedValue: '120000000' })
      .reply(200, { id: 8, status: 'approved' });
    const out = await api().approveReviewItem(8, '120000000');
    expect(scope.isDone()).toBe(true);
    expect(out.status).toBe('approved');
  });

  it('approveReviewItem 은 shownProperty 를 본문에 싣는다 (WD-1927)', async () => {
    const shownProperty = { name: '피해액', dataType: 'number', unit: '만원' };
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/8/approve', { correctedValue: '3000', shownProperty })
      .reply(200, { id: 8, status: 'approved' });
    await api().approveReviewItem(8, '3000', shownProperty);
    expect(scope.isDone()).toBe(true);
  });

  it('rejectReviewItem 은 본문 없이 POST /{id}/reject 를 호출한다', async () => {
    nock('http://api.test').post('/graphrag/review-items/8/reject').reply(200, { id: 8, status: 'rejected' });
    expect((await api().rejectReviewItem(8)).status).toBe('rejected');
  });

  // WD-1935: 승인 도구는 인터셉터가 붙인 status·response 로 정의 변경 409 를 가린다 — 실제 클라이언트로 확인한다.
  it.each([
    ['코드가 있는 409 는 정의 변경 오류다', { code: 'REVIEW_PROPERTY_CHANGED' }, true],
    ['코드가 없는 409 는 정의 변경 오류가 아니다', {}, false],
  ])('approveReviewItem 의 %s (WD-1935)', async (_label, extra, expected) => {
    // 인터셉터의 요청·오류 로그는 테스트 출력에서 뺀다
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    nock('http://api.test')
      .post('/graphrag/review-items/8/approve')
      .reply(409, { status: 409, message: 'x', ...extra });
    const client = new FireHubApiClient('http://api.test', 'token', 1, 1);
    const error = await client.approveReviewItem(8).then(() => undefined, (e: unknown) => e);
    expect(isReviewPropertyChangedError(error)).toBe(expected);
  });

  // 이미 처리된 항목 승인은 서버가 409/500 계열로 막는다 — 삼키지 말고 전파해야 한다.
  it('이미 처리된 항목 승인 실패를 전파한다', async () => {
    nock('http://api.test').post('/graphrag/review-items/8/approve').reply(400, { message: '이미 처리된 항목입니다' });
    await expect(api().approveReviewItem(8)).rejects.toThrow();
  });

  // WD-1764: 적재 뒤 근거가 사라진 검수 항목 정리.
  it('cleanupLostEvidence 는 datasetId·chunkIds 를 POST 하고 null 인 skippedReason 은 뺀다 (WD-1764)', async () => {
    const scope = nock('http://api.test')
      .post('/graphrag/review-items/cleanup-lost-evidence', { datasetId: 7, chunkIds: [11, 12] })
      .reply(200, { removed: 3, skippedReason: null });
    expect(await api().cleanupLostEvidence(7, [11, 12])).toStrictEqual({ removed: 3 });
    expect(scope.isDone()).toBe(true);
  });

  it('cleanupLostEvidence 는 서버가 준 skippedReason 을 그대로 싣는다 (WD-1764)', async () => {
    nock('http://api.test')
      .post('/graphrag/review-items/cleanup-lost-evidence', { datasetId: 7, chunkIds: [] })
      .reply(200, { removed: 0, skippedReason: '청크가 바뀌었습니다' });
    expect(await api().cleanupLostEvidence(7, [])).toStrictEqual({ removed: 0, skippedReason: '청크가 바뀌었습니다' });
  });
});
