package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.mysql.MysqlAccountPlan;
import com.smartfirehub.dataset.storage.tibero.TiberoAccountPlan;

/** 백엔드 → {@link ExternalAccountPlan} 생성(WD-1510). */
public final class ExternalAccountPlans {

  private ExternalAccountPlans() {}

  /**
   * 모든 역할의 비밀번호를 새로 생성해 백엔드에 맞는 계정 계획을 만든다.
   *
   * @throws IllegalArgumentException 외부 저장소가 아닌 백엔드, 또는 계획 규칙 위반
   */
  public static ExternalAccountPlan generate(
      DataStoreBackend backend, long tenantId, String tablespace, DataStorePasswordGenerator gen) {
    return switch (backend) {
      case TIBERO -> TiberoAccountPlan.generate(tenantId, tablespace, gen);
      case POSTGRESQL -> throw new IllegalArgumentException("외부 저장소 백엔드가 아닙니다: " + backend);
      // MySQL 은 테이블스페이스가 없어 요청값(tablespace)을 무시한다.
      case MYSQL -> MysqlAccountPlan.generate(tenantId, gen);
    };
  }
}
