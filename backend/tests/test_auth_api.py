"""End-to-end tests for auth endpoints."""

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import app.security as security_module
import pytest
from app.config import get_settings
from app.database import get_session_factory
from app.email import InMemoryEmailSender
from app.models import AccountActionToken, RefreshToken, User
from app.schemas import TokenPair
from app.security import _create_token, create_access_token, decode_token_claims
from app.services import (
    InvalidActionTokenError,
    InvalidCredentialsError,
    rotate_refresh_token,
    verify_email_token,
)
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from tests.conftest import login_headers, register_user


async def test_register_creates_user(client) -> None:
    response = await register_user(
        client,
        email="asha@example.com",
        full_name="Asha Verma",
        target_role="Data Analyst",
        experience_level="fresher",
    )
    assert response.status_code == 201
    body = response.json()
    assert body["email"] == "asha@example.com"
    assert body["full_name"] == "Asha Verma"
    assert body["target_role"] == "Data Analyst"
    assert body["experience_level"] == "fresher"
    assert body["id"] >= 1
    assert "password" not in body


async def test_register_normalizes_email(client) -> None:
    response = await register_user(client, email="UPPER@Example.COM")
    assert response.status_code == 201
    assert response.json()["email"] == "upper@example.com"


async def test_register_duplicate_conflict(client) -> None:
    await register_user(client, email="dupe@example.com")
    response = await register_user(client, email="dupe@example.com")
    assert response.status_code == 409
    assert "already exists" in response.json()["detail"]


async def test_register_invalid_email(client) -> None:
    response = await register_user(client, email="not-an-email")
    assert response.status_code == 422


async def test_register_short_password(client) -> None:
    response = await register_user(client, password="short")
    assert response.status_code == 422


async def test_register_overlong_password(client) -> None:
    response = await register_user(client, password="x" * 129)
    assert response.status_code == 422


async def test_register_invalid_experience_level(client) -> None:
    response = await register_user(client, experience_level="wizard")
    assert response.status_code == 422


async def test_login_success_returns_pair(client) -> None:
    await register_user(client)
    response = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == 30 * 60
    assert body["access_token"] and body["refresh_token"]


async def test_login_wrong_password(client) -> None:
    await register_user(client)
    response = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "wrong-password"},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "incorrect email or password"
    assert response.headers["WWW-Authenticate"] == "Bearer"


async def test_login_unknown_user(client) -> None:
    response = await client.post(
        "/api/v1/auth/login",
        data={"username": "ghost@example.com", "password": "whatever-pass"},
    )
    assert response.status_code == 401


async def test_login_overlong_password_rejected_before_hashing(
    client, monkeypatch: pytest.MonkeyPatch
) -> None:
    called = False

    def boom(*_args: object, **_kwargs: object) -> bool:
        nonlocal called
        called = True
        raise AssertionError("verify_password should not be called")

    monkeypatch.setattr(security_module, "verify_password", boom)
    response = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "x" * 129},
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "incorrect email or password"
    assert not called


async def test_refresh_flow(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    refresh_token = login.json()["refresh_token"]

    refreshed = await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_token})
    assert refreshed.status_code == 200
    pair = refreshed.json()
    assert pair["access_token"] and pair["refresh_token"]
    assert pair["refresh_token"] != refresh_token

    # The rotated-out refresh token is now revoked; reusing it must fail AND
    # revoke the newly minted descendant token (reuse detection).
    reuse = await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_token})
    assert reuse.status_code == 401

    descendant_after_reuse = await client.post(
        "/api/v1/auth/refresh", json={"refresh_token": pair["refresh_token"]}
    )
    assert descendant_after_reuse.status_code == 401


async def test_refresh_rejects_expired_stored_token(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    refresh_token = login.json()["refresh_token"]

    async with get_session_factory()() as session:
        await session.execute(
            update(RefreshToken).values(expires_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await session.commit()

    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_token})
    assert response.status_code == 401


async def test_refresh_rejects_unknown_jti(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    del login
    me = await client.get(
        "/api/v1/auth/me",
        headers=await login_headers(client),
    )
    user_id = me.json()["id"]
    settings = get_settings()
    unrecorded = _create_token(
        str(user_id),
        "refresh",
        timedelta(minutes=5),
        settings.jwt_secret_key,
        settings.jwt_algorithm,
    )
    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": unrecorded})
    assert response.status_code == 401


async def test_logout_revokes_supplied_refresh_token(client) -> None:
    await register_user(client)
    login1 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    login2 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    r1 = login1.json()["refresh_token"]
    r2 = login2.json()["refresh_token"]

    resp = await client.post("/api/v1/auth/logout", json={"refresh_token": r1})
    assert resp.status_code == 204
    assert resp.content == b""

    # Another active session for the same user remains valid.
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r2})
    ).status_code == 200
    # Logged-out r1 is rejected (and triggers reuse revocation).
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r1})
    ).status_code == 401


async def test_logout_with_bearer_only_revokes_all_user_sessions(client) -> None:
    await register_user(client)
    login1 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    login2 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    access = login1.json()["access_token"]
    r1 = login1.json()["refresh_token"]
    r2 = login2.json()["refresh_token"]

    resp = await client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {access}"})
    assert resp.status_code == 204

    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r1})
    ).status_code == 401
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r2})
    ).status_code == 401


async def test_logout_bogus_and_cross_user_are_safe_noops(client) -> None:
    # Unauthenticated / bogus tokens return 204 without crashing or leaking state.
    assert (await client.post("/api/v1/auth/logout")).status_code == 204
    assert (
        await client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": "Bearer not.a.jwt"},
            json={"refresh_token": "bogus"},
        )
    ).status_code == 204

    # User A cannot revoke User B's refresh token using User A's bearer token.
    headers_a = await login_headers(client, email="usera@example.com")
    await register_user(client, email="userb@example.com")
    login_b = await client.post(
        "/api/v1/auth/login",
        data={"username": "userb@example.com", "password": "super-secret-pass-123"},
    )
    refresh_b = login_b.json()["refresh_token"]

    resp = await client.post(
        "/api/v1/auth/logout", headers=headers_a, json={"refresh_token": refresh_b}
    )
    assert resp.status_code == 204
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_b})
    ).status_code == 200


async def test_refresh_rejects_access_token(client) -> None:
    headers = await login_headers(client)
    access_token = headers["Authorization"].removeprefix("Bearer ")
    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": access_token})
    assert response.status_code == 401


async def test_refresh_rejects_garbage(client) -> None:
    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": "garbage"})
    assert response.status_code == 401


async def test_refresh_rejects_deleted_user(client) -> None:
    """A signed refresh token must not mint pairs for a deleted account."""
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    refresh_token = login.json()["refresh_token"]

    async with get_session_factory()() as session:
        await session.execute(delete(User).where(User.email == "user1@example.com"))
        await session.commit()

    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_token})
    assert response.status_code == 401


async def test_refresh_rejects_non_numeric_subject(client) -> None:
    """A validly signed refresh token with a non-numeric sub is 401, not 500."""
    settings = get_settings()
    token = _create_token(
        "admin", "refresh", timedelta(minutes=5), settings.jwt_secret_key, settings.jwt_algorithm
    )
    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": token})
    assert response.status_code == 401


async def test_auth_me_roundtrip(client) -> None:
    headers = await login_headers(client, full_name="Asha")
    response = await client.get("/api/v1/auth/me", headers=headers)
    assert response.status_code == 200
    assert response.json()["full_name"] == "Asha"


async def test_auth_me_without_token(client) -> None:
    response = await client.get("/api/v1/auth/me")
    assert response.status_code == 401


async def test_auth_me_with_garbage_token(client) -> None:
    response = await client.get("/api/v1/auth/me", headers={"Authorization": "Bearer not.a.jwt"})
    assert response.status_code == 401


async def test_auth_me_token_for_missing_user(client) -> None:
    token = create_access_token("999999")
    response = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


async def test_auth_me_token_with_non_numeric_subject(client) -> None:
    settings = get_settings()
    token = _create_token(
        "admin", "access", timedelta(minutes=5), settings.jwt_secret_key, settings.jwt_algorithm
    )
    response = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


async def test_concurrent_refresh_rotation_allows_only_one_and_revokes_family(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    refresh_token = login.json()["refresh_token"]

    barrier = asyncio.Barrier(2)
    orig_get = AsyncSession.get

    async def synced_get(self: AsyncSession, entity: type[Any], ident: Any, **kw: Any) -> Any:
        res = await orig_get(self, entity, ident, **kw)
        if getattr(entity, "__name__", "") == "RefreshToken":
            await asyncio.wait_for(barrier.wait(), timeout=5)
        return res

    factory = get_session_factory()

    async def call() -> TokenPair:
        async with factory() as session:
            return await rotate_refresh_token(session, refresh_token)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(AsyncSession, "get", synced_get)
        results = await asyncio.gather(call(), call(), return_exceptions=True)

    winners = [r for r in results if isinstance(r, TokenPair)]
    losers = [r for r in results if isinstance(r, InvalidCredentialsError)]
    assert len(winners) == 1
    assert len(losers) == 1

    # The loser's conditional update failed and revoked the user's token family.
    after = await client.post(
        "/api/v1/auth/refresh", json={"refresh_token": winners[0].refresh_token}
    )
    assert after.status_code == 401


async def test_logout_non_numeric_refresh_subject_is_safe_noop(client) -> None:
    settings = get_settings()
    token = _create_token(
        "admin", "refresh", timedelta(minutes=5), settings.jwt_secret_key, settings.jwt_algorithm
    )
    response = await client.post("/api/v1/auth/logout", json={"refresh_token": token})
    assert response.status_code == 204


async def test_refresh_rejects_mismatched_stored_user_id(client) -> None:
    await register_user(client, email="u1@example.com")
    await register_user(client, email="u2@example.com")
    login1 = await client.post(
        "/api/v1/auth/login",
        data={"username": "u1@example.com", "password": "super-secret-pass-123"},
    )
    refresh1 = login1.json()["refresh_token"]
    jti1 = decode_token_claims(refresh1, expected_type="refresh").jti

    async with get_session_factory()() as session:
        user2 = (
            await session.execute(select(User).where(User.email == "u2@example.com"))
        ).scalar_one()
        await session.execute(
            update(RefreshToken).where(RefreshToken.jti == jti1).values(user_id=user2.id)
        )
        await session.commit()

    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": refresh1})
    assert response.status_code == 401


async def test_refresh_rejects_expired_refresh_jwt(client) -> None:
    await register_user(client)
    me = await client.get("/api/v1/auth/me", headers=await login_headers(client))
    user_id = me.json()["id"]
    settings = get_settings()
    expired_jwt = _create_token(
        str(user_id),
        "refresh",
        timedelta(minutes=-1),
        settings.jwt_secret_key,
        settings.jwt_algorithm,
    )
    response = await client.post("/api/v1/auth/refresh", json={"refresh_token": expired_jwt})
    assert response.status_code == 401


async def test_multi_session_replay_revokes_sibling_sessions(client) -> None:
    await register_user(client)
    login1 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    login2 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    r1 = login1.json()["refresh_token"]
    r2 = login2.json()["refresh_token"]

    # Rotate r1, then replay r1 -> sibling active session r2 must also be revoked.
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r1})
    ).status_code == 200
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r1})
    ).status_code == 401
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r2})
    ).status_code == 401

    # Same on logout-then-replay across two sessions.
    login3 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    login4 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    r3 = login3.json()["refresh_token"]
    r4 = login4.json()["refresh_token"]
    assert (await client.post("/api/v1/auth/logout", json={"refresh_token": r3})).status_code == 204
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r3})
    ).status_code == 401
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r4})
    ).status_code == 401


async def test_logout_edge_cases(client) -> None:
    await register_user(client)
    login1 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    login2 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    access1 = login1.json()["access_token"]
    r1 = login1.json()["refresh_token"]
    r2 = login2.json()["refresh_token"]

    # Bearer + bogus refresh_token returns 204 and does not revoke valid sessions.
    bogus_resp = await client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access1}"},
        json={"refresh_token": "bogus"},
    )
    assert bogus_resp.status_code == 204
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r2})
    ).status_code == 200

    # Valid refresh_token + expired Bearer still revokes the supplied refresh_token.
    settings = get_settings()
    expired_access = _create_token(
        "1", "access", timedelta(minutes=-5), settings.jwt_secret_key, settings.jwt_algorithm
    )
    assert (
        await client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": f"Bearer {expired_access}"},
            json={"refresh_token": r1},
        )
    ).status_code == 204
    # Double-logout with same refresh_token is idempotent.
    assert (await client.post("/api/v1/auth/logout", json={"refresh_token": r1})).status_code == 204
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r1})
    ).status_code == 401

    # Empty {} + Bearer revokes all remaining sessions for the user.
    login3 = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    r3 = login3.json()["refresh_token"]
    assert (
        await client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": f"Bearer {access1}"},
            json={},
        )
    ).status_code == 204
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": r3})
    ).status_code == 401


async def test_login_and_refresh_prune_expired_tokens(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    active_refresh = login.json()["refresh_token"]
    me = await client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {login.json()['access_token']}"}
    )
    user_id = me.json()["id"]

    # Insert one already-expired row and one unexpired-revoked row (needed for reuse detection).
    async with get_session_factory()() as session:
        session.add(
            RefreshToken(
                jti="expired-jti",
                user_id=user_id,
                expires_at=datetime.now(UTC) - timedelta(hours=1),
            )
        )
        session.add(
            RefreshToken(
                jti="unexpired-revoked-jti",
                user_id=user_id,
                expires_at=datetime.now(UTC) + timedelta(hours=1),
                revoked_at=datetime.now(UTC),
            )
        )
        await session.commit()

    refreshed = await client.post("/api/v1/auth/refresh", json={"refresh_token": active_refresh})
    assert refreshed.status_code == 200

    async with get_session_factory()() as session:
        jtis = set((await session.execute(select(RefreshToken.jti))).scalars())
    assert "expired-jti" not in jtis
    assert "unexpired-revoked-jti" in jtis


def _extract_token_from_email(body_text: str) -> str:
    url = next(line.strip() for line in body_text.splitlines() if "http" in line)
    return parse_qs(urlparse(url).query)["token"][0]


async def test_login_sets_httponly_and_csrf_cookies(client) -> None:
    await register_user(client)
    response = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    assert response.status_code == 200
    settings = get_settings()
    set_cookie_headers = response.headers.get_list("set-cookie")
    joined = "\n".join(set_cookie_headers)
    assert f"{settings.access_cookie_name}=" in joined
    assert f"{settings.refresh_cookie_name}=" in joined
    assert f"{settings.csrf_cookie_name}=" in joined
    assert client.cookies.get(settings.access_cookie_name)
    assert client.cookies.get(settings.refresh_cookie_name)
    assert client.cookies.get(settings.csrf_cookie_name)


async def test_csrf_endpoint_issues_and_reuses_cookie(client) -> None:
    settings = get_settings()
    first = await client.get("/api/v1/auth/csrf")
    assert first.status_code == 200
    token1 = first.json()["csrf_token"]
    assert token1
    assert client.cookies.get(settings.csrf_cookie_name) == token1

    second = await client.get("/api/v1/auth/csrf")
    assert second.status_code == 200
    assert second.json()["csrf_token"] == token1


async def test_cookie_auth_enforces_csrf_on_mutations(client) -> None:
    await register_user(client)
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    assert login.status_code == 200
    settings = get_settings()
    csrf = client.cookies.get(settings.csrf_cookie_name)
    assert csrf

    # Safe GET works via HttpOnly access cookie without CSRF header.
    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["email"] == "user1@example.com"

    # Mutating POST via cookie without CSRF header fails with 403.
    no_csrf = await client.post(
        "/api/v1/assessments",
        json={"input_text": "I build REST APIs with Python, FastAPI, and SQL daily."},
    )
    assert no_csrf.status_code == 403
    assert no_csrf.json()["detail"] == "missing or invalid CSRF token"

    # Wrong CSRF header fails with 403.
    bad_csrf = await client.post(
        "/api/v1/assessments",
        headers={settings.csrf_header_name: "wrong-csrf-token"},
        json={"input_text": "I build REST APIs with Python, FastAPI, and SQL daily."},
    )
    assert bad_csrf.status_code == 403

    # Valid CSRF header succeeds.
    ok = await client.post(
        "/api/v1/assessments",
        headers={settings.csrf_header_name: csrf},
        json={"input_text": "I build REST APIs with Python, FastAPI, and SQL daily."},
    )
    assert ok.status_code == 201


async def test_cookie_refresh_and_logout_with_csrf(client) -> None:
    settings = get_settings()
    # Empty refresh without cookie or body returns 401.
    no_cookie = await client.post("/api/v1/auth/refresh", json={})
    assert no_cookie.status_code == 401

    await register_user(client)
    other_login = await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    other_refresh = other_login.json()["refresh_token"]
    client.cookies.clear()

    await client.post(
        "/api/v1/auth/login",
        data={"username": "user1@example.com", "password": "super-secret-pass-123"},
    )
    csrf1 = client.cookies.get(settings.csrf_cookie_name)
    assert csrf1

    # Cookie refresh without CSRF fails with 403.
    assert (await client.post("/api/v1/auth/refresh", json={})).status_code == 403

    # Cookie refresh with CSRF rotates tokens and cookies.
    refreshed = await client.post(
        "/api/v1/auth/refresh",
        headers={settings.csrf_header_name: csrf1},
        json={},
    )
    assert refreshed.status_code == 200
    csrf2 = client.cookies.get(settings.csrf_cookie_name)
    assert csrf2

    # Cookie logout without CSRF fails with 403.
    assert (await client.post("/api/v1/auth/logout")).status_code == 403

    # Cookie logout with CSRF returns 204, clears cookies, and revokes only that session.
    logged_out = await client.post(
        "/api/v1/auth/logout",
        headers={settings.csrf_header_name: csrf2},
    )
    assert logged_out.status_code == 204
    assert client.cookies.get(settings.access_cookie_name) is None
    assert (await client.get("/api/v1/auth/me")).status_code == 401
    # Sibling session remains active because cookie logout targeted the cookie's RefreshToken row.
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": other_refresh})
    ).status_code == 200
    assert (
        await client.post(
            "/api/v1/auth/refresh", json={"refresh_token": refreshed.json()["refresh_token"]}
        )
    ).status_code == 401


async def test_email_verification_flow_and_required_login_gate(
    client, email_sender: InMemoryEmailSender, monkeypatch: pytest.MonkeyPatch
) -> None:
    reg = await register_user(client, email="verify@example.com")
    assert reg.status_code == 201
    assert reg.json()["email_verified"] is False
    assert len(email_sender.sent) == 1
    first_token = _extract_token_from_email(email_sender.sent[0].body_text)
    assert first_token not in reg.text

    # When verification is required, unverified login returns 403, wrong password still 401.
    monkeypatch.setenv("PRAGATISHALA_REQUIRE_EMAIL_VERIFICATION", "true")
    get_settings.cache_clear()

    wrong_pw = await client.post(
        "/api/v1/auth/login",
        data={"username": "verify@example.com", "password": "wrong-password"},
    )
    assert wrong_pw.status_code == 401

    blocked_login = await client.post(
        "/api/v1/auth/login",
        data={"username": "verify@example.com", "password": "super-secret-pass-123"},
    )
    assert blocked_login.status_code == 403
    assert blocked_login.json()["detail"] == "email address is not verified"

    # Requesting verification when signed out without email fails 401.
    assert (await client.post("/api/v1/auth/verify-email/request", json={})).status_code == 401

    # Unknown email returns uniform 202 without sending mail.
    email_sender.clear()
    unknown_req = await client.post(
        "/api/v1/auth/verify-email/request", json={"email": "nobody@example.com"}
    )
    assert unknown_req.status_code == 202
    assert email_sender.sent == []

    # Resend for unverified account issues a new token.
    resend = await client.post(
        "/api/v1/auth/verify-email/request", json={"email": "verify@example.com"}
    )
    assert resend.status_code == 202
    assert resend.json()["message"] == unknown_req.json()["message"]
    assert len(email_sender.sent) == 1
    second_token = _extract_token_from_email(email_sender.sent[0].body_text)

    # Confirm verification works and single-use replay fails.
    verified = await client.post("/api/v1/auth/verify-email", json={"token": second_token})
    assert verified.status_code == 200
    replay = await client.post("/api/v1/auth/verify-email", json={"token": second_token})
    assert replay.status_code == 400
    assert replay.json()["detail"] == "invalid or expired token"
    # Earlier unused verification token was invalidated when email became verified.
    earlier_replay = await client.post("/api/v1/auth/verify-email", json={"token": first_token})
    assert earlier_replay.status_code == 400

    # Login now succeeds and signed-in /verify-email/request for verified user sends nothing.
    email_sender.clear()
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "verify@example.com", "password": "super-secret-pass-123"},
    )
    assert login.status_code == 200
    me = await client.get("/api/v1/auth/me")
    assert me.json()["email_verified"] is True

    csrf = client.cookies.get(get_settings().csrf_cookie_name)
    assert csrf
    already_verified_req = await client.post(
        "/api/v1/auth/verify-email/request",
        headers={get_settings().csrf_header_name: csrf},
        json={},
    )
    assert already_verified_req.status_code == 202
    assert email_sender.sent == []


async def test_signed_in_cookie_can_request_verification_email(
    client, email_sender: InMemoryEmailSender
) -> None:
    await register_user(client, email="signedin@example.com")
    await client.post(
        "/api/v1/auth/login",
        data={"username": "signedin@example.com", "password": "super-secret-pass-123"},
    )
    email_sender.clear()
    settings = get_settings()
    csrf = client.cookies.get(settings.csrf_cookie_name)
    assert csrf

    # Without CSRF fails 403; with CSRF sends email to signed-in user.
    assert (await client.post("/api/v1/auth/verify-email/request", json={})).status_code == 403
    ok = await client.post(
        "/api/v1/auth/verify-email/request",
        headers={settings.csrf_header_name: csrf},
        json={},
    )
    assert ok.status_code == 202
    assert len(email_sender.sent) == 1
    assert email_sender.sent[0].to_email == "signedin@example.com"


async def test_password_reset_flow_hashes_token_and_revokes_sessions(
    client, email_sender: InMemoryEmailSender
) -> None:
    await register_user(client, email="reset@example.com")
    login = await client.post(
        "/api/v1/auth/login",
        data={"username": "reset@example.com", "password": "super-secret-pass-123"},
    )
    old_refresh = login.json()["refresh_token"]
    email_sender.clear()

    # Unknown email returns uniform 202 and sends nothing.
    unknown = await client.post("/api/v1/auth/forgot-password", json={"email": "none@example.com"})
    assert unknown.status_code == 202
    assert email_sender.sent == []

    # Known email returns identical 202 message and sends reset token.
    known = await client.post("/api/v1/auth/forgot-password", json={"email": "reset@example.com"})
    assert known.status_code == 202
    assert known.json() == unknown.json()
    assert len(email_sender.sent) == 1
    reset_token = _extract_token_from_email(email_sender.sent[0].body_text)

    # DB stores SHA-256 hash only, never plaintext token.
    async with get_session_factory()() as session:
        rows = list((await session.execute(select(AccountActionToken))).scalars())
    reset_rows = [r for r in rows if r.purpose == "reset_password"]
    assert len(reset_rows) == 1
    assert reset_rows[0].token_hash == hashlib.sha256(reset_token.encode()).hexdigest()
    assert reset_rows[0].token_hash != reset_token

    # Wrong purpose (passing reset token to /verify-email) is rejected.
    wrong_purpose = await client.post("/api/v1/auth/verify-email", json={"token": reset_token})
    assert wrong_purpose.status_code == 400

    # Short password rejected by schema validation (422).
    short_pw = await client.post(
        "/api/v1/auth/reset-password",
        json={"token": reset_token, "new_password": "short"},
    )
    assert short_pw.status_code == 422

    # Reset succeeds, revokes all refresh tokens, and clears auth cookies.
    reset_resp = await client.post(
        "/api/v1/auth/reset-password",
        json={"token": reset_token, "new_password": "brand-new-secret-456"},
    )
    assert reset_resp.status_code == 200
    assert client.cookies.get(get_settings().access_cookie_name) is None

    # Replay rejected.
    replay = await client.post(
        "/api/v1/auth/reset-password",
        json={"token": reset_token, "new_password": "another-secret-789"},
    )
    assert replay.status_code == 400

    # Old refresh token is revoked.
    assert (
        await client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    ).status_code == 401

    # Old password fails; new password logs in.
    assert (
        await client.post(
            "/api/v1/auth/login",
            data={"username": "reset@example.com", "password": "super-secret-pass-123"},
        )
    ).status_code == 401
    assert (
        await client.post(
            "/api/v1/auth/login",
            data={"username": "reset@example.com", "password": "brand-new-secret-456"},
        )
    ).status_code == 200


async def test_expired_and_raced_action_tokens_rejected(
    client, email_sender: InMemoryEmailSender
) -> None:
    await register_user(client, email="race@example.com")
    token1 = _extract_token_from_email(email_sender.sent[0].body_text)

    # Expire token1 and request token2 (verifies expired-token pruning + rejection).
    async with get_session_factory()() as session:
        await session.execute(
            update(AccountActionToken).values(expires_at=datetime.now(UTC) - timedelta(minutes=5))
        )
        await session.commit()

    expired_resp = await client.post("/api/v1/auth/verify-email", json={"token": token1})
    assert expired_resp.status_code == 400

    email_sender.clear()
    await client.post("/api/v1/auth/verify-email/request", json={"email": "race@example.com"})
    token2 = _extract_token_from_email(email_sender.sent[0].body_text)

    # Concurrent consumption of token2 allows only one winner.
    barrier = asyncio.Barrier(2)
    orig_execute = AsyncSession.execute

    async def synced_execute(self: AsyncSession, stmt: Any, *args: Any, **kwargs: Any) -> Any:
        res = await orig_execute(self, stmt, *args, **kwargs)
        if "SELECT account_action_tokens" in str(stmt):
            await asyncio.wait_for(barrier.wait(), timeout=5)
        return res

    factory = get_session_factory()

    async def consume() -> bool:
        async with factory() as session:
            await verify_email_token(session, token2)
            return True

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(AsyncSession, "execute", synced_execute)
        results = await asyncio.gather(consume(), consume(), return_exceptions=True)

    winners = [r for r in results if r is True]
    losers = [r for r in results if isinstance(r, InvalidActionTokenError)]
    assert len(winners) == 1
    assert len(losers) == 1
