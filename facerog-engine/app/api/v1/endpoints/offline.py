"""Model files for offline face check-in in the browser.

The check-in pages run the same detector + ArcFace model in the browser when this engine can't be
reached, so they need the exact files. Templates come from the backend, which saves them.
"""

import hashlib
from functools import lru_cache
from pathlib import Path as FilePath
from typing import Annotated

from fastapi import APIRouter, Depends, Path
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.api.dependencies import get_enrollment_service, get_settings_dependency
from app.core.config import Settings
from app.core.exceptions import EngineError
from app.services.enrollment_service import EnrollmentService

router = APIRouter(tags=["offline"])

SettingsDependency = Annotated[Settings, Depends(get_settings_dependency)]
# The browser asks for /models/{file}?v=<sha256>, so a changed file is a new URL.
MODEL_CACHE_CONTROL = "public, max-age=31536000, immutable"


class ModelFileNotFoundError(EngineError):
    status_code = 404
    default_message = "No such model file."


class ModelFile(BaseModel):
    role: str  # "detector" | "embedder"
    file: str
    size: int
    sha256: str


class ModelManifest(BaseModel):
    embedding_model: str
    files: list[ModelFile]


def _model_paths(settings: Settings) -> dict[str, tuple[str, FilePath]]:
    return {
        settings.detector_model_file: ("detector", settings.detector_model_path),
        settings.embedder_model_file: ("embedder", settings.embedder_model_path),
    }


@lru_cache(maxsize=8)
def _hash_file(path: FilePath, modified_ns: int, size: int) -> str:
    """Hashed once per file version (path, mtime, size): the weights are ~180 MB."""
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def _sha256(path: FilePath) -> str:
    stat = path.stat()
    return _hash_file(path, stat.st_mtime_ns, stat.st_size)


@router.get("/models", response_model=ModelManifest)
def model_manifest(
    settings: SettingsDependency, enrollment: Annotated[EnrollmentService, Depends(get_enrollment_service)]
) -> ModelManifest:
    """Which model files to download, their sizes (progress) and SHA-256 (version)."""
    files = [
        ModelFile(role=role, file=name, size=path.stat().st_size, sha256=_sha256(path))
        for name, (role, path) in _model_paths(settings).items()
        if path.is_file()
    ]
    return ModelManifest(embedding_model=enrollment.embedding_model, files=files)


@router.get("/models/{file}")
def model_file(file: Annotated[str, Path()], settings: SettingsDependency) -> FileResponse:
    # Only the two configured files are served, never an arbitrary path.
    entry = _model_paths(settings).get(file)
    if entry is None or not entry[1].is_file():
        raise ModelFileNotFoundError()
    return FileResponse(
        entry[1],
        media_type="application/octet-stream",
        filename=file,
        headers={"Cache-Control": MODEL_CACHE_CONTROL, "ETag": f'"{_sha256(entry[1])}"'},
    )
