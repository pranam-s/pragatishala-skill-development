"""Tests for service-layer business logic and app-level behaviour."""

from datetime import UTC, datetime
from pathlib import Path

import app.security as security_module
import app.services as services_module
import httpx
import pytest
from app.ai.engine import RULE_BASED, SkillEngine
from app.ai.provider import AIError
from app.config import get_settings
from app.database import get_session_factory
from app.deps import get_email_sender, get_user_by_email
from app.email import ConsoleEmailSender, EmailMessage
from app.events import EventBus
from app.main import API_PREFIX, app, create_app
from app.models import Assessment, LearningPath, MarketReport, Resume, User
from app.schemas import (
    AssessmentCreate,
    AssessmentResult,
    LearningPathCreate,
    MarketInsights,
    RegisterRequest,
    ResumeGenerateRequest,
    UserUpdate,
)
from app.security import _DUMMY_HASH
from app.services import (
    AlreadyRegisteredError,
    InvalidActionTokenError,
    InvalidCredentialsError,
    _aware,
    apply_profile_update,
    authenticate_user,
    generate_learning_path,
    generate_resume,
    get_market_insights,
    list_assessments,
    list_learning_paths,
    list_resumes,
    register_user,
    request_email_verification,
    request_password_reset,
    reset_password_with_token,
    run_assessment,
    verify_email_token,
)
from argon2 import PasswordHasher
from fastapi import FastAPI
from sqlalchemy import delete, select
from starlette.requests import Request

from tests.conftest import TEST_SECRET, login_headers

_FAST_HASHER = PasswordHasher(time_cost=1, memory_cost=8 * 1024, parallelism=1)


def _fresh_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, debug: bool) -> FastAPI:
    """Build an app under an explicit debug posture (import-time env cannot leak)."""
    monkeypatch.setenv("PRAGATISHALA_JWT_SECRET_KEY", TEST_SECRET)
    monkeypatch.setenv(
        "PRAGATISHALA_DATABASE_URL", f"sqlite+aiosqlite:///{(tmp_path / 'fresh.db').as_posix()}"
    )
    if debug:
        monkeypatch.setenv("PRAGATISHALA_DEBUG", "true")
    else:
        monkeypatch.delenv("PRAGATISHALA_DEBUG", raising=False)
    try:
        return create_app()
    finally:
        get_settings.cache_clear()


async def test_register_user_duplicate_raises(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    del initialized_db
    monkeypatch.setattr(security_module, "_hasher", _FAST_HASHER)
    payload = RegisterRequest(email="dupe@example.com", password="super-secret-pass-123")
    async with get_session_factory()() as session:
        await register_user(session, payload)
        with pytest.raises(AlreadyRegisteredError):
            await register_user(session, payload)


async def test_register_user_integrity_error_race_raises_already_registered(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    del initialized_db
    monkeypatch.setattr(security_module, "_hasher", _FAST_HASHER)
    payload = RegisterRequest(email="race@example.com", password="super-secret-pass-123")
    factory = get_session_factory()
    async with factory() as session, factory() as racer:
        orig_commit = session.commit

        async def commit_after_competitor() -> None:
            racer.add(User(email="race@example.com", hashed_password="winner-hash"))
            await racer.commit()
            await orig_commit()

        monkeypatch.setattr(session, "commit", commit_after_competitor)
        with pytest.raises(AlreadyRegisteredError, match="already exists"):
            await register_user(session, payload)

        # Session was rolled back cleanly and remains usable after IntegrityError.
        winner = await get_user_by_email(session, "race@example.com")
        assert winner is not None
        assert winner.hashed_password == "winner-hash"


async def test_authenticate_wrong_password_raises(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    del initialized_db
    monkeypatch.setattr(security_module, "_hasher", _FAST_HASHER)
    async with get_session_factory()() as session:
        await register_user(
            session, RegisterRequest(email="pw@example.com", password="super-secret-pass-123")
        )
        with pytest.raises(InvalidCredentialsError):
            await authenticate_user(session, "pw@example.com", "wrong-password")


async def test_authenticate_unknown_user_burns_time(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    del initialized_db
    monkeypatch.setattr(security_module, "_hasher", _FAST_HASHER)
    calls: list[tuple[str, str]] = []
    real_verify = services_module.verify_password

    def spy_verify(plain: str, hashed: str) -> bool:
        calls.append((plain, hashed))
        return real_verify(plain, hashed)

    monkeypatch.setattr(services_module, "verify_password", spy_verify)
    async with get_session_factory()() as session:
        with pytest.raises(InvalidCredentialsError):
            await authenticate_user(session, "nobody@example.com", "whatever-pass")
    assert calls == [("whatever-pass", _DUMMY_HASH)]


def test_apply_profile_update_excludes_unset() -> None:
    class FakeUser:  # minimal stand-in with assignable attributes
        full_name = "before"
        target_role = "old role"
        experience_level = "fresher"

    user = FakeUser()
    updated = apply_profile_update(user, UserUpdate(full_name="after"))
    assert updated.full_name == "after"
    assert updated.target_role == "old role"


def test_api_prefix() -> None:
    assert API_PREFIX == "/api/v1"


async def test_healthz_reports_minimal_status_by_default(client) -> None:
    """The unauthenticated probe discloses nothing beyond liveness."""
    response = await client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_healthz_diagnostics_opt_in_via_debug(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Debug mode opts the probe back into provider/version diagnostics."""
    fresh = _fresh_app(tmp_path, monkeypatch, debug=True)
    fresh.state.skill_engine = SkillEngine(None)
    transport = httpx.ASGITransport(app=fresh)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        body = (await http.get("/healthz")).json()
    assert body["status"] == "ok"
    assert body["version"]
    assert body["ai_provider"] == RULE_BASED
    assert body["debug"] == "true"


async def test_healthz_before_lifespan(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fresh = _fresh_app(tmp_path, monkeypatch, debug=True)
    # no lifespan run: engine not attached
    transport = httpx.ASGITransport(app=fresh)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        body = (await http.get("/healthz")).json()
    assert body["ai_provider"] == "uninitialized"


async def test_cors_allows_configured_origin(client) -> None:
    response = await client.get("/healthz", headers={"Origin": "http://localhost:5173"})
    assert response.headers.get("access-control-allow-origin") == "http://localhost:5173"


async def test_cors_blocks_unknown_origin(client) -> None:
    response = await client.get("/healthz", headers={"Origin": "http://evil.example.com"})
    assert "access-control-allow-origin" not in response.headers


async def test_api_docs_and_schema_hidden_by_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Swagger UI and the OpenAPI schema are 404 unless debug mode is on."""
    fresh = _fresh_app(tmp_path, monkeypatch, debug=False)
    transport = httpx.ASGITransport(app=fresh)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        docs = await http.get("/api/docs")
        schema = await http.get("/api/openapi.json")
    assert docs.status_code == 404
    assert schema.status_code == 404


async def test_api_docs_and_schema_available_in_debug_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fresh = _fresh_app(tmp_path, monkeypatch, debug=True)
    transport = httpx.ASGITransport(app=fresh)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        docs = await http.get("/api/docs")
        schema = await http.get("/api/openapi.json")
    assert docs.status_code == 200
    assert schema.status_code == 200
    paths = schema.json()["paths"]
    assert f"{API_PREFIX}/auth/register" in paths
    assert f"{API_PREFIX}/events" in paths


async def test_login_headers_helper_roundtrip(client) -> None:
    headers = await login_headers(client, email="helper@example.com")
    response = await client.get("/api/v1/users/me", headers=headers)
    assert response.status_code == 200


def test_aware_normalizes_naive_datetimes() -> None:
    naive = datetime(2026, 1, 1, 12, 0, 0)
    assert _aware(naive).tzinfo is UTC
    aware = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
    assert _aware(aware) is aware


async def test_lifespan_configures_engine_and_tables() -> None:
    async with app.router.lifespan_context(app):
        assert isinstance(app.state.skill_engine, SkillEngine)
        assert isinstance(app.state.email_sender, ConsoleEmailSender)
        assert app.state.skill_engine.provider_name == RULE_BASED
        assert not app.state.http_client.is_closed
    assert app.state.http_client.is_closed


def test_get_email_sender_falls_back_when_state_uninitialized() -> None:
    fresh = FastAPI()
    req = Request({"type": "http", "method": "GET", "path": "/", "headers": [], "app": fresh})
    assert isinstance(get_email_sender(req), ConsoleEmailSender)


async def test_email_dispatch_errors_do_not_break_recovery_endpoints(
    initialized_db: None,
) -> None:
    del initialized_db

    class _FailingSender:
        async def send(self, message: EmailMessage) -> None:
            del message
            raise OSError("smtp unreachable")

    factory = get_session_factory()
    async with factory() as session:
        await register_user(
            session, RegisterRequest(email="failmail@example.com", password="super-secret-pass-123")
        )
        await request_email_verification(session, _FailingSender(), email="failmail@example.com")
        await request_password_reset(session, _FailingSender(), "failmail@example.com")


async def test_action_token_consumption_rejects_missing_user(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    del initialized_db
    factory = get_session_factory()
    async with factory() as session:
        user = await register_user(
            session, RegisterRequest(email="ghost@example.com", password="super-secret-pass-123")
        )
        from app.services import _create_action_token

        v_tok = await _create_action_token(session, user.id, "verify_email", 10)
        r_tok = await _create_action_token(session, user.id, "reset_password", 10)

        monkeypatch.setattr(session, "get", lambda *_a, **_kw: _async_none())
        with pytest.raises(InvalidActionTokenError):
            await verify_email_token(session, v_tok)
        with pytest.raises(InvalidActionTokenError):
            await reset_password_with_token(session, r_tok, "new-secret-pass-123")


async def _async_none() -> None:
    return None


async def test_lifespan_closes_http_client_on_startup_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fresh = _fresh_app(tmp_path, monkeypatch, debug=False)
    monkeypatch.setenv("PRAGATISHALA_AI_PROVIDER", "openai")
    get_settings.cache_clear()
    with pytest.raises(AIError, match="PRAGATISHALA_OPENAI_API_KEY"):
        async with fresh.router.lifespan_context(fresh):
            pass  # pragma: no cover
    assert fresh.state.http_client.is_closed


async def test_market_cold_start_race_serves_winner_row(
    initialized_db: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two concurrent cold-cache requests must not 500 on the unique role.

    The loser of the insert race re-reads the winner's row and serves it.
    """
    del initialized_db
    insights_payload = MarketInsights(
        role="Data Analyst",
        demand_level="high",
        median_salary_range_inr="₹4-14 LPA",
        growth_outlook="Steady.",
        top_skills=["SQL"],
        trending_skills=["Python"],
        typical_employers=["Banks"],
        recommended_certifications=["PL-300"],
        advice=["Master SQL."],
    ).model_dump()

    factory = get_session_factory()
    async with factory() as session, factory() as sneaky:
        original_commit = session.commit

        async def racing_commit() -> None:
            sneaky.add(
                MarketReport(
                    role="data analyst",
                    content=insights_payload,
                    engine_used="rule_based",
                    refreshed_at=datetime.now(UTC),
                )
            )
            await sneaky.commit()
            await original_commit()

        monkeypatch.setattr(session, "commit", racing_commit)
        insights, engine_used, refreshed_at, was_cached, model_used = await get_market_insights(
            session, SkillEngine(None), "Data Analyst"
        )

    assert was_cached is True
    assert engine_used == "rule_based"
    assert model_used is None  # rule-based winner row carries no model
    assert insights.demand_level == "high"
    assert refreshed_at.tzinfo is not None


async def test_market_refresh_bypasses_fresh_cache(initialized_db: None) -> None:
    """refresh=true must regenerate even when the cached row is within TTL."""
    del initialized_db
    factory = get_session_factory()
    async with factory() as session:
        engine = SkillEngine(None)
        await get_market_insights(session, engine, "Data Analyst")
        _first, _used, _at, cached, _model = await get_market_insights(
            session, engine, "Data Analyst"
        )
        assert cached is True
        _fresh, _used, _at, cached_after, _model = await get_market_insights(
            session, engine, "Data Analyst", refresh=True
        )
        assert cached_after is False


async def test_http_endpoint_uses_configured_llm_provider(client) -> None:
    class _HttpStubProvider:
        name = "stub-llm"
        model = "stub-model-1"

        async def complete_json(self, system: str, user: str, schema: type) -> AssessmentResult:
            del system, user, schema
            return AssessmentResult(
                summary="AI assessment",
                skills=[],
                strengths=["Python"],
                gaps=["SQL"],
                recommended_roles=["Backend Developer"],
                readiness_score=75,
            )

    headers = await login_headers(client)
    app.state.skill_engine = SkillEngine(_HttpStubProvider())  # type: ignore[arg-type]
    response = await client.post(
        "/api/v1/assessments",
        headers=headers,
        json={"input_text": "I build REST APIs with Python and FastAPI daily."},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["engine_used"] == "stub-llm"
    assert body["result"]["summary"] == "AI assessment"


async def test_security_headers_attached_to_responses(client) -> None:
    health = await client.get("/healthz")
    assert health.headers["x-content-type-options"] == "nosniff"
    assert health.headers["x-frame-options"] == "DENY"
    assert health.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert health.headers.get("cache-control") != "no-store"

    auth_resp = await client.post(
        "/api/v1/auth/login",
        data={"username": "nobody@example.com", "password": "wrong-password"},
    )
    assert auth_resp.status_code == 401
    assert auth_resp.headers["x-content-type-options"] == "nosniff"
    assert auth_resp.headers["cache-control"] == "no-store"


async def test_list_queries_cap_results_at_100(initialized_db: None) -> None:
    del initialized_db
    factory = get_session_factory()
    async with factory() as session:
        user = User(email="many@example.com", hashed_password="h")
        session.add(user)
        await session.flush()

        for index in range(105):
            session.add(Assessment(user_id=user.id, input_text=f"Python and SQL #{index}"))
            session.add(LearningPath(user_id=user.id, target_role="Data Analyst"))
            session.add(Resume(user_id=user.id, title=f"CV #{index}"))
        await session.commit()

        assert len(await list_assessments(session, user.id, limit=500)) == 100
        assert len(await list_learning_paths(session, user.id, limit=500)) == 100
        assert len(await list_resumes(session, user.id, limit=500)) == 100
        assert len(await list_assessments(session, user.id, limit=3)) == 3
        assert len(await list_assessments(session, user.id, limit=0)) == 1
        assert len(await list_learning_paths(session, user.id, limit=-5)) == 1
        assert len(await list_resumes(session, user.id, limit=0)) == 1


async def test_generate_learning_path_breaks_timestamp_ties_by_id_desc(
    initialized_db: None,
) -> None:
    del initialized_db
    factory = get_session_factory()
    bus = EventBus()
    engine = SkillEngine(None)
    same_ts = datetime(2026, 6, 1, 12, 0, 0, tzinfo=UTC)
    async with factory() as session:
        user = User(email="tie@example.com", hashed_password="h")
        session.add(user)
        await session.flush()
        first = Assessment(
            user_id=user.id,
            input_text="Python and SQL",
            result=AssessmentResult(
                summary="s1",
                skills=[],
                strengths=[],
                gaps=["Python"],
                recommended_roles=["Data Analyst"],
                readiness_score=10,
            ).model_dump(),
            created_at=same_ts,
        )
        second = Assessment(
            user_id=user.id,
            input_text="Docker and Kubernetes",
            result=AssessmentResult(
                summary="s2",
                skills=[],
                strengths=[],
                gaps=["Terraform"],
                recommended_roles=["DevOps Engineer"],
                readiness_score=20,
            ).model_dump(),
            created_at=same_ts,
        )
        session.add_all([first, second])
        await session.commit()
        assert second.id > first.id

        path = await generate_learning_path(
            session, bus, engine, user, LearningPathCreate(target_role="DevOps Engineer")
        )
        assert path.assessment_id == second.id


async def test_deleting_user_cascades_owned_records(initialized_db: None) -> None:
    del initialized_db
    factory = get_session_factory()
    bus = EventBus()
    engine = SkillEngine(None)
    async with factory() as session:
        user = User(email="cascade@example.com", hashed_password="h")
        session.add(user)
        await session.commit()
        await session.refresh(user)

        assessment = await run_assessment(
            session,
            bus,
            engine,
            user,
            AssessmentCreate(input_text="I have 3 years of experience with Python and SQL."),
        )
        await generate_learning_path(
            session,
            bus,
            engine,
            user,
            LearningPathCreate(assessment_id=assessment.id, target_role="Data Analyst"),
        )
        await generate_resume(
            session, bus, engine, user, ResumeGenerateRequest(target_role="Data Analyst")
        )

        # Delete user via core SQL DELETE (triggers FK ON DELETE CASCADE without ORM cascade).
        await session.execute(delete(User).where(User.id == user.id))
        await session.commit()

        assert (await session.execute(select(Assessment))).scalars().all() == []
        assert (await session.execute(select(LearningPath))).scalars().all() == []
        assert (await session.execute(select(Resume))).scalars().all() == []
