package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** 표 데이터를 바꾸는 곳들이 그래프 반영을 등록하는 창구(WD-1833). 쓰기 본문이 끝난 뒤(커밋 직전)에 부른다 — 긴 쓰기가 작업 행 잠금을 오래 쥐지 않게. */
@Slf4j
@Component
@RequiredArgsConstructor
public class TableGraphSyncRequester {

  private final TableGraphSyncRepository repository;

  /** 데이터셋 하나를 등록한다. null 은 무시하고, 활성 매핑이 없으면 저장소가 아무것도 하지 않는다. */
  public void request(Long datasetId) {
    request(datasetId, currentUserId());
  }

  /** {@link #request(Long)} 의 변경자 지정 판 — 요청 스레드가 아닌 곳(가져오기 작업 등)에서 사용자를 아는 호출자용. */
  public void request(Long datasetId, Long changedBy) {
    if (datasetId == null) return;
    repository.request(datasetId, changedBy, Instant.now());
  }

  /**
   * 등록하고 대기 시간 없이 바로 돌게 한다 — 사용자가 매핑을 활성화한 때처럼, 실패로 물러나 있던 작업도 곧바로 다시 돌아야 하는 곳용. 대기 중이면 시도 횟수·오류를
   * 지우고 즉시 대상이 되고, 도는 중이면 세대만 올라 끝난 뒤 다시 돈다. 호출자의 트랜잭션 안에서 부른다.
   */
  public void requestNow(Long datasetId, Long changedBy) {
    request(datasetId, changedBy);
    repository.retry(datasetId, Instant.now());
  }

  /** 여러 데이터셋을 등록한다 — 서로 거꾸로 잠그지 않게 중복을 없애고 id 오름차순. */
  public void requestAll(Collection<Long> ids, Long changedBy) {
    ordered(ids).forEach(id -> request(id, changedBy));
  }

  /**
   * {@link #requestAll} 의 로그만 남기는 판 — 이미 끝난 일(파이프라인 스텝)의 결과를 등록 실패가 바꾸지 않아야 하는 곳용. 호출자의 트랜잭션 밖에서만
   * 쓴다(트랜잭션 안에서 SQL 오류를 삼키면 그 트랜잭션은 이미 깨져 있다). 한 건이 실패해도 나머지는 등록한다.
   */
  public void requestAllSafely(Collection<Long> ids, Long changedBy) {
    ordered(ids)
        .forEach(
            id -> {
              try {
                request(id, changedBy);
              } catch (RuntimeException e) {
                log.warn("데이터셋 {} 표 그래프 반영 등록 실패", id, e);
              }
            });
  }

  /**
   * {@link #requestAll} 을 별도 트랜잭션에서 한다 — 행이 다른 연결에서 이미 커밋됐는데 호출자의 트랜잭션이 읽기 전용(차트 조회)이거나 실패로 끝나는 중일
   * 때 쓴다. 실패는 던지므로 호출자가 트랜잭션 경계 밖에서 잡는다.
   */
  @Transactional(propagation = Propagation.REQUIRES_NEW)
  public void requestAllInNewTransaction(Collection<Long> ids, Long changedBy) {
    requestAll(ids, changedBy);
  }

  /** 현재 테넌트의 활성 매핑 데이터셋을 모두 등록한다(무엇을 썼는지 알 수 없을 때). */
  public void requestAllActive() {
    repository.requestAllActive(Instant.now());
  }

  private static List<Long> ordered(Collection<Long> ids) {
    if (ids == null) return List.of();
    return ids.stream().filter(Objects::nonNull).distinct().sorted().toList();
  }

  /** 기록용 변경자. 권한 판단에는 쓰지 않는다. 배경 작업처럼 로그인 사용자가 없으면 null. */
  private static Long currentUserId() {
    Authentication auth = SecurityContextHolder.getContext().getAuthentication();
    return auth != null && auth.getPrincipal() instanceof Long userId ? userId : null;
  }
}
