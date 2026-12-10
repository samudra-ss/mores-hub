"""SAK EP Harmony (v1.13) - the books turned into the SAK Entitas Privat set.

SAK EP (IAI, effective 1 Jan 2025, replaces SAK ETAP) is IFRS for SMEs 2015
with Indonesian changes. Paragraph references are in [brackets].

Per entity (each company, or the group consolidated with intercompany accounts
left out) and per year, with the year before as the comparative [3.14]:

  1. Laporan Posisi Keuangan       current / non-current [4.2, 4.4-4.8]
  2. Laporan Laba Rugi dan PKL      expenses by function [5.5, 5.11]
  3. Laporan Perubahan Ekuitas      [6.3]; the simplified statement is noted when allowed [3.18]
  4. Laporan Arus Kas               indirect method, from the movement of every line [7.7]
  5. Catatan atas Laporan Keuangan  general info, compliance, policies, a note per line [Bab 8]

Every account of the chart is placed on one SAK EP line. A rule suggests the
line from the account's type, code and name; the accountant confirms it (or
picks another) in the Mapping tab. Confirmed lines are stored in app_settings
'sakep_map' (the chart is the same code list in every company).

The harmonization check runs the SAK EP checklist [B.8] against the ledger and
gives each entity a progression score.
"""
import json
import re

from reports import SIGN, account_balances

# ---------------------------------------------------------------- the SAK EP lines
# key, statement, section, Indonesian label, English label, cash-flow class
#   statement: bs = posisi keuangan, pl = laba rugi
#   section:   ca / nca = current / non-current asset, cl / ncl = liabilities, eq = equity,
#              rev / exp for the P&L
#   cf: cash | op (working capital) | inv | fin | eq (equity, handled apart)
LINES = [
    ("kas", "bs", "ca", "Kas dan setara kas", "Cash and cash equivalents", "cash"),
    ("piutang", "bs", "ca", "Piutang usaha dan piutang lain", "Trade and other receivables", "op"),
    ("piutang_rp", "bs", "ca", "Piutang pihak berelasi", "Receivables from related parties", "inv"),
    ("persediaan", "bs", "ca", "Persediaan", "Inventories", "op"),
    ("pajak_dimuka", "bs", "ca", "Aset pajak kini (pajak dibayar dimuka)", "Current tax assets", "op"),
    ("dimuka", "bs", "ca", "Biaya dibayar dimuka dan aset lancar lain", "Prepayments and other current assets", "op"),
    ("investasi", "bs", "nca", "Investasi pada entitas asosiasi / ventura bersama", "Investments in associates / joint ventures", "inv"),
    ("properti_inv", "bs", "nca", "Properti investasi", "Investment property", "inv"),
    ("aset_tetap", "bs", "nca", "Aset tetap", "Property, plant and equipment", "inv"),
    ("takberwujud", "bs", "nca", "Aset takberwujud", "Intangible assets", "inv"),
    ("pajak_tangguhan_aset", "bs", "nca", "Aset pajak tangguhan", "Deferred tax assets", "op"),
    ("utang_usaha", "bs", "cl", "Utang usaha dan utang lain", "Trade and other payables", "op"),
    ("utang_rp", "bs", "cl", "Utang pihak berelasi", "Payables to related parties", "fin"),
    ("pinjaman_pendek", "bs", "cl", "Pinjaman jangka pendek", "Short-term borrowings", "fin"),
    ("utang_pajak", "bs", "cl", "Liabilitas pajak kini (utang pajak)", "Current tax liabilities", "op"),
    ("akrual", "bs", "cl", "Beban akrual dan pendapatan diterima dimuka", "Accruals and deferred income", "op"),
    ("provisi_pendek", "bs", "cl", "Provisi jangka pendek", "Current provisions", "op"),
    ("pinjaman_panjang", "bs", "ncl", "Pinjaman jangka panjang", "Long-term borrowings", "fin"),
    ("imbalan_kerja", "bs", "ncl", "Liabilitas imbalan kerja", "Employee benefit liabilities", "op"),
    ("provisi_panjang", "bs", "ncl", "Provisi jangka panjang", "Non-current provisions", "op"),
    ("pajak_tangguhan_liab", "bs", "ncl", "Liabilitas pajak tangguhan", "Deferred tax liabilities", "op"),
    ("modal", "bs", "eq", "Modal saham", "Share capital", "eq"),
    ("tambahan_modal", "bs", "eq", "Tambahan modal disetor", "Additional paid-in capital", "eq"),
    ("saldo_laba", "bs", "eq", "Saldo laba", "Retained earnings", "eq"),
    ("oci", "bs", "eq", "Penghasilan komprehensif lain", "Other comprehensive income", "eq"),
    ("knp", "bs", "eq", "Kepentingan nonpengendali", "Non-controlling interests", "eq"),
    # consolidation only: what the intercompany accounts leave after elimination [9.15]
    ("ic_selisih", "bs", "ca", "Selisih antar-perusahaan belum tereliminasi", "Unmatched intercompany balance", "inv"),
    ("pendapatan", "pl", "rev", "Pendapatan", "Revenue", ""),
    ("bpp", "pl", "exp", "Beban pokok pendapatan", "Cost of revenue", ""),
    ("penghasilan_lain", "pl", "rev", "Penghasilan lain", "Other income", ""),
    ("beban_penjualan", "pl", "exp", "Beban penjualan", "Selling expenses", ""),
    ("beban_umum", "pl", "exp", "Beban umum dan administrasi", "General and administrative expenses", ""),
    ("beban_lain", "pl", "exp", "Beban lain", "Other expenses", ""),
    ("biaya_keuangan", "pl", "exp", "Biaya keuangan", "Finance costs", ""),
    ("bagian_asosiasi", "pl", "rev", "Bagian laba entitas asosiasi", "Share of profit of associates", ""),
    ("pajak_penghasilan", "pl", "exp", "Beban pajak penghasilan", "Income tax expense", ""),
]
LINE = {k: {"key": k, "statement": s, "section": sec, "id": i, "en": e, "cf": cf}
        for k, s, sec, i, e, cf in LINES}
SECTION_TYPE = {"ca": "asset", "nca": "asset", "cl": "liability", "ncl": "liability", "eq": "equity",
                "rev": "revenue", "exp": "expense"}
# a revenue account may sit on an income line and an expense on a cost line;
# contra accounts (accumulated depreciation) keep their natural sign
SECTIONS_BS = [("ca", "Aset Lancar", "Current assets"), ("nca", "Aset Tidak Lancar", "Non-current assets"),
               ("cl", "Liabilitas Jangka Pendek", "Current liabilities"),
               ("ncl", "Liabilitas Jangka Panjang", "Non-current liabilities"), ("eq", "Ekuitas", "Equity")]

_has = lambda name, *words: any(w in name for w in words)


def suggest(code, name, typ, is_ic=False):
    """The SAK EP line an account belongs on, from its type, code and name."""
    n = (name or "").lower()
    c = re.sub(r"\D", "", code or "")
    p2 = c[:2]
    if typ == "asset":
        if is_ic:
            return "piutang_rp"
        if _has(n, "deferred tax", "pajak tangguhan"):
            return "pajak_tangguhan_aset"
        if _has(n, "prepaid", "dibayar dimuka", "uang muka", "advance"):
            return "dimuka"
        if _has(n, "tax", "pajak", "pph", "ppn"):
            return "pajak_dimuka"
        if _has(n, "inventor", "persediaan", "wip"):
            return "persediaan"
        if _has(n, "related", "berelasi", "intercompany"):
            return "piutang_rp"
        if _has(n, "receivable", "piutang", "unbilled", "tagihan", "retensi", "retention"):
            return "piutang"
        if _has(n, "intangible", "takberwujud", "software licen", "goodwill"):
            return "takberwujud"
        if _has(n, "investment property", "properti investasi"):
            return "properti_inv"
        if _has(n, "investment in", "investasi pada", "associate", "asosiasi", "joint venture", "ventura"):
            return "investasi"
        if _has(n, "fixed asset", "aset tetap", "depreciation", "penyusutan", "equipment", "vehicle", "kendaraan", "building"):
            return "aset_tetap"
        return {"11": "kas", "12": "piutang", "13": "persediaan", "14": "dimuka", "15": "aset_tetap",
                "16": "aset_tetap", "17": "takberwujud", "18": "pajak_tangguhan_aset", "19": "piutang_rp"}.get(p2, "dimuka")
    if typ == "liability":
        if is_ic or _has(n, "related", "berelasi", "intercompany", "director", "direktur", "shareholder", "pemegang saham"):
            return "utang_rp"
        if _has(n, "deferred tax", "pajak tangguhan"):
            return "pajak_tangguhan_liab"
        if _has(n, "tax", "pajak", "pph", "ppn"):
            return "utang_pajak"
        if _has(n, "accrued", "akrual", "unearned", "diterima dimuka", "deferred revenue"):
            return "akrual"
        if _has(n, "employee benefit", "imbalan kerja", "pension", "pesangon", "severance"):
            return "imbalan_kerja"
        if _has(n, "provision", "provisi"):
            return "provisi_pendek"
        if _has(n, "bank loan", "long-term", "jangka panjang"):
            return "pinjaman_panjang"
        if _has(n, "loan", "pinjaman", "borrowing"):
            return "pinjaman_pendek"
        if _has(n, "payable", "utang usaha", "hutang"):
            return "utang_usaha"
        return {"21": "utang_usaha", "22": "akrual", "23": "utang_pajak", "24": "pinjaman_pendek", "25": "pinjaman_panjang",
                "26": "imbalan_kerja", "27": "pajak_tangguhan_liab", "29": "utang_rp"}.get(p2, "utang_usaha")
    if typ == "equity":
        if _has(n, "non-controlling", "nonpengendali", "minority"):
            return "knp"
        if _has(n, "additional paid", "tambahan modal", "agio", "premium"):
            return "tambahan_modal"
        if _has(n, "revaluation", "revaluasi", "comprehensive", "komprehensif", "oci", "actuarial", "aktuarial"):
            return "oci"
        if _has(n, "capital", "modal", "share"):
            return "modal"
        return "saldo_laba"
    if typ == "revenue":
        if _has(n, "other", "others", "lain", "interest income", "bunga", "gain", "keuntungan"):
            return "penghasilan_lain"
        if _has(n, "associate", "asosiasi"):
            return "bagian_asosiasi"
        return "pendapatan"
    # expense
    if _has(n, "income tax", "pajak penghasilan", "tax expense", "beban pajak") or c[:1] == "8":
        return "pajak_penghasilan"
    if _has(n, "interest", "bunga", "finance cost", "biaya keuangan", "borrowing"):
        return "biaya_keuangan"
    if c[:1] == "5" or _has(n, "cogs", "cost of goods", "cost of revenue", "beban pokok"):
        return "bpp"
    if _has(n, "marketing", "promotion", "promosi", "selling", "penjualan", "advertis"):
        return "beban_penjualan"
    if c[:1] == "7" or _has(n, "csr", "miscellaneous", "lain-lain", "loss", "kerugian", "penalt", "denda"):
        return "beban_lain"
    return "beban_umum"


# expenses by nature, for the disclosure a by-function P&L needs [5.11(b)]
def nature(code, name):
    n = (name or "").lower()
    if _has(n, "depreciation", "penyusutan", "amortis"):
        return "depreciation"
    if _has(n, "salar", "gaji", "labor", "labour", "consultant fee", "wage", "upah", "benefit", "tunjangan",
            "bonus", "thr", "medical", "bpjs", "honor"):
        return "employee"
    return ""


# ---------------------------------------------------------------- settings
def _get(conn, key, default):
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (key,)).fetchone()
    if not row or not row[0]:
        return default
    try:
        return json.loads(row[0])
    except ValueError:
        return default


def _put(conn, key, value):
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (key, json.dumps(value)))


def confirmed_map(conn):
    return _get(conn, "sakep_map", {})


INFO_FIELDS = ("legal_form", "domicile", "activities", "parent", "established", "authorised_date", "authorised_by",
               "judgements", "estimates", "commitments", "subsequent_events", "kmp_compensation", "going_concern",
               "compliance", "first_year", "transition_note")
INFO_REQUIRED = ("legal_form", "domicile", "activities", "authorised_date", "authorised_by", "going_concern", "compliance")


def entity_info(conn, cid):
    d = _get(conn, "sakep_info:%s" % cid, {})
    return {k: d.get(k, "") for k in INFO_FIELDS}


def save_info(conn, cid, d):
    clean = {k: (str(d.get(k)) if d.get(k) not in (None, False) else "") for k in INFO_FIELDS}
    clean["compliance"] = "1" if d.get("compliance") in (True, 1, "1", "true", "on") else ""
    clean["going_concern"] = "1" if d.get("going_concern") in (True, 1, "1", "true", "on") else ""
    _put(conn, "sakep_info:%s" % cid, clean)
    return clean


def accounts(conn, company_ids):
    """Every account in scope (by code), its suggested and confirmed line, and how
    many posted lines it carries."""
    ph = ",".join("?" * len(company_ids))
    rows = conn.execute(
        "SELECT a.code, MIN(a.name) AS name, MIN(a.type) AS type, MAX(a.is_intercompany) AS is_ic,"
        " (SELECT COUNT(*) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        "   JOIN accounts a2 ON a2.id = jl.account_id"
        "   WHERE a2.code = a.code AND je.status = 'posted' AND a2.company_id IN (%s)) AS n"
        " FROM accounts a WHERE a.company_id IN (%s) GROUP BY a.code ORDER BY a.code" % (ph, ph),
        list(company_ids) * 2).fetchall()
    conf = confirmed_map(conn)
    out = []
    for r in rows:
        sug = suggest(r["code"], r["name"], r["type"], bool(r["is_ic"]))
        line = conf.get(r["code"]) if conf.get(r["code"]) in LINE else None
        out.append({"code": r["code"], "name": r["name"], "type": r["type"], "is_ic": bool(r["is_ic"]),
                    "lines": r["n"], "suggested": sug, "confirmed": line, "line": line or sug,
                    "nature": nature(r["code"], r["name"]) if r["type"] == "expense" else "",
                    "type_ok": SECTION_TYPE[LINE[line or sug]["section"]] == r["type"]})
    return out


def set_mapping(conn, items):
    """items: {code: line_key or None (back to the suggestion)}."""
    conf = confirmed_map(conn)
    for code, key in (items or {}).items():
        if key in (None, ""):
            conf.pop(code, None)
        elif key not in LINE:
            raise ValueError("Unknown SAK EP line: %s" % key)
        else:
            conf[code] = key
    _put(conn, "sakep_map", conf)
    return conf


# ---------------------------------------------------------------- the statements
def _amounts(conn, company_ids, amap, date_from, date_to, types):
    """{line: {total, accounts: [{code, name, amount}]}} - amounts by the LINE's side
    (assets debit-positive, liabilities / equity / income credit-positive,
    expenses debit-positive)."""
    out = {}
    for r in account_balances(conn, company_ids, date_from, date_to, only_types=types):
        a = amap.get(r["code"])
        key = a["line"] if a else suggest(r["code"], r["name"], r["type"])
        line_type = SECTION_TYPE[LINE[key]["section"]]
        amt = SIGN[line_type] * (r["debit"] - r["credit"])
        if abs(amt) < 0.005:
            continue
        b = out.setdefault(key, {"total": 0.0, "accounts": []})
        b["total"] += amt
        b["accounts"].append({"code": r["code"], "name": r["name"], "amount": round(amt, 2)})
    for b in out.values():
        b["total"] = round(b["total"], 2)
    return out


def _ic_residual(conn, company_ids, end):
    ph = ",".join("?" * len(company_ids))
    return round(conn.execute(
        "SELECT COALESCE(SUM(jl.debit - jl.credit), 0) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        " JOIN accounts a ON a.id = jl.account_id WHERE je.status = 'posted' AND a.is_intercompany = 1"
        " AND je.company_id IN (%s) AND je.date <= ?" % ph, list(company_ids) + [end]).fetchone()[0] or 0, 2)


def _year(conn, company_ids, amap, y):
    end = "%d-12-31" % y
    bs = _amounts(conn, company_ids, amap, None, end, ["asset", "liability", "equity"])
    if len(company_ids) > 1:
        # the group: intercompany accounts are eliminated; what they do not net
        # to stays visible as its own line instead of unbalancing the statement
        ic = _ic_residual(conn, company_ids, end)
        if abs(ic) >= 0.005:
            bs["ic_selisih"] = {"total": ic, "accounts": [{"code": "", "name": "Saldo akun antar-perusahaan yang tidak saling menghapus", "amount": ic}]}
    pl = _amounts(conn, company_ids, amap, "%d-01-01" % y, end, ["revenue", "expense"])
    life = _amounts(conn, company_ids, amap, None, end, ["revenue", "expense"])
    life_profit = sum(v["total"] for k, v in life.items() if LINE[k]["section"] == "rev") \
        - sum(v["total"] for k, v in life.items() if LINE[k]["section"] == "exp")
    # the profit of every year not closed to 3200 yet sits in Saldo laba [4.2]
    sl = bs.setdefault("saldo_laba", {"total": 0.0, "accounts": []})
    sl["accounts"].append({"code": "", "name": "Laba belum ditutup ke saldo laba (laba sampai %s)" % end,
                           "amount": round(life_profit, 2), "computed": True})
    sl["total"] = round(sl["total"] + life_profit, 2)
    T = lambda d, k: d.get(k, {}).get("total", 0.0)
    rev = T(pl, "pendapatan")
    gross = rev - T(pl, "bpp")
    before_tax = gross + T(pl, "penghasilan_lain") - T(pl, "beban_penjualan") - T(pl, "beban_umum") \
        - T(pl, "beban_lain") - T(pl, "biaya_keuangan") + T(pl, "bagian_asosiasi")
    profit = before_tax - T(pl, "pajak_penghasilan")
    sec = {s: round(sum(T(bs, k) for k in LINE if LINE[k]["section"] == s), 2) for s, _, _ in SECTIONS_BS}
    # nature disclosure [5.11(b)]
    nat = {"depreciation": 0.0, "employee": 0.0}
    for k, v in pl.items():
        if LINE[k]["section"] != "exp":
            continue
        for a in v["accounts"]:
            n_ = (amap.get(a["code"]) or {}).get("nature") or nature(a["code"], a["name"])
            if n_ in nat:
                nat[n_] += a["amount"]
    return {"year": y, "bs": bs, "pl": pl, "sections": sec,
            "total_assets": round(sec["ca"] + sec["nca"], 2), "total_liabilities": round(sec["cl"] + sec["ncl"], 2),
            "total_equity": sec["eq"], "gross_profit": round(gross, 2), "profit_before_tax": round(before_tax, 2),
            "profit": round(profit, 2), "revenue": round(rev, 2), "oci": 0.0,
            "nature": {k: round(v, 2) for k, v in nat.items()}}


def _cash_flow(cur, prev):
    """Indirect method from the movement of every balance-sheet line [7.7-7.8]."""
    T = lambda d, k: d["bs"].get(k, {}).get("total", 0.0)
    dep = cur["nature"]["depreciation"]
    op_items, inv_items, fin_items = [], [], []
    for k, L in LINE.items():
        if L["statement"] != "bs" or L["cf"] in ("cash", "eq"):
            continue
        delta = T(cur, k) - T(prev, k)
        if abs(delta) < 0.005:
            continue
        is_asset = SECTION_TYPE[L["section"]] == "asset"
        flow = -delta if is_asset else delta
        if k in ("aset_tetap", "takberwujud"):
            flow -= dep if k == "aset_tetap" else 0
        item = {"key": k, "label": L["id"], "label_en": L["en"], "amount": round(flow, 2)}
        (op_items if L["cf"] == "op" else inv_items if L["cf"] == "inv" else fin_items).append(item)
    if dep and not any(i["key"] == "aset_tetap" for i in inv_items):
        inv_items.append({"key": "aset_tetap", "label": LINE["aset_tetap"]["id"], "label_en": LINE["aset_tetap"]["en"], "amount": round(-dep, 2)})
    for k in ("modal", "tambahan_modal", "oci", "knp"):
        delta = T(cur, k) - T(prev, k)
        if abs(delta) >= 0.005:
            fin_items.append({"key": k, "label": LINE[k]["id"], "label_en": LINE[k]["en"], "amount": round(delta, 2)})
    other_sl = T(cur, "saldo_laba") - T(prev, "saldo_laba") - cur["profit"]
    if abs(other_sl) >= 0.005:
        fin_items.append({"key": "dividen", "label": "Dividen dibayar / perubahan saldo laba lain",
                          "label_en": "Dividends paid / other retained earnings movements", "amount": round(other_sl, 2)})
    op = cur["profit"] + dep + sum(i["amount"] for i in op_items)
    inv = sum(i["amount"] for i in inv_items)
    fin = sum(i["amount"] for i in fin_items)
    opening, closing = T(prev, "kas"), T(cur, "kas")
    net = op + inv + fin
    return {"profit": cur["profit"], "depreciation": round(dep, 2), "operating_items": op_items,
            "operating": round(op, 2), "investing_items": inv_items, "investing": round(inv, 2),
            "financing_items": fin_items, "financing": round(fin, 2), "net_change": round(net, 2),
            "opening_cash": round(opening, 2), "closing_cash": round(closing, 2),
            "difference": round(closing - opening - net, 2)}


def _equity(cur, prev):
    """Changes in equity per column [6.3]."""
    cols = ["modal", "tambahan_modal", "saldo_laba", "oci", "knp"]
    T = lambda d, k: d["bs"].get(k, {}).get("total", 0.0)
    opening = {k: round(T(prev, k), 2) for k in cols}
    closing = {k: round(T(cur, k), 2) for k in cols}
    rows = [{"label": "Saldo awal %d" % cur["year"], "label_en": "Balance at 1 January", "values": opening}]
    rows.append({"label": "Laba tahun berjalan", "label_en": "Profit for the year", "values": {"saldo_laba": cur["profit"]}})
    d_oci = closing["oci"] - opening["oci"]
    if abs(d_oci) >= 0.005:
        rows.append({"label": "Penghasilan komprehensif lain", "label_en": "Other comprehensive income", "values": {"oci": round(d_oci, 2)}})
    issue = {k: round(closing[k] - opening[k], 2) for k in ("modal", "tambahan_modal") if abs(closing[k] - opening[k]) >= 0.005}
    if issue:
        rows.append({"label": "Penerbitan saham", "label_en": "Issue of shares", "values": issue})
    other = round(closing["saldo_laba"] - opening["saldo_laba"] - cur["profit"], 2)
    if abs(other) >= 0.005:
        rows.append({"label": "Dividen / perubahan saldo laba lain", "label_en": "Dividends / other movements", "values": {"saldo_laba": other}})
    d_knp = closing["knp"] - opening["knp"]
    if abs(d_knp) >= 0.005:
        rows.append({"label": "Perubahan kepentingan nonpengendali", "label_en": "Movement in NCI", "values": {"knp": round(d_knp, 2)}})
    rows.append({"label": "Saldo akhir %d" % cur["year"], "label_en": "Balance at 31 December", "values": closing, "total": True})
    for r in rows:
        r["values"]["total"] = round(sum(v for k, v in r["values"].items() if k != "total"), 2)
    simplified = not issue and abs(d_oci) < 0.005 and abs(d_knp) < 0.005
    return {"columns": cols, "rows": rows, "simplified_allowed": simplified,
            "retained": {"opening": opening["saldo_laba"], "profit": cur["profit"], "other": other, "closing": closing["saldo_laba"]}}


def statements(conn, company_ids, year):
    amap = {a["code"]: a for a in accounts(conn, company_ids)}
    cur = _year(conn, company_ids, amap, year)
    prev = _year(conn, company_ids, amap, year - 1)
    prev2 = _year(conn, company_ids, amap, year - 2)
    return {"year": year, "current": cur, "prior": prev,
            "cash_flow": _cash_flow(cur, prev), "cash_flow_prior": _cash_flow(prev, prev2),
            "equity": _equity(cur, prev), "equity_prior": _equity(prev, prev2),
            "lines": [dict(LINE[k]) for k, *_ in LINES], "sections": SECTIONS_BS}


# ---------------------------------------------------------------- harmonization
def harmony(conn, company_ids, year, info=None, consolidated=False):
    """The SAK EP checklist [B.8] against the ledger. Each check: key, ref, title,
    status (ok / warn / fail), detail, weight. Progress = weighted share of ok."""
    accs = accounts(conn, company_ids)
    st = statements(conn, company_ids, year)
    cur, prev = st["current"], st["prior"]
    ph = ",".join("?" * len(company_ids))
    q = lambda sql, *a: conn.execute(sql % ph, list(company_ids) + list(a)).fetchone()[0]
    T = lambda d, k: d["bs"].get(k, {}).get("total", 0.0)
    P = lambda d, k: d["pl"].get(k, {}).get("total", 0.0)
    checks = []

    def add(key, ref, title, ok, detail, warn_only=True, weight=1, accounts_=None):
        status = "ok" if ok else ("warn" if warn_only else "fail")
        checks.append({"key": key, "ref": ref, "title": title, "status": status, "detail": detail,
                       "weight": weight, "accounts": accounts_ or []})

    used = [a for a in accs if a["lines"]]
    unconfirmed = [a for a in used if not a["confirmed"]]
    add("mapping", "Bab 4-5", "Every account in use is placed on a confirmed SAK EP line",
        not unconfirmed, "%d of %d accounts in use confirmed; %d still on the suggested line"
        % (len(used) - len(unconfirmed), len(used), len(unconfirmed)), weight=3,
        accounts_=[a["code"] for a in unconfirmed])
    wrong = [a for a in accs if not a["type_ok"]]
    add("type", "2.15-2.26", "Each account sits on a line of its own kind (asset / liability / equity / income / expense)",
        not wrong, "all accounts on lines of their kind" if not wrong else
        "%d account(s) on a line of another kind: %s" % (len(wrong), ", ".join(a["code"] for a in wrong[:6])),
        warn_only=False, weight=2, accounts_=[a["code"] for a in wrong])
    diff = round(cur["total_assets"] - cur["total_liabilities"] - cur["total_equity"], 2)
    add("balance", "4.2", "Total assets = total liabilities + equity", abs(diff) < 1,
        "balanced" if abs(diff) < 1 else "out of balance by Rp {:,.0f}".format(diff), warn_only=False, weight=3)
    cf = st["cash_flow"]
    add("cashflow", "7.20", "Cash flow statement reconciles to the change in cash", abs(cf["difference"]) < 1,
        "opening Rp {:,.0f} + net Rp {:,.0f} = closing Rp {:,.0f}".format(cf["opening_cash"], cf["net_change"], cf["closing_cash"])
        if abs(cf["difference"]) < 1 else "differs by Rp {:,.0f}".format(cf["difference"]), warn_only=False, weight=2)
    prior_n = q("SELECT COUNT(*) FROM journal_entries WHERE status='posted' AND company_id IN (%s) AND date < ?", "%d-01-01" % year)
    add("comparatives", "3.14", "Comparative figures for the prior year", prior_n > 0,
        "%d posted entries before %d" % (prior_n, year) if prior_n else
        "no posted entry before %d - an opening balance (Bab 35 transition) is needed for comparatives" % year, weight=2)
    drafts = q("SELECT COUNT(*) FROM journal_entries WHERE status='draft' AND company_id IN (%s) AND date BETWEEN ? AND ?",
               "%d-01-01" % year, "%d-12-31" % year)
    add("drafts", "3.2", "No draft entries left in the year", drafts == 0,
        "none" if not drafts else "%d draft entr%s not in the statements" % (drafts, "y" if drafts == 1 else "ies"))
    ar_used = T(cur, "piutang") != 0 or q("SELECT COUNT(*) FROM journal_lines jl JOIN journal_entries je ON je.id=jl.entry_id"
                                           " JOIN accounts a ON a.id=jl.account_id WHERE je.status='posted' AND je.company_id IN (%s)"
                                           " AND a.code LIKE '12%%' AND je.date <= ?", "%d-12-31" % year) > 0
    rev = P(cur, "pendapatan")
    add("accrual", "2.36", "Accrual basis: revenue goes through receivables",
        not rev or ar_used, "receivables in use" if ar_used else
        "Rp {:,.0f} of revenue but the receivable accounts are never used - the books look cash-basis".format(rev), weight=2)
    fa = T(cur, "aset_tetap")
    dep = cur["nature"]["depreciation"]
    add("depreciation", "17.18", "Fixed assets are depreciated", fa <= 0 or dep > 0,
        "no fixed assets" if fa <= 0 else ("depreciation Rp {:,.0f}".format(dep) if dep else
                                          "fixed assets Rp {:,.0f} with no depreciation booked in {}".format(fa, year)))
    tax = P(cur, "pajak_penghasilan") or T(cur, "utang_pajak")
    add("tax", "29.9-29.10", "Income tax (current, and deferred where needed) is booked",
        cur["profit_before_tax"] <= 0 or bool(tax),
        "loss before tax" if cur["profit_before_tax"] <= 0 else ("tax booked" if tax else
                                                                  "profit before tax Rp {:,.0f} with no income tax expense or tax payable".format(cur["profit_before_tax"])))
    staff = cur["nature"]["employee"]
    add("employee", "28.18-28.19", "Employee benefit liability (severance under PP 35/2021) is recognised",
        staff <= 0 or T(cur, "imbalan_kerja") > 0,
        "no staff cost" if staff <= 0 else ("liability Rp {:,.0f}".format(T(cur, "imbalan_kerja")) if T(cur, "imbalan_kerja") > 0 else
                                            "staff cost Rp {:,.0f} but no employee benefit liability".format(staff)))
    loans = T(cur, "pinjaman_pendek") + T(cur, "pinjaman_panjang")
    add("borrowing", "25.2", "Borrowing costs are expensed", loans <= 0 or P(cur, "biaya_keuangan") > 0,
        "no borrowings" if loans <= 0 else ("finance costs Rp {:,.0f}".format(P(cur, "biaya_keuangan")) if P(cur, "biaya_keuangan") > 0 else
                                            "borrowings Rp {:,.0f} with no finance cost in {}".format(loans, year)))
    neg = [(k, T(cur, k)) for k in LINE if LINE[k]["statement"] == "bs" and LINE[k]["section"] != "eq" and k != "ic_selisih" and T(cur, k) < -1]
    add("offset", "2.52", "No negative balances hidden in a line (no offsetting)", not neg,
        "none" if not neg else "; ".join("%s Rp %s" % (LINE[k]["id"], "{:,.0f}".format(v)) for k, v in neg[:4]))
    if consolidated:
        ic = _ic_residual(conn, company_ids, "%d-12-31" % year)
        add("intercompany", "9.15", "Intercompany balances net to zero before elimination", abs(ic) < 1,
            "they net to zero" if abs(ic) < 1 else "intercompany accounts net to Rp {:,.0f} - match both sides before consolidating".format(ic),
            weight=2)
    no_cv = q("SELECT COUNT(*) FROM projects p WHERE p.company_id IN (%s) AND COALESCE(p.contract_value,0) <= 0"
              " AND EXISTS (SELECT 1 FROM journal_lines jl JOIN accounts a ON a.id=jl.account_id"
              " WHERE jl.project_id=p.id AND a.type='revenue')")
    add("poc", "23.14, 23.22", "Projects with revenue have a contract value (percentage of completion)", no_cv == 0,
        "every project with revenue has one" if not no_cv else "%d project(s) with revenue but no contract value" % no_cv)
    if info is not None:
        missing = [k for k in INFO_REQUIRED if not info.get(k)]
        add("notes", "3.3, 3.24, 32.9", "Notes: general information, going concern, authorisation and the compliance statement",
            not missing, "complete" if not missing else "missing: " + ", ".join(k.replace("_", " ") for k in missing), weight=2)
    tw = sum(c["weight"] for c in checks)
    ok = sum(c["weight"] for c in checks if c["status"] == "ok")
    return {"year": year, "checks": checks, "progress": round(100.0 * ok / tw, 1) if tw else 0,
            "counts": {s: sum(1 for c in checks if c["status"] == s) for s in ("ok", "warn", "fail")},
            "accounts_used": len(used), "accounts_confirmed": len(used) - len(unconfirmed)}
