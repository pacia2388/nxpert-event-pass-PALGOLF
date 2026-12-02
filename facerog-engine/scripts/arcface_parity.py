"""Produce private, in-memory fixtures using the face engine's real ONNX pipeline."""

import argparse
import base64
import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.dependencies import build_container
from app.core.config import Settings
from app.ml.matcher import is_match, rank_candidates


def variants(image: np.ndarray) -> list[tuple[str, np.ndarray]]:
    height, width = image.shape[:2]
    rotation = cv2.getRotationMatrix2D((width / 2, height / 2), 10, 1)
    reduced = cv2.resize(image, None, fx=0.6, fy=0.6, interpolation=cv2.INTER_AREA)
    return [
        ("original", image),
        ("mirrored", cv2.flip(image, 1)),
        ("dim", cv2.convertScaleAbs(image, alpha=0.55)),
        (
            "tilted",
            cv2.warpAffine(image, rotation, (width, height), borderMode=cv2.BORDER_REPLICATE),
        ),
        (
            "smaller",
            cv2.copyMakeBorder(
                reduced,
                height // 8,
                height // 8,
                width // 8,
                width // 8,
                cv2.BORDER_CONSTANT,
                value=(0, 0, 0),
            ),
        ),
    ]


def read_photo(path: Path) -> np.ndarray:
    image = cv2.imdecode(np.frombuffer(path.read_bytes(), dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise SystemExit(f"Could not read photo: {path.name}")
    return image


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("photos", nargs="+", type=Path)
    args = parser.parse_args()

    settings = Settings(_env_file=None, use_gpu=False)
    service = build_container(settings).recognition_service
    photos = [read_photo(path) for path in args.photos]
    people = []
    for index, photo in enumerate(photos, 1):
        _, templates = service.embed_largest_face(photo)
        person_id = f"fixture-{index}"
        people.append(
            {
                "personId": person_id,
                "name": person_id,
                "templates": [template.tolist() for template in templates],
            }
        )
    gallery = np.asarray(
        [template for person in people for template in person["templates"]], dtype=np.float32
    )
    ids = [person["personId"] for person in people for _ in person["templates"]]

    cases = []
    for index, photo in enumerate(photos, 1):
        for variant, image in variants(photo):
            embedding, _ = service.embed_largest_face(image)
            best = rank_candidates(embedding, gallery, ids, service.top_k)[0]
            matched = is_match(best.similarity, service.match_threshold)
            ok, encoded = cv2.imencode(".png", image)
            if not ok:
                raise SystemExit(f"Could not encode fixture {index} ({variant})")
            cases.append(
                {
                    "label": f"fixture-{index} {variant}",
                    "png": base64.b64encode(encoded).decode("ascii"),
                    "embedding": embedding.tolist(),
                    "match": best.person_id if matched else None,
                    "similarity": best.similarity if matched else None,
                }
            )
    json.dump(
        {
            "gallery": {
                "people": people,
                "matchThreshold": service.match_threshold,
                "topK": service.top_k,
            },
            "cases": cases,
        },
        sys.stdout,
    )


if __name__ == "__main__":
    main()
