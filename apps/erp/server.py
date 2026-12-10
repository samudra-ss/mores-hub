"""MORES ERP - Flask application: auth, REST API, Excel endpoints, static SPA."""
import functools
import json
import os
import re
import secrets
from datetime import datetime, timedelta

from flask import (Flask, g, jsonify, redirect, request, send_file,
                   send_from_directory, session)
from werkzeug.security import check_password_hash, generate_password_hash

import bank_import
import database
import io

import excel_io
import expense_detail
import fpa_cash
import harmony
import remuneration
import product_fa
import pdf_export
import ceo
import reports
import sbu_report
import sbu_cash
import sbu_live
import money_link
import rkap
import arap
import sak_ep
import remu_payout
import webauthn

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
SECRET_FILE = os.path.join(BASE_DIR, ".secret_key")

app = Flask(__name__, static_folder=None)

if os.path.exists(SECRET_FILE):
    app.secret_key = open(SECRET_FILE).read().strip()
else:
    app.secret_key = secrets.token_hex(32)
    with open(SECRET_FILE, "w") as f:
        f.write(app.secret_key)

app.permanent_session_lifetime = timedelta(days=30)  # "Remember me" duration

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# where a journal entry came from (shown in the detailed trial balance)
ENTRY_SOURCES = {"manual", "bca_bank", "bca_csv", "bca_pdf", "monit_wallet", "excel", "custom", "cc_card",
                 "grab_business"}


# --------------------------------------------------------------------------
# DB / auth plumbing
# --------------------------------------------------------------------------

def active_db_name():
    """The database the current session is working in (defaults to the group)."""
    name = session.get("active_db") or database.DEFAULT_DB
    if name not in database.list_databases():
        name = database.DEFAULT_DB
    return name


def db():
    if "db" not in g:
        g.db = database.get_db(active_db_name())
    return g.db


@app.teardown_appcontext
def close_db(exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def current_user():
    uid = session.get("user_id")
    if not uid:
        return None
    return db().execute(
        "SELECT * FROM users WHERE id=? AND is_active=1", (uid,)).fetchone()


def login_required(fn):
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if user is None:
            return jsonify({"error": "Authentication required"}), 401
        g.user = user
        return fn(*args, **kwargs)
    return wrapper


def role_required(*roles):
    def deco(fn):
        @functools.wraps(fn)
        @login_required
        def wrapper(*args, **kwargs):
            if g.user["role"] not in roles:
                return jsonify({"error": "Insufficient permissions"}), 403
            return fn(*args, **kwargs)
        return wrapper
    return deco


# writes that must keep working even in a frozen/read-only database
WRITE_GUARD_ALLOW = {"/api/login", "/api/logout", "/api/databases/switch",
                     "/api/me/password", "/api/site-content"}


@app.before_request
def _enforce_frozen_db():
    """Block writes when the active database is frozen or the user's role isn't
    allowed to edit it. Recomputed live from the database's own profile on every
    write, so a freeze / role change takes effect immediately for every session
    (no reliance on a cached flag that could be stale or missing)."""
    if request.method not in ("POST", "PUT", "DELETE", "PATCH"):
        return
    if not request.path.startswith("/api/") or request.path in WRITE_GUARD_ALLOW:
        return
    if request.path.startswith("/api/webauthn/"):
        return  # biometric devices live in the group database, not the open one
    uid = session.get("user_id")
    if not uid:
        return  # unauthenticated — the view's login_required returns 401
    user = db().execute("SELECT role FROM users WHERE id=? AND is_active=1", (uid,)).fetchone()
    if user is None:
        return
    if not _can_edit(database.get_db_profile(db()), user["role"]):
        return jsonify({"error": "This database is read-only for your account "
                        "(frozen or access-restricted). Open a database you can edit."}), 403


def _db_profile_of(name):
    """Read a named database's access profile (own short-lived connection)."""
    conn = database.get_db(name)
    try:
        return database.get_db_profile(conn)
    finally:
        conn.close()


def _db_last_activity(name):
    """Last data entry/usage summary for a named database (own connection).
    Returns {last_entry, last_at, entries} — last posting date, last write
    timestamp and total journal-entry count. Safe on empty/locked files."""
    try:
        conn = database.get_db(name)
    except Exception:
        return {"last_entry": None, "last_at": None, "entries": 0}
    try:
        row = conn.execute(
            "SELECT MAX(date) AS last_entry, MAX(created_at) AS last_at,"
            " COUNT(*) AS n FROM journal_entries").fetchone()
        return {"last_entry": row["last_entry"], "last_at": row["last_at"],
                "entries": row["n"] or 0}
    except Exception:
        return {"last_entry": None, "last_at": None, "entries": 0}
    finally:
        conn.close()


def _open_named_db(name):
    """A connection to a named database for admin cross-db operations. Returns
    (conn, should_close): the active request db is reused (never closed here)."""
    if name not in database.list_databases():
        raise ValueError("Database '%s' not found" % name)
    if name == active_db_name():
        return db(), False
    return database.get_db(name), True


def _can_enter(prof, role):
    return role == "admin" or (not prof["frozen"] and role in prof["enter_roles"])


def _can_edit(prof, role):
    return role == "admin" or (not prof["frozen"] and role in prof["edit_roles"])


def accessible_company_ids():
    """All active company ids the current user may see."""
    rows = db().execute("SELECT id FROM companies WHERE is_active=1").fetchall()
    all_ids = [r["id"] for r in rows]
    access = g.user["company_access"]
    if access == "all":
        return all_ids
    allowed = {int(x) for x in access.split(",") if x.strip().isdigit()}
    return [i for i in all_ids if i in allowed]


def scope_from_request():
    """Resolve ?company_id= (int or 'all') to (ids, label). Raises ValueError."""
    cid = request.args.get("company_id", "all")
    allowed = accessible_company_ids()
    if cid in ("all", "", None):
        if not allowed:
            raise ValueError("No accessible companies")
        if len(allowed) == 1:
            row = db().execute("SELECT name FROM companies WHERE id=?", (allowed[0],)).fetchone()
            return allowed, row["name"]
        return allowed, "Consolidated (all companies)"
    cid = int(cid)
    if cid not in allowed:
        raise ValueError("Company not accessible")
    row = db().execute("SELECT name FROM companies WHERE id=?", (cid,)).fetchone()
    return [cid], row["name"]


def check_company_access(company_id):
    if int(company_id) not in accessible_company_ids():
        raise ValueError("Company not accessible")


def _dmy(value):
    """ISO date -> DD/MM/YYYY for anything a person reads (PDF and Excel titles).
    Anything that is not an ISO date is returned untouched."""
    text = str(value or "")
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", text)
    return "%s/%s/%s" % (m.group(3), m.group(2), m.group(1)) if m else text


def project_in_company(project_id, company_id):
    """Return the project row, or raise if it doesn't belong to the company."""
    row = db().execute(
        "SELECT id, code, name, company_id FROM projects WHERE id=?", (project_id,)).fetchone()
    if not row or row["company_id"] != company_id:
        raise ValueError("Project does not belong to this company")
    return row


def year_param(default=2026):
    try:
        return int(request.args.get("year", default))
    except (TypeError, ValueError):
        return default


def _attribution_from_request(default=True):
    """?attribution=project (revenue/COGS follow the project's company) or
    ?attribution=entity (legal booking company). Defaults to project view."""
    v = (request.args.get("attribution") or "").strip().lower()
    if v in ("entity", "legal", "booking", "0", "false", "off"):
        return False
    if v in ("project", "1", "true", "on"):
        return True
    return default


def _valid_date(s):
    try:
        datetime.strptime(s or "", "%Y-%m-%d")
        return True
    except ValueError:
        return False


def date_range_from_request():
    """(date_from, date_to) — explicit ?date_from/?date_to win, else year/months."""
    df, dt = request.args.get("date_from", ""), request.args.get("date_to", "")
    if df or dt:
        if not (_valid_date(df) and _valid_date(dt)):
            raise ValueError("Dates must be in YYYY-MM-DD format")
        if df > dt:
            raise ValueError("'From' date is after 'To' date")
        return df, dt
    y = year_param()
    m_from = int(request.args.get("month_from", 1))
    m_to = int(request.args.get("month_to", 12))
    return "%04d-%02d-01" % (y, m_from), "%04d-%02d-31" % (y, m_to)


def as_of_from_request():
    as_of = request.args.get("as_of", "")
    if as_of:
        if not _valid_date(as_of):
            raise ValueError("'As of' date must be YYYY-MM-DD")
        return as_of
    return "%04d-%02d-31" % (year_param(), int(request.args.get("month", 12)))


@app.errorhandler(ValueError)
def on_value_error(e):
    return jsonify({"error": str(e)}), 400


@app.errorhandler(PermissionError)
def on_permission_error(e):
    return jsonify({"error": str(e)}), 403


# --------------------------------------------------------------------------
# Static pages
# --------------------------------------------------------------------------

@app.get("/")
def index():
    # Public landing page (login is a popup; "Enter Console" -> /app).
    return send_from_directory(STATIC_DIR, "index.html")


@app.get("/app")
def console():
    if not session.get("user_id"):
        return redirect("/")
    return send_from_directory(STATIC_DIR, "app.html")


@app.get("/databases")
def database_picker():
    # Post-login database chooser: pick a data store, then enter the console.
    if not session.get("user_id"):
        return redirect("/")
    return send_from_directory(STATIC_DIR, "databases.html")


@app.get("/login")
def login_page():
    # Standalone full-page login; the landing popup is the primary entry.
    if session.get("user_id"):
        return redirect("/databases")
    return send_from_directory(STATIC_DIR, "login.html")


@app.get("/product")
def product_page():
    # Public marketing page (SEO-focused; hero video + insights are CMS-driven).
    return send_from_directory(STATIC_DIR, "product.html")


@app.get("/blog/<slug>")
def blog_post_page(slug):
    # Public single insight/news article; the article is rendered client-side
    # from /api/site-content using the slug in the URL.
    return send_from_directory(STATIC_DIR, "blog.html")


@app.get("/admin/content")
def content_admin_page():
    # Lightweight CMS: edit the hero video + insights shown on /product.
    if not session.get("user_id"):
        return redirect("/?login=1")
    user = current_user()
    if user is None or user["role"] != "admin":
        return redirect("/app")
    return send_from_directory(STATIC_DIR, "content-admin.html")


@app.get("/static/<path:path>")
def static_files(path):
    return send_from_directory(STATIC_DIR, path)


# --------------------------------------------------------------------------
# Marketing site content (lightweight CMS: hero video + insights/news)
# Stored as a single JSON file in the data/ folder so it is self-hosted and
# backed up alongside the databases. Public read; admin-only write.
# --------------------------------------------------------------------------

SITE_CONTENT_FILE = os.path.join(database.DATA_DIR, "site_content.json")


def _default_site_content():
    return {
        "hero": {
            # Paste a YouTube/Vimeo link or a direct .mp4 URL here (or via the
            # admin panel at /admin/content). Empty = show the poster mockup.
            "video_url": "",
            "poster": "/static/assets/hero-poster.svg",
            "caption": "See MORES HV in ninety seconds",
        },
        "insights": [
            {
                "slug": "closing-five-companies-in-two-days",
                "tag": "Client story",
                "date": "2026-06-18",
                "title": "How one Jakarta group cut its month-end close from seven days to two",
                "excerpt": "Their finance team wasn't slow — their tools were. Here is what "
                           "changed when consolidation stopped being a copy-paste job.",
                "image": "",
                "author": "MORES HV Team",
                "body": "When we first sat down with the group's finance manager, she "
                        "wasn't asking for software. She was asking for her evenings back.\n\n"
                        "Every month-end looked the same: five companies, five workbooks, one "
                        "very long night stitching them together by hand. Intercompany sales "
                        "were reconciled from memory. A single mistyped bank reference could "
                        "throw the whole consolidation out.\n\n"
                        "We didn't rebuild how they work. We removed the manual steps. Books "
                        "stayed per company; the group view assembled itself. Bank mutations "
                        "were pasted in and posted in a couple of clicks. By the second close, "
                        "the number the board needed was ready before lunch — not after "
                        "midnight.",
            },
            {
                "slug": "consolidation-without-the-spreadsheet-tax",
                "tag": "Point of view",
                "date": "2026-05-30",
                "title": "The hidden cost of running a group on spreadsheets",
                "excerpt": "Spreadsheets feel free. The real bill arrives at month-end, in "
                           "hours lost and decisions delayed.",
                "image": "",
                "author": "MORES HV Team",
                "body": "Every growing group reaches the same fork in the road. The "
                        "spreadsheet that carried you from one company to three quietly "
                        "becomes the thing holding you back at five.\n\n"
                        "It isn't dramatic. There's no outage. Just a slow tax — a day here "
                        "reconciling intercompany, an afternoon there hunting a duplicate "
                        "transfer, a board number that lands a week late and half-trusted.\n\n"
                        "Consolidation should be a byproduct of doing the books, not a "
                        "second job after them. That is the whole idea behind MORES HV.",
            },
            {
                "slug": "reading-project-profit-the-honest-way",
                "tag": "Guide",
                "date": "2026-05-12",
                "title": "You can't manage a project's margin you can't see",
                "excerpt": "Pooled costs hide your best and worst work. Here's how "
                           "project-level truth changes the conversation.",
                "image": "",
                "author": "MORES HV Team",
                "body": "Ask a project-based business which of its jobs made money last "
                        "year and you'll usually get a confident answer — and a wrong one.\n\n"
                        "When cost sits at company level, margin per project is a guess "
                        "dressed up as a number. Sometimes the 'flagship' account is quietly "
                        "subsidised by the small, unglamorous jobs nobody talks about.\n\n"
                        "Tag entries to a project and the picture sharpens: revenue, cost, "
                        "profit and margin, side by side, over time. The meeting stops being "
                        "about opinions and starts being about evidence.",
            },
            {
                "slug": "built-for-indonesian-groups",
                "tag": "Product",
                "date": "2026-04-21",
                "title": "Why we built MORES HV for Indonesian groups first",
                "excerpt": "Rupiah-native, Bahasa-aware, and fluent in a BCA statement — "
                           "because localisation isn't a setting, it's the point.",
                "image": "",
                "author": "MORES HV Team",
                "body": "Most finance tools treat Indonesia as a translation and a currency "
                        "symbol. Groups here know the difference the moment they import a "
                        "bank statement.\n\n"
                        "We started from the local reality: the way a BCA mutation reads, the "
                        "way a group of PTs is actually structured, the way a board here talks "
                        "about cuan. The result is software that feels less like it was "
                        "adapted for you, and more like it was built where you work.",
            },
        ],
    }


def read_site_content():
    """Site content merged over defaults, so new default keys always appear even
    if the on-disk file is older."""
    data = _default_site_content()
    try:
        with open(SITE_CONTENT_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
        if isinstance(saved, dict):
            if isinstance(saved.get("hero"), dict):
                data["hero"].update(saved["hero"])
            if isinstance(saved.get("insights"), list):
                data["insights"] = saved["insights"]
    except (FileNotFoundError, ValueError, OSError):
        pass
    return data


def write_site_content(data):
    os.makedirs(database.DATA_DIR, exist_ok=True)
    with open(SITE_CONTENT_FILE, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def _slugify(text):
    keep = [c.lower() if c.isalnum() else "-" for c in (text or "").strip()]
    slug = "".join(keep)
    while "--" in slug:
        slug = slug.replace("--", "-")
    return slug.strip("-") or "post"


@app.get("/api/site-content")
def api_site_content_get():
    # Public: powers the /product hero video and insights carousel.
    return jsonify(read_site_content())


@app.post("/api/site-content")
@role_required("admin")
def api_site_content_save():
    payload = request.get_json(silent=True) or {}
    current = read_site_content()

    hero = payload.get("hero")
    if isinstance(hero, dict):
        for key in ("video_url", "poster", "caption"):
            if key in hero:
                current["hero"][key] = str(hero[key] or "").strip()

    insights = payload.get("insights")
    if isinstance(insights, list):
        cleaned = []
        for item in insights[:24]:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or "").strip()
            if not title:
                continue
            slug = _slugify(item.get("slug") or title)
            cleaned.append({
                "slug": slug,
                "tag": str(item.get("tag") or "Insight").strip(),
                "date": str(item.get("date") or "").strip(),
                "title": title,
                "excerpt": str(item.get("excerpt") or "").strip(),
                "image": str(item.get("image") or "").strip(),
                "author": str(item.get("author") or "MORES HV Team").strip(),
                "body": str(item.get("body") or "").strip(),
            })
        current["insights"] = cleaned

    write_site_content(current)
    return jsonify({"ok": True, "content": current})


# --------------------------------------------------------------------------
# Auth
# --------------------------------------------------------------------------

@app.post("/api/login")
def api_login():
    data = request.get_json(silent=True) or {}
    session["active_db"] = database.DEFAULT_DB  # always sign in to the group database
    g.pop("db", None)
    user = db().execute(
        "SELECT * FROM users WHERE username=? AND is_active=1",
        (data.get("username", "").strip(),)).fetchone()
    if user is None or not check_password_hash(user["password_hash"], data.get("password", "")):
        return jsonify({"error": "Invalid username or password"}), 401
    session["user_id"] = user["id"]
    session["login_user"] = user["username"]  # the group account (biometric devices hang off it)
    session.permanent = bool(data.get("remember"))  # keep me signed in for 30 days
    return jsonify({"ok": True})


@app.post("/api/logout")
def api_logout():
    session.clear()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Biometric sign-in - WebAuthn passkeys (Windows Hello, Touch ID, Face ID,
# an Android fingerprint). Set up per device in Settings -> Biometric sign-in.
# --------------------------------------------------------------------------

def _bio_db():
    conn = database.get_db(database.DEFAULT_DB)
    webauthn.ensure(conn)
    return conn


def _bio_owner(conn):
    """The group-database account this session signed in as."""
    name = session.get("login_user") or g.user["username"]
    row = conn.execute("SELECT id, username, full_name FROM users WHERE username=? AND is_active=1",
                       (name,)).fetchone()
    if not row:
        raise ValueError("Your account is not in the group database - biometric sign-in is not available for it")
    return row


@app.get("/api/webauthn/credentials")
@login_required
def bio_list():
    conn = _bio_db()
    try:
        owner = _bio_owner(conn)
        rows = [dict(r) for r in conn.execute(
            "SELECT id, label, rp_id, created_at, last_used_at FROM webauthn_credentials"
            " WHERE user_id=? ORDER BY id", (owner["id"],))]
    finally:
        conn.close()
    try:
        here = webauthn.rp_id_for(request.host)
    except ValueError:
        here = ""
    return jsonify({"username": owner["username"], "rp_id": here, "credentials": rows})


@app.post("/api/webauthn/register/options")
@login_required
def bio_register_options():
    rp_id = webauthn.rp_id_for(request.host)
    conn = _bio_db()
    try:
        owner = _bio_owner(conn)
        exclude = [r["cred_id"] for r in conn.execute(
            "SELECT cred_id FROM webauthn_credentials WHERE user_id=? AND rp_id=?", (owner["id"], rp_id))]
    finally:
        conn.close()
    chal = webauthn.challenge()
    session["bio_reg"] = chal
    return jsonify(webauthn.registration_options(rp_id, "MORES HV", owner["id"], owner["username"],
                                                 owner["full_name"], exclude, chal))


@app.post("/api/webauthn/register")
@login_required
def bio_register():
    body = request.get_json(force=True) or {}
    rp_id = webauthn.rp_id_for(request.host)
    cid, key, count = webauthn.verify_registration(body, session.pop("bio_reg", None), rp_id)
    label = str(body.get("label") or "").strip()[:60] or "This device"
    conn = _bio_db()
    try:
        owner = _bio_owner(conn)
        if conn.execute("SELECT 1 FROM webauthn_credentials WHERE cred_id=?", (cid,)).fetchone():
            raise ValueError("This device is already set up")
        conn.execute("INSERT INTO webauthn_credentials (user_id, cred_id, public_key, sign_count, label, rp_id)"
                     " VALUES (?,?,?,?,?,?)", (owner["id"], cid, key, count, label, rp_id))
        conn.commit()
    finally:
        conn.close()
    return jsonify({"ok": True, "username": owner["username"]})


@app.delete("/api/webauthn/credentials/<int:cred>")
@login_required
def bio_delete(cred):
    conn = _bio_db()
    try:
        owner = _bio_owner(conn)
        cur = conn.execute("DELETE FROM webauthn_credentials WHERE id=? AND user_id=?", (cred, owner["id"]))
        conn.commit()
    finally:
        conn.close()
    if not cur.rowcount:
        return jsonify({"error": "Device not found"}), 404
    return jsonify({"ok": True})


@app.post("/api/webauthn/login/options")
def bio_login_options():
    data = request.get_json(silent=True) or {}
    rp_id = webauthn.rp_id_for(request.host)
    allow = []
    name = str(data.get("username") or "").strip()
    if name:
        conn = _bio_db()
        try:
            allow = [r["cred_id"] for r in conn.execute(
                "SELECT c.cred_id FROM webauthn_credentials c JOIN users u ON u.id=c.user_id"
                " WHERE u.username=? AND u.is_active=1 AND c.rp_id=?", (name, rp_id))]
        finally:
            conn.close()
    # an empty list lets the device offer whichever MORES HV key it holds
    chal = webauthn.challenge()
    session["bio_login"] = chal
    return jsonify(webauthn.login_options(rp_id, allow, chal))


@app.post("/api/webauthn/login")
def bio_login():
    data = request.get_json(force=True) or {}
    rp_id = webauthn.rp_id_for(request.host)
    chal = session.pop("bio_login", None)
    conn = _bio_db()
    try:
        row = conn.execute(
            "SELECT c.id, c.user_id, c.public_key, c.sign_count, u.username FROM webauthn_credentials c"
            " JOIN users u ON u.id=c.user_id AND u.is_active=1 WHERE c.cred_id=? AND c.rp_id=?",
            (str(data.get("id") or ""), rp_id)).fetchone()
        if not row:
            return jsonify({"error": "This device is not set up for biometric sign-in. Sign in with your"
                                     " password, then set it up in Settings - Biometric sign-in."}), 401
        try:
            count = webauthn.verify_login(data, chal, rp_id, row["public_key"], row["sign_count"])
        except webauthn.WebAuthnError as e:
            return jsonify({"error": str(e)}), 401
        conn.execute("UPDATE webauthn_credentials SET sign_count=?, last_used_at=datetime('now') WHERE id=?",
                     (count, row["id"]))
        conn.commit()
    finally:
        conn.close()
    session["active_db"] = database.DEFAULT_DB
    g.pop("db", None)
    session["user_id"] = row["user_id"]
    session["login_user"] = row["username"]
    session.permanent = bool(data.get("remember"))
    return jsonify({"ok": True, "username": row["username"]})


def main_company_id():
    """The company the app opens on when nothing else says which - MDA, unless
    Settings names another. None when the user cannot see it."""
    row = db().execute("SELECT value FROM app_settings WHERE key='main_company'").fetchone()
    code = (row["value"] if row and row["value"] else "MDA")
    r = db().execute("SELECT id FROM companies WHERE code=? AND is_active=1", (code,)).fetchone()
    return r["id"] if r and r["id"] in accessible_company_ids() else None


@app.put("/api/settings/main-company")
@role_required("admin")
def set_main_company():
    cid = int((request.get_json(force=True) or {}).get("company_id") or 0)
    row = db().execute("SELECT code FROM companies WHERE id=? AND is_active=1", (cid,)).fetchone()
    if not row:
        raise ValueError("Company not found")
    db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('main_company', ?)", (row["code"],))
    db().commit()
    return jsonify({"ok": True, "main_company_id": cid, "code": row["code"]})


@app.get("/api/me")
@login_required
def api_me():
    ids = accessible_company_ids()
    companies = [dict(r) for r in db().execute(
        "SELECT id, code, name, is_holding, parent_id, currency FROM companies"
        " WHERE is_active=1 AND id IN (%s) ORDER BY is_holding DESC, code"
        % ",".join("?" * len(ids)), ids)] if ids else []
    return jsonify({
        "id": g.user["id"], "username": g.user["username"],
        "full_name": g.user["full_name"], "role": g.user["role"],
        "companies": companies,
        "menu_access": (g.user["menu_access"] if "menu_access" in g.user.keys() else "all") or "all",
        "active_db": active_db_name(),
        "main_company_id": main_company_id(),
        "data_as_of": database.get_db_profile(db()).get("data_as_of", ""),
        "databases": database.list_databases() if g.user["role"] == "admin" else [],
    })


@app.post("/api/me/password")
@login_required
def change_my_password():
    """Self-service password change for the signed-in user (any role)."""
    d = request.get_json(force=True)
    new = d.get("new_password", "")
    if len(new) < 6:
        raise ValueError("New password must be at least 6 characters")
    if not check_password_hash(g.user["password_hash"], d.get("current_password", "")):
        raise ValueError("Current password is incorrect")
    db().execute("UPDATE users SET password_hash=? WHERE id=?",
                 (generate_password_hash(new), g.user["id"]))
    db().commit()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Companies
# --------------------------------------------------------------------------

@app.get("/api/companies")
@login_required
def list_companies():
    # admins can request the full list (incl. inactive) for management screens
    if request.args.get("include_inactive") and g.user["role"] == "admin":
        rows = db().execute(
            "SELECT * FROM companies ORDER BY is_holding DESC, is_active DESC, code").fetchall()
        return jsonify([dict(r) for r in rows])
    ids = accessible_company_ids()
    if not ids:
        return jsonify([])
    rows = db().execute(
        "SELECT * FROM companies WHERE id IN (%s) ORDER BY is_holding DESC, code"
        % ",".join("?" * len(ids)), ids).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/companies")
@role_required("admin")
def create_company():
    d = request.get_json(force=True)
    if not d.get("code") or not d.get("name"):
        raise ValueError("Code and name are required")
    cur = db().execute(
        "INSERT INTO companies (code, name, is_holding, parent_id, currency) VALUES (?,?,?,?,?)",
        (d["code"].strip().upper(), d["name"].strip(), 1 if d.get("is_holding") else 0,
         d.get("parent_id") or None, d.get("currency", "IDR")))
    cid = cur.lastrowid
    if d.get("apply_standard_coa", True):
        database.apply_standard_coa(db(), cid)
    db().commit()
    return jsonify({"id": cid}), 201


@app.put("/api/companies/<int:cid>")
@role_required("admin")
def update_company(cid):
    d = request.get_json(force=True)
    db().execute(
        "UPDATE companies SET name=?, is_holding=?, parent_id=?, currency=?, is_active=? WHERE id=?",
        (d["name"], 1 if d.get("is_holding") else 0, d.get("parent_id") or None,
         d.get("currency", "IDR"), 1 if d.get("is_active", True) else 0, cid))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/companies/<int:cid>")
@role_required("admin")
def delete_company(cid):
    # admins manage every company (like create/update) — incl. inactive ones —
    # so no accessible-only check here; just guard against emptying the database
    row = db().execute("SELECT id, code, name FROM companies WHERE id=?", (cid,)).fetchone()
    if not row:
        raise ValueError("Company not found")
    if db().execute("SELECT COUNT(*) FROM companies").fetchone()[0] <= 1:
        raise ValueError("Cannot delete the only remaining company")
    database.delete_company_cascade(db(), cid)
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Chart of accounts
# --------------------------------------------------------------------------

@app.get("/api/accounts")
@login_required
def list_accounts():
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    rows = db().execute(
        "SELECT * FROM accounts WHERE company_id=? ORDER BY code", (company_id,)).fetchall()
    return jsonify([dict(r) for r in rows])


def _validate_account_parent(company_id, code, parent, exclude_id=None):
    """Reject a parent_code that would break the account tree: self-parent,
    a non-existent parent, or one that would create a cycle (the parent is a
    descendant of this account). Returns the cleaned parent (or None)."""
    if not parent:
        return None
    parent = str(parent).strip()
    if not parent:
        return None
    if parent == code:
        raise ValueError("An account cannot be its own parent (%s)" % code)
    rows = db().execute("SELECT code, parent_code FROM accounts WHERE company_id=?",
                        (company_id,)).fetchall()
    by_code = {r["code"]: r["parent_code"] for r in rows}
    if parent not in by_code:
        raise ValueError("Parent account %s does not exist — create it first" % parent)
    # walk up from the proposed parent; if we reach `code`, this makes a cycle
    seen, cur = set(), parent
    while cur:
        if cur == code:
            raise ValueError("Parent %s is below %s — that would create a loop" % (parent, code))
        if cur in seen:
            break  # existing loop elsewhere; don't hang
        seen.add(cur)
        cur = by_code.get(cur)
    return parent


def account_integrity(company_id):
    """Read-only audit of a company's chart of accounts. Flags self-referencing,
    cyclic, orphaned (parent missing) and duplicate-code accounts."""
    rows = db().execute(
        "SELECT id, code, name, parent_code FROM accounts WHERE company_id=? ORDER BY code",
        (company_id,)).fetchall()
    by_code = {}
    dups = []
    for r in rows:
        if r["code"] in by_code:
            dups.append(r["code"])
        by_code[r["code"]] = r["parent_code"]
    issues = []
    for r in rows:
        code, parent = r["code"], r["parent_code"]
        if not parent:
            continue
        if parent == code:
            issues.append({"code": code, "name": r["name"], "kind": "self_parent",
                           "detail": "parent_code points to itself (%s)" % code})
            continue
        if parent not in by_code:
            issues.append({"code": code, "name": r["name"], "kind": "orphan_parent",
                           "detail": "parent %s does not exist" % parent})
            continue
        seen, cur, chain = set(), parent, []
        while cur:
            chain.append(cur)
            if cur == code:
                issues.append({"code": code, "name": r["name"], "kind": "cycle",
                               "detail": "loops back to itself via %s" % " → ".join(chain)})
                break
            if cur in seen:
                break
            seen.add(cur)
            cur = by_code.get(cur)
    for code in sorted(set(dups)):
        issues.append({"code": code, "name": "", "kind": "duplicate_code",
                       "detail": "code %s appears more than once" % code})
    return {"company_id": company_id, "accounts": len(rows),
            "issues": issues, "ok": not issues}


@app.get("/api/accounts/integrity")
@login_required
def accounts_integrity_api():
    cid = int(request.args.get("company_id"))
    check_company_access(cid)
    return jsonify(account_integrity(cid))


@app.post("/api/accounts")
@role_required("admin", "finance")
def create_account():
    d = request.get_json(force=True)
    check_company_access(d["company_id"])
    if d.get("type") not in database.ACCOUNT_TYPES:
        raise ValueError("Invalid account type")
    if not d.get("code") or not d.get("name"):
        raise ValueError("Code and name are required")
    code = d["code"].strip()
    if code.count("-") > 2:
        raise ValueError("Maximum 3 levels: e.g. 5100, 5100-01, 5100-01-01")
    # derivative accounts: 5100-01-01 -> parent 5100-01 (auto, unless given)
    parent = d.get("parent_code") or (code.rsplit("-", 1)[0] if "-" in code else None)
    parent = _validate_account_parent(d["company_id"], code, parent)
    cur = db().execute(
        "INSERT INTO accounts (company_id, code, name, type, parent_code, is_intercompany)"
        " VALUES (?,?,?,?,?,?)",
        (d["company_id"], code, d["name"].strip(), d["type"],
         parent, 1 if d.get("is_intercompany") else 0))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/accounts/<int:aid>")
@role_required("admin", "finance")
def update_account(aid):
    row = db().execute("SELECT company_id, code FROM accounts WHERE id=?", (aid,)).fetchone()
    if not row:
        raise ValueError("Account not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    parent = _validate_account_parent(row["company_id"], row["code"],
                                      d.get("parent_code"), exclude_id=aid)
    db().execute(
        "UPDATE accounts SET name=?, type=?, parent_code=?, is_intercompany=?, is_active=? WHERE id=?",
        (d["name"], d["type"], parent,
         1 if d.get("is_intercompany") else 0, 1 if d.get("is_active", True) else 0, aid))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/accounts/<int:aid>")
@role_required("admin", "finance")
def delete_account(aid):
    row = db().execute("SELECT company_id FROM accounts WHERE id=?", (aid,)).fetchone()
    if not row:
        raise ValueError("Account not found")
    check_company_access(row["company_id"])
    used = db().execute(
        "SELECT COUNT(*) AS n FROM journal_lines WHERE account_id=?", (aid,)).fetchone()["n"]
    budgeted = db().execute(
        # a budget line of zero is not a budget - week grain makes all-zero rows
        # common, and counting them would make ordinary accounts undeletable
        "SELECT COUNT(*) AS n FROM budgets WHERE account_id=? AND amount<>0",
        (aid,)).fetchone()["n"]
    if used or budgeted:
        raise ValueError("Account has transactions or budgets — deactivate it instead")
    db().execute("DELETE FROM accounts WHERE id=?", (aid,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/accounts/apply-standard")
@role_required("admin", "finance")
def apply_standard():
    d = request.get_json(force=True)
    check_company_access(d["company_id"])
    added = database.apply_standard_coa(db(), d["company_id"])
    db().commit()
    return jsonify({"added": added})


@app.post("/api/accounts/apply-standard-all")
@role_required("admin")
def apply_standard_all():
    """Apply the standard chart of accounts to EVERY company so the COA — and
    the intercompany accounts (1900/2900) — line up across the group."""
    rows = db().execute("SELECT id, code FROM companies ORDER BY code").fetchall()
    result, total = [], 0
    for r in rows:
        added = database.apply_standard_coa(db(), r["id"])
        total += added
        result.append({"code": r["code"], "added": added})
    db().commit()
    return jsonify({"companies": result, "total_added": total})


# --------------------------------------------------------------------------
# Projects
# --------------------------------------------------------------------------

@app.get("/api/projects")
@login_required
def list_projects():
    ids, _ = scope_from_request()
    rows = db().execute(
        """SELECT p.*, c.code AS company_code, c.name AS company_name,
                  i.id AS investment_id, i.name AS investment_name,
                  pt.name AS type_name, pt.color AS type_color,
                  (SELECT updated_at FROM entity_images WHERE kind='project' AND entity_id=p.id) AS image_v
           FROM projects p JOIN companies c ON c.id = p.company_id
           LEFT JOIN investments i ON i.linked_project_id = p.id
           LEFT JOIN project_types pt ON pt.id = p.type_id
           WHERE p.company_id IN (%s) ORDER BY c.code, p.code""" % ",".join("?" * len(ids)),
        ids).fetchall()
    out = [dict(r) for r in rows]
    _attach_custom_values(out, "project")
    return jsonify(out)


@app.post("/api/projects")
@role_required("admin", "finance")
def create_project():
    d = request.get_json(force=True)
    check_company_access(d["company_id"])
    if not d.get("code") or not d.get("name"):
        raise ValueError("Code and name are required")
    cur = db().execute(
        "INSERT INTO projects (company_id, code, name, status, start_date, end_date,"
        " description, contract_value, type_id) VALUES (?,?,?,?,?,?,?,?,?)",
        (d["company_id"], d["code"].strip(), d["name"].strip(),
         d.get("status", "active"), d.get("start_date") or None,
         d.get("end_date") or None, d.get("description", ""),
         max(0.0, float(d.get("contract_value") or 0)), _type_id_or_none(d.get("type_id"))))
    _save_custom_values(d.get("custom", {}), "project", cur.lastrowid)
    _save_remu_scheme(cur.lastrowid, d)
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/projects/<int:pid>")
@role_required("admin", "finance")
def update_project(pid):
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    db().execute(
        "UPDATE projects SET name=?, status=?, start_date=?, end_date=?, description=?,"
        " contract_value=? WHERE id=?",
        (d["name"], d.get("status", "active"), d.get("start_date") or None,
         d.get("end_date") or None, d.get("description", ""),
         max(0.0, float(d.get("contract_value") or 0)), pid))
    # only when it is sent: an older caller that knows nothing of sectors must
    # not wipe the project's
    if "type_id" in d:
        db().execute("UPDATE projects SET type_id=? WHERE id=?", (_type_id_or_none(d["type_id"]), pid))
    _save_remu_scheme(pid, d)
    _save_custom_values(d.get("custom", {}), "project", pid)
    db().commit()
    return jsonify({"ok": True})


@app.put("/api/projects/<int:pid>/type")
@role_required("admin", "finance")
def set_project_type(pid):
    """The sector picker on the Project Details list - one field, saved at once."""
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    type_id = _type_id_or_none((request.get_json(force=True) or {}).get("type_id"))
    db().execute("UPDATE projects SET type_id=? WHERE id=?", (type_id, pid))
    db().commit()
    return jsonify({"ok": True, "type_id": type_id})


@app.get("/api/projects/<int:pid>/closeout.pdf")
@login_required
def project_closeout_pdf(pid):
    """The close-out report of a project marked Done: gross profit with its chart
    and table on the first page, then every account's lines."""
    row = db().execute("SELECT company_id, code, status FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    if row["status"] != "completed":
        raise ValueError("The close-out report is made when the project is Done - mark it Done first")
    data = reports.project_closeout(db(), pid)
    data["tracks"] = [_money_row(r) for r in db().execute(
        "SELECT m.*, c.code AS company_code, p.code AS project_code, p.name AS project_name"
        " FROM money_tracker m JOIN companies c ON c.id = m.company_id"
        " LEFT JOIN projects p ON p.id = m.project_id"
        " WHERE m.project_id=? AND m.status <> 'cancelled' ORDER BY m.id", (pid,))]
    buf = pdf_export.export_project_closeout_pdf(
        data, g.user["full_name"] or g.user["username"], _dmy(datetime.now().date().isoformat()))
    name = re.sub(r"[^A-Za-z0-9_-]+", "_", row["code"]).strip("_") or "project"
    return _pdf(buf, "closeout_%s.pdf" % name)


# --------------------------------------------------------------------------
# Project types (sectors) - Settings -> Project types
# --------------------------------------------------------------------------

_HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


def _type_id_or_none(v):
    if v in (None, "", 0, "0"):
        return None
    tid = int(v)
    if not db().execute("SELECT 1 FROM project_types WHERE id=?", (tid,)).fetchone():
        raise ValueError("Unknown project type")
    return tid


def _project_types():
    return [dict(r) for r in db().execute(
        "SELECT t.*, (SELECT COUNT(*) FROM projects p WHERE p.type_id = t.id) AS projects,"
        " (SELECT COUNT(*) FROM money_tracker m WHERE m.type_id = t.id AND m.project_id IS NULL) AS tracks"
        " FROM project_types t ORDER BY t.sort, t.name COLLATE NOCASE")]


def _type_fields(d, current=None):
    name = (d.get("name", current["name"] if current else "") or "").strip()
    if not name:
        raise ValueError("A project type needs a name")
    color = (d.get("color") or (current["color"] if current else "#00a2b6")).strip()
    if not _HEX_COLOR.match(color):
        raise ValueError("Colour must look like #00a2b6")
    return name[:60], color


@app.get("/api/project-types")
@login_required
def list_project_types():
    return jsonify(_project_types())


@app.post("/api/project-types")
@role_required("admin", "finance")
def create_project_type():
    d = request.get_json(force=True) or {}
    name, color = _type_fields(d)
    if db().execute("SELECT 1 FROM project_types WHERE name=? COLLATE NOCASE", (name,)).fetchone():
        raise ValueError("There is already a project type called %s" % name)
    sort = db().execute("SELECT COALESCE(MAX(sort), -1) + 1 FROM project_types").fetchone()[0]
    cur = db().execute("INSERT INTO project_types (name, color, sort) VALUES (?,?,?)", (name, color, sort))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/project-types/<int:tid>")
@role_required("admin", "finance")
def update_project_type(tid):
    cur = db().execute("SELECT * FROM project_types WHERE id=?", (tid,)).fetchone()
    if not cur:
        raise ValueError("Project type not found")
    d = request.get_json(force=True) or {}
    name, color = _type_fields(d, cur)
    if db().execute("SELECT 1 FROM project_types WHERE name=? COLLATE NOCASE AND id<>?", (name, tid)).fetchone():
        raise ValueError("There is already a project type called %s" % name)
    db().execute("UPDATE project_types SET name=?, color=?, sort=?, is_active=? WHERE id=?",
                 (name, color, int(d.get("sort", cur["sort"]) or 0),
                  1 if d.get("is_active", cur["is_active"]) else 0, tid))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/project-types/<int:tid>")
@role_required("admin", "finance")
def delete_project_type(tid):
    used = db().execute("SELECT (SELECT COUNT(*) FROM projects WHERE type_id=?)"
                        " + (SELECT COUNT(*) FROM money_tracker WHERE type_id=?)", (tid, tid)).fetchone()[0]
    if used:
        raise ValueError("This type is still on %d project(s) or track(s) - move them to another type, "
                         "or switch it off instead" % used)
    db().execute("DELETE FROM project_types WHERE id=?", (tid,))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/projects/<int:pid>")
@role_required("admin", "finance")
def delete_project(pid):
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    n = db().execute(
        "SELECT COUNT(*) AS n FROM journal_lines WHERE project_id=?", (pid,)).fetchone()["n"]
    if n:
        raise ValueError(
            "Project has %d transaction line(s) — reassign or delete those journal entries first." % n)
    # clear references that have no transactions behind them, then delete
    db().execute("DELETE FROM budgets WHERE project_id=?", (pid,))
    db().execute("UPDATE investments SET linked_project_id=NULL WHERE linked_project_id=?", (pid,))
    # its invoice tracks stay (they are the money history) under the project's name
    db().execute("UPDATE money_tracker SET title = CASE WHEN title='' THEN"
                 " (SELECT code || ' — ' || name FROM projects WHERE id=?) ELSE title END,"
                 " project_id=NULL WHERE project_id=?", (pid, pid))
    db().execute("DELETE FROM entity_images WHERE kind='project' AND entity_id=?", (pid,))
    db().execute(
        "DELETE FROM custom_field_values WHERE entity_id=? AND field_id IN"
        " (SELECT id FROM custom_fields WHERE entity='project')", (pid,))
    db().execute("DELETE FROM projects WHERE id=?", (pid,))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/projects/performance")
@login_required
def projects_performance():
    ids, label = scope_from_request()
    year = year_param()
    return jsonify({"scope": label, "year": year,
                    "rows": reports.project_performance(db(), ids, year)})


@app.get("/api/projects/<int:pid>/monthly")
@login_required
def project_monthly(pid):
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    return jsonify(reports.project_monthly(db(), pid, year_param()))


@app.get("/api/projects/<int:pid>/performance")
@login_required
def project_performance_detail(pid):
    """Per-account revenue & cost for one project (Performance scheme).
    Attributed by project, so lines booked in another entity are included."""
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    return jsonify(reports.project_budget_vs_actual(
        db(), row["company_id"], pid, year_param()))


@app.get("/api/projects/<int:pid>/account-ledger")
@login_required
def project_account_ledger_api(pid):
    """Transactions behind one account on one project — the drill-down popup."""
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    code = (request.args.get("code") or "").strip()
    if not code:
        raise ValueError("code is required")
    return jsonify(reports.project_account_ledger(db(), pid, code, year_param()))


# --------------------------------------------------------------------------
# Journal entries
# --------------------------------------------------------------------------

@app.get("/api/journals")
@login_required
def list_journals():
    ids, _ = scope_from_request()
    where = ["je.company_id IN (%s)" % ",".join("?" * len(ids))]
    params = list(ids)
    if request.args.get("year"):
        where.append("strftime('%Y', je.date) = ?")
        params.append(request.args["year"])
    if request.args.get("month"):
        where.append("CAST(strftime('%m', je.date) AS INTEGER) = ?")
        params.append(int(request.args["month"]))
    if request.args.get("status"):
        where.append("je.status = ?")
        params.append(request.args["status"])
    if request.args.get("q"):
        where.append("(je.description LIKE ? OR je.entry_no LIKE ? OR je.reference LIKE ?)")
        q = "%" + request.args["q"] + "%"
        params.extend([q, q, q])
    rows = db().execute(
        """SELECT je.id, je.entry_no, je.date, je.description, je.reference, je.status,
                  c.code AS company,
                  (SELECT ROUND(SUM(debit),2) FROM journal_lines WHERE entry_id=je.id) AS amount,
                  (SELECT COUNT(*) FROM journal_lines WHERE entry_id=je.id) AS line_count
           FROM journal_entries je JOIN companies c ON c.id = je.company_id
           WHERE %s ORDER BY je.date DESC, je.id DESC LIMIT 500""" % " AND ".join(where),
        params).fetchall()
    return jsonify([dict(r) for r in rows])


@app.get("/api/journals/<int:jid>")
@login_required
def get_journal(jid):
    je = db().execute(
        """SELECT je.*, c.code AS company FROM journal_entries je
           JOIN companies c ON c.id = je.company_id WHERE je.id=?""", (jid,)).fetchone()
    if not je:
        raise ValueError("Entry not found")
    check_company_access(je["company_id"])
    lines = db().execute(
        """SELECT jl.*, a.code AS account_code, a.name AS account_name, p.code AS project_code,
                  iv.name AS investment_name
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           LEFT JOIN projects p ON p.id = jl.project_id
           LEFT JOIN investments iv ON iv.id = jl.investment_id
           WHERE jl.entry_id=? ORDER BY jl.id""", (jid,)).fetchall()
    out = dict(je)
    out["lines"] = [dict(l) for l in lines]
    wrap = [out]
    _attach_custom_values(wrap, "journal")
    return jsonify(wrap[0])


def _validate_journal_lines(company_id, lines):
    """Accounts must belong to the entry's own company; projects may belong to
    any company the user can see.

    Accounts are per company, so a line pointing at another entity's 6100 would
    post into the wrong set of books. Projects are different: NX-01 is an SBR-NX
    project whose costs are paid out of MDA, and reports already attribute a
    project line to the PROJECT's company - so tagging a project across
    companies is exactly how that situation is recorded correctly.
    """
    acc_ids = sorted({int(l["account_id"]) for l in lines if l.get("account_id")})
    if acc_ids:
        found = {r["id"]: r for r in db().execute(
            "SELECT id, company_id, code FROM accounts WHERE id IN (%s)"
            % ",".join("?" * len(acc_ids)), acc_ids)}
        for aid in acc_ids:
            r = found.get(aid)
            if not r:
                raise ValueError("Account %s not found" % aid)
            if r["company_id"] != int(company_id):
                raise ValueError("Account %s belongs to another company's chart of accounts "
                                 "- choose this company's %s instead" % (r["code"], r["code"]))
    prj_ids = sorted({int(l["project_id"]) for l in lines if l.get("project_id")})
    if prj_ids:
        allowed = set(accessible_company_ids())
        found = {r["id"]: r for r in db().execute(
            "SELECT id, code, company_id FROM projects WHERE id IN (%s)"
            % ",".join("?" * len(prj_ids)), prj_ids)}
        for pid in prj_ids:
            r = found.get(pid)
            if not r:
                raise ValueError("Project %s not found" % pid)
            if r["company_id"] not in allowed:
                raise ValueError("Project %s is not accessible" % r["code"])
    # a line is charged to a project OR to an investment (Investment Center), never both
    for l in lines:
        if l.get("project_id") and l.get("investment_id"):
            raise ValueError("A line goes to a project or to an investment, not both")
    inv_ids = sorted({int(l["investment_id"]) for l in lines if l.get("investment_id")})
    if inv_ids:
        allowed = set(accessible_company_ids())
        found = {r["id"]: r for r in db().execute(
            "SELECT id, name, company_id FROM investments WHERE id IN (%s)"
            % ",".join("?" * len(inv_ids)), inv_ids)}
        for iid in inv_ids:
            r = found.get(iid)
            if not r:
                raise ValueError("Investment %s not found" % iid)
            if r["company_id"] not in allowed:
                raise ValueError("Investment %s is not accessible" % r["name"])
    # (v1.13) a line on the AR / AP control account may name its invoice / bill
    for l in lines:
        if l.get("receivable_id") and l.get("payable_id"):
            raise ValueError("A line names an invoice or a bill, not both")
        for kind, col in (("ar", "receivable_id"), ("ap", "payable_id")):
            if l.get(col) and l.get("account_id"):
                arap.check_line(db(), company_id, kind, l[col], l["account_id"])


@app.post("/api/journals")
@role_required("admin", "finance")
def create_journal():
    d = request.get_json(force=True)
    check_company_access(d["company_id"])
    lines = d.get("lines", [])
    if len(lines) < 2:
        raise ValueError("An entry needs at least two lines")
    total_d = round(sum(float(l.get("debit") or 0) for l in lines), 2)
    total_c = round(sum(float(l.get("credit") or 0) for l in lines), 2)
    if abs(total_d - total_c) > 0.01:
        raise ValueError("Entry is not balanced: debit %s vs credit %s" % (total_d, total_c))
    if total_d == 0:
        raise ValueError("Entry amount cannot be zero")
    _validate_journal_lines(d["company_id"], lines)
    n = db().execute("SELECT COUNT(*)+1 FROM journal_entries WHERE company_id=?",
                     (d["company_id"],)).fetchone()[0]
    entry_no = d.get("entry_no") or "JV-%s-%05d" % (d["date"][:7].replace("-", ""), n)
    source = d.get("source") if d.get("source") in ENTRY_SOURCES else "manual"
    cur = db().execute(
        "INSERT INTO journal_entries (company_id, entry_no, date, description, reference, status, source, created_by)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (d["company_id"], entry_no, d["date"], d.get("description", ""),
         d.get("reference", ""), d.get("status", "draft"), source, g.user["id"]))
    for l in lines:
        db().execute(
            "INSERT INTO journal_lines (entry_id, account_id, project_id, investment_id, receivable_id, payable_id,"
            " description, debit, credit) VALUES (?,?,?,?,?,?,?,?,?)",
            (cur.lastrowid, l["account_id"], l.get("project_id") or None, l.get("investment_id") or None,
             l.get("receivable_id") or None, l.get("payable_id") or None,
             l.get("description", ""), round(float(l.get("debit") or 0), 2),
             round(float(l.get("credit") or 0), 2)))
    _save_custom_values(d.get("custom", {}), "journal", cur.lastrowid)
    if source == "grab_business" and isinstance(d.get("grab"), dict):
        _save_grab_detail(cur.lastrowid, d["company_id"], d["grab"], total_d)
    db().commit()
    return jsonify({"id": cur.lastrowid, "entry_no": entry_no}), 201


_GRAB_TEXT = ("booking_id", "service", "service_type", "employee", "employee_group",
              "employee_email", "time", "city", "pickup", "dropoff", "merchant", "items",
              "cost_code", "trip_description")


def _save_grab_detail(entry_id, company_id, gd, amount):
    """Who took the ride and where it went, kept beside the journal it was booked
    as. The amount on the journal stays the one that counts."""
    vals = [str(gd.get(k) or "").strip()[:500] for k in _GRAB_TEXT]
    try:
        tips = float(gd.get("tips") or 0)
    except (TypeError, ValueError):
        tips = 0.0
    db().execute(
        "INSERT INTO grab_transactions (entry_id, company_id, %s, amount, tips)"
        " VALUES (?,?,%s,?,?)" % (", ".join(_GRAB_TEXT), ",".join("?" * len(_GRAB_TEXT))),
        [entry_id, company_id] + vals + [amount, tips])


@app.put("/api/journals/<int:jid>")
@role_required("admin", "finance")
def update_journal(jid):
    """Edit an entry (incl. posted ones — Admin/Accountant only)."""
    je = db().execute("SELECT * FROM journal_entries WHERE id=?", (jid,)).fetchone()
    if not je:
        raise ValueError("Entry not found")
    check_company_access(je["company_id"])
    d = request.get_json(force=True)
    lines = d.get("lines", [])
    if len(lines) < 2:
        raise ValueError("An entry needs at least two lines")
    total_d = round(sum(float(l.get("debit") or 0) for l in lines), 2)
    total_c = round(sum(float(l.get("credit") or 0) for l in lines), 2)
    if abs(total_d - total_c) > 0.01:
        raise ValueError("Entry is not balanced: debit %s vs credit %s" % (total_d, total_c))
    if total_d == 0:
        raise ValueError("Entry amount cannot be zero")
    # The entry can be moved to another company - the fix for a cost booked in
    # the wrong entity's books. Its lines must then use THAT company's accounts.
    new_cid = int(d.get("company_id") or je["company_id"])
    moved = new_cid != je["company_id"]
    if moved:
        check_company_access(new_cid)
    if moved:   # an invoice / bill belongs to its company - a moved entry drops the link
        for l in lines:
            l.pop("receivable_id", None)
            l.pop("payable_id", None)
    _validate_journal_lines(new_cid, lines)
    entry_no = je["entry_no"]
    if moved and db().execute(
            "SELECT 1 FROM journal_entries WHERE company_id=? AND entry_no=? AND id<>?",
            (new_cid, entry_no, jid)).fetchone():
        # entry numbers are unique per company; keep the old one if it is free
        date = d.get("date", je["date"])
        n = db().execute("SELECT COUNT(*)+1 FROM journal_entries WHERE company_id=?",
                         (new_cid,)).fetchone()[0]
        while True:
            entry_no = "JV-%s-%05d" % (date[:7].replace("-", ""), n)
            if not db().execute("SELECT 1 FROM journal_entries WHERE company_id=? AND entry_no=?",
                                (new_cid, entry_no)).fetchone():
                break
            n += 1
    db().execute(
        "UPDATE journal_entries SET company_id=?, entry_no=?, date=?, description=?, reference=?"
        " WHERE id=?",
        (new_cid, entry_no, d.get("date", je["date"]), d.get("description", ""),
         d.get("reference", ""), jid))
    db().execute("DELETE FROM journal_lines WHERE entry_id=?", (jid,))
    for l in lines:
        db().execute(
            "INSERT INTO journal_lines (entry_id, account_id, project_id, investment_id, receivable_id, payable_id,"
            " description, debit, credit) VALUES (?,?,?,?,?,?,?,?,?)",
            (jid, l["account_id"], l.get("project_id") or None, l.get("investment_id") or None,
             l.get("receivable_id") or None, l.get("payable_id") or None,
             l.get("description", ""), round(float(l.get("debit") or 0), 2),
             round(float(l.get("credit") or 0), 2)))
    _save_custom_values(d.get("custom", {}), "journal", jid)
    db().commit()
    return jsonify({"ok": True, "entry_no": entry_no, "moved": moved,
                    "renumbered": entry_no != je["entry_no"]})


@app.post("/api/journals/<int:jid>/post")
@role_required("admin", "finance")
def post_journal(jid):
    je = db().execute("SELECT * FROM journal_entries WHERE id=?", (jid,)).fetchone()
    if not je:
        raise ValueError("Entry not found")
    check_company_access(je["company_id"])
    db().execute("UPDATE journal_entries SET status='posted' WHERE id=?", (jid,))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/journals/<int:jid>")
@role_required("admin", "finance")
def delete_journal(jid):
    je = db().execute("SELECT * FROM journal_entries WHERE id=?", (jid,)).fetchone()
    if not je:
        raise ValueError("Entry not found")
    check_company_access(je["company_id"])
    if je["status"] == "posted" and g.user["role"] != "admin":
        raise ValueError("Only admin can delete a posted entry")
    db().execute("DELETE FROM journal_entries WHERE id=?", (jid,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/journals/bulk")
@role_required("admin", "finance")
def bulk_journals():
    """Apply an action to many entries at once: delete, draft (un-post), post."""
    d = request.get_json(force=True)
    action = d.get("action")
    if action not in ("delete", "draft", "post"):
        raise ValueError("action must be 'delete', 'draft' or 'post'")
    try:
        ids = [int(i) for i in d.get("ids", [])]
    except (TypeError, ValueError):
        raise ValueError("ids must be a list of entry ids")
    if not ids:
        raise ValueError("No entries selected")
    allowed = set(accessible_company_ids())
    done, errors = 0, []
    for jid in ids:
        je = db().execute("SELECT * FROM journal_entries WHERE id=?", (jid,)).fetchone()
        if not je:
            errors.append("Entry %d not found" % jid)
            continue
        if je["company_id"] not in allowed:
            errors.append("%s: company not accessible" % je["entry_no"])
            continue
        if action == "delete":
            if je["status"] == "posted" and g.user["role"] != "admin":
                errors.append("%s: only an Admin can delete a posted entry" % je["entry_no"])
                continue
            db().execute("DELETE FROM journal_entries WHERE id=?", (jid,))
        else:
            db().execute("UPDATE journal_entries SET status=? WHERE id=?",
                         ("posted" if action == "post" else "draft", jid))
        done += 1
    db().commit()
    return jsonify({"done": done, "errors": errors})


# --------------------------------------------------------------------------
# Budgets
# --------------------------------------------------------------------------

MIXED_CERTAINTY = "mixed"


@app.get("/api/budgets")
@login_required
def get_budgets():
    """The Budget Center grid: one row per (account, project), 12 months x 4 weeks.

    `amounts` is kept alongside `weeks` as the month roll-up. Every older reader
    - the Excel export most of all - already speaks months, and a roll-up is the
    honest month figure; reading one arbitrary week as if it were the month is
    not.
    """
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    year = year_param()
    rows = db().execute(
        """SELECT b.account_id, a.code, a.name, a.type, b.project_id, b.month, b.week,
                  b.amount, b.certainty, b.cf_class, a.cash_flow_class AS acct_cf_class
           FROM budgets b JOIN accounts a ON a.id = b.account_id
           WHERE b.company_id=? AND b.year=? ORDER BY a.code, b.month, b.week""",
        (company_id, year)).fetchall()
    grid, seen_certainty = {}, {}
    for r in rows:
        key = (r["account_id"], r["project_id"])
        g_ = grid.setdefault(key, {
            "account_id": r["account_id"], "code": r["code"], "name": r["name"],
            "type": r["type"], "project_id": r["project_id"],
            "cf_class": r["cf_class"] or r["acct_cf_class"] or "",
            "weeks": [[0.0] * fpa_cash.WEEKS_IN_MONTH for _ in range(12)],
            "amounts": [0.0] * 12})
        m, w = r["month"] - 1, r["week"] - 1
        if 0 <= m < 12 and 0 <= w < fpa_cash.WEEKS_IN_MONTH:
            g_["weeks"][m][w] = round(g_["weeks"][m][w] + (r["amount"] or 0), 2)
            g_["amounts"][m] = round(g_["amounts"][m] + (r["amount"] or 0), 2)
        seen_certainty.setdefault(key, set()).add(r["certainty"] or "planned")
    for key, g_ in grid.items():
        c = seen_certainty.get(key) or {"planned"}
        # one line can hold cells of different certainty; saying "mixed" out loud
        # beats picking one of them and pretending the rest agree
        g_["certainty"] = c.pop() if len(c) == 1 else MIXED_CERTAINTY
        g_["total"] = round(sum(g_["amounts"]), 2)
    return jsonify({"year": year, "company_id": company_id,
                    "weeks_in_month": fpa_cash.WEEKS_IN_MONTH,
                    "certainties": list(fpa_cash.CERTAINTIES),
                    "rows": sorted(grid.values(), key=lambda x: x["code"])})


@app.delete("/api/budgets")
@role_required("admin", "finance")
def delete_budget_row():
    """Clear a budget line. Without month/week it clears the whole year, with
    them just that month or that single week."""
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    year = year_param()
    account_id = int(request.args.get("account_id"))
    project_id = request.args.get("project_id") or None
    if project_id:
        project_id = int(project_id)
        project_in_company(project_id, company_id)
    where = ["company_id=?", "account_id=?", "year=?", "project_id IS ?"]
    params = [company_id, account_id, year, project_id]
    month = request.args.get("month")
    if month:
        where.append("month=?")
        params.append(int(month))
        week = request.args.get("week")
        if week:
            where.append("week=?")
            params.append(int(week))
    cur = db().execute("DELETE FROM budgets WHERE %s" % " AND ".join(where), params)
    db().commit()
    return jsonify({"deleted": cur.rowcount})


@app.put("/api/budgets")
@role_required("admin", "finance")
def save_budgets():
    """Save the Budget Center grid at week grain.

    Accepts `weeks` (12 x 4) and still accepts the old `amounts` (12 months), in
    which case a month lands in WEEK 1 - the same rule everywhere else in the app
    when there is no week-level information to go on.
    """
    d = request.get_json(force=True)
    company_id = int(d["company_id"])
    check_company_access(company_id)
    year = int(d["year"])
    nweeks = fpa_cash.WEEKS_IN_MONTH
    checked_projects = set()
    written = 0
    for row in d.get("rows", []):
        pidv = row.get("project_id") or None
        if pidv and pidv not in checked_projects:
            project_in_company(int(pidv), company_id)  # block budgeting a foreign project
            checked_projects.add(pidv)
        pidv = int(pidv) if pidv else None
        account_id = int(row["account_id"])
        certainty = row.get("certainty")
        # "mixed" means the row's cells disagree and the user did not touch it -
        # passing None leaves each cell's stored certainty exactly as it was
        default_certainty = None
        if certainty in (None, "", MIXED_CERTAINTY):
            certainty = None
            # ...but a cell that has to be CREATED has no stored value to keep.
            # Falling back to the 'planned' default would quietly turn a new week
            # of otherwise-contracted revenue into money the Bound run ignores,
            # so a new cell inherits whatever carries the most money on that line.
            dom = db().execute(
                "SELECT certainty FROM budgets WHERE company_id=? AND account_id=?"
                " AND project_id IS ? AND year=? GROUP BY certainty"
                " ORDER BY SUM(ABS(amount)) DESC LIMIT 1",
                (company_id, account_id, pidv, year)).fetchone()
            default_certainty = dom["certainty"] if dom else None
        elif certainty not in fpa_cash.CERTAINTIES:
            raise ValueError("Invalid certainty '%s'" % certainty)
        cf_class = row.get("cf_class")
        if cf_class and cf_class not in database.CASH_FLOW_CLASSES:
            raise ValueError("Invalid cash-flow class '%s'" % cf_class)
        weeks = row.get("weeks")
        if weeks is None:
            weeks = [[float(a or 0)] + [0.0] * (nweeks - 1)
                     for a in (row.get("amounts") or [])[:12]]
        for mi, wk in enumerate(weeks[:12]):
            for wi, amount in enumerate((wk or [])[:nweeks]):
                database.upsert_budget(db(), company_id, account_id, pidv, year,
                                       mi + 1, float(amount or 0), week=wi + 1,
                                       certainty=certainty, cf_class=cf_class,
                                       default_certainty=default_certainty)
                written += 1
    db().commit()
    return jsonify({"ok": True, "cells": written})


# --------------------------------------------------------------------------
# Reports & dashboard
# --------------------------------------------------------------------------

def get_thresholds():
    """Merge stored watch thresholds over the Pengawasan defaults. Stored data is
    optional/best-effort — any problem (missing table on an unmigrated db, bad or
    non-dict JSON) falls back cleanly to the defaults rather than 500-ing."""
    merged = {k: dict(v) for k, v in reports.DEFAULT_THRESHOLDS.items()}
    try:
        row = db().execute("SELECT value FROM app_settings WHERE key='thresholds'").fetchone()
        parsed = json.loads(row["value"]) if row and row["value"] else {}
        if isinstance(parsed, dict):
            for k, v in parsed.items():
                if k in merged and isinstance(v, dict):
                    for kk in ("healthy", "watch"):
                        if v.get(kk) is not None:
                            merged[k][kk] = float(v[kk])
    except Exception:
        pass
    return merged


@app.get("/api/settings/thresholds")
@login_required
def get_thresholds_api():
    return jsonify({"thresholds": get_thresholds(), "defaults": reports.DEFAULT_THRESHOLDS})


@app.post("/api/settings/thresholds")
@role_required("admin")
def set_thresholds_api():
    d = request.get_json(force=True)
    incoming = d.get("thresholds", {})
    clean = {}
    for k in reports.DEFAULT_THRESHOLDS:
        v = incoming.get(k)
        if isinstance(v, dict):
            try:
                clean[k] = {"healthy": float(v["healthy"]), "watch": float(v["watch"])}
            except (KeyError, TypeError, ValueError):
                continue
    db().execute("INSERT INTO app_settings (key, value) VALUES ('thresholds', ?)"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(clean),))
    db().commit()
    return jsonify({"ok": True, "thresholds": get_thresholds()})


def get_bank_config():
    """Per-database bank-import config. default_cash_code is the cash/bank
    (contra) account new imports default to; blank means fall back to the UI
    default (1120 for bank, 1130 for wallet)."""
    cfg = {"default_cash_code": ""}
    try:
        row = db().execute("SELECT value FROM app_settings WHERE key='bank_parse_config'").fetchone()
        parsed = json.loads(row["value"]) if row and row["value"] else {}
        if isinstance(parsed, dict) and isinstance(parsed.get("default_cash_code"), str):
            cfg["default_cash_code"] = parsed["default_cash_code"]
    except Exception:
        pass
    return cfg


def _cash_overrides():
    """{code: counted?} for the cash/bank accounts switched away from their
    default in Settings -> Cash & Bank. Empty = every default stands."""
    try:
        row = db().execute("SELECT value FROM app_settings WHERE key='dashboard_cash_overrides'").fetchone()
        parsed = json.loads(row["value"]) if row and row["value"] else {}
        if isinstance(parsed, dict):
            return {str(k): bool(v) for k, v in parsed.items()}
    except Exception:
        pass
    return {}


def _cash_default(code):
    """Every cash/bank (11xx) account counts, except a credit card - a debt."""
    return not reports.is_card_code(code)


def get_cash_codes():
    """The account codes counted as 'Cash & Bank' everywhere (dashboard, CEO
    cash control, the Oracle), or None = every 11xx account except credit cards.

    Settings records only what was switched OFF (or a card switched on), and the
    list is worked out from the accounts that exist NOW - so an account added
    later counts from its first entry instead of being silently left out."""
    ov = _cash_overrides()
    if not ov:
        return None
    codes = [r[0] for r in db().execute(
        "SELECT DISTINCT code FROM accounts WHERE type='asset' AND code LIKE '11%' ORDER BY code")]
    keep = [c for c in codes if ov.get(c, _cash_default(c))]
    return keep or ["-"]          # everything switched off: count nothing, not everything


def _cash_breakdown(ids, date_to):
    """Each cash/bank account in scope with its balance on date_to and whether it
    is counted - what the dashboard's Cash & Bank figure is made of."""
    codes = get_cash_codes()
    counted = (lambda c: c in codes) if codes else _cash_default
    ph = ",".join("?" * len(ids))
    ic = " AND a.is_intercompany = 0" if len(ids) > 1 else ""
    rows = db().execute(
        "SELECT c.code AS company_code, a.code, a.name,"
        " COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl"
        "   JOIN journal_entries je ON je.id = jl.entry_id"
        "   WHERE jl.account_id = a.id AND je.status = 'posted' AND je.date <= ?), 0) AS balance"
        " FROM accounts a JOIN companies c ON c.id = a.company_id"
        " WHERE a.type = 'asset' AND a.code LIKE '11%%' AND a.company_id IN (%s)%s"
        " ORDER BY a.code, c.code" % (ph, ic), [date_to] + list(ids)).fetchall()
    out = []
    for r in rows:
        bal = round(r["balance"] or 0, 2)
        if abs(bal) < 0.005 and r["code"] == "1100":
            continue                # the group header itself
        out.append({"company_code": r["company_code"], "code": r["code"], "name": r["name"],
                    "balance": bal, "counted": bool(counted(r["code"])), "card": reports.is_card_code(r["code"])})
    return out


# the dashboard "company information resume" tiles, in display order
DASHBOARD_KPIS = [
    ("revenue_ytd", "Revenue YTD"), ("net_profit", "Net Profit"),
    ("gross_margin", "Gross Margin"), ("operating_profit", "Operating Profit"),
    ("cash_buffer", "Cash Buffer"), ("dso", "DSO"), ("current_ratio", "Current Ratio"),
    ("working_capital", "Working Capital · Today"), ("cash_bank", "Cash & Bank"),
    ("receivables", "Receivables"), ("payables", "Payables"),
    ("active_loan", "Active Loan · Payables"), ("budget_used", "Budget Used"),
]
_DASHBOARD_KPI_KEYS = {k for k, _ in DASHBOARD_KPIS}


def get_dashboard_kpis():
    """Which company-resume tiles the dashboard shows, or None = all of them."""
    try:
        row = db().execute("SELECT value FROM app_settings WHERE key='dashboard_kpis'").fetchone()
        parsed = json.loads(row["value"]) if row and row["value"] else None
        if isinstance(parsed, list) and parsed:
            keep = [k for k in parsed if k in _DASHBOARD_KPI_KEYS]
            return keep or None
    except Exception:
        pass
    return None


@app.get("/api/settings/dashboard-kpis")
@login_required
def get_dashboard_kpis_api():
    return jsonify({"all": [{"key": k, "label": l} for k, l in DASHBOARD_KPIS],
                    "selected": get_dashboard_kpis() or []})


@app.post("/api/settings/dashboard-kpis")
@role_required("admin")
def set_dashboard_kpis_api():
    d = request.get_json(force=True)
    keys = [k for k in (d.get("keys") or []) if k in _DASHBOARD_KPI_KEYS]
    db().execute("INSERT INTO app_settings (key, value) VALUES ('dashboard_kpis', ?)"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(keys),))
    db().commit()
    return jsonify({"ok": True, "selected": keys})


@app.get("/api/settings/cash-accounts")
@login_required
def get_cash_accounts_api():
    """Every cash/bank (11xx) account code, the companies that have it and what
    is in it today, and whether it counts as Cash & Bank."""
    ids = accessible_company_ids()
    ov = _cash_overrides()
    by = {}
    for r in _cash_breakdown(ids, datetime.now().date().isoformat()):
        e = by.setdefault(r["code"], {"code": r["code"], "name": r["name"], "card": r["card"],
                                      "default": _cash_default(r["code"]), "balance": 0.0, "companies": []})
        e["companies"].append({"company_code": r["company_code"], "name": r["name"], "balance": r["balance"]})
        e["balance"] = round(e["balance"] + r["balance"], 2)
        # one code, several companies: name the row after the account holding the most
        if abs(r["balance"]) > max(abs(x["balance"]) for x in e["companies"][:-1] or [{"balance": -1}]):
            e["name"] = r["name"]
    for e in by.values():
        e["counted"] = ov.get(e["code"], e["default"])
    legacy = db().execute("SELECT value FROM app_settings WHERE key='dashboard_cash_codes_legacy'").fetchone()
    return jsonify({"accounts": list(by.values()), "overrides": ov,
                    "legacy": json.loads(legacy[0]) if legacy and legacy[0] else None})


@app.post("/api/settings/cash-accounts")
@role_required("admin")
def set_cash_accounts_api():
    """{counted: {code: true/false}} - only the choices that differ from the
    default are kept, so a new account always starts out counted."""
    d = request.get_json(force=True) or {}
    counted = d.get("counted") or {}
    ov = {str(k).strip(): bool(v) for k, v in counted.items()
          if str(k).strip() and bool(v) != _cash_default(str(k).strip())}
    db().execute("INSERT INTO app_settings (key, value) VALUES ('dashboard_cash_overrides', ?)"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (json.dumps(ov),))
    db().commit()
    return jsonify({"ok": True, "overrides": ov})


@app.get("/api/settings/bank-config")
@login_required
def get_bank_config_api():
    return jsonify(get_bank_config())


@app.post("/api/settings/bank-config")
@role_required("admin", "finance")
def set_bank_config_api():
    d = request.get_json(force=True)
    code = (d.get("default_cash_code") or "").strip()
    if code:
        row = db().execute(
            "SELECT 1 FROM accounts WHERE code=? AND type='asset' AND is_active=1 LIMIT 1",
            (code,)).fetchone()
        if not row:
            raise ValueError("Account %s is not an active asset account in this database" % code)
    db().execute("INSERT INTO app_settings (key, value) VALUES ('bank_parse_config', ?)"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 (json.dumps({"default_cash_code": code}),))
    db().commit()
    return jsonify({"ok": True, "default_cash_code": code})


@app.get("/api/reports/dashboard")
@login_required
def report_dashboard():
    ids, label = scope_from_request()
    data = reports.dashboard(db(), ids, year_param(), thresholds=get_thresholds(),
                             project_attribution=_attribution_from_request(True),
                             cash_codes=get_cash_codes())
    data["scope"] = label
    data["kpi_visible"] = get_dashboard_kpis()
    # what the Cash & Bank figure is made of, and any cash left out of it
    data["cash_accounts"] = _cash_breakdown(ids, "%d-12-31" % year_param())
    # Active Loan = what is still owed on bills recorded in the Payables module -
    # the obligations people actually enter and chase - rather than the 2100
    # ledger balance, which the Payables tile already shows.
    try:
        ph = ",".join("?" * len(ids))
        row = db().execute(
            "SELECT COUNT(*) AS n, COALESCE(SUM(amount - COALESCE(paid,0)),0) AS outstanding,"
            " COALESCE(SUM(CASE WHEN due_date IS NOT NULL AND due_date <> '' AND due_date < date('now')"
            " THEN amount - COALESCE(paid,0) ELSE 0 END),0) AS overdue"
            " FROM payables WHERE company_id IN (%s) AND amount - COALESCE(paid,0) > 0.005" % ph,
            ids).fetchone()
        data["kpis"]["active_loan"] = round(row["outstanding"] or 0, 2)
        data["kpis"]["active_loan_bills"] = row["n"]
        data["kpis"]["active_loan_overdue"] = round(row["overdue"] or 0, 2)
    except Exception:
        data["kpis"].update(active_loan=0.0, active_loan_bills=0, active_loan_overdue=0.0)
    return jsonify(data)


@app.get("/api/reports/account-monthly")
@login_required
def report_account_monthly():
    ids, label = scope_from_request()
    code = (request.args.get("code") or "").strip()
    if not code:
        raise ValueError("code is required")
    data = reports.account_monthly(db(), ids, year_param(), code,
                                   project_attribution=_attribution_from_request(True))
    data["scope"] = label
    return jsonify(data)


# --------------------------------------------------------------------------
# Accountant Section (audit) — consolidated across ALL accessible companies,
# trial balance + audit ledger by date / account / inputter / source.
# --------------------------------------------------------------------------

# ---- (v1.13) SAK EP Harmony: the books as the SAK Entitas Privat set -------
def _sakep_scope():
    """?company_id=<id> for one entity, or 'all' for the group consolidated."""
    ids, label = scope_from_request()
    return ids, label, len(ids) > 1


def _sakep_info(ids, consolidated):
    return sak_ep.entity_info(db(), "group" if consolidated else ids[0])


@app.get("/api/sakep/accounts")
@login_required
def sakep_accounts():
    ids, label, _ = _sakep_scope()
    return jsonify({"scope": label, "accounts": sak_ep.accounts(db(), ids),
                    "lines": [dict(sak_ep.LINE[k]) for k, *_ in sak_ep.LINES]})


@app.put("/api/sakep/mapping")
@role_required("admin", "finance")
def sakep_mapping():
    d = request.get_json(force=True) or {}
    sak_ep.set_mapping(db(), d.get("items") or {})
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/sakep/statements")
@login_required
def sakep_statements():
    ids, label, cons = _sakep_scope()
    y = year_param()
    info = _sakep_info(ids, cons)
    st = sak_ep.statements(db(), ids, y)
    return jsonify({"scope": label, "consolidated": cons, "info": info, **st})


@app.get("/api/sakep/harmony")
@login_required
def sakep_harmony():
    """One entity, or (company_id=all) every entity plus the group."""
    ids, label, cons = _sakep_scope()
    y = year_param()
    out = []
    if cons:
        for c in db().execute("SELECT id, code, name FROM companies WHERE id IN (%s) ORDER BY code"
                              % ",".join("?" * len(ids)), ids).fetchall():
            h = sak_ep.harmony(db(), [c["id"]], y, sak_ep.entity_info(db(), c["id"]))
            out.append({"company_id": c["id"], "code": c["code"], "name": c["name"], **h})
        g = sak_ep.harmony(db(), ids, y, sak_ep.entity_info(db(), "group"), consolidated=True)
        out.append({"company_id": "all", "code": "GROUP", "name": "Konsolidasian", **g})
    else:
        h = sak_ep.harmony(db(), ids, y, _sakep_info(ids, False))
        out.append({"company_id": ids[0], "code": label, "name": label, **h})
    return jsonify({"scope": label, "year": y, "entities": out})


@app.put("/api/sakep/info")
@role_required("admin", "finance")
def sakep_info_save():
    ids, _, cons = _sakep_scope()
    info = sak_ep.save_info(db(), "group" if cons else ids[0], request.get_json(force=True) or {})
    db().commit()
    return jsonify(info)


@app.get("/api/sakep/export.xlsx")
@login_required
def sakep_export():
    ids, label, cons = _sakep_scope()
    y = year_param()
    info = _sakep_info(ids, cons)
    st = sak_ep.statements(db(), ids, y)
    hm = sak_ep.harmony(db(), ids, y, info, consolidated=cons)
    name = ("Konsolidasian - " if cons else "") + label
    safe = re.sub(r"[^A-Za-z0-9]+", "_", label).strip("_")[:30] or "entity"
    return _xlsx(excel_io.export_sak_ep(name, st, hm, info), "SAK_EP_%s_%d.xlsx" % (safe, y))


@app.get("/api/accountant/meta")
@login_required
def accountant_meta():
    return jsonify(reports.audit_meta(db(), accessible_company_ids()))


@app.get("/api/accountant/trial-balance")
@login_required
def accountant_trial_balance():
    date_from, date_to = date_range_from_request()
    data = reports.trial_balance(db(), accessible_company_ids(), date_from, date_to)
    data.update(date_from=date_from, date_to=date_to)
    return jsonify(data)


@app.get("/api/accountant/ledger")
@login_required
def accountant_ledger():
    date_from, date_to = date_range_from_request()
    data = reports.audit_ledger(
        db(), accessible_company_ids(), date_from, date_to,
        code=(request.args.get("code") or None),
        created_by=(request.args.get("user") or None),
        source=(request.args.get("source") or None))
    data.update(date_from=date_from, date_to=date_to)
    return jsonify(data)


@app.get("/api/reports/trial-balance")
@login_required
def report_tb():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    if request.args.get("detailed") in ("1", "true", "yes"):
        data = reports.trial_balance_detailed(db(), ids, date_from, date_to)
    else:
        data = reports.trial_balance(db(), ids, date_from, date_to)
    data.update(scope=label, date_from=date_from, date_to=date_to)
    return jsonify(data)


OPENING_REF = "OPENING-BALANCE"  # marks the single opening-balance entry per company


@app.get("/api/reports/opening-balances")
@login_required
def get_opening_balances():
    try:
        company_id = int(request.args.get("company_id"))
    except (TypeError, ValueError):
        raise ValueError("company_id is required")
    check_company_access(company_id)
    je = db().execute(
        "SELECT id, date FROM journal_entries WHERE company_id=? AND reference=? ORDER BY id DESC LIMIT 1",
        (company_id, OPENING_REF)).fetchone()
    lines, date = [], None
    if je:
        date = je["date"]
        # one row per code (collapse any duplicate account lines)
        lines = [dict(r) for r in db().execute(
            "SELECT a.code, MIN(a.name) AS name, MIN(a.type) AS type,"
            "       SUM(jl.debit) AS debit, SUM(jl.credit) AS credit"
            " FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id"
            " WHERE jl.entry_id=? GROUP BY a.code ORDER BY a.code", (je["id"],)).fetchall()]
    return jsonify({"date": date, "lines": lines})


OPENING_BS_TYPES = ("asset", "liability", "equity")


@app.post("/api/reports/opening-balances")
@role_required("admin", "finance")
def save_opening_balances():
    """Create/replace the opening-balance journal entry for one company. Lines
    may only touch balance-sheet accounts (income-statement opening balances
    belong in Retained Earnings). Any debit/credit imbalance is posted to the
    balancing account (Retained Earnings by default) so the entry always
    balances. Replaces any previous opening entry for the company."""
    d = request.get_json(force=True)
    try:
        company_id = int(d["company_id"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("company_id is required")
    check_company_access(company_id)
    date = (d.get("date") or "%d-01-01" % datetime.now().year)[:10]
    balancing_code = (d.get("balancing_code") or "3200").strip()
    acc = {r["code"]: r for r in db().execute(
        "SELECT id, code, type FROM accounts WHERE company_id=?", (company_id,))}
    # net debit-minus-credit per account id (collapses repeats of the same code)
    net = {}
    for l in d.get("lines", []):
        deb = round(float(l.get("debit") or 0), 2)
        cre = round(float(l.get("credit") or 0), 2)
        if deb == 0 and cre == 0:
            continue
        a = acc.get((l.get("code") or "").strip())
        if not a:
            continue
        if a["type"] not in OPENING_BS_TYPES:
            raise ValueError("Opening balances may only be set on balance-sheet "
                             "accounts — %s is a %s account" % (a["code"], a["type"]))
        net[a["id"]] = round(net.get(a["id"], 0.0) + deb - cre, 2)
    if not net:
        raise ValueError("Enter at least one opening balance")
    diff = round(sum(net.values()), 2)  # debit-positive; >0 means debits exceed credits
    if abs(diff) >= 0.01:
        b = acc.get(balancing_code)
        if not b:
            raise ValueError("Balancing account %s does not exist in this company" % balancing_code)
        if b["type"] not in OPENING_BS_TYPES:
            raise ValueError("Balancing account %s must be a balance-sheet account" % balancing_code)
        net[b["id"]] = round(net.get(b["id"], 0.0) - diff, 2)
    # replace any prior opening-balance entry for this company (atomic per request)
    for o in db().execute("SELECT id FROM journal_entries WHERE company_id=? AND reference=?",
                          (company_id, OPENING_REF)).fetchall():
        db().execute("DELETE FROM journal_lines WHERE entry_id=?", (o["id"],))
        db().execute("DELETE FROM journal_entries WHERE id=?", (o["id"],))
    # next OB sequence for the month (max existing OB-YYYYMM-* + 1, not a row count)
    prefix = "OB-%s-" % date[:7].replace("-", "")
    last = db().execute(
        "SELECT entry_no FROM journal_entries WHERE company_id=? AND entry_no LIKE ?"
        " ORDER BY entry_no DESC LIMIT 1", (company_id, prefix + "%")).fetchone()
    seq = (int(last["entry_no"].rsplit("-", 1)[1]) + 1) if last else 1
    entry_no = "%s%05d" % (prefix, seq)
    cur = db().execute(
        "INSERT INTO journal_entries (company_id, entry_no, date, description, reference, status, source, created_by)"
        " VALUES (?,?,?,?,?, 'posted', 'manual', ?)",
        (company_id, entry_no, date, "Opening balances", OPENING_REF, g.user["id"]))
    for aid, val in net.items():
        if abs(val) < 0.005:
            continue
        deb, cre = (val, 0.0) if val > 0 else (0.0, round(-val, 2))
        db().execute(
            "INSERT INTO journal_lines (entry_id, account_id, description, debit, credit)"
            " VALUES (?,?,?,?,?)", (cur.lastrowid, aid, "Opening balance", round(deb, 2), cre))
    db().commit()
    return jsonify({"ok": True, "entry_no": entry_no,
                    "plugged_to": balancing_code if abs(diff) >= 0.01 else None,
                    "difference": diff})


@app.get("/api/reports/account-ledger")
@login_required
def report_account_ledger():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    code = (request.args.get("code") or "").strip()
    if not code:
        raise ValueError("An account code is required")
    return jsonify(_account_ledger_data(ids, label, code, date_from, date_to))


def _account_ledger_data(ids, label, code, date_from, date_to):
    data = reports.account_ledger(db(), ids, code, date_from, date_to)
    data.update(scope=label, date_from=date_from, date_to=date_to)
    # (v1.12b) the account's budget for the year and how much of it is used
    data.update(reports.ledger_budget_used(data, reports.account_budget(db(), ids, code, int(date_from[:4]))))
    return data


@app.get("/api/reports/account-ledger.xlsx")
@login_required
def report_account_ledger_xlsx():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    code = (request.args.get("code") or "").strip()
    if not code:
        raise ValueError("An account code is required")
    data = _account_ledger_data(ids, label, code, date_from, date_to)
    safe = re.sub(r"[^A-Za-z0-9_-]+", "_", code)
    return _xlsx(excel_io.export_account_ledger(data), "account_%s_%s.xlsx" % (safe, date_from[:4]))


# --------------------------------------------------------------------------
# Accounts Receivable aging (Piutang)
# --------------------------------------------------------------------------

def _ar_as_of():
    return (request.args.get("as_of") or datetime.now().date().isoformat())[:10]


def _receivable_fields(d):
    return (d.get("client", "").strip(), d.get("invoice_no", "").strip(),
            (d.get("invoice_date") or None), (d.get("due_date") or None),
            round(float(d.get("amount") or 0), 2), round(float(d.get("paid") or 0), 2),
            d.get("notes", "").strip())


def _save_return_terms(table, rid, d):
    """(v1.12b) interest / profit-sharing terms, each only when it is sent."""
    if "ret_type" in d:
        t = (d.get("ret_type") or "").strip()
        if t not in reports.RETURN_TYPES:
            raise ValueError("The scheme must be none, interest or profit sharing")
        db().execute("UPDATE %s SET ret_type=? WHERE id=?" % table, (t, rid))
    if "ret_rate" in d:
        v = float(d.get("ret_rate") or 0)
        if not 0 <= v <= 100:
            raise ValueError("The rate is a percentage from 0 to 100")
        db().execute("UPDATE %s SET ret_rate=? WHERE id=?" % table, (v, rid))
    if "ret_basis" in d:
        b = d.get("ret_basis") or "annual"
        if b not in ("annual", "flat"):
            raise ValueError("Interest is a yearly rate or a flat rate")
        db().execute("UPDATE %s SET ret_basis=? WHERE id=?" % table, (b, rid))
    if "ret_base" in d:
        v = d.get("ret_base")
        v = None if v in (None, "") else round(float(v), 2)
        if v is not None and v < 0:
            raise ValueError("The profit base cannot be negative")
        db().execute("UPDATE %s SET ret_base=? WHERE id=?" % table, (v, rid))


@app.get("/api/receivables")
@login_required
def list_receivables():
    ids, label = scope_from_request()
    data = reports.receivables_aging(db(), ids, _ar_as_of())
    data["scope"] = label
    return jsonify(data)


@app.post("/api/receivables")
@role_required("admin", "finance")
def create_receivable():
    d = request.get_json(force=True)
    company_id = int(d["company_id"])
    check_company_access(company_id)
    if not (d.get("client") or "").strip():
        raise ValueError("Client name is required")
    cur = db().execute(
        "INSERT INTO receivables (company_id, client, invoice_no, invoice_date, due_date, amount, paid, notes)"
        " VALUES (?,?,?,?,?,?,?,?)", (company_id,) + _receivable_fields(d))
    _save_return_terms("receivables", cur.lastrowid, d)
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/receivables/<int:rid>")
@role_required("admin", "finance")
def update_receivable(rid):
    row = db().execute("SELECT company_id FROM receivables WHERE id=?", (rid,)).fetchone()
    if not row:
        raise ValueError("Receivable not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    db().execute(
        "UPDATE receivables SET client=?, invoice_no=?, invoice_date=?, due_date=?,"
        " amount=?, paid=?, notes=? WHERE id=?", _receivable_fields(d) + (rid,))
    _save_return_terms("receivables", rid, d)
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/receivables/<int:rid>")
@role_required("admin", "finance")
def delete_receivable(rid):
    row = db().execute("SELECT company_id FROM receivables WHERE id=?", (rid,)).fetchone()
    if not row:
        raise ValueError("Receivable not found")
    check_company_access(row["company_id"])
    db().execute("UPDATE journal_lines SET receivable_id=NULL WHERE receivable_id=?", (rid,))
    db().execute("DELETE FROM receivables WHERE id=?", (rid,))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/export/receivables")
@login_required
def export_receivables():
    ids, label = scope_from_request()
    aging = reports.receivables_aging(db(), ids, _ar_as_of())
    return _xlsx(excel_io.export_receivables(aging, label),
                 "ar_aging_%s.xlsx" % aging["as_of"])


# --------------------------------------------------------------------------
# Accounts Payable aging (Hutang)
# --------------------------------------------------------------------------

def _payable_fields(d):
    return (d.get("vendor", "").strip(), d.get("bill_no", "").strip(),
            (d.get("bill_date") or None), (d.get("due_date") or None),
            round(float(d.get("amount") or 0), 2), round(float(d.get("paid") or 0), 2),
            d.get("notes", "").strip())


@app.get("/api/payables")
@login_required
def list_payables():
    ids, label = scope_from_request()
    data = reports.payables_aging(db(), ids, _ar_as_of())
    data["scope"] = label
    return jsonify(data)


@app.post("/api/payables")
@role_required("admin", "finance")
def create_payable():
    d = request.get_json(force=True)
    company_id = int(d["company_id"])
    check_company_access(company_id)
    if not (d.get("vendor") or "").strip():
        raise ValueError("Vendor name is required")
    cur = db().execute(
        "INSERT INTO payables (company_id, vendor, bill_no, bill_date, due_date, amount, paid, notes)"
        " VALUES (?,?,?,?,?,?,?,?)", (company_id,) + _payable_fields(d))
    _save_return_terms("payables", cur.lastrowid, d)
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/payables/<int:pid>")
@role_required("admin", "finance")
def update_payable(pid):
    row = db().execute("SELECT company_id FROM payables WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Payable not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    db().execute(
        "UPDATE payables SET vendor=?, bill_no=?, bill_date=?, due_date=?,"
        " amount=?, paid=?, notes=? WHERE id=?", _payable_fields(d) + (pid,))
    _save_return_terms("payables", pid, d)
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/payables/<int:pid>")
@role_required("admin", "finance")
def delete_payable(pid):
    row = db().execute("SELECT company_id FROM payables WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Payable not found")
    check_company_access(row["company_id"])
    db().execute("UPDATE journal_lines SET payable_id=NULL WHERE payable_id=?", (pid,))
    db().execute("DELETE FROM payables WHERE id=?", (pid,))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/export/payables")
@login_required
def export_payables():
    ids, label = scope_from_request()
    aging = reports.payables_aging(db(), ids, _ar_as_of())
    return _xlsx(excel_io.export_payables(aging, label),
                 "ap_aging_%s.xlsx" % aging["as_of"])


@app.get("/api/reports/pnl")
@login_required
def report_pnl():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    attribution = _attribution_from_request(True)
    data = reports.profit_and_loss(db(), ids, date_from, date_to,
                                   project_attribution=attribution)
    data.update(scope=label, date_from=date_from, date_to=date_to,
                project_attribution=attribution)
    return jsonify(data)


@app.get("/api/reports/balance-sheet")
@login_required
def report_bs():
    ids, label = scope_from_request()
    as_of = as_of_from_request()
    data = reports.balance_sheet(db(), ids, as_of)
    data.update(scope=label, as_of=as_of)
    return jsonify(data)


@app.get("/api/reports/budget-vs-actual")
@login_required
def report_bva():
    ids, label = scope_from_request()
    data = reports.budget_vs_actual(db(), ids, year_param())
    data["scope"] = label
    return jsonify(data)


@app.get("/api/reports/project-budget-vs-actual")
@login_required
def report_project_bva():
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    project_id = int(request.args.get("project_id"))
    prow = project_in_company(project_id, company_id)
    data = reports.project_budget_vs_actual(db(), company_id, project_id, year_param())
    data.update(company=_company_name(company_id), project="%s — %s" % (prow["code"], prow["name"]))
    return jsonify(data)


@app.get("/api/reports/cash-flow")
@login_required
def report_cash_flow():
    ids, label = scope_from_request()
    data = reports.cash_flow(db(), ids, year_param(), cash_codes=get_cash_codes())
    data["scope"] = label
    return jsonify(data)


@app.get("/api/reports/cash-flow-weekly")
@login_required
def report_cash_flow_weekly():
    ids, label = scope_from_request()
    data = reports.weekly_cash_flow(db(), ids, year_param(), cash_codes=get_cash_codes())
    data["scope"] = label
    return jsonify(data)


@app.post("/api/cash-budget")
@role_required("admin", "finance")
def save_cash_budget():
    """Upsert the weekly cash budget for one company/year."""
    d = request.get_json(force=True)
    try:
        company_id = int(d["company_id"])
    except (KeyError, TypeError, ValueError):
        raise ValueError("company_id is required")
    check_company_access(company_id)
    year = int(d.get("year") or 2026)
    for w in d.get("weeks", []):
        week = int(w.get("week") or 0)
        if not (1 <= week <= reports.CASH_WEEKS):  # reader iterates 1..52; keep in sync
            continue
        cin = round(float(w.get("cash_in") or 0), 2)
        cout = round(float(w.get("cash_out") or 0), 2)
        db().execute(
            "INSERT INTO cash_budget (company_id, year, week, cash_in, cash_out) VALUES (?,?,?,?,?)"
            " ON CONFLICT(company_id, year, week) DO UPDATE SET cash_in=excluded.cash_in, cash_out=excluded.cash_out",
            (company_id, year, week, cin, cout))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/export/cash-flow")
@login_required
def export_cash_flow():
    ids, label = scope_from_request()
    cf = reports.cash_flow(db(), ids, year_param(), cash_codes=get_cash_codes())
    return _xlsx(excel_io.export_cash_flow(cf, label), "cash_flow_%d.xlsx" % cf["year"])


# --------------------------------------------------------------------------
# Excel export
# --------------------------------------------------------------------------

# --------------------------------------------------------------------------
# (v1.13) Receivables / payables tied to the journal - control account per
# company and the harmonization check (arap.py)
# --------------------------------------------------------------------------

@app.get("/api/arap/accounts")
@login_required
def arap_accounts():
    cid = int(request.args.get("company_id") or 0)
    check_company_access(cid)
    out = {"company_id": cid}
    for k in ("ar", "ap"):
        acc, chosen = arap.control_account(db(), cid, k)
        out[k] = {"account": acc, "chosen": chosen, "open": arap.open_items(db(), cid, k),
                  "candidates": [dict(r) for r in db().execute(
                      "SELECT id, code, name FROM accounts WHERE company_id=? AND is_active=1 AND type=? ORDER BY code",
                      (cid, arap.KINDS[k]["type"]))]}
    return jsonify(out)


@app.put("/api/arap/accounts")
@role_required("admin", "finance")
def arap_set_account():
    d = request.get_json(force=True) or {}
    cid = int(d.get("company_id") or 0)
    check_company_access(cid)
    arap.set_control_account(db(), cid, d.get("kind"), d.get("account_id"))
    db().commit()
    acc, chosen = arap.control_account(db(), cid, d.get("kind"))
    return jsonify({"ok": True, "account": acc, "chosen": chosen})


@app.get("/api/arap/harmony")
@login_required
def arap_harmony():
    kind = request.args.get("kind", "ar")
    arap.kind_of(kind)
    ids, label = scope_from_request()
    as_of = _ar_as_of()
    aging = reports.receivables_aging if kind == "ar" else reports.payables_aging
    names = {r["id"]: r for r in db().execute("SELECT id, code, name FROM companies")}
    blocks, counts = [], {}
    for cid in ids:
        b = arap.harmony(db(), cid, kind, as_of, aging(db(), [cid], as_of)["items"])
        if not b["rows"] and not b["unlinked"] and not b["ledger_balance"]:
            continue
        b["company_code"], b["company_name"] = names[cid]["code"], names[cid]["name"]
        for k2, v in b["counts"].items():
            counts[k2] = counts.get(k2, 0) + v
        blocks.append(b)
    return jsonify({"kind": kind, "as_of": as_of, "scope": label, "companies": blocks, "counts": counts})


@app.post("/api/arap/harmonize")
@role_required("admin", "finance")
def arap_harmonize():
    d = request.get_json(force=True) or {}
    kind = d.get("kind")
    K = arap.kind_of(kind)
    row = db().execute("SELECT company_id FROM %s WHERE id=?" % K["table"], (int(d.get("id") or 0),)).fetchone()
    if not row:
        raise ValueError("Not found")
    check_company_access(row["company_id"])
    out = arap.harmonize(db(), kind, int(d["id"]))
    db().commit()
    return jsonify(dict(out, ok=True))


@app.put("/api/arap/link")
@role_required("admin", "finance")
def arap_link():
    d = request.get_json(force=True) or {}
    arap.link_line(db(), int(d.get("line_id") or 0), d.get("kind"), d.get("item_id"), set(accessible_company_ids()))
    db().commit()
    return jsonify({"ok": True})


def _xlsx(buf, name):
    return send_file(buf, mimetype=XLSX, as_attachment=True, download_name=name)


def _pdf(buf, name):
    return send_file(buf, mimetype="application/pdf", as_attachment=True, download_name=name)


# --- PDF financial statements ---------------------------------------------

@app.get("/api/export/pdf/pnl")
@login_required
def export_pnl_pdf():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    pnl = reports.profit_and_loss(db(), ids, date_from, date_to,
                                  project_attribution=_attribution_from_request(True))
    return _pdf(pdf_export.export_pnl_pdf(pnl, label, "Period %s to %s" % (_dmy(date_from), _dmy(date_to))),
                "profit_loss_%s_to_%s.pdf" % (date_from, date_to))


@app.get("/api/export/pdf/balance-sheet")
@login_required
def export_bs_pdf():
    ids, label = scope_from_request()
    as_of = as_of_from_request()
    bs = reports.balance_sheet(db(), ids, as_of)
    return _pdf(pdf_export.export_balance_sheet_pdf(bs, label, "As of %s" % _dmy(as_of)),
                "balance_sheet_%s.pdf" % as_of)


@app.get("/api/export/pdf/trial-balance")
@login_required
def export_tb_pdf():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    tb = reports.trial_balance(db(), ids, date_from, date_to)
    return _pdf(pdf_export.export_trial_balance_pdf(tb, label, "Period %s to %s" % (_dmy(date_from), _dmy(date_to))),
                "trial_balance_%s_to_%s.pdf" % (date_from, date_to))


@app.get("/api/export/pdf/cash-flow")
@login_required
def export_cf_pdf():
    ids, label = scope_from_request()
    cf = reports.cash_flow(db(), ids, year_param(), cash_codes=get_cash_codes())
    return _pdf(pdf_export.export_cash_flow_pdf(cf, label), "cash_flow_%d.pdf" % cf["year"])


@app.get("/api/export/pdf/budget-vs-actual")
@login_required
def export_bva_pdf():
    project_id = request.args.get("project_id")
    if project_id:
        company_id = int(request.args.get("company_id"))
        check_company_access(company_id)
        prow = project_in_company(int(project_id), company_id)
        bva = reports.project_budget_vs_actual(db(), company_id, int(project_id), year_param())
        return _pdf(pdf_export.export_budget_vs_actual_pdf(
            bva, _company_name(company_id), "%s - %s" % (prow["code"], prow["name"])),
            "budget_vs_realization_project_%d.pdf" % bva["year"])
    ids, label = scope_from_request()
    bva = reports.budget_vs_actual(db(), ids, year_param())
    return _pdf(pdf_export.export_budget_vs_actual_pdf(bva, label),
                "budget_vs_realization_%d.pdf" % bva["year"])


@app.get("/api/export/trial-balance")
@login_required
def export_tb():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    tb = reports.trial_balance(db(), ids, date_from, date_to)
    return _xlsx(excel_io.export_trial_balance(tb, label, "Period %s to %s" % (_dmy(date_from), _dmy(date_to))),
                 "trial_balance_%s_to_%s.xlsx" % (date_from, date_to))


@app.get("/api/export/pnl")
@login_required
def export_pnl():
    ids, label = scope_from_request()
    date_from, date_to = date_range_from_request()
    pnl = reports.profit_and_loss(db(), ids, date_from, date_to,
                                  project_attribution=_attribution_from_request(True))
    return _xlsx(excel_io.export_pnl(pnl, label, "Period %s to %s" % (_dmy(date_from), _dmy(date_to))),
                 "profit_loss_%s_to_%s.xlsx" % (date_from, date_to))


@app.get("/api/export/balance-sheet")
@login_required
def export_bs():
    ids, label = scope_from_request()
    as_of = as_of_from_request()
    bs = reports.balance_sheet(db(), ids, as_of)
    return _xlsx(excel_io.export_balance_sheet(bs, label, "As of %s" % _dmy(as_of)),
                 "balance_sheet_%s.xlsx" % as_of)


@app.get("/api/export/budget-vs-actual")
@login_required
def export_bva():
    ids, label = scope_from_request()
    bva = reports.budget_vs_actual(db(), ids, year_param())
    return _xlsx(excel_io.export_budget_vs_actual(bva, label),
                 "budget_vs_actual_%d.xlsx" % bva["year"])


@app.get("/api/export/budget")
@login_required
def export_budget():
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    year = year_param()
    project_id = request.args.get("project_id")
    grid = get_budgets().get_json()
    suffix = ""
    if project_id == "all":
        # every project's budget in one file, each row carrying its project code,
        # so the whole per-project set round-trips through one workbook
        rows = [r for r in grid["rows"] if r["project_id"]]
        label = "%s / all projects" % _company_name(company_id)
        suffix = "_all_projects"
    elif project_id:
        pid = int(project_id)
        prow = project_in_company(pid, company_id)
        rows = [r for r in grid["rows"] if r["project_id"] == pid]
        label = "%s / %s" % (_company_name(company_id), prow["code"])
        suffix = "_%s" % re.sub(r"[^A-Za-z0-9_-]+", "_", prow["code"])
    else:
        rows = [r for r in grid["rows"] if not r["project_id"]]
        label = _company_name(company_id)
    pcodes = {r["id"]: r["code"] for r in db().execute(
        "SELECT id, code FROM projects WHERE company_id=?", (company_id,))}
    return _xlsx(excel_io.export_budget_grid(rows, label, year, pcodes),
                 "budget_%d%s.xlsx" % (year, suffix))


@app.get("/api/export/journals")
@login_required
def export_journals():
    ids, label = scope_from_request()
    y = year_param()
    entries = db().execute(
        """SELECT je.id, je.entry_no, je.date, je.status, je.description, je.reference
           FROM journal_entries je WHERE je.company_id IN (%s)
           AND strftime('%%Y', je.date)=? ORDER BY je.date, je.id"""
        % ",".join("?" * len(ids)), ids + [str(y)]).fetchall()
    out = []
    for e in entries:
        lines = db().execute(
            """SELECT jl.description, jl.debit, jl.credit, a.code AS account_code,
                      a.name AS account_name, p.code AS project_code
               FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id
               LEFT JOIN projects p ON p.id=jl.project_id
               WHERE jl.entry_id=? ORDER BY jl.id""", (e["id"],)).fetchall()
        d = dict(e)
        d["lines"] = [dict(l) for l in lines]
        out.append(d)
    return _xlsx(excel_io.export_journals(out, label, "Year %d" % y), "journals_%d.xlsx" % y)


@app.get("/api/export/coa")
@login_required
def export_coa():
    company_id = int(request.args.get("company_id"))
    check_company_access(company_id)
    rows = [dict(r) for r in db().execute(
        "SELECT * FROM accounts WHERE company_id=? ORDER BY code", (company_id,))]
    return _xlsx(excel_io.export_coa(rows, _company_name(company_id)), "chart_of_accounts.xlsx")


@app.get("/api/export/project-performance")
@login_required
def export_projects():
    ids, label = scope_from_request()
    y = year_param()
    rows = reports.project_performance(db(), ids, y)
    return _xlsx(excel_io.export_project_performance(rows, label, y),
                 "project_performance_%d.xlsx" % y)


@app.get("/api/templates/<kind>")
@login_required
def download_template(kind):
    if kind == "journals":
        return _xlsx(excel_io.template_journals(), "journal_import_template.xlsx")
    if kind == "coa":
        return _xlsx(excel_io.template_coa(), "coa_import_template.xlsx")
    if kind == "budget":
        # the template carries the company's project codes, so column B can be
        # filled by copying rather than by guessing
        projects, pcode = [], None
        if request.args.get("company_id"):
            cid = int(request.args["company_id"])
            check_company_access(cid)
            projects = [dict(r) for r in db().execute(
                "SELECT code, name FROM projects WHERE company_id=? ORDER BY code", (cid,))]
            if request.args.get("project_id"):
                pcode = project_in_company(int(request.args["project_id"]), cid)["code"]
        return _xlsx(excel_io.template_budget(year_param(), projects, pcode),
                     "budget_import_template.xlsx")
    raise ValueError("Unknown template")


# --------------------------------------------------------------------------
# Excel import
# --------------------------------------------------------------------------

def _import_file():
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    if not f.filename.lower().endswith((".xlsx", ".xlsm")):
        raise ValueError("Please upload an .xlsx file")
    return f


@app.post("/api/import/journals")
@role_required("admin", "finance")
def import_journals():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    created, errors = excel_io.import_journals(db(), company_id, _import_file(), g.user["id"])
    return jsonify({"created": created, "errors": errors})


@app.post("/api/import/coa")
@role_required("admin", "finance")
def import_coa():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    created, updated, errors = excel_io.import_coa(db(), company_id, _import_file())
    return jsonify({"created": created, "updated": updated, "errors": errors})


@app.post("/api/import/budget")
@role_required("admin", "finance")
def import_budget():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    year = int(request.form.get("year", 2026))
    project_id = request.form.get("project_id")
    project_id = int(project_id) if project_id else None
    if project_id:
        project_in_company(project_id, company_id)      # tenant guard, same as the grid
    saved, errors, by_project = excel_io.import_budget(
        db(), company_id, year, _import_file(), project_id)
    return jsonify({"saved_rows": saved, "errors": errors, "by_project": by_project})


# --------------------------------------------------------------------------
# Bank import (BCA receipts)
# --------------------------------------------------------------------------

def _flag_duplicates(company_id, txs):
    refs = [t["reference"] for t in txs if t["reference"]]
    existing = set()
    if refs:
        rows = db().execute(
            "SELECT reference FROM journal_entries WHERE company_id=? AND reference IN (%s)"
            % ",".join("?" * len(refs)), [company_id] + refs).fetchall()
        existing = {r["reference"] for r in rows}
    for t in txs:
        t["duplicate"] = bool(t["reference"]) and t["reference"] in existing
        t.setdefault("direction", "out")


def _resolve_suggested_accounts(company_id, txs):
    """Map each transaction's suggested COA code (e.g. 6610 for a 'Biaya TXN'
    bank charge, or a wallet category) to an account id in this company so the
    UI can pre-select the contra account."""
    codes = {t.get("suggested_code") for t in txs if t.get("suggested_code")}
    id_by_code = {}
    if codes:
        rows = db().execute(
            "SELECT id, code FROM accounts WHERE company_id=? AND code IN (%s)"
            % ",".join("?" * len(codes)), [company_id] + list(codes)).fetchall()
        id_by_code = {r["code"]: r["id"] for r in rows}
    for t in txs:
        if not t.get("suggested_account_id"):
            t["suggested_account_id"] = id_by_code.get(t.get("suggested_code"))


@app.post("/api/bank/parse-bca")
@role_required("admin", "finance")
def parse_bca():
    d = request.get_json(force=True)
    company_id = int(d.get("company_id"))
    check_company_access(company_id)
    txs, warnings = bank_import.parse_bca_text(d.get("text", ""))
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings})


@app.post("/api/bank/parse-csv")
@role_required("admin", "finance")
def parse_bank_csv():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    if not f.filename.lower().endswith((".csv", ".txt")):
        raise ValueError("Please upload the .csv file exported from the bank")
    txs, warnings, meta = bank_import.parse_bca_csv(f.read())
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings, "meta": meta})


@app.post("/api/bank/parse-pdf")
@role_required("admin", "finance")
def parse_bank_pdf():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    if not f.filename.lower().endswith(".pdf"):
        raise ValueError("Please upload the BCA e-statement .pdf file")
    txs, warnings, meta = bank_import.parse_bca_estatement_pdf(f.read())
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings, "meta": meta})


@app.post("/api/bank/parse-wallet")
@role_required("admin", "finance")
def parse_wallet():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    if not f.filename.lower().endswith((".xlsx", ".xlsm")):
        raise ValueError("Please upload the wallet/card transaction .xlsx file")
    txs, warnings, meta = bank_import.parse_wallet_xlsx(f.read())
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings, "meta": meta})


@app.post("/api/bank/parse-cc")
@role_required("admin", "finance")
def parse_cc():
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    if not f.filename.lower().endswith(".pdf"):
        raise ValueError("Please upload the credit-card statement .pdf file")
    txs, warnings, meta = bank_import.parse_cc_card(f.read())
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings, "meta": meta})


@app.post("/api/bank/parse-grab")
@role_required("admin", "finance")
def parse_grab():
    """Grab for Business company-billing CSVs. Several files (Express,
    Transport, Food) may be sent together; they come back as one list."""
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    files = [f for f in request.files.getlist("file") if f and f.filename]
    if not files:
        raise ValueError("No file uploaded")
    txs, warnings, reports = [], [], []
    for f in files:
        if not f.filename.lower().endswith((".csv", ".txt")):
            raise ValueError("%s is not a .csv file - upload the CSV Grab for Business emails you"
                             % f.filename)
        rows, warns, meta = bank_import.parse_grab_csv(f.read(), f.filename)
        txs += rows
        warnings += ["%s: %s" % (f.filename, w) for w in warns]
        reports.append(dict(meta, file=f.filename))
    # the same booking in two files is booked once
    seen, unique = set(), []
    for t in txs:
        if t["reference"] in seen:
            continue
        seen.add(t["reference"])
        unique.append(t)
    unique.sort(key=lambda t: (t["date"], t.get("time") or ""))
    _flag_duplicates(company_id, unique)
    _resolve_grab_accounts(company_id, unique)
    acc = _grab_account(company_id)
    return jsonify({"transactions": unique, "warnings": warnings, "meta": {
        "rows": len(unique), "files": reports,
        "grab_account_id": acc["id"] if acc else None,
        "grab_account": ("%s %s" % (acc["code"], acc["name"])) if acc else None}})


def _grab_account(company_id):
    """The account Grab bookings are credited to: Grab Payable (v1.12)."""
    return db().execute(
        "SELECT id, code, name FROM accounts WHERE company_id=? AND UPPER(TRIM(name))=UPPER(?)",
        (company_id, database.GRAB_PAYABLE_NAME)).fetchone()


def _resolve_grab_accounts(company_id, txs):
    """Food to Food & Beverage, rides and deliveries to Transportation - the first
    of each hint list that exists in this company's chart wins."""
    have = {r["code"]: r["id"] for r in db().execute(
        "SELECT id, code FROM accounts WHERE company_id=? AND is_active=1", (company_id,))}
    for t in txs:
        for code in t.get("suggested_codes") or [t.get("suggested_code")]:
            if code in have:
                t["suggested_code"], t["suggested_account_id"] = code, have[code]
                break


@app.post("/api/bank/grab-account")
@role_required("admin", "finance")
def make_grab_account():
    """Create Grab Payable (and Grab Admin Fee) in a company that has none yet."""
    company_id = int((request.get_json(force=True) or {}).get("company_id"))
    check_company_access(company_id)
    row = database.ensure_grab_payable(db(), company_id)
    database.ensure_grab_fee(db(), company_id)
    db().commit()
    return jsonify({"id": row["id"], "code": row["code"], "name": row["name"]})


@app.get("/api/bank/grab-payable")
@login_required
def grab_payable():
    """What is still owed to Grab - for the month-end payment."""
    company_id = int(request.args.get("company_id") or 0)
    check_company_access(company_id)
    acc = _grab_account(company_id)
    fee = db().execute("SELECT id, code, name FROM accounts WHERE company_id=? AND UPPER(TRIM(name))=UPPER(?)",
                       (company_id, database.GRAB_FEE_NAME)).fetchone()
    owed = 0.0
    if acc:
        owed = db().execute(
            "SELECT COALESCE(SUM(jl.credit - jl.debit), 0) FROM journal_lines jl"
            " JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.account_id=? AND je.status='posted'",
            (acc["id"],)).fetchone()[0]
    return jsonify({"account": dict(acc) if acc else None, "fee_account": dict(fee) if fee else None,
                    "owed": round(owed, 2)})


# --------------------------------------------------------------------------
# Expense Breakdown - the devil in the detail (Petty Cash Monit + Grab)
# --------------------------------------------------------------------------

@app.get("/api/dashboard/ceo")
@login_required
def ceo_dashboard():
    """Cash control, project highlights, the SBU tracker and the Investment
    Center for the CEO Dashboard. Each part fails on its own, so one broken
    SBU never blanks the cash card."""
    ids, label = scope_from_request()
    year = year_param()
    out = {"scope": label, "year": year}
    parts = {
        "cash": lambda: ceo.cash_control(db(), ids, year, get_cash_codes(), get_buffer_policy()),
        "highlights": lambda: ceo.project_highlights(db(), ids, MONEY_PHASES),
        "sbu": lambda: _ceo_sbu(ids, year),
        "investments": lambda: _ceo_investments(ids, year),
    }
    for key, fn in parts.items():
        try:
            out[key] = fn()
        except Exception as e:  # pragma: no cover - shown on the card that failed
            out[key] = {"error": str(e)}
    return jsonify(out)


def _ceo_sbu(ids, year):
    rows = db().execute(
        "SELECT p.*, c.code AS company_code,"
        " (SELECT updated_at FROM entity_images WHERE kind='product' AND entity_id=p.id) AS image_v"
        " FROM products p JOIN companies c ON c.id = p.company_id"
        " WHERE p.company_id IN (%s) ORDER BY p.sort, p.id" % ",".join("?" * len(ids)),
        ids).fetchall()
    out = []
    # budget used = cost so far (COGS + opex + depreciation, YTD) against the
    # whole year's cost budget - the same P&L lines the SBU report shows
    cost = lambda x: (x.get("cogs") or 0) + (x.get("opex") or 0) + (x.get("da") or 0)
    for n, p in enumerate(rows, start=1):
        item = {"id": p["id"], "n": n, "name": p["name"], "code": p["code"], "image_v": p["image_v"],
                "art": p["art"], "stage": p["stage"], "sbu_type": p["sbu_type"], "company_code": p["company_code"]}
        try:
            rep = sbu_report.build(db(), p["id"], accessible_company_ids(), year)
            tiles = {t["key"]: t for t in rep["tiles"]}
            counts = {"safe": 0, "watch": 0, "critical": 0}
            for i in rep["indicators"]:
                counts[i["status"]] = counts.get(i["status"], 0) + 1
            item.update({
                "title": rep["title"], "through_label": rep["through_label"],
                "revenue_ytd": tiles["revenue_ytd"]["value"],
                "budget_revenue_ytd": rep["pnl"]["ytd"]["budget"]["revenue"],
                "gross_margin": tiles["gross_margin"]["value"], "gross_margin_status": tiles["gross_margin"]["status"],
                "mrr": tiles["mrr"]["value"], "cash": tiles["cash"]["value"],
                "outstanding": tiles["outstanding"]["value"], "projects": len(rep["projects"]),
                "health": counts})
            spent, full = cost(rep["pnl"]["ytd"]["actual"]), cost(rep["pnl"]["full"]["budget"])
            item.update({"cost_ytd": round(spent, 2), "cost_budget": round(full, 2),
                         "cost_budget_ytd": round(cost(rep["pnl"]["ytd"]["budget"]), 2),
                         "budget_used_pct": round(100.0 * spent / full, 1) if full else None})
        except Exception as e:
            item["error"] = str(e)
        # (v1.13) cash in and out month by month - from the books (the SBU's
        # projects, as in its cash popup) and, when the SBU has a live Google
        # Sheet, from that sheet; the sheet is the SBU's own register, so it is
        # what the tracker shows when there is one
        try:
            cb = sbu_cash.brief(db(), p, accessible_company_ids(), year)
            item["books"] = {"cash_in": cb["cash_in"], "cash_out": cb["cash_out"],
                             "months_in": cb["months_in"], "months_out": cb["months_out"]}
        except Exception as e:
            item["books"] = {"error": str(e)}
        url = p["live_url"] if "live_url" in p.keys() else ""
        if url and sbu_live.export_url(url):
            try:
                lv = sbu_live.brief(url, year)
                item["live"] = {"year": lv["year"], "same_year": lv["year"] == year, "fetched_at": lv["fetched_at"],
                                "last_date": lv["last_date"], "revenue": lv["totals"]["revenue"],
                                "expense": lv["totals"]["expense"], "profit": lv["totals"]["profit"],
                                "margin_pct": lv["totals"]["margin_pct"], "capex": lv["totals"]["capex"],
                                "months_in": [m["revenue"] for m in lv["months"]],
                                "months_out": [m["expense"] for m in lv["months"]]}
            except Exception as e:   # network, sharing: the tracker still shows the books
                item["live"] = {"error": str(e) or e.__class__.__name__}
        item["has_live"] = bool(url and sbu_live.export_url(url))
        pref = _sbu_source_pref(p["id"])
        item["source_pref"] = pref
        live_ok = item.get("live") and not item["live"].get("error") and item["live"]["same_year"]
        src = item.get("books") if pref == "books" or not live_ok else item.get("live")
        if src and not src.get("error"):
            item["cash_source"] = "live" if src is item.get("live") else "books"
            item["months_in"], item["months_out"] = src["months_in"], src["months_out"]
            item["cash_in_year"] = round(sum(src["months_in"]), 2)
            item["cash_out_year"] = round(sum(src["months_out"]), 2)
        out.append(item)
    return out


SBU_SOURCES = ("auto", "live", "books")


def _sbu_source_pref(pid):
    r = db().execute("SELECT value FROM app_settings WHERE key=?", ("sbu_source:%d" % pid,)).fetchone()
    return r["value"] if r and r["value"] in SBU_SOURCES else "auto"


@app.put("/api/products/<int:pid>/tracker-source")
@role_required("admin", "finance")
def sbu_tracker_source(pid):
    """(v1.13) Which figures the CEO Dashboard's SBU tracker shows for this SBU:
    its live Google Sheet, or the HV database (the books)."""
    row = db().execute("SELECT company_id FROM products WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("SBU not found")
    check_company_access(row["company_id"])
    v = (request.get_json(force=True) or {}).get("source") or "auto"
    if v not in SBU_SOURCES:
        raise ValueError("source must be auto, live or books")
    db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", ("sbu_source:%d" % pid, v))
    db().commit()
    return jsonify({"ok": True, "source": v})


def _inv_ledger_case():
    return ("(a.type = 'expense' OR (a.type = 'asset' AND a.code NOT LIKE '11%'))")


def _inv_months(iid, year):
    """Cash out / benefit in per month of one year, and the schedule for it."""
    mo, mi, mp = [0.0] * 12, [0.0] * 12, [0.0] * 12
    for e in db().execute("SELECT date, kind, amount FROM investment_events WHERE investment_id=?"
                          " AND substr(date,1,4)=?", (iid, str(year))):
        (mo if e["kind"] == "outflow" else mi)[int(e["date"][5:7]) - 1] += e["amount"] or 0
    for e in db().execute(
            "SELECT je.date, a.type, a.code, jl.debit, jl.credit FROM journal_lines jl"
            " JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id"
            " WHERE jl.investment_id=? AND je.status='posted' AND substr(je.date,1,4)=?", (iid, str(year))):
        k2 = int(e["date"][5:7]) - 1
        if e["type"] == "revenue":
            mi[k2] += (e["credit"] or 0) - (e["debit"] or 0)
        elif e["type"] == "expense" or (e["type"] == "asset" and not str(e["code"]).startswith("11")):
            mo[k2] += (e["debit"] or 0) - (e["credit"] or 0)
    for e in db().execute("SELECT month, SUM(amount) AS a FROM investment_commitments WHERE investment_id=? AND year=?"
                          " GROUP BY month", (iid, year)):
        mp[e["month"] - 1] = e["a"] or 0
    return [round(v, 2) for v in mo], [round(v, 2) for v in mi], [round(v, 2) for v in mp]


def _ceo_investments(ids, year=None):
    rows = _investment_query("i.company_id IN (%s)" % ",".join("?" * len(ids)), ids)
    year = year or datetime.now().year
    for r in rows:
        r["progress"] = _investment_progress(_investment_milestones(r["id"]))
        # (v1.13) cash out (spent) and in (benefit) month by month this year, and
        # the plan for each month from the Investment Center's schedule
        mo, mi, mp = [0.0] * 12, [0.0] * 12, [0.0] * 12
        for e in db().execute("SELECT date, kind, amount FROM investment_events WHERE investment_id=?"
                              " AND substr(date,1,4)=?", (r["id"], str(year))):
            (mo if e["kind"] == "outflow" else mi)[int(e["date"][5:7]) - 1] += e["amount"] or 0
        for e in db().execute(
                "SELECT je.date, a.type, a.code, jl.debit, jl.credit FROM journal_lines jl"
                " JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id"
                " WHERE jl.investment_id=? AND je.status='posted' AND substr(je.date,1,4)=?", (r["id"], str(year))):
            k = int(e["date"][5:7]) - 1
            if e["type"] == "revenue":
                mi[k] += (e["credit"] or 0) - (e["debit"] or 0)
            elif e["type"] == "expense" or (e["type"] == "asset" and not str(e["code"]).startswith("11")):
                mo[k] += (e["debit"] or 0) - (e["credit"] or 0)
        for e in db().execute("SELECT month, SUM(amount) AS a FROM investment_commitments WHERE investment_id=? AND year=?"
                              " GROUP BY month", (r["id"], year)):
            mp[e["month"] - 1] = e["a"] or 0
        r["months_out"] = [round(v, 2) for v in mo]
        r["months_in"] = [round(v, 2) for v in mi]
        r["months_plan"] = [round(v, 2) for v in mp]
        r["cash_out_year"] = round(sum(mo), 2)
        r["cash_in_year"] = round(sum(mi), 2)
    rows.sort(key=lambda r: (not r.get("is_hot"), r["status"] != "active", -(r["committed_amount"] or 0)))
    tot = lambda k: round(sum(r.get(k) or 0 for r in rows), 2)
    return {"rows": rows, "hot": sum(1 for r in rows if r.get("is_hot")),
            "committed": tot("committed_amount"), "scheduled": tot("scheduled"),
            "invested": tot("invested"), "benefit": tot("benefit"),
            "year": year, "cash_out_year": tot("cash_out_year"), "cash_in_year": tot("cash_in_year")}


@app.get("/api/expense-detail")
@login_required
def get_expense_detail():
    ids, label = scope_from_request()
    month = request.args.get("month")
    month = int(month) if month and month.isdigit() and 1 <= int(month) <= 12 else None
    out = expense_detail.expense_detail(db(), ids, year_param(), month)
    out["scope"] = label
    return jsonify(out)


@app.get("/api/bank/wallet-template")
@login_required
def wallet_template():
    """Downloadable wallet/card import template (Transactions + Format Guide)."""
    return _xlsx(excel_io.export_wallet_template(), "wallet_card_import_template.xlsx")


# --------------------------------------------------------------------------
# Custom bank format profiles (import / export tabular formats)
# --------------------------------------------------------------------------

@app.get("/api/bank/formats")
@login_required
def list_bank_formats():
    """Saved custom profiles + built-in templates you can export as a starting
    point for a new bank format."""
    rows = db().execute(
        "SELECT id, name, format_type, created_at FROM bank_format_profiles ORDER BY name"
    ).fetchall()
    templates = [{"key": k, "name": v["name"], "type": v["type"],
                  "description": v.get("description", "")}
                 for k, v in bank_import.BUILTIN_FORMAT_TEMPLATES.items()]
    return jsonify({"profiles": [dict(r) for r in rows], "templates": templates})


@app.get("/api/bank/formats/export")
@login_required
def export_bank_format():
    """Download a profile JSON — either a saved profile (?id=) or a built-in
    template (?template=key)."""
    tkey = request.args.get("template")
    if tkey:
        prof = bank_import.BUILTIN_FORMAT_TEMPLATES.get(tkey)
        if not prof:
            raise ValueError("Unknown template '%s'" % tkey)
        fname = "bank_format_%s.json" % tkey
        body = dict(prof)
    else:
        pid = int(request.args.get("id"))
        row = db().execute("SELECT name, config_json FROM bank_format_profiles WHERE id=?",
                           (pid,)).fetchone()
        if not row:
            raise ValueError("Format profile not found")
        body = json.loads(row["config_json"])
        safe = "".join(c if (c.isalnum() or c in "-_") else "_" for c in row["name"])[:40]
        fname = "bank_format_%s.json" % (safe or "profile")
    resp = app.response_class(json.dumps(body, indent=2, ensure_ascii=False),
                              mimetype="application/json")
    resp.headers["Content-Disposition"] = 'attachment; filename="%s"' % fname
    return resp


@app.post("/api/bank/formats")
@role_required("admin", "finance")
def save_bank_format():
    """Import / save a custom format profile (upsert by name)."""
    prof = request.get_json(force=True)
    ok, errors = bank_import.validate_format_profile(prof)
    if not ok:
        raise ValueError("Invalid format profile: " + "; ".join(errors))
    name = str(prof["name"]).strip()
    db().execute(
        "INSERT INTO bank_format_profiles (name, format_type, config_json) VALUES (?,?,?)"
        " ON CONFLICT(name) DO UPDATE SET format_type=excluded.format_type,"
        " config_json=excluded.config_json",
        (name, prof.get("type", "csv"), json.dumps(prof, ensure_ascii=False)))
    db().commit()
    row = db().execute("SELECT id FROM bank_format_profiles WHERE name=?", (name,)).fetchone()
    return jsonify({"ok": True, "id": row["id"], "name": name}), 201


@app.delete("/api/bank/formats/<int:pid>")
@role_required("admin", "finance")
def delete_bank_format(pid):
    db().execute("DELETE FROM bank_format_profiles WHERE id=?", (pid,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/bank/parse-custom")
@role_required("admin", "finance")
def parse_bank_custom():
    """Parse an uploaded CSV/Excel file with a saved custom format profile."""
    company_id = int(request.form.get("company_id"))
    check_company_access(company_id)
    pid = int(request.form.get("format_id"))
    row = db().execute("SELECT config_json FROM bank_format_profiles WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Format profile not found")
    profile = json.loads(row["config_json"])
    f = request.files.get("file")
    if f is None or not f.filename:
        raise ValueError("No file uploaded")
    txs, warnings, meta = bank_import.parse_with_profile(f.read(), profile)
    _flag_duplicates(company_id, txs)
    _resolve_suggested_accounts(company_id, txs)
    return jsonify({"transactions": txs, "warnings": warnings, "meta": meta})


# --------------------------------------------------------------------------
# Investments (strategic / scholarship initiatives)
# --------------------------------------------------------------------------

INVESTMENT_CATEGORIES = ("scholarship", "partnership", "rnd", "csr", "strategic", "other")


def _investment_query(where, params):
    """Invested = what was entered by hand in the Investment Center PLUS every
    posted journal line charged to the investment (Account Parsing or a journal),
    so spending booked the normal way is never missing from the investment."""
    rows = [dict(r) for r in _investment_rows(where, params)]
    for r in rows:
        r["invested"] = round((r["invested_entered"] or 0) + (r["invested_ledger"] or 0), 2)
        r["benefit"] = round((r["benefit_entered"] or 0) + (r["benefit_ledger"] or 0), 2)
    return rows


def _investment_rows(where, params):
    return db().execute(
        """SELECT i.*, c.code AS company_code, p.code AS project_code,
              COALESCE((SELECT SUM(amount) FROM investment_events
                        WHERE investment_id=i.id AND kind='outflow'), 0) AS invested_entered,
              COALESCE((SELECT SUM(amount) FROM investment_events
                        WHERE investment_id=i.id AND kind='benefit'), 0) AS benefit_entered,
              COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl
                        JOIN journal_entries je ON je.id = jl.entry_id
                        JOIN accounts a ON a.id = jl.account_id
                        WHERE jl.investment_id = i.id AND je.status = 'posted'
                          AND (a.type = 'expense' OR (a.type = 'asset' AND a.code NOT LIKE '11%%'))), 0)
                AS invested_ledger,
              COALESCE((SELECT SUM(jl.credit - jl.debit) FROM journal_lines jl
                        JOIN journal_entries je ON je.id = jl.entry_id
                        JOIN accounts a ON a.id = jl.account_id
                        WHERE jl.investment_id = i.id AND je.status = 'posted'
                          AND a.type = 'revenue'), 0) AS benefit_ledger,
              (SELECT COALESCE(SUM(amount), 0) FROM investment_commitments
                WHERE investment_id = i.id) AS scheduled,
              (SELECT updated_at FROM entity_images
                WHERE kind='investment' AND entity_id=i.id) AS image_v
           FROM investments i
           JOIN companies c ON c.id = i.company_id
           LEFT JOIN projects p ON p.id = i.linked_project_id
           WHERE %s ORDER BY i.id""" % where, params).fetchall()


@app.get("/api/investments")
@login_required
def list_investments():
    ids, _ = scope_from_request()
    rows = _investment_query("i.company_id IN (%s)" % ",".join("?" * len(ids)), ids)
    return jsonify([dict(r) for r in rows])


@app.get("/api/investments/<int:iid>")
@login_required
def get_investment(iid):
    rows = _investment_query("i.id = ?", [iid])
    if not rows:
        raise ValueError("Investment not found")
    inv = dict(rows[0])
    check_company_access(inv["company_id"])
    inv["ledger_lines"] = [dict(r) for r in db().execute(
        "SELECT je.id AS entry_id, je.date, je.entry_no, c.code AS company_code, a.code AS account_code,"
        " a.name AS account_name, a.type AS account_type,"
        " COALESCE(NULLIF(jl.description,''), je.description) AS description, jl.debit, jl.credit"
        " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        " JOIN accounts a ON a.id = jl.account_id JOIN companies c ON c.id = je.company_id"
        " WHERE jl.investment_id = ? AND je.status = 'posted' ORDER BY je.date DESC, je.id DESC LIMIT 300",
        (iid,))]
    events = db().execute(
        "SELECT * FROM investment_events WHERE investment_id=? ORDER BY date, id", (iid,)).fetchall()
    inv["events"] = [dict(e) for e in events]
    inv["milestones"] = _investment_milestones(iid)
    inv["progress"] = _investment_progress(inv["milestones"])
    inv["commitments_total"] = db().execute(
        "SELECT COALESCE(SUM(amount),0) FROM investment_commitments WHERE investment_id=?",
        (iid,)).fetchone()[0]
    # (v1.13) the budget (the committed amount), its schedule per year - the
    # N+1 year is what the RKAP writes - and a month-by-month waterfall of the
    # money invested this year against that budget
    year = year_param(datetime.now().year)
    budget = inv["committed_amount"] or 0
    by_year = [dict(r) for r in db().execute(
        "SELECT year, ROUND(SUM(amount),2) AS amount FROM investment_commitments WHERE investment_id=?"
        " GROUP BY year ORDER BY year", (iid,))]
    plan_py = sum(r["amount"] for r in by_year if r["year"] == year + 1)
    checks = []
    if budget <= 0:
        checks.append({"level": "watch", "text": "No budget set for this investment"})
    if budget > 0 and inv["invested"] > budget + 1:
        checks.append({"level": "danger", "text": "Spent %s beyond the budget" % "{:,.0f}".format(inv["invested"] - budget)})
    if budget > 0 and inv["commitments_total"] > budget + 1:
        checks.append({"level": "watch", "text": "The schedule (every year) is %s above the budget" % "{:,.0f}".format(inv["commitments_total"] - budget)})
    if budget > 0 and plan_py > budget - inv["invested"] + 1:
        checks.append({"level": "watch", "text": "RKAP %d plans %s but only %s of the budget is left" % (
            year + 1, "{:,.0f}".format(plan_py), "{:,.0f}".format(max(0, budget - inv["invested"])))})
    inv["budget_harmony"] = {"budget": budget, "by_year": by_year, "rkap_year": year + 1, "rkap_plan": round(plan_py, 2),
                             "left": round(budget - inv["invested"], 2), "checks": checks}
    mo, _mi, mp = _inv_months(iid, year)
    before = (db().execute("SELECT COALESCE(SUM(amount),0) FROM investment_events WHERE investment_id=? AND kind='outflow'"
                           " AND date < ?", (iid, "%d-01-01" % year)).fetchone()[0]
              + db().execute("SELECT COALESCE(SUM(jl.debit - jl.credit),0) FROM journal_lines jl"
                             " JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id"
                             " WHERE jl.investment_id=? AND je.status='posted' AND je.date < ? AND " + _inv_ledger_case(),
                             (iid, "%d-01-01" % year)).fetchone()[0])
    inv["waterfall"] = {"year": year, "opening": round(before, 2), "months": mo, "plan": mp, "budget": budget}
    return jsonify(inv)


@app.get("/api/investments/<int:iid>/ledger.xlsx")
@login_required
def investment_ledger_xlsx(iid):
    rows = _investment_query("i.id = ?", [iid])
    if not rows:
        raise ValueError("Investment not found")
    inv = dict(rows[0])
    check_company_access(inv["company_id"])
    lines = [dict(r) for r in db().execute(
        "SELECT je.date, je.entry_no, c.code AS company_code, a.code AS account_code, a.name AS account_name,"
        " COALESCE(NULLIF(jl.description,''), je.description) AS description, jl.debit, jl.credit"
        " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        " JOIN accounts a ON a.id = jl.account_id JOIN companies c ON c.id = je.company_id"
        " WHERE jl.investment_id = ? AND je.status = 'posted' ORDER BY je.date, je.id", (iid,))]
    events = [dict(e) for e in db().execute(
        "SELECT date, kind, description, amount FROM investment_events WHERE investment_id=? ORDER BY date, id", (iid,))]
    safe = re.sub(r"[^A-Za-z0-9]+", "_", inv["name"]).strip("_")[:40] or "investment"
    return _xlsx(excel_io.export_investment_ledger(inv, lines, events), "ledger_%s.xlsx" % safe)


@app.post("/api/investments")
@role_required("admin", "finance")
def create_investment():
    d = request.get_json(force=True)
    check_company_access(d["company_id"])
    if not d.get("name"):
        raise ValueError("Name is required")
    if d.get("category", "strategic") not in INVESTMENT_CATEGORIES:
        raise ValueError("Invalid category")
    cur = db().execute(
        "INSERT INTO investments (company_id, name, category, description, status,"
        " start_date, horizon_years, committed_amount, linked_project_id)"
        " VALUES (?,?,?,?,?,?,?,?,?)",
        (d["company_id"], d["name"].strip(), d.get("category", "strategic"),
         d.get("description", ""), d.get("status", "active"), d.get("start_date") or None,
         int(d.get("horizon_years") or 3), float(d.get("committed_amount") or 0),
         d.get("linked_project_id") or None))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/investments/<int:iid>")
@role_required("admin", "finance")
def update_investment(iid):
    row = db().execute("SELECT company_id FROM investments WHERE id=?", (iid,)).fetchone()
    if not row:
        raise ValueError("Investment not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    db().execute(
        "UPDATE investments SET name=?, category=?, description=?, status=?,"
        " start_date=?, horizon_years=?, committed_amount=?, linked_project_id=? WHERE id=?",
        (d["name"].strip(), d.get("category", "strategic"), d.get("description", ""),
         d.get("status", "active"), d.get("start_date") or None,
         int(d.get("horizon_years") or 3), float(d.get("committed_amount") or 0),
         d.get("linked_project_id") or None, iid))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/investments/<int:iid>/hot")
@role_required("admin", "finance")
def set_investment_hot(iid):
    """Star an investment as HOT - it is pinned to the top of the CEO dashboard."""
    row = db().execute("SELECT company_id FROM investments WHERE id=?", (iid,)).fetchone()
    if not row:
        raise ValueError("Investment not found")
    check_company_access(row["company_id"])
    hot = 1 if (request.get_json(force=True) or {}).get("is_hot") else 0
    db().execute("UPDATE investments SET is_hot=? WHERE id=?", (hot, iid))
    db().commit()
    return jsonify({"ok": True, "is_hot": bool(hot)})


@app.delete("/api/investments/<int:iid>")
@role_required("admin")
def delete_investment(iid):
    row = db().execute("SELECT company_id FROM investments WHERE id=?", (iid,)).fetchone()
    if not row:
        raise ValueError("Investment not found")
    check_company_access(row["company_id"])
    n = db().execute("SELECT COUNT(*) FROM journal_lines WHERE investment_id=?", (iid,)).fetchone()[0]
    if n:
        raise ValueError("This investment has %d journal line(s) charged to it - move them to another "
                         "investment or project first" % n)
    db().execute("UPDATE plan_weeks SET investment_id=NULL WHERE investment_id=?", (iid,))
    db().execute("DELETE FROM entity_images WHERE kind='investment' AND entity_id=?", (iid,))
    db().execute("DELETE FROM investments WHERE id=?", (iid,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/investments/<int:iid>/events")
@role_required("admin", "finance")
def add_investment_event(iid):
    row = db().execute("SELECT company_id FROM investments WHERE id=?", (iid,)).fetchone()
    if not row:
        raise ValueError("Investment not found")
    check_company_access(row["company_id"])
    d = request.get_json(force=True)
    if d.get("kind") not in ("outflow", "benefit"):
        raise ValueError("Kind must be 'outflow' (money invested) or 'benefit' (value gained)")
    if not float(d.get("amount") or 0):
        raise ValueError("Amount is required")
    cur = db().execute(
        "INSERT INTO investment_events (investment_id, date, kind, description, amount)"
        " VALUES (?,?,?,?,?)",
        (iid, d.get("date") or datetime.now().strftime("%Y-%m-%d"),
         d["kind"], d.get("description", ""), round(float(d["amount"]), 2)))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.delete("/api/investment-events/<int:eid>")
@role_required("admin", "finance")
def delete_investment_event(eid):
    row = db().execute(
        """SELECT i.company_id FROM investment_events e
           JOIN investments i ON i.id = e.investment_id WHERE e.id=?""", (eid,)).fetchone()
    if not row:
        raise ValueError("Entry not found")
    check_company_access(row["company_id"])
    db().execute("DELETE FROM investment_events WHERE id=?", (eid,))
    db().commit()
    return jsonify({"ok": True})


def _investment_access(iid):
    row = db().execute("SELECT company_id FROM investments WHERE id=?", (iid,)).fetchone()
    if not row:
        raise ValueError("Investment not found")
    check_company_access(row["company_id"])


@app.put("/api/investments/<int:iid>/cm")
@role_required("admin", "finance")
def set_investment_cm(iid):
    """Save the contribution-margin manual inputs for one investment."""
    _investment_access(iid)
    d = request.get_json(force=True)
    db().execute(
        "UPDATE investments SET cm_pic_cost=?, cm_other_cost=?, cm_total_benefit=? WHERE id=?",
        (round(float(d.get("cm_pic_cost") or 0), 2), round(float(d.get("cm_other_cost") or 0), 2),
         round(float(d.get("cm_total_benefit") or 0), 2), iid))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/investments/<int:iid>/comments")
@login_required
def list_investment_comments(iid):
    _investment_access(iid)
    rows = db().execute(
        "SELECT id, author, body, created_at FROM investment_comments "
        "WHERE investment_id=? ORDER BY id", (iid,)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/investments/<int:iid>/comments")
@role_required("admin", "finance", "viewer")
def add_investment_comment(iid):
    _investment_access(iid)
    d = request.get_json(force=True)
    body = (d.get("body") or "").strip()
    if not body:
        raise ValueError("Comment cannot be empty")
    author = (g.user["full_name"] or g.user["username"])
    cur = db().execute(
        "INSERT INTO investment_comments (investment_id, author, body) VALUES (?,?,?)",
        (iid, author, body))
    db().commit()
    return jsonify({"id": cur.lastrowid, "author": author}), 201


@app.delete("/api/investment-comments/<int:cid>")
@role_required("admin", "finance")
def delete_investment_comment(cid):
    row = db().execute(
        "SELECT i.company_id FROM investment_comments ic "
        "JOIN investments i ON i.id = ic.investment_id WHERE ic.id=?", (cid,)).fetchone()
    if not row:
        raise ValueError("Comment not found")
    check_company_access(row["company_id"])
    db().execute("DELETE FROM investment_comments WHERE id=?", (cid,))
    db().commit()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Money Tracker — the invoicing pipeline of a project, phase by phase, from
# pre-administration through SPM / SPP / KASDA / SP2D to "clear and clear".
# --------------------------------------------------------------------------

# (key, short label, full name, default plan days)
MONEY_PHASES = [
    ("p1",  "Phase 1",  "Pre-administration Process", 7),
    ("p2",  "Phase 2",  "Contract Signed / eProc Click Start", 7),
    ("p3",  "Phase 3",  "Ongoing Project", 30),
    ("p4",  "Phase 4",  "Project End Admin (click end)", 7),
    ("p5a", "Phase 5a", "Documentation — Final Report", 14),
    ("p5b", "Phase 5b", "Documentation — Administration Report", 14),
    ("p6",  "Phase 6",  "Client Side — Document Filling", 14),
    ("p7",  "Phase 7",  "Process SPM", 14),
    ("p8",  "Phase 8",  "Process SPP", 14),
    ("p9",  "Phase 9",  "Boss Approval", 7),
    ("p10", "Phase 10", "KASDA / Treasurer Process", 14),
    ("p11", "Phase 11", "SP2D / Payment Process", 14),
    ("p12", "Phase 12", "Done — Clear and Clear (received & done)", 0),
]
_PHASE_KEYS = [p[0] for p in MONEY_PHASES]
_PHASE_BY_KEY = {p[0]: p for p in MONEY_PHASES}
MONEY_STATUSES = ("prospectus", "active", "done", "on_hold", "cancelled")


def _phase_index(key):
    try:
        return _PHASE_KEYS.index(key)
    except ValueError:
        return 0


def _money_row(r):
    d = dict(r)
    idx = _phase_index(d.get("phase_key"))
    ph = MONEY_PHASES[idx]
    d["phase_index"] = idx + 1
    d["phase_label"] = ph[1]
    d["phase_name"] = ph[2]
    d["phase_total"] = len(MONEY_PHASES)
    d["progress_pct"] = round(100.0 * (idx + 1) / len(MONEY_PHASES))
    d["is_final"] = (idx == len(MONEY_PHASES) - 1)
    return d


def _money_access(tid):
    row = db().execute("SELECT company_id FROM money_tracker WHERE id=?", (tid,)).fetchone()
    if not row:
        raise ValueError("Money tracker entry not found")
    check_company_access(row["company_id"])
    return row


def _project_company(project_id):
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (project_id,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    return row["company_id"]


@app.get("/api/projects/<int:pid>/invoicing")
@login_required
def project_invoicing(pid):
    """A project's revenue invoicing: its contract value (Project Details) and
    every Money Tracker termin billed from it."""
    _project_company(pid)
    return jsonify(harmony.invoicing(db(), pid, _money_row))


@app.post("/api/projects/<int:pid>/invoicing")
@role_required("admin", "finance")
def plan_project_invoicing(pid):
    """Set the project's invoicing from Project Details: optionally its contract
    value, then the termins to add as Money Tracker tracks. All or nothing."""
    cid = _project_company(pid)
    d = request.get_json(force=True) or {}
    try:
        if d.get("contract_value") is not None:
            cv = round(float(d.get("contract_value") or 0), 2)
            billed = harmony.invoiced_total(db(), pid)
            if cv < billed - harmony.TOL:
                raise ValueError("Rp {:,.0f} is already invoiced for this project - the contract value cannot be lower."
                                 .format(billed))
            db().execute("UPDATE projects SET contract_value=? WHERE id=?", (max(0.0, cv), pid))
        termins = d.get("termins") or []
        if termins and not harmony.project_row(db(), pid)["contract_value"]:
            raise ValueError("Set the project's contract value first - the termins are planned against it")
        created = []
        today = datetime.now().date().isoformat()
        for i, t in enumerate(termins, start=1):
            title = (t.get("title") or "").strip() or "Termin %d" % i
            amount = round(float(t.get("amount") or 0), 2)
            if amount <= 0:
                raise ValueError("%s needs an amount" % title)
            harmony.check_room(db(), pid, amount)
            cur = db().execute(
                "INSERT INTO money_tracker (company_id, project_id, title, invoice_no, client, amount,"
                " phase_key, status, started_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (cid, pid, title, (t.get("invoice_no") or "").strip(), (d.get("client") or "").strip(),
                 amount, "p1", "active", today))
            db().execute("INSERT INTO money_tracker_stages (tracker_id, phase_key, plan_days, entered_at)"
                         " VALUES (?,?,?,?)", (cur.lastrowid, "p1", _PHASE_BY_KEY["p1"][3], today))
            created.append(cur.lastrowid)
        db().commit()
    except Exception:
        db().rollback()
        raise
    return jsonify({"ok": True, "created": created, **harmony.invoicing(db(), pid, _money_row)})


@app.get("/api/money-tracker/harmony")
@login_required
def money_harmony():
    """The harmonization check: every place the Money Tracker has drifted from
    Project Details (the mother)."""
    ids, label = scope_from_request()
    out = harmony.check(db(), ids)
    out["scope"] = label
    return jsonify(out)


@app.post("/api/money-tracker/harmony/fix")
@role_required("admin", "finance")
def money_harmony_fix():
    d = request.get_json(force=True) or {}
    kind = d.get("kind")
    if kind in ("sector", "company"):
        tid = int(d.get("track_id") or 0)
        _money_access(tid)
        row = db().execute("SELECT project_id FROM money_tracker WHERE id=?", (tid,)).fetchone()
        if row["project_id"]:
            _project_company(row["project_id"])
        harmony.fix(db(), kind, track_id=tid)
    elif kind == "done":
        pid = int(d.get("project_id") or 0)
        _project_company(pid)
        harmony.fix(db(), kind, project_id=pid)
    else:
        raise ValueError("Nothing to fix for '%s'" % kind)
    db().commit()
    return jsonify({"ok": True})


# ---------------------------------------------------------------------------
# Remuneration (v1.12) - per project: shares of the actual GP, bringer fees of
# the project value, the team pool split by grade weight x involvement
# ---------------------------------------------------------------------------

def _save_remu_scheme(pid, d):
    """remu_type / remu_stp_pct / remu_agent, each only when it is sent."""
    if "remu_type" in d:
        t = (d.get("remu_type") or "").strip() or None
        if t is not None and t not in remuneration.TYPE_KEYS:
            raise ValueError("Unknown remuneration type")
        db().execute("UPDATE projects SET remu_type=? WHERE id=?", (t, pid))
    if "remu_stp_pct" in d:
        v = d.get("remu_stp_pct")
        v = None if v in (None, "") else float(v)
        lo, hi = (x * 100 for x in remuneration.STP_RANGE)
        if v is not None and not lo <= v <= hi:
            raise ValueError("The STP team pool is %g%% to %g%% of GP" % (lo, hi))
        db().execute("UPDATE projects SET remu_stp_pct=? WHERE id=?", (v, pid))
    if "remu_agent" in d:
        db().execute("UPDATE projects SET remu_agent=? WHERE id=?", ((d.get("remu_agent") or "").strip(), pid))
    # (v1.12b) the project's short code for the CEO Dashboard tiles
    if "abbr" in d:
        a = re.sub(r"\s+", "", (d.get("abbr") or "")).upper()[:6]
        db().execute("UPDATE projects SET abbr=? WHERE id=?", (a, pid))


def _remu_guard():
    """Pay data: admins, and users whose menu includes Remuneration."""
    u = g.user
    if u["role"] == "admin":
        return
    ma = (u["menu_access"] or "all").strip()
    if ma not in ("", "all") and "remuneration" not in {x.strip() for x in ma.split(",")}:
        raise PermissionError("Remuneration is not in your menu")


def _remu_people(include_inactive=True):
    return {r["id"]: dict(r) for r in db().execute(
        "SELECT * FROM remu_people %s ORDER BY grade DESC, name" % ("" if include_inactive else "WHERE is_active=1"))}


def _remu_teams(pids):
    teams = {}
    if not pids:
        return teams
    for r in db().execute("SELECT * FROM remu_assignments WHERE project_id IN (%s) ORDER BY id"
                          % ",".join("?" * len(pids)), list(pids)):
        teams.setdefault(r["project_id"], []).append(dict(r))
    return teams


def _remu_year():
    return year_param() if request.args.get("basis") == "year" else None


def _remu_rows(ids):
    cfg = remuneration.config(db())
    figs = remuneration.project_figures(db(), ids, _remu_year())
    people = _remu_people()
    teams = _remu_teams([f["id"] for f in figs])
    rows = []
    for f in figs:
        team = teams.get(f["id"], [])
        res = remuneration.compute(f, team, people, cfg)
        rows.append({**f, "team": team, "result": res})
    return cfg, people, rows


def _remu_totals(rows, people):
    tot = {}
    for r in rows:
        for po in r["result"]["payouts"]:
            t = tot.setdefault(po["person_id"], {"person_id": po["person_id"], "pool": 0.0, "bringer": 0.0,
                                                 "partner": 0.0, "bod": 0.0, "total": 0.0, "projects": set()})
            t[po["kind"]] += po["amount"]
            t["total"] += po["amount"]
            t["projects"].add(r["id"])
    out = []
    for pid, t in tot.items():
        p = people.get(pid) or {}
        out.append({**{k: (round(v, 2) if isinstance(v, float) else v) for k, v in t.items() if k != "projects"},
                    "projects": len(t["projects"]), "name": p.get("name"), "grade": p.get("grade")})
    out.sort(key=lambda x: -x["total"])
    return out


@app.get("/api/remuneration/config")
@login_required
def remu_config():
    _remu_guard()
    return jsonify(remuneration.config(db()))


@app.put("/api/remuneration/config")
@role_required("admin")
def remu_config_save():
    """Grade titles and weights, the scheme percentages and the agent rate."""
    d = request.get_json(force=True) or {}
    if "grades" in d:
        g_over = {}
        for g_ in d["grades"] or []:
            w = float(g_.get("weight") or 0)
            if w <= 0:
                raise ValueError("A grade weight must be above zero")
            g_over[str(int(g_["grade"]))] = {"title": (g_.get("title") or "").strip(), "weight": w}
        db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('remu_grades', ?)", (json.dumps(g_over),))
    if "schemes" in d:
        s_over = {}
        keys = {x["key"] for x in remuneration.DEFAULT_SCHEMES}
        for k, vals in (d["schemes"] or {}).items():
            if k not in keys:
                continue
            clean = {}
            for f, v in (vals or {}).items():
                if f in remuneration.EDITABLE:
                    v = None if v in (None, "") else float(v)
                    if v is not None and not 0 <= v <= 1:
                        raise ValueError("Scheme percentages are between 0% and 100%")
                    clean[f] = v
            s_over[k] = clean
        db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('remu_schemes', ?)", (json.dumps(s_over),))
    if "agent_rate" in d:
        r = float(d.get("agent_rate") or 0)
        if not 0 <= r <= 1:
            raise ValueError("The agent rate is between 0% and 100%")
        db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('remu_agent_rate', ?)", (json.dumps({"rate": r}),))
    db().commit()
    return jsonify(remuneration.config(db()))


@app.get("/api/remuneration/projects")
@login_required
def remu_projects():
    _remu_guard()
    ids, label = scope_from_request()
    cfg, people, rows = _remu_rows(ids)
    return jsonify({"scope": label, "basis": "year" if _remu_year() else "life", "config": cfg,
                    "projects": rows, "people": list(people.values()), "totals": _remu_totals(rows, people)})


@app.get("/api/remuneration/projects/<int:pid>")
@login_required
def remu_project(pid):
    _remu_guard()
    cid = _project_company(pid)
    cfg, people, rows = _remu_rows([cid])
    row = next(r for r in rows if r["id"] == pid)
    return jsonify({"config": cfg, "project": row, "people": list(people.values())})


@app.put("/api/remuneration/projects/<int:pid>/scheme")
@role_required("admin", "finance")
def remu_project_scheme(pid):
    _remu_guard()
    _project_company(pid)
    _save_remu_scheme(pid, request.get_json(force=True) or {})
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/remuneration/projects/<int:pid>/team")
@role_required("admin", "finance")
def remu_add_member(pid):
    _remu_guard()
    _project_company(pid)
    d = request.get_json(force=True) or {}
    role = d.get("role") or "team"
    if role not in remuneration.ROLES:
        raise ValueError("Unknown role")
    person = db().execute("SELECT id FROM remu_people WHERE id=?", (int(d.get("person_id") or 0),)).fetchone()
    if not person:
        raise ValueError("Pick a person")
    inv = float(d.get("involvement") or 100)
    if not 0 < inv <= 100:
        raise ValueError("Involvement is between 1% and 100%")
    if db().execute("SELECT 1 FROM remu_assignments WHERE project_id=? AND person_id=? AND role=?",
                    (pid, person["id"], role)).fetchone():
        raise ValueError("That person already has this role on the project")
    cur = db().execute("INSERT INTO remu_assignments (project_id, person_id, role, involvement) VALUES (?,?,?,?)",
                       (pid, person["id"], role, inv))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/remuneration/assignments/<int:aid>")
@role_required("admin", "finance")
def remu_update_member(aid):
    _remu_guard()
    row = db().execute("SELECT project_id FROM remu_assignments WHERE id=?", (aid,)).fetchone()
    if not row:
        raise ValueError("Not found")
    _project_company(row["project_id"])
    d = request.get_json(force=True) or {}
    if "involvement" in d:
        inv = float(d.get("involvement") or 0)
        if not 0 < inv <= 100:
            raise ValueError("Involvement is between 1% and 100%")
        db().execute("UPDATE remu_assignments SET involvement=? WHERE id=?", (inv, aid))
    if "role" in d:
        if d["role"] not in remuneration.ROLES:
            raise ValueError("Unknown role")
        db().execute("UPDATE remu_assignments SET role=? WHERE id=?", (d["role"], aid))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/remuneration/assignments/<int:aid>")
@role_required("admin", "finance")
def remu_remove_member(aid):
    _remu_guard()
    row = db().execute("SELECT project_id FROM remu_assignments WHERE id=?", (aid,)).fetchone()
    if not row:
        raise ValueError("Not found")
    _project_company(row["project_id"])
    db().execute("DELETE FROM remu_assignments WHERE id=?", (aid,))
    db().commit()
    return jsonify({"ok": True})


# ---- (v1.13) payouts: per period, paid or not, and the ledger -------------
def _payout_scope():
    return accessible_company_ids()


@app.get("/api/remuneration/payouts")
@login_required
def remu_payouts():
    _remu_guard()
    ids = _payout_scope()
    people = _remu_people()
    teams = _remu_teams([r[0] for r in db().execute(
        "SELECT id FROM projects WHERE company_id IN (%s)" % ",".join("?" * len(ids)), ids)])
    return jsonify({"config": remu_payout.config(db()), "today": datetime.now().date().isoformat(),
                    "periods": remu_payout.schedule(db(), ids, people, teams)})


@app.put("/api/remuneration/payout-config")
@role_required("admin", "finance")
def remu_payout_config():
    _remu_guard()
    c = remu_payout.save_config(db(), request.get_json(force=True) or {})
    db().commit()
    return jsonify(c)


@app.post("/api/remuneration/periods/<key>/close")
@role_required("admin", "finance")
def remu_period_close(key):
    _remu_guard()
    ids = _payout_scope()
    teams = _remu_teams([r[0] for r in db().execute(
        "SELECT id FROM projects WHERE company_id IN (%s)" % ",".join("?" * len(ids)), ids)])
    n = remu_payout.close(db(), key, ids, _remu_people(), teams, g.user["username"])
    db().commit()
    return jsonify({"ok": True, "people": n})


@app.post("/api/remuneration/periods/<key>/reopen")
@role_required("admin", "finance")
def remu_period_reopen(key):
    _remu_guard()
    remu_payout.reopen(db(), key)
    db().commit()
    return jsonify({"ok": True})


@app.put("/api/remuneration/payouts/<key>/<int:person_id>")
@role_required("admin", "finance")
def remu_payout_mark(key, person_id):
    _remu_guard()
    remu_payout.mark(db(), key, person_id, request.get_json(force=True) or {}, _payout_scope())
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/remuneration/payouts/<key>/<int:person_id>/candidates")
@login_required
def remu_payout_candidates(key, person_id):
    _remu_guard()
    row = db().execute("SELECT * FROM remu_payouts WHERE period=? AND person_id=?", (key, person_id)).fetchone()
    if not row:
        raise ValueError("Close the period first")
    when = request.args.get("date") or row["paid_date"] or datetime.now().date().isoformat()
    amt = float(request.args.get("amount") or row["paid_amount"] or row["amount"])
    return jsonify(remu_payout.candidates(db(), _payout_scope(), when, amt))


@app.get("/api/remuneration/people/<int:person_id>/detail")
@login_required
def remu_person_detail(person_id):
    """(v1.13) One person: every project they are on, their role, involvement,
    points, share and amount - and what each payout period gives them."""
    _remu_guard()
    ids, _ = scope_from_request()
    cfg, people, rows = _remu_rows(ids)
    if person_id not in people:
        raise ValueError("Not found")
    projects = []
    for r in rows:
        mine = [m for m in r["team"] if m["person_id"] == person_id]
        if not mine:
            continue
        R = r["result"]
        pts_total = sum(po["points"] or 0 for po in R["payouts"] if po["kind"] == "pool")
        for m in mine:
            pays = [po for po in R["payouts"] if po["person_id"] == person_id and po["role"] == m["role"]]
            pts = next((po["points"] for po in pays if po["kind"] == "pool"), None)
            projects.append({"assignment_id": m["id"], "project_id": r["id"], "code": r["code"], "name": r["name"],
                             "company_code": r["company_code"], "status": r["status"], "role": m["role"],
                             "involvement": m["involvement"], "points": pts,
                             "pool_share": round(pts / pts_total, 4) if pts and pts_total else None,
                             "amount": round(sum(po["amount"] for po in pays), 2),
                             "kinds": sorted({po["kind"] for po in pays}),
                             "scheme": (R["scheme"] or {}).get("label"), "gp": r["gp"], "margin": r["margin"],
                             "value": r["value"], "pool": R["pool"], "eligible": R["eligible"],
                             "team_size": len({x["person_id"] for x in r["team"]})})
    pids = [r[0] for r in db().execute("SELECT id FROM projects WHERE company_id IN (%s)"
                                       % ",".join("?" * len(_payout_scope())), _payout_scope())]
    sched = remu_payout.schedule(db(), _payout_scope(), people, _remu_teams(pids))
    payouts = []
    for p in sched:
        ln = next((x for x in p["lines"] if x["person_id"] == person_id), None)
        if ln:
            payouts.append({"period": p["key"], "label": p["label"], "period_status": p["status"], "pay_month": p["pay_month"],
                            **{k: ln[k] for k in ("amount", "paid", "paid_date", "paid_amount", "status", "detail")}})
    open_projects = [{"id": r["id"], "code": r["code"], "name": r["name"]} for r in rows
                     if not any(m["person_id"] == person_id for m in r["team"])]
    return jsonify({"person": people[person_id], "config": cfg, "projects": projects, "payouts": payouts,
                    "other_projects": open_projects})


@app.get("/api/remuneration/people")
@login_required
def remu_people():
    _remu_guard()
    return jsonify(list(_remu_people().values()))


def _remu_person_fields(d):
    name = (d.get("name") or "").strip()
    if not name:
        raise ValueError("A person needs a name")
    grade = int(d.get("grade") or 1)
    if grade not in (1, 2, 3, 4):
        raise ValueError("Grade is G1 to G4")
    return name, grade, (d.get("notes") or "").strip(), 0 if d.get("is_active") is False else 1


@app.post("/api/remuneration/people")
@role_required("admin", "finance")
def remu_add_person():
    _remu_guard()
    name, grade, notes, active = _remu_person_fields(request.get_json(force=True) or {})
    cur = db().execute("INSERT INTO remu_people (name, grade, notes, is_active) VALUES (?,?,?,?)",
                       (name, grade, notes, active))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/remuneration/people/<int:person_id>")
@role_required("admin", "finance")
def remu_update_person(person_id):
    _remu_guard()
    if not db().execute("SELECT 1 FROM remu_people WHERE id=?", (person_id,)).fetchone():
        raise ValueError("Not found")
    name, grade, notes, active = _remu_person_fields(request.get_json(force=True) or {})
    db().execute("UPDATE remu_people SET name=?, grade=?, notes=?, is_active=? WHERE id=?",
                 (name, grade, notes, active, person_id))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/remuneration/people/<int:person_id>")
@role_required("admin", "finance")
def remu_delete_person(person_id):
    """Removes the person and their places on project teams (planning data, not the ledger)."""
    _remu_guard()
    db().execute("DELETE FROM remu_assignments WHERE person_id=?", (person_id,))
    db().execute("DELETE FROM remu_people WHERE id=?", (person_id,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/remuneration/people/sample")
@role_required("admin", "finance")
def remu_keep_sample():
    """Keep the simulation's made-up names as sample people (marked, removable)."""
    _remu_guard()
    n = 0
    for p in (request.get_json(force=True) or {}).get("people") or []:
        name, grade, _, _ = _remu_person_fields(p)
        db().execute("INSERT INTO remu_people (name, grade, notes, is_sample) VALUES (?,?,?,1)",
                     (name, grade, "sample - from the simulation"))
        n += 1
    db().commit()
    return jsonify({"ok": True, "added": n})


@app.delete("/api/remuneration/people/sample")
@role_required("admin", "finance")
def remu_clear_sample():
    _remu_guard()
    ids = [r[0] for r in db().execute("SELECT id FROM remu_people WHERE is_sample=1")]
    if ids:
        ph = ",".join("?" * len(ids))
        db().execute("DELETE FROM remu_assignments WHERE person_id IN (%s)" % ph, ids)
        db().execute("DELETE FROM remu_people WHERE id IN (%s)" % ph, ids)
    db().commit()
    return jsonify({"ok": True, "removed": len(ids)})


@app.post("/api/remuneration/simulate")
@login_required
def remu_simulate():
    """A what-if on the real projects' actual GP with made-up names. Nothing is
    saved. Projects with no scheme yet are treated as the assumed type."""
    _remu_guard()
    ids, _ = scope_from_request()
    d = request.get_json(force=True) or {}
    seed = int(d.get("seed") or 1)
    n_people = max(2, min(40, int(d.get("people") or 8)))
    n_projects = max(1, min(30, int(d.get("projects") or 6)))
    assumed = d.get("assumed_type") or "t2"
    if assumed not in remuneration.TYPE_KEYS:
        raise ValueError("Unknown remuneration type")
    cfg = remuneration.config(db())
    sim_people = d.get("names") or remuneration.random_people(n_people, seed)
    people = {p["key"]: {"name": p["name"], "grade": int(p["grade"])} for p in sim_people}
    figs = [f for f in remuneration.project_figures(db(), ids, _remu_year()) if f["gp"] > 0]
    figs.sort(key=lambda f: -f["gp"])
    import random as _random
    rnd = _random.Random(seed * 7919)
    rows = []
    for f in figs[:n_projects]:
        f = dict(f)
        f["assumed"] = not f.get("remu_type")
        f["remu_type"] = f.get("remu_type") or assumed
        team = [{"person_id": m["person_key"], "role": m["role"], "involvement": m["involvement"]}
                for m in remuneration.random_team(f["remu_type"], sim_people, rnd)]
        rows.append({**f, "team": team, "result": remuneration.compute(f, team, people, cfg)})
    return jsonify({"seed": seed, "people": sim_people, "projects": rows,
                    "totals": _remu_totals(rows, people), "config": cfg})


@app.get("/api/money-tracker/phases")
@login_required
def money_phases():
    return jsonify([{"key": k, "label": l, "name": n, "plan_days": d}
                    for k, l, n, d in MONEY_PHASES])


@app.get("/api/money-tracker")
@login_required
def list_money_tracker():
    ids, label = scope_from_request()
    ph = ",".join("?" * len(ids))
    rows = db().execute(
        "SELECT m.*, c.code AS company_code, p.code AS project_code, p.name AS project_name, "
        "COALESCE(p.type_id, m.type_id) AS sector_id, pt.name AS type_name, pt.color AS type_color, "
        "p.contract_value AS project_contract, p.status AS project_status, "
        "(SELECT updated_at FROM entity_images WHERE kind='money' AND entity_id=m.id) AS image_v, "
        "(SELECT updated_at FROM entity_images WHERE kind='project' AND entity_id=m.project_id) AS project_image_v "
        "FROM money_tracker m JOIN companies c ON c.id = m.company_id "
        "LEFT JOIN projects p ON p.id = m.project_id "
        "LEFT JOIN project_types pt ON pt.id = COALESCE(p.type_id, m.type_id) "
        "WHERE m.company_id IN (%s) ORDER BY m.id DESC" % ph, ids).fetchall()
    items = [_money_row(r) for r in rows]
    # only genuinely active tracks count as outstanding — a track on hold (or
    # cancelled) is parked and must not inflate the money still in process
    active = [i for i in items if i["status"] == "active"]
    on_hold = [i for i in items if i["status"] == "on_hold"]
    prospectus = [i for i in items if i["status"] == "prospectus"]
    return jsonify({
        "items": items, "scope": label,
        "phases": [{"key": k, "label": l, "name": n} for k, l, n, _ in MONEY_PHASES],
        "total_amount": round(sum(i["amount"] or 0 for i in items), 2),
        "outstanding": round(sum(i["amount"] or 0 for i in active), 2),
        "on_hold": round(sum(i["amount"] or 0 for i in on_hold), 2),
        "prospectus": round(sum(i["amount"] or 0 for i in prospectus), 2),
        "received": round(sum(i["amount"] or 0 for i in items if i["status"] == "done"), 2),
        "count_active": len(active), "count_on_hold": len(on_hold),
        "count_prospectus": len(prospectus), "count_hot": len([i for i in prospectus if i.get("is_hot")]),
    })


# --------------------------------------------------------------------------
# (v1.12c) RKAP - the plan for year N+1 (rkap.py)
# --------------------------------------------------------------------------

def _rkap_year():
    """The plan year: ?plan_year=, else the year open in the app + 1."""
    py = request.args.get("plan_year", type=int)
    if py is None and request.is_json and request.method != "GET":
        py = (request.get_json(silent=True) or {}).get("plan_year")
    return int(py) if py else year_param() + 1


@app.get("/api/rkap")
@login_required
def rkap_plan():
    ids, label = scope_from_request()
    out = rkap.plan(db(), ids, _rkap_year())
    out["scope"] = label
    return jsonify(out)


@app.put("/api/rkap/settings")
@role_required("admin", "finance")
def rkap_settings_save():
    d = request.get_json(force=True) or {}
    s = rkap.save_settings(db(), _rkap_year(), d)
    db().commit()
    return jsonify({"ok": True, "settings": s})


# The opening picture of RKAP: a picture of its own (entity_images kind 'rkap'),
# else one of the painted scenes chosen in the settings, else the Observatory.
RKAP_ART_DEFAULT = "sbu-observatory"
# an uploaded opening picture must be at least 2K (2560 x 1440); it is kept at full size
RKAP_PIC_MIN = (854, 480)   # (v1.13) 480p, 16:9
RKAP_PIC_MAX_BYTES = 10 * 1024 * 1024


def _image_size(data):
    """(width, height) read from the file's own header - PNG, GIF, JPEG, WebP; else None."""
    try:
        if data.startswith(b"\x89PNG\r\n\x1a\n"):
            return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return int.from_bytes(data[6:8], "little"), int.from_bytes(data[8:10], "little")
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            chunk = data[12:16]
            if chunk == b"VP8 ":
                return int.from_bytes(data[26:28], "little") & 0x3FFF, int.from_bytes(data[28:30], "little") & 0x3FFF
            if chunk == b"VP8L":
                b = int.from_bytes(data[21:25], "little")
                return (b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1
            if chunk == b"VP8X":
                return int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1
            return None
        if data[:3] == b"\xff\xd8\xff":
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    i += 1
                    continue
                m = data[i + 1]
                if m in (0xD8, 0x01) or 0xD0 <= m <= 0xD7 or m == 0xFF:
                    i += 1 if m == 0xFF else 2
                    continue
                seg = int.from_bytes(data[i + 2:i + 4], "big")
                if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    return int.from_bytes(data[i + 7:i + 9], "big"), int.from_bytes(data[i + 5:i + 7], "big")
                i += 2 + seg
    except (IndexError, ValueError):
        return None
    return None


def _rkap_arts():
    d = os.path.join(STATIC_DIR, "assets", "art")
    return sorted(n[:-5] for n in os.listdir(d) if n.endswith(".webp")) if os.path.isdir(d) else []


def _rkap_picture_state():
    row = db().execute("SELECT value FROM app_settings WHERE key='rkap_picture'").fetchone()
    try:
        art = json.loads(row[0]).get("art") if row else None
    except ValueError:
        art = None
    if art not in _rkap_arts():
        art = RKAP_ART_DEFAULT
    up = db().execute("SELECT updated_at FROM entity_images WHERE kind='rkap' AND entity_id=1").fetchone()
    return art, (up[0] if up else None)


@app.get("/api/rkap/picture")
@login_required
def rkap_picture():
    art, up = _rkap_picture_state()
    if up:
        row = db().execute("SELECT mime, data FROM entity_images WHERE kind='rkap' AND entity_id=1").fetchone()
        resp = send_file(io.BytesIO(row["data"]), mimetype=row["mime"], max_age=0)
        resp.headers["X-Content-Type-Options"] = "nosniff"
        return resp
    return redirect("/static/assets/art/%s.webp" % art)


@app.get("/api/rkap/picture/options")
@login_required
def rkap_picture_options():
    art, up = _rkap_picture_state()
    return jsonify({"art": art, "uploaded": up, "arts": _rkap_arts(), "default": RKAP_ART_DEFAULT,
                    "min": list(RKAP_PIC_MIN), "max_bytes": RKAP_PIC_MAX_BYTES})


@app.post("/api/rkap/picture")
@role_required("admin", "finance")
def rkap_picture_upload():
    f = request.files.get("file")
    if f is None:
        raise ValueError("No picture uploaded")
    data = f.read(RKAP_PIC_MAX_BYTES + 1)
    if len(data) > RKAP_PIC_MAX_BYTES:
        raise ValueError("The picture is larger than 10 MB")
    mime = _image_mime(data)
    if mime not in ("image/png", "image/jpeg"):
        raise ValueError("The RKAP picture must be a JPEG or PNG file")
    size = _image_size(data)
    if not size or size[0] < RKAP_PIC_MIN[0] or size[1] < RKAP_PIC_MIN[1]:
        raise ValueError("The RKAP picture must be at least %d x %d (480p); this one is %s"
                         % (RKAP_PIC_MIN + ("%d x %d" % size if size else "of an unknown size",)))
    if abs(size[0] / size[1] - 16 / 9) > 0.02 * 16 / 9:
        raise ValueError("The RKAP picture must be 16:9 (e.g. 854 x 480, 1280 x 720, 1920 x 1080); this one is %d x %d" % size)
    db().execute("INSERT OR REPLACE INTO entity_images (kind, entity_id, mime, data, updated_at)"
                 " VALUES ('rkap', 1, ?, ?, strftime('%Y-%m-%d %H:%M:%f','now'))", (mime, data))
    db().commit()
    return jsonify({"ok": True})


@app.put("/api/rkap/picture")
@role_required("admin", "finance")
def rkap_picture_art():
    """Choose a painted scene (this also takes away an uploaded picture); no art = the default."""
    art = (request.get_json(force=True) or {}).get("art") or RKAP_ART_DEFAULT
    if art not in _rkap_arts():
        raise ValueError("Unknown picture")
    db().execute("DELETE FROM entity_images WHERE kind='rkap' AND entity_id=1")
    db().execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('rkap_picture', ?)", (json.dumps({"art": art}),))
    db().commit()
    return jsonify({"ok": True, "art": art})


@app.get("/api/rkap/input/office")
@login_required
def rkap_office_get():
    cid = int(request.args.get("company_id"))
    check_company_access(cid)
    return jsonify({"plan_year": _rkap_year(), "company_id": cid, "rows": rkap.office_grid(db(), cid, _rkap_year())})


@app.put("/api/rkap/input/office")
@role_required("admin", "finance")
def rkap_office_save():
    """The office's 6000 budget for N+1 - written into the Budget Center."""
    d = request.get_json(force=True) or {}
    cid = int(d["company_id"])
    check_company_access(cid)
    n = rkap.save_office(db(), database.upsert_budget, cid, _rkap_year(), d.get("rows") or [])
    db().commit()
    return jsonify({"ok": True, "months_changed": n})


@app.get("/api/rkap/harmony")
@login_required
def rkap_harmony():
    """(v1.13) The Budget Center's N+1 plan against year N: what is not aligned."""
    ids, label = scope_from_request()
    out = rkap.harmony(db(), ids, _rkap_year(), datetime.now().year)
    out["scope"] = label
    return jsonify(out)


@app.get("/api/rkap/input/investments")
@login_required
def rkap_invest_get():
    ids, _ = scope_from_request()
    return jsonify({"plan_year": _rkap_year(), "rows": rkap.investment_grid(db(), ids, _rkap_year())})


@app.get("/api/rkap/input/sbu")
@login_required
def rkap_sbu_get():
    """The SBUs' part in the N+1 plan, with each SBU's own forecast for that year
    (its net cash per month from the SBU model) as a starting point."""
    ids, _ = scope_from_request()
    year = _rkap_year()
    rows = rkap.sbu_grid(db(), ids, year)
    for r in rows:
        r["forecast"] = None
        try:
            ctx = product_fa.load_context(db(), r["id"], ids)
            sim = product_fa.simulate(ctx)
            fc = [0.0] * 12
            for m in sim["months"]:
                if m["month"][:4] == str(year):
                    fc[int(m["month"][5:7]) - 1] = round(m["net_cash"], 2)
            r["forecast"] = fc
        except Exception:   # one broken SBU model must not blank the grid
            pass
    return jsonify({"plan_year": year, "rows": rows})


@app.put("/api/rkap/input/sbu")
@role_required("admin", "finance")
def rkap_sbu_save():
    d = request.get_json(force=True) or {}
    n = rkap.save_sbu(db(), accessible_company_ids(), _rkap_year(), d.get("rows") or [])
    db().commit()
    return jsonify({"ok": True, "saved": n})


@app.put("/api/rkap/input/investments")
@role_required("admin", "finance")
def rkap_invest_save():
    """The investment program for N+1 - written into the Investment Center's schedule."""
    d = request.get_json(force=True) or {}
    n = rkap.save_investments(db(), accessible_company_ids(), _rkap_year(), d.get("rows") or [])
    db().commit()
    return jsonify({"ok": True, "months_changed": n})


@app.get("/api/money-tracker/receipts")
@login_required
def money_receipts():
    """(v1.12b) Payments found in the journal for the tracked projects - read
    each time the Money Tracker opens, matched to the invoices waiting for
    money (money_link). Read only."""
    ids, _ = scope_from_request()
    ph = ",".join("?" * len(ids))
    rows = db().execute(
        "SELECT m.id, m.project_id, m.amount, m.status, m.phase_key, m.title, m.invoice_no,"
        " p.code AS project_code, p.name AS project_name"
        " FROM money_tracker m LEFT JOIN projects p ON p.id = m.project_id"
        " WHERE m.company_id IN (%s)" % ph, ids).fetchall() if ids else []
    tracks = [dict(r, phase_index=_phase_index(r["phase_key"]) + 1) for r in rows]
    res = money_link.match(db(), tracks)
    names = {t["project_id"]: (t["project_code"], t["project_name"]) for t in tracks if t["project_id"]}
    for u in res["unmatched"]:
        u["project_code"], u["project_name"] = names.get(u["project_id"], ("", ""))
    res["tracks"] = {str(k): v for k, v in res["tracks"].items()}
    return jsonify(res)


def _money_close_paid(tid, day):
    """Move an invoice to the last phase (received & done) on the day it was paid."""
    cur_key = db().execute("SELECT phase_key FROM money_tracker WHERE id=?", (tid,)).fetchone()[0]
    last = _PHASE_KEYS[-1]
    db().execute("UPDATE money_tracker_stages SET completed_at=COALESCE(completed_at, ?)"
                 " WHERE tracker_id=? AND phase_key=?", (day, tid, cur_key))
    if not db().execute("SELECT 1 FROM money_tracker_stages WHERE tracker_id=? AND phase_key=?",
                        (tid, last)).fetchone():
        db().execute("INSERT INTO money_tracker_stages (tracker_id, phase_key, plan_days, entered_at, completed_at)"
                     " VALUES (?,?,?,?,?)", (tid, last, _PHASE_BY_KEY[last][3], day, day))
    db().execute("UPDATE money_tracker SET phase_key=?, status='done' WHERE id=?", (last, tid))


@app.post("/api/money-tracker/receipts")
@role_required("admin", "finance")
def validate_money_receipt():
    """Validate a payment found in the journal: 'paid' (the invoice is received
    and Done), 'partial' (counted, the invoice stays open) or 'dismissed' (not a
    payment for an invoice - never offered again)."""
    d = request.get_json(force=True) or {}
    line_id = int(d.get("line_id") or 0)
    kind = d.get("kind")
    if kind not in ("paid", "partial", "dismissed"):
        raise ValueError("Choose paid, partial or dismissed")
    line = db().execute(
        "SELECT l.id, l.project_id, l.credit, e.date, e.company_id, e.status, a.type"
        " FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id"
        " WHERE l.id=?", (line_id,)).fetchone()
    if not line or line["type"] != "revenue" or not line["credit"] or not line["project_id"]:
        raise ValueError("That journal line is not a revenue line tagged to a project")
    check_company_access(line["company_id"])
    if db().execute("SELECT 1 FROM money_receipts WHERE line_id=?", (line_id,)).fetchone():
        raise ValueError("This payment has already been validated - undo it first")
    tid = None
    if kind != "dismissed":
        tid = int(d.get("tracker_id") or 0)
        trk = db().execute("SELECT project_id, status FROM money_tracker WHERE id=?", (tid,)).fetchone()
        if not trk:
            raise ValueError("Invoice not found")
        _money_access(tid)
        if trk["project_id"] != line["project_id"]:
            raise ValueError("The payment is tagged to another project than this invoice")
        if trk["status"] == "cancelled":
            raise ValueError("This invoice is cancelled")
    author = g.user["full_name"] or g.user["username"]
    db().execute("INSERT INTO money_receipts (line_id, tracker_id, project_id, amount, kind, author)"
                 " VALUES (?,?,?,?,?,?)", (line_id, tid, line["project_id"], line["credit"], kind, author))
    if kind == "paid":
        _money_close_paid(tid, line["date"][:10])
    if tid:
        db().execute("INSERT INTO money_tracker_comments (tracker_id, phase_key, author, body) VALUES (?,?,?,?)",
                     (tid, "", author, "Payment validated from the journal (%s): Rp %s on %s"
                      % ("received in full" if kind == "paid" else "partial", "{:,.0f}".format(line["credit"]).replace(",", "."),
                         line["date"][:10])))
    db().commit()
    return jsonify({"ok": True, "kind": kind, "tracker_id": tid})


@app.delete("/api/money-tracker/receipts/<int:line_id>")
@role_required("admin", "finance")
def undo_money_receipt(line_id):
    """Undo a validation - the payment is offered again next time. An invoice
    that was closed by it stays Done; reopen it with its status if needed."""
    row = db().execute("SELECT r.id, e.company_id FROM money_receipts r JOIN journal_lines l ON l.id=r.line_id"
                       " JOIN journal_entries e ON e.id=l.entry_id WHERE r.line_id=?", (line_id,)).fetchone()
    if not row:
        raise ValueError("Nothing to undo")
    check_company_access(row["company_id"])
    db().execute("DELETE FROM money_receipts WHERE line_id=?", (line_id,))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/money-tracker/<int:tid>")
@login_required
def get_money_tracker(tid):
    _money_access(tid)
    row = db().execute(
        "SELECT m.*, c.code AS company_code, p.code AS project_code, p.name AS project_name, "
        "COALESCE(p.type_id, m.type_id) AS sector_id, pt.name AS type_name, pt.color AS type_color, "
        "p.contract_value AS project_contract, p.status AS project_status, "
        "(SELECT updated_at FROM entity_images WHERE kind='money' AND entity_id=m.id) AS image_v, "
        "(SELECT updated_at FROM entity_images WHERE kind='project' AND entity_id=m.project_id) AS project_image_v "
        "FROM money_tracker m JOIN companies c ON c.id = m.company_id "
        "LEFT JOIN projects p ON p.id = m.project_id "
        "LEFT JOIN project_types pt ON pt.id = COALESCE(p.type_id, m.type_id) WHERE m.id=?", (tid,)).fetchone()
    item = _money_row(row)
    stages = db().execute(
        "SELECT * FROM money_tracker_stages WHERE tracker_id=? ORDER BY id", (tid,)).fetchall()
    by_key = {s["phase_key"]: dict(s) for s in stages}
    cur = _phase_index(item["phase_key"])
    history = []
    for i, (k, l, n, dflt) in enumerate(MONEY_PHASES):
        s = by_key.get(k, {})
        plan = s.get("plan_days") or dflt
        entered, completed = s.get("entered_at"), s.get("completed_at")
        est_end = None
        if entered:
            try:
                est_end = (datetime.strptime(entered[:10], "%Y-%m-%d")
                           + timedelta(days=int(plan or 0))).strftime("%Y-%m-%d")
            except ValueError:
                est_end = None
        state = ("completed" if completed else
                 "current" if i == cur else
                 "pending" if i > cur else "skipped")
        history.append({"no": i + 1, "key": k, "label": l, "name": n,
                        "plan_days": plan, "entered_at": entered, "est_end": est_end,
                        "completed_at": completed, "state": state,
                        "notes": s.get("notes", "")})
    # how many comments each phase carries, so the history can show a badge
    counts = {}
    for r in db().execute(
            "SELECT phase_key, COUNT(*) AS n FROM money_tracker_comments"
            " WHERE tracker_id=? GROUP BY phase_key", (tid,)).fetchall():
        counts[r["phase_key"]] = r["n"]
    for h in history:
        h["comment_count"] = counts.get(h["key"], 0)
    item["history"] = history
    return jsonify(item)


def _money_fields(d):
    status = d.get("status", "active")
    if status not in MONEY_STATUSES:
        raise ValueError("Invalid status")
    key = d.get("phase_key", "p1")
    if key not in _PHASE_BY_KEY:
        raise ValueError("Invalid phase")
    return (d.get("title", "").strip(), d.get("invoice_no", "").strip(),
            d.get("client", "").strip(), round(float(d.get("amount") or 0), 2),
            key, status, (d.get("started_at") or None), d.get("notes", "").strip(),
            d.get("cancel_reason", "").strip(), 1 if d.get("is_hot") else 0)


def _money_sector(tid, project_id, d):
    """Flagging a track's sector flags its PROJECT - one project, one sector,
    whichever screen set it. A track with no project keeps the flag itself, and
    hands it to a project that has none when it is linked later."""
    if "type_id" in d:
        type_id = _type_id_or_none(d.get("type_id"))
        db().execute("UPDATE money_tracker SET type_id=? WHERE id=?", (type_id, tid))
    else:
        type_id = db().execute("SELECT type_id FROM money_tracker WHERE id=?", (tid,)).fetchone()[0]
    if project_id:
        prow = db().execute("SELECT company_id, type_id FROM projects WHERE id=?", (project_id,)).fetchone()
        if not prow:
            raise ValueError("Project not found")
        check_company_access(prow["company_id"])
        if "type_id" in d or (type_id and not prow["type_id"]):
            db().execute("UPDATE projects SET type_id=? WHERE id=?", (type_id, project_id))


@app.post("/api/money-tracker")
@role_required("admin", "finance")
def create_money_tracker():
    d = request.get_json(force=True)
    company_id = int(d["company_id"])
    check_company_access(company_id)
    project_id = d.get("project_id") or None
    if project_id:
        project_id = int(project_id)
    fields = _money_fields(d)
    if not fields[0] and not project_id:
        raise ValueError("Pick a project or give the entry a title")
    if project_id:
        # Project Details is the mother: the invoice is billed by the project's
        # company and cannot take its invoices past the project's contract value
        company_id = _project_company(project_id)
        harmony.check_room(db(), project_id, fields[3], status=fields[5])
    cur = db().execute(
        "INSERT INTO money_tracker (company_id, project_id, title, invoice_no, client,"
        " amount, phase_key, status, started_at, notes, cancel_reason, is_hot)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (company_id, project_id) + fields)
    tid = cur.lastrowid
    _money_sector(tid, project_id, d)
    # open the starting phase so the history shows when it was entered
    started = fields[6] or datetime.now().date().isoformat()
    db().execute(
        "INSERT INTO money_tracker_stages (tracker_id, phase_key, plan_days, entered_at)"
        " VALUES (?,?,?,?)",
        (tid, fields[4], _PHASE_BY_KEY[fields[4]][3], started))
    db().commit()
    return jsonify({"id": tid}), 201


@app.put("/api/money-tracker/<int:tid>")
@role_required("admin", "finance")
def update_money_tracker(tid):
    _money_access(tid)
    d = request.get_json(force=True)
    project_id = d.get("project_id") or None
    if project_id:
        project_id = int(project_id)
    fields = _money_fields(d)
    if project_id:
        db().execute("UPDATE money_tracker SET company_id=? WHERE id=?", (_project_company(project_id), tid))
        harmony.check_room(db(), project_id, fields[3], exclude_track=tid, status=fields[5])
    db().execute(
        "UPDATE money_tracker SET project_id=?, title=?, invoice_no=?, client=?, amount=?,"
        " phase_key=?, status=?, started_at=?, notes=?, cancel_reason=?, is_hot=? WHERE id=?",
        (project_id,) + fields + (tid,))
    _money_sector(tid, project_id, d)
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/money-tracker/<int:tid>/status")
@role_required("admin", "finance")
def set_money_tracker_status(tid):
    """Toggle a track active / on hold / cancelled, with the reason why."""
    _money_access(tid)
    d = request.get_json(force=True)
    status = d.get("status")
    if status not in MONEY_STATUSES:
        raise ValueError("Invalid status")
    reason = (d.get("cancel_reason") or "").strip()
    if status in ("cancelled", "on_hold") and not reason:
        raise ValueError("Please explain why this project is %s"
                         % ("cancelled" if status == "cancelled" else "on hold"))
    cur = db().execute("SELECT project_id, amount, status FROM money_tracker WHERE id=?", (tid,)).fetchone()
    if cur["status"] == "cancelled" and status != "cancelled":
        # a cancelled invoice billed nothing; bringing it back must fit the contract
        harmony.check_room(db(), cur["project_id"], cur["amount"], exclude_track=tid, status=status)
    db().execute("UPDATE money_tracker SET status=?, cancel_reason=? WHERE id=?",
                 (status, reason, tid))
    db().commit()
    return jsonify({"ok": True, "status": status})


@app.post("/api/money-tracker/<int:tid>/hot")
@role_required("admin", "finance")
def set_money_tracker_hot(tid):
    """Flag a prospectus as HOT (worth chasing now) or cool it down."""
    _money_access(tid)
    d = request.get_json(force=True)
    hot = 1 if d.get("is_hot") else 0
    db().execute("UPDATE money_tracker SET is_hot=? WHERE id=?", (hot, tid))
    db().commit()
    return jsonify({"ok": True, "is_hot": hot})


@app.get("/api/money-tracker/<int:tid>/comments")
@login_required
def list_money_comments(tid):
    _money_access(tid)
    rows = db().execute(
        "SELECT id, phase_key, author, body, created_at FROM money_tracker_comments"
        " WHERE tracker_id=? ORDER BY id", (tid,)).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/money-tracker/<int:tid>/comments")
@role_required("admin", "finance", "viewer")
def add_money_comment(tid):
    _money_access(tid)
    d = request.get_json(force=True)
    body = (d.get("body") or "").strip()
    if not body:
        raise ValueError("Comment cannot be empty")
    phase_key = d.get("phase_key") or ""
    if phase_key and phase_key not in _PHASE_BY_KEY:
        raise ValueError("Invalid phase")
    author = (g.user["full_name"] or g.user["username"])
    cur = db().execute(
        "INSERT INTO money_tracker_comments (tracker_id, phase_key, author, body)"
        " VALUES (?,?,?,?)", (tid, phase_key, author, body))
    db().commit()
    return jsonify({"id": cur.lastrowid, "author": author}), 201


@app.delete("/api/money-tracker-comments/<int:cid>")
@role_required("admin", "finance")
def delete_money_comment(cid):
    row = db().execute(
        "SELECT m.company_id FROM money_tracker_comments mc"
        " JOIN money_tracker m ON m.id = mc.tracker_id WHERE mc.id=?", (cid,)).fetchone()
    if not row:
        raise ValueError("Comment not found")
    check_company_access(row["company_id"])
    db().execute("DELETE FROM money_tracker_comments WHERE id=?", (cid,))
    db().commit()
    return jsonify({"ok": True})


@app.delete("/api/money-tracker/<int:tid>")
@role_required("admin", "finance")
def delete_money_tracker(tid):
    _money_access(tid)
    db().execute("DELETE FROM money_tracker_stages WHERE tracker_id=?", (tid,))
    db().execute("DELETE FROM money_tracker_comments WHERE tracker_id=?", (tid,))
    db().execute("DELETE FROM entity_images WHERE kind='money' AND entity_id=?", (tid,))
    # its validated payments are offered again to the project's other invoices
    db().execute("DELETE FROM money_receipts WHERE tracker_id=?", (tid,))
    db().execute("DELETE FROM money_tracker WHERE id=?", (tid,))
    db().commit()
    return jsonify({"ok": True})


@app.post("/api/money-tracker/<int:tid>/advance")
@role_required("admin", "finance")
def advance_money_tracker(tid):
    """Complete the current phase and move to the next (or to a chosen phase)."""
    _money_access(tid)
    d = request.get_json(force=True) if request.data else {}
    row = db().execute("SELECT phase_key, status FROM money_tracker WHERE id=?", (tid,)).fetchone()
    if row["status"] in ("on_hold", "cancelled", "prospectus"):
        raise ValueError("This project is %s — set it back to Active before moving phases"
                         % row["status"].replace("_", " "))
    cur_key = row["phase_key"]
    cur_idx = _phase_index(cur_key)
    target = d.get("phase_key")
    if target:
        if target not in _PHASE_BY_KEY:
            raise ValueError("Invalid phase")
        nxt_idx = _phase_index(target)
    else:
        nxt_idx = min(cur_idx + 1, len(MONEY_PHASES) - 1)
    today = (d.get("date") or datetime.now().date().isoformat())[:10]
    # close the current phase
    st = db().execute(
        "SELECT id FROM money_tracker_stages WHERE tracker_id=? AND phase_key=?",
        (tid, cur_key)).fetchone()
    if st:
        db().execute("UPDATE money_tracker_stages SET completed_at=? WHERE id=?", (today, st["id"]))
    else:
        db().execute(
            "INSERT INTO money_tracker_stages (tracker_id, phase_key, plan_days, entered_at, completed_at)"
            " VALUES (?,?,?,?,?)",
            (tid, cur_key, _PHASE_BY_KEY[cur_key][3], today, today))
    if nxt_idx != cur_idx:
        nxt_key = _PHASE_KEYS[nxt_idx]
        exists = db().execute(
            "SELECT id FROM money_tracker_stages WHERE tracker_id=? AND phase_key=?",
            (tid, nxt_key)).fetchone()
        if exists:
            db().execute("UPDATE money_tracker_stages SET entered_at=COALESCE(entered_at,?),"
                         " completed_at=NULL WHERE id=?", (today, exists["id"]))
        else:
            db().execute(
                "INSERT INTO money_tracker_stages (tracker_id, phase_key, plan_days, entered_at)"
                " VALUES (?,?,?,?)", (tid, nxt_key, _PHASE_BY_KEY[nxt_key][3], today))
        db().execute("UPDATE money_tracker SET phase_key=? WHERE id=?", (nxt_key, tid))
        # reaching the last phase marks the invoice received & done
        if nxt_idx == len(MONEY_PHASES) - 1:
            db().execute("UPDATE money_tracker SET status='done' WHERE id=?", (tid,))
    db().commit()
    return jsonify({"ok": True, "phase_key": _PHASE_KEYS[nxt_idx]})


# --------------------------------------------------------------------------
# THE ORACLE - weekly cash plan (Steps 1-3)
#
# The plan is CASH BASIS at (year, month, week-in-month) grain: a row against
# 4100 is money COLLECTED that week, not money invoiced. The screen says so; the
# API keeps the vocabulary (Penerimaan / Pengeluaran) rather than revenue/expense.
# --------------------------------------------------------------------------

PLAN_KINDS = ("budget", "forecast", "scenario")
PLAN_STATUSES = ("draft", "submitted", "approved", "locked")
PLAN_LOCKED = ("approved", "locked")


def check_version_writable(vid):
    """Raise on an approved/locked version. EVERY write path calls this."""
    row = db().execute("SELECT id, status, company_id FROM plan_versions WHERE id=?",
                       (vid,)).fetchone()
    if not row:
        raise ValueError("Plan version not found")
    if row["status"] in PLAN_LOCKED:
        raise ValueError("This plan version is %s and can no longer be edited - "
                         "copy it to a new draft first" % row["status"])
    if row["company_id"]:
        check_company_access(row["company_id"])
    return row


@app.get("/api/settings/cash-flow-classes")
@login_required
def get_cash_flow_classes():
    """How each account moves cash (operating / investing / financing / noncash)."""
    ids = accessible_company_ids()
    ph = ",".join("?" * len(ids))
    rows = db().execute(
        "SELECT code, MIN(name) AS name, MIN(type) AS type,"
        " MIN(cash_flow_class) AS cash_flow_class FROM accounts"
        " WHERE company_id IN (%s) AND is_active=1 GROUP BY code ORDER BY code" % ph,
        ids).fetchall()
    return jsonify({"accounts": [dict(r) for r in rows],
                    "classes": list(database.CASH_FLOW_CLASSES)})


@app.post("/api/settings/cash-flow-classes")
@role_required("admin")
def set_cash_flow_classes():
    d = request.get_json(force=True)
    changes = d.get("classes") or {}
    valid = set(database.CASH_FLOW_CLASSES) | {""}
    n = 0
    for code, cls in changes.items():
        if cls not in valid:
            raise ValueError("Invalid cash-flow class '%s'" % cls)
        db().execute("UPDATE accounts SET cash_flow_class=? WHERE code=?", (cls, str(code)))
        n += 1
    db().commit()
    return jsonify({"ok": True, "updated": n})


# ---- plan versions --------------------------------------------------------

@app.get("/api/plan/versions")
@login_required
def list_plan_versions():
    year = request.args.get("year")
    where, params = [], []
    if year:
        where.append("v.year = ?")
        params.append(int(year))
    sql = ("SELECT v.*, c.code AS company_code,"
           " (SELECT COUNT(*) FROM plan_weeks w WHERE w.version_id = v.id) AS rows"
           " FROM plan_versions v LEFT JOIN companies c ON c.id = v.company_id")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY v.year DESC, v.id DESC"
    rows = db().execute(sql, params).fetchall()
    return jsonify({"versions": [dict(r) for r in rows],
                    "kinds": list(PLAN_KINDS), "statuses": list(PLAN_STATUSES),
                    "certainties": list(fpa_cash.CERTAINTIES)})


@app.post("/api/plan/versions")
@role_required("admin", "finance")
def create_plan_version():
    d = request.get_json(force=True)
    name = (d.get("name") or "").strip()
    if not name:
        raise ValueError("Give the plan version a name")
    kind = d.get("kind", "budget")
    if kind not in PLAN_KINDS:
        raise ValueError("Invalid plan kind")
    company_id = d.get("company_id") or None
    if company_id:
        company_id = int(company_id)
        check_company_access(company_id)
    cur = db().execute(
        "INSERT INTO plan_versions (company_id, year, name, kind, base_version_id)"
        " VALUES (?,?,?,?,?)",
        (company_id, int(d.get("year") or year_param()), name, kind,
         d.get("base_version_id") or None))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.post("/api/plan/versions/<int:vid>/status")
@role_required("admin", "finance")
def set_plan_version_status(vid):
    d = request.get_json(force=True)
    status = d.get("status")
    if status not in PLAN_STATUSES:
        raise ValueError("Invalid status")
    row = db().execute("SELECT status, company_id FROM plan_versions WHERE id=?",
                       (vid,)).fetchone()
    if not row:
        raise ValueError("Plan version not found")
    if row["company_id"]:
        check_company_access(row["company_id"])
    # only an admin may re-open an approved/locked plan
    if row["status"] in PLAN_LOCKED and status not in PLAN_LOCKED \
            and g.user["role"] != "admin":
        raise ValueError("Only an admin can re-open an approved or locked plan")
    db().execute("UPDATE plan_versions SET status=? WHERE id=?", (status, vid))
    db().commit()
    return jsonify({"ok": True, "status": status})


@app.post("/api/plan/versions/<int:vid>/copy")
@role_required("admin", "finance")
def copy_plan_version(vid):
    """New draft from any version - the only way to edit an approved plan."""
    src = db().execute("SELECT * FROM plan_versions WHERE id=?", (vid,)).fetchone()
    if not src:
        raise ValueError("Plan version not found")
    if src["company_id"]:
        check_company_access(src["company_id"])
    d = request.get_json(force=True) if request.data else {}
    name = (d.get("name") or (src["name"] + " (copy)")).strip()
    year = int(d.get("year") or src["year"])
    cur = db().execute(
        "INSERT INTO plan_versions (company_id, year, name, kind, base_version_id)"
        " VALUES (?,?,?,?,?)", (src["company_id"], year, name, src["kind"], vid))
    new_id = cur.lastrowid
    db().execute(
        "INSERT INTO plan_weeks (version_id, company_id, project_id, account_id,"
        " year, month, week, flow, amount, certainty, cf_class, note)"
        " SELECT ?, company_id, project_id, account_id, ?, month, week, flow,"
        " amount, certainty, cf_class, note FROM plan_weeks WHERE version_id=?",
        (new_id, year, vid))
    db().commit()
    return jsonify({"id": new_id}), 201


@app.delete("/api/plan/versions/<int:vid>")
@role_required("admin", "finance")
def delete_plan_version(vid):
    check_version_writable(vid)
    db().execute("DELETE FROM plan_weeks WHERE version_id=?", (vid,))
    # a later version may have been copied FROM this one; keep those versions and
    # just forget the lineage, otherwise the FK raises an opaque 500
    db().execute("UPDATE plan_versions SET base_version_id=NULL WHERE base_version_id=?", (vid,))
    db().execute("DELETE FROM plan_versions WHERE id=?", (vid,))
    db().commit()
    return jsonify({"ok": True})


# ---- the weekly cash plan itself -----------------------------------------

@app.get("/api/plan/weeks")
@login_required
def get_plan_weeks():
    """One month of the cash plan: the week buckets, the rows, and the totals."""
    vid = int(request.args.get("version_id"))
    ver = db().execute("SELECT * FROM plan_versions WHERE id=?", (vid,)).fetchone()
    if not ver:
        raise ValueError("Plan version not found")
    year = int(request.args.get("year") or ver["year"])
    month = int(request.args.get("month") or 1)
    cid = request.args.get("company_id")
    where = ["w.version_id = ?", "w.year = ?", "w.month = ?"]
    params = [vid, year, month]
    if cid and cid not in ("all", ""):
        check_company_access(int(cid))
        where.append("w.company_id = ?")
        params.append(int(cid))
    else:
        ids = accessible_company_ids()
        where.append("w.company_id IN (%s)" % ",".join("?" * len(ids)))
        params += ids
    rows = db().execute(
        "SELECT w.*, a.code AS account_code, a.name AS account_name, a.type AS account_type,"
        " a.cash_flow_class AS account_cf_class, c.code AS company_code,"
        " p.code AS project_code FROM plan_weeks w"
        " JOIN accounts a ON a.id = w.account_id"
        " JOIN companies c ON c.id = w.company_id"
        " LEFT JOIN projects p ON p.id = w.project_id"
        " WHERE %s ORDER BY w.flow DESC, a.code, w.week" % " AND ".join(where),
        params).fetchall()
    items = [dict(r) for r in rows]
    weeks = fpa_cash.weeks_of_month(year, month)
    tin = round(sum(i["amount"] for i in items if i["flow"] == "in"), 2)
    tout = round(sum(i["amount"] for i in items if i["flow"] == "out"), 2)
    # year-to-date running position through the end of this month
    ph2 = ",".join("?" * len(accessible_company_ids()))
    ytd = db().execute(
        "SELECT COALESCE(SUM(CASE WHEN flow='in' THEN amount ELSE -amount END),0)"
        " FROM plan_weeks WHERE version_id=? AND year=? AND month<=?"
        " AND company_id IN (%s)" % ph2,
        [vid, year, month] + accessible_company_ids()).fetchone()[0]
    return jsonify({
        "version": dict(ver), "year": year, "month": month, "weeks": weeks,
        "items": items, "total_in": tin, "total_out": tout,
        "net": round(tin - tout, 2), "ytd_net": round(ytd or 0, 2),
        "certainties": list(fpa_cash.CERTAINTIES),
        "cf_classes": list(database.CASH_FLOW_CLASSES),
        "editable": ver["status"] not in PLAN_LOCKED,
    })


@app.post("/api/plan/weeks")
@role_required("admin", "finance")
def save_plan_weeks():
    """Upsert cash-plan cells. NULL-safe, so a group-level row (no project)
    updates in place instead of duplicating."""
    d = request.get_json(force=True)
    vid = int(d["version_id"])
    check_version_writable(vid)
    saved = 0
    for cell in d.get("cells", []):
        company_id = int(cell["company_id"])
        check_company_access(company_id)
        project_id = cell.get("project_id") or None
        if project_id:
            project_id = int(project_id)
            project_in_company(project_id, company_id)
        year, month, week = int(cell["year"]), int(cell["month"]), int(cell["week"])
        if fpa_cash.week_dates(year, month, week) is None:
            raise ValueError("Week %d of %d/%d has no days - nothing can be planned in it"
                             % (week, month, year))
        flow = cell.get("flow")
        if flow not in fpa_cash.FLOWS:
            raise ValueError("flow must be 'in' or 'out'")
        certainty = cell.get("certainty", "planned")
        if certainty not in fpa_cash.CERTAINTIES:
            raise ValueError("Invalid certainty")
        cf_class = cell.get("cf_class", "") or ""
        if cf_class and cf_class not in database.CASH_FLOW_CLASSES:
            raise ValueError("Invalid cash-flow class")
        database.upsert_plan_week(
            db(), vid, company_id, project_id, int(cell["account_id"]),
            year, month, week, flow, round(float(cell.get("amount") or 0), 2),
            certainty, cf_class, cell.get("note", ""))
        saved += 1
    # a zero cell is not a plan line - drop it so the grid stays honest
    db().execute("DELETE FROM plan_weeks WHERE version_id=? AND amount=0", (vid,))
    db().commit()
    return jsonify({"ok": True, "saved": saved})


@app.post("/api/plan/weeks/seed-from-budget/<int:vid>")
@role_required("admin", "finance")
def seed_plan_from_budget(vid):
    """Freeze the live budget into a plan version: a faithful WEEK-FOR-WEEK copy.

    This used to sum the budget back to a month and re-spread it across the weeks
    from a setting. Once the budget itself carries a week that is destructive - a
    deliberately W4-heavy month would come back as a W1 spike. A snapshot must
    record what is there, not re-derive it.
    """
    ver = check_version_writable(vid)
    d = request.get_json(force=True) if request.data else {}
    year = int(d.get("year") or ver["year"])
    ids = accessible_company_ids()
    if ver["company_id"]:
        ids = [ver["company_id"]]
    ph = ",".join("?" * len(ids))
    rows = db().execute(
        "SELECT b.company_id, b.account_id, b.project_id, b.month, b.week, b.amount,"
        " b.certainty, b.cf_class, a.type AS type, a.cash_flow_class AS acct_cf"
        " FROM budgets b JOIN accounts a ON a.id = b.account_id"
        " WHERE b.company_id IN (%s) AND b.year = ? AND a.type IN ('revenue','expense')"
        " AND b.amount <> 0" % ph,
        ids + [year]).fetchall()
    made = 0
    for r in rows:
        database.upsert_plan_week(
            db(), vid, r["company_id"], r["project_id"], r["account_id"],
            year, r["month"], r["week"],
            "in" if r["type"] == "revenue" else "out", round(r["amount"], 2),
            r["certainty"] or "planned", r["cf_class"] or r["acct_cf"] or "",
            "frozen from Budget Center")
        made += 1
    db().commit()
    return jsonify({"ok": True, "cells": made, "year": year, "mode": "snapshot"})


@app.post("/api/budgets/collapse-to-week1")
@role_required("admin", "finance")
def collapse_budget_to_week1():
    """Fold every month of the budget into its first week.

    A monthly budget knows the month and not the week, so W1 is its honest
    reading and the safest one for cash - money out as early as it could go.
    Weeks 2-4 are ADDED into week 1, never dropped: the month total is identical
    before and after, and the response says so.
    """
    d = request.get_json(force=True) if request.data else {}
    year = int(d.get("year") or year_param())
    cid = d.get("company_id")
    ids = [int(cid)] if cid else accessible_company_ids()
    for i in ids:
        check_company_access(i)
    ph = ",".join("?" * len(ids))
    before = db().execute(
        "SELECT COALESCE(SUM(amount),0) FROM budgets WHERE year=? AND company_id IN (%s)" % ph,
        [year] + ids).fetchone()[0]
    groups = db().execute(
        "SELECT company_id, account_id, project_id, month, ROUND(SUM(amount),2) AS total,"
        " COUNT(*) AS cells, MIN(week) AS lo, MAX(week) AS hi FROM budgets"
        " WHERE year=? AND company_id IN (%s)"
        " GROUP BY company_id, account_id, project_id, month" % ph,
        [year] + ids).fetchall()
    moved = 0
    for g in groups:
        # nothing to do only when the month is ALREADY one row and that row is in
        # week 1 - a single row sitting in week 3 still has to move
        if g["cells"] == 1 and g["lo"] == 1:
            continue
        # Carry the certainty and cash-flow class of the BIGGEST cell in the month
        # into week 1. Letting the upsert fall back to its 'planned' default would
        # quietly demote contracted revenue, and since the Bound run counts no
        # planned money in, a tidy-up action would flip the verdict to KRITIS.
        keep = db().execute(
            "SELECT certainty, cf_class FROM budgets WHERE year=? AND company_id=?"
            " AND account_id=? AND project_id IS ? AND month=?"
            " ORDER BY ABS(amount) DESC, week LIMIT 1",
            (year, g["company_id"], g["account_id"], g["project_id"], g["month"])).fetchone()
        db().execute(
            "DELETE FROM budgets WHERE year=? AND company_id=? AND account_id=?"
            " AND project_id IS ? AND month=? AND week<>1",
            (year, g["company_id"], g["account_id"], g["project_id"], g["month"]))
        database.upsert_budget(db(), g["company_id"], g["account_id"], g["project_id"],
                               year, g["month"], g["total"], week=1,
                               certainty=keep["certainty"] if keep else None,
                               cf_class=keep["cf_class"] if keep else None)
        moved += 1
    db().commit()
    after = db().execute(
        "SELECT COALESCE(SUM(amount),0) FROM budgets WHERE year=? AND company_id IN (%s)" % ph,
        [year] + ids).fetchone()[0]
    return jsonify({"ok": True, "months_folded": moved, "year": year,
                    "total_before": round(before, 2), "total_after": round(after, 2),
                    "unchanged": round(before, 2) == round(after, 2)})


# ---- Oracle Step 4: investment commitment schedule ------------------------

@app.get("/api/investments/<int:iid>/commitments")
@login_required
def list_investment_commitments(iid):
    """The week-grain schedule for an investment, plus the unscheduled remainder
    the Oracle has to assume a date for."""
    _investment_access(iid)
    inv = db().execute(
        "SELECT id, name, committed_amount FROM investments WHERE id=?", (iid,)).fetchone()
    rows = db().execute(
        "SELECT * FROM investment_commitments WHERE investment_id=? "
        "ORDER BY year, month, week", (iid,)).fetchall()
    items = []
    for r in rows:
        d = dict(r)
        span = fpa_cash.week_dates(r["year"], r["month"], r["week"])
        d["start"], d["end"] = (span or (None, None))
        d["settles"] = fpa_cash.settlement_date(r["year"], r["month"], r["week"], "out")
        items.append(d)
    scheduled = round(sum(r["amount"] or 0 for r in rows), 2)
    already_out = db().execute(
        "SELECT COALESCE(SUM(amount),0) FROM investment_events "
        "WHERE investment_id=? AND kind='outflow'", (iid,)).fetchone()[0] or 0
    committed = round(inv["committed_amount"] or 0, 2)
    unscheduled = round(max(0.0, committed - scheduled - already_out), 2)
    return jsonify({
        "investment_id": iid, "name": inv["name"], "committed_amount": committed,
        "scheduled": scheduled, "already_out": round(already_out, 2),
        "unscheduled": unscheduled, "commitments": items,
        "certainties": ["committed", "planned", "expected"],
        "note": ("This amount is committed with no date. Until it is scheduled the Oracle "
                 "spreads it evenly across the remaining weeks of the year at 'committed' "
                 "certainty — a defensible default, not a safe one."
                 if unscheduled > 0.005 else ""),
    })


@app.post("/api/investments/<int:iid>/commitments")
@role_required("admin", "finance")
def add_investment_commitment(iid):
    _investment_access(iid)
    d = request.get_json(force=True)
    year, month, week = int(d["year"]), int(d["month"]), int(d["week"])
    if fpa_cash.week_dates(year, month, week) is None:
        raise ValueError("Week %d of %d/%d has no days - nothing can be scheduled in it"
                         % (week, month, year))
    certainty = d.get("certainty", "committed")
    if certainty not in ("committed", "planned", "expected"):
        raise ValueError("Invalid certainty")
    cur = db().execute(
        "INSERT INTO investment_commitments (investment_id, year, month, week, amount,"
        " certainty, note) VALUES (?,?,?,?,?,?,?)",
        (iid, year, month, week, round(float(d.get("amount") or 0), 2),
         certainty, d.get("note", "").strip()))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.delete("/api/investments/commitments/<int:cid>")
@role_required("admin", "finance")
def delete_investment_commitment(cid):
    row = db().execute(
        "SELECT i.company_id FROM investment_commitments ic "
        "JOIN investments i ON i.id = ic.investment_id WHERE ic.id=?", (cid,)).fetchone()
    if not row:
        raise ValueError("Commitment not found")
    check_company_access(row["company_id"])
    db().execute("DELETE FROM investment_commitments WHERE id=?", (cid,))
    db().commit()
    return jsonify({"ok": True})


# ---- Oracle Step 5: buffer policy + the consult ---------------------------

def get_buffer_policy():
    """The buffer policy, merged over the engine defaults the way get_thresholds
    already does. cash_pooling stays FALSE unless someone deliberately sets it."""
    policy = dict(fpa_cash.DEFAULT_BUFFER_POLICY)
    policy["absolute_floor"] = dict(policy.get("absolute_floor") or {})
    try:
        row = db().execute(
            "SELECT value FROM app_settings WHERE key='oracle_buffer_policy'").fetchone()
        stored = json.loads(row["value"]) if row and row["value"] else {}
        if isinstance(stored, dict):
            for k, v in stored.items():
                if k in policy and v is not None:
                    policy[k] = v
    except Exception:
        pass
    return policy


@app.get("/api/oracle/buffer-policy")
@login_required
def get_buffer_policy_api():
    policy = get_buffer_policy()
    ids = accessible_company_ids()
    floors, warnings = fpa_cash.buffer_floors(db(), ids, policy, year_param())
    return jsonify({"policy": policy, "floors": list(floors.values()),
                    "warnings": warnings,
                    "defaults": fpa_cash.DEFAULT_BUFFER_POLICY})


@app.post("/api/oracle/buffer-policy")
@role_required("admin")
def set_buffer_policy_api():
    d = request.get_json(force=True)
    incoming = d.get("policy") or {}
    clean = {}
    if "months_cover" in incoming:
        clean["months_cover"] = float(incoming["months_cover"])
    if "cash_pooling" in incoming:
        clean["cash_pooling"] = bool(incoming["cash_pooling"])
    if "speculative_weight" in incoming:
        w = float(incoming["speculative_weight"])
        if not 0 <= w <= 1:
            raise ValueError("speculative_weight must be between 0 and 1")
        clean["speculative_weight"] = w
    if "default_collection_lag_days" in incoming:
        clean["default_collection_lag_days"] = max(0, int(incoming["default_collection_lag_days"]))
    if "week_settlement" in incoming:
        if incoming["week_settlement"] not in fpa_cash.SETTLEMENT_MODES:
            raise ValueError("Invalid week_settlement mode")
        clean["week_settlement"] = incoming["week_settlement"]
    if "absolute_floor" in incoming and isinstance(incoming["absolute_floor"], dict):
        clean["absolute_floor"] = {str(k): float(v or 0)
                                   for k, v in incoming["absolute_floor"].items()}
    merged = dict(get_buffer_policy(), **clean)
    db().execute("INSERT INTO app_settings (key, value) VALUES ('oracle_buffer_policy', ?)"
                 " ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 (json.dumps(merged),))
    db().commit()
    return jsonify({"ok": True, "policy": merged})


def version_param(value=None):
    """The plan version to read, or None for the live Budget Center.

    Absent, empty, "live", and the string "undefined" a URL builder can produce
    all mean the same thing: nobody picked a saved scenario, so read the budget
    the finance team is actually maintaining.
    """
    if value is None:
        value = request.args.get("version_id")
    if value in (None, "", "live", "null", "undefined"):
        return None
    return int(value)


@app.post("/api/oracle/consult")
@login_required
def oracle_consult():
    """Ask the Oracle. READ-ONLY: this must never write a plan or a commitment."""
    d = request.get_json(force=True) if request.data else {}
    vid = version_param(d.get("version_id"))
    ids = accessible_company_ids()
    result = fpa_cash.consult(db(), vid, get_buffer_policy(), ids,
                              d.get("year") or year_param(), get_cash_codes())
    return jsonify(result)


# ---- Product Finance Analysis ------------------------------------------------

PRODUCT_STAGES = ("idea", "build", "launch", "growth", "sunset")
# what kind of business an SBU is; labels live in app.js (SBU_TYPES)
SBU_TYPES = ("saas", "intel", "creative", "seal")


def _sbu_type(v):
    v = (v or "").strip() or None
    if v is not None and v not in SBU_TYPES:
        raise ValueError("Unknown SBU type")
    return v
_PF_NUMERIC = ("arpu", "arpu_growth_annual", "start_users", "new_users_first",
               "new_users_growth", "churn_monthly", "server_base", "server_per_user",
               "server_step_users", "server_step_cost")


def _product_access(pid):
    row = db().execute("SELECT * FROM products WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("SBU not found")
    check_company_access(row["company_id"])
    return row


def _ym_or_none(v, label):
    v = (v or "").strip()
    if not v:
        return None
    if not re.match(r"^\d{4}-(0[1-9]|1[0-2])$", v[:7]):
        raise ValueError("%s must be a month like 2027-03" % label)
    return v[:7]


@app.get("/api/products")
@login_required
def list_products():
    ids = accessible_company_ids()
    database.ensure_product_tables(db())
    rows = db().execute(
        "SELECT p.*, c.code AS company_code,"
        " (SELECT updated_at FROM entity_images WHERE kind='product' AND entity_id=p.id) AS image_v"
        " FROM products p JOIN companies c ON c.id=p.company_id"
        " WHERE p.company_id IN (%s) ORDER BY p.sort, p.id" % ",".join("?" * len(ids)),
        ids).fetchall() if ids else []
    out = []
    for r in rows:
        d = dict(r)
        d.pop("assumptions", None)
        d.pop("report", None)
        try:
            ctx = product_fa.load_context(db(), r["id"], ids)
            sm = product_fa.summarise(ctx, product_fa.simulate(ctx))
            d.update({"verdict": sm["verdict"], "break_even_month": sm["break_even_month"],
                      "funding_required": sm["funding_required"], "target_month": sm["target_month"]})
        except Exception as e:  # one broken product must not blank the menu
            d.update({"verdict": "ERROR", "error": str(e)})
        out.append(d)
    return jsonify(out)


@app.post("/api/products")
@role_required("admin", "finance")
def create_product():
    d = request.get_json(force=True)
    database.ensure_product_tables(db())
    cid = int(d.get("company_id") or 0)
    check_company_access(cid)
    name = (d.get("name") or "").strip()
    if not name:
        raise ValueError("An SBU needs a name")
    stage = d.get("stage") if d.get("stage") in PRODUCT_STAGES else "build"
    n = db().execute("SELECT COUNT(*)+1 FROM products").fetchone()[0]
    cur = db().execute(
        "INSERT INTO products (company_id, code, name, stage, launch_month, target_year, sort)"
        " VALUES (?,?,?,?,?,?,?)",
        (cid, (d.get("code") or "SBU-%02d" % n).strip(), name, stage,
         _ym_or_none(d.get("launch_month"), "Launch month"),
         int(d.get("target_year") or datetime.now().year + 1), n))
    pid = cur.lastrowid
    if d.get("sbu_type"):
        db().execute("UPDATE products SET sbu_type=? WHERE id=?", (_sbu_type(d.get("sbu_type")), pid))
    linked = None
    if d.get("template"):
        linked = database.apply_product_template(
            db(), pid, d["template"], accessible_company_ids(),
            link_code="NX-01" if d["template"] == "nx01" else None)
    db().commit()
    return jsonify({"id": pid, "linked_project_id": linked}), 201


@app.get("/api/products/<int:pid>")
@login_required
def get_product(pid):
    return jsonify(_product_detail(pid))


def _product_detail(pid):
    """Everything the settings tab shows - also what the Excel model exports."""
    row = _product_access(pid)
    out = dict(row)
    out["assumptions"] = product_fa.merged_assumptions(row["assumptions"])
    out["lines"] = [dict(r) for r in db().execute(
        "SELECT * FROM product_cost_lines WHERE product_id=? ORDER BY sort, id", (pid,))]
    out["oneoffs"] = [dict(r) for r in db().execute(
        "SELECT * FROM product_oneoffs WHERE product_id=? ORDER BY month, id", (pid,))]
    out["capex"] = [dict(r) for r in db().execute(
        "SELECT * FROM product_capex WHERE product_id=? ORDER BY month, id", (pid,))]
    out["project_ids"] = [r[0] for r in db().execute(
        "SELECT project_id FROM product_projects WHERE product_id=?", (pid,))]
    out["projects"] = _accessible_projects()
    out["categories"] = [{"key": c, "label": product_fa.CATEGORY_LABELS[c]}
                         for c in product_fa.CATEGORIES]
    out["stages"] = list(PRODUCT_STAGES)
    out["image_v"] = _image_version("product", pid)
    return out


def _apply_product_payload(pid, d):
    """Everything the settings tab AND the Excel import may change, validated in
    one place so the two can never disagree. Lists use replace semantics.
    Raises ValueError and commits nothing - the caller commits or rolls back."""
    row = _product_access(pid)
    sets, params = [], []
    if "company_id" in d:
        check_company_access(int(d["company_id"]))
        sets.append("company_id=?"); params.append(int(d["company_id"]))
    for key in ("name", "code", "notes"):
        if key in d:
            val = (d.get(key) or "").strip()
            if key == "name" and not val:
                raise ValueError("An SBU needs a name")
            sets.append("%s=?" % key); params.append(val)
    if "stage" in d:
        sets.append("stage=?"); params.append(d["stage"] if d["stage"] in PRODUCT_STAGES else "build")
    if "sbu_type" in d:
        sets.append("sbu_type=?"); params.append(_sbu_type(d.get("sbu_type")))
    for key, label in (("launch_month", "Launch month"), ("actual_through", "Actual through"),
                       ("horizon_end", "Horizon end")):
        if key in d:
            sets.append("%s=?" % key); params.append(_ym_or_none(d.get(key), label))
    if "target_year" in d:
        y = int(d.get("target_year") or 0)
        if not 2000 <= y <= 2100:
            raise ValueError("Target year looks wrong")
        sets.append("target_year=?"); params.append(y)
    if "burn_budget" in d:
        sets.append("burn_budget=?"); params.append(max(0.0, float(d.get("burn_budget") or 0)))
    if "assumptions" in d:
        cur = product_fa.merged_assumptions(row["assumptions"])
        inc = d.get("assumptions") or {}
        for k in _PF_NUMERIC:
            if k in inc:
                v = float(inc.get(k) or 0)
                if k in ("churn_monthly",) and not 0 <= v <= 1:
                    raise ValueError("Churn must be between 0% and 100% a month")
                if k != "arpu_growth_annual" and k != "new_users_growth" and v < 0:
                    raise ValueError("%s cannot be negative" % k.replace("_", " "))
                cur[k] = int(v) if k == "server_step_users" else v
        if "revenue_start_month" in inc:
            cur["revenue_start_month"] = _ym_or_none(inc.get("revenue_start_month"), "Revenue start")
        sets.append("assumptions=?"); params.append(json.dumps(cur))
    if sets:
        db().execute("UPDATE products SET %s WHERE id=?" % ", ".join(sets), params + [pid])

    if "lines" in d:
        db().execute("DELETE FROM product_cost_lines WHERE product_id=?", (pid,))
        for i, l in enumerate(d.get("lines") or []):
            cat = l.get("category") if l.get("category") in product_fa.CATEGORIES else "other"
            basis = "per_working_day" if l.get("basis") == "per_working_day" else "fixed"
            db().execute(
                "INSERT INTO product_cost_lines (product_id, label, category, monthly_amount, basis,"
                " start_month, end_month, escalation_annual, sort) VALUES (?,?,?,?,?,?,?,?,?)",
                (pid, (l.get("label") or "").strip() or "Cost line", cat,
                 float(l.get("monthly_amount") or 0), basis,
                 _ym_or_none(l.get("start_month"), "Start month"),
                 _ym_or_none(l.get("end_month"), "End month"),
                 float(l.get("escalation_annual") or 0), i))
    if "oneoffs" in d:
        db().execute("DELETE FROM product_oneoffs WHERE product_id=?", (pid,))
        for o in d.get("oneoffs") or []:
            m = _ym_or_none(o.get("month"), "One-off month")
            if not m:
                continue
            db().execute("INSERT INTO product_oneoffs (product_id, month, flow, label, amount)"
                         " VALUES (?,?,?,?,?)",
                         (pid, m, "in" if o.get("flow") == "in" else "out",
                          (o.get("label") or "").strip(), float(o.get("amount") or 0)))
    if "capex" in d:
        db().execute("DELETE FROM product_capex WHERE product_id=?", (pid,))
        for c in d.get("capex") or []:
            m = _ym_or_none(c.get("month"), "CAPEX month")
            if not m:
                continue
            db().execute("INSERT INTO product_capex (product_id, month, label, amount, life_months)"
                         " VALUES (?,?,?,?,?)",
                         (pid, m, (c.get("label") or "").strip(), float(c.get("amount") or 0),
                          max(1, int(float(c.get("life_months") or 48)))))
    if "project_ids" in d:
        allowed = set(accessible_company_ids())
        db().execute("DELETE FROM product_projects WHERE product_id=?", (pid,))
        for prj in {int(x) for x in (d.get("project_ids") or [])}:
            prow = db().execute("SELECT company_id FROM projects WHERE id=?", (prj,)).fetchone()
            if not prow or prow["company_id"] not in allowed:
                raise ValueError("Project %s is not accessible" % prj)
            db().execute("INSERT INTO product_projects (product_id, project_id) VALUES (?,?)",
                         (pid, prj))


@app.put("/api/products/<int:pid>")
@role_required("admin", "finance")
def save_product(pid):
    """Save everything on the settings tab in one go (replace semantics for lists)."""
    _apply_product_payload(pid, request.get_json(force=True))
    db().commit()
    return jsonify({"ok": True})


# ---- SBU model workbook (Excel) ----------------------------------------------

def _sbu_categories():
    return [(c, product_fa.CATEGORY_LABELS[c]) for c in product_fa.CATEGORIES]


def _accessible_projects():
    ids = accessible_company_ids()
    return [dict(r) for r in db().execute(
        "SELECT p.id, p.code, p.name, p.company_id, c.code AS company_code, c.name AS company_name"
        " FROM projects p JOIN companies c ON c.id=p.company_id WHERE p.company_id IN (%s)"
        " ORDER BY c.code, p.code" % ",".join("?" * len(ids)), ids)] if ids else []


def _sbu_workbook_payload(stream):
    """Parse a workbook and resolve its company and project codes -> (payload, errors)."""
    payload, errors = excel_io.parse_sbu_workbook(stream, _sbu_categories(), PRODUCT_STAGES)
    if payload is None:
        return None, errors
    code = (payload.pop("company_code", None) or "").strip()
    if code:
        hit = next((c for c in db().execute("SELECT id, code FROM companies WHERE code=?", (code,))
                    if c["id"] in accessible_company_ids()), None)
        if hit:
            payload["company_id"] = hit["id"]
        else:
            errors.append("SBU sheet: company '%s' is not a company you can access." % code)
    refs = payload.pop("project_refs", None)
    if refs is not None:
        projects, pids = _accessible_projects(), []
        for n, pcode, ccode in refs:
            hits = [p for p in projects if p["code"] == pcode and (not ccode or p["company_code"] == ccode)]
            if not hits:
                errors.append("Projects row %d: project '%s' was not found%s." % (
                    n, pcode, " in %s" % ccode if ccode else ""))
            elif len(hits) > 1:
                errors.append("Projects row %d: '%s' exists in more than one company - "
                              "put the company code next to it." % (n, pcode))
            elif hits[0]["id"] not in pids:
                pids.append(hits[0]["id"])
        payload["project_ids"] = pids
    return payload, errors


def _sbu_import_result(pid, payload, errors, status=200):
    if errors:
        db().rollback()
        return jsonify({"ok": False, "errors": errors})
    db().commit()
    return jsonify({"ok": True, "id": pid, "summary": {
        "cost_lines": len(payload.get("lines") or []), "oneoffs": len(payload.get("oneoffs") or []),
        "capex": len(payload.get("capex") or []), "projects": len(payload.get("project_ids") or [])}}), status


@app.get("/api/products/template")
@login_required
def sbu_template():
    """The blank SBU model workbook."""
    return _xlsx(excel_io.export_sbu_workbook({}, "", [], _accessible_projects(),
                                             _sbu_categories(), PRODUCT_STAGES),
                 "SBU_model_template.xlsx")


@app.get("/api/products/<int:pid>/workbook")
@login_required
def sbu_workbook(pid):
    """This SBU's whole model as a workbook - edit it in Excel and import it back."""
    detail = _product_detail(pid)
    comp = db().execute("SELECT code FROM companies WHERE id=?", (detail["company_id"],)).fetchone()
    linked = [dict(r) for r in db().execute(
        "SELECT p.code, p.name, c.code AS company_code FROM product_projects pp"
        " JOIN projects p ON p.id=pp.project_id JOIN companies c ON c.id=p.company_id"
        " WHERE pp.product_id=? ORDER BY c.code, p.code", (pid,))]
    fname = re.sub(r"[^A-Za-z0-9_-]+", "_", detail.get("code") or detail.get("name") or "").strip("_") or "SBU"
    return _xlsx(excel_io.export_sbu_workbook(detail, comp["code"] if comp else "", linked,
                                             detail["projects"], _sbu_categories(), PRODUCT_STAGES),
                 "SBU_model_%s.xlsx" % fname)


@app.post("/api/products/<int:pid>/import")
@role_required("admin", "finance")
def sbu_import(pid):
    """Replace this SBU's model with the workbook's. All or nothing."""
    _product_access(pid)
    payload, errors = _sbu_workbook_payload(_import_file())
    if not errors:
        try:
            _apply_product_payload(pid, payload)
        except ValueError as e:
            errors = [str(e)]
    return _sbu_import_result(pid, payload, errors)


@app.post("/api/products/import")
@role_required("admin", "finance")
def sbu_import_new():
    """Create a new SBU straight from a filled-in workbook. All or nothing."""
    database.ensure_product_tables(db())
    payload, errors = _sbu_workbook_payload(_import_file())
    pid = None
    if not errors:
        try:
            cid = int(payload.get("company_id") or request.form.get("company_id") or 0)
            check_company_access(cid)
            payload["company_id"] = cid
            n = db().execute("SELECT COUNT(*)+1 FROM products").fetchone()[0]
            pid = db().execute(
                "INSERT INTO products (company_id, code, name, stage, target_year, sort) VALUES (?,?,?,?,?,?)",
                (cid, payload.get("code") or "SBU-%02d" % n, payload["name"], "build",
                 int(payload.get("target_year") or datetime.now().year + 1), n)).lastrowid
            _apply_product_payload(pid, payload)
        except ValueError as e:
            errors = [str(e)]
    return _sbu_import_result(pid, payload, errors, 201)


@app.delete("/api/products/<int:pid>")
@role_required("admin", "finance")
def delete_product(pid):
    _product_access(pid)
    for t in ("product_cost_lines", "product_oneoffs", "product_capex", "product_projects"):
        db().execute("DELETE FROM %s WHERE product_id=?" % t, (pid,))
    db().execute("DELETE FROM entity_images WHERE kind='product' AND entity_id=?", (pid,))
    db().execute("DELETE FROM products WHERE id=?", (pid,))
    db().commit()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Pictures for an SBU or an investment initiative (shown beside the name)
# --------------------------------------------------------------------------

IMAGE_MAX_BYTES = 1500000
# decided from the file's own first bytes, never from what the browser claims:
# anything else (SVG, HTML) could run script when served back
_IMAGE_MAGIC = ((b"\x89PNG\r\n\x1a\n", "image/png"), (b"\xff\xd8\xff", "image/jpeg"),
                (b"GIF87a", "image/gif"), (b"GIF89a", "image/gif"))


def _image_mime(data):
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    for magic, mime in _IMAGE_MAGIC:
        if data.startswith(magic):
            return mime
    return None


def _image_owner(kind, eid):
    """The same access rule as the thing the picture belongs to."""
    if kind == "product":
        _product_access(eid)
    elif kind == "investment":
        row = db().execute("SELECT company_id FROM investments WHERE id=?", (eid,)).fetchone()
        if not row:
            raise ValueError("Investment not found")
        check_company_access(row["company_id"])
    elif kind == "project":
        row = db().execute("SELECT company_id FROM projects WHERE id=?", (eid,)).fetchone()
        if not row:
            raise ValueError("Project not found")
        check_company_access(row["company_id"])
    elif kind == "money":
        _money_access(eid)
    else:
        raise ValueError("Pictures are kept for SBUs, investments, projects and invoice tracks")


def _image_version(kind, eid):
    row = db().execute("SELECT updated_at FROM entity_images WHERE kind=? AND entity_id=?",
                       (kind, eid)).fetchone()
    return row[0] if row else None


@app.get("/api/images/<kind>/<int:eid>")
@login_required
def get_entity_image(kind, eid):
    _image_owner(kind, eid)
    row = db().execute("SELECT mime, data FROM entity_images WHERE kind=? AND entity_id=?",
                       (kind, eid)).fetchone()
    if not row:
        return jsonify({"error": "No picture"}), 404
    # the list asks with ?v=<updated_at>, so a replaced picture is a new URL
    resp = send_file(io.BytesIO(row["data"]), mimetype=row["mime"], max_age=30 * 86400)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


@app.post("/api/images/<kind>/<int:eid>")
@role_required("admin", "finance")
def put_entity_image(kind, eid):
    _image_owner(kind, eid)
    f = request.files.get("file")
    if f is None:
        raise ValueError("No picture uploaded")
    data = f.read(IMAGE_MAX_BYTES + 1)
    if len(data) > IMAGE_MAX_BYTES:
        raise ValueError("The picture is larger than 1.5 MB")
    mime = _image_mime(data)
    if not mime:
        raise ValueError("That file is not a PNG, JPG, WebP or GIF picture")
    db().execute("INSERT OR REPLACE INTO entity_images (kind, entity_id, mime, data, updated_at)"
                 " VALUES (?,?,?,?, strftime('%Y-%m-%d %H:%M:%f','now'))", (kind, eid, mime, data))
    db().commit()
    return jsonify({"ok": True, "v": _image_version(kind, eid)})


# The painted scenes in static/assets/art - one stands for an SBU or an initiative
# until a picture of its own is uploaded (the client picks a default by id or by
# investment category; a choice made in the settings is stored here).
ART_KEYS = {"product": ("watchtower", "forge", "harbor", "citadel", "observatory", "caravan"),
            "investment": ("orchard", "bridge", "laboratory", "village", "keep", "windmill"),
            "project": ("scaffold", "aqueduct", "academy", "signal", "festival", "herald", "quarry", "townhall"),
            "money": ("courier", "tollgate", "treasury", "market", "customs", "ferry")}
ART_TABLES = {"product": "products", "investment": "investments", "project": "projects", "money": "money_tracker"}


@app.put("/api/images/<kind>/<int:eid>/art")
@role_required("admin", "finance")
def put_entity_art(kind, eid):
    _image_owner(kind, eid)
    art = (request.get_json(force=True) or {}).get("art") or None
    if art is not None and art not in ART_KEYS[kind]:
        raise ValueError("Unknown picture")
    db().execute("UPDATE %s SET art=? WHERE id=?" % ART_TABLES[kind], (art, eid))
    db().commit()
    return jsonify({"ok": True, "art": art})


@app.delete("/api/images/<kind>/<int:eid>")
@role_required("admin", "finance")
def delete_entity_image(kind, eid):
    _image_owner(kind, eid)
    db().execute("DELETE FROM entity_images WHERE kind=? AND entity_id=?", (kind, eid))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/products/<int:pid>/cash-brief")
@login_required
def product_cash_brief(pid):
    """Cash in, cash out and outflow per project for the CEO Dashboard popup."""
    p = _product_access(pid)
    out = sbu_cash.brief(db(), p, accessible_company_ids(), year_param())
    out["name"] = p["name"]
    out["companies"] = [dict(r) for r in db().execute(
        "SELECT id, code, name FROM companies WHERE id IN (%s) ORDER BY code"
        % ",".join("?" * len(accessible_company_ids())), accessible_company_ids())] if accessible_company_ids() else []
    return jsonify(out)


@app.put("/api/products/<int:pid>/cash-source")
@role_required("admin", "finance")
def product_cash_source(pid):
    """Choose the company whose projects make up the SBU's cash brief (blank =
    the company of its linked projects)."""
    _product_access(pid)
    cid = (request.get_json(force=True) or {}).get("company_id")
    cid = int(cid) if cid not in (None, "", 0, "0") else None
    if cid is not None:
        check_company_access(cid)
    db().execute("UPDATE products SET cash_company_id=? WHERE id=?", (cid, pid))
    db().commit()
    return jsonify({"ok": True, "company_id": cid})


def _product_links(row):
    try:
        links = json.loads(row["links"] or "[]") if "links" in row.keys() else []
    except (TypeError, ValueError):
        links = []
    return [dict(l, kind=sbu_live.link_kind(l.get("url"))) for l in links if isinstance(l, dict) and l.get("url")]


@app.get("/api/products/<int:pid>/live")
@login_required
def product_live(pid):
    """(v1.12b) The SBU's live Google Sheet, read now (cached a few minutes;
    ?refresh=1 reads it again). Nothing from the sheet is stored."""
    p = _product_access(pid)
    url = p["live_url"] if "live_url" in p.keys() else ""
    out = {"live_url": url or "", "links": _product_links(p), "connected": bool(url),
           "readable_link": bool(url and sbu_live.export_url(url))}
    if not url:
        return jsonify(out)
    if not out["readable_link"]:
        out["error"] = "This link is kept as a source, but only a Google Sheets link can be read live."
        return jsonify(out)
    year = request.args.get("year", type=int)
    try:
        out.update(sbu_live.brief(url, year, force=request.args.get("refresh") == "1"))
    except Exception as e:  # network, sharing, a sheet that is not a register: show it, never 500
        out["error"] = str(e) or e.__class__.__name__
    return jsonify(out)


@app.put("/api/products/<int:pid>/live")
@role_required("admin", "finance")
def product_live_save(pid):
    """Set the SBU's live sheet link and its further source links."""
    _product_access(pid)
    d = request.get_json(force=True) or {}
    url = sbu_live.clean_url(d.get("live_url"))
    if url and not sbu_live.export_url(url):
        raise ValueError("The live link must be a Google Sheets link (docs.google.com/spreadsheets/...) "
                         "- put any other link under Further sources")
    links = []
    for l in (d.get("links") or [])[:30]:
        u = sbu_live.clean_url((l or {}).get("url"))
        if u:
            links.append({"label": ((l.get("label") or "").strip() or u)[:80], "url": u})
    db().execute("UPDATE products SET live_url=?, links=? WHERE id=?", (url, json.dumps(links), pid))
    db().commit()
    return jsonify({"ok": True, "live_url": url, "links": links})


@app.get("/api/products/live-template.xlsx")
@login_required
def product_live_template():
    return send_file(sbu_live.template_workbook(), mimetype=XLSX, as_attachment=True,
                     download_name="MORES-HV-SBU-live-sheet-template.xlsx")


@app.get("/api/products/<int:pid>/report")
@login_required
def product_report(pid):
    """The SBU finance report - the NX-Sentimind workbook's six views, from the
    ledger and the SBU's report settings."""
    _product_access(pid)
    return jsonify(sbu_report.build(db(), pid, accessible_company_ids(), year_param()))


@app.put("/api/products/<int:pid>/report")
@role_required("admin", "finance")
def save_product_report(pid):
    """Save the Report settings tab. Linked projects must already be linked."""
    _product_access(pid)
    clean = sbu_report.clean_settings(request.get_json(force=True) or {})
    linked = {str(r[0]) for r in db().execute(
        "SELECT project_id FROM product_projects WHERE product_id=?", (pid,))}
    clean["projects"] = {k: v for k, v in clean["projects"].items() if k in linked}
    db().execute("UPDATE products SET report=? WHERE id=?", (json.dumps(clean), pid))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/products/<int:pid>/report.xlsx")
@login_required
def product_report_xlsx(pid):
    row = _product_access(pid)
    rep = sbu_report.build(db(), pid, accessible_company_ids(), year_param())
    name = re.sub(r"[^A-Za-z0-9_-]+", "_", row["code"] or row["name"] or "SBU").strip("_") or "SBU"
    return _xlsx(excel_io.export_sbu_report(rep), "finance_report_%s_%d.xlsx" % (name, rep["year"]))


@app.get("/api/products/<int:pid>/analysis")
@login_required
def product_analysis(pid):
    _product_access(pid)
    return jsonify(product_fa.analyse(db(), pid, accessible_company_ids()))


@app.get("/api/oracle/readiness")
@login_required
def oracle_readiness():
    """Is the Oracle being given enough to answer with?

    Documentation that only explains the concepts leaves the reader to work out
    which step THEY are missing. This reports the six things that actually decide
    whether a verdict means anything, each as a plain pass/warn/fail with the real
    number behind it, so the guide can point at the one screen worth opening next.
    """
    year = year_param()
    ids = accessible_company_ids()
    if not ids:
        return jsonify({"year": year, "checks": []})
    ph = ",".join("?" * len(ids))
    conn = db()

    # 1 - is there a budget at all
    brow = conn.execute(
        "SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS total FROM budgets"
        " WHERE year=? AND company_id IN (%s) AND amount<>0" % ph, [year] + ids).fetchone()

    # 2 - is any money IN marked committed (this is what decides KRITIS-by-default)
    crow = conn.execute(
        "SELECT COALESCE(SUM(CASE WHEN b.certainty='committed' THEN b.amount ELSE 0 END),0) AS committed,"
        " COALESCE(SUM(b.amount),0) AS total FROM budgets b JOIN accounts a ON a.id=b.account_id"
        " WHERE b.year=? AND b.company_id IN (%s) AND a.type='revenue' AND b.amount<>0" % ph,
        [year] + ids).fetchone()

    # 3 - is a minimum cash floor set
    policy = get_buffer_policy()
    floors, _fw = fpa_cash.buffer_floors(conn, ids, policy, year)
    with_floor = sum(1 for f in floors.values() if f["absolute_floor"])

    # 4 - unscheduled investment commitment the Oracle has to guess a date for.
    # Derived PER INVESTMENT with the same formula fpa_cash.materialise uses -
    # committed less everything scheduled (any year) less what has already been
    # paid out, floored at zero - so this screen and the Oracle's own warning
    # can never quote two different numbers for the same thing.
    unscheduled = 0.0
    for inv in conn.execute(
            "SELECT id, committed_amount FROM investments WHERE company_id IN (%s)" % ph,
            ids).fetchall():
        sched = conn.execute(
            "SELECT COALESCE(SUM(amount),0) FROM investment_commitments WHERE investment_id=?",
            (inv["id"],)).fetchone()[0] or 0
        already = conn.execute(
            "SELECT COALESCE(SUM(amount),0) FROM investment_events"
            " WHERE investment_id=? AND kind='outflow'", (inv["id"],)).fetchone()[0] or 0
        unscheduled += max(0.0, (inv["committed_amount"] or 0) - sched - already)
    unscheduled = round(unscheduled, 2)

    # 5 - receivables the Oracle has to guess a collection date for
    ar = conn.execute(
        "SELECT COUNT(*) AS n, SUM(CASE WHEN paid_date IS NULL OR paid_date='' THEN 1 ELSE 0 END) AS guessed"
        " FROM receivables WHERE company_id IN (%s) AND (amount - COALESCE(paid,0)) > 0.005" % ph,
        ids).fetchone()

    # 6 - accounts whose cash-flow class is still unset
    unclassed = conn.execute(
        "SELECT COUNT(DISTINCT code) FROM accounts WHERE company_id IN (%s) AND is_active=1"
        " AND type IN ('revenue','expense') AND COALESCE(cash_flow_class,'')=''" % ph, ids).fetchone()[0]

    def chk(key, state_, title, detail, route, cta):
        return {"key": key, "state": state_, "title": title, "detail": detail,
                "route": route, "cta": cta}

    n_co = len(floors) or 1
    rev_total = crow["total"] or 0
    rev_pct = round(100.0 * (crow["committed"] or 0) / rev_total, 1) if rev_total else 0.0
    checks = [
        chk("budget", "pass" if brow["n"] else "fail",
            "A budget exists for this year",
            ("%d budget lines for %d, totalling %s."
             % (brow["n"], year, fpa_cash._rp(brow["total"])) if brow["n"] else
             "Nothing is budgeted for %d, so there is nothing to forecast." % year),
            "budgets", "Open Budget Center"),
        chk("committed", "pass" if rev_pct >= 50 else ("warn" if rev_pct > 0 else "fail"),
            "Contracted revenue is marked 'committed'",
            ("%s%% of budgeted revenue is committed (%s of %s). The Bound run counts "
             "ONLY committed money in, so anything left as 'planned' is treated as "
             "income that may never arrive."
             % (rev_pct, fpa_cash._rp(crow["committed"]), fpa_cash._rp(rev_total))
             if rev_total else "No revenue is budgeted yet."),
            "budgets", "Set certainty in Budget Center"),
        chk("floor", "pass" if with_floor == n_co else ("warn" if with_floor else "fail"),
            "Every company has a minimum cash floor",
            "%d of %d companies have a minimum set. Without one the only test is "
            "'not below zero', which is far too late to be useful."
            % (with_floor, n_co),
            "oracle", "Open Cash policy"),
        chk("commitments", "pass" if unscheduled <= 0.005 else "warn",
            "Investment commitments carry a schedule",
            ("Everything committed has a week." if unscheduled <= 0.005 else
             "%s of committed investment has no date, so the Oracle spreads it evenly "
             "across the rest of the year — a defensible guess, not a safe one."
             % fpa_cash._rp(unscheduled)),
            "investments", "Open Investment Center"),
        chk("receivables", "pass" if not (ar["guessed"] or 0) else "warn",
            "Open receivables have a payment history",
            ("Every open receivable has a recorded paid date." if not (ar["guessed"] or 0) else
             "%d of %d open receivables have no paid date, so collection is assumed "
             "%d days after the due date." % (ar["guessed"], ar["n"],
                                              int(policy.get("default_collection_lag_days", 14)))),
            "receivables", "Open Receivables"),
        chk("cfclass", "pass" if not unclassed else "warn",
            "Accounts say how they move cash",
            ("Every revenue and expense account is classified." if not unclassed else
             "%d accounts have no cash-flow class. Anything non-cash (depreciation) "
             "must be marked 'noncash' or it is treated as real spending." % unclassed),
            "settings", "Settings \u2192 Budget & Oracle"),
    ]
    order = {"fail": 0, "warn": 1, "pass": 2}
    checks.sort(key=lambda c: order.get(c["state"], 3))
    return jsonify({
        "year": year, "checks": checks,
        "ready": all(c["state"] == "pass" for c in checks),
        "blocking": sum(1 for c in checks if c["state"] == "fail"),
    })


@app.get("/api/oracle/sensitivity")
@login_required
def oracle_sensitivity():
    """One-way tornado, break-even, the two-way grid and the crisis shock.
    READ-ONLY, and always computed on the Bound run."""
    vid = version_param()
    axes = request.args.get("axes")
    axes = [a for a in axes.split(",") if a in fpa_cash.SENS_AXES] if axes else None
    data = fpa_cash.sensitivity(db(), vid, get_buffer_policy(), accessible_company_ids(),
                                request.args.get("year") or year_param(),
                                get_cash_codes(), axes)
    return jsonify(data)


@app.get("/api/oracle/ledger")
@login_required
def oracle_ledger():
    """One run's ledger, daily or aggregated to the planning weeks."""
    vid = version_param()
    run = request.args.get("run", "bound")
    if run not in fpa_cash.RUNS:
        raise ValueError("run must be bound, base or optimistic")
    grain = request.args.get("grain", "week")
    scope = request.args.get("scope", "group")
    ids = accessible_company_ids()
    if scope not in ("group", "", None):
        cid = int(scope)
        check_company_access(cid)
        ids = [cid]
    policy = get_buffer_policy()
    ver = fpa_cash.resolve_version(db(), vid, year_param())
    year = int(request.args.get("year") or ver["year"])
    start, end = "%d-01-01" % year, "%d-12-31" % year
    items, warnings = fpa_cash.materialise(db(), vid, policy, year, ids)
    opening = fpa_cash.opening_cash(db(), ids, start, get_cash_codes())
    ledger = fpa_cash.daily_ledger(fpa_cash.filter_run(items, run, policy),
                                   opening, start, end)
    floors, fw = fpa_cash.buffer_floors(db(), ids, policy, year)
    floor = round(sum(f["floor"] for f in floors.values()), 2)
    return jsonify({
        "version_id": vid, "run": run, "grain": grain, "year": year,
        "opening_cash": opening, "floor": floor,
        "ledger": ledger if grain == "day" else fpa_cash.weekly_view(ledger, year),
        "warnings": warnings + fw,
    })


# --------------------------------------------------------------------------
# Custom fields
# --------------------------------------------------------------------------

@app.get("/api/custom-fields")
@login_required
def list_custom_fields():
    entity = request.args.get("entity")
    where, params = ["is_active=1"], []
    if entity:
        where.append("entity=?")
        params.append(entity)
    rows = db().execute(
        "SELECT * FROM custom_fields WHERE %s ORDER BY entity, id" % " AND ".join(where),
        params).fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/custom-fields")
@role_required("admin")
def create_custom_field():
    d = request.get_json(force=True)
    if d.get("entity") not in ("journal", "project"):
        raise ValueError("Entity must be 'journal' or 'project'")
    if d.get("field_type", "text") not in ("text", "number", "date", "select"):
        raise ValueError("Invalid field type")
    if not d.get("label"):
        raise ValueError("Label is required")
    key = d.get("field_key") or d["label"].lower().replace(" ", "_")
    cur = db().execute(
        "INSERT INTO custom_fields (company_id, entity, label, field_key, field_type, options)"
        " VALUES (?,?,?,?,?,?)",
        (d.get("company_id") or None, d["entity"], d["label"], key,
         d.get("field_type", "text"), d.get("options", "")))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.delete("/api/custom-fields/<int:fid>")
@role_required("admin")
def delete_custom_field(fid):
    db().execute("UPDATE custom_fields SET is_active=0 WHERE id=?", (fid,))
    db().commit()
    return jsonify({"ok": True})


def _save_custom_values(custom, entity, entity_id):
    if not custom:
        return
    fields = {str(r["id"]): r for r in db().execute(
        "SELECT * FROM custom_fields WHERE entity=? AND is_active=1", (entity,))}
    for fid, value in custom.items():
        if str(fid) in fields:
            db().execute(
                """INSERT INTO custom_field_values (field_id, entity_id, value) VALUES (?,?,?)
                   ON CONFLICT (field_id, entity_id) DO UPDATE SET value=excluded.value""",
                (int(fid), entity_id, str(value)))


def _attach_custom_values(rows, entity):
    if not rows:
        return
    ids = [r["id"] for r in rows]
    vals = db().execute(
        """SELECT v.entity_id, v.value, f.id AS field_id, f.label
           FROM custom_field_values v JOIN custom_fields f ON f.id = v.field_id
           WHERE f.entity=? AND f.is_active=1 AND v.entity_id IN (%s)"""
        % ",".join("?" * len(ids)), [entity] + ids).fetchall()
    by_entity = {}
    for v in vals:
        by_entity.setdefault(v["entity_id"], {})[str(v["field_id"])] = v["value"]
    for r in rows:
        r["custom"] = by_entity.get(r["id"], {})


def _company_name(cid):
    row = db().execute("SELECT name FROM companies WHERE id=?", (cid,)).fetchone()
    return row["name"] if row else "?"


# --------------------------------------------------------------------------
# Databases (admin) — separate data stores (MORES-GROUP, TEST-SERVER, ...)
# --------------------------------------------------------------------------

@app.get("/api/databases")
@login_required
def list_databases_api():
    # Any signed-in user can see the picker; creating/deleting/profile stay admin.
    active = active_db_name()
    role = g.user["role"]
    dbs = []
    for n in database.list_databases():
        try:
            prof = _db_profile_of(n)
        except Exception:
            # an unreadable/locked file shouldn't blank the whole list — show it
            # as a locked tile rather than 500-ing the picker
            prof = dict(database.DEFAULT_DB_PROFILE, frozen=True)
        act = _db_last_activity(n)
        pic_v = _db_picture_version(n)
        dbs.append({
            "name": n, "active": n == active, "deletable": n != database.DEFAULT_DB,
            "icon": prof["icon"], "color": prof["color"], "frozen": prof["frozen"],
            "data_as_of": prof.get("data_as_of", ""),
            "picture": prof.get("picture", ""), "picture_v": pic_v,
            "enter_roles": prof["enter_roles"], "edit_roles": prof["edit_roles"],
            "can_enter": _can_enter(prof, role), "can_edit": _can_edit(prof, role),
            "last_entry": act["last_entry"], "last_at": act["last_at"],
            "entries": act["entries"],
        })
    # non-admins only see databases they can actually open — everything else is
    # hidden from the picker entirely; only admins see the full list
    if role != "admin":
        dbs = [d for d in dbs if d["can_enter"]]
    return jsonify({
        "active": active, "default": database.DEFAULT_DB,
        "can_manage": role == "admin", "role": role, "databases": dbs,
    })


@app.put("/api/databases/<name>/profile")
@role_required("admin")
def set_database_profile_api(name):
    if name not in database.list_databases():
        raise ValueError("Database '%s' not found" % name)
    d = request.get_json(force=True)
    updates = {}
    for key in ("icon", "color"):
        if key in d:
            updates[key] = str(d.get(key) or "")
    if "picture" in d:
        pic = str(d.get("picture") or "")
        if pic and pic not in DB_ART:
            raise ValueError("Unknown picture")
        updates["picture"] = pic
    if "data_as_of" in d:
        v = str(d.get("data_as_of") or "").strip()[:10]
        if v and not _valid_date(v):
            raise ValueError("Data-as-of must be a date, e.g. 2026-07-31")
        updates["data_as_of"] = v
    if "frozen" in d:
        updates["frozen"] = bool(d.get("frozen"))
    for key in ("enter_roles", "edit_roles"):
        if key in d:
            updates[key] = [r for r in (d.get(key) or []) if r in database.DB_ROLES]
    if name == active_db_name():
        prof = database.set_db_profile(db(), updates)
    else:
        conn = database.get_db(name)
        try:
            prof = database.set_db_profile(conn, updates)
        finally:
            conn.close()
    return jsonify({"ok": True, "profile": prof})


# (v1.12) The database-select screen shows each database over a background: a
# painted scene from static/assets/art/db-*.webp, or a picture an admin uploads.
# The upload lives INSIDE that database (entity_images, kind 'database', id 1),
# so it travels with the file.
DB_ART = ("capital", "outpost", "beacon", "vault", "aurora", "ember")
DB_PICTURE_MAX = 3 * 1024 * 1024


def _db_picture_version(name):
    try:
        conn = database.get_db(name)
    except Exception:
        return None
    try:
        row = conn.execute("SELECT updated_at FROM entity_images WHERE kind='database' AND entity_id=1").fetchone()
        return row[0] if row else None
    except Exception:
        return None
    finally:
        conn.close()


def _db_picture_conn(name, admin=False):
    """The named database's connection for its picture. Seeing the picture needs
    the right to enter the database (admins always may); changing it is admin."""
    if admin and g.user["role"] != "admin":
        raise PermissionError("Only an administrator can change the picture")
    conn, close = _open_named_db(name)
    if not admin and g.user["role"] != "admin" and not _can_enter(database.get_db_profile(conn), g.user["role"]):
        if close:
            conn.close()
        raise PermissionError("You don't have access to this database")
    conn.execute("CREATE TABLE IF NOT EXISTS entity_images (kind TEXT NOT NULL, entity_id INTEGER NOT NULL,"
                 " mime TEXT NOT NULL, data BLOB NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')),"
                 " PRIMARY KEY (kind, entity_id))")
    return conn, close


@app.get("/api/databases/<name>/picture")
@login_required
def get_database_picture(name):
    conn, close = _db_picture_conn(name)
    try:
        row = conn.execute("SELECT mime, data FROM entity_images WHERE kind='database' AND entity_id=1").fetchone()
    finally:
        if close:
            conn.close()
    if not row:
        return jsonify({"error": "No picture"}), 404
    resp = send_file(io.BytesIO(row["data"]), mimetype=row["mime"], max_age=30 * 86400)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    return resp


@app.post("/api/databases/<name>/picture")
@login_required
def put_database_picture(name):
    f = request.files.get("file")
    if f is None:
        raise ValueError("No picture uploaded")
    data = f.read(DB_PICTURE_MAX + 1)
    if len(data) > DB_PICTURE_MAX:
        raise ValueError("The picture is larger than 3 MB")
    mime = _image_mime(data)
    if not mime:
        raise ValueError("That file is not a PNG, JPG, WebP or GIF picture")
    conn, close = _db_picture_conn(name, admin=True)
    try:
        conn.execute("INSERT OR REPLACE INTO entity_images (kind, entity_id, mime, data, updated_at)"
                     " VALUES ('database', 1, ?, ?, strftime('%Y-%m-%d %H:%M:%f','now'))", (mime, data))
        conn.commit()
    finally:
        if close:
            conn.close()
    return jsonify({"ok": True, "v": _db_picture_version(name)})


@app.delete("/api/databases/<name>/picture")
@login_required
def delete_database_picture(name):
    conn, close = _db_picture_conn(name, admin=True)
    try:
        conn.execute("DELETE FROM entity_images WHERE kind='database' AND entity_id=1")
        conn.commit()
    finally:
        if close:
            conn.close()
    return jsonify({"ok": True})


@app.post("/api/databases")
@role_required("admin")
def create_database_api():
    d = request.get_json(force=True)
    name = database.create_database(d.get("name", ""), seed_demo=bool(d.get("seed_demo", True)))
    return jsonify({"name": name}), 201


@app.delete("/api/databases/<name>")
@role_required("admin")
def delete_database_api(name):
    if name == active_db_name():
        raise ValueError("Switch to another database before deleting this one")
    database.delete_database(name)
    return jsonify({"ok": True})


@app.post("/api/databases/switch")
@login_required
def switch_database_api():
    d = request.get_json(force=True)
    name = d.get("name", "")
    if name not in database.list_databases():
        raise ValueError("Database '%s' not found" % name)
    # the same person must exist in the target database with the SAME role —
    # matching on role too prevents a low-privilege user from switching into a
    # database where their username happens to map to a higher-privileged account
    role = g.user["role"]
    target = database.get_db(name)
    try:
        row = target.execute(
            "SELECT id FROM users WHERE username=? AND is_active=1 AND role=?",
            (g.user["username"], role)).fetchone()
        # admins may open every database — if this admin's exact username isn't
        # provisioned in the target, bind the session to any active admin there
        if not row and role == "admin":
            row = target.execute(
                "SELECT id FROM users WHERE role='admin' AND is_active=1 ORDER BY id"
            ).fetchone()
        prof = database.get_db_profile(target)
    finally:
        target.close()
    if not row:
        raise ValueError("Your %s account does not exist in '%s'" % (role, name))
    if not _can_enter(prof, role):
        raise ValueError("'%s' is %s — you don't have access to open it."
                         % (name, "frozen" if prof["frozen"] else "restricted for your role"))
    session["active_db"] = name
    session["user_id"] = row["id"]
    g.pop("db", None)
    return jsonify({"ok": True, "active": name})


def _iso_or_none(v):
    """A date typed into a form -> ISO, or None. DD/MM/YYYY is accepted."""
    s = (v or "").strip()
    if not s:
        return None
    iso = excel_io._iso_date(s)
    if not iso:
        raise ValueError("'%s' is not a date - use DD/MM/YYYY" % s)
    return iso


# --------------------------------------------------------------------------
# Cashflow projection workbook -> a new Oracle scenario
# --------------------------------------------------------------------------

def _cf_account(company_id, kind, given=None):
    """The account an imported cash line sits on. The sheet names no accounts, so
    money in lands on 'other revenue' and money out on 'miscellaneous' unless the
    importer picks better ones - the direction is what the Oracle actually reads."""
    want = "revenue" if kind == "in" else "expense"
    if given:
        row = db().execute("SELECT id, code, name, type FROM accounts WHERE id=? AND company_id=?",
                           (int(given), company_id)).fetchone()
        if not row:
            raise ValueError("That account is not in the chosen company")
        if row["type"] != want:
            raise ValueError("Money %s must sit on a %s account — %s %s is %s"
                             % (kind, want, row["code"], row["name"], row["type"]))
        return row
    for code in (("4900", "4100") if kind == "in" else ("6900", "6600")):
        row = db().execute("SELECT id, code, name, type FROM accounts"
                           " WHERE company_id=? AND code=? AND is_active=1",
                           (company_id, code)).fetchone()
        if row:
            return row
    row = db().execute("SELECT id, code, name, type FROM accounts WHERE company_id=? AND type=?"
                       " AND is_active=1 ORDER BY code", (company_id, want)).fetchone()
    if not row:
        raise ValueError("This company has no %s account to book imported money %s on" % (want, kind))
    return row


def _project_budget_stats(company_id, year):
    """Per project: what it is budgeted to earn and spend, and what the ledger
    has actually booked. Context for planning cash against a project."""
    out = {}

    def slot(code, name):
        return out.setdefault(code, {"code": code, "name": name, "budget_revenue": 0.0,
                                     "budget_cost": 0.0, "actual_revenue": 0.0, "actual_cost": 0.0})

    for r in db().execute(
            "SELECT p.code AS code, p.name AS name, a.type AS type, SUM(b.amount) AS amt"
            " FROM budgets b JOIN accounts a ON a.id=b.account_id"
            " JOIN projects p ON p.id=b.project_id"
            " WHERE b.company_id=? AND b.year=? AND a.type IN ('revenue','expense')"
            " GROUP BY p.code, p.name, a.type", (company_id, year)):
        d = slot(r["code"], r["name"])
        d["budget_revenue" if r["type"] == "revenue" else "budget_cost"] += r["amt"] or 0
    for r in db().execute(
            "SELECT p.code AS code, p.name AS name, a.type AS type,"
            " SUM(jl.debit - jl.credit) AS dr FROM journal_lines jl"
            " JOIN journal_entries je ON je.id=jl.entry_id"
            " JOIN accounts a ON a.id=jl.account_id JOIN projects p ON p.id=jl.project_id"
            " WHERE je.status='posted' AND strftime('%Y', je.date)=? AND p.company_id=?"
            " AND a.type IN ('revenue','expense') GROUP BY p.code, p.name, a.type",
            (str(year), company_id)):
        d = slot(r["code"], r["name"])
        amt = (r["dr"] or 0) * (-1 if r["type"] == "revenue" else 1)
        d["actual_revenue" if r["type"] == "revenue" else "actual_cost"] += amt
    for d in out.values():
        for k in ("budget_revenue", "budget_cost", "actual_revenue", "actual_cost"):
            d[k] = round(d[k], 2)
    return sorted(out.values(), key=lambda x: x["code"])


@app.get("/api/templates/oracle-plan")
@login_required
def oracle_plan_template():
    """The Oracle's plan template, written from this company's own data: every
    account and project is a drop-down, and the budget already in the system is
    written out as rows to scroll through and edit."""
    company_id = int(request.args.get("company_id") or 0)
    check_company_access(company_id)
    year = year_param()
    project_id = request.args.get("project_id")
    project_id = int(project_id) if project_id else None
    if project_id:
        project_in_company(project_id, company_id)
    accounts = [dict(r) for r in db().execute(
        "SELECT code, name, type, cash_flow_class FROM accounts"
        " WHERE company_id=? AND is_active=1 ORDER BY code", (company_id,))]
    projects = [dict(r) for r in db().execute(
        "SELECT code, name FROM projects WHERE company_id=? ORDER BY code", (company_id,))]
    sql = ("SELECT a.code AS account_code, a.name AS account_name, a.type AS account_type,"
           " a.cash_flow_class AS acct_cf, p.code AS project_code, b.year, b.month, b.week,"
           " b.amount, b.certainty, b.cf_class, COALESCE(b.note,'') AS note"
           " FROM budgets b JOIN accounts a ON a.id=b.account_id"
           " LEFT JOIN projects p ON p.id=b.project_id"
           " WHERE b.company_id=? AND b.year=? AND b.amount<>0")
    params = [company_id, year]
    if project_id:
        sql += " AND b.project_id=?"
        params.append(project_id)
    sql += " ORDER BY p.code, a.code, b.month, b.week"
    rows = [{"account_code": r["account_code"], "account_name": r["account_name"],
             "project_code": r["project_code"] or "", "year": r["year"], "month": r["month"],
             "week": r["week"], "flow": "in" if r["account_type"] == "revenue" else "out",
             "amount": r["amount"], "certainty": r["certainty"] or "planned",
             "cf_class": r["cf_class"] or r["acct_cf"] or "", "note": r["note"]}
            for r in db().execute(sql, params)]
    return _xlsx(excel_io.export_plan_template(
        year, _company_name(company_id), accounts, projects, rows,
        _project_budget_stats(company_id, year)), "oracle_plan_template_%d.xlsx" % year)


def _plan_items_from_template(company_id, plan, cert_in, cert_out):
    """Resolve the template's codes against THIS company -> (items, errors).

    Codes are resolved here, never in the parser: the same account code exists in
    every company, and a row booked against the wrong one would still look right.
    """
    accounts = {r["code"]: dict(r) for r in db().execute(
        "SELECT id, code, name, type, cash_flow_class FROM accounts WHERE company_id=?",
        (company_id,))}
    projects = {r["code"]: r["id"] for r in db().execute(
        "SELECT id, code FROM projects WHERE company_id=?", (company_id,))}
    items, errors = [], []
    for r in plan["rows"]:
        acc = accounts.get(r["account_code"])
        if not acc:
            errors.append("Row %d: account '%s' is not in this company."
                          % (r["row"], r["account_code"]))
            continue
        pid = None
        if r["project_code"]:
            pid = projects.get(r["project_code"])
            if not pid:
                errors.append("Row %d: project '%s' is not in this company."
                              % (r["row"], r["project_code"]))
                continue
        flow = r["flow"] or ("in" if acc["type"] == "revenue" else "out")
        cert = r["certainty"] or (cert_in if flow == "in" else cert_out)
        if cert not in fpa_cash.CERTAINTIES:
            errors.append("Row %d: certainty '%s' is not one of %s."
                          % (r["row"], cert, ", ".join(fpa_cash.CERTAINTIES)))
            continue
        cls = r["cf_class"] or acc["cash_flow_class"] or ""
        if cls and cls not in database.CASH_FLOW_CLASSES:
            errors.append("Row %d: cash class '%s' is not one of %s."
                          % (r["row"], cls, ", ".join(database.CASH_FLOW_CLASSES)))
            continue
        if not fpa_cash.week_dates(r["year"], r["month"], r["week"]):
            errors.append("Row %d: W%d of %02d/%d has no days - nothing can be planned in it."
                          % (r["row"], r["week"], r["month"], r["year"]))
            continue
        items.append({"account_id": acc["id"], "account_code": acc["code"],
                      "account_name": acc["name"], "project_id": pid,
                      "project_code": r["project_code"], "year": r["year"], "month": r["month"],
                      "week": r["week"], "flow": flow, "amount": r["amount"], "certainty": cert,
                      "cf_class": cls, "note": r["note"] or ("%s %s" % (acc["code"], acc["name"]))})
    return items, errors


def _plan_names(company_id):
    """Every way a sheet may write a project or an investment -> (project_id,
    investment_id, shown as). The import company's own project wins a name that
    two companies share; a name still shared after that tags nothing."""
    index = {}

    def put(key, val, own):
        key = (key or "").strip().lower()
        if key:
            index.setdefault(key, []).append((own, val))

    ids = accessible_company_ids()
    ph = ",".join("?" * len(ids))
    for p in db().execute("SELECT id, code, name, company_id FROM projects WHERE company_id IN (%s)" % ph, ids):
        val = (p["id"], None, p["code"])
        own = p["company_id"] == company_id
        for key in (p["code"], p["name"], "%s - %s" % (p["code"], p["name"]),
                    "%s \u2014 %s" % (p["code"], p["name"])):
            put(key, val, own)
    for i in db().execute("SELECT id, name, company_id FROM investments WHERE company_id IN (%s)" % ph, ids):
        put(i["name"], (None, i["id"], "INV " + i["name"]), i["company_id"] == company_id)
    out = {}
    for key, hits in index.items():
        uniq = {v for _, v in hits}
        if len(uniq) == 1:
            out[key] = uniq.pop()
        else:
            own = {v for o, v in hits if o}
            if len(own) == 1:
                out[key] = own.pop()
    return out


def _cash_sheet_items(company_id, plan, acc_in, acc_out, cert_in, cert_out):
    """Rows of a hand-kept or quarterly sheet -> plan items.

    KODE names the account; a positive value must sit on a revenue account and a
    negative one on a cost account, otherwise the row is refused - a sign slip
    would otherwise move cash the wrong way. A row with no KODE books on the
    default in / out account. The NAME tags the project or investment it matches
    exactly; any other label stays a plain description."""
    accounts = {r["code"]: dict(r) for r in db().execute(
        "SELECT id, code, name, type FROM accounts WHERE company_id=?", (company_id,))}
    names = _plan_names(company_id)
    items, errors, tagged = [], [], 0
    for b in plan["weeks"]:
        for it in b["items"]:
            acc = acc_in if it["flow"] == "in" else acc_out
            code = it.get("code") or ""
            if code:
                hit = accounts.get(code)
                want = "revenue" if it["flow"] == "in" else "expense"
                if not hit:
                    errors.append("%s (row %d): KODE %s is not an account in this company."
                                  % (b["label"], it["row"], code))
                    continue
                if hit["type"] != want:
                    errors.append("%s (row %d): '%s' is %s on %s %s, a %s account - a positive value "
                                  "belongs on a revenue account and a negative one on a cost account."
                                  % (b["label"], it["row"], it["label"],
                                     "money in" if it["flow"] == "in" else "money out",
                                     hit["code"], hit["name"], hit["type"]))
                    continue
                acc = hit
            pid, iid, shown = names.get(it["label"].strip().lower(), (None, None, ""))
            tagged += 1 if (pid or iid) else 0
            items.append({"account_id": acc["id"], "account_code": acc["code"], "account_name": acc["name"],
                          "project_id": pid, "investment_id": iid, "project_code": shown,
                          "year": b["year"], "month": b["month"], "week": b["week"], "flow": it["flow"],
                          "amount": it["amount"], "certainty": cert_in if it["flow"] == "in" else cert_out,
                          "cf_class": "operating", "note": it["label"], "coded": bool(code)})
    return items, errors, tagged


@app.get("/api/templates/oracle-quarter")
@login_required
def oracle_quarter_template():
    """The quarterly cash sheet in the hand-kept Q4 layout, filled from the live
    budget: per week NAME | KODE | VALUE, positive for revenue, negative for cost."""
    cid = int(request.args.get("company_id") or main_company_id() or accessible_company_ids()[0])
    check_company_access(cid)
    year = year_param()
    q = int(request.args.get("quarter") or ((datetime.now().month - 1) // 3 + 1))
    if not 1 <= q <= 4:
        raise ValueError("Quarter must be 1 to 4")
    months = [3 * q - 2, 3 * q - 1, 3 * q]
    co = db().execute("SELECT code, name FROM companies WHERE id=?", (cid,)).fetchone()
    weeks = {}
    for r in db().execute(
            "SELECT b.month, b.week, a.code, a.name AS account_name, a.type, p.name AS project_name,"
            " SUM(b.amount) AS amount FROM budgets b JOIN accounts a ON a.id = b.account_id"
            " LEFT JOIN projects p ON p.id = b.project_id"
            " WHERE b.company_id=? AND b.year=? AND b.month IN (?,?,?) AND a.type IN ('revenue','expense')"
            " GROUP BY b.month, b.week, a.code, a.type, b.project_id"
            " HAVING ABS(SUM(b.amount)) > 0.004 ORDER BY b.month, b.week, a.type DESC, a.code",
            [cid, year] + months):
        weeks.setdefault((r["month"], r["week"]), []).append({
            "name": r["project_name"] or r["account_name"], "code": r["code"],
            "value": r["amount"] if r["type"] == "revenue" else -r["amount"]})
    for r in db().execute(
            "SELECT c.month, c.week, i.name, SUM(c.amount) AS amount FROM investment_commitments c"
            " JOIN investments i ON i.id = c.investment_id WHERE i.company_id=? AND c.year=?"
            " AND c.month IN (?,?,?) GROUP BY c.month, c.week, i.id", [cid, year] + months):
        weeks.setdefault((r["month"], min(4, r["week"])), []).append(
            {"name": r["name"], "code": "", "value": -(r["amount"] or 0)})
    opening = fpa_cash.opening_cash(db(), [cid], "%d-%02d-01" % (year, months[0]), get_cash_codes())
    accounts = [(r["code"], r["name"], r["type"]) for r in db().execute(
        "SELECT code, name, type FROM accounts WHERE company_id=? AND is_active=1"
        " AND type IN ('revenue','expense') ORDER BY code", (cid,))]
    ids = accessible_company_ids()
    ph = ",".join("?" * len(ids))
    names = [(r["name"], "project", r["code"], r["co"]) for r in db().execute(
        "SELECT p.name, p.code, c.code AS co FROM projects p JOIN companies c ON c.id = p.company_id"
        " WHERE p.company_id IN (%s) ORDER BY c.code <> ?, c.code, p.code" % ph, ids + [co["code"]])]
    names += [(r["name"], "investment", "", r["co"]) for r in db().execute(
        "SELECT i.name, c.code AS co FROM investments i JOIN companies c ON c.id = i.company_id"
        " WHERE i.company_id IN (%s) ORDER BY i.name" % ph, ids)]
    buf = excel_io.export_quarter_template(year, q, "%s - %s" % (co["code"], co["name"]),
                                           opening, weeks, accounts, names)
    return _xlsx(buf, "oracle_Q%d_%d_%s.xlsx" % (q, year, re.sub(r"[^A-Za-z0-9_-]+", "_", co["code"])))


def _plan_by_account(items):
    """What the file does per account - the check a finance reader actually makes."""
    by = {}
    for it in items:
        key = (it["account_code"], it.get("project_code") or "")
        d = by.setdefault(key, {"code": it["account_code"], "name": it["account_name"],
                                "project": it.get("project_code") or "", "in": 0.0, "out": 0.0,
                                "rows": 0})
        d[it["flow"]] = round(d[it["flow"]] + it["amount"], 2)
        d["rows"] += 1
    return sorted(by.values(), key=lambda d: -(d["in"] + d["out"]))


def _plan_summary(sheet, items, warnings=None, extra=None):
    """The same shape the cashflow preview uses, so one screen reads both."""
    buckets = {}
    for it in items:
        key = (it["year"], it["month"], it["week"])
        b = buckets.get(key)
        if b is None:
            b = buckets[key] = {
                "label": "W%d %s %d" % (it["week"], excel_io.CF_MON3[it["month"] - 1], it["year"]),
                "year": it["year"], "month": it["month"], "week": it["week"],
                "opening": None, "closing": None, "items": [], "in": 0.0, "out": 0.0}
        b["items"].append({"label": it["note"], "amount": it["amount"], "flow": it["flow"]})
        b[it["flow"]] = round(b[it["flow"]] + it["amount"], 2)
    out = {"sheet": sheet, "count": len(items),
           "year": items[0]["year"] if items else year_param(),
           "total_in": round(sum(i["amount"] for i in items if i["flow"] == "in"), 2),
           "total_out": round(sum(i["amount"] for i in items if i["flow"] == "out"), 2),
           "months": sorted({"%04d-%02d" % (i["year"], i["month"]) for i in items}),
           "weeks": [buckets[k] for k in sorted(buckets)],
           "warnings": list(warnings or []), "ignored": [], "checks": [],
           "reconciled": None, "opening": None}
    out.update(extra or {})
    return out


@app.post("/api/plan/import-cashflow")
@role_required("admin", "finance")
def import_cashflow_plan():
    """Read a cash plan into a NEW Oracle scenario.

    Two shapes are accepted: this system's plan template, where every row names
    its own account and project, and a hand-kept weekly cash sheet, where they
    are not written down at all. With preview=1 nothing is written.
    """
    company_id = int(request.form.get("company_id") or 0)
    check_company_access(company_id)
    year_hint = int(request.form.get("year") or year_param())
    cert_in = request.form.get("certainty_in") or "planned"
    cert_out = request.form.get("certainty_out") or "committed"
    for c in (cert_in, cert_out):
        if c not in fpa_cash.CERTAINTIES:
            raise ValueError("Unknown certainty '%s'" % c)

    raw = _import_file().read()
    if excel_io.has_plan_sheet(io.BytesIO(raw)):
        plan, errors = excel_io.parse_plan_template(io.BytesIO(raw), year_hint)
        if plan is None:
            return jsonify({"ok": False, "errors": errors})
        items, more = _plan_items_from_template(company_id, plan, cert_in, cert_out)
        errors = errors + more
        if errors:
            return jsonify({"ok": False, "errors": errors})
        summary = _plan_summary(plan["sheet"], items,
                                extra={"kind": "plan", "by_account": _plan_by_account(items)})
    else:
        plan, errors = excel_io.parse_cashflow_workbook(io.BytesIO(raw), year_hint)
        if errors:
            return jsonify({"ok": False, "errors": errors})
        acc_in = _cf_account(company_id, "in", request.form.get("account_in"))
        acc_out = _cf_account(company_id, "out", request.form.get("account_out"))
        items, errors, tagged = _cash_sheet_items(company_id, plan, acc_in, acc_out, cert_in, cert_out)
        if errors:
            return jsonify({"ok": False, "errors": errors})
        summary = {k: plan[k] for k in ("sheet", "year", "count", "total_in", "total_out",
                                        "opening", "warnings", "ignored", "checks", "reconciled")}
        summary["kind"] = "cash"
        summary["by_account"] = _plan_by_account(items)
        summary["coded"] = sum(1 for it in items if it["coded"])
        summary["tagged"] = tagged
        summary["months"] = ["%04d-%02d" % (y, m) for y, m in plan["months"]]
        summary["weeks"] = [{"label": b["label"], "year": b["year"], "month": b["month"],
                             "week": b["week"], "opening": b["opening"], "closing": b["closing"],
                             "in": round(sum(i["amount"] for i in b["items"] if i["flow"] == "in"), 2),
                             "out": round(sum(i["amount"] for i in b["items"] if i["flow"] == "out"), 2),
                             "items": b["items"]} for b in plan["weeks"]]
        summary["accounts"] = {"in": "%s %s" % (acc_in["code"], acc_in["name"]),
                               "out": "%s %s" % (acc_out["code"], acc_out["name"])}
        if plan["opening"] is not None:
            ledger_open = fpa_cash.opening_cash(db(), [company_id], "%d-01-01" % plan["year"],
                                                get_cash_codes())
            summary["ledger_opening"] = ledger_open
            summary["warnings"] = summary["warnings"] + [
                "The file opens with %s of cash. The Oracle does not use that — it starts from the "
                "cash your ledger actually holds (%s) and applies these movements to it."
                % (fpa_cash._rp(plan["opening"]), fpa_cash._rp(ledger_open))]

    if request.form.get("preview"):
        return jsonify({"ok": True, "preview": True, **summary})

    name = (request.form.get("name") or "").strip() or "Cash plan import %s" % _dmy(
        datetime.now().date().isoformat())
    vid = db().execute(
        "INSERT INTO plan_versions (company_id, year, name, kind, status) VALUES (?,?,?,?,'draft')",
        (company_id, summary["year"], name, "scenario")).lastrowid
    for it in items:
        db().execute(
            "INSERT INTO plan_weeks (version_id, company_id, project_id, investment_id, account_id, year,"
            " month, week, flow, amount, certainty, cf_class, note) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (vid, company_id, it["project_id"], it.get("investment_id"), it["account_id"], it["year"],
             it["month"], it["week"], it["flow"], it["amount"], it["certainty"], it["cf_class"], it["note"]))
    db().commit()
    return jsonify({"ok": True, "version_id": vid, "name": name, **summary}), 201


# --------------------------------------------------------------------------
# Investment progress: milestones, and the project it pays for
# --------------------------------------------------------------------------

def _investment_milestones(iid):
    return [dict(r) for r in db().execute(
        "SELECT * FROM investment_milestones WHERE investment_id=? ORDER BY sort, id", (iid,))]


def _investment_progress(milestones):
    """Progress is weighted by milestone, so 'design done' and 'rollout done'
    need not count the same. No milestones = no claim about progress."""
    total = sum(float(m["weight"] or 1) for m in milestones)
    done = sum(float(m["weight"] or 1) for m in milestones if m["done_at"])
    return {"milestones": len(milestones), "done": sum(1 for m in milestones if m["done_at"]),
            "weight_total": round(total, 2), "weight_done": round(done, 2),
            "pct": round(100.0 * done / total, 1) if total else None}


@app.get("/api/investments/<int:iid>/milestones")
@login_required
def list_investment_milestones(iid):
    _investment_access(iid)
    ms = _investment_milestones(iid)
    return jsonify({"milestones": ms, "progress": _investment_progress(ms)})


@app.post("/api/investments/<int:iid>/milestones")
@role_required("admin", "finance")
def add_investment_milestone(iid):
    _investment_access(iid)
    d = request.get_json(force=True)
    title = (d.get("title") or "").strip()
    if not title:
        raise ValueError("A milestone needs a name")
    nxt = db().execute("SELECT COALESCE(MAX(sort),0)+1 FROM investment_milestones"
                       " WHERE investment_id=?", (iid,)).fetchone()[0]
    cur = db().execute(
        "INSERT INTO investment_milestones (investment_id, title, due_date, weight, sort)"
        " VALUES (?,?,?,?,?)",
        (iid, title, _iso_or_none(d.get("due_date")), max(0.0, float(d.get("weight") or 1)), nxt))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/investments/<int:iid>/milestones/<int:mid>")
@role_required("admin", "finance")
def update_investment_milestone(iid, mid):
    _investment_access(iid)
    row = db().execute("SELECT * FROM investment_milestones WHERE id=? AND investment_id=?",
                       (mid, iid)).fetchone()
    if not row:
        raise ValueError("Milestone not found")
    d = request.get_json(force=True)
    done_at = row["done_at"]
    if "done" in d:
        done_at = (datetime.now().date().isoformat() if d.get("done") else None)
    db().execute(
        "UPDATE investment_milestones SET title=?, due_date=?, weight=?, done_at=? WHERE id=?",
        ((d.get("title") or row["title"]).strip(),
         _iso_or_none(d["due_date"]) if "due_date" in d else row["due_date"],
         max(0.0, float(d.get("weight", row["weight"]) or 1)), done_at, mid))
    db().commit()
    return jsonify({"ok": True, "done_at": done_at})


@app.delete("/api/investments/<int:iid>/milestones/<int:mid>")
@role_required("admin", "finance")
def delete_investment_milestone(iid, mid):
    _investment_access(iid)
    db().execute("DELETE FROM investment_milestones WHERE id=? AND investment_id=?", (mid, iid))
    db().commit()
    return jsonify({"ok": True})


@app.get("/api/projects/<int:pid>/investment")
@login_required
def project_investment(pid):
    """The investment this project IS, with the cash it is committed to pay.

    A project funded by an investment is not ordinary project work: the money is
    a commitment the Oracle already counts, so the project screen shows the same
    schedule rather than a second, disagreeing one.
    """
    row = db().execute("SELECT company_id FROM projects WHERE id=?", (pid,)).fetchone()
    if not row:
        raise ValueError("Project not found")
    check_company_access(row["company_id"])
    inv = db().execute(
        "SELECT i.*, c.code AS company_code,"
        " COALESCE((SELECT SUM(amount) FROM investment_events"
        "           WHERE investment_id=i.id AND kind='outflow'), 0) AS invested,"
        " COALESCE((SELECT SUM(amount) FROM investment_events"
        "           WHERE investment_id=i.id AND kind='benefit'), 0) AS benefit"
        " FROM investments i JOIN companies c ON c.id=i.company_id"
        " WHERE i.linked_project_id=? ORDER BY i.id", (pid,)).fetchone()
    if not inv:
        return jsonify({"investment": None})
    out = dict(inv)
    ms = _investment_milestones(out["id"])
    out["milestones"], out["progress"] = ms, _investment_progress(ms)
    out["commitments"] = [dict(r) for r in db().execute(
        "SELECT * FROM investment_commitments WHERE investment_id=? ORDER BY year, month, week",
        (out["id"],))]
    out["commitments_total"] = round(sum(c["amount"] for c in out["commitments"]), 2)
    out["unscheduled"] = round(max(0.0, (out["committed_amount"] or 0)
                                   - max(out["commitments_total"], out["invested"])), 2)
    return jsonify({"investment": out})


# --------------------------------------------------------------------------
# Users (admin)
# --------------------------------------------------------------------------

# left-nav routes a user may be granted; kept in sync with the frontend NAV_ITEMS
MENU_ROUTES = {"dashboard", "projecthv", "journals", "expenses", "bank", "receivables", "payables",
               "budgets", "investments", "oracle", "product", "projects", "money", "reports",
               "accountant", "settings", "remuneration", "rkap", "sakep"}


def _clean_menu_access(val):
    """Normalise menu_access to 'all' or a comma-separated list of valid routes."""
    if val in (None, "", "all"):
        return "all"
    if isinstance(val, str):
        val = [v.strip() for v in val.split(",")]
    routes = [r for r in val if r in MENU_ROUTES]
    return "all" if not routes else ",".join(sorted(set(routes)))


@app.get("/api/users")
@role_required("admin")
def list_users():
    rows = db().execute(
        "SELECT id, username, full_name, role, company_access, menu_access, is_active, created_at"
        " FROM users ORDER BY id").fetchall()
    return jsonify([dict(r) for r in rows])


@app.post("/api/users")
@role_required("admin")
def create_user():
    d = request.get_json(force=True)
    if not d.get("username") or not d.get("password"):
        raise ValueError("Username and password are required")
    if d.get("role", "viewer") not in ("admin", "finance", "viewer"):
        raise ValueError("Invalid role")
    cur = db().execute(
        "INSERT INTO users (username, password_hash, full_name, role, company_access, menu_access)"
        " VALUES (?,?,?,?,?,?)",
        (d["username"].strip(), generate_password_hash(d["password"]),
         d.get("full_name", ""), d.get("role", "viewer"), d.get("company_access", "all"),
         _clean_menu_access(d.get("menu_access"))))
    db().commit()
    return jsonify({"id": cur.lastrowid}), 201


@app.put("/api/users/<int:uid>")
@role_required("admin")
def update_user(uid):
    d = request.get_json(force=True)
    db().execute(
        "UPDATE users SET full_name=?, role=?, company_access=?, menu_access=?, is_active=? WHERE id=?",
        (d.get("full_name", ""), d.get("role", "viewer"),
         d.get("company_access", "all"), _clean_menu_access(d.get("menu_access")),
         1 if d.get("is_active", True) else 0, uid))
    if d.get("password"):
        db().execute("UPDATE users SET password_hash=? WHERE id=?",
                     (generate_password_hash(d["password"]), uid))
    db().commit()
    return jsonify({"ok": True})


# --------------------------------------------------------------------------
# Per-database user management (admin) — create/edit/remove a login on ANY
# database straight from the picker, without switching into it first.
# --------------------------------------------------------------------------

@app.get("/api/databases/<name>/users")
@role_required("admin")
def list_db_users(name):
    conn, close = _open_named_db(name)
    try:
        rows = conn.execute(
            "SELECT id, username, full_name, role, is_active, created_at"
            " FROM users ORDER BY id").fetchall()
        return jsonify([dict(r) for r in rows])
    finally:
        if close:
            conn.close()


@app.post("/api/databases/<name>/users")
@role_required("admin")
def create_db_user(name):
    d = request.get_json(force=True)
    if not (d.get("username") or "").strip() or not d.get("password"):
        raise ValueError("Username and password are required")
    role = d.get("role", "viewer")
    if role not in ("admin", "finance", "viewer"):
        raise ValueError("Invalid role")
    conn, close = _open_named_db(name)
    try:
        exists = conn.execute("SELECT 1 FROM users WHERE username=?",
                              (d["username"].strip(),)).fetchone()
        if exists:
            raise ValueError("Username '%s' already exists in %s" % (d["username"].strip(), name))
        cur = conn.execute(
            "INSERT INTO users (username, password_hash, full_name, role, company_access)"
            " VALUES (?,?,?,?,'all')",
            (d["username"].strip(), generate_password_hash(d["password"]),
             d.get("full_name", ""), role))
        conn.commit()
        return jsonify({"id": cur.lastrowid}), 201
    finally:
        if close:
            conn.close()


@app.put("/api/databases/<name>/users/<int:uid>")
@role_required("admin")
def update_db_user(name, uid):
    d = request.get_json(force=True)
    role = d.get("role", "viewer")
    if role not in ("admin", "finance", "viewer"):
        raise ValueError("Invalid role")
    conn, close = _open_named_db(name)
    try:
        row = conn.execute("SELECT role, is_active FROM users WHERE id=?", (uid,)).fetchone()
        if not row:
            raise ValueError("User not found in %s" % name)
        new_active = 1 if d.get("is_active", True) else 0
        # never let the last active admin lose admin/active status → lockout guard
        if row["role"] == "admin" and (role != "admin" or not new_active):
            others = conn.execute(
                "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND is_active=1 AND id<>?",
                (uid,)).fetchone()["n"]
            if not others:
                raise ValueError("Cannot demote or disable the last active admin of %s" % name)
        conn.execute(
            "UPDATE users SET full_name=?, role=?, is_active=? WHERE id=?",
            (d.get("full_name", ""), role, new_active, uid))
        if d.get("password"):
            conn.execute("UPDATE users SET password_hash=? WHERE id=?",
                         (generate_password_hash(d["password"]), uid))
        conn.commit()
        return jsonify({"ok": True})
    finally:
        if close:
            conn.close()


@app.delete("/api/databases/<name>/users/<int:uid>")
@role_required("admin")
def delete_db_user(name, uid):
    conn, close = _open_named_db(name)
    try:
        row = conn.execute("SELECT username, role FROM users WHERE id=?", (uid,)).fetchone()
        if not row:
            raise ValueError("User not found in %s" % name)
        if row["role"] == "admin":
            others = conn.execute(
                "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND is_active=1 AND id<>?",
                (uid,)).fetchone()["n"]
            if not others:
                raise ValueError("Cannot delete the last active admin of %s" % name)
        # don't delete the account you are currently signed in as
        if not close and uid == g.user["id"]:
            raise ValueError("You cannot delete your own signed-in account")
        conn.execute("DELETE FROM users WHERE id=?", (uid,))
        conn.commit()
        return jsonify({"ok": True})
    finally:
        if close:
            conn.close()


# --------------------------------------------------------------------------
# Run schema migrations at IMPORT time, not just under __main__. A production
# WSGI server (gunicorn/uwsgi) imports `server:app` and never runs the __main__
# block, so without this the additive migrations (receivables, payables,
# bank_format_profiles, …) would never execute on the web and those endpoints
# would 500 with "no such table". init_db() is idempotent and additive — it
# only CREATEs missing tables and tops up the COA; it never resets existing
# data. Guarded so a transient hiccup can't take down app import.
_MIGRATED = False


def _ensure_migrated():
    global _MIGRATED
    if _MIGRATED:
        return
    try:
        database.init_db()
        _MIGRATED = True
    except Exception as exc:  # pragma: no cover
        import sys
        print("WARN: startup schema migration failed: %s" % exc, file=sys.stderr)


_ensure_migrated()


if __name__ == "__main__":
    _ensure_migrated()
    port = int(os.environ.get("PORT", 8000))
    # HOST=0.0.0.0 makes the app reachable from other devices on the network.
    # Default stays localhost-only for safety.
    host = os.environ.get("HOST", "127.0.0.1")
    shown = "127.0.0.1" if host in ("127.0.0.1", "localhost") else host
    print("MORES HV running at http://%s:%d  (login: admin / admin123)" % (shown, port))
    if host == "0.0.0.0":
        print("Reachable on your network — change the demo passwords before sharing.")
    app.run(host=host, port=port, debug=False)
