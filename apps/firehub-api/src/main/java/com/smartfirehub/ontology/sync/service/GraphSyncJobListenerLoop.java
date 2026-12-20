package com.smartfirehub.ontology.sync.service;

import com.smartfirehub.global.platformdb.OutboxWakeupChannel;
import java.time.Duration;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

/**
 * 그래프 반영 작업 워커를 깨우는 전용 리스너 스레드(WD-1670) — 알림의 {@code OutboxListenerLoop} 를 본뜬다.
 *
 * <p>타입 편집이 작업을 적고 커밋하면 {@code OutboxWakeupChannel.publish()} 가 신호를 보내고, 이 루프가 받아 {@link
 * GraphSyncJobWorker#onNotify()} 를 부른다. 채널 이름이 알림과 공용이라 서로의 신호에 헛깨움이 있을 수 있으나 빈 순회라 무해하다.
 *
 * <p>풀 밖 전용 연결로 구독하므로(채널 구현이 책임진다) 루프가 도는 내내 풀 커넥션을 점유하지 않는다. 도메인 행을 읽지 않아 테넌트 컨텍스트가 필요 없다 — 테넌트
 * 스코프는 {@code onNotify} 가 부르는 워커 순회 안에서 열린다.
 */
@Component
public class GraphSyncJobListenerLoop {

  private static final Logger log = LoggerFactory.getLogger(GraphSyncJobListenerLoop.class);

  private final OutboxWakeupChannel channel;
  private final GraphSyncJobWorker worker;
  private final boolean workerEnabled;
  private final boolean listenEnabled;
  private volatile boolean running = true;

  public GraphSyncJobListenerLoop(
      OutboxWakeupChannel channel,
      GraphSyncJobWorker worker,
      @Value("${firehub.graph-sync.worker.enabled:true}") boolean workerEnabled,
      @Value("${firehub.graph-sync.worker.listen-enabled:true}") boolean listenEnabled) {
    this.channel = channel;
    this.worker = worker;
    this.workerEnabled = workerEnabled;
    this.listenEnabled = listenEnabled;
  }

  /** 앱이 준비되면 데몬 스레드로 루프를 시작한다. 워커나 리스너가 꺼져 있으면 시작하지 않는다(30초 폴링만). */
  @EventListener(ApplicationReadyEvent.class)
  void start() {
    if (!workerEnabled || !listenEnabled) {
      log.info(
          "GraphSyncJobListenerLoop disabled (workerEnabled={}, listenEnabled={})",
          workerEnabled,
          listenEnabled);
      return;
    }
    Thread t = new Thread(this::loop, "graph-sync-listener");
    t.setDaemon(true);
    t.start();
  }

  /** 런타임 중지 훅(테스트·종료용). */
  public void stop() {
    running = false;
  }

  /**
   * 구독 루프 본체. 채널이 연결 오류로 던지면 5초 뒤 재시도한다. 스레드가 인터럽트되면 멈춘다 — 꺼진 채널 구현이 인터럽트 플래그를 세운 채 곧바로 돌아와도 바쁜 루프가
   * 되지 않게 한다.
   */
  void loop() {
    while (running && !Thread.currentThread().isInterrupted()) {
      try {
        channel.listen(() -> running, Duration.ofMillis(30_000), worker::onNotify);
      } catch (Exception e) {
        log.warn("graph-sync listener loop error, retry in 5s", e);
        try {
          Thread.sleep(5_000);
        } catch (InterruptedException ie) {
          Thread.currentThread().interrupt();
          return;
        }
      }
    }
  }
}
