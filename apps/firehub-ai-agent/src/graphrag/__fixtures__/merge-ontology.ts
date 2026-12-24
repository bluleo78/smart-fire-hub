// 병합(돌려 쓰기) 적재 테스트용 온톨로지 — 임베딩 타입(Organization·Facility)과 exact 타입(Agency, 속성 있음)을 함께 둔다.
import type { Ontology } from '../ontology.js';

export const MERGE_ONTOLOGY: Ontology = {
  domain: '병합 적재 테스트',
  schemaVersion: 1,
  entities: [
    { id: 1, type: 'Organization', description: '조직', naming: '원문 그대로', resolution: 'embedding',
      properties: [{ name: '인원', description: '인원 수', dataType: 'number' }, { name: '예산', description: '예산', dataType: 'number' }] },
    { id: 2, type: 'Agency', description: '기관', naming: '원문 그대로', resolution: 'exact',
      properties: [{ name: '인원', description: '인원 수', dataType: 'number' }, { name: '예산', description: '예산', dataType: 'number' }] },
    { id: 3, type: 'Facility', description: '시설', naming: '원문 그대로', resolution: 'embedding' },
  ],
  relations: [
    { id: 1, subject: 'Organization', relation: 'MANAGES', object: 'Facility', description: '관리' },
    { id: 2, subject: 'Agency', relation: 'MANAGES', object: 'Facility', description: '관리' },
  ],
};
