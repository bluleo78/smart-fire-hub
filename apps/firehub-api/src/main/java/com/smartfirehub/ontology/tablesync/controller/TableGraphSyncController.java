package com.smartfirehub.ontology.tablesync.controller;

import com.smartfirehub.global.security.RequirePermission;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncFinishRequest;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncHeartbeatRequest;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncLeaseResponse;
import com.smartfirehub.ontology.tablesync.dto.GraphSyncStatusResponse;
import com.smartfirehub.ontology.tablesync.service.TableGraphSyncService;
import jakarta.validation.Valid;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

/**
 * 표 그래프 자동 반영의 상태 조회·다시 시도·채팅 임대 API(WD-1833).
 *
 * <p>{@code /datasets/{id}/…} 는 {@code DatasetAccessInterceptor} 가 숨김(404)과 AI 요청의 정책 차단(403)을 먼저
 * 판정한다.
 */
@RestController
@RequestMapping("/api/v1")
@RequiredArgsConstructor
public class TableGraphSyncController {

  private static final String WRITE = "dataset:write";

  private final TableGraphSyncService service;

  /** 이 온톨로지로 반영되는 데이터셋의 상태(볼 수 있는 것만). */
  @GetMapping("/ontology/{id}/graph-syncs")
  @RequirePermission("dataset:read")
  public List<GraphSyncStatusResponse> list(@PathVariable Long id, Authentication authentication) {
    boolean canRetry = canRetry(authentication);
    return service.listByOntology(id).stream()
        .map(row -> GraphSyncStatusResponse.of(row, canRetry))
        .toList();
  }

  /** 다시 시도. */
  @PostMapping("/datasets/{id}/graph-sync/retry")
  @RequirePermission(WRITE)
  public GraphSyncStatusResponse retry(@PathVariable Long id, Authentication authentication) {
    return GraphSyncStatusResponse.of(service.retry(id), canRetry(authentication));
  }

  /** 채팅 투영 임대 얻기. */
  @PostMapping("/datasets/{id}/graph-sync/lease")
  @RequirePermission(WRITE)
  public GraphSyncLeaseResponse lease(@PathVariable Long id) {
    return new GraphSyncLeaseResponse(service.lease(id));
  }

  /** 임대 심장박동. */
  @PostMapping("/datasets/{id}/graph-sync/lease/{token}/heartbeat")
  @RequirePermission(WRITE)
  public ResponseEntity<Void> heartbeat(
      @PathVariable Long id,
      @PathVariable String token,
      @Valid @RequestBody GraphSyncHeartbeatRequest request) {
    service.heartbeat(id, token, request.rowsDone());
    return ResponseEntity.noContent().build();
  }

  /** 임대 끝내기 — 임대를 이미 잃었어도 204. */
  @PostMapping("/datasets/{id}/graph-sync/lease/{token}/finish")
  @RequirePermission(WRITE)
  public ResponseEntity<Void> finish(
      @PathVariable Long id,
      @PathVariable String token,
      @Valid @RequestBody GraphSyncFinishRequest request) {
    service.finish(id, token, request);
    return ResponseEntity.noContent().build();
  }

  private static boolean canRetry(Authentication authentication) {
    return authentication.getAuthorities().stream().anyMatch(a -> WRITE.equals(a.getAuthority()));
  }
}
