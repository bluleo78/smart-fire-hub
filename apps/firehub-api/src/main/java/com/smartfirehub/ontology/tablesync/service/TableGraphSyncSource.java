package com.smartfirehub.ontology.tablesync.service;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.dto.DatasetResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.repository.DatasetRepository;
import com.smartfirehub.dataset.service.DataTableRowService;
import com.smartfirehub.mapping.dto.MappingResponse;
import com.smartfirehub.mapping.dto.MappingSpec;
import com.smartfirehub.mapping.service.MappingService;
import com.smartfirehub.ontology.dto.OntologyResponse;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.tablesync.exception.MappingColumnMissingException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 표 데이터 자동 그래프 반영의 시스템 읽기(WD-1833). 워커(배경 스레드)가 사용자 없이 매핑·온톨로지·행을 읽는다.
 *
 * <p><b>사용자 권한·열람 등급을 보지 않는다</b> — 요청자가 없는 시스템 작업이며, 데이터를 AI 에 보내도 되는지는 {@link
 * TableGraphSyncPolicyGate} 가 따로 판정한다. 테넌트 범위는 {@code TenantContext} 가 정하고, 메서드 트랜잭션이 RLS GUC 를
 * 심는다. 트랜잭션은 메서드 하나로 끝나므로 호출자는 HTTP 를 트랜잭션 밖에서 부를 수 있다.
 */
@Service
@RequiredArgsConstructor
public class TableGraphSyncSource {

  /** 물리 데이터 테이블이 없는 저장 유형 — 표 데이터셋이 아니다. */
  private static final Set<String> NON_TABLE_TYPES = Set.of("DOCUMENT", "FILE");

  private final DatasetRepository datasetRepository;
  private final DatasetColumnRepository columnRepository;
  private final MappingService mappingService;
  private final OntologyRepository ontologyRepository;
  private final DataTableRowService rowService;
  private final GraphOntologySourceRepository sourceRepository;

  /**
   * 한 번의 반영이 쓰는 읽기 기준. {@code columns} 는 매핑이 쓰는 열(중복 없이)이고 {@code columnTypes} 는 그 열의 타입이다. {@code
   * graphOntologyIds} 는 이 데이터셋이 그래프를 썼을 수 있는 온톨로지(지금 것 포함, WD-1880).
   */
  public record Snapshot(
      long datasetId,
      String tableName,
      List<String> columns,
      Map<String, String> columnTypes,
      MappingResponse mapping,
      OntologyResponse ontology,
      List<Long> graphOntologyIds) {}

  /** DB 에서 읽은 지금의 표 이름·활성 매핑·매핑이 쓰는 열의 타입. */
  private record Basis(
      String tableName, Map<String, String> columnTypes, MappingResponse mapping) {}

  /**
   * 활성 매핑이 있는 표 데이터셋의 읽기 기준을 만든다.
   *
   * @return 데이터셋이 없거나 표가 아니거나 활성 매핑이 없으면 empty
   * @throws MappingColumnMissingException 매핑이 쓰는 열이 데이터셋에 없을 때
   */
  @Transactional(readOnly = true)
  public Optional<Snapshot> open(long datasetId) {
    return basis(datasetId)
        .map(
            b ->
                new Snapshot(
                    datasetId,
                    b.tableName(),
                    List.copyOf(b.columnTypes().keySet()),
                    b.columnTypes(),
                    b.mapping(),
                    ontologyRepository.findById(b.mapping().ontologyId()),
                    sourceRepository.findOntologyIds(datasetId)));
  }

  /**
   * 읽기 기준을 만든 뒤 표 이름·활성 매핑·매핑이 쓰는 열이 달라졌는가 — 행을 읽지 못한 까닭이 도는 중의 구조 변경인지 가른다. 데이터셋이나 매핑이 없어졌거나 쓰는 열이
   * 없어진 것도 달라진 것이다.
   */
  @Transactional(readOnly = true)
  public boolean changedSince(Snapshot s) {
    try {
      return basis(s.datasetId())
          .map(
              b ->
                  !b.tableName().equals(s.tableName())
                      || !b.columnTypes().equals(s.columnTypes())
                      || !Objects.equals(b.mapping().ontologyId(), s.mapping().ontologyId())
                      || !Objects.equals(b.mapping().spec(), s.mapping().spec()))
          .orElse(true);
    } catch (MappingColumnMissingException e) {
      return true;
    }
  }

  private Optional<Basis> basis(long datasetId) {
    DatasetResponse dataset = datasetRepository.findById(datasetId).orElse(null);
    if (dataset == null || NON_TABLE_TYPES.contains(dataset.storageType())) {
      return Optional.empty();
    }
    MappingResponse mapping =
        mappingService.get(datasetId).filter(m -> "active".equals(m.status())).orElse(null);
    if (mapping == null) {
      return Optional.empty();
    }

    Map<String, String> allTypes = new LinkedHashMap<>();
    for (DatasetColumnResponse column : columnRepository.findByDatasetId(datasetId)) {
      allTypes.put(column.columnName(), column.dataType());
    }
    Map<String, String> columnTypes = new LinkedHashMap<>();
    for (String column : mappedColumns(mapping.spec())) {
      if (!allTypes.containsKey(column)) {
        throw new MappingColumnMissingException(column);
      }
      columnTypes.put(column, allTypes.get(column));
    }
    return Optional.of(new Basis(dataset.tableName(), columnTypes, mapping));
  }

  /** {@code afterId} 다음 행을 id 순으로 최대 {@code size} 건 — 값은 데이터 탭 조회와 같다. */
  @Transactional(readOnly = true)
  public List<Map<String, Object>> rowsAfter(Snapshot s, long afterId, int size) {
    return rowService.queryRowsAfter(s.tableName(), s.columns(), s.columnTypes(), afterId, size);
  }

  /** 표의 지금 행 수 — 큰 표를 ANY 줄로만 보내는 판단에 쓴다. 저장소의 시간 제한을 넘겨 세지 못했으면 빈 값. */
  @Transactional(readOnly = true)
  public OptionalLong countRows(Snapshot s, Duration limit) {
    return rowService.countRowsWithin(s.tableName(), limit);
  }

  /** 지금의 매핑(상태 무관) — 도는 중 초안으로 돌아가거나 지워진 것을 호출자가 알 수 있게 상태를 거르지 않는다. */
  @Transactional(readOnly = true)
  public Optional<MappingResponse> mapping(long datasetId) {
    return mappingService.get(datasetId);
  }

  /**
   * 지금의 온톨로지 문서.
   *
   * @throws com.smartfirehub.ontology.exception.OntologyNotFoundException 그 id 가 없을 때
   */
  @Transactional(readOnly = true)
  public OntologyResponse ontology(long ontologyId) {
    return ontologyRepository.findById(ontologyId);
  }

  /** 매핑이 값을 읽는 열 — 엔티티 이름 열과 속성 열, 중복 없이 선언 순서대로. 관계는 엔티티 참조라 열을 더 쓰지 않는다. */
  private static Set<String> mappedColumns(MappingSpec spec) {
    Set<String> columns = new LinkedHashSet<>();
    if (spec.entities() == null) {
      return columns;
    }
    for (MappingSpec.EntityMapping entity : spec.entities()) {
      columns.add(entity.nameColumn());
      if (entity.properties() != null) {
        entity.properties().forEach(p -> columns.add(p.column()));
      }
    }
    return columns;
  }
}
