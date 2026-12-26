package com.smartfirehub.support;

import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.user.dto.UserResponse;
import java.util.Collection;
import java.util.List;
import org.jooq.DSLContext;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 데이터셋 ↔ 온톨로지 연결·매핑 테스트(WD-1329)가 공유하는 픽스처 도우미.
 *
 * <p>dataset_ontology·dataset_mapping 은 dataset_id 에 FK 가 없다. 픽스처의 raw DELETE 는 서비스 정리를 거치지 않으므로,
 * 정리 때 세 표를 순서대로 직접 지워야 한다. 이 순서와 DOCUMENT 데이터셋 생성 요청을 테스트마다 복사하지 않도록 한곳에 모았다.
 */
public final class DatasetLinkTestSupport {

  private DatasetLinkTestSupport() {}

  /** 테넌트 기본값으로 멤버 사용자 1명을 만든다 — 이메일·표시 이름은 key 에서 파생한다. */
  public static Long createMember(
      DSLContext dsl, TransactionTemplate tx, PasswordEncoder encoder, String key, long tenantId) {
    UserResponse user =
        TestUsers.createMember(
            dsl, tx, encoder, key, key + "@example.com", "Password123", key, tenantId);
    return user.id();
  }

  /** 테이블 없는 DOCUMENT 데이터셋을 서비스로 만든다 — 동적 테이블 없이 삭제·연결 경로만 태운다. */
  public static long createDocumentDataset(
      DatasetService datasetService, String name, String tableName, long userId) {
    return datasetService
        .createDataset(
            new CreateDatasetRequest(
                name, tableName, null, null, "DOCUMENT", "SOURCE", List.of(), null),
            userId)
        .id();
  }

  /** TEXT 열 하나짜리 표 데이터셋을 서비스로 만든다 — 이름과 테이블 이름은 prefix 에 시각을 붙여 겹치지 않게 한다. */
  public static long createTableDataset(DatasetService datasetService, String prefix, long userId) {
    String table = prefix + "_" + System.nanoTime();
    return datasetService
        .createDataset(
            new CreateDatasetRequest(
                table,
                table,
                null,
                null,
                "TABLE",
                "SOURCE",
                List.of(new DatasetColumnRequest("name", "name", "TEXT", null, true, false, null)),
                null),
            userId)
        .id();
  }

  /** 데이터셋과 그 연결·매핑 행을 지운다. RLS 때문에 호출자가 테넌트 트랜잭션(inTenantFixture 등) 안에서 불러야 한다. */
  public static void deleteDatasetRows(DSLContext dsl, Collection<Long> datasetIds) {
    for (Long id : datasetIds) {
      dsl.deleteFrom(table(name("dataset_mapping")))
          .where(field(name("dataset_id"), Long.class).eq(id))
          .execute();
      dsl.deleteFrom(table(name("dataset_ontology")))
          .where(field(name("dataset_id"), Long.class).eq(id))
          .execute();
      dsl.deleteFrom(table(name("dataset"))).where(field(name("id"), Long.class).eq(id)).execute();
    }
  }

  /** 지정한 표에서 dataset_id 에 해당하는 행 수 — 호출자의 트랜잭션 안에서 센다. */
  public static int countByDataset(DSLContext dsl, String tableName, long datasetId) {
    return dsl.fetchCount(
        table(name(tableName)), field(name("dataset_id"), Long.class).eq(datasetId));
  }
}
