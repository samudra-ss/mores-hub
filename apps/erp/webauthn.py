"""Biometric sign-in (WebAuthn / passkeys) for MORES HV.

The browser asks the device's own lock - Windows Hello face or fingerprint,
Touch ID, Face ID, an Android fingerprint - and hands back a signed answer. The
face or the finger never leaves the device: the server keeps only a public key
per device and checks the signature with it.

Kept small on purpose: a CBOR reader for the few structures WebAuthn uses, the
two key types browsers make (ES256 and RS256), and the checks the standard asks
for (challenge, origin, relying-party hash, user present + verified, counter).
Credentials live in the group database (where every sign-in happens), keyed to
the group user - a new table, nothing existing is changed.
"""
import base64
import hashlib
import json
import os
import struct
from urllib.parse import urlparse

TABLE = """
CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    cred_id TEXT NOT NULL UNIQUE,
    public_key BLOB NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL DEFAULT '',
    rp_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
)"""

ES256, RS256 = -7, -257
FLAG_UP, FLAG_UV, FLAG_AT = 0x01, 0x04, 0x40
LOCAL_HOSTS = {"localhost"}


class WebAuthnError(ValueError):
    pass


def ensure(conn):
    conn.execute(TABLE)


# ---------------------------------------------------------------- encoding

def b64u(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def unb64u(text):
    if not isinstance(text, str) or not text:
        raise WebAuthnError("Missing data from the browser")
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except Exception:
        raise WebAuthnError("Malformed data from the browser")


def challenge():
    return b64u(os.urandom(32))


def cbor_load(data, pos=0):
    """Decode one CBOR item from data at pos -> (value, next_pos)."""
    if pos >= len(data):
        raise WebAuthnError("Truncated CBOR")
    ib = data[pos]
    major, info = ib >> 5, ib & 0x1F
    pos += 1
    if info < 24:
        arg = info
    elif info in (24, 25, 26, 27):
        n = 1 << (info - 24)
        if pos + n > len(data):
            raise WebAuthnError("Truncated CBOR")
        arg = int.from_bytes(data[pos:pos + n], "big")
        pos += n
    else:
        raise WebAuthnError("Unsupported CBOR")
    if major == 0:
        return arg, pos
    if major == 1:
        return -1 - arg, pos
    if major in (2, 3):
        if pos + arg > len(data):
            raise WebAuthnError("Truncated CBOR")
        raw = data[pos:pos + arg]
        return (raw if major == 2 else raw.decode("utf-8")), pos + arg
    if major == 4:
        out = []
        for _ in range(arg):
            v, pos = cbor_load(data, pos)
            out.append(v)
        return out, pos
    if major == 5:
        out = {}
        for _ in range(arg):
            k, pos = cbor_load(data, pos)
            v, pos = cbor_load(data, pos)
            out[k] = v
        return out, pos
    if major == 7:
        return {20: False, 21: True, 22: None}.get(arg), pos
    raise WebAuthnError("Unsupported CBOR")


# ---------------------------------------------------------------- checks

def rp_id_for(host):
    """The relying-party id is the bare host name. Browsers refuse an IP."""
    h = (host or "").strip().lower()
    name = h.split(":")[0] if h.count(":") <= 1 else ""
    if not name or h.startswith("[") or all(p.isdigit() for p in name.split(".")):
        raise WebAuthnError("Biometric sign-in needs a host name, not an IP address - open the app at http://localhost")
    return name


def _client_data(b64, kind, expected_challenge, rp_id):
    raw = unb64u(b64)
    try:
        cd = json.loads(raw.decode("utf-8"))
    except Exception:
        raise WebAuthnError("Malformed client data")
    if cd.get("type") != kind:
        raise WebAuthnError("Wrong ceremony")
    if not expected_challenge or cd.get("challenge") != expected_challenge:
        raise WebAuthnError("This request has expired - try again")
    origin = urlparse(cd.get("origin") or "")
    if (origin.hostname or "").lower() != rp_id:
        raise WebAuthnError("Wrong origin")
    if origin.scheme != "https" and rp_id not in LOCAL_HOSTS:
        raise WebAuthnError("Biometric sign-in needs https")
    return raw


def _auth_data(raw, rp_id):
    if len(raw) < 37:
        raise WebAuthnError("Malformed authenticator data")
    if raw[:32] != hashlib.sha256(rp_id.encode("utf-8")).digest():
        raise WebAuthnError("Wrong relying party")
    flags = raw[32]
    if not flags & FLAG_UP:
        raise WebAuthnError("Not confirmed on the device")
    if not flags & FLAG_UV:
        raise WebAuthnError("The device did not check your face or fingerprint")
    count = struct.unpack(">I", raw[33:37])[0]
    return flags, count


def _public_key(cose):
    from cryptography.hazmat.primitives.asymmetric import ec, rsa
    kty, alg = cose.get(1), cose.get(3)
    if kty == 2 and alg == ES256 and cose.get(-1) == 1:
        x, y = cose.get(-2), cose.get(-3)
        if not (isinstance(x, bytes) and isinstance(y, bytes) and len(x) == 32 and len(y) == 32):
            raise WebAuthnError("Bad key")
        return ec.EllipticCurvePublicNumbers(int.from_bytes(x, "big"), int.from_bytes(y, "big"),
                                             ec.SECP256R1()).public_key()
    if kty == 3 and alg == RS256:
        n, e = cose.get(-1), cose.get(-2)
        if not (isinstance(n, bytes) and isinstance(e, bytes)):
            raise WebAuthnError("Bad key")
        return rsa.RSAPublicNumbers(int.from_bytes(e, "big"), int.from_bytes(n, "big")).public_key()
    raise WebAuthnError("This device's key type is not supported")


def _verify(cose_bytes, signature, message):
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, padding
    cose, _ = cbor_load(cose_bytes)
    key = _public_key(cose)
    try:
        if cose.get(3) == ES256:
            key.verify(signature, message, ec.ECDSA(hashes.SHA256()))
        else:
            key.verify(signature, message, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature:
        raise WebAuthnError("The signature did not match")


# ---------------------------------------------------------------- ceremonies

def registration_options(rp_id, rp_name, user_id, username, display, exclude, chal):
    return {
        "challenge": chal,
        "rp": {"id": rp_id, "name": rp_name},
        "user": {"id": b64u(("mores-hv:%d" % user_id).encode()), "name": username, "displayName": display or username},
        "pubKeyCredParams": [{"type": "public-key", "alg": ES256}, {"type": "public-key", "alg": RS256}],
        "authenticatorSelection": {"authenticatorAttachment": "platform", "userVerification": "required",
                                   "residentKey": "preferred", "requireResidentKey": False},
        "excludeCredentials": [{"type": "public-key", "id": c} for c in exclude],
        "attestation": "none",
        "timeout": 60000,
    }


def verify_registration(body, expected_challenge, rp_id):
    """-> (cred_id b64url, cose public key bytes, sign_count)."""
    _client_data(body.get("clientDataJSON"), "webauthn.create", expected_challenge, rp_id)
    att, _ = cbor_load(unb64u(body.get("attestationObject")))
    if not isinstance(att, dict) or not isinstance(att.get("authData"), bytes):
        raise WebAuthnError("Malformed attestation")
    auth = att["authData"]
    flags, count = _auth_data(auth, rp_id)
    if not flags & FLAG_AT or len(auth) < 55:
        raise WebAuthnError("No credential in the answer")
    n = struct.unpack(">H", auth[53:55])[0]
    cred = auth[55:55 + n]
    if len(cred) != n or not n:
        raise WebAuthnError("Malformed credential")
    _, end = cbor_load(auth, 55 + n)
    cose_bytes = auth[55 + n:end]
    cose, _ = cbor_load(cose_bytes)
    _public_key(cose)  # refuse key types we could not check later
    cid = b64u(cred)
    if body.get("id") and body["id"] != cid:
        raise WebAuthnError("Credential id mismatch")
    return cid, cose_bytes, count


def login_options(rp_id, allow, chal):
    return {
        "challenge": chal, "rpId": rp_id, "userVerification": "required", "timeout": 60000,
        "allowCredentials": [{"type": "public-key", "id": c, "transports": ["internal", "hybrid"]} for c in allow],
    }


def verify_login(body, expected_challenge, rp_id, cose_bytes, stored_count):
    """Checks the assertion; returns the new signature counter."""
    cd_raw = _client_data(body.get("clientDataJSON"), "webauthn.get", expected_challenge, rp_id)
    auth = unb64u(body.get("authenticatorData"))
    _, count = _auth_data(auth, rp_id)
    _verify(cose_bytes, unb64u(body.get("signature")), auth + hashlib.sha256(cd_raw).digest())
    if count and stored_count and count <= stored_count:
        raise WebAuthnError("This device's counter went backwards - remove and set it up again")
    return count
