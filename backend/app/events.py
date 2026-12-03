"""In-process real-time event bus backing the SSE endpoint.

Each connected user gets one or more ``asyncio.Queue`` subscribers. Services
publish :class:`~app.schemas.PlatformEvent` payloads when long-running AI work
finishes.

Single-process by design for the MVP; a Redis pub/sub backend is the planned
Phase 3 upgrade (see docs/adr/0004).
"""

import asyncio
import logging
from collections import OrderedDict
from typing import Any

logger = logging.getLogger(__name__)

MAX_SUBSCRIBERS_PER_USER = 5
MAX_TRACKED_USERS = 10_000


class TooManySubscribersError(Exception):
    """Raised when a user exceeds the concurrent SSE subscriber limit."""


class EventBus:
    """Per-user fan-out of JSON-serializable events."""

    def __init__(
        self,
        *,
        max_subscribers_per_user: int = MAX_SUBSCRIBERS_PER_USER,
        max_tracked_users: int = MAX_TRACKED_USERS,
    ) -> None:
        self._subscribers: dict[int, set[asyncio.Queue[dict[str, Any]]]] = {}
        # Monotonic per-user counters: a client seeing a gap in ``seq`` knows
        # backpressure dropped events and it must re-sync via REST.
        self._sequences: OrderedDict[int, int] = OrderedDict()
        self._max_subscribers_per_user = max_subscribers_per_user
        self._max_tracked_users = max_tracked_users

    def subscribe(self, user_id: int) -> asyncio.Queue[dict[str, Any]]:
        """Register a queue for *user_id* and return it."""
        queues = self._subscribers.get(user_id)
        if queues is not None and len(queues) >= self._max_subscribers_per_user:
            msg = "too many concurrent event streams"
            raise TooManySubscribersError(msg)
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=100)
        self._subscribers.setdefault(user_id, set()).add(queue)
        return queue

    def unsubscribe(self, user_id: int, queue: asyncio.Queue[dict[str, Any]]) -> None:
        """Remove a previously registered queue."""
        queues = self._subscribers.get(user_id)
        if queues is not None:
            queues.discard(queue)
            if not queues:
                del self._subscribers[user_id]

    async def publish(self, user_id: int, event: dict[str, Any]) -> None:
        """Fan *event* out to every subscriber of *user_id*.

        Slow consumers never block publishers: full queues are dropped with a
        warning. The stamped ``seq`` lets clients detect the gap and re-fetch
        authoritative state via REST.
        """
        queues = list(self._subscribers.get(user_id, ()))
        sequence = self._sequences.get(user_id, 0) + 1
        self._sequences[user_id] = sequence
        self._sequences.move_to_end(user_id)
        while len(self._sequences) > self._max_tracked_users:
            self._sequences.popitem(last=False)
        stamped = {**event, "seq": sequence}
        for queue in queues:
            try:
                queue.put_nowait(stamped)
            except asyncio.QueueFull:
                logger.warning("Dropping event for user %s: subscriber queue full", user_id)


_bus = EventBus()


def get_event_bus() -> EventBus:
    """Module-level singleton used by routers, services, and tests."""
    return _bus
