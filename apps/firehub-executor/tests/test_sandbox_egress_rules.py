"""샌드박스 egress 규칙 만들기 테스트 (WD-365) — 순수 함수라 iptables 없이 돈다."""
import ipaddress
import socket

import pytest

from app.services import sandbox_egress as se
from app.services.sandbox_egress import AllowTarget
from app.validators import ssrf_protection
from app.validators.ssrf_protection import SsrfException


class _S:
    """설정 대역 — 필요한 필드만 가진다."""

    def __init__(self, db_host="db", db_port=5432, db_executor_base_url=""):
        self.db_host = db_host
        self.db_port = db_port
        self.db_executor_base_url = db_executor_base_url


def _ssrf_blocks(addr) -> bool:
    try:
        ssrf_protection.validate_resolved_address(addr)
    except SsrfException:
        return True
    return False


# ssrf_protection 은 통과시키지만 차단 목록은 막는 주소 — 비어 있는 것이 이상적이다.
# Python 의 is_global 이 예외로 두는 192.0.0.9·192.0.0.10 은 192.0.0.0/24 통째로 막기 때문에 더 엄격해진다.
_KNOWN_STRICTER: frozenset[str] = frozenset({"192.0.0.9", "192.0.0.10"})


def _in_blocked(addr) -> bool:
    nets = se.BLOCKED_V4 if addr.version == 4 else se.BLOCKED_V6
    return any(addr in n for n in nets)


def _edges(net):
    """망의 첫·끝 주소와 그 바로 앞·뒤 주소(범위를 벗어나면 뺀다)."""
    first = int(net.network_address)
    last = int(net.broadcast_address)
    max_int = (1 << net.max_prefixlen) - 1
    out = []
    for n in (first - 1, first, last, last + 1):
        if 0 <= n <= max_int:
            out.append(ipaddress.ip_address(n) if net.version == 4 else ipaddress.IPv6Address(n))
    return out


def _samples_v4():
    out = []
    for a in range(256):
        for rest in ("0.0.0", "0.0.1", "127.255.255", "255.255.255"):
            out.append(ipaddress.IPv4Address(f"{a}.{rest}"))
    for net in se.BLOCKED_V4:
        out.extend(_edges(net))
    return out


def _samples_v6():
    out = [ipaddress.IPv6Address("2001:4860:4860::8888"), ipaddress.IPv6Address("2606:4700::1111")]
    for net in se.BLOCKED_V6:
        out.extend(_edges(net))
    # 목록 밖 탐침 — 표준 라이브러리가 새 특수 대역을 추가하면(예: 3fff::/20) 여기서 빈틈으로 드러난다.
    # 각 /16 의 첫 주소·마지막 주소·첫 주소+1 과 알려진 특수 주소를 표본으로 삼는다(전수 아님).
    for p in range(0x10000):
        out.append(ipaddress.IPv6Address(p << 112))
        out.append(ipaddress.IPv6Address((p << 112) | ((1 << 112) - 1)))
        out.append(ipaddress.IPv6Address((p << 112) | 1))
    out.extend(ipaddress.IPv6Address(s) for s in ("3fff::", "3fff::1", "64:ff9b:1::", "64:ff9b:1::1"))
    # 사상 주소는 커널이 IPv4 로 보내 IPv4 규칙을 받으므로 대조에서 뺀다
    return [a for a in out if a.ipv4_mapped is None]


def test_blocked_lists_cover_everything_ssrf_blocks():
    missing = [str(a) for a in _samples_v4() + _samples_v6() if _ssrf_blocks(a) and not _in_blocked(a)]
    assert missing == []


def test_blocked_lists_do_not_block_public_addresses():
    for s in ("8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700::1111"):
        assert not _in_blocked(ipaddress.ip_address(s)), s
    extra = [
        str(a)
        for a in _samples_v4() + _samples_v6()
        if _in_blocked(a) and not _ssrf_blocks(a) and str(a) not in _KNOWN_STRICTER
    ]
    assert extra == [], extra


def test_nat64_private_is_blocked():
    assert _in_blocked(ipaddress.ip_address("64:ff9b::a00:1"))
    assert not _in_blocked(ipaddress.ip_address("64:ff9b::808:808"))


def test_read_nameservers():
    text = "# c\nnameserver 127.0.0.11\noptions ndots:0\nnameserver fd00::1\nnameserver 127.0.0.11\nnameserver bogus\n"
    assert se.read_nameservers(text) == ["127.0.0.11", "fd00::1"]


def test_allow_targets_db_and_db_executor():
    assert se.allow_targets(_S(db_executor_base_url="http://db-executor:8090")) == [
        AllowTarget("db", 5432),
        AllowTarget("db-executor", 8090),
    ]
    assert se.allow_targets(_S(db_executor_base_url="https://dbx"))[1] == AllowTarget("dbx", 443)
    assert se.allow_targets(_S(db_executor_base_url="http://dbx"))[1] == AllowTarget("dbx", 80)
    assert se.allow_targets(_S(db_executor_base_url="")) == [AllowTarget("db", 5432)]


def test_resolve_targets_splits_failures():
    def resolver(host, port, *a, **k):
        if host == "db":
            return [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("172.18.0.2", 0)),
                (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fd00::2", 0, 0, 0)),
            ]
        raise socket.gaierror("no")

    got = se.resolve_targets([AllowTarget("db", 5432), AllowTarget("dbx", 5432)], resolver=resolver)
    assert got == (frozenset({("172.18.0.2", 5432), ("fd00::2", 5432)}), ["dbx"])


def test_main_chain_v4_order():
    lines = se.build_main_chain(4, ["127.0.0.11", "fd00::1"]).splitlines()
    assert lines[0] == "*filter"
    assert ":FIREHUB_SBX - [0:0]" in lines
    assert not any(":FIREHUB_SBX_ALLOW" in ln for ln in lines)
    udp = "-A FIREHUB_SBX -p udp -m conntrack --ctorigdst 127.0.0.11 --ctorigdstport 53 -j ACCEPT"
    tcp = "-A FIREHUB_SBX -p tcp -m conntrack --ctorigdst 127.0.0.11 --ctorigdstport 53 -j ACCEPT"
    jump = "-A FIREHUB_SBX -j FIREHUB_SBX_ALLOW"
    first_reject = next(i for i, ln in enumerate(lines) if "REJECT" in ln)
    assert lines.index(udp) < lines.index(jump) < first_reject
    assert lines.index(tcp) < lines.index(jump)
    assert not any("fd00::1" in ln for ln in lines)
    assert "-A FIREHUB_SBX -d 10.0.0.0/8 -p tcp -j REJECT --reject-with tcp-reset" in lines
    assert "-A FIREHUB_SBX -d 10.0.0.0/8 -j REJECT" in lines
    assert lines[-1] == "COMMIT"


def test_main_chain_v6_uses_v6_nameservers_only():
    text = se.build_main_chain(6, ["127.0.0.11", "fd00::1"])
    assert "--ctorigdst fd00::1 " in text
    assert "127.0.0.11" not in text
    assert "-d fc00::/7 -j REJECT" in text
    assert "--reject-with tcp-reset" in text


def test_allow_chain():
    allowed = frozenset({("172.18.0.2", 5432), ("fd00::2", 5432)})
    v4 = se.build_allow_chain(4, allowed)
    assert ":FIREHUB_SBX_ALLOW - [0:0]" in v4
    # ClusterIP Service 의 DNAT 뒤에도 맞도록 conntrack 원래 목적지로 허용한다(-d/--dport 가 아니다).
    assert v4.count("-A FIREHUB_SBX_ALLOW -p tcp -m conntrack --ctorigdst 172.18.0.2 --ctorigdstport 5432 -j ACCEPT") == 1
    assert " -d " not in v4 and "--dport" not in v4.replace("--ctorigdstport", "")
    assert "fd00" not in v4
    v6 = se.build_allow_chain(6, allowed)
    assert "-A FIREHUB_SBX_ALLOW -p tcp -m conntrack --ctorigdst fd00::2 --ctorigdstport 5432 -j ACCEPT" in v6
    assert "172.18" not in v6


def test_allow_chain_sorted():
    allowed = frozenset({("172.18.0.9", 5432), ("172.18.0.2", 8090), ("172.18.0.2", 5432)})
    rules = [ln for ln in se.build_allow_chain(4, allowed).splitlines() if ln.startswith("-A")]
    assert rules == [
        "-A FIREHUB_SBX_ALLOW -p tcp -m conntrack --ctorigdst 172.18.0.2 --ctorigdstport 5432 -j ACCEPT",
        "-A FIREHUB_SBX_ALLOW -p tcp -m conntrack --ctorigdst 172.18.0.2 --ctorigdstport 8090 -j ACCEPT",
        "-A FIREHUB_SBX_ALLOW -p tcp -m conntrack --ctorigdst 172.18.0.9 --ctorigdstport 5432 -j ACCEPT",
    ]


def test_allow_targets_skips_malformed_db_executor_port(caplog):
    # 포트가 잘못된 URL 은 기동을 멈추지 않고 그 대상만 뺀다. 경고에 URL 값은 싣지 않는다.
    bad = "http://db-executor:notaport"
    with caplog.at_level("WARNING"):
        got = se.allow_targets(_S(db_executor_base_url=bad))
    assert got == [AllowTarget("db", 5432)]
    msgs = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert any("EXECUTOR_DB_EXECUTOR_BASE_URL" in m for m in msgs)
    assert not any(bad in m or "notaport" in m for m in msgs)
    assert se.allow_targets(_S(db_executor_base_url="http://dbx:99999")) == [AllowTarget("db", 5432)]


def test_resolve_targets_strips_ipv6_scope():
    def resolver(host, port, *a, **k):
        return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("fe80::1%eth0", port, 0, 2))]

    got = se.resolve_targets([AllowTarget("db", 5432)], resolver=resolver)
    assert got == (frozenset({("fe80::1", 5432)}), [])


def test_read_nameservers_strips_ipv6_scope():
    # scope 가 붙은 링크로컬 네임서버는 주소만 남긴다 — ip6tables-restore 가 "%eth0" 를 읽지 못한다.
    text = "nameserver fe80::1%eth0\nnameserver fe80::1\nnameserver 10.0.0.2\n"
    assert se.read_nameservers(text) == ["fe80::1", "10.0.0.2"]
