from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlparse

from app.services.api_call_errors import redact_url, unknown_host_message


class SsrfException(Exception):
    pass


# 숫자 IPv4 라벨 판정용 정규식 — Java SsrfProtectionService 와 같은 규칙(WD-1315). fullmatch 로만 쓴다.
# 숫자 라벨: 십진수, 또는 0x 16진수(빈 16진 자리 0x 도 포함 — 해석기마다 0 으로 읽는다)
_NUMERIC_LABEL = re.compile(r"[0-9]+|0[xX][0-9a-fA-F]*")
# 표준 옥텟: 십진 0 또는 앞자리 0 없는 1~3자리
_CANONICAL_OCTET = re.compile(r"0|[1-9][0-9]{0,2}")


def _to_ascii_host(host: str) -> str:
    """호스트를 IDNA 로 ASCII 로 바꾼다 — 전각 숫자는 ASCII 숫자로, 。．｡ 은 점으로 바뀐다(Java IDN.toASCII 와 같은 결과).

    이미 ASCII 인 라벨은 그대로다. 바꿀 수 없는 표기(빈 라벨·63자 넘는 라벨 등)는 원문 그대로 돌려줘 판정 규칙에 맡긴다.
    """
    if host.isascii():
        # 거의 모든 호스트는 이미 ASCII 라 IDNA 변환이 바꿀 것이 없다 — 검사마다 드는 변환 비용을 건너뛴다.
        return host
    try:
        return host.encode("idna").decode("ascii")
    except UnicodeError:
        return host


def is_non_canonical_numeric_ipv4(host: str | None) -> bool:
    """호스트가 숫자 IPv4 처럼 보이지만 표준 표기(십진 4개, 각 0~255, 앞자리 0 없음)가 아닌지 판정한다.

    프로그램마다 0177.0.0.1 을 다르게 읽으므로(8진·16진·정수) 해석 전에 막기 위한 판정이다.
    라벨이 전부 십진/0x 16진일 때만 대상이고, 그 밖(도메인·IPv6·빈 라벨)은 False — 기존 경로에 맡긴다.
    Java isNonCanonicalNumericIpv4 와 같은 규칙이며 공용 사례 표로 맞춘다.
    """
    if host is None:
        return False
    # 전각 숫자·전각/한자 마침표(０１０。８…)는 getaddrinfo 가 IDNA 로 ASCII 숫자·점으로 바꿔 읽으므로 같은 규칙으로 먼저 바꿔 본다
    # (WD-1315 리뷰 후속). 그대로 두면 정규식·split(".") 을 지나가 010.8.8.8 로 해석된다.
    ascii_host = _to_ascii_host(host)
    # 끝 점(FQDN 표기) 하나는 떼고 본다.
    h = ascii_host[:-1] if ascii_host.endswith(".") else ascii_host
    labels = h.split(".")
    # 빈 라벨이나 숫자가 아닌 라벨이 하나라도 있으면 숫자 IPv4 가 아니다(fullmatch 는 빈 문자열을 거른다).
    if not all(_NUMERIC_LABEL.fullmatch(label) for label in labels):
        return False
    if len(labels) != 4:
        return True
    # 옥텟 판정이 먼저라 16진 라벨은 int() 에 닿지 않는다.
    return any(not _CANONICAL_OCTET.fullmatch(label) or int(label) > 255 for label in labels)


def non_canonical_ipv4_message(host: str) -> str:
    """사용자가 적은 주소가 비표준 숫자 IPv4 표기일 때의 안내 문구(Java nonCanonicalIpv4Message 와 동일)."""
    return f"IP 주소는 203.0.113.10 처럼 점으로 나눈 십진수 네 자리로 적어 주세요: {host}"


def non_canonical_ipv4_redirect_message(host: str) -> str:
    """리다이렉트 대상이 비표준 숫자 IPv4 표기일 때의 문구 — 응답이 보낸 주소라 고쳐 적으라 하지 않고 따라가지 않았다고 알린다."""
    return (
        "호출한 API 가 비표준 IP 표기 주소로 리다이렉트해 따라가지 않았습니다"
        f"(프로그램마다 다른 주소로 읽혀 안전하게 따라갈 수 없음): {host}"
    )


def validate_url(url: str, *, redirect: bool = False) -> None:
    """URL의 SSRF 안전성 검증.

    문구는 api 쪽 Java SsrfProtectionService 와 같은 한국어 문장이다(WD-150) — 실행 상세에 그대로 보이므로 원인을 담고,
    URL 을 넣을 때는 쿼리(API 키가 실릴 수 있음)를 뺀다.
    """
    if not url or not url.strip():
        raise SsrfException("호출할 URL 이 비어 있습니다")

    try:
        parsed = urlparse(url)
        hostname = parsed.hostname
    except ValueError as e:
        # 닫히지 않은 IPv6 대괄호 등 — urlparse/hostname 이 ValueError 를 던진다.
        raise SsrfException(f"URL 형식이 올바르지 않습니다: {redact_url(url)}") from e

    scheme = parsed.scheme
    # 스킴이 아예 없는 경우와 허용되지 않는 스킴을 구분한다 — Java 쪽(#561)과 같은 이유로 빈 값이 문구에 보이지 않게.
    if not scheme:
        raise SsrfException(f"URL에 스킴(http:// 또는 https://)이 없습니다: {redact_url(url)}")
    if scheme.lower() not in ("http", "https"):
        raise SsrfException(f"http 또는 https 주소만 호출할 수 있습니다(입력: {scheme})")

    if not hostname:
        raise SsrfException(f"URL 에 호스트가 없습니다: {redact_url(url)}")

    # 비표준 숫자 IPv4 표기는 DNS 해석 전에 막는다(WD-1315) — 해석기마다 다른 주소로 읽을 수 있다.
    if is_non_canonical_numeric_ipv4(hostname):
        raise SsrfException(
            non_canonical_ipv4_redirect_message(hostname) if redirect else non_canonical_ipv4_message(hostname)
        )

    # Resolve all IPs to prevent DNS rebinding
    try:
        addr_infos = socket.getaddrinfo(hostname, None)
    except (socket.gaierror, UnicodeError) as e:
        # UnicodeError: IDNA 로 바꿀 수 없는 호스트(63자 넘는 라벨 등) — getaddrinfo 가 해석 전에 던진다. 내부 코덱 오류가 아니라
        # 해석할 수 없는 주소로 알린다.
        raise SsrfException(unknown_host_message(hostname)) from e

    validate_addr_infos(addr_infos)


def validate_addr_infos(addr_infos) -> list[str]:
    """``socket.getaddrinfo`` 결과의 모든 주소를 검사하고, 통과한 IP 문자열을 중복 없이 해석 순서대로 돌려준다.

    주소 하나라도 내부망이면 ``SsrfException`` — 어느 주소로 붙을지는 연결 시점에 정해지므로 전부 막혀야 안전하다.
    호출 전 검사(``validate_url``)와 연결 시점 검사(``ssrf_safe_transport``, WD-613 DNS 리바인딩 대응)가 같은 정책을
    쓰도록 한 곳에 둔다 — 두 곳의 차단 범위·문구가 어긋나지 않게.
    """
    seen: set[str] = set()
    ips: list[str] = []
    for _family, _type, _proto, _canonname, sockaddr in addr_infos:
        ip_str = sockaddr[0]
        if ip_str in seen:
            continue
        seen.add(ip_str)
        validate_resolved_address(ipaddress.ip_address(ip_str))
        ips.append(ip_str)
    return ips


def validate_resolved_address(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> None:
    """해석된 IP의 안전성 검증."""
    if addr.is_loopback:
        raise SsrfException(_blocked("루프백", addr))
    if addr.is_link_local:
        raise SsrfException(_blocked("링크 로컬", addr))
    # 차단 범위는 그대로 두고 「종류」 표기만 Java 가드와 맞춘다(WD-150) — 같은 주소가 「테스트 호출」(Java)과 실행 상세
    # (이 가드)에서 다른 종류로 보이지 않게. 0.0.0.0·:: 는 is_private 이기도 해서 와일드카드를 먼저 보고,
    # is_private 중 「사설망」은 Java isSiteLocalAddress() 와 같은 RFC 1918 IPv4 만이다(ULA·문서용 등은 「사설·예약 대역」).
    if addr.is_unspecified:
        raise SsrfException(_blocked("와일드카드", addr))
    if addr.is_private:
        kind = "사설망" if any(addr in net for net in _RFC1918) else "사설·예약 대역"
        raise SsrfException(_blocked(kind, addr))
    if addr.is_multicast:
        raise SsrfException(_blocked("멀티캐스트", addr))
    # IPv4 를 품는 IPv6(사상·NAT64)는 품은 IPv4 로 다시 본다 — 64:ff9b::7f00:1 처럼 IPv6 로 감싸
    # 루프백·사설 IPv4 를 부르는 우회를 막는다(WD-148). NAT64 대역 자체는 공용(is_global)으로 분류된다.
    # 막힐 때의 표기는 Java 처럼 원래 IPv6 주소의 「사설·예약 대역」이다.
    embedded = _embedded_ipv4(addr)
    if embedded is not None:
        try:
            validate_resolved_address(embedded)
        except SsrfException as e:
            raise SsrfException(_blocked("사설·예약 대역", addr)) from e
        return
    # is_private 에 없는 비공용 대역(CGNAT 100.64.0.0/10 — 일부 클라우드 메타데이터·k8s 파드 대역 등)도 막는다.
    # api 쪽 Java 가드(SsrfProtectionService)와 같은 범위다.
    if not addr.is_global:
        raise SsrfException(_blocked("사설·예약 대역", addr))


def _blocked(kind: str, addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str:
    """차단 문구 — 「내부망 주소는 호출할 수 없습니다(종류): IP」(WD-150, Java SsrfProtectionService 와 같은 문장)."""
    return f"내부망 주소는 호출할 수 없습니다({kind}): {addr}"


_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_RFC1918 = tuple(
    ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


def _embedded_ipv4(addr: ipaddress.IPv4Address | ipaddress.IPv6Address) -> ipaddress.IPv4Address | None:
    """IPv6 주소가 품은 IPv4(사상 ::ffff:a.b.c.d, NAT64 64:ff9b::/96)를 돌려준다. 없으면 None.

    6to4(2002::/16)는 폐기된 대역(RFC 7526)이고 is_global 이 거짓이라 아래 비공용 판정이 통째로 막는다.
    """
    if not isinstance(addr, ipaddress.IPv6Address):
        return None
    if addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    if addr in _NAT64:
        return ipaddress.IPv4Address(int(addr) & 0xFFFFFFFF)
    return None
