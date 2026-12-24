package com.smartfirehub.ontology.tablesync.service;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

/** 등록 창구(WD-1833) — 요청자 읽기, null·빈 목록 무시, 잠금 순서(id 오름차순)를 확인한다. */
class TableGraphSyncRequesterTest {

  private final TableGraphSyncRepository repository = mock(TableGraphSyncRepository.class);
  private final TableGraphSyncRequester requester = new TableGraphSyncRequester(repository);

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
  void requestAllActive_는_저장소에_맡긴다() {
    requester.requestAllActive();

    verify(repository).requestAllActive(any(Instant.class));
  }
}
