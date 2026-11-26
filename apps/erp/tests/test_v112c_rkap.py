"""v1.12c: RKAP - the plan for year N+1 under The Oracle.

What must not drift:
  * RKAP plans the year after the one open (2026 -> 2027);
  * its inputs ARE the N+1 plans: the offices' 6000 budgets land in the Budget
    Center (company level, no project) and the investment program lands in the
    Investment Center's schedule (what The Oracle reads) - no copy of its own;
  * the chain: Phase 1 (offices, depreciation left out) + Phase 2 (investment
    program) = 100 - BNS %; NCT = that / (1 - BNS); net = NCT / (1 - COGS);
    gross = net / (1 - cuts); each division gets its share, and is set against
    the N+1 project budgets of its sectors (unassigned -> the last division);
  * the BOD percentages are kept per plan year and refused when they make no sense.

    python apps/erp/tests/test_v112c_rkap.py
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v112c_")

import database  # noqa: E402
database.create_database(database.DEFAULT_DB, seed_demo=True)
import server  # noqa: E402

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
acc = {r["code"]: r["id"] for r in conn.execute("SELECT id, code FROM accounts WHERE company_id=?", (mda,))}

print("=== the plan year ===")
R = c.get("/api/rkap?company_id=all&year=2026").get_json()
check("YEAR", R["year"] == 2027 and R["base_year"] == 2026, "opening 2026 plans 2027")
base_p1 = R["chain"]["phase1"]

print("=== input: the offices' 6000 budgets ===")
g = c.get("/api/rkap/input/office?company_id=%d&year=2026" % mda).get_json()["rows"]
codes = [r["code"] for r in g]
check("LEAVES", all(x.startswith("6") for x in codes) and codes, "only 6000 cost accounts (%d)" % len(codes))
sal, dep = acc.get("6100"), acc.get("6500")
r = c.put("/api/rkap/input/office?plan_year=2027", json={"company_id": mda, "rows": [
    {"account_id": sal, "months": [100e6] * 12}, {"account_id": dep, "months": [10e6] * 12}]})
b = {x["code"]: x for x in c.get("/api/budgets?company_id=%d&year=2027" % mda).get_json()["rows"]}
check("BUDGET", r.status_code == 200 and b["6100"]["total"] == 1200e6 and b["6100"]["weeks"][0] == [100e6, 0, 0, 0]
      and b["6100"]["project_id"] is None, "saved into the 2027 Budget Center, week 1, company level")
check("FOREIGN", c.put("/api/rkap/input/office?plan_year=2027", json={"company_id": mda, "rows": [
    {"account_id": acc["1100"] if "1100" in acc else 1, "months": [1] * 12}]}).status_code == 400, "a non-6000 account is refused")
# an unchanged month keeps its weeks
conn.execute("UPDATE budgets SET amount=60e6 WHERE company_id=? AND account_id=? AND year=2027 AND month=3 AND week=1", (mda, sal))
conn.execute("UPDATE budgets SET amount=40e6 WHERE company_id=? AND account_id=? AND year=2027 AND month=3 AND week=2", (mda, sal))
conn.commit()
c.put("/api/rkap/input/office?plan_year=2027", json={"company_id": mda, "rows": [{"account_id": sal, "months": [100e6] * 12}]})
w = c.get("/api/budgets?company_id=%d&year=2027" % mda).get_json()["rows"]
check("KEEPWEEKS", next(x for x in w if x["code"] == "6100")["weeks"][2] == [60e6, 40e6, 0, 0], "a month whose total is unchanged keeps its week split")

print("=== input: the investment program ===")
inv = c.post("/api/investments", json={"company_id": mda, "name": "RKAP inv", "category": "rnd", "committed_amount": 900e6})
iid = (inv.get_json() or {}).get("id")
if not iid:
    iid = conn.execute("INSERT INTO investments (company_id, name, committed_amount) VALUES (?,?,?)", (mda, "RKAP inv", 900e6)).lastrowid
    conn.commit()
r = c.put("/api/rkap/input/investments?plan_year=2027", json={"rows": [{"investment_id": iid, "months": [0, 0, 300e6] + [0] * 9}]})
cm = c.get("/api/investments/%d/commitments" % iid).get_json()["commitments"]
check("COMMIT", r.status_code == 200 and [(x["year"], x["month"], x["week"], x["amount"]) for x in cm if x["year"] == 2027] == [(2027, 3, 1, 300e6)],
      "saved into the Investment Center's 2027 schedule (what The Oracle reads)")

print("=== the chain ===")
R = c.get("/api/rkap?company_id=all&year=2026").get_json()
C = R["chain"]
check("PHASE1", C["phase1"] == base_p1 + 1200e6, "the offices' 6000 budgets, depreciation left out (Rp 1.2 B salaries; the Rp 120 jt depreciation is not counted)")
check("PHASE2", C["phase2"] >= 300e6 and C["base"] == round(C["phase1"] + C["phase2"], 2), "Phase 1 + Phase 2")
check("NCT", abs(C["nct"] - C["base"] / 0.8) < 0.05 and abs(C["bns"] - C["nct"] * 0.2) < 0.05, "Phase 1 + 2 = 80%, BNS = 20% of NCT")
check("GROSS", abs(C["net"] - C["nct"] / (1 - C["cogs_pct"] / 100)) < 0.05 and abs(C["gross"] - C["net"] / (1 - C["cuts_pct"] / 100)) < 0.05,
      "NCT + COGS = net (SP2D); net + cuts = gross (KOTOR)")
check("DIVS", abs(sum(d["target_gross"] for d in R["divisions"]) - C["gross"]) < 1 and len(R["divisions"]) == 3,
      "the gross is split over DIV STRACOM / DIV INFRA / Other DIV")

print("=== against the 2027 projects ===")
prj = conn.execute("SELECT id FROM projects WHERE company_id=? AND type_id IS NULL LIMIT 1", (mda,)).fetchone()[0]
rev = conn.execute("SELECT id FROM accounts WHERE company_id=? AND type='revenue' ORDER BY code DESC LIMIT 1", (mda,)).fetchone()[0]
c.put("/api/budgets", json={"company_id": mda, "year": 2027, "rows": [{"account_id": rev, "project_id": prj, "amounts": [50e6] * 12}]})
R = c.get("/api/rkap?company_id=all&year=2026").get_json()
last = R["divisions"][-1]
check("PROJECTS", any(p["project_id"] == prj and p["nct"] == 600e6 for p in last["projects"]) and last["planned_nct"] >= 600e6,
      "an unassigned project's 2027 budget counts for the last division")
check("GAP", abs(R["planned"]["gap"] - (R["chain"]["nct"] - R["planned"]["nct"])) < 0.05, "the gap = required NCT - planned NCT")

print("=== the BOD settings ===")
bad = c.put("/api/rkap/settings?plan_year=2027", json={"bns_pct": 20, "cuts_pct": 11, "divisions": [{"name": "A", "share": 50}, {"name": "B", "share": 30}]})
check("SHARES", bad.status_code == 400, "division shares must add up to 100%")
check("RANGE", c.put("/api/rkap/settings?plan_year=2027", json={"bns_pct": 120, "divisions": [{"name": "A", "share": 100}]}).status_code == 400,
      "a BNS above 90% is refused")
s = R["settings"]
s.update(bns_pct=25, cogs_pct=40)
r = c.put("/api/rkap/settings?plan_year=2027", json=s)
R2 = c.get("/api/rkap?company_id=all&year=2026").get_json()
check("SAVED", r.status_code == 200 and abs(R2["chain"]["nct"] - R2["chain"]["base"] / 0.75) < 0.05 and R2["chain"]["cogs_pct"] == 40
      and R2["chain"]["base_pct"] == 75, "BNS 25% -> the base is 75% of NCT; COGS set by hand")
check("PERYEAR", c.get("/api/rkap?company_id=all&year=2027").get_json()["settings"]["bns_pct"] == 20, "settings are kept per plan year")
viewer = server.app.test_client()
check("WRITE", viewer.put("/api/rkap/settings?plan_year=2027", json=s).status_code in (401, 403), "only a signed-in finance user may change the plan")

print("=== divisions can be added and deleted ===")
s4 = dict(s, bns_pct=20, divisions=[dict(d, share=25) for d in s["divisions"]] + [{"key": "new1", "name": "DIV DIGITAL", "share": 25, "sectors": []}])
r = c.put("/api/rkap/settings?plan_year=2027", json=s4)
R4 = c.get("/api/rkap?company_id=all&year=2026").get_json()
check("ADDDIV", r.status_code == 200 and [d["name"] for d in R4["divisions"]][-1] == "DIV DIGITAL" and len(R4["divisions"]) == 4
      and abs(sum(d["target_gross"] for d in R4["divisions"]) - R4["chain"]["gross"]) < 1, "a fourth division takes its share of the gross")
s2 = dict(s, bns_pct=20, divisions=[dict(R4["settings"]["divisions"][0], share=60), dict(R4["settings"]["divisions"][3], share=40)])
c.put("/api/rkap/settings?plan_year=2027", json=s2)
R2d = c.get("/api/rkap?company_id=all&year=2026").get_json()
check("DELDIV", [d["name"] for d in R2d["divisions"]] == [R4["divisions"][0]["name"], "DIV DIGITAL"]
      and any(p["project_id"] == prj for p in R2d["divisions"][-1]["projects"]), "deleted divisions are gone; unassigned projects move to the new last one")
dup = c.put("/api/rkap/settings?plan_year=2027", json=dict(s2, divisions=[{"key": "k", "name": "A", "share": 50}, {"key": "k", "name": "B", "share": 50}]))
check("DUPKEY", dup.status_code == 200 and len({d["key"] for d in dup.get_json()["settings"]["divisions"]}) == 2, "two divisions never share a key")
check("MAXDIV", c.put("/api/rkap/settings?plan_year=2027", json=dict(s2, divisions=[{"name": "D%d" % i, "share": 100 / 13} for i in range(13)])).status_code == 400,
      "at most 12 divisions")

print("=== the opening picture ===")
pic = c.get("/api/rkap/picture")
check("PICDEF", pic.status_code == 302 and pic.headers["Location"].endswith("/static/assets/art/sbu-observatory.webp"), "the Observatory until one is chosen")
check("PICART", c.put("/api/rkap/picture", json={"art": "inv-keep"}).status_code == 200
      and c.get("/api/rkap/picture").headers["Location"].endswith("inv-keep.webp"), "a painted scene can be chosen")
check("PICBAD", c.put("/api/rkap/picture", json={"art": "../../server"}).status_code == 400, "only a painted scene that exists")
import io as _io
def _png(w, h):   # a PNG header: signature + IHDR with the size
    return b"\x89PNG\r\n\x1a\n" + b"\0\0\0\rIHDR" + w.to_bytes(4, "big") + h.to_bytes(4, "big") + b"\x08\x02\0\0\0" + b"\0" * 40


small = c.post("/api/rkap/picture", data={"file": (_io.BytesIO(_png(1920, 1080)), "p.png")}, content_type="multipart/form-data")
check("PIC2K", small.status_code == 400 and "2560 x 1440" in small.get_json()["error"], "a picture under 2K (1920 x 1080) is refused")
check("PICTALL", c.post("/api/rkap/picture", data={"file": (_io.BytesIO(_png(2560, 1000)), "p.png")}, content_type="multipart/form-data").status_code == 400,
      "both sides must reach the standard")
check("PICOPT", c.get("/api/rkap/picture/options").get_json()["min"] == [2560, 1440], "the standard is told to the page")
png = _png(2560, 1440)
up =c.post("/api/rkap/picture", data={"file": (_io.BytesIO(png), "p.png")}, content_type="multipart/form-data")
g2 = c.get("/api/rkap/picture")
check("PICUP", up.status_code == 200 and g2.status_code == 200 and g2.data == png and c.get("/api/rkap/picture/options").get_json()["uploaded"],
      "an uploaded picture is shown instead")
svg = c.post("/api/rkap/picture", data={"file": (_io.BytesIO(b"<svg onload=alert(1)>"), "x.svg")}, content_type="multipart/form-data")
check("PICSVG", svg.status_code == 400, "an SVG / HTML file is refused")
c.put("/api/rkap/picture", json={})
check("PICRESET", c.get("/api/rkap/picture").status_code == 302 and not c.get("/api/rkap/picture/options").get_json()["uploaded"], "back to the default")
check("PICWRITE", viewer.put("/api/rkap/picture", json={"art": "inv-keep"}).status_code in (401, 403), "only finance may change it")

print("=== the SBU funding mechanism ===")
c.put("/api/rkap/settings?plan_year=2027", json=dict(s2, bns_pct=20, cogs_pct=40, divisions=[{"key": "a", "name": "A", "share": 100}]))
sa = conn.execute("INSERT INTO products (company_id, code, name) VALUES (?,?,?)", (mda, "SBU-A", "SBU Alpha")).lastrowid
sb = conn.execute("INSERT INTO products (company_id, code, name) VALUES (?,?,?)", (mda, "SBU-B", "SBU Beta")).lastrowid
conn.commit()
g = c.get("/api/rkap/input/sbu?company_id=all&plan_year=2027").get_json()["rows"]
check("SBULIST", {sa, sb} <= {x["id"] for x in g} and all(x["mode"] == "off" for x in g if x["id"] in (sa, sb))
      and all("forecast" in x for x in g), "every SBU in scope, out of the RKAP until chosen, with its forecast")
R0 = c.get("/api/rkap?company_id=all&year=2026").get_json()["chain"]
r = c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [
    {"product_id": sa, "mode": "fund", "months": [50e6] * 12},          # funds the RKAP: Rp 600 jt
    {"product_id": sb, "mode": "funded", "months": [0] * 6 + [40e6] * 6}]})  # funded by it: Rp 240 jt
C = c.get("/api/rkap?company_id=all&year=2026").get_json()["chain"]
check("FUNDED", r.status_code == 200 and C["sbu_funded"] == 240e6 and abs(C["base"] - (R0["base"] + 240e6)) < 0.05
      and C["months_p3"][6] == 40e6, "an SBU funded by the RKAP adds its need to Phase 1 + 2")
check("FUNDS", C["sbu_contrib"] == 600e6 and abs(C["nct_total"] - C["base"] / 0.8) < 0.05
      and abs(C["nct"] - (C["nct_total"] - 600e6)) < 0.05, "an SBU that funds the RKAP takes its part off the NCT the projects must bring")
check("FUNDGROSS", abs(C["gross"] - C["nct"] / 0.6 / (1 - C["cuts_pct"] / 100)) < 0.1, "net and gross follow the projects' NCT")
r = c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [{"product_id": sa, "mode": "fund", "months": [1e15] * 12}]})
C = c.get("/api/rkap?company_id=all&year=2026").get_json()["chain"]
check("FUNDCAP", C["nct"] == 0 and C["sbu_used"] == C["nct_total"], "SBUs bringing more than needed: the projects owe nothing, never below zero")
check("SBUBAD", c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [{"product_id": sa, "mode": "x", "months": [0] * 12}]}).status_code == 400
      and c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [{"product_id": sa, "mode": "fund", "months": [-1] * 12}]}).status_code == 400
      and c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [{"product_id": 99999, "mode": "fund", "months": [0] * 12}]}).status_code == 400,
      "unknown mode, negative months or an SBU outside the scope are refused")
check("SBUYEAR", all(x["mode"] == "off" for x in c.get("/api/rkap/input/sbu?company_id=all&plan_year=2028").get_json()["rows"]), "kept per plan year")
check("SBUWRITE", viewer.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": []}).status_code in (401, 403), "only finance may change it")
c.put("/api/rkap/input/sbu?plan_year=2027", json={"rows": [{"product_id": sa, "mode": "off", "months": [0] * 12}, {"product_id": sb, "mode": "off", "months": [0] * 12}]})
check("SBUOFF", c.get("/api/rkap?company_id=all&year=2026").get_json()["chain"]["base"] == R0["base"], "back out of the RKAP: the chain is as before")

print("=== the page ===")
check("HEAD", "MANAGEMENT KEYS" not in open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read().split("async function pageRkap")[1].split("async function rkInput")[0]
      and "<h2>RKAP ${PY}</h2>" in open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read(), "the title is just RKAP 2027")
js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
html = open(os.path.join(ERP, "static", "app.html"), encoding="utf-8").read()
check("NAV", html.index('data-route="oracle"') < html.index('data-route="rkap"') < html.index('data-sec="detail"')
      and "rkap: pageRkap" in js and '"rkap"' in open(os.path.join(ERP, "server.py"), encoding="utf-8").read(),
      "RKAP sits right under The Oracle, and can be granted in the menu rights")
check("TABS", "async function rkInput(" in js and "function rkOverview(" in js, "an Input section and the RKAP section")
check("VERSION", "Version 1.12c" in open(os.path.join(ERP, "static", "login.html"), encoding="utf-8").read(), "version 1.12c")
conn.close()

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
