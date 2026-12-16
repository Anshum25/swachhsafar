"""Fills the place name (OpenStreetMap reverse geocode: Nominatim, then Photon) of attendance and inspections synced without one, and re-stamps
their photo.

A photo taken offline is stamped on the phone with its coordinates and "Address pending" (src/utils/capture.js
stampLines). When the phone comes back online it normally looks the address up and re-stamps the photo before
uploading it (src/services/operationsQueue.js withPlaceName). Whatever still reaches the server without an
address -- the lookup timed out or failed during the sync -- is picked up here, by a scheduled job
(`python -m app.cli fill-places`, deploy/systemd/swachhsafar-fill-places.timer):

- the record gets its location_name, so the app and the reports show the place;
- its photo gets a new opaque band at the foot with the address, the coordinates and the capture time,
  covering the old "Address pending" band (same layout as the phone's stamp).

The coordinates stay the evidence; the address is a convenience. A record sent with an address already has
one on its photo (the phone stamps the address it found), so only records without one are touched.
"""

from __future__ import annotations

import hashlib
import io
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Attendance, Inspection, MediaObject, MediaStatus
from app.providers.external import GeocodeProvider, ProviderUnavailable
from app.providers.storage import StorageBackend
from app.services import photo_size
from app.services.common import audit
from app.timeutil import utcnow

log = logging.getLogger(__name__)

IST = timezone(timedelta(hours=5, minutes=30))
# Photos are stamped on the phone since this moment (src/utils/capture.js STAMPED_SINCE); older ones carry no
# band, so they get the place name only and are shown with an on-screen band instead.
STAMPED_SINCE = datetime(2026, 12, 4, 6, 37, tzinfo=timezone.utc)
_PRECISION = 4  # ~11 m, as GET /geo/reverse


def stamp_lines(address: str, lat: float, lon: float, accuracy: float | None, at: datetime) -> list[str]:
    """The phone's stampLines() with an address: [address, "lat, lon ±acc m · 10 Dec 2026, 06:54 pm"]."""
    coords = f"{lat:.5f}, {lon:.5f}" + (f" ±{round(accuracy)} m" if accuracy is not None else "")
    when = at.astimezone(IST).strftime("%d %b %Y, %I:%M %p").replace("AM", "am").replace("PM", "pm")
    return [address, f"{coords} · {when}"]


def _font(size: int):
    from PIL import ImageFont

    for name in ("DejaVuSans-Bold.ttf", "arialbd.ttf", "Arial Bold.ttf", "LiberationSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def restamp(data: bytes, lines: list[str], fmt: str = "JPEG") -> bytes:
    """Draws `lines` in an opaque band across the foot of a photo, sized as the phone's drawStamp(), and writes it
    as `fmt` within the photo size limit (photo_size)."""
    from PIL import Image, ImageDraw

    img = Image.open(io.BytesIO(data)).convert("RGB")
    w, h = img.size
    pad = round(w * 0.025)
    size = max(11, round(w * 0.04))
    gap = round(size * 0.42)
    font = _font(size)
    draw = ImageDraw.Draw(img)
    wrapped: list[str] = []
    for line in lines:
        current = ""
        for word in str(line).split():
            nxt = f"{current} {word}" if current else word
            if current and draw.textlength(nxt, font=font) > w - pad * 2:
                wrapped.append(current)
                current = word
            else:
                current = nxt
        if current:
            wrapped.append(current)
        if len(wrapped) >= 6:
            break
    # At least as tall as the old two-line "Address pending" band, so none of it shows.
    rows = max(len(wrapped), 2)
    band = rows * size + (rows - 1) * gap + pad * 2
    draw.rectangle([0, h - band, w, h], fill=(8, 15, 30))
    for i, line in enumerate(wrapped):
        draw.text((pad, h - band + pad + i * (size + gap)), line, font=font, fill=(255, 255, 255))
    return photo_size.fit_image(img, photo_size.max_bytes(), fmt)


def _restamp_photo(db: Session, storage: StorageBackend, record: Attendance | Inspection, address: str) -> bool:
    # Locked: file-media-by-journey (services/media.py) moves files under the same lock.
    media = (db.get(MediaObject, record.photo_media_id, with_for_update=True, populate_existing=True)
             if record.photo_media_id else None)
    if media is None or media.status != MediaStatus.UPLOADED or not media.storage_path:
        return False
    fmt = {"image/jpeg": "JPEG", "image/webp": "WEBP"}.get(media.content_type or "")
    if fmt is None:
        return False
    at = record.device_timestamp or record.server_timestamp
    if at is None or at < STAMPED_SINCE:
        return False  # never stamped on the phone: nothing to cover
    with storage.open(media.storage_path) as fh:
        data = fh.read()
    new = restamp(data, stamp_lines(address, float(record.latitude), float(record.longitude), record.gps_accuracy_m, at), fmt)
    storage.put(media.storage_path, io.BytesIO(new), media.content_type)
    media.sha256 = hashlib.sha256(new).hexdigest()
    media.size_bytes = len(new)
    return True


# Records whose place is filled here: attendance first (the office reads it daily), then inspections.
KINDS = ((Attendance, "attendance"), (Inspection, "inspection"))


def fill_places(db: Session, geocoder: GeocodeProvider, storage: StorageBackend, *, limit: int = 100,
                days: int = 7) -> dict:
    """Attendance and inspections of the last `days` days with coordinates and no place name, newest first, at most
    `limit` in all. Stops at a geocoding outage (the next run resumes). Returns counts."""
    out = dict(checked=0, filled=0, restamped=0, not_found=0, remaining=0, stopped=None, disabled=False)
    if not getattr(geocoder, "enabled", True):
        out["disabled"] = True
        return out
    since = utcnow() - timedelta(days=days)
    answers: dict[tuple[float, float], str | None] = {}
    lookup = getattr(geocoder, "reverse_waiting", geocoder.reverse)  # OpenStreetMap: wait its one-second turn
    for model, kind in KINDS:
        pending = (model.location_name.is_(None), model.latitude.is_not(None),
                   model.longitude.is_not(None), model.server_timestamp >= since)
        left = limit - out["checked"]
        rows = db.scalars(select(model).where(*pending)
                          .order_by(model.server_timestamp.desc()).limit(left)).all() if left > 0 and not out["stopped"] else []
        not_found = 0
        for record in rows:
            key = (round(float(record.latitude), _PRECISION), round(float(record.longitude), _PRECISION))
            try:
                if key not in answers:
                    answers[key] = lookup(*key)
            except ProviderUnavailable as exc:
                out["stopped"] = str(exc)[:200]
                break
            out["checked"] += 1
            address = (answers[key] or "").strip()[:300]
            if not address:
                not_found += 1
                continue
            record.location_name = address
            try:
                stamped = _restamp_photo(db, storage, record, address)
            except Exception:  # a photo that cannot be read or written keeps its band; the record still gets the name
                log.exception("re-stamping the photo of %s %s failed", kind, record.id)
                stamped = False
            audit(db, actor_id=None, action=f"{kind}.place_filled", entity=record, division_id=record.division_id,
                  changes={"location_name": address, "photo_restamped": stamped})
            db.commit()
            out["filled"] += 1
            out["restamped"] += int(stamped)
        out["not_found"] += not_found
        out["remaining"] += db.scalar(select(func.count()).select_from(model).where(*pending)) - not_found
    return out
