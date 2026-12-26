package com.smartfirehub.ontology.tablesync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.global.platformdb.mybatis.TiberoTextLimits;
import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.apache.ibatis.session.RowBounds;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.annotation.Transactional;

/**
 * TableGraphSyncRepository 의 MyBatis 구현(WD-1833) — {@code JooqTableGraphSyncRepository} 와 같은 의미.
 */
// 클래스 레벨 @Transactional 이유: RLS 테넌트 GUC 는 트랜잭션이 열리는 순간에만 심긴다. 지우지 말 것.
@PlatformMyBatisRepository
@Transactional
public class MyBatisTableGraphSyncRepository implements TableGraphSyncRepository {

  private final TableGraphSyncMapper mapper;

  public MyBatisTableGraphSyncRepository(TableGraphSyncMapper mapper) {
    this.mapper = mapper;
  }

  @Override
  public boolean request(long datasetId, Long changedBy, Instant now) {
    // 잠금 순서와 까닭은 jOOQ 구현의 request 와 같다: (작업 행이 없을 때만) 데이터셋 → 매핑 → 작업 행.
    if (mapper.countRow(datasetId) == 0 && mapper.lockDataset(datasetId) == null) return false;
    // 상태를 SQL 에서 거르지 않는다 — 거르면 활성화 중인 행을 기다리지 않는다.
    if (!"active".equals(mapper.lockMappingStatus(datasetId))) return false;
    TableGraphSyncMapper.LockedRow row = mapper.lockRow(datasetId);
    if (row == null) {
      // 세대 2: 세대 1 은 배포 시드 표지라, 편집으로 생긴 행이 시드 뒤로 밀리지 않게 한 번 올려 넣는다.
      if (insertIfAbsent(
          datasetId, 2, changedBy, now, TableGraphSyncRepository.debouncedNextAttempt(now, now))) {
        return true;
      }
      row = mapper.lockRow(datasetId); // 잠금을 기다리는 사이 다른 쓰기가 만들었다.
    }
    // 행은 위에서 잠겼으므로 상태 분기를 자바에서 정해도 사이에 바뀌지 않는다.
    // 갱신은 한 문장으로 한다 — 같은 트랜잭션에서 한 행을 두 번 고치면 PG 가 FK 를 다시 확인하며 데이터셋 행을 잠가 위의 잠금 순서가 깨진다.
    boolean reopen = "DONE".equals(row.status());
    OffsetDateTime nextAttemptAt = null;
    if (reopen) {
      nextAttemptAt = utc(TableGraphSyncRepository.debouncedNextAttempt(now, now));
    } else if ("PENDING".equals(row.status()) && row.lastError() == null) {
      nextAttemptAt =
          utc(TableGraphSyncRepository.debouncedNextAttempt(now, row.firstRequestedAt()));
    }
    mapper.bumpOnRequest(datasetId, changedBy, utc(now), reopen, nextAttemptAt);
    return true;
  }

  /** 행이 없을 때만 넣는다. PG 는 ON CONFLICT, Tibero 는 중복 키(문장 단위 실패라 트랜잭션은 산다)를 false 로 본다. */
  private boolean insertIfAbsent(
      long datasetId, long generation, Long changedBy, Instant now, Instant nextAttemptAt) {
    try {
      return mapper.insertIfAbsent(datasetId, generation, changedBy, utc(now), utc(nextAttemptAt))
          > 0;
    } catch (DuplicateKeyException e) {
      return false;
    }
  }

  @Override
  public Optional<TableGraphSyncJob> claimDue(Instant now, Long maxRowCount) {
    // RowBounds 는 Tibero 판의 유일한 행 제한이다(XML 참조).
    List<Long> ids = mapper.selectDueIdsForUpdate(utc(now), maxRowCount, new RowBounds(0, 1));
    return ids.isEmpty() ? Optional.empty() : Optional.of(markClaimed(ids.get(0), now));
  }

  @Override
  public Optional<TableGraphSyncJob> claimDataset(
      long datasetId, Instant now, Instant staleBefore) {
    TableGraphSyncMapper.LockedRow row = mapper.lockRow(datasetId);
    if (row == null) {
      if (mapper.lockDataset(datasetId) == null) return Optional.empty();
      insertIfAbsent(datasetId, 1, null, now, now);
      row = mapper.lockRow(datasetId);
    }
    if (mapper.countClaimable(datasetId, utc(staleBefore)) == 0) return Optional.empty();
    return Optional.of(markClaimed(row.id(), now));
  }

  /** 잠근 행 하나를 RUNNING 으로 바꾸고 새 token 과 지금 세대를 적는다. */
  private TableGraphSyncJob markClaimed(long id, Instant now) {
    mapper.markClaimed(id, UUID.randomUUID().toString(), utc(now));
    TableGraphSyncMapper.ClaimedRow r = mapper.selectClaimed(id);
    return new TableGraphSyncJob(
        r.id(), r.datasetId(), r.claimToken(), r.attemptCount(), r.rowCount());
  }

  @Override
  public boolean heartbeat(long datasetId, String token, Instant now, long progressRows) {
    return mapper.heartbeat(datasetId, token, utc(now), progressRows) > 0;
  }

  @Override
  public boolean saveRowCount(long datasetId, String token, long rowCount) {
    return mapper.saveRowCount(datasetId, token, rowCount) > 0;
  }

  @Override
  public boolean saveRowCountIfUnchanged(long datasetId, String token, long rowCount) {
    return mapper.saveRowCountIfUnchanged(datasetId, token, rowCount) > 0;
  }

  @Override
  public boolean release(long datasetId, String token, Instant now) {
    return mapper.release(datasetId, token, utc(now)) > 0;
  }

  @Override
  public boolean complete(long datasetId, String token, Instant now) {
    return complete(datasetId, token, now, utc(now));
  }

  @Override
  public boolean completeWithoutSync(long datasetId, String token, Instant now) {
    return complete(datasetId, token, now, null);
  }

  /** {@code syncedAt} 이 null 이면 앞서 적힌 반영 시각을 둔다. */
  private boolean complete(long datasetId, String token, Instant now, OffsetDateTime syncedAt) {
    // 같은 세대면 DONE, 아니면 둘째 문장으로 다시 대기 — 술어가 겹치지 않는다.
    if (mapper.completeSameGeneration(datasetId, token, utc(now), syncedAt) > 0) return true;
    return mapper.completeChangedGeneration(
            datasetId, token, utc(now), syncedAt, utc(now.plus(RERUN_AFTER_COMPLETE)))
        > 0;
  }

  @Override
  public boolean requeue(long datasetId, String token, Instant nextAttemptAt) {
    return mapper.requeue(datasetId, token, utc(Instant.now()), utc(nextAttemptAt)) > 0;
  }

  @Override
  public boolean fail(
      long datasetId, String token, Instant now, Instant nextAttemptAt, String error) {
    // 빈 문구는 Tibero 에서 NULL 이 돼 실패 표시가 사라지므로 기본 문구를 적고, 긴 문구는 VARCHAR2 한도 안으로 자른다.
    String message = error == null || error.isBlank() ? "알 수 없는 오류" : error;
    return mapper.fail(
            datasetId,
            token,
            utc(now),
            utc(nextAttemptAt),
            TiberoTextLimits.truncateErrorMessage(message))
        > 0;
  }

  @Override
  public int reclaimStale(Instant staleBefore, Instant now) {
    List<Long> ids = mapper.selectStaleIdsForUpdate(utc(staleBefore));
    return ids.isEmpty() ? 0 : mapper.reclaim(ids, utc(now));
  }

  @Override
  public boolean lockAndCheckRunning(long datasetId) {
    TableGraphSyncMapper.LockedRow row = mapper.lockRow(datasetId);
    return row != null && "RUNNING".equals(row.status());
  }

  @Override
  public boolean retry(long datasetId, Instant now) {
    if (!hasActiveMapping(datasetId)) return false;
    TableGraphSyncMapper.LockedRow row = mapper.lockRow(datasetId);
    if (row == null) {
      if (mapper.lockDataset(datasetId) == null) return false;
      if (insertIfAbsent(datasetId, 2, null, now, now)) return true;
      row = mapper.lockRow(datasetId);
    }
    if ("RUNNING".equals(row.status())) {
      // 임대는 그대로 두고 시도 횟수만 되돌린다.
      mapper.resetAttempts(datasetId, utc(now));
    } else {
      mapper.retry(datasetId, utc(now));
    }
    return true;
  }

  @Override
  public List<Long> findActiveMappingDatasetIds() {
    return mapper.selectActiveDatasetIds();
  }

  @Override
  public boolean hasActiveMapping(long datasetId) {
    return mapper.countActiveMapping(datasetId) > 0;
  }

  @Override
  public List<TableGraphSyncRow> findByOntology(long ontologyId, DatasetVisibility visibility) {
    return mapper.selectByOntology(ontologyId, MyBatisDatasetVisibility.params(visibility)).stream()
        .map(MyBatisTableGraphSyncRepository::toRow)
        .toList();
  }

  @Override
  public Optional<TableGraphSyncRow> findByDataset(long datasetId) {
    return Optional.ofNullable(mapper.selectByDataset(datasetId))
        .map(MyBatisTableGraphSyncRepository::toRow);
  }

  private static TableGraphSyncRow toRow(TableGraphSyncMapper.ViewRow r) {
    return new TableGraphSyncRow(
        r.datasetId(),
        r.datasetName(),
        TableGraphSyncState.derive(r.status(), r.lastError()),
        r.lastSyncedAt(),
        r.lastError(),
        r.rowCount(),
        r.progressRows(),
        r.attemptCount(),
        r.nextAttemptAt());
  }

  private static OffsetDateTime utc(Instant instant) {
    return instant.atOffset(ZoneOffset.UTC);
  }
}
