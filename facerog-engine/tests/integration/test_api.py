import hashlib
from collections.abc import Iterator

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import ServiceContainer
from app.core.config import Settings
from app.main import create_app
from tests.conftest import FakeGallerySource, encode_png, gallery_person, make_face_image


@pytest.fixture
def client(settings: Settings, container: ServiceContainer) -> Iterator[TestClient]:
    app = create_app(settings, container_factory=lambda _: container)
    with TestClient(app) as test_client:
        yield test_client


def test_root_health_returns_200(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_reports_enrolled_people(client: TestClient) -> None:
    body = client.get("/api/v1/health").json()
    assert body["status"] == "ok"
    assert body["gallery_event_id"] == 1
    assert body["enrolled_people"] == 1


def test_recognize_returns_name_and_photo_for_enrolled_face(client: TestClient) -> None:
    response = client.post(
        "/api/v1/recognize", files={"image": ("face.png", encode_png(make_face_image("red")), "image/png")}
    )
    assert response.status_code == 200
    face = response.json()["faces"][0]
    assert face["is_match"] is True
    assert face["person"]["name"] == "Red Person"
    photo = client.get(face["person"]["photo_url"])
    assert photo.status_code == 200
    assert photo.headers["content-type"].startswith("image/")


def test_recognize_unknown_face_has_no_person(client: TestClient) -> None:
    response = client.post(
        "/api/v1/recognize", files={"image": ("face.png", encode_png(make_face_image("blue")), "image/png")}
    )
    face = response.json()["faces"][0]
    assert face["is_match"] is False
    assert face["person"] is None


def test_recognize_rejects_non_image(client: TestClient) -> None:
    response = client.post("/api/v1/recognize", files={"image": ("notes.txt", b"hello", "text/plain")})
    assert response.status_code == 400


def test_reload_switches_gallery_to_another_event(
    client: TestClient, gallery_source: FakeGallerySource
) -> None:
    gallery_source.people_by_event[2] = [gallery_person("u2", "blue"), gallery_person("u1", "red")]

    summary = client.post("/api/v1/faces/reload?event_id=2").json()

    assert (summary["event_id"], summary["person_count"]) == (2, 2)
    body = client.get("/api/v1/faces").json()
    assert body["event_id"] == 2
    assert [face["name"] for face in body["faces"]] == ["Blue Person", "Red Person"]


def test_each_loaded_event_recognizes_only_its_own_people(
    client: TestClient, gallery_source: FakeGallerySource
) -> None:
    gallery_source.people_by_event[2] = [gallery_person("u2", "blue")]
    client.post("/api/v1/faces/reload?event_id=2")

    def match(color_name: str, event_id: int) -> str | None:
        files = {"image": ("face.png", encode_png(make_face_image(color_name)), "image/png")}
        person = client.post(f"/api/v1/recognize?event_id={event_id}", files=files).json()["faces"][0]["person"]
        return person and person["name"]

    assert (match("red", 1), match("blue", 1)) == ("Red Person", None)
    assert (match("red", 2), match("blue", 2)) == (None, "Blue Person")
    assert client.get("/api/v1/faces?event_id=1").json()["faces"][0]["name"] == "Red Person"


def test_recognize_loads_an_event_that_is_not_loaded_yet(
    client: TestClient, gallery_source: FakeGallerySource
) -> None:
    gallery_source.people_by_event[3] = [gallery_person("u3", "green")]
    files = {"image": ("face.png", encode_png(make_face_image("green")), "image/png")}

    face = client.post("/api/v1/recognize?event_id=3", files=files).json()["faces"][0]

    assert face["person"]["name"] == "Green Person"


def test_faces_cannot_be_uploaded(client: TestClient) -> None:
    files = {"image": ("blue.png", encode_png(make_face_image("blue")), "image/png")}
    assert client.post("/api/v1/faces", data={"name": "Blue"}, files=files).status_code == 405
    assert client.delete("/api/v1/faces/u1").status_code == 405


def test_unknown_face_photo_returns_404(client: TestClient) -> None:
    assert client.get("/api/v1/faces/nobody/photo").status_code == 404


def test_tracks_endpoint_when_stream_stopped(client: TestClient) -> None:
    body = client.get("/api/v1/stream/tracks").json()
    assert body["is_running"] is False
    assert body["tracks"] == []


def _frame_upload(color_name: str) -> dict[str, tuple[str, bytes, str]]:
    return {"image": ("frame.png", encode_png(make_face_image(color_name, size=400)), "image/png")}


def test_browser_frame_is_processed_before_the_response(client: TestClient) -> None:
    started = client.post("/api/v1/stream/start", json={"source": "browser"}).json()
    assert started["is_running"] is True
    assert started["is_source_open"] is True
    try:
        body = client.post("/api/v1/stream/frame", files=_frame_upload("red")).json()
        assert body["frame_index"] == 1
        assert body["frame_width"] == 400
        assert body["tracks"][0]["person"]["name"] == "Red Person"
    finally:
        client.post("/api/v1/stream/stop")


def test_tv_stream_on_an_event_checks_in_only_that_events_people(
    client: TestClient, gallery_source: FakeGallerySource
) -> None:
    gallery_source.people_by_event[2] = [gallery_person("u2", "blue")]
    client.get("/api/v1/check-ins")  # the TV's poll turns camera check-ins on
    client.post("/api/v1/stream/start", json={"source": "browser", "event_id": 2})
    try:
        red = client.post("/api/v1/stream/frame", files=_frame_upload("red")).json()
        assert red["tracks"][0]["person"] is None  # registered for event 1 only
        client.post("/api/v1/stream/stop")
        client.post("/api/v1/stream/start", json={"source": "browser", "event_id": 2})
        client.post("/api/v1/stream/frame", files=_frame_upload("blue"))
        body = client.post("/api/v1/stream/frame", files=_frame_upload("blue")).json()
        assert body["tracks"][0]["person"]["name"] == "Blue Person"
    finally:
        client.post("/api/v1/stream/stop")
    queue = client.get("/api/v1/check-ins").json()["check_ins"]
    assert [c["person"]["name"] for c in queue] == ["Blue Person"]


def test_browser_frame_is_refused_while_stopped(client: TestClient) -> None:
    assert client.post("/api/v1/stream/frame", files=_frame_upload("red")).status_code == 503


def test_browser_frame_must_be_an_image(client: TestClient) -> None:
    client.post("/api/v1/stream/start", json={"source": "browser"})
    try:
        files = {"image": ("frame.jpg", b"not an image", "image/jpeg")}
        assert client.post("/api/v1/stream/frame", files=files).status_code == 400
    finally:
        client.post("/api/v1/stream/stop")


def test_dashboard_is_served(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert "Faces in view" in response.text


def test_engine_no_longer_serves_event_templates(client: TestClient) -> None:
    assert client.get("/api/v1/events/1/templates").status_code == 404


def test_offline_model_files_are_listed_and_served(client: TestClient, settings: Settings) -> None:
    settings.backend_api_key = "model-test-key"
    headers = {"X-Face-Engine-Key": settings.backend_api_key}
    settings.model_dir.mkdir(parents=True, exist_ok=True)
    settings.detector_model_path.write_bytes(b"detector")
    settings.embedder_model_path.write_bytes(b"embedder!")

    manifest = client.get("/api/v1/models", headers=headers).json()
    assert {(f["role"], f["size"], f["sha256"]) for f in manifest["files"]} == {
        ("detector", 8, hashlib.sha256(b"detector").hexdigest()),
        ("embedder", 9, hashlib.sha256(b"embedder!").hexdigest()),
    }
    response = client.get(f"/api/v1/models/{settings.embedder_model_file}?v=abc", headers=headers)
    assert response.content == b"embedder!"
    assert response.headers["cache-control"] == "private, max-age=31536000, immutable"
    assert response.headers["etag"] == f'"{hashlib.sha256(b"embedder!").hexdigest()}"'


def test_offline_model_downloads_require_the_server_key(
    client: TestClient, settings: Settings
) -> None:
    paths = ("/api/v1/models", f"/api/v1/models/{settings.detector_model_file}")
    for path in paths:
        assert client.get(path).status_code == 404
    settings.backend_api_key = "model-test-key"
    for path in paths:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"X-Face-Engine-Key": "wrong"}).status_code == 401


def test_only_configured_model_files_are_served(client: TestClient, settings: Settings) -> None:
    settings.backend_api_key = "model-test-key"
    headers = {"X-Face-Engine-Key": settings.backend_api_key}
    assert client.get("/api/v1/models/..%2F..%2F.env", headers=headers).status_code == 404
    assert client.get("/api/v1/models/other.onnx", headers=headers).status_code == 404


def test_embed_returns_normalized_vector_and_threshold(client: TestClient) -> None:
    files = {"image": ("red.png", encode_png(make_face_image("red")), "image/png")}
    body = client.post("/api/v1/embed", files=files).json()
    assert body["embedding_model"]
    assert 0 < body["match_threshold"] <= 1
    assert body["top_k"] == 3
    assert abs(sum(v * v for v in body["embedding"]) - 1) < 1e-3
    assert len(body["templates"]) == 4
    assert all(len(t) == len(body["embedding"]) for t in body["templates"])


def test_embed_without_a_face_returns_422(client: TestClient) -> None:
    blank = encode_png(np.zeros((200, 200, 3), dtype=np.uint8))
    response = client.post("/api/v1/embed", files={"image": ("blank.png", blank, "image/png")})
    assert response.status_code == 422
