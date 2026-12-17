"""Keeps every stored photo within the size limit (settings.photo_max_kb, 50 KB by default).

The app already writes photos under the limit (src/utils/capture.js). This is the server's own guarantee, for app
versions in the field that still send 100-150 KB JPEG selfies and re-stamped photos:

- on upload, a photo over the limit is re-encoded before it is stored (services/media.py receive_content);
- the place re-stamp (services/places.py) writes its result within the limit;
- `python -m app.cli shrink-photos` re-encodes the photos already on disk (shrink_stored below).

Only the quality is lowered: the photo keeps its width and height, and its format (a JPEG stays a JPEG, a WebP
a WebP; a PNG becomes a JPEG), so its path and the place-and-time stamp at its foot stay as they were.
"""

from __future__ import annotations

import io
import logging
import os
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import MediaKind, MediaObject, MediaStatus

log = logging.getLogger(__name__)

# Photos kept to the limit. Complaint attachments and KYC documents are left alone: they may be papers to read.
PHOTO_KINDS = frozenset({MediaKind.ATTENDANCE_PHOTO, MediaKind.INSPECTION_PHOTO, MediaKind.EMPLOYEE_PHOTO,
                         MediaKind.GARBAGE_PHOTO, MediaKind.WATERING_PHOTO, MediaKind.PROFILE_PHOTO})
QUALITY_MAX, QUALITY_MIN = 85, 10
FORMATS = {"image/jpeg": ("JPEG", "jpg"), "image/webp": ("WEBP", "webp"), "image/png": ("JPEG", "jpg")}
MIME = {"JPEG": "image/jpeg", "WEBP": "image/webp"}


def max_bytes() -> int:
    return get_settings().photo_max_kb * 1024


def _encode(img, fmt: str, quality: int) -> bytes:
    out = io.BytesIO()
    extra = {"method": 6} if fmt == "WEBP" else {"optimize": True, "progressive": True}
    img.save(out, fmt, quality=quality, **extra)
    return out.getvalue()


def fit_image(img, limit: int, fmt: str = "JPEG") -> bytes:
    """`img` (a PIL image) as `fmt` at the same width and height, at the highest quality that is at most `limit`
    bytes (a binary search, about 7 encodings); at QUALITY_MIN when even that is bigger."""
    img = img.convert("RGB")
    lo, hi, best = QUALITY_MIN, QUALITY_MAX, None
    while lo <= hi:
        q = (lo + hi) // 2
        data = _encode(img, fmt, q)
        if len(data) <= limit:
            best, lo = data, q + 1
        else:
            hi = q - 1
    return best if best is not None else _encode(img, fmt, QUALITY_MIN)


def fit(data: bytes, limit: int, content_type: str) -> tuple[bytes, str, str]:
    """Photo bytes re-encoded within `limit`: (bytes, content type, file extension). Raises if they cannot be decoded."""
    from PIL import Image, ImageOps

    fmt, ext = FORMATS[content_type]
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(data)))
    return fit_image(img, limit, fmt), MIME[fmt], ext


def shrink_stored(db: Session, root: str, *, dry_run: bool = False) -> dict:
    """Re-encodes the stored photos over the limit, in place (same file, same format). Local storage only. Crash-safe order, as
    media.file_by_journey: write the new file, commit its path, then remove the old one; re-running is harmless.
    The sha256 is left as it was: it names the file the phone sent, so a phone retrying that upload still matches."""
    limit = max_bytes()
    base = Path(root).resolve()
    out = dict(checked=0, shrunk=0, failed=0, bytes_before=0, bytes_after=0)
    ids: list[uuid.UUID] = list(db.scalars(select(MediaObject.id).where(
        MediaObject.status == MediaStatus.UPLOADED, MediaObject.kind.in_(PHOTO_KINDS), MediaObject.storage_path.is_not(None))))
    for media_id in ids:
        media = db.get(MediaObject, media_id)
        src = (base / media.storage_path).resolve()
        if base not in src.parents or not src.is_file():
            continue
        out["checked"] += 1
        size = src.stat().st_size
        if size <= limit:
            continue
        try:
            new, content_type, ext = fit(src.read_bytes(), limit, media.content_type or "image/jpeg")
        except Exception:
            log.warning("media %s: %s could not be read as a picture, left as it is", media.id, media.storage_path)
            out["failed"] += 1
            continue
        if len(new) >= size:
            continue
        out["shrunk"] += 1
        out["bytes_before"] += size
        out["bytes_after"] += len(new)
        if dry_run:
            continue
        new_path = media.storage_path if content_type == media.content_type else media.storage_path.rsplit(".", 1)[0] + "." + ext
        dst = (base / new_path).resolve()
        tmp = dst.with_name(dst.name + ".tmp")
        tmp.write_bytes(new)
        os.replace(tmp, dst)
        media.storage_path, media.content_type, media.size_bytes = new_path, content_type, len(new)
        db.commit()
        if dst != src:
            src.unlink(missing_ok=True)
        db.expunge(media)
    return out
