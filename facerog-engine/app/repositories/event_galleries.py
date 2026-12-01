"""The galleries of every loaded event, kept in memory: one index and one set of records each."""

import threading
from dataclasses import dataclass, field

from app.repositories.face_repository import FaceRepository
from app.repositories.vector_index import InMemoryVectorIndex


@dataclass(frozen=True)
class EventGallery:
    event_id: int
    vector_index: InMemoryVectorIndex
    repository: FaceRepository = field(default_factory=FaceRepository)


class EventGalleries:
    """Loaded events in load order; the most recently loaded is used when no event is given."""

    def __init__(self, embedding_model: str) -> None:
        self._embedding_model = embedding_model
        self._lock = threading.Lock()
        self._galleries: dict[int, EventGallery] = {}

    @property
    def latest_event_id(self) -> int | None:
        with self._lock:
            return next(reversed(self._galleries), None)

    def event_ids(self) -> list[int]:
        with self._lock:
            return list(self._galleries)

    def get(self, event_id: int | None = None) -> EventGallery | None:
        """That event's gallery (None = the most recently loaded); None if it isn't loaded."""
        with self._lock:
            if event_id is None:
                event_id = next(reversed(self._galleries), None)
            return self._galleries.get(event_id) if event_id is not None else None

    def get_or_create(self, event_id: int) -> EventGallery:
        with self._lock:
            gallery = self._galleries.get(event_id)
            if gallery is None:
                gallery = EventGallery(event_id, InMemoryVectorIndex(self._embedding_model))
                self._galleries[event_id] = gallery
            return gallery

    def mark_latest(self, event_id: int) -> None:
        with self._lock:
            if event_id in self._galleries:
                self._galleries[event_id] = self._galleries.pop(event_id)

    def remove(self, event_id: int) -> None:
        with self._lock:
            self._galleries.pop(event_id, None)
