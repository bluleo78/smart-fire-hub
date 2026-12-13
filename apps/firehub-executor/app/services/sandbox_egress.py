"""nsjail 파이썬 샌드박스의 내부망 egress 차단 규칙 만들기 (WD-365).

샌드박스(uid 65534)가 내부·사설 주소로 연결하지 못하게 iptables(-nft) 규칙을 만든다. 차단 경계는
app/validators/ssrf_protection.py 의 validate_resolved_address 와 같다 — API 호출 쪽에서 막는 주소를 샌드박스 코드가
소켓으로 직접 부르는 우회를 같은 범위로 막기 위함이다. 규칙은 샌드박스 uid 의 트래픽에만 걸리므로 실행기 자신의
통신은 영향이 없다. 위쪽은 문자열만 만드는 순수 함수 모음이고, 아래쪽(initialize·ensure_ready)이 iptables-restore 로 규칙을 걸고 상태를 기억한다.

두 텍스트(본 체인·허용 체인)는 모두 `iptables-restore --noflush` 로 적용될 것을 전제로 한다 — 텍스트에서 선언한 체인만
비워지므로, 허용 체인(FIREHUB_SBX_ALLOW)은 본 체인 텍스트에 선언하지 않아 DNS 갱신 중에도 비워지지 않는다.
"""
from __future__ import annotations

import fcntl
import ipaddress
import json
import logging
import os
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Iterator, Optional
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

MAIN_CHAIN = "FIREHUB_SBX"
ALLOW_CHAIN = "FIREHUB_SBX_ALLOW"

# 차단 IPv4 대역 — ssrf_protection 이 막는 범위(loopback·link-local·unspecified·private·multicast·비공용)를 덮는다.
BLOCKED_V4: tuple[ipaddress.IPv4Network, ...] = tuple(
    ipaddress.IPv4Network(n)
    for n in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    )
)

_NAT64 = ipaddress.IPv6Network("64:ff9b::/96")


def _nat64_of(net: ipaddress.IPv4Network) -> ipaddress.IPv6Network:
    """IPv4 대역이 NAT64(64:ff9b::/96) 안에서 차지하는 IPv6 대역 — 감싸서 부르는 우회를 막기 위해."""
    base = int(_NAT64.network_address) | int(net.network_address)
    return ipaddress.IPv6Network((base, 96 + net.prefixlen))


# 차단 IPv6 대역 + NAT64 안의 차단 IPv4 (ssrf_protection 이 품은 IPv4 로 다시 보는 것과 같은 효과).
# 사상 주소(::ffff:a.b.c.d)는 커널이 IPv4 로 보내 IPv4 규칙을 받으므로 넣지 않는다.
BLOCKED_V6: tuple[ipaddress.IPv6Network, ...] = tuple(
    [
        ipaddress.IPv6Network(n)
        for n in (
            "::/128",
            "::1/128",
            "64:ff9b:1::/48",
            "100::/64",
            "2001::/23",
            "2001:db8::/32",
            "3fff::/20",
            "2002::/16",
            "fc00::/7",
            "fe80::/10",
            "ff00::/8",
        )
    ]
    + [_nat64_of(n) for n in BLOCKED_V4]
)


@dataclass(frozen=True)
class AllowTarget:
    """샌드박스가 연결할 수 있게 열어 둘 (호스트, 포트) — 내부 서비스인데 샌드박스가 써야 하는 것."""

    host: str
    port: int


def allow_targets(settings) -> list[AllowTarget]:
    """설정에서 허용 대상을 뽑는다 — DB, 그리고 db-executor(주소가 설정된 경우)."""
    targets = [AllowTarget(settings.db_host, int(settings.db_port))]
    url = (settings.db_executor_base_url or "").strip()
    if url:
        parsed = urlparse(url)
        if parsed.hostname:
            try:
                explicit_port = parsed.port
            except ValueError:
                # 포트가 숫자가 아니거나 범위를 벗어나면 urlparse 가 ValueError 를 던진다 — 기동을 멈추지 않도록
                # 그 대상만 빼고 넘어간다. 주소 값은 로그에 싣지 않는다(설정 값 노출 방지).
                logger.warning("EXECUTOR_DB_EXECUTOR_BASE_URL 의 포트를 읽을 수 없어 허용 목록에서 뺐다.")
                return targets
            port = explicit_port or (443 if parsed.scheme.lower() == "https" else 80)
            targets.append(AllowTarget(parsed.hostname, port))
    return targets


def _strip_scope(addr: str) -> str:
    """IPv6 링크로컬의 scope("fe80::1%eth0")를 뗀다 — iptables 는 scope 를 모른다."""
    return addr.split("%", 1)[0]


def read_nameservers(resolv_conf_text: str) -> list[str]:
    """resolv.conf 의 `nameserver <ip>` 줄에서 IP 를 순서대로 뽑는다(IP 가 아닌 값·중복 제외).

    IPv6 링크로컬 네임서버는 "fe80::1%eth0" 처럼 scope 가 붙는다 — _strip_scope 로 떼고 주소만 쓴다.
    """
    out: list[str] = []
    for line in resolv_conf_text.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] == "nameserver":
            try:
                ip = str(ipaddress.ip_address(_strip_scope(parts[1])))
            except ValueError:
                continue
            if ip not in out:
                out.append(ip)
    return out


def _resolve_ips(host: str, port: int, resolver) -> Optional[list[str]]:
    """호스트를 IP 목록(scope 제거·중복 제거·정렬)으로 푼다 — 풀기에 실패하면 None."""
    try:
        infos = resolver(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError, OSError):
        return None
    return sorted({_strip_scope(sockaddr[0]) for _family, _type, _proto, _canon, sockaddr in infos})


def resolve_targets(targets: list[AllowTarget], resolver=socket.getaddrinfo) -> tuple[frozenset[tuple[str, int]], list[str]]:
    """허용 대상 호스트를 IP 로 풀어 ((ip, port) 집합, 풀지 못한 호스트 목록)을 돌려준다.

    풀기 실패는 예외로 올리지 않고 목록에 담는다 — 호출 쪽이 어떻게 처리할지(경고·재시도) 정한다.
    """
    resolved: set[tuple[str, int]] = set()
    failed: list[str] = []
    for t in targets:
        ips = _resolve_ips(t.host, t.port, resolver)
        if ips is None:
            failed.append(t.host)
            continue
        resolved.update((ip, t.port) for ip in ips)
    return frozenset(resolved), failed


def build_main_chain(family: int, nameservers: list[str]) -> str:
    """본 체인(FIREHUB_SBX) iptables-restore 텍스트 — family 는 4 또는 6.

    순서: 네임서버(DNS) 허용 → 허용 체인 점프 → 차단 대역 REJECT. 앞선 규칙이 먼저 맞으므로 허용이 차단보다 앞서야 한다.
    TCP 는 즉시 실패하도록 tcp-reset 으로 거절한다(타임아웃 대기 방지). 허용 체인은 여기서 선언하지 않는다(--noflush 에서 비워지지 않게).
    """
    nets = BLOCKED_V4 if family == 4 else BLOCKED_V6
    lines = ["*filter", f":{MAIN_CHAIN} - [0:0]"]
    for ns in nameservers:
        if ipaddress.ip_address(ns).version != family:
            continue
        # 도커 내장 DNS(127.0.0.11) 는 conntrack 의 원래 목적지 기준으로 허용해야 NAT 후에도 맞는다.
        for proto in ("udp", "tcp"):
            lines.append(
                f"-A {MAIN_CHAIN} -p {proto} -m conntrack --ctorigdst {ns} --ctorigdstport 53 -j ACCEPT"
            )
    lines.append(f"-A {MAIN_CHAIN} -j {ALLOW_CHAIN}")
    for net in nets:
        lines.append(f"-A {MAIN_CHAIN} -d {net} -p tcp -j REJECT --reject-with tcp-reset")
        lines.append(f"-A {MAIN_CHAIN} -d {net} -j REJECT")
    lines.append("COMMIT")
    return "\n".join(lines) + "\n"


def build_allow_chain(family: int, allowed: frozenset[tuple[str, int]]) -> str:
    """허용 체인(FIREHUB_SBX_ALLOW) iptables-restore 텍스트 — 그 family 의 (ip, port) 만 TCP 허용한다.

    목적지는 -d/--dport 가 아니라 conntrack 원래 목적지(--ctorigdst/--ctorigdstport)로 맞춘다. k8s 에서 db·db-executor 는
    ClusterIP Service 라 풀면 ClusterIP 가 나오는데, kube-proxy 가 nat OUTPUT 에서 먼저 DNAT 하므로 filter OUTPUT 에 닿는
    패킷의 목적지는 백엔드 파드 IP·targetPort 로 바뀌어 있다. 원래 목적지로 맞춰야 DNAT 뒤에도 허용된다(DNS 줄과 같은 이유).
    """
    lines = ["*filter", f":{ALLOW_CHAIN} - [0:0]"]
    for ip, port in sorted(allowed):
        if ipaddress.ip_address(ip).version != family:
            continue
        lines.append(
            f"-A {ALLOW_CHAIN} -p tcp -m conntrack --ctorigdst {ip} --ctorigdstport {port} -j ACCEPT"
        )
    lines.append("COMMIT")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# 규칙 걸기·상태 (initialize / ensure_ready)
# ---------------------------------------------------------------------------

# 샌드박스 실행을 거절할 때 사용자에게 돌려주는 문구 — 내부 사정(도구·오류)은 싣지 않고 운영자 문의로 안내한다.
REJECT_MESSAGE = "Python 실행 환경의 네트워크 보호 설정이 준비되지 않아 실행할 수 없습니다. 운영자에게 문의하세요."

# uvicorn 워커가 여러 개면 각자 initialize 를 부른다 — 규칙이 두 벌 생기거나 restore 가 겹치지 않게 파일 잠금으로 직렬화한다.
# 테스트가 바꿀 수 있게 모듈 상수로 둔다.
LOCK_PATH = "/tmp/firehub-sandbox-egress.lock"
# 워커들이 함께 보는 「커널에 걸린 허용 집합」 기록 — 커널 체인은 워커 모두가 공유하므로 프로세스별 기억으로는 다른 워커가
# 덮어쓴 것을 알 수 없다. JSON {"호스트:포트": [IP, ...]} 이고 잠금(LOCK_PATH) 아래에서만 읽고 쓴다.
# 샌드박스는 실행별 폴더를 /tmp 로 붙이므로 이 파일은 샌드박스 안에서 보이지 않는다.
STATE_PATH = "/tmp/firehub-sandbox-egress.state"
# 규칙 걸기가 실패한 상태에서 다시 시도하는 최소 간격(초) — Python 실행마다 iptables 를 두드리지 않게 한다.
RETRY_INTERVAL_SECONDS = 30
# 준비된 상태에서 허용 호스트를 다시 푸는 최소 간격(초, 프로세스별) — 실행마다 DNS 를 부르지 않게 한다.
RESOLVE_TTL_SECONDS = 10
# 커널 IPv6 사용 여부 확인용 — 없으면 IPv6 규칙 실패를 허용한다.
IF_INET6_PATH = "/proc/net/if_inet6"

# (argv, stdin 텍스트) -> 실행 결과. 테스트에서 가짜로 바꿀 수 있게 주입 가능하다.
Runner = Callable[[list, Optional[str]], subprocess.CompletedProcess]


def _run(argv: list, stdin: Optional[str] = None) -> subprocess.CompletedProcess:
    """규칙 도구를 실행한다 — 멈춤 방지를 위해 10초 제한."""
    return subprocess.run(argv, input=stdin, capture_output=True, text=True, timeout=10)


class _StepError(Exception):
    """규칙 적용의 한 단계가 실패했다 — 도구·단계·stderr 일부를 담아 호출 쪽이 로그로 남긴다."""

    def __init__(self, tool: str, step: str, detail: str):
        super().__init__(f"{tool} {step}: {detail}")
        self.tool = tool
        self.step = step
        self.detail = detail


# 모듈 상태(프로세스별). _state: None(initialize 안 불렸거나 필터 대상 아님) / "ready" / "failed"
# _state_lock 은 아래 상태 변수의 읽기·쓰기만 지킨다 — DNS·iptables 처럼 오래 걸리는 일을 이 잠금 아래에서 하지 않아
# 같은 워커의 다른 Python 스텝이 줄 서지 않게 한다.
_state_lock = threading.Lock()
# 갱신(재확인·재적용)·재시도를 한 번에 한 스레드만 하게 하는 단일 실행 잠금 — 기다리지 않고(non-blocking) 잡는다.
# 이미 다른 스레드가 하고 있으면 그 결과를 기다리지 않고 지금 상태로 바로 답한다.
_refresh_lock = threading.Lock()
_state: Optional[str] = None
# 시계 — 테스트가 시간을 앞당길 수 있게 모듈 변수로 둔다.
_clock: Callable[[], float] = time.monotonic
# 마지막으로 initialize 를 시도한 시각(실패 뒤 재시도 간격 계산용)
_last_init_attempt: Optional[float] = None
# 마지막으로 허용 호스트를 푼 시각(RESOLVE_TTL_SECONDS 계산용)
_last_resolve: Optional[float] = None


def _reset_for_tests() -> None:
    """모듈 상태를 처음으로 되돌린다(테스트 전용) — 다른 워커 프로세스를 흉내 낼 때도 쓴다."""
    global _state, _last_init_attempt, _last_resolve
    _state = None
    _last_init_attempt = None
    _last_resolve = None


def _egress_wanted(settings) -> bool:
    """필터를 걸어야 하는 설정인가 — nsjail 이 켜져 있고 필터 끄기 설정이 없을 때만."""
    return bool(settings.nsjail_enabled) and bool(settings.sandbox_egress_filter)


def _call(runner: Runner, argv: list, stdin: Optional[str], tool: str, step: str) -> subprocess.CompletedProcess:
    """runner 를 부르고 실행 불가·시간 초과를 _StepError 로 바꾼다(반환 코드 판정은 호출 쪽)."""
    try:
        return runner(argv, stdin)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise _StepError(tool, step, f"{type(exc).__name__}: {exc}") from exc


def _must(runner: Runner, argv: list, stdin: Optional[str], tool: str, step: str) -> subprocess.CompletedProcess:
    """_call + 반환 코드가 0 이 아니면 _StepError (stderr 앞 500자)."""
    result = _call(runner, argv, stdin, tool, step)
    if result.returncode != 0:
        raise _StepError(tool, step, (result.stderr or "")[:500])
    return result


def _target_key(t: AllowTarget) -> str:
    """상태 파일 키 — "호스트:포트"."""
    return f"{t.host}:{t.port}"


def _resolve_fresh(targets: list, resolver) -> tuple:
    """대상별로 풀어 ({키: 정렬된 IP 목록} — 푼 대상만, 못 푼 호스트 목록)을 돌려준다."""
    fresh: dict = {}
    failed_hosts: list = []
    for t in targets:
        ips = _resolve_ips(t.host, t.port, resolver)
        if ips is None:
            failed_hosts.append(t.host)
        else:
            fresh[_target_key(t)] = ips
    return fresh, failed_hosts


@contextmanager
def _file_lock() -> Iterator[None]:
    """워커 사이 직렬화용 파일 잠금(LOCK_PATH, 배타) — 열기 실패는 OSError 로 올라가 호출 쪽이 처리한다."""
    with open(LOCK_PATH, "a") as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock_file, fcntl.LOCK_UN)


def _tool(family: int) -> str:
    """family(4/6)에 맞는 규칙 도구 이름."""
    return "iptables-nft" if family == 4 else "ip6tables-nft"


def _ipv6_available() -> bool:
    """커널에 IPv6 가 켜져 있는가 — 꺼져 있으면 ip6tables 실패를 허용한다."""
    return os.path.exists(IF_INET6_PATH)


def _apply_families(action: Callable[[int], None]) -> None:
    """action(4), action(6) 을 차례로 부른다 — 실패는 올리되, IPv6 가 꺼진 환경의 6 쪽 _StepError 만 경고하고 넘어간다.

    커널에 IPv6 가 꺼져 있으면 ip6tables 가 실패한다 — 그 경우 IPv6 경로 자체가 없으므로 허용한다(initialize·재적용 공통 기준).
    """
    for family in (4, 6):
        try:
            action(family)
        except _StepError as exc:
            if family == 6 and not _ipv6_available():
                logger.warning("IPv6 가 꺼진 환경으로 보여 IPv6 규칙 실패를 무시합니다 — %s", exc)
                continue
            raise


def _merge(previous: dict, fresh: dict, targets: list) -> dict:
    """공유 기록과 이번에 푼 결과를 합친다 — 푼 대상은 새 값으로 바꾸고, 못 푼 대상은 기록의 이전 값을 유지한다.

    다른 워커가 DB 를 풀어 둔 상태에서 이 워커의 풀이가 실패해도 DB 허용이 빠지지 않게 하기 위함이다.
    현재 설정에 없는 대상은 버린다.
    """
    merged: dict = {}
    for t in targets:
        key = _target_key(t)
        if key in fresh:
            merged[key] = fresh[key]
        elif key in previous:
            merged[key] = previous[key]
    return merged


def _allowed_of(mapping: dict) -> frozenset:
    """{키: IP 목록} 을 허용 (ip, port) 집합으로 바꾼다."""
    allowed: set = set()
    for key, ips in mapping.items():
        port = int(key.rsplit(":", 1)[1])
        for ip in ips:
            allowed.add((ip, port))
    return frozenset(allowed)


def _read_state_file() -> Optional[dict]:
    """공유 기록을 읽는다 — 없거나 깨졌으면 None(호출 쪽은 빈 기록으로 보고 다시 적용한다)."""
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    out: dict = {}
    for key, ips in data.items():
        # 형식이 어긋난 항목이 하나라도 있으면 기록 전체를 믿지 않는다.
        if not isinstance(key, str) or ":" not in key or not isinstance(ips, list):
            return None
        try:
            int(key.rsplit(":", 1)[1])
            out[key] = sorted(str(ipaddress.ip_address(ip)) for ip in ips)
        except (ValueError, TypeError):
            return None
    return out


def _write_state_file(mapping: dict) -> None:
    """공유 기록을 쓴다 — 임시 파일에 쓴 뒤 os.replace 로 바꿔 읽는 쪽이 반쯤 쓴 파일을 보지 않게 한다.

    쓰기에 실패해도 규칙은 이미 걸렸으므로 경고만 남긴다(다음 확인 때 기록이 없어 다시 적용한다).
    """
    tmp = f"{STATE_PATH}.{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(mapping, f, sort_keys=True)
        os.replace(tmp, STATE_PATH)
    except OSError as exc:
        logger.warning("샌드박스 허용 기록 파일을 쓰지 못했습니다: %s", exc)


def _apply_family(runner: Runner, family: int, uid: int, nameservers: list, allowed: frozenset) -> None:
    """한 family(4/6)의 규칙을 건다 — 허용 체인 → 본 체인 → OUTPUT 점프 → 검증. 실패하면 _StepError."""
    tool = _tool(family)
    restore = tool + "-restore"
    # main 의 점프가 허용 체인을 참조하므로 허용 체인을 먼저 만든다(--noflush 는 없는 체인을 참조하면 실패한다).
    _must(runner, [restore, "--noflush"], build_allow_chain(family, allowed), restore, "허용 체인 적용")
    _must(runner, [restore, "--noflush"], build_main_chain(family, nameservers), restore, "본 체인 적용")
    jump = ["OUTPUT", "-m", "owner", "--uid-owner", str(uid), "-j", MAIN_CHAIN]
    # 이미 걸려 있으면 다시 넣지 않는다 — 재기동·워커 중복으로 점프가 쌓이는 것을 막는다.
    check = _call(runner, [tool, "-C"] + jump, None, tool, "점프 확인")
    if check.returncode != 0:
        _must(runner, [tool, "-I", "OUTPUT", "1"] + jump[1:], None, tool, "점프 삽입")
    listing = _must(runner, [tool, "-S", MAIN_CHAIN], None, tool, "검증")
    if "-j REJECT" not in (listing.stdout or ""):
        raise _StepError(tool, "검증", f"{MAIN_CHAIN} 에 REJECT 규칙이 없다")


def _read_nameservers(path: str) -> list:
    """resolv.conf 에서 네임서버를 읽는다 — 읽지 못하거나 하나도 없으면 _StepError.

    네임서버가 없으면 본 체인에 DNS 허용 줄이 빠져 샌드박스의 이름 풀이가 모두 막힌다. 그 상태를 준비 완료로 두지 않고
    initialize 실패(→ RETRY_INTERVAL_SECONDS 마다 재시도)로 다루기 위함이다.
    """
    try:
        with open(path, encoding="utf-8") as f:
            nameservers = read_nameservers(f.read())
    except OSError as exc:
        raise _StepError("resolv.conf", "네임서버 읽기", f"{type(exc).__name__}: {exc}") from exc
    if not nameservers:
        raise _StepError("resolv.conf", "네임서버 읽기", "nameserver 줄을 찾지 못했다")
    return nameservers


_KEEP = object()  # _set_state 에서 "바꾸지 않음" 표시


def _set_state(state=_KEEP, *, last_resolve=_KEEP) -> None:
    """상태·마지막 풀이 시각을 _state_lock 아래에서 바꾼다 — 넘기지 않은 값은 그대로 둔다."""
    global _state, _last_resolve
    with _state_lock:
        if state is not _KEEP:
            _state = state
        if last_resolve is not _KEEP:
            _last_resolve = last_resolve


def initialize(
    settings,
    *,
    runner: Runner = _run,
    resolver=socket.getaddrinfo,
    resolv_conf_path: str = "/etc/resolv.conf",
) -> None:
    """기동 때 샌드박스 egress 규칙을 건다. 어떤 경우에도 예외를 올리지 않는다 — 상태를 failed 로 두고 Python 실행만 거절한다.

    허용 체인은 공유 기록(STATE_PATH)과 이번 풀이를 합친 것으로 건다 — 이 워커의 풀이가 실패해도 다른 워커가 푼 IP 를
    지우지 않기 위함이다. 실패 상태에서는 ensure_ready 가 RETRY_INTERVAL_SECONDS 마다 이 함수를 다시 부른다.
    예상하지 못한 예외(설정 값 오류 등)도 잡아 failed 로 둔다 — 기동(lifespan)이 이 함수 때문에 멈추면 안 되기 때문이다.
    """
    global _last_init_attempt
    with _state_lock:
        # 재시도 간격 계산용 — 예외로 끝나도 시도한 시각은 남겨 실행마다 다시 두드리지 않게 한다.
        _last_init_attempt = _clock()
    try:
        _initialize(settings, runner, resolver, resolv_conf_path)
    except Exception:
        logger.exception("샌드박스 egress 규칙 초기화 중 예상하지 못한 오류 — Python 실행을 거절합니다.")
        _set_state("failed")


def _initialize(settings, runner: Runner, resolver, resolv_conf_path: str) -> None:
    """initialize 의 본체 — 예상한 실패(_StepError·OSError)는 ERROR 로그 + failed 로 처리하고, 그 밖의 예외는 올린다."""
    # 필터 대상이 아니면 상태를 건드리지 않는다 — ensure_ready 가 _egress_wanted 로 먼저 걸러 상태를 읽지 않는다.
    if not settings.nsjail_enabled:
        return
    if not settings.sandbox_egress_filter:
        logger.warning(
            "EXECUTOR_SANDBOX_EGRESS_FILTER 가 꺼져 있습니다 — 샌드박스(Python)의 내부망 연결이 막히지 않습니다."
        )
        return

    uid = int(settings.nsjail_sandbox_uid)
    targets = allow_targets(settings)
    try:
        with _file_lock():
            # 이름 풀이는 파일 잠금 안에서 한다 — 잠금 밖에서 풀면 늦게 잠금을 잡은 워커가 그새 다른 워커가 걸어 둔
            # 더 새로운 IP 를 자기의 오래된 풀이로 덮어쓸 수 있다.
            fresh, failed_hosts = _resolve_fresh(targets, resolver)
            resolved_at = _clock()
            tool = _tool(4)
            version = _must(runner, [tool, "-V"], None, tool, "버전 확인")
            logger.info("샌드박스 egress 규칙 도구: %s %s", tool, (version.stdout or "").strip())
            nameservers = _read_nameservers(resolv_conf_path)
            merged = _merge(_read_state_file() or {}, fresh, targets)
            allowed = _allowed_of(merged)
            _apply_families(lambda family: _apply_family(runner, family, uid, nameservers, allowed))
            # 커널에 건 것과 기록을 맞춘다(적용이 끝난 뒤에만 쓴다).
            _write_state_file(merged)
    except (_StepError, OSError) as exc:
        if isinstance(exc, _StepError):
            logger.error("샌드박스 egress 규칙 적용 실패 — 도구=%s 단계=%s: %s", exc.tool, exc.step, exc.detail)
        else:
            logger.error("샌드박스 egress 규칙 적용 실패 — 잠금 파일 오류: %s", exc)
        _set_state("failed")
        return

    if failed_hosts:
        # 호스트 이름만 남긴다. 다음 실행 직전 ensure_ready 가 다시 풀어 채운다.
        logger.warning("샌드박스 허용 호스트를 풀지 못해 규칙에서 뺐습니다(다음 실행 때 다시 시도): %s", ", ".join(failed_hosts))
    # 못 푼 호스트가 있으면 풀이 시각을 남기지 않는다 — TTL 을 기다리지 않고 다음 실행 때 곧바로 다시 풀어
    # DB 같은 대상이 10초 동안 막히지 않게 한다.
    _set_state("ready", last_resolve=None if failed_hosts else resolved_at)


def _reapply_allow_chain(runner: Runner, allowed: frozenset) -> None:
    """허용 체인만 두 family 에 다시 건다 — 본 체인은 건드리지 않아 갱신 중에도 차단이 유지된다. 실패하면 _StepError."""

    def restore(family: int) -> None:
        tool = _tool(family) + "-restore"
        _must(runner, [tool, "--noflush"], build_allow_chain(family, allowed), tool, "허용 체인 재적용")

    _apply_families(restore)


def _retry_initialize(settings, runner: Runner, resolver, resolv_conf_path: str) -> Optional[str]:
    """failed 상태에서 initialize 를 한 번 다시 시도한다(_refresh_lock 을 잡은 스레드만 부른다)."""
    initialize(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv_conf_path)
    if _state == "ready":
        logger.info("샌드박스 egress 규칙 재시도가 성공해 Python 실행을 다시 허용합니다.")
        return None
    # 실패 사유는 initialize 가 ERROR 로 남겼다 — 여기서는 다음 시도 시점만 알린다.
    logger.warning("샌드박스 egress 규칙 재시도가 실패했습니다 — %d초 뒤 다음 Python 실행 때 다시 시도합니다.", RETRY_INTERVAL_SECONDS)
    return REJECT_MESSAGE


def _rules_present(runner: Runner, uid: int) -> bool:
    """OUTPUT 에 샌드박스 uid → 본 체인 점프가 아직 걸려 있는가(IPv4) — 외부에서 규칙을 비웠는지 알아채기 위함.

    확인 도구를 실행하지 못한 경우(없음·시간 초과)도 「없음」으로 본다 — 확인할 수 없으면 막는 쪽(fail-closed)이 안전하다.
    """
    tool = _tool(4)
    argv = [tool, "-C", "OUTPUT", "-m", "owner", "--uid-owner", str(uid), "-j", MAIN_CHAIN]
    try:
        return _call(runner, argv, None, tool, "규칙 존재 확인").returncode == 0
    except _StepError:
        return False


def _refresh(settings, runner: Runner, resolver, resolv_conf_path: str) -> Optional[str]:
    """ready 상태의 TTL 재확인 — 규칙이 살아 있는지 보고, 허용 호스트를 다시 풀어 필요하면 허용 체인만 다시 건다.

    _refresh_lock 을 잡은 스레드만 부른다. 반환은 ensure_ready 와 같다(None 이면 실행 허용).
    """
    uid = int(settings.nsjail_sandbox_uid)
    if not _rules_present(runner, uid):
        # 누군가 규칙을 비웠다(iptables -F 등) — 차단 없이 실행되지 않게 곧바로 failed 로 두고 한 번 다시 건다.
        logger.error("샌드박스 egress 규칙이 사라졌습니다 — 다시 걸고, 그때까지 Python 실행을 거절합니다.")
        _set_state("failed")
        return _retry_initialize(settings, runner, resolver, resolv_conf_path)

    targets = allow_targets(settings)
    # 기록 없음 + 풀기 실패로 재적용을 미뤘는가 — 그때만 TTL 을 기다리지 않고 다음 실행 때 다시 푼다.
    deferred = False
    try:
        with _file_lock():
            # 풀이도 파일 잠금 안에서 한다 — 다른 워커가 막 건 더 새로운 IP 를 오래된 풀이로 덮지 않게(initialize 와 같은 이유).
            fresh, failed_hosts = _resolve_fresh(targets, resolver)
            previous = _read_state_file()
            if previous is None and failed_hosts:
                # 기록이 없거나 깨진 상태에서 못 푼 대상이 있으면, 합칠 이전 값이 없어 재적용이 그 대상을 허용에서 지운다.
                # 이번에는 건너뛰고(커널의 기존 허용을 유지) 다음 실행 때 다시 푼다.
                logger.warning(
                    "샌드박스 허용 기록이 없고 일부 호스트를 풀지 못해 허용 체인 재적용을 미룹니다: %s", ", ".join(failed_hosts)
                )
                deferred = True
            else:
                merged = _merge(previous or {}, fresh, targets)
                allowed = _allowed_of(merged)
                # 커널 허용이 달라질 때만 허용 체인을 다시 건다. 허용은 같고 기록 모양만 다르면(설정에서 빠진 대상 등) 기록만 맞춘다.
                needs_apply = previous is None or allowed != _allowed_of(previous)
                if needs_apply:
                    _reapply_allow_chain(runner, allowed)
                if needs_apply or merged != previous:
                    _write_state_file(merged)
    except Exception as exc:
        # 기록을 바꾸지 않았으므로 다음 확인(RESOLVE_TTL_SECONDS 뒤)에서 다시 시도한다. 이전 규칙이 남아 있으므로 실행은 막지 않는다.
        logger.warning("샌드박스 허용 체인 재적용 실패 — 이전 규칙을 유지합니다: %s", exc)
        deferred = False
    # 미룬 경우에는 풀이 시각을 남기지 않아 다음 실행 때 곧바로 다시 푼다. 기록이 있으면 못 푼 대상은 이전 값으로
    # 유지되므로 TTL 간격으로 다시 풀면 된다(실행마다 느린 DNS 를 두드리지 않게).
    _set_state(last_resolve=None if deferred else _clock())
    return None


def _next_step() -> str:
    """(_state_lock 아래에서) 다음에 할 일 — "allow"(허용)·"reject"(거절)은 일 없이 답하고, "retry"·"refresh" 는 일이 필요하다."""
    now = _clock()
    if _state == "failed":
        if _last_init_attempt is not None and now - _last_init_attempt < RETRY_INTERVAL_SECONDS:
            return "reject"
        return "retry"
    if _state != "ready":
        return "reject"
    if _last_resolve is not None and now - _last_resolve < RESOLVE_TTL_SECONDS:
        return "allow"
    return "refresh"


def ensure_ready(
    settings,
    *,
    runner: Runner = _run,
    resolver=socket.getaddrinfo,
    resolv_conf_path: str = "/etc/resolv.conf",
) -> Optional[str]:
    """Python 실행 직전 호출 — 실행해도 되면 None, 거절해야 하면 REJECT_MESSAGE.

    - failed: RETRY_INTERVAL_SECONDS 마다 한 번 initialize 를 다시 시도하고, 성공하면 실행을 허용한다.
    - ready: RESOLVE_TTL_SECONDS 가 지났으면 규칙이 살아 있는지 확인하고(사라졌으면 failed 로 두고 다시 건다), 허용 호스트를
      다시 풀어 공유 기록(STATE_PATH)과 합쳐 기록과 다르면 허용 체인만 다시 건 뒤 기록을 갱신한다. 비교 기준이 프로세스 기억이
      아니라 공유 기록이라, 다른 워커가 체인을 바꿨어도 어긋나지 않는다. 재적용이 실패해도 이전 규칙이 남아 있으므로 실행은 막지 않는다.
    - 갱신·재시도는 단일 실행이다 — 다른 스레드가 이미 하고 있으면 기다리지 않고 지금 상태로 답한다(ready → 허용, 그 밖 → 거절).
    """
    if not _egress_wanted(settings):
        return None

    with _state_lock:
        step = _next_step()
    if step == "allow":
        return None
    if step == "reject":
        return REJECT_MESSAGE
    if not _refresh_lock.acquire(blocking=False):
        # 다른 스레드가 하고 있다 — refresh 는 ready 상태이므로 허용, retry 는 failed 상태이므로 거절.
        return None if step == "refresh" else REJECT_MESSAGE
    try:
        # 잠금을 기다리는 사이 다른 스레드가 이미 끝냈을 수 있으므로 다시 판단한다.
        with _state_lock:
            step = _next_step()
        if step == "allow":
            return None
        if step == "reject":
            return REJECT_MESSAGE
        if step == "retry":
            return _retry_initialize(settings, runner, resolver, resolv_conf_path)
        return _refresh(settings, runner, resolver, resolv_conf_path)
    finally:
        _refresh_lock.release()
