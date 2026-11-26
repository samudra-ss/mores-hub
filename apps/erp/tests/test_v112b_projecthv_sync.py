"""v1.12b round 5: Project HV in step with Project Details, and its composition
picker.

What must not drift:
  * the contract table lists every project Project Details lists (figures or
    not), in the same sectors, with the contract value exactly as set on the
    project - never a stand-in from the revenue budget;
  * per sector, its revenue / cost / gross profit equal Project Details' sector
    cards (both read /api/projects/performance per project);
  * the composition (chosen sectors and/or hand-picked projects) narrows every
    figure on the page, and is kept per browser.

    python apps/erp/tests/test_v112b_projecthv_sync.py
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ERP = os.path.dirname(HERE)
sys.path.insert(0, ERP)
os.environ["MORES_HV_DATA_DIR"] = tempfile.mkdtemp(prefix="v112b5_")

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


js = open(os.path.join(ERP, "static", "app.js"), encoding="utf-8").read()
tbl = js[js.index("function phContractTable(rows, types)"):js.index("\n}\n", js.index("function phContractTable(rows, types)"))]
hv = js[js.index("async function pageProjectHV(el)"):js.index("async function renderAnalysis()", js.index("async function pageProjectHV(el)"))]

print("=== the contract table follows Project Details ===")
check("CONTRACT", "const val = r => r.contract_value || 0;" in tbl and "budget_revenue" not in tbl,
      "the contract value is the project's own - no revenue-budget stand-in")
check("ALL-PRJ", "const list = rows.slice()" in tbl and "rows.filter(r => val(r) || r.revenue || r.expense)" not in tbl,
      "every project in the scope is listed, like Project Details")
check("SAME-SRC", "api(`/api/projects/performance?${scopeQS()}`)" in hv and "api(`/api/projects?company_id=${state.companyId}`)" in hv
      and "phSectorGroups(list, types)" in tbl, "same sources and the same sector groups as Project Details")

c = server.app.test_client()
assert c.post("/api/login", json={"username": "admin", "password": "MoresMores2018"}).status_code == 200
perf = {r["project_id"]: r for r in c.get("/api/projects/performance?company_id=all&year=2026").get_json()["rows"]}
mismatch = 0
for p in c.get("/api/projects?company_id=all").get_json():
    m = c.get("/api/projects/%d/monthly?year=2026" % p["id"]).get_json()
    f = perf.get(p["id"], {"revenue": 0, "expense": 0})
    if abs(sum(x["revenue"] for x in m) - f["revenue"]) > 1 or abs(sum(x["expense"] for x in m) - f["expense"]) > 1:
        mismatch += 1
check("FIGURES", mismatch == 0, "each project's revenue and cost equal its own Project Details screen")

print("=== the composition ===")
check("PICK", "function phPickGet()" in js and '"erp.phPick"' in js and "phPickBar(allRows, types, pick, rows)" in hv,
      "a composition bar: sectors (several allowed) and hand-picked projects, kept per browser")
check("NARROW", "rows.splice(0, rows.length, ...allRows.filter(" in hv and hv.index("rows.splice(") < hv.index("const active = rows.filter("),
      "the choice narrows every figure on the page (KPIs, tables, charts)")

print("\n%d passed, %d failed" % (ok, fail))
sys.exit(1 if fail else 0)
