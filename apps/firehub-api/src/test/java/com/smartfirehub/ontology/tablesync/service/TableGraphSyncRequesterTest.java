package com.smartfirehub.ontology.tablesync.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;

/** 등록 창구(WD-1833) — 요청자 읽기, null·빈 목록 무시, 잠금 순서(id 오름차순)를 확인한다. */
class TableGraphSyncRequesterTest {

  private final TableGraphSyncRepository repository = mock(TableGraphSyncRepository.class);
  private final GraphOntologySourceRepository sources = mock(GraphOntologySourceRepository.class);
  private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
  // 다시 시도 간격은 시험에서 0 으로 줄인다.
  private final TableGraphSyncRequester requester =
      new TableGraphSyncRequester(
          repository,
          sources,
          transactions,
          Duration.ofSeconds(180),
          List.of(Duration.ZERO, Duration.ZERO),
          Duration.ofSeconds(5));

  @AfterEach
  void clearAuthentication() {
    SecurityContextHolder.clearContext();
  }

  @Test
  void request_로그인_사용자를_변경자로_적고_없으면_null() {
    requester.request(3L);
    verify(repository).request(eq(3L), eq(null), any(Instant.class));

    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(9L, null, List.of()));
    requester.request(4L);
    verify(repository).request(eq(4L), eq(9L), any(Instant.class));
  }

  @Test
  void null_id_와_빈_목록은_무시한다() {
    requester.request(null);
    requester.requestAll(null, null);
    requester.requestAll(List.of(), null);
    requester.requestAll(Arrays.asList((Long) null), null);

    verifyNoInteractions(repository);
  }

  @Test
  void requestAll_중복_없이_id_오름차순으로_등록한다() {
    requester.requestAll(Arrays.asList(5L, null, 2L, 5L), null);

    var order = inOrder(repository);
    order.verify(repository).request(eq(2L), eq(null), any(Instant.class));
    order.verify(repository).request(eq(5L), eq(null), any(Instant.class));
    order.verifyNoMoreInteractions();
  }

  @Test
  void requestAllSafely_는_오름차순으로_부르고_한_건이_실패해도_나머지를_등록한다() {
    doThrow(new IllegalStateException("x"))
        .when(repository)
        .request(eq(2L), eq(7L), any(Instant.class));

    requester.requestAllSafely(Arrays.asList(5L, 2L, null, 5L), 7L);

    var order = inOrder(repository);
    order.verify(repository).request(eq(2L), eq(7L), any(Instant.class));
    order.verify(repository).request(eq(5L), eq(7L), any(Instant.class));
    order.verify(repository, times(2)).request(eq(2L), eq(7L), any(Instant.class));
    order.verifyNoMoreInteractions();
  }

  @Test
  void requestNow_는_등록한_뒤_대기_시간을_없앤다() {
    requester.requestNow(3L, 9L);

    var order = inOrder(repository);
    order.verify(repository).request(eq(3L), eq(9L), any(Instant.class));
    order.verify(repository).retry(eq(3L), any(Instant.class));
    order.verifyNoMoreInteractions();
  }

  @Test
  void requestAllSafely_는_한_바퀴를_먼저_돌고_실패한_것만_새_트랜잭션에서_두_번_더_시도한다() {
    doThrow(new IllegalStateException("x"))
        .when(repository)
        .request(eq(2L), eq(7L), any(Instant.class));

    requester.requestAllSafely(List.of(2L, 5L), 7L);

    var order = inOrder(repository);
    order.verify(repository).request(eq(2L), eq(7L), any(Instant.class));
    order.verify(repository).request(eq(5L), eq(7L), any(Instant.class));
    order.verify(repository, times(2)).request(eq(2L), eq(7L), any(Instant.class));
    order.verifyNoMoreInteractions();
    verify(transactions, times(4))
        .getTransaction(
            argThat(
                d -> d.getPropagationBehavior() == TransactionDefinition.PROPAGATION_REQUIRES_NEW));
  }

  @Test
  void requestAllSafely_는_상한을_넘기면_다음_바퀴를_시작하지_않는다() {
    var impatient =
        new TableGraphSyncRequester(
            repository,
            mock(GraphOntologySourceRepository.class),
            transactions,
            Duration.ofSeconds(180),
            List.of(Duration.ZERO, Duration.ZERO),
            Duration.ZERO);
    doThrow(new IllegalStateException("x"))
        .when(repository)
        .request(eq(2L), eq(7L), any(Instant.class));

    impatient.requestAllSafely(List.of(2L, 5L), 7L);

    verify(repository).request(eq(2L), eq(7L), any(Instant.class));
    verify(repository).request(eq(5L), eq(7L), any(Instant.class));
    verifyNoMoreInteractions(repository);
  }

  @Test
  void retrySharedCleanups_는_가장_늦은_정리_바로_뒤로_한_번만_다시_잡는다() {
    Instant now = Instant.parse("2026-01-02T03:04:05Z");

    requester.retrySharedCleanups(Map.of(5L, now, 2L, now.plusSeconds(180)));
    requester.retrySharedCleanups(Map.of());

    verify(sources)
        .rescheduleCleanupsSharedWith(List.of(2L, 5L), now.plusSeconds(180).plusMillis(1));
    verifyNoMoreInteractions(sources);
  }

  @Test
  void requestCleanupOnDelete_는_도는_중이면_임대_뒤로_잡고_출처가_없으면_비어_있다() {
    Mockito.when(repository.lockAndCheckRunning(3L)).thenReturn(true);
    Mockito.when(sources.requestCleanup(eq(3L), any(Instant.class))).thenReturn(1);
    Instant before = Instant.now();

    assertThat(requester.requestCleanupOnDelete(3L).orElseThrow())
        .isAfterOrEqualTo(before.plusSeconds(180));
    assertThat(requester.requestCleanupOnDelete(4L)).isEmpty();
  }

  @Test
  void requestEach_는_등록하지_못한_id_를_돌려준다() {
    doThrow(new IllegalStateException("x"))
        .when(repository)
        .request(eq(2L), eq(7L), any(Instant.class));

    assertThat(requester.requestEach(Arrays.asList(5L, null, 2L, 5L), 7L)).containsExactly(2L);
  }

  @Test
  void requestAllSafely_는_쉬는_중_인터럽트되면_플래그를_되살리고_그만둔다() {
    TableGraphSyncRequester slow =
        new TableGraphSyncRequester(
            repository,
            mock(GraphOntologySourceRepository.class),
            transactions,
            Duration.ofSeconds(180),
            List.of(Duration.ofSeconds(30)),
            Duration.ofMinutes(5));
    doAnswer(
            call -> {
              Thread.currentThread().interrupt();
              throw new IllegalStateException("x");
            })
        .when(repository)
        .request(eq(2L), eq(null), any(Instant.class));

    slow.requestAllSafely(List.of(2L, 5L), null);

    assertThat(Thread.interrupted()).isTrue();
    verify(repository).request(eq(2L), eq(null), any(Instant.class));
    verify(repository).request(eq(5L), eq(null), any(Instant.class));
    verifyNoMoreInteractions(repository);
  }
}
