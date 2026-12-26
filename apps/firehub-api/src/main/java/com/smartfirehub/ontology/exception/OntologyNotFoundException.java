package com.smartfirehub.ontology.exception;

/**
 * 경로로 지목한 온톨로지가 없거나(삭제됨) 현재 테넌트에게 보이지 않을 때(RLS) 던진다.
 *
 * <p>기존 호출자·테스트가 IllegalArgumentException 으로 잡던 계약을 깨지 않도록 IAE 하위로 둔다. 다만 GlobalExceptionHandler 가
 * 이 예외를 더 가까운 핸들러로 받아 400 이 아니라 404 로 응답한다. 남의 테넌트 온톨로지도 같은 문구라 존재 여부를 열거할 수 없다.
 */
public class OntologyNotFoundException extends IllegalArgumentException {

  public OntologyNotFoundException(long ontologyId) {
    super("존재하지 않는 지식 모델입니다: " + ontologyId);
  }
}
