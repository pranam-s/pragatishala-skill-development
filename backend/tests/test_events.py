"""Tests for the in-process EventBus."""

import pytest
from app.events import EventBus, TooManySubscribersError, get_event_bus


async def test_publish_reaches_subscriber() -> None:
    bus = EventBus()
    queue = bus.subscribe(1)
    assert len(bus._subscribers.get(1, ())) == 1

    await bus.publish(1, {"type": "test", "message": "hi"})
    assert queue.get_nowait() == {"type": "test", "message": "hi", "seq": 1}


async def test_publish_without_subscribers_is_noop() -> None:
    bus = EventBus()
    await bus.publish(99, {"type": "test"})  # must not raise


def test_unsubscribe_removes_queue() -> None:
    bus = EventBus()
    queue = bus.subscribe(1)
    bus.unsubscribe(1, queue)
    assert 1 not in bus._subscribers
    bus.unsubscribe(1, queue)  # idempotent
    bus.unsubscribe(2, queue)  # unknown user is a no-op


async def test_full_queue_drops_event() -> None:
    bus = EventBus()
    queue = bus.subscribe(1)
    for i in range(100):  # fill the maxsize=100 queue
        await bus.publish(1, {"i": i})
    await bus.publish(1, {"i": "dropped"})  # must not block or raise
    assert queue.qsize() == 100
    assert queue.get_nowait() == {"i": 0, "seq": 1}


async def test_sequence_numbers_are_monotonic_per_user() -> None:
    bus = EventBus()
    queue = bus.subscribe(1)
    other = bus.subscribe(2)
    await bus.publish(1, {"n": 1})
    await bus.publish(1, {"n": 2})
    await bus.publish(2, {"n": 3})
    assert queue.get_nowait()["seq"] == 1
    assert queue.get_nowait()["seq"] == 2
    assert other.get_nowait()["seq"] == 1  # counters are independent per user


async def test_full_queue_creates_detectable_sequence_gap() -> None:
    bus = EventBus()
    queue = bus.subscribe(1)
    for i in range(100):
        await bus.publish(1, {"i": i})
    await bus.publish(1, {"i": "dropped"})
    received = [queue.get_nowait() for _ in range(100)]
    assert [event["seq"] for event in received] == list(range(1, 101))
    # Drain freed the queue; publishing another event delivers seq 102, proving
    # seq 101 was dropped and clients see the 100 -> 102 gap.
    await bus.publish(1, {"i": "after-drain"})
    assert queue.get_nowait() == {"i": "after-drain", "seq": 102}


async def test_multiple_subscribers_fan_out() -> None:
    bus = EventBus()
    q1 = bus.subscribe(1)
    q2 = bus.subscribe(1)
    assert len(bus._subscribers.get(1, ())) == 2
    await bus.publish(1, {"n": 1})
    assert q1.get_nowait() == {"n": 1, "seq": 1}
    assert q2.get_nowait() == {"n": 1, "seq": 1}


def test_singleton_bus() -> None:
    assert get_event_bus() is get_event_bus()


def test_subscribe_enforces_per_user_cap() -> None:
    bus = EventBus(max_subscribers_per_user=2)
    q1 = bus.subscribe(1)
    _q2 = bus.subscribe(1)
    with pytest.raises(TooManySubscribersError):
        bus.subscribe(1)
    bus.unsubscribe(1, q1)
    _q3 = bus.subscribe(1)
    assert len(bus._subscribers[1]) == 2


async def test_sequences_lru_cap_evicts_oldest_user() -> None:
    bus = EventBus(max_tracked_users=2)
    await bus.publish(1, {"n": 1})
    await bus.publish(2, {"n": 1})
    await bus.publish(3, {"n": 1})
    assert list(bus._sequences.keys()) == [2, 3]
