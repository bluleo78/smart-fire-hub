"""비표준 숫자 IPv4 판정 공용 사례 표(WD-1315) — Java SsrfProtectionService 와 같은 픽스처로 Python 판정을 검증한다."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.validators.ssrf_protection import is_non_canonical_numeric_ipv4

_FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "firehub-api/src/test/resources/fixtures/noncanonical-ipv4-vectors.json"
)
_DATA = json.loads(_FIXTURE.read_text(encoding="utf-8"))


@pytest.mark.parametrize("host", _DATA["nonCanonicalHosts"])
def test_non_canonical_hosts(host):
    """프로그램마다 다른 주소로 읽힐 수 있는 표기(8·16진수·자리 수 다름·앞자리 0 등)는 거부 대상이어야 한다."""
    assert is_non_canonical_numeric_ipv4(host) is True


@pytest.mark.parametrize("host", _DATA["notNonCanonicalHosts"])
def test_not_non_canonical_hosts(host):
    """표준 점 십진수 IPv4·도메인·IPv6 는 이 판정에 걸리지 않아야 한다 — 기존 DNS·사설 IP 검사로 넘어간다."""
    assert is_non_canonical_numeric_ipv4(host) is False
