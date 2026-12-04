"""Tests for the in-process rate limiting middleware."""

from types import SimpleNamespace

import pytest
from app.config import Settings, get_settings
from app.main import app
from app.ratelimit import (
    AUTH_BUCKET,
    GENERATION_BUCKET,
    SlidingWindowLimiter,
    blocked_retry_after,
    bucket_for,
)
from pydantic import ValidationError

from tests.conftest import login_headers, register_user

NARRATIVE = "I have 5 years of experience with Python and SQL."
SECRET = "Qk7wR2tY9uP5mJ3nV8cX4bZ6dF8gH2sL"


class _FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_limiter_allows_within_limit_then_blocks() -> None:
    clock = _FakeClock()
    limiter = SlidingWindowLimiter(clock=clock)
    for _ in range(3):
        allowed, retry_after = limiter.check("key", 3)
        assert allowed
        assert retry_after == 0
    allowed, retry_after = limiter.check("key", 3)
    assert not allowed
    assert retry_after == 60


def test_limiter_frees_up_after_window() -> None:
    clock = _FakeClock()
    limiter = SlidingWindowLimiter(clock=clock)
    assert limiter.check("key", 1)[0]
    clock.now += 61
    assert limiter.check("key", 1)[0]


def test_limiter_keys_are_isolated() -> None:
    limiter = SlidingWindowLimiter()
    assert limiter.check("client-a", 1)[0]
    assert limiter.check("client-b", 1)[0]
    assert not limiter.check("client-a", 1)[0]
    limiter.reset()
    assert limiter.check("client-a", 1)[0]


def test_limiter_sweeps_fully_expired_keys() -> None:
    clock = _FakeClock()
    limiter = SlidingWindowLimiter(clock=clock)
    limiter.check("flood-1", 5)
    limiter.check("flood-2", 5)
    clock.now += 120.0  # every flood bucket is now entirely past the window
    # A generous limit keeps the steady checks allowed (rejected checks return
    # before the sweep counter) so the periodic sweep actually fires.
    for _ in range(SlidingWindowLimiter._SWEEP_EVERY):
        limiter.check("steady", 10**6)
    assert set(limiter._hits) == {"steady"}


def test_bucket_for_matches_exact_routes() -> None:
    assert bucket_for("POST", "/api/v1/auth/login") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/register") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/refresh") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/logout") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/verify-email/request") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/verify-email") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/forgot-password") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/auth/reset-password") == AUTH_BUCKET
    assert bucket_for("POST", "/api/v1/assessments") == GENERATION_BUCKET
    assert bucket_for("POST", "/api/v1/learning-paths/generate") == GENERATION_BUCKET
    assert bucket_for("POST", "/api/v1/resumes/generate") == GENERATION_BUCKET
    assert bucket_for("GET", "/api/v1/market/insights") == GENERATION_BUCKET
    # Cheap read paths and unknown routes stay unthrottled.
    assert bucket_for("GET", "/api/v1/assessments") is None
    assert bucket_for("GET", "/api/v1/auth/me") is None
    assert bucket_for("GET", "/healthz") is None
    assert bucket_for("POST", "/api/v1/auth/login/extra") is None


def test_bucket_for_matches_trailing_slash() -> None:
    assert bucket_for("POST", "/api/v1/auth/login/") == AUTH_BUCKET
    assert bucket_for("GET", "/api/v1/market/insights/") == GENERATION_BUCKET
    assert bucket_for("POST", "/", rules=(("POST", "/", AUTH_BUCKET),)) == AUTH_BUCKET


async def test_head_requests_are_rejected_before_consuming_the_bucket(client, monkeypatch) -> None:
    """FastAPI 405s HEAD on GET routes (no auto-HEAD), so no budget is drawn.

    Guards the bypass audit: if HEAD ever started executing the handler, the
    generation bucket must cover it instead of leaving a free pass.
    """
    headers = await login_headers(client)
    monkeypatch.setenv("PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()
    probe = await client.head("/api/v1/market/insights", headers=headers, params={"role": "data"})
    assert probe.status_code == 405
    # The rejected HEAD consumed nothing: the real GET still has its slot.
    served = await client.get("/api/v1/market/insights", headers=headers, params={"role": "data"})
    assert served.status_code == 200


def test_limiter_refund_removes_the_last_hit() -> None:
    limiter = SlidingWindowLimiter()
    assert limiter.check("key", 1)[0]
    limiter.refund("key")
    assert limiter.check("key", 1)[0]
    limiter.refund("unknown")  # no-op on an empty bucket


def test_limiter_non_positive_limit_returns_blocked() -> None:
    limiter = SlidingWindowLimiter()
    assert limiter.check("key", 0) == (False, 60)
    assert limiter.check("key", -5) == (False, 60)


def test_limiter_refund_removes_specific_hit_under_interleaving() -> None:
    clock = _FakeClock()
    limiter = SlidingWindowLimiter(clock=clock)
    ok_a, _, hit_a = limiter.check_hit("key", 2)
    clock.now += 5.0
    ok_b, _, hit_b = limiter.check_hit("key", 2)
    assert ok_a and ok_b
    limiter.refund("key", hit_a)
    assert list(limiter._hits["key"]) == [hit_b]
    # Missing hit is a safe no-op.
    limiter.refund("key", 9999.0)
    assert list(limiter._hits["key"]) == [hit_b]


def test_blocked_retry_after_handles_missing_and_non_int_state() -> None:
    assert blocked_retry_after(SimpleNamespace(state=SimpleNamespace())) is None  # type: ignore[arg-type]
    assert (
        blocked_retry_after(
            SimpleNamespace(state=SimpleNamespace(_rate_limit_blocked_retry_after=None))  # type: ignore[arg-type]
        )
        is None
    )
    assert (
        blocked_retry_after(
            SimpleNamespace(state=SimpleNamespace(_rate_limit_blocked_retry_after=True))  # type: ignore[arg-type]
        )
        is None
    )
    assert (
        blocked_retry_after(
            SimpleNamespace(state=SimpleNamespace(_rate_limit_blocked_retry_after=42))  # type: ignore[arg-type]
        )
        == 42
    )


# --- 3xx redirects must not consume the bucket -------------------------------


async def test_trailing_slash_redirects_do_not_consume_the_bucket(client, monkeypatch) -> None:
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "2")
    get_settings.cache_clear()
    for _ in range(3):
        response = await client.post(
            "/api/v1/auth/login/",
            data={"username": "redirect@example.com", "password": "whatever"},
            follow_redirects=False,
        )
        assert response.status_code == 307
    # Neither redirect consumed the bucket: the two real logins still fit.
    for _ in range(2):
        response = await client.post(
            "/api/v1/auth/login",
            data={"username": "redirect@example.com", "password": "whatever"},
        )
        assert response.status_code == 401  # wrong credentials, but counted
    blocked = await client.post(
        "/api/v1/auth/login",
        data={"username": "redirect@example.com", "password": "whatever"},
    )
    assert blocked.status_code == 429


async def test_followed_trailing_slash_request_consumes_exactly_one_hit(
    client, monkeypatch
) -> None:
    await register_user(client, email="slash@example.com")
    app.state.rate_limiter.reset()
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()
    first = await client.post(
        "/api/v1/auth/login/",
        data={"username": "slash@example.com", "password": "super-secret-pass-123"},
        follow_redirects=True,
    )
    assert first.status_code == 200  # redirect was refunded; final request consumed the sole slot
    blocked = await client.post(
        "/api/v1/auth/login",
        data={"username": "slash@example.com", "password": "super-secret-pass-123"},
    )
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) >= 1


async def test_cached_market_reads_do_not_consume_generation_bucket(client, monkeypatch) -> None:
    headers = await login_headers(client)
    monkeypatch.setenv("PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()

    # Cold-cache miss calls the engine and uses the single allowed generation hit.
    cold = await client.get(
        "/api/v1/market/insights", headers=headers, params={"role": "Data Analyst"}
    )
    assert cold.status_code == 200
    assert cold.json()["cached"] is False

    # Subsequent warm-cache reads stay unthrottled even when the 1-slot bucket is full.
    for _ in range(3):
        warm = await client.get(
            "/api/v1/market/insights", headers=headers, params={"role": "Data Analyst"}
        )
        assert warm.status_code == 200
        assert warm.json()["cached"] is True

    # A new uncached role still hits 429 on cache miss, and refresh=true hits 429.
    blocked = await client.get(
        "/api/v1/market/insights", headers=headers, params={"role": "Product Manager"}
    )
    assert blocked.status_code == 429
    refresh_blocked = await client.get(
        "/api/v1/market/insights",
        headers=headers,
        params={"role": "Data Analyst", "refresh": "true"},
    )
    assert refresh_blocked.status_code == 429
    short_refresh_blocked = await client.get(
        "/api/v1/market/insights",
        headers=headers,
        params={"role": "Data Analyst", "refresh": "t"},
    )
    assert short_refresh_blocked.status_code == 429


async def test_cached_market_read_refunds_slot_when_bucket_has_capacity(
    client, monkeypatch
) -> None:
    headers = await login_headers(client)
    # Warm the cache first, then reset limiter and set limit=1.
    assert (
        await client.get(
            "/api/v1/market/insights", headers=headers, params={"role": "Data Analyst"}
        )
    ).status_code == 200
    app.state.rate_limiter.reset()
    monkeypatch.setenv("PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()

    warm = await client.get(
        "/api/v1/market/insights", headers=headers, params={"role": "Data Analyst"}
    )
    assert warm.status_code == 200
    assert warm.json()["cached"] is True

    # Because the warm read refunded its slot, a fresh generation call still fits.
    fresh = await client.post(
        "/api/v1/assessments", headers=headers, json={"input_text": NARRATIVE}
    )
    assert fresh.status_code == 201


async def test_auth_bucket_returns_429_with_retry_after(client, monkeypatch) -> None:
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "2")
    get_settings.cache_clear()
    for index in range(2):
        response = await client.post(
            "/api/v1/auth/register",
            json={"email": f"ratelimit{index}@example.com", "password": "super-secret-pass-123"},
        )
        assert response.status_code == 201
    blocked = await client.post(
        "/api/v1/auth/register",
        json={"email": "ratelimit3@example.com", "password": "super-secret-pass-123"},
    )
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) >= 1
    assert blocked.json()["detail"] == "Too many requests"


async def test_generation_bucket_returns_429(client, monkeypatch) -> None:
    headers = await login_headers(client)
    monkeypatch.setenv("PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()
    first = await client.post(
        "/api/v1/assessments", headers=headers, json={"input_text": NARRATIVE}
    )
    assert first.status_code == 201
    blocked = await client.post(
        "/api/v1/assessments", headers=headers, json={"input_text": NARRATIVE}
    )
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) >= 1


async def test_zero_limit_disables_a_bucket(client, monkeypatch) -> None:
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "0")
    get_settings.cache_clear()
    for index in range(3):
        response = await client.post(
            "/api/v1/auth/register",
            json={"email": f"unlimited{index}@example.com", "password": "super-secret-pass-123"},
        )
        assert response.status_code == 201


async def test_unthrottled_routes_ignore_limits(client, monkeypatch: pytest.MonkeyPatch) -> None:
    headers = await login_headers(client)
    monkeypatch.setenv("PRAGATISHALA_AUTH_RATE_LIMIT_PER_MINUTE", "1")
    monkeypatch.setenv("PRAGATISHALA_GENERATION_RATE_LIMIT_PER_MINUTE", "1")
    get_settings.cache_clear()
    for _ in range(5):
        assert (await client.get("/healthz")).status_code == 200
        assert (await client.get("/api/v1/assessments", headers=headers)).status_code == 200


def test_limiter_sweep_preserves_longer_window_keys() -> None:
    clock = _FakeClock()
    limiter = SlidingWindowLimiter(clock=clock)
    assert limiter.check("market-refresh:1", 1, window=3600.0) == (True, 0)

    clock.now += 120.0  # 60s buckets are stale, 3600s bucket is still live
    for _ in range(SlidingWindowLimiter._SWEEP_EVERY):
        limiter.check("steady", 10**6, window=60.0)

    assert "market-refresh:1" in limiter._hits
    allowed, _retry = limiter.check("market-refresh:1", 1, window=3600.0)
    assert not allowed

    clock.now += 3600.0
    for _ in range(SlidingWindowLimiter._SWEEP_EVERY):
        limiter.check("steady", 10**6, window=60.0)
    assert "market-refresh:1" not in limiter._hits


async def test_middleware_sweep_does_not_evict_market_refresh_budget(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PRAGATISHALA_MARKET_REFRESH_PER_HOUR", "1")
    get_settings.cache_clear()
    headers = await login_headers(client)

    first = await client.get(
        "/api/v1/market/insights",
        headers=headers,
        params={"role": "Data Analyst", "refresh": "true"},
    )
    assert first.status_code == 200

    # Trigger a full middleware sweep cycle on the 60s limiter.
    for _ in range(SlidingWindowLimiter._SWEEP_EVERY):
        resp = await client.post("/api/v1/auth/logout")
        assert resp.status_code == 204

    exhausted = await client.get(
        "/api/v1/market/insights",
        headers=headers,
        params={"role": "Data Analyst", "refresh": "true"},
    )
    assert exhausted.status_code == 429


@pytest.mark.parametrize(
    "limit_setting",
    ["auth_rate_limit_per_minute", "generation_rate_limit_per_minute"],
)
def test_negative_rate_limit_rejected(limit_setting: str) -> None:
    with pytest.raises(ValidationError, match="rate limits must be zero or positive"):
        Settings(jwt_secret_key=SECRET, **{limit_setting: -1})
