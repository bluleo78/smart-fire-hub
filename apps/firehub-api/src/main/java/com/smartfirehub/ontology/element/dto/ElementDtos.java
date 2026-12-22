package com.smartfirehub.ontology.element.dto;

import com.smartfirehub.ontology.dto.OntologyResponse;
import java.util.List;

// 요소 단위 편집 API의 요청/응답 계약 모음. 레코드 하나하나가 파일을 차지할 만큼 크지 않고
// 서로 붙어 읽히는 편이 낫다(전체 스키마 계약은 OntologyResponse가 따로 소유한다).
public final class ElementDtos {

  private ElementDtos() {}

  // 칸 하나의 충돌 판정(WD-1671) — 세 Expected 가 공유하는 단일 규칙. 이번 요청이 그 칸을 바꾸고(requested != null) 기준값이
  // 있을 때(expected != null)만 비교한다. null 과 ""는 같은 「없음」으로 본다 — 단위처럼 비우면 null 로 저장되는 칸이
  // 기준값 "" 와 어긋나 헛충돌하지 않게.
  static boolean conflicts(String requested, String expected, String current) {
    if (requested == null || expected == null) {
      return false;
    }
    return !expected.equals(current == null ? "" : current);
  }

  // 비교할 칸(요청도 있고 기준값도 있는 칸)이 있는지 — 없으면 서비스가 현재 값을 읽을 필요가 없다.
  static boolean comparable(String requested, String expected) {
    return requested != null && expected != null;
  }

  // 모든 뮤테이션 응답은 새 schemaVersion을 싣는다 — 클라이언트가 "내가 유발한 증가분"과 비교해
  // 남의 변경을 감지하는 근거다(409 낙관적 잠금을 대신하는 장치).

  // 반환할 요소가 없는 뮤테이션(도메인 수정, 속성·관계 삭제)용.
  public record VersionOnly(int schemaVersion) {}

  // PATCH /ontology/{id} — 부분 갱신. null 필드는 "변경 없음"이다(빈 문자열과 구분된다).
  // expected(WD-1716)는 도메인 칸의 기준값 — 사용자가 편집을 시작할 때 본 서버 값이다. 지금 값과 다르면 409 EDIT_CONFLICT 이고,
  // null 이면 비교하지 않는다(AI 도구·덮어쓰기 재전송 하위 호환).
  public record PatchOntologyRequest(String domain, Expected expected) {

    // 기준값 없이 보내는 기존 호출부용 생성자.
    public PatchOntologyRequest(String domain) {
      this(domain, null);
    }

    // 도메인 칸의 기준값. 비교 규칙은 타입·속성·관계와 같은 공통 conflicts 를 쓴다.
    public record Expected(String domain) {

      // 기준값이 현재 도메인과 다르면 true.
      public boolean conflictsWith(PatchOntologyRequest r, String currentDomain) {
        return conflicts(r.domain(), domain, currentDomain);
      }
    }
  }

  public record CreateEntityTypeRequest(
      String type, String description, String naming, String resolution) {}

  // null 필드는 변경 없음. type만 담아 보내면 순수 리네임이 된다.
  // expected(WD-1671)는 칸 단위 기준값 — 사용자가 편집을 시작할 때 본 서버 값이다. 요청한 칸 중 기준값이 있는 칸만 서버가
  // 지금 값과 비교하고, 다르면 409 EDIT_CONFLICT 다. null 이면 비교하지 않는다(AI 도구·덮어쓰기 재전송 하위 호환).
  public record UpdateEntityTypeRequest(
      String type, String description, String naming, String resolution, Expected expected) {

    // 기준값 없이 보내는 기존 호출부용 생성자.
    public UpdateEntityTypeRequest(
        String type, String description, String naming, String resolution) {
      this(type, description, naming, resolution, null);
    }

    // 칸별 기준값. null 칸은 그 칸을 비교하지 않는다.
    public record Expected(String type, String description, String naming, String resolution) {

      // 이번 요청이 바꾸는 칸 중 기준값이 있는 칸이 하나라도 있는가(없으면 DB 조회 불필요).
      public boolean hasComparable(UpdateEntityTypeRequest r) {
        return comparable(r.type(), type)
            || comparable(r.description(), description)
            || comparable(r.naming(), naming)
            || comparable(r.resolution(), resolution);
      }

      // 요청한 칸의 기준값이 현재 값과 하나라도 다르면 true.
      public boolean conflictsWith(UpdateEntityTypeRequest r, OntologyResponse.EntityType cur) {
        return conflicts(r.type(), type, cur.type())
            || conflicts(r.description(), description, cur.description())
            || conflicts(r.naming(), naming, cur.naming())
            || conflicts(r.resolution(), resolution, cur.resolution());
      }
    }
  }

  // 생성·수정 결과. properties는 항상 현재 상태 전체를 담는다.
  public record EntityTypeMutation(int schemaVersion, OntologyResponse.EntityType entityType) {}

  // 삭제 결과. deletedRelationIds는 FK CASCADE로 함께 사라진 관계들 — 클라이언트가 낙관적 갱신에서
  // 무엇을 지워야 할지 알 수 있게 서버가 삭제 직전에 조회해 담는다(DB cascade는 조용하다).
  // deletedNodeCount는 WD-1670 부터 늘 null이다 — 그래프 노드는 커밋 뒤 워커가 지워 응답 시점에는 건수를 모른다(필드는 유지, 화면은 null
  // 허용).
  public record EntityTypeDeletion(
      int schemaVersion, List<Long> deletedRelationIds, Integer deletedNodeCount) {}

  public record CreatePropertyRequest(
      String name, String description, String dataType, String unit) {}

  // null 필드는 변경 없음. unit은 원래 nullable이라 "null로 지우기"를 표현할 수 없다 —
  // 단위 제거가 필요하면 빈 문자열을 보내고 서비스가 null로 정규화한다.
  // expected 는 UpdateEntityTypeRequest 와 같은 칸 단위 기준값이다(WD-1671).
  public record UpdatePropertyRequest(
      String name, String description, String dataType, String unit, Expected expected) {

    // 기준값 없이 보내는 기존 호출부용 생성자.
    public UpdatePropertyRequest(String name, String description, String dataType, String unit) {
      this(name, description, dataType, unit, null);
    }

    public record Expected(String name, String description, String dataType, String unit) {

      // 비교할 칸이 하나라도 있는가(없으면 DB 조회 불필요).
      public boolean hasComparable(UpdatePropertyRequest r) {
        return comparable(r.name(), name)
            || comparable(r.description(), description)
            || comparable(r.dataType(), dataType)
            || comparable(r.unit(), unit);
      }

      public boolean conflictsWith(UpdatePropertyRequest r, OntologyResponse.Property cur) {
        return conflicts(r.name(), name, cur.name())
            || conflicts(r.description(), description, cur.description())
            || conflicts(r.dataType(), dataType, cur.dataType())
            || conflicts(r.unit(), unit, cur.unit());
      }
    }
  }

  public record PropertyMutation(int schemaVersion, OntologyResponse.Property property) {}

  // 끝점은 타입 id로 지정한다 — 이름으로 받으면 리네임과 경합할 때 어느 타입을 가리켰는지 알 수 없다.
  public record CreateRelationRequest(
      Long subjectTypeId, String relation, Long objectTypeId, String description) {}

  // 끝점(subject/object)은 수정 대상이 아니다. 끝점이 바뀌면 그것은 다른 관계이므로
  // 삭제 후 재생성으로 표현한다 — UNIQUE 제약과 감사 로그가 그만큼 단순해진다.
  // expected 는 UpdateEntityTypeRequest 와 같은 칸 단위 기준값이다(WD-1671).
  public record UpdateRelationRequest(String relation, String description, Expected expected) {

    // 기준값 없이 보내는 기존 호출부용 생성자.
    public UpdateRelationRequest(String relation, String description) {
      this(relation, description, null);
    }

    public record Expected(String relation, String description) {

      public boolean conflictsWith(UpdateRelationRequest r, OntologyResponse.Triple cur) {
        return conflicts(r.relation(), relation, cur.relation())
            || conflicts(r.description(), description, cur.description());
      }
    }
  }

  public record RelationMutation(int schemaVersion, OntologyResponse.Triple relation) {}
}
