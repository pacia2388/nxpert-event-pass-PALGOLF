import hashlib
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.api.dependencies import ServiceContainer, wire_services
from app.core.config import Settings
from app.core.exceptions import EngineError, InvalidImageError
from app.ml.detector import DetectedFace
from app.ml.embedder import Embedding, l2_normalize
from app.ml.face_analyzer import FaceAnalyzer
from app.repositories.backend_gallery import EventTemplates, GalleryPerson, TemplatePerson
from app.utils.image import decode_image

EMBEDDING_DIMENSION = 512
FACE_COLORS = {"red": (0, 0, 255), "blue": (255, 0, 0), "green": (0, 255, 0)}


class FakeDetector:
    """Finds one face in the centre of any non-black image."""

    def detect(self, image: np.ndarray) -> list[DetectedFace]:
        if image.max() == 0:
            return []
        height, width = image.shape[:2]
        x1, y1, x2, y2 = width * 0.3, height * 0.3, width * 0.7, height * 0.7
        face_w, face_h = x2 - x1, y2 - y1
        landmarks = np.array(
            [
                [x1 + 0.3 * face_w, y1 + 0.4 * face_h],
                [x1 + 0.7 * face_w, y1 + 0.4 * face_h],
                [x1 + 0.5 * face_w, y1 + 0.6 * face_h],
                [x1 + 0.35 * face_w, y1 + 0.8 * face_h],
                [x1 + 0.65 * face_w, y1 + 0.8 * face_h],
            ],
            dtype=np.float32,
        )
        bbox = np.array([x1, y1, x2, y2], dtype=np.float32)
        return [DetectedFace(bbox=bbox, landmarks=landmarks, score=0.95)]


class FakeEmbedder:
    """Embeds a face as its mean BGR colour, so same-colour images are the same 'person'."""

    model_name = "fake_embedder"

    def embed_faces(self, aligned_faces: list[np.ndarray]) -> list[Embedding]:
        embeddings = []
        for face in aligned_faces:
            vector = np.zeros(EMBEDDING_DIMENSION, dtype=np.float32)
            vector[:3] = face.reshape(-1, 3).mean(axis=0) + 1.0
            embeddings.append(l2_normalize(vector))
        return embeddings


def make_face_image(color_name: str, size: int = 200) -> np.ndarray:
    return np.full((size, size, 3), FACE_COLORS[color_name], dtype=np.uint8)


def encode_png(image: np.ndarray) -> bytes:
    return cv2.imencode(".png", image)[1].tobytes()


def gallery_person(person_id: str, color_name: str) -> GalleryPerson:
    name = f"{color_name.title()} Person"
    return GalleryPerson(person_id, name, encode_png(make_face_image(color_name)), "image/png")


class FakeGallerySource:
    """Stands in for the backend: event_id -> that event's registrants.

    Like the API, it serves templates made from each photo (a photo without a face is "not
    ready") and, with `since`, only people whose photo changed after that answer.
    """

    def __init__(self, people_by_event: dict[int, list[GalleryPerson]]) -> None:
        self.people_by_event = people_by_event
        self.fetch_count = 0
        self.since_requests: list[str | None] = []
        self.photo_requests: list[str] = []
        self.photo_error: EngineError | None = None
        self.embedding_model = FakeEmbedder.model_name
        self.finished_events: set[int] = set()
        self._analyzer = FaceAnalyzer(FakeDetector(), FakeEmbedder(), min_face_size_pixels=10)
        # generatedAt -> (event, person_id -> photo hash) as served then.
        self._answers: dict[str, tuple[int, dict[str, str]]] = {}

    def fetch_templates(self, event_id: int, since: str | None) -> EventTemplates:
        self.fetch_count += 1
        self.since_requests.append(since)
        people = self.people_by_event.get(event_id, [])
        hashes = {p.person_id: photo_hash(p.photo) for p in people}
        _, before = self._answers.get(since, (event_id, {})) if since else (event_id, {})
        generated_at = f"2026-12-01T09:{len(self._answers):02d}:00Z"
        self._answers[generated_at] = (event_id, hashes)
        ready, not_ready = [], []
        for person in people:
            if before.get(person.person_id) == hashes[person.person_id]:
                continue
            templates = self._templates(person.photo)
            if templates:
                ready.append(
                    TemplatePerson(
                        person.person_id, person.name, hashes[person.person_id], self.embedding_model, templates
                    )
                )
            else:
                not_ready.append(person.person_id)
        return EventTemplates(generated_at, ready, not_ready, set(hashes))

    def fetch_photo(self, event_id: int, person_id: str) -> tuple[bytes, str]:
        self.photo_requests.append(person_id)
        if self.photo_error:
            raise self.photo_error
        person = next(p for p in self.people_by_event[event_id] if p.person_id == person_id)
        return person.photo, person.photo_media_type

    def fetch_finished_events(self, event_ids: set[int]) -> set[int]:
        return self.finished_events & event_ids

    def _templates(self, photo: bytes) -> list[Embedding]:
        try:
            image = decode_image(photo)
        except InvalidImageError:
            return []
        faces = self._analyzer.detect_faces(image)
        return self._analyzer.embed_enrollment_templates(image, faces[0]) if faces else []


def photo_hash(photo: bytes) -> str:
    return hashlib.sha256(photo).hexdigest()[:8]


@pytest.fixture
def gallery_source() -> FakeGallerySource:
    """Event 1 has one registrant with a photo, 'Red Person' (u1)."""
    return FakeGallerySource({1: [gallery_person("u1", "red")]})


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    # Continuous detection: most tests feed a frame or two and expect it identified right away.
    return Settings(
        dataset_dir=tmp_path / "faces",
        model_dir=tmp_path / "weights",  # never the real weights: tests write fake files here
        backend_event_id=1,
        video_autostart=False,
        match_threshold=0.9,
        detection_mode="continuous",
        _env_file=None,
    )


@pytest.fixture
def face_analyzer() -> FaceAnalyzer:
    return FaceAnalyzer(FakeDetector(), FakeEmbedder(), min_face_size_pixels=10)


@pytest.fixture
def container(
    settings: Settings, face_analyzer: FaceAnalyzer, gallery_source: FakeGallerySource
) -> ServiceContainer:
    return wire_services(
        settings, face_analyzer, face_analyzer, gallery_source, execution_providers=("CPUExecutionProvider",)
    )
