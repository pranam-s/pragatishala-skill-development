"""Server-Sent Events endpoint for real-time updates (Phase 2)."""

import asyncio
import json
import weakref
from typing import Any, Self

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask

from app.config import get_settings
from app.deps import BusDep, CurrentUserStateless
from app.events import EventBusProtocol, TooManySubscribersError

router = APIRouter(prefix="/events", tags=["events"])


def _sanitize_sse_field(value: object) -> str:
    """Strip CR/LF characters so an event field cannot break SSE framing."""
    return str(value).replace("\r", "").replace("\n", "")


class _EventStream:
    """Async SSE iterator that guarantees subscriber cleanup on any exit path.

    Unlike a bare async generator, closing or garbage-collecting this iterator
    before its first ``__anext__`` call still unsubscribes the queue from the
    bus, preventing subscriber-slot leaks on early client disconnects.
    """

    def __init__(
        self,
        bus: EventBusProtocol,
        user_id: int,
        queue: asyncio.Queue[dict[str, Any]],
        keepalive: float,
    ) -> None:
        self._bus = bus
        self._user_id = user_id
        self._queue = queue
        self._keepalive = keepalive
        self._sent_connected = False
        self._closed = False
        self._finalizer = weakref.finalize(self, bus.unsubscribe, user_id, queue)

    def __aiter__(self) -> Self:
        return self

    async def __anext__(self) -> str:
        if self._closed:
            raise StopAsyncIteration
        if not self._sent_connected:
            self._sent_connected = True
            return ": connected\n\n"
        try:
            event = await asyncio.wait_for(self._queue.get(), timeout=self._keepalive)
        except TimeoutError:
            return ": keep-alive\n\n"
        except BaseException:
            self._close()
            raise
        payload = json.dumps(event, default=str)
        event_id = _sanitize_sse_field(event.get("seq", ""))
        event_type = _sanitize_sse_field(event.get("type", "message"))
        return f"id: {event_id}\nevent: {event_type}\ndata: {payload}\n\n"

    def _close(self) -> None:
        if not self._closed:
            self._closed = True
            self._finalizer()

    async def aclose(self) -> None:
        """Unsubscribe from the event bus and stop the stream."""
        self._close()


@router.get("")
async def stream_events(current_user: CurrentUserStateless, bus: BusDep) -> StreamingResponse:
    """Stream this user's platform events as Server-Sent Events."""
    keepalive = get_settings().sse_keepalive_seconds
    try:
        queue = bus.subscribe(current_user.id)
    except TooManySubscribersError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many concurrent event streams",
        ) from exc

    stream = _EventStream(bus, current_user.id, queue, keepalive)
    try:
        await bus.ensure_subscribed(current_user.id)
        return StreamingResponse(
            stream,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            background=BackgroundTask(stream.aclose),
        )
    except BaseException:
        await stream.aclose()
        raise
