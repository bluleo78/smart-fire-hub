package com.smartfirehub.mapping.dto;

import java.time.LocalDateTime;
import java.util.List;

/**
 * PUT 매핑 저장 본문 — 매핑 문서에 편집 기준(선택)을 더한 모양(WD-1887).
 *
 * <p>왜 기준을 받나: 저장은 전체 교체라, 읽은 뒤 다른 곳에서 바뀐 매핑을 그대로 덮을 수 있다. {@code expectedUpdatedAt} 은 읽은 응답의
 * updatedAt, {@code expectedAbsent=true} 는 「읽을 때 매핑이 없었다」는 뜻이다. 둘 다 없으면 비교하지 않고 저장한다(옛 호출부).
 */
public record SaveMappingRequest(
    List<MappingSpec.EntityMapping> entities,
    List<MappingSpec.RelationMapping> relations,
    LocalDateTime expectedUpdatedAt,
    Boolean expectedAbsent) {

  /** 저장할 매핑 문서 — 편집 기준은 dataset_mapping.spec 에 들어가지 않는다. 레코드 구성 요소가 아니라 JSON 에도 나가지 않는다. */
  public MappingSpec spec() {
    return new MappingSpec(entities, relations);
  }

  /** 편집 기준 없는 저장 요청. */
  public static SaveMappingRequest of(MappingSpec spec) {
    return new SaveMappingRequest(spec.entities(), spec.relations(), null, null);
  }
}
