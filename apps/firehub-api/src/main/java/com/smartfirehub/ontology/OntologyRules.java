package com.smartfirehub.ontology;

import com.smartfirehub.global.validation.TextRules;
import java.util.List;
import java.util.Set;
import java.util.function.Supplier;

// 온톨로지 본문(엔티티 타입·속성·관계) 검증 규칙·상수의 단일 소유자.
// OntologyService.validateCore(전체 문서 PUT)와 element 패키지(요소 단위 편집)가 함께 쓴다 —
// 문구를 두 곳에 복제하면 한쪽만 고쳤을 때 프론트 e2e의 문구 단언이 조용히 깨진다.
// 요소 하나로 판정 가능한 규칙만 여기 있다. 전체 문서 단위 불변식(완전성, 목록 전체 중복 스캔,
// 관계 참조 무결성)은 여러 요소를 동시에 봐야 하므로 OntologyService.validateCore에 남아 있다.
public final class OntologyRules {

  private OntologyRules() {}

  // Neo4j 노드의 내부 필드와 겹치는
  // 속성명은 적재 시 SET n += props 가 노드 정체성 필드를 덮어쓰므로 편집 시점에 차단한다.
  // ai-agent reserved-node-keys.ts 의 동일 상수와 노드 모델이 바뀌면 함께 갱신해야 한다(서비스 경계상 공유 불가).
  // ontologyId(#678)도 loader.ts 가 스탬프하는 예약 필드라 여기서 함께 차단한다 — 이 필드가
  // 사용자 속성으로 덮어써지면 "구버전" 판정(node.ontologyId)이 조용히 깨진다.
  // aliases(WD-1668)는 같은 key 엔티티의 다른 표기를 담는 노드 필드라 사용자 속성이 덮어쓰면 표기 이력이 사라진다.
  // correctedProperties(WD-1832)는 검수로 정정한 속성 이름 목록이라 사용자 속성이 덮어쓰면 정정값 보호가 깨진다.
  // mergeRevision(WD-1832)은 ai-agent 가 병합할 때마다 바꾸는 표시라 사용자 속성이 덮어쓰면 표 정리가 살아 있는 노드를 지울 수 있다.
  // correctedPropertyIds(WD-1912)는 정정한 속성의 id 목록이라 사용자 속성이 덮어쓰면 이름 변경 때 정정값을 잃는다.
  // sourceDatasetIds(WD-1879)는 표 투영이 출처 데이터셋을 담는 필드라, 같은 이름의 속성은 적재 때 조용히 버려진다.
  // propertySources(WD-1864)는 속성값의 출처 목록이라 사용자 속성이 덮어쓰면 살아 있는 값을 지우거나 옛 값이 남는다.
  public static final Set<String> RESERVED_PROPERTY_NAMES =
      Set.of(
          "key",
          "type",
          "name",
          "sourceChunkIds",
          "sourceDatasetIds",
          "schemaVersion",
          "ontologyId",
          "aliases",
          "correctedProperties",
          "mergeRevision",
          "propertySources",
          "correctedPropertyIds");

  // 속성 dataType 허용값 — DB CHECK(text|number|date)와 일치해야 한다.
  public static final List<String> DATA_TYPES = List.of("text", "number", "date");

  // 엔티티 타입 resolution 허용값.
  public static final List<String> RESOLUTIONS = List.of("embedding", "exact");

  // 타입·속성·관계 이름 길이 상한(String.length() 기준). 목록·캔버스·대화상자가 긴 이름으로
  // 깨지지 않게 막는다(WD-1187). DB 컬럼 제약은 건드리지 않고 이 검증 한 곳에서만 지킨다.
  public static final int NAME_MAX_LENGTH = 100;

  // 오류 문구에 담는 이름 앞부분 길이(WD-1187) — 긴 이름 전체를 되풀이하지 않으면서 어느 요소인지 알아보게 한다.
  private static final int NAME_HINT_LENGTH = 20;

  // 이름 길이 상한 검사(WD-1187) — 받은 값 그대로 센다(클라이언트는 trim 한 값을 보낸다). where 는 실패할 때만 만드는 위치 문구.
  private static void requireNameLength(String name, String label, Supplier<String> where) {
    if (name.length() > NAME_MAX_LENGTH) {
      throw new IllegalArgumentException(
          label
              + " 이름은 "
              + NAME_MAX_LENGTH
              + "자 이하여야 합니다: "
              + where.get()
              + "「"
              + hint(name)
              + "」");
    }
  }

  // 문구용 이름 앞부분 — 앞뒤 공백을 빼고 NAME_HINT_LENGTH 글자(코드 포인트 — 이모지 서로게이트 쌍을 가르지 않게)를 넘으면
  // 잘라 「…」를 붙인다.
  private static String hint(String name) {
    String s = name == null ? "" : name.strip();
    if (s.codePointCount(0, s.length()) <= NAME_HINT_LENGTH) {
      return s;
    }
    return s.substring(0, s.offsetByCodePoints(0, NAME_HINT_LENGTH)) + "…";
  }

  // 도메인명 길이 상한 차단(WD-1495) — 타입·속성·관계 이름과 같은 100자(NAME_MAX_LENGTH)를 쓴다. 빈 값 검사(requireDomain)는
  // 호출부가 먼저 하고 여기는 길이만 본다. checkLength=false 는 저장된 도메인을 다시 검사하는 상태 변경용 — 상한 전에 저장된 긴 도메인이
  // 보관 온톨로지 복귀를 막지 않게(WD-1187 과 같은 방식), 상한은 새로 들어오는 도메인(생성·이름 바꾸기)에만 둔다.
  public static void validateDomainLength(String domain, boolean checkLength) {
    if (checkLength) {
      requireNameLength(domain, "도메인", () -> "");
    }
  }

  // 이름 빈 값 판정(WD-2069) — 새로 들어오는 이름은 보이는 글자가 하나도 없으면(폭 없는 문자·NBSP 등) 빈 값이다.
  // checkNewName=false 는 저장된 옛 이름을 다시 보는 경로라 전처럼 isBlank() 로만 본다 — 규칙 전에 저장된 이름이 보관 복귀나
  // 다른 칸 수정을 막지 않게. 이름 값은 바꾸지 않는다.
  private static boolean isBlankName(String name, boolean checkNewName) {
    return checkNewName ? !TextRules.hasText(name) : name == null || name.isBlank();
  }

  // 도메인명 빈 값 차단(WD-2069) — 만들기·복귀(OntologyService)와 도메인 이름 바꾸기(OntologyElementService)가 함께 쓴다.
  public static void requireDomain(String domain, boolean checkNewName) {
    if (isBlankName(domain, checkNewName)) {
      throw new IllegalArgumentException("domain은 비어 있을 수 없습니다.");
    }
  }

  // 도메인·타입·속성·관계 이름의 앞뒤 공백 제거(WD-1679, WD-2070) — 화면 폼은 trim 해 보내지만 API 직접 호출 경로는 아니어서
  // 공백만 다른 동일 이름이 따로 생겼다. 서비스 진입점에서 이 도우미로 정규화한 뒤 검증·중복 판정·저장한다.
  // 공백 기준은 TextRules.strip 하나다(NBSP·전각 공백 포함). null 은 그대로 null — 「비어 있을 수 없습니다」 검증이 기존 문구로
  // 거절하게 둔다.
  public static String trimName(String name) {
    return TextRules.strip(name);
  }

  // 수정 요청의 이름 정규화(WD-2070) — 저장된 이름과 글자까지 같은 값을 다시 보내면 그대로 둔다. 다듬기 전에 저장된 옛
  // 이름(공백 포함)이 설명만 고치는 저장에서 조용히 바뀌거나, 공백 없는 같은 이름과 중복으로 거절되지 않게 한다.
  public static String trimNewName(String requested, String current) {
    return requested != null && requested.equals(current) ? requested : trimName(requested);
  }

  // 엔티티 타입명 blank·길이 상한 차단.
  public static void validateEntityTypeName(String type) {
    validateEntityTypeName(type, true);
  }

  // checkNewName=false 는 저장된 이름을 다시 검사하는 상태 변경용(WD-1187 리뷰 후속) — 상한 전에 저장된 긴 이름이
  // 보관 온톨로지 복귀를 막지 않게 길이 상한은 새로 들어오는 이름에만 둔다. 빈 값 판정도 false 면 옛 기준(isBlank)이다(WD-2069).
  public static void validateEntityTypeName(String type, boolean checkNewName) {
    if (isBlankName(type, checkNewName)) {
      throw new IllegalArgumentException("엔티티 타입명은 비어 있을 수 없습니다.");
    }
    if (checkNewName) {
      requireNameLength(type, "타입", () -> "");
    }
  }

  // resolution 열거 검증. typeName은 에러 문구에만 쓰인다(리네임 중이면 새 이름, 아니면 현재 이름을
  // 호출부가 골라 넘긴다) — updateEntityType의 부분 필드 경로도 이 메서드로 통일해 문구 복제를 없앤다.
  // null 을 먼저 거른다 — RESOLUTIONS 는 List.of 불변 리스트라 contains(null) 이 NPE 를 던져, 값이 빠진 요청이
  // 「무엇이 틀렸는지」 400 대신 500 「예기치 않은 오류」로 떨어졌다(WD-132).
  public static void validateResolution(String resolution, String typeName) {
    if (resolution == null || !RESOLUTIONS.contains(resolution)) {
      throw new IllegalArgumentException("resolution은 embedding 또는 exact여야 합니다: " + typeName);
    }
  }

  // 엔티티 타입 공통 검증 — 타입명, resolution 열거, description/naming null 차단(#305).
  public static void validateEntityTypeCommon(
      String type, String description, String naming, String resolution) {
    validateEntityTypeCommon(type, description, naming, resolution, true);
  }

  // checkNewName 은 validateEntityTypeName(type, checkNewName) 과 같다(WD-1187 리뷰 후속).
  public static void validateEntityTypeCommon(
      String type, String description, String naming, String resolution, boolean checkNewName) {
    validateEntityTypeName(type, checkNewName);
    validateResolution(resolution, type);
    // description/naming 컬럼은 NOT NULL(기본값 없음)이라 null이 그대로 INSERT되면 제약 위반으로
    // 500이 새어나간다(#305). null만 막고 빈 문자열은 허용한다 — 컬럼 제약이 NOT NULL일 뿐이고
    // 실제로 설명을 비워 저장한 기존 데이터가 정상 왕복(GET→PUT)돼야 하기 때문이다.
    if (description == null) {
      throw new IllegalArgumentException("엔티티 설명(description)은 null일 수 없습니다: " + type);
    }
    if (naming == null) {
      throw new IllegalArgumentException("엔티티 명명 규칙(naming)은 null일 수 없습니다: " + type);
    }
  }

  // 속성명 검증 — blank 차단 후 예약어 차단(#302). 중복은 호출부가 자기 스코프(같은 타입 안)로 판정한다.
  public static void validatePropertyName(String name, String typeName) {
    validatePropertyName(name, typeName, true);
  }

  // checkNewName=false 는 보관 온톨로지 복귀 전용 — 길이 상한(WD-1187)과 예약어(WD-1879)를 건너뛴다. 보관 중에는 편집이 막혀
  // 저장된 속성명을 고칠 수 없으므로, 규칙이 생기기 전 이름이 복귀를 막으면 막다른 상태가 된다. 빈 값은 항상 보되 false 면 옛
  // 기준(isBlank)으로 본다(WD-2069).
  public static void validatePropertyName(String name, String typeName, boolean checkNewName) {
    // blank 검사를 예약어/중복보다 먼저 둔다 — 이름이 빈 속성이 2개면 ''끼리 충돌해
    // "중복된 속성명"으로 오진단되고(실제 원인은 미입력), null이면 Set.of#contains가 NPE를 던져 500이 된다.
    if (isBlankName(name, checkNewName)) {
      throw new IllegalArgumentException("속성명은 비어 있을 수 없습니다: " + typeName);
    }
    if (checkNewName) {
      requireNameLength(name, "속성", () -> hint(typeName) + " 타입의 ");
    }
    if (checkNewName && RESERVED_PROPERTY_NAMES.contains(name)) {
      throw new IllegalArgumentException("예약어는 속성명으로 쓸 수 없습니다(" + typeName + "): " + name);
    }
  }

  // 속성 공통 검증 — description null 차단(#305) + dataType 열거.
  public static void validatePropertyCommon(
      String description, String dataType, String typeName, String name) {
    // 속성 description도 NOT NULL 컬럼 — 엔티티와 동일하게 null만 차단한다(#305).
    if (description == null) {
      throw new IllegalArgumentException(
          "속성 설명(description)은 null일 수 없습니다(" + typeName + "): " + name);
    }
    // dataType은 NOT NULL + CHECK(text|number|date)라 null은 애초에 저장 불가하다.
    // 기존 코드가 null을 통과시켜 제약 위반 500이 났으므로 null도 400으로 거른다(#305).
    if (!isValidDataType(dataType)) {
      throw invalidDataType(name);
    }
  }

  // dataType 허용 여부 — 대소문자까지 정확히 비교하고 null 은 허용 밖이다(List.of 의 contains(null) 은 NPE 라 먼저 거른다).
  // 온톨로지 편집과 검수 항목 등록·승인(WD-1667)이 같은 판정을 쓰게 한곳에 둔다.
  public static boolean isValidDataType(String dataType) {
    return dataType != null && DATA_TYPES.contains(dataType);
  }

  // 잘못된 dataType 문구 생성기. PATCH 경로(부분 수정이라 description==null이 "변경 없음"이므로
  // validatePropertyCommon 전체를 호출할 수 없다)도 이 팩토리를 불러 문구를 여기 한 곳에서만 관리한다.
  public static IllegalArgumentException invalidDataType(String name) {
    return new IllegalArgumentException("데이터 타입은 text|number|date 중 하나여야 합니다: " + name);
  }

  // 관계명 blank 차단. subject/object exists 검사(여러 요소를 봐야 하는 문서 단위 불변식)를
  // 이 검사와 description 검사 사이에 끼워 넣어야 하는 OntologyService.validateCore가 따로 부른다.
  public static void validateRelationName(String relation, String subjectName, String objectName) {
    validateRelationName(relation, subjectName, objectName, true);
  }

  // checkNewName=false 는 저장된 관계명을 다시 검사하는 상태 변경용 — 길이 상한(WD-1187 리뷰 후속)은 건너뛰고,
  // 빈 값은 완화해 옛 기준(isBlank)으로만 본다(WD-2069).
  public static void validateRelationName(
      String relation, String subjectName, String objectName, boolean checkNewName) {
    // 관계명 blank도 중복(tripleKey) 검사보다 먼저 — 빈 관계명 2건은 tripleKey가 같아
    // "중복된 관계"로 오진단된다. 이름 없는 관계는 LLM 추출·표 투영이 참조할 수 없어 무의미하다.
    if (isBlankName(relation, checkNewName)) {
      throw new IllegalArgumentException("관계명은 비어 있을 수 없습니다: " + subjectName + " → " + objectName);
    }
    if (checkNewName) {
      requireNameLength(
          relation, "관계", () -> hint(subjectName) + " → " + hint(objectName) + " 관계의 ");
    }
  }

  // 관계 description null 차단.
  public static void validateRelationDescription(
      String description, String subjectName, String objectName) {
    // 관계 description도 NOT NULL 컬럼 — 엔티티/속성과 동일하게 null만 차단한다(#305).
    if (description == null) {
      throw new IllegalArgumentException(
          "관계 설명(description)은 null일 수 없습니다: " + subjectName + " → " + objectName);
    }
  }

  // 관계 공통 검증 — 관계명 blank → description null 순서. 참조 무결성(subject/object exists) 검사를
  // 끼워 넣을 필요가 없는 호출부(요소 단위 관계 편집, Task 5)용 편의 메서드다. validateCore는 subject/
  // object exists 검사를 사이에 둬야 하므로 validateRelationName/validateRelationDescription을 나눠 부른다.
  public static void validateRelationCommon(
      String relation, String description, String subjectName, String objectName) {
    validateRelationName(relation, subjectName, objectName);
    validateRelationDescription(description, subjectName, objectName);
  }

  // 중복 엔티티 타입명 문구 생성기. 호출부가 `throw OntologyRules.duplicateEntityTypeName(...)` 형태로 쓴다.
  public static IllegalArgumentException duplicateEntityTypeName(String type) {
    return new IllegalArgumentException("중복된 엔티티 타입명: " + type);
  }

  // 중복 속성명 문구 생성기.
  public static IllegalArgumentException duplicatePropertyName(String typeName, String name) {
    return new IllegalArgumentException("중복된 속성명(" + typeName + "): " + name);
  }

  // 중복 관계(트리플) 문구 생성기.
  public static IllegalArgumentException duplicateTriple(
      String subject, String relation, String object) {
    return new IllegalArgumentException("중복된 관계: " + subject + "|" + relation + "|" + object);
  }
}
