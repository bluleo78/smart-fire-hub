package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AppJsonWebClients;
import com.smartfirehub.graphingest.dto.RecordGraphIngestRequest;
import com.smartfirehub.graphingest.service.GraphIngestService;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.ontology.exception.OntologyNotFoundException;
import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.exception.MappingColumnMissingException;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncWorker.Lane;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.Answer;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.MappingAnswer;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.MappingDocument;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.OntologyAnswer;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.Reply;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.RowsAnswer;
import com.smartfirehub.ontology.tablesync.service.TableProjectionClient.StartRequest;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalLong;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.reactive.function.client.WebClientException;
import org.springframework.web.reactive.function.client.WebClientResponseException;

/**
 * 집은 작업 한 건을 끝까지 반영한다(WD-1833) — ai-agent 의 투영 실행을 「필요한 것 요청 → 답」으로 몰고 간다.
 *
 * <p><b>트랜잭션 없음.</b> DB 읽기·쓰기는 호출 하나가 한 트랜잭션이고 HTTP 는 그 밖에서 부른다. 이 클래스에 {@code @Transactional} 을
 * 붙이지 말 것.
 *
 * <p><b>임대.</b> 상태 쓰기는 모두 claim token 으로 하고, 0건이면 작업을 잃은 것이라 실행을 취소하고 아무것도 남기지 않는다. 심장박동은 응답 하나마다
 * 한다(호출은 최대 30초라 3분 만료에 넉넉하다). api 쪽에서 비정상으로 끝내는 모든 경로는 실행을 DELETE 로 버린다.
 */
@Component
public class TableGraphSyncProcessor {

  private static final Logger log = LoggerFactory.getLogger(TableGraphSyncProcessor.class);

  /** 행 쪽 크기. */
  static final int PAGE_SIZE = 200;

  /** 쪽 본문 상한 — 넘으면 행을 반씩 줄인다(ai-agent 한도 32MB 안). */
  private static final int MAX_PAGE_BYTES = 16 * 1024 * 1024;

  static final String POLICY_DENIED = "데이터셋 보안 등급이 AI 사용이나 공유를 막아 반영하지 못했습니다";
  static final String STALLED = "그래프 반영이 오랫동안 진행되지 않아 중단했습니다.";
  static final String ONTOLOGY_MISSING = "매핑이 가리키는 지식 모델을 찾을 수 없어 반영하지 못했습니다.";
  static final String RUN_LOST = "AI 서비스에서 반영 실행을 찾을 수 없어 처음부터 다시 시도합니다.";
  static final String AGENT_FAILED = "AI 서비스 호출에 실패해 그래프에 반영하지 못했습니다.";
  private static final String UNEXPECTED = "표 데이터를 그래프에 반영하지 못했습니다.";

  /** zod 오류 설명의 「→ at 경로」 — 경로에 올 수 있는 글자만 받는다. */
  private static final Pattern REJECTED_PATH = Pattern.compile("→ at ([\\w.\\[\\]\"]+)");

  private final TableGraphSyncRepository repository;
  private final TableGraphSyncSource source;
  private final TableGraphSyncPolicyGate policyGate;
  private final TableProjectionClient client;
  private final GraphIngestService ingestService;
  private final long largeRowThreshold;
  private final Duration stallLimit;

  /** 행 수 세기의 시간 제한 — 세는 동안은 심장박동이 없어 임대보다 짧아야 한다. */
  private final Duration countTimeout;

  private final Clock clock;

  /** 앱 종료 중 — 도는 작업을 내려놓는다. */
  private volatile boolean stopping;

  @Autowired
  public TableGraphSyncProcessor(
      TableGraphSyncRepository repository,
      TableGraphSyncSource source,
      TableGraphSyncPolicyGate policyGate,
      TableProjectionClient client,
      GraphIngestService ingestService,
      @Value("${firehub.table-graph-sync.large-row-threshold:10000}") long largeRowThreshold,
      @Value("${firehub.table-graph-sync.stall-seconds:300}") long stallSeconds,
      @Value("${firehub.table-graph-sync.count-timeout-seconds:60}") long countTimeoutSeconds) {
    this(
        repository,
        source,
        policyGate,
        client,
        ingestService,
        largeRowThreshold,
        Duration.ofSeconds(stallSeconds),
        Duration.ofSeconds(countTimeoutSeconds),
        Clock.systemUTC());
  }

  TableGraphSyncProcessor(
      TableGraphSyncRepository repository,
      TableGraphSyncSource source,
      TableGraphSyncPolicyGate policyGate,
      TableProjectionClient client,
      GraphIngestService ingestService,
      long largeRowThreshold,
      Duration stallLimit,
      Duration countTimeout,
      Clock clock) {
    this.repository = repository;
    this.source = source;
    this.policyGate = policyGate;
    this.client = client;
    this.ingestService = ingestService;
    this.largeRowThreshold = largeRowThreshold;
    this.stallLimit = stallLimit;
    this.countTimeout = countTimeout;
    this.clock = clock;
  }

  /** 워커의 시작·종료가 부른다. */
  void setStopping(boolean stopping) {
    this.stopping = stopping;
  }

  boolean isStopping() {
    return stopping;
  }

  /** 작업 한 건을 그 테넌트 문맥에서 처리한다. 끝나면 문맥을 되돌린다. */
  public void process(TableGraphSyncJob job, long tenantId, Lane lane) {
    TenantContext.runScoped(tenantId, () -> new Run(job, tenantId).execute(lane));
  }

  /** 작업 한 건의 실행 상태. */
  private final class Run {
    private final TableGraphSyncJob job;
    private final long tenantId;

    /** 진행 중인 ai-agent 호출(start·next) — 실패 로그용. 호출 밖이면 null. */
    private String call;

    /** ai-agent 에 살아 있는 실행 — 결과를 받았거나 버리면 null. */
    private String runId;

    /** 읽기 기준 — 열기 전이거나 열지 못했으면 null. */
    private TableGraphSyncSource.Snapshot snapshot;

    /** 마지막으로 받은 응답 — 실패 이력의 진행 수에 쓴다. */
    private Reply lastReply;

    /** 지금 행 수를 세지 않았다(시간 초과 또는 큰 표로 이미 앎) — 성공하면 읽은 행 수를 적는다. */
    private boolean rowCountUnknown;

    /** 쪽 번호 → 그 쪽을 읽기 시작할 id(앞 쪽의 마지막 id). 확인 읽기가 0 쪽부터 다시 읽으면 덮어쓴다. */
    private final Map<Integer, Long> cursors = new HashMap<>(Map.of(0, 0L));

    Run(TableGraphSyncJob job, long tenantId) {
      this.job = job;
      this.tenantId = tenantId;
    }

    void execute(Lane lane) {
      try {
        sync(lane);
      } catch (Exception e) {
        if (stopping || Thread.currentThread().isInterrupted()) {
          releaseForShutdown();
          return;
        }
        if (e instanceof SourceChangedException) {
          // 실패가 아니라 미완이다 — 바뀐 구조로 처음부터 다시 돈다. 결과를 받지 못해 이력은 남기지 않는다.
          log.info("데이터셋 {} 의 매핑이나 필드가 반영 도중 바뀌어 다시 돈다", job.datasetId());
          cancelRun();
          TableGraphSyncClosing.requeue(
              repository, job.datasetId(), job.claimToken(), clock.instant());
          return;
        }
        logFailure(e);
        cancelRun();
        fail(describe(e));
      } finally {
        // 위에서 버리지 못한 채 빠져나가는 경로(Error 등)의 안전망.
        cancelRun();
      }
    }

    /**
     * 실패 원인을 남긴다 — 물러나며 계속 재시도하는 작업이라 단서가 있어야 한다. 예외 메시지·응답 본문에는 행 값이 섞일 수 있어 싣지 않고, 종류·원인 사슬·스택과
     * HTTP 호출 단계·상태 코드(400 이면 거절된 필드 경로)만 남긴다.
     */
    private void logFailure(Exception e) {
      Integer status = null;
      List<String> fields = List.of();
      if (e instanceof WebClientResponseException response) {
        status = response.getStatusCode().value();
        if (status == 400) fields = rejectedFields(response);
      }
      log.warn(
          "데이터셋 {} 표 그래프 반영 실패: 호출={} 상태={} 거절 필드={}",
          job.datasetId(),
          call == null ? "-" : call,
          status == null ? "-" : status,
          fields,
          MessagelessThrowable.of(e, 0));
    }

    private void sync(Lane lane) {
      try {
        snapshot = source.open(job.datasetId()).orElse(null);
      } catch (OntologyNotFoundException e) {
        fail(ONTOLOGY_MISSING);
        return;
      } catch (MappingColumnMissingException e) {
        // 매핑이 쓰는 필드가 없다 — 사용자가 고칠 수 있게 그대로 남긴다.
        fail(e.getMessage());
        return;
      }
      if (snapshot == null) {
        // 활성 매핑이 없거나 표가 아니거나 데이터셋이 없다 — 할 일 없음. 반영한 것이 없으니 마지막 반영 시각은 두고 닫는다.
        repository.completeWithoutSync(job.datasetId(), job.claimToken(), clock.instant());
        return;
      }

      // ANY 줄에서 큰 표로 이미 적혀 있으면 다시 세지 않는다 — 새 등록은 이 값을 비우므로 남아 있으면 그 뒤 변경이 없었다.
      Long known = job.rowCount();
      if (lane == Lane.ANY && known != null && known > largeRowThreshold) {
        rowCountUnknown = true;
      } else if (!countRows(lane)) {
        return;
      }
      if (!policyGate.allowed(job.datasetId())) {
        fail(POLICY_DENIED);
        return;
      }

      long ontologyId = snapshot.mapping().ontologyId();
      var request =
          new StartRequest(
              job.datasetId(),
              MappingDocument.of(snapshot.mapping()),
              TableProjectionClient.ontologyDocument(ontologyId, snapshot.ontology()),
              snapshot.graphOntologyIds());
      call = "start";
      var started = client.start(tenantId, request);
      call = null;
      runId = started.runId();
      drive(started.reply());
    }

    /**
     * 행 수를 세어 적고 큰 표면 SMALL 줄에서 내려놓는다.
     *
     * @return 이 줄에서 계속 반영할 것이면 true
     */
    private boolean countRows(Lane lane) {
      OptionalLong counted = source.countRows(snapshot, countTimeout);
      if (counted.isEmpty()) {
        // 시간 안에 못 세는 표는 큰 표로 본다. 적는 값은 「이보다 많음」의 하한값이고, 반영에 성공하면 읽은 행 수로 고친다.
        log.warn("데이터셋 {} 의 행 수를 {} 안에 세지 못해 큰 표로 본다", job.datasetId(), countTimeout);
        rowCountUnknown = true;
      }
      long rowCount = counted.orElse(largeRowThreshold + 1);
      if (!repository.saveRowCount(job.datasetId(), job.claimToken(), rowCount)) return false;
      if (lane == Lane.SMALL && rowCount > largeRowThreshold) {
        // 큰 표는 ANY 줄 하나만 차지하게 내려놓는다(시도 횟수 유지).
        repository.release(job.datasetId(), job.claimToken(), clock.instant());
        return false;
      }
      return true;
    }

    /** 결과가 올 때까지 요청에 답한다. */
    private void drive(Reply reply) {
      long progress = reply.progress();
      Instant progressedAt = clock.instant();
      while (true) {
        lastReply = reply;
        if (stopping) {
          releaseForShutdown();
          return;
        }
        Instant now = clock.instant();
        if (!repository.heartbeat(job.datasetId(), job.claimToken(), now, reply.rowsDone())) {
          log.warn("데이터셋 {} 표 그래프 반영의 임대를 잃어 중단한다", job.datasetId());
          cancelRun();
          return;
        }
        switch (reply.state()) {
          // 쓰기가 0건이면 작업을 잃은 것이다 — runId 를 남겨 두어 빠져나갈 때 DELETE 한다.
          case "done" -> {
            if (finish(reply)) runId = null;
            return;
          }
          case "failed" -> {
            if (fail(reply.message())) runId = null;
            return;
          }
          default -> {
            if (reply.progress() > progress) {
              progress = reply.progress();
              progressedAt = now;
            } else if (Duration.between(progressedAt, now).compareTo(stallLimit) >= 0) {
              cancelRun();
              fail(STALLED);
              return;
            }
          }
        }

        Answer answer = null;
        if ("need".equals(reply.state())) {
          answer = answer(reply);
          if (answer == null) {
            // 행을 보내기 직전의 정책 판정에서 막혔다.
            cancelRun();
            fail(POLICY_DENIED);
            return;
          }
        }
        call = "next";
        reply = client.next(tenantId, runId, answer);
        call = null;
      }
    }

    /** ai-agent 의 요청 하나를 읽어 답을 만든다. 정책이 행 전송을 막으면 null. */
    private Answer answer(Reply reply) {
      return switch (reply.need()) {
        case "rows" -> policyGate.allowed(job.datasetId()) ? rows(reply.page()) : null;
        case "mapping" -> {
          MappingResponse mapping = source.mapping(job.datasetId()).orElse(null);
          yield new MappingAnswer(mapping == null ? null : MappingDocument.of(mapping));
        }
        case "ontology" -> {
          long ontologyId = snapshot.mapping().ontologyId();
          yield new OntologyAnswer(
              TableProjectionClient.ontologyDocument(ontologyId, source.ontology(ontologyId)));
        }
        default -> throw new IllegalStateException("알 수 없는 요청: " + reply.need());
      };
    }

    /** 한 쪽을 id 키셋으로 읽는다. 다음 쪽 유무를 알려고 한 행 더 읽고, 본문이 크면 반씩 줄인다. */
    private RowsAnswer rows(int page) {
      Long afterId = cursors.get(page);
      if (afterId == null) {
        throw new IllegalStateException("순서에 없는 쪽 요청: " + page);
      }
      List<Map<String, Object>> read = read(afterId);
      int size = Math.min(read.size(), PAGE_SIZE);
      RowsAnswer answer = new RowsAnswer(page, read.subList(0, size), read.size() > size);
      while (size > 1
          && AppJsonWebClients.sharedMapper().writeValueAsBytes(answer).length > MAX_PAGE_BYTES) {
        size /= 2;
        answer = new RowsAnswer(page, read.subList(0, size), true);
      }
      if (size > 0) {
        cursors.put(page + 1, ((Number) read.get(size - 1).get("id")).longValue());
      }
      return answer;
    }

    /**
     * 행을 읽는다. 읽지 못했는데 그사이 매핑이나 필드가 바뀌었으면 {@link SourceChangedException} — 시작할 때의 열 이름으로 물어 난 오류라
     * 실패로 치지 않는다. 바뀌었는지 확인하지 못하면 원래 오류를 던진다.
     */
    private List<Map<String, Object>> read(long afterId) {
      try {
        return source.rowsAfter(snapshot, afterId, PAGE_SIZE + 1);
      } catch (RuntimeException e) {
        boolean changed = false;
        try {
          changed = source.changedSince(snapshot);
        } catch (RuntimeException recheck) {
          e.addSuppressed(recheck);
        }
        throw changed ? new SourceChangedException(e) : e;
      }
    }

    /**
     * 결과대로 작업을 닫는다. 이력은 상태 쓰기가 성공한(임대를 쥔) 경우에만 남긴다.
     *
     * @return 상태를 썼으면 true
     */
    private boolean finish(Reply reply) {
      switch (reply.outcome()) {
        case "SUCCESS" -> {
          // 끝내기 전(임대를 쥔 동안)에 읽은 행 수를 적는다. 도는 중 새 등록이 있었으면 그 수는 낡았으니 적지 않는다.
          if (rowCountUnknown) {
            repository.saveRowCountIfUnchanged(
                job.datasetId(), job.claimToken(), reply.summary().rowCount());
          }
          boolean written = repository.complete(job.datasetId(), job.claimToken(), clock.instant());
          if (written) record("SUCCESS");
          return written;
        }
        case "RETRY" -> {
          boolean written =
              TableGraphSyncClosing.requeue(
                  repository, job.datasetId(), job.claimToken(), clock.instant());
          if (written) record("PARTIAL");
          return written;
        }
        default -> {
          return fail(reply.reason());
        }
      }
    }

    private boolean fail(String error) {
      boolean written =
          TableGraphSyncClosing.fail(
              repository,
              job.datasetId(),
              job.claimToken(),
              clock.instant(),
              error == null ? UNEXPECTED : error);
      // 물러남이 시작되는 첫 실패만 이력에 남긴다 — 재시도마다 쌓이지 않게.
      if (written && job.attemptCount() == 0) record("FAILED");
      return written;
    }

    /**
     * 이력을 남긴다 — 실패도 채팅 투영처럼 FAILED 로(행 수는 진행한 만큼, 노드·간선은 요약이 있을 때만). 지식 모델 버전을 알 수 없으면 남기지 않는다. 최선
     * 노력이라 실패해도 작업 상태는 그대로다.
     */
    private void record(String status) {
      try {
        Integer schemaVersion =
            snapshot != null
                ? Integer.valueOf(snapshot.ontology().schemaVersion())
                : source
                    .mapping(job.datasetId())
                    .map(m -> source.ontology(m.ontologyId()).schemaVersion())
                    .orElse(null);
        if (schemaVersion == null) return;
        var summary = lastReply == null ? null : lastReply.summary();
        int rows =
            !"FAILED".equals(status)
                ? summary.rowCount()
                : lastReply == null ? 0 : (int) lastReply.rowsDone();
        ingestService.record(
            job.datasetId(),
            new RecordGraphIngestRequest(
                schemaVersion,
                rows,
                summary == null ? 0 : summary.nodeCount(),
                summary == null ? 0 : summary.edgeCount(),
                0,
                status));
      } catch (Exception e) {
        // 예외 메시지에는 매핑·행 값이 섞일 수 있어 종류만 남긴다.
        log.warn("데이터셋 {} 표 그래프 반영 이력 기록 실패: {}", job.datasetId(), e.getClass().getName());
      }
    }

    /** 살아 있는 실행을 버린다(최선 노력). 인터럽트된 스레드에서도 요청이 나가도록 플래그를 잠시 내린다. */
    private void cancelRun() {
      if (runId == null) return;
      String cancelling = runId;
      runId = null;
      boolean interrupted = Thread.interrupted();
      try {
        client.cancel(tenantId, cancelling);
      } catch (Exception e) {
        log.warn("데이터셋 {} 표 투영 실행 취소 실패: {}", job.datasetId(), e.getClass().getName());
      } finally {
        if (interrupted) Thread.currentThread().interrupt();
      }
    }

    /** 앱 종료 — 실행을 버리고, 재시작 뒤 바로 다시 돌게 내려놓는다(실패로 치지 않는다). */
    private void releaseForShutdown() {
      cancelRun();
      // 인터럽트 플래그가 서 있으면 DB 커넥션을 얻지 못한다.
      boolean interrupted = Thread.interrupted();
      try {
        repository.release(job.datasetId(), job.claimToken(), clock.instant());
      } finally {
        if (interrupted) Thread.currentThread().interrupt();
      }
    }
  }

  /** 도는 중 매핑이나 매핑이 쓰는 필드가 바뀌어 행을 읽지 못했다. */
  private static final class SourceChangedException extends RuntimeException {
    private SourceChangedException(Throwable cause) {
      super(cause);
    }
  }

  /** ai-agent 400 의 {@code details}(zod 오류 설명)에서 필드 경로만 뽑는다 — 설명 문장에는 값이 섞일 수 있다. */
  private static List<String> rejectedFields(WebClientResponseException response) {
    try {
      String details =
          AppJsonWebClients.sharedMapper()
              .readTree(response.getResponseBodyAsString())
              .path("details")
              .asString("");
      return REJECTED_PATH.matcher(details).results().map(m -> m.group(1)).distinct().toList();
    } catch (RuntimeException e) {
      return List.of();
    }
  }

  /** 메시지를 뺀 예외 사본 — 종류(메시지 자리)·스택·원인·억제 예외를 옮긴다. reactor 의 block() 은 호출한 쪽의 스택을 억제 예외에 담는다. */
  private static final class MessagelessThrowable extends Throwable {

    private static final int MAX_DEPTH = 8;

    private MessagelessThrowable(Throwable original) {
      // 원인을 비워 둔 생성자여야 아래 initCause 가 된다.
      super(original.getClass().getName());
      setStackTrace(original.getStackTrace());
    }

    static MessagelessThrowable of(Throwable original, int depth) {
      MessagelessThrowable copy = new MessagelessThrowable(original);
      if (depth < MAX_DEPTH) {
        if (original.getCause() != null) {
          copy.initCause(of(original.getCause(), depth + 1));
        }
        for (Throwable suppressed : original.getSuppressed()) {
          copy.addSuppressed(of(suppressed, depth + 1));
        }
      }
      return copy;
    }

    @Override
    public String toString() {
      return getMessage();
    }
  }

  /** 화면에 남길 실패 문구 — 내부 주소·원문 예외 메시지는 싣지 않는다. */
  private static String describe(Exception e) {
    if (e instanceof OntologyNotFoundException) return ONTOLOGY_MISSING;
    if (e instanceof WebClientResponseException response
        && response.getStatusCode().value() == 404) {
      return RUN_LOST;
    }
    // 시간 초과는 reactor 가 RuntimeException 으로 감싼다.
    if (e instanceof WebClientException
        || e.getCause() instanceof java.util.concurrent.TimeoutException) {
      return AGENT_FAILED;
    }
    return UNEXPECTED;
  }
}
