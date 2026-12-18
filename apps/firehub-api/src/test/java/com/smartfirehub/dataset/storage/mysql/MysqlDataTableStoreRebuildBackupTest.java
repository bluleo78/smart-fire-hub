package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.dataset.storage.DataTableStore.RebuildBackupState;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.securitylevel.pythonread.MysqlPythonReadGrantSync;
import java.sql.SQLException;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/**
 * MySQL 저장소의 재생성 보관 기본 동작과 잠금 대기 오류 번역 단위 시험(WD-1511 최종 리뷰 C1 안전망·I1).
 *
 * <p>인터페이스 기본 구현은 {@link UnsupportedOperationException}(500)이라 MySQL TEMP 데이터셋 삭제·재생성이 500 으로 끝났다.
 * 보관본을 만들지 않는 MySQL 은 지우기를 「지울 것 없음」(false)으로, 보관·되돌리기를 422 로 돌려줘야 한다. 어느 쪽도 저장소에 접속하지 않는다.
 */
class MysqlDataTableStoreRebuildBackupTest {

  private final ExternalStoreConnections connections = mock(ExternalStoreConnections.class);
  private final MysqlDataTableStore store =
      new MysqlDataTableStore(
          connections, new MysqlDataRowStore(connections), mock(MysqlPythonReadGrantSync.class));

  @Test
  void 보관본_지우기는_지울_것이_없어_false_이고_접속하지_않는다() {
    assertThat(store.dropRebuildBackup("t1", "rtmp_bak_x", null)).isFalse();
    assertThat(store.dropRebuildBackup("t1", "rtmp_bak_x", 42L)).isFalse();
    verifyNoInteractions(connections);
  }

  @Test
  void 보관으로_옮기기는_두_판_모두_422() {
    assertThatThrownBy(() -> store.moveToRebuildBackup("t1", "rtmp_bak_x"))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
    assertThatThrownBy(() -> store.moveToRebuildBackup("t1", "rtmp_bak_x", "fp"))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  @Test
  void 보관본_되돌리기는_422() {
    assertThatThrownBy(() -> store.restoreRebuildBackup("t1", "rtmp_bak_x", 1L))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  @Test
  void 보관본_맞춤은_할_일이_없어_NONE() {
    assertThat(store.reconcileRebuildBackup("t1", "fp")).isEqualTo(RebuildBackupState.NONE);
    verifyNoInteractions(connections);
  }

  @Test
  void 잠금_대기_상한_초과_1205_는_409_안내로_번역된다() {
    RuntimeException translated =
        MysqlErrors.translate(
            new SQLException("Lock wait timeout exceeded", "HY000", MysqlErrors.LOCK_WAIT_TIMEOUT),
            "t1");

    assertThat(translated).isInstanceOf(CodedApiException.class).hasMessageContaining("t1");
    CodedApiException coded = (CodedApiException) translated;
    assertThat(coded.code()).isEqualTo("DATA_STORE_TABLE_BUSY");
    assertThat(coded.status()).isEqualTo(HttpStatus.CONFLICT);
  }
}
