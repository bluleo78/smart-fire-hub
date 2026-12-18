package com.smartfirehub.dbexecutor.health;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.boot.health.contributor.Status;

/** MySQL 드라이버 유무에 따른 health 상태. 드라이버는 runtimeOnly 로 들어와 있어야 한다. */
class MysqlDriverHealthIndicatorTest {

  @Test
  void missingDriver_down() {
    var h = new MysqlDriverHealthIndicator("com.example.DoesNotExist").health();
    assertThat(h.getStatus()).isEqualTo(Status.DOWN);
    assertThat(h.getDetails()).containsEntry("driver", "missing");
  }

  @Test
  void defaultDriver_isOnClasspathAndUp() {
    assertThat(new MysqlDriverHealthIndicator().health().getStatus()).isEqualTo(Status.UP);
  }
}
