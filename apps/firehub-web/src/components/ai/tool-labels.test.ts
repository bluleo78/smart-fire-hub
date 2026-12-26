import { describe, expect, it } from 'vitest';

import { getToolDisplay } from './tool-labels';

// 도구 줄·진행 표시의 이름은 메뉴 이름과 같아야 한다.
describe('getToolDisplay', () => {
  it.each([
    ['graphrag_propose_ontology', '지식 모델 초안 생성'],
    ['graphrag_infer_ontology', '지식 모델 추론'],
    ['graphrag_bind_ontology', '지식 모델 연결'],
    ['graphrag_list_ontologies', '지식 모델 목록 조회'],
    ['graphrag_describe_ontology', '지식 모델 상세 조회'],
  ])('%s 의 라벨은 메뉴 이름 「지식 모델」로 부른다 (WD-2046)', (tool, label) => {
    expect(getToolDisplay(tool).label).toBe(label);
  });
});
