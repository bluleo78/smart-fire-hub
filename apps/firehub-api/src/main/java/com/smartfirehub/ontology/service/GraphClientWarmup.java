package com.smartfirehub.ontology.service;

import lombok.RequiredArgsConstructor;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * 기동 직후 ai-agent WebClient 를 한 번 데우는 리스너 (WD-1634).
 *
 * <p>재기동 뒤 첫 지식그래프 조회가 WebClient(Reactor Netty) 첫 사용 비용(측정상 약 0.23초)을 떠안지 않게 한다. 논블로킹 subscribe 만
 * 하므로 기동을 지연시키지 않고, ai-agent 가 늦게 떠도 실패는 로그만 남아 무해하다.
 *
 * <p>{@code agent.warmup-enabled=false} 면 빈을 만들지 않는다 — 통합 테스트 컨텍스트마다 stub 주소로 1분간 재시도가 돌며 다른 테스트의
 * WireMock 기록을 어지럽히지 않게 테스트 프로필에서 끈다(기본은 켬).
 */
@Component
@ConditionalOnProperty(name = "agent.warmup-enabled", havingValue = "true", matchIfMissing = true)
@RequiredArgsConstructor
public class GraphClientWarmup {

  private final OntologyService ontologyService;

  /** 애플리케이션이 요청받을 준비가 되면 결과를 기다리지 않고 워밍업을 발사한다. */
  @EventListener(ApplicationReadyEvent.class)
  public void onReady() {
    ontologyService
        .warmUpGraphClient()
        // 오류는 warmUpGraphClient 가 로그로 남기고 삼킨다(onErrorResume) — 여기서는 발사만 한다.
        .subscribe();
  }
}
