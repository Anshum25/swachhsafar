import re
from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    database_url: str

    # Firebase is used only by the optional STORAGE_BACKEND=firebase and by `app.cli import-firebase-passwords`
    # (the one-off move of passwords off Firebase Authentication). Sign-in itself never contacts Firebase.
    firebase_project_id: str | None = None
    firebase_credentials_file: str | None = None
    firebase_storage_bucket: str | None = None

    storage_backend: Literal["firebase", "local"] = "local"
    local_media_dir: str = "./var/media"
    # Largest attendance, inspection, selfie and station photo kept, in KB: a bigger upload is re-encoded to fit
    # before it is stored (app/services/photo_size.py). The app writes photos within it already.
    photo_max_kb: int = Field(default=50, ge=10)

    otp_pepper: SecretStr
    otp_ttl_seconds: int = 300
    otp_max_attempts: int = 5
    otp_resend_cooldown_seconds: int = 60
    otp_max_sends: int = 3
    # Testing aid for live PNR trials: a fixed 6-digit code that passenger-feedback OTP verification also
    # accepts. Unset = off. While SMS_PROVIDER=disabled and this is set, "Send OTP" skips the SMS and the
    # collector types this code. Every use is audited (via="master_otp"). Remove it after the trial.
    feedback_master_otp: SecretStr | None = None

    cors_origins: list[str] = []

    # SMS gateway for OTPs. "msg91": MSG91 Flow API (DLT template mapped in the MSG91 panel; needs SMS_API_KEY =
    # authkey and SMS_LOGIN_TEMPLATE_ID = the MSG91 flow/template id). "http": generic JSON gateway (SMS_API_URL).
    # "alots": alots.in SMS panel (DLT "Template" request; needs SMS_USERNAME, SMS_API_KEY, SMS_SENDER_ID and
    # SMS_TEMPLATE_ID / SMS_LOGIN_TEMPLATE_ID = DLT template ids whose one variable is the OTP).
    # "disabled": no SMS; OTP sign-in answers "unavailable" (never a pretend success).
    sms_provider: Literal["disabled", "http", "msg91", "alots"] = "disabled"
    sms_username: str | None = None  # alots.in panel username
    sms_route: str = "OTP"  # alots.in route
    sms_otp_variable: str = "otp"  # name of the OTP variable in the gateway template (MSG91)
    sms_dlt_entity_id: str | None = None  # Principal Entity ID (DLT), sent where the gateway takes it
    sms_api_url: str | None = None
    sms_api_key: SecretStr | None = None
    sms_sender_id: str | None = None
    sms_template_id: str | None = None
    sms_login_template_id: str | None = None  # DLT template of the sign-in OTP message

    # PNR verification. "railradar": RailRadar's PNR JSON (app/providers/railradar_pnr.py) with RapidAPI as the
    # fallback when PNR_API_* are set; "rapidapi": RapidAPI only; "disabled": feedback stays pending.
    pnr_provider: Literal["disabled", "rapidapi", "railradar"] = "disabled"
    # RapidAPI "IRCTC Indian Railway PNR Status" -- the API the old PHP app's live PNR check used and the one
    # parse_rapidapi_pnr reads. Only PNR_API_KEY has to be set; another RapidAPI PNR API answers in another
    # shape and would not parse.
    pnr_api_url: str | None = "https://irctc-indian-railway-pnr-status.p.rapidapi.com/getPNRStatus/"
    pnr_api_host: str | None = "irctc-indian-railway-pnr-status.p.rapidapi.com"
    pnr_api_key: SecretStr | None = None
    # RailRadar PNR: the reference of the written permission from RailRadar (required for PNR_PROVIDER=railradar),
    # "http" (direct JSON request) or "browser" (headless Chromium via Playwright, the pnrfetch portal method),
    # and the minimum spacing between lookups.
    railradar_pnr_authorization: str | None = None
    railradar_pnr_transport: Literal["http", "browser"] = "http"
    railradar_pnr_min_interval_seconds: float = 2.0
    railradar_pnr_browser_channel: str | None = None  # "chrome" / "msedge" to use an installed browser
    # Stored PNR answers (pnr_lookups), so the same PNR is not fetched again: a charted ticket is final until
    # the journey is over; an uncharted one is re-checked after a few hours; "not found" after a few minutes.
    pnr_cache_enabled: bool = True
    pnr_cache_uncharted_minutes: int = 180
    pnr_cache_not_found_minutes: int = 15
    pnr_cache_days_after_journey: int = 2

    # RailRadar station timetables for client setup (app/providers/railradar.py), used under the operator's
    # written permission from RailRadar. On by default; RAILRADAR_ENABLED=false turns the train list off.
    railradar_enabled: bool = True
    railradar_base_url: str = "https://railradar.in"

    # Reverse geocoding: coordinates -> a street address, stamped on attendance and inspection photos.
    # "auto"/"osm" (the default): OpenStreetMap's Nominatim (no key, at most one lookup a second), falling back
    # to Photon (komoot, no key) when Nominatim is busy or down. "nominatim" / "photon" use only that one;
    # "disabled" shows coordinates only and sends nothing out.
    # Google geocoding is switched off for now (billing overdue): "google" is accepted but behaves as "auto",
    # and GEOCODE_API_KEY is ignored (see app/providers/external.py to switch it back on).
    geocode_provider: Literal["auto", "disabled", "google", "osm", "nominatim", "photon"] = "auto"
    # Nominatim's usage policy asks every client to name itself; no personal contact is sent.
    osm_geocode_url: str = "https://nominatim.openstreetmap.org/reverse"
    photon_geocode_url: str = "https://photon.komoot.io/reverse"
    osm_user_agent: str = "SwachhSafar/2.0 (railway on-board services inspection)"
    geocode_api_key: SecretStr | None = None  # Google only: unused while Google is off
    geocode_region: str = "IN"  # biases results to India (Google `region`)

    external_timeout_seconds: float = 15.0
    # Station activities (garbage, watering): a record taken farther than this many metres from the station's
    # known location (app/data/station_locations.json) is flagged "far_from_station" in reports. Never refused.
    # Unset or 0 = off (the default).
    station_geofence_m: int | None = None
    media_url_ttl_seconds: int = 600

    # ---- sign-in (backend-owned, PostgreSQL only; see app/services/auth.py) ---------------------------
    # HMAC key for CAPTCHA challenges; derived from OTP_PEPPER when not set.
    captcha_hmac_key: SecretStr | None = None
    captcha_max_number: int = 150_000  # proof-of-work difficulty (about 0.3-1 s on a mid-range phone)
    captcha_ttl_seconds: int = 600
    login_max_failures: int = 5         # per account or mobile within the window, then locked for the window
    login_failure_window_seconds: int = 900
    session_idle_days: int = 30         # a session unused this long is refused (offline use is bounded by policy)
    # Passwords sent encrypted (app/security/transport.py). The key is derived from this secret, or from
    # OTP_PEPPER when unset. REQUIRED refuses a plain password: turn it on once every installed app is updated.
    password_transport_secret: SecretStr | None = None
    password_transport_ttl_seconds: int = 300
    password_transport_required: bool = False

    # ---- over-the-air web bundle releases (app/services/releases.py) ---------------------------------
    # Shared secret the CI pipeline sends as X-Release-Token to publish a bundle and to point a channel at
    # it. Unset means publishing is closed: the endpoints answer "not configured" rather than running open.
    release_publish_token: SecretStr | None = None
    web_bundle_max_bytes: int = 60 * 1024 * 1024          # the zip; a current build is about 6 MB
    web_bundle_max_unpacked_bytes: int = 200 * 1024 * 1024  # what it may expand to on the phone

    # ---- network risk (VPN / proxy) ------------------------------------------------------------------
    # "cidr": a local file of CIDR ranges (one per line) known to be VPN/proxy/hosting; "http": a JSON IP
    # reputation API (GET {url}/{ip} with a bearer key returning {"vpn": bool, "proxy": bool, "hosting": bool}).
    vpn_provider: Literal["disabled", "cidr", "http"] = "disabled"
    vpn_cidr_file: str | None = None
    vpn_api_url: str | None = None
    vpn_api_key: SecretStr | None = None
    # Number of trusted reverse proxies (nginx, Cloudflare) in front of the app, for the client IP.
    trusted_proxy_hops: int = 1

    @field_validator("otp_pepper")
    @classmethod
    def _pepper_strength(cls, v: SecretStr) -> SecretStr:
        raw = v.get_secret_value()
        if len(raw) < 32 or raw == "CHANGE_ME":
            raise ValueError("OTP_PEPPER must be a random secret of at least 32 characters")
        return v

    @field_validator("pnr_provider", mode="before")
    @classmethod
    def _pnr_provider_alias(cls, v):
        # "enabled" / "on" / "true" read as railradar (RailRadar first, RapidAPI fallback; RapidAPI alone when
        # RAILRADAR_PNR_AUTHORIZATION is unset), so a hand-edited env file does not stop the API from starting.
        if isinstance(v, str) and v.strip().lower() in {"enabled", "enable", "on", "true", "yes", "1"}:
            return "railradar"
        return v.strip().lower() if isinstance(v, str) else v

    @field_validator("release_publish_token", "password_transport_secret", mode="before")
    @classmethod
    def _blank_release_token_is_unset(cls, v):
        # `RELEASE_PUBLISH_TOKEN=` (as in .env.example) must read as "not configured" (503), not as a
        # configured empty secret that answers 401 and hides the misconfiguration.
        if v is None or (isinstance(v, str) and not v.strip()):
            return None
        if isinstance(v, SecretStr) and not v.get_secret_value().strip():
            return None
        return v

    @field_validator("feedback_master_otp")
    @classmethod
    def _master_otp_format(cls, v: SecretStr | None) -> SecretStr | None:
        if v is None or not v.get_secret_value():
            return None
        if not re.fullmatch(r"[0-9]{6}", v.get_secret_value()):
            raise ValueError("FEEDBACK_MASTER_OTP must be exactly 6 digits")
        return v

    # Local disk is allowed in production (single-server deployment) only with an explicit absolute
    # LOCAL_MEDIA_DIR, so files never land in a directory relative to wherever the process started.
    @field_validator("local_media_dir")
    @classmethod
    def _absolute_media_dir_in_prod(cls, v, info):
        if info.data.get("environment") == "production" and info.data.get("storage_backend") == "local" and not v.startswith("/"):
            raise ValueError("LOCAL_MEDIA_DIR must be an absolute path when STORAGE_BACKEND=local in production")
        return v


@lru_cache
def get_settings() -> Settings:
    return Settings()
