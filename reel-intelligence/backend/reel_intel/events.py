"""Thread-safe fan-out of live events to Server-Sent-Event subscribers."""
from __future__ import annotations

import asyncio
import json
import threading
from typing import Any


class EventBus:
    def __init__(self) -> None:
        self._subs: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self._lock = threading.Lock()

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        with self._lock:
            self._subs.add((asyncio.get_running_loop(), q))
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        with self._lock:
            self._subs = {s for s in self._subs if s[1] is not q}

    def publish(self, event: str, data: Any) -> None:
        payload = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"
        with self._lock:
            subs = list(self._subs)
        for loop, q in subs:
            def _put(q=q) -> None:
                if q.full():
                    try:
                        q.get_nowait()  # drop oldest for slow clients
                    except asyncio.QueueEmpty:
                        pass
                q.put_nowait(payload)
            try:
                loop.call_soon_threadsafe(_put)
            except RuntimeError:  # loop closed
                self.unsubscribe(q)
