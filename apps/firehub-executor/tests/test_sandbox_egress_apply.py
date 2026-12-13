"""sandbox_egress 의 규칙 걸기·상태·설정·기동 연결 테스트 (WD-365) — 가짜 runner/resolver 로 iptables 호출을 기록한다."""
import logging
import socket
import subprocess
from unittest.mock import MagicMock, patch

import pytest

from app.config import Settings
from app.services import sandbox_egress as se
from tests.conftest import get_test_settings


class FakeRunner:
    """호출된 (argv, stdin) 을 기록하고 명령별 결과를 돌려주는 가짜 runner."""

    def __init__(self):
        self.calls = []
        # 명령 문자열(argv 를 공백으로 이은 것)에 부분 일치하는 규칙 -> 결과 또는 예외
        self.overrides = []
        # 점프를 넣은 도구 이름 — -I 로 넣으면 기억하고 -C 는 이것으로 답한다(규칙이 사라진 상황은 비워서 흉내 낸다).
        self.jumps = set()

    def fail(self, needle, returncode=4, stderr="boom"):
        self.overrides.append((needle, subprocess.CompletedProcess([], returncode, "", stderr)))

    def raises(self, needle, exc):
        self.overrides.append((needle, exc))

    def ok(self, needle, stdout=""):
        self.overrides.append((needle, subprocess.CompletedProcess([], 0, stdout, "")))

    def __call__(self, argv, stdin=None):
        self.calls.append((list(argv), stdin))
        cmd = " ".join(argv)
        for needle, res in self.overrides:
            if needle in cmd:
                if isinstance(res, Exception):
                    raise res
                return res
        if "-V" in argv:
            return subprocess.CompletedProcess(argv, 0, "iptables v1.8.9 (nf_tables)\n", "")
        if "-C" in argv:
            if argv[0] in self.jumps:
                return subprocess.CompletedProcess(argv, 0, "", "")
            return subprocess.CompletedProcess(argv, 1, "", "no such rule")
        if "-I" in argv:
            self.jumps.add(argv[0])
        if "-S" in argv:
            return subprocess.CompletedProcess(argv, 0, "-N FIREHUB_SBX\n-A FIREHUB_SBX -j REJECT\n", "")
        return subprocess.CompletedProcess(argv, 0, "", "")

    def cmds(self):
        return [" ".join(a) for a, _ in self.calls]

    def restore_stdins(self):
        return [s for a, s in self.calls if a[0].endswith("-restore")]


class FakeResolver:
    """호스트 -> IP 목록 사전 기반 가짜 getaddrinfo. 값이 None 이면 gaierror."""

    def __init__(self, mapping):
        self.mapping = mapping

    def __call__(self, host, port, type=0):
        ips = self.mapping.get(host)
        if ips is None:
            raise socket.gaierror(-2, "Name or service not known")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in ips]


class FakeClock:
    """se._clock 대역 — 테스트가 시간을 앞당긴다."""

    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    c = FakeClock()
    monkeypatch.setattr(se, "_clock", c)
    return c


@pytest.fixture(autouse=True)
def _clean(tmp_path, monkeypatch):
    se._reset_for_tests()
    monkeypatch.setattr(se, "LOCK_PATH", str(tmp_path / "egress.lock"))
    monkeypatch.setattr(se, "STATE_PATH", str(tmp_path / "egress.state"))
    inet6 = tmp_path / "if_inet6"
    inet6.write_text("x")
    monkeypatch.setattr(se, "IF_INET6_PATH", str(inet6))
    yield
    se._reset_for_tests()


@pytest.fixture
def settings():
    return get_test_settings(nsjail_enabled=True, db_host="db", db_executor_base_url="http://db-executor:8090")


@pytest.fixture
def resolv(tmp_path):
    f = tmp_path / "resolv.conf"
    f.write_text("nameserver 127.0.0.11\n")
    return str(f)


@pytest.fixture
def resolver():
    return FakeResolver({"db": ["172.18.0.2"], "db-executor": ["172.18.0.3"]})


def _init(settings, runner, resolver, resolv):
    se.initialize(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv)


def test_disabled_when_nsjail_off(resolver, resolv):
    runner = FakeRunner()
    s = get_test_settings(nsjail_enabled=False)
    _init(s, runner, resolver, resolv)
    assert runner.calls == []
    assert se.ensure_ready(s, runner=runner, resolver=resolver) is None


def test_filter_off_warns_once_and_allows(resolver, resolv, caplog):
    runner = FakeRunner()
    s = get_test_settings(nsjail_enabled=True, sandbox_egress_filter=False)
    with caplog.at_level(logging.WARNING):
        _init(s, runner, resolver, resolv)
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1
    assert "EXECUTOR_SANDBOX_EGRESS_FILTER" in warnings[0].getMessage()
    assert runner.calls == []
    assert se.ensure_ready(s, runner=runner, resolver=resolver) is None


def test_initialize_success_logs_tool_and_applies(settings, resolver, resolv, caplog):
    runner = FakeRunner()
    with caplog.at_level(logging.INFO):
        _init(settings, runner, resolver, resolv)
    infos = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert any("iptables-nft" in m and "iptables v1.8.9" in m for m in infos)
    cmds = runner.cmds()
    assert "iptables-nft-restore --noflush" in cmds
    assert "ip6tables-nft-restore --noflush" in cmds
    v4 = "\n".join(s for a, s in runner.calls if a[0] == "iptables-nft-restore")
    assert "--ctorigdst 127.0.0.11" in v4
    assert "-p tcp -m conntrack --ctorigdst 172.18.0.2 --ctorigdstport 5432 -j ACCEPT" in v4
    assert "iptables-nft -I OUTPUT 1 -m owner --uid-owner 65534 -j FIREHUB_SBX" in cmds
    # 허용 체인이 본 체인보다 먼저 적용돼야 점프가 성공한다.
    stdins = [s for a, s in runner.calls if a[0] == "iptables-nft-restore"]
    assert ":FIREHUB_SBX_ALLOW" in stdins[0]
    assert ":FIREHUB_SBX -" in stdins[1]
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None


def test_jump_not_duplicated_when_present(settings, resolver, resolv):
    runner = FakeRunner()
    runner.ok("-C OUTPUT")
    _init(settings, runner, resolver, resolv)
    assert not any(" -I OUTPUT" in c for c in runner.cmds())
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None


def test_restore_failure_rejects_python_and_logs_error(settings, resolver, resolv, caplog):
    runner = FakeRunner()
    runner.fail("iptables-nft-restore", 4, "Permission denied (you must be root)")
    with caplog.at_level(logging.ERROR):
        _init(settings, runner, resolver, resolv)
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(errors) == 1
    assert "Permission denied" in errors[0].getMessage()
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) == se.REJECT_MESSAGE


def test_tool_missing_rejects(settings, resolver, resolv, caplog):
    runner = FakeRunner()
    runner.raises("iptables-nft", FileNotFoundError("iptables-nft"))
    with caplog.at_level(logging.ERROR):
        _init(settings, runner, resolver, resolv)
    assert any(r.levelno == logging.ERROR for r in caplog.records)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) == se.REJECT_MESSAGE


def test_timeout_rejects(settings, resolver, resolv):
    runner = FakeRunner()
    runner.raises("iptables-nft-restore", subprocess.TimeoutExpired("x", 10))
    _init(settings, runner, resolver, resolv)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) == se.REJECT_MESSAGE


def test_verify_without_reject_rules_fails(settings, resolver, resolv):
    runner = FakeRunner()
    runner.ok("-S FIREHUB_SBX", "-N FIREHUB_SBX\n")
    _init(settings, runner, resolver, resolv)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) == se.REJECT_MESSAGE


def test_not_initialized_rejects_when_enabled(settings, resolver):
    assert se.ensure_ready(settings, runner=FakeRunner(), resolver=resolver) == se.REJECT_MESSAGE


def test_unresolved_db_host_warns_and_still_ready(settings, resolv, caplog, clock):
    runner = FakeRunner()
    res = FakeResolver({"db-executor": ["172.18.0.3"]})
    with caplog.at_level(logging.WARNING):
        _init(settings, runner, res, resolv)
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any("db" in m for m in warnings)
    before = len(runner.restore_stdins())
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=res) is None
    assert len(runner.restore_stdins()) == before  # 여전히 못 풀면 재적용 없음
    res.mapping["db"] = ["172.18.0.2"]
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=res) is None
    assert len(runner.restore_stdins()) > before
    assert any("--ctorigdst 172.18.0.2 " in s for s in runner.restore_stdins()[before:])


def test_ensure_ready_reapplies_only_allow_chain_when_ip_changes(settings, resolver, resolv, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    n = len(runner.calls)
    resolver.mapping["db"] = ["172.18.0.9"]
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    new = [s for a, s in runner.calls[n:] if a[0].endswith("-restore")]
    assert new
    joined = "\n".join(new)
    assert ":FIREHUB_SBX_ALLOW" in joined and "--ctorigdst 172.18.0.9 " in joined
    assert ":FIREHUB_SBX -" not in joined
    n2 = len(runner.restore_stdins())
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert len(runner.restore_stdins()) == n2


def test_ensure_ready_keeps_previous_ip_when_resolution_fails_later(settings, resolver, resolv, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    n = len(runner.restore_stdins())
    resolver.mapping["db"] = None
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert len(runner.restore_stdins()) == n  # 빈 집합으로 덮지 않는다


def test_ensure_ready_reapply_failure_keeps_running(settings, resolver, resolv, caplog, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    resolver.mapping["db"] = ["172.18.0.9"]
    runner.fail("iptables-nft-restore", 4, "busy")
    n = len(runner.calls)
    clock.advance(se.RESOLVE_TTL_SECONDS)
    with caplog.at_level(logging.WARNING):
        assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)
    # 기록을 바꾸지 않았으므로 다음 확인에서 다시 시도한다.
    runner.overrides.clear()
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n2 = len(runner.restore_stdins())
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert len(runner.restore_stdins()) > n2


def test_ipv6_failure_tolerated_when_ipv6_absent(settings, resolver, resolv, caplog, monkeypatch, tmp_path):
    monkeypatch.setattr(se, "IF_INET6_PATH", str(tmp_path / "missing"))
    runner = FakeRunner()
    runner.fail("ip6tables-nft", 3, "ip6tables failed")
    with caplog.at_level(logging.WARNING):
        _init(settings, runner, resolver, resolv)
    assert any(r.levelno == logging.WARNING for r in caplog.records)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None


def test_ipv6_failure_fails_when_ipv6_present(settings, resolver, resolv):
    runner = FakeRunner()
    runner.fail("ip6tables-nft", 3, "ip6tables failed")
    _init(settings, runner, resolver, resolv)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) == se.REJECT_MESSAGE


def _allow_stdins(runner, start=0):
    """start 이후 호출 중 허용 체인 restore 입력만."""
    return [s for a, s in runner.calls[start:] if a[0].endswith("-restore") and ":FIREHUB_SBX_ALLOW" in (s or "")]


def test_initialize_writes_shared_state_file(settings, resolver, resolv):
    import json

    _init(settings, FakeRunner(), resolver, resolv)
    with open(se.STATE_PATH, encoding="utf-8") as f:
        assert json.load(f) == {"db:5432": ["172.18.0.2"], "db-executor:8090": ["172.18.0.3"]}


def test_worker_with_failed_lookup_keeps_other_workers_db_ip(settings, resolv, clock):
    # 워커 A 가 db 를 풀어 규칙과 공유 기록을 남긴다.
    runner_a = FakeRunner()
    res_a = FakeResolver({"db": ["172.18.0.2"], "db-executor": ["172.18.0.3"]})
    _init(settings, runner_a, res_a, resolv)
    # 워커 B(다른 프로세스 흉내 — 모듈 상태만 비우고 같은 STATE_PATH)는 기동 때 db 를 못 푼다.
    se._reset_for_tests()
    runner_b = FakeRunner()
    res_b = FakeResolver({"db-executor": ["172.18.0.3"]})
    _init(settings, runner_b, res_b, resolv)
    v4_allow = [s for a, s in runner_b.calls if a[0] == "iptables-nft-restore" and ":FIREHUB_SBX_ALLOW" in s]
    assert v4_allow and "--ctorigdst 172.18.0.2 --ctorigdstport 5432" in v4_allow[0]
    state_b = se._state

    # 워커 A 가 나중에 바뀐 IP 를 보고 다시 건다.
    se._reset_for_tests()
    se._state = "ready"
    res_a.mapping["db"] = ["172.18.0.9"]
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n_a = len(runner_a.calls)
    assert se.ensure_ready(settings, runner=runner_a, resolver=res_a) is None
    assert any("--ctorigdst 172.18.0.9 " in s for s in _allow_stdins(runner_a, n_a))

    # 워커 B 가 같은 IP 를 풀면 기록과 같으므로 다시 걸지 않는다.
    se._reset_for_tests()
    se._state = state_b
    res_b.mapping["db"] = ["172.18.0.9"]
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n_b = len(runner_b.calls)
    assert se.ensure_ready(settings, runner=runner_b, resolver=res_b) is None
    assert _allow_stdins(runner_b, n_b) == []


def test_worker_reapplies_when_other_worker_changed_chain(settings, resolver, resolv, clock):
    # 다른 워커가 기록(=커널 체인)을 바꿨으면 이 워커는 자기 기억이 아니라 기록과 비교해 다시 건다.
    import json

    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    with open(se.STATE_PATH, "w", encoding="utf-8") as f:
        json.dump({"db-executor:8090": ["172.18.0.3"]}, f)
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert any("--ctorigdst 172.18.0.2 " in s for s in _allow_stdins(runner, n))


def test_corrupt_state_file_triggers_reapply(settings, resolver, resolv, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    with open(se.STATE_PATH, "w", encoding="utf-8") as f:
        f.write("{not json")
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert _allow_stdins(runner, n)
    assert se._read_state_file() == {"db:5432": ["172.18.0.2"], "db-executor:8090": ["172.18.0.3"]}


def test_ensure_ready_within_ttl_does_not_resolve(settings, resolv, clock):
    runner = FakeRunner()
    calls = []
    base = FakeResolver({"db": ["172.18.0.2"], "db-executor": ["172.18.0.3"]})

    def counting(host, port, type=0):
        calls.append(host)
        return base(host, port, type=type)

    _init(settings, runner, counting, resolv)
    calls.clear()
    n = len(runner.calls)
    clock.advance(se.RESOLVE_TTL_SECONDS - 1)
    assert se.ensure_ready(settings, runner=runner, resolver=counting) is None
    assert calls == [] and len(runner.calls) == n
    clock.advance(1)
    assert se.ensure_ready(settings, runner=runner, resolver=counting) is None
    assert calls  # TTL 이 지나면 다시 푼다


def test_failed_state_retries_at_most_every_interval(settings, resolver, resolv, clock, caplog):
    runner = FakeRunner()
    runner.fail("iptables-nft-restore", 4, "Permission denied")
    _init(settings, runner, resolver, resolv)
    assert se._state == "failed"
    n = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    clock.advance(se.RETRY_INTERVAL_SECONDS - 1)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert len(runner.calls) == n  # 30초 안에는 다시 두드리지 않는다
    # 30초가 지나도 여전히 실패하면 거절하고, 다음 시도는 또 30초 뒤다.
    clock.advance(1)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert len(runner.calls) > n
    n2 = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert len(runner.calls) == n2
    # 원인이 고쳐진 뒤 30초가 지나면 재시도가 성공해 실행을 허용한다.
    runner.overrides.clear()
    clock.advance(se.RETRY_INTERVAL_SECONDS)
    with caplog.at_level(logging.INFO):
        assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) is None
    assert se._state == "ready"
    assert any("재시도" in r.getMessage() for r in caplog.records if r.levelno == logging.INFO)


def test_settings_default_and_env(monkeypatch):
    base = dict(
        db_host="localhost", db_port=5432, db_name="x", db_user="u", db_password="",
        internal_service_token="t", role_password_secret="r",
    )
    monkeypatch.delenv("EXECUTOR_SANDBOX_EGRESS_FILTER", raising=False)
    assert Settings(_env_file=None, **base).sandbox_egress_filter is True
    monkeypatch.setenv("EXECUTOR_SANDBOX_EGRESS_FILTER", "false")
    assert Settings(_env_file=None, **base).sandbox_egress_filter is False


def test_lifespan_calls_initialize():
    from fastapi.testclient import TestClient
    from app.main import app

    with patch("app.main.sandbox_egress.initialize", new=MagicMock()) as init, patch("app.main.init_pool"), patch("app.main.close_pool"), patch("app.main.get_settings", return_value=get_test_settings()):
        with TestClient(app):
            pass
    init.assert_called_once()


# ---------------------------------------------------------------------------
# 코드 리뷰 지적 보완 (WD-365)
# ---------------------------------------------------------------------------


def test_initialize_with_unresolved_host_resolves_again_on_next_run(settings, resolv, clock):
    # 못 푼 호스트가 있으면 TTL(10초)을 기다리지 않고 바로 다음 실행 때 다시 풀어 DB 가 막혀 있는 시간을 줄인다.
    runner = FakeRunner()
    res = FakeResolver({"db-executor": ["172.18.0.3"]})
    _init(settings, runner, res, resolv)
    assert se._last_resolve is None
    res.mapping["db"] = ["172.18.0.2"]
    n = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=res) is None  # 시계를 앞당기지 않았다
    assert any("--ctorigdst 172.18.0.2 " in s for s in _allow_stdins(runner, n))


def test_concurrent_ensure_ready_does_not_wait_for_refresh(settings, resolver, resolv, clock):
    import threading
    import time

    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    started = threading.Event()
    release = threading.Event()

    def blocking(host, port, type=0):
        started.set()
        release.wait(5)
        return resolver(host, port, type=type)

    clock.advance(se.RESOLVE_TTL_SECONDS)
    results = []
    t = threading.Thread(target=lambda: results.append(se.ensure_ready(settings, runner=runner, resolver=blocking)))
    t.start()
    try:
        assert started.wait(5)
        t0 = time.monotonic()
        # 첫 스레드가 DNS 에서 멈춰 있어도 두 번째 호출은 기다리지 않고 현재 상태(ready)로 답한다.
        assert se.ensure_ready(settings, runner=runner, resolver=blocking) is None
        assert time.monotonic() - t0 < 1
    finally:
        release.set()
        t.join(5)
    assert results == [None]


def test_concurrent_retry_rejects_without_waiting(settings, resolver, resolv, clock):
    import threading
    import time

    runner = FakeRunner()
    runner.fail("iptables-nft-restore", 4, "Permission denied")
    _init(settings, runner, resolver, resolv)
    runner.overrides.clear()
    started = threading.Event()
    release = threading.Event()

    def blocking(host, port, type=0):
        started.set()
        release.wait(5)
        return resolver(host, port, type=type)

    clock.advance(se.RETRY_INTERVAL_SECONDS)
    results = []
    t = threading.Thread(
        target=lambda: results.append(se.ensure_ready(settings, runner=runner, resolver=blocking, resolv_conf_path=resolv))
    )
    t.start()
    try:
        assert started.wait(5)
        t0 = time.monotonic()
        assert se.ensure_ready(settings, runner=runner, resolver=blocking, resolv_conf_path=resolv) == se.REJECT_MESSAGE
        assert time.monotonic() - t0 < 1
    finally:
        release.set()
        t.join(5)
    assert results == [None]  # 재시도한 스레드는 성공해 허용
    assert se._state == "ready"


@pytest.mark.parametrize("content", [None, "", "search example.com\n"])
def test_missing_nameservers_fail_initialize(settings, resolver, tmp_path, caplog, content):
    path = tmp_path / "resolv-missing.conf"
    if content is not None:
        path.write_text(content)
    runner = FakeRunner()
    with caplog.at_level(logging.ERROR):
        _init(settings, runner, resolver, str(path))
    assert se._state == "failed"
    assert any(r.levelno == logging.ERROR and "resolv.conf" in r.getMessage() for r in caplog.records)
    # 규칙을 걸기 전에 실패한다(DNS 허용 없는 본 체인을 걸지 않는다).
    assert runner.restore_stdins() == []
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=str(path)) == se.REJECT_MESSAGE


def test_missing_state_file_with_unresolved_host_defers_reapply(settings, resolver, resolv, clock, caplog):
    import os

    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    os.remove(se.STATE_PATH)
    resolver.mapping["db"] = None
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n = len(runner.calls)
    with caplog.at_level(logging.WARNING):
        assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    # 기록이 없어 db 의 이전 IP 를 알 수 없으므로, db 를 뺀 허용 체인으로 덮지 않는다.
    assert _allow_stdins(runner, n) == []
    assert any("미룹니다" in r.getMessage() for r in caplog.records if r.levelno == logging.WARNING)
    assert se._last_resolve is None
    # 다음 실행(시계 그대로)에서 바로 다시 풀고, 풀리면 기록을 만들며 건다.
    resolver.mapping["db"] = ["172.18.0.2"]
    n2 = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver) is None
    assert any("--ctorigdst 172.18.0.2 " in s for s in _allow_stdins(runner, n2))
    assert se._read_state_file() == {"db:5432": ["172.18.0.2"], "db-executor:8090": ["172.18.0.3"]}


def test_resolution_happens_inside_file_lock(settings, resolver, resolv, clock, monkeypatch):
    events = []
    real_flock = se.fcntl.flock

    def recording_flock(f, op):
        events.append("unlock" if op == se.fcntl.LOCK_UN else "lock")
        return real_flock(f, op)

    def recording_resolver(host, port, type=0):
        events.append("resolve")
        return resolver(host, port, type=type)

    monkeypatch.setattr(se.fcntl, "flock", recording_flock)
    runner = FakeRunner()
    _init(settings, runner, recording_resolver, resolv)
    assert events[0] == "lock" and events[-1] == "unlock" and "resolve" in events
    events.clear()
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=recording_resolver) is None
    assert events[0] == "lock" and events[-1] == "unlock" and "resolve" in events


def test_flushed_rules_detected_and_reapplied(settings, resolver, resolv, clock, caplog):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    runner.jumps.clear()  # 누군가 iptables -F 로 비웠다
    clock.advance(se.RESOLVE_TTL_SECONDS)
    n = len(runner.calls)
    with caplog.at_level(logging.ERROR):
        assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) is None
    assert any("규칙이 사라졌습니다" in r.getMessage() for r in caplog.records if r.levelno == logging.ERROR)
    cmds = [" ".join(a) for a, _ in runner.calls[n:]]
    assert "iptables-nft -C OUTPUT -m owner --uid-owner 65534 -j FIREHUB_SBX" in cmds
    assert "iptables-nft -I OUTPUT 1 -m owner --uid-owner 65534 -j FIREHUB_SBX" in cmds
    assert se._state == "ready"


def test_flushed_rules_rejected_when_reapply_fails(settings, resolver, resolv, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    runner.jumps.clear()
    runner.fail("iptables-nft-restore", 4, "Permission denied")
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert se._state == "failed"
    # 재시도 간격 안에서는 다시 두드리지 않고 거절한다.
    n = len(runner.calls)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert len(runner.calls) == n


def test_rules_check_tool_error_is_treated_as_missing(settings, resolver, resolv, clock):
    runner = FakeRunner()
    _init(settings, runner, resolver, resolv)
    runner.raises("-C OUTPUT", subprocess.TimeoutExpired("x", 10))
    runner.fail("iptables-nft-restore", 4, "busy")
    clock.advance(se.RESOLVE_TTL_SECONDS)
    assert se.ensure_ready(settings, runner=runner, resolver=resolver, resolv_conf_path=resolv) == se.REJECT_MESSAGE
    assert se._state == "failed"


def test_initialize_never_raises_on_unexpected_error(settings, resolv, caplog):
    runner = FakeRunner()

    def broken(host, port, type=0):
        raise ValueError("unexpected")

    with caplog.at_level(logging.ERROR):
        _init(settings, runner, broken, resolv)  # 예외가 올라오면 테스트가 실패한다
    assert se._state == "failed"
    assert any(r.levelno == logging.ERROR and r.exc_info for r in caplog.records)
    assert se.ensure_ready(settings, runner=runner, resolver=broken, resolv_conf_path=resolv) == se.REJECT_MESSAGE
