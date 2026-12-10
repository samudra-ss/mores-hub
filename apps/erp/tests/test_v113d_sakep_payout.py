"""v1.13 (December, part 4): SAK EP Harmony and the remuneration payouts.

What must not drift:
  * SAK EP: every account lands on a SAK EP line; the statement of financial
    position balances and the cash flow (indirect) reconciles to the change in
    cash; the group view eliminates intercompany accounts and keeps what they do
    not net to as its own line; the checklist scores the entity and rises as
    the mapping is confirmed and the notes are filled in; the Excel set has the
    five statements and the checklist;
  * payouts: the 2026 base, then every 6 months from 2027; closing freezes each
    person's amount, the next period pays only what was earned since; Finance
    ticks paid with a date, and the ledger check matches the journal line;
  * the per-person popup and the smooth minimize / maximize.

    python apps/erp/tests/test_v113d_sakep_payout.py
"""
import io
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v113d_")

import database  # noqa: E402
database.create_database(database.DEFAULT_DB, seed_demo=True)
import server  # noqa: E402
import sak_ep  # noqa: E402
import remu_payout  # noqa: E402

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
BANK, REV, SAL = acc(mda, "1120"), acc(mda, "4100"), acc(mda, "6100")

print("=== the suggested SAK EP line per account ===")
S = sak_ep.suggest
check("SUGGEST", S("1120", "Bank Accounts BCA", "asset") == "kas" and S("1200", "Accounts Receivable", "asset") == "piutang"
      and S("1510", "Accumulated Depreciation", "asset") == "aset_tetap" and S("2300", "Taxes Payable", "liability") == "utang_pajak"
      and S("2600", "Advance to Director", "liability") == "utang_rp" and S("2500", "Bank Loans", "liability") == "pinjaman_panjang"
      and S("5100-01", "Direct Labor", "expense") == "bpp" and S("7200", "Interest Expense", "expense") == "biaya_keuangan"
      and S("6400", "Marketing & Promotion", "expense") == "beban_penjualan" and S("4900", "Others Revenue", "revenue") == "penghasilan_lain",
      "cash, receivables, contra fixed assets, tax, director advance, loans, COGS, interest, selling, other income")
check("NATURE", sak_ep.nature("6100", "Salaries & Benefits") == "employee" and sak_ep.nature("6500", "Depreciation Expense") == "depreciation",
      "staff cost and depreciation are picked out for the by-nature disclosure [5.11(b)]")

print("=== the statements of one entity ===")
Y = 2026
st = c.get("/api/sakep/statements?company_id=%d&year=%d" % (mda, Y)).get_json()
C, P = st["current"], st["prior"]
check("BALANCE", abs(C["total_assets"] - C["total_liabilities"] - C["total_equity"]) < 1
      and abs(P["total_assets"] - P["total_liabilities"] - P["total_equity"]) < 1, "assets = liabilities + equity, both years")
check("CASHFLOW", abs(st["cash_flow"]["difference"]) < 1 and abs(st["cash_flow"]["closing_cash"] - C["bs"].get("kas", {}).get("total", 0)) < 1,
      "the indirect cash flow ends on the cash in the balance sheet [7.20]")
check("EQUITY", abs(st["equity"]["rows"][-1]["values"]["total"] - C["total_equity"]) < 1, "changes in equity close on the balance-sheet equity")
check("PROFIT", abs(C["profit"] - (C["revenue"] - C["pl"].get("bpp", {}).get("total", 0)
                                   + C["pl"].get("penghasilan_lain", {}).get("total", 0)
                                   - sum(C["pl"].get(k, {}).get("total", 0) for k in ("beban_penjualan", "beban_umum", "beban_lain", "biaya_keuangan", "pajak_penghasilan"))
                                   + C["pl"].get("bagian_asosiasi", {}).get("total", 0))) < 1, "profit = the P&L lines by function")

print("=== a movement shows in every statement ===")
before = C["bs"].get("kas", {}).get("total", 0)
e = c.post("/api/journals", json={"company_id": mda, "date": "%d-06-30" % Y, "description": "t", "status": "posted",
                                   "lines": [{"account_id": BANK, "debit": 7e6}, {"account_id": REV, "credit": 7e6}]})
st2 = c.get("/api/sakep/statements?company_id=%d&year=%d" % (mda, Y)).get_json()
check("MOVE", round(st2["current"]["bs"]["kas"]["total"] - before, 2) == 7e6 and round(st2["current"]["profit"] - C["profit"], 2) == 7e6
      and abs(st2["cash_flow"]["difference"]) < 1, "Rp 7m of revenue in cash: cash, profit and the cash flow all move")

print("=== the group: intercompany eliminated ===")
ic = conn.execute("SELECT id FROM accounts WHERE company_id=? AND is_intercompany=1 AND type='asset' LIMIT 1", (mda,)).fetchone()[0]
c.post("/api/journals", json={"company_id": mda, "date": "%d-05-01" % Y, "description": "ic", "status": "posted",
                              "lines": [{"account_id": ic, "debit": 3e6}, {"account_id": BANK, "credit": 3e6}]})
g = c.get("/api/sakep/statements?company_id=all&year=%d" % Y).get_json()
G = g["current"]
check("GROUPBAL", g["consolidated"] and abs(G["total_assets"] - G["total_liabilities"] - G["total_equity"]) < 1
      and abs(g["cash_flow"]["difference"]) < 1, "the group balances and its cash flow reconciles")
check("ICLINE", G["bs"].get("ic_selisih", {}).get("total", 0) != 0, "an intercompany balance with no other side stays visible as its own line")
H = c.get("/api/sakep/harmony?company_id=all&year=%d" % Y).get_json()
grp = next(x for x in H["entities"] if x["company_id"] == "all")
check("ICCHECK", next(x for x in grp["checks"] if x["key"] == "intercompany")["status"] == "warn" and len(H["entities"]) == len(cos) + 1,
      "the checklist flags it; every entity and the group are scored")

print("=== the harmonization progression ===")
h0 = next(x for x in c.get("/api/sakep/harmony?company_id=%d&year=%d" % (mda, Y)).get_json()["entities"])
chk = lambda h, k: next(x for x in h["checks"] if x["key"] == k)
check("START", chk(h0, "mapping")["status"] == "warn" and chk(h0, "notes")["status"] == "warn" and 0 < h0["progress"] < 100,
      "nothing confirmed and no notes facts yet: %s%%" % h0["progress"])
accs = c.get("/api/sakep/accounts?company_id=%d" % mda).get_json()["accounts"]
c.put("/api/sakep/mapping", json={"items": {a["code"]: a["line"] for a in accs if a["lines"]}})
c.put("/api/sakep/info?company_id=%d" % mda, json={"legal_form": "PT", "domicile": "Jakarta", "activities": "Konsultan", "authorised_date": "2027-03-31",
                                                   "authorised_by": "Direksi", "going_concern": True, "compliance": True})
h1 = next(x for x in c.get("/api/sakep/harmony?company_id=%d&year=%d" % (mda, Y)).get_json()["entities"])
check("RISE", chk(h1, "mapping")["status"] == "ok" and chk(h1, "notes")["status"] == "ok" and h1["progress"] > h0["progress"],
      "mapping confirmed and notes filled: %s%% -> %s%%" % (h0["progress"], h1["progress"]))
r = c.put("/api/sakep/mapping", json={"items": {"1120": "utang_usaha"}})
h2 = next(x for x in c.get("/api/sakep/harmony?company_id=%d&year=%d" % (mda, Y)).get_json()["entities"])
check("WRONGKIND", chk(h2, "type")["status"] == "fail" and "1120" in chk(h2, "type")["accounts"], "a bank account on a payables line fails the check")
c.put("/api/sakep/mapping", json={"items": {"1120": None}})
check("BADLINE", c.put("/api/sakep/mapping", json={"items": {"1120": "nope"}}).status_code == 400, "only SAK EP lines")
x = c.get("/api/sakep/export.xlsx?company_id=%d&year=%d" % (mda, Y))
from openpyxl import load_workbook  # noqa: E402
wb = load_workbook(io.BytesIO(x.data))
check("XLSX", x.status_code == 200 and wb.sheetnames == ["Posisi Keuangan", "Laba Rugi", "Perubahan Ekuitas", "Arus Kas", "Catatan", "Harmonisasi SAK EP"],
      "the auditor's workbook: 5 statements + the checklist")
check("COMPLY", any("sesuai dengan Standar Akuntansi Keuangan Entitas Privat" in str(cell.value or "") for row in wb["Catatan"].iter_rows() for cell in row),
      "the compliance statement is written once it is confirmed [3.3]")

print("=== remuneration payouts: base 2026, then every 6 months ===")
prj = conn.execute("INSERT INTO projects (company_id, code, name, status, contract_value, remu_type) VALUES (?,?,?,?,?,?)",
                   (mda, "PAY-1", "Payout test", "active", 50e6, "t2")).lastrowid
conn.commit()
ana = c.post("/api/remuneration/people", json={"name": "Ana Test", "grade": 2}).get_json()["id"]
budi = c.post("/api/remuneration/people", json={"name": "Budi Test", "grade": 3}).get_json()["id"]
c.post("/api/remuneration/projects/%d/team" % prj, json={"person_id": ana, "role": "team", "involvement": 100})
c.post("/api/remuneration/projects/%d/team" % prj, json={"person_id": budi, "role": "pm", "involvement": 50})
conn.commit()


def gp(date, rev, cost):
    c.post("/api/journals", json={"company_id": mda, "date": date, "description": "gp", "status": "posted",
                                  "lines": [{"account_id": BANK, "debit": rev}, {"account_id": REV, "credit": rev, "project_id": prj}]})
    c.post("/api/journals", json={"company_id": mda, "date": date, "description": "cost", "status": "posted",
                                  "lines": [{"account_id": SAL, "debit": cost, "project_id": prj}, {"account_id": BANK, "credit": cost}]})


gp("2026-04-10", 40e6, 20e6)                      # GP 20m, margin 50% (Type 2 Low: pool 25%)
real_today = remu_payout.date
class _D(real_today):                              # the schedule as seen in mid-2027
    @classmethod
    def today(cls):
        return real_today(2027, 8, 15)
remu_payout.date = _D
try:
    D = c.get("/api/remuneration/payouts").get_json()
    keys = [p["key"] for p in D["periods"]]
    check("PERIODS", keys[:3] == ["2026", "2027-H1", "2027-H2"] and D["periods"][0]["pay_month"] == "2026-12"
          and D["periods"][1]["pay_month"] == "2027-06", "base 2026 paid in December 2026; 2027 H1 paid in June, H2 in December")
    base = D["periods"][0]
    amt = {l["person_id"]: l["amount"] for l in base["lines"]}
    check("BASEAMT", round(amt[ana] + amt[budi], 2) == 5e6 and amt[ana] > amt[budi],
          "the 25% pool of 20m GP = 5m, split by points (G2 x 100% > G3 x 50%)")
    check("NOTCLOSED", all(l["status"] == "not_closed" for l in base["lines"]), "nothing to pay before the period is closed")
    r = c.post("/api/remuneration/periods/2027-H1/close", json={})
    check("ORDER", r.status_code == 400 and "Base 2026" in r.get_json()["error"], "periods close in order")
    check("CLOSE", c.post("/api/remuneration/periods/2026/close", json={}).get_json()["people"] == 2, "the base closes with its 2 people")
    gp("2026-12-20", 20e6, 10e6)                  # booked late into 2026, after the close
    gp("2027-03-01", 40e6, 20e6)                  # H1 2027
    D = c.get("/api/remuneration/payouts").get_json()
    base, h1 = D["periods"][0], D["periods"][1]
    check("FROZEN", round(sum(l["amount"] for l in base["lines"]), 2) == 5e6, "the closed base keeps its frozen 5m")
    check("CATCHUP", round(sum(l["amount"] for l in h1["lines"]), 2) == 7.5e6,
          "H1 pays only what was earned since: late December 2.5m + March 5m")
    check("DUE", {l["status"] for l in base["lines"]} == {"overdue"}, "closed, not paid, December 2026 has passed: overdue")
    r = c.put("/api/remuneration/payouts/2026/%d" % ana, json={"paid": True, "paid_date": "2026-12-28"})
    l = next(x for x in c.get("/api/remuneration/payouts").get_json()["periods"][0]["lines"] if x["person_id"] == ana)
    check("PAID", l["paid"] and l["paid_date"] == "2026-12-28" and l["paid_amount"] == amt[ana] and l["status"] == "paid_unlinked",
          "ticked paid with its date - not yet found in the ledger")
    j = c.post("/api/journals", json={"company_id": mda, "date": "2026-12-28", "description": "bonus base 2026", "status": "posted",
                                      "lines": [{"account_id": SAL, "debit": amt[ana]}, {"account_id": BANK, "credit": amt[ana]}]}).get_json()["id"]
    cand = c.get("/api/remuneration/payouts/2026/%d/candidates" % ana).get_json()
    check("CAND", cand and abs(cand[0]["amount"] - amt[ana]) < 1 and cand[0]["date"] == "2026-12-28", "the matching journal line comes first")
    c.put("/api/remuneration/payouts/2026/%d" % ana, json={"journal_line_id": cand[0]["line_id"]})
    l = next(x for x in c.get("/api/remuneration/payouts").get_json()["periods"][0]["lines"] if x["person_id"] == ana)
    check("HARMONY", l["status"] == "harmonized" and l["ledger"]["entry_no"], "paid date and amount agree with the ledger")
    c.put("/api/remuneration/payouts/2026/%d" % ana, json={"paid_date": "2026-12-30"})
    l = next(x for x in c.get("/api/remuneration/payouts").get_json()["periods"][0]["lines"] if x["person_id"] == ana)
    check("DATEDIFF", l["status"] == "date_diff", "a different paid date is flagged")
    c.put("/api/remuneration/payouts/2026/%d" % ana, json={"paid_date": "2026-12-28", "paid_amount": amt[ana] + 100000})
    l = next(x for x in c.get("/api/remuneration/payouts").get_json()["periods"][0]["lines"] if x["person_id"] == ana)
    check("AMTDIFF", l["status"] == "amount_diff", "a paid amount the journal line does not carry is flagged")
    check("NOREOPEN", c.post("/api/remuneration/periods/2026/reopen", json={}).status_code == 400, "a period with a payment cannot be reopened")
    check("CFGLOCK", c.put("/api/remuneration/payout-config", json={"months": 3}).status_code == 400, "the schedule is locked once a period is closed")
    check("OPENPAY", c.put("/api/remuneration/payouts/2027-H1/%d" % ana, json={"paid": True, "paid_date": "2027-06-30"}).status_code == 400,
          "an open period cannot be paid")

    print("=== per person ===")
    p = c.get("/api/remuneration/people/%d/detail?company_id=all" % budi).get_json()
    pr = next(x for x in p["projects"] if x["project_id"] == prj)
    check("PERSON", pr["role"] == "pm" and pr["involvement"] == 50 and pr["pool_share"] and pr["amount"] > 0
          and [x["period"] for x in p["payouts"]][:2] == ["2026", "2027-H1"], "projects with role, involvement, share of the pool - and every payout")
finally:
    remu_payout.date = real_today
viewer = server.app.test_client()

print("=== the page ===")
js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
html = open(os.path.join(ERP, "static", "app.html"), encoding="utf-8").read()
check("NAV", 'data-route="sakep"' in html and html.index('data-route="accountant"') < html.index('data-route="sakep"') < html.index('data-route="remuneration"'),
      "SAK EP Harmony sits under the Accountant Section")
check("UI", "async function pageSakep" in js and "remuPersonDetail" in js and "remuSchedule" in js, "the SAK EP page, the per-person popup and the payout checklist")
check("SMOOTH", "function foldAnim" in js and "dashFold(root, true)" in js and "prefers-reduced-motion" in js,
      "minimize / maximize glide, and stay still for people who ask for less motion")

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
