"""v1.13: the CEO Dashboard, December upgrade.

What must not drift:
  * the SBU tracker and the Investment Center show what flowed out this year,
    and every SBU / investment carries its cash in and out per month for the
    popup that opens when the pointer rests on its picture;
  * an SBU with a live Google Sheet is read from that sheet (the books stay the
    fallback when the sheet cannot be read or has nothing for the year);
  * C-AKUN, the monthly cash flow and the actual-vs-budget chart are half-width
    pairs; Project Performance and Per Company are gone.

    python apps/erp/tests/test_v113_ceo.py
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v113_")

import database  # noqa: E402
database.create_database(database.DEFAULT_DB, seed_demo=True)
import server  # noqa: E402
import sbu_live  # noqa: E402

ok = fail = 0


def check(name, cond, detail=""):
    global ok, fail
    if cond:
        ok += 1
        print("  PASS  %-12s %s" % (name, detail))
    else:
        fail += 1
        print("  FAIL  %-12s %s" % (name, detail))


c = server.app.test_client()
assert c.post("/api/login", json={"username": "admin", "password": "MoresMores2018"}).status_code == 200
cos = {x["code"]: x["id"] for x in c.get("/api/companies").get_json()}
mda = cos["MDA"]
conn = database.get_db(database.DEFAULT_DB)
Y = 2026

# an SBU with one project and posted cash in March (revenue) and April (cost)
pid = conn.execute("INSERT INTO products (company_id, code, name) VALUES (?,?,?)", (mda, "SBU-T", "SBU Test")).lastrowid
prj = conn.execute("INSERT INTO projects (company_id, code, name) VALUES (?,?,?)", (mda, "T-01", "Test project")).lastrowid
conn.execute("INSERT INTO product_projects (product_id, project_id) VALUES (?,?)", (pid, prj))
rev = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='revenue' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
exp = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='expense' AND code LIKE '61%' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
cash = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='asset' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
_n = [0]


def post(date, lines):
    """lines: (account_id, debit, credit, project_id, investment_id)"""
    _n[0] += 1
    e = conn.execute("INSERT INTO journal_entries (company_id, entry_no, date, description, status) VALUES (?,?,?,?, 'posted')",
                     (mda, "T113-%d" % _n[0], date, "t")).lastrowid
    for a, dr, cr, pj, iv in lines:
        conn.execute("INSERT INTO journal_lines (entry_id, account_id, debit, credit, project_id, investment_id) VALUES (?,?,?,?,?,?)",
                     (e, a, dr, cr, pj, iv))


conn.commit()
# the SBU also reads every project of its source company (MDA's demo projects),
# so what this test adds is measured against the figures before it
base = next(x for x in c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()["sbu"] if x["id"] == pid)
post("%d-03-10" % Y, [(cash, 70e6, 0, None, None), (rev, 0, 70e6, prj, None)])   # revenue in March
post("%d-04-15" % Y, [(exp, 30e6, 0, prj, None), (cash, 0, 30e6, None, None)])   # cost in April
# an investment with a hand entry in May, a ledger line in June and a plan for July
inv = conn.execute("INSERT INTO investments (company_id, name, committed_amount) VALUES (?,?,?)", (mda, "Inv T", 500e6)).lastrowid
conn.execute("INSERT INTO investment_events (investment_id, date, kind, amount) VALUES (?,?,?,?)", (inv, "%d-05-02" % Y, "outflow", 12e6))
post("%d-06-20" % Y, [(exp, 8e6, 0, None, inv), (cash, 0, 8e6, None, None)])
conn.execute("INSERT INTO investment_commitments (investment_id, year, month, week, amount) VALUES (?,?,?,?,?)", (inv, Y, 7, 1, 40e6))
conn.commit()

print("=== the SBU tracker: cash per month, from the books ===")
D = c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()
s = next(x for x in D["sbu"] if x["id"] == pid)
d = lambda k, m: round(s[k][m] - base[k][m], 2)
check("BOOKS", s.get("cash_source") == "books" and d("months_in", 2) == 70e6 and d("months_out", 3) == 30e6
      and d("months_in", 3) == 0 and d("months_out", 2) == 0, "revenue in March, cost in April - month by month from the SBU's projects")
check("SBUYEAR", round(s["cash_in_year"] - base["cash_in_year"], 2) == 70e6 and round(s["cash_out_year"] - base["cash_out_year"], 2) == 30e6
      and abs(sum(s["months_out"]) - s["cash_out_year"]) < 1, "the year's cash in and out = the months added up")
books_out = s["books"]["cash_out"]

print("=== the Investment Center: cash per month ===")
I = D["investments"]
r = next(x for x in I["rows"] if x["id"] == inv)
check("INVMON", r["months_out"][4] == 12e6 and r["months_out"][5] == 8e6 and r["cash_out_year"] == 20e6,
      "a hand entry (May) and a journal line charged to it (June)")
check("INVPLAN", r["months_plan"][6] == 40e6, "the plan per month from its schedule")
check("INVTOT", I["cash_out_year"] >= 20e6 and I["year"] == Y, "the year's total outflow for the card")

print("=== a live Google Sheet feeds the tracker ===")
conn.execute("UPDATE products SET live_url=? WHERE id=?", ("https://docs.google.com/spreadsheets/d/EXAMPLE_SHEET_ID_FOR_TESTS_ONLY/edit", pid))
conn.commit()
fake = {"year": Y, "fetched_at": "2026-12-03 10:00", "last_date": "%d-11-30" % Y,
        "totals": {"revenue": 900e6, "expense": 600e6, "profit": 300e6, "margin_pct": 33.3, "capex": 0},
        "months": [{"month": m, "revenue": 75e6, "expense": 50e6, "capex": 0} for m in range(1, 13)]}
real = sbu_live.brief
sbu_live.brief = lambda url, year=None, force=False: fake
try:
    s = next(x for x in c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()["sbu"] if x["id"] == pid)
    check("LIVE", s["cash_source"] == "live" and s["cash_out_year"] == 600e6 and s["months_in"][0] == 75e6
          and s["live"]["revenue"] == 900e6, "the sheet's revenue and expense per month replace the books")
    check("KEEPBOOKS", s["books"]["cash_out"] == books_out, "the books are still there beside it")
    sbu_live.brief = lambda url, year=None, force=False: dict(fake, year=Y - 1)
    s = next(x for x in c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()["sbu"] if x["id"] == pid)
    check("OTHERYEAR", s["cash_source"] == "books" and s["live"]["same_year"] is False, "a sheet with nothing for the year: the books")

    def boom(url, year=None, force=False):
        raise RuntimeError("sheet not shared")
    sbu_live.brief = boom
    D2 = c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()
    s = next(x for x in D2["sbu"] if x["id"] == pid)
    check("LIVEERR", s["cash_source"] == "books" and "not shared" in s["live"]["error"] and "error" not in D2["cash"],
          "a sheet that cannot be read: the books, and the rest of the dashboard is untouched")
finally:
    sbu_live.brief = real

print("=== the page ===")
js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
dash = js.split("async function pageDashboard")[1].split("function cashAccountsModal")[0]
check("GONE", 'data-fold="projperf"' in dash and 'data-fold="percompany"' in dash,
      "(v1.13) Project Performance and Per Company are back, minimized")
check("PAIRS", dash.count("ceo-pair") == 3 and dash.index("Monthly Cash Flow") < dash.index("Actual vs Budget") < dash.index("C-AKUN (7300)"),
      "monthly cash flow + actual vs budget in one row, then C-AKUN at half width")
check("TIP", "function ceoTipHtml(" in js and "onmouseenter" in js and "Total outflow · SBU + Investment" in js,
      "the hover popup and the outflow strip")
check("VERSION", "Version 1.13" in open(os.path.join(ERP, "static", "login.html"), encoding="utf-8").read(), "version 1.13")
conn.close()

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
