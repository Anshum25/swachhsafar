import asyncio
import hashlib
import io
import logging
import re
import tempfile
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import timedelta

import filetype
from sqlalchemy.orm import Session

from app.config import get_settings
from app.errors import BusinessRuleViolation, Conflict, Forbidden, NotFound, ServiceUnavailable
from app.models import Journey, MediaKind, MediaObject, MediaStatus, Train
from app.providers.storage import StorageBackend
from app.schemas.media import MediaInit
from app.security.principal import Principal
from app.services import photo_size
from app.services.common import audit
from app.timeutil import utcnow

MB = 1024 * 1024
log = logging.getLogger(__name__)
_IMAGES = {"image/jpeg", "image/png", "image/webp"}


@dataclass(frozen=True)
class MediaRule:
    types: frozenset[str]
    max_bytes: int
    read_permission: str


RULES: dict[MediaKind, MediaRule] = {
    MediaKind.ATTENDANCE_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "attendance.read"),
    MediaKind.INSPECTION_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "inspections.read"),
    MediaKind.INSPECTION_VIDEO: MediaRule(frozenset({"video/mp4", "video/3gpp", "video/webm", "video/quicktime"}), 100 * MB, "inspections.read"),
    MediaKind.FEEDBACK_VOICE: MediaRule(
        frozenset({"audio/mpeg", "audio/mp4", "audio/m4a", "audio/aac", "audio/ogg", "audio/x-wav", "audio/wav", "video/webm", "video/mp4"}),
        10 * MB, "feedback.read"),
    MediaKind.COMPLAINT_ATTACHMENT: MediaRule(frozenset(_IMAGES | {"application/pdf"}), 15 * MB, "complaints.read"),
    MediaKind.KYC_DOCUMENT: MediaRule(frozenset(_IMAGES | {"application/pdf"}), 10 * MB, "users.kyc.read"),
    # Station activities: one kind per activity, so each photo is read under its own activity's permission.
    MediaKind.GARBAGE_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "garbage.read"),
    MediaKind.WATERING_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "watering.read"),
    MediaKind.EMPLOYEE_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "employee_attendance.read"),
    # Also readable by whoever reads the reports it is printed in (PROFILE_PHOTO_READERS).
    MediaKind.PROFILE_PHOTO: MediaRule(frozenset(_IMAGES), 8 * MB, "users.read"),
}

# An employee's photo is printed beside their name in the attendance summary, so it is readable by whoever may
# view the employee or read that report, in any station the employee works in.
PROFILE_PHOTO_READERS = ("users.read", "reports.attendance_summary", "reports.journey_full")


def may_read(db: Session, p: Principal, media: MediaObject) -> bool:
    if media.owner_id == p.id:
        return True
    if media.kind == MediaKind.PROFILE_PHOTO:
        from sqlalchemy import select

        from app.models import User

        user = db.scalar(select(User).where(User.photo_media_id == media.id))
        if user is not None and user.id == p.id:
            return True
        # A photo since replaced is no longer anyone's: it stays readable in the division it was uploaded to.
        divisions = user.division_ids if user is not None else [media.division_id]
        return any(p.has(code, d) for code in PROFILE_PHOTO_READERS for d in divisions)
    return p.has(RULES[media.kind].read_permission, media.division_id)


def _family(mime: str) -> str:
    return "audio" if mime in {"video/webm", "video/mp4"} else mime.split("/")[0]


def init_upload(db: Session, p: Principal, body: MediaInit) -> MediaObject:
    p.require("media.upload", body.division_id)
    rule = RULES[body.kind]
    if body.size_bytes > rule.max_bytes:
        raise BusinessRuleViolation(f"File exceeds {rule.max_bytes // MB} MB limit for {body.kind.value}", code="file_too_large")
    if body.content_type not in rule.types:
        raise BusinessRuleViolation(f"Content type {body.content_type} not allowed for {body.kind.value}", code="file_type_rejected")
    if body.journey_id is not None:
        journey = db.get(Journey, body.journey_id)
        if journey is None or journey.division_id != body.division_id:
            raise BusinessRuleViolation("Journey not found in this division", code="journey_mismatch")
    existing = db.get(MediaObject, body.id)
    if existing is not None:
        if (existing.owner_id, existing.sha256, existing.kind, existing.division_id) != (p.id, body.sha256, body.kind, body.division_id):
            raise Conflict("Media id already used for a different file", code="idempotency_mismatch")
        if existing.journey_id is None and body.journey_id is not None and existing.status != MediaStatus.UPLOADED:
            existing.journey_id = body.journey_id  # registered by an older client; not stored yet, so it can still be filed
            db.commit()
        return existing
    media = MediaObject(id=body.id, division_id=body.division_id, owner_id=p.id, kind=body.kind, journey_id=body.journey_id,
                        declared_content_type=body.content_type, declared_size_bytes=body.size_bytes, sha256=body.sha256)
    db.add(media)
    db.commit()
    return media


async def receive_content(db: Session, p: Principal, storage: StorageBackend, media_id: uuid.UUID,
                          chunks: AsyncIterator[bytes]) -> MediaObject:
    media = db.get(MediaObject, media_id)
    if media is None or media.owner_id != p.id:
        raise NotFound("Media not found")
    if media.status == MediaStatus.UPLOADED:
        return media  # idempotent retry after a lost acknowledgement
    rule = RULES[media.kind]
    limit = min(rule.max_bytes, media.declared_size_bytes)
    digest = hashlib.sha256()
    size = 0
    with tempfile.SpooledTemporaryFile(max_size=4 * MB) as buf:
        async for chunk in chunks:
            size += len(chunk)
            if size > limit:
                return _reject(db, media, "File larger than declared size or kind limit")
            digest.update(chunk)
            buf.write(chunk)
        if size != media.declared_size_bytes:
            return _reject(db, media, "Size does not match declared size")
        if digest.hexdigest() != media.sha256:
            return _reject(db, media, "Checksum mismatch")
        buf.seek(0)
        kind = filetype.guess(buf.read(8192))
        detected = kind.mime if kind else None
        if detected not in rule.types or _family(detected) != _family(media.declared_content_type):
            return _reject(db, media, f"File content is not an allowed type (detected {detected or 'unknown'})")
        body, extension = buf, kind.extension
        if media.kind in photo_size.PHOTO_KINDS and size > photo_size.max_bytes():
            # An older app's 100+ KB photo: kept at the same size and format, at a lower quality, within the limit.
            # The sha256 stays the one the phone declared, so a retry of this upload still matches (init_upload).
            buf.seek(0)
            try:
                small, detected, extension = await asyncio.to_thread(photo_size.fit, buf.read(), photo_size.max_bytes(), detected)
                body, size = io.BytesIO(small), len(small)
            except Exception:
                log.warning("media %s: photo could not be re-encoded, stored as sent", media.id, exc_info=True)
        now = utcnow()
        path = storage_path(db, media, now, extension)
        try:
            storage.put(path, body, detected)
        except Exception as exc:  # disk full, permissions, bucket missing: the device keeps the file and retries
            log.exception("storing media %s at %s failed", media.id, path)
            raise ServiceUnavailable("Media storage is unavailable; the upload will be retried", code="storage_unavailable") from exc
    media.storage_path = path
    media.content_type = detected
    media.size_bytes = size
    media.status = MediaStatus.UPLOADED
    media.rejection_reason = None
    media.uploaded_at = now
    db.commit()
    return media


_UNSAFE = re.compile(r"[^A-Za-z0-9-]+")


def storage_path(db: Session, media: MediaObject, now, extension: str) -> str:
    """Month-wise, then journey-wise:
        journeys/<yyyy>/<mm>/<journey date>_<train no>_<journey id>/<kind>/<media id>.<ext>
    The year and month are the journey's date, so a journey that runs past the end of a month keeps all its
    files in one folder. Files without a journey (KYC, complaints not tied to a journey):
    other/<kind>/<yyyy>/<mm>/<media id>.<ext>. The ids keep every path unique; the rest only makes folders
    readable. Files stored before this layout stay where they are (every file is read by the path recorded
    with it) until `file-media-by-journey` moves them."""
    journey = db.get(Journey, media.journey_id) if media.journey_id else None
    if journey is None:
        return f"other/{media.kind.value}/{now:%Y/%m}/{media.id}.{extension}"
    train = db.get(Train, journey.train_id)
    train_no = _UNSAFE.sub("-", train.train_no).strip("-") if train else "train"
    d = journey.journey_date
    return f"journeys/{d:%Y}/{d:%m}/{d:%Y-%m-%d}_{train_no or 'train'}_{journey.id}/{media.kind.value}/{media.id}.{extension}"


def _reject(db: Session, media: MediaObject, reason: str) -> MediaObject:
    # A rejected upload may be retried with corrected bytes for the same id.
    media.status = MediaStatus.REJECTED
    media.rejection_reason = reason
    db.commit()
    raise BusinessRuleViolation(reason, code="media_rejected")


def claim(db: Session, media_id: uuid.UUID | None, kind: MediaKind, division_id: uuid.UUID, uploader_id: uuid.UUID,
          *, required: bool, label: str) -> uuid.UUID | None:
    """Validate that a record may reference this media. Upload must be complete before acknowledgement."""
    if media_id is None:
        if required:
            raise BusinessRuleViolation(f"{label} is required", code="media_required")
        return None
    media = db.get(MediaObject, media_id)
    if media is None or media.owner_id != uploader_id:
        raise BusinessRuleViolation(f"{label} not found", code="media_not_found")
    if media.kind != kind or media.division_id != division_id:
        raise BusinessRuleViolation(f"{label} has the wrong kind or division", code="media_mismatch")
    if media.status != MediaStatus.UPLOADED:
        raise Conflict(f"{label} upload is not complete", code="media_pending")
    return media.id


def authorize_read(db: Session, p: Principal, media_id: uuid.UUID) -> MediaObject:
    media = db.get(MediaObject, media_id)
    if media is None or media.status != MediaStatus.UPLOADED:
        raise NotFound("Media not found")
    if not may_read(db, p, media):
        raise Forbidden("Not allowed to access this media", code="permission_denied")
    if media.kind == MediaKind.KYC_DOCUMENT:
        audit(db, actor_id=p.id, action="media.kyc.read", entity=media, division_id=media.division_id)
        db.commit()
    return media


def download_link(storage: StorageBackend, media: MediaObject) -> tuple[str, object]:
    if storage.serves_directly:
        return f"/api/v1/media/{media.id}/file", None
    ttl = timedelta(seconds=get_settings().media_url_ttl_seconds)
    return storage.signed_url(media.storage_path, ttl), utcnow() + ttl


def _journey_of_record(db: Session, media_id: uuid.UUID) -> uuid.UUID | None:
    """Journey of the record that references this file (attendance, inspection, voice note, complaint)."""
    from sqlalchemy import or_, select

    from app.models import Attendance, Complaint, ComplaintAttachment, Inspection, PassengerFeedback, StationActivityPhoto, StationActivityRecord

    for stmt in (
        select(Attendance.journey_id).where(Attendance.photo_media_id == media_id),
        select(Inspection.journey_id).where(or_(Inspection.photo_media_id == media_id, Inspection.video_media_id == media_id)),
        select(PassengerFeedback.journey_id).where(PassengerFeedback.voice_media_id == media_id),
        select(Complaint.journey_id).join(ComplaintAttachment, ComplaintAttachment.complaint_id == Complaint.id)
        .where(ComplaintAttachment.media_id == media_id),
        select(StationActivityRecord.journey_id).join(StationActivityPhoto, StationActivityPhoto.record_id == StationActivityRecord.id)
        .where(StationActivityPhoto.media_id == media_id),
    ):
        journey_id = db.scalar(stmt)
        if journey_id is not None:
            return journey_id
    return None


def file_by_journey(db: Session, root: str, *, dry_run: bool = False) -> list[tuple[str, str]]:
    """Puts every uploaded journey file where storage_path() would put it today:
      - files kept under other/ (sent by an app version that did not declare the journey), taking the journey
        from the record that uses the file;
      - files in the earlier flat layout journeys/<date>_<train>_<id>/..., into journeys/<yyyy>/<mm>/....
    Local storage only. Crash-safe and safe while the app is in use: hard-link at the new path, commit the new
    path, then remove the old name, so the database always points at an existing file and every file stays
    readable throughout; re-running is harmless. Old journey folders left empty are removed."""
    import os
    from pathlib import Path

    from sqlalchemy import or_, select

    base = Path(root).resolve()
    moved = []
    ids = db.scalars(select(MediaObject.id).where(
        MediaObject.status == MediaStatus.UPLOADED,
        or_(MediaObject.storage_path.like("other/%"), MediaObject.storage_path.like("journeys/%")))).all()
    db.rollback()
    emptied: set[Path] = set()
    for media_id in ids:
        # Locked while it moves: the place-name restamp (services/places.py) rewrites a photo in place under
        # the same lock, so it never writes to a name this is about to remove.
        media = db.get(MediaObject, media_id, with_for_update=True, populate_existing=True)
        if media is None or media.status != MediaStatus.UPLOADED or not media.storage_path:
            db.rollback()
            continue
        journey_id = media.journey_id or _journey_of_record(db, media.id)
        if journey_id is None:
            db.rollback()
            continue
        old = media.storage_path
        media.journey_id = journey_id
        new = storage_path(db, media, media.uploaded_at or utcnow(), old.rsplit(".", 1)[-1])
        if new == old:
            db.rollback()
            continue
        if dry_run:
            db.rollback()
            moved.append((old, new))
            continue
        src, dst = base / old, base / new
        if base not in dst.resolve().parents or not src.is_file():
            db.rollback()
            log.warning("media %s: %s missing or unsafe target, skipped", media.id, old)
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        if not dst.exists():
            os.link(src, dst)
        media.storage_path = new
        db.commit()
        try:
            src.unlink(missing_ok=True)
        except OSError:  # Windows: being read right now. The file is already at its new name; this one is spare.
            log.warning("media %s: moved to %s, old name %s still in use and left behind", media.id, new, old)
        emptied.add(src.parent)
        moved.append((old, new))
    _remove_empty_dirs(base, emptied)
    return moved


def _remove_empty_dirs(base, dirs) -> None:
    """Removes each directory left empty, and its parents up to (not including) journeys/ or other/."""
    for d in sorted(dirs, key=lambda x: len(x.parts), reverse=True):
        while d != base and d.parent != base and base in d.parents:
            try:
                d.rmdir()  # only succeeds when empty
            except OSError:
                break
            d = d.parent
