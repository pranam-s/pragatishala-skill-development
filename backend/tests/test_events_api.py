"""Tests for the SSE events endpoint.

The stream is infinite, so we exercise the endpoint's generator directly
instead of through httpx (whose ASGI transport buffers whole responses).
"""

import asyncio
import gc
import json
from types import SimpleNamespace

import pytest
from app.events import MAX_SUBSCRIBERS_PER_USER
from app.routers.events import stream_events
from fastapi import HTTPException
from fastapi.responses import StreamingResponse

from tests.conftest import login_headers


async def test_stream_requires_auth(bus_client: tuple[object, object]) -> None:
    client, _bus = bus_client
    response = await client.get("/api/v1/events")
    assert response.status_code == 401


async def test_stream_yields_events_and_cleans_up(
    bus_client: tuple[object, object],
) -> None:
    client, bus = bus_client
    headers = await login_headers(client)
    user_id = (await client.get("/api/v1/users/me", headers=headers)).json()["id"]
    user = SimpleNamespace(id=user_id)

    response = await stream_events(user, bus)
    assert isinstance(response, StreamingResponse)
    assert response.media_type == "text/event-stream"
    assert response.headers["cache-control"] == "no-cache"
    assert response.headers["x-accel-buffering"] == "no"

    stream = response.body_iterator
    connected = await asyncio.wait_for(anext(stream), timeout=5)
    assert connected == ": connected\n\n"

    await bus.publish(
        user_id,
        {"type": "assessment.completed", "message": "done", "payload": {"id": 1}},
    )
    # Each yield is one complete SSE frame: id line (per-user seq), event
    # line, data line, blank line.
    chunk = await asyncio.wait_for(anext(stream), timeout=5)
    assert chunk.startswith("id: 1\nevent: assessment.completed\ndata: ")
    payload = json.loads(chunk.split("data: ", 1)[1].strip())
    assert payload["payload"] == {"id": 1}
    assert payload["seq"] == 1  # AR2-013: clients detect gaps via seq

    # Closing the generator runs the finally-block and unsubscribes.
    await stream.aclose()
    assert user_id not in bus._subscribers


async def test_keepalive_comment_on_idle(
    monkeypatch: pytest.MonkeyPatch, bus_client: tuple[object, object]
) -> None:
    monkeypatch.setenv("PRAGATISHALA_SSE_KEEPALIVE_SECONDS", "0.05")
    from app.config import get_settings

    get_settings.cache_clear()
    client, bus = bus_client
    headers = await login_headers(client)
    user_id = (await client.get("/api/v1/users/me", headers=headers)).json()["id"]

    response = await stream_events(SimpleNamespace(id=user_id), bus)
    stream = response.body_iterator
    connected = await asyncio.wait_for(anext(stream), timeout=5)
    assert connected == ": connected\n\n"

    keepalive = await asyncio.wait_for(anext(stream), timeout=5)
    assert keepalive == ": keep-alive\n\n"

    await stream.aclose()
    assert user_id not in bus._subscribers


async def test_stream_sanitizes_crlf_and_enforces_per_user_cap(
    bus_client: tuple[object, object],
) -> None:
    client, bus = bus_client
    headers = await login_headers(client)
    user_id = (await client.get("/api/v1/users/me", headers=headers)).json()["id"]
    user = SimpleNamespace(id=user_id)

    streams = []
    for _ in range(MAX_SUBSCRIBERS_PER_USER):
        resp = await stream_events(user, bus)
        stream = resp.body_iterator
        assert await asyncio.wait_for(anext(stream), timeout=5) == ": connected\n\n"
        streams.append(stream)

    with pytest.raises(HTTPException) as exc_info:
        await stream_events(user, bus)
    assert exc_info.value.status_code == 429

    # Sanitization: CR/LF in event type cannot inject extra SSE fields.
    first_stream = streams[0]
    await bus.publish(user_id, {"type": "bad\r\nevent: injected", "message": "ok"})
    frame = await asyncio.wait_for(anext(first_stream), timeout=5)
    assert frame.startswith("id: 1\nevent: badevent: injected\ndata: ")

    for s in streams:
        await s.aclose()
    assert user_id not in bus._subscribers


async def test_stateless_sse_auth_closes_db_session_before_streaming(
    bus_client: tuple[object, object], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.database import get_session_factory
    from app.deps import get_current_user_stateless

    client, _bus = bus_client
    headers = await login_headers(client)
    token = headers["Authorization"].removeprefix("Bearer ")

    factory = get_session_factory()
    closed_flags: list[bool] = []

    class _TrackingSession:
        def __init__(self, inner: object) -> None:
            self._inner = inner

        async def __aenter__(self) -> object:
            return await self._inner.__aenter__()  # type: ignore[attr-defined]

        async def __aexit__(self, *args: object) -> None:
            await self._inner.__aexit__(*args)  # type: ignore[attr-defined]
            closed_flags.append(True)

    monkeypatch.setattr(
        "app.deps.get_session_factory",
        lambda: lambda: _TrackingSession(factory()),
    )
    user = await get_current_user_stateless(token)
    assert user.email == "user1@example.com"
    assert closed_flags == [True]  # session closed before endpoint returns StreamingResponse


async def test_stream_early_close_cancel_and_gc_clean_up_subscriber(
    bus_client: tuple[object, object],
) -> None:
    client, bus = bus_client
    headers = await login_headers(client)
    user_id = (await client.get("/api/v1/users/me", headers=headers)).json()["id"]
    user = SimpleNamespace(id=user_id)

    # Closing before the first anext() must still release the subscriber slot,
    # be idempotent, and make subsequent iteration terminate immediately.
    resp = await stream_events(user, bus)
    assert len(bus._subscribers[user_id]) == 1
    await resp.body_iterator.aclose()  # type: ignore[attr-defined]
    await resp.body_iterator.aclose()  # type: ignore[attr-defined]
    assert [chunk async for chunk in resp.body_iterator] == []
    assert user_id not in bus._subscribers

    # Cancelling while suspended on queue.get() must release immediately.
    resp2 = await stream_events(user, bus)
    stream2 = resp2.body_iterator
    assert await anext(stream2) == ": connected\n\n"
    task = asyncio.create_task(anext(stream2))
    await asyncio.sleep(0.01)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert user_id not in bus._subscribers

    # Even if never iterated or closed explicitly, GC finalizes the subscription.
    _resp3 = await stream_events(user, bus)
    assert len(bus._subscribers[user_id]) == 1
    del _resp3
    gc.collect()
    assert user_id not in bus._subscribers
