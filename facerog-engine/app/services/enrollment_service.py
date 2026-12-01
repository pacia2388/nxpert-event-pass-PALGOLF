import logging
import threading
from dataclasses import dataclass
from datetime import UTC, datetime

import numpy as np

from app.core.exceptions import EngineError, FaceNotFoundError, NoGalleryEventError
from app.ml.face_analyzer import FaceAnalyzer
from app.models.face_record import FaceRecord
from app.repositories.backend_gallery import GalleryPerson, GallerySource, TemplatePerson
from app.repositories.event_galleries import EventGalleries
from app.repositories.local_gallery import LocalGalleryStore, StoredPerson

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class EnrollmentSummary:
    event_id: int
    person_count: int
    template_count: int
    skipped_people: tuple[str, ...]


class EnrollmentService:
    """Keeps one gallery per loaded event, built from the templates the backend saved."""

    def __init__(
        self,
        analyzer: FaceAnalyzer,
        galleries: EventGalleries,
        gallery_source: GallerySource,
        local_store: LocalGalleryStore,
    ) -> None:
        self._analyzer = analyzer
        self._galleries = galleries
        self._gallery_source = gallery_source
        self._local_store = local_store
        self._sync_lock = threading.Lock()
        self._finished_events: set[int] = set()
        # event_id -> person_id -> (person with photo, templates): what each loaded event holds.
        self._people: dict[int, dict[str, StoredPerson]] = {}
        # event_id -> the backend's generatedAt of the last load, sent as `since` next time.
        self._since: dict[int, str] = {}

    @property
    def event_id(self) -> int | None:
        """The most recently loaded event, used when a caller names none; None until the first."""
        return self._galleries.latest_event_id

    @property
    def embedding_model(self) -> str:
        return self._analyzer.embedding_model

    def sync_gallery(self, event_id: int | None = None) -> EnrollmentSummary:
        """Load or refresh one event's gallery (None = the most recently loaded); others stay loaded.

        An event not in memory is first restored from its copy on disk, so recognition is ready
        before the backend answers. That copy stays in use if the backend can't be reached.
        """
        event_id = event_id if event_id is not None else self.event_id
        if event_id is None:
            raise NoGalleryEventError()
        with self._sync_lock:
            try:
                summary = self._sync(event_id)
            finally:
                self._galleries.mark_latest(event_id)
        logger.info(
            "Gallery for event %d: %d people (%d templates, %d not ready)",
            event_id, summary.person_count, summary.template_count, len(summary.skipped_people),
        )
        return summary

    def refresh_all(self) -> EnrollmentSummary:
        """Refresh every loaded event; returns the most recently loaded one's summary."""
        latest = self.event_id
        if latest is None:
            raise NoGalleryEventError()
        for event_id in self._galleries.event_ids():
            if event_id != latest:
                try:
                    with self._sync_lock:
                        self._sync(event_id)
                except EngineError as err:
                    logger.warning("Could not refresh event %d: %s", event_id, err.message)
        return self.sync_gallery(latest)

    def ensure_loaded(self, event_id: int) -> None:
        """Load the event from the backend unless it is in memory. A copy on disk is enough
        when the backend can't be reached."""
        if self._galleries.get(event_id) is not None:
            return
        try:
            self.sync_gallery(event_id)
        except EngineError as err:
            if self._galleries.get(event_id) is None:
                raise
            logger.warning("Using the stored faces of event %d: %s", event_id, err.message)

    def remove_finished_events(self) -> set[int]:
        """Forget events the backend says are over (disk copy and memory); returns them.

        Finished events are asked about again, so one extended by an admin is stored again.
        """
        with self._sync_lock:
            stored = self._local_store.stored_event_ids()
            loaded = set(self._galleries.event_ids())
            to_check = stored | loaded | self._finished_events
            if not to_check:
                return set()
            self._finished_events = self._gallery_source.fetch_finished_events(to_check)
            removed = (stored | loaded) & self._finished_events
            for event_id in removed:
                self._local_store.remove_event(event_id)
                self._galleries.remove(event_id)
                self._people.pop(event_id, None)
                self._since.pop(event_id, None)
        if removed:
            logger.info("Forgot the faces of finished events %s", sorted(removed))
        return removed

    def list_faces(self, event_id: int | None = None) -> list[FaceRecord]:
        gallery = self._galleries.get(event_id)
        return gallery.repository.list_records() if gallery else []

    def get_face(self, person_id: str, event_id: int | None = None) -> FaceRecord:
        """The person in that event; without one, the most recent event that has them."""
        if event_id is not None:
            gallery = self._galleries.get(event_id)
            if gallery is None:
                raise NoGalleryEventError(f"Event {event_id} is not loaded.")
            return gallery.repository.get_record(person_id)
        for loaded in reversed(self._galleries.event_ids()):
            gallery = self._galleries.get(loaded)
            record = gallery.repository.find_record(person_id) if gallery else None
            if record is not None:
                return record
        raise FaceNotFoundError(f"No enrolled person with id '{person_id}'.")

    def _sync(self, event_id: int) -> EnrollmentSummary:
        if event_id not in self._people:
            self._restore_from_disk(event_id)
        data = self._gallery_source.fetch_templates(event_id, self._since.get(event_id))
        people = dict(self._people.get(event_id, {}))
        skipped = list(data.not_ready)
        for pid in data.not_ready:
            people.pop(pid, None)  # their face changed; the old templates no longer match it
        for incoming in data.people:
            if incoming.embedding_model != self.embedding_model:
                logger.warning(
                    "Skipping %s: templates made with %s, not %s",
                    incoming.person_id, incoming.embedding_model, self.embedding_model,
                )
                skipped.append(incoming.name)
                people.pop(incoming.person_id, None)
                continue
            previous = people.get(incoming.person_id)
            stored = StoredPerson(self._person_for(event_id, incoming, previous), incoming.templates)
            if event_id not in self._finished_events and not _same(previous, stored):
                self._local_store.save(event_id, stored.person, stored.embeddings, self.embedding_model)
            people[incoming.person_id] = stored
        people = {pid: stored for pid, stored in people.items() if pid in data.current}
        self._publish(event_id, people)
        self._since[event_id] = data.generated_at
        self._local_store.remove_others(event_id, set(people))
        return EnrollmentSummary(
            event_id, len(people), sum(len(s.embeddings) for s in people.values()), tuple(skipped)
        )

    def _person_for(
        self, event_id: int, incoming: TemplatePerson, previous: StoredPerson | None
    ) -> GalleryPerson:
        """Keep the photo we have while its hash is unchanged; fetch it only when new or changed."""
        photo, media_type = b"", ""
        if previous and previous.person.photo and previous.person.photo_hash == incoming.photo_hash:
            photo, media_type = previous.person.photo, previous.person.photo_media_type
        elif incoming.photo_hash:
            try:
                photo, media_type = self._gallery_source.fetch_photo(event_id, incoming.person_id)
            except EngineError as err:
                # Recognition doesn't need the photo; the TV just shows no picture.
                logger.warning("No photo for %s: %s", incoming.person_id, err.message)
        return GalleryPerson(incoming.person_id, incoming.name, photo, media_type, incoming.photo_hash)

    def _restore_from_disk(self, event_id: int) -> None:
        stored = self._local_store.load(event_id, self.embedding_model)
        if stored:
            self._publish(event_id, {s.person.person_id: s for s in stored})
            logger.info("Restored %d people for event %d from disk", len(stored), event_id)

    def _publish(self, event_id: int, people: dict[str, StoredPerson]) -> None:
        gallery = self._galleries.get_or_create(event_id)
        gallery.repository.replace_records(self._record_for(s) for s in people.values())
        gallery.vector_index.replace({pid: s.embeddings for pid, s in people.items()})
        self._people[event_id] = people

    def _record_for(self, stored: StoredPerson) -> FaceRecord:
        person = stored.person
        return FaceRecord(
            person_id=person.person_id,
            name=person.name,
            photo=person.photo,
            photo_media_type=person.photo_media_type,
            template_count=len(stored.embeddings),
            embedding_model=self.embedding_model,
            enrolled_at=datetime.now(UTC),
        )


def _same(previous: StoredPerson | None, current: StoredPerson) -> bool:
    return (
        previous is not None
        and previous.person == current.person
        and len(previous.embeddings) == len(current.embeddings)
        and all(np.array_equal(a, b) for a, b in zip(previous.embeddings, current.embeddings, strict=True))
    )
