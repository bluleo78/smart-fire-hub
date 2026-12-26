"""데이터셋 TIMESTAMP(시간대 없음) 컬럼의 저장 기준 시간대(WD-2066).

시간대가 붙은 시각은 Asia/Seoul 벽시계로 바꿔 시간대 없이 저장한다 — 수집한 시각이 데이터 탭·SQL 에서 원본과 같은 때로 읽히게 하려는
것이며, 프로세스·DB 세션 시간대에 기대지 않는다. api 의 ``StorageTimeZone``·``JsonResponseParser`` 와 같은 값을 내야 한다.
"""
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

# 저장 기준 시간대. 고정 +09:00 이 아니라 IANA 규칙(1908년 전 지방 평균시·1987~88년 서머타임 포함)을 따른다.
STORAGE_ZONE = ZoneInfo("Asia/Seoul")


def to_stored(value: datetime) -> datetime:
    """저장값(시간대 없는 KST 벽시계)을 돌려준다. 시간대 없는 값은 적힌 그대로다.

    KST 연도가 1~9999 밖이면 ``OverflowError`` — 호출자의 값 변환 실패로 이어진다.
    """
    if value.tzinfo is None:
        return value
    # astimezone 은 UTC 를 거치므로 1년·9999년 경계에서 (저장값은 범위 안이어도) 넘친다 — Java 와 달라진다. 그래서 연도를 한 해 안쪽으로
    # 당긴 시각으로 KST 오프셋만 구하고, 두 오프셋 차이를 원래 벽시계에 더한다. timezone.utc 를 거치는 것은 원본도 Asia/Seoul 일 때
    # 없는 시각(서머타임 시작)을 Java 처럼 뒤로 옮기기 위해서다.
    probe = value.replace(year=min(max(value.year, 2), 9998))
    offset = probe.astimezone(timezone.utc).astimezone(STORAGE_ZONE).utcoffset()
    return value.replace(tzinfo=None, fold=0) + (offset - value.utcoffset())
