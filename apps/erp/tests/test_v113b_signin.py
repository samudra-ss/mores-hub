"""v1.13 (December): sign-in page and biometric sign-in (WebAuthn passkeys).

What must not drift:
  * the landing page has no status box, the sign-in field is labelled "ID",
    the database select shows no emblem on the picture;
  * a device set up in Settings signs in with its face / fingerprint key; a
    wrong signature, a replayed challenge, another host, a device without user
    verification and a removed device are all refused;
  * keys live in the group database and only their owner sees or removes them.

The test plays the device: a software authenticator with its own P-256 key.

    python apps/erp/tests/test_v113b_signin.py
"""
import hashlib
import json
import os
import struct
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v113b_")

import database  # noqa: E402
database.create_database(database.DEFAULT_DB, seed_demo=True)
import server  # noqa: E402
import webauthn  # noqa: E402
from cryptography.hazmat.primitives import hashes  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
from werkzeug.security import generate_password_hash  # noqa: E402

ok = fail = 0


def check(name, cond, detail=""):
    global ok, fail
    if cond:
        ok += 1
        print("  PASS  %-12s %s" % (name, detail))
    else:
        fail += 1
        print("  FAIL  %-12s %s" % (name, detail))


# ---------------------------------------------------------------- a tiny CBOR writer + software authenticator
def cb(v):
    def head(major, n):
        if n < 24:
            return bytes([major << 5 | n])
        for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
            if n < 1 << (8 * size):
                return bytes([major << 5 | info]) + n.to_bytes(size, "big")
    if isinstance(v, bool):
        return bytes([0xF5 if v else 0xF4])
    if isinstance(v, int):
        return head(0, v) if v >= 0 else head(1, -1 - v)
    if isinstance(v, bytes):
        return head(2, len(v)) + v
    if isinstance(v, str):
        b = v.encode()
        return head(3, len(b)) + b
    if isinstance(v, list):
        return head(4, len(v)) + b"".join(cb(x) for x in v)
    if isinstance(v, dict):
        return head(5, len(v)) + b"".join(cb(k) + cb(x) for k, x in v.items())
    raise TypeError(v)


class Device:
    def __init__(self, rp="localhost", uv=True):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.cred = os.urandom(16)
        self.rp, self.uv, self.count = rp, uv, 0

    def _auth(self, attested=False):
        self.count += 1
        flags = 0x01 | (0x04 if self.uv else 0) | (0x40 if attested else 0)
        out = hashlib.sha256(self.rp.encode()).digest() + bytes([flags]) + struct.pack(">I", self.count)
        if attested:
            n = self.key.public_key().public_numbers()
            cose = cb({1: 2, 3: -7, -1: 1, -2: n.x.to_bytes(32, "big"), -3: n.y.to_bytes(32, "big")})
            out += b"\0" * 16 + struct.pack(">H", len(self.cred)) + self.cred + cose
        return out

    def _cd(self, kind, chal, origin):
        return json.dumps({"type": kind, "challenge": chal, "origin": origin or "http://" + self.rp}).encode()

    def create(self, opts, origin=None):
        cd = self._cd("webauthn.create", opts["challenge"], origin)
        att = cb({"fmt": "none", "attStmt": {}, "authData": self._auth(True)})
        return {"id": webauthn.b64u(self.cred), "clientDataJSON": webauthn.b64u(cd),
                "attestationObject": webauthn.b64u(att)}

    def get(self, opts, origin=None, tamper=False):
        cd = self._cd("webauthn.get", opts["challenge"], origin)
        auth = self._auth()
        sig = self.key.sign(auth + hashlib.sha256(cd).digest(), ec.ECDSA(hashes.SHA256()))
        if tamper:
            auth = auth[:-1] + bytes([auth[-1] ^ 1])
        return {"id": webauthn.b64u(self.cred), "clientDataJSON": webauthn.b64u(cd),
                "authenticatorData": webauthn.b64u(auth), "signature": webauthn.b64u(sig)}


# ---------------------------------------------------------------- pages
print("=== Pages ===")
c = server.app.test_client()
idx = c.get("/").get_data(as_text=True)
check("NO-BOOT", "Consolidated finance ...." not in idx and "Secure sign-in required" not in idx, "landing page has no status box")
lg = c.get("/login").get_data(as_text=True)
check("ID-LABEL", ">ID:</label>" in lg and "Employee ID" not in lg and "username or e-mail" not in lg, 'sign-in field is labelled "ID"')
check("BIO-BTN", 'id="bioBtn"' in lg and "/api/webauthn/login" in lg, "sign-in page offers biometric sign-in")
dbs = open(os.path.join(ERP, "static", "databases.html"), encoding="utf-8").read()
check("NO-EMBLEM", 'class="emb"' not in dbs and '<span class="ring">' not in dbs, "database select shows no emblem")
js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
check("SETTINGS", '["biometric", "Biometric sign-in"]' in js and "async function settingsBiometric" in js,
      "Settings has a Biometric sign-in tab")

# ---------------------------------------------------------------- set up a device
print("=== Set up ===")
check("ANON", c.post("/api/webauthn/register/options", json={}).status_code == 401, "set up needs a signed-in user")
assert c.post("/api/login", json={"username": "admin", "password": "MoresMores2018"}).status_code == 200
dev = Device()
opts = c.post("/api/webauthn/register/options", json={}).get_json()
check("OPTS", opts["rp"]["id"] == "localhost" and opts["authenticatorSelection"]["userVerification"] == "required"
      and opts["authenticatorSelection"]["authenticatorAttachment"] == "platform", "platform device, face / finger required")
r = c.post("/api/webauthn/register", json=dict(dev.create(opts), label="Test laptop"))
check("REGISTER", r.status_code == 200 and r.get_json()["username"] == "admin", str(r.get_json()))
r = c.post("/api/webauthn/register", json=dict(dev.create(opts), label="again"))
check("ONE-SHOT", r.status_code == 400, "a set-up challenge works once")
opts = c.post("/api/webauthn/register/options", json={}).get_json()
check("EXCLUDE", opts["excludeCredentials"][0]["id"] == webauthn.b64u(dev.cred), "a set-up device is not offered again")
bad = Device(uv=False)
r = c.post("/api/webauthn/register", json=bad.create(opts))
check("NEED-UV", r.status_code == 400 and "face or fingerprint" in r.get_json()["error"], "a device that did not check the user is refused")
opts = c.post("/api/webauthn/register/options", json={}).get_json()
r = c.post("/api/webauthn/register", json=Device().create(opts, origin="https://evil.example"))
check("ORIGIN", r.status_code == 400, "another site's answer is refused")
lst = c.get("/api/webauthn/credentials").get_json()
check("LIST", [x["label"] for x in lst["credentials"]] == ["Test laptop"] and lst["rp_id"] == "localhost", str(lst["credentials"]))
cred_row = lst["credentials"][0]["id"]

# ---------------------------------------------------------------- sign in with it
print("=== Sign in ===")
c2 = server.app.test_client()
check("NO-SESS", c2.get("/api/me").status_code == 401, "a new browser starts signed out")
o = c2.post("/api/webauthn/login/options", json={"username": "admin"}).get_json()
check("ALLOW", [x["id"] for x in o["allowCredentials"]] == [webauthn.b64u(dev.cred)] and o["userVerification"] == "required",
      "the user's own devices are offered")
r = c2.post("/api/webauthn/login", json=dev.get(o, tamper=True))
check("TAMPER", r.status_code == 401 and c2.get("/api/me").status_code == 401, "a broken signature does not sign in")
o = c2.post("/api/webauthn/login/options", json={}).get_json()
check("DISCOVER", o["allowCredentials"] == [], "with no ID typed the device offers its own key")
ans = dev.get(o)
r = c2.post("/api/webauthn/login", json=dict(ans, remember=True))
me = c2.get("/api/me")
check("LOGIN", r.status_code == 200 and me.status_code == 200 and me.get_json()["username"] == "admin"
      and me.get_json()["active_db"] == database.DEFAULT_DB, "biometric sign-in opens the group database")
c3 = server.app.test_client()
c3.post("/api/webauthn/login/options", json={})
r = c3.post("/api/webauthn/login", json=ans)
check("REPLAY", r.status_code == 401, "a captured answer cannot be replayed")
o = c3.post("/api/webauthn/login/options", json={}).get_json()
r = c3.post("/api/webauthn/login", json=Device().get(o))
check("UNKNOWN", r.status_code == 401 and "not set up" in r.get_json()["error"], "an unknown device is refused")
o = c3.post("/api/webauthn/login/options", json={}).get_json()
r = c3.post("/api/webauthn/login", json=dev.get(o), headers={"Host": "other.example"})
check("HOST", r.status_code in (400, 401) and c3.get("/api/me").status_code == 401, "a key works only at its own address")
r = c3.post("/api/webauthn/login/options", json={}, headers={"Host": "127.0.0.1:8100"})
check("IP", r.status_code == 400 and "localhost" in r.get_json()["error"], "an IP address is pointed to localhost")
dev.count -= 5
o = c3.post("/api/webauthn/login/options", json={}).get_json()
r = c3.post("/api/webauthn/login", json=dev.get(o))
check("COUNTER", r.status_code == 401, "a counter that goes backwards (a cloned key) is refused")
dev.count += 10

# ---------------------------------------------------------------- ownership + removal
print("=== Owner ===")
g = database.get_db(database.DEFAULT_DB)
g.execute("INSERT INTO users (username, password_hash, full_name, role) VALUES ('viewer1', ?, 'Viewer One', 'viewer')",
          (generate_password_hash("viewer-pass"),))
g.commit()
v = server.app.test_client()
assert v.post("/api/login", json={"username": "viewer1", "password": "viewer-pass"}).status_code == 200
check("OWN-LIST", v.get("/api/webauthn/credentials").get_json()["credentials"] == [], "a user sees only their own devices")
check("OWN-DEL", v.delete("/api/webauthn/credentials/%d" % cred_row).status_code == 404, "and cannot remove someone else's")
check("DEL", c.delete("/api/webauthn/credentials/%d" % cred_row).status_code == 200, "the owner removes it")
o = c3.post("/api/webauthn/login/options", json={}).get_json()
r = c3.post("/api/webauthn/login", json=dev.get(o))
check("GONE", r.status_code == 401, "a removed device no longer signs in")
check("PW-STILL", server.app.test_client().post("/api/login", json={"username": "admin", "password": "MoresMores2018"}).status_code == 200,
      "password sign-in is unchanged")

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
