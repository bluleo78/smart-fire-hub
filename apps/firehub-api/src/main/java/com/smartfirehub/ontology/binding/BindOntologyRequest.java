package com.smartfirehub.ontology.binding;

import jakarta.validation.constraints.NotNull;
import java.time.LocalDateTime;

/**
 * PUT /api/v1/datasets/{id}/ontology 요청 본문 — 바인딩할 온톨로지 id 에 변경 기준(선택)을 더한 모양(WD-1919).
 *
 * <p>왜 기준을 받나: 다른 모델로 바꾸면 옛 매핑이 지워지므로, 「변경」 창이 알린 것과 서버가 다르면 지우지 않고 거절해야 한다. {@code
 * expectedOntologyId} 는 창이 보인 현재 연결, {@code expectedOntologyAbsent=true} 는 「연결이 없다고 보였다」(첫 연결 카드),
 * {@code expectedMappingUpdatedAt} 은 읽은 매핑의 updatedAt, {@code expectedMappingAbsent=true} 는 「매핑이
 * 없다고 알렸다」는 뜻이다. 보내지 않은 기준은 비교하지 않는다(AI 도구).
 */
public record BindOntologyRequest(
    // WD-1963: 연결할 대상이라 필수다 — 없으면 서비스까지 내려가 500 이 되므로 입구에서 400 으로 거른다.
    @NotNull(message = "지식 모델 ID(ontologyId)는 필수입니다.") Long ontologyId,
    Long expectedOntologyId,
    Boolean expectedOntologyAbsent,
    LocalDateTime expectedMappingUpdatedAt,
    Boolean expectedMappingAbsent) {

  /** 변경 기준 없는 연결 요청. */
  public static BindOntologyRequest of(Long ontologyId) {
    return new BindOntologyRequest(ontologyId, null, null, null, null);
  }
}
