package com.smartfirehub.ontology.service;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.exception.ExternalServiceException;
import com.smartfirehub.global.security.DelegationHeaders;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.ontology.OntologyRules;
import com.smartfirehub.ontology.dto.CreateOntologyRequest;
import com.smartfirehub.ontology.dto.GraphAccessResponse;
import com.smartfirehub.ontology.dto.GraphResponse;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.dto.OntologySummary;
import com.smartfirehub.ontology.exception.OntologyNotFoundException;
import com.smartfirehub.ontology.graphread.GraphReadGate;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import com.smartfirehub.user.repository.UserRepository;
import java.io.IOException;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.TimeoutException;
import java.util.stream.Stream;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientException;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import reactor.core.publisher.Mono;
import reactor.util.retry.Retry;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

// 온톨로지 스키마는 api DB 단일 소유(OntologyRepository), 전체 그래프(/graph)는 ai-agent(Neo4j) 프록시.
// B-2a 소스 플립: 과거 getOntology 프록시를 DB 읽기로 교체했다(getGraph 는 프록시 유지).
@Slf4j
@Service
public class OntologyService {
  // 지식그래프 조회 실패 시 사용자에게 내려가는 고정 문구(WD-869) — WebClient 원문에는 내부 호스트·포트·경로가
  // 들어 있어 응답으로 새면 인프라 구성이 노출된다. 원문은 서버 로그로만 남긴다.
  private static final String GRAPH_READ_FAILED_MESSAGE = "지식그래프 조회에 실패했습니다. 잠시 후 다시 시도해 주세요.";

  // ai-agent 무응답 시 서블릿 스레드 고갈 방지용 블로킹 타임아웃(getGraph 프록시 전용).
  private static final Duration BLOCK_TIMEOUT = Duration.ofSeconds(40);

  // 온톨로지 생명주기 상태 전체 집합 — listOntologies(필터 검증)와 createOntology(status 검증)가
  // 각자 다른 형태(List.contains vs 연쇄 equals)로 같은 판정을 중복하던 것을 하나로 통일했다.
  private static final Set<String> VALID_STATUSES = Set.of("draft", "active", "archived");

  private final WebClient webClient;
  private final OntologyRepository ontologyRepository;
  private final AuditLogService auditLogService;
  private final UserRepository userRepository;
  // WD-28 지식그래프 읽기 게이트 — 출처 데이터셋을 전부 볼 수 있어야 그래프를 내준다.
  private final GraphReadGate graphReadGate;
  // ai-agent 오류 본문의 code 필드를 읽기 위한 공용 ObjectMapper(스프링 빈).
  private final ObjectMapper objectMapper;
  // WD-31⑤ 출처 판정·기록 — 요청자 자격, 데이터셋 가드, 공유 호스팅(채팅+임베딩), 출처 저장소.
  private final ClearanceResolver clearanceResolver;
  private final DatasetAccessGuard datasetAccessGuard;
  private final AiHostingResolver aiHostingResolver;
  private final GraphOntologySourceRepository sourceRepository;

  public OntologyService(
      @Value("${agent.url}") String agentUrl,
      @Value("${agent.internal-token}") String internalToken,
      OntologyRepository ontologyRepository,
      AuditLogService auditLogService,
      UserRepository userRepository,
      GraphReadGate graphReadGate,
      ObjectMapper objectMapper,
      ClearanceResolver clearanceResolver,
      DatasetAccessGuard datasetAccessGuard,
      AiHostingResolver aiHostingResolver,
      GraphOntologySourceRepository sourceRepository) {
    this.webClient =
        AppJsonWebClients.webClientBuilder()
            .baseUrl(agentUrl)
            // 지식그래프(/agent/graph)는 한 온톨로지를 페이지네이션 없이 한 번에 내려주므로 응답이
            // 수 MB까지 커진다(운영 기준 노드 3천/엣지 7천 ≈ 1.5MB, 요소당 약 148B). WebClient 기본
            // 버퍼 한도는 256KB라 이 설정이 없으면 노드 1,400개 수준에서 이미 DataBufferLimitException
            // 으로 502가 났다. 다른 ai-agent 호출부(AiAgentProxyService 등)의 10MB보다 큰 32MB를 쓰는
            // 이유는 그래프만 유일하게 통째로 내려오기 때문이다. 이제 온톨로지 스코프가 걸려 있으므로
            // 기준은 "가장 큰 단일 온톨로지"다 — 한도는 할당이 아니라 상한이라 넉넉히 둬도 비용이 없고,
            // 줄여서 얻을 것은 없다. 그 이상은 한도로 될 일이 아니다(페이지네이션이 필요하고,
            // 프론트 캔버스가 먼저 한계에 닿는다).
            .codecs(c -> c.defaultCodecs().maxInMemorySize(32 * 1024 * 1024))
            .defaultHeader("Authorization", "Internal " + internalToken)
            .build();
    this.ontologyRepository = ontologyRepository;
    this.auditLogService = auditLogService;
    this.userRepository = userRepository;
    this.graphReadGate = graphReadGate;
    this.objectMapper = objectMapper;
    this.clearanceResolver = clearanceResolver;
    this.datasetAccessGuard = datasetAccessGuard;
    this.aiHostingResolver = aiHostingResolver;
    this.sourceRepository = sourceRepository;
  }

  // id 스코프 조회.
  public OntologyResponse getById(long ontologyId) {
    return ontologyRepository.findById(ontologyId);
  }

  // 온톨로지 목록(요약).
  // statusParam: null 또는 미지정 → active만(바인딩 후보). "all" → 전체. 그 외는 해당 상태만.
  // 기본값을 active로 둔 이유: 이 목록의 주 소비자가 "어디에 연결할까"를 고르는 화면이기 때문이다.
  // 전체가 필요한 관리 화면만 명시적으로 all을 넘긴다.
  public List<OntologySummary> listOntologies(String statusParam) {
    String filter = (statusParam == null || statusParam.isBlank()) ? "active" : statusParam;
    List<OntologySummary> summaries;
    if ("all".equals(filter)) {
      summaries = ontologyRepository.findAllSummaries((String) null);
    } else {
      if (!VALID_STATUSES.contains(filter)) {
        throw new IllegalArgumentException("알 수 없는 상태입니다: " + filter);
      }
      summaries = ontologyRepository.findAllSummaries(filter);
    }
    return summaries;
  }

  // 하위호환 — 무인자 호출은 기본값(active)과 동일하게 동작한다.
  // 주의: 이 서비스 메서드의 "무인자"는 active-only를 뜻하고, OntologyRepository의 무인자
  // findAllSummaries()는 전체를 뜻한다 — 계층별로 무인자 기본값의 의미가 다르니 혼동하지 말 것.
  public List<OntologySummary> listOntologies() {
    return listOntologies(null);
  }

  // 신규 온톨로지 생성 — 검증(IllegalArgumentException→400) 후 삽입, 새 id 반환.
  // @Transactional: 온톨로지 삽입과 출처(graph_ontology_source) 기록을 한 트랜잭션으로 묶는다 — 출처 기록이 실패했는데
  // 온톨로지만 남으면 그래프 읽기 게이트(WD-28)가 "출처 없음 = 열림"으로 판정해 표본 등급을 따르지 않게 된다.
  @Transactional
  public long createOntology(CreateOntologyRequest rawReq) {
    // 도메인·타입·속성·관계 이름과 관계 끝점의 앞뒤 공백을 제거한 복사본을 쓴다(WD-1679, WD-2070) — 공백만 다른 중복을
    // 잡고, 관계가 trim 전 이름이 아니라 trim 된 타입을 가리키게 한다. 저장된 문서를 보는 changeStatus 는 건드리지 않는다.
    CreateOntologyRequest req = trimNames(rawReq);
    // 오타 등 알 수 없는 status 문자열이 통과하면 "active".equals(status)가 false가 되어 완전성
    // 게이트를 조용히 건너뛰고, DB CHECK(status) 제약에서 500으로 터진다 — 여기서 400으로 막는다.
    // VALID_STATUSES는 Set.of() 기반이라 contains(null)이 NPE를 던진다 — 이전 코드(String.equals 연쇄)는
    // null을 안전하게 "알 수 없는 상태"로 처리했으므로, 그 동작을 유지하려면 null을 먼저 걸러야 한다.
    if (req.status() == null || !VALID_STATUSES.contains(req.status())) {
      throw new IllegalArgumentException("알 수 없는 상태입니다: " + req.status());
    }
    // 생성 시점에 archived를 지정하는 것은 의미가 없다 — 은퇴는 운영을 마친 뒤의 상태 전이다.
    if ("archived".equals(req.status())) {
      throw new IllegalArgumentException("archived 상태로는 지식 모델을 생성할 수 없습니다.");
    }
    // active로 만들 때만 완전성(엔티티 ≥1)까지 본다. draft는 빈 껍데기 생성을 허용한다.
    validateCore(
        req.domain(), req.entities(), req.relations(), "active".equals(req.status()), true);

    // 도메인 중복 사전 검사 — 검사 없이 부분 유니크 인덱스(V79)까지 내려가면 DataIntegrityViolationException이
    // "Data integrity violation: duplicate entry" 라는 영문 DB 문구로 번역돼(#GlobalExceptionHandler)
    // 생성 다이얼로그 도메인 필드 아래에 그대로 노출된다. 여기서 한국어 409로 먼저 막는다.
    // 인덱스가 archived를 제외하므로 이 검사도 archived를 빼고 살아있는 것만 본다 — 그래야 은퇴한 온톨로지와
    // 같은 이름의 후속 온톨로지를 만들 수 있다는 전제가 여기서도 깨지지 않는다.
    if (ontologyRepository.existsLiveDomain(req.domain())) {
      throw new IllegalStateException("이미 같은 도메인의 지식 모델이 있습니다: " + req.domain());
    }

    requireSourceDatasetsAllowed(req.sourceDatasetIds());

    long id = ontologyRepository.createOntology(req);
    // 판정을 통과한 출처만 기록한다(멱등 — 중복 id 는 한 행).
    req.sourceDatasetIds().forEach(dsId -> sourceRepository.record(id, dsId));

    // 감사 로그 — 신규 생성된 온톨로지의 실제 id를 entityId로 기록한다(레거시처럼 "1" 고정 아님).
    var auth = SecurityContextHolder.getContext().getAuthentication();
    if (auth != null && auth.getPrincipal() instanceof Long userId) {
      userRepository
          .findById(userId)
          .ifPresent(
              u ->
                  auditLogService.log(
                      userId,
                      u.username(),
                      "ONTOLOGY_CREATE",
                      "ontology",
                      String.valueOf(id),
                      "지식 모델 생성 — domain=" + req.domain(),
                      null,
                      null,
                      "SUCCESS",
                      null,
                      null));
    }

    return id;
  }

  /**
   * WD-31⑤ 출처 데이터셋 판정(보충 스펙 §2.2). 추론 표본은 채팅 공급자로 갔고 결과 온톨로지는 공유 저장소이므로 각 출처에 VIEW + AI(공유 호스팅 규칙
   * forShare) + SHARE 를 요구한다.
   *
   * <p>사실은 한 번에 읽고(N+1 없음), VIEW 를 전부 먼저 판정한다 — 볼 수 없는 id 는 없는 id 와 같은 404(존재 은닉). requireView 의 AI
   * 훅을 쓰지 않는 이유: 그 자리에서 AI 까지 판정하면 [볼 수 있으나 AI 불허, 숨김] 순서에서 404 대신 403 이 나가 응답이 입력 순서에 달라진다(가드의
   * requireViewThenAiForDatasets 가 VIEW 전부 → 정책 순서를 보장한다).
   */
  private void requireSourceDatasetsAllowed(List<Long> sourceDatasetIds) {
    if (sourceDatasetIds.isEmpty()) {
      return;
    }
    if (sourceDatasetIds.stream().anyMatch(Objects::isNull)) {
      throw new IllegalArgumentException("출처 데이터셋 id 가 비어 있습니다.");
    }
    datasetAccessGuard.requireViewThenAiForDatasets(
        clearanceResolver.current(), sourceDatasetIds, aiHostingResolver.shareCall());
  }

  // 상태 전이 판정. 허용: draft→active, active→archived, archived→active. 그 외 상태 변경은 거부.
  // 거부는 IllegalStateException(→409) — 잘못된 입력(400)이 아니라 현재 상태와의 충돌이다.
  // 호출 전제(changeStatus가 보장): to는 유효한 상태이고 from과 다르다.
  private void assertTransitionAllowed(long ontologyId, String from, String to) {
    if ("draft".equals(to)) {
      throw new IllegalStateException("이미 사용을 시작한 지식 모델은 초안으로 되돌릴 수 없습니다. 은퇴(archived)를 사용하세요.");
    }
    if ("archived".equals(to)) {
      if (!"active".equals(from)) {
        throw new IllegalStateException("운영 중인 지식 모델만 은퇴시킬 수 있습니다. 현재 상태: " + from);
      }
      return;
    }
    // 남은 경우는 to="active" — draft→active(활성화), archived→active(복귀) 모두 허용.
  }

  // 상태 전이 전용 경로 — 스키마를 건드리지 않으므로 schema_version을 올리지 않고, 행 잠금 + UPDATE 를
  // 한 트랜잭션으로 묶어 원자적이며, 감사 로그도 편집이 아닌 상태 변경으로 남는다. 전이는 이 메서드로만 가능하다
  // (PUT은 더 이상 status를 받지 않는다) — 두 경로를 남겨두면 낡은 경로로 위 문제들이 되살아난다.
  @Transactional
  public void changeStatus(long ontologyId, String target) {
    if (target == null || !VALID_STATUSES.contains(target)) {
      throw new IllegalArgumentException("알 수 없는 상태입니다: " + target);
    }
    // WD-1317: 잠그고 판정한다(ReviewItemService.approve 와 같은 패턴). 요소 편집의 assertEditable 과 같은
    // NO KEY UPDATE 행 잠금이라, 진행 중인 마지막 엔티티 타입 삭제가 커밋된 뒤에야 이 문장이 풀려 완전성을 다시 본다
    // (잠금 없이 읽으면 삭제 전 스냅샷으로 통과해 타입 0개 active 가 된다). FOR SHARE 가 아닌 이유: 같은 행을
    // 곧 UPDATE 하므로 공유→배타 승격 교착이 난다. 온톨로지 행만 잠가 잠금 순서 규약(온톨로지 → 데이터셋 → 매핑)을
    // 지킨다. @Transactional 이 없으면 잠금이 문장 직후 풀리고, 이 호출 앞에 다른 조회를 두면 잠금 전 스냅샷을 쓰게 된다.
    // 존재하지 않는 id는 여기서 404(OntologyNotFoundException)로 떨어진다.
    String current = ontologyRepository.lockAndFindStatus(ontologyId);
    if (target.equals(current)) {
      return; // 멱등 — 같은 상태로의 요청은 성공으로 흘려보낸다.
    }
    assertTransitionAllowed(ontologyId, current, target);

    // WD-1419: 복귀 때 유니크 위반 문구에 쓸 도메인 — active 블록에서 읽은 값을 catch 까지 들고 간다(PG 는 위반 뒤 같은
    // 트랜잭션이 중단돼 catch 안에서 다시 조회할 수 없다).
    String restoreDomain = null;
    if ("active".equals(target)) {
      // active 진입은 완전성 게이트다. PUT 경로에서는 요청 본문을 검사했지만 이 경로엔 본문이 없다 —
      // 저장된 스키마를 읽어 검사하지 않으면 엔티티 0개짜리 빈 초안이 그대로 활성화된다.
      OntologyResponse persisted = ontologyRepository.findById(ontologyId);
      restoreDomain = persisted.domain();
      // 보관 온톨로지 복귀(archived→active)는 이름 길이 상한을 다시 보지 않는다(WD-1187 리뷰 후속) — 보관 중에는
      // 편집이 막혀(assertEditable) 상한 전에 저장된 긴 이름을 줄일 수 없어 복귀도 못 하는 막다른 상태가 된다.
      // 초안 활성화는 편집으로 이름을 줄일 수 있으므로 상한을 그대로 본다.
      // 예약 속성명(WD-1879)도 같은 이유로 복귀에서만 건너뛴다. 빈 값도 복귀에서는 옛 기준(isBlank)이라 폭 없는 문자만인
      // 옛 이름이 복귀를 막지 않는다(WD-2069).
      boolean restoring = "archived".equals(current);
      validateCore(
          persisted.domain(), persisted.entities(), persisted.relations(), true, !restoring);

      // 도메인 선점 검사는 archived→active(복귀)에만 필요하다. 부분 유니크 인덱스가 archived를 빼므로
      // 은퇴 중에 같은 도메인의 후속 온톨로지가 생겼을 수 있고, 그대로 복귀시키면 인덱스 위반이
      // 영문 DB 문구로 새어나간다. draft 행은 이미 인덱스 안에 있어 자기 자신과 충돌하므로 검사하지 않는다.
      // 문구가 "운영 중"이 아닌 이유: 인덱스는 draft도 포함하므로 같은 도메인의 초안이 있어도 충돌한다.
      // 실제로 막히는 조건 그대로("살아 있는 온톨로지가 있다")를 말해야 사용자가 초안을 지우거나
      // 이름을 바꾸는 등 올바른 다음 행동을 고를 수 있다.
      if (restoring && ontologyRepository.existsLiveDomain(persisted.domain())) {
        throw new IllegalStateException(
            "같은 도메인의 지식 모델이 이미 있어 복귀시킬 수 없습니다(초안 포함): " + persisted.domain());
      }
    }

    try {
      ontologyRepository.updateStatus(ontologyId, target);
    } catch (DuplicateKeyException e) {
      // WD-1419: 같은 도메인의 은퇴 온톨로지 둘이 동시에 복귀하면 둘 다 위 선점 검사(existsLiveDomain)를 통과한 뒤
      // 부분 유니크 인덱스가 최종 판정한다 — 진 쪽이 영문 DB 문구(500)로 새지 않도록 같은 선점 문구의 409 로 번역한다.
      // 번역은 도메인 부분 유니크 인덱스 위반(DuplicateKeyException)이면서 복귀(archived→active)일 때만 한다 — FK·체크·NOT NULL
      // 같은 다른 무결성
      // 위반(DataIntegrityViolationException)은 도메인 충돌이 아니므로 잡지 않고 그대로 던져 원인이 가려지지 않게 한다(WD-1419 리뷰
      // 후속).
      // 도메인은 active 블록에서 미리 읽어 둔 값을 쓴다 — PG 는 유니크 위반 뒤 같은 트랜잭션이 중단돼 여기서 다시 읽을 수 없다.
      if ("archived".equals(current) && "active".equals(target)) {
        throw new IllegalStateException(
            "같은 도메인의 지식 모델이 이미 있어 복귀시킬 수 없습니다(초안 포함): " + restoreDomain);
      }
      throw e;
    }

    // 감사 로그 — 스키마 편집(ONTOLOGY_UPDATE)과 구분되는 별도 액션으로 남긴다.
    var auth = SecurityContextHolder.getContext().getAuthentication();
    if (auth != null && auth.getPrincipal() instanceof Long userId) {
      userRepository
          .findById(userId)
          .ifPresent(
              u ->
                  auditLogService.log(
                      userId,
                      u.username(),
                      "ONTOLOGY_STATUS_CHANGE",
                      "ontology",
                      String.valueOf(ontologyId),
                      "지식 모델 상태 변경 — " + current + "→" + target,
                      null,
                      null,
                      "SUCCESS",
                      null,
                      null));
    }
  }

  // 온톨로지 삭제. 참조 중이면 거부하고, 은퇴(archived)로 물러나게 안내한다.
  // WD-1419: @Transactional — 잠금(lockAndFindStatus)과 참조 수 확인·삭제가 한 트랜잭션이어야 잠금이 삭제까지 이어진다.
  @Transactional
  public void deleteOntology(long ontologyId) {
    // 존재 확인 + 행 잠금(NO KEY UPDATE) — 없으면 404(OntologyNotFoundException)로 떨어진다.
    // 잠그는 이유: 참조 수를 센 뒤 바인딩이 끼어들면 DELETE 의 ON DELETE CASCADE 가 그 바인딩을
    // 조용히 지운다. 바인딩(DatasetOntologyService.bind)의 FOR SHARE 와 충돌시켜 직렬화하면,
    // 먼저 커밋된 바인딩은 아래 countReferences 가 세어 거부하고 나중 바인딩은 삭제 뒤 400 으로 끝난다.
    ontologyRepository.lockAndFindStatus(ontologyId);

    int references = ontologyRepository.countReferences(ontologyId);
    if (references > 0) {
      throw new IllegalStateException(references + "개 데이터셋이 사용 중입니다. 은퇴(archived)를 사용하세요.");
    }
    ontologyRepository.deleteOntology(ontologyId);

    // 감사 로그 — 삭제된 온톨로지의 id를 entityId로 기록한다.
    var auth = SecurityContextHolder.getContext().getAuthentication();
    if (auth != null && auth.getPrincipal() instanceof Long userId) {
      userRepository
          .findById(userId)
          .ifPresent(
              u ->
                  auditLogService.log(
                      userId,
                      u.username(),
                      "ONTOLOGY_DELETE",
                      "ontology",
                      String.valueOf(ontologyId),
                      "지식 모델 삭제 — ontologyId=" + ontologyId,
                      null,
                      null,
                      "SUCCESS",
                      null,
                      null));
    }
  }

  // 온톨로지 본문 공통 검증 — domain, entity 타입, resolution, property, relation 참조 무결성.
  // requireComplete=false(draft)면 "엔티티 최소 1개" 같은 완전성 규칙을 건너뛰고 형식 규칙만 본다.
  // checkNewName=false 면 이름 길이 상한(WD-1187)과 예약 속성명(WD-1879)을 건너뛰고, 빈 값도 옛 기준(isBlank)으로만
  // 본다(WD-2069) — 보관 온톨로지 복귀 게이트용.
  // draft는 정의상 미완성이고, 완전성은 active로 전이할 때 게이트로 검사한다.
  // 요소 하나로 판정 가능한 규칙(타입명·resolution·속성·관계 형식)은 OntologyRules에 위임한다 —
  // element 패키지(요소 단위 편집)와 문구·판정을 공유해야 프론트 e2e의 문구 단언이 두 경로에서
  // 동시에 맞는다. 여기 남는 것은 여러 요소를 한꺼번에 봐야 하는 문서 단위 불변식뿐이다
  // (완전성, 목록 전체 중복 스캔, 관계의 엔티티 참조 무결성).
  // (S2 Task 7) 전체 스키마 교체 PUT(updateOntology)이 요소 단위 편집 API로 대체되며 삭제됐지만,
  // 이 메서드 자체는 살아 있다 — createOntology(생성)와 changeStatus(active 전이 게이트)가 여전히
  // 문서 전체를 한 번에 검사해야 하기 때문이다. 같은 두 불변식(참조 무결성·완전성)은 요소 단위
  // 편집 경로에서도 각각 OntologyElementService.addRelation(requireType)과
  // deleteEntityType(countEntityTypes 가드)로 개별 보장된다(요소 단위 테스트: RelationElementTest,
  // EntityTypeElementTest#active_온톨로지의_마지막_타입은_삭제할_수_없다).
  private void validateCore(
      String domain,
      List<OntologyResponse.EntityType> entities,
      List<OntologyResponse.Triple> relations,
      boolean requireComplete,
      boolean checkNewName) {
    OntologyRules.requireDomain(domain, checkNewName);
    // 도메인명도 형제 이름과 같은 길이 상한(WD-1495) — 복귀처럼 저장된 문서를 다시 보는 경로는 checkNewName=false.
    OntologyRules.validateDomainLength(domain, checkNewName);
    if (entities == null) {
      throw new IllegalArgumentException("entities는 null일 수 없습니다.");
    }
    if (requireComplete && entities.isEmpty()) {
      throw new IllegalArgumentException("엔티티 타입은 최소 1개 이상이어야 합니다.");
    }
    if (relations == null) {
      throw new IllegalArgumentException("relations는 null일 수 없습니다.");
    }
    Set<String> seenTypes = new HashSet<>();
    for (var e : entities) {
      // blank 검사만 먼저 부른다 — 중복 판정이 원래 위치(blank 다음, resolution 앞)를 지켜야
      // 두 조건이 겹친 요청의 문구가 리팩터링 전과 같다. validateEntityTypeCommon 안에서 blank를
      // 다시 검사하지만 이미 통과한 값이라 no-op이다.
      OntologyRules.validateEntityTypeName(e.type(), checkNewName);
      if (!seenTypes.add(e.type())) {
        throw OntologyRules.duplicateEntityTypeName(e.type());
      }
      OntologyRules.validateEntityTypeCommon(
          e.type(), e.description(), e.naming(), e.resolution(), checkNewName);
      if (e.properties() != null) {
        Set<String> seenPropNames = new HashSet<>();
        for (var p : e.properties()) {
          OntologyRules.validatePropertyName(p.name(), e.type(), checkNewName);
          if (!seenPropNames.add(p.name())) {
            throw OntologyRules.duplicatePropertyName(e.type(), p.name());
          }
          OntologyRules.validatePropertyCommon(p.description(), p.dataType(), e.type(), p.name());
        }
      }
    }
    Set<String> seenTriples = new HashSet<>();
    for (var r : relations) {
      // 원본 순서(관계명 blank → subject 존재 → object 존재 → description null)를 그대로 지킨다 —
      // subject/object 참조 무결성은 여러 엔티티를 함께 봐야 하는 문서 단위 불변식이라 여기 남아 있고,
      // 그래서 validateRelationCommon(이름+description을 한 번에)을 통으로 못 쓰고 나눠서 부른다.
      OntologyRules.validateRelationName(r.relation(), r.subject(), r.object(), checkNewName);
      if (!seenTypes.contains(r.subject())) {
        throw new IllegalArgumentException("관계가 존재하지 않는 엔티티 타입을 참조합니다(subject): " + r.subject());
      }
      if (!seenTypes.contains(r.object())) {
        throw new IllegalArgumentException("관계가 존재하지 않는 엔티티 타입을 참조합니다(object): " + r.object());
      }
      OntologyRules.validateRelationDescription(r.description(), r.subject(), r.object());
      String tripleKey = r.subject() + "|" + r.relation() + "|" + r.object();
      if (!seenTriples.add(tripleKey)) {
        throw OntologyRules.duplicateTriple(r.subject(), r.relation(), r.object());
      }
    }
  }

  // 도메인·타입·속성·관계 이름과 관계 subject/object 의 앞뒤 공백을 제거한 요청 복사본(WD-1679, WD-2070).
  // entities/relations/properties 나 그 원소가 null 이면 기존 검증이 다루던 대로 그대로 둔다.
  private static CreateOntologyRequest trimNames(CreateOntologyRequest req) {
    var entities =
        req.entities() == null
            ? null
            : req.entities().stream()
                .map(
                    e ->
                        e == null
                            ? null
                            : new OntologyResponse.EntityType(
                                OntologyRules.trimName(e.type()),
                                e.description(),
                                e.naming(),
                                e.resolution(),
                                trimPropertyNames(e.properties()),
                                e.id()))
                .toList();
    var relations =
        req.relations() == null
            ? null
            : req.relations().stream()
                .map(
                    r ->
                        r == null
                            ? null
                            : new OntologyResponse.Triple(
                                OntologyRules.trimName(r.subject()),
                                OntologyRules.trimName(r.relation()),
                                OntologyRules.trimName(r.object()),
                                r.description(),
                                r.id(),
                                r.subjectTypeId(),
                                r.objectTypeId()))
                .toList();
    return new CreateOntologyRequest(
        OntologyRules.trimName(req.domain()),
        entities,
        relations,
        req.status(),
        req.sourceDatasetIds());
  }

  // 한 타입의 속성 이름을 다듬은 복사본(WD-2070).
  private static List<OntologyResponse.Property> trimPropertyNames(
      List<OntologyResponse.Property> properties) {
    return properties == null
        ? null
        : properties.stream()
            .map(
                p ->
                    p == null
                        ? null
                        : new OntologyResponse.Property(
                            OntologyRules.trimName(p.name()),
                            p.description(),
                            p.dataType(),
                            p.unit(),
                            p.id()))
            .toList();
  }

  // 한 온톨로지의 지식그래프 — ai-agent GET /agent/graph 프록시(Neo4j). 실패는 ExternalServiceException(502)로 매핑.
  //
  // 여기가 이 경로의 테넌트 경계다. Neo4j 는 전 테넌트 공유 단일 DB(RLS 없음, 노드에 tenant_id 없음)라
  // 그래프 자체로는 소유권을 판정할 수 없다 — 대신 RLS 걸린 ontology 테이블(V102)로 "이 온톨로지가
  // 내 테넌트 것인가"를 먼저 확인하고, 통과한 id 로만 Neo4j 를 좁힌다. 클라이언트가 준 id 를 검증 없이
  // ai-agent 로 넘기면 남의 온톨로지 그래프를 그대로 읽는 IDOR 이 된다.
  // (예전에는 인자 없는 전체 덤프를 받아 프론트가 화면에서만 걸렀다 — 크로스테넌트 페이로드가 네트워크로
  //  내려갔고, 온톨로지가 없는 테넌트는 그 필터마저 건너뛰어 남의 그래프가 렌더됐다.)
  public GraphResponse getGraph(long ontologyId) {
    // 다른 테넌트의 온톨로지는 RLS 때문에 애초에 보이지 않아 "존재하지 않음"과 같은 응답이 된다 —
    // 존재 여부로 남의 테넌트 구성을 떠보는 것(열거)도 함께 막힌다. 없음과 내 것 아님이 같은 404 이며,
    // findById 와 같은 OntologyNotFoundException(전역 핸들러가 404 로 번역)을 던진다.
    requireExists(ontologyId);
    // WD-28 읽기 게이트 — 존재 확인 **뒤에** 둔다. 없는 온톨로지는 출처도 없어 게이트가 true 를 주므로,
    // 순서가 바뀌면 "없음(404)"이 "읽기 가능"으로 새어 나간다. 막히면 ai-agent 를 부르지 않는다.
    // ai-agent 도 같은 판정을 다시 한다(이중 방어).
    if (!graphReadGate.canRead(ontologyId)) {
      throw graphReadRestricted();
    }
    // 대행 주체 헤더는 try 밖에서 만든다 — 주체가 없을 때의 재로그인 안내(ExternalServiceException)는 그 자체로
    // 사내 문구라, 아래 catch(RuntimeException) 이 "조회 실패" 문구로 덮어쓰면 안 된다.
    final HttpHeaders delegation = DelegationHeaders.require("지식그래프 조회");
    try {
      return webClient
          .get()
          .uri(b -> b.path("/agent/graph").queryParam("ontologyId", ontologyId).build())
          // 대행 주체를 싣는다 — ai-agent 가 이 id 의 소유권을 **스스로** 다시 확인하기 위해서다.
          // 내부 토큰은 만능 자격증명이라 "api 가 보냈으니 믿는다"는 ai-agent 쪽에 검증 지점이
          // 없다는 뜻이고, 그러면 내부망에 닿는 누구나 전 테넌트 그래프를 읽을 수 있다.
          // 변형 라우트 네 개가 이미 같은 계약을 쓴다(GraphMutationClient).
          .headers(h -> h.addAll(delegation))
          .retrieve()
          .bodyToMono(GraphResponse.class)
          .block(BLOCK_TIMEOUT);
    } catch (WebClientResponseException.Forbidden e) {
      // api 판정 통과 직후 등급이 바뀐 경합 — ai-agent 가 제한을 돌려주면 502 가 아니라 같은 403 코드로 전달해야
      // web 이 오류 대신 제한 안내를 보여 준다. 다른 403(코드 없음)은 기존대로 장애로 취급한다.
      if (isGraphReadRestrictedBody(e.getResponseBodyAsString())) {
        throw graphReadRestricted();
      }
      throw graphReadFailed(ontologyId, e);
    } catch (RuntimeException e) {
      // WebClientException 만 잡으면 block 시간 초과(409 + 영문 원문)·역직렬화 실패(500)가 그대로 샌다 —
      // 나머지 실패도 모두 같은 사내 문구 502 로 보낸다.
      throw graphReadFailed(ontologyId, e);
    }
  }

  /** 워밍업 재시도 상한 — 운영 compose 는 api 가 healthy 가 된 뒤 ai-agent 가 떠서 첫 시도는 거의 늘 연결 거부다. */
  static final long WARMUP_MAX_RETRIES = 30;

  /**
   * 워밍업 재시도 간격 — 30회 x 2초 = 약 1분으로 ai-agent 컨테이너 기동 시간을 덮는다(연결 거부는 즉시 실패하므로 보통 이 시간). ai-agent 가
   * 연결은 받고 응답을 안 주면 시도마다 5초 timeout 이 더해져 최악 약 3.5분이다 — 백그라운드라 사용자 요청에는 영향이 없다.
   */
  static final Duration WARMUP_RETRY_DELAY = Duration.ofSeconds(2);

  /**
   * 기동 직후 ai-agent WebClient(Reactor Netty) 워밍업 호출을 만든다 (WD-1634).
   *
   * <p>WD-1634 측정에서 api 재기동 뒤 첫 WebClient 사용이 약 0.23초 걸렸다(이벤트 루프·연결 풀 초기화). 지식그래프 조회와 같은 WebClient
   * 로 가벼운 {@code /agent/health} 를 불러 그 비용을 사용자 요청 전에 치른다. 운영 compose 에서는 ai-agent 가 api 보다 늦게 떠서 한
   * 번만 부르면 거의 늘 실패하므로 제한된 횟수만큼 재시도한다.
   */
  public Mono<Void> warmUpGraphClient() {
    return warmUpGraphClient(WARMUP_MAX_RETRIES, WARMUP_RETRY_DELAY);
  }

  /**
   * 재시도 횟수·간격을 지정하는 워밍업(테스트에서 짧은 간격으로 쓰려고 package-private).
   *
   * <p>시도마다 5초 timeout, 일시적인 오류(연결 실패·timeout·5xx)에만 고정 간격으로 재시도한다 — 401(내부 토큰 오설정)·404 같은 영구 오류는
   * 다시 해도 같으므로 바로 원인을 로그로 남긴다. 끝내 실패해도 로그만 남기고 빈 Mono 로 끝낸다 — 워밍업이 기동이나 호출자를 깨뜨리면 안 되기 때문이다.
   */
  Mono<Void> warmUpGraphClient(long maxRetries, Duration retryDelay) {
    return webClient
        .get()
        .uri("/agent/health")
        .retrieve()
        .toBodilessEntity()
        .timeout(Duration.ofSeconds(5))
        .retryWhen(
            Retry.fixedDelay(maxRetries, retryDelay)
                .filter(OntologyService::isRetryableWarmupError)
                // 재시도를 다 쓰면 RetryExhaustedException 대신 마지막 원인을 로그에 남긴다.
                .onRetryExhaustedThrow((spec, signal) -> signal.failure()))
        .doOnSuccess(r -> log.info("ai-agent WebClient 워밍업 완료"))
        .then()
        .onErrorResume(
            e -> {
              log.warn("ai-agent WebClient 워밍업 실패(무시): {}", e.toString());
              return Mono.empty();
            });
  }

  /**
   * 워밍업 재시도 대상 — 응답을 받은 오류는 5xx 만(ai-agent 기동 중), 응답이 없는 오류는 일시적인 것만 다시 한다(WD-1634 리뷰 후속): 연결
   * 실패({@link WebClientRequestException} — 연결 거부·DNS·잘못된 호스트·포트도 여기로 와 재시도 예산만큼 돈 뒤 로그가 남는다), 시도
   * timeout({@link TimeoutException}), 본문을 읽다 끊긴 연결(원인 사슬의 {@link IOException} — reactor-netty
   * PrematureCloseException 등, ai-agent 재시작 중에 난다). 그 밖(문법이 틀린 URI·디코드 실패·IllegalArgumentException
   * 같은 코드 오류)은 다시 해도 같으므로 바로 실패로 로그를 남긴다. 테스트에서 직접 판정하려고 package-private 이다.
   */
  static boolean isRetryableWarmupError(Throwable e) {
    if (e instanceof WebClientResponseException re) {
      return re.getStatusCode().is5xxServerError();
    }
    // 원인 사슬까지 본다 — 끊긴 연결은 다른 예외에 감싸여 올 수 있다(사슬이 자기 자신을 가리켜도 끝나게 깊이를 자른다).
    return Stream.iterate(e, Objects::nonNull, Throwable::getCause)
        .limit(16)
        .anyMatch(
            c ->
                c instanceof WebClientRequestException
                    || c instanceof TimeoutException
                    || c instanceof IOException);
  }

  // 경로로 지목한 온톨로지가 내 테넌트에 없으면(RLS 로 안 보이는 남의 것 포함) 404 로 끝낸다(WD-1565) — 그래프·판정 경로가
  // 같은 검사를 한 곳에서 쓰게 해, 다음 호출부가 IllegalArgumentException(400)을 다시 쓰는 일이 없게 한다.
  private void requireExists(long ontologyId) {
    if (!ontologyRepository.existsById(ontologyId)) {
      throw new OntologyNotFoundException(ontologyId);
    }
  }

  // ai-agent 호출 실패를 사내 문구의 502 로 바꾼다 — 원문은 로그로, 원인 예외는 cause 로 보존한다.
  private ExternalServiceException graphReadFailed(long ontologyId, RuntimeException e) {
    if (e instanceof WebClientException) {
      // ai-agent 가 내려가 있으면 요청마다 실패하므로 스택 없이 원문(상태·주소)과 응답 본문(오류 코드, 500자)만 남긴다.
      String body = "";
      if (e instanceof WebClientResponseException re) {
        String raw = re.getResponseBodyAsString();
        body = raw.length() > 500 ? raw.substring(0, 500) + "…" : raw;
      }
      log.warn("지식그래프 조회 ai-agent 호출 실패 ontologyId={} cause={} body={}", ontologyId, e, body);
    } else {
      // 시간 초과·역직렬화 등 예상 밖 실패는 원인을 찾을 수 있게 스택까지 남긴다.
      log.warn("지식그래프 조회 ai-agent 호출 실패 ontologyId={}", ontologyId, e);
    }
    return new ExternalServiceException(GRAPH_READ_FAILED_MESSAGE, e);
  }

  /**
   * 이 온톨로지 그래프를 현재 사용자가 읽을 수 있는지(WD-28) — ai-agent 해소 함수가 X-On-Behalf-Of 로 묻는다. 없는·남의 온톨로지는
   * getGraph 와 같은 404 이다(판정 결과로 존재 여부를 떠볼 수 없게).
   */
  public GraphAccessResponse getGraphAccess(long ontologyId) {
    requireExists(ontologyId);
    boolean readable = graphReadGate.canRead(ontologyId);
    if (readable) {
      // ai-agent 는 이 판정 뒤 Neo4j 에서 그래프(데이터셋에서 파생된 엔티티·속성 값)를 직접 읽는다 — 스마트 작업 실행 중이면 이 온톨로지의 출처
      // 데이터셋 등급을 리포트 등급에 넣는다(WD-198). 실행에 묶이지 않은 요청이면 조회하지 않는다.
      datasetAccessGuard.noteReportReads(sourceRepository.findDatasetIds(ontologyId));
    }
    return new GraphAccessResponse(readable);
  }

  /**
   * ai-agent 403 본문이 읽기 제한 응답인지 — 부분일치가 아니라 JSON code 필드를 정확히 비교한다(다른 403 본문에 같은 단어가 섞여도 제한으로 오인하지
   * 않게). 파싱 실패·필드 없음은 제한이 아니다(일반 장애 경로).
   */
  private boolean isGraphReadRestrictedBody(String body) {
    try {
      JsonNode code = objectMapper.readTree(body).path("code");
      return code.isString() && GraphReadGate.RESTRICTED_CODE.equals(code.asString());
    } catch (JacksonException e) {
      return false;
    }
  }

  /** 그래프 읽기 제한 403 — 코드·문구는 GraphReadGate 상수(스펙 원문). */
  private static CodedApiException graphReadRestricted() {
    return new CodedApiException(
        HttpStatus.FORBIDDEN, GraphReadGate.RESTRICTED_CODE, GraphReadGate.RESTRICTED_MESSAGE);
  }
}
