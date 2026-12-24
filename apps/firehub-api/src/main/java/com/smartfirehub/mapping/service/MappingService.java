package com.smartfirehub.mapping.service;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.dto.SaveMappingRequest;
import com.smartfirehub.mapping.repository.MappingRepository;
import com.smartfirehub.mapping.repository.StoredMapping;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.repository.DatasetOntologyRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncRequester;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

// 데이터셋 매핑 서비스 — 저장/활성화 시점에 온톨로지·컬럼·속성타입·트리플 conformance를 검증한다.
// 수동 저작이므로 검수 인박스는 쓰지 않고 매핑 레코드 자체의 draft→active 라이프사이클로 관리한다.
@Service
@RequiredArgsConstructor
public class MappingService {

  private static final String EDIT_CONFLICT_MESSAGE =
      "이 매핑은 편집을 시작한 뒤 다른 곳에서 변경되어 저장하지 않았습니다. 최신 매핑을 확인한 뒤 다시 저장하세요.";
  private static final String ACTIVATE_CONFLICT_MESSAGE =
      "이 매핑은 화면에 불러온 뒤 다른 곳에서 변경되어 활성화하지 않았습니다. 최신 매핑을 확인한 뒤 다시 활성화하세요.";

  private final MappingRepository mappingRepository;
  private final DatasetOntologyRepository bindingRepository;
  private final OntologyRepository ontologyRepository;
  private final DatasetColumnRepository columnRepository;
  // WD-186: 필드 목록을 읽기 전에 데이터셋 행을 잠가 필드 이름 변경·타입 변경·삭제와 직렬화한다(lockForWrite 주석).
  private final DatasetRepository datasetRepository;
  private final ObjectMapper objectMapper;
  private final TableGraphSyncRequester tableGraphSync;

  // 매핑 저장(draft). conformance 검증 통과 시 JSONB로 직렬화해 upsert.
  // RLS 가 걸린 dataset_column 을 validateSpec()에서 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional
  public MappingResponse save(long datasetId, SaveMappingRequest request, Long userId) {
    long ontologyId = lockForWrite(datasetId);
    // WD-1887: 비교는 잠금 뒤(비교와 저장 사이에 끼어들 틈이 없다), 검증 앞(낡은 화면의 저장이 400 으로 가려지지 않게).
    checkNotChanged(request, mappingRepository.findByDataset(datasetId));
    MappingSpec spec = request.spec();
    validateSpec(datasetId, ontologyId, spec);
    mappingRepository.upsert(datasetId, ontologyId, serialize(spec), "draft", userId);
    return reread(datasetId);
  }

  // 매핑 조회(없으면 empty).
  public Optional<MappingResponse> get(long datasetId) {
    return mappingRepository.findByDataset(datasetId).map(m -> toResponse(datasetId, m));
  }

  // draft→active 활성화. 존재 확인 + 재검증 후 상태 전환.
  // WD-1887: expectedUpdatedAt 은 화면이 보던 매핑의 버전이다 — 다르면 409(보지 못한 매핑이 그래프에 반영되지 않게). null 이면 비교하지
  // 않는다.
  // RLS 가 걸린 dataset_column 을 validateSpec()에서 읽는다 — 트랜잭션이 없으면 GUC 미설정으로 조용히 0행이 된다.
  @Transactional
  public MappingResponse activate(long datasetId, LocalDateTime expectedUpdatedAt, Long userId) {
    // WD-1329: 삭제 커밋 뒤에 시작한 활성화는 매핑 행도 이미 지워져 「활성화할 매핑이 없습니다」 400 이 되므로, 존재부터 확인해 404 로 끝낸다.
    requireDatasetExists(datasetId);
    // 매핑이 없으면 연결 여부를 따지기 전에 「활성화할 매핑이 없습니다」로 끝낸다.
    requireMapping(datasetId, expectedUpdatedAt);
    long ontologyId = lockForWrite(datasetId);
    // WD-1887: 잠금 뒤에 다시 읽는다 — 기다리는 사이 저장된 새 spec 을 검증·응답해야 한다. 옛 spec 에 새 updatedAt 을 붙여 답하면 그 값을
    // 기준으로 한 다음 저장이 남의 변경을 조용히 덮는다.
    MappingSpec spec = deserialize(requireMapping(datasetId, expectedUpdatedAt).specJson());
    validateSpec(datasetId, ontologyId, spec); // 활성화 시점 스키마가 바뀌었을 수 있어 재검증

    // 대상 온톨로지가 운영 중이 아니면 매핑을 활성화하지 않는다. 바인딩 가드(DatasetOntologyService)와
    // 짝을 이뤄 "적재 경로에 들어가는 온톨로지는 active"를 보장한다. 상태 충돌이므로 409.
    String ontologyStatus = ontologyRepository.findStatusById(ontologyId);
    if (!"active".equals(ontologyStatus)) {
      throw new IllegalStateException(
          "연결된 온톨로지가 운영 중이 아니어서 매핑을 활성화할 수 없습니다. 현재 상태: " + ontologyStatus);
    }

    mappingRepository.updateStatus(datasetId, "active", userId);
    // WD-1833: 활성화한 매핑대로 표를 그래프에 반영하도록 등록한다(같은 트랜잭션).
    tableGraphSync.requestNow(datasetId, userId);
    return reread(datasetId);
  }

  // 활성화할 매핑을 읽는다 — 없으면 400. 기준 버전이 있으면 먼저 비교해, 보던 매핑이 바뀌었거나 사라진 것은 409 로 알린다(WD-1887).
  private StoredMapping requireMapping(long datasetId, LocalDateTime expectedUpdatedAt) {
    Optional<StoredMapping> current = mappingRepository.findByDataset(datasetId);
    EditConflictException.check(
        expectedUpdatedAt,
        current.map(MappingService::version).orElse(null),
        ACTIVATE_CONFLICT_MESSAGE);
    return current.orElseThrow(() -> new IllegalArgumentException("활성화할 매핑이 없습니다: " + datasetId));
  }

  // WD-1887: 쓴 뒤 같은 트랜잭션에서 다시 읽어 답한다 — updatedAt 은 DB 시계가 정한 값이어야 다음 저장의 기준이 된다.
  private MappingResponse reread(long datasetId) {
    return get(datasetId).orElseThrow();
  }

  // 저장 행을 응답으로 바꾼다 — 조회·저장·활성화가 같은 버전 표기(updatedAt)로 답해야 클라이언트가 그대로 기준으로 돌려보낼 수 있다.
  private MappingResponse toResponse(long datasetId, StoredMapping m) {
    return new MappingResponse(
        datasetId, m.ontologyId(), deserialize(m.specJson()), m.status(), version(m));
  }

  // WD-1887: 응답에 싣는 버전과 비교에 쓰는 버전은 같은 변환(UTC, 마이크로초 보존)이어야 한다.
  private static LocalDateTime version(StoredMapping m) {
    return LocalDateTime.ofInstant(m.updatedAt(), ZoneOffset.UTC);
  }

  // WD-1887: 읽은 뒤 바뀐 매핑이면 409. 「없음」으로 읽었는데 생긴 것도, 읽은 매핑이 사라진 것도 바뀐 것이다.
  private static void checkNotChanged(SaveMappingRequest request, Optional<StoredMapping> current) {
    if (Boolean.TRUE.equals(request.expectedAbsent()) && current.isPresent()) {
      throw new EditConflictException(EDIT_CONFLICT_MESSAGE);
    }
    EditConflictException.check(
        request.expectedUpdatedAt(),
        current.map(MappingService::version).orElse(null),
        EDIT_CONFLICT_MESSAGE);
  }

  // 저장·활성화의 잠금 — 온톨로지 행(공유) → 데이터셋 행 순서로 잠그고 연결 온톨로지 id 를 돌려준다. 호출자의 트랜잭션이 끝날 때까지 유지된다.
  private long lockForWrite(long datasetId) {
    requireDatasetExists(datasetId);
    long lockedOntologyId = boundOntologyId(datasetId);
    // WD-129: 스키마를 읽기 전에 온톨로지 행을 공유 잠금한다 — 진행 중인 요소 이름 변경·삭제(행을 배타 잠금)가 끝난 뒤의
    // 스키마로 검증해야, 옛 이름을 저장하거나 방금 삭제 검사를 통과한 요소를 새로 참조하는 일이 없다.
    ontologyRepository.lockForShare(lockedOntologyId);
    // WD-186: 필드 목록을 읽기 전에 데이터셋 행도 잠근다 — 진행 중인 필드 이름 변경·타입 변경·삭제(DatasetService, 이 행을
    // FOR UPDATE 로 잡는다)가 끝난 뒤의 필드 목록으로 검증해야, 방금 사라진(이름이 바뀐) 필드를 매핑에 저장하는 일이 없다. 잠금 순서는
    // 온톨로지 행 → 데이터셋 행 → 매핑 행(upsert)으로, 필드 변경 경로(MappingReferenceService.lockForColumnChange)와 같다.
    // WD-1887: 모드는 NO KEY UPDATE 다 — 같은 데이터셋의 저장·활성화끼리도 줄 서야 「읽고 비교하고 쓰기」가 겹치지 않는다. 첫 저장은 잠글
    // 매핑 행이 없어 데이터셋 행으로만 줄 세울 수 있다. 데이터 쓰기(KEY SHARE)는 막지 않는다.
    // 잠금 뒤 0행 = 기다리는 사이 데이터셋이 삭제·커밋됐다 — 「바인딩되지 않음」 400 이 아니라 404 다.
    if (!datasetRepository.lockForMappingWrite(datasetId)) {
      throw new DatasetNotFoundException();
    }
    // WD-184: 연결 모델은 잠그기 전에 잠금 없이 읽었다. 그 사이 다른 모델로의 재연결(DatasetOntologyService.bind — 이 데이터셋 행을
    // NO KEY UPDATE 로 잡는다)이 커밋됐을 수 있다. 이제 데이터셋 행을 쥐었으므로 연결은 더 바뀌지 않는다 — 다시 읽어 다르면 새 모델을
    // 공유 잠금하고 그 스키마로 검증한다. 옛 모델로 검증해 저장하면 재연결이 지운 옛 모델 기준 매핑이 되살아난다(고아 매핑).
    // 순서가 데이터셋 → 온톨로지로 뒤집히지만 교착은 없다: 아직 매핑 행을 쥐지 않았고, 온톨로지를 배타로 쥘 수 있는 요소 편집은 데이터셋 행을
    // 기다리지 않는다(lockForColumnChange 와 같은 논리).
    // Tibero 주의(WD-1419 리뷰 후속): 위 「교착 없음」은 PG 기준이다. Tibero 에는 공유 잠금이 없어 온톨로지 lockForShare 가 FOR
    // UPDATE(배타)라,
    // 같은 데이터셋을 동시에 재연결(DatasetOntologyService.bind)하는 쪽이 새 온톨로지 행을 쥔 채 데이터셋 행을 기다리고 이쪽이 데이터셋 행을
    // 쥔 채 그 온톨로지 행을 기다리는 3중 경합에서는 교착이 날 수 있다. 확률이 매우 낮아 허용하고(DB 교착 감지가 한쪽을 중단시킨다), 코드로 막지는 않는다.
    // 여기까지 왔으면 데이터셋은 실존한다(삭제됐다면 위에서 404).
    long ontologyId = boundOntologyId(datasetId);
    if (ontologyId != lockedOntologyId) {
      ontologyRepository.lockForShare(ontologyId);
    }
    return ontologyId;
  }

  // conformance 검증 — 위반 시 IllegalArgumentException(→400). lockForWrite 로 잠근 뒤에 불러야 최신 스키마·필드 목록으로
  // 본다.
  private void validateSpec(long datasetId, long ontologyId, MappingSpec spec) {
    OntologyResponse ontology = ontologyRepository.findById(ontologyId);

    // 컬럼명→컬럼타입. 존재 확인뿐 아니라 속성 dataType 호환 검사에도 원본 타입이 필요하다.
    Map<String, String> columnTypes =
        columnRepository.findByDatasetId(datasetId).stream()
            .collect(
                Collectors.toMap(
                    DatasetColumnResponse::columnName,
                    c -> c.dataType() == null ? "" : c.dataType()));
    Set<String> columns = columnTypes.keySet();
    Map<String, OntologyResponse.EntityType> typeByName =
        ontology.entities().stream()
            .collect(Collectors.toMap(OntologyResponse.EntityType::type, Function.identity()));

    List<MappingSpec.EntityMapping> entities =
        spec.entities() == null ? List.of() : spec.entities();
    // 동일 엔티티 타입을 서로 다른 nameColumn으로 두 번 매핑하면 그래프 투영(table-projection.ts)
    // 단계에서 매핑 항목마다 별도 identity key가 계산돼 같은 타입의 노드가 조각난다(#408).
    // "한 엔티티 타입 = 한 매핑 항목"을 conformance 규칙으로 강제해 애초에 조각날 상태를 차단한다.
    Set<String> seenEntityTypes = new HashSet<>();
    for (MappingSpec.EntityMapping em : entities) {
      OntologyResponse.EntityType et = typeByName.get(em.entityType());
      if (et == null) {
        throw new IllegalArgumentException("온톨로지에 없는 엔티티 타입: " + em.entityType());
      }
      if (!seenEntityTypes.add(em.entityType())) {
        throw new IllegalArgumentException(
            "엔티티 타입 '" + em.entityType() + "'가 이미 매핑되어 있습니다. 같은 타입은 한 번만 매핑할 수 있습니다.");
      }
      if (!columns.contains(em.nameColumn())) {
        // WD-186: 사용자 화면은 「필드」라 부른다 — 내부 키(nameColumn) 대신 어느 매핑 항목인지(타입 이름)를 붙인다.
        throw new IllegalArgumentException(
            missingFieldMessage(em.nameColumn(), nameColumnLabel(em.entityType())));
      }
      Map<String, OntologyResponse.Property> propByName =
          et.properties().stream()
              .collect(Collectors.toMap(OntologyResponse.Property::name, Function.identity()));
      List<MappingSpec.PropertyMapping> props =
          em.properties() == null ? List.of() : em.properties();
      for (MappingSpec.PropertyMapping pm : props) {
        OntologyResponse.Property prop = propByName.get(pm.propertyName());
        if (prop == null) {
          throw new IllegalArgumentException(em.entityType() + "에 없는 속성: " + pm.propertyName());
        }
        if (!columns.contains(pm.column())) {
          throw new IllegalArgumentException(
              missingFieldMessage(pm.column(), propertyLabel(em.entityType(), pm.propertyName())));
        }
        checkPropertyType(em.entityType(), prop, pm.column(), columnTypes.get(pm.column()));
      }
    }

    List<MappingSpec.RelationMapping> relations =
        spec.relations() == null ? List.of() : spec.relations();
    // 클라이언트 다이얼로그가 중복 검사를 우회(구버전 캐시·직접 API 호출 등)해도 서버가 최종 방어선이
    // 되도록 (subjectRef, relation, objectRef) 완전 동일 트리플 중복을 막는다(#501). 클라이언트는
    // 안정 ID(subjectId/objectId) 기준으로 검사하지만 서버는 저장 시점 인덱스(subjectRef/objectRef)
    // 기준이라 표현이 다를 뿐 같은 트리플이면 여기서도 동일하게 걸린다.
    Set<String> seenTriples = new HashSet<>();
    for (MappingSpec.RelationMapping rm : relations) {
      if (rm.subjectRef() < 0
          || rm.subjectRef() >= entities.size()
          || rm.objectRef() < 0
          || rm.objectRef() >= entities.size()) {
        throw new IllegalArgumentException(
            "relation ref 범위 오류: " + rm.subjectRef() + "," + rm.objectRef());
      }
      String subjectType = entities.get(rm.subjectRef()).entityType();
      String objectType = entities.get(rm.objectRef()).entityType();
      boolean allowed =
          ontology.relations().stream()
              .anyMatch(
                  t ->
                      t.subject().equals(subjectType)
                          && t.relation().equals(rm.relation())
                          && t.object().equals(objectType));
      if (!allowed) {
        throw new IllegalArgumentException(
            "허용되지 않은 트리플: " + subjectType + "-" + rm.relation() + "->" + objectType);
      }
      String tripleKey = rm.subjectRef() + "|" + rm.relation() + "|" + rm.objectRef();
      if (!seenTriples.add(tripleKey)) {
        throw new IllegalArgumentException(
            "중복된 관계 매핑: " + subjectType + "-" + rm.relation() + "->" + objectType + "가 이미 있습니다.");
      }
    }
  }

  // WD-1329: 데이터셋 삭제가 연결·매핑 행도 지우므로, 삭제 커밋 뒤 시작한 저장·활성화는 바인딩 조회에서 「연결되지 않음」 400 이 된다.
  // 그 전에 데이터셋이 있는지 본다 — 없으면 404. 일부러 잠그지 않는 평범한 SELECT 다: 여기서 데이터셋 행을 잠그면 문서화된 잠금 순서
  // (온톨로지 → 데이터셋 → 매핑)가 뒤집혀, 다른 온톨로지 편집이 온톨로지 행을 쥔 동안 이 저장이 데이터셋 행을 쥔 채 기다리며 데이터셋
  // 삭제·bind 를 줄 세우고 교착 위험이 생긴다. 확인~잠금 사이에 삭제가 커밋되는 경우는 lockForWrite() 가 원래 순서에서 데이터셋 행을 잠글 때
  // 0행으로 드러나 같은 404 로 끝난다.
  private void requireDatasetExists(long datasetId) {
    if (datasetRepository.findById(datasetId).isEmpty()) {
      throw new DatasetNotFoundException();
    }
  }

  // 데이터셋의 연결 모델 id — 미연결이면 IllegalArgumentException(→400).
  private long boundOntologyId(long datasetId) {
    return bindingRepository
        .findOntologyIdByDataset(datasetId)
        .orElseThrow(() -> new IllegalArgumentException("데이터셋이 온톨로지에 바인딩되지 않았습니다: " + datasetId));
  }

  // 데이터셋 컬럼 타입 → 온톨로지 dataType(text|number|date) 축약.
  // 온톨로지 dataType 셋이 3종뿐이므로 컬럼 타입도 같은 축으로 접어 비교한다.
  // ai-agent의 column-profiler collapseDataType과 같은 대응이지만, 여기선 **모르는 타입은 null**로 둔다
  // — 미래에 추가될 컬럼 타입을 text로 단정해 정상 매핑을 거부하는 쪽이 더 위험하기 때문(과소차단 선택).
  private static String collapseColumnType(String columnType) {
    if (columnType == null) {
      return null;
    }
    // VARCHAR(255)·NUMERIC(18,6)처럼 정밀도가 붙어 올 수 있어 괄호 앞부분만 본다.
    String base = columnType.trim().toUpperCase(Locale.ROOT);
    int paren = base.indexOf('(');
    if (paren >= 0) {
      base = base.substring(0, paren);
    }
    return switch (base) {
      case "INTEGER", "BIGINT", "SMALLINT", "DECIMAL", "NUMERIC", "DOUBLE", "REAL", "FLOAT" ->
          "number";
      case "DATE", "TIMESTAMP", "TIMESTAMPTZ", "TIME" -> "date";
      // BOOLEAN·GEOMETRY는 숫자도 날짜도 아니므로 text로 접어 number/date 연결을 막는다.
      case "TEXT", "VARCHAR", "CHAR", "BPCHAR", "BOOLEAN", "GEOMETRY" -> "text";
      default -> null; // 미지 타입 → 판정 보류(검증 통과)
    };
  }

  // 컬럼↔속성 dataType 호환 검사.
  // 온톨로지 text 속성은 어떤 컬럼이든 문자열화해 담을 수 있으므로 허용하고,
  // number/date 속성은 같은 축의 컬럼만 허용한다(투영이 SET n += properties로 원본 값을 그대로 쓰기 때문에
  // 문자열이 들어가면 집계·범위 질의가 조용히 어긋난다).
  private static void checkPropertyType(
      String entityType, OntologyResponse.Property prop, String columnName, String columnType) {
    String want = prop.dataType();
    String actual = incompatibleColumnKind(want, columnType);
    if (actual == null) {
      return;
    }
    throw new IllegalArgumentException(
        String.format(
            "%s의 속성 '%s'(%s)에 %s 컬럼 '%s'(%s)을 연결할 수 없습니다",
            entityType, prop.name(), want, koreanTypeName(actual), columnName, columnType));
  }

  /**
   * 속성 자료형(want)과 컬럼 타입이 호환되지 않으면 컬럼의 축약 타입(number|date|text)을, 호환되면 null 을 돌려준다.
   *
   * <p>매핑 저장·활성화(checkPropertyType)와 지식 모델의 속성 자료형 변경(WD-185, MappingReferenceService)이 같은 규칙을 써야
   * 한다 — 한쪽만 고치면 "자료형 변경은 통과했는데 매핑 재저장이 400" 같은 어긋남이 다시 생긴다. 그래서 규칙은 여기 한 곳에만 둔다. 미지정·text 속성은 판정
   * 대상이 아니고(text 는 모든 컬럼을 문자열로 담을 수 있다), 모르는 컬럼 타입도 막지 않는다(과소차단).
   */
  static String incompatibleColumnKind(String want, String columnType) {
    if (want == null || want.isBlank() || "text".equalsIgnoreCase(want)) {
      return null; // 미지정 속성은 판정 대상이 아니고, text는 모두 허용
    }
    String actual = collapseColumnType(columnType);
    if (actual == null || actual.equals(want.toLowerCase(Locale.ROOT))) {
      return null;
    }
    return actual;
  }

  /**
   * 매핑이 가리키는 필드가 데이터셋에 없을 때의 문구(WD-186). 예: 데이터셋에 없는 필드입니다: memo (Building.note)
   *
   * <p>필드를 지우거나 이름을 바꾸는 경로는 이제 매핑을 함께 지키지만(MappingReferenceService), 그 전에 어긋난 매핑이 남아 있을 수 있어 저장·활성화
   * 검증이 마지막으로 알린다.
   */
  static String missingFieldMessage(String column, String mappingLabel) {
    return "데이터셋에 없는 필드입니다: " + column + " (" + mappingLabel + ")";
  }

  /** 매핑 항목 표기 — 엔티티 이름(nameColumn) 연결. 예: Building 이름 */
  static String nameColumnLabel(String entityType) {
    return entityType + " 이름";
  }

  /** 매핑 항목 표기 — 속성 연결. 예: Building.note */
  static String propertyLabel(String entityType, String propertyName) {
    return entityType + "." + propertyName;
  }

  // 오류 메시지용 축약 타입 한글 표기. 자료형 변경 거절 문구(MappingReferenceService)도 같은 표기를 쓴다.
  static String koreanTypeName(String collapsed) {
    return switch (collapsed) {
      case "number" -> "숫자";
      case "date" -> "날짜";
      default -> "텍스트";
    };
  }

  private String serialize(MappingSpec spec) {
    try {
      return objectMapper.writeValueAsString(spec);
    } catch (JacksonException e) {
      throw new IllegalArgumentException("매핑 직렬화 실패", e);
    }
  }

  private MappingSpec deserialize(String json) {
    try {
      return objectMapper.readValue(json, MappingSpec.class);
    } catch (JacksonException e) {
      throw new IllegalStateException("매핑 역직렬화 실패", e);
    }
  }
}
