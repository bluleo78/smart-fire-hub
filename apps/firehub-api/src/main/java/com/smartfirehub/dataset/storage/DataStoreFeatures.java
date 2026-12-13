package com.smartfirehub.dataset.storage;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/** 백엔드별 사용 가능 여부(WD-73). 아직 구현이 완성되지 않은 백엔드를 운영자가 고르지 못하게 막는 기능 플래그다. */
@Component
public class DataStoreFeatures {

  private final boolean tiberoEnabled;
  private final boolean mysqlEnabled;

  public DataStoreFeatures(
      @Value("${app.data-store.tibero-enabled:false}") boolean tiberoEnabled,
      @Value("${app.data-store.mysql-enabled:false}") boolean mysqlEnabled) {
    this.tiberoEnabled = tiberoEnabled;
    this.mysqlEnabled = mysqlEnabled;
  }

  /** POSTGRESQL 은 항상, TIBERO·MYSQL 은 각자의 플래그(app.data-store.*-enabled)에 따라 사용 가능하다. */
  public boolean isAvailable(DataStoreBackend backend) {
    return switch (backend) {
      case POSTGRESQL -> true;
      case TIBERO -> tiberoEnabled;
      case MYSQL -> mysqlEnabled;
    };
  }
}
