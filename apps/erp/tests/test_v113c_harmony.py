"""v1.13 (December, part 3): receivables / payables tied to the journal, the SBU
popup's source, the investment budget, RKAP harmonization, the RKAP picture rule
and the dashboard sections.

What must not drift:
  * each company journals AR on one account (1200 by default, or the one chosen)
    and AP on one (2100); a line on it may name its invoice / bill, and only
    there; the harmonization check compares the module with the journal and
    "harmonize" copies the journal's settled amount into the module;
  * the SBU tracker shows the source chosen in its popup (live sheet / HV
    database);
  * an investment's budget, its schedule per year (N+1 = the RKAP) and the
    month-by-month waterfall; its ledger lines download as Excel;
  * the RKAP harmonization flags what the N+1 plan dropped, added, or moved
    far from year N;
  * the RKAP picture is a JPEG or PNG, 16:9, at least 480p.

    python apps/erp/tests/test_v113c_harmony.py
"""
import io
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v113c_")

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
other = next(v for k, v in cos.items() if k != "MDA")
conn = database.get_db(database.DEFAULT_DB)
acc = lambda cid, code: conn.execute("SELECT id FROM accounts WHERE company_id=? AND code=?", (cid, code)).fetchone()[0]
A1200, A2100, BANK = acc(mda, "1200"), acc(mda, "2100"), acc(mda, "1120")
REV = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='revenue' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
EXP = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='expense' AND code LIKE '61%' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
Y = 2026


def journal(date, lines, cid=None):
    r = c.post("/api/journals", json={"company_id": cid or mda, "date": date, "description": "t", "status": "posted", "lines": lines})
    return r


print("=== the control accounts ===")
o = c.get("/api/arap/accounts?company_id=%d" % mda).get_json()
check("DEFAULT", o["ar"]["account"]["code"] == "1200" and o["ap"]["account"]["code"] == "2100" and not o["ar"]["chosen"],
      "Accounts Receivable 1200 / Accounts Payable 2100 until one is chosen")
r = c.put("/api/arap/accounts", json={"company_id": mda, "kind": "ar", "account_id": A2100})
check("TYPE", r.status_code == 400, "a liability cannot be the receivable account")

print("=== an invoice journaled on the receivable account ===")
rid = c.post("/api/receivables", json={"company_id": mda, "client": "PT Uji", "invoice_no": "INV-H1", "invoice_date": "%d-02-01" % Y,
                                       "due_date": "%d-03-01" % Y, "amount": 100e6, "paid": 0}).get_json()["id"]
r = journal("%d-02-01" % Y, [{"account_id": A1200, "debit": 100e6, "receivable_id": rid}, {"account_id": REV, "credit": 100e6}])
check("BILL", r.status_code == 201, "Dr 1200 naming INV-H1 / Cr revenue")
r = journal("%d-02-02" % Y, [{"account_id": BANK, "debit": 5e6}, {"account_id": REV, "credit": 5e6, "receivable_id": rid}])
check("WRONGACC", r.status_code == 400 and "receivable" in r.get_json()["error"], "only a line on the receivable account can name an invoice")
oth_rid = c.post("/api/receivables", json={"company_id": other, "client": "X", "invoice_no": "INV-X", "amount": 1e6}).get_json()["id"]
r = journal("%d-02-02" % Y, [{"account_id": BANK, "debit": 1e6}, {"account_id": A1200, "credit": 1e6, "receivable_id": oth_rid}])
check("OTHERCO", r.status_code == 400, "nor an invoice of another company")
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == rid)
check("BILLED", row["ledger_billed"] == 100e6 and row["status"] == "harmonized", "billed in the journal, nothing paid on either side")

print("=== the collection, booked from Account Parsing ===")
r = journal("%d-03-05" % Y, [{"account_id": BANK, "debit": 60e6}, {"account_id": A1200, "credit": 60e6, "receivable_id": rid}])
jid = r.get_json()["id"]
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == rid)
check("AHEAD", row["status"] == "ledger_ahead" and row["ledger_settled"] == 60e6 and row["paid"] == 0,
      "the journal settled 60m, the module still says 0 paid")
h = c.post("/api/arap/harmonize", json={"kind": "ar", "id": rid}).get_json()
check("HARMONIZE", h["paid"] == 60e6 and h["paid_date"] == "%d-03-05" % Y, "harmonize copies 60m and its date into the module")
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == rid)
check("AGREED", row["status"] == "harmonized" and row["outstanding"] == 40e6, "now they agree - 40m still open")
c.put("/api/receivables/%d" % rid, json={"client": "PT Uji", "invoice_no": "INV-H1", "invoice_date": "%d-02-01" % Y,
                                         "due_date": "%d-03-01" % Y, "amount": 100e6, "paid": 80e6})
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == rid)
check("NOTJ", row["status"] == "not_journaled", "80m paid in the module but only 60m in the journal")

print("=== editing the entry keeps its invoice ===")
ent = c.get("/api/journals/%d" % jid).get_json()
lines = [{k: l.get(k) for k in ("account_id", "debit", "credit", "description", "receivable_id")} for l in ent["lines"]]
check("ROUNDTRIP", any(l["receivable_id"] == rid for l in lines), "the entry comes back with its invoice")
c.put("/api/journals/%d" % jid, json={"company_id": mda, "date": ent["date"], "description": "edited", "lines": lines})
n = conn.execute("SELECT COUNT(*) FROM journal_lines WHERE entry_id=? AND receivable_id=?", (jid, rid)).fetchone()[0]
check("KEEP", n == 1, "the edit kept the link")

print("=== a line that names no invoice, linked afterwards ===")
journal("%d-04-01" % Y, [{"account_id": BANK, "debit": 20e6}, {"account_id": A1200, "credit": 20e6}])
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
blk = H["companies"][0]
unl = next(u for u in blk["unlinked"] if u["settled"] == 20e6)
check("UNLINKED", unl and blk["ledger_balance"] is not None, "it is listed under the lines naming no invoice")
check("LINK", c.put("/api/arap/link", json={"line_id": unl["line_id"], "kind": "ar", "item_id": rid}).status_code == 200, "linked to INV-H1")
H = c.get("/api/arap/harmony?kind=ar&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == rid)
check("SETTLED80", row["ledger_settled"] == 80e6 and row["status"] == "harmonized", "60m + 20m = the 80m the module says")
check("DIFF", isinstance(H["companies"][0]["difference"], float), "the account balance is compared with the module's outstanding")

print("=== payables, the mirror ===")
pid_ = c.post("/api/payables", json={"company_id": mda, "vendor": "CV Vendor", "bill_no": "B-1", "amount": 30e6, "paid": 0}).get_json()["id"]
journal("%d-05-01" % Y, [{"account_id": EXP, "debit": 30e6}, {"account_id": A2100, "credit": 30e6, "payable_id": pid_}])
journal("%d-05-20" % Y, [{"account_id": A2100, "debit": 30e6, "payable_id": pid_}, {"account_id": BANK, "credit": 30e6}])
H = c.get("/api/arap/harmony?kind=ap&company_id=%d&as_of=%d-12-31" % (mda, Y)).get_json()
row = next(x for x in H["companies"][0]["rows"] if x["id"] == pid_)
check("AP", row["ledger_billed"] == 30e6 and row["ledger_settled"] == 30e6 and row["status"] == "ledger_ahead", "billed and paid in the journal")
check("CHOSEN", c.put("/api/arap/accounts", json={"company_id": mda, "kind": "ap", "account_id": acc(mda, "2300")}).status_code == 200
      and c.get("/api/arap/accounts?company_id=%d" % mda).get_json()["ap"]["chosen"], "another payable account can be chosen")
c.put("/api/arap/accounts", json={"company_id": mda, "kind": "ap", "account_id": None})
c.delete("/api/receivables/%d" % rid)
check("UNLINK", conn.execute("SELECT COUNT(*) FROM journal_lines WHERE receivable_id=?", (rid,)).fetchone()[0] == 0,
      "deleting an invoice clears the journal's link to it, the lines stay")

print("=== the SBU popup: live sheet or HV database ===")
pid = conn.execute("SELECT id FROM products ORDER BY id LIMIT 1").fetchone()[0]
conn.execute("UPDATE products SET live_url=? WHERE id=?", ("https://docs.google.com/spreadsheets/d/EXAMPLE_SHEET_ID_FOR_TESTS_ONLY/edit", pid))
conn.commit()
fake = {"year": Y, "fetched_at": "2026-12-10 10:00", "last_date": "%d-11-30" % Y,
        "totals": {"revenue": 900e6, "expense": 600e6, "profit": 300e6, "margin_pct": 33.3, "capex": 0},
        "months": [{"month": m, "revenue": 75e6, "expense": 50e6, "capex": 0} for m in range(1, 13)]}
real = sbu_live.brief
sbu_live.brief = lambda url, year=None, force=False: fake
try:
    sb = lambda: next(x for x in c.get("/api/dashboard/ceo?company_id=all&year=%d" % Y).get_json()["sbu"] if x["id"] == pid)
    s = sb()
    check("AUTO", s["cash_source"] == "live" and s["has_live"] and s["source_pref"] == "auto", "with a readable sheet the tracker reads it")
    check("SRCSET", c.put("/api/products/%d/tracker-source" % pid, json={"source": "books"}).status_code == 200, "the popup can choose the HV database")
    s = sb()
    check("BOOKS", s["cash_source"] == "books" and s["live"]["revenue"] == 900e6, "the tracker now shows the books; the sheet is still read for the popup")
    check("SRCBAD", c.put("/api/products/%d/tracker-source" % pid, json={"source": "x"}).status_code == 400, "only auto / live / books")
    c.put("/api/products/%d/tracker-source" % pid, json={"source": "live"})
    check("LIVEBACK", sb()["cash_source"] == "live", "and back to the live sheet")
finally:
    sbu_live.brief = real

print("=== the investment budget and its waterfall ===")
inv = conn.execute("INSERT INTO investments (company_id, name, committed_amount) VALUES (?,?,?)", (mda, "Inv H", 100e6)).lastrowid
conn.execute("INSERT INTO investment_events (investment_id, date, kind, amount) VALUES (?,?,?,?)", (inv, "%d-11-01" % (Y - 1), "outflow", 10e6))
conn.execute("INSERT INTO investment_events (investment_id, date, kind, amount) VALUES (?,?,?,?)", (inv, "%d-02-10" % Y, "outflow", 30e6))
conn.execute("INSERT INTO investment_commitments (investment_id, year, month, week, amount) VALUES (?,?,?,?,?)", (inv, Y + 1, 3, 1, 90e6))
conn.commit()
journal("%d-06-01" % Y, [{"account_id": EXP, "debit": 15e6, "investment_id": inv}, {"account_id": BANK, "credit": 15e6}])
d = c.get("/api/investments/%d?year=%d" % (inv, Y)).get_json()
W, B = d["waterfall"], d["budget_harmony"]
check("WATERFALL", W["opening"] == 10e6 and W["months"][1] == 30e6 and W["months"][5] == 15e6 and W["budget"] == 100e6,
      "10m before the year, 30m in February, 15m in June, against the 100m budget")
check("RKAPPLAN", B["rkap_year"] == Y + 1 and B["rkap_plan"] == 90e6 and B["left"] == 45e6, "the RKAP plans 90m for %d; 45m of the budget is left" % (Y + 1))
check("OVERPLAN", any("RKAP %d" % (Y + 1) in x["text"] for x in B["checks"]), "and the check says the plan does not fit")
x = c.get("/api/investments/%d/ledger.xlsx" % inv)
check("XLSX", x.status_code == 200 and x.data[:2] == b"PK" and "ledger_Inv_H" in x.headers.get("Content-Disposition", ""), "the ledger lines download as Excel")

print("=== RKAP harmonization ===")
conn.execute("INSERT INTO budgets (company_id, account_id, year, month, week, amount) VALUES (?,?,?,?,?,?)", (mda, EXP, Y, 1, 1, 12e6))
N2 = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='expense' AND code LIKE '62%' ORDER BY code LIMIT 1", (mda,)).fetchone()[0]
conn.execute("INSERT INTO budgets (company_id, account_id, year, month, week, amount) VALUES (?,?,?,?,?,?)", (mda, N2, Y + 1, 1, 1, 5e6))
conn.commit()
R = c.get("/api/rkap/harmony?company_id=%d&year=%d" % (mda, Y)).get_json()
st = {r["account_id"]: r["status"] for r in R["rows"]}
check("HYEARS", R["year"] == Y and R["plan_year"] == Y + 1, "RKAP %d against %d" % (Y + 1, Y))
check("DROPPED", st.get(EXP) == "dropped", "budgeted and spent in %d, missing from the RKAP" % Y)
check("NEW", st.get(N2) in ("new", "aligned", "above", "below_run") and st.get(N2) != "dropped", "budgeted only for the plan year")
check("INVH", any(i["id"] == inv and i["harmony"] == "over" for i in R["investments"]), "the investment whose RKAP plan passes its budget")
G = c.get("/api/rkap?company_id=%d&year=%d" % (mda, Y)).get_json()
gi = next(i for i in G["investments"] if i["id"] == inv)
check("GRID", gi["harmony"] == "over" and gi["budget"] == 100e6 and gi["spent"] == 55e6, "the RKAP's investment table shows it too (spent = entries + ledger)")

print("=== the RKAP picture: JPEG / PNG, 16:9, at least 480p ===")
def _png(w, h):
    return b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + w.to_bytes(4, "big") + h.to_bytes(4, "big") + b"\x08\x02\0\0\0" + b"\0" * 40
def _jpg(w, h):
    return b"\xff\xd8\xff\xc0\x00\x11\x08" + h.to_bytes(2, "big") + w.to_bytes(2, "big") + b"\x03" + b"\0" * 40
up = lambda data, name: c.post("/api/rkap/picture", data={"file": (io.BytesIO(data), name)}, content_type="multipart/form-data")
check("P480", up(_png(854, 480), "a.png").status_code == 200, "854 x 480 PNG is accepted")
check("PJPG", up(_jpg(1280, 720), "a.jpg").status_code == 200, "1280 x 720 JPEG is accepted")
check("PSMALL", up(_png(800, 450), "a.png").status_code == 400, "below 480p is refused")
r = up(_png(1600, 1200), "a.png")
check("PRATIO", r.status_code == 400 and "16:9" in r.get_json()["error"], "4:3 is refused")
webp = b"RIFF" + (30).to_bytes(4, "little") + b"WEBPVP8X" + b"\0" * 30
r = up(webp, "a.webp")
check("PWEBP", r.status_code == 400 and "JPEG or PNG" in r.get_json()["error"], "WebP is refused")
c.put("/api/rkap/picture", json={})

print("=== the page ===")
js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
dash = js.split("async function pageDashboard")[1].split("function cashAccountsModal")[0]
check("ORDER", dash.index('id="ceoSlotSbu"') < dash.index('id="ceoSlotInv"') < dash.index('id="ceoSlotCash"') < dash.index('id="ceoSlotHl"'),
      "SBU tracker and Investment Center above cash control and project highlights")
folds = ["sbu", "inv", "cash", "hl", "revenue", "jco", "cashflow", "avb", "cakun", "arap", "health", "projperf", "percompany"]
check("FOLDS", all('data-fold="%s"' % k in dash for k in folds) and "dashFoldAll" in dash, "every section can be minimized and maximized")
inv_js = js.split("async function investmentDetail")[1].split("function renderInvComments")[0]
check("NOCM", "Contribution Margin" not in inv_js and "cmSave" not in inv_js, "the contribution margin is gone from the popup")
check("INVTABS", 'id="ivLed"' in inv_js and "ledger.xlsx" in inv_js and "chartInvWaterfall" in inv_js and "Committed" not in inv_js,
      "budget, waterfall, and the ledger in its own tab with an Excel download")
check("BANKINV", "bkArapSync" in js and "...bkArapOf(tr)" in js, "Account Parsing asks which invoice / bill")

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
