from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.api.dependencies import get_enrollment_service
from app.api.v1.presenters import present_face, present_summary
from app.core.exceptions import FaceNotFoundError
from app.schemas.face import EnrollmentSummaryResponse, FaceListResponse, FaceResponse
from app.services.enrollment_service import EnrollmentService

router = APIRouter(prefix="/faces", tags=["faces"])

EnrollmentDependency = Annotated[EnrollmentService, Depends(get_enrollment_service)]


EventIdQuery = Annotated[int | None, Query(ge=1)]


@router.get("", response_model=FaceListResponse)
def list_faces(service: EnrollmentDependency, event_id: EventIdQuery = None) -> FaceListResponse:
    """The event's enrolled people; omit event_id for the most recently loaded event."""
    faces = [present_face(record) for record in service.list_faces(event_id)]
    return FaceListResponse(
        event_id=event_id if event_id is not None else service.event_id, total=len(faces), faces=faces
    )


@router.post("/reload", response_model=EnrollmentSummaryResponse)
def reload_faces(service: EnrollmentDependency, event_id: EventIdQuery = None) -> EnrollmentSummaryResponse:
    """Load or refresh one event's gallery from the backend (only people changed since the last
    load); other loaded events stay. Omit event_id to refresh every loaded event (the summary is
    the most recently loaded one's)."""
    return present_summary(service.sync_gallery(event_id) if event_id is not None else service.refresh_all())


@router.get("/{person_id}", response_model=FaceResponse)
def get_face(person_id: str, service: EnrollmentDependency, event_id: EventIdQuery = None) -> FaceResponse:
    return present_face(service.get_face(person_id, event_id))


@router.get("/{person_id}/photo")
def get_face_photo(person_id: str, service: EnrollmentDependency, event_id: EventIdQuery = None) -> Response:
    """The picture the person registered with in the backend."""
    record = service.get_face(person_id, event_id)
    if not record.photo:
        raise FaceNotFoundError(f"No photo for '{person_id}' yet.")
    return Response(record.photo, media_type=record.photo_media_type, headers={"Cache-Control": "no-store"})
