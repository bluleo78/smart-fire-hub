package com.smartfirehub.ontology.element;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.platformdb.OutboxWakeupChannel;
import com.smartfirehub.mapping.service.MappingReferenceService;
import com.smartfirehub.ontology.OntologyRules;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.CreateRelationRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.EntityTypeDeletion;
import com.smartfirehub.ontology.element.dto.ElementDtos.EntityTypeMutation;
import com.smartfirehub.ontology.element.dto.ElementDtos.PatchOntologyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.PropertyMutation;
import com.smartfirehub.ontology.element.dto.ElementDtos.RelationMutation;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateEntityTypeRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdatePropertyRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.UpdateRelationRequest;
import com.smartfirehub.ontology.element.dto.ElementDtos.VersionOnly;
import com.smartfirehub.ontology.exception.OntologyElementNotFoundException;
import com.smartfirehub.ontology.repository.OntologyElementRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import com.smartfirehub.user.repository.UserRepository;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

// 지식 모델의 요소(타입·속성·관계) 단위 편집. 전체 스키마를 왕복시키던 원샷 PUT(OntologyService의
// updateOntology — S2 Task 7에서 삭제됨)과 달리 한 요소만 바꾸므로 낙관적 잠금(baseVersion/409)이
// 필요 없다 — 서로 다른 요소를 고치는 것은 충돌이 아니다.
// WD-1671(도메인은 WD-1716): 같은 요소(또는 온톨로지 도메인)의 같은 칸을 동시에 고치는 경우만
// 칸 단위 기준값(expected)으로 막는다 — 요청한 칸 중 기준값이 있는 칸만 행 잠금(assertEditable) 뒤에 지금 값과 비교해 다르면 409
// EDIT_CONFLICT. 기준값이 없으면 예전처럼 last-write-wins 다.
// 대신 모든 뮤테이션이 schema_version을 올려, 클라이언트가 "남이 바꿨는지"를 감지할 수 있게 한다.
@Service
@RequiredArgsConstructor
public class OntologyElementService {

  private final OntologyElementRepository elementRepository;
  private final OntologyRepository ontologyRepository;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;
  // WD-129: 데이터셋 매핑은 요소를 이름으로 참조한다 — 이름 변경은 매핑에 연쇄 반영하고, 매핑이 쓰는 요소의 삭제는 막는다.
  // 같은 트랜잭션에 합류하므로 지식 모델 변경과 매핑 갱신이 함께 커밋/롤백된다.
  private final MappingReferenceService mappingReferences;

  // WD-1670: 타입 삭제·이름 바꾸기의 그래프(Neo4j) 반영은 이 요청이 직접 하지 않는다 — 같은 트랜잭션에서 작업 행만 적고, 커밋 뒤
  // 워커(GraphSyncJobWorker)가 ai-agent 를 불러 맞춘다. 그래프 저장소가 느리거나 내려가 있어도 타입 편집은 PG 만으로 끝난다.
  private final GraphSyncJobRepository graphSyncJobRepository;
  // 작업 행이 커밋된 뒤 워커를 깨우는 신호(알림 워커와 같은 채널 — 헛깨움은 빈 순회라 무해). 실패는 채널이 삼킨다.
  private final OutboxWakeupChannel outboxWakeupChannel;

  // 검증 규칙·상수·문구는 OntologyRules가 단일 소유한다 — 여기에 다시 선언하지 않는다.
  // 프론트 e2e가 문구로 단언하므로, 두 서비스가 같은 문구를 쓴다는 보장이 주석 규약이 아니라
  // 같은 코드를 부른다는 사실에서 나와야 한다.

  // 편집 가능 상태인지 확인하고 현재 status를 돌려준다.
  // archived 거부 사유: 그 스키마로 이미 적재된 데이터와 어긋나기 때문이며, 고치려면 먼저 복귀시켜야
  // 한다(전체 스키마 PUT 시절에도 같은 이유로 거부했다 — 이제 이 규칙의 유일한 소유자가 여기다).
  // WD-129: 모든 요소 뮤테이션의 첫 호출이라 여기서 온톨로지 행을 잠근다(lockAndFindStatus 주석) — 이후 읽는 현재 이름·
  // 매핑 사용 여부가 잠금 뒤의 커밋된 값이어야 동시 리네임(A→B, A→C)이나 매핑 저장과 어긋나지 않는다. 이 호출보다 앞에 다른
  // 조회를 두지 말 것.
  public String assertEditable(long ontologyId) {
    String status = ontologyRepository.lockAndFindStatus(ontologyId);
    if ("archived".equals(status)) {
      throw new IllegalStateException("은퇴한 지식 모델은 편집할 수 없습니다. 먼저 복귀시키세요.");
    }
    return status;
  }

  public int bumpVersion(long ontologyId) {
    return elementRepository.bumpVersion(ontologyId);
  }

  // 현재 요청 사용자 id. SecurityContext 의 principal 이 Long(userId)일 때만 값이 있고, 없으면 null 이다(내부 호출 등).
  private Long currentUserId() {
    var auth = SecurityContextHolder.getContext().getAuthentication();
    return auth != null && auth.getPrincipal() instanceof Long userId ? userId : null;
  }

  // WD-1670: 엔티티 타입 하나의 그래프 반영 작업을 같은 트랜잭션에서 적고, 커밋되면 워커를 깨운다.
  // 모든 검증·PG 쓰기를 마친 뒤 부른다 — 거절되거나 롤백된 요청이 작업 행을 남기지 않게(행도 같은 트랜잭션이라 롤백과 함께 사라진다).
  // 깨우기는 afterCommit 에서만 한다: 롤백이면 신호를 보내지 않고, 커밋 전에 보내면 워커가 아직 안 보이는 행을 놓친다.
  // 요청자가 없으면(principal 없음) null 로 적는다 — 던지지 않는다. 워커가 그 행을 실패로 기록한다.
  // 트랜잭션 밖에서 불리면(동기화 비활성) 깨우기는 생략한다 — 30초 폴링이 잡는다.
  private void enqueueGraphSync(long ontologyId, long entityTypeId) {
    graphSyncJobRepository.enqueue(ontologyId, entityTypeId, currentUserId());
    wakeAfterCommit();
  }

  // WD-1673: 관계 하나의 그래프 반영 작업(kind=RELATION)을 같은 트랜잭션에서 적는다.
  // 편집 시점의 옛 이름·끝점 타입 id 를 함께 적는 이유: 워커가 돌 때 관계가 이미 PG 에서 사라졌어도 ai-agent 가 옛 간선을 찾아야 한다.
  // 이름을 연달아 바꿔도 old_name 은 처음 이름으로 남는다(저장소가 합친다). 검증·PG 쓰기를 모두 마친 뒤 부른다.
  private void enqueueRelationSync(long ontologyId, OntologyResponse.Triple current, long relId) {
    graphSyncJobRepository.enqueueRelation(
        ontologyId,
        relId,
        current.relation(),
        current.subjectTypeId(),
        current.objectTypeId(),
        currentUserId());
    wakeAfterCommit();
  }

  // 커밋된 뒤에만 워커를 깨운다(롤백이면 신호 없음, 커밋 전이면 워커가 행을 못 본다). 트랜잭션 밖이면 30초 폴링에 맡긴다.
  private void wakeAfterCommit() {
    if (!TransactionSynchronizationManager.isSynchronizationActive()) return;
    TransactionSynchronizationManager.registerSynchronization(
        new TransactionSynchronization() {
          @Override
          public void afterCommit() {
            outboxWakeupChannel.publish();
          }
        });
  }

  // 요소 단위 감사 로그. 기존 ONTOLOGY_UPDATE 한 줄로 뭉뚱그리던 것을 행위별로 남긴다 —
  // 자동 저장에서는 "누가 언제 무엇을 바꿨나"가 유일한 추적 수단이다.
  public void audit(String action, long ontologyId, String detail) {
    Long userId = currentUserId();
    if (userId == null) return;
    userRepository
        .findById(userId)
        .ifPresent(
            u ->
                auditLogService.log(
                    userId,
                    u.username(),
                    action,
                    "ontology",
                    String.valueOf(ontologyId),
                    detail,
                    null,
                    null,
                    "SUCCESS",
                    null,
                    null));
  }

  @Transactional
  public VersionOnly patchDomain(long ontologyId, PatchOntologyRequest rawReq) {
    assertEditable(ontologyId);
    String currentDomain = ontologyRepository.findById(ontologyId).domain();
    // 앞뒤 공백을 걷은 복사본으로 검증·중복 판정·저장한다(WD-2070). 저장된 값 그대로의 재전송은 다듬지 않는다.
    PatchOntologyRequest req =
        new PatchOntologyRequest(
            OntologyRules.trimNewName(rawReq.domain(), currentDomain), rawReq.expected());
    // 여기서는 옛 기준(null·공백)만 거른다 — 옛 도메인을 그대로 다시 보내는 저장은 막지 않는다(WD-2069).
    OntologyRules.requireDomain(req.domain(), false);
    // OntologyService.createOntology와 동일한 사전 검사 — 없으면 V79 부분 유니크 인덱스 위반이
    // 영문 "Data integrity violation: duplicate entry" 409로 새어나간다(createOntology 주석 참조).
    // 자기 자신의 현재 도메인으로 재제출(no-op 변경)하는 경우는 예외로 둔다 — existsLiveDomain은
    // 이 온톨로지 자신도 살아있으면 포함해서 세므로, 새 값이 현재 값과 같을 때 검사하면 항상
    // 자기 자신과 충돌해 정상적인 재제출까지 거부하게 된다.
    // WD-1716: 행 잠금 뒤 기준값을 지금 도메인과 비교한다. 길이·중복 검사보다 먼저 — 낡은 기준값은 중복 오류가 아니라 충돌이다.
    if (req.expected() != null && req.expected().conflictsWith(req, currentDomain)) {
      throw new EditConflictException(editConflictMessage("도메인을"));
    }
    // 도메인 이름 바꾸기도 형제 이름과 같은 길이 상한(WD-1495) — 상한 전에 저장된 긴 도메인은 이름을 바꿀 때 줄이게 한다.
    // 현재 값 그대로의 재제출(no-op)은 길이·중복 검사를 모두 건너뛴다 — 건드리지 않은 긴 도메인이 자동 저장에서 오류가 되면 안 된다.
    if (!req.domain().equals(currentDomain)) {
      // 새 도메인은 보이는 글자가 있어야 한다(WD-2069).
      OntologyRules.requireDomain(req.domain(), true);
      OntologyRules.validateDomainLength(req.domain(), true);
      if (ontologyRepository.existsLiveDomain(req.domain())) {
        throw new IllegalStateException("이미 같은 도메인의 지식 모델이 있습니다: " + req.domain());
      }
    }
    elementRepository.updateDomain(ontologyId, req.domain());
    int version = bumpVersion(ontologyId);
    audit("ONTOLOGY_DOMAIN_UPDATE", ontologyId, "도메인 변경 — " + req.domain());
    return new VersionOnly(version);
  }

  @Transactional
  public EntityTypeMutation addEntityType(long ontologyId, CreateEntityTypeRequest rawReq) {
    // 앞뒤 공백을 제거한 복사본으로 검증·중복 판정·저장한다(WD-1679).
    CreateEntityTypeRequest req =
        new CreateEntityTypeRequest(
            OntologyRules.trimName(rawReq.type()),
            rawReq.description(),
            rawReq.naming(),
            rawReq.resolution());
    assertEditable(ontologyId);
    OntologyRules.validateEntityTypeCommon(
        req.type(), req.description(), req.naming(), req.resolution());
    if (elementRepository.findTypeNames(ontologyId).contains(req.type())) {
      throw OntologyRules.duplicateEntityTypeName(req.type());
    }
    long entityTypeId = elementRepository.insertEntityType(ontologyId, req);
    int version = bumpVersion(ontologyId);
    audit("ONTOLOGY_TYPE_ADD", ontologyId, "엔티티 타입 추가 — " + req.type());
    return new EntityTypeMutation(version, findEntityType(ontologyId, entityTypeId));
  }

  @Transactional
  public EntityTypeMutation updateEntityType(
      long ontologyId, long entityTypeId, UpdateEntityTypeRequest rawReq) {
    assertEditable(ontologyId);
    String currentName = requireType(ontologyId, entityTypeId);
    // 새 이름도 trim 한 복사본으로 다룬다(WD-1679). 저장된 옛 이름(공백 포함)을 그대로 보내면 다듬지 않고(WD-2070),
    // 공백 없는 이름으로 바꾸는 것은 정상 리네임으로 허용된다.
    UpdateEntityTypeRequest req =
        new UpdateEntityTypeRequest(
            OntologyRules.trimNewName(rawReq.type(), currentName),
            rawReq.description(),
            rawReq.naming(),
            rawReq.resolution(),
            rawReq.expected());
    // WD-1671: 행 잠금 뒤 현재 값과 칸 단위로 비교한다(잠금 전에 읽으면 동시 저장과 어긋난다).
    if (req.expected() != null
        && req.expected().hasComparable(req)
        && req.expected().conflictsWith(req, findEntityType(ontologyId, entityTypeId))) {
      throw new EditConflictException(editConflictMessage("엔티티 타입을"));
    }

    // null = 변경 없음. 값이 온 필드만 검증한다.
    if (req.type() != null) {
      // 이름이 실제로 바뀔 때만 검증한다(WD-1187 리뷰 후속) — 저장된 이름을 그대로 다시 보내는 저장(설명만 고침 등)이
      // 상한 전에 저장된 긴 이름 때문에 막히지 않게. 자기 자신으로의 "리네임"은 중복도 아니다.
      if (!req.type().equals(currentName)) {
        OntologyRules.validateEntityTypeName(req.type());
        if (elementRepository.findTypeNames(ontologyId).contains(req.type())) {
          throw OntologyRules.duplicateEntityTypeName(req.type());
        }
      }
    }
    if (req.resolution() != null) {
      OntologyRules.validateResolution(
          req.resolution(), req.type() == null ? currentName : req.type());
    }

    boolean renamed = req.type() != null && !req.type().equals(currentName);
    elementRepository.updateEntityType(entityTypeId, req);
    // WD-129: 이름이 실제로 바뀐 경우에만 매핑(draft·active)의 entityType 을 새 이름으로 맞춘다.
    if (renamed) {
      mappingReferences.renameEntityType(ontologyId, currentName, req.type());
    }
    int version = bumpVersion(ontologyId);
    // WD-1670: 이름이 실제로 바뀔 때만 그래프 노드 type 을 맞출 일을 적는다(설명만 수정·같은 이름 재전송은 행 없음).
    // 모든 검증과 PG 쓰기가 끝난 뒤라 거절된 요청은 행을 남기지 않는다. 같은 타입을 연달아 바꾸면 행은 하나이고 세대만 오른다.
    if (renamed) {
      enqueueGraphSync(ontologyId, entityTypeId);
    }
    audit(
        "ONTOLOGY_TYPE_UPDATE",
        ontologyId,
        "엔티티 타입 수정 — " + currentName + (req.type() == null ? "" : " → " + req.type()));
    return new EntityTypeMutation(version, findEntityType(ontologyId, entityTypeId));
  }

  @Transactional
  public EntityTypeDeletion deleteEntityType(long ontologyId, long entityTypeId) {
    String status = assertEditable(ontologyId);
    String name = requireType(ontologyId, entityTypeId);

    // active의 완전성 게이트 — 운영 중인 스키마를 빈 껍데기로 만들 수 없다.
    // draft는 미완성인 채로 둘 수 있다(완전성은 활성화 시점에 검사된다).
    if ("active".equals(status) && elementRepository.countEntityTypes(ontologyId) <= 1) {
      throw new IllegalArgumentException("엔티티 타입은 최소 1개 이상이어야 합니다.");
    }
    // WD-129: 매핑이 이 타입을 쓰면 409 — 지우면 매핑이 없는 타입을 가리킨 채 남는다. 타입 하나만 보면 그 속성과 함께 지워질
    // 관계를 매핑한 경우까지 덮인다(MappingReferenceService.usesType 주석).
    mappingReferences.assertEntityTypeUnused(ontologyId, name);

    // FK CASCADE가 지우기 "전에" 무엇이 함께 사라지는지 확보한다.
    List<Long> deletedRelationIds = elementRepository.findRelationIdsTouching(entityTypeId);
    elementRepository.deleteEntityType(entityTypeId);
    int version = bumpVersion(ontologyId);
    // WD-1670: 모든 검사와 PG 쓰기가 끝난 뒤 그래프 노드 정리를 작업 행으로 넘긴다 — 노드는 커밋 뒤 워커가 지운다(삭제된 타입의
    // 행은 FK 없이 남아 그 일을 맡는다). 그래서 지운 노드 수는 응답 시점에 알 수 없어 deletedNodeCount 는 늘 null 이다.
    enqueueGraphSync(ontologyId, entityTypeId);
    audit(
        "ONTOLOGY_TYPE_DELETE",
        ontologyId,
        "엔티티 타입 삭제 — "
            + name
            + " (참조 관계 "
            + deletedRelationIds.size()
            + "건 함께 삭제, 그래프 노드는 뒤에서 정리)");
    return new EntityTypeDeletion(version, deletedRelationIds, null);
  }

  // 충돌 안내 문구 — 대상(도메인·엔티티 타입·속성·관계)만 바뀐다.
  // 대상마다 받침이 달라 목적격 조사(을/를)는 고정 라벨을 아는 호출부가 붙여 넘긴다.
  private static String editConflictMessage(String target) {
    return "다른 사용자가 이 " + target + " 먼저 수정했습니다. 다시 불러온 뒤 저장하세요.";
  }

  // 대상 타입이 이 온톨로지에 실제로 있는지 확인하고 현재 이름을 돌려준다.
  // 없으면 404다 — 낡은 화면이 이미 사라진 요소를 지목한 경우이고, 클라이언트는 이 코드를 보고
  // 사용자에게 에러를 띄우는 대신 조용히 온톨로지를 재조회해 화면을 맞춘다(400이면 구분이 안 된다).
  // 다른 온톨로지에 속한 id도 같은 경로다 — 이 온톨로지 기준으로는 존재하지 않는 것이 맞다.
  private String requireType(long ontologyId, long entityTypeId) {
    String name = elementRepository.findTypeName(ontologyId, entityTypeId);
    if (name == null) {
      throw new OntologyElementNotFoundException("존재하지 않는 엔티티 타입입니다: " + entityTypeId);
    }
    return name;
  }

  private OntologyResponse.EntityType findEntityType(long ontologyId, long entityTypeId) {
    return ontologyRepository.findById(ontologyId).entities().stream()
        .filter(e -> entityTypeId == e.id())
        .findFirst()
        .orElseThrow(() -> new IllegalStateException("방금 저장한 엔티티 타입을 찾을 수 없습니다: " + entityTypeId));
  }

  @Transactional
  public PropertyMutation addProperty(
      long ontologyId, long entityTypeId, CreatePropertyRequest rawReq) {
    // 앞뒤 공백을 걷은 복사본으로 검증·중복 판정·저장한다(WD-2070).
    CreatePropertyRequest req =
        new CreatePropertyRequest(
            OntologyRules.trimName(rawReq.name()),
            rawReq.description(),
            rawReq.dataType(),
            rawReq.unit());
    assertEditable(ontologyId);
    String typeName = requireType(ontologyId, entityTypeId);
    validatePropertyName(
        req.name(), typeName, elementRepository.findPropertyNames(entityTypeId), null);
    OntologyRules.validatePropertyCommon(req.description(), req.dataType(), typeName, req.name());

    long propertyId = elementRepository.insertProperty(entityTypeId, req);
    int version = bumpVersion(ontologyId);
    audit("ONTOLOGY_PROPERTY_ADD", ontologyId, "속성 추가 — " + typeName + "." + req.name());
    return new PropertyMutation(version, findProperty(ontologyId, entityTypeId, propertyId));
  }

  @Transactional
  public PropertyMutation updateProperty(
      long ontologyId, long entityTypeId, long propertyId, UpdatePropertyRequest rawReq) {
    assertEditable(ontologyId);
    String typeName = requireType(ontologyId, entityTypeId);
    String currentName = requireProperty(entityTypeId, propertyId);
    // 새 이름의 앞뒤 공백을 걷되, 저장된 이름 그대로면 둔다(WD-2070).
    UpdatePropertyRequest req =
        new UpdatePropertyRequest(
            OntologyRules.trimNewName(rawReq.name(), currentName),
            rawReq.description(),
            rawReq.dataType(),
            rawReq.unit(),
            rawReq.expected());
    // WD-1671: 행 잠금 뒤 요청한 칸의 기준값을 지금 값과 비교한다.
    if (req.expected() != null
        && req.expected().hasComparable(req)
        && req.expected().conflictsWith(req, findProperty(ontologyId, entityTypeId, propertyId))) {
      throw new EditConflictException(editConflictMessage("속성을"));
    }

    if (req.name() != null) {
      validatePropertyName(
          req.name(), typeName, elementRepository.findPropertyNames(entityTypeId), currentName);
    }
    if (req.dataType() != null && !OntologyRules.DATA_TYPES.contains(req.dataType())) {
      throw OntologyRules.invalidDataType(req.name() == null ? currentName : req.name());
    }
    // WD-185: 자료형이 실제로 바뀔 때만, 이 속성에 컬럼을 연결한 매핑과 새 자료형이 맞는지 본다(맞지 않으면 409). 같은 값 재제출은
    // 검사하지 않는다 — 이미 어긋난 옛 매핑 때문에 무변경 저장까지 막히면 안 된다. 매핑은 아직 옛 이름을 들고 있으므로(이름 연쇄는
    // 아래에서 일어난다) 현재 이름으로 찾는다. 온톨로지 행 잠금(assertEditable) 뒤라 WD-129 와 같은 잠금 순서다.
    boolean typeChanged =
        req.dataType() != null
            && !req.dataType()
                .equals(findProperty(ontologyId, entityTypeId, propertyId).dataType());
    if (typeChanged) {
      mappingReferences.assertDataTypeCompatible(ontologyId, typeName, currentName, req.dataType());
    }

    elementRepository.updateProperty(propertyId, req);
    // WD-129: 이 타입의 매핑 안에서만 속성명을 새 이름으로 맞춘다(속성명은 타입 안에서만 유일).
    if (req.name() != null && !req.name().equals(currentName)) {
      mappingReferences.renameProperty(ontologyId, typeName, currentName, req.name());
    } else if (typeChanged) {
      // 자료형만 바뀌면 매핑은 그대로라 따로 등록한다(이름도 바뀌면 위에서 이미 등록했다).
      mappingReferences.requestSyncForProperty(ontologyId, typeName, currentName);
    }
    int version = bumpVersion(ontologyId);
    audit("ONTOLOGY_PROPERTY_UPDATE", ontologyId, "속성 수정 — " + typeName + "." + currentName);
    return new PropertyMutation(version, findProperty(ontologyId, entityTypeId, propertyId));
  }

  @Transactional
  public VersionOnly deleteProperty(long ontologyId, long entityTypeId, long propertyId) {
    assertEditable(ontologyId);
    String typeName = requireType(ontologyId, entityTypeId);
    String name = requireProperty(entityTypeId, propertyId);
    // WD-129: 매핑이 이 속성을 쓰면 409.
    mappingReferences.assertPropertyUnused(ontologyId, typeName, name);

    elementRepository.deleteProperty(propertyId);
    int version = bumpVersion(ontologyId);
    audit("ONTOLOGY_PROPERTY_DELETE", ontologyId, "속성 삭제 — " + typeName + "." + name);
    return new VersionOnly(version);
  }

  private String requireProperty(long entityTypeId, long propertyId) {
    String name = elementRepository.findPropertyName(entityTypeId, propertyId);
    if (name == null) {
      throw new OntologyElementNotFoundException("존재하지 않는 속성입니다: " + propertyId);
    }
    return name;
  }

  // blank → 예약어 → 중복 순서를 지킨다(#302). 순서를 바꾸면 빈 이름이 "중복"으로 오진단된다.
  // 앞 두 단계는 OntologyRules가 소유하고(문구 단일 소유), 중복만 이 스코프에서 판정한다 —
  // "무엇이 중복인가"는 대상 엔티티 타입을 아는 호출부만 답할 수 있기 때문이다.
  // excludeName은 수정 시 자기 자신을 중복 후보에서 빼기 위한 것이다.
  private void validatePropertyName(
      String name, String typeName, List<String> existing, String excludeName) {
    // 수정 때 저장된 이름을 그대로 다시 보내면 검증하지 않는다(WD-1187 리뷰 후속 — 상한 전에 저장된 긴 이름).
    // excludeName 쪽에서 비교해 null 이름도 아래 blank 검사(400)에 닿게 한다(추가 때는 excludeName 이 null).
    if (excludeName != null && excludeName.equals(name)) {
      return;
    }
    OntologyRules.validatePropertyName(name, typeName);
    if (existing.contains(name)) {
      throw OntologyRules.duplicatePropertyName(typeName, name);
    }
  }

  private OntologyResponse.Property findProperty(
      long ontologyId, long entityTypeId, long propertyId) {
    return findEntityType(ontologyId, entityTypeId).properties().stream()
        .filter(p -> propertyId == p.id())
        .findFirst()
        .orElseThrow(() -> new IllegalStateException("방금 저장한 속성을 찾을 수 없습니다: " + propertyId));
  }

  @Transactional
  public RelationMutation addRelation(long ontologyId, CreateRelationRequest rawReq) {
    // 앞뒤 공백을 걷은 복사본으로 검증·중복 판정·저장한다(WD-2070).
    CreateRelationRequest req =
        new CreateRelationRequest(
            rawReq.subjectTypeId(),
            OntologyRules.trimName(rawReq.relation()),
            rawReq.objectTypeId(),
            rawReq.description());
    assertEditable(ontologyId);
    // 끝점이 이 온톨로지의 타입인지 확인한다 — id만 맞으면 남의 온톨로지 타입을 끌어와
    // 온톨로지 경계를 넘는 관계가 생긴다. requireType이 소속까지 함께 본다.
    if (req.subjectTypeId() == null || req.objectTypeId() == null) {
      throw new IllegalArgumentException("관계의 subject/object 타입 id는 필수입니다.");
    }
    String subjectName = requireType(ontologyId, req.subjectTypeId());
    String objectName = requireType(ontologyId, req.objectTypeId());

    // blank 검사가 중복 검사보다 먼저다 — 빈 관계명 2건은 트리플 키가 같아 "중복"으로 오진단된다.
    OntologyRules.validateRelationCommon(
        req.relation(), req.description(), subjectName, objectName);
    if (elementRepository.existsTriple(
        ontologyId, req.subjectTypeId(), req.relation(), req.objectTypeId())) {
      throw OntologyRules.duplicateTriple(subjectName, req.relation(), objectName);
    }

    long relationId = elementRepository.insertRelation(ontologyId, req);
    int version = bumpVersion(ontologyId);
    audit(
        "ONTOLOGY_RELATION_ADD",
        ontologyId,
        "관계 추가 — " + subjectName + " -[" + req.relation() + "]-> " + objectName);
    return new RelationMutation(version, findRelation(ontologyId, relationId));
  }

  @Transactional
  public RelationMutation updateRelation(
      long ontologyId, long relationId, UpdateRelationRequest rawReq) {
    assertEditable(ontologyId);
    OntologyResponse.Triple current = requireRelation(ontologyId, relationId);
    // 새 관계명의 앞뒤 공백을 걷되, 저장된 이름 그대로면 둔다(WD-2070).
    UpdateRelationRequest req =
        new UpdateRelationRequest(
            OntologyRules.trimNewName(rawReq.relation(), current.relation()),
            rawReq.description(),
            rawReq.expected());
    // WD-1671: 행 잠금 뒤 요청한 칸의 기준값을 지금 값과 비교한다.
    if (req.expected() != null && req.expected().conflictsWith(req, current)) {
      throw new EditConflictException(editConflictMessage("관계를"));
    }

    if (req.relation() != null) {
      // blank 검사 문구는 OntologyRules가 단일 소유한다 — 여기서 다시 선언하지 않는다.
      // 관계명이 실제로 바뀔 때만 검증한다(WD-1187 리뷰 후속 — 상한 전에 저장된 긴 이름을 그대로 다시 보내는 저장).
      if (!req.relation().equals(current.relation())) {
        OntologyRules.validateRelationName(req.relation(), current.subject(), current.object());
      }
      // 관계명만 바뀌어도 트리플 키가 바뀐다 — 다른 기존 관계와 겹치는지 확인해야 UNIQUE 위반 500을 막는다.
      if (!req.relation().equals(current.relation())
          && elementRepository.existsTriple(
              ontologyId, current.subjectTypeId(), req.relation(), current.objectTypeId())) {
        throw OntologyRules.duplicateTriple(current.subject(), req.relation(), current.object());
      }
    }

    elementRepository.updateRelation(relationId, req);
    // WD-129: 끝점 타입까지 같은 관계 매핑만 새 관계명으로 맞춘다(같은 관계명이 다른 타입 쌍에도 있을 수 있다).
    if (req.relation() != null && !req.relation().equals(current.relation())) {
      mappingReferences.renameRelation(
          ontologyId, current.subject(), current.relation(), req.relation(), current.object());
    }
    int version = bumpVersion(ontologyId);
    // WD-1673: 이름이 실제로 바뀐 때만 그래프 반영 작업을 적는다(설명만 바꾸면 그래프에 영향이 없다).
    if (req.relation() != null && !req.relation().equals(current.relation())) {
      enqueueRelationSync(ontologyId, current, relationId);
    }
    audit(
        "ONTOLOGY_RELATION_UPDATE",
        ontologyId,
        "관계 수정 — " + current.subject() + " -[" + current.relation() + "]-> " + current.object());
    return new RelationMutation(version, findRelation(ontologyId, relationId));
  }

  @Transactional
  public VersionOnly deleteRelation(long ontologyId, long relationId) {
    assertEditable(ontologyId);
    OntologyResponse.Triple current = requireRelation(ontologyId, relationId);
    // WD-129: 매핑이 이 트리플을 쓰면 409.
    mappingReferences.assertRelationUnused(
        ontologyId, current.subject(), current.relation(), current.object());

    elementRepository.deleteRelation(relationId);
    int version = bumpVersion(ontologyId);
    // WD-1673: 삭제된 관계의 그래프 간선 정리를 작업 행으로 넘긴다(옛 이름·끝점 id 포함).
    enqueueRelationSync(ontologyId, current, relationId);
    audit(
        "ONTOLOGY_RELATION_DELETE",
        ontologyId,
        "관계 삭제 — " + current.subject() + " -[" + current.relation() + "]-> " + current.object());
    return new VersionOnly(version);
  }

  // 사라진/소속이 다른 관계는 404다 — 사용자 입력 오류(낡은 화면이 이미 지운 관계를 지목한 경우).
  private OntologyResponse.Triple requireRelation(long ontologyId, long relationId) {
    return ontologyRepository.findById(ontologyId).relations().stream()
        .filter(t -> relationId == t.id())
        .findFirst()
        .orElseThrow(() -> new OntologyElementNotFoundException("존재하지 않는 관계입니다: " + relationId));
  }

  // requireRelation과 본문이 같지만 의도적으로 분리한다 — 이쪽은 저장 직후 자기 데이터가
  // 사라진 경우(서버 결함)이므로 사용자 입력 오류(404)가 아니라 500으로 다뤄야 한다.
  private OntologyResponse.Triple findRelation(long ontologyId, long relationId) {
    return ontologyRepository.findById(ontologyId).relations().stream()
        .filter(t -> relationId == t.id())
        .findFirst()
        .orElseThrow(() -> new IllegalStateException("방금 저장한 관계를 찾을 수 없습니다: " + relationId));
  }
}
