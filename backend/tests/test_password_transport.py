"""Passwords sent encrypted (app/security/transport.py): password + 32-hex nonce, sealed to the server's key."""

import base64
import os

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.config import get_settings
from app.security import transport
from tests.test_security import PASSWORD, login, signin  # noqa: F401  (signin is a fixture)

API = "/api/v1"


def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def seal(key: dict, password: str, *, padding: str | None = None) -> str:
    """What the app does (src/security/passwordTransport.js), step for step."""
    server = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), _b64d(key["public_key"]))
    eph = ec.generate_private_key(ec.SECP256R1())
    shared = eph.exchange(ec.ECDH(), server)
    token = key["token"].encode()
    aes = HKDF(algorithm=hashes.SHA256(), length=32, salt=token, info=transport.HKDF_INFO).derive(shared)
    iv = os.urandom(12)
    ct = AESGCM(aes).encrypt(iv, (password + (padding if padding is not None else key["nonce"])).encode(), token)
    epk = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return f"enc1.{key['token']}.{_b64e(epk)}.{_b64e(iv)}.{_b64e(ct)}"


def key(client) -> dict:
    r = client.get(f"{API}/auth/password-key")
    assert r.status_code == 200, r.text
    return r.json()


def test_key_shape(client):
    k = key(client)
    assert len(k["nonce"]) == 32 and all(c in "0123456789abcdef" for c in k["nonce"])
    assert len(_b64d(k["public_key"])) == 65
    assert key(client)["public_key"] == k["public_key"]  # same server key, a fresh nonce every time
    assert key(client)["nonce"] != k["nonce"]


def test_sign_in_with_an_encrypted_password(signin, client):
    sealed = seal(key(client), PASSWORD)
    assert PASSWORD not in sealed
    r = login(client, signin.jan.emp_id, sealed)
    assert r.status_code == 200, r.text
    # The same request sent again is refused: the nonce is used up.
    again = login(client, signin.jan.emp_id, sealed)
    assert again.status_code == 422 and again.json()["error"]["code"] == "password_key_expired"


def test_wrong_password_encrypted_is_an_ordinary_failure(signin, client):
    r = login(client, signin.jan.emp_id, seal(key(client), "not-the-password"))
    assert r.status_code == 401 and r.json()["error"]["code"] == "invalid_credentials"


def test_tampered_or_wrong_padding_is_refused(signin, client):
    k = key(client)
    assert login(client, signin.jan.emp_id, seal(k, PASSWORD, padding="0" * 32)).json()["error"]["code"] == "password_envelope_invalid"
    sealed = seal(key(client), PASSWORD)
    head, ct = sealed.rsplit(".", 1)
    flipped = _b64e(bytes([_b64d(ct)[0] ^ 1]) + _b64d(ct)[1:])
    assert login(client, signin.jan.emp_id, f"{head}.{flipped}").json()["error"]["code"] == "password_envelope_invalid"
    # A nonce from one key with another key's token: the signature does not match.
    k1, k2 = key(client), key(client)
    forged = seal({**k1, "token": k2["token"].replace(k2["nonce"], k1["nonce"])}, PASSWORD)
    assert login(client, signin.jan.emp_id, forged).json()["error"]["code"] == "password_envelope_invalid"


def test_expired_key_is_refused(signin, client, monkeypatch):
    k = key(client)
    real = transport.time.time
    monkeypatch.setattr(transport.time, "time", lambda: real() + get_settings().password_transport_ttl_seconds + 5)
    r = login(client, signin.jan.emp_id, seal(k, PASSWORD))
    assert r.json()["error"]["code"] == "password_key_expired"


def test_plain_password_still_accepted_unless_required(signin, client, monkeypatch):
    assert login(client, signin.jan.emp_id, PASSWORD).status_code == 200
    monkeypatch.setattr(get_settings(), "password_transport_required", True)
    r = login(client, signin.jan.emp_id, PASSWORD)
    assert r.status_code == 422 and r.json()["error"]["code"] == "password_not_encrypted"
    assert login(client, signin.jan.emp_id, seal(key(client), PASSWORD)).status_code == 200


def test_length_rules_apply_to_the_decrypted_password(world, client):
    from app.services.auth import set_password

    set_password(world.db, world.users["jan"], PASSWORD, source="admin")
    world.db.commit()
    h = world.h("jan")
    short = client.post(f"{API}/auth/password", headers=h, json={"new_password": seal(key(client), "short1")})
    assert short.status_code == 422
    ok = client.post(f"{API}/auth/password", headers=h, json={"new_password": seal(key(client), "Brand-New-Pass-9")})
    assert ok.status_code == 204, ok.text
    assert login(client, world.users["jan"].emp_id, seal(key(client), "Brand-New-Pass-9")).status_code == 200
