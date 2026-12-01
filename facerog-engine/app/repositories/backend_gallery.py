"""Registrants' faces from the Event Registration API: the engine's only source of known faces.

The backend owns enrollment (members and guests upload their photo when they register) and saves
each face's ArcFace templates when the face is saved. The engine loads an event's gallery from
those templates (only the people changed since its last load) and fetches a photo, for the TV,
only when it is new or changed.
"""

import base64
import binascii
import logging
from dataclasses import dataclass
from typing import Protocol
from urllib.parse import quote

import httpx
import numpy as np

from app.core.exceptions import (
    BackendNotConfiguredError,
    BackendUnavailableError,
    GalleryEventNotFoundError,
)
from app.ml.embedder import Embedding

logger = logging.getLogger(__name__)

KEY_HEADER = "X-Face-Engine-Key"


@dataclass(frozen=True)
class GalleryPerson:
    """One registrant. person_id is issued by the backend: "u{userId}" or "g{registration token}"."""

    person_id: str
    name: str
    photo: bytes
    photo_media_type: str
    photo_hash: str = ""


@dataclass(frozen=True)
class TemplatePerson:
    """One registrant's saved enrollment templates. photo_hash changes whenever the photo does."""

    person_id: str
    name: str
    photo_hash: str
    embedding_model: str
    templates: list[Embedding]


@dataclass(frozen=True)
class EventTemplates:
    """people: changed since the `since` asked for (everyone without it). not_ready: a face but no
    templates yet. current: everyone in the event now; anyone else leaves the gallery."""

    generated_at: str
    people: list[TemplatePerson]
    not_ready: list[str]
    current: set[str]


class GallerySource(Protocol):
    def fetch_templates(self, event_id: int, since: str | None) -> EventTemplates: ...

    def fetch_photo(self, event_id: int, person_id: str) -> tuple[bytes, str]: ...

    def fetch_finished_events(self, event_ids: set[int]) -> set[int]: ...


class BackendGalleryClient:
    """Calls {base_url}/api/face-engine/... with the shared engine key."""

    def __init__(self, base_url: str, api_key: str, timeout_seconds: float) -> None:
        self._base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._timeout_seconds = timeout_seconds

    def fetch_people(self, event_id: int) -> list[GalleryPerson]:
        """Every registrant with their photo (the old way to load a gallery; no longer used)."""
        response = self._get_event(event_id, "gallery")
        return [person for item in response.json() if (person := _parse_person(item)) is not None]

    def fetch_templates(self, event_id: int, since: str | None) -> EventTemplates:
        response = self._get_event(event_id, "templates", {"since": since} if since else None)
        try:
            body = response.json()
            return EventTemplates(
                generated_at=str(body["generatedAt"]),
                people=[p for item in body.get("people") or [] if (p := _parse_template_person(item))],
                not_ready=[str(pid) for pid in body.get("notReady") or []],
                current={str(pid) for pid in body["current"]},
            )
        except (ValueError, TypeError, KeyError) as err:
            raise BackendUnavailableError(f"Unexpected answer from the backend: {err}") from err

    def fetch_photo(self, event_id: int, person_id: str) -> tuple[bytes, str]:
        response = self._get_event(event_id, f"people/{quote(person_id, safe='')}/photo")
        media_type = response.headers.get("content-type", "").split(";")[0].strip()
        if not response.content or not media_type.startswith("image/"):
            raise BackendUnavailableError(f"The backend sent no photo for {person_id}.")
        return response.content, media_type

    def _get_event(self, event_id: int, path: str, params: dict | None = None) -> httpx.Response:
        if not self._base_url or not self._api_key:
            raise BackendNotConfiguredError()
        url = f"{self._base_url}/api/face-engine/events/{event_id}/{path}"
        try:
            response = httpx.get(
                url, params=params, headers={KEY_HEADER: self._api_key}, timeout=self._timeout_seconds
            )
        except httpx.HTTPError as err:
            raise BackendUnavailableError(f"Could not reach the backend: {err}") from err
        if response.status_code == httpx.codes.NOT_FOUND:
            raise GalleryEventNotFoundError(
                f"Event {event_id} was not found, or the backend has no FaceEngine:ApiKey set."
            )
        if response.status_code in (httpx.codes.UNAUTHORIZED, httpx.codes.FORBIDDEN):
            raise BackendUnavailableError("The backend rejected the engine key (FRE_BACKEND_API_KEY).")
        if not response.is_success:
            raise BackendUnavailableError(f"The backend returned HTTP {response.status_code}.")
        return response

    def fetch_finished_events(self, event_ids: set[int]) -> set[int]:
        """Which of these events are over. Anything but a clear answer raises, so nothing gets deleted."""
        if not self._base_url or not self._api_key:
            raise BackendNotConfiguredError()
        url = f"{self._base_url}/api/face-engine/events/finished"
        try:
            response = httpx.get(
                url,
                params={"ids": sorted(event_ids)},
                headers={KEY_HEADER: self._api_key},
                timeout=self._timeout_seconds,
            )
        except httpx.HTTPError as err:
            raise BackendUnavailableError(f"Could not reach the backend: {err}") from err
        if not response.is_success:
            raise BackendUnavailableError(f"The backend returned HTTP {response.status_code}.")
        try:
            finished = set(response.json())
        except (ValueError, TypeError) as err:
            raise BackendUnavailableError(f"Unexpected answer from the backend: {err}") from err
        return finished & event_ids


def _parse_person(item: dict) -> GalleryPerson | None:
    person_id, name = item.get("personId"), item.get("name")
    decoded = parse_data_url(item.get("photo") or "")
    if not person_id or decoded is None:
        logger.warning("Skipping registrant %s: no usable photo in the backend response", person_id)
        return None
    photo, media_type = decoded
    return GalleryPerson(person_id=person_id, name=name or "Guest", photo=photo, photo_media_type=media_type)


def _parse_template_person(item: dict) -> TemplatePerson | None:
    person_id = item.get("personId")
    try:
        matrix = np.asarray(item.get("templates"), dtype=np.float32)
    except (ValueError, TypeError):
        matrix = None
    if not person_id or matrix is None or matrix.ndim != 2 or matrix.shape[0] == 0:
        logger.warning("Skipping registrant %s: no usable templates in the backend response", person_id)
        return None
    return TemplatePerson(
        person_id=str(person_id),
        name=item.get("name") or "Guest",
        photo_hash=item.get("photoHash") or "",
        embedding_model=item.get("embeddingModel") or "",
        templates=list(matrix),
    )


def parse_data_url(value: str) -> tuple[bytes, str] | None:
    """'data:image/jpeg;base64,....' -> (bytes, 'image/jpeg'); None for anything else."""
    header, separator, payload = value.partition(",")
    if not separator or not header.startswith("data:image/") or not header.endswith(";base64"):
        return None
    try:
        data = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        return None
    return (data, header[len("data:") : -len(";base64")]) if data else None
