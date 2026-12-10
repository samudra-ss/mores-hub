"""(v1.13) Receivables and payables, tied to the journal.

Each company has ONE control account per side - Accounts Receivable (1200) and
Accounts Payable (2100) by default, or the account chosen in Receivables /
Payables -> Harmonization. A journal line on that account can name the invoice
(or bill) it belongs to: Account Parsing asks for it when a bank line is booked
to the control account, and older lines can be linked afterwards.

The harmonization check then puts the two records side by side:
  * per invoice / bill - what the AR / AP module says is paid against what the
    journal says was settled on the control account;
  * in total - the control account's ledger balance against the module's
    outstanding, plus the lines on the account that name no invoice.
Nothing is changed by reading; "harmonize" (an explicit button) copies the
journal's settled amount into the module.
"""

KINDS = {
    "ar": {"table": "receivables", "col": "receivable_id", "party": "client", "no": "invoice_no",
           "date": "invoice_date", "type": "asset", "code": "1200",
           "names": ("piutang usaha", "piutang dagang", "accounts receivable", "account receivable", "trade receivable"),
           # AR: the invoice is a debit, the collection a credit
           "billed": "debit", "settled": "credit"},
    "ap": {"table": "payables", "col": "payable_id", "party": "vendor", "no": "bill_no",
           "date": "bill_date", "type": "liability", "code": "2100",
           "names": ("hutang usaha", "utang usaha", "hutang dagang", "accounts payable", "account payable", "trade payable"),
           "billed": "credit", "settled": "debit"},
}
TOL = 1.0   # rupiah - rounding never counts as a gap


def kind_of(k):
    if k not in KINDS:
        raise ValueError("kind must be ar or ap")
    return KINDS[k]


def _key(kind, company_id):
    return "arap_account:%s:%d" % (kind, company_id)


def control_account(conn, company_id, kind):
    """-> (account row as dict or None, chosen: bool). A chosen account wins;
    otherwise the standard one (1200 / 2100) or the first whose name says it."""
    K = kind_of(kind)
    row = conn.execute("SELECT value FROM app_settings WHERE key=?", (_key(kind, company_id),)).fetchone()
    if row and row["value"]:
        acc = conn.execute("SELECT id, code, name, type FROM accounts WHERE id=? AND company_id=?",
                           (int(row["value"]), company_id)).fetchone()
        if acc:
            return dict(acc), True
    cands = conn.execute("SELECT id, code, name, type FROM accounts WHERE company_id=? AND is_active=1 AND type=?"
                         " ORDER BY code", (company_id, K["type"])).fetchall()
    for a in cands:
        if a["code"] == K["code"]:
            return dict(a), False
    for a in cands:
        n = (a["name"] or "").lower()
        if "grab" not in n and "intercompany" not in n and any(x in n for x in K["names"]):
            return dict(a), False
    return None, False


def set_control_account(conn, company_id, kind, account_id):
    K = kind_of(kind)
    if not account_id:
        conn.execute("DELETE FROM app_settings WHERE key=?", (_key(kind, company_id),))
        return
    acc = conn.execute("SELECT id, type FROM accounts WHERE id=? AND company_id=?", (int(account_id), company_id)).fetchone()
    if not acc:
        raise ValueError("That account is not in this company")
    if acc["type"] != K["type"]:
        raise ValueError("The receivable account must be an asset account" if kind == "ar"
                         else "The payable account must be a liability account")
    conn.execute("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)", (_key(kind, company_id), str(acc["id"])))


def open_items(conn, company_id, kind):
    K = kind_of(kind)
    return [dict(r) for r in conn.execute(
        "SELECT id, %s AS party, %s AS no, due_date, amount, paid FROM %s"
        " WHERE company_id=? AND amount - COALESCE(paid,0) > 0.005 ORDER BY due_date IS NULL, due_date, id"
        % (K["party"], K["no"], K["table"]), (company_id,))]


def check_line(conn, company_id, kind, item_id, account_id):
    """A journal line may name an invoice / bill only on the company's control
    account, and only one of that same company."""
    K = kind_of(kind)
    it = conn.execute("SELECT company_id, %s AS no FROM %s WHERE id=?" % (K["no"], K["table"]), (int(item_id),)).fetchone()
    if not it:
        raise ValueError("%s %s not found" % ("Invoice" if kind == "ar" else "Bill", item_id))
    if it["company_id"] != int(company_id):
        raise ValueError("%s %s belongs to another company" % ("Invoice" if kind == "ar" else "Bill", it["no"] or item_id))
    acc, _ = control_account(conn, int(company_id), kind)
    if not acc or int(account_id) != acc["id"]:
        raise ValueError("Only a line on the %s account can name %s" % (
            "receivable" if kind == "ar" else "payable", "an invoice" if kind == "ar" else "a bill"))


def harmony(conn, company_id, kind, as_of, aging_items):
    """The check for one company. aging_items: the module's rows (reports.*_aging)."""
    K = kind_of(kind)
    acc, chosen = control_account(conn, company_id, kind)
    out = {"company_id": company_id, "account": acc, "chosen": chosen, "rows": [], "unlinked": [],
           "counts": {"harmonized": 0, "ledger_ahead": 0, "not_journaled": 0, "billed_diff": 0, "unlinked": 0}}
    led = {}
    if acc:
        bill, sett = K["billed"], K["settled"]
        for r in conn.execute(
                "SELECT jl.id, jl.%s AS item, jl.debit, jl.credit, je.date, je.entry_no,"
                " COALESCE(NULLIF(jl.description,''), je.description) AS description"
                " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
                " WHERE jl.account_id=? AND je.status='posted' AND je.date<=? ORDER BY je.date, jl.id" % K["col"],
                (acc["id"], as_of)):
            if r["item"]:
                x = led.setdefault(r["item"], {"billed": 0.0, "settled": 0.0, "last": None, "lines": 0})
                x["billed"] += r[bill] or 0
                x["settled"] += r[sett] or 0
                x["lines"] += 1
                if r[sett]:
                    x["last"] = r["date"]
            else:
                out["unlinked"].append({"line_id": r["id"], "date": r["date"], "entry_no": r["entry_no"],
                                        "description": r["description"],
                                        "billed": round(r[bill] or 0, 2), "settled": round(r[sett] or 0, 2)})
        bal = conn.execute(
            "SELECT COALESCE(SUM(jl.debit - jl.credit),0) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
            " WHERE jl.account_id=? AND je.status='posted' AND je.date<=?", (acc["id"], as_of)).fetchone()[0] or 0
        out["ledger_balance"] = round(bal if kind == "ar" else -bal, 2)
    else:
        out["ledger_balance"] = None
    sub = 0.0
    for it in aging_items:
        x = led.get(it["id"], {"billed": 0.0, "settled": 0.0, "last": None, "lines": 0})
        paid, total = it["paid"] or 0, it["total_repay"] or it["amount"] or 0
        billed, settled = round(x["billed"], 2), round(x["settled"], 2)
        if not x["lines"]:
            st = "unlinked"
        elif settled > paid + TOL:
            st = "ledger_ahead"
        elif paid > settled + TOL:
            st = "not_journaled"
        elif billed and abs(billed - total) > TOL and abs(billed - (it["amount"] or 0)) > TOL:
            st = "billed_diff"
        else:
            st = "harmonized"
        out["counts"][st] += 1
        sub += max(0.0, it["outstanding"] or 0)
        out["rows"].append({"id": it["id"], "party": it.get(K["party"]), "no": it.get(K["no"]),
                            "date": it.get(K["date"]), "due_date": it.get("due_date"),
                            "amount": it["amount"], "total": total, "paid": paid, "outstanding": it["outstanding"],
                            "module_status": it["status"], "ledger_billed": billed, "ledger_settled": settled,
                            "ledger_last": x["last"], "ledger_lines": x["lines"], "status": st})
    out["module_outstanding"] = round(sub, 2)
    out["difference"] = None if out["ledger_balance"] is None else round(out["ledger_balance"] - sub, 2)
    out["unlinked_total"] = round(sum(u["billed"] - u["settled"] for u in out["unlinked"]), 2)
    return out


def harmonize(conn, kind, item_id):
    """Copy the journal's settled amount (and its last date) into the module."""
    K = kind_of(kind)
    it = conn.execute("SELECT id, company_id FROM %s WHERE id=?" % K["table"], (item_id,)).fetchone()
    if not it:
        raise ValueError("Not found")
    acc, _ = control_account(conn, it["company_id"], kind)
    if not acc:
        raise ValueError("This company has no %s account to read from" % ("receivable" if kind == "ar" else "payable"))
    r = conn.execute(
        "SELECT COALESCE(SUM(jl.%s),0) AS s, COUNT(*) AS n, MAX(CASE WHEN jl.%s > 0 THEN je.date END) AS last"
        " FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id"
        " WHERE jl.%s=? AND jl.account_id=? AND je.status='posted'" % (K["settled"], K["settled"], K["col"]),
        (item_id, acc["id"])).fetchone()
    if not r["n"]:
        raise ValueError("No journal line names this %s yet" % ("invoice" if kind == "ar" else "bill"))
    paid = round(r["s"] or 0, 2)
    conn.execute("UPDATE %s SET paid=?, paid_date=? WHERE id=?" % K["table"], (paid, r["last"], item_id))
    return {"paid": paid, "paid_date": r["last"], "company_id": it["company_id"]}


def link_line(conn, line_id, kind, item_id, company_ids):
    """Name (or clear, item_id=None) the invoice / bill of an existing journal line."""
    K = kind_of(kind)
    ln = conn.execute("SELECT jl.id, jl.account_id, je.company_id FROM journal_lines jl"
                      " JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.id=?", (line_id,)).fetchone()
    if not ln or ln["company_id"] not in company_ids:
        raise ValueError("Journal line not found")
    if item_id:
        check_line(conn, ln["company_id"], kind, item_id, ln["account_id"])
    conn.execute("UPDATE journal_lines SET %s=? WHERE id=?" % K["col"], (int(item_id) if item_id else None, line_id))
    return ln["company_id"]
