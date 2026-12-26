"""WD-2066: 저장 기준(Asia/Seoul 벽시계) 변환 — api StorageTimeZone 과 같은 값이어야 한다(기대값은 Java 시험과 공유)."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.schemas.requests import FieldMapping
from app.services.api_call_executor import ApiCallException, _parse_and_map
from app.services.python_executor import ValueConversionError, _apply_type_conversion, _convert_single
from app.services.storage_time import STORAGE_ZONE, to_stored

# (원본, 저장값) — 검증 표와 경계(지방 평균시 +08:27:52, UTC 로는 0년, 1988년 서머타임 +10:00).
CASES = [
    ("2026-12-26T09:00:00+09:00", "2026-12-26T09:00:00"),
    ("2026-12-26T00:00:00Z", "2026-12-26T09:00:00"),
    ("2026-12-26T09:00:00", "2026-12-26T09:00:00"),
    ("2026-12-25T15:30:00Z", "2026-12-26T00:30:00"),
    ("0001-01-01T00:00:00Z", "0001-01-01T08:27:52"),
    ("0001-01-01T00:00:00+08:00", "0001-01-01T00:27:52"),
    ("9999-12-31T23:59:59+09:00", "9999-12-31T23:59:59"),
    ("1988-07-01T00:00:00Z", "1988-07-01T10:00:00"),
]

# KST 로 바꾼 연도가 1~9999 밖인 값.
OUT_OF_RANGE = ["9999-12-31T23:59:59Z", "0001-01-01T00:00:00+09:00"]


def _parse(value, source_timezone=None):
    """API_CALL 경로 — 매핑 하나짜리 응답을 변환해 저장값을 돌려준다."""
    fm = FieldMapping(source_field="at", target_column="at_col", data_type="TIMESTAMP",
                      source_timezone=source_timezone)
    rows, _ = _parse_and_map([{"at": value}], None, [fm], None)
    return rows[0]["at_col"]


def test_storage_zone_is_seoul():
    assert STORAGE_ZONE == ZoneInfo("Asia/Seoul")


def test_to_stored_keeps_naive_value():
    value = datetime(2026, 12, 26, 9, 0)
    assert to_stored(value) == value


def test_to_stored_accepts_datetime_already_in_seoul_gap():
    # 원본이 Asia/Seoul 인 없는 시각(서머타임 시작)은 Java 처럼 뒤로 옮긴다.
    assert to_stored(datetime(1988, 5, 8, 2, 30, tzinfo=STORAGE_ZONE)) == datetime(1988, 5, 8, 3, 30)


@pytest.mark.parametrize("raw, expected", CASES)
def test_api_call_and_python_store_seoul_wall_clock(raw, expected):
    for stored in (_parse(raw), _convert_single(raw, "TIMESTAMP")):
        assert stored == datetime.fromisoformat(expected)
        assert stored.tzinfo is None


def test_python_converts_aware_datetime_instance():
    value = datetime.fromisoformat("2026-12-26T00:00:00+00:00")
    assert _convert_single(value, "TIMESTAMP") == datetime(2026, 12, 26, 9, 0)


@pytest.mark.parametrize(
    "raw, zone, expected",
    [
        ("2026-12-26T00:00:00", "UTC", "2026-12-26T09:00:00"),
        ("2026-12-26T09:00:00", "Asia/Seoul", "2026-12-26T09:00:00"),
        ("0001-01-01T00:00:00", "Asia/Seoul", "0001-01-01T00:00:00"),
        ("1988-05-08T02:30:00", "Asia/Seoul", "1988-05-08T03:30:00"),
    ],
)
def test_api_call_source_timezone(raw, zone, expected):
    assert _parse(raw, zone) == datetime.fromisoformat(expected)


@pytest.mark.parametrize("raw", OUT_OF_RANGE)
def test_out_of_range_names_row_and_field(raw):
    with pytest.raises(ApiCallException) as api_error:
        _parse(raw)
    assert "1번째" in str(api_error.value) and "'at'" in str(api_error.value)
    with pytest.raises(ValueConversionError, match="출력 JSON 의 1번째 행 'at' 값"):
        _apply_type_conversion([{"at": raw}], {"at": "TIMESTAMP"})
