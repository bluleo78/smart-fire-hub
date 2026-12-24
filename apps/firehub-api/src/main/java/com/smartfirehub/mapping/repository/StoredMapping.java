package com.smartfirehub.mapping.repository;

import com.smartfirehub.global.exception.EditConflictException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Optional;

// MappingRepository 반환 형태 — spec은 raw JSON 문자열(서비스가 MappingSpec으로 역직렬화). updatedAt 은 편집 충돌의
// 버전(WD-1887).
public record StoredMapping(long ontologyId, String specJson, String status, Instant updatedAt) {

  // WD-1887: 응답에 싣는 버전과 비교에 쓰는 버전은 같은 변환(UTC, 마이크로초 보존)이어야 한다. 매핑 저장·활성화와 연결 변경(WD-1919)이 함께
  // 쓰므로 여기에 둔다.
  public LocalDateTime version() {
    return LocalDateTime.ofInstant(updatedAt, ZoneOffset.UTC);
  }

  // 화면이 알고 있던 매핑과 지금 저장된 매핑이 다르면 409. 「없음」으로 읽었는데 생긴 것도, 읽은 매핑이 사라진 것도 바뀐 것이다. 보내지 않은
  // 기준은 비교하지 않는다. 매핑 저장(WD-1887)과 연결 변경(WD-1919)이 같은 규칙으로 판정하도록 여기에 둔다.
  public static void checkNotChanged(
      Optional<StoredMapping> current,
      LocalDateTime expectedUpdatedAt,
      Boolean expectedAbsent,
      String message) {
    if (Boolean.TRUE.equals(expectedAbsent) && current.isPresent()) {
      throw new EditConflictException(message);
    }
    EditConflictException.check(
        expectedUpdatedAt, current.map(StoredMapping::version).orElse(null), message);
  }
}
