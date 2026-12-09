"""비표준 숫자 IPv4 판정 공용 사례 표(WD-1315) — Java SsrfProtectionService 와 같은 픽스처로 Python 판정을 검증한다.

픽스처는 api 앱의 테스트 리소스에 있다. 모듈을 불러올 때 읽으면 파일이 없을 때 수집 단계에서 이 디렉터리의 테스트 전체가 깨지므로
(WD-1315 리뷰 후속) 테스트 안에서 읽고, 없으면 무엇이 없는지 분명한 메시지로 이 테스트만 실패한다.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.validators.ssrf_protection import is_non_canonical_numeric_ipv4

_FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "firehub-api/src/test/resources/fixtures/noncanonical-ipv4-vectors.json"
)


@pytest.fixture(scope="module")
def vectors() -> dict:
    """공용 사례 표를 읽는다 — 없으면 경로를 알려 주며 실패한다."""
    if not _FIXTURE.is_file():
        pytest.fail(f"공용 사례 표가 없습니다(api 앱과 함께 체크아웃해야 합니다): {_FIXTURE}")
    return json.loads(_FIXTURE.read_text(encoding="utf-8"))


def test_non_canonical_hosts(vectors):
    """프로그램마다 다른 주소로 읽힐 수 있는 표기(8·16진수·자리 수 다름·앞자리 0·전각 표기 등)는 거부 대상이어야 한다."""
    missed = [h for h in vectors["nonCanonicalHosts"] if is_non_canonical_numeric_ipv4(h) is not True]
    assert missed == []


def test_not_non_canonical_hosts(vectors):
    """표준 점 십진수 IPv4·도메인·IPv6 는 이 판정에 걸리지 않아야 한다 — 기존 DNS·사설 IP 검사로 넘어간다."""
    wrong = [h for h in vectors["notNonCanonicalHosts"] if is_non_canonical_numeric_ipv4(h) is not False]
    assert wrong == []
