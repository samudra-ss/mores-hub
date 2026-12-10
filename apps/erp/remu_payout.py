"""Remuneration payouts (v1.13) - when what is earned is paid, and whether the
ledger shows it.

The schedule:
  * the BASE period: everything earned up to 31 December 2026 (base_year),
    closed and distributed in December 2026 (base_pay_month);
  * from 2027 (first_year) a period every 6 months (months): H1 = Jan-Jun,
    paid in June; H2 = Jul-Dec, paid in December.

What a person earns in a period = what the remuneration rules give them on the
projects' life-to-date gross profit at the period's end, less what earlier
periods already gave them. So a project that keeps earning keeps paying, and a
period closed early catches up in the next one.

Closing a period freezes each person's amount (remu_payouts). Finance then ticks
each one paid with its date; the payment is matched to the journal line that
booked it (the harmonization check).
"""
import calendar
import json
from datetime import date, timedelta

import remuneration

DEFAULT = {"base_year": 2026, "base_pay_month": "2026-12", "first_year": 2027, "months": 6}
TOL = 1.0


def _get(conn, key, default):
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    try:
        return json.loads(row[0]) if row and row[0] else default
    except ValueError:
        return default


def config(conn):
    c = dict(DEFAULT)
    c.update({k: v for k, v in (_get(conn, "remu_payout", {}) or {}).items() if k in DEFAULT})
    return c


def save_config(conn, d):
    c = config(conn)
    if "months" in d:
        m = int(d["months"])
        if m not in (1, 3, 6, 12):
            raise ValueError("A payout period is 1, 3, 6 or 12 months")
        c["months"] = m
    for k in ("base_year", "first_year"):
        if k in d:
            c[k] = int(d[k])
    if "base_pay_month" in d:
        v = str(d["base_pay_month"])[:7]
        if len(v) != 7 or v[4] != "-":
            raise ValueError("The base payout month is YYYY-MM")
        c["base_pay_month"] = v
    if c["first_year"] <= c["base_year"]:
        raise ValueError("The 6-monthly scheme starts after the base year")
    if conn.execute("SELECT 1 FROM remu_periods WHERE status='closed' LIMIT 1").fetchone() and \
            any(c[k] != config(conn)[k] for k in ("base_year", "first_year", "months")):
        raise ValueError("A period is already closed - reopen it before changing the schedule")
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('remu_payout', ?)", (json.dumps(c),))
    return c


def _month_end(y, m):
    return date(y, m, calendar.monthrange(y, m)[1]).isoformat()


def periods(conn, until_year):
    """The schedule up to until_year: [{key, label, date_from, date_to, pay_month}]."""
    c = config(conn)
    out = [{"key": str(c["base_year"]), "label": "Base %d (up to 31 Dec %d)" % (c["base_year"], c["base_year"]),
            "date_from": None, "date_to": "%d-12-31" % c["base_year"], "pay_month": c["base_pay_month"], "base": True}]
    n = 12 // c["months"]
    for y in range(c["first_year"], max(until_year, c["first_year"]) + 1):
        for i in range(n):
            m0, m1 = i * c["months"] + 1, (i + 1) * c["months"]
            tag = {12: "", 6: "H%d" % (i + 1), 3: "Q%d" % (i + 1), 1: "%02d" % m1}[c["months"]]
            out.append({"key": "%d%s" % (y, "-" + tag if tag else ""),
                        "label": "%s %d (%s - %s)" % (tag or "Year", y, calendar.month_abbr[m0], calendar.month_abbr[m1]),
                        "date_from": "%d-%02d-01" % (y, m0), "date_to": _month_end(y, m1),
                        "pay_month": "%d-%02d" % (y, m1), "base": False})
    return out


def _cumulative(conn, company_ids, date_to, people, teams, cfg):
    """{(person_id, project_id, kind): amount} earned on life-to-date GP at date_to."""
    out, info = {}, {}
    for f in remuneration.project_figures(conn, company_ids, None, date_to=date_to):
        res = remuneration.compute(f, teams.get(f["id"], []), people, cfg)
        for po in res["payouts"]:
            k = (po["person_id"], f["id"], po["kind"])
            out[k] = out.get(k, 0.0) + po["amount"]
            info[f["id"]] = {"code": f["code"], "name": f["name"], "company_code": f["company_code"]}
            info[k] = po["role"]
    return out, info


def schedule(conn, company_ids, people, teams, today=None):
    """Every period with each person's amount (frozen once closed), what was paid
    and the ledger check."""
    today = today or date.today().isoformat()
    cfg = remuneration.config(conn)
    stored = {r["key"]: dict(r) for r in conn.execute("SELECT * FROM remu_periods")}
    frozen = {}
    for r in conn.execute("SELECT * FROM remu_payouts"):
        frozen.setdefault(r["period"], {})[r["person_id"]] = dict(r)
    running = {}
    out = []
    for p in periods(conn, int(today[:4]) + 1):
        st = stored.get(p["key"]) or {}
        closed = st.get("status") == "closed"
        if p["date_from"] and p["date_from"] > today and not closed:
            p.update(status="future", lines=[], total=0, paid_total=0, counts={})
            out.append(p)
            continue
        cum, info = _cumulative(conn, company_ids, min(p["date_to"], today) if not closed else p["date_to"], people, teams, cfg)
        delta = {k: round(cum.get(k, 0.0) - running.get(k, 0.0), 2) for k in set(cum) | set(running)}
        by_person = {}
        for (pid, prj, kind), amt in delta.items():
            if abs(amt) < 0.5:
                continue
            b = by_person.setdefault(pid, {"amount": 0.0, "detail": []})
            b["amount"] += amt
            pi = info.get(prj) or {"code": "#%s" % prj, "name": "", "company_code": ""}
            b["detail"].append({"project_id": prj, "code": pi["code"], "name": pi["name"],
                                "company_code": pi["company_code"], "kind": kind, "role": info.get((pid, prj, kind)),
                                "amount": round(amt, 2)})
        if closed:
            # what was frozen at the close is what this period pays; the running
            # total moves by the frozen detail, so a later period catches up
            fz = frozen.get(p["key"], {})
            for pid, row in fz.items():
                for d in json.loads(row["detail"] or "[]"):
                    k = (pid, d["project_id"], d["kind"])
                    running[k] = running.get(k, 0.0) + d["amount"]
            lines = [{"person_id": pid, "amount": round(r["amount"], 2), "detail": json.loads(r["detail"] or "[]"),
                      "paid": bool(r["paid"]), "paid_date": r["paid_date"], "paid_amount": r["paid_amount"],
                      "journal_line_id": r["journal_line_id"], "note": r["note"] or ""} for pid, r in fz.items()]
        else:
            running = dict(cum)
            lines = [{"person_id": pid, "amount": round(b["amount"], 2), "detail": b["detail"], "paid": False,
                      "paid_date": None, "paid_amount": None, "journal_line_id": None, "note": ""}
                     for pid, b in by_person.items()]
        pay_end = _month_end(int(p["pay_month"][:4]), int(p["pay_month"][5:7]))
        for ln in lines:
            ln["name"] = (people.get(ln["person_id"]) or {}).get("name") or "?"
            ln["grade"] = (people.get(ln["person_id"]) or {}).get("grade")
            ln.update(_ledger_check(conn, ln, closed, pay_end, today))
        lines.sort(key=lambda x: -x["amount"])
        counts = {}
        for ln in lines:
            counts[ln["status"]] = counts.get(ln["status"], 0) + 1
        p.update(status="closed" if closed else ("open" if p["date_to"] < today else "running"),
                 closed_at=st.get("closed_at"), closed_by=st.get("closed_by"), pay_due=pay_end, lines=lines,
                 total=round(sum(l["amount"] for l in lines), 2),
                 paid_total=round(sum((l["paid_amount"] or 0) for l in lines if l["paid"]), 2), counts=counts)
        out.append(p)
    return out


def _line(conn, line_id):
    return conn.execute(
        "SELECT jl.id, jl.debit, jl.credit, jl.description, je.date, je.entry_no, je.status, a.code, a.name"
        " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id"
        " WHERE jl.id=?", (line_id,)).fetchone()


def _ledger_check(conn, ln, closed, pay_end, today):
    """status: not_closed | due | overdue | paid_unlinked | harmonized | date_diff | amount_diff"""
    if not closed:
        return {"status": "not_closed", "ledger": None}
    if not ln["paid"]:
        return {"status": "overdue" if today > pay_end else "due", "ledger": None}
    if not ln["journal_line_id"]:
        return {"status": "paid_unlinked", "ledger": None}
    r = _line(conn, ln["journal_line_id"])
    if not r or r["status"] != "posted":
        return {"status": "paid_unlinked", "ledger": None}
    # one bank transfer may pay several people: compare with all payouts on that line
    linked = conn.execute("SELECT COALESCE(SUM(COALESCE(paid_amount, amount)), 0) FROM remu_payouts"
                          " WHERE journal_line_id=? AND paid=1", (r["id"],)).fetchone()[0]
    amt = r["debit"] or r["credit"]
    led = {"line_id": r["id"], "date": r["date"], "entry_no": r["entry_no"], "account": "%s %s" % (r["code"], r["name"]),
           "amount": amt, "linked_total": round(linked, 2), "description": r["description"] or ""}
    if abs(amt - linked) > TOL:
        return {"status": "amount_diff", "ledger": led}
    if r["date"] != ln["paid_date"]:
        return {"status": "date_diff", "ledger": led}
    return {"status": "harmonized", "ledger": led}


def candidates(conn, company_ids, paid_date, amount, days=7):
    """Posted journal lines near the paid date that could be the payment: the
    expense / accrual / cash line, closest amount first."""
    d0 = date.fromisoformat(paid_date)
    ph = ",".join("?" * len(company_ids))
    rows = conn.execute(
        "SELECT jl.id, jl.debit, jl.credit, jl.description, je.date, je.entry_no, c.code AS company_code,"
        " a.code, a.name, a.type FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        " JOIN accounts a ON a.id = jl.account_id JOIN companies c ON c.id = je.company_id"
        " WHERE je.status='posted' AND je.company_id IN (%s) AND je.date BETWEEN ? AND ?"
        " AND ((jl.debit > 0 AND a.type IN ('expense','liability')) OR (jl.credit > 0 AND a.type='asset'))"
        % ph, list(company_ids) + [(d0 - timedelta(days=days)).isoformat(), (d0 + timedelta(days=days)).isoformat()]).fetchall()
    out = [{"line_id": r["id"], "date": r["date"], "entry_no": r["entry_no"], "company_code": r["company_code"],
            "account": "%s %s" % (r["code"], r["name"]), "amount": r["debit"] or r["credit"],
            "side": "debit" if r["debit"] else "credit", "description": r["description"] or ""} for r in rows]
    out.sort(key=lambda x: (abs(x["amount"] - amount), abs((date.fromisoformat(x["date"]) - d0).days)))
    return out[:40]


def close(conn, key, company_ids, people, teams, user):
    sched = schedule(conn, company_ids, people, teams)
    p = next((x for x in sched if x["key"] == key), None)
    if not p:
        raise ValueError("Unknown payout period")
    if p["status"] == "closed":
        raise ValueError("This period is already closed")
    if p["status"] == "future":
        raise ValueError("This period has not started")
    earlier = [x for x in sched if x["key"] != key and x["date_to"] < p["date_to"] and x["status"] not in ("closed",)]
    if earlier:
        raise ValueError("Close %s first" % earlier[-1]["label"])
    conn.execute("DELETE FROM remu_payouts WHERE period=?", (key,))
    for ln in p["lines"]:
        conn.execute("INSERT INTO remu_payouts (period, person_id, amount, detail) VALUES (?,?,?,?)",
                     (key, ln["person_id"], ln["amount"], json.dumps(ln["detail"])))
    conn.execute("INSERT OR REPLACE INTO remu_periods (key, status, closed_at, closed_by) VALUES (?, 'closed', datetime('now'), ?)",
                 (key, user))
    return len(p["lines"])


def reopen(conn, key):
    if conn.execute("SELECT 1 FROM remu_payouts WHERE period=? AND paid=1", (key,)).fetchone():
        raise ValueError("Someone in this period is already marked paid - untick them first")
    later = conn.execute("SELECT key FROM remu_periods WHERE status='closed' AND key > ?", (key,)).fetchone()
    if later:
        raise ValueError("Reopen %s first" % later["key"])
    conn.execute("DELETE FROM remu_payouts WHERE period=?", (key,))
    conn.execute("DELETE FROM remu_periods WHERE key=?", (key,))


def mark(conn, key, person_id, d, company_ids):
    row = conn.execute("SELECT * FROM remu_payouts WHERE period=? AND person_id=?", (key, person_id)).fetchone()
    if not row:
        raise ValueError("Close the period first - only a closed period's amounts are paid")
    paid = bool(d.get("paid", row["paid"]))
    paid_date = d.get("paid_date", row["paid_date"]) if paid else None
    if paid and not paid_date:
        raise ValueError("A payment needs its date")
    if paid_date:
        date.fromisoformat(paid_date)
    amt = d.get("paid_amount", row["paid_amount"])
    amt = float(amt) if paid and amt not in (None, "") else (row["amount"] if paid else None)
    jl = d.get("journal_line_id", row["journal_line_id"]) if paid else None
    if jl:
        ph = ",".join("?" * len(company_ids))
        ok = conn.execute("SELECT 1 FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
                          " WHERE jl.id=? AND je.company_id IN (%s)" % ph, [int(jl)] + list(company_ids)).fetchone()
        if not ok:
            raise ValueError("That journal line is not in a company you can see")
    conn.execute("UPDATE remu_payouts SET paid=?, paid_date=?, paid_amount=?, journal_line_id=?, note=? WHERE id=?",
                 (1 if paid else 0, paid_date, amt, int(jl) if jl else None, (d.get("note", row["note"]) or "").strip(), row["id"]))
