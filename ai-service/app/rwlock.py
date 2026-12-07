"""A small readers-writer lock for the in-memory recipe indexes.

FastAPI runs sync endpoints in a threadpool, so index mutations
(reindex / upsert / sync) can race with concurrent reads
(recommend / suggest / query) and tear the index state (recipe list
from one generation, matrix from another). Reads may proceed in
parallel; a write excludes all reads and other writes.

The write side is re-entrant for the holding thread (upsert -> fit),
and the read side is re-entrant per thread. Upgrading a read lock to
a write lock is not supported and will deadlock — callers must not
do it.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager


class ReadWriteLock:
    def __init__(self) -> None:
        self._cond = threading.Condition(threading.Lock())
        self._readers: dict[int, int] = {}
        self._writer: int | None = None
        self._write_depth = 0
        self._waiting_writers = 0

    @contextmanager
    def read(self) -> Iterator[None]:
        self._acquire_read()
        try:
            yield
        finally:
            self._release_read()

    @contextmanager
    def write(self) -> Iterator[None]:
        self._acquire_write()
        try:
            yield
        finally:
            self._release_write()

    def _acquire_read(self) -> None:
        tid = threading.get_ident()
        with self._cond:
            if self._writer == tid or tid in self._readers:
                # Re-entrant read (or read while holding the write lock).
                self._readers[tid] = self._readers.get(tid, 0) + 1
                return
            # Writer preference: don't starve a waiting index rebuild.
            while self._writer is not None or self._waiting_writers > 0:
                self._cond.wait()
            self._readers[tid] = 1

    def _release_read(self) -> None:
        tid = threading.get_ident()
        with self._cond:
            count = self._readers.get(tid, 0) - 1
            if count > 0:
                self._readers[tid] = count
            else:
                self._readers.pop(tid, None)
            if not self._readers:
                self._cond.notify_all()

    def _acquire_write(self) -> None:
        tid = threading.get_ident()
        with self._cond:
            if self._writer == tid:
                self._write_depth += 1
                return
            self._waiting_writers += 1
            try:
                while self._writer is not None or self._readers:
                    self._cond.wait()
            finally:
                self._waiting_writers -= 1
            self._writer = tid
            self._write_depth = 1

    def _release_write(self) -> None:
        with self._cond:
            self._write_depth -= 1
            if self._write_depth <= 0:
                self._writer = None
                self._write_depth = 0
                self._cond.notify_all()
