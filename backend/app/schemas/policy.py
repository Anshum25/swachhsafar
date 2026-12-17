from typing import Literal

from pydantic import Field

from app.schemas.common import StrictModel


class PolicySettings(StrictModel):
    """Division operational policy. Defaults are the strict choice; a division relaxes them explicitly."""

    passenger_pnr_required: bool = True
    passenger_otp_required: bool = True
    # "Agree without OTP": the collector may tick that the passenger agrees without the SMS code and type any
    # code instead. The code is kept on the record (temp_otp), never checked, and the feedback counts.
    passenger_otp_agree_allowed: bool = False
    # When true, PNR train must be the main train for the first half of the journey days and the linked
    # train for the second half; when false either train is accepted on any day.
    pnr_train_day_mapping: bool = False
    pnr_coach_match_required: bool = True
    passenger_feedback_per_coach_day: int | None = Field(default=None, ge=1, le=100)
    railway_feedback_limit_per_journey: int = Field(default=2, ge=0, le=50)
    attendance_photo_required: bool = True
    attendance_late_grace_days: int = Field(default=1, ge=0, le=7)
    # Station-wise attendance: is the fix on the stretch of route the attendance is open for (from its
    # station through the next attendance station, services/route_window)? "block" refuses the attendance,
    # "flag" only records it for review. "block" by default: an attendance marked somewhere the train never
    # was is not worth recording. Station locations come from open data, so a stage whose stations have no
    # location checks as "unknown" and is never refused -- missing data cannot lock anyone out, and a
    # division whose trains run where the data is wrong relaxes this to "flag".
    attendance_route_check: Literal["off", "flag", "block"] = "block"
    # How far from the route (and past its first and last station) a fix may be, on top of its accuracy.
    # Decimal, from 0.2: stations a kilometre apart (a metro) need a stretch narrower than 1 km, or the stretches
    # of neighbouring stations overlap and the train never reads as having passed one.
    attendance_route_tolerance_km: float = Field(default=3, ge=0.2, le=25)
    # Hours past a stage's timetabled closing station before it counts as missed: it then locks, and the
    # next stage opens without it. The grace is what keeps a late train from locking its staff out, so it
    # is generous by default; 0 takes the timetable literally.
    attendance_missed_grace_hours: int = Field(default=6, ge=0, le=48)
    # What opens and locks each attendance station. "timetable": a stage is missed once the train's timetabled
    # departure (plus the grace above) has passed, and also once the phone is past it on the route. "position":
    # the clock is ignored -- a station opens when the phone reaches its stretch, stays locked until then, and
    # locks once the train has passed it (needs the route check on). For test routes, and trains that run off
    # their timetable.
    attendance_lock_by: Literal["timetable", "position"] = "timetable"
    # Round trips: does the way back close the way out? On, once the return train leaves (or a return station is
    # marked) a going station not marked -- the destination -- is missed. Off, the two legs are judged apart: a
    # going station stays open to its own time and grace, and the way back does not wait for it. For a train
    # whose timetable changed so that the return leaves before the going one has arrived.
    attendance_return_closes_going: bool = True
    inspection_photo_required: bool = True
    complaint_default_sla_hours: int = Field(default=72, ge=1, le=24 * 60)
    # Face verification of attendance (off by default). The device compares the attendance photo with the
    # employee's registered face descriptors; a distance above the threshold blocks the attendance.
    attendance_face_verification: bool = False
    face_match_threshold: float = Field(default=0.5, ge=0.3, le=0.7)
    # How attendance is marked at each stage: "face" (the live camera), "fingerprint" (the scanner, Android app
    # only) or "both" -- then every stage is marked twice, once by face and once by fingerprint, as two separate
    # records. Each method keeps its own stage order: a face opens the next face, a fingerprint the next
    # fingerprint; one never unlocks the other.
    attendance_methods: Literal["face", "fingerprint", "both"] = "face"
    # Before attendance_methods, a fingerprint was accepted as an alternative to the face within the face
    # record. Kept for records queued by older app versions (services/attendance._method_of); no longer set.
    attendance_fingerprint_verification: bool = False
    # Score at or above which the matcher's answer is taken as the same finger. The score is the
    # percentage of the smaller print whose minutiae line up, and it is only ever produced from at least
    # twelve matched points, so it is not a number that can be lowered far before it stops meaning
    # anything: a lower setting accepts other people. 30 was tried and did exactly that. Registration
    # takes several presses of each finger, which is what lets a genuine finger reach this honestly
    # rather than the threshold being bent down to meet a single impression.
    fingerprint_match_score: int = Field(default=40, ge=30, le=100)

    # ---- device security (enforced by the app; recorded and re-checked by the server where it can) ----
    # Location: a fix must be at most this old and this accurate for location-dependent actions
    # (attendance, inspection, passenger/railway feedback). gps_block_app: also keep the whole app closed
    # until a valid fix exists, and off by default -- a fix good enough for a record is not always there
    # indoors, and holding the entire app behind one only stopped people reading a journey or a report
    # they could perfectly well be shown. What needs a location still refuses without one.
    gps_enforced: bool = True
    gps_block_app: bool = False
    gps_max_age_seconds: int = Field(default=120, ge=10, le=3600)
    gps_max_accuracy_m: int = Field(default=100, ge=5, le=5000)
    gps_timeout_seconds: int = Field(default=20, ge=5, le=120)
    # Consecutive fixes implying a faster speed are flagged as suspicious (trains run below 160 km/h).
    gps_max_speed_kmh: int = Field(default=250, ge=50, le=1000)
    # VPN / proxy: "block" refuses location-dependent actions while one is detected, "warn" records it.
    vpn_policy: Literal["off", "warn", "block"] = "block"
    # How long a device may keep working offline after its last online check of the user's session.
    # Strictly capped at 24 hours maximum.
    offline_session_hours: int = Field(default=24, ge=1, le=24)
    # A head turn as well as the blink, before the face is matched. The blink is not optional and is not
    # configurable: wherever a face is matched, the app watches for one before taking the still, because
    # a photograph of a face -- on paper or on another phone's screen -- does not blink, and without that
    # anyone could be marked present with a picture of them. The blink is passive, so most captures never
    # show a prompt. The head turn costs a few seconds more and also defeats a short recorded video.
    face_liveness_required: bool = False
    # One photograph of a crew, taken and read automatically: the camera waits for a steady frame, takes
    # it, recognises every face it can against the staff still due the stage, and marks those people
    # present without anything being pressed or ticked. Off by default, and the weakest proof the app
    # offers -- no face in a single frame has been watched blinking, so a photograph of a face cannot be
    # ruled out the way a live per-person capture rules it out. Records carry identified_by="group_photo"
    # so they are never counted as live face checks, only the journey supervisor or a reviewer may make
    # them, and a face the model cannot place with confidence is reported rather than guessed at. A
    # division that needs per-person proof leaves this off; marking one person at a time is unaffected.
    attendance_group_photo: bool = False
    # Free text printed at the top of every downloaded report (PDF and Excel), above the report's own
    # title -- typically the office or contractor name, contract number and address. Empty prints none.
    report_header: str | None = Field(default=None, max_length=1000)
