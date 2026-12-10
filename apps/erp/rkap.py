"""(v1.12c) RKAP - Rencana Kerja dan Anggaran Perusahaan: the annual target for
year N+1, worked backwards from what the company must spend.

    Phase 1  Officio (year N+1)       every 6000 operating-expense budget of the
                                      offices (one office = one company), without
                                      depreciation (65xx: not money that leaves)
    Phase 2  Investment program       the Investment Center's schedule for N+1
    ---------------------------------------------------------------------------
    Phase 1 + Phase 2  = 80% ┐
    BNS (structured bonus    │ = the expected profit, NCT
      sharing, the reserve)  │   (Nilai Keuntungan yang diharapkan)
                     = 20% ┘
    NCT + COGS (SDM, OPS, CR)        = net project value (SP2D, govt sectors)
    net + cuts (tax, negotiation...) = gross project value (KOTOR: contract/pagu)
    gross  -> targets per division (DIV STRACOM / DIV INFRA / Other DIV)

The inputs are the real plans - the Budget Center's N+1 rows on the 6000
accounts, and the Investment Center's commitments for N+1 - so RKAP, the
Budget Center and the Oracle read the same numbers. The percentages (BNS, COGS,
cuts, division shares) are a BOD decision, kept per plan year in app_settings.
Against the target sit the N+1 project budgets (project-tagged revenue and
cost), so the gap between what is needed and what is planned shows per division.
"""
import json

MONTHS = 12
SETTING_KEY = "rkap:%d"
CUTS_DEFAULT = 11.0          # PPN; tax and negotiation cuts are set by the BOD
DIVISIONS_DEFAULT = [
    {"key": "stracom", "name": "DIV STRACOM", "share": 40.0, "match": ("consult", "research", "media", "advert", "event", "creative")},
    {"key": "infra", "name": "DIV INFRA", "share": 40.0, "match": ("infra",)},
    {"key": "other", "name": "Other DIV", "share": 20.0, "match": ()},
]


def _in(ids):
    return ",".join("?" * len(ids))


def _r(v):
    return round(v or 0, 2)


# ---- settings -----------------------------------------------------------------

def default_settings(conn, year, company_ids):
    types = [dict(r) for r in conn.execute("SELECT id, name FROM project_types ORDER BY sort, id")] \
        if _has(conn, "project_types") else []
    divs, taken = [], set()
    for d in DIVISIONS_DEFAULT:
        secs = [t["id"] for t in types if t["id"] not in taken and any(w in t["name"].lower() for w in d["match"])]
        taken.update(secs)
        divs.append({"key": d["key"], "name": d["name"], "share": d["share"], "sectors": secs})
    return {"bns_pct": 20.0, "phase_target": [50.0, 50.0], "cogs_pct": None, "cuts_pct": CUTS_DEFAULT,
            "include_depreciation": False, "divisions": divs}


def _has(conn, table):
    return bool(conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone())


def settings(conn, year, company_ids):
    s = default_settings(conn, year, company_ids)
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (SETTING_KEY % year,)).fetchone()
    if row and row["value"]:
        try:
            saved = json.loads(row["value"])
            if isinstance(saved, dict):
                s.update({k: v for k, v in saved.items() if k in s})
        except ValueError:
            pass
    return s


MAX_DIVISIONS = 12


def clean_settings(d):
    def pct(v, lo, hi, label):
        v = float(v)
        if not lo <= v <= hi:
            raise ValueError("%s must be between %g%% and %g%%" % (label, lo, hi))
        return round(v, 2)
    out = {"bns_pct": pct(d.get("bns_pct", 20), 0, 90, "BNS"),
           "cuts_pct": pct(d.get("cuts_pct", CUTS_DEFAULT), 0, 90, "Cuts"),
           "cogs_pct": None if d.get("cogs_pct") in (None, "") else pct(d["cogs_pct"], 0, 95, "COGS"),
           "include_depreciation": bool(d.get("include_depreciation")),
           "phase_target": [pct(x, 0, 100, "Phase target") for x in (d.get("phase_target") or [50, 50])[:2]]}
    divs, keys = [], set()
    for i, x in enumerate(d.get("divisions") or []):
        name = (x.get("name") or "").strip()
        if not name:
            continue
        key = str(x.get("key") or "d%d" % i)[:20]
        while key in keys:          # a division added twice gets its own key
            key = (key + "x")[-20:]
        keys.add(key)
        divs.append({"key": key, "name": name[:40],
                     "share": pct(x.get("share") or 0, 0, 100, "Division share"),
                     "sectors": [int(s) for s in (x.get("sectors") or [])]})
    if not divs:
        raise ValueError("Keep at least one division")
    if len(divs) > MAX_DIVISIONS:
        raise ValueError("At most %d divisions" % MAX_DIVISIONS)
    if abs(sum(x["share"] for x in divs) - 100) > 0.05:
        raise ValueError("The division shares must add up to 100%% (now %g%%)" % sum(x["share"] for x in divs))
    out["divisions"] = divs
    return out


def save_settings(conn, year, d):
    s = clean_settings(d)
    conn.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 (SETTING_KEY % year, json.dumps(s)))
    return s


# ---- the inputs ---------------------------------------------------------------

def office_accounts(conn, company_id):
    """The 6000 accounts an office budgets on: the leaves of the 6000 family (a
    parent like 6600 is a heading over 6610..6650)."""
    rows = [dict(r) for r in conn.execute(
        "SELECT id, code, name, parent_code FROM accounts WHERE company_id=? AND type='expense'"
        " AND code LIKE '6%' AND is_active=1 ORDER BY code", (company_id,))]
    parents = {r["parent_code"] for r in rows if r["parent_code"]}
    return [r for r in rows if r["code"] not in parents or _has_budget(conn, r["id"])]


def _has_budget(conn, account_id):
    return bool(conn.execute("SELECT 1 FROM budgets WHERE account_id=? AND project_id IS NULL AND amount<>0 LIMIT 1",
                             (account_id,)).fetchone())


def office_grid(conn, company_id, year):
    accts = office_accounts(conn, company_id)
    months = {}
    for r in conn.execute("SELECT account_id, month, SUM(amount) AS amount FROM budgets WHERE company_id=?"
                          " AND year=? AND project_id IS NULL GROUP BY account_id, month", (company_id, year)):
        months.setdefault(r["account_id"], [0.0] * MONTHS)[r["month"] - 1] = _r(r["amount"])
    out = []
    for a in accts:
        m = months.get(a["id"], [0.0] * MONTHS)
        out.append({"account_id": a["id"], "code": a["code"], "name": a["name"], "months": m, "total": _r(sum(m)),
                    "depreciation": a["code"].startswith("65")})
    return out


def save_office(conn, upsert_budget, company_id, year, rows):
    """rows: [{account_id, months[12]}] -> the Budget Center's N+1 rows."""
    valid = {a["id"] for a in office_accounts(conn, company_id)} | {
        r[0] for r in conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='expense' AND code LIKE '6%'", (company_id,))}
    n = 0
    for row in rows:
        aid = int(row["account_id"])
        if aid not in valid:
            raise ValueError("Account %s is not a 6000 cost account of this office" % aid)
        for mi, v in enumerate((row.get("months") or [])[:MONTHS]):
            v = _r(float(v or 0))
            cur = conn.execute("SELECT week, amount FROM budgets WHERE company_id=? AND account_id=? AND project_id IS NULL"
                               " AND year=? AND month=?", (company_id, aid, year, mi + 1)).fetchall()
            if abs(sum(r["amount"] or 0 for r in cur) - v) < 0.005:
                continue
            for w in range(1, 5):
                upsert_budget(conn, company_id, aid, None, year, mi + 1, v if w == 1 else 0.0, week=w)
            n += 1
    return n


def investment_grid(conn, company_ids, year):
    if not company_ids:
        return []
    invs = [dict(r) for r in conn.execute(
        "SELECT i.id, i.name, i.category, i.status, i.committed_amount, i.linked_project_id, c.code AS company_code,"
        " p.code AS project_code, p.name AS project_name FROM investments i JOIN companies c ON c.id=i.company_id"
        " LEFT JOIN projects p ON p.id=i.linked_project_id WHERE i.company_id IN (%s) ORDER BY c.code, i.name"
        % _in(company_ids), list(company_ids))]
    months = {}
    for r in conn.execute("SELECT investment_id, month, SUM(amount) AS amount FROM investment_commitments WHERE year=?"
                          " GROUP BY investment_id, month", (year,)):
        months.setdefault(r["investment_id"], [0.0] * MONTHS)[r["month"] - 1] = _r(r["amount"])
    for i in invs:
        i["months"] = months.get(i["id"], [0.0] * MONTHS)
        i["total"] = _r(sum(i["months"]))
        i["spent"] = _r(conn.execute("SELECT COALESCE(SUM(amount),0) FROM investment_events WHERE investment_id=?"
                                     " AND kind='outflow'", (i["id"],)).fetchone()[0]
                        + conn.execute(
                            "SELECT COALESCE(SUM(jl.debit - jl.credit),0) FROM journal_lines jl"
                            " JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id"
                            " WHERE jl.investment_id=? AND je.status='posted'"
                            " AND (a.type='expense' OR (a.type='asset' AND a.code NOT LIKE '11%'))", (i["id"],)).fetchone()[0])
        # (v1.13) the investment's budget is the Investment Center's budget: the
        # plan for N+1 must fit in what is left of it
        budget = i["committed_amount"] or 0
        i["budget"] = _r(budget)
        i["budget_left"] = _r(budget - i["spent"])
        i["harmony"] = ("no_budget" if budget <= 0 and i["total"] > 0
                        else "over" if budget > 0 and i["total"] > i["budget_left"] + 1 else "ok")
    # a completed investment with nothing planned for N+1 is history, not a plan line
    return [i for i in invs if i["status"] != "completed" or i["total"]]


def save_investments(conn, company_ids, year, rows):
    allowed = {r[0] for r in conn.execute("SELECT id FROM investments WHERE company_id IN (%s)" % _in(company_ids),
                                          list(company_ids))} if company_ids else set()
    n = 0
    for row in rows:
        iid = int(row["investment_id"])
        if iid not in allowed:
            raise ValueError("Investment %s is not in your scope" % iid)
        for mi, v in enumerate((row.get("months") or [])[:MONTHS]):
            v = _r(float(v or 0))
            cur = conn.execute("SELECT amount, certainty FROM investment_commitments WHERE investment_id=? AND year=? AND month=?",
                               (iid, year, mi + 1)).fetchall()
            if abs(sum(r["amount"] or 0 for r in cur) - v) < 0.005:
                continue
            certainty = cur[0]["certainty"] if cur else "planned"
            conn.execute("DELETE FROM investment_commitments WHERE investment_id=? AND year=? AND month=?", (iid, year, mi + 1))
            if v:
                conn.execute("INSERT INTO investment_commitments (investment_id, year, month, week, amount, certainty, note)"
                             " VALUES (?,?,?,?,?,?,?)", (iid, year, mi + 1, 1, v, certainty, "RKAP %d" % year))
            n += 1
    return n


# ---- (v1.13) harmonization: the plan year against the year before it ----------
HARMONY_BAND = 0.20   # a plan more than 20% below this year's pace, or 25% above, is flagged
HARMONY_STATUS = ("dropped", "new", "below_run", "above", "aligned")


def harmony(conn, company_ids, plan_year, today_year):
    """Every revenue / expense account budgeted or booked in year N (the year
    open) or budgeted for N+1 in the Budget Center, side by side: N budget, N
    actual and its full-year pace, and the N+1 plan (what the RKAP reads)."""
    N, PY = plan_year - 1, plan_year
    if not company_ids:
        return {"year": N, "plan_year": PY, "months": 12, "rows": [], "counts": {s: 0 for s in HARMONY_STATUS}, "investments": []}
    ids = list(company_ids)
    cell = {}
    for r in conn.execute("SELECT company_id, account_id, year, SUM(amount) AS a FROM budgets WHERE company_id IN (%s)"
                          " AND year IN (?, ?) GROUP BY company_id, account_id, year" % _in(ids), ids + [N, PY]):
        c = cell.setdefault((r["company_id"], r["account_id"]), {"bn": 0.0, "py": 0.0, "d": 0.0, "c": 0.0})
        c["bn" if r["year"] == N else "py"] += r["a"] or 0
    last = None
    for r in conn.execute("SELECT je.company_id, jl.account_id, SUM(jl.debit) AS d, SUM(jl.credit) AS c, MAX(je.date) AS last"
                          " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
                          " WHERE je.company_id IN (%s) AND je.status='posted' AND substr(je.date,1,4)=?"
                          " GROUP BY je.company_id, jl.account_id" % _in(ids), ids + [str(N)]):
        c = cell.setdefault((r["company_id"], r["account_id"]), {"bn": 0.0, "py": 0.0, "d": 0.0, "c": 0.0})
        c["d"], c["c"] = r["d"] or 0, r["c"] or 0
        last = max(last or "", r["last"] or "")
    months = 12 if N < today_year else max(1, int(last[5:7])) if last else 12
    acc = {}
    if cell:
        aids = sorted({k[1] for k in cell})
        acc = {r["id"]: r for r in conn.execute(
            "SELECT a.id, a.code, a.name, a.type, c.code AS company_code FROM accounts a JOIN companies c ON c.id = a.company_id"
            " WHERE a.id IN (%s)" % _in(aids), aids)}
    rows, counts = [], {s: 0 for s in HARMONY_STATUS}
    for (cid, aid), c in cell.items():
        a = acc.get(aid)
        if not a or a["type"] not in ("revenue", "expense"):
            continue
        actual = (c["d"] - c["c"]) if a["type"] == "expense" else (c["c"] - c["d"])
        run = actual / months * 12 if months else actual
        bn, py = c["bn"], c["py"]
        if abs(bn) < 1 and abs(actual) < 1 and abs(py) < 1:
            continue
        if abs(py) < 1:
            st = "dropped"
        elif abs(bn) < 1 and abs(actual) < 1:
            st = "new"
        elif run > 0 and py < run * (1 - HARMONY_BAND):
            st = "below_run"
        elif py > max(bn, run) * (1 + HARMONY_BAND + 0.05):
            st = "above"
        else:
            st = "aligned"
        counts[st] += 1
        rows.append({"company_code": a["company_code"], "account_id": aid, "code": a["code"], "name": a["name"], "type": a["type"],
                     "budget_n": _r(bn), "actual_n": _r(actual), "run_rate": _r(run), "plan": _r(py),
                     "vs_budget": _r(py - bn), "vs_run": _r(py - run), "status": st})
    order = {s: i for i, s in enumerate(HARMONY_STATUS)}
    rows.sort(key=lambda r: (order[r["status"]], r["company_code"], r["code"]))
    invs = [dict((k, i[k]) for k in ("id", "name", "company_code", "budget", "spent", "budget_left", "total", "harmony"))
            for i in investment_grid(conn, ids, PY) if i["harmony"] != "ok"]
    return {"year": N, "plan_year": PY, "months": months, "rows": rows, "counts": counts, "investments": invs}


# ---- the plan -----------------------------------------------------------------

def _projects_plan(conn, company_ids, year):
    rows = conn.execute(
        "SELECT p.id, p.code, p.name, p.type_id, p.status, p.contract_value, c.code AS company_code, a.type,"
        " SUM(b.amount) AS amount FROM budgets b JOIN accounts a ON a.id=b.account_id"
        " JOIN projects p ON p.id=b.project_id JOIN companies c ON c.id=p.company_id"
        " WHERE p.company_id IN (%s) AND b.year=? AND a.type IN ('revenue','expense')"
        " GROUP BY p.id, a.type" % _in(company_ids), list(company_ids) + [year]).fetchall()
    out = {}
    for r in rows:
        p = out.setdefault(r["id"], {"project_id": r["id"], "code": r["code"], "name": r["name"], "type_id": r["type_id"],
                                     "company": r["company_code"], "contract_value": _r(r["contract_value"]),
                                     "revenue": 0.0, "expense": 0.0})
        p["revenue" if r["type"] == "revenue" else "expense"] = _r(r["amount"])
    for p in out.values():
        p["nct"] = _r(p["revenue"] - p["expense"])
    return sorted(out.values(), key=lambda p: -p["revenue"])


def _cogs_actual(conn, company_ids, year):
    """COGS over net revenue on the projects' own books in a year - the default
    for the COGS share when the BOD has not set one."""
    r = conn.execute(
        "SELECT SUM(CASE WHEN a.type='revenue' THEN jl.credit - jl.debit ELSE 0 END) AS rev,"
        " SUM(CASE WHEN a.type='expense' THEN jl.debit - jl.credit ELSE 0 END) AS exp"
        " FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id JOIN accounts a ON a.id=jl.account_id"
        " JOIN projects p ON p.id=jl.project_id WHERE je.status='posted' AND p.company_id IN (%s)"
        " AND strftime('%%Y', je.date)=?" % _in(company_ids), list(company_ids) + [str(year)]).fetchone()
    rev, exp = r["rev"] or 0, r["exp"] or 0
    return (round(100.0 * exp / rev, 1) if rev > 0 and 0 <= exp < rev else None), _r(rev), _r(exp)


# ---- the SBU funding mechanism -------------------------------------------------
# Each SBU takes part in the N+1 plan in one of three ways:
#   fund    - the SBU funds the RKAP: its contribution pays part of the NCT, so
#             the projects have to bring that much less;
#   funded  - the SBU is funded by the RKAP: its money need is part of what the
#             company must spend (next to the offices and the investment program);
#   off     - not in the RKAP.
# Kept per plan year in app_settings 'rkap_sbu:<year>' as {product_id: {mode, months}}.
SBU_KEY = "rkap_sbu:%d"
SBU_MODES = ("fund", "funded", "off")


def _sbu_saved(conn, year):
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (SBU_KEY % year,)).fetchone()
    try:
        d = json.loads(row[0]) if row else {}
    except ValueError:
        d = {}
    return d if isinstance(d, dict) else {}


def sbu_grid(conn, company_ids, year):
    ids = list(company_ids)
    if not ids or not _has(conn, "products"):
        return []
    saved = _sbu_saved(conn, year)
    out = []
    for r in conn.execute("SELECT p.id, p.code, p.name, p.stage, c.code AS company_code FROM products p"
                          " JOIN companies c ON c.id=p.company_id WHERE p.company_id IN (%s) ORDER BY p.sort, p.id" % _in(ids), ids):
        s = saved.get(str(r["id"])) or {}
        months = [_r(float(x or 0)) for x in (s.get("months") or [])][:MONTHS]
        months += [0.0] * (MONTHS - len(months))
        mode = s.get("mode") if s.get("mode") in SBU_MODES else "off"
        out.append({"id": r["id"], "code": r["code"], "name": r["name"], "stage": r["stage"],
                    "company_code": r["company_code"], "mode": mode, "months": months, "total": _r(sum(months))})
    return out


def save_sbu(conn, company_ids, year, rows):
    allowed = {g["id"] for g in sbu_grid(conn, company_ids, year)}
    saved = _sbu_saved(conn, year)
    n = 0
    for x in rows or []:
        pid = int(x.get("product_id") or x.get("id") or 0)
        if pid not in allowed:
            raise ValueError("SBU %s is not in your scope" % pid)
        mode = x.get("mode") or "off"
        if mode not in SBU_MODES:
            raise ValueError("Unknown funding mode")
        months = [float(v or 0) for v in (x.get("months") or [])][:MONTHS]
        if len(months) != MONTHS or any(v < 0 for v in months):
            raise ValueError("Give 12 months, none below zero")
        saved[str(pid)] = {"mode": mode, "months": [_r(v) for v in months]}
        n += 1
    conn.execute("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                 (SBU_KEY % year, json.dumps(saved)))
    return n


def plan(conn, company_ids, year):
    """The whole RKAP for plan year `year` (= the year open in the app + 1)."""
    s = settings(conn, year, company_ids)
    ids = list(company_ids)
    comps = [dict(r) for r in conn.execute("SELECT id, code, name FROM companies WHERE id IN (%s) ORDER BY code" % _in(ids), ids)] if ids else []
    # Phase 1 - the offices
    offices = []
    for c in comps:
        grid = [g for g in office_grid(conn, c["id"], year) if g["total"]]
        kept = [g for g in grid if s["include_depreciation"] or not g["depreciation"]]
        months = [_r(sum(g["months"][m] for g in kept)) for m in range(MONTHS)]
        offices.append({"company_id": c["id"], "code": c["code"], "name": c["name"], "accounts": grid,
                        "total": _r(sum(months)), "months": months,
                        "left_out": _r(sum(g["total"] for g in grid if g not in kept))})
    p1 = _r(sum(o["total"] for o in offices))
    # Phase 2 - the investment program
    invs = investment_grid(conn, ids, year)
    p2 = _r(sum(i["total"] for i in invs))
    # the SBU funding mechanism
    sbus = sbu_grid(conn, ids, year)
    funded = [x for x in sbus if x["mode"] == "funded"]
    funders = [x for x in sbus if x["mode"] == "fund"]
    p3 = _r(sum(x["total"] for x in funded))
    contrib = _r(sum(x["total"] for x in funders))
    base = _r(p1 + p2 + p3)
    bns = s["bns_pct"] / 100.0
    nct_total = _r(base / (1 - bns)) if bns < 1 else 0.0
    # what the SBUs bring is NCT the projects no longer have to
    sbu_used = _r(min(contrib, nct_total))
    nct = _r(nct_total - sbu_used)
    cogs_auto, rev_n, exp_n = _cogs_actual(conn, ids, year - 1) if ids else (None, 0, 0)
    cogs_pct = s["cogs_pct"] if s["cogs_pct"] is not None else (cogs_auto if cogs_auto is not None else 50.0)
    net = _r(nct / (1 - cogs_pct / 100.0)) if cogs_pct < 100 else 0.0
    gross = _r(net / (1 - s["cuts_pct"] / 100.0)) if s["cuts_pct"] < 100 else 0.0
    chain = {"phase1": p1, "phase2": p2, "sbu_funded": p3, "base": base,
             "phase1_pct": round(100.0 * p1 / base, 1) if base else 0.0,
             "phase2_pct": round(100.0 * p2 / base, 1) if base else 0.0,
             "sbu_funded_pct": round(100.0 * p3 / base, 1) if base else 0.0,
             "base_pct": round(100 - s["bns_pct"], 2), "bns_pct": s["bns_pct"], "bns": _r(nct_total - base),
             "nct_total": nct_total, "sbu_contrib": contrib, "sbu_used": sbu_used, "nct": nct,
             "cogs_pct": cogs_pct, "cogs_auto": cogs_auto, "cogs": _r(net - nct), "net": net,
             "cuts_pct": s["cuts_pct"], "cuts": _r(gross - net), "gross": gross,
             "months_p1": [_r(sum(o["months"][m] for o in offices)) for m in range(MONTHS)],
             "months_p2": [_r(sum(i["months"][m] for i in invs)) for m in range(MONTHS)],
             "months_p3": [_r(sum(x["months"][m] for x in funded)) for m in range(MONTHS)],
             "months_sbu_in": [_r(sum(x["months"][m] for x in funders)) for m in range(MONTHS)],
             "months_need": [_r(sum(o["months"][m] for o in offices) + sum(i["months"][m] for i in invs)
                                + sum(x["months"][m] for x in funded)) for m in range(MONTHS)]}
    # the N+1 projects, by division
    projects = _projects_plan(conn, ids, year) if ids else []
    sec_div = {}
    for d in s["divisions"]:
        for sid in d["sectors"]:
            sec_div.setdefault(sid, d["key"])
    fallback = s["divisions"][-1]["key"]
    types = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM project_types")} if _has(conn, "project_types") else {}
    for p in projects:
        p["division"] = sec_div.get(p["type_id"], fallback)
        p["sector"] = types.get(p["type_id"], "")
    divisions = []
    for d in s["divisions"]:
        mine = [p for p in projects if p["division"] == d["key"]]
        t_nct, t_gross = _r(nct * d["share"] / 100), _r(gross * d["share"] / 100)
        planned_nct, planned_rev = _r(sum(p["nct"] for p in mine)), _r(sum(p["revenue"] for p in mine))
        divisions.append(dict(d, sector_names=[types.get(x, "?") for x in d["sectors"]],
                              target_gross=t_gross, target_net=_r(net * d["share"] / 100), target_nct=t_nct,
                              planned_revenue=planned_rev, planned_nct=planned_nct, projects=mine,
                              coverage_pct=round(100.0 * planned_nct / t_nct, 1) if t_nct else None,
                              gap=_r(t_nct - planned_nct)))
    planned_nct = _r(sum(p["nct"] for p in projects))
    return {"year": year, "base_year": year - 1, "settings": s, "chain": chain, "offices": offices,
            "investments": invs, "sbus": sbus, "divisions": divisions, "projects": projects,
            "planned": {"revenue": _r(sum(p["revenue"] for p in projects)), "expense": _r(sum(p["expense"] for p in projects)),
                        "nct": planned_nct, "coverage_pct": round(100.0 * planned_nct / nct, 1) if nct else None,
                        "gap": _r(nct - planned_nct)},
            "actual_base": {"year": year - 1, "revenue": rev_n, "expense": exp_n},
            "sectors": [{"id": k, "name": v} for k, v in types.items()]}
