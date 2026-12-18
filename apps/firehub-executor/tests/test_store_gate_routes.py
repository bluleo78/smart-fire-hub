"""네 실행 라우트의 저장소 게이트 테스트 (WD-75).

Tibero 테넌트·기술자 조회 실패는 기존 PG 경로(커넥션·서비스)를 건드리기 전에 HTTP 200 + success=False 로 끝나야 하고,
PG 테넌트는 기존 경로를 같은 인자로 그대로 탄다.
"""
from __future__ import annotations

import json
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app.db.store_client import StoreLookupError
from app.routers import store_gate
from tests.conftest import conn_patch, gate_backend

# 경로별: 요청 본문, 게이트 사본, 실패 응답 필드 검증, patch 대상(커넥션 / 서비스 함수)
ROUTES = {
    "query": dict(
        path="/execute/query",
        body={"tenantId": 7, "query": "SELECT 1", "max_rows": 10, "read_only": True},
        message=store_gate.QUERY_UNSUPPORTED,
        conn="app.db.connection.get_connection",
        service="app.routers.query.query_executor.execute_query",
    ),
    "sql": dict(
        path="/execute/sql",
        body={"tenantId": 7, "query": "SELECT 1"},
        message=store_gate.SQL_UNSUPPORTED,
        conn="app.db.connection.get_connection",
        service="app.routers.sql.sql_executor.execute_sql",
    ),
    "api-call": dict(
        path="/execute/api-call",
        body={
            "tenantId": 7,
            "url": "http://public.example.com/api",
            "data_path": "$.items",
            "field_mappings": [{"source_field": "id", "target_column": "id"}],
            "output_table": "t",
        },
        # Tibero 는 이 창구를 거부하지 않는다(원격 적재, WD-77 Task 6) — 조회 실패 거부 메시지만 쓴다.
        message=None,
        conn="app.db.connection.get_connection",
        service="app.routers.api_call.api_call_executor.execute_api_call",
    ),
    "python": dict(
        path="/execute/python",
        body={"tenantId": 7, "script": "print(1)", "readSlot": 1},
        # Tibero 는 이 창구를 거부하지 않는다(조회 도우미 + 원격 적재, WD-78) — 조회 실패 거부 메시지만 쓴다.
        message=None,
        conn=None,  # python 라우트는 get_connection 을 쓰지 않는다
        service="app.routers.python_exec.python_executor.execute_python",
    ),
}
NAMES = list(ROUTES)
# Tibero 테넌트를 거부하는 창구. api-call·python 은 Tibero 에서 원격 적재로 가므로 빠진다(아래 별도 테스트, WD-77·WD-78).
TIBERO_BLOCKED_NAMES = [n for n in NAMES if n not in ("api-call", "python")]


def _post(client, headers, name):
    r = ROUTES[name]
    return client.post(r["path"], json=r["body"], headers=headers)


def _assert_blocked_shape(name, data, message):
    assert data["success"] is False
    assert data["error"] == message
    if name == "sql":
        assert data["row_count"] == 0 and data["execution_log"] == ""
        assert data["rows"] is None and data["columns"] is None
    if name == "python":
        assert data["output"] == "" and data["exit_code"] == 1
        assert data["execution_time_ms"] == 0


@pytest.mark.parametrize("name", TIBERO_BLOCKED_NAMES)
def test_tibero_tenant_blocked_on_every_route(test_client, mock_auth_header, name):
    r = ROUTES[name]
    service = MagicMock()
    with gate_backend(kind="TIBERO"), patch(r["service"], service), conn_patch(r["conn"]) as conn:
        resp = _post(test_client, mock_auth_header, name)
    assert resp.status_code == 200
    _assert_blocked_shape(name, resp.json(), r["message"])
    service.assert_not_called()
    if conn is not None:
        conn.assert_not_called()


@pytest.mark.parametrize("name", NAMES)
def test_lookup_failure_blocked_on_every_route(test_client, mock_auth_header, name):
    r = ROUTES[name]
    service = MagicMock()
    err = StoreLookupError("데이터셋 저장소 정보를 가져오지 못했습니다 — 테스트")
    with gate_backend(error=err), patch(r["service"], service), conn_patch(r["conn"]) as conn:
        resp = _post(test_client, mock_auth_header, name)
    assert resp.status_code == 200
    _assert_blocked_shape(name, resp.json(), str(err))
    service.assert_not_called()
    if conn is not None:
        conn.assert_not_called()


# PG 이면 서비스 함수가 기존과 같은 인자로 1회 불리고 그 반환값이 응답이 된다.
PG_RETURNS = {
    "query": ("QueryExecuteResponse", dict(success=True, row_count=1, query_type="SELECT")),
    "sql": ("SqlExecuteResponse", dict(success=True, rows=[], columns=[], row_count=0, execution_log="ok")),
    "api-call": ("ApiCallExecuteResponse", dict(success=True, rows_loaded=3)),
    "python": ("PythonExecuteResponse", dict(success=True, output="hi", exit_code=0, execution_time_ms=5)),
}


@pytest.mark.parametrize("name", NAMES)
def test_postgres_tenant_runs_existing_path(test_client, mock_auth_header, mock_settings, name):
    from app.schemas import responses

    r = ROUTES[name]
    cls, fields = PG_RETURNS[name]
    ret = getattr(responses, cls)(**fields)
    conn_cm = MagicMock()
    conn_obj = object()
    conn_cm.return_value.__enter__.return_value = conn_obj
    conn_patch = nullcontext(None) if r["conn"] is None else patch(r["conn"], conn_cm)
    with gate_backend(kind="POSTGRESQL"), patch(r["service"], return_value=ret) as service, conn_patch:
        resp = _post(test_client, mock_auth_header, name)
    assert resp.status_code == 200
    data = resp.json()
    assert data["success"] is True
    service.assert_called_once()
    args, kwargs = service.call_args
    if name == "query":
        assert args[:3] == ("SELECT 1", 10, True)
        assert args[3] is conn_obj
        # timeout_seconds 를 보내지 않은 요청이라 요청값 None 과 설정 기본값(30초)이 함께 넘어간다(WD-641).
        assert kwargs == {"tenant_id": 7, "timeout_seconds": None, "default_timeout_seconds": 30, "run_tag": None}
        assert conn_cm.call_args.args[0] == 7
        assert data["row_count"] == 1
    elif name == "sql":
        assert args[0] == "SELECT 1" and args[2] == []
        assert args[1] is conn_obj
        assert conn_cm.call_args.args[0] == 7
        assert data["row_count"] == 0 and data["execution_log"] == "ok"
    elif name == "api-call":
        assert args[0].tenant_id == 7
        assert args[1] is conn_obj
        assert conn_cm.call_args.args[0] == 7
        assert data["rows_loaded"] == 3
    else:
        assert args[0] == "print(1)"
        assert kwargs["tenant_id"] == 7 and kwargs["read_slot"] == 1
        # PG 경로 호출 인자는 예전 그대로다 — 스크립트 토큰·적재기가 끼어들지 않는다(WD-78, D4).
        assert set(kwargs) == {"tenant_id", "read_slot", "output_table", "column_type_map", "structure_locks"}
        assert data["output"] == "hi"


@pytest.mark.parametrize("kind", ["POSTGRESQL", "TIBERO"])
def test_gate_reads_descriptor_without_building_backend(mock_settings, kind):
    # 게이트는 기술자의 backend 값만 비교한다 — 백엔드 객체를 만들지 않는다.
    client = MagicMock()
    client.get.return_value = SimpleNamespace(backend=kind)
    with patch("app.routers.store_gate.get_store_client", return_value=client) as gsc, \
            patch("app.db.backends.PostgresBackend") as pg_cls, \
            patch("app.db.backends.backend_for") as bf:
        err = store_gate.postgres_only_error(7, mock_settings, store_gate.SQL_UNSUPPORTED)
    assert err == (None if kind == "POSTGRESQL" else store_gate.SQL_UNSUPPORTED)
    gsc.assert_called_once_with(mock_settings)
    client.get.assert_called_once_with(7)
    pg_cls.assert_not_called()
    bf.assert_not_called()


@pytest.mark.parametrize("kind", ["POSTGRESQL", "TIBERO"])
async def test_unsupported_error_cache_hit_skips_threadpool(mock_settings, kind):
    # 기술자가 캐시돼 있으면 스레드풀·블로킹 조회 없이 이벤트 루프에서 바로 판정한다.
    client = MagicMock()
    client.peek.return_value = SimpleNamespace(backend=kind)
    with patch("app.routers.store_gate.get_store_client", return_value=client), \
            patch("app.routers.store_gate.run_in_threadpool") as rtp:
        err = await store_gate.unsupported_error(7, mock_settings, store_gate.SQL_UNSUPPORTED)
    assert err == (None if kind == "POSTGRESQL" else store_gate.SQL_UNSUPPORTED)
    rtp.assert_not_called()
    client.get.assert_not_called()


async def test_unsupported_error_cache_miss_resolves_via_threadpool(mock_settings):
    client = MagicMock()
    client.peek.return_value = None
    client.get.return_value = SimpleNamespace(backend="TIBERO")
    with patch("app.routers.store_gate.get_store_client", return_value=client):
        err = await store_gate.unsupported_error(7, mock_settings, store_gate.SQL_UNSUPPORTED)
    assert err == store_gate.SQL_UNSUPPORTED
    client.get.assert_called_once_with(7)


# ---------------------------------------------------------------------------
# API 수집(api-call) 창구 — Tibero 는 원격 적재로 간다(WD-77 Task 6). sql/query/probe/load/python 은 위 테스트가 계속 거부를 고정한다.
# ---------------------------------------------------------------------------

STAGING = "STG_0123456789ABCDEF01234567"
REMOTE_SERVICE = "app.routers.api_call.api_call_executor.execute_api_call_remote"
PG_SERVICE = "app.routers.api_call.api_call_executor.execute_api_call"


def _api_call_body(**overrides):
    body = dict(ROUTES["api-call"]["body"])
    body.update(overrides)
    return body


def test_tibero_api_call_goes_to_remote_load_not_pg(test_client, mock_auth_header):
    from app.db.backends.remote import RemoteLoader
    from app.schemas.responses import ApiCallExecuteResponse

    ret = ApiCallExecuteResponse(success=True, rows_loaded=5, total_pages=1)
    conn = MagicMock()
    with gate_backend(kind="TIBERO"), patch(REMOTE_SERVICE, return_value=ret) as remote, \
            patch(PG_SERVICE) as pg, patch("app.db.connection.get_connection", conn):
        resp = test_client.post(
            "/execute/api-call", json=_api_call_body(output_table=STAGING), headers=mock_auth_header
        )
    assert resp.status_code == 200
    assert resp.json()["success"] is True and resp.json()["rows_loaded"] == 5
    remote.assert_called_once()
    request, loader = remote.call_args.args
    assert request.tenant_id == 7 and request.output_table == STAGING
    assert isinstance(loader, RemoteLoader)
    pg.assert_not_called()
    conn.assert_not_called()  # PG 커넥션을 열지 않는다


@pytest.mark.parametrize(
    "bad",
    ["test_table", STAGING.lower(), "STG_0123456789ABCDEF0123456", STAGING + "\n", "STG_0123456789ABCDEF012345ZZ"],
)
def test_tibero_api_call_rejects_non_staging_output_table(test_client, mock_auth_header, bad):
    with gate_backend(kind="TIBERO"), patch(REMOTE_SERVICE) as remote, patch(PG_SERVICE) as pg, \
            patch("app.db.connection.get_connection") as conn:
        resp = test_client.post(
            "/execute/api-call", json=_api_call_body(output_table=bad), headers=mock_auth_header
        )
    assert resp.status_code == 200
    data = resp.json()
    assert data["success"] is False and "STG_" in data["error"]
    remote.assert_not_called()
    pg.assert_not_called()
    conn.assert_not_called()


def test_postgres_api_call_never_builds_remote_loader_and_keeps_pg_names(test_client, mock_auth_header):
    # PG 는 STG 형식을 요구하지 않고(기존 PG 이름 그대로), 원격 적재기를 만들지 않는다.
    from app.schemas.responses import ApiCallExecuteResponse

    ret = ApiCallExecuteResponse(success=True, rows_loaded=1)
    conn_cm = MagicMock()
    with gate_backend(kind="POSTGRESQL"), patch(PG_SERVICE, return_value=ret) as pg, \
            patch(REMOTE_SERVICE) as remote, patch("app.routers.store_gate.RemoteLoader") as loader_cls, \
            patch("app.db.connection.get_connection", conn_cm):
        resp = test_client.post("/execute/api-call", json=_api_call_body(), headers=mock_auth_header)
    assert resp.status_code == 200 and resp.json()["rows_loaded"] == 1
    pg.assert_called_once()
    remote.assert_not_called()
    loader_cls.assert_not_called()


def test_tibero_api_call_remote_load_failure_is_success_false(test_client, mock_auth_header):
    # 원격 적재 실패가 응답 success=False 로 나간다(서비스 계층 실제 코드 + 가짜 적재기).
    from app.db.backends.remote import RemoteLoadError

    loader = MagicMock()
    loader.load.side_effect = RemoteLoadError("적재 실패 — 테스트")
    page = {"items": [{"id": 1, "name": "a"}]}
    with gate_backend(kind="TIBERO"), patch("app.routers.store_gate.RemoteLoader", return_value=loader), \
            patch("app.services.api_call_executor.validate_url"), \
            patch("app.services.api_call_executor._do_request", return_value=page):
        resp = test_client.post(
            "/execute/api-call",
            json=_api_call_body(
                output_table=STAGING,
                field_mappings=[{"source_field": "id", "target_column": "id", "data_type": "INTEGER"}],
            ),
            headers=mock_auth_header,
        )
    assert resp.status_code == 200
    data = resp.json()
    assert data["success"] is False and data["error"] == "적재 실패 — 테스트"
    assert data["rows_loaded"] == 0


async def test_backend_of_returns_backend_or_error(mock_settings):
    client = MagicMock()
    client.peek.return_value = SimpleNamespace(backend="TIBERO")
    with patch("app.routers.store_gate.get_store_client", return_value=client):
        assert await store_gate.backend_of(7, mock_settings) == ("TIBERO", None)
    client.peek.return_value = SimpleNamespace(backend="POSTGRESQL")
    with patch("app.routers.store_gate.get_store_client", return_value=client):
        assert await store_gate.backend_of(7, mock_settings) == ("POSTGRESQL", None)
    client.peek.return_value = None
    client.get.side_effect = StoreLookupError("조회 실패")
    with patch("app.routers.store_gate.get_store_client", return_value=client):
        assert await store_gate.backend_of(7, mock_settings) == (None, "조회 실패")


# ---------------------------------------------------------------------------
# Python 창구 — Tibero 는 조회 도우미 + 원격 적재 경로로 간다(WD-78). PG 경로는 위 테스트가 그대로 고정한다.
# ---------------------------------------------------------------------------

PY_TIBERO_SERVICE = "app.routers.python_exec.python_executor.execute_python_tibero"
PY_PG_SERVICE = "app.routers.python_exec.python_executor.execute_python"
PY_TOKEN = "v1.7.1.0.1999999999.c2lnbmF0dXJlLWZvci1yb3V0ZS10ZXN0"


def _python_body(**overrides):
    body = dict(ROUTES["python"]["body"])
    body.update(overrides)
    return body


def test_tibero_python_goes_to_tibero_path_with_token_and_remote_loader(test_client, mock_auth_header):
    from app.db.backends.remote import RemoteLoader
    from app.schemas.responses import PythonExecuteResponse

    ret = PythonExecuteResponse(success=True, output="", exit_code=0, execution_time_ms=3, rows_loaded=2)
    body = _python_body(output_table=STAGING, column_type_map={"a": "TEXT"}, script_token=PY_TOKEN)
    with gate_backend(kind="TIBERO"), patch(PY_TIBERO_SERVICE, return_value=ret) as tibero, \
            patch(PY_PG_SERVICE) as pg:
        resp = test_client.post("/execute/python", json=body, headers=mock_auth_header)
    assert resp.status_code == 200
    assert resp.json()["success"] is True and resp.json()["rows_loaded"] == 2
    tibero.assert_called_once()
    args, kwargs = tibero.call_args
    assert args[0] == "print(1)"
    assert kwargs["tenant_id"] == 7
    assert kwargs["script_token"] == PY_TOKEN
    assert kwargs["output_table"] == STAGING
    assert kwargs["column_type_map"] == {"a": "TEXT"}
    assert isinstance(kwargs["loader"], RemoteLoader)
    pg.assert_not_called()


@pytest.mark.parametrize("token", [None, "", "   "])
def test_tibero_python_without_script_token_fails_before_running(test_client, mock_auth_header, token):
    body = _python_body(output_table=STAGING) if token is None else _python_body(output_table=STAGING, script_token=token)
    with gate_backend(kind="TIBERO"), patch(PY_TIBERO_SERVICE) as tibero, patch(PY_PG_SERVICE) as pg:
        resp = test_client.post("/execute/python", json=body, headers=mock_auth_header)
    assert resp.status_code == 200
    data = resp.json()
    assert data["success"] is False and "스크립트 토큰" in data["error"]
    assert data["exit_code"] == 1 and data["execution_time_ms"] == 0
    tibero.assert_not_called()
    pg.assert_not_called()


@pytest.mark.parametrize("bad", ["orders", STAGING.lower(), STAGING + "\n"])
def test_tibero_python_rejects_non_staging_output_table(test_client, mock_auth_header, bad):
    body = _python_body(output_table=bad, script_token=PY_TOKEN)
    with gate_backend(kind="TIBERO"), patch(PY_TIBERO_SERVICE) as tibero, patch(PY_PG_SERVICE) as pg:
        resp = test_client.post("/execute/python", json=body, headers=mock_auth_header)
    data = resp.json()
    assert data["success"] is False and "STG_" in data["error"]
    assert data["exit_code"] == 1 and data["execution_time_ms"] == 0
    tibero.assert_not_called()
    pg.assert_not_called()


def test_tibero_python_missing_token_is_reported_before_bad_output_table(test_client, mock_auth_header):
    """둘 다 틀리면 토큰 누락을 먼저 알린다(라우터 검사 순서: 토큰 → 스테이징 이름)."""
    with gate_backend(kind="TIBERO"), patch(PY_TIBERO_SERVICE) as tibero:
        resp = test_client.post("/execute/python", json=_python_body(output_table="orders"), headers=mock_auth_header)
    assert "스크립트 토큰" in resp.json()["error"]
    tibero.assert_not_called()


def test_python_request_never_reprs_script_token():
    """요청 모델을 로그·예외로 찍어도 토큰 값이 나오지 않는다(D3)."""
    from app.schemas.requests import PythonExecuteRequest

    req = PythonExecuteRequest(tenantId=7, script="x", readSlot=1, script_token=PY_TOKEN)
    assert PY_TOKEN not in repr(req) and PY_TOKEN not in str(req)
    assert req.script_token.get_secret_value() == PY_TOKEN
    assert PythonExecuteRequest(tenantId=7, script="x", readSlot=1).script_token is None



def test_validation_422_does_not_echo_script_token(test_client, mock_auth_header):
    """M1: 형식이 틀린 요청(readSlot 누락)의 422 응답이 본문(토큰 포함)을 되돌려 주지 않는다. 오류 모양은 input 만 빠진다."""
    body = {"tenantId": 7, "script": "print(1)", "script_token": PY_TOKEN}
    resp = test_client.post("/execute/python", json=body, headers=mock_auth_header)
    assert resp.status_code == 422
    assert PY_TOKEN not in resp.text
    detail = resp.json()["detail"]
    assert detail and all("input" not in d for d in detail)
    missing = [d for d in detail if d["type"] == "missing"]
    assert missing and missing[0]["loc"] == ["body", "readSlot"] and missing[0]["msg"]


def test_validation_422_wrong_token_type_does_not_echo_value(test_client, mock_auth_header):
    """토큰 자리에 문자열이 아닌 값이 와도(SecretStr 형식 오류) 그 값이 응답에 나오지 않는다."""
    secret = {"nested": PY_TOKEN}
    body = {"tenantId": 7, "script": "print(1)", "readSlot": 1, "script_token": secret}
    resp = test_client.post("/execute/python", json=body, headers=mock_auth_header)
    assert resp.status_code == 422
    assert PY_TOKEN not in resp.text


MYSQL_STAGING = "stg_0123456789abcdef01234567"


def test_require_output_table_checks_staging_per_backend():
    """출력 대상 검사는 백엔드별 — TIBERO 는 대문자 STG_ 만, MYSQL 은 소문자 stg_ 만(합친 정규식이면 서로 통과한다, WD-1516)."""
    # TIBERO: 대문자 STG_ 만.
    assert store_gate.require_output_table("TIBERO", STAGING) is None
    assert "STG_" in store_gate.require_output_table("TIBERO", "orders")
    assert store_gate.require_output_table("TIBERO", MYSQL_STAGING) is not None
    assert store_gate.require_output_table("TIBERO", None) is None
    # MYSQL: 소문자 stg_ 통과, 대문자 STG_·실제 이름·rtmp_ 임시 이름·끝 개행은 거부.
    assert store_gate.require_output_table("MYSQL", MYSQL_STAGING) is None
    for bad in (STAGING, "orders", "rtmp_0123456789abcdef01234567", MYSQL_STAGING + "\n", MYSQL_STAGING[:-1], MYSQL_STAGING + "0"):
        err = store_gate.require_output_table("MYSQL", bad)
        assert err is not None and "stg_" in err, bad
    assert store_gate.require_output_table("MYSQL", None) is None
    # PG 는 기존 이름 그대로라 보지 않는다.
    assert store_gate.require_output_table("POSTGRESQL", "orders") is None


def test_loader_for_builds_remote_loader_for_external_stores(mock_settings):
    from app.db.backends.remote import RemoteLoader

    assert isinstance(store_gate.loader_for("TIBERO", mock_settings), RemoteLoader)
    assert isinstance(store_gate.loader_for("MYSQL", mock_settings), RemoteLoader)
    assert store_gate.loader_for("POSTGRESQL", mock_settings) is None
    assert store_gate.loader_for(None, mock_settings) is None


# ---------------------------------------------------------------------------
# MySQL 테넌트(WD-1516) — PG 네 창구는 Tibero 와 같이 막고, api-call·python 은 원격 적재로 보낸다.
# ---------------------------------------------------------------------------

# 네 PG 창구와 실제 라우트 요청 본문. probe·load 는 ROUTES 표에 없어 여기서 직접 적는다.
_MYSQL_BLOCKED = {
    "query": ("/execute/query", ROUTES["query"]["body"], store_gate.QUERY_UNSUPPORTED, ROUTES["query"]["service"]),
    "probe": ("/execute/probe", {"tenantId": 7, "query": "SELECT 1"}, store_gate.PROBE_UNSUPPORTED,
              "app.routers.probe.probe_executor.execute_probe"),
    "sql": ("/execute/sql", ROUTES["sql"]["body"], store_gate.SQL_UNSUPPORTED, ROUTES["sql"]["service"]),
    "load": ("/execute/load", {"tenantId": 7, "table": "t", "rows": [{"a": 1}]}, store_gate.LOAD_UNSUPPORTED,
             "app.routers.load.load_executor.execute_load"),
}


@pytest.mark.parametrize("name", list(_MYSQL_BLOCKED))
def test_mysql_tenant_blocked_on_pg_query_probe_sql_load_neutral_message(test_client, mock_auth_header, name):
    path, body, message, service_target = _MYSQL_BLOCKED[name]
    # 문구는 Tibero 고정이 아니라 외부 저장소(Tibero·MySQL) 중립이다 — MySQL 사용자에게 「Tibero 저장소」로 보이면 안 된다.
    assert message.startswith("외부 저장소(Tibero·MySQL) 워크스페이스")
    service = MagicMock()
    with gate_backend(kind="MYSQL"), patch(service_target, service), \
            patch("app.db.connection.get_connection", MagicMock()) as conn:
        resp = test_client.post(path, json=body, headers=mock_auth_header)
    assert resp.status_code == 200
    data = resp.json()
    assert data["success"] is False
    assert data["error"] == message
    service.assert_not_called()
    conn.assert_not_called()


def test_mysql_api_call_routes_to_remote_load(test_client, mock_auth_header):
    """MySQL api-call 은 PG 연결을 열지 않고 **실제** ``execute_api_call_remote`` 와 ``RemoteLoader`` 로 소문자 stg_ 에 적재한다.

    서비스 함수를 patch 하면 그 안의 스테이징 검사가 가려진다(리뷰 1회차) — db-executor HTTP 경계만 대역으로 둔다.
    대문자 STG_·실제 이름·rtmp_ 는 보내기 전에 거부한다.
    """
    import httpx

    from app.config import get_settings
    from app.main import app
    from tests.conftest import get_test_settings

    posted = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        posted.append(body)
        return httpx.Response(200, json={"success": True, "rows_loaded": len(body["rows"])})

    real_client = httpx.Client
    app.dependency_overrides[get_settings] = lambda: get_test_settings(
        _env_file=None, db_executor_base_url="http://db-executor:8090", db_executor_load_token="load-secret"
    )
    items = {"items": [{"id": 1}, {"id": 2}, {"id": 3}, {"id": 4}]}
    conn = MagicMock()
    with gate_backend(kind="MYSQL"), patch(PG_SERVICE) as pg, patch("app.db.connection.get_connection", conn), \
            patch("app.db.backends.remote.httpx.Client", lambda **kw: real_client(transport=httpx.MockTransport(handler))), \
            patch("app.services.api_call_executor.validate_url"), \
            patch("app.services.api_call_executor._do_request", return_value=items) as fetch:
        ok = test_client.post(
            "/execute/api-call", json=_api_call_body(output_table=MYSQL_STAGING), headers=mock_auth_header
        )
        assert fetch.call_count == 1
        bad = [
            test_client.post("/execute/api-call", json=_api_call_body(output_table=t), headers=mock_auth_header)
            for t in (STAGING, "orders", "rtmp_0123456789abcdef01234567")
        ]
        assert fetch.call_count == 1  # 거부된 요청은 HTTP 수집도 시작하지 않는다
    assert ok.status_code == 200 and ok.json()["success"] is True, ok.json()
    assert ok.json()["rows_loaded"] == 4
    assert [p["table"] for p in posted] == [MYSQL_STAGING] and posted[0]["tenantId"] == 7
    for resp in bad:
        assert resp.json()["success"] is False and "stg_" in resp.json()["error"]
    pg.assert_not_called()
    conn.assert_not_called()


def test_mysql_python_requires_token_and_lowercase_stg(test_client, mock_auth_header):
    from app.db.backends.remote import RemoteLoader
    from app.schemas.responses import PythonExecuteResponse

    ret = PythonExecuteResponse(success=True, output="", exit_code=0, execution_time_ms=3, rows_loaded=2)
    # 토큰 없음 — 스크립트를 띄우기 전에 중립 문구로 실패한다(Tibero 라는 말이 없다).
    with gate_backend(kind="MYSQL"), patch(PY_TIBERO_SERVICE) as remote, patch(PY_PG_SERVICE) as pg:
        resp = test_client.post(
            "/execute/python", json=_python_body(output_table=MYSQL_STAGING), headers=mock_auth_header
        )
        no_token = resp.json()
        # 토큰이 있어도 대문자·실제 이름은 거부한다.
        bad = [
            test_client.post(
                "/execute/python",
                json=_python_body(output_table=t, script_token=PY_TOKEN),
                headers=mock_auth_header,
            ).json()
            for t in (STAGING, "orders", MYSQL_STAGING + "\n")
        ]
    assert no_token["success"] is False and "스크립트 토큰" in no_token["error"]
    assert no_token["error"].startswith("외부 저장소 워크스페이스의 ")
    for data in bad:
        assert data["success"] is False and "stg_" in data["error"] and data["exit_code"] == 1
    remote.assert_not_called()
    pg.assert_not_called()

    # 소문자 stg_ + 토큰이면 공용 원격 경로로 들어가고 적재기는 RemoteLoader 다.
    with gate_backend(kind="MYSQL"), patch(PY_TIBERO_SERVICE, return_value=ret) as remote, patch(PY_PG_SERVICE) as pg:
        resp = test_client.post(
            "/execute/python",
            json=_python_body(output_table=MYSQL_STAGING, script_token=PY_TOKEN),
            headers=mock_auth_header,
        )
    assert resp.json()["success"] is True and resp.json()["rows_loaded"] == 2
    remote.assert_called_once()
    kwargs = remote.call_args.kwargs
    assert kwargs["output_table"] == MYSQL_STAGING and kwargs["script_token"] == PY_TOKEN
    assert isinstance(kwargs["loader"], RemoteLoader)
    pg.assert_not_called()
