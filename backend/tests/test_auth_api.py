"""End-to-end tests for auth endpoints."""

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

import app.security as security_module
import pytest
from app.config import get_settings
from app.database import get_session_factory
from app.models import RefreshToken, User
from app.schemas import TokenPair
from app.security import _create_token, create_access_token, decode_token_claims
from app.services import InvalidCredentialsError, rotate_refresh_token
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
