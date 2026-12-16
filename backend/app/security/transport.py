"""Passwords travel encrypted from the app to the server, never as readable text in the request.

HTTPS already hides the request from the network. This also keeps the password out of anything that sees the
decrypted request body: the browser's developer tools, a proxy that terminates TLS, a request logged by mistake.

How it works (the older system's "password + md5(random)" padding, done with real encryption):

1.  GET /auth/password-key returns the server's public key (ECDH P-256), a one-time `nonce` (32 random hex
    characters, the length of an md5) and a signed `token` that carries the nonce and its expiry.
2.  The app appends the nonce to the password and encrypts the whole string: an ephemeral ECDH key pair with
    the server's key, HKDF-SHA-256, AES-256-GCM with the token as additional data. It sends
        enc1.<token>.<ephemeral public key>.<iv>.<ciphertext>          (each part base64url)
    in place of the password.
3.  The server decrypts, checks the token's signature and expiry, checks that the plaintext ends with the
    token's nonce, strips it, and marks the nonce used (captcha_uses, in the request's own transaction: every request
    that checks a password commits, a failed sign-in included). A copied request cannot be sent again.

Request schemas take this through `Password` / `NewPassword` (schemas/common.py): the decrypted password is
then checked for length like any other, so services see only the plain password. A plain password is still
accepted unless PASSWORD_TRANSPORT_REQUIRED is set, so app versions from before this change keep working.

The private key is derived from OTP_PEPPER (or PASSWORD_TRANSPORT_SECRET when set), so every worker and every
restart has the same key without another secret to provision."""

import base64
import hashlib
import hmac
import secrets
import time
from datetime import datetime, timezone
from functools import lru_cache

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import get_settings
from app.errors import BusinessRuleViolation

PREFIX = "enc1."
NONCE_HEX = 32  # like md5(rand()): 16 random bytes as hex
HKDF_INFO = b"swachh-safar password transport v1"
_P256_ORDER = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
MAX_ENVELOPE_CHARS = 2048


def _secret() -> bytes:
    s = get_settings()
    raw = s.password_transport_secret or s.otp_pepper
    return raw.get_secret_value().encode()


@lru_cache(maxsize=4)
def _private_key_for(secret: bytes) -> ec.EllipticCurvePrivateKey:
    seed = hmac.new(secret, b"password-transport-key-v1", hashlib.sha512).digest()
    return ec.derive_private_key(int.from_bytes(seed, "big") % (_P256_ORDER - 1) + 1, ec.SECP256R1())


def _private_key() -> ec.EllipticCurvePrivateKey:
    return _private_key_for(_secret())


def _mac_key() -> bytes:
    return hmac.new(_secret(), b"password-transport-token-v1", hashlib.sha256).digest()


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _token_mac(nonce: str, expires: int) -> str:
    return hmac.new(_mac_key(), f"{nonce}|{expires}".encode(), hashlib.sha256).hexdigest()


def public_key() -> str:
    """The server's public key, uncompressed point (65 bytes), base64url."""
    raw = _private_key().public_key().public_bytes(serialization.Encoding.X962,
                                                    serialization.PublicFormat.UncompressedPoint)
    return _b64e(raw)


def issue(now: float | None = None) -> dict:
    ttl = get_settings().password_transport_ttl_seconds
    now = time.time() if now is None else now
    expires = int(now) + ttl
    nonce = secrets.token_hex(NONCE_HEX // 2)
    token = f"{nonce}-{expires}-{_token_mac(nonce, expires)}"
    return {"algorithm": "ECDH-P256+HKDF-SHA256+A256GCM", "public_key": public_key(), "nonce": nonce,
            "token": token, "expires_in": ttl}


def _fail(code: str, message: str):
    raise BusinessRuleViolation(message, code=code)


def _expired():
    _fail("password_key_expired", "The sign-in form expired. Try again.")


def is_sealed(value: object) -> bool:
    return isinstance(value, str) and value.startswith(PREFIX)


def open_sealed(envelope: str, now: float | None = None) -> tuple[str, str, int]:
    """(password, nonce, expires) from an envelope, without marking the nonce used. Raises on anything wrong."""
    if len(envelope) > MAX_ENVELOPE_CHARS:
        _fail("password_envelope_invalid", "The password could not be read. Try again.")
    try:
        token, epk, iv, ct = envelope[len(PREFIX):].split(".")
        nonce, expires_text, mac = token.split("-")
        expires = int(expires_text)
    except ValueError:
        _fail("password_envelope_invalid", "The password could not be read. Try again.")
    if len(nonce) != NONCE_HEX or not hmac.compare_digest(_token_mac(nonce, expires), mac):
        _fail("password_envelope_invalid", "The password could not be read. Try again.")
    if (time.time() if now is None else now) > expires:
        _expired()
    try:
        peer = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), _b64d(epk))
        shared = _private_key().exchange(ec.ECDH(), peer)
        key = HKDF(algorithm=hashes.SHA256(), length=32, salt=token.encode(), info=HKDF_INFO).derive(shared)
        plain = AESGCM(key).decrypt(_b64d(iv), _b64d(ct), token.encode()).decode("utf-8")
    except (ValueError, InvalidTag, UnicodeDecodeError):
        _fail("password_envelope_invalid", "The password could not be read. Try again.")
    # The older system's rule: the last 32 characters are the random padding, the rest is the password.
    if len(plain) <= NONCE_HEX or not hmac.compare_digest(plain[-NONCE_HEX:], nonce):
        _fail("password_envelope_invalid", "The password could not be read. Try again.")
    return plain[:-NONCE_HEX], nonce, expires


def _consume(nonce: str, expires: int) -> None:
    """Marks the nonce used, so the same envelope is refused the second time. In the request's own transaction
    when there is one (on SQLite a second transaction would wait for the request's write lock); otherwise in
    a short transaction of its own."""
    from sqlalchemy import delete
    from sqlalchemy.exc import IntegrityError

    from app.db import get_sessionmaker, request_session
    from app.models import CaptchaUse

    key = hashlib.sha256(f"pwkey:{nonce}".encode()).hexdigest()
    row = CaptchaUse(signature_hash=key, expires_at=datetime.fromtimestamp(expires, timezone.utc))
    db = request_session()
    if db is not None:
        savepoint = db.begin_nested()
        try:
            db.add(row)
            db.flush()
            savepoint.commit()
        except IntegrityError:
            savepoint.rollback()
            _expired()
        return
    with get_sessionmaker()() as own:
        try:
            own.execute(delete(CaptchaUse).where(CaptchaUse.expires_at < datetime.now(timezone.utc)))
            own.add(row)
            own.commit()
        except IntegrityError:
            own.rollback()
            _expired()


def reveal(value: object) -> object:
    """Pydantic before-validator for password fields: an envelope becomes the plain password; a plain password
    passes through (unless encryption is required); anything else is left to the field's own validation."""
    if value is None or not isinstance(value, str) or value == "":
        return value
    if not is_sealed(value):
        if get_settings().password_transport_required:
            _fail("password_not_encrypted", "Update the app to sign in.")
        return value
    password, nonce, expires = open_sealed(value)
    _consume(nonce, expires)
    return password
