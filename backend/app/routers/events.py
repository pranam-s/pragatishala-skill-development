"""Server-Sent Events endpoint for real-time updates (Phase 2)."""

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import StreamingResponse

from app.config import get_settings
from app.deps import BusDep, CurrentUserStateless
from app.events import TooManySubscribersError

router = APIRouter(prefix="/events", tags=["events"])


def _sanitize_sse_field(value: object) -> str:
    """Strip CR/LF characters so an event field cannot break SSE framing."""
    return str(value).replace("\r", "").replace("\n", "")


@router.get("")
async def stream_events(current_user: CurrentUserStateless, bus: BusDep) -> StreamingResponse:
    """Stream this user's platform events as Server-Sent Events."""
    try:
        queue = bus.subscribe(current_user.id)
    except TooManySubscribersError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many concurrent event streams",
        ) from exc
    keepalive = get_settings().sse_keepalive_seconds

    async def event_stream() -> AsyncIterator[str]:
        try:
            yield ": connected\n\n"
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=keepalive)
                    payload = json.dumps(event, default=str)
                    event_id = _sanitize_sse_field(event.get("seq", ""))
                    event_type = _sanitize_sse_field(event.get("type", "message"))
                    yield f"id: {event_id}\nevent: {event_type}\ndata: {payload}\n\n"
                except TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            bus.unsubscribe(current_user.id, queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
