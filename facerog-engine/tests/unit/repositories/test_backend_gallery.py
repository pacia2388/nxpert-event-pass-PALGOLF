import base64

import httpx
import pytest

from app.core.exceptions import BackendUnavailableError
from app.repositories.backend_gallery import BackendGalleryClient, parse_data_url


def test_parse_data_url_decodes_image_payload() -> None:
    url = "data:image/jpeg;base64," + base64.b64encode(b"jpeg-bytes").decode()
    assert parse_data_url(url) == (b"jpeg-bytes", "image/jpeg")


def test_parse_data_url_rejects_non_image_and_plain_urls() -> None:
    assert parse_data_url("data:text/plain;base64,aGk=") is None
    assert parse_data_url("https://example.com/photo.jpg") is None
    assert parse_data_url("data:image/png;base64,***") is None


def test_fetch_templates_sends_since_and_parses_the_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []
    body = {
        "generatedAt": "2026-12-01T09:30:00Z",
        "people": [
            {"personId": "u5", "name": "Ana", "photoHash": "3f9a1c2b", "embeddingModel": "w600k_r50",
             "templates": [[1.0, 0.0], [0.0, 1.0]]},
            {"personId": "u6", "name": "Bad", "templates": []},
        ],
        "notReady": ["g6f1c"],
        "current": ["u5", "g6f1c"],
    }

    def fake_get(url, **kwargs):
        calls.append((url, kwargs["params"], kwargs["headers"]))
        return httpx.Response(200, json=body)

    monkeypatch.setattr(httpx, "get", fake_get)
    result = BackendGalleryClient("http://backend", "key", 1.0).fetch_templates(7, "2026-12-01T09:00:00Z")

    assert calls == [(
        "http://backend/api/face-engine/events/7/templates",
        {"since": "2026-12-01T09:00:00Z"},
        {"X-Face-Engine-Key": "key"},
    )]
    [person] = result.people
    assert (person.person_id, person.photo_hash, person.embedding_model) == ("u5", "3f9a1c2b", "w600k_r50")
    assert len(person.templates) == 2
    assert (result.generated_at, result.not_ready, result.current) == (
        "2026-12-01T09:30:00Z", ["g6f1c"], {"u5", "g6f1c"}
    )


def test_fetch_photo_returns_bytes_and_media_type(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        httpx, "get", lambda *_, **__: httpx.Response(200, content=b"jpg", headers={"content-type": "image/jpeg"})
    )

    assert BackendGalleryClient("http://backend", "key", 1.0).fetch_photo(7, "u5") == (b"jpg", "image/jpeg")


def test_finished_events_only_returns_ids_that_were_asked_about(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(httpx, "get", lambda *_, **__: httpx.Response(200, json=[1, 99]))
    client = BackendGalleryClient("http://backend", "key", 1.0)

    assert client.fetch_finished_events({1, 2}) == {1}


@pytest.mark.parametrize("response", [httpx.Response(404), httpx.Response(200, text="not json")])
def test_finished_events_raises_on_anything_but_a_clear_answer(
    monkeypatch: pytest.MonkeyPatch, response: httpx.Response
) -> None:
    monkeypatch.setattr(httpx, "get", lambda *_, **__: response)
    client = BackendGalleryClient("http://backend", "key", 1.0)

    with pytest.raises(BackendUnavailableError):
        client.fetch_finished_events({1})
