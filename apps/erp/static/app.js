/* MORES ERP single-page app */
"use strict";

/* ------------------------------------------------------------------ utils */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function fmt(n) {
  if (n == null || isNaN(n)) return "-";
  return Math.round(n).toLocaleString("id-ID");
}

function fmtShort(n) {
  if (n == null || isNaN(n)) return "-";
  const a = Math.abs(n), sign = n < 0 ? "-" : "";
  if (a >= 1e12) return sign + (a / 1e12).toFixed(1) + " T";
  if (a >= 1e9) return sign + (a / 1e9).toFixed(1) + " B";
  if (a >= 1e6) return sign + (a / 1e6).toFixed(1) + " M";
  if (a >= 1e3) return sign + (a / 1e3).toFixed(0) + " K";
  return sign + a.toFixed(0);
}

// IDR-prefixed money formatters (dashboard shows all figures as Rp)
function fmtRp(n) { return (n == null || isNaN(n)) ? "-" : "Rp " + fmt(n); }
// dashboard short money: 3 decimals (Indonesian comma) for M/B/T -> "Rp 3,231 B"
function fmtShortRp(n) {
  if (n == null || isNaN(n)) return "-";
  const a = Math.abs(n), sign = n < 0 ? "-" : "";
  const tiers = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"], [1, ""]];
  let ti = tiers.findIndex(([d]) => a >= d);
  if (ti < 0) ti = tiers.length - 1;
  const dpFor = u => (u === "M" || u === "B" || u === "T") ? 3 : 0;
  let [div, unit] = tiers[ti], dp = dpFor(unit);
  // if rounding pushes the mantissa up to 1000, step up a tier (avoids "1000 M")
  if (ti > 0 && Number((a / div).toFixed(dp)) >= 1000) {
    [div, unit] = tiers[--ti]; dp = dpFor(unit);
  }
  // up to 3 decimals, but trim trailing zeros so round values stay clean
  // (3.231 B -> "3,231 B"; 160 M -> "160 M", not "160,000 M")
  let s = (a / div).toFixed(dp);
  if (dp) s = s.replace(/\.?0+$/, "");
  s = s.replace(".", ",");
  return "Rp " + sign + s + (unit ? " " + unit : "");
}

// escape a value for use inside a CSS attribute selector
function cssEsc(s) { return String(s).replace(/["\\\]]/g, "\\$&"); }

// non-money formatters for ratios/percentages (Indonesian comma decimal)
function fmtPct(v) { return (v == null || isNaN(v)) ? "—" : (v * 100).toFixed(1).replace(".", ",") + "%"; }
function fmtRatio(v) { return (v == null || isNaN(v)) ? "—" : v.toFixed(2).replace(".", ",") + "x"; }
function fmtDays(v) { return (v == null || isNaN(v)) ? "—" : Math.round(v) + " d"; }
function fmtMonths(v) { return (v == null || isNaN(v)) ? "—" : v.toFixed(1).replace(".", ",") + " mo"; }

// DD/MM/YYYY wherever a person reads a date. Values stay ISO underneath - inputs,
// the API and sorting all keep YYYY-MM-DD - and only what is shown changes.
function fmtDate(v) {
  if (v == null || v === "") return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v);
}
function fmtYM(v) {
  if (!v) return "—";
  const m = /^(\d{4})-(\d{2})$/.exec(String(v).slice(0, 7));
  return m ? `${m[2]}/${m[1]}` : String(v);
}
// Sentences written by the server (Oracle actions, warnings, import notes) carry
// ISO dates. Rewrite them for display. The year is pinned to 19xx/20xx so an
// account code such as 5100-02 is never mistaken for a month.
function fmtDatesIn(text) {
  return String(text == null ? "" : text)
    .replace(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g, "$3/$2/$1")
    .replace(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])\b(?![\d/-])/g, "$2/$1");
}

const HEALTH_PILL = { healthy: "posted", watch: "draft", danger: "bad", "n/a": "inactive" };
const HEALTH_LABEL = { healthy: "Healthy", watch: "Watch", danger: "Danger", "n/a": "n/a" };
function healthStatusCls(s) { return s === "danger" ? "red" : s === "watch" ? "amber" : s === "healthy" ? "green" : ""; }
function healthVal(h) {
  if (h.value == null) return "—";
  if (h.is_pct) return fmtPct(h.value);
  if (h.key === "current_ratio") return fmtRatio(h.value);
  if (h.key === "dso_days") return fmtDays(h.value);
  if (h.key === "cash_buffer_months") return fmtMonths(h.value);
  return String(h.value);
}
function healthTarget(h) {
  const pre = h.dir === "low" ? "≤ " : "≥ ";
  if (h.target == null) return "—";
  if (h.is_pct) return pre + fmtPct(h.target);
  if (h.key === "current_ratio") return pre + fmtRatio(h.target);
  if (h.key === "dso_days") return pre + fmtDays(h.target);
  if (h.key === "cash_buffer_months") return pre + fmtMonths(h.target);
  return pre + h.target;
}

// entry-source pill colour (label text comes from the server's source_label)
const SOURCE_CLASS = {
  manual: "inactive", bca_bank: "active", bca_csv: "active",
  bca_pdf: "active", monit_wallet: "completed", excel: "draft", custom: "posted",
  cc_card: "bad",
};

function renderTbDetailed(d, consolidated) {
  const srcPill = e => `<span class="pill ${SOURCE_CLASS[e.source] || "inactive"}">${esc(e.source_label || e.source)}</span>`;
  const body = d.rows.map(acc => {
    const head = `<tr class="tb-acc section" data-code="${esc(acc.code)}" style="cursor:pointer">
      <td><span class="caret">&#9656;</span> ${esc(acc.code)}</td><td>${esc(acc.name)}</td><td>${esc(acc.type)}</td>
      <td class="num">${fmt(acc.debit)}</td><td class="num">${fmt(acc.credit)}</td><td class="num">${fmt(acc.balance)}</td></tr>`;
    const entries = (acc.entries || []).map(e => `<tr class="tb-entry" data-acc="${esc(acc.code)}" hidden>
      <td class="muted" style="padding-left:24px">${esc(fmtDate(e.date))}</td>
      <td><b>${esc(e.entry_no)}</b> — ${esc(e.description || e.line_desc || "")} ${srcPill(e)}${consolidated ? ` <span class="muted">${esc(e.company_code)}</span>` : ""}${e.reference ? ` <span class="muted">ref ${esc(e.reference)}</span>` : ""}</td>
      <td></td><td class="num">${e.debit ? fmt(e.debit) : ""}</td><td class="num">${e.credit ? fmt(e.credit) : ""}</td><td></td></tr>`).join("");
    return head + (entries || `<tr class="tb-entry" data-acc="${esc(acc.code)}" hidden><td></td><td class="muted" colspan="5">No posted entries in this period</td></tr>`);
  }).join("");
  return `<table class="tbl"><thead><tr><th>Code / Date</th><th>Account / Entry</th><th>Type</th>
    <th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
    <tbody>${body}
    <tr class="total"><td colspan="3">TOTAL</td><td class="num">${fmt(d.total_debit)}</td>
      <td class="num">${fmt(d.total_credit)}</td><td></td></tr></tbody></table>
    <p class="muted mt">Click an account to expand its journal entries. The coloured tag is each entry&rsquo;s
      source (manual, BCA bank, Monit wallet, &hellip;).</p>`;
}

// (v1.12b) one popup for an account, wherever it is clicked: the monthly
// spending first (budget vs realization per month), the posted entries in a
// tab of their own. A month in the first tab opens the entries of that month.
async function openAccountLedger(code, fallbackName, tab) { return accountPopup(code, fallbackName, tab || "monthly"); }
// any link marked .acct-pop opens the account popup
document.addEventListener("click", e => {
  const a = e.target.closest && e.target.closest("a.acct-pop");
  if (!a) return;
  e.preventDefault(); accountPopup(a.dataset.code, a.dataset.name, "monthly");
});
async function accountPopup(code, name, tab) {
  const from0 = ($("#rdFrom") && $("#rdFrom").value) || `${state.year}-01-01`;
  const to0 = ($("#rdTo") && $("#rdTo").value) || `${state.year}-12-31`;
  const root = openModal(`<div class="tabs ap-tabs" id="apTabs">
      <button data-t="monthly">&#x25A5; ${t("Monthly spending")}</button>
      <button data-t="details">&#x2630; ${t("Account details")}</button></div>
    <div id="apBody" class="mt"><div class="empty">Loading…</div></div>`, { title: `${code} — ${name || ""}`, wide: true });
  let range = { from: from0, to: to0, month: null };
  const show = async k => {
    $$("#apTabs button", root).forEach(b => b.classList.toggle("active", b.dataset.t === k));
    const box = $("#apBody", root);
    box.innerHTML = `<div class="empty">Loading…</div>`;
    try {
      if (k === "monthly") await apMonthly(box, code, m => {
        const y = state.year, last = new Date(y, m, 0).getDate(), mm = String(m).padStart(2, "0");
        range = { from: `${y}-${mm}-01`, to: `${y}-${mm}-${last}`, month: m };
        show("details");
      });
      else await apLedger(box, code, name, range, range.month ? () => { range = { from: from0, to: to0, month: null }; show("details"); } : null);
    } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  $$("#apTabs button", root).forEach(b => b.onclick = () => { if (b.dataset.t === "details") range = { from: from0, to: to0, month: null }; show(b.dataset.t); });
  show(tab === "details" ? "details" : "monthly");
}

async function apMonthly(box, code, onMonth) {
  const d = await api(`/api/reports/account-monthly?${scopeQS()}&attribution=${state.dashAttr || "project"}&code=${encodeURIComponent(code)}`);
  if (!document.body.contains(box)) return;
  const used = d.budget_total ? Math.round(1000 * d.actual_total / d.budget_total) / 10 : null;
  let run = 0, runB = 0;
  box.innerHTML = `
    <div class="muted" style="margin-top:-4px">${esc(d.scope)} · ${state.year} · ${t("realization vs budget by month")}</div>
    <div class="grid kpis mt">
      <div class="kpi"><div class="kpi-label">${t("Realization YTD")}</div><div class="kpi-value">${fmtShortRp(d.actual_total)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value">${fmtShortRp(d.budget_total)}</div></div>
      <div class="kpi ${used != null && used > 100 ? "red" : ""}"><div class="kpi-label">${t("Budget used")}</div>
        <div class="kpi-value">${used == null ? "—" : String(used).replace(".", ",") + "%"}</div></div>
    </div>
    ${chartBars(MONTH_NAMES, [
      { name: t("Budget"), color: "#c87a08", values: d.budget_months },
      { name: t("Realization"), color: C_REV, values: d.actual_months },
    ], { height: 200, valueLabels: false })}
    <table class="tbl ap-months mt"><thead><tr><th>${t("Month")}</th><th class="num">${t("Budget")}</th><th class="num">${t("Realization")}</th>
      <th class="num">${t("Variance")}</th><th class="num">${t("Used")}</th><th class="num">${t("Cumulative")}</th><th></th></tr></thead>
      <tbody>${MONTH_NAMES.map((m, i) => {
        const b = d.budget_months[i] || 0, a = d.actual_months[i] || 0;
        run += a; runB += b;
        const u = b ? Math.round(100 * a / b) : null;
        return `<tr class="${a ? "ap-m" : ""}" data-m="${i + 1}"><td>${t(m)} ${state.year}</td><td class="num muted">${fmt(b)}</td>
          <td class="num">${fmt(a)}</td><td class="num ${b - a < 0 ? "neg" : "pos"}">${fmt(round2(b - a))}</td>
          <td class="num ${u != null && u > 100 ? "neg" : ""}">${u == null ? "—" : u + "%"}</td>
          <td class="num muted" title="${t("budget so far")} ${fmt(runB)}">${fmt(round2(run))}</td>
          <td>${a ? `<a href="#" class="ap-go">${t("entries")} &rarr;</a>` : ""}</td></tr>`;
      }).join("")}
      <tr class="total"><td>${t("TOTAL")}</td><td class="num">${fmt(d.budget_total)}</td><td class="num">${fmt(d.actual_total)}</td>
        <td class="num ${d.budget_total - d.actual_total < 0 ? "neg" : "pos"}">${fmt(round2(d.budget_total - d.actual_total))}</td>
        <td class="num">${used == null ? "—" : String(used).replace(".", ",") + "%"}</td><td></td><td></td></tr></tbody></table>
    <p class="muted mt" style="font-size:12px">${t("Click a month for its entries. Realization follows the dashboard's project-company / booking-entity toggle.")}</p>`;
  $$(".ap-m", box).forEach(tr => tr.onclick = e => { e.preventDefault(); onMonth(parseInt(tr.dataset.m, 10)); });
}

async function apLedger(box, code, fallbackName, range, onAll) {
  const { from, to } = range;
  const d = await api(`/api/reports/account-ledger?${scopeQS()}&date_from=${from}&date_to=${to}&code=${encodeURIComponent(code)}`);
  if (!document.body.contains(box)) return;
  const consolidated = state.companyId === "all";
  const rows = d.entries.map(e => `<tr>
    <td class="muted" style="white-space:nowrap">${esc(fmtDate(e.date))}</td>
    <td><b>${esc(e.entry_no)}</b>${consolidated ? ` <span class="muted">${esc(e.company_code)}</span>` : ""}</td>
    <td>${esc(e.description || e.line_desc || "")}${e.reference ? ` <span class="muted">ref ${esc(e.reference)}</span>` : ""}</td>
    <td><span class="pill ${SOURCE_CLASS[e.source] || "inactive"}">${esc(e.source_label || e.source)}</span></td>
    <td class="num">${e.debit ? fmt(e.debit) : ""}</td>
    <td class="num">${e.credit ? fmt(e.credit) : ""}</td></tr>`).join("")
    || `<tr><td colspan="6" class="empty">No posted entries in this period</td></tr>`;
  const xlsx = `/api/reports/account-ledger.xlsx?${scopeQS()}&date_from=${from}&date_to=${to}&code=${encodeURIComponent(code)}`;
  const used = d.used_pct, tone = used == null ? "" : used > 100 ? "bad" : used > 90 ? "watch" : "ok";
  box.innerHTML = `
    <div class="ledger-head">
      <div><b>${esc(d.code)} — ${esc(d.name || fallbackName)}</b>
        ${d.type ? ` <span class="pill">${esc(d.type)}</span>` : ""}</div>
      <div class="muted">${esc(d.scope)} · ${esc(fmtDate(d.date_from))} → ${esc(fmtDate(d.date_to))} · ${d.entries.length} entr${d.entries.length === 1 ? "y" : "ies"}
        <a class="btn al-dl" href="${xlsx}" download>&#x2913; ${t("Download Excel")}</a></div>
    </div>
    ${onAll ? `<div class="ap-month-chip">${t("Showing")} <b>${t(MONTH_NAMES[range.month - 1])} ${state.year}</b> · <a href="#" id="apAll">${t("show the whole year")}</a></div>`
      : `<div class="al-budget ${tone}">
      <div class="al-b-nums"><span>${t("Budget")} <b>${fmt(d.budget)}</b></span>
        <span>${t("Realization")} <b>${fmt(d.actual)}</b></span>
        <span class="al-b-pct">${used == null ? t("no budget set") : `<b>${String(used).replace(".", ",")}%</b> ${t("of budget used")}`}</span></div>
      <div class="al-b-bar"><i style="width:${Math.min(100, used || 0)}%"></i></div>
    </div>`}
    <div class="ledger-scroll"><table class="tbl">
      <thead><tr><th>Date</th><th>Entry</th><th>Description</th><th>Source</th>
        <th class="num">Debit</th><th class="num">Credit</th></tr></thead>
      <tbody>${rows}
      <tr class="total"><td colspan="4">TOTAL</td><td class="num">${fmt(d.total_debit)}</td>
        <td class="num">${fmt(d.total_credit)}</td></tr></tbody></table></div>`;
  if (onAll) $("#apAll", box).onclick = e => { e.preventDefault(); onAll(); };
}

// Opening-balances editor: enter each balance-sheet account's starting balance;
// the imbalance plugs to Retained Earnings and posts as one opening entry.
async function openOpeningBalances(onSaved) {
  const cid0 = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  openModal(`<div id="obBody"><div class="empty">Loading…</div></div>`, { title: "Opening Balances" });
  const fmtIn = n => n ? Math.round(n).toLocaleString("id-ID") : "";
  async function loadFor(cid) {
    const [accounts, existing] = await Promise.all([
      api("/api/accounts?company_id=" + cid),
      api("/api/reports/opening-balances?company_id=" + cid),
    ]);
    const prior = {}; (existing.lines || []).forEach(l => prior[l.code] = l);
    const data = accounts
      .filter(a => a.is_active && ["asset", "liability", "equity"].includes(a.type))
      .map(a => ({ code: a.code, name: a.name, type: a.type,
        debit: (prior[a.code] || {}).debit || 0, credit: (prior[a.code] || {}).credit || 0 }));
    const date = existing.date || `${state.year}-01-01`;
    const totals = () => {
      const td = data.reduce((s, r) => s + r.debit, 0), tc = data.reduce((s, r) => s + r.credit, 0);
      return { td, tc, diff: Math.round((td - tc) * 100) / 100 };
    };
    const renderTot = () => {
      const t = totals();
      $("#obTotD").textContent = fmt(t.td); $("#obTotC").textContent = fmt(t.tc);
      $("#obDiff").innerHTML = Math.abs(t.diff) < 0.01
        ? `<span class="pos">&#10003; Balanced</span>`
        : `Difference <b>${fmt(Math.abs(t.diff))}</b> → posts to <b>Retained Earnings (3200)</b> as ${t.diff > 0 ? "credit" : "debit"}`;
    };
    $("#obBody").innerHTML = `
      <div class="filters" style="margin-bottom:8px">
        <label>Company <select id="obCompany">${state.me.companies.map(c =>
          `<option value="${c.id}" ${String(c.id) === String(cid) ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("")}</select></label>
        <label>As of date <input type="date" id="obDate" value="${date}"></label>
      </div>
      <p class="muted" style="margin-top:-2px">Enter each account&rsquo;s opening balance — assets as <b>Debit</b>, liabilities &amp; equity as <b>Credit</b>.
        Any difference is posted to Retained Earnings so the books balance. Saving replaces this company&rsquo;s previous opening entry.</p>
      <div style="max-height:48vh;overflow:auto"><table class="tbl">
        <thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
        <tbody>${data.map((r, ri) => `<tr>
          <td><b>${esc(r.code)}</b></td><td>${esc(r.name)}</td><td>${r.type}</td>
          <td><input class="ob-deb" data-ri="${ri}" type="text" inputmode="numeric" style="text-align:right;width:128px" value="${fmtIn(r.debit)}"></td>
          <td><input class="ob-cre" data-ri="${ri}" type="text" inputmode="numeric" style="text-align:right;width:128px" value="${fmtIn(r.credit)}"></td>
        </tr>`).join("") || `<tr><td colspan="5" class="empty">No balance-sheet accounts</td></tr>`}</tbody>
        <tfoot><tr class="total"><td colspan="3">TOTAL</td><td class="num" id="obTotD"></td><td class="num" id="obTotC"></td></tr></tfoot>
      </table></div>
      <div class="ob-foot"><div id="obDiff"></div>
        <div class="form-actions"><button class="btn" id="obCancel">Cancel</button>
          <button class="btn btn-primary" id="obSave">Save opening balances</button></div></div>`;
    const wire = (sel, key) => $$(sel).forEach(inp => {
      const r = data[inp.dataset.ri];
      inp.addEventListener("focus", () => { inp.value = r[key] ? String(Math.round(r[key])) : ""; inp.select(); });
      inp.addEventListener("input", () => { r[key] = Number(inp.value.replace(/[^\d]/g, "")) || 0; renderTot(); });
      inp.addEventListener("blur", () => { inp.value = fmtIn(r[key]); });
    });
    wire("#obBody .ob-deb", "debit");
    wire("#obBody .ob-cre", "credit");
    renderTot();
    $("#obCompany").onchange = () => loadFor(parseInt($("#obCompany").value, 10));
    $("#obCancel").onclick = closeModal;
    $("#obSave").onclick = async () => {
      try {
        const r = await api("/api/reports/opening-balances", { json: {
          company_id: parseInt($("#obCompany").value, 10), date: $("#obDate").value,
          lines: data.map(x => ({ code: x.code, debit: x.debit, credit: x.credit })),
        } });
        toast("Opening balances saved" + (r.plugged_to ? ` — difference posted to ${r.plugged_to}` : ""));
        closeModal();
        if (onSaved) onSaved();
      } catch (e) { toast(e.message, true); }
    };
  }
  await loadFor(cid0);
}

async function api(path, opts = {}) {
  if (opts.json !== undefined) {
    opts.method = opts.method || "POST";
    opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers);
    opts.body = JSON.stringify(opts.json);
    delete opts.json;
  }
  const res = await fetch(path, opts);
  if (res.status === 401) { window.location.href = "/?login=1"; throw new Error("Session expired"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("Request failed (" + res.status + ")"));
  return data;
}

function toast(msg, isError) {
  const t = document.createElement("div");
  t.className = "toast" + (isError ? " error" : "");
  t.textContent = msg;
  $("#toastRoot").appendChild(t);
  setTimeout(() => t.remove(), isError ? 6500 : 3200);
}

function openModal(html, opts = {}) {
  closeModal();
  const root = $("#modalRoot");
  root.innerHTML = `<div class="modal-backdrop"><div class="modal ${opts.small ? "small" : ""} ${opts.wide ? "wide" : ""}">
    <div class="modal-head"><h3>${esc(opts.title || "")}</h3>
    <button class="modal-close" title="Close">&times;</button></div>
    <div class="modal-body">${html}</div></div></div>`;
  $(".modal-close", root).onclick = closeModal;
  $(".modal-backdrop", root).addEventListener("mousedown", e => {
    if (e.target.classList.contains("modal-backdrop")) closeModal();
  });
  return root;
}
function closeModal() { $("#modalRoot").innerHTML = ""; }

/* ------------------------------------------------------------------ charts */
function chartBars(labels, series, opts = {}) {
  const W = opts.width || 720, H = opts.height || 250;
  const padL = opts.padL || 58, padR = 8, padT = 12, padB = opts.groupLabels ? 44 : 26;
  let min = 0, max = 0;
  series.forEach(s => s.values.forEach(v => { min = Math.min(min, v); max = Math.max(max, v); }));
  if (max === 0 && min === 0) max = 1;
  max *= 1.08; if (min < 0) min *= 1.08;
  const y = v => padT + (max - v) / (max - min) * (H - padT - padB);
  const gw = (W - padL - padR) / labels.length;
  const bars = series.filter(s => s.type !== "line");
  const bw = (gw * 0.72) / Math.max(bars.length, 1);
  let out = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    out += `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" style="stroke:var(--border)" stroke-width="1"/>`;
    out += `<text x="${padL - 6}" y="${yy + 4}" text-anchor="end" font-size="10" style="fill:var(--muted)">${(opts.axisFmt || fmtShort)(v)}</text>`;
  }
  if (min < 0) out += `<line x1="${padL}" y1="${y(0)}" x2="${W - padR}" y2="${y(0)}" style="stroke:var(--muted)" stroke-width="1.2"/>`;
  const groups = opts.groupLabels || [];
  const lblY = groups.length ? H - 26 : H - 8;
  // 48 week ticks in a row is a grey smear; when they do not fit, only the first
  // week of each month is named and the month band below carries the rest
  const tickFits = gw >= 15;
  const firstOfGroup = new Set(groups.map(g => g.from));
  labels.forEach((lb, i) => {
    if (groups.length && !tickFits && !firstOfGroup.has(i)) return;
    out += `<text x="${padL + i * gw + gw / 2}" y="${lblY}" text-anchor="middle" font-size="${groups.length ? (gw < 20 ? 8.5 : 9.5) : 10}" style="fill:var(--muted)">${esc(lb)}</text>`;
  });
  // one vertical rule per month, so a month can be read at a glance
  groups.forEach((g, gi) => {
    const x0 = padL + g.from * gw, x1 = padL + (g.to + 1) * gw;
    if (gi) out += `<line x1="${x0}" y1="${padT}" x2="${x0}" y2="${H - padB + 20}" style="stroke:var(--border)" stroke-width="1" opacity=".85"/>`;
    out += `<text x="${(x0 + x1) / 2}" y="${H - 5}" text-anchor="middle" font-size="10.5" font-weight="600" style="fill:var(--muted)">${esc(g.text)}</text>`;
  });
  const vfmt = opts.valueFmt || fmtShort;
  bars.forEach((s, si) => {
    s.values.forEach((v, i) => {
      const x = padL + i * gw + gw * 0.14 + si * bw;
      const y0 = y(Math.max(0, v)), h = Math.abs(y(v) - y(0));
      out += `<rect class="ch-bar" style="animation-delay:${(i * 0.03 + si * 0.012).toFixed(3)}s" x="${x}" y="${y0}" width="${bw - 2}" height="${Math.max(h, .5)}" rx="2" fill="${s.color}"><title>${esc(s.name)} ${esc(labels[i])}: ${fmt(v)}</title></rect>`;
      if (opts.valueLabels && v) {
        const cx = x + (bw - 2) / 2;
        const ty = v >= 0 ? y(v) - 5 : y(v) + 12;
        out += `<text x="${cx}" y="${ty}" text-anchor="middle" font-size="${opts.valueFont || 10}" font-weight="600" style="fill:var(--text)">${esc(vfmt(v))}</text>`;
      }
    });
  });
  series.filter(s => s.type === "line").forEach(s => {
    const pts = s.values.map((v, i) => `${padL + i * gw + gw / 2},${y(v)}`).join(" ");
    out += `<polyline class="ch-line" pathLength="1" points="${pts}" fill="none" style="stroke:${s.color}" stroke-width="2.4" stroke-linejoin="round"/>`;
    s.values.forEach((v, i) => {
      out += `<circle class="ch-dot" style="animation-delay:${(0.25 + i * 0.04).toFixed(3)}s" cx="${padL + i * gw + gw / 2}" cy="${y(v)}" r="3" fill="${s.color}"><title>${esc(s.name)} ${esc(labels[i])}: ${fmt(v)}</title></circle>`;
    });
  });
  out += "</svg>";
  const legend = `<div class="legend">${series.map(s =>
    `<span><span class="dot" style="background:${s.color}"></span>${esc(s.name)}</span>`).join("")}</div>`;
  return `<div class="chart-wrap">${out}${legend}</div>`;
}

function chartDonut(items, opts = {}) {
  const size = opts.size || 190, cx = size / 2, cy = size / 2, r = size / 2 - 6, ir = r * 0.62;
  const total = items.reduce((a, b) => a + Math.max(0, b.value), 0);
  if (!total) return `<div class="empty">No data</div>`;
  let angle = -Math.PI / 2, out = `<svg viewBox="0 0 ${size} ${size}" style="max-width:${size}px;margin:0 auto"><g class="ch-donut">`;
  items.forEach((it, i) => {
    const frac = Math.max(0, it.value) / total;
    if (frac <= 0) return;
    const a2 = angle + frac * Math.PI * 2;
    const large = frac > 0.5 ? 1 : 0;
    const p = (a, rad) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
    out += `<path class="ch-slice" style="animation-delay:${(i * 0.05).toFixed(3)}s" d="M ${p(angle, r)} A ${r} ${r} 0 ${large} 1 ${p(a2, r)} L ${p(a2, ir)} A ${ir} ${ir} 0 ${large} 0 ${p(angle, ir)} Z"
      fill="${it.color}"><title>${esc(it.label)}: ${fmt(it.value)} (${(frac * 100).toFixed(1)}%)</title></path>`;
    angle = a2;
  });
  out += `</g><text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="13" font-weight="700" style="fill:var(--text)">${fmtShort(total)}</text></svg>`;
  const legend = `<div class="legend" style="flex-direction:column;gap:5px">${items.map(it =>
    `<span><span class="dot" style="background:${it.color}"></span>${esc(it.label)} — <b>${fmtShort(it.value)}</b></span>`).join("")}</div>`;
  return `<div class="chart-wrap" style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">${out}${legend}</div>`;
}

// A donut with its total in the centre (size 200, inner radius 65). Hovering a
// slice - or its legend line - puts that slice's value and name in the centre,
// in the slice's colour; leaving the chart brings the total back.
function chartPie(items, opts = {}) {
  const size = opts.size || 200, ro = size / 2 - 3, ri = opts.inner || 65, c = size / 2;
  const list = items.filter(it => it.value > 0);
  const total = list.reduce((a, it) => a + it.value, 0);
  if (!total) return `<div class="empty">${t("No data")}</div>`;
  let a0 = -Math.PI / 2;
  const pt = (a, r) => `${(c + r * Math.cos(a)).toFixed(2)},${(c + r * Math.sin(a)).toFixed(2)}`;
  const slices = list.map((it, i) => {
    const frac = it.value / total, a1 = a0 + frac * Math.PI * 2 - (frac >= 1 ? 1e-4 : 0), large = frac > 0.5 ? 1 : 0;
    const d = `M ${pt(a0, ro)} A ${ro} ${ro} 0 ${large} 1 ${pt(a1, ro)} L ${pt(a1, ri)} A ${ri} ${ri} 0 ${large} 0 ${pt(a0, ri)} Z`;
    a0 = a1;
    return `<path class="pie-slice" data-pie-i="${i}" d="${d}" style="fill:${it.color}"><title>${esc(it.label)}: ${fmtRp(it.value)} (${(frac * 100).toFixed(1)}%)</title></path>`;
  }).join("");
  const label = opts.label || t("Total");
  return `<div class="pie" data-total="${total}" data-label="${esc(label)}" data-items='${esc(JSON.stringify(list.map(it => [it.value, it.label, it.color])))}'>
    <div class="pie-fig" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}">${slices}</svg>
      <div class="pie-center" style="width:${ri * 2 - 10}px"><div class="pie-v">${fmtShort(total)}</div><div class="pie-l">${esc(label)}</div></div></div>
    ${opts.legend === false ? "" : `<div class="pie-legend">${list.map((it, i) => `<div class="pie-li" data-pie-i="${i}">
      <span class="dot" style="background:${it.color}"></span><span class="pie-ln">${esc(it.label)}</span><b>${fmtShort(it.value)}</b></div>`).join("")}</div>`}
  </div>`;
}
document.addEventListener("mouseover", e => {
  const hit = e.target.closest && e.target.closest("[data-pie-i]");
  const pie = e.target.closest && e.target.closest(".pie");
  if (!pie) return;
  const items = JSON.parse(pie.dataset.items || "[]"), v = pie.querySelector(".pie-v"), l = pie.querySelector(".pie-l");
  if (hit && items[hit.dataset.pieI]) {
    const [val, lab, col] = items[hit.dataset.pieI];
    v.textContent = fmtShort(val); v.style.color = col; l.textContent = lab;
    pie.querySelectorAll("[data-pie-i]").forEach(x => x.classList.toggle("dim", x.dataset.pieI !== hit.dataset.pieI));
  }
});
document.addEventListener("mouseout", e => {
  const pie = e.target.closest && e.target.closest(".pie");
  if (!pie || (e.relatedTarget && pie.contains(e.relatedTarget))) return;
  const v = pie.querySelector(".pie-v");
  v.textContent = fmtShort(parseFloat(pie.dataset.total)); v.style.color = "";
  pie.querySelector(".pie-l").textContent = pie.dataset.label;
  pie.querySelectorAll(".dim").forEach(x => x.classList.remove("dim"));
});

// Mores design palette — teal family + calm neutrals (one teal accent, restrained)
const PALETTE = ["#00a2b6", "#0a7d8c", "#7fcdd8", "#13a6b8", "#5b6b80", "#1f9d57", "#c87a08", "#9aa6b1"];
const C_REV = "#00a2b6", C_EXP = "#9aa6b1", C_PROFIT = "#1f9d57";
// AR aging bucket colours + status pill classes (Piutang)
const AR_BUCKET_COLOR = { not_due: "#1f9d57", d1_30: "#00a2b6", d31_60: "#c87a08", d61_90: "#d2691e", d90: "#bd362f" };
const AR_STATUS_PILL = { current: "posted", late_1_30: "draft", late_31_60: "draft", late_61_90: "draft", bad: "bad", paid: "inactive" };
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ROLE_LABELS = { admin: "Admin", finance: "Accountant", viewer: "Viewer/Auditor" };
const ROLE_DESC = {
  admin: "full access incl. users & settings",
  finance: "bookkeeping, budgets, projects, bank import",
  viewer: "read-only access to reports",
};

/* ------------------------------------------------------------------ i18n */
// English is the source language; Indonesian translations are looked up by the
// English string. Anything unmapped falls back to English.
const TR = {
  // navigation
  "Dashboard": "Dasbor", "Project HV": "Proyek HV", "Journal Entries": "Jurnal",
  "Bank Import": "Impor Bank", "Budgets": "Anggaran", "Investments": "Investasi",
  "Projects": "Proyek", "Reports": "Laporan", "Settings": "Pengaturan",
  // topbar
  "Company": "Perusahaan", "Year": "Tahun", "Logout": "Keluar",
  "all figures in IDR (Rp)": "semua angka dalam IDR (Rp)",
  // dashboard
  "Consolidated": "Konsolidasi", "All": "Semua",
  "Revenue YTD": "Pendapatan YTD", "Expenses YTD": "Beban YTD", "Net Profit": "Laba Bersih",
  "Working Capital · Today": "Modal Kerja · Hari Ini", "Office Expense": "Biaya Kantor",
  "Cash & Bank": "Kas & Bank", "Receivables": "Piutang", "Payables": "Utang",
  "Budget Used": "Anggaran Terpakai",
  "Monthly Revenue vs Expense — IDR": "Pendapatan vs Beban Bulanan — IDR",
  "Expense Breakdown — Realization vs Budget": "Rincian Beban — Realisasi vs Anggaran",
  "Operating Expenses (6000)": "Beban Operasional (6000)",
  // report / page titles + tabs
  "Financial Reports": "Laporan Keuangan", "Profit & Loss": "Laba Rugi",
  "Cash Flow": "Arus Kas", "Balance Sheet": "Neraca", "Trial Balance": "Neraca Saldo",
  "Budget vs Realization": "Anggaran vs Realisasi",
  "Investment Analysis": "Analisis Investasi", "Bank Import — BCA": "Impor Bank — BCA",
  "Gain vs Budget": "Laba vs Anggaran", "Performance": "Kinerja",
  // dashboard health / ratios / AR-AP (xlsx components)
  "Gross Margin": "Margin Kotor", "Operating Profit": "Laba Operasional",
  "Cash Buffer": "Buffer Kas", "Current Ratio": "Rasio Lancar",
  "Net Margin": "Margin Bersih", "DSO (days)": "DSO (hari)",
  "Cash Buffer (months)": "Buffer Kas (bulan)", "Salary / Revenue": "Rasio Gaji thd Pendapatan",
  "Financial Health Indicators": "Indikator Kesehatan Keuangan",
  "Metric": "Metrik", "Value": "Nilai", "Target": "Target", "Status": "Status",
  "Receivables, Payables & Net Position": "Piutang, Utang & Posisi Bersih",
  "Total Accounts Receivable": "Total Piutang Usaha", "Total Accounts Payable": "Total Hutang Usaha",
  "Risky AR (> 90 days)": "Piutang Berisiko (> 90 hari)",
  "Net Position (AR − AP)": "Posisi Bersih (Piutang − Hutang)",
  "Free Operating Cash": "Kas Bebas Operasional",
  // receivables / AR aging (Piutang)
  "Receivables": "Piutang", "AR Aging (Piutang)": "Daftar Umur Piutang",
  "As of": "Per Tanggal", "Add Invoice": "Tambah Invoice", "Client": "Klien",
  "Invoice": "No. Invoice", "Invoice Date": "Tgl Invoice", "Due Date": "Jatuh Tempo",
  "Amount": "Nilai Invoice", "Outstanding": "Sisa Tagihan", "Not Due": "Belum Jatuh Tempo",
  "Days Late": "Hari Terlambat", "Aging Summary": "Ringkasan Umur Piutang",
  "Bucket": "Kelompok Umur", "TOTAL": "TOTAL", "TOTAL OUTSTANDING": "TOTAL PIUTANG",
  "Risk": "Risiko", "Total Outstanding": "Total Piutang",
  "Current (Lancar)": "Lancar", "Late 1–30 (Terlambat)": "Terlambat 1–30",
  "Late 31–60 (Terlambat)": "Terlambat 31–60", "Late 61–90 (Terlambat)": "Terlambat 61–90",
  "Bad / >90 (Macet)": "Macet (>90)", "Paid (Lunas)": "Lunas",
  "1–30 d": "1–30 hr", "31–60 d": "31–60 hr", "61–90 d": "61–90 hr", "> 90 d": "> 90 hr",
  // payables (AP aging / Hutang)
  "AP Aging (Hutang)": "Daftar Umur Utang", "Add Bill": "Tambah Tagihan",
  "Vendor": "Pemasok", "Bill": "No. Tagihan", "Bill Date": "Tgl Tagihan",
  "Overdue AP (> 90 days)": "Utang Menunggak (> 90 hari)",
  // C-AKUN (7300) dashboard chart
  "C-AKUN (7300) — Budget vs Realization": "C-AKUN (7300) — Anggaran vs Realisasi",
  "account 7300 & its sub-accounts": "akun 7300 & sub-akunnya",
  "No C-AKUN (7300) accounts with activity yet.": "Belum ada akun C-AKUN (7300) dengan aktivitas.",
  "Account": "Akun",
  // account parsing (renamed from Bank Import) + dashboard last-input stamp
  "Account Parsing": "Parsing Akun",
  "Last input": "Input terakhir",
  // Investment Center + contribution margin + discussion
  "Investment Center": "Pusat Investasi",
  "Contribution Margin": "Margin Kontribusi",
  "Entries": "Entri", "Discussion": "Diskusi",
  "Add a comment for the team…": "Tambahkan komentar untuk tim…", "Post": "Kirim",
  // v1.05 — nav sections, project schemes, money tracker labels
  "HV Sections": "Bagian HV", "Devil in Detail": "Rincian Detail", "Admin Panel": "Panel Admin",
  "Project Details": "Detail Proyek",
  "Monthly basis": "Basis Bulanan", "Monthly performance": "Kinerja Bulanan",
  "Total Revenue": "Total Pendapatan", "Total Cost": "Total Biaya",
  "Revenue by account": "Pendapatan per Akun", "Cost by account": "Biaya per Akun",
  "Cost budget": "Anggaran Biaya", "cost budget": "anggaran biaya", "budget": "anggaran",
  "margin": "margin", "Month": "Bulan", "Total": "Total",
  "No revenue posted to this project": "Belum ada pendapatan pada proyek ini",
  "No cost posted to this project": "Belum ada biaya pada proyek ini",
  "Back to project": "Kembali ke proyek", "Date": "Tanggal", "Entry": "Entri",
  "Description": "Keterangan", "Source": "Sumber", "Inputter": "Penginput",
  "Debit": "Debit", "Credit": "Kredit",
  "Outstanding": "Belum Diterima", "Prospectus": "Prospektus",
  "Client / project": "Klien / proyek", "search…": "cari…", "default order": "urutan bawaan",
  "Big to small": "Besar ke kecil", "Small to big": "Kecil ke besar",
  "All phases": "Semua fase", "Clear": "Bersihkan", "of": "dari",
  "Mark as HOT": "Tandai HOT", "HOT — click to cool": "HOT — klik untuk dinginkan",
  // Oracle — weekly cash plan
  "Cash Plan (weekly)": "Rencana Kas (mingguan)",
  "dasar kas / cash basis — money actually moving, not invoiced": "dasar kas — uang yang benar-benar bergerak, bukan yang ditagihkan",
  "Penerimaan (cash in)": "Penerimaan (kas masuk)", "Pengeluaran (cash out)": "Pengeluaran (kas keluar)",
  "Net this month": "Bersih Bulan Ini", "Year to date": "Sejak Awal Tahun",
  "cumulative planned cash": "kas rencana kumulatif", "this month": "bulan ini",
  "Version": "Versi", "Certainty": "Kepastian", "Flow": "Arah", "Add line": "Tambah Baris",
  "Add a plan line": "Tambah Baris Rencana", "Seed from monthly budget": "Isi dari anggaran bulanan",
  "Copy to new draft": "Salin ke draf baru", "Save cash plan": "Simpan Rencana Kas",
  "company level": "tingkat perusahaan", "New plan version": "Versi Rencana Baru",
  "Nothing planned in this block yet.": "Belum ada rencana di blok ini.",
  // Oracle — consult + investment commitments
  "The Oracle": "Sang Oracle", "Ask the Oracle": "Tanya Oracle",
  "Consulting the Oracle…": "Menanyakan Oracle…", "dated items": "item bertanggal",
  "Group rule": "Aturan Grup", "Driven by": "Ditentukan oleh",
  "First below floor": "Pertama di bawah batas", "Cash goes negative": "Kas menjadi negatif",
  "Entity": "Entitas", "Verdict": "Putusan", "Opening cash": "Kas Awal",
  "Buffer floor": "Batas Penyangga", "Worst headroom": "Ruang Terkecil", "Worst day": "Hari Terburuk",
  "Assumptions & warnings": "Asumsi & Peringatan", "Commitment schedule": "Jadwal Komitmen",
  "when the committed money actually leaves": "kapan uang komitmen benar-benar keluar",
  "Committed": "Dikomitmenkan", "Scheduled": "Terjadwal", "Already paid out": "Sudah Dibayarkan",
  "Unscheduled": "Belum Terjadwal", "has no date.": "belum punya tanggal.",
  "Nothing scheduled yet.": "Belum ada jadwal.", "Schedule": "Jadwalkan",
  "Settles": "Jatuh", "Note": "Catatan", "Week": "Minggu", "Year": "Tahun",
  // Oracle page (Ahli Nujum)
  "Ahli Nujum": "Ahli Nujum", "does the budget survive the year?": "apakah anggaran ini bertahan setahun?",
  "Verdict & actions": "Putusan & Tindakan", "Sensitivity & crisis": "Sensitivitas & Krisis",
  "Cash policy": "Kebijakan Kas", "Save cash policy": "Simpan Kebijakan Kas",
  "Recommended action": "Tindakan yang Disarankan", "Short by": "Kurang",
  "at the worst point": "pada titik terburuk", "in": "di",
  "Safe until": "Aman sampai", "about": "sekitar", "weeks": "minggu", "all year": "sepanjang tahun",
  "No safe period at all": "Tidak ada periode aman sama sekali", "never": "tidak pernah",
  "cash is already below zero on the first day of the plan": "kas sudah di bawah nol pada hari pertama rencana",
  "cash is already under the buffer floor on the first day of the plan": "kas sudah di bawah batas aman pada hari pertama rencana",
  "This starts as an opening-balance problem, not a plan problem.": "Ini masalah saldo awal, bukan masalah rencana.",
  "Safe all year": "Aman sepanjang tahun", "Per entity": "Per Entitas",
  "Weekly cash": "Kas Mingguan", "Bound run": "Skenario Terikat",
  "Biggest outflows before the worst day": "Pengeluaran terbesar sebelum hari terburuk",
  "What": "Apa", "No cash plan yet": "Belum ada rencana kas", "Go to Budgets": "Buka Anggaran",
  "How wrong can we be before we are not safe?": "Seberapa meleset sebelum kita tidak aman?",
  "Plan as it stands": "Rencana apa adanya", "min headroom": "ruang terkecil",
  "One-way sensitivity": "Sensitivitas Satu Arah", "widest bar = the thing to manage": "batang terlebar = yang harus dikelola",
  "What could go wrong": "Apa yang bisa meleset", "Impact": "Dampak", "Levels": "Tingkat",
  "Break-even — the number to remember": "Titik Impas — angka yang perlu diingat",
  "Revenue vs expense — the safe region": "Pendapatan vs Biaya — wilayah aman",
  "Not applicable": "Tidak berlaku", "swing": "rentang", "breach": "tembus",
  "Convert the monthly budget into Week 1": "Konversi anggaran bulanan ke Minggu 1",
  "Folds every month of the": "Melipat setiap bulan anggaran",
  "budget into its first week, for company-level and project-level lines alike. Weeks 2-4 are ADDED into week 1, never dropped — the month total is identical before and after, and the result says so.":
    "ke minggu pertamanya, baik level perusahaan maupun level proyek. Minggu 2-4 DITAMBAHKAN ke minggu 1, tidak dibuang — total bulan sama persis sebelum dan sesudah, dan hasilnya menyatakan itu.",
  "A monthly budget tells you the month, not the week. Week 1 is its honest reading and the safest for cash: money out as early as it could go. This is what the Oracle then reads.":
    "Anggaran bulanan memberi tahu bulannya, bukan minggunya. Minggu 1 adalah pembacaan yang jujur dan paling aman untuk kas: uang keluar secepat mungkin. Inilah yang dibaca Ahli Nujum.",
  "All companies I can access": "Semua perusahaan yang bisa saya akses",
  "Fold every month into Week 1": "Lipat semua bulan ke Minggu 1",
  "Fold every month of": "Lipat semua bulan tahun", "into Week 1?": "ke Minggu 1?",
  "account-months folded into Week 1.": "akun-bulan dilipat ke Minggu 1.",
  "Total budget before": "Total anggaran sebelum", "after": "sesudah",
  "unchanged, as it must be.": "tidak berubah, sebagaimana mestinya.",
  "THESE DO NOT MATCH. Do not trust this result.": "TIDAK COCOK. Jangan percayai hasil ini.",
  "How to use": "Cara pakai",
  "SAK EP Harmony": "Harmoni SAK EP",
  "SAK Entitas Privat (IAI, effective 1 Jan 2025) · audit-ready reporting": "SAK Entitas Privat (IAI, berlaku 1 Jan 2025) · laporan siap audit",
  "Financial statements": "Laporan keuangan",
  "Account mapping": "Pemetaan akun",
  "Notes information": "Informasi catatan",
  "Group — consolidated": "Grup — konsolidasian",
  "Excel for the auditor": "Excel untuk auditor",
  "consolidated": "konsolidasian",
  "For the years ended 31 December": "Untuk tahun yang berakhir 31 Desember",
  "in Rupiah": "dalam Rupiah",
  "Expenses by nature": "Beban menurut sifat",
  "harmonized": "selaras",
  "fail": "gagal",
  "accounts confirmed": "akun dikonfirmasi",
  "Attention": "Perhatian",
  "Fails": "Gagal",
  "Mapping": "Pemetaan",
  "Fill in": "Isi",
  "Account → SAK EP line": "Akun → pos SAK EP",
  "accounts in use confirmed": "akun terpakai dikonfirmasi",
  "Only accounts with postings": "Hanya akun yang ada transaksinya",
  "Confirm every suggestion": "Konfirmasi semua saran",
  "SAK EP line": "Pos SAK EP",
  "other kind": "jenis lain",
  "confirmed": "dikonfirmasi",
  "suggested": "saran",
  "employee benefit": "imbalan kerja",
  "Legal form": "Bentuk hukum",
  "Domicile": "Domisili",
  "Principal activities": "Kegiatan usaha utama",
  "Parent / ultimate controlling party": "Entitas induk / pengendali akhir",
  "Authorised for issue on": "Diotorisasi terbit pada",
  "Authorised by": "Diotorisasi oleh",
  "Significant judgements": "Pertimbangan signifikan",
  "Key sources of estimation uncertainty": "Sumber utama ketidakpastian estimasi",
  "Key management personnel compensation (total)": "Kompensasi personel manajemen kunci (total)",
  "Commitments and contingent liabilities": "Komitmen dan liabilitas kontinjensi",
  "Events after the reporting period": "Peristiwa setelah periode pelaporan",
  "First SAK EP year / transition (Bab 35)": "Tahun pertama SAK EP / transisi (Bab 35)",
  "Management has assessed going concern for at least 12 months": "Manajemen telah menilai kelangsungan usaha untuk sekurang-kurangnya 12 bulan",
  "The statements comply with SAK EP in full — an explicit, unreserved statement": "Laporan keuangan mematuhi SAK EP sepenuhnya — pernyataan eksplisit tanpa syarat",
  "Payout schedule & checklist": "Jadwal pembayaran & checklist",
  "Period not closed": "Periode belum ditutup",
  "Overdue": "Terlambat",
  "Paid · not in the ledger": "Dibayar · belum di buku besar",
  "Paid · harmonized": "Dibayar · selaras",
  "Ledger date differs": "Tanggal di buku besar berbeda",
  "Ledger amount differs": "Jumlah di buku besar berbeda",
  "click a person for their projects, involvement and payouts": "klik orang untuk proyek, keterlibatan, dan pembayarannya",
  "Not paid yet": "Belum dibayar",
  "Share of pool": "Porsi pool",
  "team of": "tim",
  "Not on any project yet.": "Belum ada di proyek mana pun.",
  "Add to project": "Tambah ke proyek",
  "Payouts": "Pembayaran",
  "Paid in": "Dibayar pada",
  "Paid on": "Tanggal bayar",
  "Payout schedule": "Jadwal pembayaran",
  "Closed": "Ditutup",
  "Ended · not closed": "Selesai · belum ditutup",
  "Running": "Berjalan",
  "Not started": "Belum mulai",
  "paid in": "dibayar pada",
  "To pay": "Harus dibayar",
  "Close period": "Tutup periode",
  "Reopen": "Buka kembali",
  "Reopened": "Dibuka kembali",
  "Paid amount": "Jumlah dibayar",
  "Ledger": "Buku besar",
  "Find in the ledger": "Cari di buku besar",
  "Find the payment in the ledger": "Cari pembayaran di buku besar",
  "Link": "Tautkan",
  "Remove the link": "Hapus tautan",
  "Base year": "Tahun dasar",
  "Base paid in": "Dasar dibayar pada",
  "Scheme starts": "Skema mulai",
  "Every": "Setiap",
  "Nobody earned anything in this period.": "Tidak ada yang memperoleh apa pun di periode ini.",
  "Close this period? Each person's amount is frozen for payment.": "Tutup periode ini? Jumlah tiap orang dibekukan untuk dibayar.",
  "Reopen this period? Its frozen amounts are dropped and worked out again.": "Buka kembali periode ini? Jumlah yang dibekukan dihapus dan dihitung ulang.",
  "Aging": "Umur piutang",
  "Harmonization": "Harmonisasi",
  "Journal ahead of the module": "Jurnal mendahului modul",
  "Paid in the module, not in the journal": "Lunas di modul, belum di jurnal",
  "Billed amount differs": "Nilai tagihan berbeda",
  "Not linked yet": "Belum ditautkan",
  "Receivable account": "Akun piutang",
  "Payable account": "Akun hutang",
  "chosen": "dipilih",
  "standard": "standar",
  "none - choose one": "belum ada - pilih satu",
  "Change": "Ubah",
  "Journal balance": "Saldo jurnal",
  "Receivables module · outstanding": "Modul piutang · sisa",
  "Payables module · outstanding": "Modul hutang · sisa",
  "Difference": "Selisih",
  "Journal lines naming no": "Baris jurnal tanpa",
  "Paid · module": "Dibayar · modul",
  "Settled · journal": "Lunas · jurnal",
  "Billed · journal": "Ditagih · jurnal",
  "Set Paid to what the journal settled": "Samakan Dibayar dengan pelunasan di jurnal",
  "Harmonize": "Selaraskan",
  "No invoices.": "Tidak ada faktur.",
  "No bills.": "Tidak ada tagihan.",
  "Journal lines on the account that name no": "Baris jurnal di akun ini tanpa",
  "which invoice?": "faktur yang mana?",
  "which bill?": "tagihan yang mana?",
  "bill": "tagihan",
  "invoice / bill": "faktur / tagihan",
  "Nothing to compare in this scope.": "Tidak ada yang dibandingkan pada lingkup ini.",
  "Set Paid in the module to what the journal settled for this one?": "Samakan Dibayar di modul dengan pelunasan di jurnal untuk baris ini?",
  "Linked": "Tertaut",
  "HV database": "Database HV",
  "Dashboard shows": "Dashboard menampilkan",
  "Show this on the dashboard": "Tampilkan ini di dashboard",
  "No live sheet is connected to this SBU": "Belum ada live sheet untuk SBU ini",
  "From the SBU's own Google Sheet": "Dari Google Sheet milik SBU",
  "read again every 5 minutes": "dibaca ulang tiap 5 menit",
  "Ledger details": "Rincian buku besar",
  "No journal line is charged to this investment yet.": "Belum ada baris jurnal untuk investasi ini.",
  "left": "sisa",
  "the same budget the RKAP plans": "anggaran yang sama dengan rencana RKAP",
  "Nothing scheduled yet": "Belum ada jadwal",
  "Budget, schedule and the RKAP agree": "Anggaran, jadwal, dan RKAP selaras",
  "Invested per month": "Investasi per bulan",
  "waterfall up to the budget allocated": "waterfall hingga anggaran yang dialokasikan",
  "Invested in the month": "Investasi bulan itu",
  "Above the budget": "Melebihi anggaran",
  "Total invested": "Total investasi",
  "Budget allocated": "Anggaran dialokasikan",
  "Before": "Sebelum",
  "cumulative": "kumulatif",
  "of budget": "dari anggaran",
  "investment → linked project → budget → spent so far → planned": "investasi → proyek terkait → anggaran → terpakai → rencana",
  "The plan is more than the budget left": "Rencana melebihi sisa anggaran",
  "over budget": "melebihi anggaran",
  "no budget": "tanpa anggaran",
  "Dropped in the RKAP": "Hilang di RKAP",
  "New in the RKAP": "Baru di RKAP",
  "Below this year's pace": "Di bawah laju tahun ini",
  "Well above this year": "Jauh di atas tahun ini",
  "Aligned": "Selaras",
  "budget and actual": "anggaran dan realisasi",
  "month(s) booked in": "bulan tercatat di",
  "full-year pace": "laju setahun",
  "Show aligned accounts too": "Tampilkan juga akun yang selaras",
  "account(s) to look at": "akun perlu dicek",
  "Everything is aligned with": "Semua selaras dengan",
  "in the Budget Center": "di Budget Center",
  "Pace": "Laju",
  "vs budget": "vs anggaran",
  "Investments whose RKAP plan does not fit the budget": "Investasi yang rencana RKAP-nya melebihi anggaran",
  "is planned here - its office costs are this Budget Center's": "direncanakan di sini - biaya kantornya adalah anggaran Budget Center",
  "not aligned with": "tidak selaras dengan",
  "aligned with": "selaras dengan",
  "investment(s) over budget": "investasi melebihi anggaran",
  "Open RKAP harmonization": "Buka harmonisasi RKAP",
  "The RKAP picture must be a JPEG or PNG file": "Gambar RKAP harus berkas JPEG atau PNG",
  "The RKAP picture must be 16:9 (e.g. 1280 × 720, 1920 × 1080)": "Gambar RKAP harus 16:9 (mis. 1280 × 720, 1920 × 1080)",
  "Minimize": "Perkecil",
  "Maximize": "Perbesar",
  "Minimize all": "Perkecil semua",
  "Maximize all": "Perbesar semua",
  "Minimize the sections you do not need - the dashboard remembers": "Perkecil bagian yang tidak perlu - dashboard mengingatnya",
  "click a project for budget vs realization": "klik proyek untuk anggaran vs realisasi",
  "Budget Rev": "Anggaran Pendapatan",
  "Budget Gain": "Anggaran Laba",
  "No project activity": "Tidak ada aktivitas proyek",
  "No activity": "Tidak ada aktivitas",
  "Biometric sign-in": "Masuk biometrik",
  "Sign in with your face or fingerprint instead of the password. Your face or fingerprint never leaves the device - MORES HV keeps only a key that proves it is this device. Set up each laptop or phone once.": "Masuk dengan wajah atau sidik jari, tanpa kata sandi. Wajah atau sidik jari Anda tidak pernah keluar dari perangkat - MORES HV hanya menyimpan kunci yang membuktikan perangkat ini. Atur sekali untuk tiap laptop atau ponsel.",
  "Biometrics do not work on an IP address.": "Biometrik tidak berfungsi pada alamat IP.",
  "Open MORES HV at localhost": "Buka MORES HV di localhost",
  "This browser does not support biometric sign-in.": "Peramban ini tidak mendukung masuk biometrik.",
  "No face or fingerprint reader found on this device. Turn on Windows Hello, Touch ID or Face ID first.": "Tidak ada pemindai wajah atau sidik jari di perangkat ini. Aktifkan Windows Hello, Touch ID atau Face ID dulu.",
  "Device name": "Nama perangkat",
  "Set up this device": "Atur perangkat ini",
  "Device": "Perangkat",
  "Address": "Alamat",
  "Set up": "Diatur",
  "Last used": "Terakhir dipakai",
  "No device set up yet.": "Belum ada perangkat.",
  "A device works only at the address it was set up on": "Perangkat hanya berfungsi di alamat tempat ia diatur",
  "Signed in as": "Masuk sebagai",
  "Biometric sign-in is ready on this device": "Masuk biometrik siap di perangkat ini",
  "This device is already set up.": "Perangkat ini sudah diatur.",
  "Cancelled, or the face / fingerprint check did not pass.": "Dibatalkan, atau pemeriksaan wajah / sidik jari gagal.",
  "Remove this device? It will no longer sign in with biometrics.": "Hapus perangkat ini? Perangkat tidak bisa lagi masuk dengan biometrik.",
  "Device removed": "Perangkat dihapus",
  "SBU cash out": "Kas keluar SBU",
  "SBU cash in": "Kas masuk SBU",
  "Investment Center cash out": "Kas keluar Investment Center",
  "Total outflow · SBU + Investment": "Total arus keluar · SBU + Investasi",
  "Benefit in": "Manfaat masuk",
  "Used / allocated": "Terpakai / dialokasikan",
  "Allocated": "Dialokasikan",
  "No cash figures.": "Belum ada angka kas.",
  "From the live sheet": "Dari live sheet",
  "last line": "baris terakhir",
  "Live sheet not readable": "Live sheet tidak terbaca",
  "from the books": "dari pembukuan",
  "The live sheet has no": "Live sheet tidak punya baris",
  "lines": "",
  "From the books: revenue and cost booked to the SBU's projects": "Dari pembukuan: pendapatan dan biaya yang dibukukan ke proyek SBU",
  "Cash out = entries plus journal lines charged to it; plan = its schedule in the Investment Center.": "Kas keluar = entri ditambah baris jurnal yang dibebankan; rencana = jadwalnya di Investment Center.",
  "Read from the SBU's live Google Sheet": "Dibaca dari Google Sheet live milik SBU",
  "Budget used = the SBU's cost so far this year (COGS, operating cost, depreciation) against its cost budget for the whole year. Amber = ahead of the budget's pace, red = over the year's budget. Point at a picture for its month-by-month cash; click it for the outflow per project. LIVE = read from the SBU's own Google Sheet.": "Anggaran terpakai = biaya SBU tahun ini (HPP, biaya operasional, penyusutan) terhadap anggaran biaya setahun. Kuning = lebih cepat dari laju anggaran, merah = melewati anggaran tahunan. Arahkan ke gambar untuk kas per bulan; klik untuk arus keluar per proyek. LIVE = dibaca dari Google Sheet SBU.",
  "Each picture: budget used (paid — entries plus journal lines charged to it) per budget allocated (the committed amount). Point at a picture for its month-by-month cash.": "Tiap gambar: anggaran terpakai (dibayar — entri ditambah baris jurnal) per anggaran dialokasikan (nilai komitmen). Arahkan ke gambar untuk kas per bulan.",
  "Monthly Cash Flow": "Arus Kas Bulanan",
  "SBU funding": "Pendanaan SBU",
  "SBU funded": "SBU didanai",
  "funded by the RKAP": "didanai oleh RKAP",
  "funds the RKAP": "mendanai RKAP",
  "Funds the RKAP": "Mendanai RKAP",
  "Funded by the RKAP": "Didanai oleh RKAP",
  "Not in the RKAP": "Tidak masuk RKAP",
  "the SBUs fund part of the NCT": "SBU mendanai sebagian NCT",
  "NCT needed": "NCT yang dibutuhkan",
  "from projects": "dari proyek",
  "after the SBU funding": "setelah pendanaan SBU",
  "SBU funding in": "Dana masuk dari SBU",
  "SBU funding mechanism": "Mekanisme pendanaan SBU",
  "Mechanism": "Mekanisme",
  "mechanism": "mekanisme",
  "The SBUs bring more than the NCT needed - the projects have nothing left to cover.": "SBU membawa lebih dari NCT yang dibutuhkan - proyek tidak perlu menutup apa pun lagi.",
  "Start from the SBU forecast": "Mulai dari proyeksi SBU",
  "Fill each SBU with its own forecast for the year (net cash per month, from the SBU model) - nothing is saved until you press Save": "Isi tiap SBU dengan proyeksinya sendiri untuk tahun itu (kas bersih per bulan, dari model SBU) - belum tersimpan sampai Simpan ditekan",
  "Choose how each SBU takes part in": "Pilih bagaimana tiap SBU ikut dalam",
  "its contribution pays part of the NCT, so the projects need to bring less": "kontribusinya membayar sebagian NCT, sehingga proyek cukup membawa lebih sedikit",
  "its money need is added to what the company must spend": "kebutuhan dananya ditambahkan ke belanja perusahaan",
  "or leave it out.": "atau tidak diikutkan.",
  "No SBU in the scope - add them in the SBU section.": "Tidak ada SBU dalam cakupan - tambahkan di bagian SBU.",
  "filled from their forecast": "diisi dari proyeksinya",
  "Edit picture": "Ubah gambar",
  "Standard: at least": "Standar: minimal",
  "up to": "hingga",
  "the picture is kept at full resolution. The painted scenes are 1200 × 800 and look softer at this size.": "gambar disimpan dalam resolusi penuh. Lukisan berukuran 1200 × 800 dan tampak kurang tajam pada ukuran ini.",
  "The RKAP picture must be at least": "Gambar RKAP minimal",
  "this one is": "gambar ini",
  "Opening": "Pembuka",
  "SEE RKAP": "LIHAT RKAP",
  "INPUT RKAP": "INPUT RKAP",
  "Change the opening picture": "Ganti gambar pembuka",
  "The picture shown when RKAP opens. Upload one of your own, or pick a painted scene.": "Gambar yang tampil saat RKAP dibuka. Unggah gambar sendiri, atau pilih lukisan.",
  "Your own picture": "Gambar sendiri",
  "Painted scene": "Lukisan",
  "Painted scenes": "Lukisan",
  "Upload a picture": "Unggah gambar",
  "Back to the default": "Kembali ke bawaan",
  "RKAP opening picture": "Gambar pembuka RKAP",
  "Opening picture": "Gambar pembuka",
  "the picture shown when RKAP opens": "gambar yang tampil saat RKAP dibuka",
  "Add division": "Tambah divisi",
  "Division name": "Nama divisi",
  "Delete this division": "Hapus divisi ini",
  "At most 12 divisions": "Paling banyak 12 divisi",
  "What the gross is made of": "Susunan nilai kotor",
  "Cuts": "Potongan",
  "annual target setting for the year after": "penetapan target tahunan untuk tahun setelah",
  "under The Oracle": "di bawah The Oracle",
  "Input": "Input",
  "Phase 1": "Fase 1",
  "Phase 2": "Fase 2",
  "Investment program": "Nilai investasi program",
  "Structured sharing scheme": "Skema Pembagian Terstruktur",
  "the corporate reserve - fail-safe": "cadangan korporat - pengaman",
  "Expected profit": "Nilai Keuntungan yang diharapkan",
  "Phase 1 + 2 + BNS": "Fase 1 + 2 + BNS",
  "COGS in projects": "Nilai COGS dalam proyek",
  "of net": "dari nilai bersih",
  "from": "dari",
  "actuals": "realisasi",
  "Cuts (tax, negotiation, etc.)": "Potongan (pajak, negosiasi, dll)",
  "of gross": "dari nilai kotor",
  "Net project value": "Nilai bersih proyek",
  "govt sectors": "sektor pemerintah",
  "Gross project value": "Nilai proyek",
  "project / contract / pagu": "proyek / kontrak / pagu",
  "net + cuts": "bersih + potongan",
  "ANNUAL TARGET SETTING": "PENETAPAN TARGET TAHUNAN",
  "YEAR": "TAHUN",
  "Worked backwards from what the company must spend: the offices (Phase 1) and the investment program (Phase 2) are 80%, the BNS reserve 20% - together the profit the projects must bring (NCT). Add the projects' cost and the cuts to get the gross project value each division has to win.": "Dihitung mundur dari yang harus dibelanjakan perusahaan: kantor (Fase 1) dan program investasi (Fase 2) adalah 80%, cadangan BNS 20% - bersama menjadi laba yang harus dibawa proyek (NCT). Tambahkan biaya proyek dan potongan untuk mendapat nilai proyek kotor yang harus dimenangkan tiap divisi.",
  "Nothing is planned for": "Belum ada rencana untuk",
  "yet. Fill the office costs and the investment program on the Input tab - they are saved into the": "Isi biaya kantor dan program investasi di tab Input - tersimpan ke",
  "Budget Center and Investment Center.": "Budget Center dan Investment Center.",
  "Required NCT": "NCT yang dibutuhkan",
  "profit the projects must bring": "laba yang harus dibawa proyek",
  "Planned NCT": "NCT terencana",
  "project budget(s)": "anggaran proyek",
  "Gap to cover": "Selisih yang harus ditutup",
  "covered": "tertutup",
  "Gross to win": "Nilai kotor yang harus dimenangkan",
  "all divisions": "semua divisi",
  "Phase 1 · Officio": "Fase 1 · Officio",
  "per office": "per kantor",
  "offices budgeted": "kantor dianggarkan",
  "6000 accounts, from the": "akun 6000, dari",
  "account": "akun",
  "Phase 1 total": "Total fase 1",
  "Depreciation (65xx) is shown but not counted: it is not money that leaves.": "Penyusutan (65xx) ditampilkan tetapi tidak dihitung: bukan uang yang keluar.",
  "not counted": "tidak dihitung",
  "Phase 2 · Investment program": "Fase 2 · Program investasi",
  "the chain in the Investment Center": "rantai di Investment Center",
  "investment → linked project → committed → spent so far → planned": "investasi → proyek terkait → komitmen → terpakai → rencana",
  "Investment": "Investasi",
  "Linked project": "Proyek terkait",
  "Spent so far": "Terpakai",
  "Planned": "Rencana",
  "no linked project": "tanpa proyek terkait",
  "No investment in the scope.": "Tidak ada investasi dalam cakupan.",
  "Phase 2 total": "Total fase 2",
  "Targets per division vs the": "Target per divisi vs proyek",
  "Target gross": "Target kotor",
  "Target NCT": "Target NCT",
  "Gap": "Selisih",
  "covered by the": "tertutup oleh proyek",
  "every other sector + unassigned": "sektor lain + belum ditentukan",
  "No": "Belum ada",
  "project budget in this division yet - budget the projects in the Budget Center for": "anggaran proyek di divisi ini - anggarkan proyeknya di Budget Center untuk",
  "Money needed per month": "Kebutuhan dana per bulan",
  "RKAP settings": "Pengaturan RKAP",
  "decided in the BOD meeting": "diputuskan dalam rapat BOD",
  "COGS, % of net": "COGS, % dari bersih",
  "Cuts, % of gross": "Potongan, % dari kotor",
  "Phase 1 / Phase 2 target (%)": "Target fase 1 / fase 2 (%)",
  "Count depreciation (65xx) in Phase 1": "Hitung penyusutan (65xx) di fase 1",
  "Divisions": "Divisi",
  "shares add up to 100%; a project goes to the division of its sector, unassigned to the last one": "porsi berjumlah 100%; proyek masuk ke divisi sektornya, yang belum ditentukan ke divisi terakhir",
  "Save settings": "Simpan pengaturan",
  "Start from": "Mulai dari",
  "Fill the grid with this year's budget - nothing is saved until you press Save": "Isi tabel dengan anggaran tahun ini - belum tersimpan sampai menekan Simpan",
  "Save into": "Simpan ke",
  "Saved straight into the": "Tersimpan langsung ke",
  "(company level, no project). A changed month lands in week 1 of that month; an unchanged month keeps its weeks.": "(tingkat perusahaan, tanpa proyek). Bulan yang diubah masuk ke minggu 1; bulan yang tidak berubah tetap.",
  "schedule for": "jadwal untuk",
  "(what The Oracle reads). A changed month lands in week 1, keeping its certainty.": "(yang dibaca The Oracle). Bulan yang diubah masuk ke minggu 1, kepastiannya tetap.",
  "depreciation": "penyusutan",
  "This office has no 6000 cost account.": "Kantor ini tidak punya akun biaya 6000.",
  "No investment in the scope - add them in the Investment Center.": "Tidak ada investasi dalam cakupan - tambahkan di Investment Center.",
  "line(s) filled from": "baris diisi dari",
  "check them, then Save": "periksa, lalu Simpan",
  "month(s) changed": "bulan diubah",
  "Composition": "Komposisi",
  "Choose projects": "Pilih proyek",
  "Show everything": "Tampilkan semua",
  "hand-picked": "dipilih manual",
  "every figure below is this composition only": "semua angka di bawah hanya komposisi ini",
  "Every project in the scope": "Semua proyek dalam cakupan",
  "pick sectors (several allowed) or projects to see a composition only": "pilih sektor (boleh beberapa) atau proyek untuk melihat komposisinya saja",
  "Tick the projects that make up the composition. Sectors chosen on the bar narrow this list.": "Centang proyek yang membentuk komposisi. Sektor yang dipilih di bar mempersempit daftar ini.",
  "Pick at least one project": "Pilih minimal satu proyek",
  "no contract value yet: set it in Project Details → Edit project": "nilai kontrak belum ada: atur di Project Details → Edit project",
  "Synced with Project Details: the same projects, sectors and contract values (set on the project; blank shows —), and the same revenue and cost per project as its own screen. COGS is every cost account tagged to the project — the 5000 and 6000 families alike. Gross profit is realized revenue less that cost.": "Sinkron dengan Project Details: proyek, sektor dan nilai kontrak yang sama (diatur di proyek; kosong tampil —), serta pendapatan dan biaya per proyek yang sama dengan layarnya sendiri. COGS adalah seluruh akun biaya yang ditandai ke proyek — keluarga 5000 maupun 6000. Laba kotor adalah pendapatan terealisasi dikurangi biaya tersebut.",
  "more queued behind them": "lagi mengantre",
  "with no open invoice": "tanpa invoice terbuka",
  "Live sheet": "Sheet live",
  "Invoices": "Invoice",
  "Live": "Live",
  "Not reading": "Tidak terbaca",
  "data up to": "data sampai",
  "read": "dibaca",
  "Total expenses": "Total beban",
  "Profit (loss)": "Laba (rugi)",
  "of revenue": "dari pendapatan",
  "asset purchases": "pembelian aset",
  "balance sheet": "neraca",
  "Average expense / month": "Rata-rata beban / bulan",
  "month(s) with data": "bulan berisi data",
  "line(s)": "baris",
  "Revenue and expenses by month": "Pendapatan dan beban per bulan",
  "Cost structure": "Struktur biaya",
  "Top accounts": "Akun terbesar",
  "By project": "Per project",
  "Lines in the sheet": "Baris di sheet",
  "Open in Google Sheets": "Buka di Google Sheets",
  "Open live sheet": "Buka sheet live",
  "Connect": "Hubungkan",
  "Connect a Google Sheet": "Hubungkan Google Sheet",
  "Sheet template": "Template sheet",
  "Links": "Link",
  "Further sources": "Sumber lainnya",
  "Add a link": "Tambah link",
  "Save & read the sheet": "Simpan & baca sheet",
  "Disconnect the sheet": "Putuskan sheet",
  "Live sheet & sources": "Sheet live & sumber",
  "Connect this SBU to its Google Sheet": "Hubungkan SBU ini ke Google Sheet-nya",
  "Reading the sheet…": "Membaca sheet…",
  "All projects": "Semua project",
  "All lines": "Semua baris",
  "Expense": "Beban",
  "Capex": "Capex",
  "Deposit": "Deposit",
  "Balance sheet": "Neraca",
  "Validated from the journal": "Tervalidasi dari jurnal",
  "payments linked to invoices": "pembayaran tertaut ke invoice",
  "payment(s) found in the journal": "pembayaran ditemukan di jurnal",
  "No payment waiting": "Tidak ada pembayaran menunggu",
  "Payment found": "Pembayaran ditemukan",
  "All invoices": "Semua invoice",
  "Started": "Mulai",
  "payment(s) to validate": "pembayaran untuk divalidasi",
  "validate": "validasi",
  "Payments found in the journal": "Pembayaran ditemukan di jurnal",
  "Payment found in the journal": "Pembayaran ditemukan di jurnal",
  "For invoice": "Untuk invoice",
  "Received in full — mark Paid": "Diterima penuh — tandai Lunas",
  "Partial payment — keep open": "Pembayaran sebagian — tetap terbuka",
  "Not an invoice payment": "Bukan pembayaran invoice",
  "Create the invoice": "Buat invoice",
  "Payment validated": "Pembayaran tervalidasi",
  "Set aside": "Disisihkan",
  "Validated": "Tervalidasi",
  "Payments from the journal": "Pembayaran dari jurnal",
  "paid in full": "lunas",
  "partial": "sebagian",
  "undo": "batalkan",
  "Undone": "Dibatalkan",
  "Received so far": "Diterima sejauh ini",
  "payment(s) found in the journal - waiting for validation": "pembayaran ditemukan di jurnal - menunggu validasi",
  "Payments first": "Pembayaran dulu",
  "same amount": "nilai sama",
  "matches the invoice": "sesuai invoice",
  "a little under (tax withheld?)": "sedikit kurang (dipotong pajak?)",
  "part of the invoice": "sebagian dari invoice",
  "more than the invoice": "lebih dari invoice",
  "No project": "Tanpa project",
  "Close menu": "Tutup menu",
  "Monthly spending": "Pengeluaran bulanan",
  "Account details": "Detail akun",
  "realization vs budget by month": "realisasi vs anggaran per bulan",
  "Realization YTD": "Realisasi YTD",
  "Cumulative": "Kumulatif",
  "budget so far": "anggaran s.d. bulan ini",
  "show the whole year": "tampilkan setahun penuh",
  "Click a month for its entries. Realization follows the dashboard's project-company / booking-entity toggle.": "Klik bulan untuk melihat entrinya. Realisasi mengikuti pilihan perusahaan proyek / entitas pembukuan di dashboard.",
  "Short code (dashboard tile)": "Kode singkat (ubin dashboard)",
  "auto from the name": "otomatis dari nama",
  "Interest / profit sharing": "Bunga / bagi hasil",
  "what is repaid on top of the base amount": "yang dibayar di atas pokok",
  "None": "Tidak ada",
  "Interest": "Bunga",
  "Profit sharing": "Bagi hasil",
  "Rate": "Tarif",
  "Interest is": "Bunga dihitung",
  "% a year, over the term": "% per tahun, sepanjang jangka waktu",
  "a flat %, once": "% flat, sekali",
  "Profit base (Rp)": "Dasar bagi hasil (Rp)",
  "blank = the base amount": "kosong = pokok",
  "Base": "Pokok",
  "interest": "bunga",
  "profit share": "bagi hasil",
  "Total to repay": "Total pengembalian",
  "outstanding": "sisa",
  "a year": "per tahun",
  "flat": "flat",
  "No scheme — only the base amount is repaid.": "Tanpa skema — hanya pokok yang dibayar.",
  "Interest or profit share on top of the base": "Bunga atau bagi hasil di atas pokok",
  "+ Interest / PS": "+ Bunga / BH",
  "Total to repay = base + interest or profit share (set per invoice/bill in Edit). Outstanding = total to repay − paid. Status and aging are computed from the As-of date vs each Due Date.": "Total pengembalian = pokok + bunga atau bagi hasil (diatur per tagihan di Edit). Sisa = total pengembalian − dibayar. Status dan umur dihitung dari tanggal As-of terhadap Jatuh Tempo.",
  "d": "h",
  "Collapse menu": "Ciutkan menu",
  "Hide menu": "Sembunyikan menu",
  "Show menu": "Tampilkan menu",
  "Expand menu": "Lebarkan menu",
  "Download Excel": "Unduh Excel",
  "of budget used": "anggaran terpakai",
  "no budget set": "belum ada anggaran",
  "per project, by sector": "per proyek, per sektor",
  "NCT = gross profit over realized revenue.": "NCT = laba kotor dibagi pendapatan terealisasi.",
  "Gain over revenue": "Laba dibagi pendapatan",
  "Subtotal": "Subtotal",
  "Click a picture for its cash in, cash out and outflow per project.": "Klik gambar untuk kas masuk, kas keluar dan pengeluaran per proyek.",
  "Budget used = the SBU's cost so far this year (COGS, operating cost, depreciation) against its cost budget for the whole year. Amber = ahead of the budget's pace, red = over the year's budget. Click a picture for its cash in, cash out and outflow per project.": "Anggaran terpakai = biaya SBU tahun ini (HPP, biaya operasional, penyusutan) terhadap anggaran biaya setahun penuh. Kuning = lebih cepat dari laju anggaran, merah = melebihi anggaran setahun. Klik gambar untuk kas masuk, kas keluar dan pengeluaran per proyek.",
  "Projects of": "Proyek milik",
  "from its linked projects": "dari proyek yang ditautkan",
  "Only the projects linked to this SBU": "Hanya proyek yang ditautkan ke SBU ini",
  "Source company": "Perusahaan sumber",
  "Automatic — company of the linked projects": "Otomatis — perusahaan dari proyek yang ditautkan",
  "Cash in": "Kas masuk",
  "Cash out": "Kas keluar",
  "Outflow per project": "Pengeluaran per proyek",
  "linked": "ditautkan",
  "No projects belong to this SBU yet — link them in the SBU's report settings or pick a source company.": "Belum ada proyek di SBU ini — tautkan di pengaturan laporan SBU atau pilih perusahaan sumber.",
  "Read like the SBU report's cash flow: revenue booked to these projects is cash in, cost booked to them is cash out (depreciation left out). Every company's books are read, so a cost booked in MDA but tagged to an NX project counts here.": "Dibaca seperti arus kas laporan SBU: pendapatan yang dicatat ke proyek ini = kas masuk, biaya yang dicatat = kas keluar (tanpa penyusutan). Buku semua perusahaan dibaca, jadi biaya yang dicatat di MDA tetapi ditandai ke proyek NX ikut dihitung.",
  "No data": "Tidak ada data",
  "Devil in Detail — Petty Cash Monit, Grab Business Input & the corporate credit card": "Devil in Detail — Petty Cash Monit, Grab Business Input & kartu kredit perusahaan",
  "Total MORES cost · operating expenses (6000)": "Total biaya MORES · beban operasional (6000)",
  "spent": "terpakai",
  "topped up": "diisi",
  "balance": "saldo",
  "Spent": "Terpakai",
  "still owed": "masih terutang",
  "Corporate credit card": "Kartu kredit perusahaan",
  "charged": "ditagihkan",
  "paid off": "dilunasi",
  "Charged": "Ditagihkan",
  "No corporate credit card account (1170) in this scope.": "Tidak ada akun kartu kredit perusahaan (1170) di cakupan ini.",
  "Grab": "Grab",
  "no Grab Payable account": "tidak ada akun Grab Payable",
  "Grab bills the company later, so each booking is Dr the cost account (Food to Food & Beverage, Transport and Express to Transportation) / Cr Grab Payable of the company — MDA by default. At month end, when the bill is paid: Dr Grab Payable (+ Dr Grab Admin Fee if any) / Cr the bank.": "Grab menagih perusahaan belakangan, jadi setiap pesanan dicatat Dr akun biaya (Food ke Makan & Minum, Transport dan Express ke Transportasi) / Cr Grab Payable perusahaan — bawaan MDA. Di akhir bulan, saat tagihan dibayar: Dr Grab Payable (+ Dr Grab Admin Fee bila ada) / Cr bank.",
  "Credited to": "Dikreditkan ke",
  "This company has no Grab Payable account yet.": "Perusahaan ini belum punya akun Grab Payable.",
  "Create Grab Payable": "Buat Grab Payable",
  "Pay the Grab bill": "Bayar tagihan Grab",
  "still owed to Grab": "masih terutang ke Grab",
  "Bill amount": "Jumlah tagihan",
  "Grab admin fee": "Biaya admin Grab",
  "Paid from": "Dibayar dari",
  "Reference": "Referensi",
  "Grab statement no.": "No. tagihan Grab",
  "Book the payment": "Catat pembayaran",
  "Books Dr": "Mencatat Dr",
  "Dr": "Dr",
  "Cr the bank — posted at once.": "Cr bank — langsung diposting.",
  "Enter the bill amount": "Isi jumlah tagihan",
  "This company has no Grab Admin Fee account": "Perusahaan ini tidak punya akun Grab Admin Fee",
  "Grab bill paid": "Tagihan Grab dibayar",
  "Grab for Business bill paid": "Tagihan Grab for Business dibayar",
  "Payment booked": "Pembayaran dicatat",
  "Grab Payable (credited) ": "Grab Payable (dikreditkan) ",
  "Remuneration": "Remunerasi",
  "Type 1 — partner deal": "Tipe 1 — kesepakatan partner",
  "Type 2 — Finance sets PM": "Tipe 2 — Finance menetapkan PM",
  "Type 3": "Tipe 3",
  "STP — BOD-defined": "STP — ditetapkan BOD",
  "Project Manager": "Manajer Proyek",
  "Team member": "Anggota tim",
  "Bringer": "Pembawa proyek",
  "Partner": "Partner",
  "BOD": "BOD",
  "Team pool": "Pool tim",
  "Partner share": "Bagian partner",
  "BOD share": "Bagian BOD",
  "Bringer fee": "Fee pembawa proyek",
  "Analyst": "Analis",
  "Consultant": "Konsultan",
  "Payout per project": "Pembayaran per proyek",
  "People & grades": "Orang & grade",
  "Simulation": "Simulasi",
  "Scheme": "Skema",
  "per project — shares use GP, bringer fees use project value": "per proyek — bagian dari GP, fee pembawa dari nilai proyek",
  "Which gross profit the shares use": "Laba kotor mana yang dipakai",
  "Whole project life": "Sepanjang umur proyek",
  "only": "saja",
  "assumed": "diasumsikan",
  "below min GP": "di bawah GP minimum",
  "min GP met": "GP minimum tercapai",
  "Projects with a scheme": "Proyek dengan skema",
  "whole project life": "sepanjang umur proyek",
  "Team BONUS pool": "Pool BONUS tim",
  "Partner / BOD": "Partner / BOD",
  "Bringer fees": "Fee pembawa proyek",
  "People paid": "Orang yang dibayar",
  "click a project for its team and each person's share": "klik proyek untuk tim dan bagian tiap orang",
  "Project value": "Nilai proyek",
  "Office": "Kantor",
  "Team": "Tim",
  "contract value": "nilai kontrak",
  "revenue": "pendapatan",
  "BOD sets": "ditetapkan BOD",
  "after agent": "setelah agen",
  "no team yet": "belum ada tim",
  "No project has a remuneration scheme yet — set one below or in Project Details.": "Belum ada proyek dengan skema remunerasi — atur di bawah atau di Detail Proyek.",
  "Paid per person": "Dibayar per orang",
  "Grade": "Grade",
  "Nobody is on a project team yet.": "Belum ada orang di tim proyek.",
  "Scheme not set yet": "Skema belum diatur",
  "Pick the type here or in Project Details → Edit project. The project value then picks the tier (Low / Medium / High).": "Pilih tipe di sini atau di Detail Proyek → Ubah proyek. Nilai proyek lalu menentukan tingkat (Low / Medium / High).",
  "— not set —": "— belum diatur —",
  "Scheme saved": "Skema tersimpan",
  "no sector": "tanpa sektor",
  "value": "nilai",
  "revenue — no contract value set": "pendapatan — nilai kontrak belum diisi",
  "set the type below": "atur tipe di bawah",
  "min": "min",
  "agent": "agen",
  "not paid": "tidak dibayar",
  "of value": "dari nilai",
  "Agent": "Agen",
  "Team & payout": "Tim & pembayaran",
  "Role": "Peran",
  "Involvement": "Keterlibatan",
  "Points": "Poin",
  "sample": "contoh",
  "Remove from the team": "Hapus dari tim",
  "Nobody on this project yet.": "Belum ada orang di proyek ini.",
  "add people in People & grades first": "tambahkan orang di Orang & grade dulu",
  "Add to team": "Tambah ke tim",
  "Scheme of this project": "Skema proyek ini",
  "also in Project Details → Edit project": "juga di Detail Proyek → Ubah proyek",
  "Type": "Tipe",
  "STP team pool (% of GP)": "Pool tim STP (% dari GP)",
  "blank = no agent": "kosong = tanpa agen",
  "Save scheme": "Simpan skema",
  "Remove the sample people": "Hapus orang contoh",
  "Full name": "Nama lengkap",
  "Add person": "Tambah orang",
  "Earned": "Diperoleh",
  "inactive": "tidak aktif",
  "No one yet — add the consultants, or try the Simulation tab with made-up names.": "Belum ada — tambahkan konsultan, atau coba tab Simulasi dengan nama karangan.",
  "Grades": "Grade",
  "A person's points on a project = their grade's weight × their involvement. The team pool is split by points.": "Poin seseorang di proyek = bobot grade × keterlibatannya. Pool tim dibagi menurut poin.",
  "Person added": "Orang ditambahkan",
  "Remove every sample person and their places on project teams?": "Hapus semua orang contoh dan tempat mereka di tim proyek?",
  "removed": "dihapus",
  "Grades saved": "Grade tersimpan",
  "Edit person": "Ubah orang",
  "Delete this person and their places on project teams?": "Hapus orang ini dan tempatnya di tim proyek?",
  "Made-up people": "Orang karangan",
  "Projects (highest GP first)": "Proyek (GP tertinggi dulu)",
  "Projects with no scheme count as": "Proyek tanpa skema dihitung sebagai",
  "Run simulation": "Jalankan simulasi",
  "New names": "Nama baru",
  "Random names and teams on your real projects' actual gross profit — nothing is saved. Projects that already have a scheme keep it.": "Nama dan tim acak di atas laba kotor aktual proyek Anda — tidak ada yang disimpan. Proyek yang sudah punya skema memakai skemanya.",
  "The made-up team": "Tim karangan",
  "Keep these names as sample people": "Simpan nama ini sebagai orang contoh",
  "GP": "GP",
  "Below the minimum GP — the team pool is not paid.": "Di bawah GP minimum — pool tim tidak dibayar.",
  "No project with a positive gross profit in this scope.": "Tidak ada proyek dengan laba kotor positif di cakupan ini.",
  "What each person would earn": "Yang akan diperoleh tiap orang",
  "sample people added — find them in People & grades": "orang contoh ditambahkan — lihat di Orang & grade",
  "Remuneration scheme": "Skema remunerasi",
  "Shares use GP. Bringer fees use project value.": "Bagian memakai GP. Fee pembawa memakai nilai proyek.",
  "Min. GP": "GP min.",
  "Not set": "Belum diatur",
  "of GP": "dari GP",
  "team + BOD": "tim + BOD",
  "Within the pool": "Di dalam pool",
  "Type 1: the partner is PM; office fixed at 60%, partner and team negotiate within 40%. Type 2: Finance sets the PM; the project value picks Low (< Rp100m), Medium (Rp100m–Rp1bn) or High (Rp1bn–Rp5bn), and above Rp5bn it is an STP. Type 3: Low below Rp500m, High from Rp500m.": "Tipe 1: partner adalah PM; kantor tetap 60%, partner dan tim bernegosiasi dalam 40%. Tipe 2: Finance menetapkan PM; nilai proyek menentukan Low (< Rp100jt), Medium (Rp100jt–Rp1M) atau High (Rp1M–Rp5M), dan di atas Rp5M menjadi STP. Tipe 3: Low di bawah Rp500jt, High mulai Rp500jt.",
  "Agent, if used:": "Agen, jika dipakai:",
  "of the project value, from the office's share. Eligibility (min GP) is separate from the bringer award.": "dari nilai proyek, diambil dari bagian kantor. Kelayakan (GP minimum) terpisah dari penghargaan pembawa proyek.",
  "Agent, if used (2.5% of project value, from the office's share)": "Agen, jika dipakai (2,5% nilai proyek, dari bagian kantor)",
  "name — leave blank when there is no agent": "nama — kosongkan bila tanpa agen",
  "No remuneration scheme yet — set it in Edit project": "Belum ada skema remunerasi — atur di Ubah proyek",
  "more cash & bank account(s) are counted too, with nothing in them yet.": "akun kas & bank lain juga dihitung, belum ada saldonya.",
  "Dashboard “Cash & Bank” accounts": "Akun “Kas & Bank” di dasbor",
  "Count every cash & bank account": "Hitung semua akun kas & bank",
  "Every cash & bank (11xx) account counts toward Cash & Bank — on the CEO Dashboard, its cash control and the Oracle — unless you untick it here. A credit card (1170) is a debt, so it is left out unless ticked. A new account counts from its first entry.": "Setiap akun kas & bank (11xx) dihitung sebagai Kas & Bank — di Dasbor CEO, kontrol kas dan Oracle — kecuali Anda hilangkan centangnya di sini. Kartu kredit (1170) adalah utang, jadi tidak dihitung kecuali dicentang. Akun baru langsung dihitung sejak entri pertamanya.",
  "Until now this screen kept a list of the only accounts to count": "Sebelumnya layar ini menyimpan daftar satu-satunya akun yang dihitung",
  "That list hid every entry on any other cash or bank account, so it has been retired — untick here what should stay out.": "Daftar itu menyembunyikan setiap entri di akun kas atau bank lain, jadi sudah dihentikan — hilangkan centang di sini untuk yang tidak dihitung.",
  "sits in account(s) left out of Cash & Bank": "ada di akun yang tidak dihitung sebagai Kas & Bank",
  "Count": "Hitung",
  "Code": "Kode",
  "By company": "Per perusahaan",
  "Balance today": "Saldo hari ini",
  "credit card": "kartu kredit",
  "No 11xx cash/bank accounts": "Tidak ada akun kas/bank 11xx",
  "Counted as Cash & Bank today": "Dihitung sebagai Kas & Bank hari ini",
  "Cash & Bank accounts saved — dashboard updated": "Akun Kas & Bank tersimpan — dasbor diperbarui",
  "account(s) with money, counted": "akun berisi saldo, dihitung",
  "left out": "tidak dihitung",
  "balances up to": "saldo sampai",
  "Every cash & bank account counts unless it is switched off in Settings → Cash & Bank; credit cards are a debt and stay out.": "Setiap akun kas & bank dihitung kecuali dimatikan di Pengaturan → Kas & Bank; kartu kredit adalah utang dan tidak dihitung.",
  "Counted": "Dihitung",
  "counted": "dihitung",
  "Settings → Cash & Bank": "Pengaturan → Kas & Bank",
  "Cash & Bank — accounts": "Kas & Bank — akun",
  "Use this painted scene instead of the uploaded picture? The uploaded picture is removed.": "Pakai lukisan ini menggantikan gambar yang diunggah? Gambar yang diunggah akan dihapus.",
  "The Raising": "Pembangunan",
  "stone by stone, the work goes up.": "batu demi batu, pekerjaan berdiri.",
  "The Aqueduct": "Akuaduk",
  "public works that carry a city for a hundred years.": "pekerjaan umum yang menopang kota seratus tahun.",
  "The Academy": "Akademi",
  "where the research is written and the advice is weighed.": "tempat riset ditulis dan nasihat ditimbang.",
  "The Signal Towers": "Menara Sinyal",
  "systems that carry the message from hill to hill.": "sistem yang membawa pesan dari bukit ke bukit.",
  "The Festival": "Festival",
  "a night the whole town remembers.": "malam yang diingat seluruh kota.",
  "The Herald's Square": "Alun-alun Bentara",
  "the message, written large where everyone passes.": "pesan, ditulis besar di tempat semua orang lewat.",
  "The Quarry": "Tambang Batu",
  "raw material, cut to the plan.": "bahan mentah, dipotong sesuai rencana.",
  "The Town Hall": "Balai Kota",
  "the client's house, where the contract is signed.": "rumah klien, tempat kontrak ditandatangani.",
  "The Courier Road": "Jalan Kurir",
  "the invoice rides out to the client.": "tagihan berangkat menuju klien.",
  "The Toll Gate": "Gerbang Tol",
  "every gate wants its stamp before it opens.": "setiap gerbang minta cap sebelum terbuka.",
  "The Treasury": "Perbendaharaan",
  "where the SPM and the SP2D are signed.": "tempat SPM dan SP2D ditandatangani.",
  "The Market": "Pasar",
  "where the deal was struck.": "tempat kesepakatan dibuat.",
  "The Customs House": "Rumah Pabean",
  "papers checked, cargo cleared.": "dokumen diperiksa, muatan lolos.",
  "The Ferry": "Penyeberangan",
  "the money crossing back to our bank.": "uang menyeberang kembali ke bank kita.",
  "— not typed yet —": "— belum ada tipe —",
  "SBU type": "Tipe SBU",
  "All types": "Semua tipe",
  "Not typed": "Tanpa tipe",
  "SaaS": "SaaS",
  "Event Based (INTEL)": "Berbasis Event (INTEL)",
  "Media Owned (Creative)": "Media Milik Sendiri (Kreatif)",
  "SEAL - SECTIONS": "SEAL - SECTIONS",
  "Edit SBU & picture": "Ubah SBU & gambar",
  "Edit SBU": "Ubah SBU",
  "SBU saved": "SBU tersimpan",
  "Drivers, cost lines and linked projects stay in Model settings & drivers.": "Driver, baris biaya dan proyek tertaut tetap di Pengaturan model & driver.",
  "Choose a project:": "Pilih proyek:",
  "DONE": "SELESAI",
  "fixed in Project Details": "ditetapkan di Detail Proyek",
  "No contract value yet — the Money Tracker has nothing to follow": "Belum ada nilai kontrak — Money Tracker tidak punya acuan",
  "of its cost budget": "dari anggaran biayanya",
  "Revenue invoicing": "Penagihan pendapatan",
  "Edit project & picture": "Ubah proyek & gambar",
  "Not planned for invoicing in the Money Tracker yet": "Belum direncanakan penagihannya di Money Tracker",
  "No invoices in the Money Tracker yet": "Belum ada tagihan di Money Tracker",
  "Invoiced": "Ditagihkan",
  "termin(s)": "termin",
  "received": "diterima",
  "In the Money Tracker now": "Di Money Tracker sekarang",
  "Project Details is the mother: the contract value is fixed on the project, and its invoices in the Money Tracker are planned from it.": "Detail Proyek adalah induknya: nilai kontrak ditetapkan di proyek, dan tagihannya di Money Tracker direncanakan dari situ.",
  "ledger revenue": "pendapatan di buku besar",
  "Left to plan": "Sisa untuk direncanakan",
  "Set the contract value first": "Isi nilai kontrak dulu",
  "Save on the project": "Simpan di proyek",
  "Termins in the Money Tracker": "Termin di Money Tracker",
  "Termin": "Termin",
  "No termin yet.": "Belum ada termin.",
  "Plan the remaining": "Rencanakan sisa",
  "Split into": "Bagi menjadi",
  "Create in the Money Tracker": "Buat di Money Tracker",
  "Back to the harmonization check": "Kembali ke pengecekan harmonisasi",
  "Contract value saved on the project": "Nilai kontrak tersimpan di proyek",
  "Title": "Judul",
  "Invoice No": "No. Invoice",
  "Amount (Rp)": "Jumlah (Rp)",
  "termin(s) created in the Money Tracker": "termin dibuat di Money Tracker",
  "invoicing process per project — Project Details sets the amounts": "proses penagihan per proyek — nilainya dari Detail Proyek",
  "Is every invoice in line with its project in Project Details?": "Apakah setiap tagihan selaras dengan proyeknya di Detail Proyek?",
  "Harmonization check": "Cek harmonisasi",
  "invoice(s)": "tagihan",
  "No invoice matches these filters.": "Tidak ada tagihan yang cocok dengan filter.",
  "No invoice tracks yet — plan them from a project's Revenue invoicing in Project Details.": "Belum ada tagihan — rencanakan dari Penagihan pendapatan di Detail Proyek.",
  "Click a picture to open the invoice's phases — Pre-administration → Contract → Ongoing → Reports → SPM → SPP → Approval → KASDA → SP2D → Done. The bar under each picture is its 12 phases.": "Klik gambar untuk membuka fase tagihan — Pra-administrasi → Kontrak → Berjalan → Laporan → SPM → SPP → Persetujuan → KASDA → SP2D → Selesai. Bilah di bawah gambar adalah 12 fasenya.",
  "Disharmonized": "Tidak harmonis",
  "Needs attention": "Perlu perhatian",
  "Not set up for invoicing yet": "Belum disiapkan untuk penagihan",
  "Use the project's sector": "Pakai sektor proyek",
  "Move it to the project's company": "Pindahkan ke perusahaan proyek",
  "Mark the project Done": "Tandai proyek Selesai",
  "invoice": "tagihan",
  "Open invoice": "Buka tagihan",
  "Harmonized": "Harmonis",
  "invoice tracks checked": "tagihan dicek",
  "disharmonized": "tidak harmonis",
  "need attention": "perlu perhatian",
  "not set up yet": "belum disiapkan",
  "Project Details is the mother: its contract value is fixed, and the Money Tracker's invoices must add up to it, sit in the project's company, carry its sector and close with it.": "Detail Proyek adalah induknya: nilai kontraknya tetap, dan tagihan di Money Tracker harus berjumlah sama, berada di perusahaan proyek, membawa sektornya dan selesai bersamanya.",
  "project(s) with no contract value and no invoice": "proyek tanpa nilai kontrak dan tanpa tagihan",
  "Every invoice is in line with its project.": "Setiap tagihan selaras dengan proyeknya.",
  "Harmonization check — Project Details vs Money Tracker": "Cek harmonisasi — Detail Proyek vs Money Tracker",
  "Mark this project Done in Project Details?": "Tandai proyek ini Selesai di Detail Proyek?",
  "Fixed": "Diperbaiki",
  "Invoiced, but no contract value": "Ditagihkan, tapi tanpa nilai kontrak",
  "No contract value, no invoices": "Tanpa nilai kontrak, tanpa tagihan",
  "Contract not planned for invoicing": "Kontrak belum direncanakan penagihannya",
  "Part of the contract has no invoice": "Sebagian kontrak belum ada tagihannya",
  "Invoices exceed the contract": "Tagihan melebihi kontrak",
  "Project Done, invoices still open": "Proyek selesai, tagihan masih berjalan",
  "Fully received, project still open": "Sudah diterima penuh, proyek masih terbuka",
  "Received but not booked": "Diterima tapi belum dibukukan",
  "Invoice without a project": "Tagihan tanpa proyek",
  "Billed by another company": "Ditagih oleh perusahaan lain",
  "Sector flag differs from the project": "Sektor berbeda dari proyek",
  "contract": "kontrak",
  "this invoice is": "tagihan ini",
  "no contract value set on the project": "proyek belum punya nilai kontrak",
  "Contract": "Kontrak",
  "in Project Details": "di Detail Proyek",
  "other invoices": "tagihan lain",
  "room": "sisa",
  "This project has no contract value in Project Details yet.": "Proyek ini belum punya nilai kontrak di Detail Proyek.",
  "Jakarta Cost Office": "Biaya Kantor Jakarta",
  "Safe": "Aman",
  "Watch": "Perhatian",
  "Not safe": "Tidak aman",
  "checking…": "memeriksa…",
  "over 90 days": "lebih dari 90 hari",
  "net margin": "margin bersih",
  "as of": "per",
  "minimum": "minimum",
  "the Oracle's cash policy": "kebijakan kas Oracle",
  "no minimum set in the Oracle": "belum ada minimum di Oracle",
  "Every other tile is switched off in Settings → Dashboard.": "Kotak lain dimatikan di Pengaturan → Dasbor.",
  "Monthly revenue tracker": "Pelacak pendapatan bulanan",
  "OPERATING EXPENSES (6000) · REALIZATION VS BUDGET": "BEBAN OPERASIONAL (6000) · REALISASI VS ANGGARAN",
  "Office cost": "Biaya kantor",
  "rent · utilities · admin": "sewa · utilitas · admin",
  "No operating expenses": "Tidak ada beban operasional",
  "Click an account to see its month-by-month realization vs budget.": "Klik akun untuk melihat realisasi vs anggaran per bulan.",
  "Reading…": "Membaca…",
  "budget used": "anggaran terpakai",
  "report error": "laporan galat",
  "no cost budget": "tanpa anggaran biaya",
  "Budget used = the SBU's cost so far this year (COGS, operating cost, depreciation) against its cost budget for the whole year. Amber = ahead of the budget's pace, red = over the year's budget. Click a picture to open the SBU.": "Anggaran terpakai = biaya SBU tahun ini sejauh ini (HPP, biaya operasional, penyusutan) dibanding anggaran biaya setahun penuh. Kuning = lebih cepat dari laju anggaran, merah = melewati anggaran setahun. Klik gambar untuk membuka SBU.",
  "allocated": "dialokasikan",
  "more in the Investment Center": "lainnya di Investment Center",
  "Each picture: budget used (paid — entries plus journal lines charged to it) per budget allocated (the committed amount).": "Setiap gambar: anggaran terpakai (dibayar — entri ditambah baris jurnal yang dibebankan) per anggaran dialokasikan (jumlah komitmen).",
  "The Watchtower": "Menara Pengawas",
  "sees every signal before the market does.": "melihat setiap sinyal sebelum pasar melihatnya.",
  "The Forge": "Bengkel Tempa",
  "where the product is hammered into shape.": "tempat produk ditempa menjadi bentuk.",
  "The Harbor": "Pelabuhan",
  "where the goods leave and the money comes home.": "tempat barang berangkat dan uang pulang.",
  "The Citadel": "Benteng",
  "stone by stone, the infrastructure that holds a region up.": "batu demi batu, infrastruktur yang menopang sebuah wilayah.",
  "The Observatory": "Observatorium",
  "reads the sky of data and charts the course.": "membaca langit data dan memetakan arah.",
  "The Caravan": "Kafilah",
  "carries the offer to new markets across the sand.": "membawa penawaran ke pasar baru melintasi gurun.",
  "The Orchard": "Kebun Buah",
  "plant today, harvest leaders in five years.": "tanam hari ini, panen pemimpin lima tahun lagi.",
  "The Bridge": "Jembatan",
  "two banks, one road — a partnership carries both sides.": "dua tepi, satu jalan — kemitraan menopang kedua sisi.",
  "The Alchemist's Tower": "Menara Alkemis",
  "research that turns lead into a new line of business.": "riset yang mengubah timah menjadi lini bisnis baru.",
  "The Village Well": "Sumur Desa",
  "money that comes back as goodwill.": "uang yang kembali sebagai niat baik.",
  "The Banner Keep": "Benteng Panji",
  "ground taken, and held.": "wilayah direbut, dan dipertahankan.",
  "The Windmill": "Kincir Angin",
  "the reserve that keeps on grinding.": "cadangan yang terus berputar.",
  "Picture": "Gambar",
  "a painted scene, or a picture of its own": "lukisan pemandangan, atau gambar sendiri",
  "Change my picture": "Ganti gambar saya",
  "Upload my own picture": "Unggah gambar sendiri",
  "Remove my picture": "Hapus gambar saya",
  "An uploaded picture is shown instead of the scene. PNG, JPG, WebP or GIF — resized to 1280 px.": "Gambar yang diunggah tampil menggantikan lukisan. PNG, JPG, WebP atau GIF — diperkecil ke 1280 px.",
  "Remove this picture? The painted scene is shown again.": "Hapus gambar ini? Lukisan pemandangan tampil kembali.",
  "Previous": "Sebelumnya",
  "Pictures": "Gambar",
  "List": "Daftar",
  "pick one on the right, double-click or press Open to go in": "pilih di kanan, klik dua kali atau tekan Buka untuk masuk",
  "Choose your Special Business Unit:": "Pilih Special Business Unit Anda:",
  "Open SBU": "Buka SBU",
  "Launched": "Diluncurkan",
  "Not launched yet": "Belum diluncurkan",
  "must be profitable by": "harus untung paling lambat",
  "Open the SBU dashboard": "Buka dasbor SBU",
  "Model verdict": "Putusan model",
  "Breaks even in": "Balik modal pada",
  "No break-even inside the model's horizon": "Tidak balik modal dalam horizon model",
  "Needs": "Butuh",
  "of funding before it pays back": "pendanaan sebelum balik modal",
  "of the year's cost budget used": "anggaran biaya setahun terpakai",
  "No cost budget on this SBU's projects yet": "Belum ada anggaran biaya pada proyek SBU ini",
  "Special Business Unit · is it good, and does it make real profit?": "Special Business Unit · apakah bagus, dan benar-benar untung?",
  "long-horizon initiatives that mature into projects": "inisiatif jangka panjang yang tumbuh menjadi proyek",
  "Choose an initiative:": "Pilih inisiatif:",
  "Open detail": "Buka detail",
  "Detail": "Detail",
  "Edit": "Ubah",
  "Budget used": "Anggaran terpakai",
  "No budget allocated yet — set the committed amount": "Belum ada anggaran dialokasikan — isi jumlah komitmen",
  "of the commitment has no payment date — the Oracle cannot see when it leaves": "dari komitmen belum punya tanggal bayar — Oracle tidak tahu kapan uang keluar",
  "Every rupiah of the commitment has a payment date": "Setiap rupiah komitmen sudah punya tanggal bayar",
  "Paid back": "Sudah balik modal",
  "benefits cover": "manfaat menutup",
  "Benefits so far": "Manfaat sejauh ini",
  "payback": "pengembalian",
  "Matures into project": "Tumbuh menjadi proyek",
  "Horizon": "Horizon",
  "years": "tahun",
  "since": "sejak",
  "Show or hide the budget path": "Tampilkan atau sembunyikan jalur anggaran",
  "By": "Sampai",
  "the budget planned": "anggaran merencanakan",
  "CEO Dashboard": "Dasbor CEO",
  "Reading cash, projects, SBUs and investments…": "Membaca kas, proyek, SBU dan investasi…",
  "Cash control": "Kontrol kas",
  "all forecast": "semua proyeksi",
  "CLOSING CASH · RP BILLION": "KAS AKHIR · RP MILIAR",
  "Above minimum": "Di atas minimum",
  "Below minimum": "Di bawah minimum",
  "Inspect accounts": "Periksa akun",
  "Actual": "Aktual",
  "Forecast": "Proyeksi",
  "Minimum": "Minimum",
  "Year-end forecast": "Proyeksi akhir tahun",
  "below the minimum from": "di bawah minimum mulai",
  "Actual = cash & bank in the ledger; forecast = the last actual closing plus the Budget Center's net for each month; minimum = the Oracle's cash policy.": "Aktual = kas & bank di buku besar; proyeksi = saldo aktual terakhir ditambah selisih anggaran (Budget Center) tiap bulan; minimum = kebijakan kas Oracle.",
  "Balances before": "Saldo sebelum",
  "Month by month": "Per bulan",
  "Budget net": "Selisih anggaran",
  "Minimum per company": "Minimum per perusahaan",
  "Cash & bank accounts": "Akun kas & bank",
  "Project highlights": "Sorotan proyek",
  "Delayed": "Terlambat",
  "In SPM process": "Dalam proses SPM",
  "days late": "hari terlambat",
  "due": "jatuh tempo",
  "Nothing here.": "Tidak ada.",
  "more in the Money Tracker": "lainnya di Money Tracker",
  "Delayed = a track past its phase's planned days. In SPM process = between SPM and SP2D, the payment stretch. Done = paid, or the project is marked Done.": "Terlambat = track melewati rencana hari fasenya. Dalam proses SPM = antara SPM dan SP2D, tahap pembayaran. Selesai = sudah dibayar, atau proyek ditandai Selesai.",
  "SBU tracker": "Pelacak SBU",
  "Health": "Kesehatan",
  "No SBU yet.": "Belum ada SBU.",
  "Health = the SBU report's indicators: KRITIS · PERHATIAN · AMAN. Click an SBU to open its dashboard.": "Kesehatan = indikator laporan SBU: KRITIS · PERHATIAN · AMAN. Klik SBU untuk membuka dasbornya.",
  "HOT — click to unstar": "HOT — klik untuk melepas bintang",
  "Star as HOT": "Tandai HOT",
  "Budget (scheduled)": "Anggaran (terjadwal)",
  "Paid": "Dibayar",
  "Initiative": "Inisiatif",
  "milestones": "milestone",
  "No investments yet.": "Belum ada investasi.",
  "Budget = the payment schedule set on each investment. Paid = entries plus every journal line charged to the investment. Starred HOT items stay on top.": "Anggaran = jadwal pembayaran tiap investasi. Dibayar = entri ditambah setiap baris jurnal yang dibebankan ke investasi. Item HOT berbintang selalu di atas.",
  "no project / investment": "tanpa proyek / investasi",
  "Project / Investment": "Proyek / Investasi",
  "HOT investments are pinned on the CEO Dashboard": "Investasi HOT disematkan di Dasbor CEO",
  "entries": "entri",
  "Charged in the ledger": "Dibebankan di buku besar",
  "journal lines tagged to this investment (Account Parsing or a journal)": "baris jurnal yang ditandai ke investasi ini (Account Parsing atau jurnal)",
  "Main company": "Perusahaan utama",
  "Account Parsing opens on it, and it is the default company wherever All is selected.": "Account Parsing dibuka pada perusahaan ini, dan menjadi perusahaan bawaan saat Semua dipilih.",
  "Quarterly sheet": "Lembar kuartalan",
  "— your Q4 cash-drive layout: per week NAME | KODE | VALUE. NAME is the project or investment, KODE the account number, VALUE positive for revenue and negative for cost. Filled with the quarter's budget.": "— format cash drive Q4 Anda: per minggu NAMA | KODE | NILAI. NAMA = proyek atau investasi, KODE = nomor akun, NILAI positif untuk pendapatan dan negatif untuk biaya. Terisi anggaran kuartal tersebut.",
  "Quarter": "Kuartal",
  "Download quarterly sheet": "Unduh lembar kuartalan",
  "row(s) book on their own KODE": "baris dibukukan pada KODE-nya sendiri",
  "the rest": "sisanya",
  "money in books to": "uang masuk dibukukan ke",
  "row(s) named a project or investment and are tagged to it": "baris menyebut proyek atau investasi dan ditandai ke sana",
  "project": "proyek",
  "by sector": "per sektor",
  "All sectors": "Semua sektor",
  "Unassigned": "Belum ditentukan",
  "— unassigned —": "— belum ditentukan —",
  "projects": "proyek",
  "active": "aktif",
  "on hold": "ditahan",
  "Sector": "Sektor",
  "Sector — saved at once": "Sektor — langsung tersimpan",
  "Sector saved": "Sektor disimpan",
  "Cost": "Biaya",
  "Close-out report: gross profit, then every account's lines": "Laporan penutupan: laba kotor, lalu baris setiap akun",
  "Close-out report (PDF)": "Laporan penutupan (PDF)",
  "Page 1: gross profit with its chart and table · page 2 on: every account and its lines.": "Halaman 1: laba kotor dengan grafik dan tabelnya · halaman 2 dst.: setiap akun beserta barisnya.",
  "The close-out report (PDF) is made once this project is marked Done.": "Laporan penutupan (PDF) dibuat setelah proyek ini ditandai Selesai.",
  "Sector (project type)": "Sektor (jenis proyek)",
  "saved on the project, so Project Details shows the same sector": "disimpan pada proyeknya, jadi Detail Proyek menampilkan sektor yang sama",
  "kept on this track until it is linked to a project": "disimpan di track ini sampai ditautkan ke proyek",
  "Project types": "Jenis proyek",
  "the sector each project belongs to": "sektor tiap proyek",
  "Project Details groups its projects by these, and the Money Tracker can flag a track with one. Changes save as you make them.": "Detail Proyek mengelompokkan proyek menurut jenis ini, dan Money Tracker bisa menandai track dengannya. Perubahan langsung tersimpan.",
  "Colour": "Warna",
  "Name": "Nama",
  "Tracks without a project": "Track tanpa proyek",
  "In use": "Dipakai",
  "Move up": "Naik",
  "Move down": "Turun",
  "Still in use — switch it off instead": "Masih dipakai — nonaktifkan saja",
  "No project types yet.": "Belum ada jenis proyek.",
  "e.g. Infrastructure": "mis. Infrastruktur",
  "Add project type": "Tambah jenis proyek",
  "Saved": "Tersimpan",
  "Delete this project type?": "Hapus jenis proyek ini?",
  "Deleted": "Dihapus",
  "Project type added": "Jenis proyek ditambahkan",
  "Add picture": "Tambah gambar",
  "Change picture": "Ganti gambar",
  "Remove": "Hapus",
  "Shown beside the name in the list. PNG, JPG, WebP or GIF — resized to 480 px.": "Ditampilkan di samping nama pada daftar. PNG, JPG, WebP atau GIF — diperkecil ke 480 px.",
  "It is saved together with the new record.": "Gambar disimpan bersama data baru.",
  "That file is not a picture the browser can read": "File itu bukan gambar yang bisa dibaca browser",
  "Picture saved": "Gambar disimpan",
  "Picture removed": "Gambar dihapus",
  "Remove this picture?": "Hapus gambar ini?",
  "Prev": "Sebelumnya",
  "Next": "Berikutnya",
  "Showing": "Menampilkan",
  "page": "halaman",
  "Scenario": "Skenario",
  "weekly rows": "baris mingguan",
  "every budget line as it stands right now": "setiap baris anggaran seperti saat ini",
  "The Pythia on her tripod at Delphi, answering two petitioners": "Pythia di atas tripod di Delphi, menjawab dua pemohon",
  "CONSULT WITH ORACLE": "KONSULTASI DENGAN ORACLE",
  "Consulted at": "Dikonsultasikan pukul",
  "press again to re-read the budget": "tekan lagi untuk membaca ulang anggaran",
  "The Oracle is reading the budget…": "Oracle sedang membaca anggaran…",
  "The Oracle has not been consulted on this reading yet.": "Oracle belum dikonsultasikan untuk bacaan ini.",
  "Press CONSULT WITH ORACLE: it reads the budget exactly as it stands now and answers whether cash survives the year.": "Tekan KONSULTASI DENGAN ORACLE: Oracle membaca anggaran persis seperti saat ini dan menjawab apakah kas bertahan sepanjang tahun.",
  "draft": "draf",
  "approved": "disetujui",
  "scenario": "skenario",
  "P&L YTD": "L/R YTD",
  "Project Tracker": "Tracker Proyek",
  "Health Indicators": "Indikator Kesehatan",
  "SaaS Performance": "Kinerja SaaS",
  "Report settings": "Pengaturan laporan",
  "Forecast model": "Model proyeksi",
  "SaaS model": "Model SaaS",
  "Model settings & drivers": "Pengaturan model & driver",
  "Finance report": "Laporan keuangan",
  "The six-sheet finance report, like the NX-Sentimind template": "Laporan keuangan enam sheet, seperti template NX-Sentimind",
  "no net burn": "tidak ada burn",
  "Bulan": "Bulan",
  "Hari": "Hari",
  "Update": "Update",
  "closed through": "ditutup sampai",
  "no closed month in this year yet": "belum ada bulan yang ditutup tahun ini",
  "where this number comes from": "asal angka ini",
  "entered": "diisi",
  "ledger": "buku besar",
  "money tracker": "money tracker",
  "INDIKATOR KESEHATAN KEUANGAN": "INDIKATOR KESEHATAN KEUANGAN",
  "This SBU has no linked projects, so there is no ledger behind the report. Link its projects on Model settings & drivers.": "SBU ini belum punya proyek tertaut, jadi laporan tidak punya dasar buku besar. Tautkan proyeknya di Pengaturan model & driver.",
  "Dalam target": "Dalam target",
  "Perlu monitoring": "Perlu monitoring",
  "Tindakan segera": "Tindakan segera",
  "Perbarui setiap tutup bulan": "Perbarui setiap tutup bulan",
  "Indikator": "Indikator",
  "Nilai Aktual": "Nilai Aktual",
  "Batas AMAN (🟢)": "Batas AMAN (🟢)",
  "Batas PERHATIAN (🟡)": "Batas PERHATIAN (🟡)",
  "Catatan & Rekomendasi Direksi": "Catatan & Rekomendasi Direksi",
  "Interpretasi & Tindakan": "Interpretasi & Tindakan",
  "HPP / COGS YTD": "HPP YTD",
  "Gross profit YTD": "Laba kotor YTD",
  "OPEX YTD": "OPEX YTD",
  "Net profit YTD": "Laba bersih YTD",
  "tax est.": "estimasi pajak",
  "Show every month": "Tampilkan setiap bulan",
  "Variance: revenue and profit rows read actual − budget; cost rows read budget − actual, so red is always bad.": "Variance: baris pendapatan dan laba = aktual − anggaran; baris biaya = anggaran − aktual, jadi merah selalu buruk.",
  "KATEGORI": "KATEGORI",
  "PENDAPATAN (REVENUE)": "PENDAPATAN (REVENUE)",
  "TOTAL PENDAPATAN": "TOTAL PENDAPATAN",
  "HARGA POKOK PENJUALAN (HPP / COGS)": "HARGA POKOK PENJUALAN (HPP / COGS)",
  "Project Based:": "Berbasis Proyek:",
  "TOTAL HPP": "TOTAL HPP",
  "LABA KOTOR (GROSS PROFIT)": "LABA KOTOR (GROSS PROFIT)",
  "BIAYA OPERASIONAL (OPEX)": "BIAYA OPERASIONAL (OPEX)",
  "TOTAL OPEX": "TOTAL OPEX",
  "Pajak Penghasilan (est.)": "Pajak Penghasilan (est.)",
  "LABA BERSIH (NET PROFIT)": "LABA BERSIH (NET PROFIT)",
  "Actual = posted journal lines tagged to the SBU's projects; budget = the Budget Center rows on those projects. Revenue and HPP are split by the kind of project (client project or SaaS product) set in Report settings; the account codes behind each line are in brackets and can be changed there too. Tax is estimated on the year-to-date and full-year profit only.": "Aktual = jurnal terposting yang ditandai ke proyek SBU; anggaran = baris Budget Center pada proyek tersebut. Pendapatan dan HPP dipisah menurut jenis proyek (proyek klien atau produk SaaS) di Pengaturan laporan; kode akun tiap baris ada di dalam kurung dan bisa diubah di sana. Pajak hanya diestimasi atas laba YTD dan setahun penuh.",
  "Cash In Total": "Total Kas Masuk",
  "Cash Out Total": "Total Kas Keluar",
  "Net Cash": "Kas Bersih",
  "Posisi Kas (opening + net)": "Posisi Kas (saldo awal + bersih)",
  "opening": "saldo awal",
  "Burn rate": "Burn rate",
  "bln": "bln",
  "gross": "bruto",
  "Monthly Summary": "Ringkasan Bulanan",
  "Cash In": "Kas Masuk",
  "Cash Out": "Kas Keluar",
  "Ending Balance": "Saldo Akhir",
  "Net Cash Flow": "Arus Kas Bersih",
  "Every expense type": "Semua jenis biaya",
  "Every project": "Semua proyek",
  "Search description or reference": "Cari keterangan atau referensi",
  "Every posted revenue and cost line on the SBU's projects, as the workbook lists them; depreciation is left out because it is not cash. Rows after the closing month are shown faded and are not in the totals.": "Setiap baris pendapatan dan biaya terposting pada proyek SBU, seperti di workbook; penyusutan tidak dimasukkan karena bukan kas. Baris setelah bulan penutupan ditampilkan pudar dan tidak masuk total.",
  "PROYEK": "PROYEK",
  "NILAI KONTRAK": "NILAI KONTRAK",
  "BUDGET BIAYA": "BUDGET BIAYA",
  "REALISASI BIAYA": "REALISASI BIAYA",
  "RISIKO": "RISIKO",
  "Nama Proyek": "Nama Proyek",
  "Klien": "Klien",
  "Mulai": "Mulai",
  "Selesai": "Selesai",
  "Nilai Kontrak": "Nilai Kontrak",
  "Terbayar": "Terbayar",
  "Risiko": "Risiko",
  "No linked projects.": "Tidak ada proyek tertaut.",
  "RINGKASAN PIPELINE & COLLECTION": "RINGKASAN PIPELINE & COLLECTION",
  "Total Nilai Pipeline": "Total Nilai Pipeline",
  "Total Invoice Terkirim": "Total Invoice Terkirim",
  "Total Terbayar": "Total Terbayar",
  "Budget = Budget Center rows on the project; realisation = posted cost lines up to the closing month (5100-01 Direct, 5100-02 Non Direct, 5100-03 Material, everything else Fixed/Misc). Gross margin = (contract − realised cost) ÷ contract, or on revenue when no contract value is set. Invoice comes from the Money Tracker unless typed in Report settings; paid is the revenue the ledger has received unless typed.": "Budget = baris Budget Center pada proyek; realisasi = biaya terposting sampai bulan penutupan (5100-01 Direct, 5100-02 Non Direct, 5100-03 Material, sisanya Fixed/Misc). Gross margin = (kontrak − realisasi biaya) ÷ kontrak, atau atas pendapatan bila nilai kontrak kosong. Invoice dari Money Tracker kecuali diisi di Pengaturan laporan; terbayar = pendapatan yang diterima di buku besar kecuali diisi.",
  "PRIORITAS TINDAKAN DIREKSI": "PRIORITAS TINDAKAN DIREKSI",
  "Urgensi": "Urgensi",
  "Tindakan yang Diperlukan": "Tindakan yang Diperlukan",
  "No actions yet.": "Belum ada tindakan.",
  "Suggested from the KRITIS indicators. Write the board's own actions on Report settings and they replace these.": "Saran dari indikator KRITIS. Tulis tindakan direksi sendiri di Pengaturan laporan dan itu akan menggantikan saran ini.",
  "Terkini": "Terkini",
  "Pelanggan": "Pelanggan",
  "Rata-rata": "Rata-rata",
  "Aktual": "Aktual",
  "Customers (end)": "Pelanggan (akhir)",
  "METRIK": "METRIK",
  "Customer Awal Bulan": "Customer Awal Bulan",
  "Pelanggan Baru (Akuisisi)": "Pelanggan Baru (Akuisisi)",
  "Churned (Berhenti)": "Churned (Berhenti)",
  "Customer Akhir Bulan": "Customer Akhir Bulan",
  "assumes churn": "asumsi churn",
  "when none": "bila nol",
  "Benchmark SaaS Sehat: Churn < 5%/bln | LTV/CAC > 3x | NRR > 100% | MRR Growth > 15%/bln.": "Benchmark SaaS Sehat: Churn < 5%/bln | LTV/CAC > 3x | NRR > 100% | MRR Growth > 15%/bln.",
  "Customers, CAC spend and any MRR figure you type come from Report settings. A blank MRR actual is the revenue booked on the SBU's SaaS projects that month; a blank MRR budget is their revenue budget.": "Pelanggan, biaya CAC dan MRR yang Anda ketik berasal dari Pengaturan laporan. MRR aktual yang kosong = pendapatan yang dibukukan pada proyek SaaS SBU bulan itu; MRR budget kosong = anggaran pendapatannya.",
  "the report": "laporannya",
  "Report name on the banner": "Nama laporan di banner",
  "Subtitle": "Subjudul",
  "Closed through (month)": "Ditutup sampai (bulan)",
  "blank = last complete month": "kosong = bulan terakhir yang selesai",
  "Opening cash, 1 January (Rp)": "Kas awal, 1 Januari (Rp)",
  "Headcount (for revenue per employee)": "Jumlah karyawan (untuk pendapatan per karyawan)",
  "Income tax estimate (%)": "Estimasi pajak penghasilan (%)",
  "Churn assumed for LTV when nobody churned (%)": "Churn asumsi LTV bila tidak ada churn (%)",
  "Customers at the start of the year": "Pelanggan di awal tahun",
  "per linked project": "per proyek tertaut",
  "Kind decides where revenue and HPP land on the P&L: a client project or the SaaS product. Blank amounts fall back to what the system knows (shown faded).": "Jenis menentukan letak pendapatan dan HPP di L/R: proyek klien atau produk SaaS. Nilai kosong memakai angka dari sistem (ditampilkan pudar).",
  "Kind": "Jenis",
  "Client project": "Proyek klien",
  "SaaS product": "Produk SaaS",
  "Link projects on Model settings & drivers first.": "Tautkan proyek dulu di Pengaturan model & driver.",
  "month by month": "per bulan",
  "What the ledger cannot count. Leave MRR blank to use the SaaS projects' booked revenue and budget.": "Hal yang tidak bisa dihitung buku besar. Kosongkan MRR untuk memakai pendapatan dan anggaran proyek SaaS.",
  "New customers": "Pelanggan baru",
  "Churned": "Berhenti",
  "CAC spend (Rp)": "Biaya akuisisi (Rp)",
  "targets and notes": "target dan catatan",
  "Percentages in %. ‘Actual’ overrides the computed value (use it for what the ledger cannot measure, such as NRR). A blank note uses the automatic one.": "Persentase dalam %. ‘Aktual’ menggantikan nilai hitungan (pakai untuk yang tidak bisa diukur buku besar, seperti NRR). Catatan kosong memakai catatan otomatis.",
  "Better when": "Lebih baik bila",
  "Actual (override)": "Aktual (manual)",
  "Catatan": "Catatan",
  "higher": "lebih tinggi",
  "lower": "lebih rendah",
  "Add an action": "Tambah tindakan",
  "which accounts make each line": "akun pembentuk setiap baris",
  "Account code prefixes, comma separated; the longest match wins, so 5 on Others Cost only takes what no other HPP line claimed. Type - to leave a line empty. Anything left over lands on Other Operating Expense, so the P&L always adds up to the ledger.": "Awalan kode akun, dipisah koma; kecocokan terpanjang menang, jadi 5 pada Others Cost hanya mengambil yang tidak diklaim baris HPP lain. Ketik - untuk mengosongkan baris. Sisanya masuk Other Operating Expense, jadi L/R selalu sama dengan buku besar.",
  "Section": "Bagian",
  "Line label": "Label baris",
  "Account codes": "Kode akun",
  "Accounts found this year": "Akun yang ditemukan tahun ini",
  "Save report settings": "Simpan pengaturan laporan",
  "Report settings saved": "Pengaturan laporan disimpan",
  "Liquidity & Solvency": "Likuiditas & Solvabilitas",
  "Profitability": "Profitabilitas",
  "Operations & Projects": "Operasional & Proyek",
  "Cash vs Burn Rate": "Kas vs Burn Rate",
  "Outstanding Invoice": "Invoice Tertunggak",
  "Cash Position": "Posisi Kas",
  "Net Profit Margin": "Margin Laba Bersih",
  "EBITDA Margin": "Margin EBITDA",
  "Project Gross Margin": "Margin Kotor Proyek",
  "MRR vs Target": "MRR vs Target",
  "MRR Growth MoM": "Pertumbuhan MRR MoM",
  "Churn Rate": "Churn Rate",
  "LTV / CAC Ratio": "Rasio LTV / CAC",
  "NRR (Net Revenue Retention)": "NRR (Net Revenue Retention)",
  "Project Pipeline": "Pipeline Proyek",
  "Burn Rate (monthly)": "Burn Rate (bulanan)",
  "DSO — Days Sales Outstanding": "DSO — Days Sales Outstanding",
  "Revenue per Employee": "Pendapatan per Karyawan",
  "days": "hari",
  "Expense Breakdown": "Rincian Beban",
  "Devil in Detail — Petty Cash Monit & Grab Business Input": "Devil in Detail — Petty Cash Monit & Input Grab Business",
  "Whole year": "Setahun penuh",
  "Reading the ledger…": "Membaca buku besar…",
  "Petty Cash Monit usage": "Penggunaan Petty Cash Monit",
  "Money out of petty cash, by the cost account it was spent on.": "Uang keluar dari petty cash, menurut akun biaya tempat uang itu dipakai.",
  "No Petty Cash Monit account (1130) in this scope.": "Tidak ada akun Petty Cash Monit (1130) di cakupan ini.",
  "Grab Business Input usage": "Penggunaan Input Grab Business",
  "By type": "Per jenis",
  "By person": "Per orang",
  "Petty Cash Monit — money in and out": "Petty Cash Monit — uang masuk dan keluar",
  "Opening balance": "Saldo awal",
  "Money in (top-ups)": "Uang masuk (top-up)",
  "Money out (spent)": "Uang keluar (terpakai)",
  "Closing balance": "Saldo akhir",
  "movements": "mutasi",
  "on": "per",
  "In": "Masuk",
  "Out": "Keluar",
  "Where the money went (out)": "Ke mana uangnya pergi (keluar)",
  "Where it came from (in)": "Dari mana asalnya (masuk)",
  "Nothing spent in this period.": "Tidak ada pengeluaran di periode ini.",
  "No top-ups in this period.": "Tidak ada top-up di periode ini.",
  "Every movement": "Semua mutasi",
  "Every account": "Semua akun",
  "Search description or entry no.": "Cari keterangan atau no. jurnal",
  "Balance": "Saldo",
  "Show more": "Tampilkan lagi",
  "Share": "Porsi",
  "Everything else": "Lainnya",
  "Nothing matches.": "Tidak ada yang cocok.",
  "Grab Business Input — per person and per trip": "Input Grab Business — per orang dan per perjalanan",
  "Grab spending": "Belanja Grab",
  "rides, deliveries & orders": "perjalanan, kiriman & pesanan",
  "People": "Orang",
  "average": "rata-rata",
  "each": "per orang",
  "Average per transaction": "Rata-rata per transaksi",
  "Still owed to Grab": "Masih terutang ke Grab",
  "billed": "ditagih",
  "settled": "dilunasi",
  "no CORP PAY - GRAB account": "tidak ada akun CORP PAY - GRAB",
  "Per person": "Per orang",
  "Person": "Orang",
  "Group": "Grup",
  "Show this person's trips": "Tampilkan perjalanan orang ini",
  "Every transaction": "Semua transaksi",
  "Everyone": "Semua orang",
  "Search place, merchant, cost code…": "Cari tempat, merchant, kode biaya…",
  "Route / merchant": "Rute / merchant",
  "Cost code": "Kode biaya",
  "Booking ID": "Booking ID",
  "transactions": "transaksi",
  "Transport": "Transport",
  "Express": "Express",
  "Food": "Food",
  "No Grab bookings in this period.": "Tidak ada pemesanan Grab di periode ini.",
  "No Grab bookings in this period. Import the Grab for Business CSVs in Account Parsing → GRAB BUSINESS INPUT.": "Tidak ada pemesanan Grab di periode ini. Impor CSV Grab for Business di Account Parsing → INPUT GRAB BUSINESS.",
  "Devil in detail": "Devil in detail",
  "Petty Cash Monit and Grab, line by line": "Petty Cash Monit dan Grab, baris per baris",
  "GRAB BUSINESS INPUT": "INPUT GRAB BUSINESS",
  "Upload the Grab for Business CSV reports — Express, Transport and Food. You can pick all three at once.": "Unggah laporan CSV Grab for Business — Express, Transport dan Food. Ketiganya bisa dipilih sekaligus.",
  "Each booking becomes one entry: the date, the employee's name with the type of transaction as the description, and the right-most total on the row (what the company pays after any refund) as the amount.": "Setiap pemesanan menjadi satu jurnal: tanggal, nama karyawan beserta jenis transaksi sebagai keterangan, dan total paling kanan pada baris (yang dibayar perusahaan setelah refund) sebagai nilai.",
  "It is charged to the CORP PAY - GRAB cash account of the company — MDA by default — and debits the cost account: Food to Food & Beverage, Transport and Express to Transportation.": "Dibebankan ke akun kas CORP PAY - GRAB milik perusahaan — bawaan MDA — dan mendebit akun biaya: Food ke Makan & Minum, Transport dan Express ke Transportasi.",
  "Re-uploading is safe: bookings already posted are recognised by their Grab Booking ID.": "Aman diunggah ulang: pemesanan yang sudah dibukukan dikenali dari Booking ID Grab-nya.",
  "CSV file(s)": "File CSV",
  "Upload & parse": "Unggah & baca",
  "Charged to": "Dibebankan ke",
  "This company has no CORP PAY - GRAB account yet.": "Perusahaan ini belum punya akun CORP PAY - GRAB.",
  "Create CORP PAY - GRAB (cash)": "Buat CORP PAY - GRAB (kas)",
  "Account created": "Akun dibuat",
  "CORP PAY - GRAB account (charged) ": "Akun CORP PAY - GRAB (dibebankan) ",
  "Choose the Grab CSV file(s) first": "Pilih dulu file CSV Grab",
  "Parsing…": "Membaca…",
  "Contract value is what the project was sold for (set it on the project; blank falls back to its revenue budget). COGS is every cost account tagged to the project — the 5000 and 6000 families alike — so it matches the project's own expense figure. Gross profit is realized revenue less that cost.": "Nilai kontrak adalah harga jual proyek (atur di proyeknya; bila kosong dipakai anggaran pendapatannya). COGS adalah seluruh akun biaya yang ditandai ke proyek ini — keluarga 5000 maupun 6000 — sehingga sama dengan angka beban proyek itu sendiri. Laba kotor adalah pendapatan terealisasi dikurangi biaya tersebut.",
  "Reading size": "Ukuran baca",
  "Small": "Kecil",
  "Normal": "Normal",
  "Large": "Besar",
  "Extra large": "Sangat besar",
  "Sample": "Contoh",
  "This is how the app reads at this size.": "Beginilah tampilan aplikasi pada ukuran ini.",
  "Everything scales together — text, tables and charts — so columns keep lining up. Saved on this device, for every database you open.": "Semuanya berskala bersama — teks, tabel dan grafik — sehingga kolom tetap sejajar. Disimpan di perangkat ini, untuk semua database yang Anda buka.",
  "Contract value · COGS · Gross profit": "Nilai kontrak · COGS · Laba kotor",
  "per project": "per proyek",
  "Contract value": "Nilai kontrak",
  "Revenue realized": "Pendapatan terealisasi",
  "COGS total": "COGS total",
  "Other COGS": "COGS lainnya",
  "Contract value is what the project was sold for (set it on the project; blank falls back to its revenue budget). Gross profit is realized revenue less COGS — operating expense is a company cost and is not taken out here.": "Nilai kontrak adalah harga jual proyek (atur di proyeknya; bila kosong dipakai anggaran pendapatannya). Laba kotor adalah pendapatan terealisasi dikurangi COGS — beban operasional adalah biaya perusahaan dan tidak dikurangkan di sini.",
  "No contract value, revenue or COGS on any project yet.": "Belum ada nilai kontrak, pendapatan atau COGS di proyek mana pun.",
  "no contract value set on the project — its revenue budget is shown instead": "nilai kontrak belum diatur di proyek — yang ditampilkan anggaran pendapatannya",
  "no contract value set — showing the revenue budget": "nilai kontrak belum diatur — menampilkan anggaran pendapatan",
  "Contract value (Rp)": "Nilai kontrak (Rp)",
  "what the project was sold for — leave blank to use its revenue budget": "harga jual proyek — kosongkan untuk memakai anggaran pendapatannya",
  "Two shapes are read here. The PLAN TEMPLATE is written from your own database: every account and project is a drop-down and this year's budget is already in it, so a row reads \"5100-01 Direct Labor / Consultant Fees · project NX-01 · 25.000.000 · out · W2 December\". A HAND-KEPT CASH SHEET also works: the month over each block, W1..W4 under it, and a label with its amount in the next column (negative = money out).": "Dua bentuk bisa dibaca di sini. TEMPLATE RENCANA ditulis dari database Anda sendiri: tiap akun dan proyek berupa drop-down dan anggaran tahun ini sudah ada di dalamnya, sehingga satu baris berbunyi \"5100-01 Direct Labor / Consultant Fees · proyek NX-01 · 25.000.000 · keluar · W2 Desember\". SHEET KAS BUATAN SENDIRI juga bisa: bulan di atas tiap blok, W1..W4 di bawahnya, dan label dengan nominal di kolom sebelahnya (negatif = uang keluar).",
  "Either way it becomes a new Oracle scenario; your Budget Center is not touched.": "Keduanya menjadi skenario Oracle baru; Budget Center Anda tidak disentuh.",
  "Plan template": "Template rencana",
  "Used for a hand-kept sheet, and for any template row that leaves Certainty blank.": "Dipakai untuk sheet buatan sendiri, dan untuk baris template yang kolom Kepastiannya kosong.",
  "Every row carries its own account and project.": "Tiap baris membawa akun dan proyeknya sendiri.",
  "By account": "Per akun",
  "By week": "Per minggu",
  "Rows": "Baris",
  "and": "dan",
  "more accounts": "akun lainnya",
  "Export all projects": "Ekspor semua proyek",
  "One workbook with every project's budget, each row carrying its project code": "Satu workbook berisi anggaran semua proyek, tiap baris membawa kode proyeknya",
  "Put the rows on": "Tempatkan baris pada",
  "whatever each row's Project Code says": "sesuai Kode Proyek di tiap baris",
  "row": "baris",
  "rows": "baris",
  "Where the revenue goes": "Ke mana pendapatan pergi",
  "realization: revenue less every cost account booked to this project": "realisasi: pendapatan dikurangi seluruh akun biaya yang dibukukan ke proyek ini",
  "budget: the gross profit this project was promised to make": "anggaran: laba kotor yang dijanjikan proyek ini",
  "Gross profit": "Laba kotor",
  "Other costs": "Biaya lain-lain",
  "more cost accounts": "akun biaya lainnya",
  "cost accounts": "akun biaya",
  "Nothing posted to this project yet.": "Belum ada yang diposting ke proyek ini.",
  "Nothing budgeted on this project yet.": "Belum ada anggaran di proyek ini.",
  "All companies (consolidated)": "Semua perusahaan (konsolidasi)",
  "Show": "Tampilkan",
  "Lowest point": "Titik terendah",
  "at": "di",
  "buffer floor": "batas aman kas",
  "Four weeks a month, W4 runs to month end. Bound counts only committed money in, and committed + planned money out.": "Empat minggu sebulan, W4 sampai akhir bulan. Skenario Terikat hanya menghitung uang masuk yang dikomitmenkan, dan uang keluar yang dikomitmenkan + direncanakan.",
  "Consolidated adds every company together; the group verdict still follows the weakest company, because cash in one entity does not pay another's bills.": "Konsolidasi menjumlahkan semua perusahaan; putusan grup tetap mengikuti perusahaan terlemah, karena kas di satu entitas tidak membayar tagihan entitas lain.",
  "Import cashflow": "Impor arus kas",
  "Read a weekly cashflow sheet into a scenario": "Baca sheet arus kas mingguan menjadi skenario",
  "Import a cashflow projection": "Impor proyeksi arus kas",
  "Reads a weekly cash sheet — the month written over each block, W1..W4 under it, and beneath each week a label with its amount in the next column (negative = money out). It becomes a new Oracle scenario; your Budget Center is not touched.": "Membaca sheet kas mingguan — bulan di atas tiap blok, W1..W4 di bawahnya, dan di bawah tiap minggu label dengan nominal di kolom sebelahnya (negatif = uang keluar). Hasilnya menjadi skenario Oracle baru; Budget Center Anda tidak disentuh.",
  "Check the file": "Periksa file",
  "Create the scenario": "Buat skenario",
  "Scenario name": "Nama skenario",
  "e.g. Q4 cash drive": "mis. dorongan kas Q4",
  "Count money in as": "Hitung uang masuk sebagai",
  "Count money out as": "Hitung uang keluar sebagai",
  "Year, if the sheet does not say": "Tahun, bila sheet tidak menyebutkan",
  "cash items": "pos kas",
  "months": "bulan",
  "Money in": "Uang masuk",
  "Money out": "Uang keluar",
  "Items": "Pos",
  "Money in books to": "Uang masuk dibukukan ke",
  "money out to": "uang keluar ke",
  "Scenario created": "Skenario dibuat",
  "The sheet's own weekly balances add up: every week's opening plus its rows equals the next week's opening.": "Saldo mingguan sheet ini konsisten: saldo awal tiap minggu ditambah barisnya sama dengan saldo awal minggu berikutnya.",
  "The sheet does not add up week to week — it still imports, but check these:": "Sheet ini tidak konsisten antar minggu — tetap bisa diimpor, tapi periksa ini:",
  "Progress & outcome": "Kemajuan & hasil",
  "milestones done": "milestone selesai",
  "no milestones yet": "belum ada milestone",
  "of the weighted plan is done": "dari rencana berbobot sudah selesai",
  "Add the milestones this investment must hit — progress is measured against them, not against how much money has left.": "Tambahkan milestone yang harus dicapai investasi ini — kemajuan diukur dari situ, bukan dari berapa uang yang sudah keluar.",
  "scheduled": "terjadwal",
  "Paid so far": "Dibayar sejauh ini",
  "of committed": "dari komitmen",
  "Still to pay": "Sisa yang harus dibayar",
  "Outcome": "Hasil",
  "of money spent": "dari uang yang dikeluarkan",
  "nothing spent yet": "belum ada pengeluaran",
  "Milestone": "Milestone",
  "Due": "Jatuh tempo",
  "Weight": "Bobot",
  "No milestones yet": "Belum ada milestone",
  "Milestone — e.g. pilot signed off": "Milestone — mis. pilot disetujui",
  "Add milestone": "Tambah milestone",
  "Due date": "Tanggal jatuh tempo",
  "Remove this milestone?": "Hapus milestone ini?",
  "Give the milestone a name": "Beri nama milestone",
  "done": "selesai",
  "INVESTMENT": "INVESTASI",
  "Open in Investment Center": "Buka di Investment Center",
  "Funded as an investment — click to open it": "Didanai sebagai investasi — klik untuk membuka",
  "This project is funded as an investment. Its payments are planned in the Investment Center, and the Oracle already counts them as cash leaving on those weeks.": "Proyek ini didanai sebagai investasi. Pembayarannya direncanakan di Investment Center, dan Oracle sudah menghitungnya sebagai kas keluar pada minggu-minggu tersebut.",
  "Cashflow payments": "Pembayaran arus kas",
  "No payment schedule yet — set one in the Investment Center so the Oracle knows when this money leaves.": "Belum ada jadwal pembayaran — atur di Investment Center agar Oracle tahu kapan uang ini keluar.",
  "Committed but not scheduled": "Dikomitmenkan tapi belum terjadwal",
  "Jakarta Office Expense Breakdown": "Rincian Biaya Kantor Jakarta",
  "Nothing was imported — fix these and try again:": "Tidak ada yang diimpor — perbaiki ini lalu coba lagi:",
  "All SBUs": "Semua SBU",
  "Back to all SBUs": "Kembali ke semua SBU",
  "— all SBUs —": "— semua SBU —",
  "Switch SBU": "Ganti SBU",
  "Open": "Buka",
  "Excel model": "Model Excel",
  "Blank template": "Template kosong",
  "Import Excel": "Impor Excel",
  "Download this SBU's whole model as a workbook": "Unduh seluruh model SBU ini sebagai workbook",
  "Stage": "Tahap",
  "From an Excel file": "Dari file Excel",
  "Click an SBU to open it. The selector at the top switches SBU from any tab.": "Klik SBU untuk membukanya. Pemilih di atas mengganti SBU dari tab mana pun.",
  "Upload an SBU model workbook. It replaces this SBU's drivers, cost lines, one-offs, CAPEX and linked projects with what the file says.": "Unggah workbook model SBU. Isinya menggantikan asumsi, pos biaya, pos sekali jalan, CAPEX dan proyek tertaut SBU ini.",
  "Upload a filled-in SBU model workbook to create a new SBU from it.": "Unggah workbook model SBU yang sudah diisi untuk membuat SBU baru.",
  "Download this SBU as a workbook first": "Unduh SBU ini sebagai workbook dulu",
  "Download the blank template": "Unduh template kosong",
  "Company, when the file does not name one": "Perusahaan, bila file tidak menyebutkannya",
  "Excel file": "File Excel",
  "Import": "Impor",
  "Import the SBU model from Excel": "Impor model SBU dari Excel",
  "New SBU from Excel": "SBU baru dari Excel",
  "Reading the file…": "Membaca file…",
  "This replaces the SBU's whole model with the file's. Continue?": "Ini menggantikan seluruh model SBU dengan isi file. Lanjutkan?",
  "Nothing was imported — fix these and upload again:": "Tidak ada yang diimpor — perbaiki ini lalu unggah lagi:",
  "Imported": "Diimpor",
  "cost lines": "pos biaya",
  "one-offs": "pos sekali jalan",
  "linked projects": "proyek tertaut",
  "SBU": "SBU", "Strategic Business Unit · is it good, and does it make real profit?": "Unit Bisnis Strategis · apakah bagus, dan benar-benar menghasilkan untung?",
  "Launch an SBU": "Luncurkan SBU", "No SBUs yet.": "Belum ada SBU.", "Start from a blank SBU": "Mulai dari SBU kosong",
  "SBU name": "Nama SBU", "A blank SBU": "SBU kosong", "SBU launched": "SBU diluncurkan", "The SBU": "SBU ini",
  "Ledger projects this SBU spends from": "Proyek di buku besar yang dipakai SBU ini",
  "Delete SBU": "Hapus SBU", "SBU deleted": "SBU dihapus",
  "Cost Breakdown — Realization vs Plan": "Rincian Biaya — Realisasi vs Rencana",
  "By category · full year": "Per kategori · setahun penuh", "By account · realized": "Per akun · realisasi",
  "Other accounts": "Akun lainnya", "Operating cost": "Biaya operasional", "Realization": "Realisasi",
  "Plan": "Rencana", "realized": "terealisasi", "is non-cash and sits outside the donut.": "bersifat non-kas dan tidak masuk donat.",
  "Nothing is booked in the ledger for this year yet — every month is forecast. Switch to ‘By category’ to see the plan.":
    "Belum ada yang dibukukan tahun ini — semua bulan masih proyeksi. Pilih ‘Per kategori’ untuk melihat rencana.",
  "No cost is planned for this year.": "Tidak ada biaya direncanakan tahun ini.",
  "Active Loan": "Pinjaman Aktif", "from Payables": "dari Utang", "open bill(s)": "tagihan terbuka",
  "overdue": "jatuh tempo", "Active loan": "Pinjaman aktif",
  "Show or hide the Active Loan tile (taken from the Payables module)": "Tampilkan atau sembunyikan kartu Pinjaman Aktif (diambil dari modul Utang)",
  "Product Finance": "Keuangan Produk", "Product Finance Analysis": "Analisis Keuangan Produk",
  "is the product good, and does it make real profit?": "apakah produknya bagus, dan benar-benar menghasilkan untung?",
  "Launch a product": "Luncurkan produk", "Launch": "Luncurkan", "No products yet.": "Belum ada produk.",
  "Overview": "Ringkasan", "P&L by month": "Laba rugi per bulan", "SaaS metrics": "Metrik SaaS",
  "Server cost": "Biaya server", "Target & marketing": "Target & marketing", "Settings & drivers": "Pengaturan & asumsi",
  "Running the numbers…": "Menghitung…",
  "PROFITABLE": "UNTUNG", "RUN-RATE PROFITABLE · NOT PAID BACK": "UNTUNG BULANAN · BELUM BALIK MODAL",
  "Making money month by month by the target, but the cash spent getting there is not back yet":
    "Sudah untung per bulan pada target, tapi kas yang dikeluarkan untuk sampai ke sana belum kembali",
  "Making money month by month by the target, and every rupiah spent getting there is back":
    "Sudah untung per bulan pada target, dan semua kas yang dikeluarkan sudah kembali",
  "Still losing money in the target month": "Masih rugi pada bulan target",
  "NOT PROFITABLE": "BELUM UNTUNG", "NO DATA": "BELUM ADA DATA",
  "idea": "ide", "build": "pengembangan", "launch": "peluncuran", "growth": "pertumbuhan", "sunset": "dihentikan",
  "Break-even month": "Bulan impas", "Cash payback": "Balik modal kas", "Funding required": "Dana yang dibutuhkan",
  "Burn budget · runway": "Anggaran bakar · runway", "Active users": "Pengguna aktif", "Gross margin": "Margin kotor",
  "Net burn": "Net burn", "Runway": "Runway", "Churn": "Churn", "CAC payback": "Balik modal CAC",
  "Actual through": "Aktual sampai", "actual": "aktual", "forecast": "proyeksi", "forecast months": "bulan proyeksi",
  "target": "target", "cost": "biaya", "profit / (loss)": "laba / (rugi)", "Profit / (loss)": "Laba / (rugi)",
  "margin": "margin", "Margin": "Margin", "Opex": "Biaya operasional", "Depreciation": "Penyusutan",
  "Net cash": "Kas bersih", "Cumulative cash": "Kas kumulatif", "Cumulative profit": "Laba kumulatif",
  "Year by year": "Per tahun", "Where the money goes": "Ke mana uangnya pergi", "Basis": "Dasar",
  "Profit & loss, month by month": "Laba rugi, bulan demi bulan",
  "Server & infrastructure": "Server & infrastruktur", "Revenue & users": "Pendapatan & pengguna",
  "Cost lines (forecast)": "Pos biaya (proyeksi)", "One-off items": "Pos sekali jalan",
  "Ledger projects this product spends from": "Proyek di buku besar yang dipakai produk ini",
  "Save & re-run the analysis": "Simpan & hitung ulang", "Delete product": "Hapus produk",
  "Growth ladder": "Tangga pertumbuhan", "Burn": "Pembakaran dana",
  "Active users needed": "Pengguna aktif yang dibutuhkan", "New users per month": "Pengguna baru per bulan",
  "CAC ceiling": "Batas atas CAC", "Gap to close": "Selisih yang harus ditutup",
  "What marketing has to deliver for the product to be profitable by": "Yang harus dicapai marketing agar produk untung pada",
  "ENOUGH": "CUKUP", "NOT ENOUGH": "TIDAK CUKUP", "YES": "YA", "no": "tidak",
  "A budget exists for this year": "Anggaran tahun ini sudah ada",
  "Contracted revenue is marked 'committed'": "Pendapatan terkontrak sudah ditandai 'terkontrak'",
  "Every company has a minimum cash floor": "Tiap perusahaan punya batas kas minimum",
  "Investment commitments carry a schedule": "Komitmen investasi punya jadwal",
  "Open receivables have a payment history": "Piutang terbuka punya riwayat pembayaran",
  "Accounts say how they move cash": "Akun menyatakan cara menggerakkan kas",
  "Open Budget Center": "Buka Pusat Anggaran",
  "Set certainty in Budget Center": "Atur kepastian di Pusat Anggaran",
  "Open Cash policy": "Buka Kebijakan kas",
  "Open Investment Center": "Buka Investment Center",
  "Open Receivables": "Buka Piutang",
  "Settings → Budget & Oracle": "Pengaturan → Anggaran & Ahli Nujum",
  "Before the answer means anything": "Sebelum jawabannya berarti apa-apa",
  "Everything the Oracle needs is set.": "Semua yang dibutuhkan Ahli Nujum sudah diatur.",
  "blocking": "menghalangi", "assumptions in play": "asumsi sedang dipakai",
  "A forecast is only as honest as what it was given. These six things decide whether the verdict is a finding or an artefact of missing data — read from your live database, not from a manual.":
    "Ramalan hanya sejujur data yang diberikan. Enam hal ini menentukan apakah putusannya temuan atau sekadar akibat data yang kurang — dibaca dari database Anda, bukan dari buku manual.",
  "What the Oracle actually does": "Apa yang sebenarnya dikerjakan Ahli Nujum",
  "It takes the budget your finance team already set, turns every line into a dated movement of cash, adds the receivables, payables and investment commitments already on the books, and then runs the year day by day to answer one question: does cash ever fall below the line you said it must never fall below?":
    "Ia mengambil anggaran yang sudah disusun tim keuangan, mengubah tiap baris menjadi pergerakan kas bertanggal, menambahkan piutang, utang dan komitmen investasi yang sudah tercatat, lalu menjalankan setahun hari demi hari untuk menjawab satu pertanyaan: apakah kas pernah jatuh di bawah batas yang Anda tetapkan?",
  "It is a forecast, not a record. That is why this section is a different colour from the rest of the console — the books are teal, the Oracle is not, and nothing here has been posted to anything.":
    "Ini ramalan, bukan catatan. Itu sebabnya bagian ini berbeda warna dari sisa konsol — pembukuan berwarna tosca, Ahli Nujum tidak, dan tidak ada apa pun di sini yang diposting ke mana pun.",
  "The five steps": "Lima langkah",
  "Budget the year, by week": "Anggarkan setahun, per minggu",
  "Say how sure each line is": "Nyatakan seberapa pasti tiap baris",
  "Say how low cash is allowed to go": "Nyatakan sampai serendah apa kas boleh turun",
  "Date the money that is already promised": "Beri tanggal pada uang yang sudah dijanjikan",
  "Read the verdict, then act on it": "Baca putusannya, lalu tindak lanjuti",
  "Set certainty": "Atur kepastian",
  "Certainty — which money counts, and where": "Kepastian — uang mana yang dihitung, dan di mana",
  "This table is the whole engine in six rows. A run only counts a line if its certainty appears in that run's column.":
    "Tabel ini adalah seluruh mesinnya dalam enam baris. Sebuah run hanya menghitung baris bila kepastiannya muncul di kolom run itu.",
  "Means": "Artinya", "the verdict": "putusannya",
  "out only": "hanya keluar", "in only": "hanya masuk",
  "in at half weight, + out": "masuk dengan bobot separuh, + keluar",
  "Signed, contracted, already owed.": "Ditandatangani, terkontrak, sudah terutang.",
  "Budgeted, not yet signed.": "Dianggarkan, belum diteken.",
  "Likely, unsigned.": "Mungkin, belum diteken.", "Pipeline, a hope.": "Pipeline, sebatas harapan.",
  "Read the Bound column twice. 'Planned' is an outflow but never an inflow — money you intend to spend counts against you, money you merely hope to receive does not count for you. That asymmetry is the point of the whole tool.":
    "Baca kolom Bound dua kali. 'Direncanakan' dihitung sebagai uang keluar tapi tidak pernah sebagai uang masuk — uang yang berniat Anda belanjakan memberatkan Anda, uang yang baru Anda harapkan tidak menguntungkan Anda. Ketimpangan itulah inti alat ini.",
  "The four verdicts": "Empat putusan",
  "Cash goes below zero. A payment will not clear.": "Kas jatuh di bawah nol. Ada pembayaran yang tidak akan cair.",
  "Cash stays positive but breaks the buffer floor.": "Kas tetap positif tapi menembus batas aman.",
  "Inside the floor but with little room, or the Base run breaches.": "Masih di atas batas tapi tipis, atau run Base menembusnya.",
  "Headroom stays above 25% of the floor every day.": "Ruang aman tetap di atas 25% batas setiap hari.",
  "The verdict is always taken from the Bound run, and always from the worst entity.":
    "Putusan selalu diambil dari run Bound, dan selalu dari entitas terburuk.",
  "The words on the screen": "Istilah di layar",
  "Buffer floor": "Batas aman kas", "Headroom": "Ruang aman", "Safe period": "Periode aman",
  "Bound / Base / Optimistic": "Bound / Base / Optimistic",
  "Pessimistic settlement": "Penyelesaian pesimistis", "Cash pooling: off": "Cash pooling: mati",
  "Reading Sensitivity & crisis": "Membaca Sensitivitas & krisis",
  "Tornado": "Tornado", "Break-even": "Titik impas", "Crisis": "Krisis", "The 5 × 5 grid": "Kisi 5 × 5",
  "If the plan already breaches with no stress applied, sensitivity says so instead of printing a break-even. There is no margin to measure when you are already through the floor.":
    "Bila rencana sudah tembus tanpa tekanan apa pun, sensitivitas menyatakannya alih-alih mencetak titik impas. Tidak ada margin untuk diukur kalau Anda sudah menembus batas.",
  "When the answer looks wrong": "Kalau jawabannya terlihat salah",
  "Reading": "Membaca", "Live budget (Budget Center)": "Anggaran hidup (Pusat Anggaran)",
  "Freeze as scenario": "Bekukan jadi skenario", "Frozen": "Dibekukan",
  "Name this frozen scenario": "Beri nama skenario beku ini", "Budget snapshot": "Salinan anggaran",
  "Keep a copy of the budget exactly as it is today, so this verdict can be quoted against it later":
    "Simpan salinan anggaran persis seperti hari ini, agar putusan ini bisa dirujuk nanti",
  "Budget Center": "Pusat Anggaran", "Company level": "Level perusahaan",
  "Per project": "Per proyek", "Weekly (4 weeks a month)": "Mingguan (4 minggu sebulan)",
  "Month roll-up": "Rekap bulanan", "Monthly → Week 1": "Bulanan → Minggu 1",
  "Move each month's whole budget into its first week": "Pindahkan seluruh anggaran tiap bulan ke minggu pertama",
  "Move every month's whole budget into its first week? Existing week 2-4 amounts are folded into week 1, not lost.":
    "Pindahkan seluruh anggaran tiap bulan ke minggu pertama? Nilai minggu 2-4 dilipat ke minggu 1, tidak hilang.",
  "PENDAPATAN · Revenue": "PENDAPATAN", "BEBAN · Expense": "BEBAN",
  "Certainty": "Kepastian", "Year": "Tahun", "Net": "Neto",
  "committed": "terkontrak", "planned": "direncanakan", "expected": "diperkirakan",
  "speculative": "spekulatif", "mixed": "campuran",
  "weekly cells": "sel mingguan", "Budget saved": "Anggaran disimpan",
  "Projects belong to the selected company. The budget below is for this project only.":
    "Proyek mengikuti perusahaan yang dipilih. Anggaran di bawah hanya untuk proyek ini.",
  "Amounts are in IDR. Certainty drives the Oracle: only 'committed' money in counts in the Bound run.":
    "Nilai dalam IDR. Kepastian menentukan Ahli Nujum: hanya uang masuk 'terkontrak' yang dihitung di run Bound.",
  "choose account to add": "pilih akun untuk ditambah",
  "choose account to remove": "pilih akun untuk dihapus",
  "Add account to budget": "Tambah akun ke anggaran",
  "Remove account from budget": "Hapus akun dari anggaran",
  "removed from budget": "dihapus dari anggaran", "from the": "dari", "budget?": "anggaran?",
  "Create a project in this company to budget for it.": "Buat proyek di perusahaan ini untuk menganggarkannya.",
  "(no projects in this company yet)": "(belum ada proyek di perusahaan ini)",
  "Pick or create a project first": "Pilih atau buat proyek dulu", "Pick a project first": "Pilih proyek dulu",
  "No budget lines yet — add accounts below or import from Excel":
    "Belum ada baris anggaran — tambah akun di bawah atau impor dari Excel",
  "No budget defined for": "Belum ada anggaran untuk",
  "data to": "data s/d", "Data complete to (date)": "Data lengkap sampai (tanggal)",
  "Leave empty if this database is kept current. Shown next to the database name everywhere.":
    "Kosongkan jika database ini selalu terkini. Ditampilkan di samping nama database.",
  "Monthly budget \u2192 weekly cash plan": "Anggaran bulanan \u2192 rencana kas mingguan",
  "Where a month of budget lands when it is converted into weeks. This is what the Oracle reads.":
    "Di minggu mana anggaran satu bulan jatuh saat dikonversi. Inilah yang dibaca Ahli Nujum.",
  "Convert every monthly budget into weeks now": "Konversi semua anggaran bulanan menjadi mingguan sekarang",
  "Reads the company-level and project-level budgets for": "Membaca anggaran level perusahaan dan level proyek untuk",
  "and writes them into the plan version below, using the setting above. Existing cells for the same account and week are overwritten; nothing else in the plan is touched.":
    "lalu menuliskannya ke versi rencana di bawah, memakai pengaturan di atas. Sel yang sama (akun dan minggu) ditimpa; sisanya tidak disentuh.",
  "Plan version": "Versi rencana", "cells": "sel",
  "Convert budget \u2192 cash plan": "Konversi anggaran \u2192 rencana kas",
  "No draft or submitted plan version for": "Tidak ada versi rencana draft/submitted untuk",
  "Create one in Budgets \u2192 Cash Plan (weekly) first.": "Buat dulu di Anggaran \u2192 Rencana Kas (mingguan).",
  "Convert every monthly budget line for": "Konversi semua baris anggaran bulanan tahun",
  "into the selected plan version?": "ke versi rencana yang dipilih?",
  "plan cells written": "sel rencana ditulis", "Conversion setting saved": "Pengaturan konversi disimpan",
  "How each account moves cash": "Bagaimana tiap akun menggerakkan kas",
  "Only 'operating' expenses count towards the buffer floor. Depreciation and other non-cash lines must be marked 'noncash' or the Oracle will demand a cash buffer for money that never leaves the bank.":
    "Hanya beban 'operating' yang dihitung ke batas aman kas. Penyusutan dan baris non-kas lain harus ditandai 'noncash', kalau tidak Ahli Nujum menuntut cadangan kas untuk uang yang tidak pernah keluar bank.",
  "Cash-flow class": "Kelas arus kas", "\u2014 unset \u2014": "\u2014 belum diatur \u2014",
  "accounts updated": "akun diperbarui",
  "Four week buckets every month — W4 runs to the end of the month, so no plan line can ever land in a week that does not exist.":
    "Empat kantong minggu setiap bulan — W4 berjalan sampai akhir bulan, jadi tidak ada baris rencana yang bisa jatuh di minggu yang tidak ada.",
  "Months of cover": "Bulan Cadangan", "Minimum cash": "Kas Minimum",
  "Company": "Perusahaan", "Floor in force": "Batas Berlaku",
  "Fixed cash opex / month": "Biaya Tetap Kas / bulan",
  "Open the Oracle": "Buka Oracle",
  "none — this axis changes nothing here": "nihil — sumbu ini tidak mengubah apa pun",
  "No break-even to report: the plan already breaches with no stress applied.": "Tidak ada titik impas: rencana sudah tembus tanpa tekanan apa pun.", "Click an account to see its transactions.": "Klik akun untuk melihat transaksinya.",
  // Money Tracker
  "Money Tracker": "Pelacak Uang", "invoicing process per project": "proses penagihan per proyek",
  "New invoice track": "Tagihan Baru", "Total tracked": "Total Dilacak", "In process": "Dalam Proses",
  "Received": "Diterima", "Current phase": "Fase Saat Ini", "Progress": "Progres",
  "Mark done / advance phase": "Tandai selesai / lanjut fase", "or jump to": "atau lompat ke",
  "Move": "Pindah", "Phase history": "Riwayat Fase", "Phase": "Fase", "Plan": "Rencana",
  "Entered": "Masuk", "Est. end": "Perkiraan Selesai", "Completed": "Selesai", "Project": "Proyek",
  "Notes": "Catatan", "Notes & context for this phase": "Catatan & konteks fase ini",
  "No notes for this phase yet.": "Belum ada catatan untuk fase ini.",
  "Add context for this phase…": "Tambah konteks untuk fase ini…", "Add": "Tambah",
  "Comments": "Komentar", "Write a message…": "Tulis pesan…", "Add comment": "Kirim Komentar",
  "Project status": "Status Proyek", "Active": "Aktif", "On hold": "Ditahan",
  "Cancelled": "Dibatalkan", "Done": "Selesai", "Project cancelled": "Proyek Dibatalkan",
  // Accountant section
  "Accountant Section": "Bagian Akuntan",
  "audit view · all companies": "tampilan audit · semua perusahaan",
  // wallet/card Excel template + format guide
  "Download Excel template": "Unduh Template Excel",
  "Format guide": "Panduan Format",
  "The template has the exact columns plus a Format Guide sheet.": "Template berisi kolom yang tepat plus lembar Panduan Format.",
  "Wallet / Card Excel — Format guide": "Excel Wallet / Kartu — Panduan Format",
  "Booking rules": "Aturan Pembukuan",
  // dashboard revenue/COGS attribution toggle
  "By project company": "Per perusahaan proyek",
  "By booking entity": "Per entitas pembukuan",
  "Revenue & COGS follow the project's company (management view) or stay with the booking entity (legal view).":
    "Pendapatan & HPP mengikuti perusahaan proyek (tampilan manajemen) atau tetap di entitas pembukuan (tampilan legal).",
  // weekly cash flow + cash budget
  "Monthly": "Bulanan", "Weekly": "Mingguan",
  "Weekly Cash — Actual vs Budget": "Kas Mingguan — Aktual vs Anggaran",
  "Weekly Cash Flow": "Arus Kas Mingguan", "set the cash budget by week": "atur anggaran kas per minggu",
  "Save Cash Budget": "Simpan Anggaran Kas",
  "Pick a single company to set the weekly cash budget": "Pilih satu perusahaan untuk mengatur anggaran kas mingguan",
  "Week": "Minggu", "Period": "Periode", "Actual In": "Kas Masuk Aktual", "Actual Out": "Kas Keluar Aktual",
  "Net": "Bersih", "Ending": "Saldo Akhir", "Budget In": "Anggaran Masuk", "Budget Out": "Anggaran Keluar",
  "Budget Ending": "Saldo Anggaran", "Variance": "Selisih",
  "Actual closing": "Saldo Akhir Aktual", "Budget closing": "Saldo Akhir Anggaran",
  "Cash Flow — Actual vs Budget (Weekly)": "Arus Kas — Aktual vs Anggaran (Mingguan)",
  "Cumulative cash position — realization vs the weekly cash budget.": "Posisi kas kumulatif — realisasi vs anggaran kas mingguan.",
  "Set a weekly cash budget in Reports → Cash Flow → Weekly to compare against the budget line.": "Atur anggaran kas mingguan di Laporan → Arus Kas → Mingguan untuk membandingkan dengan garis anggaran.",
  // budget vs realization tabs
  "Revenue": "Pendapatan", "Expenses": "Beban", "Budget": "Anggaran", "Realization": "Realisasi",
  "Variance vs Target": "Selisih vs Target", "Over / (Under)": "Lebih / (Kurang)",
  "Achieved": "Tercapai", "Used": "Terpakai",
  "Realization = posted actuals (Realisasi)": "Realisasi = aktual yang sudah diposting",
  "Revenue target (budget) vs realization. Green = at or above target.": "Target pendapatan (anggaran) vs realisasi. Hijau = mencapai atau melebihi target.",
  "Expense budget vs realization. Green = at or under budget; red = overspent.": "Anggaran beban vs realisasi. Hijau = sesuai atau di bawah anggaran; merah = melebihi anggaran.",
  "No revenue budget": "Belum ada anggaran pendapatan", "No expense budget": "Belum ada anggaran beban",
  // change password
  "Change password": "Ubah Kata Sandi", "Current password": "Kata Sandi Saat Ini",
  "New password": "Kata Sandi Baru", "Confirm new password": "Konfirmasi Kata Sandi Baru",
  "at least 6 characters": "minimal 6 karakter",
  "New password must be at least 6 characters.": "Kata sandi baru minimal 6 karakter.",
  "New passwords do not match.": "Kata sandi baru tidak cocok.", "Password changed": "Kata sandi berhasil diubah",
  // common buttons
  "Apply": "Terapkan", "Export Excel": "Ekspor Excel", "Export PDF": "Ekspor PDF",
};
function t(s) { return state.lang === "id" ? (TR[s] || s) : s; }

// nav routes -> [icon glyph, English label]
// "13 June 2026 14.23" — created_at is stored in UTC, shown in local time
const MONTHS_FULL = {
  en: ["January", "February", "March", "April", "May", "June", "July",
       "August", "September", "October", "November", "December"],
  id: ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli",
       "Agustus", "September", "Oktober", "November", "Desember"],
};
function fmtInputStamp(ts) {
  if (!ts) return "";
  const d = new Date(String(ts).replace(" ", "T") + (String(ts).endsWith("Z") ? "" : "Z"));
  if (isNaN(d)) return String(ts);
  const p2 = n => String(n).padStart(2, "0");
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}.${p2(d.getMinutes())}`;
}

const NAV_ITEMS = [
  // HV sections
  ["dashboard", "▦", "CEO Dashboard"], ["projecthv", "◉", "Project HV"],
  ["projects", "△", "Project Details"], ["money", "◈", "Money Tracker"],
  ["product", "◇", "SBU"], ["investments", "✦", "Investment Center"],
  ["oracle", "☾", "The Oracle"], ["rkap", "⚑", "RKAP"],
  // Devil in Detail
  ["bank", "⇄", "Account Parsing"], ["journals", "☰", "Journal Entries"], ["expenses", "◔", "Jakarta Cost Office"],
  ["receivables", "◰", "Receivables"], ["payables", "◱", "Payables"],
  ["budgets", "◎", "Budget Center"], ["reports", "▤", "Reports"],
  ["accountant", "⚖", "Accountant Section"], ["sakep", "§", "SAK EP Harmony"], ["remuneration", "♛", "Remuneration"],
  // Admin panel
  ["settings", "⚙", "Settings"],
];
// left-nav grouping headers (data-sec on each link/header in app.html)
const NAV_SECTIONS = { hv: "HV Sections", detail: "Devil in Detail", admin: "Admin Panel" };
function relabelChrome() {
  // per-user menu access: 'all' or a CSV of allowed routes. Admins always see
  // everything; Settings stays admin-only via its own gate below.
  const ma = (state.me && state.me.menu_access) || "all";
  const allowed = ma === "all" ? null : new Set(String(ma).split(",").map(s => s.trim()));
  $$("#nav a").forEach(a => {
    const item = NAV_ITEMS.find(n => n[0] === a.dataset.route);
    if (item) {
      a.innerHTML = `<span class="ni" aria-hidden="true">${item[1]}</span><span class="nav-t">${esc(t(item[2]))}</span>`;
      a.dataset.label = t(item[2]);                 // the rail's tooltip
    }
    const route = a.dataset.route;
    const hide = !isAdmin() && allowed && route !== "settings" && !allowed.has(route);
    a.style.display = hide ? "none" : "";
  });
  // section headers: translate, and hide a header whose links are all hidden
  $$("#nav .nav-sec").forEach(h => {
    const sec = h.dataset.sec;
    h.textContent = t(NAV_SECTIONS[sec] || sec);
    const any = $$(`#nav a[data-sec="${sec}"]`).some(a => a.style.display !== "none");
    h.style.display = any ? "" : "none";
  });
  const set = (sel, s) => { const el = $(sel); if (el) el.textContent = s; };
  set("#lblCompany", t("Company"));
  set("#lblYear", t("Year"));
  set("#logoutBtn", t("Logout"));
  const lb = $("#langBtn"); if (lb) lb.textContent = state.lang === "id" ? "EN" : "ID";
  document.documentElement.lang = state.lang;
}

/* ------------------------------------------------------------------ state */
const state = {
  me: null,
  companyId: localStorage.getItem("erp.company") || "all",
  year: parseInt(localStorage.getItem("erp.year") || "2026", 10),
  lang: localStorage.getItem("erp.lang") || "en",
};
const canWrite = () => state.me && state.me.role !== "viewer";
const isAdmin = () => state.me && state.me.role === "admin";
const scopeQS = () => `company_id=${state.companyId}&year=${state.year}`;
function firstCompanyId() {
  // the main company (MDA unless Settings -> Companies says otherwise) comes first
  const main = state.me.main_company_id && state.me.companies.find(c => c.id === state.me.main_company_id);
  if (main) return main.id;
  const c = state.me.companies.find(c => !c.is_holding) || state.me.companies[0];
  return c ? c.id : null;
}
function companyOptions(selected, { includeAll } = {}) {
  let html = includeAll ? `<option value="all" ${selected === "all" ? "selected" : ""}>All companies (consolidated)</option>` : "";
  html += state.me.companies.map(c =>
    `<option value="${c.id}" ${String(selected) === String(c.id) ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("");
  return html;
}

/* ---- (v1.12b) sidebar: full, collapsed to an icon rail, or fully hidden ----- */
const NAV_MODES = ["full", "rail", "hidden"];
// (v1.12b) on a phone the menu is a drawer: the menu button opens and closes
// it, a tap outside or on a menu item closes it; the desktop choice is kept
const PHONE_MQ = window.matchMedia ? window.matchMedia("(max-width: 760px)") : { matches: false };
const isPhone = () => PHONE_MQ.matches;
function setDrawer(open) {
  document.documentElement.classList.toggle("nav-open", !!open);
  const b = $("#navCycle");
  if (b) { const l = open ? t("Close menu") : t("Show menu"); b.title = l; b.setAttribute("aria-label", l); b.setAttribute("aria-expanded", String(!!open)); }
}
if (PHONE_MQ.addEventListener) PHONE_MQ.addEventListener("change", () => {
  setDrawer(false);
  setNavMode(isPhone() ? "full" : (localStorage.getItem("erp.nav") || "full"), true);
});
document.addEventListener("click", e => {
  if (!isPhone() || !document.documentElement.classList.contains("nav-open")) return;
  if (e.target.closest && (e.target.closest("#navScrim") || e.target.closest("#nav a"))) setDrawer(false);
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && document.documentElement.classList.contains("nav-open")) setDrawer(false); });

function setNavMode(mode, keepStored) {
  if (!NAV_MODES.includes(mode)) mode = "full";
  if (isPhone()) mode = "full";                       // the drawer always shows the full menu
  document.documentElement.dataset.nav = mode;
  if (!keepStored && !isPhone()) { try { localStorage.setItem("erp.nav", mode); } catch (_) {} }
  const next = { full: t("Collapse menu"), rail: t("Hide menu"), hidden: t("Show menu") }[mode];
  const b = $("#navCycle");
  if (b) { b.title = next + " (Ctrl+B)"; b.setAttribute("aria-label", next); b.dataset.mode = mode; }
  const c = $("#navCollapse");
  if (c) { c.title = mode === "rail" ? t("Expand menu") : t("Collapse menu"); c.innerHTML = mode === "rail" ? "&raquo;" : "&laquo;"; }
  if (state._route) placeNavPill(state._route, false);   // right away when nothing slides
}
document.querySelector(".sidebar").addEventListener("transitionend", e => {
  if (e.propertyName === "width" && state._route) placeNavPill(state._route, false);
});
function cycleNavMode() {
  if (isPhone()) { setDrawer(!document.documentElement.classList.contains("nav-open")); return; }
  const cur = document.documentElement.dataset.nav || "full";
  setNavMode(NAV_MODES[(NAV_MODES.indexOf(cur) + 1) % NAV_MODES.length]);
}
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b"
      && !(e.target.closest && e.target.closest("input, textarea, select, [contenteditable]"))) { e.preventDefault(); cycleNavMode(); }
});

/* ------------------------------------------------------------------ boot */
async function boot() {
  $("#navCycle").onclick = cycleNavMode;
  $("#navCollapse").onclick = () => setNavMode(document.documentElement.dataset.nav === "rail" ? "full" : "rail");
  setNavMode(document.documentElement.dataset.nav || "full", true);
  if (isPhone()) setDrawer(false);
  state.me = await api("/api/me");
  $("#userBox").innerHTML = `<b>${esc(state.me.full_name || state.me.username)}</b>
    <span class="muted">${esc(ROLE_LABELS[state.me.role] || state.me.role)}</span>
    <a href="#" id="changePw" class="userbox-link">${t("Change password")}</a>`;
  $("#changePw").onclick = (e) => { e.preventDefault(); changePasswordModal(); };
  if (!canWrite()) { const a = $('#nav a[data-route="bank"]'); if (a) a.style.display = "none"; }
  renderCompanyChoice();
  updateDbBadge();
  const ys = $("#yearSelect");
  const years = [];
  for (let y = 2024; y <= new Date().getFullYear() + 1; y++) years.push(y);
  ys.innerHTML = years.map(y => `<option ${y === state.year ? "selected" : ""}>${y}</option>`).join("");
  ys.onchange = () => { state.year = parseInt(ys.value, 10); localStorage.setItem("erp.year", ys.value); render(); };
  $("#logoutBtn").onclick = async () => { await api("/api/logout", { method: "POST" }); window.location.href = "/"; };
  const themeBtn = $("#themeBtn");
  const applyThemeIcon = () => { themeBtn.innerHTML = document.documentElement.dataset.theme === "dark" ? "&#9728;" : "&#127769;"; };
  applyThemeIcon();
  themeBtn.onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("erp.theme", next);
    applyThemeIcon();
  };
  const langBtn = $("#langBtn");
  if (langBtn) langBtn.onclick = () => {
    state.lang = state.lang === "id" ? "en" : "id";
    localStorage.setItem("erp.lang", state.lang);
    relabelChrome();
    renderCompanyChoice();
    render();
  };
  relabelChrome();
  window.addEventListener("hashchange", render);
  render();
}

function changePasswordModal() {
  openModal(`<div class="form-col" style="display:flex;flex-direction:column;gap:12px">
    <label>${t("Current password")} <input type="password" id="pwCur" autocomplete="current-password"></label>
    <label>${t("New password")} <input type="password" id="pwNew" autocomplete="new-password" placeholder="${t("at least 6 characters")}"></label>
    <label>${t("Confirm new password")} <input type="password" id="pwNew2" autocomplete="new-password"></label>
    <div id="pwErr" style="color:var(--red);font-size:12.5px;min-height:16px"></div>
    <div class="form-actions"><button class="btn btn-primary" id="pwSave">${t("Change password")}</button></div>
  </div>`, { title: t("Change password"), small: true });
  $("#pwSave").onclick = async () => {
    const n1 = $("#pwNew").value, n2 = $("#pwNew2").value, err = $("#pwErr");
    if (n1.length < 6) { err.textContent = t("New password must be at least 6 characters."); return; }
    if (n1 !== n2) { err.textContent = t("New passwords do not match."); return; }
    try {
      await api("/api/me/password", { json: { current_password: $("#pwCur").value, new_password: n1 } });
      toast(t("Password changed")); closeModal();
    } catch (e) { err.textContent = e.message; }
  };
}

// Topbar company picker as choice buttons (not a dropdown).
function renderCompanyChoice() {
  const box = $("#companyChoice");
  if (!box) return;
  const seg = (label, val, title) => `<button class="seg ${String(state.companyId) === String(val) ? "active" : ""}" data-company="${val}" title="${esc(title || label)}">${esc(label)}</button>`;
  const holding = state.me.companies.find(c => c.is_holding);
  box.innerHTML = seg(t("All"), "all", "Consolidated (all companies)")
    + (holding ? seg("Holding", holding.id, holding.name) : "")
    + state.me.companies.filter(c => !c.is_holding).map(c => seg(c.code, c.id, c.name)).join("");
  $$("#companyChoice .seg").forEach(b => b.onclick = () => {
    state.companyId = b.dataset.company;
    localStorage.setItem("erp.company", b.dataset.company);
    renderCompanyChoice();
    render();
  });
}

const routes = {
  dashboard: pageDashboard, projecthv: pageProjectHV, journals: pageJournals, expenses: pageExpenses,
  bank: pageBank, receivables: pageReceivables, payables: pagePayables, budgets: pageBudgets,
  investments: pageInvestments, oracle: pageOracle, rkap: pageRkap, product: pageProduct,
  projects: pageProjects, money: pageMoneyTracker, remuneration: pageRemuneration,
  reports: pageReports, accountant: pageAccountant, sakep: pageSakep, settings: pageSettings,
};
const INV_CATEGORIES = {
  scholarship: "Scholarship", partnership: "Partnership", rnd: "R&D",
  csr: "CSR", strategic: "Strategic", other: "Other",
};

/* ---- (v1.12b) motion --------------------------------------------------------
   Two moves, after the finance dashboard the user pointed at:
   1. the highlight behind the menu item is ONE pill that slides to the new item:
      its leading edge goes first and faster (0.36 s, power3.out), the trailing
      edge catches up (0.55 s, power3.inOut), so it stretches and settles;
   2. the page hands over: the old one fades and blurs out in 150 ms, and the
      new one's header, tabs and cards come in one after another, from blurred
      and a little low to sharp.
   Nothing moves when the viewer asked for less motion. */
const MOTION_OK = !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
const EASE = { out3: x => 1 - Math.pow(1 - x, 3), inOut3: x => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2 };
function tween(obj, key, to, secs, ease, onUpdate) {
  obj._tw = obj._tw || {};
  const id = (obj._tw[key] || 0) + 1, from = obj[key], t0 = performance.now();
  obj._tw[key] = id;
  const step = now => {
    if (obj._tw[key] !== id) return;               // a newer move took over this edge
    const p = Math.min(1, (now - t0) / (secs * 1000));
    obj[key] = from + (to - from) * ease(p);
    onUpdate();
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const navPill = { st: null };
function placeNavPill(route, animate = true) {
  const nav = $("#nav");
  if (!nav) return;
  let pill = $("#navPill");
  if (!pill) {
    pill = document.createElement("span");
    pill.id = "navPill"; pill.setAttribute("aria-hidden", "true");
    nav.prepend(pill);
  }
  const a = $(`#nav a[data-route="${route}"]`);
  if (!a || !a.offsetParent) { pill.style.opacity = "0"; navPill.st = null; return; }
  // the pill takes the colour and corners the item would have had on its own
  nav.classList.remove("has-pill");
  const cs = getComputedStyle(a), bg = cs.backgroundColor, radius = cs.borderTopLeftRadius;
  nav.classList.add("has-pill");
  // the pill's own height must not count, or the menu could never get shorter
  const W = nav.clientWidth;
  const H = Math.max(0, ...[...nav.children].filter(x => x !== pill && x.offsetParent).map(x => x.offsetTop + x.offsetHeight));
  pill.style.height = H + "px";
  pill.style.background = bg;
  pill.style.opacity = "1";
  const to = { l: a.offsetLeft, t: a.offsetTop, r: W - (a.offsetLeft + a.offsetWidth), b: H - (a.offsetTop + a.offsetHeight) };
  const paint = () => { const s = navPill.st; pill.style.clipPath = `inset(${s.t}px ${s.r}px ${s.b}px ${s.l}px round ${radius})`; };
  const prev = navPill.st;
  if (!prev || !animate || !MOTION_OK) { navPill.st = Object.assign(prev || {}, to); paint(); return; }
  const vertical = Math.abs(to.t - prev.t) >= Math.abs(to.l - prev.l);
  const fwd = vertical ? to.t > prev.t : to.l > prev.l;
  const [lead, trail] = vertical ? (fwd ? ["b", "t"] : ["t", "b"]) : (fwd ? ["r", "l"] : ["l", "r"]);
  Object.keys(to).filter(k => k !== lead && k !== trail).forEach(k => { prev[k] = to[k]; });
  tween(prev, lead, to[lead], 0.36, EASE.out3, paint);
  tween(prev, trail, to[trail], 0.55, EASE.inOut3, paint);
}
window.addEventListener("resize", () => placeNavPill(state._route, false));
// the pill follows the menu while it collapses, expands or hides
if (window.ResizeObserver) new ResizeObserver(() => { if (state._route) placeNavPill(state._route, false); }).observe(document.getElementById("nav"));

// the new page's parts come in one after another while it is being drawn
const ENTER_SEL = ".page-head, .tabs, .card, .kpi, .sector-card, .hc-card, .ms-card";
// big numbers roll their digits before they settle, left to right
function rollDigits(el) {
  const nodes = [];
  const walk = n => n.nodeType === 3 ? (/\d/.test(n.nodeValue) && nodes.push([n, n.nodeValue])) : n.childNodes.forEach(walk);
  walk(el);
  if (!nodes.length) return;
  const t0 = performance.now(), dur = 750;
  const step = now => {
    const p = Math.min(1, (now - t0) / dur);
    nodes.forEach(([n, txt]) => {
      if (!n.isConnected) return;
      const keep = Math.floor(EASE.out3(p) * txt.length);
      n.nodeValue = p >= 1 ? txt : txt.slice(0, keep) + txt.slice(keep).replace(/\d/g, () => String(Math.floor(Math.random() * 10)));
    });
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
let enterObs = null;
function pageEnter(el) {
  if (enterObs) { enterObs.disconnect(); enterObs = null; }
  if (!MOTION_OK) return;
  let i = 0;
  const until = performance.now() + 2600;
  const mark = x => {
    if (x.classList.contains("pg-in")) return;
    const up = x.parentElement && x.parentElement.closest(".pg-in");
    if (up && el.contains(up)) return;                  // its parent already carries it in
    x.classList.add("pg-in");
    x.style.setProperty("--pg-i", Math.min(i++, 10));
    (x.matches(".kpi-value") ? [x] : x.querySelectorAll(".kpi-value")).forEach(rollDigits);
  };
  enterObs = new MutationObserver(muts => {
    if (performance.now() > until) { enterObs.disconnect(); enterObs = null; return; }
    muts.forEach(m => m.addedNodes.forEach(n => {
      if (n.nodeType !== 1) return;
      if (n.matches(ENTER_SEL)) mark(n);
      n.querySelectorAll(ENTER_SEL).forEach(mark);
    }));
  });
  enterObs.observe(el, { childList: true, subtree: true });
}

async function render() {
  const route = (location.hash || "#/dashboard").replace("#/", "").split("?")[0] || "dashboard";
  // the current page is stamped on <html> so a section can carry its own palette
  document.documentElement.dataset.page = route;
  $$("#nav a").forEach(a => a.classList.toggle("active", a.dataset.route === route));
  const prevRoute = state._route;
  state._route = route;
  placeNavPill(route, !!prevRoute);
  const fn = routes[route] || pageDashboard;
  const el = $("#content");
  if (MOTION_OK && prevRoute && prevRoute !== route && el.firstElementChild) {
    // the old page dissolves; its height is held a moment so nothing jumps
    el.style.minHeight = el.offsetHeight + "px";
    el.classList.add("pg-out");
    await new Promise(r => setTimeout(r, 200));
    el.classList.remove("pg-out");
    if (state._route !== route) return;                 // another click came in meanwhile
    setTimeout(() => { if (state._route === route) el.style.minHeight = ""; }, 900);
    window.scrollTo({ top: 0 });
  }
  pageEnter(el);
  // "Loading…" only shows if the page really takes a while
  el.innerHTML = `<div class="empty pg-wait">Loading…</div>`;
  try { await fn(el); } catch (e) { el.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}</div></div>`; }
}

// can this user open a menu section? (admins always can)
function hasMenu(route) {
  if (isAdmin()) return true;
  const ma = String((state.me && state.me.menu_access) || "all").trim();
  return ma === "all" || ma === "" || ma.split(",").map(s => s.trim()).includes(route);
}

/* ---- Remuneration (v1.12) ---------------------------------------------------- */
// Who earns what from a project. Shares use the project's ACTUAL gross profit,
// bringer fees its value (contract value, else revenue). The scheme (Type 1 / 2
// / 3 / STP) is set on the project in Project Details; the value picks the
// tier. The team pool is split by points: grade weight x involvement.
const REMU_TYPES = [["t1", "Type 1 — partner deal"], ["t2", "Type 2 — Finance sets PM"], ["t3", "Type 3"], ["stp", "STP — BOD-defined"]];
const REMU_ROLES = { pm: "Project Manager", team: "Team member", bringer: "Bringer", partner: "Partner", bod: "BOD" };
const REMU_KIND = { pool: "Team pool", partner: "Partner share", bod: "BOD share", bringer: "Bringer fee" };
const remuPct = v => v == null ? "—" : `${String(Math.round(v * 1000) / 10).replace(".", ",")}%`;
const remuGrade = (cfg, g) => { const x = cfg.grades.find(y => y.grade === g) || {}; return `${x.code || "G" + g} · ${t(x.title || "")}`; };
const remuQS = () => `${scopeQS()}&basis=${state.remuBasis || "life"}`;

async function pageRemuneration(el) {
  if (!state.remuTab) state.remuTab = "payout";
  if (!state.remuBasis) state.remuBasis = "life";
  const tabs = [["payout", t("Payout per project")], ["person", t("Per person")], ["schedule", t("Payout schedule & checklist")], ["people", t("People & grades")], ["sim", t("Simulation")], ["scheme", t("Scheme")]];
  el.innerHTML = `
    <div class="page-head"><h2>${t("Remuneration")} <span class="muted" style="font-size:13px;font-weight:500">· ${t("per project — shares use GP, bringer fees use project value")}</span></h2>
      <div class="page-actions"><div class="seg-group" id="rmBasis" title="${t("Which gross profit the shares use")}">
        <button class="seg ${state.remuBasis === "life" ? "active" : ""}" data-b="life">${t("Whole project life")}</button>
        <button class="seg ${state.remuBasis === "year" ? "active" : ""}" data-b="year">${state.year} ${t("only")}</button></div></div></div>
    <div class="tabs" id="rmTabs">${tabs.map(([k, l]) => `<button data-t="${k}" class="${state.remuTab === k ? "active" : ""}">${l}</button>`).join("")}</div>
    <div id="rmBody" class="mt"><div class="card"><div class="empty">${t("Reading…")}</div></div></div>`;
  const show = async () => {
    const body = $("#rmBody");
    body.innerHTML = `<div class="card"><div class="empty">${t("Reading…")}</div></div>`;
    try {
      await ({ payout: remuPayout, person: remuPerson, schedule: remuSchedule, people: remuPeople, sim: remuSim, scheme: remuScheme })[state.remuTab](body, show);
    } catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; }
  };
  $$("#rmTabs button").forEach(b => b.onclick = () => {
    state.remuTab = b.dataset.t;
    $$("#rmTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  $$("#rmBasis .seg").forEach(b => b.onclick = () => { state.remuBasis = b.dataset.b; pageRemuneration(el); });
  await show();
}

// one line per project: its scheme and what the GP is split into
function remuSchemeCell(r) {
  const R = r.result;
  if (!R.scheme) return `<span class="muted">—</span>`;
  return `<b>${esc(t(R.scheme.label))}</b>${r.assumed ? ` <span class="pill draft">${t("assumed")}</span>` : ""}
    ${R.eligible === false ? `<br><span class="pill bad" title="${esc(R.notes.join(" "))}">${t("below min GP")}</span>`
      : R.eligible ? `<br><span class="pill posted">${t("min GP met")}</span>` : ""}`;
}
async function remuPayout(body, reload) {
  const d = await api(`/api/remuneration/projects?${remuQS()}`);
  const cfg = d.config, set = d.projects.filter(p => p.result.scheme), unset = d.projects.filter(p => !p.result.scheme);
  const sum = k => set.reduce((a, p) => a + (p.result[k] || 0), 0);
  const names = id => (d.people.find(x => x.id === id) || {}).name || "?";
  body.innerHTML = `
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">${t("Projects with a scheme")}</div><div class="kpi-value">${set.length}</div>
        <div class="kpi-sub">${t("of")} ${d.projects.length} ${t("projects")} · ${esc(d.scope)}</div></div>
      <div class="kpi hl"><div class="kpi-label">${t("Gross profit")}</div><div class="kpi-value">${fmtShortRp(sum("gp"))}</div>
        <div class="kpi-sub">${state.remuBasis === "year" ? state.year : t("whole project life")}</div></div>
      <div class="kpi green"><div class="kpi-label">${t("Team BONUS pool")}</div><div class="kpi-value">${fmtShortRp(sum("pool"))}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Partner / BOD")}</div><div class="kpi-value">${fmtShortRp(sum("partner") + sum("bod"))}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Bringer fees")}</div><div class="kpi-value">${fmtShortRp(sum("bringer"))}</div></div>
      <div class="kpi"><div class="kpi-label">${t("People paid")}</div><div class="kpi-value">${d.totals.length}</div></div>
    </div>
    <div class="card"><h3>${t("Payout per project")} <span class="muted" style="font-weight:500">· ${t("click a project for its team and each person's share")}</span></h3>
      <div class="pf-scroll"><table class="tbl remu-tbl"><thead><tr><th>${t("Project")}</th><th>${t("Scheme")}</th>
        <th class="num">${t("Project value")}</th><th class="num">${t("Gross profit")}</th><th class="num">${t("Margin")}</th>
        <th class="num">${t("Office")}</th><th class="num">${t("Team pool")}</th><th class="num">${t("Partner / BOD")}</th>
        <th class="num">${t("Bringer")}</th><th>${t("Team")}</th></tr></thead>
        <tbody>${set.map(r => { const R = r.result; return `<tr class="clickable" data-pid="${r.id}">
          <td><b>${esc(r.code)}</b> ${esc(r.name)}<div style="margin-top:3px">${sectorChip(r.type_name, r.type_color)}</div></td>
          <td>${remuSchemeCell(r)}</td>
          <td class="num">${fmtShortRp(r.value)}<br><span class="muted" style="font-size:11px">${r.value_source === "contract" ? t("contract value") : t("revenue")}</span></td>
          <td class="num ${r.gp < 0 ? "neg" : ""}">${fmtShortRp(r.gp)}</td><td class="num">${r.margin == null ? "—" : remuPct(r.margin)}</td>
          <td class="num">${R.scheme.key === "stp" ? `<span class="muted">${t("BOD sets")}</span>` : fmtShortRp(R.office_net)}${R.agent_fee ? `<br><span class="muted" style="font-size:11px">${t("after agent")} ${fmtShortRp(R.agent_fee)}</span>` : ""}</td>
          <td class="num"><b>${fmtShortRp(R.pool)}</b><br><span class="muted" style="font-size:11px">${remuPct(R.pool_pct)}</span></td>
          <td class="num">${R.partner + R.bod ? fmtShortRp(R.partner + R.bod) : "—"}</td>
          <td class="num">${R.bringer ? fmtShortRp(R.bringer) : "—"}</td>
          <td style="font-size:12px">${r.team.length ? [...new Set(r.team.map(m => names(m.person_id)))].slice(0, 3).map(esc).join(", ") + (new Set(r.team.map(m => m.person_id)).size > 3 ? " …" : "")
            : `<span class="neg">${t("no team yet")}</span>`}</td></tr>`; }).join("")
          || `<tr><td colspan="10" class="empty">${t("No project has a remuneration scheme yet — set one below or in Project Details.")}</td></tr>`}</tbody></table></div></div>
    <div class="card mt"><h3>${t("Paid per person")}</h3>
      <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Person")}</th><th>${t("Grade")}</th><th class="num">${t("Projects")}</th>
        <th class="num">${t("Team pool")}</th><th class="num">${t("Bringer fee")}</th><th class="num">${t("Partner / BOD")}</th><th class="num">${t("Total")}</th></tr></thead>
        <tbody>${d.totals.map(x => `<tr><td><b>${esc(x.name || "?")}</b></td><td>${esc(remuGrade(cfg, x.grade))}</td><td class="num">${x.projects}</td>
          <td class="num">${fmt(x.pool)}</td><td class="num">${fmt(x.bringer)}</td><td class="num">${fmt(x.partner + x.bod)}</td>
          <td class="num"><b>${fmt(x.total)}</b></td></tr>`).join("") || `<tr><td colspan="7" class="empty">${t("Nobody is on a project team yet.")}</td></tr>`}</tbody></table></div></div>
    ${unset.length ? `<div class="card mt"><h3>${t("Scheme not set yet")} <span class="muted" style="font-weight:500">· ${unset.length}</span></h3>
      <p class="muted" style="margin-top:-6px">${t("Pick the type here or in Project Details → Edit project. The project value then picks the tier (Low / Medium / High).")}</p>
      <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Project")}</th><th class="num">${t("Project value")}</th><th class="num">${t("Gross profit")}</th><th>${t("Scheme")}</th></tr></thead>
        <tbody>${unset.map(r => `<tr><td><b>${esc(r.code)}</b> ${esc(r.name)} <span class="muted">· ${esc(r.company_code)}</span></td>
          <td class="num">${fmtShortRp(r.value)}</td><td class="num ${r.gp < 0 ? "neg" : ""}">${fmtShortRp(r.gp)}</td>
          <td>${canWrite() ? `<select class="rm-type" data-pid="${r.id}"><option value="">${t("— not set —")}</option>${cfg.types.map(([k, l]) =>
            `<option value="${k}">${esc(t(l))}</option>`).join("")}</select>` : `<span class="muted">—</span>`}</td></tr>`).join("")}</tbody></table></div></div>` : ""}`;
  $$("#rmBody tr[data-pid]").forEach(tr => tr.onclick = () => remuProjectModal(parseInt(tr.dataset.pid, 10), reload));
  $$("#rmBody .rm-type").forEach(s => s.onchange = async () => {
    try { await api(`/api/remuneration/projects/${s.dataset.pid}/scheme`, { method: "PUT", json: { remu_type: s.value || null } }); toast(t("Scheme saved")); reload(); }
    catch (e) { toast(e.message, true); }
  });
}

// (v1.13) Per person: what each one earns, on which projects - click for the
// projects, the role and involvement on each (set here), and every payout.
const RP_ST = { not_closed: ["inactive", "Period not closed"], due: ["draft", "Due"], overdue: ["bad", "Overdue"],
  paid_unlinked: ["draft", "Paid · not in the ledger"], harmonized: ["posted", "Paid · harmonized"],
  date_diff: ["draft", "Ledger date differs"], amount_diff: ["bad", "Ledger amount differs"] };
async function remuPerson(body, reload) {
  const [d, S] = await Promise.all([api(`/api/remuneration/projects?${remuQS()}`), api("/api/remuneration/payouts")]);
  const cfg = d.config, earned = {}; d.totals.forEach(x => earned[x.person_id] = x);
  const per = (pid, p) => (p.lines.find(l => l.person_id === pid) || null);
  const shown = S.periods.filter(p => p.status !== "future").slice(0, 3);
  const onProj = {}; d.projects.forEach(r => r.team.forEach(m => (onProj[m.person_id] = onProj[m.person_id] || new Set()).add(r.id)));
  body.innerHTML = `<div class="card"><h3>${t("Per person")} <span class="muted" style="font-weight:500">· ${t("click a person for their projects, involvement and payouts")}</span></h3>
    <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Person")}</th><th>${t("Grade")}</th><th class="num">${t("Projects")}</th>
      <th class="num">${t("Team pool")}</th><th class="num">${t("Bringer fee")}</th><th class="num">${t("Partner / BOD")}</th><th class="num">${t("Earned")}</th>
      ${shown.map(p => `<th class="num">${esc(p.key)}</th>`).join("")}</tr></thead>
      <tbody>${d.people.map(p => { const e = earned[p.id] || { pool: 0, bringer: 0, partner: 0, bod: 0, total: 0 }; return `<tr class="clickable ${p.is_active ? "" : "muted"}" data-person="${p.id}">
        <td><b>${esc(p.name)}</b>${p.is_sample ? ` <span class="pill draft">${t("sample")}</span>` : ""}</td><td>${esc(remuGrade(cfg, p.grade))}</td>
        <td class="num">${(onProj[p.id] || new Set()).size}</td><td class="num">${fmt(e.pool)}</td><td class="num">${fmt(e.bringer)}</td>
        <td class="num">${fmt(e.partner + e.bod)}</td><td class="num"><b>${fmt(e.total)}</b></td>
        ${shown.map(pp => { const l = per(p.id, pp); return `<td class="num">${l ? `${fmtShortRp(l.amount)}<br><span class="pill ${RP_ST[l.status][0]}" style="font-size:10px">${t(RP_ST[l.status][1])}</span>` : '<span class="muted">—</span>'}</td>`; }).join("")}</tr>`; }).join("")
        || `<tr><td colspan="${7 + shown.length}" class="empty">${t("No one yet — add the consultants in People & grades.")}</td></tr>`}</tbody></table></div>
    <p class="muted" style="font-size:12px;margin:8px 0 0">${t("Earned uses the basis chosen above (whole project life or the year). The period columns are the payout schedule: the 2026 base, then every 6 months.")}</p></div>`;
  $$("tr[data-person]", body).forEach(tr => tr.onclick = () => remuPersonDetail(parseInt(tr.dataset.person, 10), reload));
}
async function remuPersonDetail(pid, reload) {
  let d;
  try { d = await api(`/api/remuneration/people/${pid}/detail?${remuQS()}`); } catch (e) { toast(e.message, true); return; }
  const P = d.person, cfg = d.config, w = (cfg.grades.find(g => g.grade === P.grade) || {}).weight;
  const tot = d.projects.reduce((s, x) => s + x.amount, 0), paid = d.payouts.filter(x => x.paid).reduce((s, x) => s + (x.paid_amount || 0), 0);
  openModal(`<p class="muted" style="margin-top:0">${esc(remuGrade(cfg, P.grade))} · ${t("weight")} ${w} · ${P.is_active ? t("active") : t("inactive")}${P.notes ? " · " + esc(P.notes) : ""}</p>
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">${t("Projects")}</div><div class="kpi-value">${new Set(d.projects.map(x => x.project_id)).size}</div></div>
      <div class="kpi hl"><div class="kpi-label">${t("Earned")}</div><div class="kpi-value">${fmtShortRp(tot)}</div><div class="kpi-sub">${state.remuBasis === "year" ? state.year : t("whole project life")}</div></div>
      <div class="kpi green"><div class="kpi-label">${t("Paid")}</div><div class="kpi-value">${fmtShortRp(paid)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Not paid yet")}</div><div class="kpi-value">${fmtShortRp(d.payouts.filter(x => !x.paid).reduce((s, x) => s + x.amount, 0))}</div></div></div>
    <h3 class="mt">${t("Projects")}</h3>
    <div style="overflow-x:auto"><table class="tbl"><thead><tr><th>${t("Project")}</th><th>${t("Role")}</th><th class="num">${t("Involvement")}</th><th class="num">${t("Points")}</th>
      <th class="num">${t("Share of pool")}</th><th>${t("Scheme")}</th><th class="num">${t("Gross profit")}</th><th class="num">${t("Team pool")}</th><th class="num">${t("Amount")}</th><th></th></tr></thead>
      <tbody>${d.projects.map(x => `<tr><td><b>${esc(x.code)}</b> ${esc(x.name)}<br><span class="muted" style="font-size:11.5px">${esc(x.company_code)} · ${t("team of")} ${x.team_size}</span></td>
        <td>${canWrite() ? `<select class="rpd-role" data-aid="${x.assignment_id}">${Object.entries(REMU_ROLES).map(([k, l]) => `<option value="${k}" ${k === x.role ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select>` : esc(t(REMU_ROLES[x.role] || x.role))}</td>
        <td class="num">${canWrite() ? `<input class="rpd-inv" data-aid="${x.assignment_id}" type="number" min="1" max="100" value="${x.involvement}" style="width:70px;text-align:right">%` : x.involvement + "%"}</td>
        <td class="num">${x.points == null ? "—" : String(x.points).replace(".", ",")}</td><td class="num">${x.pool_share == null ? "—" : remuPct(x.pool_share)}</td>
        <td>${x.scheme ? esc(t(x.scheme)) : '<span class="muted">—</span>'}${x.eligible === false ? `<br><span class="pill bad">${t("below min GP")}</span>` : ""}</td>
        <td class="num">${fmtShortRp(x.gp)}<br><span class="muted" style="font-size:11px">${x.margin == null ? "—" : remuPct(x.margin)}</span></td>
        <td class="num">${fmtShortRp(x.pool)}</td><td class="num"><b>${x.amount ? fmt(x.amount) : "—"}</b>${x.kinds.length ? `<br><span class="muted" style="font-size:11px">${x.kinds.map(k => t(REMU_KIND[k])).join(", ")}</span>` : ""}</td>
        <td>${canWrite() ? `<button class="btn btn-sm btn-ghost rpd-del" data-aid="${x.assignment_id}" title="${t("Remove from the team")}">&times;</button>` : ""}</td></tr>`).join("")
        || `<tr><td colspan="10" class="empty">${t("Not on any project yet.")}</td></tr>`}</tbody></table></div>
    ${canWrite() && d.other_projects.length ? `<div class="filters mt rm-add"><label>${t("Add to project")} <select id="rpdP">${d.other_projects.map(x => `<option value="${x.id}">${esc(x.code)} ${esc(x.name)}</option>`).join("")}</select></label>
      <label>${t("Role")} <select id="rpdR">${Object.entries(REMU_ROLES).map(([k, l]) => `<option value="${k}">${esc(t(l))}</option>`).join("")}</select></label>
      <label>${t("Involvement")} <input id="rpdI" type="number" min="1" max="100" value="100" style="width:80px"> %</label>
      <button class="btn btn-primary" id="rpdAdd">${t("Add")}</button></div>` : ""}
    <h3 class="mt">${t("Payouts")}</h3>
    <table class="tbl"><thead><tr><th>${t("Period")}</th><th>${t("Paid in")}</th><th class="num">${t("Amount")}</th><th>${t("Status")}</th><th>${t("Paid on")}</th></tr></thead>
      <tbody>${d.payouts.map(x => `<tr><td><b>${esc(x.label)}</b>${x.detail && x.detail.length ? `<br><span class="muted" style="font-size:11.5px">${x.detail.map(y => esc(y.code)).filter((v, i, s) => s.indexOf(v) === i).join(", ")}</span>` : ""}</td>
        <td>${esc(x.pay_month)}</td><td class="num"><b>${fmt(x.amount)}</b></td><td><span class="pill ${RP_ST[x.status][0]}">${t(RP_ST[x.status][1])}</span></td>
        <td>${x.paid_date ? fmtDate(x.paid_date) : "—"}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">${t("Nothing earned in any payout period yet.")}</td></tr>`}</tbody></table>`,
    { title: P.name, wide: true });
  const again = () => { remuPersonDetail(pid, reload); if (reload) reload(); };
  const run = async p => { try { await p; again(); } catch (e) { toast(e.message, true); } };
  $$("#modalRoot .rpd-inv").forEach(i => i.onchange = () => run(api(`/api/remuneration/assignments/${i.dataset.aid}`, { method: "PUT", json: { involvement: parseFloat(i.value) } })));
  $$("#modalRoot .rpd-role").forEach(s => s.onchange = () => run(api(`/api/remuneration/assignments/${s.dataset.aid}`, { method: "PUT", json: { role: s.value } })));
  $$("#modalRoot .rpd-del").forEach(b => b.onclick = () => run(api(`/api/remuneration/assignments/${b.dataset.aid}`, { method: "DELETE" })));
  if ($("#rpdAdd")) $("#rpdAdd").onclick = () => run(api(`/api/remuneration/projects/${$("#rpdP").value}/team`, { json: {
    person_id: pid, role: $("#rpdR").value, involvement: parseFloat($("#rpdI").value) } }));
}

// (v1.13) The payout schedule (base 2026, then every 6 months) and Finance's
// checklist: closed amounts, paid or not, the date, and the ledger line.
async function remuSchedule(body, reload) {
  const d = await api("/api/remuneration/payouts");
  const C = d.config, W = canWrite();
  const ST = { closed: ["posted", "Closed"], open: ["draft", "Ended · not closed"], running: ["completed", "Running"], future: ["inactive", "Not started"] };
  if (state.rsOpen == null) state.rsOpen = (d.periods.find(p => p.status !== "closed" && p.status !== "future") || d.periods[0]).key;
  const period = p => {
    const open = state.rsOpen === p.key, paidN = p.lines.filter(l => l.paid).length;
    return `<div class="card rs-per mt ${open ? "open" : ""}" data-key="${esc(p.key)}">
      <div class="rs-per-h" data-tog="${esc(p.key)}"><span class="rs-car">${open ? "&#9662;" : "&#9656;"}</span>
        <b>${esc(p.label)}</b><span class="pill ${ST[p.status][0]}">${t(ST[p.status][1])}</span>
        <span class="muted">${t("paid in")} ${esc(p.pay_month)}</span>
        <span class="rs-per-k"><small>${t("To pay")}</small><b>${fmtShortRp(p.total)}</b></span>
        <span class="rs-per-k"><small>${t("Paid")}</small><b>${fmtShortRp(p.paid_total)}</b></span>
        ${p.status === "closed" && p.lines.length ? `<span class="rs-prog" title="${paidN}/${p.lines.length}"><i style="width:${100 * paidN / p.lines.length}%"></i></span>` : ""}
        <span class="rs-cnt">${Object.entries(p.counts || {}).map(([k, n]) => `<span class="pill ${RP_ST[k][0]}">${t(RP_ST[k][1])} · ${n}</span>`).join("")}</span></div>
      ${open ? `<div class="rs-per-b">
        ${W && p.status !== "closed" && p.status !== "future" ? `<div class="rs-act"><span class="muted">${p.status === "running" ? t("The period is still running — closing now freezes what is earned up to today; anything later is paid in the next period.") : t("Closing freezes each person's amount so Finance can pay it.")}</span>
          <button class="btn btn-primary btn-sm" data-close="${esc(p.key)}">${t("Close period")}</button></div>` : ""}
        ${W && p.status === "closed" ? `<div class="rs-act"><span class="muted">${t("Closed")} ${esc(p.closed_at ? fmtInputStamp(p.closed_at) : "")} ${t("by")} ${esc(p.closed_by || "")}</span>
          <button class="btn btn-sm" data-reopen="${esc(p.key)}">${t("Reopen")}</button></div>` : ""}
        <div style="overflow-x:auto"><table class="tbl rs-tbl"><thead><tr><th>${t("Person")}</th><th>${t("Projects")}</th><th class="num">${t("Amount")}</th>
          <th>${t("Paid")}</th><th>${t("Paid on")}</th><th class="num">${t("Paid amount")}</th><th>${t("Ledger")}</th><th>${t("Status")}</th></tr></thead>
          <tbody>${p.lines.map(l => { const ok = W && p.status === "closed"; return `<tr data-pid="${l.person_id}">
            <td><b>${esc(l.name)}</b></td>
            <td style="font-size:12px">${l.detail.map(x => `<span title="${esc(x.name)} · ${esc(t(REMU_KIND[x.kind] || x.kind))} ${fmt(x.amount)}">${esc(x.code)}</span>`).filter((v, i, s) => s.indexOf(v) === i).join(", ")}</td>
            <td class="num ${l.amount < 0 ? "neg" : ""}"><b>${fmt(l.amount)}</b></td>
            <td>${ok ? `<input type="checkbox" class="rs-paid" ${l.paid ? "checked" : ""}>` : (l.paid ? "&#10003;" : "")}</td>
            <td>${ok && l.paid ? `<input type="date" class="rs-date" value="${esc(l.paid_date || "")}">` : (l.paid_date ? fmtDate(l.paid_date) : "—")}</td>
            <td class="num">${ok && l.paid ? `<input type="number" class="rs-amt" value="${l.paid_amount ?? l.amount}" style="width:130px;text-align:right">` : (l.paid ? fmt(l.paid_amount) : "—")}</td>
            <td style="font-size:12px">${l.ledger ? `${esc(fmtDate(l.ledger.date))} · ${esc(l.ledger.entry_no)}<br><span class="muted">${esc(l.ledger.account)} · ${fmt(l.ledger.amount)}${Math.abs(l.ledger.linked_total - l.ledger.amount) > 1 || l.ledger.linked_total !== (l.paid_amount || 0) ? ` · ${t("for")} ${fmt(l.ledger.linked_total)}` : ""}</span>` : ""}
              ${ok && l.paid ? `<br><button class="btn btn-sm" data-link="1">${l.ledger ? t("Change") : t("Find in the ledger")}</button>` : ""}</td>
            <td><span class="pill ${RP_ST[l.status][0]}">${t(RP_ST[l.status][1])}</span></td></tr>`; }).join("")
            || `<tr><td colspan="8" class="empty">${t("Nobody earned anything in this period.")}</td></tr>`}</tbody></table></div></div>` : ""}</div>`;
  };
  body.innerHTML = `<div class="card"><div class="page-head"><h3 style="margin:0">${t("Payout schedule")}</h3>
      ${W ? `<button class="btn btn-sm" id="rsCfgBtn">${t("Settings")}</button>` : ""}</div>
    <p class="muted" style="margin:0">${t("Base")} ${C.base_year}: ${t("everything earned up to 31 December")} ${C.base_year}, ${t("paid in")} <b>${esc(C.base_pay_month)}</b>.
      ${t("From")} ${C.first_year}: ${t("a payout every")} <b>${C.months} ${t("months")}</b> — ${t("what the projects earned in the period, paid in its last month.")}
      ${t("Each payout is the remuneration on the projects' life-to-date gross profit at the period's end, less what earlier periods paid.")}</p>
    <div id="rsCfg" hidden class="filters mt">
      <label>${t("Base year")} <input id="rsBy" type="number" value="${C.base_year}" style="width:90px"></label>
      <label>${t("Base paid in")} <input id="rsBp" type="month" value="${esc(C.base_pay_month)}"></label>
      <label>${t("Scheme starts")} <input id="rsFy" type="number" value="${C.first_year}" style="width:90px"></label>
      <label>${t("Every")} <select id="rsM">${[1, 3, 6, 12].map(m => `<option value="${m}" ${m === C.months ? "selected" : ""}>${m} ${t("months")}</option>`).join("")}</select></label>
      <button class="btn btn-primary btn-sm" id="rsCfgSave">${t("Save")}</button></div></div>
    ${d.periods.map(period).join("")}`;
  if ($("#rsCfgBtn")) $("#rsCfgBtn").onclick = () => { $("#rsCfg").hidden = !$("#rsCfg").hidden; };
  if ($("#rsCfgSave")) $("#rsCfgSave").onclick = async () => {
    try { await api("/api/remuneration/payout-config", { method: "PUT", json: { base_year: parseInt($("#rsBy").value, 10), base_pay_month: $("#rsBp").value,
      first_year: parseInt($("#rsFy").value, 10), months: parseInt($("#rsM").value, 10) } }); toast(t("Saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
  $$("[data-tog]", body).forEach(h => h.onclick = () => { state.rsOpen = state.rsOpen === h.dataset.tog ? "" : h.dataset.tog; reload(); });
  $$("[data-close]", body).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    if (!confirm(t("Close this period? Each person's amount is frozen for payment."))) return;
    try { const r = await api(`/api/remuneration/periods/${encodeURIComponent(b.dataset.close)}/close`, { json: {} }); toast(`${t("Closed")} · ${r.people} ${t("people")}`); reload(); }
    catch (err) { toast(err.message, true); }
  });
  $$("[data-reopen]", body).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    if (!confirm(t("Reopen this period? Its frozen amounts are dropped and worked out again."))) return;
    try { await api(`/api/remuneration/periods/${encodeURIComponent(b.dataset.reopen)}/reopen`, { json: {} }); toast(t("Reopened")); reload(); }
    catch (err) { toast(err.message, true); }
  });
  const key = () => state.rsOpen;
  const put = async (pid, json) => {
    try { await api(`/api/remuneration/payouts/${encodeURIComponent(key())}/${pid}`, { method: "PUT", json }); reload(); }
    catch (e) { toast(e.message, true); reload(); }
  };
  const today = new Date().toISOString().slice(0, 10);
  $$(".rs-paid", body).forEach(c => c.onchange = () => put(c.closest("tr").dataset.pid, c.checked ? { paid: true, paid_date: today } : { paid: false }));
  $$(".rs-date", body).forEach(i => i.onchange = () => put(i.closest("tr").dataset.pid, { paid_date: i.value }));
  $$(".rs-amt", body).forEach(i => i.onchange = () => put(i.closest("tr").dataset.pid, { paid_amount: parseFloat(i.value) }));
  $$("[data-link]", body).forEach(b => b.onclick = async () => {
    const tr = b.closest("tr"), pid = tr.dataset.pid, dt = $(".rs-date", tr).value, amt = $(".rs-amt", tr).value;
    let c;
    try { c = await api(`/api/remuneration/payouts/${encodeURIComponent(key())}/${pid}/candidates?date=${dt}&amount=${amt}`); } catch (e) { toast(e.message, true); return; }
    const root = openModal(`<p class="muted" style="margin-top:0">${t("Journal lines within 7 days of")} ${fmtDate(dt)}, ${t("closest to")} ${fmtRp(parseFloat(amt))} ${t("first. One bank transfer may pay several people — link it to each of them.")}</p>
      <div class="pf-scroll" style="max-height:55vh"><table class="tbl"><thead><tr><th>${t("Date")}</th><th>${t("Entry")}</th><th>${t("Account")}</th><th>${t("Description")}</th><th class="num">${t("Amount")}</th><th></th></tr></thead>
        <tbody>${c.map(x => `<tr><td>${fmtDate(x.date)}</td><td style="font-size:12px">${esc(x.entry_no)}<br><span class="muted">${esc(x.company_code)}</span></td>
          <td style="font-size:12px">${esc(x.account)}<br><span class="muted">${x.side}</span></td><td style="font-size:12px">${esc(x.description)}</td>
          <td class="num ${Math.abs(x.amount - amt) < 1 ? "pos" : ""}"><b>${fmt(x.amount)}</b></td><td><button class="btn btn-sm" data-line="${x.line_id}">${t("Link")}</button></td></tr>`).join("")
          || `<tr><td colspan="6" class="empty">${t("No journal line near that date — book the payment in Journal Entries or Account Parsing first.")}</td></tr>`}</tbody></table></div>
      ${tr.querySelector("td:nth-child(7) .muted") ? `<div class="form-actions"><button class="btn" id="rsUnlink">${t("Remove the link")}</button></div>` : ""}`,
      { title: t("Find the payment in the ledger"), wide: true });
    $$("[data-line]", root).forEach(x => x.onclick = () => { closeModal(); put(pid, { journal_line_id: parseInt(x.dataset.line, 10) }); });
    if ($("#rsUnlink", root)) $("#rsUnlink", root).onclick = () => { closeModal(); put(pid, { journal_line_id: null }); };
  });
}

// One project: its scheme, the split of its GP, and its team with each share.
async function remuProjectModal(pid, reload) {
  let d;
  try { d = await api(`/api/remuneration/projects/${pid}?basis=${state.remuBasis || "life"}&year=${state.year}`); }
  catch (e) { toast(e.message, true); return; }
  const P = d.project, R = P.result, cfg = d.config, S = R.scheme;
  const person = id => d.people.find(x => x.id === id) || {};
  const paid = {};
  R.payouts.forEach(po => { const k = po.person_id + ":" + po.role; paid[k] = paid[k] || { amount: 0, points: po.points, kind: po.kind }; paid[k].amount += po.amount; });
  const gp = Math.max(0, R.gp), seg = (v, cls, label) => v > 0 && gp > 0 ? `<span class="${cls}" style="width:${Math.max(2, 100 * v / gp)}%" title="${esc(label)} ${fmtRp(v)}"></span>` : "";
  openModal(`
    <p class="muted" style="margin-top:0">${esc(P.company_code)} · ${P.type_name ? esc(P.type_name) : t("no sector")} ·
      ${t("value")} <b>${fmtRp(P.value)}</b> (${P.value_source === "contract" ? t("contract value") : t("revenue — no contract value set")}) ·
      ${state.remuBasis === "year" ? state.year : t("whole project life")}</p>
    <div class="grid kpis">
      <div class="kpi hl"><div class="kpi-label">${t("Scheme")}</div><div class="kpi-value" style="font-size:17px">${S ? esc(t(S.label)) : "—"}</div>
        <div class="kpi-sub">${S ? esc(S.value_label) : t("set the type below")}</div></div>
      <div class="kpi ${R.gp < 0 ? "red" : ""}"><div class="kpi-label">${t("Gross profit")}</div><div class="kpi-value">${fmtShortRp(R.gp)}</div>
        <div class="kpi-sub">${t("margin")} ${R.margin == null ? "—" : remuPct(R.margin)}${S && S.min_gp != null ? ` · ${t("min")} ${remuPct(S.min_gp)}` : ""}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Office")}</div><div class="kpi-value">${S && S.key === "stp" ? "—" : fmtShortRp(R.office_net)}</div>
        <div class="kpi-sub">${S && S.office != null ? remuPct(S.office) : ""}${R.agent_fee ? ` · ${t("agent")} −${fmtShortRp(R.agent_fee)}` : ""}</div></div>
      <div class="kpi green"><div class="kpi-label">${t("Team pool")}</div><div class="kpi-value">${fmtShortRp(R.pool)}</div>
        <div class="kpi-sub">${remuPct(R.pool_pct)}${R.eligible === false ? ` · <span class="neg">${t("not paid")}</span>` : ""}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Partner / BOD")}</div><div class="kpi-value">${fmtShortRp(R.partner + R.bod)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Bringer fee")}</div><div class="kpi-value">${fmtShortRp(R.bringer)}</div>
        <div class="kpi-sub">${S && S.bringer ? remuPct(S.bringer) + " " + t("of value") : ""}</div></div>
    </div>
    ${S && gp > 0 ? `<div class="remu-bar">${seg(R.office_net, "o", t("Office"))}${seg(R.agent_fee, "a", t("Agent"))}${seg(R.pool, "p", t("Team pool"))}${seg(R.partner + R.bod, "b", t("Partner / BOD"))}${seg(R.undecided, "u", t("BOD sets"))}</div>
      <div class="remu-legend"><span><i class="o"></i>${t("Office")}</span>${R.agent_fee ? `<span><i class="a"></i>${t("Agent")}</span>` : ""}<span><i class="p"></i>${t("Team pool")}</span>
        <span><i class="b"></i>${t("Partner / BOD")}</span>${R.undecided ? `<span><i class="u"></i>${t("BOD sets")}</span>` : ""}</div>` : ""}
    ${R.notes.map(n => `<div class="warn watch" style="margin-top:8px"><span class="warn-ic">›</span><span>${esc(n)}</span></div>`).join("")}
    <h3 class="mt">${t("Team & payout")}</h3>
    <table class="tbl"><thead><tr><th>${t("Person")}</th><th>${t("Grade")}</th><th>${t("Role")}</th><th class="num">${t("Involvement")}</th>
      <th class="num">${t("Points")}</th><th class="num">${t("Amount")}</th><th></th></tr></thead>
      <tbody>${P.team.map(m => { const pp = person(m.person_id), k = paid[m.person_id + ":" + m.role] || {}; return `<tr>
        <td><b>${esc(pp.name || "?")}</b>${pp.is_sample ? ` <span class="pill draft">${t("sample")}</span>` : ""}</td>
        <td>${esc(remuGrade(cfg, pp.grade))}</td><td>${esc(t(REMU_ROLES[m.role] || m.role))}</td>
        <td class="num">${canWrite() ? `<input class="rm-inv" data-aid="${m.id}" type="number" min="1" max="100" value="${m.involvement}" style="width:70px;text-align:right">%` : m.involvement + "%"}</td>
        <td class="num">${k.points == null ? "—" : String(k.points).replace(".", ",")}</td>
        <td class="num"><b>${k.amount ? fmt(k.amount) : "—"}</b>${k.kind ? `<br><span class="muted" style="font-size:11px">${esc(t(REMU_KIND[k.kind]))}</span>` : ""}</td>
        <td>${canWrite() ? `<button class="btn btn-sm btn-ghost rm-del" data-aid="${m.id}" title="${t("Remove from the team")}">&times;</button>` : ""}</td></tr>`; }).join("")
        || `<tr><td colspan="7" class="empty">${t("Nobody on this project yet.")}</td></tr>`}</tbody></table>
    ${R.unpaid.map(u => `<p class="neg" style="font-size:12.5px">${esc(t(REMU_KIND[u.kind]))} ${fmtRp(u.amount)} — ${esc(u.why)}.</p>`).join("")}
    ${canWrite() ? `<div class="filters mt rm-add">
      <label>${t("Person")} <select id="rmP">${d.people.filter(x => x.is_active).map(x => `<option value="${x.id}">${esc(x.name)} · G${x.grade}</option>`).join("")
        || `<option value="">${t("add people in People & grades first")}</option>`}</select></label>
      <label>${t("Role")} <select id="rmR">${Object.entries(REMU_ROLES).map(([k, l]) => `<option value="${k}">${esc(t(l))}</option>`).join("")}</select></label>
      <label>${t("Involvement")} <input id="rmI" type="number" min="1" max="100" value="100" style="width:80px"> %</label>
      <button class="btn btn-primary" id="rmAdd">${t("Add to team")}</button></div>
    <div class="card mt" style="background:var(--bg)"><b>${t("Scheme of this project")}</b> <span class="muted">· ${t("also in Project Details → Edit project")}</span>
      <div class="filters mt"><label>${t("Type")} <select id="rmT"><option value="">${t("— not set —")}</option>${cfg.types.map(([k, l]) =>
        `<option value="${k}" ${P.remu_type === k ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>
        <label>${t("STP team pool (% of GP)")} <input id="rmS" type="number" min="5" max="10" step="0.5" value="${P.remu_stp_pct ?? ""}" style="width:80px"></label>
        <label>${t("Agent")} <input id="rmA" value="${esc(P.remu_agent || "")}" placeholder="${t("blank = no agent")}"></label>
        <button class="btn" id="rmSave">${t("Save scheme")}</button></div></div>` : ""}`,
    { title: `${t("Remuneration")} — ${P.code} ${P.name}`, wide: true });
  const again = () => { remuProjectModal(pid, reload); if (reload) reload(); };
  const run = async (p) => { try { await p; again(); } catch (e) { toast(e.message, true); } };
  $$("#modalRoot .rm-inv").forEach(i => i.onchange = () => run(api(`/api/remuneration/assignments/${i.dataset.aid}`, { method: "PUT", json: { involvement: parseFloat(i.value) } })));
  $$("#modalRoot .rm-del").forEach(b => b.onclick = () => run(api(`/api/remuneration/assignments/${b.dataset.aid}`, { method: "DELETE" })));
  if ($("#rmAdd")) $("#rmAdd").onclick = () => run(api(`/api/remuneration/projects/${pid}/team`, { json: {
    person_id: parseInt($("#rmP").value, 10), role: $("#rmR").value, involvement: parseFloat($("#rmI").value) } }));
  if ($("#rmSave")) $("#rmSave").onclick = () => run(api(`/api/remuneration/projects/${pid}/scheme`, { method: "PUT", json: {
    remu_type: $("#rmT").value || null, remu_stp_pct: $("#rmS").value === "" ? null : parseFloat($("#rmS").value), remu_agent: $("#rmA").value } }));
}

// The consultants and their grades: G1 Analyst, G2 Consultant, G3 Project
// Manager, G4 Partner - each grade with the weight its points carry.
async function remuPeople(body, reload) {
  const [people, cfg] = await Promise.all([api("/api/remuneration/people"), api("/api/remuneration/config")]);
  const d = await api(`/api/remuneration/projects?${remuQS()}`);
  const earned = {}; d.totals.forEach(x => earned[x.person_id] = x);
  const samples = people.filter(p => p.is_sample).length;
  body.innerHTML = `<div class="grid two-col">
    <div class="card"><div class="page-head"><h3 style="margin:0">${t("People")} <span class="muted" style="font-weight:500">· ${people.length}</span></h3>
        ${canWrite() && samples ? `<button class="btn btn-sm btn-danger" id="rmClear">${t("Remove the sample people")} (${samples})</button>` : ""}</div>
      ${canWrite() ? `<div class="filters" style="margin:6px 0 10px"><input id="rmNewName" placeholder="${t("Full name")}" style="min-width:200px">
        <select id="rmNewGrade">${cfg.grades.map(g => `<option value="${g.grade}">${esc(g.code)} — ${esc(t(g.title))}</option>`).join("")}</select>
        <button class="btn btn-primary" id="rmNewAdd">+ ${t("Add person")}</button></div>` : ""}
      <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Name")}</th><th>${t("Grade")}</th><th class="num">${t("Projects")}</th>
        <th class="num">${t("Earned")}</th><th></th></tr></thead>
        <tbody>${people.map(p => { const e = earned[p.id] || {}; return `<tr class="${p.is_active ? "" : "muted"}">
          <td><b>${esc(p.name)}</b>${p.is_sample ? ` <span class="pill draft">${t("sample")}</span>` : ""}${p.is_active ? "" : ` <span class="pill inactive">${t("inactive")}</span>`}
            ${p.notes ? `<br><span class="muted" style="font-size:11.5px">${esc(p.notes)}</span>` : ""}</td>
          <td>${esc(remuGrade(cfg, p.grade))}</td><td class="num">${e.projects || 0}</td><td class="num">${fmt(e.total || 0)}</td>
          <td>${canWrite() ? `<button class="btn btn-sm" data-edit="${p.id}">${t("Edit")}</button>` : ""}</td></tr>`; }).join("")
          || `<tr><td colspan="5" class="empty">${t("No one yet — add the consultants, or try the Simulation tab with made-up names.")}</td></tr>`}</tbody></table></div></div>
    <div class="card"><div class="page-head"><h3 style="margin:0">${t("Grades")}</h3>
        ${isAdmin() ? `<button class="btn btn-sm btn-primary" id="rmGradeSave">${t("Save")}</button>` : ""}</div>
      <p class="muted" style="margin-top:-6px">${t("A person's points on a project = their grade's weight × their involvement. The team pool is split by points.")}</p>
      <table class="tbl"><thead><tr><th>${t("Grade")}</th><th>${t("Title")}</th><th class="num">${t("Weight")}</th><th class="num">${t("People")}</th></tr></thead>
        <tbody>${cfg.grades.map(g => `<tr><td><b>${esc(g.code)}</b></td>
          <td>${isAdmin() ? `<input class="rm-gt" data-g="${g.grade}" value="${esc(g.title)}">` : esc(t(g.title))}</td>
          <td class="num">${isAdmin() ? `<input class="rm-gw" data-g="${g.grade}" type="number" min="0.1" step="0.1" value="${g.weight}" style="width:80px;text-align:right">` : g.weight}</td>
          <td class="num">${people.filter(p => p.grade === g.grade && p.is_active).length}</td></tr>`).join("")}</tbody></table></div></div>`;
  if ($("#rmNewAdd")) $("#rmNewAdd").onclick = async () => {
    try { await api("/api/remuneration/people", { json: { name: $("#rmNewName").value, grade: parseInt($("#rmNewGrade").value, 10) } }); toast(t("Person added")); reload(); }
    catch (e) { toast(e.message, true); }
  };
  if ($("#rmClear")) $("#rmClear").onclick = async () => {
    if (!confirm(t("Remove every sample person and their places on project teams?"))) return;
    try { const r = await api("/api/remuneration/people/sample", { method: "DELETE" }); toast(`${r.removed} ${t("removed")}`); reload(); }
    catch (e) { toast(e.message, true); }
  };
  $$("#rmBody [data-edit]").forEach(b => b.onclick = () => remuPersonModal(people.find(p => p.id == b.dataset.edit), cfg, reload));
  if ($("#rmGradeSave")) $("#rmGradeSave").onclick = async () => {
    const grades = cfg.grades.map(g => ({ grade: g.grade, title: $(`#rmBody .rm-gt[data-g="${g.grade}"]`).value,
      weight: parseFloat($(`#rmBody .rm-gw[data-g="${g.grade}"]`).value) }));
    try { await api("/api/remuneration/config", { method: "PUT", json: { grades } }); toast(t("Grades saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
}
function remuPersonModal(p, cfg, reload) {
  openModal(`<div class="form-grid">
      <label class="full">${t("Name")} <input id="rpName" value="${esc(p.name)}"></label>
      <label>${t("Grade")} <select id="rpGrade">${cfg.grades.map(g => `<option value="${g.grade}" ${g.grade === p.grade ? "selected" : ""}>${esc(g.code)} — ${esc(t(g.title))}</option>`).join("")}</select></label>
      <label style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" id="rpActive" ${p.is_active ? "checked" : ""} style="width:auto"> ${t("Active")}</label>
      <label class="full">${t("Notes")} <input id="rpNotes" value="${esc(p.notes || "")}"></label></div>
    <div class="form-actions"><button class="btn btn-danger" id="rpDel">${t("Delete")}</button><button class="btn btn-primary" id="rpSave">${t("Save")}</button></div>`,
    { title: t("Edit person"), small: true });
  $("#rpSave").onclick = async () => {
    try { await api(`/api/remuneration/people/${p.id}`, { method: "PUT", json: { name: $("#rpName").value, grade: parseInt($("#rpGrade").value, 10),
      notes: $("#rpNotes").value, is_active: $("#rpActive").checked } }); toast(t("Saved")); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
  $("#rpDel").onclick = async () => {
    if (!confirm(t("Delete this person and their places on project teams?"))) return;
    try { await api(`/api/remuneration/people/${p.id}`, { method: "DELETE" }); toast(t("Deleted")); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

// A what-if with made-up names on the real projects' actual GP. Nothing is saved
// unless "Keep these names" is pressed.
async function remuSim(body, reload) {
  const o = state.remuSimOpts = state.remuSimOpts || { seed: 1, people: 8, projects: 6, assumed: "t2" };
  body.innerHTML = `<div class="card"><div class="filters">
      <label>${t("Made-up people")} <input id="rsN" type="number" min="2" max="40" value="${o.people}" style="width:70px"></label>
      <label>${t("Projects (highest GP first)")} <input id="rsP" type="number" min="1" max="30" value="${o.projects}" style="width:70px"></label>
      <label>${t("Projects with no scheme count as")} <select id="rsT">${REMU_TYPES.map(([k, l]) => `<option value="${k}" ${o.assumed === k ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>
      <button class="btn btn-primary" id="rsRun">${t("Run simulation")}</button>
      <button class="btn" id="rsNew">&#8635; ${t("New names")}</button></div>
    <p class="muted" style="margin:6px 0 0">${t("Random names and teams on your real projects' actual gross profit — nothing is saved. Projects that already have a scheme keep it.")}</p></div>
    <div id="rsOut" class="mt"></div>`;
  const run = async () => {
    Object.assign(o, { people: parseInt($("#rsN").value, 10), projects: parseInt($("#rsP").value, 10), assumed: $("#rsT").value });
    const out = $("#rsOut");
    out.innerHTML = `<div class="card"><div class="empty">${t("Reading…")}</div></div>`;
    let d;
    try { d = await api(`/api/remuneration/simulate?${remuQS()}`, { json: { seed: o.seed, people: o.people, projects: o.projects, assumed_type: o.assumed } }); }
    catch (e) { out.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
    const cfg = d.config, nm = k => (d.people.find(p => p.key === k) || {}).name || "?";
    out.innerHTML = `
      <div class="card"><div class="page-head"><h3 style="margin:0">${t("The made-up team")} <span class="muted" style="font-weight:500">· ${d.people.length}</span></h3>
          ${canWrite() ? `<button class="btn btn-sm" id="rsKeep">${t("Keep these names as sample people")}</button>` : ""}</div>
        <div class="rs-people">${d.people.map(p => `<span class="rs-chip g${p.grade}"><b>${esc(p.name)}</b> ${esc(remuGrade(cfg, p.grade))}</span>`).join("")}</div></div>
      <div class="rs-grid mt">${d.projects.map(r => { const R = r.result; return `<div class="card rs-card">
        <div class="rs-h"><b>${esc(r.code)}</b> ${esc(r.name)}</div>
        <div class="muted" style="font-size:12px">${R.scheme ? esc(t(R.scheme.label)) : "—"}${r.assumed ? ` · ${t("assumed")}` : ""} · ${t("GP")} ${fmtShortRp(R.gp)} · ${t("margin")} ${R.margin == null ? "—" : remuPct(R.margin)}</div>
        <div class="rs-split"><span>${t("Team pool")} <b>${fmtShortRp(R.pool)}</b></span>${R.partner + R.bod ? `<span>${t("Partner / BOD")} <b>${fmtShortRp(R.partner + R.bod)}</b></span>` : ""}
          ${R.bringer ? `<span>${t("Bringer")} <b>${fmtShortRp(R.bringer)}</b></span>` : ""}</div>
        ${R.eligible === false ? `<div class="neg" style="font-size:12px">${t("Below the minimum GP — the team pool is not paid.")}</div>` : ""}
        <table class="tbl rs-tbl"><tbody>${R.payouts.map(po => `<tr><td>${esc(nm(po.person_id))}</td><td class="muted">${esc(t(REMU_ROLES[po.role]))}</td>
          <td class="num"><b>${fmtShortRp(po.amount)}</b></td></tr>`).join("")}</tbody></table></div>`; }).join("")
        || `<div class="card"><div class="empty">${t("No project with a positive gross profit in this scope.")}</div></div>`}</div>
      <div class="card mt"><h3>${t("What each person would earn")}</h3>
        <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Person")}</th><th>${t("Grade")}</th><th class="num">${t("Projects")}</th>
          <th class="num">${t("Team pool")}</th><th class="num">${t("Bringer fee")}</th><th class="num">${t("Partner / BOD")}</th><th class="num">${t("Total")}</th></tr></thead>
          <tbody>${d.totals.map(x => `<tr><td><b>${esc(nm(x.person_id))}</b></td><td>${esc(remuGrade(cfg, x.grade))}</td><td class="num">${x.projects}</td>
            <td class="num">${fmt(x.pool)}</td><td class="num">${fmt(x.bringer)}</td><td class="num">${fmt(x.partner + x.bod)}</td><td class="num"><b>${fmt(x.total)}</b></td></tr>`).join("")}</tbody></table></div></div>`;
    if ($("#rsKeep")) $("#rsKeep").onclick = async () => {
      try { const r = await api("/api/remuneration/people/sample", { json: { people: d.people } }); toast(`${r.added} ${t("sample people added — find them in People & grades")}`); }
      catch (e) { toast(e.message, true); }
    };
  };
  $("#rsRun").onclick = run;
  $("#rsNew").onclick = () => { o.seed += 1; run(); };
  run();
}

// The policy sheet: what each scheme gives the office, the team pool, the
// bringer and the partner / BOD. An admin can change the percentages.
async function remuScheme(body, reload) {
  const cfg = await api("/api/remuneration/config");
  const ed = isAdmin();
  const cell = (s, k, txt) => ed && s[k] != null ? `<input class="rm-sc" data-s="${s.key}" data-k="${k}" type="number" step="0.5" min="0" max="100"
      value="${Math.round(s[k] * 1000) / 10}" style="width:70px;text-align:right">%` : (txt != null ? txt : (s[k] == null ? "—" : remuPct(s[k])));
  const poolTxt = s => s.key === "stp" ? `${remuPct(cfg.stp_range[0])}–${remuPct(cfg.stp_range[1])} ${t("of GP")}` : null;
  body.innerHTML = `<div class="card"><div class="page-head"><h3 style="margin:0">${t("Remuneration scheme")} <span class="muted" style="font-weight:500">· ${t("per project")}</span></h3>
      ${ed ? `<button class="btn btn-sm btn-primary" id="rmScSave">${t("Save")}</button>` : ""}</div>
    <p class="muted" style="margin-top:-6px">${t("Shares use GP. Bringer fees use project value.")}</p>
    <div class="pf-scroll"><table class="tbl remu-scheme"><thead><tr><th>${t("Scheme")}</th><th>${t("Project value")}</th><th class="num">${t("Min. GP")}</th>
      <th class="num">${t("Office")}</th><th class="num">${t("Team BONUS pool")}</th><th class="num">${t("Bringer")}</th><th class="num">${t("Partner / BOD")}</th></tr></thead>
      <tbody>${cfg.schemes.map(s => `<tr><td><b>${esc(t(s.label))}</b></td><td>${esc(s.value_label)}</td>
        <td class="num">${cell(s, "min_gp")}</td>
        <td class="num">${cell(s, "office", s.key === "stp" ? t("Not set") : null)}</td>
        <td class="num">${cell(s, "pool", poolTxt(s))}${s.pool_with_bod ? ` <span class="muted">${t("team + BOD")}</span>` : ""}</td>
        <td class="num">${cell(s, "bringer", s.key === "stp" ? t("Not set") : null)}</td>
        <td class="num">${s.partner != null ? `${t("Partner")} ${cell(s, "partner")}` : s.bod != null ? `${t("BOD")} ${cell(s, "bod")}`
          : s.pool_with_bod ? t("Within the pool") : s.key === "stp" ? t("Not set") : "—"}</td></tr>`).join("")}</tbody></table></div>
    <p class="muted mt" style="font-size:12.5px">${t("Type 1: the partner is PM; office fixed at 60%, partner and team negotiate within 40%. Type 2: Finance sets the PM; the project value picks Low (< Rp100m), Medium (Rp100m–Rp1bn) or High (Rp1bn–Rp5bn), and above Rp5bn it is an STP. Type 3: Low below Rp500m, High from Rp500m.")}</p>
    <p class="muted" style="font-size:12.5px">${t("Agent, if used:")} ${ed ? `<input id="rmAgentRate" type="number" step="0.5" min="0" max="100" value="${Math.round(cfg.agent_rate * 1000) / 10}" style="width:70px;text-align:right">%`
      : remuPct(cfg.agent_rate)} ${t("of the project value, from the office's share. Eligibility (min GP) is separate from the bringer award.")}</p></div>`;
  if ($("#rmScSave")) $("#rmScSave").onclick = async () => {
    const schemes = {};
    $$("#rmBody .rm-sc").forEach(i => { (schemes[i.dataset.s] = schemes[i.dataset.s] || {})[i.dataset.k] = i.value === "" ? null : parseFloat(i.value) / 100; });
    try { await api("/api/remuneration/config", { method: "PUT", json: { schemes, agent_rate: parseFloat($("#rmAgentRate").value) / 100 } }); toast(t("Scheme saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ---- CEO Dashboard ------------------------------------------------------------ */
// Cash control, project highlights, the SBU tracker and the Investment Center -
// loaded after the KPI tiles, so a slow SBU never holds the page up.
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}
const ceoB = v => v == null ? "—" : `Rp ${(v / 1e9).toFixed(2)}B`;

function ceoCashChart(c) {
  const W = 600, H = 236, padL = 44, padR = 16, padT = 14, padB = 30;
  // the scale follows actual, forecast and the minimum; the budget path joins it
  // only when switched on, so a budget far from reality cannot flatten the lines
  const showBudget = !!state.ceoBudgetLine;
  const vals = [c.minimum, 0];
  c.months.forEach(m => [m.actual, m.forecast, showBudget ? m.budget : null].forEach(v => { if (v != null) vals.push(v); }));
  const step = niceStep((Math.max(...vals) - Math.min(...vals)) / 3);
  const lo = Math.floor(Math.min(...vals) / step) * step, hi = Math.ceil(Math.max(...vals) / step) * step || step;
  const x = i => padL + i * (W - padL - padR) / 11;
  const y = v => padT + (hi - v) / (hi - lo || 1) * (H - padT - padB);
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="ceo-cash-svg" xmlns="http://www.w3.org/2000/svg">`;
  for (let v = lo; v <= hi + step / 2; v += step) {
    svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--border);stroke-width:1"/>
      <text x="${padL - 8}" y="${y(v) + 4}" text-anchor="end" style="fill:var(--muted);font-size:11px">${(v / 1e9).toFixed(1)}</text>`;
  }
  c.months.forEach((m, i) => {
    svg += `<text x="${x(i)}" y="${H - 9}" text-anchor="middle" style="fill:var(--muted);font-size:10.5px;opacity:${i % 2 ? .55 : 1}">${esc(t(m.label))}</text>`;
  });
  const pts = key => c.months.map((m, i) => m[key] == null ? null : [x(i), y(m[key]), i]).filter(Boolean);
  const path = p => p.map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)},${q[1].toFixed(1)}`).join(" ");
  // the budget path for the whole year: what the plan said cash would be
  const bp = showBudget ? pts("budget") : [];
  if (bp.length) svg += `<path d="${path(bp)}" style="fill:none;stroke:var(--muted);stroke-width:1.2;opacity:.45"/>`;
  // minimum cash from the Oracle's policy
  svg += `<line x1="${padL}" x2="${W - padR}" y1="${y(c.minimum)}" y2="${y(c.minimum)}" style="stroke:#e9b25c;stroke-width:1.4;stroke-dasharray:2 4"/>`;
  const ap = pts("actual"), fp = pts("forecast");
  if (ap.length > 1) svg += `<path d="${path(ap)} L${ap[ap.length - 1][0]},${y(lo)} L${ap[0][0]},${y(lo)} Z" style="fill:var(--ceo-area);stroke:none"/>`;
  if (fp.length > 1) svg += `<path d="${path(fp)}" style="fill:none;stroke:#e9b25c;stroke-width:2.2;stroke-dasharray:6 5"/>`;
  if (ap.length > 1) svg += `<path d="${path(ap)}" style="fill:none;stroke:#e9b25c;stroke-width:2.6"/>`;
  ap.forEach((q, i) => { const m = c.months[q[2]];
    svg += `<circle cx="${q[0]}" cy="${q[1]}" r="${i === ap.length - 1 ? 6 : 3}" style="fill:#e9b25c"><title>${esc(t(m.label))}: ${fmtRp(m.actual)}</title></circle>`; });
  fp.forEach((q, i) => { if (!i && ap.length) return;
    const m = c.months[q[2]];
    svg += `<circle cx="${q[0]}" cy="${q[1]}" r="3" style="fill:#e9b25c"><title>${esc(t(m.label))} · ${t("forecast")}: ${fmtRp(m.forecast)}</title></circle>`; });
  return svg + "</svg>";
}

function ceoCashCard(c) {
  if (c.error) return `<div class="card ceo-card"><h3>${t("Cash control")}</h3><p class="neg">${esc(c.error)}</p></div>`;
  const above = c.status === "above";
  return `<div class="card ceo-card ceo-cash">
    <div class="ceo-head"><b><span class="ceo-dot"></span>${t("Cash control")}</b>
      <span class="muted">${c.through ? `${esc(t(c.months[c.through - 1].label))} ${c.year} → ${t("forecast")}` : t("all forecast")}</span></div>
    <div class="ceo-sub">${t("CLOSING CASH · RP BILLION")}</div>
    <div class="ceo-big"><span>Rp</span> <b>${(c.latest / 1e9).toFixed(2)}B</b>
      <em class="${above ? "pos" : "neg"}">${above ? t("Above minimum") : t("Below minimum")}</em>
      <a href="#" id="ceoInspect" class="ceo-link">${t("Inspect accounts")} &#8599;</a></div>
    ${ceoCashChart(c)}
    <div class="ceo-legend"><span><i class="ln"></i>${t("Actual")}</span><span><i class="ln dash"></i>${t("Forecast")}</span>
      <button type="button" class="ceo-lg-btn ${state.ceoBudgetLine ? "on" : ""}" id="ceoBudgetToggle" title="${t("Show or hide the budget path")}"><i class="ln grey"></i>${t("Budget")}</button>
      <span><i class="ln dot"></i>${t("Minimum")} ${ceoB(c.minimum)}</span></div>
    ${c.through ? (() => { const m = c.months[c.through - 1], gap = m.actual - m.budget;
      return `<p class="ceo-vs">${t("By")} ${esc(t(m.label))} ${t("the budget planned")} <b>${ceoB(m.budget)}</b>; ${t("actual")} <b>${ceoB(m.actual)}</b>
        <span class="${gap < 0 ? "neg" : "pos"}">(${gap < 0 ? "−" : "+"}${ceoB(Math.abs(gap)).replace("Rp ", "Rp ")})</span></p>`; })() : ""}
    <p class="muted ceo-note">${t("Year-end forecast")} <b>${ceoB(c.year_end)}</b>${c.first_below_month ? ` · <span class="neg">${t("below the minimum from")} ${esc(t(MONTH_NAMES[c.first_below_month - 1]))}</span>` : ""}.
      ${t("Actual = cash & bank in the ledger; forecast = the last actual closing plus the Budget Center's net for each month; minimum = the Oracle's cash policy.")}</p>
  </div>`;
}

function ceoInspectModal(c) {
  const total = c.accounts.reduce((a, r) => a + (r.balance || 0), 0);
  openModal(`<p class="muted" style="margin-top:0">${t("Balances before")} ${fmtDate(c.accounts_as_of)}.</p>
    <table class="tbl"><thead><tr><th>Co.</th><th>${t("Account")}</th><th class="num">${t("Balance")}</th></tr></thead>
      <tbody>${c.accounts.map(r => `<tr><td>${esc(r.company_code)}</td><td>${esc(r.code)} ${esc(r.name)}</td>
        <td class="num ${r.balance < 0 ? "neg" : ""}">${fmt(r.balance)}</td></tr>`).join("") || `<tr><td colspan="3" class="empty">—</td></tr>`}
        <tr class="total"><td colspan="2">${t("TOTAL")}</td><td class="num">${fmt(total)}</td></tr></tbody></table>
    <h4 class="ex-h4 mt">${t("Month by month")}</h4>
    <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Month")}</th><th class="num">${t("Actual")}</th>
      <th class="num">${t("Forecast")}</th><th class="num">${t("Budget")}</th><th class="num">${t("Budget net")}</th></tr></thead>
      <tbody>${c.months.map(m => `<tr><td>${esc(fmtYM(m.month))}</td><td class="num">${m.actual == null ? "" : fmt(m.actual)}</td>
        <td class="num muted">${m.forecast == null ? "" : fmt(m.forecast)}</td><td class="num muted">${fmt(m.budget)}</td>
        <td class="num ${m.budget_net < 0 ? "neg" : "pos"}">${fmt(m.budget_net)}</td></tr>`).join("")}</tbody></table></div>
    ${(c.floors || []).length ? `<p class="muted mt" style="font-size:12px">${t("Minimum per company")}: ${c.floors.map(f => `${esc(f.company_code)} ${fmtShortRp(f.floor)}`).join(" · ")}</p>` : ""}`,
    { title: t("Cash & bank accounts") });
}

// (v1.12b) a project's short code for the highlight tiles: the one set on the
// project, else the first letters of its name (+ the year's last two digits)
const ABBR_SKIP = new Set(["DAN", "AND", "THE", "OF", "FOR", "TO", "DI", "KE", "PT", "CV", "&"]);
function prjAbbr(r) {
  if (r.project_abbr) return r.project_abbr;
  const src = String(r.project_name || r.title || r.project_code || "").toUpperCase();
  const words = src.replace(/[()\[\],.:;'"]/g, " ").split(/[\s\-–—_/]+/)
    .filter(w => w && /[A-Z]/.test(w) && !ABBR_SKIP.has(w));
  let a = words.length === 1 ? words[0].replace(/[^A-Z0-9]/g, "").slice(0, 3) : words.slice(0, 3).map(w => w[0]).join("");
  const yr = (src.match(/\b20(\d{2})\b/) || [])[1];
  if (yr && a.length < 4) a += yr;
  return a || "?";
}

function ceoHighlightsCard(h) {
  if (h.error) return `<div class="card ceo-card"><h3>${t("Project highlights")}</h3><p class="neg">${esc(h.error)}</p></div>`;
  if (!state.ceoHl) state.ceoHl = h.delayed.count ? "delayed" : "spm";
  const tabs = [["delayed", t("Delayed"), h.delayed], ["spm", t("In SPM process"), h.spm], ["done", t("Done"), h.done]];
  const cur = (tabs.find(x => x[0] === state.ceoHl) || tabs[0])[2];
  const row = r => {
    const name = r.project_code ? `<b>${esc(r.project_code)}</b> ${esc(r.project_name)}` : `<b>${esc(r.title || "—")}</b>`;
    const when = state.ceoHl === "delayed" ? `<span class="neg">${r.days_late} ${t("days late")}</span> <span class="muted">· ${t("due")} ${fmtDate(r.due)}</span>`
      : state.ceoHl === "spm" ? (r.days_late ? `<span class="neg">${r.days_late} ${t("days late")}</span>` : `<span class="muted">${t("due")} ${fmtDate(r.due)}</span>`)
      : `<span class="muted">${esc(t(r.phase_name || ""))}</span>`;
    // (v1.12b) one square tile per project: its short code big, the rest small
    const tip = `${r.project_code || ""} ${r.project_name || r.title || ""} · ${r.phase_label || ""}${r.client ? " · " + r.client : ""}`;
    const badge = state.ceoHl === "done" ? "&#10003;" : r.days_late ? `+${r.days_late}${t("d")}` : "";
    return `<div class="ceo-hl-row ceo-hl-tile ${state.ceoHl}" role="button" tabindex="0" title="${esc(tip.trim())}"
        ${r.id ? `data-track="${r.id}"` : `data-project="${r.project_id}" data-name="${esc(r.project_name)}"`}>
      ${badge ? `<span class="hlt-badge">${badge}</span>` : ""}${r.is_hot ? `<span class="hlt-hot">&#128293;</span>` : ""}
      <b class="hlt-abbr">${esc(prjAbbr(r))}</b>
      <span class="hlt-code">${esc(r.project_code || r.company_code || "")}</span>
      <span class="hlt-phase">${esc(r.phase_label || "")}</span>
      <span class="hlt-amt">${r.amount ? fmtShortRp(r.amount) : "—"}</span></div>`;
  };
  return `<div class="card ceo-card">
    <div class="ceo-head"><b>${t("Project highlights")}</b><a href="#/money" class="muted">${t("Money Tracker")} &rarr;</a></div>
    <div class="seg-group ceo-hl-tabs">${tabs.map(([k, l, v]) => `<button class="seg ${state.ceoHl === k ? "active" : ""}" data-k="${k}">
      ${l} <b>${v.count}</b><span class="muted"> · ${fmtShortRp(v.amount)}</span></button>`).join("")}</div>
    <div class="ceo-hl-list ceo-hl-grid">${cur.rows.map(row).join("") || `<div class="empty">${t("Nothing here.")}</div>`}</div>
    ${cur.count > cur.rows.length ? `<p class="muted" style="font-size:12px">${t("and")} ${cur.count - cur.rows.length} ${t("more in the Money Tracker")}</p>` : ""}
    <p class="muted ceo-note">${t("Delayed = a track past its phase's planned days. In SPM process = between SPM and SP2D, the payment stretch. Done = paid, or the project is marked Done.")}</p>
  </div>`;
}

const ceoLoading = title => `<div class="card ceo-card"><div class="ceo-head"><b>${esc(title)}</b></div><div class="empty">${t("Reading…")}</div></div>`;

// Each SBU as its picture with one number on it: how much of the year's cost
// budget is already used. Amber = spending ahead of the budget's pace so far.
function ceoSbuCard(list, inv) {
  if (list.error) return `<div class="card ceo-card"><h3>${t("SBU tracker")}</h3><p class="neg">${esc(list.error)}</p></div>`;
  const out = list.reduce((a, s) => a + (s.cash_out_year || 0), 0), inn = list.reduce((a, s) => a + (s.cash_in_year || 0), 0);
  const invOut = inv && !inv.error ? inv.cash_out_year || 0 : 0;
  return `<div class="card ceo-card">
    <div class="ceo-head"><b>${t("SBU tracker")}</b><a href="#/product" class="muted">SBU &rarr;</a></div>
    <div class="ceo-out">
      <span><small>${t("SBU cash out")} ${state.year}</small><b class="neg">${fmtShortRp(out)}</b></span>
      <span><small>${t("SBU cash in")}</small><b class="pos">${fmtShortRp(inn)}</b></span>
      <span><small>${t("Investment Center cash out")}</small><b class="neg">${fmtShortRp(invOut)}</b></span>
      <span class="ceo-out-tot"><small>${t("Total outflow · SBU + Investment")}</small><b>${fmtShortRp(out + invOut)}</b></span></div>
    ${list.length ? `<div class="ceo-pics">${list.map(s => {
      const p = s.budget_used_pct;
      const tone = p == null ? "" : s.cost_ytd > s.cost_budget ? "bad" : s.cost_ytd > s.cost_budget_ytd ? "watch" : "ok";
      return `<button type="button" class="ceo-pic ceo-sbu ${tone}" data-id="${s.id}" title="${esc(s.title || s.name)}">
        <img src="${entPic("product", s)}" alt="" loading="lazy" style="object-position:${artFocus("product", s)}">
        <span class="ceo-pic-pct"><b>${p == null ? "—" : Math.round(p) + "%"}</b><small>${t("budget used")}</small></span>
        ${s.sbu_type ? `<span class="ceo-pic-type">${esc(sbuTypeLabel(s.sbu_type))}</span>` : ""}
        ${s.cash_source === "live" ? `<span class="ceo-live" title="${t("Read from the SBU's live Google Sheet")}">&#9679; LIVE</span>` : ""}
        <span class="ceo-pic-cap"><b>${esc(s.title || s.name)}</b><small>SBU ${s.n} · ${s.error ? esc(t("report error"))
          : p == null ? t("no cost budget") : `${fmtShortRp(s.cost_ytd)} / ${fmtShortRp(s.cost_budget)}`}</small></span>
        <span class="ceo-pic-bar"><i style="width:${Math.min(100, p || 0)}%"></i></span></button>`; }).join("")}</div>`
      : `<div class="empty">${t("No SBU yet.")}</div>`}
    <p class="muted ceo-note">${t("Budget used = the SBU's cost so far this year (COGS, operating cost, depreciation) against its cost budget for the whole year. Amber = ahead of the budget's pace, red = over the year's budget. Point at a picture for its month-by-month cash; click it for the outflow per project. LIVE = read from the SBU's own Google Sheet.")}</p>
  </div>`;
}

// (v1.12) The small popup behind an SBU picture: cash in, cash out and the
// outflow per project, read like the SBU report's cash flow. The projects are
// the SBU's linked ones plus every project of its source company (SIBERNETIKA
// - MORES NX on the real data), which can be changed here.
async function sbuCashPopup(s, onChange) {
  const title = s.title || s.name;
  const root = openModal(`<div class="sbc-srcbar" id="sbcBar"></div><div class="sbc"><div class="empty">${t("Reading…")}</div></div>`, { title, small: true });
  const body = $(".sbc", root);
  // (v1.13) two sources: the SBU's live Google Sheet, or the HV database (the books)
  const shown = s.cash_source === "live" ? "live" : "books";
  state.sbcView = state.sbcView || {};
  const view = s.has_live ? (state.sbcView[s.id] || shown) : "books";
  $("#sbcBar", root).innerHTML = `<div class="seg-group">
      <button class="seg ${view === "live" ? "active" : ""}" data-v="live" ${s.has_live ? "" : `disabled title="${t("No live sheet is connected to this SBU")}"`}>&#9679; ${t("Live sheet")}</button>
      <button class="seg ${view === "books" ? "active" : ""}" data-v="books">${t("HV database")}</button></div>
    <span class="muted">${t("Dashboard shows")}: <b>${shown === "live" ? t("Live sheet") : t("HV database")}</b></span>
    ${canWrite() && view !== shown ? `<button class="btn btn-sm" id="sbcUse">${t("Show this on the dashboard")}</button>` : ""}`;
  $$("#sbcBar .seg", root).forEach(b => b.onclick = () => { if (b.disabled) return; state.sbcView[s.id] = b.dataset.v; sbuCashPopup(s, onChange); });
  if ($("#sbcUse", root)) $("#sbcUse", root).onclick = async () => {
    try {
      await api(`/api/products/${s.id}/tracker-source`, { method: "PUT", json: { source: view } });
      toast(t("Saved")); closeModal(); if (onChange) onChange();
    } catch (e) { toast(e.message, true); }
  };
  const MN = MONTH_NAMES.map(m => String(m).slice(0, 3));
  const hero = yr => `<div class="sbc-hero"><img src="${entPic("product", s)}" alt="" style="object-position:${artFocus("product", s)}">
      <span><b>${esc(title)}</b><small>SBU ${s.n}${s.sbu_type ? " · " + esc(sbuTypeLabel(s.sbu_type)) : ""} · ${yr}</small></span></div>`;
  if (view === "live") {
    const L = s.live || {};
    body.innerHTML = hero(L.year || state.year) + (L.error ? `<p class="neg">${t("Live sheet not readable")}: ${esc(L.error)}</p>` : `
      ${L.same_year === false ? `<div class="warn watch"><span class="warn-ic">›</span><span>${t("The live sheet has no")} ${state.year} ${t("lines")} — ${t("showing")} ${L.year}</span></div>` : ""}
      <div class="sbc-stats">
        <div class="in"><small>${t("Revenue")}</small><b>${fmtShortRp(L.revenue || 0)}</b></div>
        <div class="out"><small>${t("Expense")}</small><b>${fmtShortRp(L.expense || 0)}</b></div>
        <div class="${(L.profit || 0) < 0 ? "neg" : "pos"}"><small>${t("Profit")}${L.margin_pct != null ? " · " + L.margin_pct + "%" : ""}</small><b>${fmtShortRp(L.profit || 0)}</b></div>
      </div>
      ${L.capex ? `<div class="sbc-src">${t("Capex")} <b>${fmtShortRp(L.capex)}</b></div>` : ""}
      ${L.months_out ? chartBars(MN, [{ name: t("Cash in"), color: C_REV, values: L.months_in }, { name: t("Cash out"), color: C_EXP, values: L.months_out }], { height: 170, padL: 44 }) : ""}
      <p class="muted sbc-note">${t("From the SBU's own Google Sheet")} · ${t("read")} ${esc(L.fetched_at || "")}${L.last_date ? ` · ${t("last line")} ${fmtDate(L.last_date)}` : ""} · ${t("read again every 5 minutes")}</p>`)
      + `<div class="sbc-acts"><button type="button" class="btn primary" id="sbcOpen">${t("Open SBU")} &rarr;</button></div>`;
    $("#sbcOpen", root).onclick = () => { closeModal(); state.pfId = s.id; state.pfTab = "dash"; location.hash = "#/product"; };
    return;
  }
  let b;
  try { b = await api(`/api/products/${s.id}/cash-brief?${scopeQS()}`); }
  catch (e) { body.innerHTML = `<p class="neg">${esc(e.message)}</p>`; return; }
  if (!document.body.contains(body)) return;
  const max = Math.max(1, ...b.projects.map(p => p.cash_out));
  const src = b.source_company;
  const srcText = src ? `${t("Projects of")} <b>${esc(src.name)}</b>${b.source === "chosen" ? "" : ` <span class="muted">(${t("from its linked projects")})</span>`}`
    : t("Only the projects linked to this SBU");
  const pick = canWrite() && b.companies.length ? `<label class="sbc-pick">${t("Source company")}
      <select id="sbcSrc"><option value="">${t("Automatic — company of the linked projects")}</option>
      ${b.companies.map(c => `<option value="${c.id}" ${b.source === "chosen" && src && src.id === c.id ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("")}</select></label>` : "";
  body.innerHTML = `
    <div class="sbc-hero"><img src="${entPic("product", s)}" alt="" style="object-position:${artFocus("product", s)}">
      <span><b>${esc(title)}</b><small>SBU ${s.n}${s.sbu_type ? " · " + esc(sbuTypeLabel(s.sbu_type)) : ""} · ${b.year}</small></span></div>
    <div class="sbc-stats">
      <div class="in"><small>${t("Cash in")}</small><b>${fmtShortRp(b.cash_in)}</b></div>
      <div class="out"><small>${t("Cash out")}</small><b>${fmtShortRp(b.cash_out)}</b></div>
      <div class="${b.net < 0 ? "neg" : "pos"}"><small>${t("Net")}</small><b>${fmtShortRp(b.net)}</b></div>
    </div>
    ${s.books && s.books.months_out ? chartBars(MONTH_NAMES.map(m => String(m).slice(0, 3)), [{ name: t("Cash in"), color: C_REV, values: s.books.months_in },
      { name: t("Cash out"), color: C_EXP, values: s.books.months_out }], { height: 170, padL: 44 }) : ""}
    <div class="sbc-src">${srcText} · ${b.projects.length} ${t("projects")}</div>
    <h4 class="sbc-h">${t("Outflow per project")}</h4>
    ${b.projects.length ? `<div class="sbc-rows">${b.projects.map(p => `<div class="sbc-row" title="${esc(p.code)} — ${esc(p.name)}">
        <span class="sbc-nm"><b>${esc(p.code)}</b> ${esc(p.name)}${p.linked ? ` <span class="sbc-link">${t("linked")}</span>` : ""}</span>
        <span class="sbc-amt">${fmtShortRp(p.cash_out)}</span>
        <span class="sbc-bar"><i style="width:${(100 * p.cash_out / max).toFixed(1)}%"></i></span>
        <span class="sbc-in muted">${t("in")} ${fmtShortRp(p.cash_in)}</span></div>`).join("")}</div>`
      : `<div class="empty">${t("No projects belong to this SBU yet — link them in the SBU's report settings or pick a source company.")}</div>`}
    ${pick}
    <p class="muted sbc-note">${t("Read like the SBU report's cash flow: revenue booked to these projects is cash in, cost booked to them is cash out (depreciation left out). Every company's books are read, so a cost booked in MDA but tagged to an NX project counts here.")}</p>
    <div class="sbc-acts"><button type="button" class="btn primary" id="sbcOpen">${t("Open SBU")} &rarr;</button></div>`;
  $("#sbcOpen", root).onclick = () => { closeModal(); state.pfId = s.id; state.pfTab = "dash"; location.hash = "#/product"; };
  if ($("#sbcSrc", root)) $("#sbcSrc", root).onchange = async e => {
    try {
      await api(`/api/products/${s.id}/cash-source`, { method: "PUT", json: { company_id: e.target.value || null } });
      toast(t("Saved")); sbuCashPopup(s, onChange);
    } catch (err) { toast(err.message, true); }
  };
}

// Each initiative as its picture: budget used (paid) per budget allocated
// (committed). HOT ones are starred and come first.
function ceoInvestCard(iv) {
  if (iv.error) return `<div class="card ceo-card"><h3>Investment Center</h3><p class="neg">${esc(iv.error)}</p></div>`;
  const rows = iv.rows.slice(0, 6);
  const all = iv.committed ? Math.round(100 * iv.invested / iv.committed) : null;
  const star = r => canWrite()
    ? `<button type="button" class="ceo-star ${r.is_hot ? "on" : ""}" data-id="${r.id}" title="${r.is_hot ? t("HOT — click to unstar") : t("Star as HOT")}">${r.is_hot ? "&#9733;" : "&#9734;"}</button>`
    : (r.is_hot ? `<span class="ceo-star on">&#9733;</span>` : "");
  return `<div class="card ceo-card ceo-inv-card">
    <div class="ceo-head"><b>Investment Center</b><a href="#/investments" class="muted">${t("Open")} &rarr;</a></div>
    <div class="ceo-inv-sum">${t("Used")} <b>${fmtShortRp(iv.invested)}</b> ${t("of")} <b>${fmtShortRp(iv.committed)}</b> ${t("allocated")}${all == null ? "" : ` · <b>${all}%</b>`}
      <span class="muted"> · &#9733; ${iv.hot} HOT</span></div>
    <div class="ceo-out ceo-out-sm"><span><small>${t("Cash out")} ${iv.year || state.year}</small><b class="neg">${fmtShortRp(iv.cash_out_year || 0)}</b></span>
      <span><small>${t("Benefit in")}</small><b class="pos">${fmtShortRp(iv.cash_in_year || 0)}</b></span></div>
    ${rows.length ? `<div class="ceo-pics ceo-pics-inv">${rows.map(r => {
      const c = r.committed_amount || 0, p = c ? Math.round(100 * r.invested / c) : null;
      return `<div class="ceo-pic ${r.is_hot ? "hot" : ""} ${p != null && p > 100 ? "bad" : "ok"}" role="button" tabindex="0" data-inv="${r.id}" title="${esc(r.name)}">
        <img src="${entPic("investment", r)}" alt="" loading="lazy" style="object-position:${artFocus("investment", r)}">${star(r)}
        <span class="ceo-pic-pct"><b>${p == null ? "—" : p + "%"}</b></span>
        <span class="ceo-pic-cap"><b>${esc(r.name)}</b><small>${fmtShortRp(r.invested)} / ${fmtShortRp(c)}</small></span>
        <span class="ceo-pic-bar"><i style="width:${Math.min(100, p || 0)}%"></i></span></div>`; }).join("")}</div>`
      : `<div class="empty">${t("No investments yet.")}</div>`}
    ${iv.rows.length > rows.length ? `<p class="muted" style="font-size:12px;margin:8px 0 0">${t("and")} ${iv.rows.length - rows.length} ${t("more in the Investment Center")}</p>` : ""}
    <p class="muted ceo-note">${t("Each picture: budget used (paid — entries plus journal lines charged to it) per budget allocated (the committed amount). Point at a picture for its month-by-month cash.")}</p>
  </div>`;
}

async function renderCeoBlock(box, reload, onData) {
  let d;
  const put = (id, html) => { const s = $("#" + id, box); if (s) s.innerHTML = html; };
  try { d = await api(`/api/dashboard/ceo?${scopeQS()}`); }
  catch (e) { put("ceoSlotCash", `<div class="card"><p class="neg">${esc(e.message)}</p></div>`); return; }
  if (!document.body.contains(box)) return;
  // the 70% column holds cash control, the SBU tracker and the monthly revenue
  // tracker; the 30% column beside them the highlights, investments and office cost
  put("ceoSlotCash", ceoCashCard(d.cash));
  put("ceoSlotHl", ceoHighlightsCard(d.highlights));
  put("ceoSlotSbu", ceoSbuCard(d.sbu, d.investments));
  put("ceoSlotInv", ceoInvestCard(d.investments));
  renderCeoBlockWire(box, d, reload);
  if (onData) onData(d);
}

// (v1.13) the small popup when the pointer rests on an SBU or an investment:
// its performance and its cash in and out per month
function ceoTipHtml(kind, x) {
  const MN = MONTH_NAMES.map(m => String(m).slice(0, 3));
  const chart = series => chartBars(MN, series, { height: 150, padL: 44 });
  if (kind === "sbu") {
    const live = x.cash_source === "live", L = x.live || {};
    const p = x.budget_used_pct;
    return `<div class="ceo-tip-h"><b>${esc(x.title || x.name)}</b><span class="muted">SBU ${x.n} · ${state.year}</span>
        ${live ? `<span class="ceo-live">&#9679; LIVE</span>` : ""}</div>
      <div class="ceo-tip-k">
        <span><small>${t("Cash in")}</small><b class="pos">${fmtShortRp(x.cash_in_year || 0)}</b></span>
        <span><small>${t("Cash out")}</small><b class="neg">${fmtShortRp(x.cash_out_year || 0)}</b></span>
        <span><small>${t("Net")}</small><b class="${(x.cash_in_year || 0) - (x.cash_out_year || 0) < 0 ? "neg" : "pos"}">${fmtShortRp((x.cash_in_year || 0) - (x.cash_out_year || 0))}</b></span>
        <span><small>${t("Budget used")}</small><b>${p == null ? "—" : Math.round(p) + "%"}</b></span>
        <span><small>${t("Revenue YTD")}</small><b>${live ? fmtShortRp(L.revenue || 0) : x.revenue_ytd == null ? "—" : fmtShortRp(x.revenue_ytd)}</b></span>
        <span><small>${t("Gross margin")}</small><b>${live && L.margin_pct != null ? L.margin_pct + "%" : x.gross_margin == null ? "—" : fmtPct(x.gross_margin)}</b></span></div>
      ${x.months_out ? chart([{ name: t("Cash in"), color: C_REV, values: x.months_in }, { name: t("Cash out"), color: C_EXP, values: x.months_out }])
        : `<div class="empty">${t("No cash figures.")}</div>`}
      <div class="ceo-tip-f muted">${live ? `${t("From the live sheet")} · ${t("read")} ${esc(L.fetched_at || "")}${L.last_date ? ` · ${t("last line")} ${fmtDate(L.last_date)}` : ""}`
        : x.live && x.live.error ? `<span class="neg">${t("Live sheet not readable")}</span> · ${t("from the books")}`
        : x.live && !x.live.same_year ? `${t("The live sheet has no")} ${state.year} ${t("lines")} · ${t("from the books")}` : t("From the books: revenue and cost booked to the SBU's projects")}</div>`;
  }
  const c = x.committed_amount || 0, used = c ? Math.round(100 * x.invested / c) : null;
  return `<div class="ceo-tip-h"><b>${esc(x.name)}</b><span class="muted">${esc(x.company_code || "")} · ${state.year}</span>${x.is_hot ? `<span class="ceo-live hot">&#9733; HOT</span>` : ""}</div>
    <div class="ceo-tip-k">
      <span><small>${t("Cash out")} ${state.year}</small><b class="neg">${fmtShortRp(x.cash_out_year || 0)}</b></span>
      <span><small>${t("Benefit in")}</small><b class="pos">${fmtShortRp(x.cash_in_year || 0)}</b></span>
      <span><small>${t("Planned")} ${state.year}</small><b>${fmtShortRp((x.months_plan || []).reduce((a, b) => a + b, 0))}</b></span>
      <span><small>${t("Used / allocated")}</small><b>${used == null ? "—" : used + "%"}</b></span>
      <span><small>${t("Used")}</small><b>${fmtShortRp(x.invested || 0)}</b></span>
      <span><small>${t("Allocated")}</small><b>${fmtShortRp(c)}</b></span></div>
    ${x.months_out ? chart([{ name: t("Cash out"), color: C_EXP, values: x.months_out }, { name: t("Benefit in"), color: C_REV, values: x.months_in },
      ...((x.months_plan || []).some(v => v) ? [{ name: t("Plan"), color: "#e9a23b", values: x.months_plan, type: "line" }] : [])]) : ""}
    <div class="ceo-tip-f muted">${t("Cash out = entries plus journal lines charged to it; plan = its schedule in the Investment Center.")}</div>`;
}
function ceoTipWire(box, d) {
  let tip = $("#ceoTip");
  if (!tip) { tip = document.createElement("div"); tip.id = "ceoTip"; tip.className = "ceo-tip"; document.body.appendChild(tip); }
  const hide = () => { tip.classList.remove("on"); };
  const show = (el, html) => {
    tip.innerHTML = html;
    tip.classList.add("on");
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let left = r.right + 10, top = r.top;
    if (left + w > innerWidth - 8) left = r.left - w - 10;
    if (left < 8) left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
    if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - h - 8);
    tip.style.left = left + "px"; tip.style.top = top + "px";
  };
  $$(".ceo-sbu", box).forEach(el => {
    const s = (d.sbu || []).find(x => String(x.id) === el.dataset.id);
    if (!s) return;
    el.removeAttribute("title");
    el.onmouseenter = () => show(el, ceoTipHtml("sbu", s));
    el.onmouseleave = hide;
  });
  $$(".ceo-pic[data-inv]", box).forEach(el => {
    const r = ((d.investments || {}).rows || []).find(x => String(x.id) === el.dataset.inv);
    if (!r) return;
    el.removeAttribute("title");
    el.onmouseenter = () => show(el, ceoTipHtml("inv", r));
    el.onmouseleave = hide;
  });
  // the popup never outlives the page, nor stays behind when the page scrolls
  window.addEventListener("hashchange", hide, { once: true });
  window.addEventListener("scroll", hide, { passive: true, capture: true });
}

// (v1.13) every dashboard section can be minimized to its title and maximized
// again; the choice is remembered on this browser. Project Performance and Per
// Company start minimized.
const DASH_FOLD_DEFAULT = { projperf: 1, percompany: 1 };
function dashFoldState() {
  try { return Object.assign({}, DASH_FOLD_DEFAULT, JSON.parse(localStorage.getItem("erp.dashFold") || "{}")); }
  catch (_) { return Object.assign({}, DASH_FOLD_DEFAULT); }
}
// (v1.13) the card's height glides between its title and its full size; the
// content fades out before it folds and fades in as it opens
function foldAnim(el, card, folded) {
  const calm = !card.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (calm) { el.classList.toggle("folded", folded); return; }
  const h0 = card.getBoundingClientRect().height, kids = [...card.children].slice(1);
  (card._foldAnims || []).forEach(x => x.cancel());
  kids.forEach(k => k.getAnimations().forEach(x => x.cancel()));
  const ease = "cubic-bezier(.4, 0, .2, 1)";
  el.classList.toggle("folded", folded);
  const h1 = card.getBoundingClientRect().height;
  card.style.overflow = "hidden";
  if (folded) {
    // show the content while the card closes over it
    el.classList.remove("folded");
    kids.forEach(k => k.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" }));
  } else {
    kids.forEach(k => k.animate([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }],
      { duration: 340, delay: 90, easing: "ease-out", fill: "backwards" }));
  }
  const an = card.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: folded ? 320 : 380, easing: ease });
  card._foldAnims = [an];
  // only a glide that runs to its end settles the card; one cut short by the
  // next click leaves the state to that click
  an.onfinish = () => {
    card._foldAnims = [];
    if (folded) { el.classList.add("folded"); kids.forEach(k => k.getAnimations().forEach(x => x.cancel())); }
    card.style.overflow = "";
  };
  an.oncancel = () => { card.style.overflow = ""; };
}
function dashFold(root, animate) {
  const st = dashFoldState();
  $$("[data-fold]", root).forEach(el => {
    const key = el.dataset.fold;
    const card = el.classList.contains("card") ? el : el.querySelector(":scope > .card");
    const head = card && card.firstElementChild;
    if (!head) return;
    const folded = !!st[key];
    // where the card is heading (a glide may still be running), not where it is
    const now = el.dataset.foldTo ? el.dataset.foldTo === "1" : el.classList.contains("folded");
    if (animate && now !== folded) foldAnim(el, card, folded);
    else if (!animate) el.classList.toggle("folded", folded);
    el.dataset.foldTo = folded ? "1" : "0";
    let b = head.querySelector(":scope > .fold-btn");
    if (!b) {
      b = document.createElement("button");
      b.type = "button"; b.className = "fold-btn";
      head.classList.add("fold-h");
      head.appendChild(b);
      b.onclick = e => {
        e.stopPropagation();
        const s = dashFoldState();
        s[key] = s[key] ? 0 : 1;
        localStorage.setItem("erp.dashFold", JSON.stringify(s));
        dashFold(root, true);
      };
    }
    b.innerHTML = folded ? "&#9634;" : "&#8211;";
    b.title = folded ? t("Maximize") : t("Minimize");
    b.setAttribute("aria-expanded", folded ? "false" : "true");
  });
}

function renderCeoBlockWire(box, d, reload) {
  ceoTipWire(box, d);
  dashFold(box);
  if ($("#ceoInspect")) $("#ceoInspect").onclick = e => { e.preventDefault(); ceoInspectModal(d.cash); };
  if ($("#ceoBudgetToggle")) $("#ceoBudgetToggle").onclick = () => {
    state.ceoBudgetLine = !state.ceoBudgetLine;
    const card = $(".ceo-cash", box);
    card.outerHTML = ceoCashCard(d.cash);
    renderCeoBlockWire(box, d, reload);
  };
  $$(".ceo-hl-tabs .seg", box).forEach(b => b.onclick = () => { state.ceoHl = b.dataset.k; renderCeoBlock(box, reload); });
  $$(".ceo-hl-tile", box).forEach(r => r.onkeydown = e => { if (e.key === "Enter") r.click(); });
  $$(".ceo-hl-row", box).forEach(r => r.onclick = () => r.dataset.track
    ? moneyTrackerDetail(r.dataset.track, () => renderCeoBlock(box, reload))
    : projectDetail(r.dataset.project, r.dataset.name, "completed"));
  $$(".ceo-sbu", box).forEach(r => r.onclick = () => {
    const s = (d.sbu || []).find(x => String(x.id) === r.dataset.id);
    if (s) sbuCashPopup(s, () => renderCeoBlock(box, reload));
  });
  $$(".ceo-pic[data-inv]", box).forEach(p => {
    const go = () => investmentDetail(p.dataset.inv, () => renderCeoBlock(box, reload));
    p.onclick = e => { if (!e.target.closest(".ceo-star")) go(); };
    p.onkeydown = e => { if (e.key === "Enter" && !e.target.closest(".ceo-star")) go(); };
  });
  $$(".ceo-star[data-id]", box).forEach(b => b.onclick = async e => {
    e.stopPropagation();
    try {
      await api(`/api/investments/${b.dataset.id}/hot`, { json: { is_hot: !b.classList.contains("on") } });
      renderCeoBlock(box, reload);
    } catch (e) { toast(e.message, true); }
  });
}

// (v1.13) the money invested in a year as a waterfall: what was in before the
// year, each month's step on top, the total - against the budget allocated
function chartInvWaterfall(wf, opts = {}) {
  const MN = MONTH_NAMES.map(m => String(m).slice(0, 3));
  const B = wf.budget || 0, steps = [];
  let cum = wf.opening || 0;
  if (wf.opening) steps.push({ label: "< " + wf.year, from: 0, to: cum, kind: "open" });
  wf.months.forEach((v, i) => { const s0 = cum; cum += v || 0; steps.push({ label: MN[i], from: s0, to: cum, v: v || 0, kind: v < 0 ? "down" : "up" }); });
  steps.push({ label: t("Total"), from: 0, to: cum, kind: "total" });
  const W = 720, H = opts.height || 240, padL = 58, padR = 12, padT = 16, padB = 26;
  const max = Math.max(B, ...steps.map(s => Math.max(s.from, s.to)), 1) * 1.1;
  const min = Math.min(0, ...steps.map(s => Math.min(s.from, s.to)));
  const y = v => padT + (max - v) / (max - min) * (H - padT - padB);
  const gw = (W - padL - padR) / steps.length, bw = gw * 0.62;
  const COL = { open: "#6c7a89", up: "#1f6fb2", over: "#d64550", down: "#2e8b57", total: "#00a3ad" };
  let out = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    out += `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" style="stroke:var(--border)" stroke-width="1"/>`
      + `<text x="${padL - 6}" y="${yy + 4}" text-anchor="end" font-size="10" style="fill:var(--muted)">${fmtShort(v)}</text>`;
  }
  steps.forEach((s, i) => {
    const x = padL + i * gw + (gw - bw) / 2, top = y(Math.max(s.from, s.to)), h = Math.max(Math.abs(y(s.from) - y(s.to)), s.kind === "up" && !s.v ? 0 : 1);
    const col = s.kind === "up" && B && s.to > B + 0.5 ? COL.over : s.kind === "total" && B && s.to > B + 0.5 ? COL.over : COL[s.kind];
    if (h) out += `<rect class="ch-bar" style="animation-delay:${(i * 0.035).toFixed(3)}s" x="${x}" y="${top}" width="${bw}" height="${h}" rx="2" fill="${col}"><title>${esc(s.label)}: ${fmt(s.kind === "up" || s.kind === "down" ? s.v : s.to)} · ${t("cumulative")} ${fmt(s.to)}</title></rect>`;
    if (i < steps.length - 1 && steps[i + 1].kind !== "total")
      out += `<line x1="${x + bw}" y1="${y(s.to)}" x2="${x + gw}" y2="${y(s.to)}" style="stroke:var(--muted)" stroke-width="1" stroke-dasharray="2 2"/>`;
    if ((s.kind === "up" || s.kind === "down") && s.v)
      out += `<text x="${x + bw / 2}" y="${top - 4}" text-anchor="middle" font-size="9.5" font-weight="600" style="fill:var(--text)">${fmtShort(s.v)}</text>`;
    if (s.kind === "total" || s.kind === "open")
      out += `<text x="${x + bw / 2}" y="${top - 4}" text-anchor="middle" font-size="10" font-weight="700" style="fill:var(--text)">${fmtShort(s.to)}</text>`;
    out += `<text x="${padL + i * gw + gw / 2}" y="${H - 8}" text-anchor="middle" font-size="10" style="fill:var(--muted)">${esc(s.label)}</text>`;
  });
  if (B) out += `<line x1="${padL}" y1="${y(B)}" x2="${W - padR}" y2="${y(B)}" stroke="#f28c28" stroke-width="2" stroke-dasharray="7 4"/>`
    + `<text x="${W - padR - 4}" y="${y(B) - 5}" text-anchor="end" font-size="10.5" font-weight="700" fill="#f28c28">${t("Budget")} ${fmtShort(B)}</text>`;
  out += "</svg>";
  const lg = (c, l, dash) => `<span><span class="dot" style="background:${c}${dash ? ";height:3px;border-radius:0" : ""}"></span>${l}</span>`;
  return `<div class="chart-wrap">${out}<div class="legend">${wf.opening ? lg(COL.open, t("Before") + " " + wf.year) : ""}${lg(COL.up, t("Invested in the month"))}${lg(COL.over, t("Above the budget"))}${lg(COL.total, t("Total invested"))}${B ? lg("#f28c28", t("Budget allocated"), true) : ""}</div></div>`;
}

// One picker for who a journal line belongs to: a project (any company), or an
// investment from the Investment Center - flagged, so the two never blur.
function ownerOptions(projects, investments, sel, entryCo) {
  const groups = new Map();
  (projects || []).forEach(p => {
    const k = String(p.company_id);
    if (!groups.has(k)) groups.set(k, { code: p.company_code, name: p.company_name || "", items: [] });
    groups.get(k).items.push(p);
  });
  const keys = [...groups.keys()].sort((x, y) => x === String(entryCo) ? -1 : y === String(entryCo) ? 1
    : String(groups.get(x).code).localeCompare(groups.get(y).code));
  const s = String(sel || "");
  return `<option value="">— ${t("no project / investment")} —</option>` + keys.map(k => {
    const g = groups.get(k);
    return `<optgroup label="${t("Project")} · ${esc(g.code)}${g.name ? " — " + esc(g.name) : ""}">${g.items.map(p =>
      `<option value="p:${p.id}" ${s === "p:" + p.id ? "selected" : ""}>${esc(p.code)} — ${esc(p.name)}</option>`).join("")}</optgroup>`;
  }).join("") + ((investments || []).length ? `<optgroup label="&#9733; ${t("Investment Center")}">${investments.map(i =>
      `<option value="i:${i.id}" ${s === "i:" + i.id ? "selected" : ""}>&#9733; ${esc(i.name)} (${esc(i.company_code)}) — ${t("INVESTMENT")}</option>`).join("")}</optgroup>` : "");
}
const ownerValue = l => l && l.investment_id ? "i:" + l.investment_id : l && l.project_id ? "p:" + l.project_id : "";
function ownerSplit(v) {
  v = String(v || "");
  if (v.startsWith("i:")) return { project_id: null, investment_id: parseInt(v.slice(2), 10) || null };
  return { project_id: parseInt(v.replace(/^p:/, ""), 10) || null, investment_id: null };
}

/* ------------------------------------------------------------------ dashboard */
async function pageDashboard(el) {
  if (!state.dashAttr) state.dashAttr = "project";
  const d = await api(`/api/reports/dashboard?${scopeQS()}&attribution=${state.dashAttr}`);
  $("#scopeBadge").textContent = d.scope;
  const k = d.kpis;
  const kpi = (label, value, cls, sub) => `<div class="kpi ${cls || ""}">
    <div class="kpi-label">${label}</div><div class="kpi-value" title="${fmtRp(value)}">${fmtShortRp(value)}</div>
    ${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;
  // raw-value KPI (ratios/percent/days — not money)
  const kpiv = (label, valStr, status, sub) => `<div class="kpi ${healthStatusCls(status)}">
    <div class="kpi-label">${label}</div><div class="kpi-value">${valStr}</div>
    ${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;
  const hb = {}; (d.health || []).forEach(h => hb[h.key] = h);
  const st = key => (hb[key] || {}).status;
  const monthly = d.monthly;
  const bvaPct = k.budget_used_pct;
  const holding = state.me.companies.find(c => c.is_holding);
  const seg = (label, val) => `<button class="seg ${String(state.companyId) === String(val) ? "active" : ""}" data-scope="${val}">${label}</button>`;
  // Expense breakdown shows only the Operating Expenses group (6000) and its
  // subsidiaries (61xx–69xx); COGS (5xxx), interest (72xx) and C-AKUN (73xx) are excluded.
  const opexRows = d.expense_breakdown.filter(r => String(r.code).startsWith("6"));
  // Office Expense = rent (6200) + utilities (6300) + office & admin group (66xx, incl. bank admin fees)
  const officeRows = opexRows.filter(r => ["6200", "6300"].includes(r.code) || String(r.code).startsWith("66"));
  const officeActual = round2(officeRows.reduce((a, r) => a + r.actual, 0));
  const officeBudget = round2(officeRows.reduce((a, r) => a + r.budget, 0));
  const officeUsed = officeBudget ? Math.round(100 * officeActual / officeBudget) : null;
  // C-AKUN: parent account 7300 and its children (7300-01 … 7300-04) — budget vs realization
  const caktRows = d.expense_breakdown
    .filter(r => String(r.code).startsWith("73") && String(r.code) !== "7300")
    .sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const caktActual = round2(caktRows.reduce((a, r) => a + r.actual, 0));
  const caktBudget = round2(caktRows.reduce((a, r) => a + r.budget, 0));
  const caktUsed = caktBudget ? Math.round(100 * caktActual / caktBudget) : null;
  // The three headline numbers stand on their own - Cash & Bank, then Revenue YTD
  // and Gross Margin - and every other tile is one list, each line saying whether
  // it is safe. Admins still choose which lines show (Settings → Dashboard).
  const kpiVisible = (d.kpi_visible && d.kpi_visible.length) ? new Set(d.kpi_visible) : null;
  const SAFE = { safe: ["ceo-ok", t("Safe")], watch: ["ceo-watch", t("Watch")], danger: ["ceo-bad", t("Not safe")] };
  const hs = key => ({ healthy: "safe", watch: "watch", danger: "danger" })[st(key)] || null;
  const pill = s => s ? `<span class="ceo-safe ${SAFE[s][0]}">${SAFE[s][1]}</span>` : `<span class="ceo-safe ceo-na">—</span>`;
  const pace = k.months_elapsed ? 100 * k.months_elapsed / 12 : null;
  const aa0 = d.ar_ap || {};
  const KPI_LIST = [
    ["net_profit", t("Net Profit"), fmtShortRp(k.net_profit_ytd), `${t("margin")} ${k.margin_pct}%`, k.net_profit_ytd >= 0 ? "safe" : "danger"],
    ["operating_profit", t("Operating Profit"), fmtShortRp(k.operating_profit), "", k.operating_profit >= 0 ? "safe" : "danger"],
    ["cash_buffer", t("Cash Buffer"), fmtMonths(k.cash_buffer_months), `${t("target")} ≥ ${fmtMonths((hb.cash_buffer_months || {}).target)}`, hs("cash_buffer_months")],
    ["dso", t("DSO"), fmtDays(k.dso_days), `${t("target")} ≤ ${fmtDays((hb.dso_days || {}).target)}`, hs("dso_days")],
    ["current_ratio", t("Current Ratio"), fmtRatio(k.current_ratio), `${t("target")} ≥ ${fmtRatio((hb.current_ratio || {}).target)}`, hs("current_ratio")],
    ["working_capital", t("Working Capital · Today"), fmtShortRp(k.working_capital), `CA ${fmtShortRp(k.current_assets)} − CL ${fmtShortRp(k.current_liabilities)}`, k.working_capital >= 0 ? "safe" : "danger"],
    ["receivables", t("Receivables"), fmtShortRp(k.accounts_receivable), aa0.risky_ar ? `${fmtShortRp(aa0.risky_ar)} ${t("over 90 days")}` : "", aa0.risky_ar ? "watch" : null],
    ["payables", t("Payables"), fmtShortRp(k.accounts_payable), aa0.risky_ap ? `${fmtShortRp(aa0.risky_ap)} ${t("over 90 days")}` : "", aa0.risky_ap ? "watch" : null],
    // Active Loan is read from the Payables MODULE, not from the 2100 ledger balance
    ["active_loan", `${t("Active Loan")} · ${t("from Payables")}`, fmtShortRp(k.active_loan),
      `${k.active_loan_bills || 0} ${t("open bill(s)")}${k.active_loan_overdue ? ` · ${fmtShortRp(k.active_loan_overdue)} ${t("overdue")}` : ""}`,
      k.active_loan_overdue > 0 ? "danger" : "safe"],
    ["budget_used", t("Budget Used"), bvaPct == null ? "n/a" : bvaPct + "%", `${t("of")} ${fmtShortRp(k.budget_expense)} ${t("expense budget")}`,
      bvaPct == null ? null : bvaPct > 100 ? "danger" : (pace != null && bvaPct > pace + 5) ? "watch" : "safe"],
  ];
  const kpiBand = `<div class="ceo-band">
    <div class="kpi ceo-band-cash" id="ceoBandCash">
      <div class="kpi-label">${t("Cash & Bank")}</div>
      <div class="kpi-value" title="${fmtRp(k.cash_balance)}">${fmtShortRp(k.cash_balance)}</div>
      <div class="ceo-band-st" id="ceoCashSafe"><span class="ceo-safe ceo-na">${t("checking…")}</span></div>
      <div class="kpi-sub">${t("as of")} ${fmtDate(d.as_of)} · ${t("Cash Buffer")} ${fmtMonths(k.cash_buffer_months)}</div>
      ${(() => {
        const acc = d.cash_accounts || [], inn = acc.filter(a => a.counted && Math.abs(a.balance) >= 1);
        const out = acc.filter(a => !a.counted && !a.card && Math.abs(a.balance) >= 1);
        return `<div class="ceo-cash-acc"><a href="#" id="ceoCashAcc">${inn.length} ${t("account(s) with money, counted")} &#8599;</a>
          ${out.length ? `<span class="neg">· ${fmtShortRp(out.reduce((s, a) => s + a.balance, 0))} ${t("left out")}</span>` : ""}</div>`;
      })()}
    </div>
    <div class="ceo-band-mid">
      <div class="kpi"><div class="kpi-label">${t("Revenue YTD")}</div>
        <div class="kpi-value" title="${fmtRp(k.revenue_ytd)}">${fmtShortRp(k.revenue_ytd)}</div>
        <div class="kpi-sub">${k.months_elapsed ? `${k.months_elapsed} ${t("months")} · ` : ""}${t("net margin")} ${k.margin_pct}%</div></div>
      <div class="kpi ${healthStatusCls(st("gross_margin"))}"><div class="kpi-label ceo-kl">${t("Gross Margin")} ${pill(hs("gross_margin"))}</div>
        <div class="kpi-value">${fmtPct(k.gross_margin)}</div>
        <div class="kpi-sub">${t("Gross profit")} ${fmtShortRp(k.gross_profit)} · ${t("target")} ≥ ${fmtPct((hb.gross_margin || {}).target)}</div></div>
    </div>
    <div class="card ceo-band-list">
      ${KPI_LIST.filter(x => !kpiVisible || kpiVisible.has(x[0])).map(([key, label, val, sub, s]) => `<div class="ceo-li" data-k="${key}">
        <span class="ceo-li-l">${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span>
        <b class="ceo-li-v">${val}</b>${pill(s)}</div>`).join("") || `<div class="empty">${t("Every other tile is switched off in Settings → Dashboard.")}</div>`}
    </div>
  </div>`;
  // the cash line is safe or not against the Oracle's minimum cash, which arrives
  // with the CEO block; without a policy the cash buffer's own target decides
  const setCashSafe = c => {
    const box = $("#ceoCashSafe");
    if (!box || !c || c.error) return;
    const min = c.minimum || 0;
    const s = min > 0 ? (k.cash_balance >= min ? "safe" : "danger") : hs("cash_buffer_months");
    box.innerHTML = `${pill(s)} <span class="muted">${min > 0 ? `${t("minimum")} ${fmtShortRp(min)} · ${t("the Oracle's cash policy")}` : t("no minimum set in the Oracle")}</span>`;
    $("#ceoBandCash").classList.toggle("bad", s === "danger");
  };
  el.innerHTML = `
    <div class="page-head"><h2>${t("CEO Dashboard")} — ${state.year} <span class="muted" style="font-size:13px;font-weight:500">· ${t("all figures in IDR (Rp)")}${d.last_input ? ` · ${t("Last input")}: <b>${esc(fmtInputStamp(d.last_input.created_at))}</b>${d.last_input.ref ? ` (${esc(d.last_input.ref)})` : ""}` : ""}</span></h2>
      <div class="page-actions" style="gap:14px;flex-wrap:wrap">
        <div class="seg-group" title="${t("Minimize the sections you do not need - the dashboard remembers")}">
          <button class="seg" id="dashFoldAll">&#8211; ${t("Minimize all")}</button><button class="seg" id="dashOpenAll">&#9634; ${t("Maximize all")}</button></div>
        ${isAdmin() ? `<label class="seg-check" title="${t("Show or hide the Active Loan tile (taken from the Payables module)")}">
          <input type="checkbox" id="dashLoan" ${(!kpiVisible || kpiVisible.has("active_loan")) ? "checked" : ""}> ${t("Active loan")}</label>` : ""}
        <div class="seg-group" id="dashAttr" title="${t("Revenue & COGS follow the project's company (management view) or stay with the booking entity (legal view).")}">
          <button class="seg ${state.dashAttr === "project" ? "active" : ""}" data-attr="project">${t("By project company")}</button>
          <button class="seg ${state.dashAttr === "entity" ? "active" : ""}" data-attr="entity">${t("By booking entity")}</button>
        </div>
        <div class="seg-group" id="dashScope">
          ${seg(t("Consolidated"), "all")}
          ${holding ? seg("Holding", holding.id) : ""}
          ${state.me.companies.filter(c => !c.is_holding).map(c => seg(c.code, c.id)).join("")}
        </div>
      </div></div>
    ${(d.warnings && d.warnings.length) ? `<div class="warn-banner">
      ${d.warnings.map(w => `<div class="warn ${w.level === "danger" ? "danger" : "watch"}">
        <span class="warn-ic">${w.level === "danger" ? "⚠" : "›"}</span>
        <span><b>${esc(w.title)}</b> — ${esc(w.detail)}${w.amount ? ` <b>${fmtRp(w.amount)}</b>` : ""}</span></div>`).join("")}
    </div>` : ""}
    ${kpiBand}
    <div class="ceo-7030" id="ceoBlock">
      <div class="ceo-slot" id="ceoSlotSbu" data-fold="sbu">${ceoLoading(t("SBU tracker"))}</div>
      <div class="ceo-slot" id="ceoSlotInv" data-fold="inv">${ceoLoading("Investment Center")}</div>
      <div class="ceo-slot" id="ceoSlotCash" data-fold="cash">${ceoLoading(t("Cash control"))}</div>
      <div class="ceo-slot" id="ceoSlotHl" data-fold="hl">${ceoLoading(t("Project highlights"))}</div>
      <div class="ceo-slot" data-fold="revenue"><div class="card ceo-card"><div class="ceo-head"><b>${t("Monthly revenue tracker")}</b>
          <span class="muted">${t("Monthly Revenue vs Expense — IDR")} (${state.year})</span></div>
        ${chartBars(MONTH_NAMES, [
          { name: "Revenue", color: C_REV, values: monthly.map(m => m.revenue) },
          { name: "Expense", color: C_EXP, values: monthly.map(m => m.expense) },
          { name: "Profit", color: C_PROFIT, values: monthly.map(m => m.profit), type: "line" },
        ], { height: 400 })}</div></div>
      <div class="ceo-slot" data-fold="jco"><div class="card ceo-card ceo-jco">
        <div class="ceo-head"><b>${t("Jakarta Cost Office")}</b>
          <a href="#/expenses" class="muted" title="${t("Petty Cash Monit and Grab, line by line")}">${t("Devil in detail")} &rarr;</a></div>
        <div class="ceo-sub">${t("OPERATING EXPENSES (6000) · REALIZATION VS BUDGET")}</div>
        ${chartPie(exDonutItems(opexRows, r => r.code + " " + r.name, r => r.actual, 6), { size: 200, label: t("Operating cost") })}
        <div class="office-total mt">
          <span><b>${t("Office cost")}</b> <span class="muted">(${t("rent · utilities · admin")})</span></span>
          <span>${t("Realization")} <b>${fmtShortRp(officeActual)}</b> · ${t("Budget")} <b>${fmtShortRp(officeBudget)}</b>
            ${officeUsed == null ? "" : `· <span class="${officeUsed > 100 ? "neg" : "pos"}">${officeUsed}% ${t("used")}</span>`}</span>
        </div>
        <div class="mt ceo-jco-scroll"><table class="tbl">
          <thead><tr><th>${t("Account")}</th><th class="num">${t("Realization")}</th><th class="num">${t("Used")}</th></tr></thead>
          <tbody>${opexRows.map(r => {
            const used = r.budget ? Math.round(100 * r.actual / r.budget) : null;
            return `<tr title="${t("Budget")} ${fmt(r.budget)}"><td><a href="#" class="opex-code" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.code)} ${esc(r.name)}</a></td>
              <td class="num">${fmtShortRp(r.actual)}</td>
              <td class="num ${used != null && used > 100 ? "neg" : ""}">${used == null ? "—" : used + "%"}</td></tr>`;
          }).join("") || `<tr><td colspan="3" class="empty">${t("No operating expenses")}</td></tr>`}</tbody></table></div>
        <p class="muted ceo-note">${t("Click an account to see its month-by-month realization vs budget.")}</p>
      </div></div>
    </div>
    <div class="grid two-col mt ceo-pair">
    <div class="card ceo-half" data-fold="cashflow"><h3>${t("Monthly Cash Flow")} (${state.year})</h3>
      ${chartBars(MONTH_NAMES, [
        { name: "Cash In", color: C_REV, values: d.cash_flow.monthly.map(m => m.cash_in) },
        { name: "Cash Out", color: C_EXP, values: d.cash_flow.monthly.map(m => m.cash_out) },
        { name: "Ending Balance", color: "var(--text)", values: d.cash_flow.monthly.map(m => m.ending), type: "line" },
      ])}
      <div class="muted mt">Opening ${fmtShort(d.cash_flow.opening_balance)} · In ${fmtShort(d.cash_flow.total_in)}
        · Out ${fmtShort(d.cash_flow.total_out)} · Net ${fmtShort(d.cash_flow.net_change)}
        · Closing <b>${fmtShort(d.cash_flow.closing_balance)}</b></div>
    </div>
    ${(d.weekly_cash && d.weekly_cash.length) ? `<div class="card ceo-half" data-fold="avb"><h3>${t("Cash Flow — Actual vs Budget (Weekly)")}</h3>
      ${chartBars(d.weekly_cash.map(w => (w.week % 4 === 1 ? "W" + w.week : "")), [
        { name: "Actual Ending", color: C_REV, values: d.weekly_cash.map(w => w.ending), type: "line" },
        { name: "Budget Ending", color: "#c87a08", values: d.weekly_cash.map(w => w.budget_ending), type: "line" },
      ], { height: 250 })}
      <div class="muted mt">${d.cash_budget_set
        ? t("Cumulative cash position — realization vs the weekly cash budget.")
        : t("Set a weekly cash budget in Reports → Cash Flow → Weekly to compare against the budget line.")}</div>
    </div>` : ""}
    </div>
    <div class="grid two-col mt ceo-pair">
    <div class="card ceo-half" data-fold="cakun"><h3>${t("C-AKUN (7300) — Budget vs Realization")}
        <span class="muted" style="font-weight:500;font-size:13px">· ${t("account 7300 & its sub-accounts")}</span></h3>
      ${caktRows.length ? chartBars(caktRows.map(r => r.code.replace("7300-", "C-") + " " + r.name.replace(/^C-?\d*\s*/, "")), [
          { name: t("Budget"), color: "#c87a08", values: caktRows.map(r => r.budget) },
          { name: t("Realization"), color: C_REV, values: caktRows.map(r => r.actual) },
        ], { height: 230, valueLabels: true, valueFmt: fmtShort, valueFont: 12 })
        : `<div class="empty">${t("No C-AKUN (7300) accounts with activity yet.")}</div>`}
      ${caktRows.length ? `<div style="max-height:170px;overflow:auto" class="mt"><table class="tbl ceo-tbl-sm">
        <thead><tr><th>${t("Account")}</th><th class="num">${t("Budget")}</th><th class="num">${t("Realization")}</th><th class="num">${t("Variance")}</th><th class="num">${t("Used")}</th></tr></thead>
        <tbody>${caktRows.map(r => {
          const used = r.budget ? Math.round(100 * r.actual / r.budget) : null;
          const varc = round2(r.budget - r.actual);
          return `<tr><td><a href="#" class="cakun-code" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.code)} ${esc(r.name)}</a></td>
            <td class="num muted">${fmt(r.budget)}</td>
            <td class="num">${fmt(r.actual)}</td>
            <td class="num ${varc < 0 ? "neg" : "pos"}">${fmt(varc)}</td>
            <td class="num ${used != null && used > 100 ? "neg" : ""}">${used == null ? "—" : used + "%"}</td></tr>`;
        }).join("")}
        <tr class="total"><td>${t("TOTAL")} C-AKUN</td><td class="num">${fmt(caktBudget)}</td><td class="num">${fmt(caktActual)}</td>
          <td class="num ${caktBudget - caktActual < 0 ? "neg" : "pos"}">${fmt(round2(caktBudget - caktActual))}</td>
          <td class="num ${caktUsed != null && caktUsed > 100 ? "neg" : ""}">${caktUsed == null ? "—" : caktUsed + "%"}</td></tr>
        </tbody></table>
        <p class="muted mt" style="font-size:12px">${t("Click an account to see its transactions.")}</p></div>` : ""}
    </div>
      ${(() => { const aa = d.ar_ap || {}; return `<div class="card" data-fold="arap"><h3>${t("Receivables, Payables & Net Position")}</h3>
        <table class="tbl"><tbody>
          <tr><td>${t("Total Accounts Receivable")}</td><td class="num"><b>${fmtRp(aa.ar)}</b></td></tr>
          <tr><td>${t("Risky AR (> 90 days)")}</td><td class="num muted">${aa.risky_ar == null ? "— (from AR Aging)" : fmtRp(aa.risky_ar)}</td></tr>
          <tr><td>${t("Total Accounts Payable")}</td><td class="num"><b>${fmtRp(aa.ap)}</b></td></tr>
          <tr><td>${t("Overdue AP (> 90 days)")}</td><td class="num muted">${aa.risky_ap == null ? "— (from AP Aging)" : fmtRp(aa.risky_ap)}</td></tr>
          <tr class="total"><td>${t("Net Position (AR − AP)")}</td><td class="num ${(aa.net_position || 0) >= 0 ? "pos" : "neg"}"><b>${fmtRp(aa.net_position)}</b></td></tr>
          <tr><td>${t("Free Operating Cash")}</td><td class="num">${fmtRp(aa.free_cash)}</td></tr>
        </tbody></table>
        ${(d.cost_overrun && d.cost_overrun.accounts && d.cost_overrun.accounts.length) ? `<h3 style="margin-top:16px">Cost Overrun — over the YTD budget pace</h3>
        <table class="tbl"><thead><tr><th>Account</th><th class="num">Actual</th><th class="num">YTD Budget</th><th class="num">Over</th></tr></thead>
          <tbody>${d.cost_overrun.accounts.map(a => `<tr><td>${esc(a.code)} ${esc(a.name)}</td>
            <td class="num">${fmt(a.actual)}</td><td class="num muted">${fmt(a.prorated_budget)}</td>
            <td class="num neg">${fmt(a.over)}</td></tr>`).join("")}</tbody></table>` : ""}
      </div>`; })()}
    </div>
    <div class="mt">
      <div class="card" data-fold="health"><h3>${t("Financial Health Indicators")}</h3>
        <table class="tbl"><thead><tr><th>${t("Metric")}</th><th class="num">${t("Value")}</th><th class="num">${t("Target")}</th><th>${t("Status")}</th></tr></thead>
          <tbody>${(d.health || []).map(h => `<tr>
            <td>${esc(t(h.label))}</td>
            <td class="num"><b>${healthVal(h)}</b></td>
            <td class="num muted">${healthTarget(h)}</td>
            <td><span class="pill ${HEALTH_PILL[h.status] || "inactive"}">${HEALTH_LABEL[h.status] || h.status}</span></td></tr>`).join("")}
          </tbody></table>
        <p class="muted mt">Thresholds set in Settings → Thresholds. <b>Healthy</b> = on target · <b>Watch</b> = approaching · <b>Danger</b> = past the limit.</p>
      </div>
    </div>
    <div class="grid two-col mt ceo-pair">
      <div class="card" data-fold="projperf"><h3>${t("Project Performance")} <span class="muted" style="font-weight:500;font-size:13px">· ${t("click a project for budget vs realization")}</span></h3>
        <div style="overflow-x:auto"><table class="tbl"><thead><tr><th>${t("Project")}</th><th>${t("Company")}</th>
          <th class="num">${t("Revenue")}</th><th class="num">${t("Budget Rev")}</th>
          <th class="num">${t("Profit")}</th><th class="num">${t("Budget Gain")}</th><th class="num">${t("Margin")}</th></tr></thead>
        <tbody>${(d.projects || []).map(p => {
          const budgetGain = round2((p.budget_revenue || 0) - (p.budget_expense || 0));
          return `<tr class="clickable" data-proj="${p.project_id}" data-company="${esc(p.company)}" data-name="${esc(p.code)} — ${esc(p.name)}">
            <td><b>${esc(p.code)}</b> ${esc(p.name)}</td><td>${esc(p.company)}</td>
            <td class="num">${fmt(p.revenue)}</td><td class="num muted">${fmt(p.budget_revenue)}</td>
            <td class="num ${p.profit >= 0 ? "pos" : "neg"}">${fmt(p.profit)}</td>
            <td class="num muted">${fmt(budgetGain)}</td>
            <td class="num">${p.margin_pct}%</td></tr>`;
        }).join("") || `<tr><td colspan="7" class="empty">${t("No project activity")}</td></tr>`}</tbody></table></div>
      </div>
      <div class="card" data-fold="percompany"><h3>${t("Per Company")} (${state.year})</h3>
        <table class="tbl"><thead><tr><th>${t("Company")}</th><th class="num">${t("Revenue")}</th><th class="num">${t("Expense")}</th><th class="num">${t("Profit")}</th></tr></thead>
        <tbody>${(d.per_company || []).map(c => `<tr><td>${esc(c.code)} — ${esc(c.name)}${c.is_holding ? ' <span class="pill completed">holding</span>' : ""}</td>
          <td class="num">${fmt(c.revenue)}</td><td class="num">${fmt(c.expense)}</td>
          <td class="num ${c.profit >= 0 ? "pos" : "neg"}">${fmt(c.profit)}</td></tr>`).join("") ||
          `<tr><td colspan="4" class="empty">${t("No activity")}</td></tr>`}</tbody></table>
      </div>
    </div>
`;
  renderCeoBlock($("#ceoBlock"), () => pageDashboard(el), c => setCashSafe(c.cash));
  dashFold(el);
  $$("#content tr[data-proj]").forEach(tr => tr.onclick = () =>
    dashProjectDetail(tr.dataset.proj, tr.dataset.company, tr.dataset.name));
  const foldAll = v => {
    const st = dashFoldState();
    $$("[data-fold]", el).forEach(x => { st[x.dataset.fold] = v; });
    localStorage.setItem("erp.dashFold", JSON.stringify(st));
    dashFold(el, true);
  };
  $("#dashFoldAll").onclick = () => foldAll(1);
  $("#dashOpenAll").onclick = () => foldAll(0);
  if ($("#ceoCashAcc")) $("#ceoCashAcc").onclick = e => { e.preventDefault(); cashAccountsModal(d); };
  $$("#dashScope .seg").forEach(b => b.onclick = () => {
    state.companyId = b.dataset.scope;
    localStorage.setItem("erp.company", b.dataset.scope);
    renderCompanyChoice();  // keep topbar choice in sync
    render();
  });
  if ($("#dashLoan")) $("#dashLoan").onchange = async e => {
    // one source of truth: the same tile list Settings → Dashboard edits
    try {
      const cfg = await api("/api/settings/dashboard-kpis");
      const allKeys = cfg.all.map(x => x.key);
      let keys = (cfg.selected && cfg.selected.length ? cfg.selected : allKeys).filter(x => x !== "active_loan");
      if (e.target.checked) keys.push("active_loan");
      // every tile on is stored as "all", so a tile added later is never silently hidden
      await api("/api/settings/dashboard-kpis", { json: { keys: keys.length === allKeys.length ? [] : keys } });
      pageDashboard(el);
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message, true); }
  };
  $$("#dashAttr .seg").forEach(b => b.onclick = () => {
    state.dashAttr = b.dataset.attr;
    render();
  });
  $$("#content .opex-code").forEach(a => a.onclick = e => {
    e.preventDefault(); accountMonthlyModal(a.dataset.code, a.dataset.name);
  });
  // C-AKUN (7300): click an account for its actual transactions
  $$("#content .cakun-code").forEach(a => a.onclick = e => {
    e.preventDefault(); openAccountLedger(a.dataset.code, a.dataset.name);
  });
}

// The accounts behind the dashboard's Cash & Bank figure, per company, and the
// ones Settings -> Cash & Bank leaves out.
function cashAccountsModal(d) {
  const all = d.cash_accounts || [];
  const acc = all.filter(a => Math.abs(a.balance) >= 1);
  const empty = all.filter(a => Math.abs(a.balance) < 1 && a.counted).length;
  const tot = acc.filter(a => a.counted).reduce((s, a) => s + a.balance, 0);
  openModal(`<p class="muted" style="margin-top:0">${esc(d.scope)} · ${t("balances up to")} ${fmtDate(state.year + "-12-31")}.
      ${t("Every cash & bank account counts unless it is switched off in Settings → Cash & Bank; credit cards are a debt and stay out.")}</p>
    <table class="tbl"><thead><tr><th>Co.</th><th>${t("Account")}</th><th class="num">${t("Balance")}</th><th>${t("Counted")}</th></tr></thead>
      <tbody>${acc.map(a => `<tr class="${a.counted ? "" : "muted"}"><td>${esc(a.company_code)}</td><td>${esc(a.code)} ${esc(a.name)}</td>
        <td class="num ${a.balance < 0 ? "neg" : ""}">${fmt(a.balance)}</td>
        <td>${a.counted ? `<span class="pill posted">${t("counted")}</span>` : `<span class="pill inactive">${a.card ? t("credit card") : t("left out")}</span>`}</td></tr>`).join("")
        || `<tr><td colspan="4" class="empty">—</td></tr>`}
        <tr class="total"><td colspan="2">${t("Cash & Bank")}</td><td class="num">${fmt(tot)}</td><td></td></tr></tbody></table>
    ${empty ? `<p class="muted" style="font-size:12px">${empty} ${t("more cash & bank account(s) are counted too, with nothing in them yet.")}</p>` : ""}
    ${isAdmin() ? `<div class="form-actions"><button class="btn" id="cashSet">${t("Settings → Cash & Bank")} &rarr;</button></div>` : ""}`,
    { title: t("Cash & Bank — accounts") });
  if ($("#cashSet")) $("#cashSet").onclick = () => { closeModal(); state.settingsTab = "cash"; location.hash = "#/settings"; };
}

async function accountMonthlyModal(code, name) { return accountPopup(code, name, "monthly"); }

const round2 = n => Math.round((n || 0) * 100) / 100;

async function dashProjectDetail(projectId, companyCode, name) {
  const company = state.me.companies.find(c => c.code === companyCode);
  if (!company) { toast("Company not accessible", true); return; }
  const d = await api(`/api/reports/project-budget-vs-actual?company_id=${company.id}&project_id=${projectId}&year=${state.year}`);
  // Revenue + COGS accounts only, Budget vs Realization
  const rows = d.rows.filter(r => r.type === "revenue" || r.code.startsWith("5100") || r.code.startsWith("5000"));
  const chart = rows.length ? chartBars(rows.map(r => r.code), [
    { name: "Budget", color: "#9ca3af", values: rows.map(r => r.budget) },
    { name: "Realization", color: C_REV, values: rows.map(r => r.actual) },
  ], { height: 230 }) : `<div class="empty">No revenue/COGS budget or realization for this project.</div>`;
  openModal(`
    <div class="muted" style="margin-top:-4px">${esc(companyCode)} · Budget vs Realization (Revenue &amp; COGS) — ${state.year}</div>
    ${chart}
    <table class="tbl mt"><thead><tr><th>Code</th><th>Account</th><th>Type</th>
      <th class="num">Budget</th><th class="num">Realization</th><th class="num">Variance</th><th class="num">Used</th></tr></thead>
      <tbody>${rows.map(r => {
        const bad = r.type === "expense" ? r.variance > 0 : r.variance < 0;
        return `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td>${r.type}</td>
          <td class="num">${fmt(r.budget)}</td><td class="num">${fmt(r.actual)}</td>
          <td class="num ${bad ? "neg" : "pos"}">${fmt(r.variance)}</td>
          <td class="num">${r.used_pct == null ? "—" : r.used_pct + "%"}</td></tr>`;
      }).join("") || `<tr><td colspan="7" class="empty">No revenue/COGS lines</td></tr>`}</tbody></table>`,
    { title: name });
}

/* ------------------------------------------------------------------ project HV */
function ytdFactor() {
  // completed months of the selected year (full-year budgets are prorated
  // so a mid-year view compares like with like)
  const now = new Date();
  if (state.year < now.getFullYear()) return 1;
  if (state.year > now.getFullYear()) return 1;
  return Math.max(1, now.getMonth()) / 12;
}

function projectHealth(p, factor) {
  const budgetProfit = (p.budget_revenue || 0) - (p.budget_expense || 0);
  const target = budgetProfit * factor;  // YTD share of the annual budget
  if (!p.revenue && !p.expense) return { label: "No activity", cls: "inactive", ach: null, budgetProfit, target };
  if (target > 0) {
    const ach = Math.round(100 * p.profit / target);
    if (ach >= 90) return { label: "Good", cls: "posted", ach, budgetProfit, target };
    if (ach >= 50) return { label: "Watch", cls: "draft", ach, budgetProfit, target };
    return { label: "Underperforming", cls: "bad", ach, budgetProfit, target };
  }
  if (p.profit > 0 && p.margin_pct >= 15) return { label: "Good", cls: "posted", ach: null, budgetProfit, target };
  if (p.profit > 0) return { label: "Watch", cls: "draft", ach: null, budgetProfit, target };
  return { label: "Loss", cls: "bad", ach: null, budgetProfit, target };
}

// (v1.12b) Project HV groups its tables by sector, the same groups and order
// as Project Details (Settings -> Project types, unassigned last).
function phSectorGroups(rows, types) {
  const key = r => r.type_id ? String(r.type_id) : "none";
  return (types || []).map(x => ({ key: String(x.id), name: x.name, color: x.color }))
    .concat([{ key: "none", name: t("Unassigned"), color: "#9aa6b1" }])
    .map(g => Object.assign(g, { list: rows.filter(r => key(r) === g.key) }))
    .filter(g => g.list.length);
}
const phSecRow = (g, span, extra) => `<tr class="ph-sec" style="--sc:${esc(g.color || "#9aa6b1")}"><td colspan="${span}">${sectorChip(g.name, g.color)}
  <span class="muted">${g.list.length} ${t(g.list.length === 1 ? "project" : "projects")}</span>${extra || ""}</td></tr>`;

// (v1.12b) Project HV composition - every figure on the page can be made of a
// chosen set: some sectors (e.g. only Infrastructure, or Event & Creative +
// Media & Advertising) and/or hand-picked projects. Kept per browser.
function phPickGet() {
  try { const p = JSON.parse(localStorage.getItem("erp.phPick") || "{}"); return { sectors: p.sectors || [], projects: p.projects || null }; }
  catch (e) { return { sectors: [], projects: null }; }
}
function phPickSet(p) { try { localStorage.setItem("erp.phPick", JSON.stringify(p)); } catch (e) { /* private window */ } }
const phSecKey = r => r.type_id ? String(r.type_id) : "none";
function phPickBar(allRows, types, pick, shown, rerender) {
  const groups = phSectorGroups(allRows, types);
  const on = k => pick.sectors.includes(k);
  const filtered = pick.sectors.length || pick.projects;
  const names = groups.filter(g => on(g.key)).map(g => g.name);
  return `<div class="card ph-pick">
    <div class="ph-pick-row"><b>${t("Composition")}</b>
      <button type="button" class="ph-chip ${!pick.sectors.length ? "on" : ""}" data-k="">${t("All sectors")} <span>${allRows.length}</span></button>
      ${groups.map(g => `<button type="button" class="ph-chip ${on(g.key) ? "on" : ""}" data-k="${g.key}" style="--sc:${esc(g.color)}"><i></i>${esc(g.name)} <span>${g.list.length}</span></button>`).join("")}
      <button type="button" class="btn btn-sm" id="phPickPrj">&#9776; ${t("Choose projects")}${pick.projects ? ` (${pick.projects.length})` : ""}</button>
      ${filtered ? `<button type="button" class="btn btn-sm btn-ghost" id="phPickAll">${t("Show everything")}</button>` : ""}</div>
    <div class="ph-pick-sum">${filtered
      ? `${t("Showing")} <b>${shown.length}</b> ${t("of")} ${allRows.length} ${t("projects")}${names.length ? ` · ${names.map(esc).join(" + ")}` : ""}${pick.projects ? ` · ${t("hand-picked")}` : ""} — ${t("every figure below is this composition only")}`
      : `${t("Every project in the scope")} (${allRows.length}) — ${t("pick sectors (several allowed) or projects to see a composition only")}`}</div>
  </div>`;
}
function phPickWire(allRows, types, pick, rerender) {
  $$(".ph-pick .ph-chip").forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (!k) pick.sectors = [];
    else pick.sectors = pick.sectors.includes(k) ? pick.sectors.filter(x => x !== k) : pick.sectors.concat([k]);
    phPickSet(pick); rerender();
  });
  if ($("#phPickAll")) $("#phPickAll").onclick = () => { phPickSet({ sectors: [], projects: null }); rerender(); };
  $("#phPickPrj").onclick = () => {
    const inSec = allRows.filter(r => !pick.sectors.length || pick.sectors.includes(phSecKey(r)));
    const chosen = new Set(pick.projects || inSec.map(r => r.project_id));
    openModal(`<p class="muted" style="margin-top:0">${t("Tick the projects that make up the composition. Sectors chosen on the bar narrow this list.")}</p>
      <div class="filters"><button class="btn btn-sm" id="ppAll">${t("All")}</button><button class="btn btn-sm" id="ppNone">${t("None")}</button></div>
      <div class="pp-list">${phSectorGroups(inSec, types).map(g => `<div class="pp-sec" style="--sc:${esc(g.color)}">
        <label class="pp-sec-h"><input type="checkbox" class="pp-g" data-k="${g.key}"> ${sectorChip(g.name, g.color)} <span class="muted">${g.list.length}</span></label>
        ${g.list.map(r => `<label class="pp-it"><input type="checkbox" class="pp-p" data-k="${g.key}" value="${r.project_id}" ${chosen.has(r.project_id) ? "checked" : ""}>
          <b>${esc(r.code)}</b> ${esc(r.name)} <span class="muted">${esc(r.company || "")}</span></label>`).join("")}</div>`).join("")}</div>
      <div class="form-actions"><button class="btn btn-primary" id="ppApply">${t("Apply")}</button></div>`, { title: t("Choose projects") });
    const syncG = () => $$("#modalRoot .pp-g").forEach(g => {
      const its = $$(`#modalRoot .pp-p[data-k="${g.dataset.k}"]`);
      g.checked = its.every(i => i.checked); g.indeterminate = !g.checked && its.some(i => i.checked);
    });
    $$("#modalRoot .pp-g").forEach(g => g.onchange = () => { $$(`#modalRoot .pp-p[data-k="${g.dataset.k}"]`).forEach(i => i.checked = g.checked); syncG(); });
    $$("#modalRoot .pp-p").forEach(i => i.onchange = syncG);
    $("#ppAll").onclick = () => { $$("#modalRoot .pp-p").forEach(i => i.checked = true); syncG(); };
    $("#ppNone").onclick = () => { $$("#modalRoot .pp-p").forEach(i => i.checked = false); syncG(); };
    syncG();
    $("#ppApply").onclick = () => {
      const ids = $$("#modalRoot .pp-p").filter(i => i.checked).map(i => parseInt(i.value, 10));
      if (!ids.length) { toast(t("Pick at least one project"), true); return; }
      // every project of the chosen sectors ticked = no hand-picking needed
      pick.projects = ids.length === inSec.length ? null : ids;
      phPickSet(pick); closeModal(); rerender();
    };
  };
}

async function pageProjectHV(el) {
  const [perf, all, types] = await Promise.all([
    api(`/api/projects/performance?${scopeQS()}`),
    api(`/api/projects?company_id=${state.companyId}`),
    api("/api/project-types").catch(() => []),
  ]);
  $("#scopeBadge").textContent = perf.scope;
  const perfBy = {}; perf.rows.forEach(p => perfBy[p.project_id] = p);
  const factor = ytdFactor();
  const rows = all.map(p => Object.assign(
    { project_id: p.id, code: p.code, name: p.name, company: p.company_code, status: p.status,
      contract_value: p.contract_value || 0, type_id: p.type_id || null, type_name: p.type_name || "", type_color: p.type_color || "",
      revenue: 0, expense: 0, profit: 0, margin_pct: 0, budget_revenue: 0, budget_expense: 0,
      cogs: 0, opex: 0, cogs_by: {}, cost_by: {} },
    perfBy[p.id] || {}));
  rows.forEach(r => r.health = projectHealth(r, factor));
  rows.sort((a, b) => b.profit - a.profit);
  // the composition: only the chosen sectors / projects count from here on
  const allRows = rows.slice();
  const pick = phPickGet();
  pick.projects = pick.projects && pick.projects.filter(id => allRows.some(r => r.project_id === id));
  if (pick.projects && !pick.projects.length) pick.projects = null;
  rows.splice(0, rows.length, ...allRows.filter(r => (!pick.sectors.length || pick.sectors.includes(phSecKey(r)))
    && (!pick.projects || pick.projects.includes(r.project_id))));
  const active = rows.filter(r => r.revenue || r.expense);
  const good = rows.filter(r => r.health.label === "Good").length;
  const totalGain = rows.reduce((a, r) => a + r.profit, 0);
  const totalTarget = rows.reduce((a, r) => a + r.health.target, 0);
  const ytdLabel = factor < 1 ? ` (YTD ${Math.round(factor * 12)} months)` : "";
  // portfolio Revenue / COGS / Profit — actual (YTD) vs budget prorated to the
  // same completed-month window, so a mid-year view compares like with like
  const sum = f => rows.reduce((a, r) => a + (f(r) || 0), 0);
  const aRev = sum(r => r.revenue), bRev = sum(r => r.budget_revenue) * factor;
  const aCogs = sum(r => r.expense), bCogs = sum(r => r.budget_expense) * factor;
  const aProfit = aRev - aCogs, bProfit = bRev - bCogs;

  el.innerHTML = `
    <div class="page-head"><h2>${t("Project HV")} — ${t("Gain vs Budget")} ${state.year}</h2>
      <div class="page-actions">
        <a class="btn" href="/api/export/project-performance?${scopeQS()}">&#x2913; Export Excel</a>
      </div></div>
    ${phPickBar(allRows, types, pick, rows)}
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">Projects</div><div class="kpi-value">${rows.length}</div>
        <div class="kpi-sub">${active.length} active this year</div></div>
      <div class="kpi green"><div class="kpi-label">On Track (Good)</div><div class="kpi-value">${good}</div>
        <div class="kpi-sub">of ${active.length} active</div></div>
      <div class="kpi ${totalGain >= 0 ? "green" : "red"}"><div class="kpi-label">Total Gain (Profit)</div>
        <div class="kpi-value">${fmtShort(totalGain)}</div></div>
      <div class="kpi"><div class="kpi-label">Budget Target${ytdLabel}</div><div class="kpi-value">${fmtShort(totalTarget)}</div>
        <div class="kpi-sub">${totalTarget ? Math.round(100 * totalGain / totalTarget) + "% achieved" : ""}</div></div>
    </div>
    ${phContractTable(rows, types)}
    <div class="card mt"><h3>Actual Gain vs Budget Target${ytdLabel} per Project</h3>
      ${chartBars(active.map(r => r.code), [
        { name: "Actual Profit", color: C_REV, values: active.map(r => r.profit) },
        { name: "Budget Target" + ytdLabel, color: "#9ca3af", values: active.map(r => r.health.target) },
      ])}</div>
    <div class="card mt"><h3>Project Scoreboard <span class="muted" style="font-weight:500;font-size:13px">· ${t("by sector")}</span></h3>
      <div class="ph-fit"><table class="tbl"><thead><tr><th>Project</th><th>Co.</th>
        <th class="num">Revenue</th><th class="num">Budget Rev</th>
        <th class="num">Expense</th><th class="num">Budget Exp</th>
        <th class="num">Gain</th><th class="num">Target${ytdLabel}</th>
        <th class="num">Achieved</th><th class="num" title="${t("Gain over revenue")}">NCT</th><th>Verdict</th></tr></thead>
      <tbody>${phSectorGroups(rows, types).map(g => phSecRow(g, 11) + g.list.map(r => {
        const overBudgetExp = r.budget_expense && r.expense > r.budget_expense;
        return `<tr>
          <td><b>${esc(r.code)}</b> ${esc(r.name)}</td><td>${esc(r.company)}</td>
          <td class="num">${fmt(r.revenue)}</td><td class="num muted">${fmt(r.budget_revenue)}</td>
          <td class="num ${overBudgetExp ? "neg" : ""}">${fmt(r.expense)}</td><td class="num muted">${fmt(r.budget_expense)}</td>
          <td class="num ${r.profit >= 0 ? "pos" : "neg"}"><b>${fmt(r.profit)}</b></td>
          <td class="num muted">${fmt(r.health.target)}</td>
          <td class="num">${r.health.ach == null ? "-" : r.health.ach + "%"}</td>
          <td class="num">${r.margin_pct}%</td>
          <td><span class="pill ${r.health.cls}">${r.health.label}</span></td></tr>`;
      }).join("")).join("") || `<tr><td colspan="11" class="empty">No projects</td></tr>`}</tbody></table></div>
      <p class="muted mt">Target = annual budget gain${factor < 1 ? " prorated to completed months (" + Math.round(factor * 12) + "/12)" : ""}.
      NCT = gain over revenue. Verdict: <b>Good</b> ≥ 90% of target (or NCT ≥ 15% without budget) ·
      <b>Watch</b> 50–90% · <b>Underperforming / Loss</b> below 50% or negative. Red expense = over budget.</p>
    </div>
    <div class="card mt"><h3>Project Analysis — Diagrams &amp; Comparison</h3>
      <div class="filters">
        <label>Project <select id="phProj"><option value="">All projects (portfolio)</option>
          ${active.map(r => `<option value="${r.project_id}">${esc(r.code)} — ${esc(r.name)}</option>`).join("")}</select></label>
        <label>Comparison mode <select id="phMode">
          <option value="budget">Level 1 — Actual vs Budget (${state.year})</option>
          <option value="lastyear">Level 2 — vs Last Year (${state.year} / ${state.year - 1})</option>
          <option value="trend3">Level 3 — 3-Year Trend (${state.year - 2}–${state.year})</option>
        </select></label>
      </div>
      <div id="phChart"><div class="empty">Loading…</div></div>
      <div id="phNotes"></div>
    </div>
    <div class="card mt"><h3>Compare Two Projects</h3>
      <div class="filters">
        <label>Project A <select id="cmpA">${active.map((r, i) => `<option value="${r.project_id}" ${i === 0 ? "selected" : ""}>${esc(r.code)} — ${esc(r.name)}</option>`).join("")}</select></label>
        <label>vs</label>
        <label>Project B <select id="cmpB">${active.map((r, i) => `<option value="${r.project_id}" ${i === 1 ? "selected" : ""}>${esc(r.code)} — ${esc(r.name)}</option>`).join("")}</select></label>
      </div>
      <div id="cmpBody"></div>
    </div>`;

  phPickWire(allRows, types, pick, () => pageProjectHV(el));
  const bullets = items => `<ul style="margin:10px 0 0;padding-left:20px;line-height:1.9">${items.map(t => `<li>${t}</li>`).join("")}</ul>`;
  const pct = (a, b) => b ? Math.round(100 * a / b) : null;

  async function renderAnalysis() {
    const pid = $("#phProj").value;
    const mode = $("#phMode").value;
    const chartEl = $("#phChart"), notesEl = $("#phNotes");
    chartEl.innerHTML = `<div class="empty">Loading…</div>`;

    if (!pid) {  /* portfolio level */
      if (!active.length) {
        chartEl.innerHTML = `<div class="empty">No project has posted revenue or cost in ${state.year} yet — book project-tagged entries to populate this view.</div>`;
        notesEl.innerHTML = "";
        return;
      }
      if (mode === "budget") {
        chartEl.innerHTML = chartBars(active.map(r => r.code), [
          { name: "Actual Gain", color: C_REV, values: active.map(r => r.profit) },
          { name: "Budget Target" + ytdLabel, color: "#9ca3af", values: active.map(r => r.health.target) },
        ]);
        const best = active[0], worst = active[active.length - 1];
        notesEl.innerHTML = bullets([
          `Portfolio gain <b>${fmt(totalGain)}</b> vs target <b>${fmt(totalTarget)}</b> — <b>${pct(totalGain, totalTarget) || 0}% achieved</b>.`,
          `Strongest contributor: <b>${esc(best.code)}</b> (${fmt(best.profit)}, ${best.health.ach || "-"}% of target).`,
          `Weakest: <b>${esc(worst.code)}</b> (${fmt(worst.profit)}, ${worst.health.ach || "-"}% of target).`,
          `${active.filter(r => r.health.label === "Good").length} of ${active.length} projects are on track.`,
        ]);
      } else {
        const years = mode === "lastyear" ? [state.year - 1, state.year]
                                          : [state.year - 2, state.year - 1, state.year];
        const perfs = await Promise.all(years.map(y =>
          api(`/api/projects/performance?company_id=${state.companyId}&year=${y}`)));
        const byYear = perfs.map(p => { const m = {}; p.rows.forEach(r => m[r.code] = r); return m; });
        const colors = ["#9ca3af", "#2f96b4", C_REV].slice(-years.length);
        chartEl.innerHTML = chartBars(active.map(r => r.code),
          years.map((y, i) => ({ name: String(y), color: colors[i],
            values: active.map(r => (byYear[i][r.code] || {}).profit || 0) })));
        const tot = i => active.reduce((a, r) => a + ((byYear[i][r.code] || {}).profit || 0), 0);
        const lastTot = tot(years.length - 2), curTot = tot(years.length - 1);
        const growth = lastTot ? Math.round(100 * (curTot - lastTot) / Math.abs(lastTot)) : null;
        notesEl.innerHTML = bullets([
          `Portfolio gain ${years[years.length - 1]}: <b>${fmt(curTot)}</b> vs ${years[years.length - 2]}: <b>${fmt(lastTot)}</b>` +
            (growth != null ? ` — <b>${growth >= 0 ? "+" : ""}${growth}%</b> growth.` : "."),
          ...(mode === "trend3" ? [`${years[0]} baseline: <b>${fmt(tot(0))}</b> — trend is ${tot(0) <= lastTot && lastTot <= curTot ? "<b>consistently improving</b>" : "mixed"}.`] : []),
          `Note: ${state.year} contains ${Math.round(factor * 12)} completed months — full-year figures will grow.`,
        ]);
      }
      return;
    }

    /* single project */
    const proj = rows.find(r => String(r.project_id) === pid);
    if (mode === "budget") {
      const monthly = await api(`/api/projects/${pid}/monthly?year=${state.year}`);
      const targetMonthly = proj.health.budgetProfit / 12;
      chartEl.innerHTML = chartBars(MONTH_NAMES, [
        { name: "Revenue", color: C_REV, values: monthly.map(m => m.revenue) },
        { name: "Expense", color: C_EXP, values: monthly.map(m => m.expense) },
        { name: "Profit", color: C_PROFIT, values: monthly.map(m => m.profit), type: "line" },
        { name: "Monthly budget gain", color: "var(--muted)", values: monthly.map(() => targetMonthly), type: "line" },
      ]);
      notesEl.innerHTML = bullets([
        `Gain <b>${fmt(proj.profit)}</b> vs YTD target <b>${fmt(proj.health.target)}</b> — <b>${proj.health.ach || "-"}%</b> (${proj.health.label}).`,
        `Revenue <b>${fmt(proj.revenue)}</b> against annual budget <b>${fmt(proj.budget_revenue)}</b> (${pct(proj.revenue, proj.budget_revenue * factor) || "-"}% of YTD share).`,
        `Costs <b>${fmt(proj.expense)}</b> against annual cost budget <b>${fmt(proj.budget_expense)}</b>${proj.budget_expense && proj.expense > proj.budget_expense * factor ? " — <b>running over the YTD cost line</b>." : " — within the YTD cost line."}`,
        `Margin <b>${proj.margin_pct}%</b>.`,
      ]);
    } else {
      const years = mode === "lastyear" ? [state.year - 1, state.year]
                                        : [state.year - 2, state.year - 1, state.year];
      const series = await Promise.all(years.map(y => api(`/api/projects/${pid}/monthly?year=${y}`)));
      if (mode === "lastyear") {
        chartEl.innerHTML = chartBars(MONTH_NAMES, [
          { name: `Profit ${years[0]}`, color: "#9ca3af", values: series[0].map(m => m.profit) },
          { name: `Profit ${years[1]}`, color: C_REV, values: series[1].map(m => m.profit) },
        ]);
      } else {
        const sums = series.map(s => ({
          revenue: s.reduce((a, m) => a + m.revenue, 0),
          expense: s.reduce((a, m) => a + m.expense, 0),
          profit: s.reduce((a, m) => a + m.profit, 0),
        }));
        chartEl.innerHTML = chartBars(years.map(String), [
          { name: "Revenue", color: C_REV, values: sums.map(s => s.revenue) },
          { name: "Expense", color: C_EXP, values: sums.map(s => s.expense) },
          { name: "Profit", color: C_PROFIT, values: sums.map(s => s.profit) },
        ]);
      }
      const totals = series.map(s => s.reduce((a, m) => a + m.profit, 0));
      const prev = totals[totals.length - 2], cur = totals[totals.length - 1];
      const growth = prev ? Math.round(100 * (cur - prev) / Math.abs(prev)) : null;
      notesEl.innerHTML = bullets([
        `<b>${esc(proj.code)}</b> gain ${years[years.length - 1]}: <b>${fmt(cur)}</b> vs ${years[years.length - 2]}: <b>${fmt(prev)}</b>` +
          (growth != null ? ` — <b>${growth >= 0 ? "+" : ""}${growth}%</b>.` : "."),
        ...(mode === "trend3" ? [`${years[0]}: <b>${fmt(totals[0])}</b> — three-year direction is ${totals[0] <= prev && prev <= cur ? "<b>upward</b>" : "mixed"}.`] : []),
        `${state.year} includes only ${Math.round(factor * 12)} completed months.`,
      ]);
    }
  }
  $("#phProj").onchange = renderAnalysis;
  $("#phMode").onchange = renderAnalysis;
  await renderAnalysis();

  async function renderCompare() {
    const aId = $("#cmpA").value, bId = $("#cmpB").value;
    const box = $("#cmpBody");
    const A = rows.find(r => String(r.project_id) === aId), B = rows.find(r => String(r.project_id) === bId);
    if (!A || !B) { box.innerHTML = `<div class="empty">Add at least two active projects to compare.</div>`; return; }
    if (aId === bId) { box.innerHTML = `<div class="empty">Pick two different projects.</div>`; return; }
    box.innerHTML = `<div class="empty">Loading…</div>`;
    const [ma, mb] = await Promise.all([
      api(`/api/projects/${aId}/monthly?year=${state.year}`),
      api(`/api/projects/${bId}/monthly?year=${state.year}`),
    ]);
    const achA = A.health.ach || 0, achB = B.health.ach || 0;
    const metric = (label, a, b, fmtFn, higherBetter = true) => {
      const diff = a - b;
      const leader = a === b ? "—" : ((diff > 0) === higherBetter ? A.code : B.code);
      return `<tr><td>${label}</td><td class="num">${fmtFn(a)}</td><td class="num">${fmtFn(b)}</td>
        <td class="num">${diff === 0 ? "—" : (diff > 0 ? "+" : "−") + fmtFn(Math.abs(diff))}</td>
        <td><b>${leader}</b></td></tr>`;
    };
    const aWins = (A.profit > B.profit) + (A.margin_pct > B.margin_pct) + (achA > achB);
    const leader = aWins >= 2 ? A : B;
    box.innerHTML = `
      ${chartBars(["Revenue", "Expense", "Profit", "Budget Gain"], [
        { name: A.code, color: C_REV, values: [A.revenue, A.expense, A.profit, A.health.budgetProfit] },
        { name: B.code, color: C_EXP, values: [B.revenue, B.expense, B.profit, B.health.budgetProfit] },
      ])}
      <h3 class="mt">Monthly Profit — ${esc(A.code)} vs ${esc(B.code)} (${state.year})</h3>
      ${chartBars(MONTH_NAMES, [
        { name: A.code, color: C_REV, values: ma.map(m => m.profit), type: "line" },
        { name: B.code, color: C_EXP, values: mb.map(m => m.profit), type: "line" },
      ])}
      <table class="tbl mt"><thead><tr><th>Metric</th>
        <th class="num">${esc(A.code)}</th><th class="num">${esc(B.code)}</th>
        <th class="num">A − B</th><th>Leader</th></tr></thead>
      <tbody>
        ${metric("Revenue", A.revenue, B.revenue, fmt)}
        ${metric("Expense (lower wins)", A.expense, B.expense, fmt, false)}
        ${metric("Profit / Gain", A.profit, B.profit, fmt)}
        ${metric("Margin %", A.margin_pct, B.margin_pct, v => v + "%")}
        ${metric("Budget achievement %", achA, achB, v => v + "%")}
      </tbody></table>
      <p class="mt"><b>${esc(leader.code)} — ${esc(leader.name)}</b> is the stronger project overall
        (leads on ${Math.max(aWins, 3 - aWins)} of 3: profit, margin, budget achievement).
        Profit gap <b>${fmt(Math.abs(A.profit - B.profit))}</b>, margin gap
        <b>${Math.abs(A.margin_pct - B.margin_pct).toFixed(1)} pts</b>.</p>`;
  }
  if ($("#cmpA")) {
    $("#cmpA").onchange = renderCompare;
    $("#cmpB").onchange = renderCompare;
    await renderCompare();
  }
}

/* ------------------------------------------------------------------ journals */
async function pageJournals(el) {
  el.innerHTML = `
    <div class="page-head"><h2>${t("Journal Entries")}</h2>
      <div class="page-actions">
        <a class="btn" href="/api/templates/journals">&#x2913; Template</a>
        ${canWrite() ? `<button class="btn" id="importBtn">&#x2912; Import Excel</button>` : ""}
        <a class="btn" href="/api/export/journals?${scopeQS()}">&#x2913; Export Excel</a>
        ${canWrite() ? `<button class="btn btn-primary" id="newBtn">+ New Entry</button>` : ""}
      </div></div>
    <div class="card">
      <div class="filters">
        <label>Month <select id="fMonth"><option value="">All</option>
          ${MONTH_NAMES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select></label>
        <label>Status <select id="fStatus"><option value="">All</option>
          <option value="posted">Posted</option><option value="draft">Draft</option></select></label>
        <label>Search <input id="fQ" placeholder="description, entry no…"></label>
        <button class="btn" id="fGo">Filter</button>
      </div>
      ${canWrite() ? `<div class="bulk-bar" id="bulkBar" hidden>
        <b id="bulkCount"></b>
        <button class="btn btn-sm" id="bulkDraft">&#9998; Make Draft</button>
        <button class="btn btn-sm btn-danger" id="bulkDelete">&#128465; Delete</button>
        <button class="btn btn-sm btn-ghost" id="bulkClear">Clear selection</button>
      </div>` : ""}
      <div id="jList"></div>
    </div>`;
  const writable = canWrite();
  const load = async () => {
    const p = new URLSearchParams({ company_id: state.companyId, year: state.year });
    if ($("#fMonth").value) p.set("month", $("#fMonth").value);
    if ($("#fStatus").value) p.set("status", $("#fStatus").value);
    if ($("#fQ").value) p.set("q", $("#fQ").value);
    const rows = await api("/api/journals?" + p);
    const cols = writable ? 7 : 6;
    $("#jList").innerHTML = `<table class="tbl"><thead><tr>
      ${writable ? `<th style="width:34px"><input type="checkbox" id="selAll" title="Select all"></th>` : ""}
      <th>Date</th><th>Entry No</th><th>Company</th><th>Description</th>
      <th class="num">Amount</th><th>Status</th></tr></thead>
      <tbody>${rows.map(j => `<tr class="clickable" data-id="${j.id}">
        ${writable ? `<td class="sel-cell"><input type="checkbox" class="row-sel" data-id="${j.id}"></td>` : ""}
        <td>${esc(fmtDate(j.date))}</td><td>${esc(j.entry_no)}</td><td>${esc(j.company)}</td>
        <td>${esc(j.description)} ${j.reference ? `<span class="muted">(${esc(j.reference)})</span>` : ""}</td>
        <td class="num">${fmt(j.amount)}</td>
        <td><span class="pill ${j.status}">${j.status}</span></td></tr>`).join("") ||
        `<tr><td colspan="${cols}" class="empty">No journal entries found</td></tr>`}</tbody></table>`;
    $$("#jList tr[data-id]").forEach(tr => tr.onclick = e => {
      if (e.target.closest(".sel-cell")) return;  // clicking the checkbox shouldn't open the entry
      viewJournal(tr.dataset.id, load);
    });
    if (writable) {
      const selAll = $("#selAll");
      $$("#jList .row-sel").forEach(cb => cb.onchange = updateBulk);
      if (selAll) selAll.onchange = () => { $$("#jList .row-sel").forEach(cb => cb.checked = selAll.checked); updateBulk(); };
      updateBulk();
    }
  };
  const selectedIds = () => $$("#jList .row-sel").filter(cb => cb.checked).map(cb => parseInt(cb.dataset.id, 10));
  function updateBulk() {
    const bar = $("#bulkBar");
    if (!bar) return;
    const n = selectedIds().length;
    bar.hidden = n === 0;
    if (n) $("#bulkCount").textContent = `${n} selected`;
    const sa = $("#selAll"), all = $$("#jList .row-sel");
    if (sa) sa.checked = all.length > 0 && all.every(cb => cb.checked);
  }
  async function bulkAction(action, label) {
    const ids = selectedIds();
    if (!ids.length) return;
    if (action === "delete" && !confirm(`Delete ${ids.length} selected entr${ids.length > 1 ? "ies" : "y"}? This cannot be undone.`)) return;
    try {
      const res = await api("/api/journals/bulk", { json: { action, ids } });
      toast(`${res.done} entr${res.done === 1 ? "y" : "ies"} ${label}` + (res.errors.length ? ` — ${res.errors.length} skipped` : ""));
      if (res.errors.length) res.errors.slice(0, 4).forEach(m => toast(m, true));
      await load();
    } catch (e) { toast(e.message, true); }
  }
  if ($("#bulkDraft")) $("#bulkDraft").onclick = () => bulkAction("draft", "set to draft");
  if ($("#bulkDelete")) $("#bulkDelete").onclick = () => bulkAction("delete", "deleted");
  if ($("#bulkClear")) $("#bulkClear").onclick = () => { $$("#jList .row-sel").forEach(cb => cb.checked = false); updateBulk(); };
  $("#fGo").onclick = load;
  $("#fQ").addEventListener("keydown", e => { if (e.key === "Enter") load(); });
  if ($("#newBtn")) $("#newBtn").onclick = () => journalEditor(load);
  if ($("#importBtn")) $("#importBtn").onclick = () => importModal({
    title: "Import Journal Entries", url: "/api/import/journals", templateUrl: "/api/templates/journals",
    onDone: load,
  });
  await load();
}

async function viewJournal(id, reload) {
  const j = await api("/api/journals/" + id);
  const fields = await api("/api/custom-fields?entity=journal");
  const customRows = fields.filter(f => j.custom && j.custom[f.id] != null)
    .map(f => `<div><b>${esc(f.label)}:</b> ${esc(j.custom[f.id])}</div>`).join("");
  openModal(`
    <div class="muted">${esc(fmtDate(j.date))} &middot; ${esc(j.company)} &middot; ${esc(j.reference || "")}</div>
    <p>${esc(j.description)}</p>${customRows}
    <table class="tbl mt"><thead><tr><th>Account</th><th>Project</th><th>Description</th>
      <th class="num">Debit</th><th class="num">Credit</th></tr></thead>
      <tbody>${j.lines.map(l => `<tr><td>${esc(l.account_code)} — ${esc(l.account_name)}</td>
        <td>${l.investment_name ? `<span class="inv-tag">&#9733; ${esc(l.investment_name)}</span>` : esc(l.project_code || "")}</td><td>${esc(l.description)}</td>
        <td class="num">${l.debit ? fmt(l.debit) : ""}</td><td class="num">${l.credit ? fmt(l.credit) : ""}</td></tr>`).join("")}
      <tr class="total"><td colspan="3">Total</td>
        <td class="num">${fmt(j.lines.reduce((a, l) => a + l.debit, 0))}</td>
        <td class="num">${fmt(j.lines.reduce((a, l) => a + l.credit, 0))}</td></tr></tbody></table>
    <div class="form-actions">
      ${canWrite() ? `<button class="btn" id="editBtn">&#9998; Edit Entry</button>` : ""}
      ${canWrite() && j.status === "draft" ? `<button class="btn btn-primary" id="postBtn">Post Entry</button>` : ""}
      ${canWrite() ? `<button class="btn btn-danger" id="delBtn">Delete</button>` : ""}
    </div>`, { title: `${j.entry_no} — ${j.status}` });
  if ($("#editBtn")) $("#editBtn").onclick = () => journalEditor(reload, j);
  if ($("#postBtn")) $("#postBtn").onclick = async () => {
    try { await api(`/api/journals/${id}/post`, { method: "POST" }); toast("Entry posted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
  if ($("#delBtn")) $("#delBtn").onclick = async () => {
    if (!confirm("Delete this entry?")) return;
    try { await api(`/api/journals/${id}`, { method: "DELETE" }); toast("Entry deleted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

async function journalEditor(reload, existing) {
  const cid = existing ? existing.company_id
    : (state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10));
  // Projects come from EVERY company the user can see. A project's costs are
  // often paid out of another entity's books - NX-01 belongs to SBR-NX but is
  // paid from MDA - and reports attribute a project line to the project's own
  // company, so tagging across companies is how that is recorded properly.
  const [fields, allProjects, allInvestments] = await Promise.all([
    api("/api/custom-fields?entity=journal"),
    api("/api/projects?company_id=all").catch(() => []),
    api("/api/investments?company_id=all").catch(() => []),
  ]);
  const root = openModal(`
    <div class="form-grid">
      <label>Company <select id="jeCompany" ${canWrite() ? "" : "disabled"}>${companyOptions(cid)}</select></label>
      <label>Date <input type="date" id="jeDate" value="${existing ? esc(existing.date) : new Date().toISOString().slice(0, 10)}"></label>
      <div class="je-company-note" id="jeCoNote" hidden></div>
      <label class="full">Description <input id="jeDesc" value="${existing ? esc(existing.description) : ""}" placeholder="What is this entry for?"></label>
      <label>Reference <input id="jeRef" value="${existing ? esc(existing.reference) : ""}" placeholder="invoice no, contract…"></label>
      ${fields.map(f => customFieldInput(f, existing && existing.custom ? existing.custom[f.id] || "" : "")).join("")}
    </div>
    <table class="tbl je-lines mt">
      <colgroup><col class="c-acc"><col class="c-prj"><col class="c-desc"><col class="c-amt"><col class="c-amt"><col class="c-del"></colgroup>
      <thead><tr><th>Account <span class="muted" style="font-weight:400">(this company)</span></th>
        <th>${t("Project / Investment")} <span class="muted" style="font-weight:400">(any company)</span></th>
        <th>Line description</th><th class="amt">Debit</th><th class="amt">Credit</th><th></th></tr></thead>
      <tbody id="jeLines"></tbody></table>
    <button class="btn btn-sm mt" id="addLine">+ Add line</button>
    <div class="je-balance" id="jeBalance"></div>
    <div class="form-actions">
      ${existing ? `<button class="btn btn-primary" id="saveEdit">Save Changes (stays ${existing.status})</button>`
        : `<button class="btn" id="saveDraft">Save as Draft</button>
           <button class="btn btn-primary" id="savePost">Save &amp; Post</button>`}
    </div>`, { title: existing ? `Edit ${existing.entry_no}` : "New Journal Entry", wide: true });

  const origCompany = String(cid);
  let accounts = [];
  const companyLabel = id => {
    const c = (state.me.companies || []).find(x => String(x.id) === String(id));
    return c ? `${c.code} — ${c.name}` : `company ${id}`;
  };

  function accountOpts(sel) {
    return `<option value="">—</option>` + accounts.map(a =>
      `<option value="${a.id}" data-code="${esc(a.code)}" ${String(sel) === String(a.id) ? "selected" : ""}>${esc(a.code)} ${esc(a.name)}</option>`).join("");
  }
  function projectOpts(sel) {
    // projects from every company (the entry's own first) and the Investment
    // Center's initiatives, flagged - a line carries one or the other
    return ownerOptions(allProjects, allInvestments, sel, $("#jeCompany").value);
  }

  // Switching company swaps the chart of accounts. Every line keeps its account
  // CODE and is re-pointed at the new company's account with the same code; a
  // code that does not exist there is cleared and reported, never guessed.
  async function loadCompanyData(remap) {
    const c = $("#jeCompany").value;
    if (remap) $$("#jeLines tr").forEach(tr => {
      const o = $(".je-acc", tr).selectedOptions[0];
      tr.dataset.code = o && o.value ? (o.dataset.code || "") : "";
    });
    accounts = (await api("/api/accounts?company_id=" + c)).filter(a => a.is_active);
    let lost = 0;
    $$("#jeLines tr").forEach(tr => {
      const prj = $(".je-prj", tr).value;
      if (remap) {
        const code = tr.dataset.code;
        const hit = code ? accounts.find(a => a.code === code) : null;
        if (code && !hit) lost++;
        $(".je-acc", tr).innerHTML = accountOpts(hit ? hit.id : "");
      } else {
        $(".je-acc", tr).innerHTML = accountOpts($(".je-acc", tr).value);
      }
      $(".je-prj", tr).innerHTML = projectOpts(prj);
    });
    const note = $("#jeCoNote");
    if (existing && String(c) !== origCompany) {
      note.hidden = false;
      note.textContent = `Moving this entry from ${companyLabel(origCompany)} to ${companyLabel(c)}. ` +
        `Accounts are matched by code in the new company's chart of accounts` +
        (lost ? ` — ${lost} line(s) had no matching code and were cleared; choose them before saving.`
              : " — every line found its account.") +
        " If the entry number is already used there, a new one is assigned.";
    } else {
      note.hidden = true;
    }
  }
  function addLine(line) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><select class="je-acc">${accountOpts(line ? line.account_id : "")}</select></td>
      <td><select class="je-prj">${projectOpts(ownerValue(line))}</select></td>
      <td><textarea class="je-ldesc" rows="1" placeholder="What this line is">${line ? esc(line.description) : ""}</textarea></td>
      <td><input class="je-debit amt" type="number" min="0" step="any" placeholder="0" value="${line && line.debit ? line.debit : ""}"></td>
      <td><input class="je-credit amt" type="number" min="0" step="any" placeholder="0" value="${line && line.credit ? line.credit : ""}"></td>
      <td><button class="btn btn-sm btn-ghost je-del" title="Remove line">&times;</button></td>`;
    if (line) { tr.dataset.acc0 = line.account_id || ""; tr.dataset.rv = line.receivable_id || ""; tr.dataset.pv = line.payable_id || ""; }
    $("#jeLines").appendChild(tr);
    $(".je-del", tr).onclick = () => { tr.remove(); updateBalance(); };
    $$("input", tr).forEach(i => i.addEventListener("input", updateBalance));
  }
  function updateBalance() {
    let d = 0, c = 0;
    $$("#jeLines tr").forEach(tr => {
      d += parseFloat($(".je-debit", tr).value) || 0;
      c += parseFloat($(".je-credit", tr).value) || 0;
    });
    const bal = $("#jeBalance");
    const ok = Math.abs(d - c) < 0.01 && d > 0;
    bal.className = "je-balance " + (ok ? "ok" : "bad");
    bal.textContent = `Debit ${fmt(d)}  vs  Credit ${fmt(c)}` + (ok ? " ✓ balanced" : ` (diff ${fmt(d - c)})`);
  }
  async function save(status) {
    const rows = $$("#jeLines tr");
    const missing = rows.filter(tr => !$(".je-acc", tr).value &&
      ((parseFloat($(".je-debit", tr).value) || 0) || (parseFloat($(".je-credit", tr).value) || 0)));
    if (missing.length) { toast(`${missing.length} line(s) with an amount have no account — choose one before saving`, true); return; }
    const lines = rows.map(tr => ({
      account_id: parseInt($(".je-acc", tr).value, 10) || null,
      ...ownerSplit($(".je-prj", tr).value),
      ...jeArapKeep(tr),
      description: $(".je-ldesc", tr).value,
      debit: parseFloat($(".je-debit", tr).value) || 0,
      credit: parseFloat($(".je-credit", tr).value) || 0,
    })).filter(l => l.account_id && (l.debit || l.credit));
    const custom = {};
    fields.forEach(f => { const inp = $("#cf_" + f.id, root); if (inp && inp.value) custom[f.id] = inp.value; });
    const payload = {
      company_id: parseInt($("#jeCompany").value, 10),
      date: $("#jeDate").value, description: $("#jeDesc").value,
      reference: $("#jeRef").value, status, lines, custom,
    };
    try {
      if (existing) {
        const res = await api("/api/journals/" + existing.id, { method: "PUT", json: payload });
        toast(res.moved
          ? `Entry moved to ${companyLabel(payload.company_id)}${res.renumbered ? ` and renumbered ${res.entry_no}` : ""}`
          : `Entry ${res.entry_no} updated`);
      } else {
        const res = await api("/api/journals", { json: payload });
        toast(`Entry ${res.entry_no} saved (${status})`);
      }
      closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  }
  $("#addLine").onclick = () => addLine();
  $("#jeCompany").onchange = () => loadCompanyData(true);
  if (existing) $("#saveEdit").onclick = () => save(existing.status);
  else { $("#saveDraft").onclick = () => save("draft"); $("#savePost").onclick = () => save("posted"); }
  await loadCompanyData(false);
  if (existing) existing.lines.forEach(l => addLine(l));
  else { addLine(); addLine(); }
  updateBalance();
}

function customFieldInput(f, value) {
  const id = "cf_" + f.id;
  let input;
  if (f.field_type === "select") {
    input = `<select id="${id}"><option value="">—</option>` + f.options.split(",").filter(Boolean)
      .map(o => `<option ${o.trim() === value ? "selected" : ""}>${esc(o.trim())}</option>`).join("") + "</select>";
  } else {
    const t = f.field_type === "number" ? "number" : f.field_type === "date" ? "date" : "text";
    input = `<input id="${id}" type="${t}" value="${esc(value)}">`;
  }
  return `<label>${esc(f.label)} <span class="muted" style="font-weight:400">(custom)</span>${input}</label>`;
}

/* ------------------------------------------------------------------ bank import */
// which entry source each bank-import mode books under
const BANK_SOURCE_BY_MODE = { paste: "bca_bank", csv: "bca_csv", pdf: "bca_pdf", wallet: "monit_wallet", cc: "cc_card", custom: "custom", grab: "grab_business" };

// wallet/card Excel format documentation — mirrors the Format Guide sheet in
// the downloadable template (excel_io.WALLET_TEMPLATE_COLUMNS)
const WALLET_FORMAT_DOC = [
  ["Transaction Type", "Optional", "PAYMENT · INTERNAL_TRANSFER · CARD_ADD_BALANCE · CARD_REFUND_BALANCE", "Internal types (moves between your own wallets/cards) are left unticked."],
  ["Reference ID", "Recommended", "Any unique text, e.g. WLT-2026-0001", "Duplicate detection — already-booked refs are flagged. Blank = auto fingerprint."],
  ["Status", "Optional", "SUCCESS · SETTLED · COMPLETED — anything else is skipped", "Only successful transactions import."],
  ["Category", "Optional", "FOOD_AND_BEVERAGE · TRANSPORTATION · EXPEDITION_EXPENSES · OFFICE_SUPPLIES · SOFTWARE · TELECOMMUNICATION · MISCELLANEOUS", "Suggests the expense account: OFFICE_SUPPLIES→6600, SOFTWARE/TELECOM→6300, others→6900."],
  ["Transaction Datetime", "REQUIRED", "YYYY-MM-DD HH:MM:SS or DD/MM/YYYY", "The journal entry date."],
  ["Amount", "REQUIRED", "Number — NEGATIVE = money out (spending), positive = money in", "Spending books: debit expense (5000–8000) · credit Petty Cash / Cash & Bank."],
  ["Description", "Optional", "Free text", "Journal entry description."],
  ["Account Name", "Optional", "Wallet / account label", "Shown as the source account."],
  ["Card Name", "Optional", "Card label", "Shown with the transaction."],
  ["Recipient Holder Name", "Optional", "Counterparty name", "Merged into the description."],
  ["Notes", "Optional", "Free text", "Merged into the description."],
];

function walletFormatGuide() {
  openModal(`
    <p class="muted" style="margin-top:-4px">Column <b>names</b> must match exactly; column <b>order</b> doesn't matter
      (lookup is by header name) and extra columns are ignored. The downloadable template contains these columns
      plus example rows and this guide as a second sheet.</p>
    <div style="max-height:46vh;overflow:auto"><table class="tbl">
      <thead><tr><th>Column</th><th>Required</th><th>Format / accepted values</th><th>How it is used</th></tr></thead>
      <tbody>${WALLET_FORMAT_DOC.map(r => `<tr>
        <td><b>${esc(r[0])}</b></td><td>${r[1] === "REQUIRED" ? `<span class="pill bad">REQUIRED</span>` : esc(r[1])}</td>
        <td>${esc(r[2])}</td><td class="muted">${esc(r[3])}</td></tr>`).join("")}
      </tbody></table></div>
    <h3 style="margin-top:14px">${t("Booking rules")}</h3>
    <ul class="muted" style="margin:6px 0 0 18px;line-height:1.7">
      <li>Money <b>OUT</b> (negative Amount): <b>debit</b> the expense account you pick (5000–8000 only) · <b>credit</b> the Petty Cash / Cash &amp; Bank account.</li>
      <li>Money <b>IN</b> (positive Amount): debit Petty Cash / Cash &amp; Bank · credit the account you pick.</li>
      <li>Internal transaction types are detected as own-wallet moves and left unticked.</li>
      <li>Rows whose Status is not SUCCESS / SETTLED / COMPLETED are skipped.</li>
      <li>Re-uploading the same file is safe — booked rows (same Reference ID) are flagged as duplicates.</li>
    </ul>
    <div class="form-actions"><a class="btn btn-primary" href="/api/bank/wallet-template">&#x2913; ${t("Download Excel template")}</a></div>`,
    { title: t("Wallet / Card Excel — Format guide") });
}

async function pageBank(el) {
  if (!canWrite()) {
    el.innerHTML = `<div class="card"><div class="empty">Account Parsing requires the Admin or Accountant role.</div></div>`;
    return;
  }
  // Account Parsing always opens on the main company (MDA): that is where the
  // bank, wallet, card and Grab statements are booked
  const cid = state.me.main_company_id || (state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10));
  el.innerHTML = `
    <div class="page-head"><h2>${t("Account Parsing")}</h2>
      <div class="page-actions"><label class="muted">Company <select id="bkCompany">${companyOptions(cid)}</select></label></div>
    </div>
    <div class="card">
      <h3>1. Choose import method</h3>
      <div class="tabs" id="bkModes" style="margin-bottom:12px">
        <button data-m="paste" class="active">Paste receipt(s)</button>
        <button data-m="csv">CSV file — mutasi rekening</button>
        <button data-m="pdf">PDF e-statement (BCA)</button>
        <button data-m="wallet">Wallet / Card Excel (petty cash)</button>
        <button data-m="grab">GRAB BUSINESS INPUT</button>
        <button data-m="cc">CC Card statement (credit card)</button>
        <button data-m="custom">Custom format (import/export)</button>
      </div>
      <div id="bkPasteBox">
        <p class="muted" style="margin-top:-2px">Copy one or more transfer confirmations from KlikBCA / myBCA and paste them below.
        The amount is read from <b>Jumlah Transfer</b> or <b>Nominal</b> (same thing), and each transfer is identified by its
        <b>No Referensi</b> (reference number). Multiple receipts in one paste are fine — each new “Tanggal” starts a new transaction.</p>
        <textarea id="bkText" rows="9" style="width:100%;font-family:Consolas,monospace;font-size:12.5px"
          placeholder="Tanggal&#9;:&#9;11/06/2026&#10;Jam&#9;:&#9;10:14:01&#10;Jenis Transaksi&#9;:&#9;TRANSFER KE BCA VIRTUAL ACCOUNT&#10;…&#10;Jumlah Transfer&#9;:&#9;Rp 1,970,100.00&#10;No Referensi&#9;:&#9;26061104327247&#10;Status&#9;:&#9;Berhasil"></textarea>
        <div class="form-actions" style="justify-content:flex-start">
          <button class="btn btn-primary" id="bkParse">Parse receipts</button>
          <span class="muted" id="bkParseInfo"></span>
        </div>
      </div>
      <div id="bkCsvBox" hidden>
        <p class="muted" style="margin-top:-2px">Upload the <b>CSV file exported from the bank</b> (BCA “Informasi Rekening — Mutasi Rekening”:
        Tanggal Transaksi, Keterangan, Cabang, Jumlah CR/DB, Saldo). Money <b>in (CR)</b> is booked as debit bank / credit the account you choose;
        money <b>out (DB)</b> as debit the account / credit bank. Re-uploading the same file is safe — already-booked rows are flagged as duplicates.</p>
        <div class="filters">
          <label>CSV file <input type="file" id="bkCsvFile" accept=".csv,.txt"></label>
          <button class="btn btn-primary" id="bkCsvParse">Upload &amp; parse</button>
          <span class="muted" id="bkCsvInfo"></span>
        </div>
      </div>
      <div id="bkPdfBox" hidden>
        <p class="muted" style="margin-top:-2px">Upload the <b>BCA e-statement PDF</b> (REKENING GIRO / Laporan Mutasi Rekening — the monthly
        e-statement). Every transaction row is read with its date, amount and CR/DB direction; the year comes from the statement’s PERIODE.
        Then assign each row to an account below, exactly like the other modes. Already-booked rows are flagged as duplicates on re-upload.</p>
        <div class="filters">
          <label>PDF file <input type="file" id="bkPdfFile" accept=".pdf"></label>
          <button class="btn btn-primary" id="bkPdfParse">Upload &amp; parse</button>
          <span class="muted" id="bkPdfInfo"></span>
        </div>
      </div>
      <div id="bkWalletBox" hidden>
        <p class="muted" style="margin-top:-2px">Upload the <b>wallet / card transaction Excel</b> (Transaction Type, Reference ID, Amount,
        Category, Description…). Spending (negative amounts) is <b>deducted from the Petty Cash account</b> you pick below —
        credit Petty Cash, debit the cost account (suggested from the Category). Internal top-ups / transfers between your own
        wallets are detected and left <b>unticked</b>. Re-uploading the same file is safe — booked rows (by Reference ID) are flagged duplicates.</p>
        <div class="filters">
          <label>Excel file <input type="file" id="bkWalletFile" accept=".xlsx,.xlsm"></label>
          <button class="btn btn-primary" id="bkWalletParse">Upload &amp; parse</button>
          <span class="muted" id="bkWalletInfo"></span>
        </div>
        <div class="filters" style="margin-top:6px">
          <a class="btn btn-sm" id="bkWalletTpl" href="/api/bank/wallet-template">&#x2913; ${t("Download Excel template")}</a>
          <button class="btn btn-sm" id="bkWalletGuide">&#x25A4; ${t("Format guide")}</button>
          <span class="muted">${t("The template has the exact columns plus a Format Guide sheet.")}</span>
        </div>
      </div>
      <div id="bkGrabBox" hidden>
        <p class="muted" style="margin-top:-2px">${t("Upload the Grab for Business CSV reports — Express, Transport and Food. You can pick all three at once.")}
        ${t("Each booking becomes one entry: the date, the employee's name with the type of transaction as the description, and the right-most total on the row (what the company pays after any refund) as the amount.")}
        ${t("Grab bills the company later, so each booking is Dr the cost account (Food to Food & Beverage, Transport and Express to Transportation) / Cr Grab Payable of the company — MDA by default. At month end, when the bill is paid: Dr Grab Payable (+ Dr Grab Admin Fee if any) / Cr the bank.")}
        ${t("Re-uploading is safe: bookings already posted are recognised by their Grab Booking ID.")}</p>
        <div class="filters">
          <label>${t("CSV file(s)")} <input type="file" id="bkGrabFile" accept=".csv,.txt" multiple></label>
          <button class="btn btn-primary" id="bkGrabParse">${t("Upload & parse")}</button>
          <span class="muted" id="bkGrabInfo"></span>
        </div>
        <div class="filters" style="margin-top:6px" id="bkGrabAcct"></div>
        <div class="card mt" id="bkGrabPay" style="background:var(--bg)"></div>
      </div>
      <div id="bkCcBox" hidden>
        <p class="muted" style="margin-top:-2px">Upload the <b>credit-card statement PDF</b> (BCA Kartu Kredit — REKENING KARTU KREDIT).
        Every <b>purchase</b> is read with its transaction date, merchant and Rupiah amount (the USD detail is kept in the description) and
        booked as an <b>expense</b>: debit the cost account you pick (5000–8000) · credit the card / cash account selected below.
        <b>Payment</b> rows (PEMBAYARAN … CR) are left <b>unticked</b> — they already appear as an outflow on your bank statement.</p>
        <div class="filters">
          <label>PDF file <input type="file" id="bkCcFile" accept=".pdf"></label>
          <button class="btn btn-primary" id="bkCcParse">Upload &amp; parse</button>
          <span class="muted" id="bkCcInfo"></span>
        </div>
      </div>
      <div id="bkCustomBox" hidden>
        <p class="muted" style="margin-top:-2px">Use a <b>custom format profile</b> to import a CSV/Excel from any other bank —
        the profile maps that bank's columns (date, description, amount, direction, balance) onto ours. <b>Export</b> a built-in
        format as a starting point, edit the column names to match your file, then <b>Import</b> it back and pick it here.</p>
        <div class="filters" style="flex-wrap:wrap;gap:10px">
          <label>Format <select id="bkFmtSel" style="min-width:220px"></select></label>
          <label>File <input type="file" id="bkFmtFile" accept=".csv,.txt,.xlsx,.xlsm"></label>
          <button class="btn btn-primary" id="bkFmtParse">Upload &amp; parse</button>
          <span class="muted" id="bkFmtInfo"></span>
        </div>
        <div class="filters" style="flex-wrap:wrap;gap:10px;margin-top:6px">
          <label>Export a template <select id="bkFmtTpl" style="min-width:180px"></select></label>
          <a class="btn btn-sm" id="bkFmtExportTpl">&#x2913; Download template JSON</a>
          <a class="btn btn-sm" id="bkFmtExportSel">&#x2913; Export selected format</a>
          <label class="btn btn-sm" style="cursor:pointer">&#x2912; Import format JSON
            <input type="file" id="bkFmtImport" accept=".json" hidden></label>
          <button class="btn btn-sm btn-danger" id="bkFmtDelete">Delete selected</button>
        </div>
      </div>
    </div>
    <div class="card mt" id="bkStage2" hidden>
      <h3>2. Assign accounts &amp; book entries</h3>
      <p class="muted" style="margin-top:-6px">Each transfer is booked as: <b>debit</b> the account you choose below (cost/expense by default) and <b>credit</b> the bank account. Duplicates (same No Referensi already booked) are unticked automatically.</p>
      <div class="filters">
        <label id="bkBankLabel">Cash / Bank account (the cash side) <select id="bkBank" style="min-width:240px"></select></label>
        <button class="btn btn-sm" id="bkSetDefault" title="Remember this cash/bank account as the default contra for imports in this database">&#9733; Set as default</button>
        <label>Book as <select id="bkStatus"><option value="draft">Draft</option><option value="posted" selected>Posted</option></select></label>
      </div>
      <div style="overflow-x:auto"><table class="tbl bk-compact" id="bkTable"></table></div>
      <div class="form-actions" style="justify-content:flex-start">
        <button class="btn btn-primary" id="bkBook">Book selected transfers</button>
        <span class="muted" id="bkBookInfo"></span>
      </div>
      <div id="bkResults" class="mt"></div>
    </div>`;

  let txs = [], accounts = [], projects = [], investments = [], mode = "paste", bankCfg = { default_cash_code: "" };

  let arapCfg = null;   // (v1.13) the company's receivable / payable accounts and their open items
  async function loadCompanyData() {
    arapCfg = await api("/api/arap/accounts?company_id=" + $("#bkCompany").value).catch(() => null);
    // accounts must belong to the import company; projects span the whole
    // database (a bank line can be tagged to any project, in any company)
    [accounts, projects, bankCfg, investments] = await Promise.all([
      api("/api/accounts?company_id=" + $("#bkCompany").value),
      api("/api/projects?company_id=all"),
      api("/api/settings/bank-config").catch(() => ({ default_cash_code: "" })),
      api("/api/investments?company_id=all").catch(() => []),
    ]);
    accounts = accounts.filter(a => a.is_active);
    // CC-card mode also lets the "cash side" be a liability (a Credit Card
    // Payable account), since the card is what you owe; other modes use 11xx
    const banks = accounts.filter(a =>
      (a.type === "asset" && a.code.startsWith("11")) ||
      (mode === "cc" && a.type === "liability"));
    // configurable default cash/bank contra account (Settings); wallet keeps
    // Petty Cash Monit, CC card defaults to 1170 (CC BCA VISA CARD)
    const cashDefault = mode === "wallet" ? "1130" : mode === "cc" ? "1170" : (bankCfg.default_cash_code || "1120");
    const has = banks.some(a => a.code === cashDefault);
    $("#bkBank").innerHTML = banks.map(a =>
      `<option value="${a.id}" ${a.code === (has ? cashDefault : "1120") ? "selected" : ""}>${esc(a.code)} ${esc(a.name)}</option>`).join("");
    if (mode === "grab") selectGrabAccount();
  }

  // Grab bookings are credited to the company's Grab Payable (a debt to Grab)
  const grabAccount = () => accounts.find(a => a.type === "liability" && String(a.name).trim().toUpperCase() === "GRAB PAYABLE");
  function selectGrabAccount() {
    const ga = grabAccount();
    if (ga) {
      if (!Array.from($("#bkBank").options).some(o => o.value === String(ga.id)))
        $("#bkBank").insertAdjacentHTML("beforeend", `<option value="${ga.id}">${esc(ga.code)} ${esc(ga.name)}</option>`);
      $("#bkBank").value = String(ga.id);
    }
    const box = $("#bkGrabAcct");
    if (!box) return;
    box.innerHTML = ga
      ? `<span class="muted">${t("Credited to")} <b>${esc(ga.code)} ${esc(ga.name)}</b></span>`
      : `<span class="neg">${t("This company has no Grab Payable account yet.")}</span>
         <button class="btn btn-sm" id="bkGrabMake">+ ${t("Create Grab Payable")}</button>`;
    grabPayBox();
    if ($("#bkGrabMake")) $("#bkGrabMake").onclick = async () => {
      try {
        const r = await api("/api/bank/grab-account", { json: { company_id: parseInt($("#bkCompany").value, 10) } });
        toast(`${t("Account created")}: ${r.code} ${r.name}`);
        await loadCompanyData();
      } catch (e) { toast(e.message, true); }
    };
  }

  // the month-end Grab bill: Dr Grab Payable (+ Dr Grab Admin Fee) / Cr the bank
  async function grabPayBox() {
    const box = $("#bkGrabPay");
    if (!box) return;
    const cid = parseInt($("#bkCompany").value, 10);
    let g;
    try { g = await api(`/api/bank/grab-payable?company_id=${cid}`); } catch (e) { box.innerHTML = ""; return; }
    if (!g.account) { box.innerHTML = ""; return; }
    const banks = accounts.filter(a => a.type === "asset" && String(a.code).startsWith("11") && !String(a.code).startsWith("1170"));
    box.innerHTML = `<b>${t("Pay the Grab bill")}</b> <span class="muted">· ${t("still owed to Grab")} <b>${fmtRp(g.owed)}</b></span>
      <div class="filters mt">
        <label>${t("Date")} <input type="date" id="gpDate" value="${new Date().toISOString().slice(0, 10)}"></label>
        <label>${t("Bill amount")} <input id="gpAmt" inputmode="numeric" value="${g.owed > 0 ? fmt(g.owed) : ""}" style="width:150px;text-align:right"></label>
        <label>${t("Grab admin fee")} <input id="gpFee" inputmode="numeric" placeholder="0" style="width:120px;text-align:right"></label>
        <label>${t("Paid from")} <select id="gpBank">${banks.map(a => `<option value="${a.id}" ${a.code === "1120" ? "selected" : ""}>${esc(a.code)} ${esc(a.name)}</option>`).join("")}</select></label>
        <label>${t("Reference")} <input id="gpRef" placeholder="${t("Grab statement no.")}" style="width:160px"></label>
        <button class="btn btn-primary" id="gpBook" ${canWrite() ? "" : "disabled"}>${t("Book the payment")}</button></div>
      <p class="muted" style="font-size:12px;margin:6px 0 0">${t("Books Dr")} ${esc(g.account.code)} ${esc(g.account.name)}${g.fee_account ? ` + ${t("Dr")} ${esc(g.fee_account.code)} ${esc(g.fee_account.name)}` : ""} / ${t("Cr the bank — posted at once.")}</p>`;
    $("#gpBook").onclick = async () => {
      const num = s => parseInt(String(s || "").replace(/[^\d]/g, ""), 10) || 0;
      const amt = num($("#gpAmt").value), fee = num($("#gpFee").value);
      if (!amt) { toast(t("Enter the bill amount"), true); return; }
      if (fee && !g.fee_account) { toast(t("This company has no Grab Admin Fee account"), true); return; }
      const lines = [{ account_id: g.account.id, debit: amt, credit: 0, description: t("Grab bill paid") }];
      if (fee) lines.push({ account_id: g.fee_account.id, debit: fee, credit: 0, description: t("Grab admin fee") });
      lines.push({ account_id: parseInt($("#gpBank").value, 10), debit: 0, credit: amt + fee, description: t("Grab bill paid") });
      try {
        const r = await api("/api/journals", { json: { company_id: cid, date: $("#gpDate").value, status: "posted",
          description: t("Grab for Business bill paid"), reference: $("#gpRef").value, lines } });
        toast(`${t("Payment booked")}: ${r.entry_no}`); grabPayBox();
      } catch (e) { toast(e.message, true); }
    };
  }

  function debitOptions(sel, direction) {
    const grp = (label, list) => list.length
      ? `<optgroup label="${label}">` + list.map(a =>
          `<option value="${a.id}" ${String(sel) === String(a.id) ? "selected" : ""}>${esc(a.code)} ${esc(a.name)}</option>`).join("") + "</optgroup>"
      : "";
    // Wallet/card Excel, CC-card and custom-format parses book strictly:
    // DEBIT an expense account (5000–8000) · CREDIT the Cash & Bank / card account
    if (mode === "wallet" || mode === "custom" || mode === "cc" || mode === "grab") {
      return `<option value="">— choose account —</option>`
        + grp("Costs / Expenses (5000–8000)",
              accounts.filter(a => a.type === "expense" && /^[5-8]/.test(a.code)));
    }
    const exp = grp("Costs / Expenses", accounts.filter(a => a.type === "expense"));
    const rev = grp("Revenue", accounts.filter(a => a.type === "revenue"));
    // cash/bank (11xx) accounts are offered as a contra so an interbank / cash
    // transfer (bank ↔ bank, bank ↔ petty cash) can be booked
    const interbank = grp("Cash / Bank (interbank transfer)",
      accounts.filter(a => a.type === "asset" && a.code.startsWith("11")));
    return `<option value="">— choose account —</option>`
      + (direction === "in" ? rev + exp : exp + rev)
      + interbank
      + grp("Assets", accounts.filter(a => a.type === "asset" && !a.code.startsWith("11")))
      + grp("Liabilities", accounts.filter(a => a.type === "liability"));
  }
  function projectOpts(sel) {
    // every project (grouped by company) and every Investment Center initiative,
    // flagged, so a direct cost can be charged to an investment instead
    return ownerOptions(projects, investments, sel, $("#bkCompany").value);
  }

  const balanceCell = t => {
    if (t.balance == null) return '<span class="muted">—</span>';
    const tag = {
      ok: '<span class="pill posted" title="Running balance matches this amount — direction confirmed">&#10003; saldo</span>',
      mismatch: '<span class="pill bad" title="Running balance does not match the amount — a row may be missing or the amount is off">&#9888; gap</span>',
      start: '<span class="muted" title="First row — no earlier balance to check against">opening row</span>',
    }[t.balance_check] || "";
    return `<b>${fmt(t.balance)}</b>${tag ? "<br>" + tag : ""}`;
  };
  // a bank line booked to the receivable (payable) account names the invoice (bill)
  // it settles - the exact match on the amount is picked for you
  function bkArapSync(tr) {
    const sel = $(".bk-arap", tr), acc = parseInt($(".bk-acc", tr).value, 10);
    const kind = arapCfg && arapCfg.ar.account && acc === arapCfg.ar.account.id ? "ar"
      : arapCfg && arapCfg.ap.account && acc === arapCfg.ap.account.id ? "ap" : "";
    sel.hidden = !kind; sel.dataset.kind = kind;
    if (!kind) { sel.innerHTML = ""; return; }
    const items = arapCfg[kind].open, amt = (txs[tr.dataset.i] || {}).amount || 0;
    const exact = items.filter(i => Math.abs((i.amount - (i.paid || 0)) - amt) < 1);
    sel.innerHTML = `<option value="">— ${kind === "ar" ? t("which invoice?") : t("which bill?")} —</option>` + items.map(i =>
      `<option value="${i.id}" ${exact.length === 1 && exact[0].id === i.id ? "selected" : ""}>${esc(i.no || "#" + i.id)} · ${esc(i.party || "")} · ${t("open")} ${fmtShort(i.amount - (i.paid || 0))}</option>`).join("");
  }
  const bkArapOf = tr => {
    const sel = $(".bk-arap", tr);
    if (!sel || sel.hidden || !sel.value) return {};
    return sel.dataset.kind === "ar" ? { receivable_id: parseInt(sel.value, 10) } : { payable_id: parseInt(sel.value, 10) };
  };
  function renderTable() {
    $("#bkTable").innerHTML = `<thead><tr><th></th><th>Date</th><th>In/Out</th><th style="min-width:150px">Description</th>
      <th class="num">Amount<br><span style="font-weight:400;text-transform:none">(Jumlah / Nominal)</span></th>
      <th class="num">Balance<br><span style="font-weight:400;text-transform:none">(Saldo)</span></th>
      <th>No Referensi<br><span style="font-weight:400;text-transform:none">(Ref. No.)</span></th><th>Status</th>
      <th style="min-width:140px">Contra account<br><span style="font-weight:400;text-transform:none">(cost OUT / revenue IN)</span></th><th>${t("Project / Investment")} <span style="font-weight:400;text-transform:none">· ${t("invoice / bill")}</span></th></tr></thead>
      <tbody>${txs.map((t, i) => `<tr data-i="${i}" ${t.duplicate || t.internal ? 'style="opacity:.55"' : ""}>
        <td><input type="checkbox" class="bk-sel" ${t.ok && !t.duplicate && !t.internal && t.amount && t.date ? "checked" : ""}></td>
        <td>${esc(t.date ? fmtDate(t.date) : "?")}<br><span class="muted">${esc(t.time)}</span></td>
        <td><span class="pill ${t.direction === "in" ? "posted" : "draft"}">${t.direction === "in" ? "IN" : "OUT"}</span></td>
        <td><textarea class="bk-desc" rows="2" style="width:100%;min-width:140px;resize:vertical;font-family:inherit">${esc(t.description)}</textarea>
          ${t.va_number ? `<span class="muted">VA ${esc(t.va_number)}</span>` : ""}
          ${t.category ? `<span class="muted">${esc(t.category.toLowerCase().replace(/_/g, " "))}</span>` : ""}
          ${t.grab && t.note ? `<span class="muted" style="font-size:11.5px">${esc(t.note)}</span>` : ""}</td>
        <td class="num"><b>${fmt(t.amount)}</b></td>
        <td class="num">${balanceCell(t)}</td>
        <td><b style="font-size:12px">${esc(t.reference || "—")}</b></td>
        <td><span class="pill ${t.ok ? "posted" : "draft"}">${esc(t.status || "?")}</span>
          ${t.duplicate ? '<br><span class="pill inactive">already booked</span>' : ""}
          ${t.internal ? '<br><span class="pill inactive">internal</span>' : ""}</td>
        <td><select class="bk-acc">${debitOptions(t.suggested_account_id || "", t.direction)}</select></td>
        <td><select class="bk-prj">${projectOpts("")}</select><select class="bk-arap" hidden></select></td>
      </tr>`).join("")}</tbody>`;
    $$("#bkTable tbody tr").forEach(bkArapSync);
    $("#bkTable").onchange = e => { if (e.target.classList.contains("bk-acc")) bkArapSync(e.target.closest("tr")); };
  }

  $("#bkCompany").onchange = async () => { await loadCompanyData(); if (txs.length) renderTable(); };
  $$("#bkModes button").forEach(b => b.onclick = async () => {
    $$("#bkModes button").forEach(x => x.classList.toggle("active", x === b));
    const was = mode;
    mode = b.dataset.m;
    // Grab bills PT MORES DATA ANALITIK - the Grab import starts on MDA
    if (mode === "grab" && was !== "grab") {
      const mda = state.me.companies.find(c => c.code === "MDA");
      if (mda && $("#bkCompany").value !== String(mda.id)) {
        $("#bkCompany").value = String(mda.id);
        await loadCompanyData();
        if (txs.length) renderTable();
      }
    }
    $("#bkGrabBox").hidden = mode !== "grab";
    $("#bkPasteBox").hidden = mode !== "paste";
    $("#bkCsvBox").hidden = mode !== "csv";
    $("#bkPdfBox").hidden = mode !== "pdf";
    $("#bkWalletBox").hidden = mode !== "wallet";
    $("#bkCcBox").hidden = mode !== "cc";
    $("#bkCustomBox").hidden = mode !== "custom";
    if (mode === "custom") loadFormats();
    // CC mode widens the cash-side dropdown to include liability (card) accounts,
    // so rebuild the options for the current mode
    const banks = accounts.filter(a =>
      (a.type === "asset" && a.code.startsWith("11")) ||
      (mode === "cc" && a.type === "liability"));
    $("#bkBank").innerHTML = banks.map(a =>
      `<option value="${a.id}">${esc(a.code)} ${esc(a.name)}</option>`).join("");
    // default the cash side: Petty Cash Monit for wallet, CC BCA VISA CARD for
    // credit card, else the configured default cash/bank account (falls back to 1120)
    const wantCode = mode === "wallet" ? "1130" : mode === "cc" ? "1170" : (bankCfg.default_cash_code || "1120");
    let opt = Array.from($("#bkBank").options).find(o => o.textContent.trim().startsWith(wantCode + " "));
    if (!opt && mode !== "wallet") opt = Array.from($("#bkBank").options).find(o => o.textContent.trim().startsWith("1120 "));
    if (opt) $("#bkBank").value = opt.value;
    if (mode === "grab") selectGrabAccount();
    $("#bkBankLabel").firstChild.textContent = mode === "wallet"
      ? "Petty Cash account (deducted from this) "
      : mode === "cc" ? "Credit card / cash account (credited) "
      : mode === "grab" ? t("Grab Payable (credited) ") + " "
      : "Cash / Bank account (the cash side) ";
  });
  $("#bkSetDefault").onclick = async () => {
    const sel = $("#bkBank").selectedOptions[0];
    if (!sel) return;
    const code = sel.textContent.trim().split(" ")[0];
    try {
      await api("/api/settings/bank-config", { json: { default_cash_code: code } });
      bankCfg.default_cash_code = code;
      toast(`Default cash/bank account set to ${code} for this database`);
    } catch (e) { toast(e.message, true); }
  };
  const showParsed = (res, infoEl) => {
    txs = res.transactions;
    const dups = txs.filter(t => t.duplicate).length;
    infoEl.textContent = `${txs.length} transaction(s) found` +
      (dups ? ` (${dups} already booked)` : "") +
      (res.meta && res.meta["no. rekening"] ? ` — account ${res.meta["no. rekening"]} ${res.meta["nama"] || ""} ${res.meta["periode"] || ""}` : "") +
      (res.meta && res.meta.statement_date ? ` — card ${res.meta.customer || ""} · statement ${fmtDate(res.meta.statement_date)}` : "") +
      (res.meta && res.meta.files ? " — " + res.meta.files.map(m => `${m.service} ${fmt(m.parsed_total)}${m.reconciled ? " ✓" : ""}`).join(" · ") : "") +
      (res.warnings.length ? ` — ${res.warnings.length} warning(s): ${fmtDatesIn(res.warnings.join("; "))}` : "");
    $("#bkStage2").hidden = txs.length === 0;
    $("#bkResults").innerHTML = "";
    renderTable();
  };
  $("#bkParse").onclick = async () => {
    const text = $("#bkText").value.trim();
    if (!text) { toast("Paste at least one receipt first", true); return; }
    try {
      const res = await api("/api/bank/parse-bca", { json: { company_id: parseInt($("#bkCompany").value, 10), text } });
      showParsed(res, $("#bkParseInfo"));
    } catch (e) { toast(e.message, true); }
  };
  const uploadParse = async (fileEl, url, infoEl) => {
    const f = fileEl.files[0];
    if (!f) { toast("Choose the file first", true); return; }
    const fd = new FormData();
    fd.append("company_id", $("#bkCompany").value);
    fd.append("file", f);
    infoEl.textContent = "Parsing…";
    try {
      const res = await api(url, { method: "POST", body: fd });
      showParsed(res, infoEl);
    } catch (e) { infoEl.textContent = ""; toast(e.message, true); }
  };
  $("#bkCsvParse").onclick = () => uploadParse($("#bkCsvFile"), "/api/bank/parse-csv", $("#bkCsvInfo"));
  $("#bkPdfParse").onclick = () => uploadParse($("#bkPdfFile"), "/api/bank/parse-pdf", $("#bkPdfInfo"));
  $("#bkWalletParse").onclick = () => uploadParse($("#bkWalletFile"), "/api/bank/parse-wallet", $("#bkWalletInfo"));
  $("#bkCcParse").onclick = () => uploadParse($("#bkCcFile"), "/api/bank/parse-cc", $("#bkCcInfo"));
  $("#bkGrabParse").onclick = async () => {
    const files = Array.from($("#bkGrabFile").files || []);
    if (!files.length) { toast(t("Choose the Grab CSV file(s) first"), true); return; }
    const fd = new FormData();
    fd.append("company_id", $("#bkCompany").value);
    files.forEach(f => fd.append("file", f));
    $("#bkGrabInfo").textContent = t("Parsing…");
    try {
      const res = await api("/api/bank/parse-grab", { method: "POST", body: fd });
      showParsed(res, $("#bkGrabInfo"));
      selectGrabAccount();
    } catch (e) { $("#bkGrabInfo").textContent = ""; toast(e.message, true); }
  };
  $("#bkWalletGuide").onclick = walletFormatGuide;

  // ---- custom format profiles (import / export) ----
  let fmtLoaded = false;
  async function loadFormats() {
    let data;
    try { data = await api("/api/bank/formats"); } catch (e) { toast(e.message, true); return; }
    fmtLoaded = true;
    $("#bkFmtSel").innerHTML = data.profiles.length
      ? data.profiles.map(p => `<option value="${p.id}">${esc(p.name)} (${esc(p.format_type)})</option>`).join("")
      : `<option value="">— no custom formats yet — import one below —</option>`;
    $("#bkFmtTpl").innerHTML = data.templates.map(tp =>
      `<option value="${esc(tp.key)}">${esc(tp.name)}</option>`).join("");
    const selId = () => $("#bkFmtSel").value;
    $("#bkFmtExportTpl").href = `/api/bank/formats/export?template=${encodeURIComponent($("#bkFmtTpl").value || "")}`;
    $("#bkFmtTpl").onchange = () => { $("#bkFmtExportTpl").href = `/api/bank/formats/export?template=${encodeURIComponent($("#bkFmtTpl").value)}`; };
    const syncExportSel = () => { $("#bkFmtExportSel").href = selId() ? `/api/bank/formats/export?id=${selId()}` : "#"; };
    $("#bkFmtSel").onchange = syncExportSel; syncExportSel();
  }
  $("#bkFmtParse").onclick = async () => {
    const f = $("#bkFmtFile").files[0];
    const fid = $("#bkFmtSel").value;
    if (!fid) { toast("Pick a custom format (import one first)", true); return; }
    if (!f) { toast("Choose the file to parse", true); return; }
    const fd = new FormData();
    fd.append("company_id", $("#bkCompany").value);
    fd.append("format_id", fid);
    fd.append("file", f);
    $("#bkFmtInfo").textContent = "Parsing…";
    try { showParsed(await api("/api/bank/parse-custom", { method: "POST", body: fd }), $("#bkFmtInfo")); }
    catch (e) { $("#bkFmtInfo").textContent = ""; toast(e.message, true); }
  };
  $("#bkFmtImport").onchange = async () => {
    const f = $("#bkFmtImport").files[0];
    if (!f) return;
    try {
      const profile = JSON.parse(await f.text());
      const r = await api("/api/bank/formats", { json: profile });
      toast(`Format "${r.name}" imported`);
      await loadFormats();
      const opt = Array.from($("#bkFmtSel").options).find(o => o.value == r.id);
      if (opt) $("#bkFmtSel").value = r.id;
      $("#bkFmtSel").dispatchEvent(new Event("change"));
    } catch (e) { toast("Import failed: " + e.message, true); }
    $("#bkFmtImport").value = "";
  };
  $("#bkFmtDelete").onclick = async () => {
    const fid = $("#bkFmtSel").value;
    if (!fid) { toast("No custom format selected", true); return; }
    if (!confirm("Delete this custom format profile?")) return;
    try { await api("/api/bank/formats/" + fid, { method: "DELETE" }); toast("Format deleted"); await loadFormats(); }
    catch (e) { toast(e.message, true); }
  };
  $("#bkBook").onclick = async () => {
    const bankAcc = parseInt($("#bkBank").value, 10);
    const status = $("#bkStatus").value;
    const rows = $$("#bkTable tbody tr").filter(tr => $(".bk-sel", tr).checked);
    if (!rows.length) { toast("No transfers selected", true); return; }
    const missing = rows.filter(tr => !$(".bk-acc", tr).value);
    if (missing.length) { toast(`${missing.length} selected transfer(s) have no debit account chosen`, true); return; }
    const selfTransfer = rows.filter(tr => parseInt($(".bk-acc", tr).value, 10) === bankAcc);
    if (selfTransfer.length) { toast(`${selfTransfer.length} selected transfer(s) use the same account for both sides — pick a different contra account`, true); return; }
    $("#bkBook").disabled = true;
    let okCount = 0; const results = [];
    for (const tr of rows) {
      const t = txs[tr.dataset.i];
      const contra = {
        account_id: parseInt($(".bk-acc", tr).value, 10),
        ...ownerSplit($(".bk-prj", tr).value),
        ...bkArapOf(tr),
        description: t.tx_type || "transaction",
      };
      const bankLine = { account_id: bankAcc, description: (mode === "wallet" ? "Petty cash — ref " : mode === "cc" ? "Credit card — ref " : mode === "grab" ? "Grab — " : "Bank — ref ") + t.reference };
      // A credit-card PURCHASE books DEBIT the expense account · CREDIT the card
      // account (1170) — the expense side is the debit, the card is the credit.
      const lines = t.direction === "in"
        ? [Object.assign({}, bankLine, { debit: t.amount, credit: 0 }),
           Object.assign({}, contra, { debit: 0, credit: t.amount })]
        : [Object.assign({}, contra, { debit: t.amount, credit: 0 }),
           Object.assign({}, bankLine, { debit: 0, credit: t.amount })];
      try {
        const res = await api("/api/journals", { json: {
          company_id: parseInt($("#bkCompany").value, 10),
          date: t.date, description: $(".bk-desc", tr).value,
          reference: t.reference, status, lines,
          source: BANK_SOURCE_BY_MODE[mode] || "bca_bank",
          grab: mode === "grab" && t.grab ? t.grab : undefined,
        }});
        okCount++;
        results.push(`<li class="pos">✓ ${esc(t.reference || fmtDate(t.date))} — booked as <b>${esc(res.entry_no)}</b> (${status})</li>`);
        $(".bk-sel", tr).checked = false;
        tr.style.opacity = ".5";
      } catch (e) {
        results.push(`<li class="neg">✗ ${esc(t.reference || fmtDate(t.date))} — ${esc(e.message)}</li>`);
      }
    }
    $("#bkBook").disabled = false;
    $("#bkBookInfo").textContent = `${okCount}/${rows.length} booked`;
    $("#bkResults").innerHTML = `<ul style="margin:0;padding-left:18px">${results.join("")}</ul>`;
    if (okCount) toast(`${okCount} bank transfer(s) booked`);
  };
  await loadCompanyData();
}

/* ------------------------------------------------------------ expense breakdown */
// The devil in the detail: Petty Cash Monit and Grab for Business, the two
// places where money leaves in many small pieces. Every figure is a posted
// ledger line; the Grab import adds who took the ride and where it went.
const GRAB_COLOR = { Express: "#c87a08", Transport: "#00a2b6", Food: "#1f9d57", Other: "#9aa6b1" };
const EX_PAGE = 50;          // rows per page in the Every movement / Every transaction tables

// Page numbers under a long table: first, last, and two either side of the
// current page, with an ellipsis for the gaps. onPage(n) redraws the table.
function exPager(box, total, page, onPage) {
  const pages = Math.max(1, Math.ceil(total / EX_PAGE));
  if (total <= EX_PAGE) { box.innerHTML = ""; return; }
  const want = new Set([1, pages]);
  for (let p = page - 2; p <= page + 2; p++) if (p >= 1 && p <= pages) want.add(p);
  const nums = [...want].sort((a, b) => a - b);
  let html = `<button class="ex-pg" data-p="${page - 1}" ${page <= 1 ? "disabled" : ""}>&lsaquo; ${t("Prev")}</button>`;
  nums.forEach((p, i) => {
    if (i && p - nums[i - 1] > 1) html += `<span class="ex-pg-gap">…</span>`;
    html += `<button class="ex-pg ${p === page ? "active" : ""}" data-p="${p}">${p}</button>`;
  });
  html += `<button class="ex-pg" data-p="${page + 1}" ${page >= pages ? "disabled" : ""}>${t("Next")} &rsaquo;</button>`;
  html += `<span class="muted ex-pg-info">${t("Showing")} ${fmt((page - 1) * EX_PAGE + 1)}–${fmt(Math.min(total, page * EX_PAGE))} ${t("of")} ${fmt(total)} · ${t("page")} ${page} / ${pages}</span>`;
  box.innerHTML = html;
  box.querySelectorAll(".ex-pg[data-p]").forEach(b => b.onclick = () => {
    const p = parseInt(b.dataset.p, 10);
    if (p >= 1 && p <= pages && p !== page) onPage(p);
  });
}

function exDonutItems(list, labelOf, valueOf, n = 7) {
  const sorted = list.filter(x => valueOf(x) > 0).sort((a, b) => valueOf(b) - valueOf(a));
  const top = sorted.slice(0, n).map((x, i) => ({ label: labelOf(x), value: valueOf(x), color: PALETTE[i % PALETTE.length] }));
  const rest = sorted.slice(n).reduce((a, x) => a + valueOf(x), 0);
  if (rest > 0) top.push({ label: t("Everything else"), value: rest, color: "#c9d1d9" });
  return top;
}

function exShareTable(list, total, emptyMsg) {
  if (!list.length) return `<div class="empty">${emptyMsg}</div>`;
  return `<table class="tbl"><thead><tr><th>${t("Account")}</th><th class="num">#</th><th class="num">${t("Amount")}</th><th style="width:34%">${t("Share")}</th></tr></thead>
    <tbody>${list.map(r => { const pct = total ? r.amount / total * 100 : 0; return `<tr>
      <td><b>${esc(r.code || "")}</b> ${esc(r.name || "")}</td><td class="num muted">${r.count}</td>
      <td class="num">${fmt(r.amount)}</td>
      <td><div class="ex-bar"><span style="width:${Math.min(100, pct).toFixed(1)}%"></span></div><span class="muted" style="font-size:11px">${pct.toFixed(1)}%</span></td></tr>`; }).join("")}</tbody></table>`;
}

async function pageExpenses(el) {
  if (state.exMonth == null) state.exMonth = "";
  if (!state.exGrabBy) state.exGrabBy = "service";
  const qs = `${scopeQS()}${state.exMonth ? "&month=" + state.exMonth : ""}`;
  el.innerHTML = `
    <div class="page-head"><h2>${t("Jakarta Cost Office")} <span class="muted" style="font-size:13px;font-weight:500">· ${t("Devil in Detail — Petty Cash Monit, Grab Business Input & the corporate credit card")}</span></h2>
      <div class="page-actions">
        <label class="muted">${t("Period")} <select id="exMonth">
          <option value="">${t("Whole year")} ${state.year}</option>
          ${MONTH_NAMES.map((m, i) => `<option value="${i + 1}" ${String(state.exMonth) === String(i + 1) ? "selected" : ""}>${t(m)} ${state.year}</option>`).join("")}
        </select></label>
      </div></div>
    <div id="exBody"><div class="card"><div class="empty">${t("Reading the ledger…")}</div></div></div>`;
  const root = $("#exBody");
  $("#exMonth").onchange = e => { state.exMonth = e.target.value; pageExpenses(el); };
  let d;
  try { d = await api("/api/expense-detail?" + qs); }
  catch (e) { root.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  if (!document.body.contains(root)) return;
  $("#scopeBadge").textContent = d.scope;
  const P = d.petty, G = d.grab, C = d.card, O = d.opex;
  const multi = (P.accounts.length + G.accounts.length) > 1 || state.companyId === "all";
  const period = state.exMonth ? `${t(MONTH_NAMES[state.exMonth - 1])} ${d.year}` : `${d.year}`;
  const used = (a, b) => b ? Math.round(100 * a / b) : null;
  const ou = used(O.actual, O.budget), oo = used(O.office_actual, O.office_budget);

  root.innerHTML = `
    <div class="card jco-total">
      <div class="jco-total-head"><div><div class="kpi-label">${t("Total MORES cost · operating expenses (6000)")} · ${period}</div>
          <div class="jco-big">${fmtRp(O.actual)}</div>
          <div class="muted">${t("Budget")} ${fmtRp(O.budget)}${ou == null ? "" : ` · <span class="${ou > 100 ? "neg" : "pos"}">${ou}% ${t("used")}</span>`}</div></div>
        <div class="office-total"><span><b>${t("Office cost")}</b> <span class="muted">(${t("rent · utilities · admin")})</span></span>
          <span>${t("Realization")} <b>${fmtShortRp(O.office_actual)}</b> · ${t("Budget")} <b>${fmtShortRp(O.office_budget)}</b>
          ${oo == null ? "" : `· <span class="${oo > 100 ? "neg" : "pos"}">${oo}% ${t("used")}</span>`}</span></div></div>
      <div class="jco-total-body">
        ${chartPie(exDonutItems(O.rows, r => `${r.code} ${r.name}`, r => r.actual, 7), { label: t("Operating cost") })}
        <div class="pf-scroll" style="max-height:300px"><table class="tbl"><thead><tr><th>${t("Account")}</th><th class="num">${t("Realization")}</th>
          <th class="num">${t("Budget")}</th><th class="num">${t("Used")}</th></tr></thead>
          <tbody>${O.rows.map(r => { const u = used(r.actual, r.budget); return `<tr><td><a href="#" class="opex-code" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.code)} ${esc(r.name)}</a></td>
            <td class="num">${fmt(r.actual)}</td><td class="num muted">${fmt(r.budget)}</td>
            <td class="num ${u != null && u > 100 ? "neg" : ""}">${u == null ? "—" : u + "%"}</td></tr>`; }).join("")
            || `<tr><td colspan="4" class="empty">${t("No operating expenses")}</td></tr>`}</tbody></table></div>
      </div>
    </div>

    <div class="jco-three mt">
      <div class="card"><h3>${t("Petty Cash Monit usage")} <span class="muted" style="font-weight:500">· ${period}</span></h3>
        <div class="jco-sum"><b>${fmtShortRp(P.out_total)}</b> <span class="muted">${t("spent")} · ${t("topped up")} ${fmtShortRp(P.in_total)} · ${t("balance")} ${fmtShortRp(P.closing)}</span></div>
        ${P.accounts.length ? chartPie(exDonutItems(P.usage, x => `${x.code} ${x.name}`, x => x.amount), { label: t("Spent") })
          : `<div class="empty">${t("No Petty Cash Monit account (1130) in this scope.")}</div>`}
      </div>
      <div class="card"><h3>${t("Grab Business Input usage")} <span class="muted" style="font-weight:500">· ${period}</span></h3>
        <div class="jco-sum"><b>${fmtShortRp(G.total)}</b> <span class="muted">${G.count} ${t("rides, deliveries & orders")} · ${t("still owed")} ${fmtShortRp(-Math.min(0, G.closing))}</span></div>
        <div class="seg-group" id="exGrabBy" style="margin:0 0 8px">
          ${[["service", t("By type")], ["person", t("By person")], ["account", t("By account")]].map(([k, l]) =>
            `<button class="seg ${state.exGrabBy === k ? "active" : ""}" data-k="${k}">${l}</button>`).join("")}</div>
        <div id="exGrabDonut"></div>
      </div>
      <div class="card"><h3>${t("Corporate credit card")} <span class="muted" style="font-weight:500">· ${period}</span></h3>
        <div class="jco-sum"><b>${fmtShortRp(C.out_total)}</b> <span class="muted">${t("charged")} · ${t("paid off")} ${fmtShortRp(C.in_total)} · ${t("balance")} ${fmtShortRp(C.closing)}</span></div>
        ${C.accounts.length ? chartPie(exDonutItems(C.usage, x => `${x.code} ${x.name}`, x => x.amount), { label: t("Charged") })
          : `<div class="empty">${t("No corporate credit card account (1170) in this scope.")}</div>`}
        ${C.accounts.length ? `<p class="muted" style="font-size:11.5px;margin:8px 0 0">${C.accounts.map(a => `${esc(a.company_code)} ${esc(a.code)} ${esc(a.name)}`).join(" · ")}</p>` : ""}
      </div>
    </div>

    <div class="card mt"><h3>${t("Petty Cash Monit — money in and out")}</h3>
      ${P.accounts.length ? `<p class="muted" style="margin-top:-6px;font-size:12px">${P.accounts.map(a => `${esc(a.company_code)} ${esc(a.code)} ${esc(a.name)}`).join(" · ")}</p>` : ""}
      <div class="ex-kpis">
        ${exTile(t("Opening balance"), P.opening, `${t("on")} ${fmtDate(P.start)}`)}
        ${exTile(t("Money in (top-ups)"), P.in_total, `${P.sources.reduce((a, s) => a + s.count, 0)} ${t("movements")}`, "pos")}
        ${exTile(t("Money out (spent)"), P.out_total, `${P.usage.reduce((a, s) => a + s.count, 0)} ${t("movements")}`, "neg")}
        ${exTile(t("Closing balance"), P.closing, `${t("on")} ${fmtDate(P.end)}`, P.closing < 0 ? "neg" : "")}
      </div>
      ${state.exMonth ? "" : `<div class="mt">${chartBars(P.months.map(m => t(MONTH_NAMES[parseInt(m.month.slice(5), 10) - 1])), [
        { name: t("In"), color: "#1f9d57", values: P.months.map(m => m.in) },
        { name: t("Out"), color: "#bd362f", values: P.months.map(m => -m.out) },
      ], { height: 210 })}</div>`}
      <div class="ex-two mt">
        <div><h4 class="ex-h4">${t("Where the money went (out)")}</h4>${exShareTable(P.usage, P.out_total, t("Nothing spent in this period."))}</div>
        <div><h4 class="ex-h4">${t("Where it came from (in)")}</h4>${exShareTable(P.sources, P.in_total, t("No top-ups in this period."))}</div>
      </div>
      <h4 class="ex-h4 mt">${t("Every movement")}</h4>
      <div class="filters" style="flex-wrap:wrap;gap:8px">
        <div class="seg-group" id="exPcDir">${[["", t("All")], ["in", t("In")], ["out", t("Out")]].map(([k, l]) =>
          `<button class="seg ${k === "" ? "active" : ""}" data-k="${k}">${l}</button>`).join("")}</div>
        <select id="exPcAcc"><option value="">${t("Every account")}</option>${[...P.usage, ...P.sources].filter((x, i, arr) => arr.findIndex(y => y.code === x.code) === i)
          .map(x => `<option value="${esc(x.code)}">${esc(x.code)} ${esc(x.name)}</option>`).join("")}</select>
        <input id="exPcQ" placeholder="${t("Search description or entry no.")}" style="min-width:220px">
        <span class="muted" id="exPcCount"></span>
      </div>
      <div class="pf-scroll"><table class="tbl ex-tbl"><thead><tr><th>${t("Date")}</th><th>${t("Entry")}</th><th>${t("Description")}</th>
        ${multi ? `<th>${t("Company")}</th>` : ""}<th>${t("Account")}</th><th>${t("Project")}</th>
        <th class="num">${t("In")}</th><th class="num">${t("Out")}</th><th class="num">${t("Balance")}</th></tr></thead>
        <tbody id="exPcRows"></tbody></table></div>
      <div class="ex-pager" id="exPcPager"></div>
    </div>

    <div class="card mt"><h3>${t("Grab Business Input — per person and per trip")}</h3>
      ${G.accounts.length ? `<p class="muted" style="margin-top:-6px;font-size:12px">${G.accounts.map(a => `${esc(a.company_code)} ${esc(a.code)} ${esc(a.name)}`).join(" · ")}</p>` : ""}
      <div class="ex-kpis">
        ${exTile(t("Grab spending"), G.total, `${G.count} ${t("rides, deliveries & orders")}`, "neg")}
        ${exTile(t("People"), null, G.people ? `${t("average")} ${fmtRp(G.total / G.people)} ${t("each")}` : "", "", String(G.people))}
        ${exTile(t("Average per transaction"), G.average, "")}
        ${exTile(t("Still owed to Grab"), -Math.min(0, G.closing), G.accounts.length ? `${t("billed")} ${fmt(G.billed)} · ${t("settled")} ${fmt(G.settled)}` : t("no Grab Payable account"), G.closing < 0 ? "neg" : "")}
      </div>
      ${G.count ? `
      <h4 class="ex-h4 mt">${t("Per person")}</h4>
      <div class="pf-scroll"><table class="tbl ex-tbl"><thead><tr><th>${t("Person")}</th><th>${t("Group")}</th>
        ${["Express", "Transport", "Food"].map(s => `<th class="num"><span class="dot" style="background:${GRAB_COLOR[s]}"></span> ${t(s)}</th>`).join("")}
        <th class="num">#</th><th class="num">${t("Total")}</th></tr></thead>
        <tbody>${G.by_person.map(p => `<tr class="ex-person" data-p="${esc(p.employee)}" style="cursor:pointer" title="${t("Show this person's trips")}">
          <td><b>${esc(p.employee)}</b></td><td class="muted">${esc(p.group || "")}</td>
          ${["Express", "Transport", "Food"].map(s => { const v = (p.services[s] || {}); return `<td class="num">${v.amount ? fmt(v.amount) + ` <span class="muted">(${v.count})</span>` : "—"}</td>`; }).join("")}
          <td class="num muted">${p.count}</td><td class="num"><b>${fmt(p.total)}</b></td></tr>`).join("")}
          <tr class="total"><td colspan="2"><b>${t("TOTAL")}</b></td>
          ${["Express", "Transport", "Food"].map(s => { const v = G.by_service.find(x => x.service === s) || {}; return `<td class="num"><b>${fmt(v.amount || 0)}</b></td>`; }).join("")}
          <td class="num"><b>${G.count}</b></td><td class="num"><b>${fmt(G.total)}</b></td></tr></tbody></table></div>
      <h4 class="ex-h4 mt">${t("Every transaction")}</h4>
      <div class="filters" style="flex-wrap:wrap;gap:8px">
        <div class="seg-group" id="exGrSvc">${[["", t("All")], ["Express", t("Express")], ["Transport", t("Transport")], ["Food", t("Food")]].map(([k, l]) =>
          `<button class="seg ${k === "" ? "active" : ""}" data-k="${k}">${l}</button>`).join("")}</div>
        <select id="exGrPerson"><option value="">${t("Everyone")}</option>${G.by_person.map(p => `<option value="${esc(p.employee)}">${esc(p.employee)}</option>`).join("")}</select>
        <input id="exGrQ" placeholder="${t("Search place, merchant, cost code…")}" style="min-width:220px">
        <span class="muted" id="exGrCount"></span>
      </div>
      <div class="pf-scroll"><table class="tbl ex-tbl"><thead><tr><th>${t("Date")}</th><th>${t("Person")}</th><th>${t("Type")}</th>
        <th>${t("Service")}</th><th style="min-width:220px">${t("Route / merchant")}</th><th>${t("Cost code")}</th><th>${t("Booking ID")}</th>
        <th>${t("Account")}</th><th class="num">${t("Amount")}</th><th>${t("Entry")}</th></tr></thead>
        <tbody id="exGrRows"></tbody></table></div>
      <div class="ex-pager" id="exGrPager"></div>`
      : `<div class="empty mt">${t("No Grab bookings in this period. Import the Grab for Business CSVs in Account Parsing → GRAB BUSINESS INPUT.")}</div>`}
    </div>`;

  // ---- Grab donut (type / person / account) ----
  const grabDonut = () => {
    const by = state.exGrabBy;
    const items = by === "service"
      ? G.by_service.filter(s => s.amount > 0).map(s => ({ label: `${t(s.service)} (${s.count})`, value: s.amount, color: GRAB_COLOR[s.service] || GRAB_COLOR.Other }))
      : by === "person" ? exDonutItems(G.by_person, p => p.employee, p => p.total)
      : exDonutItems(G.by_account, a => `${a.code} ${a.name}`, a => a.amount);
    $("#exGrabDonut").innerHTML = items.length ? chartPie(items, { label: t("Grab") }) : `<div class="empty">${t("No Grab bookings in this period.")}</div>`;
  };
  $$("#exGrabBy .seg").forEach(b => b.onclick = () => {
    state.exGrabBy = b.dataset.k;
    $$("#exGrabBy .seg").forEach(x => x.classList.toggle("active", x === b));
    grabDonut();
  });
  grabDonut();

  // ---- petty cash movements ----
  let pcDir = "", pcPage = 1;
  const pcRows = () => {
    const q = ($("#exPcQ").value || "").toLowerCase(), acc = $("#exPcAcc").value;
    const list = P.rows.filter(r => (!pcDir || r.direction === pcDir)
      && (!acc || r.counter.some(c => c.code === acc))
      && (!q || `${r.description} ${r.entry_no} ${r.reference}`.toLowerCase().includes(q))).slice().reverse();
    $("#exPcCount").textContent = `${list.length} ${t("movements")}` + (list.length ? ` · ${t("in")} ${fmt(list.reduce((a, r) => a + r.in, 0))} · ${t("out")} ${fmt(list.reduce((a, r) => a + r.out, 0))}` : "");
    const pcPages = Math.max(1, Math.ceil(list.length / EX_PAGE));
    if (pcPage > pcPages) pcPage = pcPages;
    $("#exPcRows").innerHTML = list.slice((pcPage - 1) * EX_PAGE, pcPage * EX_PAGE).map(r => `<tr data-id="${r.entry_id}" class="ex-open">
      <td>${fmtDate(r.date)}</td><td><b style="font-size:12px">${esc(r.entry_no)}</b></td>
      <td>${esc(r.description)}</td>${multi ? `<td>${esc(r.company_code)}</td>` : ""}
      <td>${r.counter.map(c => `<span title="${esc(c.name)}">${esc(c.code || "—")}</span> <span class="muted">${esc(c.name)}</span>`).join("<br>")}</td>
      <td class="muted">${esc(r.projects.join(", "))}</td>
      <td class="num pos">${r.in ? fmt(r.in) : ""}</td><td class="num neg">${r.out ? fmt(r.out) : ""}</td>
      <td class="num">${fmt(r.balance)}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">${t("Nothing matches.")}</td></tr>`;
    exPager($("#exPcPager"), list.length, pcPage, p => { pcPage = p; pcRows();
      $("#exPcDir").scrollIntoView({ behavior: "smooth", block: "start" }); });
    $$("#exPcRows .ex-open").forEach(tr => tr.onclick = () => viewJournal(parseInt(tr.dataset.id, 10), () => pageExpenses(el)));
  };
  $$("#exBody .opex-code").forEach(a => a.onclick = e => { e.preventDefault(); accountMonthlyModal(a.dataset.code, a.dataset.name); });
  $$("#exPcDir .seg").forEach(b => b.onclick = () => {
    pcDir = b.dataset.k; pcPage = 1;
    $$("#exPcDir .seg").forEach(x => x.classList.toggle("active", x === b)); pcRows();
  });
  $("#exPcAcc").onchange = () => { pcPage = 1; pcRows(); };
  $("#exPcQ").oninput = () => { pcPage = 1; pcRows(); };
  pcRows();

  // ---- grab trips ----
  if (!G.count) return;
  let grSvc = "", grPage = 1;
  const grRows = () => {
    const q = ($("#exGrQ").value || "").toLowerCase(), who = $("#exGrPerson").value;
    const list = G.trips.filter(r => (!grSvc || r.service === grSvc) && (!who || r.employee === who)
      && (!q || `${r.pickup} ${r.dropoff} ${r.merchant} ${r.items} ${r.cost_code} ${r.trip_description} ${r.booking_id} ${r.employee}`.toLowerCase().includes(q))).slice().reverse();
    $("#exGrCount").textContent = `${list.length} ${t("transactions")} · ${fmtRp(list.reduce((a, r) => a + r.amount, 0))}`;
    const grPages = Math.max(1, Math.ceil(list.length / EX_PAGE));
    if (grPage > grPages) grPage = grPages;
    $("#exGrRows").innerHTML = list.slice((grPage - 1) * EX_PAGE, grPage * EX_PAGE).map(r => {
      const route = r.service === "Food"
        ? `<b>${esc(r.merchant)}</b>${r.items ? `<br><span class="muted" style="font-size:11.5px">${esc(r.items)}</span>` : ""}`
        : `${esc(r.pickup || "?")} &rarr; ${esc(r.dropoff || "?")}`;
      return `<tr data-id="${r.entry_id}" class="ex-open">
        <td>${fmtDate(r.date)}<br><span class="muted">${esc(r.time || "")}</span></td>
        <td><b>${esc(r.employee)}</b><br><span class="muted">${esc(r.employee_group || "")}</span></td>
        <td><span class="ex-chip" style="background:${GRAB_COLOR[r.service] || GRAB_COLOR.Other}">${esc(t(r.service))}</span></td>
        <td class="muted">${esc(r.service_type || "")}</td><td>${route}</td>
        <td>${esc(r.cost_code || "")}${r.trip_description ? `<br><span class="muted">${esc(r.trip_description)}</span>` : ""}</td>
        <td style="font-size:11.5px">${esc(r.booking_id || "")}</td>
        <td><span title="${esc(r.account_name)}">${esc(r.account_code)}</span>${r.project_code ? `<br><span class="muted">${esc(r.project_code)}</span>` : ""}</td>
        <td class="num"><b>${fmt(r.amount)}</b></td><td style="font-size:12px">${esc(r.entry_no)}</td></tr>`;
    }).join("") || `<tr><td colspan="10" class="empty">${t("Nothing matches.")}</td></tr>`;
    exPager($("#exGrPager"), list.length, grPage, p => { grPage = p; grRows();
      $("#exGrSvc").scrollIntoView({ behavior: "smooth", block: "start" }); });
    $$("#exGrRows .ex-open").forEach(tr => tr.onclick = () => viewJournal(parseInt(tr.dataset.id, 10), () => pageExpenses(el)));
  };
  $$("#exGrSvc .seg").forEach(b => b.onclick = () => {
    grSvc = b.dataset.k; grPage = 1;
    $$("#exGrSvc .seg").forEach(x => x.classList.toggle("active", x === b)); grRows();
  });
  $("#exGrPerson").onchange = () => { grPage = 1; grRows(); };
  $("#exGrQ").oninput = () => { grPage = 1; grRows(); };
  $$("#exBody .ex-person").forEach(tr => tr.onclick = () => {
    $("#exGrPerson").value = tr.dataset.p; grPage = 1; grRows();
    $("#exGrPerson").scrollIntoView({ behavior: "smooth", block: "center" });
  });
  grRows();
}

function exTile(label, value, sub, cls, text) {
  return `<div class="kpi ex-kpi"><div class="kpi-label">${label}</div>
    <div class="kpi-value ${cls || ""}" ${value != null ? `title="${fmtRp(value)}"` : ""}>${text != null ? esc(text) : fmtShortRp(value)}</div>
    ${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;
}

/* ------------------------------------------------------------ receivables (AR aging) */
// (v1.12b) a receivable or payable can carry a return on top of its base:
// interest (% a year over the term from its date to its due date, or a flat %)
// or profit sharing (% of a profit base). Mirrors reports.return_terms.
const RET_TYPES = [["", "None"], ["interest", "Interest"], ["profit_share", "Profit sharing"]];
function retCalc(amount, type, rate, basis, base, start, due) {
  if (!type || !rate) return { extra: 0, days: null };
  if (type === "interest") {
    if (basis === "flat") return { extra: round2(amount * rate / 100), days: null };
    let days = 365;
    if (start && due) days = Math.max(0, Math.round((new Date(due) - new Date(start)) / 86400000));
    return { extra: round2(amount * rate / 100 * days / 365), days };
  }
  return { extra: round2((base == null || base === "" ? amount : base) * rate / 100), days: null };
}
function retLabel(it) {
  const r = it.ret || {};
  if (!r.type) return "";
  return r.type === "interest" ? `${t("Interest")} ${String(r.rate).replace(".", ",")}%${r.basis === "annual" ? " " + t("a year") : " " + t("flat")}`
    : `${t("Profit sharing")} ${String(r.rate).replace(".", ",")}%`;
}
function retFields(r) {
  const x = (r && r.ret) || {};
  return `<div class="full ret-box">
    <div class="ret-h">${t("Interest / profit sharing")} <span class="muted">· ${t("what is repaid on top of the base amount")}</span></div>
    <div class="ret-grid">
      <label>${t("Scheme")} <select id="retType">${RET_TYPES.map(([k, l]) => `<option value="${k}" ${(x.type || "") === k ? "selected" : ""}>${t(l)}</option>`).join("")}</select></label>
      <label data-for="interest profit_share">${t("Rate")} (%) <input id="retRate" type="number" min="0" max="100" step="0.01" value="${x.rate || ""}"></label>
      <label data-for="interest">${t("Interest is")} <select id="retBasis">
        <option value="annual" ${x.basis !== "flat" ? "selected" : ""}>${t("% a year, over the term")}</option>
        <option value="flat" ${x.basis === "flat" ? "selected" : ""}>${t("a flat %, once")}</option></select></label>
      <label data-for="profit_share">${t("Profit base (Rp)")} <input id="retBase" inputmode="numeric" value="${x.base != null && x.type === "profit_share" ? fmt(x.base) : ""}"
        placeholder="${t("blank = the base amount")}"></label>
    </div>
    <div class="ret-sum" id="retSum"></div></div>`;
}
function retWire(root, amountId, startId, dueId, paidId) {
  const num = id => parseInt((($("#" + id, root) || {}).value || "0").replace(/[^\d-]/g, ""), 10) || 0;
  const upd = () => {
    const type = $("#retType", root).value;
    root.querySelectorAll(".ret-box [data-for]").forEach(e => e.style.display = e.dataset.for.split(" ").includes(type) ? "" : "none");
    const amount = num(amountId), baseRaw = $("#retBase", root).value.trim();
    const c = retCalc(amount, type, parseFloat($("#retRate", root).value) || 0, $("#retBasis", root).value,
      baseRaw === "" ? null : num("retBase"), $("#" + startId, root).value, $("#" + dueId, root).value);
    const total = amount + c.extra, paid = num(paidId);
    $("#retSum", root).innerHTML = type ? `${t("Base")} <b>${fmt(amount)}</b> + ${type === "interest" ? t("interest") : t("profit share")}
      <b>${fmt(c.extra)}</b>${c.days != null ? ` <span class="muted">(${c.days} ${t("days")})</span>` : ""} = ${t("Total to repay")} <b>${fmt(total)}</b>
      <span class="muted">· ${t("outstanding")} ${fmt(Math.max(0, total - paid))}</span>` : `<span class="muted">${t("No scheme — only the base amount is repaid.")}</span>`;
  };
  ["retType", "retRate", "retBasis", "retBase", amountId, startId, dueId, paidId].forEach(id => {
    const e = $("#" + id, root); if (e) { e.addEventListener("input", upd); e.addEventListener("change", upd); }
  });
  upd();
  return () => {
    const type = $("#retType", root).value, baseRaw = $("#retBase", root).value.trim();
    return { ret_type: type, ret_rate: parseFloat($("#retRate", root).value) || 0, ret_basis: $("#retBasis", root).value,
      ret_base: type === "profit_share" && baseRaw !== "" ? num("retBase") : null };
  };
}

async function pageReceivables(el) {
  const today = new Date().toISOString().slice(0, 10);
  if (!state.arAsOf) state.arAsOf = today;
  const cid = state.companyId === "all" ? "all" : parseInt(state.companyId, 10);
  el.innerHTML = `
    <div class="page-head"><h2>${t("Receivables")} — ${t("AR Aging (Piutang)")}</h2>
      <div class="page-actions">
        <div class="seg-group" id="arTabs"><button class="seg ${state.arTab !== "harmony" ? "active" : ""}" data-t="aging">${t("Aging")}</button>
          <button class="seg ${state.arTab === "harmony" ? "active" : ""}" data-t="harmony">${t("Harmonization")}</button></div>
        <label class="muted">${t("Company")} <select id="arCompany">${companyOptions(cid, { includeAll: true })}</select></label>
        <label class="muted">${t("As of")} <input type="date" id="arAsOf" value="${state.arAsOf}"></label>
        <a class="btn btn-sm" id="arExp">&#x2913; ${t("Export Excel")}</a>
        ${canWrite() ? `<button class="btn btn-sm btn-primary" id="arNew">+ ${t("Add Invoice")}</button>` : ""}
      </div></div>
    <div id="arBody"><div class="empty">Loading…</div></div>`;
  const scopeFor = () => $("#arCompany").value;
  const load = async () => {
    state.arAsOf = $("#arAsOf").value || today;
    const qs = `company_id=${scopeFor()}&as_of=${state.arAsOf}`;
    $("#arExp").href = `/api/export/receivables?${qs}`;
    if (state.arTab === "harmony") return arapHarmony($("#arBody"), "ar", scopeFor(), state.arAsOf);
    const d = await api(`/api/receivables?${qs}`);
    $("#scopeBadge").textContent = d.scope;
    const consol = scopeFor() === "all";
    const bcell = (it, b) => it.bucket === b ? `<b>${fmt(it.outstanding)}</b>` : `<span class="muted">-</span>`;
    const rows = d.items.map((it, i) => `<tr>
      <td>${i + 1}</td>
      ${consol ? `<td>${esc(it.company_code)}</td>` : ""}
      <td class="w"><b>${esc(it.client)}</b></td>
      <td class="w">${esc(it.invoice_no)}</td>
      <td class="muted">${esc(fmtDate(it.invoice_date))}</td>
      <td>${esc(fmtDate(it.due_date))}</td>
      <td class="num">${fmt(it.amount)}</td>
      <td class="num ret-c">${it.extra ? `<span title="${esc(retLabel(it))}">+${fmt(it.extra)}</span><div class="ret-l">${esc(retLabel(it))}</div>` : `<span class="muted">-</span>`}</td>
      <td class="num">${it.extra ? `<b>${fmt(it.total_repay)}</b>` : fmt(it.total_repay)}</td>
      <td class="num">${fmt(it.outstanding)}</td>
      <td class="num">${bcell(it, "not_due")}</td>
      <td class="num">${bcell(it, "d1_30")}</td>
      <td class="num">${bcell(it, "d31_60")}</td>
      <td class="num">${bcell(it, "d61_90")}</td>
      <td class="num ${it.bucket === "d90" ? "neg" : ""}">${bcell(it, "d90")}</td>
      <td class="num">${it.days_overdue == null ? "-" : it.days_overdue}</td>
      <td><span class="pill ${AR_STATUS_PILL[it.status] || "inactive"}">${esc(t(it.status_label))}</span></td>
      ${canWrite() ? `<td><button class="btn btn-sm" data-edit="${it.id}">Edit</button></td>` : ""}
    </tr>`).join("") || `<tr><td colspan="${16 + (consol ? 1 : 0) + (canWrite() ? 1 : 0)}" class="empty">No invoices yet — add one to start tracking AR aging.</td></tr>`;
    const totalRow = `<tr class="total"><td colspan="${consol ? 6 : 5}">${t("TOTAL")}</td>
      <td class="num">${fmt(d.total_amount)}</td><td class="num">${d.total_extra ? "+" + fmt(d.total_extra) : "-"}</td>
      <td class="num">${fmt(d.total_repay)}</td>
      <td class="num">${fmt(d.total_outstanding)}</td>
      <td class="num">${fmt(d.buckets.not_due)}</td><td class="num">${fmt(d.buckets.d1_30)}</td>
      <td class="num">${fmt(d.buckets.d31_60)}</td><td class="num">${fmt(d.buckets.d61_90)}</td>
      <td class="num">${fmt(d.buckets.d90)}</td><td colspan="${canWrite() ? 3 : 2}"></td></tr>`;
    $("#arBody").innerHTML = `
      <div class="card"><div style="overflow-x:auto"><table class="tbl ar-tbl">
        <thead><tr><th>No</th>${consol ? "<th>Co.</th>" : ""}<th>${t("Client")}</th><th>${t("Invoice")}</th>
          <th>${t("Invoice Date")}</th><th>${t("Due Date")}</th><th class="num">${t("Base")}</th><th class="num" title="${t("Interest or profit share on top of the base")}">${t("+ Interest / PS")}</th>
          <th class="num">${t("Total to repay")}</th><th class="num">${t("Outstanding")}</th>
          <th class="num">${t("Not Due")}</th><th class="num">1–30</th><th class="num">31–60</th><th class="num">61–90</th><th class="num">&gt;90</th>
          <th class="num">${t("Days Late")}</th><th>${t("Status")}</th>${canWrite() ? "<th></th>" : ""}</tr></thead>
        <tbody>${rows}${totalRow}</tbody></table></div>
        <p class="muted mt">${t("Total to repay = base + interest or profit share (set per invoice/bill in Edit). Outstanding = total to repay − paid. Status and aging are computed from the As-of date vs each Due Date.")}</p>
      </div>
      <div class="grid two-col mt">
        <div class="card"><h3>${t("Aging Summary")}</h3>
          <table class="tbl"><thead><tr><th>${t("Bucket")}</th><th class="num">${t("Amount")}</th><th class="num">%</th><th style="width:34%"></th></tr></thead>
            <tbody>${d.summary.map(s => `<tr>
              <td>${esc(t(s.label))}</td><td class="num">${fmt(s.amount)}</td><td class="num">${s.pct}%</td>
              <td><div class="bar"><span style="width:${Math.min(100, s.pct)}%;background:${AR_BUCKET_COLOR[s.bucket]}"></span></div></td></tr>`).join("")}
              <tr class="total"><td>${t("TOTAL OUTSTANDING")}</td><td class="num">${fmt(d.total_outstanding)}</td><td colspan="2"></td></tr>
            </tbody></table>
        </div>
        <div class="card"><h3>${t("Risk")}</h3>
          <div class="grid kpis">
            <div class="kpi"><div class="kpi-label">${t("Total Outstanding")}</div><div class="kpi-value">${fmtShortRp(d.total_outstanding)}</div></div>
            <div class="kpi ${d.risky > 0 ? "red" : ""}"><div class="kpi-label">${t("Risky AR (> 90 days)")}</div><div class="kpi-value">${fmtShortRp(d.risky)}</div>
              <div class="kpi-sub">${d.total_outstanding ? Math.round(100 * d.risky / d.total_outstanding) : 0}% of outstanding</div></div>
          </div>
          <p class="muted mt">Enter only the invoice fields (client, invoice, dates, amount, paid) — buckets, days late and status are computed, just like your Excel Piutang sheet.</p>
        </div>
      </div>`;
    $$("#arBody [data-edit]").forEach(b => b.onclick = () => receivableEditor(d.items.find(x => x.id == b.dataset.edit), load));
  };
  $("#arCompany").onchange = load;
  $("#arAsOf").onchange = load;
  $$("#arTabs .seg").forEach(b => b.onclick = () => {
    state.arTab = b.dataset.t;
    $$("#arTabs .seg").forEach(x => x.classList.toggle("active", x === b));
    load();
  });
  if ($("#arNew")) $("#arNew").onclick = () => receivableEditor(null, load);
  await load();
}

function receivableEditor(r, reload) {
  const today = new Date().toISOString().slice(0, 10);
  const newCompany = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  openModal(`<div class="form-grid">
    ${r ? "" : `<label class="full">Company <select id="rvCompany">${companyOptions(newCompany)}</select></label>`}
    <label class="full">Client <input id="rvClient" value="${esc(r ? r.client : "")}" placeholder="e.g. PT Andalan Niaga"></label>
    <label>Invoice No <input id="rvInv" value="${esc(r ? r.invoice_no : "")}" placeholder="INV-2026-051"></label>
    <label>Invoice Date <input type="date" id="rvIdate" value="${esc(r ? (r.invoice_date || "") : today)}"></label>
    <label>Due Date <input type="date" id="rvDue" value="${esc(r ? (r.due_date || "") : "")}"></label>
    <label>Amount (Rp) <input id="rvAmount" inputmode="numeric" value="${r ? fmt(r.amount) : ""}"></label>
    <label>Paid / Received (Rp) <input id="rvPaid" inputmode="numeric" value="${r ? fmt(r.paid) : "0"}"></label>
    ${retFields(r)}
    <label class="full">Notes <input id="rvNotes" value="${esc(r ? r.notes : "")}"></label>
    </div><div class="form-actions">
      ${r ? `<button class="btn btn-danger" id="rvDel">Delete</button>` : ""}
      <button class="btn btn-primary" id="rvSave">Save invoice</button></div>`,
    { title: r ? "Edit receivable" : "New receivable", small: true });
  const retOf = retWire($("#modalRoot"), "rvAmount", "rvIdate", "rvDue", "rvPaid");
  const numv = id => parseInt(($("#" + id).value || "0").replace(/[^\d-]/g, ""), 10) || 0;
  $("#rvSave").onclick = async () => {
    const body = {
      client: $("#rvClient").value, invoice_no: $("#rvInv").value,
      invoice_date: $("#rvIdate").value || null, due_date: $("#rvDue").value || null,
      amount: numv("rvAmount"), paid: numv("rvPaid"), notes: $("#rvNotes").value, ...retOf(),
    };
    try {
      if (r) await api("/api/receivables/" + r.id, { method: "PUT", json: body });
      else await api("/api/receivables", { json: Object.assign(body, { company_id: parseInt($("#rvCompany").value, 10) }) });
      toast("Receivable saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#rvDel")) $("#rvDel").onclick = async () => {
    if (!confirm("Delete this invoice from AR aging?")) return;
    try { await api("/api/receivables/" + r.id, { method: "DELETE" }); toast("Deleted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

// (v1.13) Harmonization: the AR / AP module against the journal's control
// account (1200 / 2100 or the one chosen), per company.
const ARH_ST = { harmonized: ["posted", "Harmonized"], ledger_ahead: ["bad", "Journal ahead of the module"],
  not_journaled: ["draft", "Paid in the module, not in the journal"], billed_diff: ["draft", "Billed amount differs"],
  unlinked: ["inactive", "Not linked yet"] };
async function arapHarmony(box, kind, scope, asOf) {
  const isAr = kind === "ar", again = () => arapHarmony(box, kind, scope, asOf);
  let d;
  try { d = await api(`/api/arap/harmony?kind=${kind}&company_id=${scope}&as_of=${asOf}`); }
  catch (e) { box.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  $("#scopeBadge").textContent = d.scope;
  const DOC = isAr ? t("invoice") : t("bill");
  const block = b => `<div class="card mt arh">
    <div class="page-head"><h3 style="margin:0">${esc(b.company_code)} <span class="muted" style="font-weight:500">${esc(b.company_name)}</span></h3>
      <div class="page-actions"><span class="muted">${isAr ? t("Receivable account") : t("Payable account")}</span>
        ${b.account ? `<b>${esc(b.account.code)} ${esc(b.account.name)}</b> <span class="pill ${b.chosen ? "completed" : "inactive"}">${b.chosen ? t("chosen") : t("standard")}</span>`
          : `<span class="neg">${t("none - choose one")}</span>`}
        ${canWrite() ? `<button class="btn btn-sm" data-acc="${b.company_id}">${t("Change")}</button>` : ""}</div></div>
    <div class="arh-k">
      <span><small>${t("Journal balance")}${b.account ? " · " + esc(b.account.code) : ""}</small><b>${b.ledger_balance == null ? "—" : fmtShortRp(b.ledger_balance)}</b></span>
      <span><small>${isAr ? t("Receivables module · outstanding") : t("Payables module · outstanding")}</small><b>${fmtShortRp(b.module_outstanding)}</b></span>
      <span class="${b.difference != null && Math.abs(b.difference) >= 1 ? "bad" : "ok"}"><small>${t("Difference")}</small><b>${b.difference == null ? "—" : fmtShortRp(b.difference)}</b></span>
      <span><small>${t("Journal lines naming no")} ${DOC}</small><b>${b.unlinked.length}</b></span></div>
    <div class="arh-pills">${Object.entries(ARH_ST).map(([k, [c, l]]) => b.counts[k] ? `<span class="pill ${c}">${t(l)} · ${b.counts[k]}</span>` : "").join("")}</div>
    <div style="overflow-x:auto"><table class="tbl arh-tbl"><thead><tr><th>${isAr ? t("Client") : t("Vendor")}</th><th>${isAr ? t("Invoice") : t("Bill")}</th><th>${t("Due Date")}</th>
      <th class="num">${t("Total to repay")}</th><th class="num">${t("Paid · module")}</th><th class="num">${t("Settled · journal")}</th><th class="num">${t("Billed · journal")}</th><th>${t("Status")}</th><th></th></tr></thead>
      <tbody>${b.rows.map(r => `<tr class="arh-${r.status}"><td><b>${esc(r.party || "—")}</b></td><td>${esc(r.no || "#" + r.id)}</td><td class="muted">${esc(fmtDate(r.due_date))}</td>
        <td class="num">${fmt(r.total)}</td><td class="num">${fmt(r.paid)}</td>
        <td class="num ${r.status === "ledger_ahead" || r.status === "not_journaled" ? "neg" : ""}">${r.ledger_lines ? fmt(r.ledger_settled) : '<span class="muted">—</span>'}</td>
        <td class="num muted">${r.ledger_lines ? fmt(r.ledger_billed) : "—"}</td>
        <td><span class="pill ${ARH_ST[r.status][0]}">${t(ARH_ST[r.status][1])}</span></td>
        <td>${canWrite() && r.ledger_lines && (r.status === "ledger_ahead" || r.status === "not_journaled")
          ? `<button class="btn btn-sm" data-hz="${r.id}" title="${t("Set Paid to what the journal settled")}">${t("Harmonize")}</button>` : ""}</td></tr>`).join("")
        || `<tr><td colspan="9" class="empty">${isAr ? t("No invoices.") : t("No bills.")}</td></tr>`}</tbody></table></div>
    ${b.unlinked.length ? `<h4 class="arh-h">${t("Journal lines on the account that name no")} ${DOC} <span class="muted">· ${t("net")} ${fmtShortRp(b.unlinked_total)}</span></h4>
      <div class="arh-unl"><table class="tbl"><thead><tr><th>${t("Date")}</th><th>${t("Entry")}</th><th>${t("Description")}</th><th class="num">${isAr ? t("Debit") : t("Credit")}</th><th class="num">${isAr ? t("Credit") : t("Debit")}</th><th>${isAr ? t("Invoice") : t("Bill")}</th></tr></thead>
        <tbody>${b.unlinked.map(u => `<tr><td>${esc(fmtDate(u.date))}</td><td style="font-size:12px">${esc(u.entry_no)}</td><td>${esc(u.description || "")}</td>
          <td class="num">${u.billed ? fmt(u.billed) : ""}</td><td class="num">${u.settled ? fmt(u.settled) : ""}</td>
          <td>${canWrite() ? `<select data-link="${u.line_id}"><option value="">— ${isAr ? t("which invoice?") : t("which bill?")} —</option>${b.rows.map(r =>
            `<option value="${r.id}">${esc(r.no || "#" + r.id)} · ${esc(r.party || "")} · ${fmtShort(r.total)}</option>`).join("")}</select>` : '<span class="muted">—</span>'}</td></tr>`).join("")}</tbody></table></div>` : ""}
  </div>`;
  box.innerHTML = `<div class="card arh-intro"><p style="margin:0">${isAr
      ? t("Every receivable is journaled on ONE account per company. In Account Parsing, booking a bank line to that account asks which invoice it pays; that link is what is checked here: Paid in the Receivables module against what the journal settled, and the account's balance against the module's outstanding.")
      : t("Every payable is journaled on ONE account per company. In Account Parsing, booking a bank line to that account asks which bill it pays; that link is what is checked here: Paid in the Payables module against what the journal settled, and the account's balance against the module's outstanding.")}</p></div>`
    + (d.companies.length ? d.companies.map(block).join("") : `<div class="card mt"><div class="empty">${t("Nothing to compare in this scope.")}</div></div>`);
  $$("[data-acc]", box).forEach(b => b.onclick = async () => {
    const cid = b.dataset.acc;
    let o;
    try { o = await api(`/api/arap/accounts?company_id=${cid}`); } catch (e) { toast(e.message, true); return; }
    const cur = o[kind];
    const root = openModal(`<p class="muted" style="margin-top:0">${isAr
        ? t("The one account every receivable is journaled on. Bank lines booked to it ask for their invoice.")
        : t("The one account every payable is journaled on. Bank lines booked to it ask for their bill.")}</p>
      <label>${isAr ? t("Receivable account") : t("Payable account")} <select id="arhAcc">
        <option value="">${t("Standard")} (${isAr ? "1200" : "2100"})</option>
        ${cur.candidates.map(c => `<option value="${c.id}" ${cur.chosen && cur.account && cur.account.id === c.id ? "selected" : ""}>${esc(c.code)} ${esc(c.name)}</option>`).join("")}</select></label>
      <div class="form-actions"><button class="btn btn-primary" id="arhSave">${t("Save")}</button></div>`,
      { title: isAr ? t("Receivable account") : t("Payable account"), small: true });
    $("#arhSave", root).onclick = async () => {
      try { await api("/api/arap/accounts", { method: "PUT", json: { company_id: parseInt(cid, 10), kind, account_id: parseInt($("#arhAcc", root).value, 10) || null } });
        toast(t("Saved")); closeModal(); again(); }
      catch (e) { toast(e.message, true); }
    };
  });
  $$("[data-hz]", box).forEach(b => b.onclick = async () => {
    if (!confirm(t("Set Paid in the module to what the journal settled for this one?"))) return;
    try { const r = await api("/api/arap/harmonize", { json: { kind, id: parseInt(b.dataset.hz, 10) } });
      toast(`${t("Harmonized")} · ${t("paid")} ${fmt(r.paid)}`); again(); }
    catch (e) { toast(e.message, true); }
  });
  $$("[data-link]", box).forEach(s => s.onchange = async () => {
    if (!s.value) return;
    try { await api("/api/arap/link", { method: "PUT", json: { line_id: parseInt(s.dataset.link, 10), kind, item_id: parseInt(s.value, 10) } });
      toast(t("Linked")); again(); }
    catch (e) { toast(e.message, true); s.value = ""; }
  });
}
// keeps a journal line's invoice / bill when the line is edited on the same account
const jeArapKeep = tr => tr.dataset.acc0 && $(".je-acc", tr).value === tr.dataset.acc0
  ? { receivable_id: parseInt(tr.dataset.rv, 10) || null, payable_id: parseInt(tr.dataset.pv, 10) || null } : {};

/* ------------------------------------------------------------------ payables (AP aging / Hutang) */
async function pagePayables(el) {
  const today = new Date().toISOString().slice(0, 10);
  if (!state.apAsOf) state.apAsOf = today;
  const cid = state.companyId === "all" ? "all" : parseInt(state.companyId, 10);
  el.innerHTML = `
    <div class="page-head"><h2>${t("Payables")} — ${t("AP Aging (Hutang)")}</h2>
      <div class="page-actions">
        <div class="seg-group" id="apTabs"><button class="seg ${state.apTab !== "harmony" ? "active" : ""}" data-t="aging">${t("Aging")}</button>
          <button class="seg ${state.apTab === "harmony" ? "active" : ""}" data-t="harmony">${t("Harmonization")}</button></div>
        <label class="muted">${t("Company")} <select id="apCompany">${companyOptions(cid, { includeAll: true })}</select></label>
        <label class="muted">${t("As of")} <input type="date" id="apAsOf" value="${state.apAsOf}"></label>
        <a class="btn btn-sm" id="apExp">&#x2913; ${t("Export Excel")}</a>
        ${canWrite() ? `<button class="btn btn-sm btn-primary" id="apNew">+ ${t("Add Bill")}</button>` : ""}
      </div></div>
    <div id="apBody"><div class="empty">Loading…</div></div>`;
  const scopeFor = () => $("#apCompany").value;
  const load = async () => {
    state.apAsOf = $("#apAsOf").value || today;
    const qs = `company_id=${scopeFor()}&as_of=${state.apAsOf}`;
    $("#apExp").href = `/api/export/payables?${qs}`;
    if (state.apTab === "harmony") return arapHarmony($("#apBody"), "ap", scopeFor(), state.apAsOf);
    const d = await api(`/api/payables?${qs}`);
    $("#scopeBadge").textContent = d.scope;
    const consol = scopeFor() === "all";
    const bcell = (it, b) => it.bucket === b ? `<b>${fmt(it.outstanding)}</b>` : `<span class="muted">-</span>`;
    const rows = d.items.map((it, i) => `<tr>
      <td>${i + 1}</td>
      ${consol ? `<td>${esc(it.company_code)}</td>` : ""}
      <td class="w"><b>${esc(it.vendor)}</b></td>
      <td class="w">${esc(it.bill_no)}</td>
      <td class="muted">${esc(fmtDate(it.bill_date))}</td>
      <td>${esc(fmtDate(it.due_date))}</td>
      <td class="num">${fmt(it.amount)}</td>
      <td class="num ret-c">${it.extra ? `<span title="${esc(retLabel(it))}">+${fmt(it.extra)}</span><div class="ret-l">${esc(retLabel(it))}</div>` : `<span class="muted">-</span>`}</td>
      <td class="num">${it.extra ? `<b>${fmt(it.total_repay)}</b>` : fmt(it.total_repay)}</td>
      <td class="num">${fmt(it.outstanding)}</td>
      <td class="num">${bcell(it, "not_due")}</td>
      <td class="num">${bcell(it, "d1_30")}</td>
      <td class="num">${bcell(it, "d31_60")}</td>
      <td class="num">${bcell(it, "d61_90")}</td>
      <td class="num ${it.bucket === "d90" ? "neg" : ""}">${bcell(it, "d90")}</td>
      <td class="num">${it.days_overdue == null ? "-" : it.days_overdue}</td>
      <td><span class="pill ${AR_STATUS_PILL[it.status] || "inactive"}">${esc(t(it.status_label))}</span></td>
      ${canWrite() ? `<td><button class="btn btn-sm" data-edit="${it.id}">Edit</button></td>` : ""}
    </tr>`).join("") || `<tr><td colspan="${16 + (consol ? 1 : 0) + (canWrite() ? 1 : 0)}" class="empty">No bills yet — add one to start tracking AP aging.</td></tr>`;
    const totalRow = `<tr class="total"><td colspan="${consol ? 6 : 5}">${t("TOTAL")}</td>
      <td class="num">${fmt(d.total_amount)}</td><td class="num">${d.total_extra ? "+" + fmt(d.total_extra) : "-"}</td>
      <td class="num">${fmt(d.total_repay)}</td>
      <td class="num">${fmt(d.total_outstanding)}</td>
      <td class="num">${fmt(d.buckets.not_due)}</td><td class="num">${fmt(d.buckets.d1_30)}</td>
      <td class="num">${fmt(d.buckets.d31_60)}</td><td class="num">${fmt(d.buckets.d61_90)}</td>
      <td class="num">${fmt(d.buckets.d90)}</td><td colspan="${canWrite() ? 3 : 2}"></td></tr>`;
    $("#apBody").innerHTML = `
      <div class="card"><div style="overflow-x:auto"><table class="tbl ar-tbl">
        <thead><tr><th>No</th>${consol ? "<th>Co.</th>" : ""}<th>${t("Vendor")}</th><th>${t("Bill")}</th>
          <th>${t("Bill Date")}</th><th>${t("Due Date")}</th><th class="num">${t("Base")}</th><th class="num" title="${t("Interest or profit share on top of the base")}">${t("+ Interest / PS")}</th>
          <th class="num">${t("Total to repay")}</th><th class="num">${t("Outstanding")}</th>
          <th class="num">${t("Not Due")}</th><th class="num">1–30</th><th class="num">31–60</th><th class="num">61–90</th><th class="num">&gt;90</th>
          <th class="num">${t("Days Late")}</th><th>${t("Status")}</th>${canWrite() ? "<th></th>" : ""}</tr></thead>
        <tbody>${rows}${totalRow}</tbody></table></div>
        <p class="muted mt">${t("Total to repay = base + interest or profit share (set per invoice/bill in Edit). Outstanding = total to repay − paid. Status and aging are computed from the As-of date vs each Due Date.")}</p>
      </div>
      <div class="grid two-col mt">
        <div class="card"><h3>${t("Aging Summary")}</h3>
          <table class="tbl"><thead><tr><th>${t("Bucket")}</th><th class="num">${t("Amount")}</th><th class="num">%</th><th style="width:34%"></th></tr></thead>
            <tbody>${d.summary.map(s => `<tr>
              <td>${esc(t(s.label))}</td><td class="num">${fmt(s.amount)}</td><td class="num">${s.pct}%</td>
              <td><div class="bar"><span style="width:${Math.min(100, s.pct)}%;background:${AR_BUCKET_COLOR[s.bucket]}"></span></div></td></tr>`).join("")}
              <tr class="total"><td>${t("TOTAL OUTSTANDING")}</td><td class="num">${fmt(d.total_outstanding)}</td><td colspan="2"></td></tr>
            </tbody></table>
        </div>
        <div class="card"><h3>${t("Risk")}</h3>
          <div class="grid kpis">
            <div class="kpi"><div class="kpi-label">${t("Total Outstanding")}</div><div class="kpi-value">${fmtShortRp(d.total_outstanding)}</div></div>
            <div class="kpi ${d.risky > 0 ? "red" : ""}"><div class="kpi-label">${t("Overdue AP (> 90 days)")}</div><div class="kpi-value">${fmtShortRp(d.risky)}</div>
              <div class="kpi-sub">${d.total_outstanding ? Math.round(100 * d.risky / d.total_outstanding) : 0}% of outstanding</div></div>
          </div>
          <p class="muted mt">Enter only the bill fields (vendor, bill, dates, amount, paid) — buckets, days late and status are computed, mirroring the Hutang side of your Excel.</p>
        </div>
      </div>`;
    $$("#apBody [data-edit]").forEach(b => b.onclick = () => payableEditor(d.items.find(x => x.id == b.dataset.edit), load));
  };
  $("#apCompany").onchange = load;
  $("#apAsOf").onchange = load;
  $$("#apTabs .seg").forEach(b => b.onclick = () => {
    state.apTab = b.dataset.t;
    $$("#apTabs .seg").forEach(x => x.classList.toggle("active", x === b));
    load();
  });
  if ($("#apNew")) $("#apNew").onclick = () => payableEditor(null, load);
  await load();
}

function payableEditor(r, reload) {
  const today = new Date().toISOString().slice(0, 10);
  const newCompany = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  openModal(`<div class="form-grid">
    ${r ? "" : `<label class="full">Company <select id="pvCompany">${companyOptions(newCompany)}</select></label>`}
    <label class="full">Vendor <input id="pvVendor" value="${esc(r ? r.vendor : "")}" placeholder="e.g. PT Sumber Rejeki"></label>
    <label>Bill No <input id="pvBill" value="${esc(r ? r.bill_no : "")}" placeholder="BILL-2026-051"></label>
    <label>Bill Date <input type="date" id="pvBdate" value="${esc(r ? (r.bill_date || "") : today)}"></label>
    <label>Due Date <input type="date" id="pvDue" value="${esc(r ? (r.due_date || "") : "")}"></label>
    <label>Amount (Rp) <input id="pvAmount" inputmode="numeric" value="${r ? fmt(r.amount) : ""}"></label>
    <label>Paid (Rp) <input id="pvPaid" inputmode="numeric" value="${r ? fmt(r.paid) : "0"}"></label>
    ${retFields(r)}
    <label class="full">Notes <input id="pvNotes" value="${esc(r ? r.notes : "")}"></label>
    </div><div class="form-actions">
      ${r ? `<button class="btn btn-danger" id="pvDel">Delete</button>` : ""}
      <button class="btn btn-primary" id="pvSave">Save bill</button></div>`,
    { title: r ? "Edit payable" : "New payable", small: true });
  const retOf = retWire($("#modalRoot"), "pvAmount", "pvBdate", "pvDue", "pvPaid");
  const numv = id => parseInt(($("#" + id).value || "0").replace(/[^\d-]/g, ""), 10) || 0;
  $("#pvSave").onclick = async () => {
    const body = {
      vendor: $("#pvVendor").value, bill_no: $("#pvBill").value,
      bill_date: $("#pvBdate").value || null, due_date: $("#pvDue").value || null,
      amount: numv("pvAmount"), paid: numv("pvPaid"), notes: $("#pvNotes").value, ...retOf(),
    };
    try {
      if (r) await api("/api/payables/" + r.id, { method: "PUT", json: body });
      else await api("/api/payables", { json: Object.assign(body, { company_id: parseInt($("#pvCompany").value, 10) }) });
      toast("Payable saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#pvDel")) $("#pvDel").onclick = async () => {
    if (!confirm("Delete this bill from AP aging?")) return;
    try { await api("/api/payables/" + r.id, { method: "DELETE" }); toast("Deleted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ investments */
async function pageInvestments(el) {
  const rows = await api(`/api/investments?company_id=${state.companyId}`);
  const committed = rows.reduce((a, r) => a + r.committed_amount, 0);
  const invested = rows.reduce((a, r) => a + r.invested, 0);
  const benefit = rows.reduce((a, r) => a + r.benefit, 0);
  const roi = invested ? Math.round(100 * (benefit - invested) / invested) : null;

  const view = localStorage.getItem("erp.invView") || "pics";
  el.innerHTML = `
    <div class="page-head"><h2>${t("Investment Center")} <span class="muted" style="font-size:13px;font-weight:500">· ${t("long-horizon initiatives that mature into projects")}</span></h2>
      <div class="page-actions">
        <div class="seg-group" id="invView">
          <button class="seg ${view === "pics" ? "active" : ""}" data-v="pics">${t("Pictures")}</button>
          <button class="seg ${view === "list" ? "active" : ""}" data-v="list">${t("List")}</button></div>
        ${canWrite() ? `<button class="btn btn-primary" id="invNew">+ New Investment</button>` : ""}
      </div></div>
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">Initiatives</div><div class="kpi-value">${rows.length}</div>
        <div class="kpi-sub">${rows.filter(r => r.status === "active").length} active</div></div>
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value">${fmtShort(committed)}</div></div>
      <div class="kpi"><div class="kpi-label">Invested To Date</div><div class="kpi-value">${fmtShort(invested)}</div>
        <div class="kpi-sub">${committed ? Math.round(100 * invested / committed) + "% " + t("of budget") : ""}</div></div>
      <div class="kpi"><div class="kpi-label">Benefits Realized</div><div class="kpi-value">${fmtShort(benefit)}</div></div>
      <div class="kpi ${benefit - invested >= 0 ? "green" : "red"}"><div class="kpi-label">Net / ROI</div>
        <div class="kpi-value">${fmtShort(benefit - invested)}</div>
        <div class="kpi-sub">${roi == null ? "" : "ROI " + roi + "%"}</div></div>
    </div>
    ${view === "pics" && rows.length ? `<div id="invChooser"></div>` : ""}
    <div class="card" ${view === "pics" && rows.length ? "hidden" : ""}><h3>Long-horizon initiatives <span class="muted">(scholarships, partnerships, R&D — investments that mature into projects)</span></h3>
      <table class="tbl"><thead><tr><th style="width:34px" title="${t("HOT investments are pinned on the CEO Dashboard")}">&#9733;</th><th style="width:52px"></th><th>Initiative</th><th>Category</th><th>Company</th><th>Linked project</th>
        <th class="num">${t("Budget")}</th><th class="num">Invested</th><th>Progress</th>
        <th class="num">Benefits</th><th class="num">Payback</th><th>Status</th><th style="min-width:170px"></th></tr></thead>
      <tbody>${rows.map(r => {
        const prog = r.committed_amount ? Math.min(100, Math.round(100 * r.invested / r.committed_amount)) : 0;
        const payback = r.invested ? Math.round(100 * r.benefit / r.invested) : null;
        return `<tr class="${r.is_hot ? "ceo-hot" : ""}">
          <td>${canWrite() ? `<button class="ceo-star ${r.is_hot ? "on" : ""}" data-star="${r.id}" title="${r.is_hot ? t("HOT — click to unstar") : t("Star as HOT")}">${r.is_hot ? "&#9733;" : "&#9734;"}</button>`
                           : (r.is_hot ? `<span class="ceo-star on">&#9733;</span>` : "")}</td>
          <td class="ent-cell">${entThumb("investment", r.id, r.image_v, r.name, 38, artKey("investment", r))}</td>
          <td><b>${esc(r.name)}</b><br><span class="muted">${esc((r.description || "").slice(0, 70))}${(r.description || "").length > 70 ? "…" : ""}</span></td>
          <td>${INV_CATEGORIES[r.category] || r.category}</td>
          <td>${esc(r.company_code)}</td><td>${esc(r.project_code || "—")}</td>
          <td class="num">${fmt(r.committed_amount)}</td><td class="num">${fmt(r.invested)}</td>
          <td><div class="bar" title="${prog}% of committed amount used"><span style="width:${prog}%"></span></div></td>
          <td class="num">${fmt(r.benefit)}</td>
          <td class="num ${payback != null && payback >= 100 ? "pos" : ""}">${payback == null ? "-" : payback + "%"}</td>
          <td><span class="pill ${r.status}">${r.status.replace("_", " ")}</span></td>
          <td>
            <button class="btn btn-sm" data-view="${r.id}">Detail</button>
            ${canWrite() ? `<button class="btn btn-sm" data-entry="${r.id}">+ Entry</button>
            <button class="btn btn-sm" data-edit="${r.id}">Edit</button>` : ""}
          </td></tr>`;
      }).join("") || `<tr><td colspan="13" class="empty">No investments yet — add the first initiative</td></tr>`}</tbody></table>
      <p class="muted mt"><b>Outflow</b> = money put in (e.g. scholarship paid out) · <b>Benefit</b> = value gained back
      (event talks converting to engagements, projects won via the program). Payback = benefits ÷ invested.</p>
    </div>`;

  const reload = () => pageInvestments(el);
  $$("#invView .seg").forEach(b => b.onclick = () => {
    try { localStorage.setItem("erp.invView", b.dataset.v); } catch (e) { /* private window */ }
    reload();
  });
  if ($("#invChooser")) heroChooser($("#invChooser"), {
    kind: "investment", title: "Investment Center", question: t("Choose an initiative:"), goLabel: t("Open detail"),
    // HOT first, then active ones, then by size - the order the CEO Dashboard uses
    items: [...rows].sort((a, b) => (b.is_hot || 0) - (a.is_hot || 0) || (a.status !== "active") - (b.status !== "active")
      || (b.committed_amount || 0) - (a.committed_amount || 0)),
    badge: r => r.is_hot ? `<em class="hc-hot">&#9733; HOT</em>` : "",
    stage: r => ({
      eyebrow: `${esc(t(INV_CATEGORIES[r.category] || r.category))} · ${esc(r.company_code)} · ${esc(t(r.status.replace("_", " ")))}${r.is_hot ? ` · <span class="hc-hot-t">&#9733; HOT</span>` : ""}`,
      desc: r.description ? esc(r.description) : "",
      traits: invTraits(r),
      actions: `<button class="hc-btn primary" data-act="detail">${t("Detail")} &rarr;</button>
        ${canWrite() ? `<button class="hc-btn" data-act="entry">+ ${t("Entry")}</button>
        <button class="hc-btn" data-act="edit">${t("Edit")}</button>
        <button class="hc-btn ${r.is_hot ? "on" : ""}" data-act="hot">${r.is_hot ? "&#9733; " + t("HOT — click to unstar") : "&#9734; " + t("Star as HOT")}</button>` : ""}`,
    }),
    wire: (r, stage) => $$("[data-act]", stage).forEach(b => b.onclick = async () => {
      const act = b.dataset.act;
      if (act === "detail") return investmentDetail(r.id, reload);
      if (act === "entry") return investmentEntryModal(r.id, reload);
      if (act === "edit") return investmentEditor(await api("/api/investments/" + r.id), reload);
      try { await api(`/api/investments/${r.id}/hot`, { json: { is_hot: !r.is_hot } }); reload(); }
      catch (e) { toast(e.message, true); }
    }),
    open: r => investmentDetail(r.id, reload),
  });
  if ($("#invNew")) $("#invNew").onclick = () => investmentEditor(null, reload);
  $$("#content [data-view]").forEach(b => b.onclick = () => investmentDetail(b.dataset.view, reload));
  $$("#content [data-edit]").forEach(b => b.onclick = async () => {
    const inv = await api("/api/investments/" + b.dataset.edit);
    investmentEditor(inv, reload);
  });
  $$("#content [data-entry]").forEach(b => b.onclick = () => investmentEntryModal(b.dataset.entry, reload));
  $$("#content [data-star]").forEach(b => b.onclick = async () => {
    try { await api(`/api/investments/${b.dataset.star}/hot`, { json: { is_hot: !b.classList.contains("on") } }); reload(); }
    catch (e) { toast(e.message, true); }
  });
}

// what the chooser says under an initiative: budget used per budget allocated,
// whether the commitment has payment dates, payback so far and where it leads
function invTraits(r) {
  const c = r.committed_amount || 0, used = r.invested || 0, out = [];
  out.push(c
    ? { tone: used > c ? "bad" : "good", html: `${t("Budget used")}: <b>${fmtShortRp(used)}</b> ${t("of")} <b>${fmtShortRp(c)}</b> ${t("allocated")} (${Math.round(100 * used / c)}%)` }
    : { tone: "watch", html: t("No budget allocated yet — set the committed amount") });
  const unsched = round2(c - (r.scheduled || 0));
  if (c && unsched > 0.5) out.push({ tone: "bad", html: `<b>${fmtShortRp(unsched)}</b> ${t("of the commitment has no payment date — the Oracle cannot see when it leaves")}` });
  else if (c) out.push({ tone: "good", html: t("Every rupiah of the commitment has a payment date") });
  if (used) {
    const pb = Math.round(100 * (r.benefit || 0) / used);
    out.push(pb >= 100 ? { tone: "good", html: `${t("Paid back")} — ${t("benefits cover")} <b>${pb}%</b>` }
      : { tone: "info", html: `${t("Benefits so far")} <b>${fmtShortRp(r.benefit || 0)}</b> · ${t("payback")} ${pb}%` });
  }
  if (r.project_code) out.push({ tone: "info", html: `${t("Matures into project")} <b>${esc(r.project_code)}</b>` });
  out.push({ tone: "info", html: `${t("Horizon")} ${r.horizon_years} ${t("years")}${r.start_date ? ` · ${t("since")} ${fmtDate(r.start_date)}` : ""}` });
  return out;
}

async function investmentEditor(inv, reload) {
  const cid = inv ? inv.company_id : (state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10));
  const projects = await api("/api/projects?company_id=all");
  openModal(`
    ${entImageField("investment", inv || { category: Object.keys(INV_CATEGORIES)[0] })}
    <div class="form-grid">
      <label class="full">Name <input id="ivName" value="${esc(inv ? inv.name : "")}" placeholder="e.g. Scholarship Program — Future Leaders"></label>
      <label>Company <select id="ivCompany" ${inv ? "disabled" : ""}>${companyOptions(cid)}</select></label>
      <label>Category <select id="ivCat">${Object.entries(INV_CATEGORIES).map(([k, v]) =>
        `<option value="${k}" ${inv && inv.category === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label>Status <select id="ivStatus">${["active", "completed", "on_hold"].map(s =>
        `<option ${inv && inv.status === s ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label>Start date <input type="date" id="ivStart" value="${esc(inv ? inv.start_date || "" : "")}"></label>
      <label>Horizon (years) <input type="number" id="ivHorizon" min="1" max="30" value="${inv ? inv.horizon_years : 3}"></label>
      <label>${t("Budget")} (IDR) <input type="number" id="ivCommitted" step="any" value="${inv ? inv.committed_amount : ""}"></label>
      <label class="full">Linked project <select id="ivProject"><option value="">— none —</option>
        ${projects.map(p => `<option value="${p.id}" ${inv && inv.linked_project_id === p.id ? "selected" : ""}>${esc(p.company_code)} / ${esc(p.code)} ${esc(p.name)}</option>`).join("")}</select></label>
      <label class="full">Description <textarea id="ivDesc" rows="3">${esc(inv ? inv.description : "")}</textarea></label>
    </div>
    <div class="form-actions">
      ${inv && isAdmin() ? `<button class="btn btn-danger" id="ivDel">Delete</button>` : ""}
      <button class="btn btn-primary" id="ivSave">Save Investment</button></div>`,
    { title: inv ? "Edit Investment" : "New Investment" });
  const imgBox = wireEntImageField($("#modalRoot") || document, inv ? inv.name : "", () => reload());
  $("#ivSave").onclick = async () => {
    const body = {
      company_id: parseInt($("#ivCompany").value, 10), name: $("#ivName").value,
      category: $("#ivCat").value, status: $("#ivStatus").value,
      start_date: $("#ivStart").value, horizon_years: parseInt($("#ivHorizon").value, 10) || 3,
      committed_amount: parseFloat($("#ivCommitted").value) || 0,
      linked_project_id: parseInt($("#ivProject").value, 10) || null,
      description: $("#ivDesc").value,
    };
    try {
      if (inv) await api("/api/investments/" + inv.id, { method: "PUT", json: body });
      else {
        const made = await api("/api/investments", { json: body });
        if (imgBox && imgBox.pending) await entImageUpload("investment", made.id, imgBox.pending);
        if (imgBox && imgBox.pendingArt) await api(`/api/images/investment/${made.id}/art`, { method: "PUT", json: { art: imgBox.pendingArt } });
      }
      toast("Investment saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#ivDel")) $("#ivDel").onclick = async () => {
    if (!confirm("Delete this investment and all its entries?")) return;
    try { await api("/api/investments/" + inv.id, { method: "DELETE" }); toast("Investment deleted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

function investmentEntryModal(iid, reload) {
  openModal(`
    <div class="form-grid">
      <label>Type <select id="ieKind">
        <option value="outflow">Outflow — money invested</option>
        <option value="benefit">Benefit — value gained</option></select></label>
      <label>Date <input type="date" id="ieDate" value="${new Date().toISOString().slice(0, 10)}"></label>
      <label class="full">Description <input id="ieDesc" placeholder="e.g. Scholarship batch 4 / Event talk converted to project"></label>
      <label>Amount (IDR) <input type="number" id="ieAmount" step="any" min="0"></label>
    </div>
    <div class="form-actions"><button class="btn btn-primary" id="ieSave">Add Entry</button></div>`,
    { title: "New Investment Entry", small: true });
  $("#ieSave").onclick = async () => {
    try {
      await api(`/api/investments/${iid}/events`, { json: {
        kind: $("#ieKind").value, date: $("#ieDate").value,
        description: $("#ieDesc").value, amount: parseFloat($("#ieAmount").value) || 0,
      }});
      toast("Entry added"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
}

async function investmentDetail(iid, reload) {
  const [inv, comments, thr] = await Promise.all([
    api("/api/investments/" + iid + "?year=" + state.year),
    api("/api/investments/" + iid + "/comments").catch(() => []),
    api("/api/settings/thresholds").catch(() => ({ thresholds: {} })),
  ]);
  const payback = inv.invested ? Math.round(100 * inv.benefit / inv.invested) : null;
  const analysis = payback == null
    ? "No outflows recorded yet."
    : payback >= 100
      ? `<b class="pos">Paid back</b> — benefits cover ${payback}% of invested capital.`
      : `Benefits cover <b>${payback}%</b> of invested capital — payback pending over the ${inv.horizon_years}-year horizon.`;
  const BH = inv.budget_harmony || { by_year: [], checks: [] };
  const nLed = (inv.ledger_lines || []).length;
  openModal(`
    <div class="seg-group iv-tabs"><button class="seg active" data-ivt="ov">${t("Overview")}</button>
      <button class="seg" data-ivt="led">${t("Ledger details")} <span class="muted">${nLed}</span></button></div>
    <div id="ivOv">
    <div class="muted">${INV_CATEGORIES[inv.category] || inv.category} · ${esc(inv.company_code)} ·
      started ${esc(inv.start_date ? fmtDate(inv.start_date) : "?")} · horizon ${inv.horizon_years} years
      ${inv.project_code ? "· linked to " + esc(inv.project_code) : ""}</div>
    <p>${esc(inv.description)}</p>
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value">${fmtShort(inv.committed_amount)}</div></div>
      <div class="kpi"><div class="kpi-label">Invested</div><div class="kpi-value">${fmtShort(inv.invested)}</div>
        ${inv.invested_ledger ? `<div class="kpi-sub">${t("entries")} ${fmtShort(inv.invested_entered)} · ${t("ledger")} ${fmtShort(inv.invested_ledger)}</div>` : ""}</div>
      <div class="kpi"><div class="kpi-label">Benefits</div><div class="kpi-value">${fmtShort(inv.benefit)}</div></div>
      <div class="kpi ${inv.benefit - inv.invested >= 0 ? "green" : "red"}"><div class="kpi-label">Net</div>
        <div class="kpi-value">${fmtShort(inv.benefit - inv.invested)}</div></div>
    </div>
    <div class="iv-bh"><div class="iv-bh-h"><b>${t("Budget")}</b> ${fmtRp(BH.budget || 0)} · ${t("left")} <b class="${(BH.left || 0) < 0 ? "neg" : ""}">${fmtShortRp(BH.left || 0)}</b>
        <span class="muted">· ${t("the same budget the RKAP plans")} ${BH.rkap_year || ""} ${t("from")}</span></div>
      <div class="iv-bh-years">${BH.by_year.map(r => `<span class="${r.year === BH.rkap_year ? "rk" : ""}"><small>${r.year}${r.year === BH.rkap_year ? " · RKAP" : ""}</small><b>${fmtShortRp(r.amount)}</b></span>`).join("")
        || `<span class="muted">${t("Nothing scheduled yet")}</span>`}</div>
      ${BH.checks.length ? BH.checks.map(c => `<div class="warn ${c.level}"><span class="warn-ic">${c.level === "danger" ? "⚠" : "›"}</span><span>${esc(c.text)}</span></div>`).join("")
        : `<div class="iv-bh-ok">&#10003; ${t("Budget, schedule and the RKAP agree")}</div>`}</div>
    <h3 style="margin:14px 0 4px">${t("Invested per month")} ${inv.waterfall ? inv.waterfall.year : ""} <span class="muted" style="font-weight:500;font-size:13px">· ${t("waterfall up to the budget allocated")}</span></h3>
    ${inv.waterfall ? chartInvWaterfall(inv.waterfall) : ""}
    <p class="mt">${analysis}</p>
    ${invProgressCard(inv)}

    <div id="ivCommit"></div>
    <h3 style="margin-top:16px">${t("Entries")}</h3>
    <table class="tbl"><thead><tr><th>Date</th><th>Type</th><th>Description</th>
      <th class="num">Amount</th>${canWrite() ? "<th></th>" : ""}</tr></thead>
      <tbody>${inv.events.map(e => `<tr>
        <td>${esc(fmtDate(e.date))}</td>
        <td><span class="pill ${e.kind === "benefit" ? "posted" : "draft"}">${e.kind}</span></td>
        <td>${esc(e.description)}</td><td class="num">${fmt(e.amount)}</td>
        ${canWrite() ? `<td><button class="btn btn-sm btn-ghost" data-del-ev="${e.id}">&times;</button></td>` : ""}</tr>`).join("") ||
        `<tr><td colspan="5" class="empty">No entries yet</td></tr>`}</tbody></table>
    <div class="form-actions">
      ${canWrite() ? `<button class="btn btn-primary" id="ivAddEntry">+ Add Entry</button>` : ""}
    </div>

    <h3 style="margin-top:16px">${t("Discussion")}</h3>
    <div id="cmComments" style="max-height:220px;overflow:auto">${renderInvComments(comments)}</div>
    <div class="filters" style="margin-top:8px">
      <input id="cmNewComment" placeholder="${t("Add a comment for the team…")}" style="flex:1;min-width:200px">
      <button class="btn btn-primary" id="cmPostComment">${t("Post")}</button>
    </div></div>
    <div id="ivLed" hidden>
      <div class="page-head"><h3 style="margin:0">${t("Charged in the ledger")} <span class="muted" style="font-weight:500;font-size:13px">· ${t("journal lines tagged to this investment (Account Parsing or a journal)")}</span></h3>
        <div class="page-actions"><a class="btn btn-sm" href="/api/investments/${iid}/ledger.xlsx">&#x2913; ${t("Download Excel")}</a></div></div>
      ${nLed ? `<div class="pf-scroll" style="max-height:60vh"><table class="tbl"><thead><tr><th>${t("Date")}</th><th>${t("Entry")}</th><th>Co.</th>
        <th>${t("Account")}</th><th>${t("Description")}</th><th class="num">${t("Debit")}</th><th class="num">${t("Credit")}</th></tr></thead>
        <tbody>${inv.ledger_lines.map(l => `<tr><td>${fmtDate(l.date)}</td><td style="font-size:12px">${esc(l.entry_no)}</td>
          <td>${esc(l.company_code)}</td><td>${esc(l.account_code)} <span class="muted">${esc(l.account_name)}</span></td>
          <td>${esc(l.description)}</td><td class="num">${l.debit ? fmt(l.debit) : ""}</td><td class="num">${l.credit ? fmt(l.credit) : ""}</td></tr>`).join("")}
          <tr class="total"><td colspan="5">${t("TOTAL")}</td><td class="num">${fmt(inv.ledger_lines.reduce((x, l) => x + (l.debit || 0), 0))}</td>
          <td class="num">${fmt(inv.ledger_lines.reduce((x, l) => x + (l.credit || 0), 0))}</td></tr></tbody></table></div>`
        : `<div class="empty">${t("No journal line is charged to this investment yet.")}</div>`}
    </div>`, { title: inv.name });
  $$("#modalRoot .iv-tabs .seg").forEach(b => b.onclick = () => {
    $$("#modalRoot .iv-tabs .seg").forEach(x => x.classList.toggle("active", x === b));
    $("#ivOv").hidden = b.dataset.ivt !== "ov";
    $("#ivLed").hidden = b.dataset.ivt !== "led";
  });
  renderInvestmentCommitments(iid, () => investmentDetail(iid, reload));
  invWireMilestones(iid, () => investmentDetail(iid, reload));
  const numv = id => parseInt(($("#" + id).value || "0").replace(/[^\d-]/g, ""), 10) || 0;
  const postComment = async () => {
    const bodyv = $("#cmNewComment").value.trim();
    if (!bodyv) return;
    try { await api("/api/investments/" + iid + "/comments", { json: { body: bodyv } });
      $("#cmNewComment").value = "";
      $("#cmComments").innerHTML = renderInvComments(await api("/api/investments/" + iid + "/comments"));
      bindInvCommentDeletes(iid, reload);
    } catch (e) { toast(e.message, true); }
  };
  $("#cmPostComment").onclick = postComment;
  $("#cmNewComment").onkeydown = e => { if (e.key === "Enter") postComment(); };
  bindInvCommentDeletes(iid, reload);
  if ($("#ivAddEntry")) $("#ivAddEntry").onclick = () =>
    investmentEntryModal(iid, () => investmentDetail(iid, reload));
  $$("#modalRoot [data-del-ev]").forEach(b => b.onclick = async () => {
    if (!confirm("Remove this entry?")) return;
    try {
      await api("/api/investment-events/" + b.dataset.delEv, { method: "DELETE" });
      toast("Entry removed");
      investmentDetail(iid, reload);
    } catch (e) { toast(e.message, true); }
  });
}

function renderInvComments(comments) {
  if (!comments || !comments.length)
    return `<p class="muted">No comments yet — start the discussion.</p>`;
  return comments.map(c => `<div class="cm-comment" style="padding:8px 0;border-bottom:1px solid var(--border)">
    <div style="display:flex;justify-content:space-between;gap:8px">
      <b>${esc(c.author || "—")}</b>
      <span class="muted" style="font-size:11px">${esc(fmtInputStamp(c.created_at))}
        ${canWrite() ? `<a href="#" class="cm-del" data-cid="${c.id}" style="margin-left:8px">delete</a>` : ""}</span>
    </div>
    <div style="white-space:pre-wrap">${esc(c.body)}</div></div>`).join("");
}

function bindInvCommentDeletes(iid, reload) {
  $$("#cmComments .cm-del").forEach(a => a.onclick = async e => {
    e.preventDefault();
    if (!confirm("Delete this comment?")) return;
    try { await api("/api/investment-comments/" + a.dataset.cid, { method: "DELETE" });
      $("#cmComments").innerHTML = renderInvComments(await api("/api/investments/" + iid + "/comments"));
      bindInvCommentDeletes(iid, reload);
    } catch (err) { toast(err.message, true); }
  });
}

/* ------------------------------------------------------------------ budget center */
// ONE place to set the budget: company level and project level, revenue and
// expense, at WEEK grain. A month is always four weeks and W4 runs to the end of
// the month, so nothing can be budgeted into a week that does not exist.
//
// There is deliberately no separate "cash plan" any more. Two screens holding
// two versions of the same intention is how they drift apart, and the Oracle
// reads THIS table directly - what finance types here is what the forecast sees.

// W1 1-7, W2 8-14, W3 15-21, W4 22-end. The last bucket absorbs the odd days so
// a 28-day February and a 31-day March have the same four columns.
function weekRanges(year, month) {
  const last = new Date(year, month, 0).getDate();
  return [1, 2, 3, 4].map(w => ({
    week: w,
    start: (w - 1) * 7 + 1,
    end: w === 4 ? last : Math.min(w * 7, last),
  }));
}

// (v1.13) the Budget Center is where the RKAP is planned: the year after the one
// open (or the year itself, once it is the plan year) - with its harmonization
async function bcRkapBanner(box) {
  const now = new Date().getFullYear(), PY = state.year > now ? state.year : state.year + 1;
  let H;
  try { H = await api(`/api/rkap/harmony?${scopeQS()}&plan_year=${PY}`); } catch (_) { return; }
  if (!document.body.contains(box)) return;
  const off = H.rows.length - (H.counts.aligned || 0);
  box.innerHTML = `<div class="card bc-rkap"><span>&#9873; <b>RKAP ${PY}</b> ${t("is planned here - its office costs are this Budget Center's")} ${PY} ${t("budget")}.</span>
    ${off ? `<span class="pill draft">${off} ${t("not aligned with")} ${PY - 1}</span>` : `<span class="pill posted">&#10003; ${t("aligned with")} ${PY - 1}</span>`}
    ${H.investments.length ? `<span class="pill bad">${H.investments.length} ${t("investment(s) over budget")}</span>` : ""}
    <button class="btn btn-sm" id="bcRkGo">${t("Open RKAP harmonization")} &rarr;</button></div>`;
  $("#bcRkGo").onclick = () => { state.year = PY - 1; localStorage.setItem("erp.year", String(PY - 1));
    const ys = $("#yearSelect"); if (ys) ys.value = String(PY - 1);
    state.rkJump = "harmony"; location.hash = "#/rkap"; };
}

async function pageBudgets(el) {
  const cid = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  if (!state.bcView) state.bcView = "weeks";
  if (!state.bcScope) state.bcScope = "company";

  el.innerHTML = `
    <div class="page-head"><h2>${t("Budget Center")} — ${state.year}</h2>
      <div class="page-actions">
        <label class="muted">${t("Company")} <select id="bCompany">${companyOptions(cid)}</select></label>
        <button class="btn" id="bTemplate">&#x2913; ${t("Template")}</button>
        ${canWrite() ? `<button class="btn" id="bImport">&#x2912; ${t("Import Excel")}</button>` : ""}
        <button class="btn" id="bExport">&#x2913; ${t("Export Excel")}</button>
        ${canWrite() ? `<button class="btn btn-primary" id="bSave">${t("Save Budget")}</button>` : ""}
      </div></div>

    <div id="bcRkap"></div>
    <div class="tabs" id="bModes">
      <button data-m="company" class="${state.bcScope === "company" ? "active" : ""}">${t("Company level")}</button>
      <button data-m="project" class="${state.bcScope === "project" ? "active" : ""}">${t("Per project")}</button>
    </div>

    <div class="filters" id="bProjectBar" hidden>
      <label>${t("Project")} <select id="bProject" style="min-width:260px"></select></label>
      ${canWrite() ? `<button class="btn btn-sm" id="bNewProject">+ ${t("New project")}</button>` : ""}
      <button class="btn btn-sm" id="bExportAllPrj" title="${t("One workbook with every project's budget, each row carrying its project code")}">&#x2913; ${t("Export all projects")}</button>
      <span class="muted">${t("Projects belong to the selected company. The budget below is for this project only.")}</span>
    </div>

    <div class="filters bc-bar">
      <div class="seg-group" id="bView">
        <button class="seg ${state.bcView === "weeks" ? "active" : ""}" data-v="weeks">${t("Weekly (4 weeks a month)")}</button>
        <button class="seg ${state.bcView === "months" ? "active" : ""}" data-v="months">${t("Month roll-up")}</button>
      </div>
      ${canWrite() ? `<button class="btn btn-sm" id="bToW1" title="${t("Move each month's whole budget into its first week")}">${t("Monthly → Week 1")}</button>` : ""}
      <button class="btn btn-sm" id="bOracle">&#x263E; ${t("Ask the Oracle")}</button>
      <span class="muted" id="bcTotals"></span>
    </div>

    <div class="card budget-wrap"><div id="bGrid"></div>
      ${canWrite() ? `<div class="mt filters">
        <label>${t("Add account to budget")} <select id="bAddAcc" style="min-width:280px"></select></label>
        <label>${t("Remove account from budget")} <select id="bRemAcc" style="min-width:280px"></select></label>
        <span class="muted">${t("Amounts are in IDR. Certainty drives the Oracle: only 'committed' money in counts in the Bound run.")}</span></div>` : ""}
    </div>

    <div class="card mt"><h3 id="bvaTitle">${t("Budget vs Realization")} — ${state.year}</h3><div id="bvaBox"></div>
      <div class="mt"><a class="btn btn-sm" id="bvaExport">&#x2913; ${t("Export Budget vs Realization")}</a></div>
    </div>`;

  let rows = [], projectId = null, projectList = [], certainties = ["committed", "planned", "expected", "speculative"];
  const mode = () => state.bcScope;
  const company = () => $("#bCompany").value;
  const pid = () => (mode() === "project" ? projectId : null);
  const rowTotal = r => r.weeks.reduce((a, m) => a + m.reduce((x, y) => x + y, 0), 0);
  const monthTotal = (r, mi) => r.weeks[mi].reduce((x, y) => x + y, 0);

  async function refreshProjects() {
    projectList = await api("/api/projects?company_id=" + company());
    const sel = $("#bProject");
    if (!sel) return;                       // the page was left while this was in flight
    sel.innerHTML = projectList.length
      ? projectList.map(p => `<option value="${p.id}">${esc(p.code)} — ${esc(p.name)}</option>`).join("")
      : `<option value="">${t("(no projects in this company yet)")}</option>`;
    if (!projectList.find(p => String(p.id) === String(projectId)))
      projectId = projectList.length ? projectList[0].id : null;
    sel.value = projectId || "";
  }

  // Every await below can land after the user has moved to another page, and
  // writing to elements that no longer exist is how a quiet console fills up.
  // The router swaps what is INSIDE the page container, so the container itself
  // is no test - this page's own root node is.
  const pageRoot = $("#bModes");
  const gone = () => !document.body.contains(pageRoot);

  async function load() {
    if (gone()) return;
    $("#bProjectBar").hidden = mode() !== "project";
    if (mode() === "project") {
      await refreshProjects();
      if (gone()) return;
      if (!projectId) {
        rows = [];
        renderGrid();
        if ($("#bAddAcc")) $("#bAddAcc").innerHTML = "";
        if ($("#bRemAcc")) $("#bRemAcc").innerHTML = "";
        if ($("#bvaBox"))
          $("#bvaBox").innerHTML = `<div class="empty">${t("Create a project in this company to budget for it.")}</div>`;
        return;
      }
    }
    const targetPid = pid();
    const data = await api(`/api/budgets?company_id=${company()}&year=${state.year}`);
    if (gone()) return;
    certainties = data.certainties || certainties;
    rows = data.rows
      .filter(r => (mode() === "project" ? String(r.project_id) === String(targetPid) : !r.project_id))
      .map(r => ({ ...r, weeks: r.weeks || r.amounts.map(a => [a, 0, 0, 0]) }));
    renderGrid();

    const accounts = await api("/api/accounts?company_id=" + company());
    if (gone()) return;
    function rebuildDropdowns() {
      const inGrid = new Set(rows.map(r => r.account_id));
      const addSel = $("#bAddAcc");
      if (addSel) {
        addSel.innerHTML = `<option value="">— ${t("choose account to add")} —</option>` +
          accounts.filter(a => a.is_active && !inGrid.has(a.id) && (a.type === "revenue" || a.type === "expense"))
            .map(a => `<option value="${a.id}" data-code="${esc(a.code)}" data-name="${esc(a.name)}" data-type="${a.type}">${esc(a.code)} ${esc(a.name)}</option>`).join("");
        addSel.onchange = () => {
          const o = addSel.selectedOptions[0];
          if (!o || !o.value) return;
          rows.push({
            account_id: parseInt(o.value, 10), code: o.dataset.code, name: o.dataset.name,
            type: o.dataset.type, project_id: targetPid, certainty: "planned", cf_class: "",
            weeks: Array.from({ length: 12 }, () => [0, 0, 0, 0]), amounts: Array(12).fill(0),
          });
          rows.sort((a, b) => a.code.localeCompare(b.code));
          renderGrid(); rebuildDropdowns(); addSel.value = "";
        };
      }
      const remSel = $("#bRemAcc");
      if (remSel) {
        remSel.innerHTML = `<option value="">— ${t("choose account to remove")} —</option>` +
          rows.map((r, ri) => `<option value="${ri}">${esc(r.code)} ${esc(r.name)}</option>`).join("");
        remSel.onchange = async () => {
          const r = rows[remSel.value];
          remSel.value = "";
          if (r) await removeRow(r);
        };
      }
    }
    rebuildDropdowns();

    const bvaUrl = mode() === "project"
      ? `/api/reports/project-budget-vs-actual?company_id=${company()}&project_id=${targetPid}&year=${state.year}`
      : `/api/reports/budget-vs-actual?company_id=${company()}&year=${state.year}`;
    const bva = await api(bvaUrl);
    if (gone()) return;
    renderBva(bva);
    const exp = $("#bvaExport");
    if (mode() === "project") { exp.style.display = "none"; }
    else { exp.style.display = ""; exp.href = `/api/export/budget-vs-actual?company_id=${company()}&year=${state.year}`; }
    $("#bvaTitle").textContent = mode() === "project"
      ? `${t("Budget vs Realization")} — ${($("#bProject").selectedOptions[0] || {}).text || "project"} (${state.year})`
      : `${t("Budget vs Realization")} — ${state.year}`;
  }

  async function removeRow(r) {
    if (!confirm(`${t("Remove")} ${r.code} ${r.name} ${t("from the")} ${state.year} ${t("budget?")}`)) return;
    try {
      await api(`/api/budgets?company_id=${company()}&year=${state.year}&account_id=${r.account_id}&project_id=${r.project_id || ""}`,
        { method: "DELETE" });
      toast(`${r.code} ${t("removed from budget")}`);
      load();
    } catch (e) { toast(e.message, true); }
  }

  const fmtIn = n => n ? Math.round(n).toLocaleString("id-ID") : "";

  function certSelect(r, ri) {
    const opts = certainties.map(c =>
      `<option value="${c}" ${r.certainty === c ? "selected" : ""}>${esc(t(c))}</option>`).join("");
    const mixed = r.certainty === "mixed"
      ? `<option value="mixed" selected>${t("mixed")}</option>` : "";
    return canWrite()
      ? `<select class="bc-cert-in" data-ri="${ri}" title="${esc(t(CERTAINTY_HINT[r.certainty] || ""))}">${mixed}${opts}</select>`
      : `<span class="pill ${CERTAINTY_PILL[r.certainty] || "inactive"}">${esc(r.certainty)}</span>`;
  }

  function renderGrid() {
    const weekly = state.bcView === "weeks";
    const ro = canWrite() ? "" : "readonly";
    const ranges = MONTH_NAMES.map((_, mi) => weekRanges(state.year, mi + 1));

    const head = weekly
      ? `<tr><th class="bc-acc" rowspan="2">${t("Account")}</th><th rowspan="2">${t("Certainty")}</th>
           ${MONTH_NAMES.map(m => `<th class="num bc-mh" colspan="4">${m}</th>`).join("")}
           <th class="num" rowspan="2">${t("Year")}</th>${canWrite() ? `<th rowspan="2"></th>` : ""}</tr>
         <tr>${ranges.map(rg => rg.map(w =>
             `<th class="num bc-wh ${w.week === 1 ? "bc-msep" : ""}" title="${w.start}–${w.end}">W${w.week}</th>`).join("")).join("")}</tr>`
      : `<tr><th class="bc-acc">${t("Account")}</th><th>${t("Certainty")}</th>
           ${MONTH_NAMES.map(m => `<th class="num">${m}</th>`).join("")}
           <th class="num">${t("Year")}</th>${canWrite() ? "<th></th>" : ""}</tr>`;

    const section = (label, kind) => {
      const rs = rows.map((r, ri) => [r, ri]).filter(([r]) => r.type === kind);
      if (!rs.length) return "";
      const span = weekly ? 51 : 15;
      const tot = rs.reduce((a, [r]) => a + rowTotal(r), 0);
      return `<tr class="section"><td colspan="${span}"><b>${label}</b>
          <span class="muted"> · ${fmtShort(tot)}</span></td></tr>` +
        rs.map(([r, ri]) => `<tr data-ri="${ri}">
          <td class="bc-acc"><b>${esc(r.code)}</b> ${esc(r.name)}</td>
          <td>${certSelect(r, ri)}</td>
          ${weekly
            ? r.weeks.map((m, mi) => m.map((a, wi) =>
                `<td class="${wi === 0 ? "bc-msep" : ""}"><input ${ro} class="bc-in" data-mi="${mi}" data-wi="${wi}" type="text" inputmode="numeric" value="${fmtIn(a)}"></td>`).join("")).join("")
            : r.weeks.map((m, mi) => `<td class="num muted">${fmtShort(monthTotal(r, mi))}</td>`).join("")}
          <td class="num row-total">${fmtShort(rowTotal(r))}</td>
          ${canWrite() ? `<td><button class="btn btn-sm btn-ghost b-del" title="${t("Remove account from budget")}">&times;</button></td>` : ""}
        </tr>`).join("");
    };

    const body = section(t("PENDAPATAN · Revenue"), "revenue") + section(t("BEBAN · Expense"), "expense");
    $("#bGrid").innerHTML = `<div class="bc-scroll"><table class="tbl budget-grid bc-grid">
      <thead>${head}</thead>
      <tbody>${body || `<tr><td colspan="${weekly ? 51 : 15}" class="empty">${t("No budget lines yet — add accounts below or import from Excel")}</td></tr>`}</tbody>
    </table></div>`;

    const rin = rows.filter(r => r.type === "revenue").reduce((a, r) => a + rowTotal(r), 0);
    const rout = rows.filter(r => r.type === "expense").reduce((a, r) => a + rowTotal(r), 0);
    $("#bcTotals").innerHTML = `${t("Revenue")} <b class="pos">${fmtShortRp(rin)}</b> ·
      ${t("Expense")} <b class="neg">${fmtShortRp(rout)}</b> ·
      ${t("Net")} <b class="${rin - rout >= 0 ? "pos" : "neg"}">${fmtShortRp(rin - rout)}</b>`;

    $$("#bGrid .bc-in").forEach(inp => {
      const tr = () => inp.closest("tr");
      const row = () => rows[tr().dataset.ri];
      const cell = () => row().weeks[inp.dataset.mi][inp.dataset.wi];
      inp.addEventListener("focus", () => {
        const v = cell();
        inp.value = v ? String(Math.round(v)) : "";
        inp.select();
      });
      inp.addEventListener("input", () => {
        row().weeks[inp.dataset.mi][inp.dataset.wi] = Number(inp.value.replace(/[^\d]/g, "")) || 0;
        $(".row-total", tr()).textContent = fmtShort(rowTotal(row()));
      });
      inp.addEventListener("blur", () => { inp.value = fmtIn(cell()); });
    });
    $$("#bGrid .bc-cert-in").forEach(sel => sel.onchange = () => {
      rows[sel.dataset.ri].certainty = sel.value;
    });
    $$("#bGrid .b-del").forEach(btn => btn.onclick = () => removeRow(rows[btn.closest("tr").dataset.ri]));
  }

  function renderBva(bva) {
    $("#bvaBox").innerHTML = `<table class="tbl"><thead><tr><th>${t("Account")}</th><th>${t("Type")}</th>
      <th class="num">${t("Budget")}</th><th class="num">${t("Realization")}</th>
      <th class="num">${t("Variance")}</th><th class="num">${t("Used")}</th></tr></thead>
      <tbody>${bva.rows.map(r => {
        const bad = r.type === "expense" ? r.variance > 0 : r.variance < 0;
        return `<tr><td><a href="#" class="acct-pop" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.code)} ${esc(r.name)}</a></td><td>${r.type}</td>
          <td class="num">${fmt(r.budget)}</td><td class="num">${fmt(r.actual)}</td>
          <td class="num ${bad ? "neg" : "pos"}">${fmt(r.variance)}</td>
          <td class="num">${r.used_pct == null ? "-" : r.used_pct + "%"}</td></tr>`;
      }).join("") || `<tr><td colspan="6" class="empty">${t("No budget defined for")} ${state.year}</td></tr>`}</tbody></table>`;
  }

  async function save() {
    if (mode() === "project" && !projectId) { toast(t("Pick or create a project first"), true); return; }
    try {
      const res = await api("/api/budgets", { method: "PUT", json: {
        company_id: parseInt(company(), 10), year: state.year,
        rows: rows.map(r => ({
          account_id: r.account_id, project_id: r.project_id,
          certainty: r.certainty, weeks: r.weeks,
        })),
      }});
      toast(`${t("Budget saved")} (${res.cells} ${t("weekly cells")})`);
      load();
    } catch (e) { toast(e.message, true); }
  }

  $("#bCompany").onchange = () => { projectId = null; load(); };
  bcRkapBanner($("#bcRkap"));
  $$("#bModes button").forEach(b => b.onclick = () => {
    state.bcScope = b.dataset.m;
    $$("#bModes button").forEach(x => x.classList.toggle("active", x === b));
    load();
  });
  $$("#bView .seg").forEach(b => b.onclick = () => {
    state.bcView = b.dataset.v;
    $$("#bView .seg").forEach(x => x.classList.toggle("active", x === b));
    renderGrid();
  });
  $("#bProject").onchange = () => { projectId = parseInt($("#bProject").value, 10) || null; load(); };
  if ($("#bNewProject")) $("#bNewProject").onclick = () =>
    projectEditor(null, async () => { await refreshProjects(); await load(); }, parseInt(company(), 10));
  $("#bOracle").onclick = () => { location.hash = "#/oracle"; };
  if ($("#bToW1")) $("#bToW1").onclick = async () => {
    if (!confirm(t("Move every month's whole budget into its first week? Existing week 2-4 amounts are folded into week 1, not lost."))) return;
    rows.forEach(r => r.weeks.forEach((m, mi) => {
      const total = m.reduce((x, y) => x + y, 0);
      r.weeks[mi] = [total, 0, 0, 0];
    }));
    renderGrid();
    await save();
  };
  // the template knows the company (and the open project), so column B can be
  // copied from a real list instead of guessed at
  const templateUrl = () => `/api/templates/budget?year=${state.year}&company_id=${company()}`
    + (mode() === "project" && projectId ? `&project_id=${projectId}` : "");
  $("#bExport").onclick = () => {
    if (mode() === "project" && !projectId) { toast(t("Pick a project first"), true); return; }
    const pq = mode() === "project" ? `&project_id=${projectId}` : "";
    window.location = `/api/export/budget?company_id=${company()}&year=${state.year}${pq}`;
  };
  if ($("#bExportAllPrj")) $("#bExportAllPrj").onclick = () => {
    window.location = `/api/export/budget?company_id=${company()}&year=${state.year}&project_id=all`;
  };
  if ($("#bTemplate")) $("#bTemplate").onclick = () => { window.location = templateUrl(); };
  if ($("#bSave")) $("#bSave").onclick = save;
  if ($("#bImport")) $("#bImport").onclick = () => {
    const prj = mode() === "project" && projectId ? projectList.find(p => p.id === projectId) : null;
    importModal({
      title: prj ? `${t("Import Budget")} — ${prj.code}` : t("Import Budget"),
      url: "/api/import/budget", templateUrl: templateUrl(),
      extraFields: `<label>${t("Year")} <input name="year" type="number" value="${state.year}"></label>`
        + (prj ? `<label>${t("Put the rows on")} <select name="project_id">
            <option value="${prj.id}">${esc(prj.code)} — ${esc(prj.name)}</option>
            <option value="">${t("whatever each row's Project Code says")}</option>
          </select></label>` : ""),
      company: company(), onDone: load,
    });
  };
  await load();
}

/* ------------------------------------------------------------------ projects */
/* ---- sectors (project types) ------------------------------------------------ */
// A project's sector is one setting (Settings -> Project types) that Project
// Details groups by and the Money Tracker can flag. Status "completed" reads
// "done" everywhere a person sees it; the stored value does not change.
const PRJ_STATUS_LABEL = { active: "active", completed: "done", on_hold: "on hold" };
function sectorChip(name, color) {
  return name ? `<span class="sector-chip" style="--sc:${esc(color || "#9aa6b1")}">${esc(name)}</span>`
              : `<span class="sector-chip none">${t("Unassigned")}</span>`;
}
function sectorOptions(types, sel, { includeNone = true, noneLabel } = {}) {
  const list = types.filter(x => x.is_active || String(x.id) === String(sel));
  return (includeNone ? `<option value="">${esc(noneLabel || t("— unassigned —"))}</option>` : "")
    + list.map(x => `<option value="${x.id}" ${String(x.id) === String(sel) ? "selected" : ""}>${esc(x.name)}</option>`).join("");
}

async function pageProjects(el) {
  if (state.prjSector == null) state.prjSector = "";       // "" every sector, "none" unassigned, else a type id
  let view = "pics";
  try { view = localStorage.getItem("erp.prjView") || "pics"; } catch (e) { /* private window */ }
  el.innerHTML = `
    <div class="page-head"><h2>${t("Projects")} — ${t("Performance")} ${state.year}
      <span class="muted" style="font-size:13px;font-weight:500">· ${t("by sector")}</span></h2>
      <div class="page-actions">
        <div class="seg-group" id="pView">
          <button class="seg ${view === "pics" ? "active" : ""}" data-v="pics">${t("Pictures")}</button>
          <button class="seg ${view === "list" ? "active" : ""}" data-v="list">${t("List")}</button></div>
        <a class="btn" href="/api/export/project-performance?${scopeQS()}">&#x2913; Export Excel</a>
        ${canWrite() ? `<button class="btn btn-primary" id="pNew">+ New Project</button>` : ""}
      </div></div>
    <div id="pSectors" class="sector-cards"></div>
    ${view === "pics"
      ? `<div class="hc-bar mt"><div class="seg-group sector-filter" id="pSecFilter"></div></div><div id="pChooser"></div>`
      : `<div class="card mt"><div class="seg-group sector-filter" id="pSecFilter"></div><div id="pList"></div></div>`}`;
  $$("#pView .seg").forEach(b => b.onclick = () => {
    try { localStorage.setItem("erp.prjView", b.dataset.v); } catch (e) { /* private window */ }
    pageProjects(el);
  });
  const load = async () => {
    const [perf, all, types] = await Promise.all([
      api(`/api/projects/performance?${scopeQS()}`),
      api(`/api/projects?company_id=${state.companyId}`),
      api("/api/project-types").catch(() => []),
    ]);
    if (!document.body.contains($("#pSectors"))) return;
    const perfBy = {}; perf.rows.forEach(p => perfBy[p.project_id] = p);
    const zero = { revenue: 0, expense: 0, profit: 0, margin_pct: 0, budget_revenue: 0, budget_expense: 0 };
    const key = p => p.type_id ? String(p.type_id) : "none";
    // the sectors that have projects in this scope, in the Settings order, unassigned last
    const groups = types.map(x => ({ key: String(x.id), name: x.name, color: x.color }))
      .concat([{ key: "none", name: t("Unassigned"), color: "#9aa6b1" }])
      .map(g => {
        const list = all.filter(p => key(p) === g.key);
        const sum = k => list.reduce((a, p) => a + ((perfBy[p.id] || zero)[k] || 0), 0);
        const rev = sum("revenue"), exp = sum("expense");
        return Object.assign(g, { list, rev, exp, profit: rev - exp,
          contract: list.reduce((a, p) => a + (p.contract_value || 0), 0),
          done: list.filter(p => p.status === "completed").length });
      }).filter(g => g.list.length);
    if (state.prjSector && !groups.some(g => g.key === state.prjSector)) state.prjSector = "";

    $("#pSectors").innerHTML = groups.map(g => `<div class="sector-card ${state.prjSector === g.key ? "active" : ""}" data-k="${g.key}" style="--sc:${esc(g.color)}">
        <div class="sector-card-h"><b>${esc(g.name)}</b><span class="muted">${g.list.length} ${t(g.list.length === 1 ? "project" : "projects")}${g.done ? ` · ${g.done} ${t("done")}` : ""}</span></div>
        <div class="sector-card-n"><span>${t("Revenue")}</span><b>${fmtShortRp(g.rev)}</b></div>
        <div class="sector-card-n"><span>${t("Cost")}</span><b>${fmtShortRp(g.exp)}</b></div>
        <div class="sector-card-n"><span>${t("Gross profit")}</span><b class="${g.profit < 0 ? "neg" : "pos"}">${fmtShortRp(g.profit)}</b>
          <em>${g.rev ? Math.round(100 * g.profit / g.rev) + "%" : "—"}</em></div>
        ${g.contract ? `<div class="sector-card-n"><span>${t("Contract value")}</span><b>${fmtShortRp(g.contract)}</b></div>` : ""}
      </div>`).join("") || `<div class="card"><div class="empty">No projects</div></div>`;
    $("#pSecFilter").innerHTML = `<button class="seg ${!state.prjSector ? "active" : ""}" data-k="">${t("All sectors")} (${all.length})</button>`
      + groups.map(g => `<button class="seg ${state.prjSector === g.key ? "active" : ""}" data-k="${g.key}">
          <span class="dot" style="background:${esc(g.color)}"></span>${esc(g.name)} (${g.list.length})</button>`).join("");

    const row = p => {
      const f = perfBy[p.id] || zero;
      const done = p.status === "completed";
      return `<tr><td class="clickable" data-id="${p.id}" data-name="${esc(p.name)}" data-status="${p.status}"><b>${esc(p.code)}</b> ${esc(p.name)}
          ${p.investment_id ? `<span class="pill posted" data-inv="${p.investment_id}" style="cursor:pointer"
            title="${t("Funded as an investment — click to open it")}">${t("INVESTMENT")}</span>` : ""}</td>
        <td>${canWrite() ? `<select class="p-sector" data-id="${p.id}" title="${t("Sector — saved at once")}">${sectorOptions(types, p.type_id)}</select>`
                         : sectorChip(p.type_name, p.type_color)}</td>
        <td>${esc(p.company_code)}</td><td><span class="pill ${p.status}">${esc(t(PRJ_STATUS_LABEL[p.status] || p.status))}</span></td>
        <td class="num">${fmt(f.revenue)}</td><td class="num">${fmt(f.expense)}</td>
        <td class="num ${f.profit >= 0 ? "pos" : "neg"}">${fmt(f.profit)}</td>
        <td class="num">${f.margin_pct}%</td>
        <td class="num muted">${fmt(f.budget_revenue)}</td><td class="num muted">${fmt(f.budget_expense)}</td>
        <td style="white-space:nowrap">${done ? `<a class="btn btn-sm" href="/api/projects/${p.id}/closeout.pdf" target="_blank"
              title="${t("Close-out report: gross profit, then every account's lines")}">&#128196; PDF</a> ` : ""}${canWrite() ? `<button class="btn btn-sm" data-edit="${p.id}">Edit</button>` : ""}</td></tr>`;
    };
    const shown = groups.filter(g => !state.prjSector || g.key === state.prjSector);
    $$("#pSectors .sector-card").forEach(c => c.onclick = () => { state.prjSector = state.prjSector === c.dataset.k ? "" : c.dataset.k; load(); });
    $$("#pSecFilter .seg").forEach(b => b.onclick = () => { state.prjSector = b.dataset.k; load(); });
    if ($("#pChooser")) {
      // Pictures: the chosen project large with its numbers, every project of the
      // section(s) as a card on the right, grouped by sector
      if (!shown.length) { $("#pChooser").innerHTML = `<div class="card"><div class="empty">No projects</div></div>`; return; }
      heroChooser($("#pChooser"), {
        kind: "project", title: t("Project Details"), question: t("Choose a project:"), goLabel: t("Open detail"),
        groups: shown.map(g => ({ name: g.name, color: g.color, items: g.list })),
        items: shown.flatMap(g => g.list),
        badge: p => p.status === "completed" ? `<em class="hc-done">${t("DONE")}</em>` : "",
        stage: p => prjStage(p, perfBy[p.id] || zero),
        wire: (p, stage) => $$("[data-act]", stage).forEach(b => b.onclick = () => {
          const a = b.dataset.act;
          if (a === "detail") projectDetail(p.id, p.name, p.status);
          else if (a === "invoicing") projectInvoicingModal(p.id, load);
          else if (a === "edit") projectEditor(p, load);
          else if (a === "remu") remuProjectModal(p.id, load);
        }),
        more: async p => prjInvoicingTraits(await api(`/api/projects/${p.id}/invoicing`)),
        open: p => projectDetail(p.id, p.name, p.status),
      });
      return;
    }
    $("#pList").innerHTML = `<div style="overflow-x:auto"><table class="tbl prj-tbl"><thead><tr>
      <th>Project</th><th>${t("Sector")}</th><th>Company</th><th>Status</th>
      <th class="num">Revenue</th><th class="num">Expense</th><th class="num">Profit</th>
      <th class="num">Margin</th><th class="num">Budget Rev</th><th class="num">Budget Exp</th><th></th></tr></thead>
      <tbody>${shown.map(g => `<tr class="prj-group" style="--sc:${esc(g.color)}"><td colspan="4"><b>${esc(g.name)}</b>
          <span class="muted">· ${g.list.length} ${t(g.list.length === 1 ? "project" : "projects")}</span></td>
          <td class="num"><b>${fmt(g.rev)}</b></td><td class="num"><b>${fmt(g.exp)}</b></td>
          <td class="num ${g.profit >= 0 ? "pos" : "neg"}"><b>${fmt(g.profit)}</b></td>
          <td class="num"><b>${g.rev ? Math.round(1000 * g.profit / g.rev) / 10 + "%" : "—"}</b></td><td colspan="3"></td></tr>
        ${g.list.map(row).join("")}`).join("") || `<tr><td colspan="11" class="empty">No projects</td></tr>`}</tbody></table></div>`;

    $$("#pList td.clickable").forEach(td => td.onclick = () => projectDetail(td.dataset.id, td.dataset.name, td.dataset.status));
    $$("#pList [data-inv]").forEach(b => b.onclick = e => {
      e.stopPropagation();                       // the row opens the project, the pill the investment
      investmentDetail(b.dataset.inv, load);
    });
    $$("#pList .p-sector").forEach(s => s.onchange = async () => {
      try {
        await api(`/api/projects/${s.dataset.id}/type`, { method: "PUT", json: { type_id: s.value ? parseInt(s.value, 10) : null } });
        toast(t("Sector saved")); load();
      } catch (e) { toast(e.message, true); }
    });
    $$("#pList [data-edit]").forEach(b => b.onclick = () => projectEditor(all.find(p => p.id == b.dataset.edit), load));
  };
  if ($("#pNew")) $("#pNew").onclick = () => projectEditor(null, load);
  await load();
}

// what the chooser says under a project: its contract (fixed in Project
// Details), this year's revenue and cost, and - once read - its invoicing
function prjStage(p, f) {
  const cv = p.contract_value || 0, traits = [];
  traits.push(cv ? { tone: "good", html: `${t("Contract value")} <b>${fmtShortRp(cv)}</b> · ${t("fixed in Project Details")}` }
                 : { tone: "watch", html: t("No contract value yet — the Money Tracker has nothing to follow") });
  traits.push({ tone: "info", html: `${t("Revenue")} ${state.year}: <b>${fmtShortRp(f.revenue)}</b>${f.budget_revenue ? ` · ${t("budget")} ${fmtShortRp(f.budget_revenue)}` : ""}` });
  const used = f.budget_expense ? Math.round(100 * f.expense / f.budget_expense) : null;
  traits.push({ tone: used != null && used > 100 ? "bad" : "info",
    html: `${t("Cost")} ${state.year}: <b>${fmtShortRp(f.expense)}</b>${used != null ? ` · ${used}% ${t("of its cost budget")}` : ""}` });
  if (f.revenue || f.expense) traits.push({ tone: f.profit >= 0 ? "good" : "bad",
    html: `${t("Gross profit")} <b>${fmtShortRp(f.profit)}</b> · ${t("margin")} ${f.margin_pct}%` });
  const rt = REMU_TYPES.find(x => x[0] === p.remu_type);
  traits.push(rt ? { tone: "info", html: `${t("Remuneration")}: <b>${esc(t(rt[1]))}</b>` }
                 : { tone: "watch", html: t("No remuneration scheme yet — set it in Edit project") });
  return {
    eyebrow: `${esc(p.code)} · ${esc(p.company_code)} · ${p.type_name ? esc(p.type_name) : t("Unassigned")} · ${esc(t(PRJ_STATUS_LABEL[p.status] || p.status))}`,
    desc: p.description ? esc(p.description) : "",
    traits,
    actions: `<button class="hc-btn primary" data-act="detail">${t("Open detail")} &rarr;</button>
      <button class="hc-btn" data-act="invoicing">&#128176; ${t("Revenue invoicing")}</button>
      ${canWrite() ? `<button class="hc-btn" data-act="edit">&#9998; ${t("Edit project & picture")}</button>` : ""}
      ${hasMenu("remuneration") ? `<button class="hc-btn" data-act="remu">&#9819; ${t("Remuneration")}</button>` : ""}
      ${p.status === "completed" ? `<a class="hc-btn" href="/api/projects/${p.id}/closeout.pdf" target="_blank">&#128196; PDF</a>` : ""}`,
  };
}
function prjInvoicingTraits(v) {
  const cv = v.project.contract_value, live = v.tracks.filter(x => x.status !== "cancelled");
  if (!live.length) return [{ tone: cv ? "watch" : "info", html: cv ? t("Not planned for invoicing in the Money Tracker yet") : t("No invoices in the Money Tracker yet") }];
  const out = [{ tone: !cv || v.invoiced > cv + 1 ? "bad" : v.invoiced < cv - 1 ? "watch" : "good",
    html: `${t("Invoiced")} <b>${fmtShortRp(v.invoiced)}</b>${cv ? ` ${t("of")} ${fmtShortRp(cv)}` : ""} · ${live.length} ${t("termin(s)")} · ${t("received")} <b>${fmtShortRp(v.received)}</b>` }];
  const open = live.filter(x => ["active", "on_hold", "prospectus"].includes(x.status));
  if (open.length) out.push({ tone: "info", html: `${t("In the Money Tracker now")}: ${open.slice(0, 3).map(x =>
    `${esc(x.title || x.invoice_no || "#" + x.id)} — ${esc(x.phase_label)}`).join(" · ")}${open.length > 3 ? " …" : ""}` });
  return out;
}

// Revenue invoicing, set from Project Details (the mother): the contract value
// lives on the project, and its termins become Money Tracker tracks.
async function projectInvoicingModal(pid, reload, back) {
  let v;
  try { v = await api(`/api/projects/${pid}/invoicing`); } catch (e) { toast(e.message, true); return; }
  const P = v.project, cv = P.contract_value, live = v.tracks.filter(x => x.status !== "cancelled");
  const remaining = cv ? Math.max(0, round2(cv - v.invoiced)) : 0;
  const again = () => projectInvoicingModal(pid, reload, back);
  openModal(`
    <p class="muted" style="margin-top:0">${esc(P.company_code)} · ${esc(t(PRJ_STATUS_LABEL[P.status] || P.status))} —
      ${t("Project Details is the mother: the contract value is fixed on the project, and its invoices in the Money Tracker are planned from it.")}</p>
    <div class="grid kpis">
      <div class="kpi hl"><div class="kpi-label">${t("Contract value")}</div><div class="kpi-value">${cv ? fmtShortRp(cv) : "—"}</div>
        <div class="kpi-sub">${t("Project Details")}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Invoiced")}</div><div class="kpi-value">${fmtShortRp(v.invoiced)}</div>
        <div class="kpi-sub">${live.length} ${t("termin(s)")}${cv ? ` · ${Math.round(100 * v.invoiced / cv)}%` : ""}</div></div>
      <div class="kpi green"><div class="kpi-label">${t("Received")}</div><div class="kpi-value">${fmtShortRp(v.received)}</div>
        <div class="kpi-sub">${t("ledger revenue")} ${fmtShortRp(v.ledger_revenue)}</div></div>
      <div class="kpi ${cv && v.invoiced > cv + 1 ? "red" : remaining > 1 ? "amber" : "green"}"><div class="kpi-label">${t("Left to plan")}</div>
        <div class="kpi-value">${cv ? fmtShortRp(round2(cv - v.invoiced)) : "—"}</div></div>
    </div>
    ${!cv && canWrite() ? `<div class="card mt iv-box"><b>${t("Set the contract value first")}</b>
      <div class="filters mt"><label>${t("Contract value (Rp)")} <input id="ivCv" inputmode="numeric" style="min-width:200px"></label>
        <button class="btn btn-primary" id="ivCvSave">${t("Save on the project")}</button></div></div>` : ""}
    <h3 class="mt">${t("Termins in the Money Tracker")}</h3>
    <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Termin")}</th><th>${t("Invoice")}</th><th class="num">${t("Amount")}</th>
      <th class="num">%</th><th>${t("Current phase")}</th><th>${t("Status")}</th></tr></thead>
      <tbody>${v.tracks.map(x => `<tr data-track="${x.id}" style="cursor:pointer;${x.status === "cancelled" ? "opacity:.5" : ""}">
        <td><b>${esc(x.title || "—")}</b></td><td>${esc(x.invoice_no || "")}</td><td class="num">${fmt(x.amount)}</td>
        <td class="num">${cv ? (Math.round(1000 * x.amount / cv) / 10).toString().replace(".", ",") + "%" : "—"}</td>
        <td><span class="pill ${x.status === "done" ? "posted" : "active"}">${esc(x.phase_label)}</span> <span class="muted" style="font-size:11.5px">${esc(x.phase_name)}</span></td>
        <td><span class="pill ${MT_STATUS_PILL[x.status] || "inactive"}">${esc(x.status.replace("_", " "))}</span></td></tr>`).join("")
        || `<tr><td colspan="6" class="empty">${t("No termin yet.")}</td></tr>`}</tbody></table></div>
    ${cv && remaining > 1 && canWrite() ? `<div class="card mt iv-box">
      <b>${t("Plan the remaining")} ${fmtRp(remaining)}</b>
      <div class="filters mt"><label>${t("Split into")} <input id="ivN" type="number" min="1" max="24" value="1" style="width:70px"></label>
        <span class="muted">${t("termin(s)")}</span>
        <label>${t("Client")} <input id="ivClient" value="${esc((live[0] || {}).client || "")}" style="min-width:220px"></label></div>
      <div id="ivRows" class="mt"></div>
      <div class="form-actions"><span class="muted" id="ivSum"></span><button class="btn btn-primary" id="ivCreate">${t("Create in the Money Tracker")}</button></div>
    </div>` : ""}
    ${back ? `<div class="form-actions"><button class="btn" id="ivBack">&#8592; ${t("Back to the harmonization check")}</button></div>` : ""}`,
    { title: `${t("Revenue invoicing")} — ${P.code} ${P.name}`, wide: true });
  const num = s => parseInt(String(s || "").replace(/[^\d-]/g, ""), 10) || 0;
  $$("#modalRoot tr[data-track]").forEach(tr => tr.onclick = () => moneyTrackerDetail(tr.dataset.track, () => { reload && reload(); }));
  if ($("#ivBack")) $("#ivBack").onclick = back;
  if ($("#ivCvSave")) $("#ivCvSave").onclick = async () => {
    try {
      await api(`/api/projects/${pid}/invoicing`, { json: { contract_value: num($("#ivCv").value) } });
      toast(t("Contract value saved on the project")); reload && reload(); again();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#ivN")) {
    const sum = () => {
      const tot = $$("#ivRows .iv-a").reduce((a, i) => a + num(i.value), 0);
      $("#ivSum").innerHTML = `${t("Total")} <b>${fmtRp(tot)}</b> ${t("of")} ${fmtRp(remaining)}`;
      $("#ivSum").className = tot > remaining + 1 ? "neg" : "muted";
    };
    const draw = () => {
      const n = Math.max(1, Math.min(24, parseInt($("#ivN").value, 10) || 1)), base = Math.floor(remaining / n);
      $("#ivRows").innerHTML = Array.from({ length: n }, (_, i) => `<div class="filters iv-row">
        <label>${t("Title")} <input class="iv-t" value="Termin ${live.length + i + 1}" style="min-width:200px"></label>
        <label>${t("Invoice No")} <input class="iv-no" style="width:150px"></label>
        <label>${t("Amount (Rp)")} <input class="iv-a" inputmode="numeric" style="width:170px;text-align:right"
          value="${fmt(i === n - 1 ? round2(remaining - base * (n - 1)) : base)}"></label></div>`).join("");
      $$("#ivRows .iv-a").forEach(i => i.oninput = sum);
      sum();
    };
    $("#ivN").oninput = draw;
    draw();
    $("#ivCreate").onclick = async () => {
      const termins = $$("#ivRows .iv-row").map(r => ({ title: $(".iv-t", r).value, invoice_no: $(".iv-no", r).value, amount: num($(".iv-a", r).value) }));
      try {
        const r = await api(`/api/projects/${pid}/invoicing`, { json: { client: $("#ivClient").value, termins } });
        toast(`${r.created.length} ${t("termin(s) created in the Money Tracker")}`); reload && reload(); again();
      } catch (e) { toast(e.message, true); }
    };
  }
}

async function projectDetail(pid, name, status) {
  if (!state.prjScheme) state.prjScheme = "monthly";
  if (status === undefined) {
    const p = (await api("/api/projects?company_id=all").catch(() => [])).find(x => String(x.id) === String(pid));
    status = p ? p.status : "";
  }
  const closeout = status === "completed"
    ? `<div class="prj-closeout"><a class="btn btn-primary" href="/api/projects/${pid}/closeout.pdf" target="_blank">&#128196; ${t("Close-out report (PDF)")}</a>
        <span class="muted">${t("Page 1: gross profit with its chart and table · page 2 on: every account and its lines.")}</span></div>`
    : `<div class="prj-closeout muted">&#128196; ${t("The close-out report (PDF) is made once this project is marked Done.")}</div>`;
  const render = async () => {
    const monthly = state.prjScheme === "monthly"
      ? await api(`/api/projects/${pid}/monthly?year=${state.year}`) : null;
    const perf = state.prjScheme === "performance"
      ? await api(`/api/projects/${pid}/performance?year=${state.year}`) : null;
    const linked = await api(`/api/projects/${pid}/investment`).catch(() => ({ investment: null }));
    const seg = `<div class="seg-group" id="prjScheme" style="margin-bottom:12px">
      <button class="seg ${state.prjScheme === "monthly" ? "active" : ""}" data-s="monthly">${t("Monthly basis")}</button>
      <button class="seg ${state.prjScheme === "performance" ? "active" : ""}" data-s="performance">${t("Performance")}</button>
    </div>`;
    let body;
    if (state.prjScheme === "monthly") {
      const tR = monthly.reduce((a, m) => a + m.revenue, 0);
      const tE = monthly.reduce((a, m) => a + m.expense, 0);
      body = `${seg}
        <h3 class="muted" style="margin-top:0">${t("Monthly performance")} — ${state.year}</h3>
        ${chartBars(MONTH_NAMES, [
          { name: "Revenue", color: C_REV, values: monthly.map(m => m.revenue) },
          { name: "Expense", color: C_EXP, values: monthly.map(m => m.expense) },
          { name: "Profit", color: C_PROFIT, values: monthly.map(m => m.profit), type: "line" },
        ])}
        <table class="tbl mt"><thead><tr><th>${t("Month")}</th><th class="num">${t("Revenue")}</th>
          <th class="num">${t("Expense")}</th><th class="num">${t("Profit")}</th></tr></thead>
        <tbody>${monthly.map((m, i) => `<tr><td>${MONTH_NAMES[i]}</td><td class="num">${fmt(m.revenue)}</td>
          <td class="num">${fmt(m.expense)}</td><td class="num ${m.profit >= 0 ? "pos" : "neg"}">${fmt(m.profit)}</td></tr>`).join("")}
        <tr class="total"><td>${t("Total")}</td><td class="num">${fmt(tR)}</td>
          <td class="num">${fmt(tE)}</td><td class="num ${tR - tE >= 0 ? "pos" : "neg"}">${fmt(tR - tE)}</td></tr></tbody></table>`;
    } else {
      const rev = perf.rows.filter(r => r.type === "revenue");
      const cost = perf.rows.filter(r => r.type === "expense");
      const tR = perf.total_actual_revenue, tC = perf.total_actual_expense;
      const bR = perf.total_budget_revenue, bC = perf.total_budget_expense;
      const profit = round2(tR - tC);
      const margin = tR ? Math.round(1000 * profit / tR) / 10 : 0;
      const accRows = (list, kind) => list.map(r => {
        const used = r.budget ? Math.round(100 * r.actual / r.budget) : null;
        return `<tr><td><a href="#" class="prj-acc" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.code)} ${esc(r.name)}</a></td>
          <td class="num">${fmt(r.actual)}</td><td class="num muted">${fmt(r.budget)}</td>
          <td class="num ${r.variance >= 0 ? (kind === "rev" ? "pos" : "neg") : (kind === "rev" ? "neg" : "pos")}">${fmt(r.variance)}</td>
          <td class="num ${used != null && used > 100 && kind === "cost" ? "neg" : ""}">${used == null ? "—" : used + "%"}</td></tr>`;
      }).join("");
      body = `${seg}
        <div class="grid kpis">
          <div class="kpi hl"><div class="kpi-label">${t("Total Revenue")}</div><div class="kpi-value">${fmtShortRp(tR)}</div>
            <div class="kpi-sub">${t("budget")} ${fmtShortRp(bR)}</div></div>
          <div class="kpi"><div class="kpi-label">${t("Total Cost")}</div><div class="kpi-value">${fmtShortRp(tC)}</div>
            <div class="kpi-sub">${t("cost budget")} ${fmtShortRp(bC)}</div></div>
          <div class="kpi ${profit >= 0 ? "green" : "red"}"><div class="kpi-label">${t("Profit")}</div>
            <div class="kpi-value">${fmtShortRp(profit)}</div><div class="kpi-sub">${t("margin")} ${margin}%</div></div>
        </div>
        ${chartBars([t("Revenue"), t("Cost")], [
          { name: t("Budget"), color: "#c87a08", values: [bR, bC] },
          { name: t("Realization"), color: C_REV, values: [tR, tC] },
        ], { height: 240, valueLabels: true, valueFmt: fmtShort })}
        ${pfWaterfallCard(perf)}
        <h3 style="margin-top:14px">${t("Revenue by account")}</h3>
        <table class="tbl"><thead><tr><th>${t("Account")}</th><th class="num">${t("Realization")}</th>
          <th class="num">${t("Budget")}</th><th class="num">${t("Variance")}</th><th class="num">${t("Used")}</th></tr></thead>
          <tbody>${accRows(rev, "rev") || `<tr><td colspan="5" class="empty">${t("No revenue posted to this project")}</td></tr>`}
          ${rev.length ? `<tr class="total"><td>${t("Total Revenue")}</td><td class="num">${fmt(tR)}</td>
            <td class="num">${fmt(bR)}</td><td class="num">${fmt(round2(tR - bR))}</td><td></td></tr>` : ""}</tbody></table>
        <h3 style="margin-top:14px">${t("Cost by account")}</h3>
        <table class="tbl"><thead><tr><th>${t("Account")}</th><th class="num">${t("Realization")}</th>
          <th class="num">${t("Cost budget")}</th><th class="num">${t("Variance")}</th><th class="num">${t("Used")}</th></tr></thead>
          <tbody>${accRows(cost, "cost") || `<tr><td colspan="5" class="empty">${t("No cost posted to this project")}</td></tr>`}
          ${cost.length ? `<tr class="total"><td>${t("Total Cost")}</td><td class="num">${fmt(tC)}</td>
            <td class="num">${fmt(bC)}</td><td class="num">${fmt(round2(bC - tC))}</td><td></td></tr>` : ""}</tbody></table>
        <p class="muted mt" style="font-size:12px">Cost accounts (5100-01 Direct Labor, 5100-04 Fixed / Misc …) come from journal lines tagged to
          this project. <b>Click an account</b> to see the transactions behind it. Set this project&rsquo;s revenue &amp; cost budget in
          <b>Budgets &rarr; Per-project budget</b>.</p>`;
    }
    openModal(closeout + invOnProjectCard(linked.investment) + body, { title: name });
    $$("#prjScheme .seg").forEach(b => b.onclick = () => { state.prjScheme = b.dataset.s; render(); });
    $$("#modalRoot #prjWf .seg").forEach(b => b.onclick = () => { state.prjWfView = b.dataset.w; render(); });
    if ($("#prjInvOpen")) $("#prjInvOpen").onclick = () =>
      investmentDetail($("#prjInvOpen").dataset.inv, () => projectDetail(pid, name, status));
    $$("#modalRoot .prj-acc").forEach(a => a.onclick = e => {
      e.preventDefault(); projectAccountLedger(pid, a.dataset.code, a.dataset.name, name, render);
    });
  };
  await render();
}

async function projectAccountLedger(pid, code, accName, projName, back) {
  try {
    const d = await api(`/api/projects/${pid}/account-ledger?code=${encodeURIComponent(code)}&year=${state.year}`);
    openModal(`
      <div class="muted" style="margin-top:-4px">${esc(projName)} · ${state.year} · ${d.entries.length} transaction(s)</div>
      <div style="max-height:52vh;overflow:auto" class="mt"><table class="tbl">
        <thead><tr><th>${t("Date")}</th><th>${t("Entry")}</th><th>Co.</th><th>${t("Description")}</th>
          <th>${t("Source")}</th><th>${t("Inputter")}</th><th class="num">${t("Debit")}</th><th class="num">${t("Credit")}</th></tr></thead>
        <tbody>${d.entries.map(e => `<tr>
          <td>${esc(fmtDate(e.date))}</td><td><b>${esc(e.entry_no)}</b></td><td>${esc(e.company_code)}</td>
          <td>${esc(e.line_desc || e.description || "")}</td>
          <td><span class="pill ${SOURCE_CLASS[e.source] || "inactive"}">${esc(e.source_label)}</span></td>
          <td>${esc(e.inputter)}</td>
          <td class="num">${e.debit ? fmt(e.debit) : ""}</td>
          <td class="num">${e.credit ? fmt(e.credit) : ""}</td></tr>`).join("")
          || `<tr><td colspan="8" class="empty">No transactions for this account on this project.</td></tr>`}
        <tr class="total"><td colspan="6">${t("TOTAL")}</td><td class="num">${fmt(d.total_debit)}</td>
          <td class="num">${fmt(d.total_credit)}</td></tr></tbody></table></div>
      <div class="form-actions"><button class="btn" id="prjBack">&#8592; ${t("Back to project")}</button></div>`,
      { title: `${code} — ${accName}` });
    $("#prjBack").onclick = () => back();
  } catch (e) { toast(e.message, true); }
}

async function projectEditor(p, reload, defaultCompanyId) {
  const [fields, types] = await Promise.all([api("/api/custom-fields?entity=project"),
                                             api("/api/project-types").catch(() => [])]);
  const cid = p ? p.company_id : (defaultCompanyId
    || (state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10)));
  const root = openModal(`
    ${canWrite() ? entImageField("project", p || {}) : ""}
    <div class="form-grid">
      <label>Company <select id="pCompany" ${p ? "disabled" : ""}>${companyOptions(cid)}</select></label>
      <label>Code <input id="pCode" value="${esc(p ? p.code : "")}" ${p ? "disabled" : ""} placeholder="PRJ-XXX"></label>
      <label class="full">Name <input id="pName" value="${esc(p ? p.name : "")}"></label>
      <label>${t("Short code (dashboard tile)")} <input id="pAbbr" maxlength="6" value="${esc(p ? p.abbr || "" : "")}"
        placeholder="${esc(p ? prjAbbr({ project_name: p.name }) : t("auto from the name"))}" style="text-transform:uppercase"></label>
      <label>Status <select id="pStatus">${["active", "completed", "on_hold"].map(s =>
        `<option value="${s}" ${p && p.status === s ? "selected" : ""}>${esc(t(PRJ_STATUS_LABEL[s]))}</option>`).join("")}</select></label>
      <label>${t("Sector (project type)")} <select id="pType">${sectorOptions(types, p ? p.type_id : "")}</select></label>
      <label>${t("Remuneration scheme")} <select id="pRemu"><option value="">${t("— not set —")}</option>${REMU_TYPES.map(([k, l]) =>
        `<option value="${k}" ${p && p.remu_type === k ? "selected" : ""}>${esc(t(l))}</option>`).join("")}</select></label>
      <label>${t("STP team pool (% of GP)")} <input id="pStp" type="number" min="5" max="10" step="0.5" placeholder="5–10"
        value="${p && p.remu_stp_pct != null ? p.remu_stp_pct : ""}"></label>
      <label class="full">${t("Agent, if used (2.5% of project value, from the office's share)")} <input id="pAgent" value="${esc(p ? p.remu_agent || "" : "")}"
        placeholder="${t("name — leave blank when there is no agent")}"></label>
      <label>Start date <input type="date" id="pStart" value="${esc(p ? p.start_date || "" : "")}"></label>
      <label>End date <input type="date" id="pEnd" value="${esc(p ? p.end_date || "" : "")}"></label>
      <label class="full">${t("Contract value (Rp)")} <input id="pContract" inputmode="numeric" value="${p && p.contract_value ? fmt(p.contract_value) : ""}"
        placeholder="${t("what the project was sold for — leave blank to use its revenue budget")}"></label>
      ${fields.map(f => customFieldInput(f, p && p.custom ? p.custom[f.id] || "" : "")).join("")}
      <label class="full">Description <textarea id="pDesc" rows="2">${esc(p ? p.description : "")}</textarea></label>
    </div>
    <div class="form-actions">
      ${p && canWrite() ? `<button class="btn btn-danger" id="pDelete">Delete Project</button>` : ""}
      <button class="btn btn-primary" id="pSave">Save Project</button></div>`,
    { title: p ? "Edit Project" : "New Project", small: true });
  const imgBox = wireEntImageField(root, p ? p.name : "", () => reload());
  $("#pSave").onclick = async () => {
    const custom = {};
    fields.forEach(f => { const inp = $("#cf_" + f.id, root); if (inp && inp.value) custom[f.id] = inp.value; });
    const body = {
      company_id: parseInt($("#pCompany").value, 10), code: $("#pCode").value,
      name: $("#pName").value, status: $("#pStatus").value,
      start_date: $("#pStart").value, end_date: $("#pEnd").value,
      contract_value: parseInt(($("#pContract").value || "0").replace(/[^\d]/g, ""), 10) || 0,
      type_id: $("#pType").value ? parseInt($("#pType").value, 10) : null,
      remu_type: $("#pRemu").value || null, remu_stp_pct: $("#pStp").value === "" ? null : parseFloat($("#pStp").value),
      remu_agent: $("#pAgent").value, abbr: $("#pAbbr").value,
      description: $("#pDesc").value, custom,
    };
    try {
      if (p) await api("/api/projects/" + p.id, { method: "PUT", json: body });
      else {
        const made = await api("/api/projects", { json: body });
        if (imgBox && imgBox.pending) await entImageUpload("project", made.id, imgBox.pending);
        if (imgBox && imgBox.pendingArt) await api(`/api/images/project/${made.id}/art`, { method: "PUT", json: { art: imgBox.pendingArt } });
      }
      toast("Project saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#pDelete")) $("#pDelete").onclick = async () => {
    if (!confirm(`Delete project ${p.code} — ${p.name}? This removes its budget lines too. Projects that already have journal transactions cannot be deleted.`)) return;
    try {
      await api("/api/projects/" + p.id, { method: "DELETE" });
      toast("Project deleted"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
}

// weekly cash flow view: actual vs budget trajectory + inline weekly cash budget
async function renderCfWeekly(host, cid, year) {
  const d = await api(`/api/reports/cash-flow-weekly?company_id=${cid}&year=${year}`);
  $("#rScope").textContent = d.scope;
  const editable = String(cid) !== "all" && canWrite();
  const wk = d.weeks;
  const labels = wk.map(w => (w.week % 4 === 1 || w.week === wk.length) ? "W" + w.week : "");
  const chart = chartBars(labels, [
    { name: "Actual Ending", color: C_REV, values: wk.map(w => w.ending), type: "line" },
    { name: "Budget Ending", color: "#c87a08", values: wk.map(w => w.budget_ending), type: "line" },
  ], { width: 860, height: 300 });
  const rows = wk.map(w => `<tr>
    <td>W${w.week}</td><td class="muted" style="white-space:nowrap">${esc(fmtDate(w.start).slice(0, 5))}–${esc(fmtDate(w.end).slice(0, 5))}</td>
    <td class="num">${fmt(w.cash_in)}</td><td class="num">${fmt(w.cash_out)}</td>
    <td class="num ${w.net >= 0 ? "pos" : "neg"}">${fmt(w.net)}</td><td class="num"><b>${fmt(w.ending)}</b></td>
    ${editable
      ? `<td class="num"><input class="cb-in" data-week="${w.week}" data-f="in" value="${w.budget_in ? fmt(w.budget_in) : ""}" style="width:104px;text-align:right" inputmode="numeric"></td>
         <td class="num"><input class="cb-in" data-week="${w.week}" data-f="out" value="${w.budget_out ? fmt(w.budget_out) : ""}" style="width:104px;text-align:right" inputmode="numeric"></td>`
      : `<td class="num muted">${fmt(w.budget_in)}</td><td class="num muted">${fmt(w.budget_out)}</td>`}
    <td class="num muted">${fmt(w.budget_ending)}</td>
    <td class="num ${w.variance >= 0 ? "pos" : "neg"}">${fmt(w.variance)}</td></tr>`).join("");
  host.innerHTML = `
    <div class="card"><h3>${t("Weekly Cash — Actual vs Budget")} (${year})</h3>${chart}
      <div class="muted mt">Opening <b>${fmtRp(d.opening_balance)}</b> · ${t("Actual closing")} <b>${fmtRp(d.closing)}</b> · ${t("Budget closing")} <b>${fmtRp(d.budget_closing)}</b></div>
    </div>
    <div class="card mt">
      <div class="page-head"><h3 style="margin:0">${t("Weekly Cash Flow")} — ${t("set the cash budget by week")}</h3>
        ${editable ? `<button class="btn btn-sm btn-primary" id="cbSave">${t("Save Cash Budget")}</button>`
                   : `<span class="muted">${t("Pick a single company to set the weekly cash budget")}</span>`}</div>
      <div style="max-height:460px;overflow:auto"><table class="tbl ar-tbl">
        <thead><tr><th>${t("Week")}</th><th>${t("Period")}</th>
          <th class="num">${t("Actual In")}</th><th class="num">${t("Actual Out")}</th><th class="num">${t("Net")}</th><th class="num">${t("Ending")}</th>
          <th class="num">${t("Budget In")}</th><th class="num">${t("Budget Out")}</th><th class="num">${t("Budget Ending")}</th><th class="num">${t("Variance")}</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
    </div>`;
  if (editable) {
    const sv = $("#cbSave");
    if (sv) sv.onclick = async () => {
      const numv = elx => parseInt((elx.value || "0").replace(/[^\d-]/g, ""), 10) || 0;
      const byWeek = {};
      $$(".cb-in").forEach(inp => {
        const k = inp.dataset.week;
        byWeek[k] = byWeek[k] || { week: parseInt(k, 10), cash_in: 0, cash_out: 0 };
        byWeek[k][inp.dataset.f === "in" ? "cash_in" : "cash_out"] = numv(inp);
      });
      try {
        await api("/api/cash-budget", { json: { company_id: parseInt(cid, 10), year, weeks: Object.values(byWeek) } });
        toast("Cash budget saved — chart updated");
        renderCfWeekly(host, cid, year);
      } catch (e) { toast(e.message, true); }
    };
  }
}

/* ------------------------------------------------------------------ reports */
async function pageReports(el) {
  el.innerHTML = `
    <div class="page-head"><h2>${t("Financial Reports")}</h2><div class="muted" id="rScope"></div></div>
    <div class="tabs" id="rTabs">
      <button data-tab="pnl" class="active">${t("Profit & Loss")}</button>
      <button data-tab="cf">${t("Cash Flow")}</button>
      <button data-tab="bs">${t("Balance Sheet")}</button>
      <button data-tab="tb">${t("Trial Balance")}</button>
      <button data-tab="bva">${t("Budget vs Realization")}</button>
    </div>
    <div class="card" id="rBody"></div>`;
  let tab = "pnl";
  $$("#rTabs button").forEach(b => b.onclick = () => {
    tab = b.dataset.tab;
    $$("#rTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  const dateRangeFilters = () => `
    <label>From date <input type="date" id="rdFrom" value="${state.year}-01-01"></label>
    <label>To date <input type="date" id="rdTo" value="${state.year}-12-31"></label>
    <button class="btn btn-primary" id="rGo">Apply</button>
    <a class="btn" id="rExp">&#x2913; Export Excel</a>
    <a class="btn" id="rExpPdf">&#x1F4C4; Export PDF</a>`;

  function renderCfDetail(d) {
    const list = (title, rows) => `<h3>${title}</h3><table class="tbl">
      <tbody>${rows.map(r => `<tr><td>${esc(r.code)} ${esc(r.name)}</td>
        <td class="num">${fmt(r.amount)}</td></tr>`).join("") || `<tr><td class="empty">None</td></tr>`}</tbody></table>`;
    $("#cfDetail").innerHTML = `
      <div class="grid kpis">
        <div class="kpi"><div class="kpi-label">Opening Balance</div><div class="kpi-value">${fmtShort(d.opening_balance)}</div></div>
        <div class="kpi"><div class="kpi-label">Cash In</div><div class="kpi-value">${fmtShort(d.total_in)}</div></div>
        <div class="kpi"><div class="kpi-label">Cash Out</div><div class="kpi-value">${fmtShort(d.total_out)}</div></div>
        <div class="kpi ${d.net_change >= 0 ? "green" : "red"}"><div class="kpi-label">Net Change</div><div class="kpi-value">${fmtShort(d.net_change)}</div></div>
        <div class="kpi"><div class="kpi-label">Closing Balance</div><div class="kpi-value">${fmtShort(d.closing_balance)}</div></div>
      </div>
      <h3>Monthly Cash Flow — ${esc(d.scope)} (${d.year})</h3>
      ${chartBars(MONTH_NAMES, [
        { name: "Cash In", color: C_REV, values: d.monthly.map(m => m.cash_in) },
        { name: "Cash Out", color: C_EXP, values: d.monthly.map(m => m.cash_out) },
        { name: "Ending Balance", color: "var(--text)", values: d.monthly.map(m => m.ending), type: "line" },
      ])}
      <table class="tbl mt"><thead><tr><th>Month</th><th class="num">Cash In</th>
        <th class="num">Cash Out</th><th class="num">Net</th><th class="num">Ending Balance</th></tr></thead>
        <tbody>
        <tr><td><b>Opening</b></td><td></td><td></td><td></td><td class="num"><b>${fmt(d.opening_balance)}</b></td></tr>
        ${d.monthly.map(m => `<tr><td>${MONTH_NAMES[m.month - 1]}</td>
          <td class="num">${fmt(m.cash_in)}</td><td class="num">${fmt(m.cash_out)}</td>
          <td class="num ${m.net >= 0 ? "pos" : "neg"}">${fmt(m.net)}</td>
          <td class="num">${fmt(m.ending)}</td></tr>`).join("")}
        <tr class="total"><td>TOTAL</td><td class="num">${fmt(d.total_in)}</td>
          <td class="num">${fmt(d.total_out)}</td>
          <td class="num ${d.net_change >= 0 ? "pos" : "neg"}">${fmt(d.net_change)}</td>
          <td class="num">${fmt(d.closing_balance)}</td></tr></tbody></table>
      <div class="grid two-col mt">
        <div>${list("Sources of Cash (where money came from)", d.sources)}</div>
        <div>${list("Uses of Cash (where money went)", d.uses)}</div>
      </div>`;
  }
  const rangeQS = () => `date_from=${$("#rdFrom").value}&date_to=${$("#rdTo").value}`;
  const periodLabel = d => `Period ${fmtDate(d.date_from)} → ${fmtDate(d.date_to)}`;

  async function show() {
    const body = $("#rBody");
    body.innerHTML = `<div class="empty">Loading…</div>`;
    if (tab === "pnl") {
      if (!state.pnlAttr) state.pnlAttr = "project";
      body.innerHTML = `<div class="filters">${dateRangeFilters()}
        <div class="seg-group" id="pnlAttr" title="${t("Revenue & COGS follow the project's company (management view) or stay with the booking entity (legal view).")}">
          <button class="seg ${state.pnlAttr === "project" ? "active" : ""}" data-attr="project">${t("By project company")}</button>
          <button class="seg ${state.pnlAttr === "entity" ? "active" : ""}" data-attr="entity">${t("By booking entity")}</button>
        </div>
        <span class="muted" id="rPeriod"></span></div><div id="rTable"></div>`;
      const run = async () => {
        const d = await api(`/api/reports/pnl?${scopeQS()}&${rangeQS()}&attribution=${state.pnlAttr}`);
        $("#rScope").textContent = d.scope;
        $("#rPeriod").textContent = periodLabel(d);
        $("#rExp").href = `/api/export/pnl?${scopeQS()}&${rangeQS()}&attribution=${state.pnlAttr}`;
        $("#rExpPdf").href = `/api/export/pdf/pnl?${scopeQS()}&${rangeQS()}&attribution=${state.pnlAttr}`;
        const row = r => `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td class="num">${fmt(r.balance)}</td></tr>`;
        $("#rTable").innerHTML = `<table class="tbl"><thead><tr><th style="width:80px">Code</th><th>Account</th><th class="num">Amount</th></tr></thead><tbody>
          <tr class="section"><td colspan="3">Revenue</td></tr>${d.revenue.map(row).join("")}
          <tr class="total"><td></td><td>Total Revenue</td><td class="num">${fmt(d.total_revenue)}</td></tr>
          <tr class="section"><td colspan="3">Expenses</td></tr>${d.expense.map(row).join("")}
          <tr class="total"><td></td><td>Total Expenses</td><td class="num">${fmt(d.total_expense)}</td></tr>
          <tr class="total"><td></td><td>NET PROFIT (margin ${d.margin_pct}%)</td>
            <td class="num ${d.net_profit >= 0 ? "pos" : "neg"}">${fmt(d.net_profit)}</td></tr></tbody></table>`;
      };
      $("#rGo").onclick = run;
      $$("#pnlAttr .seg").forEach(b => b.onclick = () => { state.pnlAttr = b.dataset.attr; show(); });
      await run();
    } else if (tab === "bs") {
      body.innerHTML = `<div class="filters">
        <label>As of date <input type="date" id="rdAsOf" value="${state.year}-12-31"></label>
        <button class="btn btn-primary" id="rGo">Apply</button>
        <a class="btn" id="rExp">&#x2913; Export Excel</a>
        <a class="btn" id="rExpPdf">&#x1F4C4; Export PDF</a>
        <span class="muted" id="rPeriod"></span></div><div id="rTable"></div>`;
      const run = async () => {
        const d = await api(`/api/reports/balance-sheet?${scopeQS()}&as_of=${$("#rdAsOf").value}`);
        $("#rScope").textContent = d.scope;
        $("#rPeriod").textContent = `As of ${fmtDate(d.as_of)}`;
        $("#rExp").href = `/api/export/balance-sheet?${scopeQS()}&as_of=${$("#rdAsOf").value}`;
        $("#rExpPdf").href = `/api/export/pdf/balance-sheet?${scopeQS()}&as_of=${$("#rdAsOf").value}`;
        const sect = (title, rows, total) => `<tr class="section"><td colspan="3">${title}</td></tr>` +
          rows.map(r => `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td class="num">${fmt(r.balance)}</td></tr>`).join("") +
          `<tr class="total"><td></td><td>Total ${title}</td><td class="num">${fmt(total)}</td></tr>`;
        $("#rTable").innerHTML = `<table class="tbl"><thead><tr><th style="width:80px">Code</th><th>Account</th><th class="num">Amount</th></tr></thead><tbody>
          ${sect("Assets", d.assets, d.total_assets)}
          ${sect("Liabilities", d.liabilities, d.total_liabilities)}
          ${sect("Equity", d.equity, d.total_equity)}</tbody></table>
          <p class="${d.balanced ? "pos" : "neg"} mt"><b>${d.balanced ? "✓ Balanced" : "⚠ Not balanced"}</b>
          — Assets ${fmt(d.total_assets)} vs Liabilities + Equity ${fmt(d.total_liabilities + d.total_equity)}</p>`;
      };
      $("#rGo").onclick = run;
      await run();
    } else if (tab === "tb") {
      body.innerHTML = `<div class="filters">${dateRangeFilters()}
        <label class="seg-check"><input type="checkbox" id="tbDetail"> Detailed — journal entries &amp; source</label>
        ${canWrite() ? `<button class="btn btn-sm" id="tbOpening">&#9998; Opening Balances</button>` : ""}
        <span class="muted" id="rPeriod"></span></div><div id="rTable"></div>`;
      const run = async () => {
        const detailed = $("#tbDetail").checked;
        const d = await api(`/api/reports/trial-balance?${scopeQS()}&${rangeQS()}${detailed ? "&detailed=1" : ""}`);
        $("#rScope").textContent = d.scope;
        $("#rPeriod").textContent = periodLabel(d);
        $("#rExp").href = `/api/export/trial-balance?${scopeQS()}&${rangeQS()}`;
        $("#rExpPdf").href = `/api/export/pdf/trial-balance?${scopeQS()}&${rangeQS()}`;
        if (!detailed) {
          // grouped by parent account: parent rows are bold subtotals, leaf
          // rows are indented and clickable through to their ledger
          const disp = (d.grouped && d.grouped.length)
            ? d.grouped : d.rows.map(r => Object.assign({ level: 0, is_group: false }, r));
          const body = disp.map(r => {
            const pad = 8 + r.level * 18;
            const nameCell = r.is_group
              ? `<b>${esc(r.name)}</b>`
              : `<a href="#" class="tb-name" data-code="${esc(r.code)}" data-name="${esc(r.name)}">${esc(r.name)}</a>`;
            return `<tr class="${r.is_group ? "tb-group" : ""}">
              <td style="padding-left:${pad}px">${esc(r.code)}</td>
              <td>${nameCell}</td><td class="muted">${r.type}</td>
              <td class="num">${r.debit ? fmt(r.debit) : ""}</td>
              <td class="num">${r.credit ? fmt(r.credit) : ""}</td>
              <td class="num">${fmt(r.balance)}</td></tr>`;
          }).join("");
          $("#rTable").innerHTML = `<table class="tbl"><thead><tr><th>Code</th><th>Account</th><th>Type</th>
            <th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
            <tbody>${body}
            <tr class="total"><td colspan="3">TOTAL</td><td class="num">${fmt(d.total_debit)}</td>
              <td class="num">${fmt(d.total_credit)}</td><td></td></tr></tbody></table>
            <p class="muted mt">Grouped by parent account — <b>bold</b> rows are roll-up subtotals. Click a child account to see its journal entries and each entry&rsquo;s source.</p>`;
          $$("#rTable .tb-name").forEach(a => a.onclick = e => {
            e.preventDefault(); openAccountLedger(a.dataset.code, a.dataset.name);
          });
        } else {
          $("#rTable").innerHTML = renderTbDetailed(d, state.companyId === "all");
          $$("#rTable .tb-acc").forEach(rowEl => rowEl.onclick = () => {
            const code = rowEl.dataset.code;
            $$(`#rTable tr[data-acc="${cssEsc(code)}"]`).forEach(er => er.hidden = !er.hidden);
            rowEl.classList.toggle("open");
            const car = $(".caret", rowEl); if (car) car.textContent = rowEl.classList.contains("open") ? "▾" : "▸";
          });
        }
      };
      $("#rGo").onclick = run;
      $("#tbDetail").onchange = run;
      if ($("#tbOpening")) $("#tbOpening").onclick = () => openOpeningBalances(run);
      await run();
    } else if (tab === "cf") {
      const cfDefault = state.cfCompany || (state.companyId !== "all" ? state.companyId : firstCompanyId());
      if (!state.cfView) state.cfView = "monthly";
      const weekly = state.cfView === "weekly";
      body.innerHTML = `<div class="filters">
          <label>Company <select id="cfCompany">${companyOptions(cfDefault, { includeAll: true })}</select></label>
          <div class="seg-group" id="cfViewSeg">
            <button class="seg ${!weekly ? "active" : ""}" data-v="monthly">${t("Monthly")}</button>
            <button class="seg ${weekly ? "active" : ""}" data-v="weekly">${t("Weekly")}</button>
          </div>
          <a class="btn" id="cfExp" ${weekly ? 'style="display:none"' : ""}>&#x2913; Export Excel</a>
          <a class="btn" id="cfExpPdf" ${weekly ? 'style="display:none"' : ""}>&#x1F4C4; Export PDF</a>
          <span class="muted">Cash &amp; bank accounts (11xx) — year ${state.year}</span></div>
        <div id="cfDetail"></div><div id="cfCompare"></div>`;
      const runCf = async () => {
        const cid = $("#cfCompany").value;
        if (state.cfView === "weekly") { $("#cfCompare").innerHTML = ""; await renderCfWeekly($("#cfDetail"), cid, state.year); return; }
        const d = await api(`/api/reports/cash-flow?company_id=${cid}&year=${state.year}`);
        $("#rScope").textContent = d.scope;
        $("#cfExp").href = `/api/export/cash-flow?company_id=${cid}&year=${state.year}`;
        $("#cfExpPdf").href = `/api/export/pdf/cash-flow?company_id=${cid}&year=${state.year}`;
        renderCfDetail(d);
      };
      $("#cfCompany").onchange = () => { state.cfCompany = $("#cfCompany").value; runCf(); };
      $$("#cfViewSeg .seg").forEach(b => b.onclick = () => { state.cfView = b.dataset.v; show(); });
      await runCf();
      if (!weekly && state.me.companies.length > 1) {
        const per = await Promise.all(state.me.companies.map(c =>
          api(`/api/reports/cash-flow?company_id=${c.id}&year=${state.year}`).then(d => ({ c, d }))));
        $("#cfCompare").innerHTML = `<h3 class="mt">Per Company Comparison (${state.year})</h3>
          <table class="tbl"><thead><tr><th>Company</th><th class="num">Opening</th><th class="num">Cash In</th>
          <th class="num">Cash Out</th><th class="num">Net Change</th><th class="num">Closing</th></tr></thead>
          <tbody>${per.map(({ c, d }) => `<tr><td><b>${esc(c.code)}</b> ${esc(c.name)}</td>
            <td class="num">${fmt(d.opening_balance)}</td><td class="num">${fmt(d.total_in)}</td>
            <td class="num">${fmt(d.total_out)}</td>
            <td class="num ${d.net_change >= 0 ? "pos" : "neg"}">${fmt(d.net_change)}</td>
            <td class="num"><b>${fmt(d.closing_balance)}</b></td></tr>`).join("")}</tbody></table>`;
      }
      return;
    } else if (tab === "bva") {
      const d = await api(`/api/reports/budget-vs-actual?${scopeQS()}`);
      $("#rScope").textContent = d.scope;
      if (!state.bvaKind) state.bvaKind = "revenue";
      body.innerHTML = `<div class="filters">
        <div class="seg-group" id="bvaSeg">
          <button class="seg ${state.bvaKind === "revenue" ? "active" : ""}" data-k="revenue">${t("Revenue")}</button>
          <button class="seg ${state.bvaKind === "expense" ? "active" : ""}" data-k="expense">${t("Expenses")}</button>
        </div>
        <a class="btn" href="/api/export/budget-vs-actual?${scopeQS()}">&#x2913; ${t("Export Excel")}</a>
        <a class="btn" href="/api/export/pdf/budget-vs-actual?${scopeQS()}">&#x1F4C4; ${t("Export PDF")}</a>
        <span class="muted">${t("Realization = posted actuals (Realisasi)")}</span></div>
        <div id="bvaBody"></div>`;
      const renderBva = () => {
        const isRev = state.bvaKind === "revenue";
        const rows = d.rows.filter(r => r.type === state.bvaKind);
        const tBudget = isRev ? d.total_budget_revenue : d.total_budget_expense;
        const tActual = isRev ? d.total_actual_revenue : d.total_actual_expense;
        const tVar = round2(tActual - tBudget);
        const tUsed = tBudget ? Math.round(100 * tActual / tBudget) : null;
        const goodVar = v => isRev ? v >= 0 : v <= 0;        // rev: ≥target good · exp: ≤budget good
        const badUsed = p => p != null && (isRev ? p < 100 : p > 100);
        $("#bvaBody").innerHTML = `
          <p class="muted" style="margin-top:-4px">${isRev
            ? t("Revenue target (budget) vs realization. Green = at or above target.")
            : t("Expense budget vs realization. Green = at or under budget; red = overspent.")}</p>
          <table class="tbl"><thead><tr><th>Code</th><th>Account</th>
            <th class="num">${t("Budget")}</th><th class="num">${t("Realization")}</th>
            <th class="num">${isRev ? t("Variance vs Target") : t("Over / (Under)")}</th>
            <th class="num">${isRev ? t("Achieved") : t("Used")}</th></tr></thead>
          <tbody>${rows.map(r => `<tr><td>${esc(r.code)}</td><td>${esc(r.name)}</td>
            <td class="num">${fmt(r.budget)}</td><td class="num">${fmt(r.actual)}</td>
            <td class="num ${goodVar(r.variance) ? "pos" : "neg"}">${fmt(r.variance)}</td>
            <td class="num ${badUsed(r.used_pct) ? "neg" : ""}">${r.used_pct == null ? "-" : r.used_pct + "%"}</td></tr>`).join("")
            || `<tr><td colspan="6" class="empty">${isRev ? t("No revenue budget") : t("No expense budget")} — ${state.year}</td></tr>`}
            <tr class="total"><td colspan="2">${t("TOTAL")} ${isRev ? t("Revenue") : t("Expenses")}</td>
              <td class="num">${fmt(tBudget)}</td><td class="num">${fmt(tActual)}</td>
              <td class="num ${goodVar(tVar) ? "pos" : "neg"}">${fmt(tVar)}</td>
              <td class="num ${badUsed(tUsed) ? "neg" : ""}">${tUsed == null ? "-" : tUsed + "%"}</td></tr>
          </tbody></table>`;
      };
      $$("#bvaSeg .seg").forEach(b => b.onclick = () => {
        state.bvaKind = b.dataset.k;
        $$("#bvaSeg .seg").forEach(x => x.classList.toggle("active", x === b));
        renderBva();
      });
      renderBva();
    }
  }
  await show();
}

/* ------------------------------------------------------------------ settings */

/* --------------------------------------------------------- shared: plan vocabulary */
// Certainty is the one field that decides whether money is allowed to count. It
// lives on every budget line and every saved-scenario line, and the Oracle's
// three runs are built entirely out of it.
const CERTAINTY_PILL = { committed: "posted", planned: "active", expected: "draft", speculative: "inactive" };
const CERTAINTY_HINT = {
  committed: "signed / contractual — counted in every run",
  planned: "budgeted, not yet signed — counted as an outflow, not as an inflow",
  expected: "likely but unsigned — Base run only",
  speculative: "pipeline — Optimistic run only",
};

// ---- Oracle Step 4: when committed investment money actually leaves --------
async function renderInvestmentCommitments(iid, reload) {
  const box = $("#ivCommit");
  if (!box) return;
  let d;
  try { d = await api(`/api/investments/${iid}/commitments`); }
  catch (e) { box.innerHTML = ""; return; }
  const rows = d.commitments.map(cm => `<tr>
      <td>${cm.year} · ${MONTH_NAMES[cm.month - 1]} <b>W${cm.week}</b>
        <br><span class="muted">${esc(fmtDate(cm.start))} → ${esc(fmtDate(cm.end))}</span></td>
      <td><span class="pill ${CERTAINTY_PILL[cm.certainty] || "inactive"}">${esc(cm.certainty)}</span></td>
      <td class="muted">${esc(fmtDate(cm.settles))}</td>
      <td class="num"><b>${fmt(cm.amount)}</b></td>
      <td>${esc(cm.note || "")}</td>
      ${canWrite() ? `<td><button class="btn btn-sm btn-ghost" data-delcm="${cm.id}">&times;</button></td>` : ""}
    </tr>`).join("") || `<tr><td colspan="${canWrite() ? 6 : 5}" class="empty">${t("Nothing scheduled yet.")}</td></tr>`;
  box.innerHTML = `
    <h3 style="margin-top:16px">${t("Commitment schedule")}
      <span class="muted" style="font-weight:500;font-size:12.5px">· ${t("when the committed money actually leaves")}</span></h3>
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value" style="font-size:16px">${fmtRp(d.committed_amount)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Scheduled")}</div><div class="kpi-value" style="font-size:16px">${fmtRp(d.scheduled)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Already paid out")}</div><div class="kpi-value" style="font-size:16px">${fmtRp(d.already_out)}</div></div>
      <div class="kpi ${d.unscheduled ? "amber" : "green"}"><div class="kpi-label">${t("Unscheduled")}</div>
        <div class="kpi-value" style="font-size:16px">${fmtRp(d.unscheduled)}</div></div>
    </div>
    ${d.unscheduled ? `<div class="warn watch mt"><span class="warn-ic">›</span>
      <span><b>${fmtRp(d.unscheduled)} ${t("has no date.")}</b> ${esc(d.note)}</span></div>` : ""}
    <table class="tbl mt"><thead><tr><th>${t("Week")}</th><th>${t("Certainty")}</th>
      <th>${t("Settles")}</th><th class="num">${t("Amount")}</th><th>${t("Note")}</th>${canWrite() ? "<th></th>" : ""}</tr></thead>
      <tbody>${rows}</tbody></table>
    ${canWrite() ? `<div class="filters mt">
      <label>${t("Year")} <input id="icY" type="number" value="${state.year}" style="width:90px"></label>
      <label>${t("Month")} <select id="icM">${MONTH_NAMES.map((m, i) => `<option value="${i + 1}">${m}</option>`).join("")}</select></label>
      <label>${t("Week")} <select id="icW">${[1,2,3,4].map(w => `<option value="${w}">W${w}</option>`).join("")}</select></label>
      <label>${t("Amount")} <input id="icA" inputmode="numeric" style="width:150px"></label>
      <label>${t("Certainty")} <select id="icC">${(d.certainties || []).map(x => `<option value="${x}">${x}</option>`).join("")}</select></label>
      <button class="btn btn-sm btn-primary" id="icAdd">+ ${t("Schedule")}</button>
    </div>` : ""}`;
  $$("#ivCommit [data-delcm]").forEach(b => b.onclick = async () => {
    try { await api("/api/investments/commitments/" + b.dataset.delcm, { method: "DELETE" });
      toast("Removed"); reload();
    } catch (e) { toast(e.message, true); }
  });
  if ($("#icAdd")) $("#icAdd").onclick = async () => {
    const amt = parseInt(($("#icA").value || "0").replace(/[^\d-]/g, ""), 10) || 0;
    if (!amt) { toast("Enter an amount", true); return; }
    try {
      await api(`/api/investments/${iid}/commitments`, { json: {
        year: parseInt($("#icY").value, 10), month: parseInt($("#icM").value, 10),
        week: parseInt($("#icW").value, 10), amount: amt, certainty: $("#icC").value } });
      toast("Scheduled"); reload();
    } catch (e) { toast(e.message, true); }
  };
}

// ---- Oracle Step 5: the consult, surfaced on the Cash Plan screen ---------
const VERDICT_CLS = { KRITIS: "bad", TOLAK: "bad", WASPADA: "draft", LULUS: "posted" };

async function oracleConsult(versionId, box) {
  box.innerHTML = `<div class="card mt"><div class="empty">${t("Consulting the Oracle…")}</div></div>`;
  let d;
  try { d = await api("/api/oracle/consult", { json: { version_id: versionId || null, year: state.year } }); }
  catch (e) { box.innerHTML = `<div class="card mt"><p class="neg">${esc(e.message)}</p></div>`; return; }
  const chip = e => `<span class="pill ${VERDICT_CLS[e.verdict] || "inactive"}"
      title="${t("floor")} ${fmtRp(e.floor)} · ${t("worst")} ${esc(fmtDate(e.detail.worst_date) || "-")}">${esc(e.company_code)}: ${esc(e.verdict)}</span>`;
  const worst = d.entities.find(e => e.company_code === d.driven_by) || d.entities[0] || {};
  const wk = worst.weekly || [];
  box.innerHTML = `
    <div class="card mt">
      <div class="page-head"><h3 style="margin:0">${t("The Oracle")} —
        <span class="pill ${VERDICT_CLS[d.verdict] || "inactive"}" style="font-size:13px">${esc(d.verdict)}</span></h3>
        <div class="page-actions"><span class="muted">${esc(d.version_name)} · ${d.year} · ${d.items} ${t("dated items")}</span></div></div>
      <p class="muted" style="margin-top:-4px">${esc(d.verdict_text)}</p>
      <p><b>${t("Group rule")}:</b> <span class="muted">${esc(d.rule)}</span>
        ${d.driven_by ? `<br><b>${t("Driven by")}:</b> ${esc(d.driven_by)}` : ""}
        ${worst.detail && worst.detail.first_below_floor ? `<br><b>${t("First below floor")}:</b> ${esc(fmtDate(worst.detail.first_below_floor))}` : ""}
        ${worst.detail && worst.detail.first_negative_cash ? `<br><b class="neg">${t("Cash goes negative")}:</b> ${esc(fmtDate(worst.detail.first_negative_cash))}` : ""}</p>
      <div class="mt">${d.entities.map(chip).join(" ")}</div>
      ${wk.length ? `<div class="mt">${chartBars(wk.map(w => (w.week === 1 ? w.label.slice(0, 2) : "")), [
          { name: t("Cash (Bound)"), color: C_REV, values: wk.map(w => w.ending), type: "line" },
          { name: t("Buffer floor"), color: "#c87a08", values: wk.map(() => worst.floor), type: "line" },
          { name: t("Zero"), color: "#bd362f", values: wk.map(() => 0), type: "line" },
        ], { height: 250 })}
        <div class="muted" style="font-size:12px">${t("Weekly cash for")} ${esc(worst.company_code)} —
          ${t("Bound run: only committed money in, committed + planned money out.")}</div></div>` : ""}
      <table class="tbl mt"><thead><tr><th>${t("Entity")}</th><th>${t("Verdict")}</th>
        <th class="num">${t("Opening cash")}</th><th class="num">${t("Buffer floor")}</th>
        <th class="num">${t("Worst headroom")}</th><th>${t("Worst day")}</th></tr></thead>
        <tbody>${d.entities.map(e => `<tr>
          <td><b>${esc(e.company_code)}</b></td>
          <td><span class="pill ${VERDICT_CLS[e.verdict] || "inactive"}">${esc(e.verdict)}</span></td>
          <td class="num">${fmt(e.opening_cash)}</td>
          <td class="num muted">${fmt(e.floor)}</td>
          <td class="num ${(e.detail.min_headroom || 0) < 0 ? "neg" : "pos"}">${fmt(e.detail.min_headroom || 0)}</td>
          <td>${esc(fmtDate(e.detail.worst_date) || "—")}</td></tr>`).join("")}</tbody></table>
      ${(d.warnings || []).length ? `<h3 style="margin-top:14px">${t("Assumptions & warnings")}</h3>
        <ul class="muted" style="margin:0 0 0 18px;line-height:1.7;font-size:12.5px">
          ${d.warnings.map(w => `<li>${esc(fmtDatesIn(w))}</li>`).join("")}</ul>` : ""}
      <p class="muted mt" style="font-size:12px">${t("The verdict is always taken from the Bound run. Base and Optimistic are context, never the answer.")}</p>
    </div>`;
}


/* ---- The Oracle: guided documentation ------------------------------------
   Prose alone leaves the reader to work out which step THEY are missing, so the
   guide opens with a checklist read from the live database and only then explains
   the vocabulary. The truth tables below mirror fpa_cash.RUN_FILTERS and
   VERDICT_TEXT exactly — if the engine's rules change, change them here too. */

const GUIDE_STATE_PILL = { pass: "posted", warn: "draft", fail: "bad" };
const GUIDE_STATE_MARK = { pass: "✓", warn: "!", fail: "✕" };

async function oracleGuideView(body) {
  let r = null;
  try { r = await api("/api/oracle/readiness?year=" + state.year); } catch (e) { /* guide still works */ }

  const checklist = !r ? "" : `
    <div class="card">
      <div class="page-head"><h3 style="margin:0">${t("Before the answer means anything")}</h3>
        <span class="muted">${r.ready
          ? `<b class="pos">${t("Everything the Oracle needs is set.")}</b>`
          : `${r.blocking ? `<b class="neg">${r.blocking} ${t("blocking")}</b> · ` : ""}${
              r.checks.filter(c => c.state === "warn").length} ${t("assumptions in play")}`}</span></div>
      <p class="muted" style="margin-top:-6px">${t("A forecast is only as honest as what it was given. These six things decide whether the verdict is a finding or an artefact of missing data — read from your live database, not from a manual.")}</p>
      <table class="tbl"><tbody>
        ${r.checks.map(c => `<tr>
          <td style="width:34px"><span class="pill ${GUIDE_STATE_PILL[c.state] || "inactive"}"
              title="${esc(c.state)}">${GUIDE_STATE_MARK[c.state] || "?"}</span></td>
          <td><b>${esc(t(c.title))}</b><div class="muted" style="font-size:12.5px">${esc(fmtDatesIn(c.detail))}</div></td>
          <td class="num" style="width:190px">${c.state === "pass" ? ""
            : `<button class="btn btn-sm og-go" data-route="${esc(c.route)}">${esc(t(c.cta))} &rarr;</button>`}</td>
        </tr>`).join("")}
      </tbody></table>
    </div>`;

  const steps = [
    ["1", t("Budget the year, by week"),
     t("Budget Center — company level for overheads, per project for revenue and direct cost. A month is always four weeks and W4 runs to month end. Put money in the week it actually moves: rent in W1, payroll in W4, collections mid-month."),
     "budgets", t("Open Budget Center")],
    ["2", t("Say how sure each line is"),
     t("Certainty is the single field that decides the verdict. 'Committed' means signed. Everything starts as 'planned', which is why a freshly typed budget always reads KRITIS — the Bound run counts no planned money coming in."),
     "budgets", t("Set certainty")],
    ["3", t("Say how low cash is allowed to go"),
     t("Cash policy — a minimum cash amount per company, and how many months of fixed cash operating cost to keep. The floor in force is the larger of the two. Leave it at zero and the only question the Oracle can answer is 'did a payment bounce', which is far too late."),
     null, t("Cash policy")],
    ["4", t("Date the money that is already promised"),
     t("Receivables, payables and investment commitments are pulled in automatically. Where a date is missing the Oracle assumes one and says so in its warnings — every assumption it had to make is listed under the verdict."),
     "investments", t("Open Investment Center")],
    ["5", t("Read the verdict, then act on it"),
     t("The verdict tab gives the safe period, the exact day it breaks, and a list of specific moves — which outflow to delay, which receivable to pull forward, and how much short you are. Then use Sensitivity to ask how wrong you can afford to be."),
     null, null],
  ];

  // Mirrors fpa_cash.RUN_FILTERS exactly. Bound: in=committed, out=committed+planned.
  // Base: in=committed+expected+speculative (speculative at half weight),
  // out=all four. Optimistic: in=all four, out=committed+planned.
  const runRows = [
    ["committed", t("Signed, contracted, already owed."), "in + out", "in + out", "in + out"],
    ["planned", t("Budgeted, not yet signed."), t("out only"), t("out only"), "in + out"],
    ["expected", t("Likely, unsigned."), "—", "in + out", t("in only")],
    ["speculative", t("Pipeline, a hope."), "—", t("in at half weight, + out"), t("in only")],
  ];

  const verdicts = [
    ["KRITIS", "bad", t("Cash goes below zero. A payment will not clear.")],
    ["TOLAK", "bad", t("Cash stays positive but breaks the buffer floor.")],
    ["WASPADA", "draft", t("Inside the floor but with little room, or the Base run breaches.")],
    ["LULUS", "posted", t("Headroom stays above 25% of the floor every day.")],
  ];

  const terms = [
    [t("Buffer floor"), t("The lowest cash a company is allowed to hold. The larger of the minimum you set and N months of fixed cash operating cost — depreciation excluded, because it never leaves the bank.")],
    [t("Headroom"), t("Cash minus the floor, on the worst day of the year. Negative headroom is the size of the hole.")],
    [t("Safe period"), t("How long the plan holds before it first touches the floor or zero, and the exact date it breaks.")],
    [t("Bound / Base / Optimistic"), t("Three readings of the same plan. Bound is the one that decides the verdict: it counts only committed money in, and both committed and planned money out. It is deliberately the pessimistic reading.")],
    [t("Pessimistic settlement"), t("Inside a week bucket, money OUT leaves on the first day and money IN arrives on the last. The Oracle never gives itself the benefit of the doubt about timing.")],
    [t("Cash pooling: off"), t("Your setting. The group is safe only if EVERY company is safe — cash trapped in one entity does not pay another's payroll, so the group verdict is the worst entity's verdict, never an average.")],
  ];

  const sens = [
    [t("Tornado"), t("One axis moved at a time, widest bar first. That ordering IS the recommendation of what to manage — the widest bar is where your year is most exposed.")],
    [t("Break-even"), t("The number to remember. 'Revenue can fall to 85% before the buffer breaks' is a sentence you can take into a board meeting.")],
    [t("Crisis"), t("A one-off unbudgeted expense landing at the worst possible moment, priced as a share of the year's planned cash out. This is the 'what if something happens' axis.")],
    [t("The 5 × 5 grid"), t("Revenue shortfall against expense overrun, together. Real years move on both axes at once, and only this grid shows that — a one-way bar cannot.")],
  ];

  const gotchas = [
    [t("It says KRITIS and I think we are fine."),
     t("Almost always certainty. A budget line starts life as 'planned', and the Bound run counts no planned money in — so the forecast is reading a year with income switched off. Mark contracted revenue 'committed'. The Oracle says this in its own warnings whenever it applies.")],
    [t("The verdict changed and I did not touch the budget."),
     t("The Oracle reads the LIVE budget, so it moves the moment anyone edits Budget Center. If you need a number that cannot move — to quote in minutes, or to compare against later — press 'Freeze as scenario' and read that instead.")],
    [t("A number looks doubled."),
     t("Check whether the same account is budgeted at both company level and project level. Both are counted, because a company-level line is normally spending that belongs to no project. If yours is a summary of the projects, it is being counted twice — the Oracle warns when it sees this pattern.")],
    [t("Depreciation is missing from the forecast."),
     t("On purpose. Anything classed 'noncash' never moves cash, so it is excluded here and excluded from the buffer floor. The two halves of the engine agree.")],
  ];

  body.innerHTML = `
    ${checklist}

    <div class="card mt">
      <h3>${t("What the Oracle actually does")}</h3>
      <p style="margin-top:-4px;max-width:64em;line-height:1.65">${t("It takes the budget your finance team already set, turns every line into a dated movement of cash, adds the receivables, payables and investment commitments already on the books, and then runs the year day by day to answer one question: does cash ever fall below the line you said it must never fall below?")}</p>
      <p class="muted" style="max-width:64em;line-height:1.6">${t("It is a forecast, not a record. That is why this section is a different colour from the rest of the console — the books are teal, the Oracle is not, and nothing here has been posted to anything.")}</p>
    </div>

    <div class="card mt"><h3>${t("The five steps")}</h3>
      <div class="og-steps">${steps.map(([n, title, textv, route, cta]) => `
        <div class="og-step">
          <div class="og-n">${n}</div>
          <div><b>${esc(title)}</b>
            <div class="muted" style="font-size:12.5px;line-height:1.6;margin-top:4px">${esc(textv)}</div>
            ${cta ? `<div style="margin-top:8px">${route
              ? `<button class="btn btn-sm og-go" data-route="${esc(route)}">${esc(cta)} &rarr;</button>`
              : `<button class="btn btn-sm" id="og-policy">&#9881; ${esc(cta)}</button>`}</div>` : ""}
          </div>
        </div>`).join("")}</div>
    </div>

    <div class="card mt"><h3>${t("Certainty — which money counts, and where")}</h3>
      <p class="muted" style="margin-top:-4px">${t("This table is the whole engine in six rows. A run only counts a line if its certainty appears in that run's column.")}</p>
      <div style="overflow-x:auto"><table class="tbl">
        <thead><tr><th>${t("Certainty")}</th><th>${t("Means")}</th>
          <th>${t("Bound")} <span class="muted">(${t("the verdict")})</span></th><th>${t("Base")}</th><th>${t("Optimistic")}</th></tr></thead>
        <tbody>${runRows.map(([k, mean, b, ba, o]) => `<tr>
          <td><span class="pill ${CERTAINTY_PILL[k] || "inactive"}">${esc(t(k))}</span></td>
          <td class="muted">${esc(mean)}</td>
          <td><b>${esc(b)}</b></td><td>${esc(ba)}</td><td>${esc(o)}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted mt" style="font-size:12px">${t("Read the Bound column twice. 'Planned' is an outflow but never an inflow — money you intend to spend counts against you, money you merely hope to receive does not count for you. That asymmetry is the point of the whole tool.")}</p>
    </div>

    <div class="card mt"><h3>${t("The four verdicts")}</h3>
      <table class="tbl"><tbody>${verdicts.map(([v, cls, txt]) => `<tr>
        <td style="width:110px"><span class="pill ${cls}">${v}</span></td>
        <td>${esc(txt)}</td></tr>`).join("")}</tbody></table>
      <p class="muted mt" style="font-size:12px">${t("The verdict is always taken from the Bound run, and always from the worst entity.")}</p>
    </div>

    <div class="card mt"><h3>${t("The words on the screen")}</h3>
      <table class="tbl"><tbody>${terms.map(([k, v]) => `<tr>
        <td style="width:210px"><b>${esc(k)}</b></td><td class="muted">${esc(v)}</td></tr>`).join("")}</tbody></table>
    </div>

    <div class="card mt"><h3>${t("Reading Sensitivity & crisis")}</h3>
      <table class="tbl"><tbody>${sens.map(([k, v]) => `<tr>
        <td style="width:170px"><b>${esc(k)}</b></td><td class="muted">${esc(v)}</td></tr>`).join("")}</tbody></table>
      <p class="muted mt" style="font-size:12px">${t("If the plan already breaches with no stress applied, sensitivity says so instead of printing a break-even. There is no margin to measure when you are already through the floor.")}</p>
    </div>

    <div class="card mt"><h3>${t("When the answer looks wrong")}</h3>
      <table class="tbl"><tbody>${gotchas.map(([q, a]) => `<tr>
        <td style="width:280px"><b>${esc(q)}</b></td><td class="muted">${esc(a)}</td></tr>`).join("")}</tbody></table>
    </div>`;

  $$("#orBody .og-go").forEach(b => b.onclick = () => { location.hash = "#/" + b.dataset.route; });
  if ($("#og-policy")) $("#og-policy").onclick = () => oraclePolicyModal(() => oracleGuideView(body));
}

/* ------------------------------------------------------------------ THE ORACLE (Ahli Nujum) */
// Its own screen under HV Sections, in its own colour, because it is not the
// books — it is a forecast, and it should never be mistaken for a fact at a
// glance. It reads the live Budget Center (company level AND per project) and
// answers three questions: are we safe, when do we stop being safe, and what
// should we do about it.
//
// A saved plan version is a FROZEN COPY of the budget, kept so a verdict can be
// quoted later against the numbers it was actually given. The live budget is the
// default because that is the one people are editing.
async function pageOracle(el) {
  if (!state.oracleTab) state.oracleTab = "verdict";
  const vs = await api(`/api/plan/versions`).catch(() => ({ versions: [] }));
  // "" is the live budget; only fall back to it if a stored id has gone away
  if (state.planVersion && !vs.versions.some(v => v.id == state.planVersion))
    state.planVersion = null;

  el.innerHTML = `
    <div class="page-head"><h2 id="orTitle">${t("The Oracle")}
      <span class="muted" style="font-size:13px;font-weight:500">· ${t("Ahli Nujum")} · ${t("does the budget survive the year?")}</span></h2>
      <div class="page-actions">
        <label class="muted">${t("Reading")} <select id="orVersion" style="min-width:250px">
          <option value="" ${!state.planVersion ? "selected" : ""}>${t("Live budget (Budget Center)")}</option>
          ${vs.versions.map(v =>
            `<option value="${v.id}" ${v.id == state.planVersion ? "selected" : ""}>${esc(v.name)} · ${v.year} · ${esc(v.status)}</option>`).join("")}
        </select></label>
        ${canWrite() ? `<button class="btn btn-sm" id="orImport" title="${t("Read a weekly cashflow sheet into a scenario")}">&#x2912; ${t("Import cashflow")}</button>` : ""}
        ${canWrite() ? `<button class="btn btn-sm" id="orFreeze" title="${t("Keep a copy of the budget exactly as it is today, so this verdict can be quoted against it later")}">&#10052; ${t("Freeze as scenario")}</button>` : ""}
        <button class="btn btn-sm" id="orPolicy">&#9881; ${t("Cash policy")}</button>
      </div></div>
    <div class="tabs" id="orTabs">
      <button data-t="verdict" class="${state.oracleTab === "verdict" ? "active" : ""}">${t("Verdict & actions")}</button>
      <button data-t="sens" class="${state.oracleTab === "sens" ? "active" : ""}">${t("Sensitivity & crisis")}</button>
      <button data-t="guide" class="${state.oracleTab === "guide" ? "active" : ""}">${t("How to use")}</button>
    </div>
    <div id="orBody"><div class="empty">Loading…</div></div>`;

  const show = async () => {
    const body = $("#orBody");
    // on Verdict & actions the title is written on the picture instead
    $("#orTitle").hidden = state.oracleTab === "verdict";
    body.innerHTML = `<div class="card"><div class="empty">${t("Consulting the Oracle…")}</div></div>`;
    if (state.oracleTab === "guide") await oracleGuideView(body);
    else if (state.oracleTab === "verdict") await oracleVerdictView(body, state.planVersion, vs.versions);
    else await oracleSensitivityView(body, state.planVersion);
  };
  $$("#orTabs button").forEach(b => b.onclick = () => {
    state.oracleTab = b.dataset.t;
    $$("#orTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  $("#orVersion").onchange = e => {
    state.planVersion = e.target.value ? parseInt(e.target.value, 10) : null;
    show();
  };
  if ($("#orImport")) $("#orImport").onclick = () => oracleCashImportModal(vid => {
    state.planVersion = vid;          // read the Oracle against what was just imported
    state.oracleTab = "verdict";
    state.oracleAutoConsult = true;   // the import was the question - answer it straight away
    pageOracle(el);
  });
  if ($("#orFreeze")) $("#orFreeze").onclick = async () => {
    const name = prompt(t("Name this frozen scenario"),
                        `${t("Budget snapshot")} ${new Date().toISOString().slice(0, 10)}`);
    if (!name) return;
    try {
      const v = await api("/api/plan/versions", { json: { name, year: state.year } });
      const r = await api(`/api/plan/weeks/seed-from-budget/${v.id}`, { json: { year: state.year } });
      toast(`${t("Frozen")}: ${r.cells} ${t("weekly cells")}`);
      pageOracle(el);
    } catch (e) { toast(e.message, true); }
  };
  $("#orPolicy").onclick = () => oraclePolicyModal(() => { state.oracleAnswers = {}; show(); });
  await show();
}

// The opening of an Oracle session: the Pythia on her tripod, and one button.
// CONSULT WITH ORACLE re-reads whatever "Reading" points at - the live Budget
// Center as it stands this minute, or an imported / frozen scenario - and only
// then shows the verdict. The last answer per reading is kept for the session,
// stamped with when it was given, so coming back does not look like a new one.
async function oracleVerdictView(body, versionId, versions) {
  const key = `${state.year}:${versionId || "live"}`;
  const ver = (versions || []).find(v => v.id == versionId);
  const reading = ver
    ? `${t("Scenario")} <b>${esc(ver.name)}</b> · ${ver.year} · ${esc(t(ver.status || ""))} · ${fmt(ver.rows || 0)} ${t("weekly rows")}${ver.kind ? ` · ${esc(t(ver.kind))}` : ""}`
    : `<b>${t("Live budget (Budget Center)")}</b> · ${t("every budget line as it stands right now")}`;
  body.innerHTML = `
    <div class="card or-opening">
      <div class="or-scene" id="orScene"><div class="or-frame">
        <img src="/static/assets/oracle-delphi.jpg" alt="${t("The Pythia on her tripod at Delphi, answering two petitioners")}">
        <div class="or-title"><span class="or-eyebrow">${t("Ahli Nujum")}</span>
          <h2>${t("The Oracle")}</h2><p>${t("does the budget survive the year?")}</p></div>
        <div class="or-bottom">
          <button class="or-consult-btn" id="orConsult">&#9790; ${t("CONSULT WITH ORACLE")}</button>
          <div class="or-reading">${t("Reading")}: ${reading}</div>
          <div class="or-stamp" id="orStamp"></div>
        </div>
      </div></div>
    </div>
    <div id="orVerdict"></div>`;
  state.oracleAnswers = state.oracleAnswers || {};
  const stamp = a => {
    $("#orStamp").innerHTML = a ? `${t("Consulted at")} ${a.at} · ${t("press again to re-read the budget")}` : "";
  };
  const run = async () => {
    const btn = $("#orConsult"), scene = $("#orScene");
    btn.disabled = true;
    btn.innerHTML = `&#9790; ${t("The Oracle is reading the budget…")}`;
    scene.classList.add("consulting");
    const started = Date.now();
    let d;
    try { d = await api("/api/oracle/consult", { json: { version_id: versionId || null, year: state.year } }); }
    catch (e) {
      $("#orVerdict").innerHTML = `<div class="card mt"><p class="neg">${esc(e.message)}</p></div>`;
      d = null;
    }
    // let the smoke rise for a moment; the answer is already in hand
    await new Promise(r => setTimeout(r, Math.max(0, 900 - (Date.now() - started))));
    if (!document.body.contains(btn)) return;
    scene.classList.remove("consulting");
    btn.disabled = false;
    btn.innerHTML = `&#9790; ${t("CONSULT WITH ORACLE")}`;
    if (!d) return;
    const now = new Date(), p2 = n => String(n).padStart(2, "0");
    state.oracleAnswers[key] = { d, at: `${p2(now.getHours())}.${p2(now.getMinutes())}` };
    stamp(state.oracleAnswers[key]);
    oracleVerdictRender($("#orVerdict"), d);
    $("#orVerdict").scrollIntoView({ behavior: "smooth", block: "start" });
  };
  $("#orConsult").onclick = run;
  const last = state.oracleAnswers[key];
  if (state.oracleAutoConsult) { state.oracleAutoConsult = false; return run(); }
  if (last) { stamp(last); oracleVerdictRender($("#orVerdict"), last.d); return; }
  $("#orVerdict").innerHTML = `<div class="card mt or-waiting"><p>${t("The Oracle has not been consulted on this reading yet.")}</p>
    <p class="muted">${t("Press CONSULT WITH ORACLE: it reads the budget exactly as it stands now and answers whether cash survives the year.")}</p></div>`;
}

function oracleVerdictRender(body, d) {
  const worst = d.entities.find(e => e.company_code === d.driven_by) || d.entities[0] || {};
  const wk = worst.weekly || [];
  const safe = worst.safe || {};

  const breachLine = safe.kind === "zero"
    ? `${t("After that cash goes BELOW ZERO on")} <b>${esc(fmtDate(safe.breach))}</b> — ${t("a payment will not clear.")}`
    : `${t("After that cash drops through the buffer floor on")} <b>${esc(fmtDate(safe.breach))}</b>.`;
  const safeLine = !safe.breach
    ? `<b class="pos">${t("Safe all year")}</b> — ${t("cash stays above the buffer floor every day on the Bound run.")}`
    : safe.never_safe
      ? `<b class="neg">${t("No safe period at all")}</b> — ${
           safe.kind === "zero"
             ? t("cash is already below zero on the first day of the plan")
             : t("cash is already under the buffer floor on the first day of the plan")
         } (<b>${esc(fmtDate(safe.breach))}</b>). ${t("This starts as an opening-balance problem, not a plan problem.")}`
      : `<b class="neg">${t("Safe until")} ${esc(fmtDate(safe.safe_until))}</b> — ${t("about")} <b>${safe.weeks_safe} ${t("weeks")}</b>. ${breachLine}`;

  body.innerHTML = `
    <div class="card mt">
      <div class="page-head"><h3 style="margin:0">
        <span class="pill ${VERDICT_CLS[d.verdict] || "inactive"}" style="font-size:14px">${esc(d.verdict)}</span>
        <span class="muted" style="font-weight:500;font-size:13px"> ${esc(d.verdict_text)}</span></h3>
        <div class="page-actions"><span class="muted">${esc(d.version_name)} · ${d.year} · ${d.items} ${t("dated items")}</span></div></div>
      <p style="margin-top:6px">${safeLine}</p>
      <div class="mt">${d.entities.map(e => `<span class="pill ${VERDICT_CLS[e.verdict] || "inactive"}"
        title="${t("floor")} ${fmtRp(e.floor)}">${esc(e.company_code)}: ${esc(e.verdict)}</span>`).join(" ")}</div>
      <p class="muted mt" style="font-size:12px"><b>${t("Group rule")}:</b> ${esc(d.rule)}</p>
    </div>

    <div id="orWeekly"></div>

    <div class="card mt"><h3>${t("Per entity")}</h3>
      <div style="overflow-x:auto"><table class="tbl">
        <thead><tr><th>${t("Entity")}</th><th>${t("Verdict")}</th><th>${t("Safe until")}</th>
          <th class="num">${t("Opening cash")}</th><th class="num">${t("Buffer floor")}</th>
          <th class="num">${t("Worst headroom")}</th><th>${t("Worst day")}</th></tr></thead>
        <tbody>${d.entities.map(e => `<tr>
          <td><b>${esc(e.company_code)}</b></td>
          <td><span class="pill ${VERDICT_CLS[e.verdict] || "inactive"}">${esc(e.verdict)}</span></td>
          <td>${!(e.safe && e.safe.breach) ? `<span class="pos">${t("all year")}</span>`
            : e.safe.never_safe ? `<span class="neg">${t("never")}</span>`
            : esc(fmtDate(e.safe.safe_until)) + ` <span class="muted">(${e.safe.weeks_safe}w)</span>`}</td>
          <td class="num">${fmt(e.opening_cash)}</td>
          <td class="num muted">${fmt(e.floor)}</td>
          <td class="num ${(e.detail.min_headroom || 0) < 0 ? "neg" : "pos"}">${fmt(e.detail.min_headroom || 0)}</td>
          <td>${esc(fmtDate(e.detail.worst_date) || "—")}</td></tr>`).join("")}</tbody></table></div>
    </div>

    ${(worst.contributors || []).length ? `<div class="card mt"><h3>${t("Biggest outflows before the worst day")}</h3>
      <table class="tbl"><thead><tr><th>${t("Date")}</th><th>${t("What")}</th><th>${t("Certainty")}</th><th class="num">${t("Amount")}</th></tr></thead>
        <tbody>${worst.contributors.map(cc => `<tr><td>${esc(fmtDate(cc.date))}</td><td>${esc(cc.label)}</td>
          <td><span class="pill ${CERTAINTY_PILL[cc.certainty] || "inactive"}">${esc(cc.certainty)}</span></td>
          <td class="num">${fmt(cc.amount)}</td></tr>`).join("")}</tbody></table></div>` : ""}

    ${(d.warnings || []).length ? `<div class="card mt"><h3>${t("Assumptions & warnings")}</h3>
      <ul class="muted" style="margin:0 0 0 18px;line-height:1.7;font-size:12.5px">
        ${d.warnings.map(w => `<li>${esc(fmtDatesIn(w))}</li>`).join("")}</ul></div>` : ""}`;
  renderOracleWeekly(d);
}

async function oracleSensitivityView(body, versionId) {
  let d;
  const vq = versionId ? `&version_id=${versionId}` : "";   // no version = the live budget
  try { d = await api(`/api/oracle/sensitivity?year=${state.year}${vq}`); }
  catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  const fmtLevel = (ax, lv) => {
    if (ax === "revenue_realisation") return Math.round(lv * 100) + "%";
    if (ax === "expense_overrun" || ax === "crisis_shock") return "+" + Math.round(lv * 100) + "%";
    if (ax === "collection_lag") return "+" + lv + "d";
    return lv ? t("yes") : t("no");
  };
  const maxSwing = Math.max(1, ...d.tornado.map(x => x.swing || 0));
  const tor = d.tornado.map(x => {
    if (x.not_applicable)
      return `<tr><td><b>${esc(x.label)}</b><br><span class="muted">${esc(x.help)}</span></td>
        <td colspan="2" class="muted">${t("Not applicable")} — ${esc(x.not_applicable)}</td></tr>`;
    const w = Math.round(100 * (x.swing || 0) / maxSwing);
    return `<tr><td><b>${esc(x.label)}</b><br><span class="muted">${esc(x.help)}</span></td>
      <td style="min-width:170px"><div class="bar"><span style="width:${w}%;background:${w > 66 ? "#bd362f" : w > 33 ? "#c87a08" : "#1f9d57"}"></span></div>
        <span class="muted" style="font-size:11px">${t("swing")} ${x.swing ? fmtShortRp(x.swing) : t("none — this axis changes nothing here")}</span></td>
      <td>${x.levels.map(lv => `<span class="pill ${VERDICT_CLS[lv.verdict] || "inactive"}" style="margin:1px"
        title="${t("min headroom")} ${fmtShortRp(lv.min_headroom || 0)}${lv.first_breach ? " · " + t("breach") + " " + fmtDate(lv.first_breach) : ""}">${fmtLevel(x.axis, lv.level)}</span>`).join(" ")}</td></tr>`;
  }).join("");

  const beBlocked = d.breakevens.filter(b => b.already_breached).length;
  const be = d.breakevens.filter(b => b.value != null).map(b => {
    const v = b.axis === "revenue_realisation" ? Math.round(b.value * 100) + "%"
            : "+" + Math.round(b.value * 100) + "%";
    return `<li><b>${esc(b.label)}</b>: ${b.target === "zero"
      ? t("cash goes below zero at") : t("the buffer floor breaks at")} <b class="neg">${v}</b></li>`;
  }).join("");

  const gridRows = d.grid.rows.map(r => `<tr>
    <td><b>${Math.round(r.revenue * 100)}%</b></td>
    ${r.cells.map(v => `<td class="num"><span class="pill ${VERDICT_CLS[v] || "inactive"}">${esc(v)}</span></td>`).join("")}</tr>`).join("");

  body.innerHTML = `
    <div class="card">
      <h3>${t("How wrong can we be before we are not safe?")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Plan as it stands")}:
        <span class="pill ${VERDICT_CLS[d.base_verdict] || "inactive"}">${esc(d.base_verdict)}</span>
        · ${t("min headroom")} <b>${fmtRp(d.base_min_headroom || 0)}</b></p>
      ${d.base_already_breached ? `<div class="warn danger mt"><span class="warn-ic">&#9888;</span>
        <span>${esc(d.base_note)}</span></div>` : ""}
    </div>

    <div class="card mt"><h3>${t("One-way sensitivity")} <span class="muted" style="font-weight:500;font-size:12.5px">· ${t("widest bar = the thing to manage")}</span></h3>
      <table class="tbl"><thead><tr><th style="width:38%">${t("What could go wrong")}</th>
        <th>${t("Impact")}</th><th>${t("Levels")}</th></tr></thead><tbody>${tor}</tbody></table>
    </div>

    ${be ? `<div class="card mt"><h3>${t("Break-even — the number to remember")}</h3>
      <ul style="margin:6px 0 0 20px;line-height:1.9">${be}</ul></div>`
      : beBlocked ? `<div class="card mt"><h3>${t("Break-even — the number to remember")}</h3>
        <p class="muted">${t("No break-even to report: the plan already breaches with no stress applied.")}</p></div>` : ""}

    <div class="card mt"><h3>${t("Revenue vs expense — the safe region")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Rows: how much planned cash in actually arrives. Columns: how much planned cash out overruns.")}</p>
      <div style="overflow-x:auto"><table class="tbl">
        <thead><tr><th>${t("Revenue \\\\ Expense")}</th>${d.grid.expense_levels.map(e =>
          `<th class="num">+${Math.round(e * 100)}%</th>`).join("")}</tr></thead>
        <tbody>${gridRows}</tbody></table></div>
      <p class="muted mt" style="font-size:12px">${esc(d.honesty)}</p>
    </div>

    ${(d.warnings || []).length ? `<div class="card mt"><h3>${t("Assumptions & warnings")}</h3>
      <ul class="muted" style="margin:0 0 0 18px;line-height:1.7;font-size:12.5px">
        ${d.warnings.map(w => `<li>${esc(fmtDatesIn(w))}</li>`).join("")}</ul></div>` : ""}`;
}

async function oraclePolicyModal(reload) {
  const d = await api("/api/oracle/buffer-policy?year=" + state.year);
  const p = d.policy;
  openModal(`
    <p class="muted" style="margin-top:-4px">${t("How much cash each company must never go below. The floor is the bigger of the absolute amount you set and a number of months of fixed cash operating cost.")}</p>
    <div class="form-grid">
      <label>${t("Months of cover")} <input id="opMonths" type="number" step="0.5" value="${p.months_cover}"></label>
      <label>${t("Collection lag (days) when unknown")} <input id="opLag" type="number" value="${p.default_collection_lag_days}"></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:8px">
        <input type="checkbox" id="opPool" ${p.cash_pooling ? "checked" : ""} style="width:auto">
        ${t("Cash pooling — the group sweeps cash between companies")}</label>
    </div>
    <p class="muted" style="font-size:12px">${t("With pooling OFF (your setting) the group is safe only if EVERY company is safe. Cash trapped in one entity does not pay another's payroll.")}</p>
    <h3 style="margin-top:14px">${t("Minimum cash per company")}</h3>
    <p class="muted" style="margin-top:-6px;font-size:12px">${t("Cash must never fall below this. Leave 0 and the only test is 'not below zero'.")}</p>
    <table class="tbl"><thead><tr><th>${t("Company")}</th><th class="num">${t("Fixed cash opex / month")}</th>
      <th class="num">${t("Minimum cash")}</th><th class="num">${t("Floor in force")}</th></tr></thead>
      <tbody>${d.floors.map(f => `<tr><td><b>${esc(f.company_code)}</b></td>
        <td class="num muted">${fmt(f.monthly_fixed_cash_opex)}</td>
        <td class="num"><input class="op-floor" data-code="${esc(f.company_code)}" inputmode="numeric"
          value="${f.absolute_floor ? fmt(f.absolute_floor) : ""}" style="width:150px;text-align:right"></td>
        <td class="num"><b>${fmt(f.floor)}</b></td></tr>`).join("")}</tbody></table>
    <div class="form-actions"><button class="btn btn-primary" id="opSave">${t("Save cash policy")}</button></div>`,
    { title: t("Cash policy") });
  $("#opSave").onclick = async () => {
    const floors = {};
    $$("#modalRoot .op-floor").forEach(i => {
      floors[i.dataset.code] = parseInt((i.value || "0").replace(/[^\d-]/g, ""), 10) || 0;
    });
    try {
      await api("/api/oracle/buffer-policy", { json: { policy: {
        months_cover: parseFloat($("#opMonths").value) || 2.0,
        default_collection_lag_days: parseInt($("#opLag").value, 10) || 14,
        cash_pooling: $("#opPool").checked,
        absolute_floor: floors } } });
      toast(t("Cash policy saved")); closeModal(); reload && reload();
    } catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ product finance analysis */
// One question per product: is it good, and does it make the company REAL profit?
// Months that have happened come from the ledger (the product's linked projects);
// months that have not come from the drivers on the Settings tab. Every table
// marks which is which, because a forecast shown as a fact is how a product
// looks healthy right up until it isn't.

const PF_VERDICT_CLS = { PROFITABLE: "posted", PROFITABLE_NOT_PAID_BACK: "draft", NOT_PROFITABLE: "bad", NO_DATA: "inactive", ERROR: "bad" };
// what kind of business an SBU is (server.SBU_TYPES holds the same keys)
const SBU_TYPES = { saas: "SaaS", intel: "Event Based (INTEL)", creative: "Media Owned (Creative)", seal: "SEAL - SECTIONS" };
const sbuTypeOptions = sel => `<option value="">${t("— not typed yet —")}</option>` + Object.entries(SBU_TYPES).map(([k, v]) =>
  `<option value="${k}" ${sel === k ? "selected" : ""}>${esc(t(v))}</option>`).join("");
const sbuTypeLabel = k => SBU_TYPES[k] ? t(SBU_TYPES[k]) : "";
const PF_VERDICT_LABEL = {
  PROFITABLE: "PROFITABLE", PROFITABLE_NOT_PAID_BACK: "RUN-RATE PROFITABLE · NOT PAID BACK",
  NOT_PROFITABLE: "NOT PROFITABLE", NO_DATA: "NO DATA", ERROR: "ERROR",
};
// green grades: the SBU section proves (or disproves) that a business line makes money
const PF_CAT_COLOR = { people: "#10b981", server: "#059669", marketing: "#34d399", tools: "#047857", office: "#6ee7b7", other: "#065f46" };
const SBU_GRADES = ["#10b981", "#059669", "#34d399", "#047857", "#6ee7b7", "#065f46", "#a7f3d0", "#94a3b8"];
const pfPct = (v, dp = 1) => v == null ? "—" : (v * 100).toFixed(dp) + "%";
const pfMonth = m => fmtYM(m);
const pfN = v => v == null ? "—" : fmtShort(v);
const pfRp = v => v == null ? "—" : fmtShortRp(v);
const pfTile = (label, value, sub, cls) => `<div class="kpi ${cls || ""}">
  <div class="kpi-label">${label}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ""}</div>`;

async function pageProduct(el) {
  if (!state.pfTab) state.pfTab = "dash";
  let list = [];
  try { list = await api("/api/products"); }
  catch (e) { el.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  // an SBU that was deleted, or lives in another database, is simply not open
  if (state.pfId && !list.some(p => p.id === state.pfId)) state.pfId = null;
  const cur = list.find(p => p.id === state.pfId);
  const num = id => list.findIndex(p => p.id === id) + 1;

  // the finance report (the NX-Sentimind workbook's sheets) first, the forecast model after the divider
  const tabs = [["dash", t("Dashboard")], ["live", t("Live sheet")], ["rpnl", t("P&L YTD")], ["rcash", t("Cash Flow")], ["rtrack", t("Project Tracker")],
                ["rhealth", t("Health Indicators")], ["rsaas", t("SaaS Performance")], ["rset", t("Report settings")], "|",
                ["overview", t("Forecast model")], ["pnl", t("P&L by month")], ["saas", t("SaaS model")],
                ["server", t("Server cost")], ["target", t("Target & marketing")], ["settings", t("Model settings & drivers")]];
  el.innerHTML = `
    <div class="page-head"><h2>${cur ? `<button class="btn btn-sm" id="pfBack" title="${t("Back to all SBUs")}">&larr; ${t("All SBUs")}</button> ` : ""}${t("SBU")}${cur ? ` ${num(cur.id)}` : ""}
      <span class="muted" style="font-size:13px;font-weight:500">· ${cur ? esc(cur.name) : t("Special Business Unit · is it good, and does it make real profit?")}</span></h2>
      <div class="page-actions">
        ${list.length ? `<select id="pfSwitch" title="${t("Switch SBU")}" style="min-width:240px">
            <option value="">${t("— all SBUs —")}</option>
            ${list.map((p, i) => `<option value="${p.id}" ${p.id === state.pfId ? "selected" : ""}>SBU ${i + 1} · ${esc(p.name)}</option>`).join("")}
          </select>` : ""}
        ${cur ? `<a class="btn" href="/api/products/${cur.id}/report.xlsx?year=${state.year}" title="${t("The six-sheet finance report, like the NX-Sentimind template")}">&#x2913; ${t("Finance report")} ${state.year}</a>
                 <a class="btn" href="/api/products/${cur.id}/workbook" title="${t("Download this SBU's whole model as a workbook")}">&#x2913; ${t("Excel model")}</a>`
              : `<a class="btn" href="/api/products/template">&#x2913; ${t("Blank template")}</a>`}
        ${canWrite() ? `<button class="btn" id="pfImport">&#x2912; ${t("Import Excel")}</button>` : ""}
        ${canWrite() ? `<button class="btn btn-primary" id="pfNew">+ ${t("Launch an SBU")}</button>` : ""}
      </div></div>
    ${cur ? `<div class="tabs" id="pfTabs">${tabs.map(x => x === "|" ? `<span class="pf-tab-div" aria-hidden="true"></span>` :
      `<button data-t="${x[0]}" class="${state.pfTab === x[0] ? "active" : ""}">${x[1]}</button>`).join("")}</div>` : ""}
    <div id="pfBody" class="mt"></div>`;

  // the selector keeps the tab, so P&L of SBU 1 -> P&L of SBU 2 is one change
  const open = (id, keepTab) => { state.pfId = id || null; if (!keepTab) state.pfTab = "dash"; pageProduct(el); };
  const show = async () => {
    const body = $("#pfBody");
    if (!list.length) return pfEmpty(body, () => pageProduct(el));
    if (!cur) return pfPortfolio(body, list, open);
    body.innerHTML = `<div class="card"><div class="empty">${t("Running the numbers…")}</div></div>`;
    if (state.pfTab === "settings") return pfSettings(body, state.pfId, () => pageProduct(el));
    if (state.pfTab === "live") return pfLive(body, state.pfId, () => pageProduct(el));
    if (SBU_REPORT_TABS.includes(state.pfTab)) {
      let R;
      try { R = await api(`/api/products/${state.pfId}/report?year=${state.year}`); }
      catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
      if (!document.body.contains(body)) return;
      if (state.pfTab === "rset") return pfRSettings(body, state.pfId, R, () => pageProduct(el));
      return ({ dash: pfRDash, rpnl: pfRPnl, rcash: pfRCash, rtrack: pfRTrack, rhealth: pfRHealth, rsaas: pfRSaas })[state.pfTab](body, R);
    }
    let a;
    try { a = await api(`/api/products/${state.pfId}/analysis`); }
    catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
    const view = { overview: pfOverview, pnl: pfPnl, saas: pfSaas, server: pfServer, target: pfTarget }[state.pfTab] || pfOverview;
    view(body, a);
  };
  if ($("#pfBack")) $("#pfBack").onclick = () => open(null);
  if ($("#pfSwitch")) $("#pfSwitch").onchange = e => open(e.target.value ? parseInt(e.target.value, 10) : null, true);
  $$("#pfTabs button").forEach(b => b.onclick = () => {
    state.pfTab = b.dataset.t;
    $$("#pfTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  if ($("#pfImport")) $("#pfImport").onclick = () => pfImportModal(cur ? cur.id : null, open);
  if ($("#pfNew")) $("#pfNew").onclick = () => pfLaunchModal(open);
  await show();
}

// Every SBU in one table. "Back" lands here, so going from SBU 1 to SBU 2 is one
// click; the selector at the top jumps straight between SBUs from any tab.
function pfPortfolio(body, list, open) {
  const view = localStorage.getItem("erp.pfView") || "pics";
  const toggle = `<div class="seg-group" id="pfView">
    <button class="seg ${view === "pics" ? "active" : ""}" data-v="pics">${t("Pictures")}</button>
    <button class="seg ${view === "list" ? "active" : ""}" data-v="list">${t("List")}</button></div>`;
  const wireToggle = () => $$("#pfView .seg").forEach(b => b.onclick = () => {
    try { localStorage.setItem("erp.pfView", b.dataset.v); } catch (e) { /* private window */ }
    pfPortfolio(body, list, open);
  });
  if (view === "pics") {
    // SBU type as sections you can toggle, like the sectors on Project Details
    if (state.pfType == null) state.pfType = "";
    const typed = list.map((p, i) => ({ ...p, n: i + 1 }));
    const tKey = p => SBU_TYPES[p.sbu_type] ? p.sbu_type : "none";
    const counts = {};
    typed.forEach(p => { counts[tKey(p)] = (counts[tKey(p)] || 0) + 1; });
    if (state.pfType && !counts[state.pfType]) state.pfType = "";
    const shown = typed.filter(p => !state.pfType || tKey(p) === state.pfType);
    const chips = `<div class="seg-group sector-filter" id="pfTypes">
      <button class="seg ${!state.pfType ? "active" : ""}" data-k="">${t("All types")} (${typed.length})</button>
      ${Object.keys(SBU_TYPES).map(k => `<button class="seg ${state.pfType === k ? "active" : ""}" data-k="${k}" ${counts[k] ? "" : "disabled"}>${esc(t(SBU_TYPES[k]))} (${counts[k] || 0})</button>`).join("")}
      ${counts.none ? `<button class="seg ${state.pfType === "none" ? "active" : ""}" data-k="none">${t("Not typed")} (${counts.none})</button>` : ""}</div>`;
    body.innerHTML = `<div class="hc-bar">${chips}${toggle}</div>
      <p class="muted" style="margin:-4px 0 10px;font-size:12.5px">${list.length} SBU · ${t("pick one on the right, double-click or press Open to go in")}</p>
      <div id="pfChooser"></div>`;
    wireToggle();
    $$("#pfTypes .seg").forEach(b => b.onclick = () => { state.pfType = b.dataset.k; pfPortfolio(body, list, open); });
    heroChooser($("#pfChooser"), {
      kind: "product", items: shown,
      badge: p => SBU_TYPES[p.sbu_type] ? `<em class="hc-type">${esc(t(SBU_TYPES[p.sbu_type]))}</em>` : "",
      title: "SBU", question: t("Choose your Special Business Unit:"), goLabel: t("Open SBU"),
      stage: p => ({
        eyebrow: `SBU ${p.n}${p.code ? " · " + esc(p.code) : ""}${p.sbu_type ? " · " + esc(sbuTypeLabel(p.sbu_type)) : ""} · ${esc(p.company_code || "")} · ${esc(t(p.stage || ""))}`,
        desc: p.notes ? esc(p.notes) : `${p.launch_month ? `${t("Launched")} ${esc(pfMonth(p.launch_month))}` : t("Not launched yet")}${p.target_year ? ` · ${t("must be profitable by")} ${p.target_year}` : ""}.`,
        traits: pfTraits(p),
        actions: `<button class="hc-btn primary" data-act="open">${t("Open the SBU dashboard")} &rarr;</button>
          ${canWrite() ? `<button class="hc-btn" data-act="edit">&#9998; ${t("Edit SBU & picture")}</button>` : ""}
          <button class="hc-btn" data-act="model">${t("Model settings & drivers")}</button>`,
      }),
      wire: (p, stage) => $$("[data-act]", stage).forEach(b => b.onclick = () => {
        if (b.dataset.act === "model") { state.pfTab = "settings"; open(p.id, true); }
        else if (b.dataset.act === "edit") pfEditModal(p, () => open(null));
        else open(p.id);
      }),
      more: async p => pfReportTraits(await api(`/api/products/${p.id}/report?year=${state.year}`)),
      open: p => open(p.id),
    });
    return;
  }
  body.innerHTML = `<div class="hc-bar"><span></span>${toggle}</div><div class="card">
    <h3>${t("All SBUs")} <span class="muted" style="font-weight:500">· ${list.length}</span></h3>
    <p class="muted" style="margin-top:-6px">${t("Click an SBU to open it. The selector at the top switches SBU from any tab.")}</p>
    <div class="pf-scroll"><table class="tbl">
      <thead><tr><th style="width:52px"></th><th>${t("SBU")}</th><th>${t("SBU type")}</th><th>${t("Company")}</th><th>${t("Stage")}</th><th>${t("Verdict")}</th>
        <th>${t("Break-even month")}</th><th class="num">${t("Funding required")}</th><th></th></tr></thead>
      <tbody>${list.map((p, i) => `<tr class="pf-row" data-id="${p.id}" style="cursor:pointer">
        <td class="ent-cell">${entThumb("product", p.id, p.image_v, p.name, 38, artKey("product", p))}</td>
        <td><b>${esc(p.name)}</b><br><span class="muted"><b>SBU ${i + 1}</b>${p.code ? " · " + esc(p.code) : ""}</span></td>
        <td>${esc(sbuTypeLabel(p.sbu_type)) || `<span class="muted">—</span>`}</td>
        <td>${esc(p.company_code || "")}</td>
        <td><span class="pf-stage">${esc(t(p.stage || ""))}</span></td>
        <td><span class="pill ${PF_VERDICT_CLS[p.verdict] || "inactive"}">${esc(t(PF_VERDICT_LABEL[p.verdict] || p.verdict || ""))}</span></td>
        <td>${p.break_even_month ? pfMonth(p.break_even_month) : "—"}</td>
        <td class="num">${pfRp(p.funding_required)}</td>
        <td class="num"><button class="btn btn-sm">${t("Open")} &rarr;</button></td></tr>`).join("")}</tbody></table></div></div>`;
  $$("#pfBody .pf-row").forEach(tr => tr.onclick = () => open(parseInt(tr.dataset.id, 10)));
  wireToggle();
}

// The menu that changes an SBU's picture - like the Investment Center's editor:
// the picture (a painted scene or an upload, saved at once) and the SBU's name,
// type and stage. Drivers and cost lines stay in Model settings & drivers.
function pfEditModal(p, onDone) {
  openModal(`${entImageField("product", p)}
    <div class="form-grid">
      <label>${t("SBU name")} <input id="peName" value="${esc(p.name)}"></label>
      <label>${t("Code")} <input id="peCode" value="${esc(p.code || "")}"></label>
      <label>${t("SBU type")} <select id="peType">${sbuTypeOptions(p.sbu_type || "")}</select></label>
      <label>${t("Stage")} <select id="peStage">${["idea", "build", "launch", "growth", "sunset"].map(x =>
        `<option value="${x}" ${x === p.stage ? "selected" : ""}>${esc(t(x))}</option>`).join("")}</select></label>
      <label class="full">${t("Notes")} <input id="peNotes" value="${esc(p.notes || "")}"></label>
    </div>
    <p class="muted" style="font-size:12px">${t("Drivers, cost lines and linked projects stay in Model settings & drivers.")}</p>
    <div class="form-actions"><button class="btn btn-primary" id="peSave">${t("Save")}</button></div>`,
    { title: `${t("Edit SBU")} — ${p.name}` });
  // a picture is saved the moment it is picked, so the page behind follows at once
  wireEntImageField($("#modalRoot"), p.name, () => onDone());
  $("#peSave").onclick = async () => {
    try {
      await api(`/api/products/${p.id}`, { method: "PUT", json: {
        name: $("#peName").value, code: $("#peCode").value, sbu_type: $("#peType").value || null,
        stage: $("#peStage").value, notes: $("#peNotes").value } });
      toast(t("SBU saved")); closeModal(); onDone();
    } catch (e) { toast(e.message, true); }
  };
}

// what the chooser says under an SBU's name: the model's verdict first, then -
// once its finance report is read - how much of the cost budget is used and the
// indicators that are KRITIS or AMAN
function pfTraits(p) {
  const v = p.verdict || "NO_DATA", out = [];
  const tone = { PROFITABLE: "good", PROFITABLE_NOT_PAID_BACK: "watch", NOT_PROFITABLE: "bad", ERROR: "bad" }[v] || "info";
  out.push({ tone, html: `${t("Model verdict")}: <b>${esc(t(PF_VERDICT_LABEL[v] || v))}</b>` });
  if (v !== "NO_DATA" && v !== "ERROR") out.push(p.break_even_month
    ? { tone: "good", html: `${t("Breaks even in")} <b>${esc(pfMonth(p.break_even_month))}</b>` }
    : { tone: "bad", html: t("No break-even inside the model's horizon") });
  if (p.funding_required > 0) out.push({ tone: "info", html: `${t("Needs")} <b>${pfRp(p.funding_required)}</b> ${t("of funding before it pays back")}` });
  return out;
}
function pfReportTraits(R) {
  const cost = x => (x.cogs || 0) + (x.opex || 0) + (x.da || 0);
  const spent = cost(R.pnl.ytd.actual), full = cost(R.pnl.full.budget), pace = cost(R.pnl.ytd.budget);
  const out = [full
    ? { tone: spent > full ? "bad" : spent > pace ? "watch" : "good",
        html: `<b>${Math.round(100 * spent / full)}%</b> ${t("of the year's cost budget used")} (${fmtShortRp(spent)} / ${fmtShortRp(full)})` }
    : { tone: "watch", html: t("No cost budget on this SBU's projects yet") }];
  const measured = R.indicators.filter(i => i.value != null);
  measured.filter(i => i.status === "critical").slice(0, 2).forEach(i =>
    out.push({ tone: "bad", html: `${esc(i.label)}: <b>${sbuVal(i.value, i.unit, i.status)}</b>` }));
  measured.filter(i => i.status === "safe").slice(0, 2).forEach(i =>
    out.push({ tone: "good", html: `${esc(i.label)}: <b>${sbuVal(i.value, i.unit, i.status)}</b>` }));
  const c = { safe: 0, watch: 0, critical: 0 };
  R.indicators.forEach(i => { c[i.status] = (c[i.status] || 0) + 1; });
  out.push({ tone: "info", html: `${c.critical} KRITIS · ${c.watch} PERHATIAN · ${c.safe} AMAN` });
  return out;
}

// Set an SBU up from Excel. Into an open SBU the file REPLACES its model; with no
// SBU open it creates a new one. The server applies nothing when any row is wrong.
function pfImportModal(pid, onDone) {
  const into = !!pid;
  const cid = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  openModal(`
    <p class="muted" style="margin-top:0">${into
      ? t("Upload an SBU model workbook. It replaces this SBU's drivers, cost lines, one-offs, CAPEX and linked projects with what the file says.")
      : t("Upload a filled-in SBU model workbook to create a new SBU from it.")}
      <a href="${into ? `/api/products/${pid}/workbook` : "/api/products/template"}">${into ? t("Download this SBU as a workbook first") : t("Download the blank template")}</a></p>
    <form id="sbuImp" style="display:flex;flex-direction:column;gap:12px">
      ${into ? "" : `<label>${t("Company, when the file does not name one")} <select name="company_id">${companyOptions(cid)}</select></label>`}
      <label>${t("Excel file")} <input type="file" name="file" accept=".xlsx,.xlsm" required></label>
      <div class="form-actions"><button class="btn btn-primary" type="submit">${t("Import")}</button></div>
    </form>
    <div id="sbuImpResult"></div>`, { title: into ? t("Import the SBU model from Excel") : t("New SBU from Excel"), small: true });
  $("#sbuImp").addEventListener("submit", async e => {
    e.preventDefault();
    if (into && !confirm(t("This replaces the SBU's whole model with the file's. Continue?"))) return;
    const out = $("#sbuImpResult");
    out.innerHTML = `<p class="muted">${t("Reading the file…")}</p>`;
    try {
      const res = await api(into ? `/api/products/${pid}/import` : "/api/products/import", { method: "POST", body: new FormData(e.target) });
      if (!res.ok) {
        out.innerHTML = `<p class="neg"><b>${t("Nothing was imported — fix these and upload again:")}</b></p>
          <ul>${(res.errors || []).map(x => `<li class="neg">${esc(x)}</li>`).join("")}</ul>`;
        return;
      }
      const sm = res.summary || {};
      toast(`${t("Imported")}: ${sm.cost_lines || 0} ${t("cost lines")}, ${sm.oneoffs || 0} ${t("one-offs")}, ${sm.capex || 0} CAPEX, ${sm.projects || 0} ${t("linked projects")}`);
      closeModal();
      onDone(res.id);
    } catch (err) { out.innerHTML = `<p class="neg">${esc(err.message)}</p>`; }
  });
}

function pfEmpty(body, reload) {
  body.innerHTML = `<div class="pf-two">
    <div class="card"><h3>${t("Start from a blank SBU")}</h3>
      <p class="muted">${t("Name it, link the ledger project it spends from, then set the drivers: team cost, marketing, price per user, churn and server cost.")}</p>
      ${canWrite() ? `<div class="form-actions"><button class="btn" id="pfXl">&#x2912; ${t("From an Excel file")}</button> <button class="btn" id="pfBlank">+ ${t("Launch an SBU")}</button></div>` : ""}</div>
    <div class="card"><h3>${t("Use the NX-01 model from your Excel")}</h3>
      <p class="muted">${t("Loads the drivers from “NX Plan Analysis 2026-2027” — team salary, food per working day, subscriptions, the Sep-26 marketing plan, the Rp 860 jt December termin and the CAPEX register — and links project NX-01 so Jan–Jul come straight from the ledger.")}</p>
      ${canWrite() ? `<div class="form-actions"><button class="btn btn-primary" id="pfTpl">${t("Load the NX-01 model")}</button></div>` : ""}</div>
  </div>`;
  const go = tpl => pfLaunchModal(id => { state.pfId = id; state.pfTab = "dash"; reload(); }, tpl);
  if ($("#pfBlank")) $("#pfBlank").onclick = () => go("");
  if ($("#pfXl")) $("#pfXl").onclick = () => pfImportModal(null, id => { state.pfId = id; state.pfTab = "dash"; reload(); });
  if ($("#pfTpl")) $("#pfTpl").onclick = () => go("nx01");
}

function pfLaunchModal(onDone, template = "") {
  const cid = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  const nx = template === "nx01";
  openModal(`<div class="form-grid">
      <label>${t("SBU name")} <input id="plName" value="${nx ? "NX-01 Sentimind — Media Monitoring" : ""}" placeholder="Product 1"></label>
      <label>${t("Code")} <input id="plCode" placeholder="SBU-01"></label>
      <label>${t("Company")} <select id="plCo">${companyOptions(cid)}</select></label>
      <label>${t("SBU type")} <select id="plType">${sbuTypeOptions(nx ? "saas" : "")}</select></label>
      <label>${t("Stage")} <select id="plStage">${["idea", "build", "launch", "growth", "sunset"].map(x =>
        `<option value="${x}" ${x === (nx ? "launch" : "build") ? "selected" : ""}>${esc(t(x))}</option>`).join("")}</select></label>
      <label>${t("Launch month")} <input type="month" id="plLaunch" value="${nx ? "2026-01" : new Date().toISOString().slice(0, 7)}"></label>
      <label>${t("Must be profitable by (year)")} <input type="number" id="plYear" value="${nx ? 2027 : new Date().getFullYear() + 1}"></label>
      <label class="full">${t("Start from")} <select id="plTpl">
        <option value="" ${nx ? "" : "selected"}>${t("A blank SBU")}</option>
        <option value="nx01" ${nx ? "selected" : ""}>${t("The NX-01 model from “NX Plan Analysis 2026-2027” (links project NX-01 if it exists)")}</option>
      </select></label>
    </div>
    <div class="form-actions"><button class="btn btn-primary" id="plGo">${t("Launch")}</button></div>`,
    { title: t("Launch an SBU") });
  $("#plGo").onclick = async () => {
    try {
      const r = await api("/api/products", { json: {
        name: $("#plName").value, code: $("#plCode").value, company_id: parseInt($("#plCo").value, 10),
        stage: $("#plStage").value, launch_month: $("#plLaunch").value, sbu_type: $("#plType").value || null,
        target_year: parseInt($("#plYear").value, 10), template: $("#plTpl").value,
      }});
      toast($("#plTpl").value === "nx01"
        ? (r.linked_project_id ? t("SBU launched from the NX-01 model and linked to project NX-01")
                               : t("SBU launched from the NX-01 model — no NX-01 project found to link"))
        : t("SBU launched"));
      closeModal(); onDone(r.id);
    } catch (e) { toast(e.message, true); }
  };
}

/* ---- pictures beside an SBU or an initiative ------------------------------ */
// Painted scenes (static/assets/art) stand for an SBU or an initiative until a
// picture of its own is uploaded. An SBU gets one by id unless one is chosen in
// its settings; an initiative by its category. [key, title, story, focus-x]
const ART = {
  product: [
    ["watchtower", "The Watchtower", "sees every signal before the market does.", "40%"],
    ["forge", "The Forge", "where the product is hammered into shape.", "45%"],
    ["harbor", "The Harbor", "where the goods leave and the money comes home.", "50%"],
    ["citadel", "The Citadel", "stone by stone, the infrastructure that holds a region up.", "52%"],
    ["observatory", "The Observatory", "reads the sky of data and charts the course.", "45%"],
    ["caravan", "The Caravan", "carries the offer to new markets across the sand.", "50%"],
  ],
  investment: [
    ["orchard", "The Orchard", "plant today, harvest leaders in five years.", "62%"],
    ["bridge", "The Bridge", "two banks, one road — a partnership carries both sides.", "50%"],
    ["laboratory", "The Alchemist's Tower", "research that turns lead into a new line of business.", "51%"],
    ["village", "The Village Well", "money that comes back as goodwill.", "50%"],
    ["keep", "The Banner Keep", "ground taken, and held.", "52%"],
    ["windmill", "The Windmill", "the reserve that keeps on grinding.", "45%"],
  ],
  project: [
    ["scaffold", "The Raising", "stone by stone, the work goes up.", "50%"],
    ["aqueduct", "The Aqueduct", "public works that carry a city for a hundred years.", "50%"],
    ["academy", "The Academy", "where the research is written and the advice is weighed.", "50%"],
    ["signal", "The Signal Towers", "systems that carry the message from hill to hill.", "50%"],
    ["festival", "The Festival", "a night the whole town remembers.", "50%"],
    ["herald", "The Herald's Square", "the message, written large where everyone passes.", "50%"],
    ["quarry", "The Quarry", "raw material, cut to the plan.", "50%"],
    ["townhall", "The Town Hall", "the client's house, where the contract is signed.", "50%"],
  ],
  // an invoice's road from our desk to the client's treasury and back as money
  money: [
    ["courier", "The Courier Road", "the invoice rides out to the client.", "50%"],
    ["tollgate", "The Toll Gate", "every gate wants its stamp before it opens.", "50%"],
    ["treasury", "The Treasury", "where the SPM and the SP2D are signed.", "50%"],
    ["market", "The Market", "where the deal was struck.", "50%"],
    ["customs", "The Customs House", "papers checked, cargo cleared.", "50%"],
    ["ferry", "The Ferry", "the money crossing back to our bank.", "50%"],
  ],
};
const ART_PREFIX = { product: "sbu", investment: "inv", project: "prj", money: "bill" };
const INV_ART = { scholarship: "orchard", partnership: "bridge", rnd: "laboratory", csr: "village", strategic: "keep", other: "windmill" };
function artKey(kind, rec) {
  const keys = ART[kind].map(a => a[0]);
  if (rec && keys.includes(rec.art)) return rec.art;
  if (kind === "investment") return INV_ART[rec && rec.category] || "windmill";
  return keys[Math.max(0, ((rec && rec.id) || 1) - 1) % keys.length];
}
const artInfo = (kind, key) => ART[kind].find(a => a[0] === key) || ART[kind][0];
const artUrl = (kind, key) => `/static/assets/art/${ART_PREFIX[kind]}-${key}.webp`;
// what it looks like: its own upload, else (an invoice) its project's upload,
// else its painted scene
const ownPic = (kind, rec) => rec.image_v ? `/api/images/${kind}/${rec.id}?v=${encodeURIComponent(rec.image_v)}`
  : kind === "money" && rec.project_image_v ? `/api/images/project/${rec.project_id}?v=${encodeURIComponent(rec.project_image_v)}` : null;
const entPic = (kind, rec) => ownPic(kind, rec) || artUrl(kind, artKey(kind, rec));
const artFocus = (kind, rec) => ownPic(kind, rec) ? "50% 50%" : `${artInfo(kind, artKey(kind, rec))[3]} 50%`;

// The uploaded picture, else the painted scene, else the name's initials in the
// same square so the list stays lined up.
function entThumb(kind, id, v, name, size = 38, art = null) {
  if (v) return `<img class="ent-thumb" style="width:${size}px;height:${size}px" src="/api/images/${kind}/${id}?v=${encodeURIComponent(v)}" alt="" loading="lazy">`;
  if (art) return `<img class="ent-thumb" style="width:${size}px;height:${size}px" src="${artUrl(kind, art)}" alt="" loading="lazy">`;
  const ini = String(name || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
  return `<span class="ent-thumb ent-ini" style="width:${size}px;height:${size}px;font-size:${Math.round(size * .36)}px">${esc(ini)}</span>`;
}
// Shrink in the browser before sending: a phone photo becomes a few dozen KB.
async function entImageBlob(file, max = 1280) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error(t("That file is not a picture the browser can read"))); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    let blob = await new Promise(r => c.toBlob(r, "image/webp", 0.86));
    if (!blob || blob.type !== "image/webp" || blob.size > 1400000) blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.84));
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
async function entImageUpload(kind, id, blob) {
  const fd = new FormData();
  fd.append("file", blob, blob.type === "image/jpeg" ? "picture.jpg" : blob.type === "image/png" ? "picture.png" : "picture.webp");
  return api(`/api/images/${kind}/${id}`, { method: "POST", body: fd });
}
// Picture control for a form: pick one of the painted scenes, or upload a picture
// of its own, which is shown instead of the scene. With an id every change is
// saved at once; for a new record both wait (field.pending / field.pendingArt)
// until the record exists.
function entImageField(kind, rec) {
  rec = rec || {};
  const id = rec.id || null, v = rec.image_v || null, cur = artKey(kind, rec);
  return `<div class="ent-img-field" data-kind="${kind}" data-id="${id || ""}" data-v="${esc(v || "")}">
    <span class="ent-img-prev">${entThumb(kind, id, v, rec.name, 72, cur)}</span>
    <div class="ent-img-body">
      <div class="ent-img-lbl"><b>${t("Picture")}</b> <span class="muted">· ${t("a painted scene, or a picture of its own")}</span></div>
      <div class="ent-art-pick" data-cur="${cur}">${ART[kind].map(([k, title]) => `<button type="button" class="ent-art ${k === cur && !v ? "on" : ""}" data-art="${k}" title="${esc(t(title))}">
        <img src="${artUrl(kind, k)}" alt="${esc(t(title))}"></button>`).join("")}</div>
      <div class="ent-img-acts"><label class="btn btn-sm" style="cursor:pointer">&#x2912; <span class="ent-up-t">${t(v ? "Change my picture" : "Upload my own picture")}</span>
          <input type="file" class="ent-img-file" accept="image/png,image/jpeg,image/webp,image/gif" hidden></label>
        <button type="button" class="btn btn-sm btn-ghost ent-img-del" ${v ? "" : "hidden"}>${t("Remove my picture")}</button></div>
      <div class="muted" style="font-size:11.5px;margin-top:4px">${t("An uploaded picture is shown instead of the scene. PNG, JPG, WebP or GIF — resized to 1280 px.")}${id ? "" : " " + t("It is saved together with the new record.")}</div></div>
  </div>`;
}
function wireEntImageField(root, name, onChange) {
  const box = root.querySelector(".ent-img-field");
  if (!box) return null;
  const kind = box.dataset.kind, id = box.dataset.id;
  const prev = box.querySelector(".ent-img-prev"), del = box.querySelector(".ent-img-del");
  let v = box.dataset.v || null, art = box.querySelector(".ent-art-pick").dataset.cur;
  // One picture at a time: an uploaded picture, or one painted scene. The
  // highlighted scene is the one in use, so none is lit while an upload shows.
  const mark = key => box.querySelectorAll(".ent-art").forEach(x => x.classList.toggle("on", x.dataset.art === key));
  const draw = src => {
    prev.innerHTML = src ? `<img class="ent-thumb" style="width:72px;height:72px" src="${src}" alt="">` : entThumb(kind, id, v, name, 72, art);
    box.querySelector(".ent-up-t").textContent = t(src || v ? "Change my picture" : "Upload my own picture");
  };
  box.querySelectorAll(".ent-art").forEach(b => b.onclick = async () => {
    try {
      // picking a scene replaces an uploaded picture - before, the upload kept
      // winning, so a new scene was saved but never showed
      if (id && v) {
        if (!confirm(t("Use this painted scene instead of the uploaded picture? The uploaded picture is removed."))) return;
        await api(`/api/images/${kind}/${id}`, { method: "DELETE" });
        v = null;
      }
      box.pending = null;
      del.hidden = true;
      if (id) await api(`/api/images/${kind}/${id}/art`, { method: "PUT", json: { art: b.dataset.art } });
      else box.pendingArt = b.dataset.art;
      art = b.dataset.art;
      mark(art);
      draw();
      if (id) { toast(t("Picture saved")); if (onChange) onChange(v); }
    } catch (err) { toast(err.message, true); }
  });
  box.querySelector(".ent-img-file").onchange = async e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const blob = await entImageBlob(file, 1280);
      if (!id) {
        box.pending = blob;
        draw(URL.createObjectURL(blob));
        del.hidden = false;
        mark(null);
        return;
      }
      const r = await entImageUpload(kind, id, blob);
      v = r.v;
      draw();
      del.hidden = false;
      mark(null);
      toast(t("Picture saved"));
      if (onChange) onChange(r.v);
    } catch (err) { toast(err.message, true); }
  };
  del.onclick = async () => {
    if (!id) { box.pending = null; draw(); del.hidden = true; mark(art); return; }
    if (!confirm(t("Remove this picture? The painted scene is shown again."))) return;
    try {
      await api(`/api/images/${kind}/${id}`, { method: "DELETE" });
      v = null;
      draw();
      del.hidden = true;
      mark(art);
      toast(t("Picture removed"));
      if (onChange) onChange(null);
    } catch (err) { toast(err.message, true); }
  };
  return box;
}

/* ---- the chooser: one SBU / initiative large, every one as a picture card ---- */
// Laid out like a strategy game's "choose your culture" screen: the chosen one's
// picture with painted edges on the left, its story and its strong and weak
// points under it, and every one of them as a picture card on the right.
// o = { kind, items, title, question, goLabel, stage(x) -> {eyebrow, desc, traits, actions},
//       wire(x, stageEl), more(x) -> Promise<traits>, badge(x), open(x) }
const hcTrait = tr => `<li class="hc-${tr.tone || "info"}">${tr.html}</li>`;
function heroChooser(box, o) {
  const items = o.items;
  if (!state.hcSel) state.hcSel = {};
  let cur = items.find(x => x.id === state.hcSel[o.kind]) || items[0];
  const hcCard = x => `<button type="button" class="hc-card" data-id="${x.id}" title="${esc(x.name)}">
        <img src="${entPic(o.kind, x)}" alt="" loading="lazy" style="object-position:${artFocus(o.kind, x)}">
        ${o.badge ? o.badge(x) : ""}<span>${esc(x.name)}</span></button>`;
  box.innerHTML = `<div class="hc hc-${o.kind}">
    <div class="hc-stage"></div>
    <div class="hc-side">
      <div class="hc-side-title">${esc(o.title)}</div>
      <div class="hc-side-q">${esc(o.question)}</div>
      <div class="hc-grid">${o.groups
        ? o.groups.map(g => `<div class="hc-group" style="--sc:${esc(g.color || "#9aa6b1")}"><b>${esc(g.name)}</b><span>${g.items.length}</span></div>${g.items.map(hcCard).join("")}`).join("")
        : items.map(hcCard).join("")}</div>
      <div class="hc-foot">
        <button type="button" class="hc-arrow" data-step="-1" title="${t("Previous")}">&#8592;</button>
        <button type="button" class="hc-go">${esc(o.goLabel)} &rarr;</button>
        <button type="button" class="hc-arrow" data-step="1" title="${t("Next")}">&#8594;</button>
      </div>
    </div></div>`;
  const stage = $(".hc-stage", box);
  const pick = (x, scroll) => {
    cur = x;
    state.hcSel[o.kind] = x.id;
    $$(".hc-card", box).forEach(c => {
      c.classList.toggle("on", +c.dataset.id === x.id);
      if (scroll && +c.dataset.id === x.id) c.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    const s = o.stage(x), art = artInfo(o.kind, artKey(o.kind, x));
    stage.innerHTML = `<div class="hc-art"><img src="${entPic(o.kind, x)}" alt=""></div>
      <div class="hc-copy">
        <div class="hc-eyebrow">${s.eyebrow}</div>
        <h2 class="hc-name">${esc(x.name)}</h2>
        ${ownPic(o.kind, x) ? "" : `<div class="hc-story">${esc(t(art[1]))} — ${esc(t(art[2]))}</div>`}
        ${s.desc ? `<p class="hc-desc">${s.desc}</p>` : ""}
        <ul class="hc-traits">${(s.traits || []).map(hcTrait).join("")}</ul>
        <ul class="hc-traits hc-more"></ul>
        ${s.actions ? `<div class="hc-actions">${s.actions}</div>` : ""}
      </div>`;
    if (o.wire) o.wire(x, stage);
    if (o.more) {
      $(".hc-more", stage).innerHTML = `<li class="hc-info muted">${t("Reading…")}</li>`;
      o.more(x).then(list => {
        if (cur !== x || !document.body.contains(stage)) return;
        $(".hc-more", stage).innerHTML = (list || []).map(hcTrait).join("");
      }).catch(e => { if (cur === x) $(".hc-more", stage).innerHTML = hcTrait({ tone: "bad", html: esc(e.message) }); });
    }
  };
  const byId = c => items.find(x => x.id === +c.dataset.id);
  $$(".hc-card", box).forEach(c => {
    c.onclick = () => pick(byId(c));
    c.ondblclick = () => o.open(byId(c));
  });
  $$(".hc-arrow", box).forEach(b => b.onclick = () => {
    const n = items.length;
    pick(items[(items.indexOf(cur) + +b.dataset.step + n) % n], true);
  });
  $(".hc-go", box).onclick = () => o.open(cur);
  pick(cur);
}

/* ---- SBU finance report (the NX-Sentimind workbook, from the ledger) -------- */
// Six views in the workbook's order - Dashboard, P&L YTD, Cash Flow, Project
// Tracker, Health Indicators, SaaS Performance - and the settings the ledger
// cannot supply. Every number that is a fact is a posted journal line on the
// SBU's linked projects; anything typed in Report settings is marked as such.
const SBU_STATUS = { safe: ["🟢 AMAN", "sbu-safe"], watch: ["🟡 PERHATIAN", "sbu-watch"], critical: ["🔴 KRITIS", "sbu-crit"] };
const SBU_TILE_CLS = ["t-navy", "t-blue", "t-teal", "t-green", "t-amber", "t-deep", "t-red", "t-cyan"];
const SBU_REPORT_TABS = ["dash", "rpnl", "rcash", "rtrack", "rhealth", "rsaas", "rset"];

function sbuPct(v, d = 2) { return v == null ? "—" : `${(v * 100).toFixed(d).replace(".", ",")}%`; }
function sbuVal(v, unit, status) {
  if (v == null) return unit === "months" && status === "safe" ? t("no net burn") : "—";
  if (unit === "rp") return fmtRp(v);
  if (unit === "pct") return sbuPct(v);
  if (unit === "months") return `~ ${Math.round(v)} ${t("Bulan")}`;
  if (unit === "x") return `${v.toFixed(2).replace(".", ",")}x`;
  if (unit === "days") return `${Math.round(v)} ${t("Hari")}`;
  return fmt(v);
}
function sbuLimit(v, unit, dir) {
  if (v == null) return "—";
  const sign = dir === "high" ? "≥ " : "≤ ";
  return sign + (unit === "rp" ? fmt(v) : unit === "pct" ? sbuPct(v) : unit === "months" ? `${v} ${t("Bulan")}`
    : unit === "days" ? `${v} ${t("Hari")}` : `${v}x`);
}
function sbuStatus(s) { const [l, c] = SBU_STATUS[s] || ["—", ""]; return `<span class="sbu-status ${c}">${l}</span>`; }
function sbuBanner(R, sheet) {
  return `<div class="sbu-banner"><div><b>${esc((R.title || "").toUpperCase())}  |  ${esc(sheet)}</b>
      ${R.subtitle ? `<span>${esc(R.subtitle)}</span>` : ""}</div>
    <div class="sbu-banner-r">${t("Update")}: ${fmtDate(R.generated)}  |  ${esc(R.quarter || "—")}
      <br><span>${R.through ? `${t("closed through")} ${esc(R.through_label)}` : t("no closed month in this year yet")}</span></div></div>`;
}
const sbuSrc = s => s && s !== "computed" && s !== "project" ? `<span class="sbu-src" title="${esc(t("where this number comes from"))}">${esc(t(s))}</span>` : "";

/* ---- DASHBOARD -------------------------------------------------------------- */
function pfRDash(body, R) {
  const tile = (x, i) => `<div class="sbu-tile ${SBU_TILE_CLS[i]}">
    <div class="sbu-tile-l">${esc(x.label)}</div>
    <div class="sbu-tile-v" title="${x.unit === "rp" && x.value != null ? fmtRp(x.value) : ""}">${sbuVal(x.value, x.unit, x.status)}</div>
    <div class="sbu-tile-s">${esc(fmtDatesIn(x.sub || ""))}</div></div>`;
  body.innerHTML = `${sbuBanner(R, "FINANCIAL DASHBOARD EKSEKUTIF")}
    <div id="sbuLiveDash" class="mt"></div>
    <div class="sbu-tiles">${R.tiles.map(tile).join("")}</div>
    <div class="card mt sbu-card"><div class="sbu-sec">🚦  ${t("INDIKATOR KESEHATAN KEUANGAN")} — ${esc(R.title)} ${esc(R.quarter)}</div>
      ${sbuHealthTable(R.dashboard_indicators, true)}
      ${sbuLegend()}</div>
    ${R.projects.length ? "" : `<div class="card mt"><p class="neg">${t("This SBU has no linked projects, so there is no ledger behind the report. Link its projects on Model settings & drivers.")}</p></div>`}`;
  if (state.pfId) sbuLiveDashCard($("#sbuLiveDash"), state.pfId);
}
function sbuLegend() {
  return `<div class="sbu-legend"><span class="sbu-status sbu-safe">🟢 AMAN = ${t("Dalam target")}</span>
    <span class="sbu-status sbu-watch">🟡 PERHATIAN = ${t("Perlu monitoring")}</span>
    <span class="sbu-status sbu-crit">🔴 KRITIS = ${t("Tindakan segera")}</span>
    <span class="muted">${t("Perbarui setiap tutup bulan")}</span></div>`;
}
function sbuHealthTable(list, compact) {
  return `<div class="pf-scroll"><table class="tbl sbu-health">
    <thead><tr><th>${t("Indikator")}</th><th class="num">${t("Nilai Aktual")}</th><th>${compact ? "Target 🟢" : t("Batas AMAN (🟢)")}</th>
      <th>${compact ? "Batas Min 🟡" : t("Batas PERHATIAN (🟡)")}</th><th>${t("Status")}</th><th style="min-width:280px">${compact ? t("Catatan & Rekomendasi Direksi") : t("Interpretasi & Tindakan")}</th></tr></thead>
    <tbody>${list.map(i => `<tr>
      <td><b>${esc(t(i.label))}</b>${i.source === "entered" ? ` ${sbuSrc("entered")}` : ""}</td>
      <td class="num sbu-v-${i.status}"><b>${sbuVal(i.value, i.unit, i.status)}</b></td>
      <td class="muted">${sbuLimit(i.safe, i.unit, i.direction)}</td><td class="muted">${sbuLimit(i.attention, i.unit, i.direction)}</td>
      <td>${sbuStatus(i.status)}</td><td class="sbu-note">${esc(fmtDatesIn(i.note))}</td></tr>`).join("")}</tbody></table></div>`;
}

/* ---- (v1.12b) the SBU's live Google Sheet ----------------------------------
   The sheet is the SBU's own database: the server reads it (read only) each
   time the tab opens - Rincian Pengeluaran + Pendapatan - and the dashboard
   shows it. Other links (Drive folders, docs, reports) sit next to it. */
const SBU_LINK_IC = { sheet: "&#9638;", doc: "&#9636;", slides: "&#9645;", form: "&#9745;", folder: "&#128449;", drive: "&#11034;", web: "&#8599;" };
const SBU_KIND = { expense: "Expense", capex: "Capex", deposit: "Deposit", balance: "Balance sheet", revenue: "Revenue" };
function sbuLinkChips(L) {
  const all = (L.live_url ? [{ label: t("Live sheet"), url: L.live_url, kind: "sheet", live: true }] : []).concat(L.links || []);
  if (!all.length) return "";
  return `<div class="lv-links">${all.map(x => `<a class="lv-link ${x.live ? "live" : ""}" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer"
      title="${esc(x.url)}"><span>${SBU_LINK_IC[x.kind] || SBU_LINK_IC.web}</span>${esc(x.label)}</a>`).join("")}</div>`;
}
function sbuLiveLoad(pid, refresh, year) {
  return api(`/api/products/${pid}/live?year=${year || state.pfLiveYear || state.year}${refresh ? "&refresh=1" : ""}`);
}
function sbuLiveTiles(L) {
  const T = L.totals;
  const tile = (lbl, v, sub, cls) => `<div class="lv-tile ${cls || ""}"><span>${esc(lbl)}</span><b title="${fmtRp(v)}">${fmtShortRp(v)}</b><small>${esc(sub || "")}</small></div>`;
  return `<div class="lv-tiles">
    ${tile(t("Revenue"), T.revenue, `${L.count.revenues} ${t("line(s)")}`, "rev")}
    ${tile(t("Total expenses"), T.expense, T.expense_pct != null ? `${T.expense_pct}% ${t("of revenue")}` : `${L.count.expenses} ${t("line(s)")}`, "exp")}
    ${tile(t("Profit (loss)"), T.profit, T.margin_pct != null ? `${T.margin_pct}% ${t("margin")}` : "", T.profit < 0 ? "neg" : "pos")}
    ${tile("Capex", T.capex, t("asset purchases"))}
    ${tile("Deposit", T.deposit, t("balance sheet"))}
    ${tile(t("Average expense / month"), T.avg_month_expense, `${T.months_with_data} ${t("month(s) with data")}`)}
  </div>`;
}
function sbuLiveBars(L) {
  const max = Math.max(1, ...L.months.map(m => Math.max(m.revenue, m.expense)));
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `<div class="lv-chart">${L.months.map(m => `<div class="lv-col" title="${MON[m.month - 1]} ${L.year}
${t("Revenue")} ${fmtRp(m.revenue)}
${t("Expenses")} ${fmtRp(m.expense)}${m.capex ? `\nCapex ${fmtRp(m.capex)}` : ""}">
      <div class="lv-bars"><i class="r" style="height:${(100 * m.revenue / max).toFixed(1)}%"></i><i class="e" style="height:${(100 * m.expense / max).toFixed(1)}%"></i></div>
      <span>${MON[m.month - 1]}</span></div>`).join("")}</div>
    <div class="lv-legend"><span><i class="r"></i>${t("Revenue")}</span><span><i class="e"></i>${t("Expenses")}</span></div>`;
}
function sbuLiveStatus(L) {
  return `<span class="lv-dot ${L.error ? "bad" : "ok"}"></span>${L.error ? t("Not reading") : t("Live")}
    ${L.last_date ? ` · ${t("data up to")} <b>${esc(fmtDate(L.last_date))}</b>` : ""}${L.fetched_at ? ` · ${t("read")} ${esc(L.fetched_at)}` : ""}`;
}
function sbuLiveEmpty(pid, L, reload) {
  return `<div class="lv-empty">
    <b>${t("Connect this SBU to its Google Sheet")}</b>
    <p>${t("The sheet becomes the SBU's live database: its expense register (Rincian Pengeluaran) and revenue register (Pendapatan) are read every time the dashboard opens - nothing is copied into MORES HV.")}</p>
    <ol><li>${t("Use the same layout as the template (or the NX-Sentimind sheet).")}</li>
      <li>${t("In Google Sheets: Share → General access → Anyone with the link → Viewer.")}</li>
      <li>${t("Paste the link here. Drive folders, documents and reports can be added as further sources.")}</li></ol>
    <div class="form-actions" style="justify-content:flex-start">
      ${canWrite() ? `<button class="btn btn-primary" id="lvConnect">&#128279; ${t("Connect a Google Sheet")}</button>` : ""}
      <a class="btn" href="/api/products/live-template.xlsx">&#x2913; ${t("Sheet template")}</a></div>
    ${sbuLinkChips(L)}</div>`;
}

// compact card at the top of the SBU Dashboard
async function sbuLiveDashCard(box, pid) {
  let L;
  try { L = await sbuLiveLoad(pid); } catch (e) { box.innerHTML = ""; return; }
  if (!document.body.contains(box)) return;
  if (!L.connected) {
    box.innerHTML = `<div class="card lv-card lv-off"><div class="lv-head"><b>&#128279; ${t("Live sheet")}</b>
      <span class="muted">${t("Not connected - link the SBU's Google Sheet to read its costs and revenue live.")}</span>
      <button class="btn btn-sm" id="lvGo">${t("Connect")}</button></div>${sbuLinkChips(L)}</div>`;
  } else {
    box.innerHTML = `<div class="card lv-card"><div class="lv-head"><b>&#128279; ${t("Live sheet")} · ${L.year || ""}</b>
      <span class="muted">${sbuLiveStatus(L)}</span>
      <button class="btn btn-sm" id="lvGo">${t("Open live sheet")} &rarr;</button></div>
      ${L.error ? `<p class="neg" style="margin:8px 0 0">${esc(L.error)}</p>` : sbuLiveTiles(L)}
      ${sbuLinkChips(L)}</div>`;
  }
  $("#lvGo", box).onclick = () => { const b = $(`#pfTabs button[data-t="live"]`); if (b) b.click(); };
}

async function pfLive(body, pid, reload, refresh) {
  let L;
  try { L = await sbuLiveLoad(pid, refresh); }
  catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  if (!document.body.contains(body)) return;
  const again = r => pfLive(body, pid, reload, r);
  const editBtn = canWrite() ? `<button class="btn" id="lvEdit">&#9998; ${t("Links")}</button>` : "";
  if (!L.connected) {
    body.innerHTML = `<div class="card">${sbuLiveEmpty(pid, L, reload)}</div>`;
    if ($("#lvConnect")) $("#lvConnect").onclick = () => sbuLiveEditor(pid, L, () => again(true));
    return;
  }
  const head = `<div class="card lv-card"><div class="lv-head">
      <b>&#128279; ${t("Live sheet")}</b><span class="muted">${sbuLiveStatus(L)}</span>
      <span class="lv-acts">
        ${(L.years || []).length > 1 ? `<select id="lvYear">${L.years.map(y => `<option ${y === L.year ? "selected" : ""}>${y}</option>`).join("")}</select>` : ""}
        <a class="btn" href="${esc(L.live_url)}" target="_blank" rel="noopener noreferrer">&#8599; ${t("Open in Google Sheets")}</a>
        <button class="btn" id="lvRefresh" title="${t("Read the sheet again now")}">&#8635; ${t("Refresh")}</button>${editBtn}</span></div>
      ${sbuLinkChips(L)}</div>`;
  if (L.error || !L.readable) {
    body.innerHTML = `${head}<div class="card mt"><p class="neg">${esc(L.error || t("The sheet was read, but no tab looks like an expense or revenue register (a header row with Tanggal / Date and Nominal / Amount)."))}</p>
      ${L.tabs ? `<p class="muted">${t("Tabs found")}: ${L.tabs.map(esc).join(", ")}</p>` : ""}
      <a class="btn" href="/api/products/live-template.xlsx">&#x2913; ${t("Sheet template")}</a></div>`;
  } else {
    const groups = L.by_group, gmax = Math.max(1, ...groups.map(g => g.amount));
    const projects = [...new Set(L.lines.map(l => l.project).filter(Boolean))].sort();
    body.innerHTML = `${head}
      ${sbuLiveTiles(L)}
      <div class="grid two-col mt">
        <div class="card"><h3>${t("Revenue and expenses by month")} · ${L.year}</h3>${sbuLiveBars(L)}</div>
        <div class="card"><h3>${t("Cost structure")}</h3>
          ${groups.map(g => `<div class="lv-grp"><span>${esc(g.name)}</span><b>${fmtShortRp(g.amount)}</b>
            <em>${L.totals.expense ? Math.round(100 * g.amount / L.totals.expense) : 0}%</em><i style="width:${(100 * g.amount / gmax).toFixed(1)}%"></i></div>`).join("") || `<p class="muted">${t("No expenses this year.")}</p>`}
          <h3 style="margin-top:14px">${t("Top accounts")}</h3>
          <table class="tbl lv-mini"><tbody>${L.by_account.slice(0, 8).map(a => `<tr><td>${esc(a.name)}</td><td class="num">${fmtShortRp(a.amount)}</td></tr>`).join("")}</tbody></table></div>
      </div>
      <div class="card mt"><h3>${t("By project")}</h3>
        <table class="tbl"><thead><tr><th>${t("Project")}</th><th class="num">${t("Revenue")}</th><th class="num">${t("Expenses")}</th><th class="num">${t("Profit (loss)")}</th></tr></thead>
        <tbody>${L.by_project.map(p => `<tr><td><b>${esc(p.name)}</b></td><td class="num">${p.revenue ? fmtRp(p.revenue) : "—"}</td>
          <td class="num">${fmtRp(p.expense)}</td><td class="num ${p.profit < 0 ? "neg" : "pos"}">${fmtRp(p.profit)}</td></tr>`).join("")}
          <tr class="total"><td>${t("Total")}</td><td class="num">${fmtRp(L.totals.revenue)}</td><td class="num">${fmtRp(L.totals.expense)}</td>
            <td class="num ${L.totals.profit < 0 ? "neg" : "pos"}">${fmtRp(L.totals.profit)}</td></tr></tbody></table>
        <p class="muted" style="margin:8px 0 0;font-size:12px">${t("Capex and deposits are balance-sheet items: shown above, kept out of the profit.")}</p></div>
      <div class="card mt"><div class="lv-head"><h3 style="margin:0">${t("Lines in the sheet")} · ${L.year}</h3>
          <span class="lv-acts"><input id="lvQ" placeholder="${t("search…")}">
          <select id="lvP"><option value="">${t("All projects")}</option>${projects.map(p => `<option>${esc(p)}</option>`).join("")}</select>
          <select id="lvK"><option value="">${t("All lines")}</option>${Object.keys(SBU_KIND).map(k => `<option value="${k}">${esc(t(SBU_KIND[k]))}</option>`).join("")}</select></span></div>
        <div id="lvLines"></div>
        <p class="muted" style="font-size:12px;margin:8px 0 0">${t("Tabs read")}: ${[L.expense_tab, L.revenue_tab].filter(Boolean).map(esc).join(" + ")} — ${t("edit the sheet itself; this page shows it as it is.")}</p></div>`;
    const draw = () => {
      const q = ($("#lvQ").value || "").toLowerCase(), pj = $("#lvP").value, k = $("#lvK").value;
      const rows = L.lines.filter(l => (!pj || l.project === pj) && (!k || l.kind === k)
        && (!q || `${l.desc} ${l.account} ${l.account_name} ${l.group} ${l.ref}`.toLowerCase().includes(q)));
      $("#lvLines").innerHTML = `<div class="lv-scroll"><table class="tbl lv-lines"><thead><tr><th>${t("Date")}</th><th>${t("Account")}</th><th>${t("Description")}</th>
        <th>${t("Project")}</th><th>${t("Group")}</th><th class="num">${t("Amount")}</th></tr></thead>
        <tbody>${rows.slice(0, 300).map(l => `<tr><td>${esc(fmtDate(l.date))}</td>
          <td><b>${esc(l.account || "—")}</b>${l.account_name ? `<br><span class="muted">${esc(l.account_name)}</span>` : ""}</td>
          <td>${esc(l.desc || "")}${l.ref ? `<br><span class="muted">${esc(l.ref)}</span>` : ""}</td>
          <td>${esc(l.project || "—")}</td><td><span class="lv-k k-${l.kind}">${esc(t(SBU_KIND[l.kind] || l.kind))}</span>${l.group ? ` <span class="muted">${esc(l.group)}</span>` : ""}</td>
          <td class="num ${l.kind === "revenue" ? "pos" : ""}">${fmtRp(l.amount)}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">${t("No line matches.")}</td></tr>`}</tbody>
        <tfoot>${(() => {
          // money in and money out are totalled apart, never added together
          const inn = rows.filter(l => l.kind === "revenue").reduce((a, l) => a + l.amount, 0);
          const out = rows.filter(l => l.kind !== "revenue").reduce((a, l) => a + l.amount, 0);
          return `<tr class="total"><td colspan="5">${rows.length} ${t("line(s)")}${inn && out ? ` · ${t("revenue")} ${fmtRp(inn)} · ${t("spent")}` : ""}</td>
            <td class="num">${fmtRp(out || inn)}</td></tr>`;
        })()}</tfoot></table></div>`;
    };
    $("#lvQ").oninput = draw; $("#lvP").onchange = draw; $("#lvK").onchange = draw;
    draw();
  }
  $("#lvRefresh").onclick = () => { toast(t("Reading the sheet…")); again(true); };
  if ($("#lvYear")) $("#lvYear").onchange = e => { state.pfLiveYear = parseInt(e.target.value, 10); again(); };
  if ($("#lvEdit")) $("#lvEdit").onclick = () => sbuLiveEditor(pid, L, () => again(true));
}

function sbuLiveEditor(pid, L, onDone) {
  const row = l => `<div class="lv-erow"><input class="lv-el" value="${esc(l.label || "")}" placeholder="${t("Label, e.g. Drive folder - invoices")}">
    <input class="lv-eu" value="${esc(l.url || "")}" placeholder="https://drive.google.com/…"><button class="btn btn-sm lv-edel" title="${t("Remove")}">&times;</button></div>`;
  openModal(`
    <label class="full">${t("Live Google Sheet (the SBU's database)")}
      <input id="lvUrl" value="${esc(L.live_url || "")}" placeholder="https://docs.google.com/spreadsheets/d/…/edit"></label>
    <p class="muted" style="font-size:12px;margin:4px 0 12px">${t("Share the sheet as 'Anyone with the link: Viewer'. MORES HV only reads it; the tabs Rincian Pengeluaran and Pendapatan (or the template's layout) are picked up by their header row.")}
      <a href="/api/products/live-template.xlsx">${t("Download the template")}</a></p>
    <b>${t("Further sources")}</b>
    <p class="muted" style="font-size:12px;margin:2px 0 8px">${t("Any link: a Drive folder with receipts, a contract, another sheet, a report.")}</p>
    <div id="lvRows">${(L.links || []).map(row).join("")}</div>
    <button class="btn btn-sm" id="lvAdd">+ ${t("Add a link")}</button>
    <div class="form-actions">${L.live_url ? `<button class="btn btn-danger" id="lvOff">${t("Disconnect the sheet")}</button>` : ""}
      <button class="btn btn-primary" id="lvSave">${t("Save & read the sheet")}</button></div>`, { title: t("Live sheet & sources") });
  const wire = () => $$("#lvRows .lv-edel").forEach(b => b.onclick = () => b.closest(".lv-erow").remove());
  wire();
  $("#lvAdd").onclick = () => { $("#lvRows").insertAdjacentHTML("beforeend", row({})); wire(); };
  const save = async url => {
    const links = $$("#lvRows .lv-erow").map(r => ({ label: $(".lv-el", r).value, url: $(".lv-eu", r).value })).filter(l => l.url.trim());
    try {
      await api(`/api/products/${pid}/live`, { method: "PUT", json: { live_url: url, links } });
      toast(t("Saved")); closeModal(); onDone && onDone();
    } catch (e) { toast(e.message, true); }
  };
  $("#lvSave").onclick = () => save($("#lvUrl").value.trim());
  if ($("#lvOff")) $("#lvOff").onclick = () => { if (confirm(t("Disconnect the live sheet? The sheet itself is not touched."))) save(""); };
}

/* ---- P&L YTD ---------------------------------------------------------------- */
function pfRPnl(body, R) {
  const T = R.through, L = {}; R.pnl.lines.forEach(l => L[l.key] = l);
  const A = R.pnl.totals.actual, B = R.pnl.totals.budget;
  const months = [...Array(12).keys()];
  const showM = state.sbuPnlMonths !== false;
  const cell = (v, cls) => `<td class="num ${cls || ""}">${v == null ? "" : fmt(v)}</td>`;
  const varCell = (a, b, isRev) => { const v = isRev ? a - b : b - a; return `<td class="num ${v < 0 ? "neg" : v > 0 ? "pos" : ""}">${fmt(v)}</td>`; };
  const ytdSum = arr => arr.slice(0, T).reduce((x, y) => x + y, 0), fySum = arr => arr.reduce((x, y) => x + y, 0);
  const row = (label, a, b, isRev, cls) => `<tr class="${cls || ""}"><td class="sbu-lbl">${label}</td>
    ${showM ? months.map(m => cell(b[m]) + (m < T ? cell(a[m]) + varCell(a[m], b[m], isRev) : `<td></td><td></td>`)).join("") : ""}
    ${cell(ytdSum(b), "sbu-ytd")}${cell(ytdSum(a), "sbu-ytd")}${varCell(ytdSum(a), ytdSum(b), isRev)}${cell(fySum(b), "sbu-fy")}</tr>`;
  const line = (k, isRev) => row(`&nbsp;&nbsp;&nbsp;&nbsp;${esc(L[k].label)}${L[k].accounts.length ? ` <span class="muted" title="${esc(L[k].accounts.map(a => a.join(" ")).join(", "))}">(${L[k].accounts.map(a => esc(a[0])).join(", ")})</span>` : ""}`,
    L[k].actual, L[k].budget, isRev);
  const sec = (text, cls) => `<tr class="sbu-secrow ${cls || ""}"><td colspan="${(showM ? 36 : 0) + 5}">${text}</td></tr>`;
  const sub = text => `<tr><td class="sbu-lbl" colspan="${(showM ? 36 : 0) + 5}"><b>${text}</b></td></tr>`;
  const Y = R.pnl.ytd, F = R.pnl.full;
  const net = (y, f) => `<tr class="sbu-totrow"><td class="sbu-lbl">${t("LABA BERSIH (NET PROFIT)")}</td>
    ${showM ? months.map(m => cell(B.ebit[m]) + (m < T ? cell(A.ebit[m]) + varCell(A.ebit[m], B.ebit[m], true) : "<td></td><td></td>")).join("") : ""}
    ${cell(Y.budget.net, "sbu-ytd")}${cell(Y.actual.net, "sbu-ytd")}${varCell(Y.actual.net, Y.budget.net, true)}${cell(F.budget.net, "sbu-fy")}</tr>`;
  body.innerHTML = `${sbuBanner(R, `LAPORAN LABA RUGI — BUDGET VS AKTUAL ${R.year}`)}
    <div class="pf-kpis mt">
      ${pfTile(t("Revenue YTD"), pfRp(Y.actual.revenue), `${t("budget")} ${pfRp(Y.budget.revenue)}`, Y.actual.revenue >= Y.budget.revenue ? "good" : "warn")}
      ${pfTile(t("HPP / COGS YTD"), pfRp(Y.actual.cogs), `${t("budget")} ${pfRp(Y.budget.cogs)}`, Y.actual.cogs > Y.budget.cogs ? "bad" : "")}
      ${pfTile(t("Gross profit YTD"), pfRp(Y.actual.gross), `${t("margin")} ${sbuPct(Y.actual.revenue ? Y.actual.gross / Y.actual.revenue : null)}`, Y.actual.gross < 0 ? "bad" : "good")}
      ${pfTile(t("OPEX YTD"), pfRp(Y.actual.opex), `${t("budget")} ${pfRp(Y.budget.opex)}`)}
      ${pfTile("EBITDA YTD", pfRp(Y.actual.ebitda), `${t("budget")} ${pfRp(Y.budget.ebitda)}`, Y.actual.ebitda < 0 ? "bad" : "good")}
      ${pfTile(t("Net profit YTD"), pfRp(Y.actual.net), `${t("tax est.")} ${sbuPct(R.pnl.tax_rate, 0)}`, Y.actual.net < 0 ? "bad" : "good")}
    </div>
    <div class="card mt sbu-card">
      <div class="filters" style="margin-bottom:8px"><label class="chk"><input type="checkbox" id="sbuPnlM" ${showM ? "checked" : ""}> ${t("Show every month")}</label>
        <span class="muted">${t("Variance: revenue and profit rows read actual − budget; cost rows read budget − actual, so red is always bad.")}</span></div>
      <div class="pf-scroll sbu-pnl-scroll"><table class="tbl sbu-pnl">
        <thead><tr><th class="sbu-lbl" rowspan="2">${t("KATEGORI")}</th>
          ${showM ? R.months.map(m => `<th colspan="3" class="sbu-mh">${esc(t(m))}</th>`).join("") : ""}
          <th colspan="3" class="sbu-mh">YTD ${esc(R.months[0])}–${esc(R.months[Math.max(0, T - 1)])}</th><th class="sbu-mh">FULL YEAR</th></tr>
          <tr>${showM ? R.months.map(() => `<th class="num">Budget</th><th class="num">Aktual</th><th class="num">Var</th>`).join("") : ""}
          <th class="num">Bud YTD</th><th class="num">Akt YTD</th><th class="num">Var YTD</th><th class="num">Budget</th></tr></thead>
        <tbody>
          ${sec(t("PENDAPATAN (REVENUE)"), "sbu-sec-rev")}
          ${line("rev_saas", true)}${line("rev_project", true)}
          ${row(t("TOTAL PENDAPATAN"), A.revenue, B.revenue, true, "sbu-totrow")}
          ${sec(t("HARGA POKOK PENJUALAN (HPP / COGS)"))}
          ${sub(t("Project Based:"))}
          ${["cogs_p_direct", "cogs_p_nondirect", "cogs_p_material", "cogs_p_other"].map(k => line(k, false)).join("")}
          ${sub(`SaaS — ${esc(R.title)}:`)}
          ${["cogs_s_direct", "cogs_s_cloud", "cogs_s_api", "cogs_s_material", "cogs_s_other"].map(k => line(k, false)).join("")}
          ${row(t("TOTAL HPP"), A.cogs, B.cogs, false, "sbu-totrow")}
          ${row(t("LABA KOTOR (GROSS PROFIT)"), A.gross, B.gross, true, "sbu-totrow")}
          ${sec(t("BIAYA OPERASIONAL (OPEX)"))}
          ${["opex_salary", "opex_software", "opex_rent", "opex_util", "opex_event", "opex_meals", "opex_ent", "opex_medical", "opex_equipment", "opex_other"].map(k => line(k, false)).join("")}
          ${row(t("TOTAL OPEX"), A.opex, B.opex, false, "sbu-totrow")}
          ${row("EBITDA", A.ebitda, B.ebitda, true, "sbu-totrow")}
          ${line("da", false)}
          ${row("EBIT", A.ebit, B.ebit, true, "sbu-totrow")}
          <tr><td class="sbu-lbl">&nbsp;&nbsp;&nbsp;&nbsp;${t("Pajak Penghasilan (est.)")} ${sbuPct(R.pnl.tax_rate, 0)}</td>${showM ? "<td></td>".repeat(36) : ""}
            ${cell(Y.budget.tax, "sbu-ytd")}${cell(Y.actual.tax, "sbu-ytd")}<td></td>${cell(F.budget.tax, "sbu-fy")}</tr>
          ${net()}
        </tbody></table></div>
      <p class="muted" style="font-size:12px">${t("Actual = posted journal lines tagged to the SBU's projects; budget = the Budget Center rows on those projects. Revenue and HPP are split by the kind of project (client project or SaaS product) set in Report settings; the account codes behind each line are in brackets and can be changed there too. Tax is estimated on the year-to-date and full-year profit only.")}</p>
    </div>`;
  $("#sbuPnlM").onchange = e => { state.sbuPnlMonths = e.target.checked; pfRPnl(body, R); };
}

/* ---- CASH FLOW -------------------------------------------------------------- */
function pfRCash(body, R) {
  const C = R.cash, T = R.through;
  const mm = C.months.slice(0, Math.max(T, 1));
  body.innerHTML = `${sbuBanner(R, `LAPORAN ARUS KAS — REAL-TIME TRACKER · YTD ${R.year}`)}
    <div class="sbu-cf-tiles">
      <div class="sbu-cf t-green"><span>${t("Cash In Total")}</span><b>${fmtRp(C.in_ytd)}</b></div>
      <div class="sbu-cf t-red"><span>${t("Cash Out Total")}</span><b>${fmtRp(-C.out_ytd)}</b></div>
      <div class="sbu-cf t-navy"><span>${t("Net Cash")}</span><b>${fmtRp(C.net_ytd)}</b></div>
      <div class="sbu-cf t-teal"><span>${t("Posisi Kas (opening + net)")}</span><b>${fmtRp(C.position)}</b><em>${t("opening")} ${fmt(C.opening)}</em></div>
      <div class="sbu-cf t-amber"><span>${t("Burn rate")}</span><b>${fmtRp(C.burn)}/${t("bln")}</b><em>${t("gross")} ${fmt(C.gross_burn)}/${t("bln")}</em></div>
    </div>
    <div class="pf-two mt">
      <div class="card"><h3>${t("Monthly Summary")}</h3>
        ${chartBars(mm.map((m, i) => t(R.months[i])), [
          { name: t("Cash In"), color: "#1A7A4A", values: mm.map(m => m.in) },
          { name: t("Cash Out"), color: "#B03A2E", values: mm.map(m => -m.out) },
          { name: t("Ending Balance"), color: "#028090", values: mm.map(m => m.ending), type: "line" },
        ], { height: 230 })}</div>
      <div class="card"><h3>&nbsp;</h3><table class="tbl"><thead><tr><th>${t("Month")}</th><th class="num">${t("Cash In Total")}</th>
        <th class="num">${t("Cash Out Total")}</th><th class="num">${t("Net Cash Flow")}</th><th class="num">${t("Ending Balance")}</th></tr></thead>
        <tbody>${mm.map((m, i) => `<tr><td>${esc(t(R.months[i]))} ${R.year}</td><td class="num pos">${fmt(m.in)}</td><td class="num neg">${fmt(-m.out)}</td>
          <td class="num ${m.net < 0 ? "neg" : "pos"}">${fmt(m.net)}</td><td class="num"><b>${fmt(m.ending)}</b></td></tr>`).join("")}</tbody></table></div>
    </div>
    <div class="card mt">
      <div class="filters" style="flex-wrap:wrap;gap:8px">
        <div class="seg-group" id="sbuCfType">${[["", t("All")], ["Cash In", "Cash In"], ["Cash Out", "Cash Out"]].map(([k, l]) =>
          `<button class="seg ${k === "" ? "active" : ""}" data-k="${k}">${l}</button>`).join("")}</div>
        <select id="sbuCfLine"><option value="">${t("Every expense type")}</option>${[...new Set(C.rows.map(r => r.line))].sort().map(l => `<option>${esc(l)}</option>`).join("")}</select>
        <select id="sbuCfCat"><option value="">${t("Every project")}</option>${[...new Set(C.rows.map(r => r.category))].sort().map(l => `<option>${esc(l)}</option>`).join("")}</select>
        <input id="sbuCfQ" placeholder="${t("Search description or reference")}" style="min-width:220px">
        <span class="muted" id="sbuCfN"></span></div>
      <div class="pf-scroll"><table class="tbl ex-tbl"><thead><tr><th>Date</th><th>Reference</th><th>Description</th><th>Expense</th>
        <th>Category</th><th>Tipe</th><th class="num">Cash In (IDR)</th><th class="num">Cash Out (IDR)</th><th class="num">Running Balance (IDR)</th></tr></thead>
        <tbody id="sbuCfRows"></tbody></table></div>
      <div class="form-actions" style="justify-content:flex-start"><button class="btn btn-sm" id="sbuCfMore" hidden>${t("Show more")}</button></div>
      <p class="muted" style="font-size:12px">${t("Every posted revenue and cost line on the SBU's projects, as the workbook lists them; depreciation is left out because it is not cash. Rows after the closing month are shown faded and are not in the totals.")}</p>
    </div>`;
  let typ = "", shown = 80;
  const draw = () => {
    const q = ($("#sbuCfQ").value || "").toLowerCase(), ln = $("#sbuCfLine").value, cat = $("#sbuCfCat").value;
    const list = C.rows.filter(r => (!typ || r.type === typ) && (!ln || r.line === ln) && (!cat || r.category === cat)
      && (!q || `${r.description} ${r.entry_no} ${r.account}`.toLowerCase().includes(q)));
    $("#sbuCfN").textContent = `${list.length} ${t("rows")}`;
    $("#sbuCfRows").innerHTML = list.slice(0, shown).map(r => `<tr data-id="${r.entry_id}" class="ex-open" style="${r.closed ? "" : "opacity:.5"}">
      <td>${fmtDate(r.date)}</td><td style="font-size:12px">${esc(r.entry_no)}</td><td>${esc(r.description)}<br><span class="muted" style="font-size:11.5px">${esc(r.account)}</span></td>
      <td>${esc(r.line)}</td><td class="muted">${esc(r.category)}</td><td><span class="pill ${r.cash_in ? "posted" : "draft"}">${esc(r.type)}</span></td>
      <td class="num pos">${r.cash_in ? fmt(r.cash_in) : ""}</td><td class="num neg">${r.cash_out ? fmt(r.cash_out) : ""}</td>
      <td class="num">${fmt(r.balance)}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">${t("Nothing matches.")}</td></tr>`;
    $("#sbuCfMore").hidden = list.length <= shown;
    $$("#sbuCfRows .ex-open").forEach(tr => tr.onclick = () => viewJournal(parseInt(tr.dataset.id, 10)));
  };
  $$("#sbuCfType .seg").forEach(b => b.onclick = () => { typ = b.dataset.k; shown = 80;
    $$("#sbuCfType .seg").forEach(x => x.classList.toggle("active", x === b)); draw(); });
  ["#sbuCfLine", "#sbuCfCat"].forEach(s => $(s).onchange = () => { shown = 80; draw(); });
  $("#sbuCfQ").oninput = () => { shown = 80; draw(); };
  $("#sbuCfMore").onclick = () => { shown += 240; draw(); };
  draw();
}

/* ---- PROJECT TRACKER -------------------------------------------------------- */
function pfRTrack(body, R) {
  const K = R.tracker, S = K.summary, bk = ["direct", "nondirect", "material", "misc"];
  body.innerHTML = `${sbuBanner(R, `TRACKER PROYEK — BUDGET VS REALISASI ${R.year}`)}
    <div class="card mt sbu-card"><div class="pf-scroll"><table class="tbl sbu-track">
      <thead><tr class="sbu-grp"><th colspan="2">${t("PROYEK")}</th><th colspan="2">TIMELINE</th><th>${t("NILAI KONTRAK")}</th>
        <th colspan="4">${t("BUDGET BIAYA")}</th><th colspan="4">${t("REALISASI BIAYA")}</th><th>GROSS MARGIN</th>
        <th colspan="2">INVOICING</th><th>STATUS</th><th>${t("RISIKO")}</th><th>NOTE</th></tr>
        <tr><th>${t("Nama Proyek")}</th><th>${t("Klien")}</th><th>${t("Mulai")}</th><th>${t("Selesai")}</th><th class="num">${t("Nilai Kontrak")}</th>
          <th class="num">Bud. Direct</th><th class="num">Bud. Non Direct</th><th class="num">Bud. Materials</th><th class="num">Bud. Fixed/Misc</th>
          <th class="num">Act. Direct</th><th class="num">Act. Non Direct</th><th class="num">Act. Material</th><th class="num">Act. Fixed/Misc</th>
          <th class="num">Gross Margin</th><th class="num">Invoice</th><th class="num">${t("Terbayar")}</th><th>Status</th><th>${t("Risiko")}</th><th style="min-width:260px">Note</th></tr></thead>
      <tbody>${K.rows.map(r => `<tr>
        <td><b>${esc(r.code)}</b> — ${esc(r.name)}${r.kind === "saas" ? ` <span class="sbu-src">SaaS</span>` : ""}</td><td>${esc(r.client || "—")}</td>
        <td>${r.start ? fmtDate(r.start) : "—"}</td><td>${r.end ? fmtDate(r.end) : "—"}</td>
        <td class="num"><b>${fmt(r.contract_value)}</b>${sbuSrc(r.contract_source)}</td>
        ${bk.map(k => `<td class="num sbu-bud">${fmt(r.budget[k])}</td>`).join("")}
        ${bk.map(k => `<td class="num sbu-act">${fmt(r.actual[k])}</td>`).join("")}
        <td class="num ${r.gross_margin != null && r.gross_margin < 0 ? "neg" : "pos"}"><b>${sbuPct(r.gross_margin)}</b></td>
        <td class="num">${fmt(r.invoiced)}${sbuSrc(r.invoiced_source)}</td><td class="num">${fmt(r.paid)}${sbuSrc(r.paid_source)}</td>
        <td>${esc(r.status)}</td><td>${r.risk ? `<span class="sbu-risk sbu-risk-${esc(r.risk.toLowerCase())}">${esc(r.risk)}</span>` : "—"}</td>
        <td class="sbu-note">${esc(r.note)}</td></tr>`).join("") || `<tr><td colspan="19" class="empty">${t("No linked projects.")}</td></tr>`}</tbody></table></div>
      <div class="sbu-sec mt">${t("RINGKASAN PIPELINE & COLLECTION")}</div>
      <div class="sbu-sum">
        <div><span>${t("Total Nilai Pipeline")}</span><b>${fmtRp(S.pipeline)}</b></div>
        <div><span>${t("Total Invoice Terkirim")}</span><b>${fmtRp(S.invoiced)}</b></div>
        <div><span>${t("Total Terbayar")}</span><b>${fmtRp(S.paid)}</b></div>
        <div class="${S.outstanding > 0 ? "neg" : ""}"><span>${t("Total Outstanding")}</span><b>${fmtRp(S.outstanding)}</b></div></div>
      <p class="muted" style="font-size:12px">${t("Budget = Budget Center rows on the project; realisation = posted cost lines up to the closing month (5100-01 Direct, 5100-02 Non Direct, 5100-03 Material, everything else Fixed/Misc). Gross margin = (contract − realised cost) ÷ contract, or on revenue when no contract value is set. Invoice comes from the Money Tracker unless typed in Report settings; paid is the revenue the ledger has received unless typed.")}</p>
    </div>`;
}

/* ---- HEALTH INDICATORS ------------------------------------------------------ */
function pfRHealth(body, R) {
  const acts = R.actions.length ? R.actions : R.suggested_actions;
  const lbl = {}; R.urgencies.forEach(u => lbl[u.key] = u.label);
  body.innerHTML = `${sbuBanner(R, "INDIKATOR KESEHATAN KEUANGAN — SISTEM PERINGATAN")}
    <div class="card mt sbu-card">${sbuLegend()}
      ${R.groups.map(g => `<div class="sbu-sec mt">${esc(t(g.label).toUpperCase())}</div>
        ${sbuHealthTable(R.indicators.filter(i => i.group === g.key), false)}`).join("")}
    </div>
    <div class="card mt sbu-card"><div class="sbu-sec sbu-sec-red">⚡  ${t("PRIORITAS TINDAKAN DIREKSI")} — ${esc(R.quarter)}</div>
      ${acts.length ? `<table class="tbl"><thead><tr><th style="width:150px">${t("Urgensi")}</th><th>${t("Tindakan yang Diperlukan")}</th></tr></thead>
        <tbody>${acts.map(a => `<tr><td><span class="sbu-urg sbu-urg-${a.urgency}">${esc(lbl[a.urgency] || a.urgency)}</span></td><td>${esc(fmtDatesIn(a.text))}</td></tr>`).join("")}</tbody></table>`
        : `<div class="empty">${t("No actions yet.")}</div>`}
      ${!R.actions.length && acts.length ? `<p class="muted" style="font-size:12px">${t("Suggested from the KRITIS indicators. Write the board's own actions on Report settings and they replace these.")}</p>` : ""}
    </div>`;
}

/* ---- SaaS PERFORMANCE ------------------------------------------------------- */
function pfRSaas(body, R) {
  const S = R.saas, tl = S.tiles, T = R.through;
  const rowsHtml = (label, key, f, closedOnly) => `<tr><td class="sbu-lbl">${label}</td>${S.rows.map(r => {
    const v = r[key]; const hide = v == null || (closedOnly && !r.closed);
    return `<td class="num ${r.closed ? "" : "sbu-open"}">${hide ? "" : f(v)}</td>`; }).join("")}</tr>`;
  const n = v => fmt(v), p = v => sbuPct(v, 1), x = v => `${String(v).replace(".", ",")}x`;
  body.innerHTML = `${sbuBanner(R, `KINERJA SaaS · Subscription Metrics ${R.year}`)}
    <div class="sbu-tiles sbu-tiles-5">
      <div class="sbu-tile t-blue"><div class="sbu-tile-l">ARR (Annualized)</div><div class="sbu-tile-v">${tl.arr == null ? "—" : fmtRp(tl.arr)}</div></div>
      <div class="sbu-tile t-cyan"><div class="sbu-tile-l">MRR ${t("Terkini")} (${esc(T ? t(R.months[T - 1]) : "—")})</div><div class="sbu-tile-v">${tl.mrr == null ? "—" : fmtRp(tl.mrr)}</div></div>
      <div class="sbu-tile t-blue"><div class="sbu-tile-l">Total Customer</div><div class="sbu-tile-v">${fmt(tl.customers)} ${t("Pelanggan")}</div></div>
      <div class="sbu-tile t-cyan"><div class="sbu-tile-l">Churn Rate ${esc(tl.quarter)}</div><div class="sbu-tile-v">${sbuPct(tl.churn_quarter, 1)}</div></div>
      <div class="sbu-tile t-blue"><div class="sbu-tile-l">ARPU ${t("Rata-rata")}</div><div class="sbu-tile-v">${tl.arpu == null ? "—" : fmtRp(tl.arpu)}</div></div>
    </div>
    <div class="card mt"><h3>MRR Budget vs ${t("Aktual")}</h3>
      ${chartBars(R.months.map(m => t(m)), [
        { name: "MRR Budget", color: "#9aa6b1", values: S.rows.map(r => r.mrr_budget || 0) },
        { name: "MRR Aktual", color: "#1A5276", values: S.rows.map(r => r.closed ? (r.mrr_actual || 0) : 0) },
        { name: t("Customers (end)"), color: "#028090", values: S.rows.map(r => r.end), type: "line" },
      ], { height: 220 })}</div>
    <div class="card mt sbu-card"><div class="pf-scroll"><table class="tbl sbu-saas">
      <thead><tr><th class="sbu-lbl">${t("METRIK")}</th>${R.months.map(m => `<th class="num">${esc(t(m))}</th>`).join("")}</tr></thead>
      <tbody>
        <tr class="sbu-secrow"><td colspan="13">CUSTOMER (PELANGGAN)</td></tr>
        ${rowsHtml(t("Customer Awal Bulan"), "start", n)}${rowsHtml(t("Pelanggan Baru (Akuisisi)"), "new", n)}
        ${rowsHtml(t("Churned (Berhenti)"), "churned", n)}${rowsHtml(`<b>${t("Customer Akhir Bulan")}</b>`, "end", n)}
        <tr class="sbu-secrow"><td colspan="13">REVENUE (MRR / ARR)</td></tr>
        ${rowsHtml("MRR Budget (Rp)", "mrr_budget", n)}${rowsHtml("<b>MRR Aktual (Rp)</b>", "mrr_actual", n, true)}
        ${rowsHtml("ARR Annualized (Rp)", "arr", n, true)}${rowsHtml("Variance MRR (Rp)", "variance", n, true)}
        ${rowsHtml("MRR Achievement %", "achievement", p, true)}
        <tr class="sbu-secrow"><td colspan="13">CHURN, GROWTH & UNIT ECONOMICS</td></tr>
        ${rowsHtml("Churn Rate (%)", "churn", p)}${rowsHtml("MRR Growth MoM (%)", "growth", p, true)}
        ${rowsHtml("ARPU (Avg Rev / User, Rp)", "arpu", n, true)}
        ${rowsHtml(`LTV est. (${t("assumes churn")} ${sbuPct(S.ltv_churn, 0)} ${t("when none")}, Rp)`, "ltv", n, true)}
        ${rowsHtml("CAC (Biaya Akuisisi, Rp)", "cac", n)}${rowsHtml("LTV/CAC Ratio", "ltv_cac", x)}
      </tbody></table></div>
      <p class="sbu-bench">💡 ${t("Benchmark SaaS Sehat: Churn < 5%/bln | LTV/CAC > 3x | NRR > 100% | MRR Growth > 15%/bln.")}</p>
      <p class="muted" style="font-size:12px">${t("Customers, CAC spend and any MRR figure you type come from Report settings. A blank MRR actual is the revenue booked on the SBU's SaaS projects that month; a blank MRR budget is their revenue budget.")}</p>
    </div>`;
}

/* ---- REPORT SETTINGS -------------------------------------------------------- */
function pfRSettings(body, pid, R, reload) {
  const S = R.settings, ro = canWrite() ? "" : "disabled";
  const num = v => (v == null || v === "") ? "" : v;
  const pct = v => (v == null || v === "") ? "" : +(v * 100).toFixed(4);
  const tr = {}; R.tracker.rows.forEach(r => tr[r.project_id] = r);
  const risks = ["", "Rendah", "Sedang", "Tinggi"];
  const months = [...Array(12).keys()].map(i => `${R.year}-${String(i + 1).padStart(2, "0")}`);
  const sr = {}; R.saas.rows.forEach(r => sr[r.month] = r);
  body.innerHTML = `
    <div class="card pf-edit"><h3>DASHBOARD — ${t("the report")}</h3>
      <div class="form-grid">
        <label>${t("Report name on the banner")} <input id="rsTitle" value="${esc(S.title)}" placeholder="${esc(R.product.name)}" ${ro}></label>
        <label>${t("Subtitle")} <input id="rsSub" value="${esc(S.subtitle)}" placeholder="Software House" ${ro}></label>
        <label>${t("Closed through (month)")} <input type="month" id="rsThrough" value="${esc(S.through)}" ${ro}>
          <span class="muted" style="font-weight:400">${t("blank = last complete month")}</span></label>
        <label>${t("Opening cash, 1 January (Rp)")} <input type="number" step="any" id="rsOpen" value="${num(S.opening_cash)}" ${ro}></label>
        <label>${t("Headcount (for revenue per employee)")} <input type="number" step="1" id="rsHead" value="${num(S.headcount)}" ${ro}></label>
        <label>${t("Income tax estimate (%)")} <input type="number" step="any" id="rsTax" value="${pct(S.tax_rate)}" ${ro}></label>
        <label>${t("Churn assumed for LTV when nobody churned (%)")} <input type="number" step="any" id="rsLtv" value="${pct(S.ltv_churn)}" ${ro}></label>
        <label>${t("Customers at the start of the year")} <input type="number" step="1" id="rsCust0" value="${num(S.opening_customers)}" ${ro}></label>
      </div></div>

    <div class="card mt pf-edit"><h3>TRACKER PROYEK — ${t("per linked project")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Kind decides where revenue and HPP land on the P&L: a client project or the SaaS product. Blank amounts fall back to what the system knows (shown faded).")}</p>
      <div class="pf-scroll"><table class="tbl sbu-set"><thead><tr><th>${t("Project")}</th><th>${t("Kind")}</th><th>${t("Klien")}</th><th>Status</th><th>${t("Risiko")}</th>
        <th class="num">${t("Nilai Kontrak")}</th><th class="num">Invoice</th><th class="num">${t("Terbayar")}</th><th style="min-width:240px">Note</th></tr></thead>
        <tbody>${R.projects.map(p => { const m = S.projects[String(p.id)] || {}, x = tr[p.id] || {}; return `<tr data-pid="${p.id}">
          <td><b>${esc(p.code)}</b><br><span class="muted">${esc(p.name)}</span></td>
          <td><select class="rs-kind" ${ro}><option value="project" ${m.kind !== "saas" ? "selected" : ""}>${t("Client project")}</option>
            <option value="saas" ${m.kind === "saas" ? "selected" : ""}>${t("SaaS product")}</option></select></td>
          <td><input class="rs-client" value="${esc(m.client || "")}" placeholder="${esc(x.client || "")}" ${ro}></td>
          <td><input class="rs-status" value="${esc(m.status || "")}" placeholder="${esc(x.status || "")}" style="width:120px" ${ro}></td>
          <td><select class="rs-risk" ${ro}>${risks.map(r => `<option value="${r}" ${r === (m.risk || "") ? "selected" : ""}>${r || "—"}</option>`).join("")}</select></td>
          <td><input class="rs-contract num" type="number" step="any" value="${num(m.contract_value)}" placeholder="${fmt(p.contract_value || 0)}" ${ro}></td>
          <td><input class="rs-inv num" type="number" step="any" value="${num(m.invoiced)}" placeholder="${m.invoiced == null ? fmt(x.invoiced || 0) : ""}" ${ro}></td>
          <td><input class="rs-paid num" type="number" step="any" value="${num(m.paid)}" placeholder="${m.paid == null ? fmt(x.paid || 0) : ""}" ${ro}></td>
          <td><textarea class="rs-note" rows="2" style="width:100%" ${ro}>${esc(m.note || "")}</textarea></td></tr>`; }).join("")
          || `<tr><td colspan="9" class="empty">${t("Link projects on Model settings & drivers first.")}</td></tr>`}</tbody></table></div></div>

    <div class="card mt pf-edit"><h3>KINERJA SaaS — ${t("month by month")} ${R.year}</h3>
      <p class="muted" style="margin-top:-4px">${t("What the ledger cannot count. Leave MRR blank to use the SaaS projects' booked revenue and budget.")}</p>
      <div class="pf-scroll"><table class="tbl sbu-set"><thead><tr><th>${t("Month")}</th><th class="num">${t("New customers")}</th><th class="num">${t("Churned")}</th>
        <th class="num">MRR Budget</th><th class="num">MRR Aktual</th><th class="num">${t("CAC spend (Rp)")}</th></tr></thead>
        <tbody>${months.map((mk, i) => { const v = S.saas_months[mk] || {}, x = sr[mk] || {}; return `<tr data-m="${mk}">
          <td><b>${esc(t(R.months[i]))}</b> ${R.year}</td>
          <td><input class="rs-new num" type="number" step="1" min="0" value="${num(v.new)}" ${ro}></td>
          <td><input class="rs-churn num" type="number" step="1" min="0" value="${num(v.churned)}" ${ro}></td>
          <td><input class="rs-mb num" type="number" step="any" value="${num(v.mrr_budget)}" placeholder="${v.mrr_budget == null ? fmt(x.mrr_budget || 0) : ""}" ${ro}></td>
          <td><input class="rs-ma num" type="number" step="any" value="${num(v.mrr_actual)}" placeholder="${v.mrr_actual == null && x.mrr_actual != null ? fmt(x.mrr_actual) : ""}" ${ro}></td>
          <td><input class="rs-cac num" type="number" step="any" value="${num(v.cac)}" ${ro}></td></tr>`; }).join("")}</tbody></table></div></div>

    <div class="card mt pf-edit"><h3>INDIKATOR KESEHATAN — ${t("targets and notes")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Percentages in %. ‘Actual’ overrides the computed value (use it for what the ledger cannot measure, such as NRR). A blank note uses the automatic one.")}</p>
      <div class="pf-scroll"><table class="tbl sbu-set"><thead><tr><th>${t("Indikator")}</th><th>${t("Better when")}</th><th class="num">${t("Batas AMAN (🟢)")}</th>
        <th class="num">${t("Batas PERHATIAN (🟡)")}</th><th class="num">${t("Actual (override)")}</th><th style="min-width:260px">${t("Catatan")}</th></tr></thead>
        <tbody>${R.indicators.map(i => { const o = S.indicators[i.key] || {}, isP = i.unit === "pct", sh = v => isP ? pct(v) : num(v); return `<tr data-k="${i.key}" data-pct="${isP ? 1 : 0}">
          <td><b>${esc(t(i.label))}</b><br><span class="muted">${esc(i.unit === "rp" ? "Rp" : i.unit === "pct" ? "%" : i.unit === "x" ? "x" : t(i.unit))}</span></td>
          <td class="muted">${i.direction === "high" ? t("higher") : t("lower")}</td>
          <td><input class="rs-safe num" type="number" step="any" value="${sh(o.safe)}" placeholder="${sh(i.safe)}" ${ro}></td>
          <td><input class="rs-att num" type="number" step="any" value="${sh(o.attention)}" placeholder="${sh(i.attention)}" ${ro}></td>
          <td><input class="rs-act num" type="number" step="any" value="${sh(o.actual)}" placeholder="${i.source === "entered" || i.value == null ? "" : sh(i.value)}" ${ro}></td>
          <td><textarea class="rs-inote" rows="2" style="width:100%" placeholder="${esc(i.auto_note)}" ${ro}>${esc(o.note || "")}</textarea></td></tr>`; }).join("")}</tbody></table></div>
      <h4 class="ex-h4 mt">⚡ ${t("PRIORITAS TINDAKAN DIREKSI")}</h4>
      <table class="tbl sbu-set"><tbody id="rsActs">${S.actions.map(a => sbuActRow(a, R, ro)).join("")}</tbody></table>
      ${canWrite() ? `<button class="btn btn-sm mt" id="rsAddAct">+ ${t("Add an action")}</button>` : ""}</div>

    <div class="card mt pf-edit"><h3>P&L YTD — ${t("which accounts make each line")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Account code prefixes, comma separated; the longest match wins, so 5 on Others Cost only takes what no other HPP line claimed. Type - to leave a line empty. Anything left over lands on Other Operating Expense, so the P&L always adds up to the ledger.")}</p>
      <div class="pf-scroll"><table class="tbl sbu-set"><thead><tr><th>${t("Section")}</th><th>${t("Line label")}</th><th>${t("Account codes")}</th><th>${t("Accounts found this year")}</th></tr></thead>
        <tbody>${R.pnl.lines.map(l => { const o = S.lines[l.key] || {}; return `<tr data-k="${l.key}">
          <td class="muted">${esc({ revenue: t("Revenue"), cogs: "HPP", opex: "OPEX", da: "D&A" }[l.section])}${l.group ? ` · ${l.group === "saas" ? "SaaS" : t("Project")}` : ""}</td>
          <td><input class="rs-llabel" value="${esc(o.label || "")}" placeholder="${esc(l.default_label)}" ${ro}></td>
          <td><input class="rs-lcodes" value="${esc(o.codes ? o.codes.join(", ") : "")}" placeholder="${esc(l.default_codes.join(", ") || "—")}" ${l.section === "revenue" ? "disabled" : ro}></td>
          <td class="muted" style="font-size:11.5px">${esc(l.accounts.map(a => a.join(" ")).join(" · "))}</td></tr>`; }).join("")}</tbody></table></div></div>

    ${canWrite() ? `<div class="form-actions"><button class="btn btn-primary" id="rsSave">${t("Save report settings")}</button></div>` : ""}`;

  const bindDel = () => $$("#rsActs .rs-adel").forEach(b => b.onclick = () => b.closest("tr").remove());
  bindDel();
  if ($("#rsAddAct")) $("#rsAddAct").onclick = () => { $("#rsActs").insertAdjacentHTML("beforeend", sbuActRow({ urgency: "now", text: "" }, R, ro)); bindDel(); };
  if ($("#rsSave")) $("#rsSave").onclick = async () => {
    const f = v => v === "" || v == null ? null : parseFloat(v);
    const payload = {
      title: $("#rsTitle").value, subtitle: $("#rsSub").value, through: $("#rsThrough").value,
      opening_cash: f($("#rsOpen").value) || 0, headcount: f($("#rsHead").value) || 0,
      tax_rate: (f($("#rsTax").value) ?? 22) / 100, ltv_churn: (f($("#rsLtv").value) ?? 5) / 100,
      opening_customers: f($("#rsCust0").value) || 0,
      projects: Object.fromEntries($$("#pfBody tr[data-pid]").map(tr => [tr.dataset.pid, {
        kind: $(".rs-kind", tr).value, client: $(".rs-client", tr).value, status: $(".rs-status", tr).value,
        risk: $(".rs-risk", tr).value, note: $(".rs-note", tr).value,
        contract_value: f($(".rs-contract", tr).value), invoiced: f($(".rs-inv", tr).value), paid: f($(".rs-paid", tr).value) }])),
      saas_months: Object.fromEntries($$("#pfBody tr[data-m]").map(tr => [tr.dataset.m, {
        new: f($(".rs-new", tr).value), churned: f($(".rs-churn", tr).value), mrr_budget: f($(".rs-mb", tr).value),
        mrr_actual: f($(".rs-ma", tr).value), cac: f($(".rs-cac", tr).value) }])),
      indicators: Object.fromEntries($$("#pfBody tr[data-k][data-pct]").map(tr => {
        const k = tr.dataset.pct === "1" ? 100 : 1, g = s => { const v = f($(s, tr).value); return v == null ? null : v / k; };
        return [tr.dataset.k, { safe: g(".rs-safe"), attention: g(".rs-att"), actual: g(".rs-act"), note: $(".rs-inote", tr).value }]; })),
      actions: $$("#rsActs tr").map(tr => ({ urgency: $(".rs-aurg", tr).value, text: $(".rs-atext", tr).value })),
      lines: Object.fromEntries($$("#pfBody tr[data-k]:not([data-pct])").map(tr => {
        const o = { label: $(".rs-llabel", tr).value };
        const c = $(".rs-lcodes", tr);
        if (!c.disabled && c.value.trim()) o.codes = c.value;
        return [tr.dataset.k, o]; })),
    };
    try {
      await api(`/api/products/${pid}/report`, { method: "PUT", json: payload });
      toast(t("Report settings saved"));
      state.pfTab = "dash"; reload();
    } catch (e) { toast(e.message, true); }
  };
}
function sbuActRow(a, R, ro) {
  return `<tr><td style="width:170px"><select class="rs-aurg" ${ro}>${R.urgencies.map(u => `<option value="${u.key}" ${u.key === a.urgency ? "selected" : ""}>${esc(u.label)}</option>`).join("")}</select></td>
    <td><textarea class="rs-atext" rows="2" style="width:100%" ${ro}>${esc(a.text || "")}</textarea></td>
    <td style="width:40px">${ro ? "" : `<button class="btn btn-sm btn-ghost rs-adel">&times;</button>`}</td></tr>`;
}

/* ---- overview -------------------------------------------------------------- */
function pfOverview(body, a) {
  const s = a.summary, ty = s.target_month.slice(0, 4), yrs = Object.keys(s.years).sort();
  const cur = String(new Date().getFullYear());
  const yc = s.years[cur] || s.years[yrs[0]] || {};
  const yt = s.years[ty] || {};
  const tr = s.target_row || {};
  const boundary = a.months.findIndex(m => m.phase === "forecast");

  body.innerHTML = `
    <div class="card">
      <div class="pf-verdict">
        <span class="pill ${PF_VERDICT_CLS[s.verdict]}" style="font-size:14px">${esc(t(PF_VERDICT_LABEL[s.verdict]))}</span>
        <span class="muted">${esc(t(s.verdict_text))} · ${t("target")} <b>${pfMonth(s.target_month)}</b></span>
      </div>
      <p class="muted" style="font-size:12px;margin:8px 0 0">${t("Actual through")} <b>${pfMonth(s.actual_through)}</b>
        (${esc(t({ ledger: "from the ledger", stated: "set by hand", calendar: "no ledger — all plan" }[s.actual_through_source] || ""))}),
        ${t("forecast after that")}.</p>
    </div>

    <div class="pf-kpis mt">
      ${pfTile(`${cur} ${t("cost")}`, pfRp(yc.opex), `${yc.actual_months || 0} ${t("actual")} · ${yc.forecast_months || 0} ${t("forecast months")}`)}
      ${pfTile(`${ty} ${t("profit / (loss)")}`, pfRp(yt.profit), yt.margin == null ? "" : `${t("margin")} ${pfPct(yt.margin)}`, (yt.profit || 0) < 0 ? "bad" : "good")}
      ${pfTile(t("Break-even month"), pfMonth(s.break_even_month), s.first_profitable_month ? `${t("first profitable month")} ${pfMonth(s.first_profitable_month)}` : t("no profitable month in the horizon"))}
      ${pfTile(t("Cash payback"), s.payback_month ? pfMonth(s.payback_month) : t("not in horizon"), t("when every rupiah spent is back"))}
      ${pfTile(t("Funding required"), pfRp(s.funding_required), s.funding_trough_month ? `${t("deepest point")} ${pfMonth(s.funding_trough_month)}` : t("never below zero"), s.funding_required ? "warn" : "")}
      ${pfTile(t("Burn budget · runway"), s.burn_budget ? pfRp(s.budget_remaining) : t("not set"),
        s.burn_budget ? (s.runway_months != null ? `${s.runway_months} ${t("months at")} ${pfRp(s.avg_net_burn)}/${t("mo")}` : t("no net burn right now"))
                      : t("set it on Settings to measure runway"),
        s.within_burn_budget === false ? "bad" : "")}
      ${pfTile(`${t("ARR in")} ${pfMonth(s.target_month)}`, pfRp(tr.arr), `${pfN(tr.users_end)} ${t("active users")}`)}
    </div>

    <div class="card mt"><h3>${t("Revenue and cost by month, with the cumulative cash position")}</h3>
      ${chartBars(a.months.map((m, i) => (i === boundary ? "▸" : "") + (m.month.endsWith("-01") || i === 0 ? pfMonth(m.month) : "")), [
        { name: t("Revenue"), color: "#059669", values: a.months.map(m => m.revenue) },
        { name: t("Cost (opex)"), color: "#bd362f", values: a.months.map(m => -m.opex) },
        { name: t("Cumulative cash"), color: "#c87a08", values: a.months.map(m => m.cum_cash), type: "line" },
      ], { height: 290 })}
      <p class="muted" style="font-size:12px">${boundary > 0 ? `${t("The ▸ marks the first forecast month")} (${pfMonth(a.months[boundary].month)}). ` : ""}${t("Cash includes CAPEX when it is paid; profit instead spreads it as depreciation.")}</p>
    </div>

    <div class="card mt"><h3>${t("Year by year")}</h3><div class="pf-scroll"><table class="tbl">
      <thead><tr><th>${t("Year")}</th><th class="num">${t("Revenue")}</th><th class="num">${t("Opex")}</th>
        <th class="num">${t("Depreciation")}</th><th class="num">CAPEX</th><th class="num">${t("Profit / (loss)")}</th>
        <th class="num">${t("Margin")}</th><th class="num">${t("Net cash")}</th><th>${t("Basis")}</th></tr></thead>
      <tbody>${yrs.map(y => { const r = s.years[y]; return `<tr>
        <td><b>${y}</b></td><td class="num">${fmt(r.revenue)}</td><td class="num">${fmt(r.opex)}</td>
        <td class="num muted">${fmt(r.depreciation)}</td><td class="num muted">${fmt(r.capex)}</td>
        <td class="num ${r.profit < 0 ? "neg" : "pos"}">${fmt(r.profit)}</td><td class="num">${pfPct(r.margin)}</td>
        <td class="num ${r.net_cash < 0 ? "neg" : "pos"}">${fmt(r.net_cash)}</td>
        <td class="muted">${r.actual_months} ${t("actual")} + ${r.forecast_months} ${t("forecast")}</td></tr>`; }).join("")}</tbody></table></div></div>

    <div class="card mt" id="sbuCost"></div>

    ${a.warnings.length ? `<div class="card mt"><h3>${t("Assumptions & warnings")}</h3>
      <ul class="muted" style="margin:0 0 0 18px;line-height:1.7;font-size:12.5px">${a.warnings.map(w => `<li>${esc(fmtDatesIn(w))}</li>`).join("")}</ul></div>` : ""}`;
  pfCostCard(a);
}

// Cost breakdown, drawn the way the dashboard draws operating expense: a donut,
// its legend with amounts, and a realization box underneath. "By category"
// covers the whole year (actual + forecast); "By account" is only what has
// really been booked in the ledger.
function pfCostCard(a) {
  const box = $("#sbuCost");
  if (!box) return;
  const years = Object.keys(a.summary.years).sort();
  const cur = String(new Date().getFullYear());
  if (!state.sbuCostYear || !years.includes(state.sbuCostYear))
    state.sbuCostYear = years.includes(cur) ? cur : years[years.length - 1];
  if (!state.sbuCostMode) state.sbuCostMode = "category";
  const y = a.summary.years[state.sbuCostYear] || {};
  const share = (v, tot) => tot ? ` · ${(100 * v / tot).toFixed(1).replace(".", ",")}%` : "";
  let items = [];
  if (state.sbuCostMode === "account") {
    const accts = y.actual_accounts || [], tot = y.actual_opex || 0;
    const top = accts.slice(0, 7), rest = accts.slice(7).reduce((sum, x) => sum + x.amount, 0);
    items = top.map((x, i) => ({ label: `${x.code} ${x.name}${share(x.amount, tot)}`, value: x.amount, color: SBU_GRADES[i] }));
    if (rest > 0) items.push({ label: `${t("Other accounts")}${share(rest, tot)}`, value: rest, color: SBU_GRADES[7] });
  } else {
    const tot = y.opex || 0;
    items = a.categories.map(c => ({ label: `${t(c.label)}${share((y.costs || {})[c.key] || 0, tot)}`,
                                      value: (y.costs || {})[c.key] || 0, color: PF_CAT_COLOR[c.key] }))
      .filter(x => x.value > 0).sort((p, q) => q.value - p.value);
  }
  const realized = y.actual_opex || 0, plan = y.opex || 0;
  box.innerHTML = `
    <div class="page-head" style="margin-bottom:10px"><h3 style="margin:0">${t("Cost Breakdown — Realization vs Plan")}
      <span class="muted" style="font-weight:500;font-size:13px">· ${esc(a.product.name)} · ${state.sbuCostYear}</span></h3>
      <div class="page-actions">
        <div class="seg-group" id="sbuMode">
          <button class="seg ${state.sbuCostMode === "category" ? "active" : ""}" data-m="category">${t("By category · full year")}</button>
          <button class="seg ${state.sbuCostMode === "account" ? "active" : ""}" data-m="account">${t("By account · realized")}</button>
        </div>
        <div class="seg-group" id="sbuYear">${years.map(yy =>
          `<button class="seg ${yy === state.sbuCostYear ? "active" : ""}" data-y="${yy}">${yy}</button>`).join("")}</div>
      </div></div>
    ${items.length ? chartDonut(items) : `<div class="empty">${state.sbuCostMode === "account"
      ? t("Nothing is booked in the ledger for this year yet — every month is forecast. Switch to ‘By category’ to see the plan.")
      : t("No cost is planned for this year.")}</div>`}
    <div class="sbu-real">
      <span><b>${t("Operating cost")}</b> <span class="muted">(${y.actual_months || 0} ${t("actual")} + ${y.forecast_months || 0} ${t("forecast months")})</span></span>
      <span>${t("Realization")} <b>${fmtRp(realized)}</b> · ${t("Plan")} <b>${fmtRp(plan)}</b> · ${plan ? Math.round(100 * realized / plan) + "% " + t("realized") : "—"}</span>
    </div>
    ${y.depreciation ? `<p class="muted" style="font-size:12px;margin:8px 0 0">${t("Depreciation")} ${fmtRp(y.depreciation)} ${t("is non-cash and sits outside the donut.")}</p>` : ""}`;
  $$("#sbuMode .seg").forEach(b => b.onclick = () => { state.sbuCostMode = b.dataset.m; pfCostCard(a); });
  $$("#sbuYear .seg").forEach(b => b.onclick = () => { state.sbuCostYear = b.dataset.y; pfCostCard(a); });
}

/* ---- P&L by month ---------------------------------------------------------- */
function pfMonthTable(a, rows) {
  const head = `<tr><th class="pf-lbl"></th>${a.months.map(m =>
    `<th class="num ${m.phase === "actual" ? "pf-act" : ""}">${pfMonth(m.month)}<br><span class="pf-phase">${esc(t(m.phase))}</span></th>`).join("")}</tr>`;
  const body = rows.map(r => `<tr class="${r.cls || ""}"><td class="pf-lbl">${r.label}</td>${a.months.map(m => {
    const v = r.get(m);
    return `<td class="num ${m.phase === "actual" ? "pf-act" : ""} ${r.neg && v < 0 ? "neg" : ""}">${r.fmt ? r.fmt(v) : pfN(v)}</td>`;
  }).join("")}</tr>`).join("");
  return `<div class="pf-scroll"><table class="tbl pf-grid"><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}

function pfPnl(body, a) {
  const rows = [
    { label: t("Active users"), get: m => m.users_end },
    { label: `<b>${t("Revenue")}</b>`, get: m => m.revenue, cls: "pf-sub" },
    ...a.categories.map(c => ({ label: `&nbsp;&nbsp;${esc(t(c.label))}`, get: m => m.costs[c.key] })),
    { label: `<b>${t("Opex")}</b>`, get: m => m.opex, cls: "pf-sub" },
    { label: t("Depreciation (non-cash)"), get: m => m.depreciation },
    { label: `<b>${t("Profit / (loss)")}</b>`, get: m => m.profit, cls: "pf-sub", neg: true },
    { label: t("Cumulative profit"), get: m => m.cum_profit, neg: true },
    { label: "CAPEX (" + t("cash") + ")", get: m => m.capex },
    { label: `<b>${t("Net cash")}</b>`, get: m => m.net_cash, cls: "pf-sub", neg: true },
    { label: `<b>${t("Cumulative cash")}</b>`, get: m => m.cum_cash, neg: true },
  ];
  body.innerHTML = `<div class="card"><h3>${t("Profit & loss, month by month")}</h3>
    <p class="muted" style="margin-top:-4px">${t("Shaded columns are actual — posted ledger lines on the linked projects. The rest is forecast from the drivers.")}</p>
    ${pfMonthTable(a, rows)}</div>`;
}

/* ---- SaaS metrics ---------------------------------------------------------- */
function pfSaas(body, a) {
  const s = a.summary, tr = s.target_row || {};
  const churn = parseFloat(a.assumptions.churn_monthly) || 0;
  const fc = a.months.filter(m => m.phase === "forecast");
  body.innerHTML = `
    <div class="pf-kpis">
      ${pfTile(`MRR ${pfMonth(s.target_month)}`, pfRp(tr.mrr), `ARR ${pfRp(tr.arr)}`)}
      ${pfTile(t("Active users"), pfN(tr.users_end), `+${pfN(tr.users_new)} ${t("new")} · −${pfN(tr.users_churned)} ${t("churned")}`)}
      ${pfTile(t("Churn"), pfPct(churn), `${pfPct(1 - Math.pow(1 - churn, 12))} ${t("a year")}`, churn > 0.05 ? "bad" : "")}
      ${pfTile("ARPU", pfRp(tr.arpu), t("per active user per month"))}
      ${pfTile("CAC", pfRp(tr.cac), t("marketing spend ÷ new users"))}
      ${pfTile("LTV", pfRp(tr.ltv), t("ARPU × gross margin ÷ churn"))}
      ${pfTile("LTV : CAC", tr.ltv_cac == null ? "—" : tr.ltv_cac + "×", t("3× or better is healthy"), tr.ltv_cac != null && tr.ltv_cac < 3 ? "warn" : "")}
      ${pfTile(t("CAC payback"), tr.cac_payback_months == null ? "—" : tr.cac_payback_months + " " + t("mo"), t("months of gross margin to earn back one user"))}
      ${pfTile(t("Gross margin"), pfPct(tr.gross_margin), t("after server & infrastructure"))}
      ${pfTile(t("Net burn"), pfRp(s.avg_net_burn), t("average of the last three months, per month"), s.avg_net_burn > 0 ? "warn" : "")}
      ${pfTile(t("Runway"), s.runway_months == null ? (s.burn_budget ? t("no net burn") : t("no budget set")) : s.runway_months + " " + t("mo"), s.burn_budget ? `${t("of")} ${pfRp(s.burn_budget)} ${t("budget")}` : "")}
      ${pfTile(t("Funding required"), pfRp(s.funding_required), t("the deepest the cumulative cash goes"))}
    </div>
    <div class="pf-two mt">
      <div class="card"><h3>${t("Recurring revenue")}</h3>
        ${chartBars(fc.map((m, i) => (i % 3 === 0 ? pfMonth(m.month) : "")), [
          { name: "MRR", color: "#059669", values: fc.map(m => m.mrr) },
          { name: t("Cost"), color: "#bd362f", values: fc.map(m => m.opex), type: "line" },
        ], { height: 230 })}</div>
      <div class="card"><h3>${t("Users")}</h3>
        ${chartBars(fc.map((m, i) => (i % 3 === 0 ? pfMonth(m.month) : "")), [
          { name: t("New"), color: "#34d399", values: fc.map(m => m.users_new) },
          { name: t("Churned"), color: "#bd362f", values: fc.map(m => -m.users_churned) },
          { name: t("Active"), color: "#047857", values: fc.map(m => m.users_end), type: "line" },
        ], { height: 230, valueFmt: v => fmt(v) })}</div>
    </div>
    <div class="card mt"><h3>${t("SaaS metrics by month")}</h3>
      ${pfMonthTable(a, [
        { label: t("New users"), get: m => m.users_new },
        { label: t("Churned users"), get: m => m.users_churned },
        { label: `<b>${t("Active users")}</b>`, get: m => m.users_end, cls: "pf-sub" },
        { label: "ARPU", get: m => m.arpu },
        { label: "MRR", get: m => m.mrr },
        { label: "ARR", get: m => m.arr },
        { label: "CAC", get: m => m.cac },
        { label: "LTV", get: m => m.ltv },
        { label: "LTV : CAC", get: m => m.ltv_cac, fmt: v => v == null ? "—" : v + "×" },
        { label: t("CAC payback (mo)"), get: m => m.cac_payback_months, fmt: v => v == null ? "—" : v },
        { label: t("Gross margin"), get: m => m.gross_margin, fmt: v => pfPct(v) },
        { label: t("Gross burn"), get: m => m.gross_burn },
        { label: `<b>${t("Net burn")}</b>`, get: m => m.net_burn, cls: "pf-sub" },
      ])}
      <p class="muted mt" style="font-size:12px">${t("User counts are a model in every month, including actual ones — the ledger records money, not logins. CAC, LTV and payback are blank where they would divide by zero.")}</p>
    </div>`;
}

/* ---- server cost ----------------------------------------------------------- */
function pfServer(body, a) {
  const sv = a.server;
  const costAt = u => sv.base + sv.per_user * u + (sv.step_users > 0 ? sv.step_cost * Math.floor(u / sv.step_users) : 0);
  const fc = sv.rows.filter(r => r.phase === "forecast");
  const last = fc[fc.length - 1] || {};
  body.innerHTML = `
    <div class="pf-kpis">
      ${pfTile(t("Base infrastructure"), pfRp(sv.base), t("per month, whether anyone logs in or not"))}
      ${pfTile(t("Per active user"), pfRp(sv.per_user), t("variable cost per month"))}
      ${pfTile(t("Capacity step"), sv.step_users ? `+${pfRp(sv.step_cost)}` : "—", sv.step_users ? `${t("every")} ${fmt(sv.step_users)} ${t("users")}` : t("no tiers set"))}
      ${pfTile(t("Cost of the next 1,000 users"), pfRp(sv.marginal_per_1000_users), t("per month"))}
      ${pfTile(`${t("Server cost")} ${pfMonth(last.month)}`, pfRp(last.server_cost), last.share_of_revenue == null ? "" : `${pfPct(last.share_of_revenue)} ${t("of revenue")}`)}
      ${pfTile(t("Cost per user"), pfRp(last.per_user), `${t("at")} ${pfN(last.users)} ${t("users")}`)}
    </div>
    <div class="pf-two mt">
      <div class="card"><h3>${t("Server cost as users grow, month by month")}</h3>
        ${chartBars(sv.rows.map((r, i) => (i % 3 === 0 ? pfMonth(r.month) : "")), [
          { name: t("Server cost"), color: "#059669", values: sv.rows.map(r => r.server_cost) },
        ], { height: 230 })}
        <p class="muted" style="font-size:12px">${t("Actual months show what the server & API accounts cost in the ledger; forecast months use the model on the right.")}</p></div>
      <div class="card"><h3>${t("The cost curve")}</h3>
        <table class="tbl"><thead><tr><th class="num">${t("Active users")}</th><th class="num">${t("Server cost / month")}</th><th class="num">${t("Per user")}</th></tr></thead>
          <tbody>${sv.curve.map(c => `<tr><td class="num">${fmt(c.users)}</td><td class="num">${fmt(c.server_cost)}</td><td class="num muted">${c.per_user == null ? "—" : fmt(c.per_user)}</td></tr>`).join("")}</tbody></table>
        <div class="filters mt" style="align-items:center">
          <label>${t("What if we had")} <input type="number" id="svWhat" min="0" value="${Math.round((last.users || 100) * 2)}" style="width:120px"></label>
          <span id="svWhatOut" class="muted"></span></div></div>
    </div>
    ${sv.thresholds.length ? `<div class="card mt"><h3>${t("Where the next capacity tier kicks in")}</h3>
      <table class="tbl"><thead><tr><th class="num">${t("At")}</th><th class="num">${t("Adds per month")}</th><th class="num">${t("Total server cost after")}</th></tr></thead>
      <tbody>${sv.thresholds.map(x => `<tr><td class="num">${fmt(x.users)} ${t("users")}</td><td class="num">+${fmt(x.adds_monthly)}</td><td class="num">${fmt(x.cost_after)}</td></tr>`).join("")}</tbody></table></div>` : ""}
    <div class="card mt"><h3>${t("Server cost by month")}</h3><div class="pf-scroll"><table class="tbl pf-grid">
      <thead><tr><th class="pf-lbl"></th>${sv.rows.map(r => `<th class="num ${r.phase === "actual" ? "pf-act" : ""}">${pfMonth(r.month)}</th>`).join("")}</tr></thead>
      <tbody>
        <tr><td class="pf-lbl">${t("Active users")}</td>${sv.rows.map(r => `<td class="num ${r.phase === "actual" ? "pf-act" : ""}">${pfN(r.users)}</td>`).join("")}</tr>
        <tr class="pf-sub"><td class="pf-lbl">${t("Server cost")}</td>${sv.rows.map(r => `<td class="num ${r.phase === "actual" ? "pf-act" : ""}">${pfN(r.server_cost)}</td>`).join("")}</tr>
        <tr><td class="pf-lbl">${t("Per user")}</td>${sv.rows.map(r => `<td class="num ${r.phase === "actual" ? "pf-act" : ""}">${pfN(r.per_user)}</td>`).join("")}</tr>
        <tr><td class="pf-lbl">${t("Share of revenue")}</td>${sv.rows.map(r => `<td class="num ${r.phase === "actual" ? "pf-act" : ""}">${pfPct(r.share_of_revenue)}</td>`).join("")}</tr>
      </tbody></table></div></div>`;
  const what = () => {
    const u = Math.max(0, parseFloat($("#svWhat").value) || 0), c = costAt(u);
    $("#svWhatOut").innerHTML = `→ <b>${fmtRp(c)}</b> ${t("a month")}${u ? ` · ${fmtRp(c / u)} ${t("per user")}` : ""}`;
  };
  $("#svWhat").oninput = what; what();
}

/* ---- target & marketing ---------------------------------------------------- */
function pfTarget(body, a) {
  const tg = a.targets, s = a.summary;
  body.innerHTML = `
    <div class="card"><h3>${t("What marketing has to deliver for the SBU to be profitable by")} ${pfMonth(tg.target_month)}</h3>
      <p class="muted" style="margin-top:-4px">${t("Profitable means the target month's revenue covers that month's full cost, depreciation included. Paid back means the cash spent getting there has come back too.")}</p>
      ${tg.required_active_users == null ? `<p class="neg">${(tg.notes || []).map(esc).join(" ")}</p>` : `
      <div class="pf-kpis mt">
        ${pfTile(t("Active users needed"), fmt(tg.required_active_users), `${t("the plan reaches")} ${pfN(tg.planned_active_users)}`, tg.active_user_gap > 0 ? "bad" : "good")}
        ${pfTile(t("Gap to close"), tg.active_user_gap > 0 ? `+${fmt(Math.ceil(tg.active_user_gap))}` : t("none"), t("active users"), tg.active_user_gap > 0 ? "bad" : "good")}
        ${pfTile(t("New users per month"), tg.required_new_users_per_month == null ? "—" : fmt(tg.required_new_users_per_month), `${t("constant, for")} ${tg.months_to_target} ${t("months, after churn")}`)}
        ${pfTile(t("CAC ceiling"), pfRp(tg.cac_ceiling), `${t("at")} ${pfRp(tg.avg_forecast_marketing)}/${t("mo marketing")}`)}
        ${pfTile(t("Acquisition growth for payback"), tg.required_growth_for_payback == null ? t("not reachable") : pfPct(tg.required_growth_for_payback), t("month-on-month growth in new users"), tg.required_growth_for_payback == null ? "bad" : "")}
        ${pfTile(t("Unit margin per user"), pfRp(tg.unit_margin_per_user), t("ARPU less the server cost that user drives"))}
      </div>`}
    </div>
    ${tg.ladder ? `<div class="card mt"><h3>${t("Growth ladder")} — ${t("where each acquisition growth rate lands by")} ${pfMonth(tg.target_month)}</h3>
      <table class="tbl"><thead><tr><th class="num">${t("New-user growth / mo")}</th><th class="num">${t("Active users")}</th><th class="num">MRR</th>
        <th class="num">${t("Month profit")}</th><th class="num">${t("Cumulative cash")}</th><th>${t("Profitable?")}</th><th>${t("Paid back?")}</th></tr></thead>
      <tbody>${tg.ladder.map(r => `<tr>
        <td class="num"><b>${pfPct(r.growth, 0)}</b></td><td class="num">${fmt(r.users_end)}</td><td class="num">${fmt(r.mrr)}</td>
        <td class="num ${r.profit < 0 ? "neg" : "pos"}">${fmt(r.profit)}</td><td class="num ${r.cum_cash < 0 ? "neg" : "pos"}">${fmt(r.cum_cash)}</td>
        <td><span class="pill ${r.profitable ? "posted" : "bad"}">${r.profitable ? t("YES") : t("no")}</span></td>
        <td><span class="pill ${r.paid_back ? "posted" : "bad"}">${r.paid_back ? t("YES") : t("no")}</span></td></tr>`).join("")}</tbody></table>
      <p class="muted mt" style="font-size:12px">${t("Every other driver is held at plan. This is the same test as tab 07 of the workbook, run on users instead of a revenue growth rate.")}</p></div>` : ""}
    ${(tg.notes || []).length && tg.required_active_users != null ? `<div class="card mt"><ul class="muted" style="margin:0 0 0 18px">${tg.notes.map(n => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
    <div class="card mt"><h3>${t("Burn")}</h3>
      <table class="tbl"><tbody>
        <tr><td>${t("Funding required — the deepest point of cumulative cash")}</td><td class="num"><b>${fmtRp(s.funding_required)}</b></td><td class="muted">${pfMonth(s.funding_trough_month)}</td></tr>
        <tr><td>${t("Burnt so far")}</td><td class="num">${fmtRp(s.burnt_so_far)}</td><td class="muted">${t("through")} ${pfMonth(s.actual_through)}</td></tr>
        <tr><td>${t("Burn budget")}</td><td class="num">${s.burn_budget ? fmtRp(s.burn_budget) : "—"}</td>
          <td>${s.within_burn_budget == null ? `<span class="muted">${t("not set")}</span>` : `<span class="pill ${s.within_burn_budget ? "posted" : "bad"}">${s.within_burn_budget ? t("ENOUGH") : t("NOT ENOUGH")}</span>`}</td></tr>
        <tr><td>${t("Runway at the current net burn")}</td><td class="num">${s.runway_months == null ? "—" : s.runway_months + " " + t("months")}</td><td class="muted">${pfRp(s.avg_net_burn)}/${t("mo")}</td></tr>
      </tbody></table>
      <p class="muted mt" style="font-size:12px">${t("Set the burn budget to what the company is prepared to lose on this product before it pays for itself. If the funding required is larger, the plan runs out of money before it works.")}</p></div>`;
}

/* ---- settings & drivers ---------------------------------------------------- */
async function pfSettings(body, pid, reload) {
  let d;
  try { d = await api(`/api/products/${pid}`); }
  catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  const A = d.assumptions, ro = canWrite() ? "" : "disabled";
  const pct = v => v == null || v === "" ? "" : +(parseFloat(v) * 100).toFixed(4);
  const catOpts = sel => d.categories.map(c => `<option value="${c.key}" ${c.key === sel ? "selected" : ""}>${esc(t(c.label))}</option>`).join("");
  const groups = {};
  d.projects.forEach(p => (groups[p.company_code] = groups[p.company_code] || []).push(p));

  const lineRow = l => `<tr>
    <td><input class="pl-label" value="${esc(l.label || "")}" ${ro}></td>
    <td><select class="pl-cat" ${ro}>${catOpts(l.category)}</select></td>
    <td><input class="pl-amt num" type="number" step="any" value="${l.monthly_amount || 0}" ${ro}></td>
    <td><select class="pl-basis" ${ro}><option value="fixed" ${l.basis !== "per_working_day" ? "selected" : ""}>${t("per month")}</option>
      <option value="per_working_day" ${l.basis === "per_working_day" ? "selected" : ""}>${t("per working day")}</option></select></td>
    <td><input class="pl-start" type="month" value="${esc(l.start_month || "")}" ${ro}></td>
    <td><input class="pl-end" type="month" value="${esc(l.end_month || "")}" ${ro}></td>
    <td><input class="pl-esc num" type="number" step="any" value="${pct(l.escalation_annual) || 0}" ${ro}></td>
    <td>${canWrite() ? `<button class="btn btn-sm btn-ghost pl-del">&times;</button>` : ""}</td></tr>`;
  const oneRow = o => `<tr>
    <td><input class="po-month" type="month" value="${esc(o.month || "")}" ${ro}></td>
    <td><select class="po-flow" ${ro}><option value="in" ${o.flow === "in" ? "selected" : ""}>${t("money in")}</option><option value="out" ${o.flow !== "in" ? "selected" : ""}>${t("money out")}</option></select></td>
    <td><input class="po-label" value="${esc(o.label || "")}" ${ro}></td>
    <td><input class="po-amt num" type="number" step="any" value="${o.amount || 0}" ${ro}></td>
    <td>${canWrite() ? `<button class="btn btn-sm btn-ghost pl-del">&times;</button>` : ""}</td></tr>`;
  const capRow = c => `<tr>
    <td><input class="pc-month" type="month" value="${esc(c.month || "")}" ${ro}></td>
    <td><input class="pc-label" value="${esc(c.label || "")}" ${ro}></td>
    <td><input class="pc-amt num" type="number" step="any" value="${c.amount || 0}" ${ro}></td>
    <td><input class="pc-life num" type="number" min="1" value="${c.life_months || 48}" ${ro}></td>
    <td>${canWrite() ? `<button class="btn btn-sm btn-ghost pl-del">&times;</button>` : ""}</td></tr>`;

  body.innerHTML = `
    <div class="card pf-edit"><h3>${t("The SBU")}</h3>
      ${canWrite() ? entImageField("product", d) : ""}
      <div class="form-grid">
        <label>${t("Name")} <input id="psName" value="${esc(d.name)}" ${ro}></label>
        <label>${t("Code")} <input id="psCode" value="${esc(d.code)}" ${ro}></label>
        <label>${t("Company")} <select id="psCo" ${ro}>${companyOptions(d.company_id)}</select></label>
        <label>${t("SBU type")} <select id="psType" ${ro}>${sbuTypeOptions(d.sbu_type || "")}</select></label>
        <label>${t("Stage")} <select id="psStage" ${ro}>${d.stages.map(x => `<option value="${x}" ${x === d.stage ? "selected" : ""}>${esc(t(x))}</option>`).join("")}</select></label>
        <label>${t("Launch month")} <input type="month" id="psLaunch" value="${esc(d.launch_month || "")}" ${ro}></label>
        <label>${t("Must be profitable by (year)")} <input type="number" id="psYear" value="${d.target_year || ""}" ${ro}></label>
        <label>${t("Actual through")} <input type="month" id="psThrough" value="${esc(d.actual_through || "")}" ${ro}>
          <span class="muted" style="font-weight:400">${t("blank = the last month the ledger has")}</span></label>
        <label>${t("Model until")} <input type="month" id="psHorizon" value="${esc(d.horizon_end || "")}" ${ro}>
          <span class="muted" style="font-weight:400">${t("blank = December of the target year")}</span></label>
        <label>${t("Burn budget (Rp)")} <input type="number" id="psBudget" step="any" value="${d.burn_budget || 0}" ${ro}>
          <span class="muted" style="font-weight:400">${t("what the company is prepared to lose before it pays back")}</span></label>
        <label class="full">${t("Notes")} <input id="psNotes" value="${esc(d.notes || "")}" ${ro}></label>
      </div></div>

    <div class="card mt"><h3>${t("Ledger projects this SBU spends from")}</h3>
      <p class="muted" style="margin-top:-4px">${t("Actual months come from posted journal lines tagged to these projects — in whichever company's books they were booked.")}</p>
      ${Object.keys(groups).map(co => `<div style="margin:8px 0"><b>${esc(co)}</b><div class="chk-grid">${groups[co].map(p =>
        `<label class="chk"><input type="checkbox" class="ps-prj" value="${p.id}" ${d.project_ids.includes(p.id) ? "checked" : ""} ${ro}> ${esc(p.code)} — ${esc(p.name)}</label>`).join("")}</div></div>`).join("") || `<p class="muted">${t("No projects in the companies you can see.")}</p>`}
    </div>

    <div class="pf-two mt">
      <div class="card pf-edit"><h3>${t("Revenue & users")}</h3><div class="form-grid">
        <label>${t("Price per active user / month (ARPU)")} <input type="number" step="any" id="paArpu" value="${A.arpu || 0}" ${ro}></label>
        <label>${t("Price rise per year (%)")} <input type="number" step="any" id="paArpuG" value="${pct(A.arpu_growth_annual) || 0}" ${ro}></label>
        <label>${t("Subscription revenue starts")} <input type="month" id="paRevStart" value="${esc(A.revenue_start_month || "")}" ${ro}></label>
        <label>${t("Users already on board then")} <input type="number" step="any" id="paStartU" value="${A.start_users || 0}" ${ro}></label>
        <label>${t("New users in the first month")} <input type="number" step="any" id="paNew" value="${A.new_users_first || 0}" ${ro}></label>
        <label>${t("Growth in new users / month (%)")} <input type="number" step="any" id="paNewG" value="${pct(A.new_users_growth) || 0}" ${ro}></label>
        <label>${t("Churn / month (%)")} <input type="number" step="any" id="paChurn" value="${pct(A.churn_monthly) || 0}" ${ro}></label>
      </div></div>
      <div class="card pf-edit"><h3>${t("Server & infrastructure")}</h3><div class="form-grid">
        <label>${t("Base cost / month")} <input type="number" step="any" id="paSvBase" value="${A.server_base || 0}" ${ro}></label>
        <label>${t("Cost per active user / month")} <input type="number" step="any" id="paSvUser" value="${A.server_per_user || 0}" ${ro}></label>
        <label>${t("Add a capacity tier every N users")} <input type="number" step="1" id="paSvStepU" value="${A.server_step_users || 0}" ${ro}></label>
        <label>${t("Each tier costs / month")} <input type="number" step="any" id="paSvStepC" value="${A.server_step_cost || 0}" ${ro}></label>
      </div>
      <p class="muted" style="font-size:12px">${t("In actual months the server figure is whatever the ledger's server & API accounts (5100-02) cost. The model takes over from the first forecast month.")}</p></div>
    </div>

    <div class="card mt pf-edit"><h3>${t("Cost lines (forecast)")}</h3>
      <div class="pf-scroll"><table class="tbl"><thead><tr><th>${t("Line")}</th><th>${t("Category")}</th><th class="num">${t("Amount")}</th>
        <th>${t("Basis")}</th><th>${t("From")}</th><th>${t("Until")}</th><th class="num">${t("Rise / yr %")}</th><th></th></tr></thead>
        <tbody id="psLines">${d.lines.map(lineRow).join("")}</tbody></table></div>
      ${canWrite() ? `<button class="btn btn-sm mt" id="psAddLine">+ ${t("Add cost line")}</button>` : ""}
      <p class="muted" style="font-size:12px">${t("A blank ‘From’ means the line runs from the first forecast month.")}</p></div>

    <div class="pf-two mt">
      <div class="card pf-edit"><h3>${t("One-off items")}</h3>
        <table class="tbl"><thead><tr><th>${t("Month")}</th><th>${t("Direction")}</th><th>${t("What")}</th><th class="num">${t("Amount")}</th><th></th></tr></thead>
          <tbody id="psOne">${d.oneoffs.map(oneRow).join("")}</tbody></table>
        ${canWrite() ? `<button class="btn btn-sm mt" id="psAddOne">+ ${t("Add one-off")}</button>` : ""}</div>
      <div class="card pf-edit"><h3>CAPEX</h3>
        <table class="tbl"><thead><tr><th>${t("Month")}</th><th>${t("Asset")}</th><th class="num">${t("Amount")}</th><th class="num">${t("Life (mo)")}</th><th></th></tr></thead>
          <tbody id="psCap">${d.capex.map(capRow).join("")}</tbody></table>
        ${canWrite() ? `<button class="btn btn-sm mt" id="psAddCap">+ ${t("Add asset")}</button>` : ""}</div>
    </div>

    ${canWrite() ? `<div class="form-actions"><button class="btn btn-danger" id="psDel">${t("Delete SBU")}</button>
      <button class="btn btn-primary" id="psSave">${t("Save & re-run the analysis")}</button></div>` : ""}`;

  wireEntImageField($("#pfBody"), d.name);
  const bindDel = () => $$("#pfBody .pl-del").forEach(b => b.onclick = () => b.closest("tr").remove());
  bindDel();
  const add = (sel, html) => { $(sel).insertAdjacentHTML("beforeend", html); bindDel(); };
  if ($("#psAddLine")) $("#psAddLine").onclick = () => add("#psLines", lineRow({ category: "people", basis: "fixed" }));
  if ($("#psAddOne")) $("#psAddOne").onclick = () => add("#psOne", oneRow({ flow: "in" }));
  if ($("#psAddCap")) $("#psAddCap").onclick = () => add("#psCap", capRow({ life_months: 48 }));

  if ($("#psSave")) $("#psSave").onclick = async () => {
    const n = id => parseFloat($(id).value) || 0, frac = id => (parseFloat($(id).value) || 0) / 100;
    const payload = {
      name: $("#psName").value, code: $("#psCode").value, company_id: parseInt($("#psCo").value, 10),
      stage: $("#psStage").value, launch_month: $("#psLaunch").value, sbu_type: $("#psType").value || null,
      target_year: parseInt($("#psYear").value, 10), actual_through: $("#psThrough").value,
      horizon_end: $("#psHorizon").value, burn_budget: n("#psBudget"), notes: $("#psNotes").value,
      project_ids: $$("#pfBody .ps-prj").filter(c => c.checked).map(c => parseInt(c.value, 10)),
      assumptions: {
        arpu: n("#paArpu"), arpu_growth_annual: frac("#paArpuG"), revenue_start_month: $("#paRevStart").value,
        start_users: n("#paStartU"), new_users_first: n("#paNew"), new_users_growth: frac("#paNewG"),
        churn_monthly: frac("#paChurn"), server_base: n("#paSvBase"), server_per_user: n("#paSvUser"),
        server_step_users: n("#paSvStepU"), server_step_cost: n("#paSvStepC"),
      },
      lines: $$("#psLines tr").map(tr => ({
        label: $(".pl-label", tr).value, category: $(".pl-cat", tr).value,
        monthly_amount: parseFloat($(".pl-amt", tr).value) || 0, basis: $(".pl-basis", tr).value,
        start_month: $(".pl-start", tr).value, end_month: $(".pl-end", tr).value,
        escalation_annual: (parseFloat($(".pl-esc", tr).value) || 0) / 100,
      })),
      oneoffs: $$("#psOne tr").map(tr => ({ month: $(".po-month", tr).value, flow: $(".po-flow", tr).value,
        label: $(".po-label", tr).value, amount: parseFloat($(".po-amt", tr).value) || 0 })),
      capex: $$("#psCap tr").map(tr => ({ month: $(".pc-month", tr).value, label: $(".pc-label", tr).value,
        amount: parseFloat($(".pc-amt", tr).value) || 0, life_months: parseInt($(".pc-life", tr).value, 10) || 48 })),
    };
    try {
      await api(`/api/products/${pid}`, { method: "PUT", json: payload });
      toast(t("Saved — analysis re-run"));
      state.pfTab = "overview"; reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#psDel")) $("#psDel").onclick = async () => {
    if (!confirm(t("Delete this SBU and all its drivers? The ledger is not touched."))) return;
    try { await api(`/api/products/${pid}`, { method: "DELETE" }); toast(t("SBU deleted")); state.pfId = null; reload(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ (v1.12c) RKAP */
// Rencana Kerja dan Anggaran Perusahaan for year N+1 (the year open + 1).
// Input: the offices' 6000 budgets and the investment program, month by month -
// saved straight into the N+1 Budget Center and Investment Center schedule.
// RKAP: Phase 1 + Phase 2 = 80%, BNS 20% -> NCT -> + COGS = net (SP2D) ->
// + cuts = gross (KOTOR) -> targets per division, against the N+1 projects.
const RK_MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// colours in the consulting style: deep navy, blues and teals, orange as the accent
const RK_PAL = ["#0b3c5d", "#1f6fb2", "#00a3ad", "#f28c28", "#5bc0de", "#ffb547", "#6c7a89", "#2e8b57", "#8e5bd8", "#d64550", "#3d9970", "#b7950b"];
const rkCol = i => RK_PAL[i % RK_PAL.length];
// opened from the menu it starts on the opening picture; inside it (keep) it stays on its tab
async function pageRkap(el, keep) {
  const PY = state.year + 1;
  if (state.rkJump) { state.rkTab = state.rkJump; state.rkJump = null; }
  else if (keep !== true || !state.rkTab) state.rkTab = "open";
  const tab = state.rkTab;
  el.innerHTML = `
    <div class="page-head" ${tab === "open" ? 'style="display:none"' : ""}><h2>RKAP ${PY}</h2>
      <div class="page-actions"><div class="seg-group" id="rkTabs">
        <button class="seg" data-t="open" title="${t("Opening")}">&#8962;</button>
        <button class="seg ${tab === "rkap" ? "active" : ""}" data-t="rkap">RKAP</button>
        <button class="seg ${tab === "input" ? "active" : ""}" data-t="input">${t("Input")}</button>
        <button class="seg ${tab === "harmony" ? "active" : ""}" data-t="harmony">${t("Harmonization")}</button></div></div></div>
    <div id="rkBody"><div class="card"><div class="empty">Loading…</div></div></div>`;
  const reload = () => pageRkap(el, true);
  const go = v => { state.rkTab = v; reload(); };
  $$("#rkTabs .seg").forEach(b => b.onclick = () => go(b.dataset.t));
  const body = $("#rkBody");
  if (tab === "open") return rkOpening(body, PY, go);
  if (tab === "input") return rkInput(body, PY, reload);
  if (tab === "harmony") return rkHarmony(body, PY);
  let R;
  try { R = await api(`/api/rkap?${scopeQS()}`); } catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  $("#scopeBadge").textContent = R.scope;
  rkOverview(body, R, reload);
}

// (v1.13) Harmonization: the Budget Center's N+1 plan (what the RKAP reads)
// against year N's budget and actual - what is not aligned
const RKH_ST = { dropped: ["bad", "Dropped in the RKAP"], new: ["completed", "New in the RKAP"], below_run: ["draft", "Below this year's pace"],
  above: ["draft", "Well above this year"], aligned: ["posted", "Aligned"] };
async function rkHarmony(body, PY) {
  let H;
  try { H = await api(`/api/rkap/harmony?${scopeQS()}&plan_year=${PY}`); }
  catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; return; }
  $("#scopeBadge").textContent = H.scope;
  const rows = state.rkhAll ? H.rows : H.rows.filter(r => r.status !== "aligned");
  const off = H.rows.length - (H.counts.aligned || 0);
  body.innerHTML = `<div class="card"><div class="lv-head"><h3 style="margin:0">${t("Harmonization")} · RKAP ${PY} ${t("against")} ${H.year}</h3>
      <span class="muted">${t("Budget Center")} ${PY} ${t("vs")} ${H.year} ${t("budget and actual")} · ${H.months} ${t("month(s) booked in")} ${H.year}, ${t("full-year pace")}</span></div>
    <div class="arh-k">${Object.entries(RKH_ST).map(([k, [c, l]]) => `<span class="rkh-${c}"><small>${t(l)}</small><b>${H.counts[k] || 0}</b></span>`).join("")}</div>
    <div class="filters" style="margin:10px 0"><label class="seg-check"><input type="checkbox" id="rkhAll" ${state.rkhAll ? "checked" : ""}> ${t("Show aligned accounts too")}</label>
      <span class="muted">${off ? `${off} ${t("account(s) to look at")}` : `&#10003; ${t("Everything is aligned with")} ${H.year}`}</span>
      <button class="btn btn-sm" id="rkhBc" style="margin-left:auto">${t("Open")} ${PY} ${t("in the Budget Center")} &rarr;</button></div>
    <div class="rk-scroll"><table class="tbl"><thead><tr><th>Co.</th><th>${t("Account")}</th><th class="num">${t("Budget")} ${H.year}</th><th class="num">${t("Actual")} ${H.year}</th>
      <th class="num">${t("Pace")} ${H.year}</th><th class="num">RKAP ${PY}</th><th class="num">${t("vs budget")} ${H.year}</th><th>${t("Status")}</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td>${esc(r.company_code)}</td><td><b>${esc(r.code)}</b> ${esc(r.name)}${r.type === "revenue" ? ` <span class="pill completed">${t("revenue")}</span>` : ""}</td>
        <td class="num">${fmt(r.budget_n)}</td><td class="num">${fmt(r.actual_n)}</td><td class="num muted">${fmt(r.run_rate)}</td><td class="num"><b>${fmt(r.plan)}</b></td>
        <td class="num ${r.vs_budget < 0 ? "neg" : ""}">${fmt(r.vs_budget)}</td><td><span class="pill ${RKH_ST[r.status][0]}">${t(RKH_ST[r.status][1])}</span></td></tr>`).join("")
        || `<tr><td colspan="8" class="empty">${t("Nothing to show.")}</td></tr>`}</tbody></table></div>
    <p class="muted" style="font-size:12px;margin:8px 0 0">${t("Dropped = budgeted or spent this year, nothing in the RKAP. New = only in the RKAP. Below this year's pace = the plan is more than 20% under what this year is running at. Well above = more than 25% over this year's budget and pace.")}</p></div>
    ${H.investments.length ? `<div class="card mt"><h3>${t("Investments whose RKAP plan does not fit the budget")}</h3>
      <table class="tbl"><thead><tr><th>${t("Investment")}</th><th class="num">${t("Budget")}</th><th class="num">${t("Spent so far")}</th><th class="num">${t("Left")}</th><th class="num">RKAP ${PY}</th><th></th></tr></thead>
      <tbody>${H.investments.map(i => `<tr><td><b>${esc(i.name)}</b> <span class="muted">${esc(i.company_code)}</span></td><td class="num">${fmt(i.budget)}</td><td class="num">${fmt(i.spent)}</td>
        <td class="num ${i.budget_left < 0 ? "neg" : ""}">${fmt(i.budget_left)}</td><td class="num"><b>${fmt(i.total)}</b></td>
        <td><span class="pill ${i.harmony === "over" ? "bad" : "draft"}">${i.harmony === "over" ? t("over budget") : t("no budget")}</span></td></tr>`).join("")}</tbody></table></div>` : ""}`;
  $("#rkhAll").onchange = e => { state.rkhAll = e.target.checked; rkHarmony(body, PY); };
  $("#rkhBc").onclick = () => {
    state.year = PY;
    localStorage.setItem("erp.year", String(PY));
    const ys = $("#yearSelect");
    if (ys && ![...ys.options].some(o => o.value === String(PY))) ys.add(new Option(PY, PY));
    if (ys) ys.value = String(PY);
    location.hash = "#/budgets";
  };
}

// the opening: a picture (editable in the settings) with the two ways in
function rkOpening(body, PY, go) {
  body.innerHTML = `<div class="card or-opening rk-opening"><div class="or-scene"><div class="or-frame">
      <img src="/api/rkap/picture?v=${encodeURIComponent(state.rkPicV || "0")}" alt="RKAP ${PY}"
        onerror="this.onerror=null;this.src='/static/assets/art/sbu-observatory.webp'">
      <div class="or-title rk-o-title"><h2>RKAP ${PY}</h2></div>
      <div class="or-bottom rk-o-btns">
        <button class="or-consult-btn rk-o-see" id="rkSee">&#9873; ${t("SEE RKAP")}</button>
        <button class="or-consult-btn rk-o-inp" id="rkInp">&#9998; ${t("INPUT RKAP")}</button>
      </div></div></div></div>`;
  $("#rkSee").onclick = () => go("rkap");
  $("#rkInp").onclick = () => go("input");
}

// The RKAP picture standard (v1.13): a JPEG or PNG, 16:9, at least 480p (854 x 480).
// Kept at full size; only a picture wider than 4K is brought down to 3840 wide.
async function rkPicBlob(file, min) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error(t("That file is not a picture the browser can read"))); i.src = url; });
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!/^image\/(png|jpeg)$/.test(file.type)) throw new Error(t("The RKAP picture must be a JPEG or PNG file"));
    if (w < min[0] || h < min[1]) throw new Error(`${t("The RKAP picture must be at least")} ${min[0]} × ${min[1]} (480p) — ${t("this one is")} ${w} × ${h}`);
    if (Math.abs(w / h - 16 / 9) > 0.02 * 16 / 9) throw new Error(`${t("The RKAP picture must be 16:9 (e.g. 1280 × 720, 1920 × 1080)")} — ${t("this one is")} ${w} × ${h}`);
    if (w <= 3840 && file.size <= 10 * 1024 * 1024) return file;   // sent as it is
    const k = Math.min(1, Math.max(3840 / w, min[0] / w));
    const c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
    let blob = await new Promise(r => c.toBlob(r, file.type === "image/png" ? "image/png" : "image/jpeg", 0.92));
    if (!blob || blob.size > 10 * 1024 * 1024) blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.85));
    return blob;
  } finally { URL.revokeObjectURL(url); }
}

// the opening picture: upload one of its own, or pick a painted scene
async function rkPictureModal(done) {
  let o;
  try { o = await api("/api/rkap/picture/options"); } catch (e) { toast(e.message, true); return; }
  const root = openModal(`
    <p class="muted" style="margin-top:0">${t("The picture shown when RKAP opens. Upload one of your own, or pick a painted scene.")}</p>
    <div class="warn watch" style="margin-bottom:10px"><span class="warn-ic">›</span><span>${t("Standard: at least")} <b>${o.min[0]} × ${o.min[1]}</b> (480p) · <b>16:9</b> · JPEG / PNG · ${t("up to")} 10 MB ·
      ${t("the picture is kept at full resolution. The painted scenes are 1200 × 800 and look softer at this size.")}</span></div>
    <div class="rk-pic-cur"><img src="/api/rkap/picture?v=${encodeURIComponent(state.rkPicV || "0")}" alt="">
      <span>${o.uploaded ? `<b>${t("Your own picture")}</b>` : `<b>${t("Painted scene")}</b> · ${esc(o.art)}`}</span></div>
    <div class="form-actions" style="justify-content:flex-start;margin:10px 0">
      <label class="btn">&#8679; ${t("Upload a picture")}<input type="file" id="rkPicFile" accept="image/png,image/jpeg" hidden></label>
      <button class="btn btn-ghost" id="rkPicReset">${t("Back to the default")}</button></div>
    <b>${t("Painted scenes")}</b>
    <div class="rk-pic-grid">${o.arts.map(a => `<button class="rk-pic ${!o.uploaded && a === o.art ? "active" : ""}" data-a="${esc(a)}" title="${esc(a)}">
      <img src="/static/assets/art/${esc(a)}.webp" alt=""></button>`).join("")}</div>`,
    { title: t("RKAP opening picture"), wide: true });
  const fin = () => { state.rkPicV = String(Date.now()); closeModal(); toast(t("Saved")); done && done(); };
  const pick = async art => {
    try { await api("/api/rkap/picture", { method: "PUT", json: { art } }); fin(); } catch (e) { toast(e.message, true); }
  };
  $$(".rk-pic", root).forEach(b => b.onclick = () => pick(b.dataset.a));
  $("#rkPicReset", root).onclick = () => pick(o.default);
  $("#rkPicFile", root).onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const blob = await rkPicBlob(file, o.min);
      const fd = new FormData();
      fd.append("file", blob, ({ "image/jpeg": "picture.jpg", "image/png": "picture.png", "image/gif": "picture.gif" })[blob.type] || "picture.webp");
      await api("/api/rkap/picture", { method: "POST", body: fd });
      fin();
    } catch (err) { toast(err.message, true); }
  };
}

function rkBox(cls, title, amount, sub, extra) {
  return `<div class="rk-box ${cls}"><span class="rk-t">${title}</span>${amount != null ? `<b title="${fmtRp(amount)}">${fmtShortRp(amount)}</b>` : ""}
    ${sub ? `<small>${sub}</small>` : ""}${extra || ""}</div>`;
}

function rkOverview(body, R, reload) {
  const C = R.chain, S = R.settings, PY = R.year;
  const empty = !C.base;
  const pt = S.phase_target || [50, 50];
  const flow = `<div class="rk-flow">
    <div class="rk-col rk-in">
      <div class="rk-pair">
        <div class="rk-group">
          ${rkBox("ph1", `${t("Phase 1")}<br>Officio ${PY}`, C.phase1, `${C.phase1_pct}% <span class="muted">· ${t("target")} ${pt[0]}%</span>`)}
          ${rkBox("ph2", `${t("Phase 2")}<br>${t("Investment program")}`, C.phase2, `${C.phase2_pct}% <span class="muted">· ${t("target")} ${pt[1]}%</span>`)}
          ${C.sbu_funded ? rkBox("ph3", `${t("SBU funded")}<br><span class="muted">${t("funded by the RKAP")}</span>`, C.sbu_funded, `${C.sbu_funded_pct}%`) : ""}
        </div>
        <div class="rk-pct">${C.base_pct}%<small>${fmtShortRp(C.base)}</small></div>
      </div>
      <div class="rk-pair">
        ${rkBox("bns", `${t("Structured sharing scheme")} (BNS)`, C.bns, t("the corporate reserve - fail-safe"))}
        <div class="rk-pct">${C.bns_pct}%<small>${fmtShortRp(C.bns)}</small></div>
      </div>
    </div>
    <div class="rk-arrow">&#10140;</div>
    <div class="rk-col rk-mid">
      <div class="rk-stack">
        ${C.sbu_used ? rkBox("sbuin", `${t("SBU funding")}<br><span class="muted">${t("the SBUs fund part of the NCT")}</span>`, -C.sbu_used,
          `${t("NCT needed")} ${fmtShortRp(C.nct_total)} − SBU ${fmtShortRp(C.sbu_used)}`) : ""}
        ${rkBox("nct", `${t("Expected profit")} (NCT)${C.sbu_used ? ` · ${t("from projects")}` : ""}`, C.nct, C.sbu_used ? t("after the SBU funding") : t("Phase 1 + 2 + BNS"))}
        ${rkBox("cogs", `${t("COGS in projects")}<br><span class="muted">(SDM, OPS, CR)</span>`, C.cogs, `${C.cogs_pct}% ${t("of net")}${S.cogs_pct == null && C.cogs_auto != null ? ` · ${t("from")} ${R.base_year} ${t("actuals")}` : ""}`)}
      </div>
      ${rkBox("cuts", `${t("Cuts (tax, negotiation, etc.)")}`, C.cuts, `${C.cuts_pct}% ${t("of gross")}`)}
    </div>
    <div class="rk-col rk-net">${rkBox("net", `${t("Net project value")}<br>(SP2D) <span class="muted">${t("govt sectors")}</span>`, C.net, "NCT + COGS")}</div>
    <div class="rk-col rk-gross">${rkBox("gross", `${t("Gross project value")}<br><b class="rk-kotor">KOTOR</b><br><span class="muted">(${t("project / contract / pagu")})</span>`, C.gross, t("net + cuts"))}</div>
    <div class="rk-arrow">&#10140;</div>
    <div class="rk-col rk-divs">${R.divisions.map((d, i) => `<div class="rk-div" style="border-color:${rkCol(i)}">
        <span class="rk-div-h" style="background:${rkCol(i)}">TARGET</span><b>${esc(d.name)}</b>
        <span class="rk-div-v" title="${fmtRp(d.target_gross)}">${fmtShortRp(d.target_gross)}</span>
        <small>${d.share}% · NCT ${fmtShortRp(d.target_nct)}</small></div>`).join("")}</div>
  </div>`;
  const officeRow = o => `<tbody class="rk-off" data-c="${o.company_id}">
      <tr class="rk-off-h"><td><span class="iv-chev">&#9662;</span> <b>${esc(o.code)}</b> <span class="muted">${esc(o.name)}</span></td>
        ${o.months.map(v => `<td class="num">${v ? fmtShort(v) : "—"}</td>`).join("")}<td class="num"><b>${fmt(o.total)}</b></td></tr>
      ${o.accounts.map(a => `<tr class="rk-acc ${a.depreciation && !S.include_depreciation ? "rk-out" : ""}"><td>${esc(a.code)} ${esc(a.name)}${a.depreciation && !S.include_depreciation ? ` <span class="muted">(${t("not counted")})</span>` : ""}</td>
        ${a.months.map(v => `<td class="num">${v ? fmtShort(v) : ""}</td>`).join("")}<td class="num">${fmt(a.total)}</td></tr>`).join("")}</tbody>`;
  const invRow = i => `<tr><td><b>${esc(i.name)}</b><br><span class="muted">${esc(i.company_code)} · ${esc(t(INV_CATEGORIES[i.category] || i.category))}</span></td>
      <td>${i.project_code ? `&#8627; <b>${esc(i.project_code)}</b> ${esc(i.project_name || "")}` : `<span class="muted">${t("no linked project")}</span>`}</td>
      <td class="num">${fmt(i.committed_amount)}${i.harmony === "over" ? `<br><span class="pill bad" title="${t("The plan is more than the budget left")}">${t("over budget")}</span>`
        : i.harmony === "no_budget" ? `<br><span class="pill draft">${t("no budget")}</span>` : ""}</td><td class="num muted">${fmt(i.spent)}</td>
      <td class="num"><b>${fmt(i.total)}</b></td>
      <td><span class="rk-spark">${(() => { const mx = Math.max(1, ...i.months); return i.months.map((v, k) => `<i title="${RK_MON[k]} ${fmtRp(v)}" style="height:${Math.round(100 * v / mx)}%"></i>`).join(""); })()}</span></td></tr>`;
  const divCard = (d, i) => {
    const cov = d.coverage_pct == null ? 0 : Math.max(0, Math.min(100, d.coverage_pct));
    return `<div class="card rk-dcard" style="border-top:4px solid ${rkCol(i)}"><div class="rk-dhead"><b>${esc(d.name)}</b><span class="muted">${d.share}% · ${d.sector_names.length ? d.sector_names.map(esc).join(", ") : t("every other sector + unassigned")}</span></div>
      <div class="rk-dnums"><span><small>${t("Target gross")}</small><b>${fmtShortRp(d.target_gross)}</b></span>
        <span><small>${t("Target NCT")}</small><b>${fmtShortRp(d.target_nct)}</b></span>
        <span><small>${t("Planned NCT")} ${PY}</small><b class="${d.planned_nct >= d.target_nct && d.target_nct ? "pos" : ""}">${fmtShortRp(d.planned_nct)}</b></span>
        <span><small>${t("Gap")}</small><b class="${d.gap > 0 ? "neg" : "pos"}">${fmtShortRp(d.gap)}</b></span></div>
      <div class="rk-cov"><i style="width:${cov}%;background:${rkCol(i)}"></i><em>${d.coverage_pct == null ? "—" : d.coverage_pct + "%"} ${t("covered by the")} ${PY} ${t("projects")}</em></div>
      ${d.projects.length ? `<table class="tbl rk-ptbl"><thead><tr><th>${t("Project")} ${PY}</th><th class="num">${t("Revenue")}</th><th class="num">${t("Cost")}</th><th class="num">NCT</th></tr></thead>
        <tbody>${d.projects.map(p => `<tr><td><b>${esc(p.code)}</b> ${esc(p.name)} <span class="muted">${esc(p.company)}</span></td><td class="num">${fmtShort(p.revenue)}</td>
          <td class="num">${fmtShort(p.expense)}</td><td class="num ${p.nct < 0 ? "neg" : ""}">${fmtShort(p.nct)}</td></tr>`).join("")}</tbody></table>`
        : `<p class="muted" style="font-size:12px">${t("No")} ${PY} ${t("project budget in this division yet - budget the projects in the Budget Center for")} ${PY}.</p>`}</div>`;
  };
  // what the projects' gross pays for: the spending the SBUs did not already fund
  const share = C.nct_total ? C.nct / C.nct_total : 1;
  const parts = [[t("Phase 1"), C.phase1 * share, RK_PAL[1]], [t("Phase 2"), C.phase2 * share, RK_PAL[2]],
    [t("SBU funded"), (C.sbu_funded || 0) * share, RK_PAL[8]], ["BNS", C.bns * share, RK_PAL[3]],
    ["COGS", C.cogs, RK_PAL[6]], [t("Cuts"), C.cuts, RK_PAL[5]]].filter(p => p[1] > 0.5 || p[0] === t("Phase 1"));
  const comp = C.gross > 0 ? `<div class="card mt"><h3>${t("What the gross is made of")} <span class="muted" style="font-weight:500;font-size:13px">· KOTOR ${fmtShortRp(C.gross)}</span></h3>
      <div class="rk-comp">${parts.filter(p => p[1] > 0).map(p => `<i style="flex:${p[1]};background:${p[2]}" title="${esc(p[0])} ${fmtRp(p[1])}"><span>${Math.round(100 * p[1] / C.gross)}%</span></i>`).join("")}</div>
      <div class="rk-legend">${parts.map(p => `<span><i style="background:${p[2]}"></i>${esc(p[0])} <b>${fmtShortRp(p[1])}</b></span>`).join("")}</div>
      <div class="rk-comp rk-comp-div">${R.divisions.map((d, i) => `<i style="flex:${d.share || 0.0001};background:${rkCol(i)}" title="${esc(d.name)} ${fmtRp(d.target_gross)}"><span>${esc(d.name)} · ${d.share}%</span></i>`).join("")}</div></div>` : "";
  body.innerHTML = `
    ${empty ? `<div class="card"><div class="warn watch"><span class="warn-ic">›</span><span>${t("Nothing is planned for")} ${PY} ${t("yet. Fill the office costs and the investment program on the Input tab - they are saved into the")} ${PY} ${t("Budget Center and Investment Center.")}</span></div></div>` : ""}
    <div class="card ${empty ? "mt " : ""}rk-flow-card">${flow}</div>
    <div class="grid kpis mt">
      <div class="kpi"><div class="kpi-label">${t("Required NCT")} ${PY}</div><div class="kpi-value" style="font-size:18px">${fmtShortRp(C.nct)}</div><div class="kpi-sub">${t("profit the projects must bring")}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Planned NCT")} ${PY}</div><div class="kpi-value" style="font-size:18px">${fmtShortRp(R.planned.nct)}</div><div class="kpi-sub">${R.projects.length} ${t("project budget(s)")}</div></div>
      <div class="kpi ${R.planned.gap > 0 ? "red" : "green"}"><div class="kpi-label">${t("Gap to cover")}</div><div class="kpi-value" style="font-size:18px">${fmtShortRp(R.planned.gap)}</div><div class="kpi-sub">${R.planned.coverage_pct == null ? "—" : R.planned.coverage_pct + "% " + t("covered")}</div></div>
      <div class="kpi hl"><div class="kpi-label">${t("Gross to win")} (KOTOR)</div><div class="kpi-value" style="font-size:18px">${fmtShortRp(C.gross)}</div><div class="kpi-sub">${t("all divisions")}</div></div>
    </div>
    <div class="card mt"><div class="lv-head"><h3 style="margin:0">${t("Phase 1 · Officio")} ${PY} — ${t("per office")}</h3>
        <span class="muted">${R.offices.filter(o => o.total).length} ${t("of")} ${R.offices.length} ${t("offices budgeted")} · ${t("6000 accounts, from the")} ${PY} ${t("Budget Center")}</span></div>
      <div class="rk-scroll"><table class="tbl rk-mtbl"><thead><tr><th>${t("Office")} / ${t("account")}</th>${RK_MON.map(m => `<th class="num">${m}</th>`).join("")}<th class="num">${t("Total")}</th></tr></thead>
        ${R.offices.map(officeRow).join("")}
        <tbody><tr class="total"><td>${t("Phase 1 total")}</td>${RK_MON.map((_, k) => `<td class="num">${fmtShort(R.offices.reduce((a, o) => a + o.months[k], 0))}</td>`).join("")}<td class="num">${fmt(C.phase1)}</td></tr></tbody></table></div>
      ${S.include_depreciation ? "" : `<p class="muted" style="font-size:12px;margin:6px 0 0">${t("Depreciation (65xx) is shown but not counted: it is not money that leaves.")}</p>`}</div>
    <div class="card mt"><div class="lv-head"><h3 style="margin:0">${t("Phase 2 · Investment program")} ${PY} — ${t("the chain in the Investment Center")}</h3>
        <span class="muted">${t("investment → linked project → budget → spent so far → planned")} ${PY}</span></div>
      <table class="tbl"><thead><tr><th>${t("Investment")}</th><th>${t("Linked project")}</th><th class="num">${t("Budget")}</th><th class="num">${t("Spent so far")}</th>
        <th class="num">${t("Planned")} ${PY}</th><th>${t("By month")}</th></tr></thead>
        <tbody>${R.investments.map(invRow).join("") || `<tr><td colspan="6" class="empty">${t("No investment in the scope.")}</td></tr>`}
        <tr class="total"><td colspan="4">${t("Phase 2 total")}</td><td class="num">${fmt(C.phase2)}</td><td></td></tr></tbody></table></div>
    ${rkSbuCard(R)}
    <h3 class="mt">${t("Targets per division vs the")} ${PY} ${t("projects")}</h3>
    <div class="rk-dgrid">${R.divisions.map(divCard).join("")}</div>
    ${comp}
    <div class="card mt"><h3>${t("Money needed per month")} ${PY} <span class="muted" style="font-weight:500;font-size:13px">· Phase 1 + Phase 2</span></h3>
      ${chartBars(RK_MON, [{ name: `${t("Phase 1")} · Officio`, color: RK_PAL[1], values: C.months_p1 || C.months_need },
        { name: `${t("Phase 2")} · ${t("Investment program")}`, color: RK_PAL[2], values: C.months_p2 || RK_MON.map(() => 0) },
        ...((C.months_p3 || []).some(v => v) ? [{ name: t("SBU funded"), color: RK_PAL[8], values: C.months_p3 }] : []),
        ...((C.months_sbu_in || []).some(v => v) ? [{ name: t("SBU funding in"), color: RK_PAL[7], values: C.months_sbu_in }] : []),
        { name: t("Total"), color: RK_PAL[3], type: "line", values: C.months_need }])}</div>
    ${canWrite() ? rkSettingsCard(R) : ""}`;
  $$("#rkBody tr.rk-off-h").forEach(tr => tr.onclick = () => tr.closest("tbody").classList.toggle("open"));
  if (canWrite()) rkSettingsWire(R, reload);
}

const RK_SBU_MODE = { fund: ["Funds the RKAP", "pos"], funded: ["Funded by the RKAP", "neg"], off: ["Not in the RKAP", "muted"] };
function rkSbuCard(R) {
  const C = R.chain, PY = R.year, list = R.sbus || [];
  if (!list.length) return "";
  const spark = m => { const mx = Math.max(1, ...m); return `<span class="rk-spark">${m.map((v, k) => `<i title="${RK_MON[k]} ${fmtRp(v)}" style="height:${Math.round(100 * v / mx)}%"></i>`).join("")}</span>`; };
  return `<div class="card mt"><div class="lv-head"><h3 style="margin:0">${t("SBU funding mechanism")} ${PY}</h3>
      <span class="muted">${t("funds the RKAP")}: <b class="pos">${fmtShortRp(C.sbu_contrib)}</b> · ${t("funded by the RKAP")}: <b class="neg">${fmtShortRp(C.sbu_funded)}</b></span></div>
    <table class="tbl"><thead><tr><th>SBU</th><th>${t("Mechanism")}</th><th class="num">${t("Planned")} ${PY}</th><th>${t("By month")}</th></tr></thead>
      <tbody>${list.map(x => `<tr class="${x.mode === "off" ? "rk-out" : ""}"><td><b>${esc(x.name)}</b> <span class="muted">${esc(x.company_code)}</span></td>
        <td><span class="rk-mode rk-mode-${x.mode}">${t(RK_SBU_MODE[x.mode][0])}</span></td>
        <td class="num"><b>${x.mode === "off" ? "—" : fmt(x.total)}</b></td><td>${x.mode === "off" ? "" : spark(x.months)}</td></tr>`).join("")}</tbody></table>
    ${C.sbu_contrib > C.nct_total && C.nct_total ? `<p class="muted" style="font-size:12px;margin:6px 0 0">${t("The SBUs bring more than the NCT needed - the projects have nothing left to cover.")}</p>` : ""}</div>`;
}

function rkSettingsCard(R) {
  const S = R.settings;
  const secs = R.sectors;
  return `<div class="card mt rk-set"><h3>${t("RKAP settings")} ${R.year} <span class="muted" style="font-weight:500;font-size:13px">· ${t("decided in the BOD meeting")}</span></h3>
    <div class="form-grid">
      <label>BNS (%) <input id="rkBns" type="number" step="0.5" value="${S.bns_pct}"></label>
      <label>${t("COGS, % of net")} <input id="rkCogs" type="number" step="0.5" value="${S.cogs_pct == null ? "" : S.cogs_pct}" placeholder="${R.chain.cogs_auto != null ? R.chain.cogs_auto + " (" + R.base_year + " " + t("actuals") + ")" : "50"}"></label>
      <label>${t("Cuts, % of gross")} <input id="rkCuts" type="number" step="0.5" value="${S.cuts_pct}"></label>
      <label>${t("Phase 1 / Phase 2 target (%)")} <span style="display:flex;gap:6px"><input id="rkP1" type="number" value="${S.phase_target[0]}"><input id="rkP2" type="number" value="${S.phase_target[1]}"></span></label>
      <label class="full" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" id="rkDep" ${S.include_depreciation ? "checked" : ""} style="width:auto"> ${t("Count depreciation (65xx) in Phase 1")}</label>
    </div>
    <b>${t("Divisions")}</b> <span class="muted" style="font-size:12px">${t("shares add up to 100%; a project goes to the division of its sector, unassigned to the last one")}</span>
    <div id="rkDivs">${S.divisions.map(d => rkDivRow(d, secs)).join("")}</div>
    <div class="rk-dfoot"><button class="btn btn-sm" id="rkDivAdd">+ ${t("Add division")}</button>
      <span class="muted" id="rkDivSum"></span></div>
    <div class="rk-picset"><b>${t("Opening picture")}</b> <span class="muted" style="font-size:12px">${t("the picture shown when RKAP opens")}</span>
      <div style="margin-top:6px"><button class="btn btn-sm" id="rkPicSet">&#9998; ${t("Edit picture")}</button></div></div>
    <div class="form-actions"><button class="btn btn-primary" id="rkSave">${t("Save settings")}</button></div></div>`;
}
function rkDivRow(d, secs) {
  return `<div class="rk-drow" data-k="${esc(d.key)}"><span class="rk-dot"></span>
      <input class="rk-dn" value="${esc(d.name)}" placeholder="${t("Division name")}"><input class="rk-ds" type="number" step="0.5" value="${d.share}"><span class="muted">%</span>
      <span class="rk-dsec">${secs.map(s => `<label><input type="checkbox" value="${s.id}" ${(d.sectors || []).includes(s.id) ? "checked" : ""}> ${esc(s.name)}</label>`).join("")}</span>
      <button class="btn btn-ghost btn-sm rk-ddel" title="${t("Delete this division")}">&#10005;</button></div>`;
}
function rkSettingsWire(R, reload) {
  const box = $("#rkDivs");
  const sync = () => {
    const rows = $$(".rk-drow", box);
    rows.forEach((r, i) => { $(".rk-dot", r).style.background = rkCol(i); $(".rk-ddel", r).disabled = rows.length < 2; });
    const sum = rows.reduce((a, r) => a + (parseFloat($(".rk-ds", r).value) || 0), 0);
    const el = $("#rkDivSum");
    el.textContent = `${t("Total")} ${Math.round(sum * 100) / 100}%`;
    el.className = Math.abs(sum - 100) > 0.05 ? "neg" : "pos";
  };
  box.addEventListener("input", sync);
  box.addEventListener("click", e => {
    const b = e.target.closest(".rk-ddel");
    if (!b || $$(".rk-drow", box).length < 2) return;
    b.closest(".rk-drow").remove();
    sync();
  });
  $("#rkDivAdd").onclick = () => {
    if ($$(".rk-drow", box).length >= 12) { toast(t("At most 12 divisions"), true); return; }
    box.insertAdjacentHTML("beforeend", rkDivRow({ key: "d" + Date.now().toString(36), name: "", share: 0, sectors: [] }, R.sectors));
    sync();
    $$(".rk-dn", box).pop().focus();
  };
  $("#rkPicSet").onclick = () => rkPictureModal(reload);
  sync();
  $("#rkSave").onclick = async () => {
    const num = id => $(id).value === "" ? null : parseFloat($(id).value);
    const payload = { plan_year: R.year, bns_pct: num("#rkBns"), cogs_pct: num("#rkCogs"), cuts_pct: num("#rkCuts"),
      phase_target: [num("#rkP1") || 0, num("#rkP2") || 0], include_depreciation: $("#rkDep").checked,
      divisions: $$("#rkDivs .rk-drow").map(r => ({ key: r.dataset.k, name: $(".rk-dn", r).value, share: parseFloat($(".rk-ds", r).value) || 0,
        sectors: $$(".rk-dsec input", r).filter(c => c.checked).map(c => parseInt(c.value, 10)) })) };
    try { await api(`/api/rkap/settings?plan_year=${R.year}`, { method: "PUT", json: payload }); toast(t("Saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

// ---- Input: the offices' 6000 budgets and the investment program, per month ----
async function rkInput(body, PY, reload) {
  if (!state.rkIn) state.rkIn = "office";
  const cos = (state.me.companies || []).filter(c => state.companyId === "all" || String(c.id) === String(state.companyId));
  if (!state.rkCo || !cos.some(c => String(c.id) === String(state.rkCo))) state.rkCo = cos.length ? cos[0].id : null;
  body.innerHTML = `<div class="card">
    <div class="lv-head"><div class="seg-group" id="rkIn">
        <button class="seg ${state.rkIn === "office" ? "active" : ""}" data-v="office">${t("Office cost")} (6000)</button>
        <button class="seg ${state.rkIn === "inv" ? "active" : ""}" data-v="inv">${t("Investment program")}</button>
        <button class="seg ${state.rkIn === "sbu" ? "active" : ""}" data-v="sbu">${t("SBU funding")}</button></div>
      ${state.rkIn === "office" ? `<label class="muted">${t("Office")} <select id="rkCo">${cos.map(c => `<option value="${c.id}" ${String(c.id) === String(state.rkCo) ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("")}</select></label>` : ""}
      <span class="lv-acts">${state.rkIn === "sbu"
        ? `<button class="btn" id="rkPrev" title="${t("Fill each SBU with its own forecast for the year (net cash per month, from the SBU model) - nothing is saved until you press Save")}">&#8634; ${t("Start from the SBU forecast")}</button>`
        : `<button class="btn" id="rkPrev" title="${t("Fill the grid with this year's budget - nothing is saved until you press Save")}">&#8634; ${t("Start from")} ${PY - 1} ${t("budget")}</button>`}
        ${canWrite() ? `<button class="btn btn-primary" id="rkSaveIn">${t("Save into")} ${PY}</button>` : ""}</span></div>
    <p class="muted" style="font-size:12px;margin:8px 0 0">${state.rkIn === "office"
      ? `${t("Saved straight into the")} <b>${PY} ${t("Budget Center")}</b> ${t("(company level, no project). A changed month lands in week 1 of that month; an unchanged month keeps its weeks.")}`
      : state.rkIn === "sbu"
      ? `${t("Choose how each SBU takes part in")} ${PY}: <b class="pos">${t("Funds the RKAP")}</b> — ${t("its contribution pays part of the NCT, so the projects need to bring less")}; <b style="color:#8e5bd8">${t("Funded by the RKAP")}</b> — ${t("its money need is added to what the company must spend")}; ${t("or leave it out.")}`
      : `${t("Saved straight into the")} <b>${t("Investment Center")}</b> ${t("schedule for")} ${PY} ${t("(what The Oracle reads). A changed month lands in week 1, keeping its certainty.")}`}</p>
    <div id="rkGrid" class="mt"><div class="empty">Loading…</div></div></div>`;
  $$("#rkIn .seg").forEach(b => b.onclick = () => { state.rkIn = b.dataset.v; rkInput(body, PY, reload); });
  if ($("#rkCo")) $("#rkCo").onchange = e => { state.rkCo = e.target.value; rkInput(body, PY, reload); };
  const office = state.rkIn === "office", sbu = state.rkIn === "sbu";
  const url = y => office ? `/api/rkap/input/office?company_id=${state.rkCo}&plan_year=${y}`
    : sbu ? `/api/rkap/input/sbu?${scopeQS()}&plan_year=${y}` : `/api/rkap/input/investments?${scopeQS()}&plan_year=${y}`;
  let d;
  try { d = await api(url(PY)); } catch (e) { $("#rkGrid").innerHTML = `<p class="neg">${esc(e.message)}</p>`; return; }
  const rows = d.rows;
  const modeSel = r => `<select class="rk-msel rk-mode-${r.mode}" ${canWrite() ? "" : "disabled"}>${Object.keys(RK_SBU_MODE).map(m =>
    `<option value="${m}" ${r.mode === m ? "selected" : ""}>${t(RK_SBU_MODE[m][0])}</option>`).join("")}</select>`;
  const label = r => sbu ? `<b>${esc(r.name)}</b> <span class="muted">${esc(r.company_code)}</span>${modeSel(r)}`
    : office ? `<b>${esc(r.code)}</b> ${esc(r.name)}${r.depreciation ? ` <span class="muted">(${t("depreciation")})</span>` : ""}`
                            : `<b>${esc(r.name)}</b><br><span class="muted">${esc(r.company_code)}${r.project_code ? " · " + esc(r.project_code) : ""} · ${t("committed")} ${fmtShort(r.committed_amount)}</span>`;
  const idOf = r => office ? r.account_id : r.id;
  const draw = () => {
    $("#rkGrid").innerHTML = `<div class="rk-scroll"><table class="tbl rk-grid"><thead><tr><th>${office ? t("Account") : sbu ? "SBU / " + t("mechanism") : t("Investment")}</th>
      ${RK_MON.map(m => `<th class="num">${m}</th>`).join("")}<th class="num">${t("Total")}</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr data-i="${i}"><td class="rk-lbl">${label(r)}</td>
        ${r.months.map((v, k) => `<td><input class="rk-c" data-k="${k}" inputmode="numeric" value="${v ? fmt(v) : ""}" ${canWrite() ? "" : "disabled"}></td>`).join("")}
        <td class="num rk-rt"><b>${fmt(r.months.reduce((a, b) => a + b, 0))}</b></td></tr>`).join("")
        || `<tr><td colspan="14" class="empty">${office ? t("This office has no 6000 cost account.") : sbu ? t("No SBU in the scope - add them in the SBU section.") : t("No investment in the scope - add them in the Investment Center.")}</td></tr>`}
      <tr class="total"><td>${t("Total")}</td>${RK_MON.map((_, k) => `<td class="num rk-ct" data-k="${k}"></td>`).join("")}<td class="num rk-gt"></td></tr></tbody></table></div>`;
    const tot = () => {
      RK_MON.forEach((_, k) => { $(`#rkGrid .rk-ct[data-k="${k}"]`).textContent = fmtShort(rows.reduce((a, r) => a + (r.months[k] || 0), 0)); });
      $("#rkGrid .rk-gt").innerHTML = `<b>${fmt(rows.reduce((a, r) => a + r.months.reduce((x, y) => x + y, 0), 0))}</b>`;
    };
    $$("#rkGrid input.rk-c").forEach(inp => inp.oninput = () => {
      const tr = inp.closest("tr"), r = rows[+tr.dataset.i];
      r.months[+inp.dataset.k] = parseInt((inp.value || "0").replace(/[^\d-]/g, ""), 10) || 0;
      $(".rk-rt", tr).innerHTML = `<b>${fmt(r.months.reduce((a, b) => a + b, 0))}</b>`;
      tot();
    });
    $$("#rkGrid select.rk-msel").forEach(sel => sel.onchange = () => {
      rows[+sel.closest("tr").dataset.i].mode = sel.value;
      sel.className = `rk-msel rk-mode-${sel.value}`;
    });
    // paste a row of 12 figures from Excel into one cell
    $$("#rkGrid input.rk-c").forEach(inp => inp.onpaste = e => {
      const txt = (e.clipboardData || window.clipboardData).getData("text");
      const parts = txt.split(/\t|\r?\n/).filter(x => x.trim() !== "");
      if (parts.length < 2) return;
      e.preventDefault();
      const tr = inp.closest("tr"), r = rows[+tr.dataset.i];
      parts.forEach((p, j) => { const k = +inp.dataset.k + j; if (k < 12) r.months[k] = parseInt(p.replace(/[^\d-]/g, ""), 10) || 0; });
      draw();
    });
    tot();
  };
  draw();
  $("#rkPrev").onclick = async () => {
    if (sbu) {   // each SBU's own forecast: a surplus funds the RKAP, a burn is funded by it
      let n = 0;
      rows.forEach(r => {
        if (!r.forecast || !r.forecast.some(v => v)) return;
        const net = r.forecast.reduce((a, b) => a + b, 0);
        if (r.mode === "off") r.mode = net >= 0 ? "fund" : "funded";
        r.months = r.forecast.map(v => Math.round(r.mode === "fund" ? Math.max(0, v) : Math.max(0, -v)));
        n++;
      });
      draw(); toast(`${n} SBU ${t("filled from their forecast")} — ${t("check them, then Save")}`);
      return;
    }
    try {
      const prev = await api(url(PY - 1));
      const by = Object.fromEntries(prev.rows.map(r => [idOf(r), r.months]));
      let n = 0;
      rows.forEach(r => { const m = by[idOf(r)]; if (m && m.some(v => v)) { r.months = m.slice(); n++; } });
      draw(); toast(`${n} ${t("line(s) filled from")} ${PY - 1} — ${t("check them, then Save")}`);
    } catch (e) { toast(e.message, true); }
  };
  if ($("#rkSaveIn")) $("#rkSaveIn").onclick = async () => {
    try {
      if (sbu) {
        const res = await api(`/api/rkap/input/sbu?plan_year=${PY}`, { method: "PUT", json: { rows: rows.map(r => ({ product_id: r.id, mode: r.mode, months: r.months })) } });
        toast(`${t("Saved into")} ${PY} · ${res.saved} SBU`);
        return;
      }
      const res = office
        ? await api(`/api/rkap/input/office?plan_year=${PY}`, { method: "PUT", json: { company_id: parseInt(state.rkCo, 10), rows: rows.map(r => ({ account_id: r.account_id, months: r.months })) } })
        : await api(`/api/rkap/input/investments?plan_year=${PY}`, { method: "PUT", json: { rows: rows.map(r => ({ investment_id: r.id, months: r.months })) } });
      toast(`${t("Saved into")} ${PY} · ${res.months_changed} ${t("month(s) changed")}`);
    } catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ money tracker */
// pipeline state -> pill class for the stage history table
const MT_STATE_PILL = { completed: "posted", current: "active", pending: "inactive", skipped: "draft" };
const MT_STATUS_PILL = { prospectus: "prospectus", active: "active", done: "posted", on_hold: "draft", cancelled: "inactive" };

// Two views of the same tracks. Pictures: a map-select screen - every invoice a
// picture card, grouped in sections by sector, status as the mode tabs on top;
// click a picture for its phases. List: the table with its filters.
async function pageMoneyTracker(el) {
  // (v1.12b) the invoice view is the default; Pictures stays one click away
  let view = "inv";
  try { view = localStorage.getItem("erp.mtView2") || "inv"; } catch (e) { /* private window */ }
  if (view !== "pics") view = "inv";
  if (state.mtStatus == null) state.mtStatus = "";
  el.innerHTML = `
    <div class="page-head"><h2>${t("Money Tracker")} <span class="muted" style="font-size:13px;font-weight:500">· ${t("invoicing process per project — Project Details sets the amounts")}</span></h2>
      <div class="page-actions">
        <div class="seg-group" id="mtView">
          <button class="seg ${view === "inv" ? "active" : ""}" data-v="inv">${t("Invoices")}</button>
          <button class="seg ${view === "pics" ? "active" : ""}" data-v="pics">${t("Pictures")}</button></div>
        <button class="btn" id="mtHarmony" title="${t("Is every invoice in line with its project in Project Details?")}">&#9878; ${t("Harmonization check")}</button>
        ${canWrite() ? `<button class="btn btn-primary" id="mtNew">+ ${t("New invoice track")}</button>` : ""}
      </div></div>
    <div id="mtBody"><div class="empty">Loading…</div></div>`;
  $$("#mtView .seg").forEach(b => b.onclick = () => {
    try { localStorage.setItem("erp.mtView2", b.dataset.v); } catch (e) { /* private window */ }
    pageMoneyTracker(el);
  });
  let announced = false;
  const load = async () => {
    // the journal is read every time the tracker opens: revenue tagged to a
    // project is offered as the payment of one of its invoices
    const [d, types, rc] = await Promise.all([api(`/api/money-tracker?${scopeQS()}`), api("/api/project-types").catch(() => []),
                                              api(`/api/money-tracker/receipts?${scopeQS()}`).catch(() => null)]);
    if (!document.body.contains($("#mtBody"))) return;
    $("#scopeBadge").textContent = d.scope;
    state.mtReceipts = rc;
    if (rc && rc.pending && !announced) { announced = true; toast(`${rc.pending} ${t("payment(s) found in the journal - waiting for validation")}`); }
    if (view === "inv") {
      mtInvoicesView(d, types, rc, load);
      const deb2 = (fn, ms) => { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; };
      $("#mtfClient").oninput = deb2(e => { state.mtClient = e.target.value; const p = e.target.selectionStart; load().then(() => { const i = $("#mtfClient"); if (i) { i.focus(); i.setSelectionRange(p, p); } }); }, 300);
      $("#mtfSort").onchange = e => { state.mtSort = e.target.value; load(); };
      return;
    }
    // ---- filters (client name / amount order / current phase / sector / status) ----
    const fClient = (state.mtClient || "").toLowerCase();
    const fPhase = state.mtPhase || "";
    const fSort = state.mtSort || "";
    const fSector = state.mtSector || "";
    const fStatus = view === "pics" ? state.mtStatus : "";
    const secKey = m => m.sector_id ? String(m.sector_id) : "none";
    let base = d.items.filter(m =>
      (!fClient || (`${m.client || ""} ${m.project_code || ""} ${m.project_name || ""} ${m.title || ""}`).toLowerCase().includes(fClient))
      && (!fPhase || m.phase_key === fPhase) && (!fStatus || m.status === fStatus));
    if (fSort === "amount_desc") base = base.slice().sort((a, b) => (b.amount || 0) - (a.amount || 0));
    else if (fSort === "amount_asc") base = base.slice().sort((a, b) => (a.amount || 0) - (b.amount || 0));
    const items = base.filter(m => !fSector || secKey(m) === fSector);
    const kpis = `<div class="grid kpis">
        <div class="kpi"><div class="kpi-label">${t("Total tracked")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(d.total_amount)}</div>
          <div class="kpi-sub">${d.items.length} invoice track(s)</div></div>
        <div class="kpi hl"><div class="kpi-label">${t("Outstanding")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(d.outstanding)}</div>
          <div class="kpi-sub">${d.count_active} still moving</div></div>
        <div class="kpi ${d.on_hold ? "amber" : ""}"><div class="kpi-label">${t("On hold")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(d.on_hold || 0)}</div>
          <div class="kpi-sub">${d.count_on_hold || 0} parked &middot; not in outstanding</div></div>
        <div class="kpi ${d.prospectus ? "orange" : ""}"><div class="kpi-label">${t("Prospectus")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(d.prospectus || 0)}</div>
          <div class="kpi-sub">${d.count_prospectus || 0} prospect(s)${d.count_hot ? ` &middot; ${d.count_hot} HOT` : ""}</div></div>
        <div class="kpi green"><div class="kpi-label">${t("Received")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(d.received)}</div>
          <div class="kpi-sub">clear &amp; clear</div></div>
      </div>`;
    const sortSel = `<select id="mtfSort">
            <option value="">${t("default order")}</option>
            <option value="amount_desc" ${state.mtSort === "amount_desc" ? "selected" : ""}>${t("Big to small")}</option>
            <option value="amount_asc" ${state.mtSort === "amount_asc" ? "selected" : ""}>${t("Small to big")}</option></select>`;
    const phaseSel = `<select id="mtfPhase"><option value="">${t("All phases")}</option>
            ${(d.phases || []).map(p => `<option value="${esc(p.key)}" ${state.mtPhase === p.key ? "selected" : ""}>${esc(p.label)} — ${esc(p.name)}</option>`).join("")}</select>`;
    if (view === "pics") {
      const groups = types.map(x => ({ key: String(x.id), name: x.name, color: x.color }))
        .concat([{ key: "none", name: t("Unassigned"), color: "#9aa6b1" }])
        .map(g => Object.assign(g, { list: base.filter(m => secKey(m) === g.key) }))
        .filter(g => g.list.length);
      if (fSector && !groups.some(g => g.key === fSector)) state.mtSector = "";
      const shownG = groups.filter(g => !state.mtSector || g.key === state.mtSector);
      const MODES = [["", t("All")], ["active", t("Active")], ["prospectus", t("Prospectus")], ["on_hold", t("On hold")],
                     ["done", t("Done")], ["cancelled", t("Cancelled")]];
      const nOf = st => d.items.filter(m => !st || m.status === st).length;
      const card = m => {
        const name = m.title || (m.project_code ? `${m.project_code} — ${m.project_name || ""}` : "—");
        const sub = [m.title && m.project_code ? m.project_code : "", m.client, m.invoice_no].filter(Boolean).join(" · ");
        const passed = m.status === "done" ? m.phase_total : m.phase_index - 1;
        return `<button type="button" class="ms-card st-${m.status}" data-id="${m.id}" title="${esc(name)} — ${esc(m.phase_name)}">
          <img src="${entPic("money", m)}" alt="" loading="lazy" style="object-position:${artFocus("money", m)}">
          <span class="ms-top"><span class="ms-phase">${esc(m.phase_label)}</span>
            ${m.is_hot ? `<span class="ms-hot">&#128293; HOT</span>` : ""}
            ${m.status !== "active" ? `<span class="ms-st">${esc(t({ prospectus: "Prospectus", on_hold: "On hold", done: "Done", cancelled: "Cancelled" }[m.status] || m.status))}</span>` : ""}</span>
          <span class="ms-amt">${fmtShortRp(m.amount)}</span>
          <span class="ms-cap"><b>${esc(name)}</b><small>${esc(m.phase_name)}${sub ? " · " + esc(sub) : ""}</small></span>
          <span class="ms-steps">${Array.from({ length: m.phase_total }, (_, i) =>
            `<i class="${i < passed ? "on" : i === passed && m.status !== "done" ? "cur" : ""}"></i>`).join("")}</span></button>`;
      };
      $("#mtBody").innerHTML = `${kpis}
        <div class="ms">
          <div class="ms-head">
            <div class="ms-modes">${MODES.map(([k, l]) => `<button type="button" class="ms-mode ${state.mtStatus === k ? "on" : ""}" data-st="${k}">${esc(l)} <span>${nOf(k)}</span></button>`).join("")}</div>
            <div class="ms-tools"><input id="mtfClient" value="${esc(state.mtClient || "")}" placeholder="${t("Client / project")}…">${sortSel}${phaseSel}</div>
          </div>
          <div class="ms-sectors">
            <button type="button" class="ms-sec ${!state.mtSector ? "on" : ""}" data-k="">${t("All sectors")} <span>${base.length}</span></button>
            ${groups.map(g => `<button type="button" class="ms-sec ${state.mtSector === g.key ? "on" : ""}" data-k="${g.key}" style="--sc:${esc(g.color)}">
              <i></i>${esc(g.name)} <span>${g.list.length}</span></button>`).join("")}
          </div>
          ${shownG.map(g => {
            const sum = g.list.reduce((a, m) => a + (m.amount || 0), 0);
            const got = g.list.filter(m => m.status === "done").reduce((a, m) => a + (m.amount || 0), 0);
            return `<section class="ms-group" style="--sc:${esc(g.color)}">
              <div class="ms-ghead"><b>${esc(g.name)}</b><span>${g.list.length} ${t("invoice(s)")} · ${fmtShortRp(sum)}${got ? ` · ${t("received")} ${fmtShortRp(got)}` : ""}</span></div>
              <div class="ms-grid">${g.list.map(card).join("")}</div></section>`;
          }).join("") || `<div class="ms-empty">${d.items.length ? t("No invoice matches these filters.") : t("No invoice tracks yet — plan them from a project's Revenue invoicing in Project Details.")}</div>`}
          <p class="ms-note">${t("Click a picture to open the invoice's phases — Pre-administration → Contract → Ongoing → Reports → SPM → SPP → Approval → KASDA → SP2D → Done. The bar under each picture is its 12 phases.")}</p>
        </div>`;
      $$("#mtBody .ms-card").forEach(c => c.onclick = () => moneyTrackerDetail(c.dataset.id, load));
      $$("#mtBody .ms-mode").forEach(b => b.onclick = () => { state.mtStatus = b.dataset.st; load(); });
      $$("#mtBody .ms-sec").forEach(b => b.onclick = () => { state.mtSector = b.dataset.k; load(); });
    } else {
      const rows = items.map(m => {
        const name = m.project_code ? `${esc(m.project_code)} — ${esc(m.project_name || "")}` : esc(m.title || "—");
        const hot = m.is_hot ? ` <span class="pill hot" title="HOT prospect">&#128293; HOT</span>` : "";
        return `<tr data-id="${m.id}" style="cursor:pointer">
          <td class="ent-cell"><img class="ent-thumb" style="width:38px;height:38px" src="${entPic("money", m)}" alt="" loading="lazy"></td>
          <td><b>${name}</b>${hot}${m.title && m.project_code ? `<br><span class="muted">${esc(m.title)}</span>` : ""}
            <div style="margin-top:3px">${sectorChip(m.type_name, m.type_color)}</div></td>
          <td>${esc(m.company_code)}</td>
          <td>${esc(m.client || "")}<br><span class="muted">${esc(m.invoice_no || "")}</span></td>
          <td class="num"><b>${fmtRp(m.amount)}</b></td>
          <td style="min-width:190px">
            <div><span class="pill ${MT_STATE_PILL[m.status === "done" ? "completed" : "current"]}">${esc(m.phase_label)}</span>
              <span class="muted" style="font-size:11.5px"> ${esc(m.phase_name)}</span></div>
            <div class="bar" style="margin-top:5px"><span style="width:${m.progress_pct}%"></span></div>
            <span class="muted" style="font-size:11px">${m.phase_index}/${m.phase_total} · ${m.progress_pct}%</span>
          </td>
          <td><span class="pill ${MT_STATUS_PILL[m.status] || "inactive"}">${esc(m.status.replace("_", " "))}</span></td>
        </tr>`;
      }).join("") || `<tr><td colspan="7" class="empty">${d.items.length ? "No track matches these filters." : "No invoice tracks yet — add one to follow a project's money from contract to payment."}</td></tr>`;
      $("#mtBody").innerHTML = `${kpis}
        <div class="card mt">
          <div class="filters" style="margin-bottom:10px">
            <label>${t("Client / project")} <input id="mtfClient" value="${esc(state.mtClient || "")}" placeholder="${t("search…")}" style="min-width:180px"></label>
            <label>${t("Amount")} ${sortSel}</label>
            <label>${t("Current phase")} ${phaseSel}</label>
            <label>${t("Sector")} <select id="mtfSector">
              <option value="">${t("All sectors")}</option>
              ${types.map(x => `<option value="${x.id}" ${String(state.mtSector) === String(x.id) ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
              <option value="none" ${state.mtSector === "none" ? "selected" : ""}>${t("Unassigned")}</option>
            </select></label>
            <button class="btn btn-sm" id="mtfClear">${t("Clear")}</button>
            <span class="muted">${items.length} ${t("of")} ${d.items.length}</span>
          </div>
          <div style="overflow-x:auto"><table class="tbl">
          <thead><tr><th style="width:52px"></th><th>${t("Project")}</th><th>Co.</th><th>${t("Client")} / ${t("Invoice")}</th>
            <th class="num">${t("Amount")}</th><th>${t("Current phase")}</th><th>${t("Status")}</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
          <p class="muted mt">Click a row to open the phase pipeline — Pre-administration → Contract → Ongoing → Reports → SPM → SPP → Approval → KASDA → SP2D → Done.</p>
        </div>`;
      $$("#mtBody tr[data-id]").forEach(tr => tr.onclick = () => moneyTrackerDetail(tr.dataset.id, load));
      $("#mtfSector").onchange = e => { state.mtSector = e.target.value; load(); };
      $("#mtfClear").onclick = () => { state.mtClient = ""; state.mtSort = ""; state.mtPhase = ""; state.mtSector = ""; load(); };
    }
    const deb = (fn, ms) => { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; };
    $("#mtfClient").oninput = deb(e => { state.mtClient = e.target.value; load(); }, 300);
    $("#mtfSort").onchange = e => { state.mtSort = e.target.value; load(); };
    $("#mtfPhase").onchange = e => { state.mtPhase = e.target.value; load(); };
  };
  if ($("#mtNew")) $("#mtNew").onclick = () => moneyTrackerEditor(null, load);
  $("#mtHarmony").onclick = () => moneyHarmonyModal(load);
  await load();
}

/* ---- (v1.12b) Money Tracker: the invoice view ------------------------------
   Plain and clear: summary cards, one card with search + status tabs, and a
   table where every project is a row and its invoices (termin) sit under it.
   Payments found in the journal (revenue tagged to the project) wait on the
   invoice for a person to validate them. */
const IV_ST = { prospectus: ["Prospectus", "pros"], active: ["Active", "act"], done: ["Paid", "paid"],
                on_hold: ["On hold", "hold"], cancelled: ["Cancelled", "can"] };
const IV_FIT = { exact: "matches the invoice", near: "a little under (tax withheld?)", partial: "part of the invoice", over: "more than the invoice" };
const SRC_LBL = { bca_csv: "Account Parsing (BCA CSV)", bca_pdf: "Account Parsing (BCA PDF)", manual: "Manual journal" };

function mtInvoicesView(d, types, rc, load) {
  const R = rc || { tracks: {}, unmatched: [], pending: 0 };
  const rx = id => R.tracks[String(id)] || { received: 0, receipts: [], suggestion: null };
  const q = (state.mtClient || "").toLowerCase();
  const tab = state.ivTab || "";
  const sector = state.mtSector || "";
  const secKey = m => m.sector_id ? String(m.sector_id) : "none";
  const waiting = m => !!rx(m.id).suggestion;
  const inTab = m => !tab || (tab === "waiting" ? waiting(m) : m.status === tab);
  const match = m => (!q || `${m.client || ""} ${m.project_code || ""} ${m.project_name || ""} ${m.title || ""} ${m.invoice_no || ""}`.toLowerCase().includes(q))
    && (!sector || secKey(m) === sector);
  const pool = d.items.filter(match);
  const shown = pool.filter(inTab);
  const nTab = k => pool.filter(m => !k || (k === "waiting" ? waiting(m) : m.status === k)).length;
  const journalIn = Object.values(R.tracks).reduce((a, x) => a + (x.received || 0), 0);
  // ---- group by project (free-text tracks share one "no project" group) ----
  const groups = new Map();
  shown.forEach(m => {
    const k = m.project_id ? "p" + m.project_id : "none";
    if (!groups.has(k)) groups.set(k, { key: k, pid: m.project_id, code: m.project_code, name: m.project_name || t("No project"),
      contract: m.project_contract || 0, type_name: m.type_name, type_color: m.type_color, co: m.company_code, list: [] });
    groups.get(k).list.push(m);
  });
  let G = [...groups.values()];
  G.forEach(g => {
    g.list.sort((a, b) => a.id - b.id);
    g.all = d.items.filter(m => (m.project_id ? "p" + m.project_id : "none") === g.key);
    g.billed = g.all.filter(m => m.status !== "cancelled").reduce((a, m) => a + (m.amount || 0), 0);
    g.paid = g.all.filter(m => m.status === "done").reduce((a, m) => a + (m.amount || 0), 0);
    g.journal = g.all.reduce((a, m) => a + rx(m.id).received, 0);
    g.waiting = g.all.filter(waiting).length;
  });
  const srt = state.mtSort || "";
  if (srt === "amount_desc") G.sort((a, b) => b.billed - a.billed);
  else if (srt === "amount_asc") G.sort((a, b) => a.billed - b.billed);
  else G.sort((a, b) => (b.waiting - a.waiting) || (Math.max(...b.list.map(m => m.id)) - Math.max(...a.list.map(m => m.id))));
  if (!state.ivClosed) state.ivClosed = {};

  const stat = (ic, v, lbl, sub, cls) => `<div class="iv-stat ${cls || ""}"><span class="iv-ic">${ic}</span>
    <b title="${fmtRp(v)}">${fmtShortRp(v)}</b><span>${esc(lbl)}</span>${sub ? `<small>${esc(sub)}</small>` : ""}</div>`;
  const TABS = [["", t("All invoices")], ["active", t("Active")], ["waiting", t("Payment found")], ["prospectus", t("Prospectus")],
                ["on_hold", t("On hold")], ["done", t("Paid")], ["cancelled", t("Cancelled")]];
  const pill = m => `<span class="iv-pill ${IV_ST[m.status] ? IV_ST[m.status][1] : ""}">${esc(t(IV_ST[m.status] ? IV_ST[m.status][0] : m.status))}</span>`;
  const row = m => {
    const x = rx(m.id), s = x.suggestion;
    const passed = m.status === "done" ? m.phase_total : m.phase_index - 1;
    return `<tr class="iv-row" data-id="${m.id}">
      <td>${pill(m)}${m.is_hot ? ` <span class="iv-hot" title="HOT">&#128293;</span>` : ""}</td>
      <td><b>${esc(m.title || "—")}</b>${m.invoice_no ? `<br><span class="muted">#${esc(m.invoice_no)}</span>` : ""}</td>
      <td>${esc(m.client || "—")}</td>
      <td class="nw">${esc(fmtDate(m.started_at) || "—")}</td>
      <td><span class="iv-ph" title="${esc(m.phase_name)}">${esc(m.phase_label)}</span>
        <span class="iv-steps">${Array.from({ length: m.phase_total }, (_, i) => `<i class="${i < passed ? "on" : i === passed && m.status !== "done" ? "cur" : ""}"></i>`).join("")}</span>
        <small class="muted iv-phn">${esc(m.phase_name)}</small></td>
      <td class="num"><b>${fmtRp(m.amount)}</b></td>
      <td class="num">${x.received ? `<span class="pos" title="${t("validated from the journal")}">${fmtRp(x.received)}</span>` : `<span class="muted">—</span>`}
        ${s ? `<br><button type="button" class="iv-pay fit-${s.fit}" data-pay="${m.id}" title="${esc(t("Payment found in the journal"))} · ${esc(s.entry_no)}">&#128176; ${fmtShortRp(s.amount)} · ${t("validate")}</button>` : ""}</td>
      <td class="iv-go">&rsaquo;</td></tr>`;
  };
  const head = g => {
    const closed = !!state.ivClosed[g.key];
    const pct = g.contract ? Math.min(100, Math.round(100 * g.paid / g.contract)) : (g.billed ? Math.round(100 * g.paid / g.billed) : 0);
    return `<tr class="iv-prj ${closed ? "closed" : ""}" data-g="${esc(g.key)}"><td colspan="8">
      <div class="iv-prj-in">
        <span class="iv-chev">&#9662;</span>
        <span class="iv-prj-name"><b>${g.code ? esc(g.code) + " — " : ""}${esc(g.name)}</b>
          <small>${g.co ? esc(g.co) + " · " : ""}${g.all.length} ${t("invoice(s)")}${g.type_name ? ` · ${sectorChip(g.type_name, g.type_color)}` : ""}${g.waiting ? ` · <span class="iv-wait">&#128176; ${g.waiting} ${t("payment(s) to validate")}</span>` : ""}</small></span>
        <span class="iv-prj-num"><small>${t("Contract")}</small><b>${g.contract ? fmtShortRp(g.contract) : "—"}</b></span>
        <span class="iv-prj-num"><small>${t("Invoiced")}</small><b>${fmtShortRp(g.billed)}</b></span>
        <span class="iv-prj-num"><small>${t("Paid")}</small><b class="pos">${fmtShortRp(g.paid)}</b></span>
        <span class="iv-prj-bar" title="${pct}% ${t("paid")}"><i style="width:${pct}%"></i><em>${pct}%</em></span>
        ${canWrite() && g.pid ? `<button type="button" class="btn btn-sm iv-add" data-add="${g.pid}" title="${t("Add an invoice (termin) to this project")}">+ ${t("Invoice")}</button>` : ""}
      </div></td></tr>`;
  };
  const sortSel = `<select id="mtfSort"><option value="">${t("Payments first")}</option>
      <option value="amount_desc" ${srt === "amount_desc" ? "selected" : ""}>${t("Big to small")}</option>
      <option value="amount_asc" ${srt === "amount_asc" ? "selected" : ""}>${t("Small to big")}</option></select>`;
  const secSel = `<select id="mtfSector"><option value="">${t("All sectors")}</option>
      ${types.map(x => `<option value="${x.id}" ${String(sector) === String(x.id) ? "selected" : ""}>${esc(x.name)}</option>`).join("")}
      <option value="none" ${sector === "none" ? "selected" : ""}>${t("Unassigned")}</option></select>`;
  $("#mtBody").innerHTML = `
    <div class="iv-stats">
      ${stat("&#9201;", d.outstanding, t("Outstanding"), `${d.count_active} ${t("invoice(s) moving")}`)}
      ${stat("&#10003;", d.received, t("Paid"), t("received & done"), "ok")}
      ${stat("&#8987;", d.on_hold || 0, t("On hold"), `${d.count_on_hold || 0} ${t("parked")}`)}
      ${stat("&#9733;", d.prospectus || 0, t("Prospectus"), `${d.count_prospectus || 0}${d.count_hot ? ` · ${d.count_hot} HOT` : ""}`)}
      ${stat("&#8644;", journalIn, t("Validated from the journal"), t("payments linked to invoices"))}
      <button type="button" class="iv-stat iv-found ${R.pending ? "on" : ""}" id="ivFound">
        <span class="iv-found-n">${R.pending}</span>
        <span><b>${R.pending ? t("payment(s) found in the journal") : t("No payment waiting")}</b>
        <small>${R.pending ? t("revenue tagged to a project - validate against its invoice") : t("revenue posted to a project shows up here")}${(() => {
          const q = R.unmatched.filter(u => u.reason === "queued").length, no = R.unmatched.length - q;
          return (q ? ` · ${q} ${t("more queued behind them")}` : "") + (no ? ` · ${no} ${t("with no open invoice")}` : "");
        })()}</small></span></button>
    </div>
    <div class="card iv-card">
      <div class="iv-bar">
        <span class="iv-search">&#9906;<input id="mtfClient" value="${esc(state.mtClient || "")}" placeholder="${t("Search project, client or invoice no")}"></span>
        <div class="iv-tabs">${TABS.map(([k, l]) => `<button type="button" class="iv-tab ${tab === k ? "on" : ""} ${k === "waiting" && nTab(k) ? "hl" : ""}" data-tab="${k}">${esc(l)} <span>${nTab(k)}</span></button>`).join("")}</div>
        <span class="iv-tools">${secSel}${sortSel}</span>
      </div>
      <table class="iv-tbl"><thead><tr><th>${t("Status")}</th><th>${t("Invoice")}</th><th>${t("Client")}</th><th>${t("Started")}</th>
        <th>${t("Phase")}</th><th class="num">${t("Amount")}</th><th class="num">${t("Received")}</th><th></th></tr></thead>
        ${G.map(g => `<tbody class="iv-grp ${state.ivClosed[g.key] ? "closed" : ""}" data-g="${esc(g.key)}">${head(g)}${g.list.map(row).join("")}</tbody>`).join("")
          || `<tbody><tr><td colspan="8" class="empty">${d.items.length ? t("No invoice matches these filters.") : t("No invoice yet — plan them from a project's Revenue invoicing in Project Details, or add one.")}</td></tr></tbody>`}
      </table>
      <p class="muted iv-note">${t("Each project is a row; its invoices (termin) sit under it. Click a project to fold it, an invoice to open its 12 phases. A payment posted to the journal as revenue of the project - from Account Parsing or a manual entry - is offered on the invoice it fits best; the amounts may differ.")}</p>
    </div>`;
  $$("#mtBody .iv-tab").forEach(b => b.onclick = () => { state.ivTab = b.dataset.tab; load(); });
  $$("#mtBody tr.iv-prj").forEach(tr => tr.onclick = e => {
    if (e.target.closest(".iv-add")) return;
    const k = tr.dataset.g; state.ivClosed[k] = !state.ivClosed[k];
    tr.closest("tbody").classList.toggle("closed", state.ivClosed[k]); tr.classList.toggle("closed", state.ivClosed[k]);
  });
  $$("#mtBody tr.iv-row").forEach(tr => tr.onclick = e => { if (!e.target.closest(".iv-pay")) moneyTrackerDetail(tr.dataset.id, load); });
  $$("#mtBody .iv-pay").forEach(b => b.onclick = () => mtPayModal(d, R, load, parseInt(b.dataset.pay, 10)));
  $$("#mtBody .iv-add").forEach(b => b.onclick = () => moneyTrackerEditor(null, load, { project_id: b.dataset.add }));
  $("#ivFound").onclick = () => mtPayModal(d, R, load);
  $("#mtfSector").onchange = e => { state.mtSector = e.target.value; load(); };
}

// Payments found in the journal, each with the invoice it fits best (and the
// project's other open invoices to choose from). One for an invoice, or all.
function mtPayModal(d, R, load, onlyTid) {
  const open = pid => d.items.filter(m => m.project_id === pid && ["active", "on_hold", "prospectus"].includes(m.status));
  const sugg = Object.entries(R.tracks).filter(([tid, x]) => x.suggestion && (!onlyTid || +tid === onlyTid))
    .map(([tid, x]) => Object.assign({ tid: +tid }, x.suggestion));
  const byTid = Object.fromEntries(d.items.map(m => [m.id, m]));
  const rows = sugg.map(s => Object.assign(s, { pid: (byTid[s.tid] || {}).project_id }))
    .concat(onlyTid ? [] : R.unmatched.map(u => Object.assign({ tid: null, pid: u.project_id }, u)));
  const card = s => {
    const m = s.tid ? byTid[s.tid] : null, opts = open(s.pid);
    const prj = m ? `${m.project_code || ""} — ${m.project_name || ""}` : `${s.project_code || ""} — ${s.project_name || ""}`;
    return `<div class="pay-card" data-line="${s.line_id}">
      <div class="pay-top"><span class="pay-amt">${fmtRp(s.amount)}</span>
        <span class="muted">${esc(fmtDate(s.date))} · ${esc(s.entry_no)} · ${esc(SRC_LBL[s.source] || s.source)}</span></div>
      <div class="pay-desc">${esc(s.desc || "")}<br><span class="muted">${esc(s.account)} · ${t("project")} <b>${esc(prj)}</b></span></div>
      ${opts.length ? `<div class="pay-inv"><label>${t("For invoice")} <select class="pay-t">${opts.map(o =>
          `<option value="${o.id}" ${o.id === s.tid ? "selected" : ""}>${esc(o.title || "—")}${o.invoice_no ? " #" + esc(o.invoice_no) : ""} · ${fmtRp(o.amount)} · ${esc(o.phase_label)}</option>`).join("")}</select></label>
        ${s.tid ? `<span class="pay-fit fit-${s.fit}">${s.diff === 0 ? t("same amount") : `${s.diff > 0 ? "+" : "−"}${fmtRp(Math.abs(s.diff))}`} · ${esc(t(IV_FIT[s.fit] || ""))}</span>`
                : `<span class="pay-fit fit-partial">${t("its open invoices already have a payment waiting")}</span>`}</div>`
        : `<div class="pay-inv"><span class="pay-fit fit-over">${t("This project has no open invoice for this payment.")}</span>
           ${canWrite() ? `<button class="btn btn-sm pay-new" data-p="${s.pid}" data-a="${s.amount}">+ ${t("Create the invoice")}</button>` : ""}</div>`}
      ${canWrite() ? `<div class="pay-acts">
        ${opts.length ? `<button class="btn btn-sm btn-primary" data-k="paid">&#10003; ${t("Received in full — mark Paid")}</button>
        <button class="btn btn-sm" data-k="partial">${t("Partial payment — keep open")}</button>` : ""}
        <button class="btn btn-sm btn-ghost" data-k="dismissed" title="${t("Not a payment for an invoice - it will not be offered again")}">${t("Not an invoice payment")}</button></div>` : ""}
    </div>`;
  };
  openModal(`<p class="muted" style="margin-top:0">${t("Revenue posted to the journal and tagged to a project - from Account Parsing or a manual entry - read now, when the Money Tracker opened. Validate it against the invoice it pays; the amount may differ (tax withheld, a partial termin). The journal is not changed.")}</p>
    ${rows.map(card).join("") || `<div class="empty">${t("No payment waiting for validation.")}</div>`}`,
    { title: onlyTid ? t("Payment found in the journal") : `${t("Payments found in the journal")} · ${sugg.length}`, wide: !onlyTid });
  $$("#modalRoot .pay-card").forEach(c => {
    $$("[data-k]", c).forEach(b => b.onclick = async () => {
      const kind = b.dataset.k, sel = $(".pay-t", c);
      if (kind === "paid" && !confirm(t("Mark this invoice Paid (phase 12, received & done)?"))) return;
      try {
        await api("/api/money-tracker/receipts", { json: { line_id: parseInt(c.dataset.line, 10), kind,
          tracker_id: sel ? parseInt(sel.value, 10) : null } });
        toast(kind === "dismissed" ? t("Set aside") : t("Payment validated"));
        c.classList.add("done"); c.innerHTML = `<b>${kind === "dismissed" ? t("Set aside") : "&#10003; " + t("Validated")}</b>`;
        load();
      } catch (e) { toast(e.message, true); }
    });
    const nb = $(".pay-new", c);
    if (nb) nb.onclick = () => moneyTrackerEditor(null, load, { project_id: nb.dataset.p, amount: parseFloat(nb.dataset.a) });
  });
}

// The harmonization check: every place the Money Tracker has drifted from its
// project in Project Details (the mother), with a way to fix each.
const HM_LEVEL = { danger: ["Disharmonized", "bad"], watch: ["Needs attention", "watch"], info: ["Not set up for invoicing yet", "info"] };
const HM_FIX = { sector: "Use the project's sector", company: "Move it to the project's company", done: "Mark the project Done" };
async function moneyHarmonyModal(reload) {
  let h;
  try { h = await api(`/api/money-tracker/harmony?${scopeQS()}`); } catch (e) { toast(e.message, true); return; }
  const again = () => moneyHarmonyModal(reload);
  const row = i => `<div class="hm-row hm-${i.level}">
      <div class="hm-main"><b>${esc(t(i.title))}</b>
        <span class="muted">${i.project_code ? `${esc(i.project_code)} ${esc(i.project_name || "")}` : ""}${i.track_title ? ` · ${t("invoice")} ${esc(i.track_title)}` : ""}${i.company_code ? ` · ${esc(i.company_code)}` : ""}</span>
        <div class="hm-detail">${esc(i.detail)}</div></div>
      <div class="hm-acts">
        ${i.project_id ? `<button class="btn btn-sm" data-hp="${i.project_id}">${t("Revenue invoicing")}</button>` : ""}
        ${i.track_id ? `<button class="btn btn-sm" data-ht="${i.track_id}">${t("Open invoice")}</button>` : ""}
        ${canWrite() && HM_FIX[i.fix] ? `<button class="btn btn-sm btn-primary" data-fix="${i.fix}" data-t="${i.track_id || ""}" data-p="${i.project_id || ""}">${esc(t(HM_FIX[i.fix]))}</button>` : ""}
      </div></div>`;
  const by = lv => h.issues.filter(i => i.level === lv);
  openModal(`
    <div class="hm-sum ${h.harmonized ? "ok" : "bad"}">
      <b>${h.harmonized ? "&#10003; " + t("Harmonized") : "&#9888; " + t("Disharmonized")}</b>
      <span>${h.projects} ${t("projects")} · ${h.tracks} ${t("invoice tracks checked")} · ${esc(h.scope || "")}</span>
      <span class="hm-n"><em class="bad">${h.danger}</em> ${t("disharmonized")} · <em class="watch">${h.watch}</em> ${t("need attention")} · <em>${h.info}</em> ${t("not set up yet")}</span>
    </div>
    <p class="muted">${t("Project Details is the mother: its contract value is fixed, and the Money Tracker's invoices must add up to it, sit in the project's company, carry its sector and close with it.")}</p>
    ${["danger", "watch"].map(lv => by(lv).length ? `<h3 class="hm-h hm-${lv}">${t(HM_LEVEL[lv][0])} · ${by(lv).length}</h3>${by(lv).map(row).join("")}` : "").join("")}
    ${by("info").length ? `<details class="hm-info"><summary>${t(HM_LEVEL.info[0])} · ${by("info").length} ${t("project(s) with no contract value and no invoice")}</summary>${by("info").map(row).join("")}</details>` : ""}
    ${!h.issues.length ? `<div class="empty">${t("Every invoice is in line with its project.")}</div>` : ""}`,
    { title: t("Harmonization check — Project Details vs Money Tracker"), wide: true });
  $$("#modalRoot [data-hp]").forEach(b => b.onclick = () => projectInvoicingModal(b.dataset.hp, reload, again));
  $$("#modalRoot [data-ht]").forEach(b => b.onclick = () => moneyTrackerDetail(b.dataset.ht, reload));
  $$("#modalRoot [data-fix]").forEach(b => b.onclick = async () => {
    if (b.dataset.fix === "done" && !confirm(t("Mark this project Done in Project Details?"))) return;
    try {
      await api("/api/money-tracker/harmony/fix", { json: { kind: b.dataset.fix,
        track_id: b.dataset.t ? parseInt(b.dataset.t, 10) : null, project_id: b.dataset.p ? parseInt(b.dataset.p, 10) : null } });
      toast(t("Fixed")); reload && reload(); again();
    } catch (e) { toast(e.message, true); }
  });
}

function mtStepper(history) {
  // arrow between phases; the arrow is teal once that phase is behind us
  return `<div class="mt-steps">${history.map((h, i) => {
    const cls = h.state === "completed" ? "done" : h.state === "current" ? "cur" : "";
    const mark = h.state === "completed" ? "&#10003;" : h.no;
    const step = `<div class="mt-step ${cls}" title="${esc(h.name)}">
      <div class="mt-dot">${mark}</div>
      <div class="mt-cap"><b>${esc(h.label)}</b><br>${esc(h.name)}</div></div>`;
    const arrow = i < history.length - 1
      ? `<div class="mt-line ${h.state === "completed" ? "passed" : ""}"></div>` : "";
    return step + arrow;
  }).join("")}</div>`;
}

function mtComments(list, opts = {}) {
  if (!list.length) return `<p class="muted" style="font-size:12.5px;margin:6px 0">${opts.empty || "No comments yet."}</p>`;
  return list.map(c => `<div class="mt-cmt">
    <div class="who"><b>${esc(c.author || "—")}</b>
      <span class="when">${esc(fmtInputStamp(c.created_at))}
        ${canWrite() ? `<a href="#" class="mt-cdel" data-cid="${c.id}" style="margin-left:8px">delete</a>` : ""}</span></div>
    <div class="txt">${esc(c.body)}</div></div>`).join("");
}

async function moneyTrackerDetail(tid, reload) {
  const [m, comments] = await Promise.all([
    api("/api/money-tracker/" + tid),
    api(`/api/money-tracker/${tid}/comments`).catch(() => []),
  ]);
  const general = comments.filter(c => !c.phase_key);
  const byPhase = {};
  comments.filter(c => c.phase_key).forEach(c => { (byPhase[c.phase_key] = byPhase[c.phase_key] || []).push(c); });
  const name = m.project_code ? `${m.project_code} — ${m.project_name || ""}` : (m.title || "Invoice track");
  openModal(`
    <div class="mt-pichead"><img src="${entPic("money", m)}" alt="" style="object-position:${artFocus("money", m)}">
      <div class="muted">${esc(m.company_code)}${m.client ? " · " + esc(m.client) : ""}
      ${m.invoice_no ? " · invoice " + esc(m.invoice_no) : ""}${m.started_at ? " · started " + esc(fmtDate(m.started_at)) : ""}
      ${m.project_id ? `<br>${t("Project Details")}: <b>${esc(m.project_code)}</b> · ${m.project_contract
        ? `${t("contract")} ${fmtShortRp(m.project_contract)} — ${t("this invoice is")} ${Math.round(1000 * m.amount / m.project_contract) / 10}%`
        : `<span class="neg">${t("no contract value set on the project")}</span>`}` : ""}</div></div>
    <div class="grid kpis mt">
      <div class="kpi"><div class="kpi-label">${t("Amount")}</div><div class="kpi-value" style="font-size:17px">${fmtRp(m.amount)}</div></div>
      <div class="kpi hl"><div class="kpi-label">${t("Current phase")}</div><div class="kpi-value" style="font-size:16px">${esc(m.phase_label)}</div>
        <div class="kpi-sub">${esc(m.phase_name)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Progress")}</div><div class="kpi-value">${m.progress_pct}%</div>
        <div class="kpi-sub">${m.phase_index} of ${m.phase_total}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Status")}</div><div class="kpi-value" style="font-size:16px">
        <span class="pill ${MT_STATUS_PILL[m.status] || "inactive"}">${esc(m.status.replace("_", " "))}</span></div></div>
    </div>
    ${m.status !== "active" && m.cancel_reason ? `<div class="warn ${m.status === "cancelled" ? "danger" : "watch"}" style="margin-top:10px">
      <span class="warn-ic">${m.status === "cancelled" ? "⚠" : "›"}</span>
      <span><b>${m.status === "cancelled" ? t("Project cancelled") : t("On hold")}</b> — ${esc(m.cancel_reason)}</span></div>` : ""}
    ${canWrite() ? `<div class="filters" style="margin-top:10px">
      <label class="muted">${t("Project status")}</label>
      <div class="seg-group" id="mtStatusSeg">
        <button class="seg ${m.status === "prospectus" ? "active" : ""}" data-st="prospectus">${t("Prospectus")}</button>
        <button class="seg ${m.status === "active" ? "active" : ""}" data-st="active">${t("Active")}</button>
        <button class="seg ${m.status === "on_hold" ? "active" : ""}" data-st="on_hold">${t("On hold")}</button>
        <button class="seg ${m.status === "cancelled" ? "active" : ""}" data-st="cancelled">${t("Cancelled")}</button>
        <button class="seg ${m.status === "done" ? "active" : ""}" data-st="done">${t("Done")}</button>
      </div>
      ${m.status === "prospectus" ? `<button class="btn btn-sm ${m.is_hot ? "btn-hot" : ""}" id="mtHot">${m.is_hot ? "&#128293; " + t("HOT — click to cool") : t("Mark as HOT")}</button>` : ""}
      </div>` : ""}
    ${mtStepper(m.history)}
    ${canWrite() && !m.is_final && !["on_hold", "cancelled", "prospectus"].includes(m.status) ? `<div class="filters" style="margin-top:12px">
      <button class="btn btn-primary" id="mtAdvance">${t("Mark done / advance phase")}</button>
      <label class="muted">${t("or jump to")} <select id="mtJump">
        ${m.history.map(h => `<option value="${esc(h.key)}" ${h.key === m.phase_key ? "selected" : ""}>${esc(h.label)} — ${esc(h.name)}</option>`).join("")}
      </select></label>
      <button class="btn btn-sm" id="mtGo">${t("Move")}</button>
    </div>` : ""}
    <h3 style="margin-top:16px">${t("Phase history")}</h3>
    <div style="max-height:340px;overflow:auto"><table class="tbl">
      <thead><tr><th>#</th><th>${t("Phase")}</th><th class="num">${t("Plan")}</th><th>${t("Entered")}</th>
        <th>${t("Est. end")}</th><th>${t("Completed")}</th><th>${t("Status")}</th><th>${t("Notes")}</th></tr></thead>
      <tbody>${m.history.map(h => `<tr ${h.state === "current" ? 'style="background:rgba(0,162,182,.06)"' : ""}>
        <td>${h.no}</td>
        <td><b>${esc(h.label)}</b><br><span class="muted">${esc(h.name)}</span></td>
        <td class="num">${h.plan_days ? h.plan_days + " days" : "—"}</td>
        <td>${esc(fmtDate(h.entered_at) || "—")}</td>
        <td class="muted">${esc(fmtDate(h.est_end) || "—")}</td>
        <td>${esc(fmtDate(h.completed_at) || "—")}</td>
        <td><span class="pill ${MT_STATE_PILL[h.state] || "inactive"}">${h.state}</span></td>
        <td><button class="mt-badge ${h.comment_count ? "has" : ""}" data-phase="${esc(h.key)}"
              title="${t("Notes & context for this phase")}">&#128172; ${h.comment_count || 0}</button></td></tr>
        <tr class="mt-phase-cmt" data-pc="${esc(h.key)}" hidden><td colspan="8">
          <div class="muted" style="font-size:11.5px;margin-bottom:4px"><b>${esc(h.label)}</b> — ${esc(h.name)}</div>
          <div class="pc-list">${mtComments(byPhase[h.key] || [], { empty: t("No notes for this phase yet.") })}</div>
          ${canWrite() ? `<div class="filters" style="margin-top:6px">
            <input class="pc-in" data-phase="${esc(h.key)}" placeholder="${t("Add context for this phase…")}" style="flex:1;min-width:200px">
            <button class="btn btn-sm btn-primary pc-add" data-phase="${esc(h.key)}">${t("Add")}</button></div>` : ""}
        </td></tr>`).join("")}
      </tbody></table></div>
    ${m.notes ? `<p class="muted mt">${esc(m.notes)}</p>` : ""}
    ${(() => {
      const x = state.mtReceipts && state.mtReceipts.tracks[String(tid)];
      if (!x || (!x.receipts.length && !x.suggestion)) return "";
      return `<h3 style="margin-top:16px">${t("Payments from the journal")}</h3>
        ${x.receipts.map(r => `<div class="pay-line"><b>${fmtRp(r.amount)}</b> <span class="muted">${esc(fmtDate(r.date))} · ${esc(r.entry_no)} · ${esc(SRC_LBL[r.source] || r.source)}</span>
          <span class="iv-pill ${r.kind === "paid" ? "paid" : "act"}">${r.kind === "paid" ? t("paid in full") : t("partial")}</span>
          <span class="muted">${t("by")} ${esc(r.by || "")}</span>
          ${canWrite() ? `<a href="#" class="pay-undo" data-line="${r.line_id}">${t("undo")}</a>` : ""}</div>`).join("")}
        ${x.suggestion ? `<div class="pay-line"><span class="iv-pay fit-${x.suggestion.fit}">&#128176; ${fmtRp(x.suggestion.amount)}</span>
          <span class="muted">${esc(fmtDate(x.suggestion.date))} · ${esc(x.suggestion.entry_no)} — ${t("found in the journal, waiting for validation")}</span>
          <a href="#" id="mtPayGo">${t("validate")}</a></div>` : ""}
        <p class="muted" style="font-size:12px">${t("Received so far")}: <b>${fmtRp(x.received)}</b> ${t("of")} ${fmtRp(m.amount)}</p>`;
    })()}
    <h3 style="margin-top:16px">${t("Comments")}</h3>
    <div id="mtGeneral" style="max-height:220px;overflow:auto">${mtComments(general)}</div>
    <div class="filters" style="margin-top:8px">
      <input id="mtNewComment" placeholder="${t("Write a message…")}" style="flex:1;min-width:220px">
      <button class="btn btn-primary" id="mtPost">${t("Add comment")}</button>
    </div>
    <div class="form-actions">
      ${canWrite() ? `<button class="btn" id="mtEdit">Edit</button>
      <button class="btn btn-danger" id="mtDel">Delete</button>` : ""}
    </div>`, { title: name });
  const advance = async (body) => {
    try { await api(`/api/money-tracker/${tid}/advance`, { json: body || {} });
      toast("Phase updated"); moneyTrackerDetail(tid, reload); reload && reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#mtAdvance")) $("#mtAdvance").onclick = () => advance({});
  if ($("#mtGo")) $("#mtGo").onclick = () => advance({ phase_key: $("#mtJump").value });
  // project status toggle — on hold / cancelled ask for the reason
  $$("#mtStatusSeg .seg").forEach(b => b.onclick = async () => {
    const st = b.dataset.st;
    let reason = m.cancel_reason || "";
    if (st === "cancelled" || st === "on_hold") {
      reason = prompt(st === "cancelled"
        ? "Why is this project cancelled?" : "Why is this project on hold?", reason) || "";
      if (!reason.trim()) { toast("A reason is required", true); return; }
    } else { reason = ""; }
    try {
      await api(`/api/money-tracker/${tid}/status`, { json: { status: st, cancel_reason: reason } });
      toast("Project status updated"); moneyTrackerDetail(tid, reload); reload && reload();
    } catch (e) { toast(e.message, true); }
  });
  if ($("#mtHot")) $("#mtHot").onclick = async () => {
    try { await api(`/api/money-tracker/${tid}/hot`, { json: { is_hot: !m.is_hot } });
      toast(m.is_hot ? "Cooled down" : "Marked HOT"); moneyTrackerDetail(tid, reload); reload && reload();
    } catch (e) { toast(e.message, true); }
  };
  // per-phase notes: toggle the sub-row, add a note
  $$("#modalRoot [data-phase].mt-badge").forEach(b => b.onclick = () => {
    const row = $(`#modalRoot tr[data-pc="${cssEsc(b.dataset.phase)}"]`);
    if (row) row.hidden = !row.hidden;
  });
  const addPhaseComment = async key => {
    const inp = $(`#modalRoot .pc-in[data-phase="${cssEsc(key)}"]`);
    const body = (inp && inp.value || "").trim();
    if (!body) return;
    try {
      await api(`/api/money-tracker/${tid}/comments`, { json: { body, phase_key: key } });
      toast("Note added"); moneyTrackerDetail(tid, reload);
    } catch (e) { toast(e.message, true); }
  };
  $$("#modalRoot .pc-add").forEach(b => b.onclick = () => addPhaseComment(b.dataset.phase));
  $$("#modalRoot .pc-in").forEach(i => i.onkeydown = e => { if (e.key === "Enter") addPhaseComment(i.dataset.phase); });
  // general comments
  const postGeneral = async () => {
    const body = $("#mtNewComment").value.trim();
    if (!body) return;
    try { await api(`/api/money-tracker/${tid}/comments`, { json: { body } });
      $("#mtNewComment").value = ""; moneyTrackerDetail(tid, reload);
    } catch (e) { toast(e.message, true); }
  };
  $("#mtPost").onclick = postGeneral;
  $("#mtNewComment").onkeydown = e => { if (e.key === "Enter") postGeneral(); };
  $$("#modalRoot .mt-cdel").forEach(a => a.onclick = async e => {
    e.preventDefault();
    if (!confirm("Delete this comment?")) return;
    try { await api("/api/money-tracker-comments/" + a.dataset.cid, { method: "DELETE" });
      moneyTrackerDetail(tid, reload);
    } catch (err) { toast(err.message, true); }
  });
  if ($("#mtEdit")) $("#mtEdit").onclick = () => moneyTrackerEditor(m, reload);
  $$("#modalRoot .pay-undo").forEach(a => a.onclick = async e => {
    e.preventDefault();
    if (!confirm(t("Undo this validation? The payment is offered again; the invoice keeps its current phase and status."))) return;
    try { await api("/api/money-tracker/receipts/" + a.dataset.line, { method: "DELETE" }); toast(t("Undone")); reload && await reload(); moneyTrackerDetail(tid, reload); }
    catch (err) { toast(err.message, true); }
  });
  if ($("#mtPayGo")) $("#mtPayGo").onclick = async e => {
    e.preventDefault();
    const d = await api(`/api/money-tracker?${scopeQS()}`);
    mtPayModal(d, state.mtReceipts, reload, parseInt(tid, 10));
  };
  if ($("#mtDel")) $("#mtDel").onclick = async () => {
    if (!confirm("Delete this invoice track and its phase history?")) return;
    try { await api("/api/money-tracker/" + tid, { method: "DELETE" });
      toast("Deleted"); closeModal(); reload && reload();
    } catch (e) { toast(e.message, true); }
  };
}

async function moneyTrackerEditor(m, reload, preset) {
  const [projects, types] = await Promise.all([api("/api/projects?company_id=all").catch(() => []),
                                               api("/api/project-types").catch(() => [])]);
  const cid = m ? m.company_id : (state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10));
  const phases = await api("/api/money-tracker/phases");
  const byCo = {};
  projects.forEach(p => { (byCo[p.company_code] = byCo[p.company_code] || []).push(p); });
  const projOpts = `<option value="">— no project (free-text title) —</option>` +
    Object.keys(byCo).sort().map(co => `<optgroup label="${esc(co)}">` + byCo[co].map(p =>
      `<option value="${p.id}" ${m && String(m.project_id) === String(p.id) ? "selected" : ""}>${esc(p.code)} — ${esc(p.name)}</option>`).join("") + "</optgroup>").join("");
  openModal(`${entImageField("money", m || {})}<div class="form-grid">
    ${m ? "" : `<label class="full">Company <select id="mtCompany">${companyOptions(cid)}</select></label>`}
    <label class="full">Project <select id="mtProject">${projOpts}</select>
      <span class="muted" style="font-weight:400" id="mtContract"></span></label>
    <label class="full">${t("Sector (project type)")} <select id="mtType">${sectorOptions(types, m ? m.sector_id : "")}</select>
      <span class="muted" style="font-weight:400" id="mtTypeNote"></span></label>
    <label class="full">Title / package <input id="mtTitle" value="${esc(m ? m.title : "")}" placeholder="e.g. Termin 1 — Consulting fee"></label>
    <label>Client <input id="mtClient" value="${esc(m ? m.client : "")}" placeholder="e.g. Dinas PU Provinsi"></label>
    <label>Invoice No <input id="mtInv" value="${esc(m ? m.invoice_no : "")}" placeholder="INV-2026-001"></label>
    <label>Amount (Rp) <input id="mtAmount" inputmode="numeric" value="${m ? fmt(m.amount) : ""}"></label>
    <label>Started <input type="date" id="mtStart" value="${esc(m ? (m.started_at || "") : new Date().toISOString().slice(0, 10))}"></label>
    <label>Phase <select id="mtPhase">${phases.map(p =>
      `<option value="${esc(p.key)}" ${m && m.phase_key === p.key ? "selected" : ""}>${esc(p.label)} — ${esc(p.name)}</option>`).join("")}</select></label>
    <label>Status <select id="mtStatus">${["prospectus", "active", "done", "on_hold", "cancelled"].map(s =>
      `<option value="${s}" ${m && m.status === s ? "selected" : ""}>${s.replace("_", " ")}</option>`).join("")}</select></label>
    <label class="full">Notes <input id="mtNotes" value="${esc(m ? m.notes : "")}"></label>
    <label class="full" style="flex-direction:row;align-items:center;gap:8px">
      <input type="checkbox" id="mtHotChk" ${m && m.is_hot ? "checked" : ""} style="width:auto"> &#128293; HOT prospect</label>
    </div><div class="form-actions"><button class="btn btn-primary" id="mtSave">Save</button></div>`,
    { title: m ? "Edit invoice track" : "New invoice track" });
  // the sector belongs to the project: picking a project shows (and sets) that project's
  const syncType = () => {
    const pr = projects.find(p => String(p.id) === $("#mtProject").value);
    if (pr) $("#mtType").value = pr.type_id ? String(pr.type_id) : "";
    $("#mtTypeNote").textContent = pr ? t("saved on the project, so Project Details shows the same sector")
                                      : t("kept on this track until it is linked to a project");
  };
  // Project Details is the mother: show what its contract still allows, and
  // start a new invoice at that amount
  const imgBox = wireEntImageField($("#modalRoot"), m ? (m.title || "") : "", () => { reload && reload(); });
  const syncContract = async () => {
    const pid = $("#mtProject").value, box = $("#mtContract");
    if (!pid) { box.textContent = ""; return; }
    try {
      const v = await api(`/api/projects/${pid}/invoicing`);
      const cv = v.project.contract_value;
      const mine = m && String(m.project_id) === String(pid) && m.status !== "cancelled" ? (m.amount || 0) : 0;
      const left = round2(cv - (v.invoiced - mine));
      box.innerHTML = cv ? `${t("Contract")} ${fmtRp(cv)} ${t("in Project Details")} · ${t("other invoices")} ${fmtRp(v.invoiced - mine)} · <b>${t("room")} ${fmtRp(left)}</b>`
                         : `<span class="neg">${t("This project has no contract value in Project Details yet.")}</span>`;
      if (!m && cv && !$("#mtAmount").value) $("#mtAmount").value = fmt(Math.max(0, left));
      if (!m && !$("#mtTitle").value) $("#mtTitle").value = `Termin ${v.tracks.filter(x => x.status !== "cancelled").length + 1}`;
    } catch (e) { box.textContent = ""; }
  };
  $("#mtProject").onchange = () => { syncType(); syncContract(); };
  if (!m && preset && preset.project_id) {
    $("#mtProject").value = String(preset.project_id);
    syncType();
    if (preset.amount) $("#mtAmount").value = fmt(Math.round(preset.amount));
  }
  syncContract();
  $("#mtTypeNote").textContent = $("#mtProject").value ? t("saved on the project, so Project Details shows the same sector")
                                                        : t("kept on this track until it is linked to a project");
  $("#mtSave").onclick = async () => {
    const body = {
      project_id: $("#mtProject").value || null,
      title: $("#mtTitle").value, client: $("#mtClient").value,
      invoice_no: $("#mtInv").value,
      amount: parseInt(($("#mtAmount").value || "0").replace(/[^\d-]/g, ""), 10) || 0,
      started_at: $("#mtStart").value || null,
      phase_key: $("#mtPhase").value, status: $("#mtStatus").value,
      notes: $("#mtNotes").value, is_hot: $("#mtHotChk").checked,
      type_id: $("#mtType").value ? parseInt($("#mtType").value, 10) : null,
    };
    try {
      if (m) await api("/api/money-tracker/" + m.id, { method: "PUT", json: body });
      else {
        const made = await api("/api/money-tracker", { json: Object.assign(body, { company_id: parseInt($("#mtCompany").value, 10) }) });
        if (imgBox && imgBox.pending) await entImageUpload("money", made.id, imgBox.pending);
        if (imgBox && imgBox.pendingArt) await api(`/api/images/money/${made.id}/art`, { method: "PUT", json: { art: imgBox.pendingArt } });
      }
      toast("Invoice track saved"); closeModal(); reload && reload();
    } catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ SAK EP Harmony (v1.13) */
// The books as the SAK Entitas Privat set (IAI, effective 1 Jan 2025): the five
// statements per entity with comparatives, the account -> SAK EP line mapping,
// the notes' facts, and the harmonization checklist with a progression score.
const SK_ST = { ok: ["posted", "OK"], warn: ["draft", "Attention"], fail: ["bad", "Fails"] };
const skFmt = v => v == null || Math.abs(v) < 0.5 ? "-" : (v < 0 ? `(${fmt(-v)})` : fmt(v));
async function pageSakep(el) {
  if (!state.skTab) state.skTab = "statements";
  if (!state.skStmt) state.skStmt = "bs";
  const cos = (state.me.companies || []);
  if (state.skEntity == null) state.skEntity = String(firstCompanyId());
  const tabs = [["statements", t("Financial statements")], ["harmony", t("Harmonization check")], ["mapping", t("Account mapping")], ["info", t("Notes information")]];
  el.innerHTML = `
    <div class="page-head"><h2>${t("SAK EP Harmony")} — ${state.year} <span class="muted" style="font-size:13px;font-weight:500">· ${t("SAK Entitas Privat (IAI, effective 1 Jan 2025) · audit-ready reporting")}</span></h2>
      <div class="page-actions">
        <label class="muted">${t("Entity")} <select id="skEntity">${cos.map(c => `<option value="${c.id}" ${String(c.id) === state.skEntity ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("")}
          ${cos.length > 1 ? `<option value="all" ${state.skEntity === "all" ? "selected" : ""}>${t("Group — consolidated")}</option>` : ""}</select></label>
        <a class="btn btn-sm" id="skExp">&#x2913; ${t("Excel for the auditor")}</a></div></div>
    <div class="tabs" id="skTabs">${tabs.map(([k, l]) => `<button data-t="${k}" class="${state.skTab === k ? "active" : ""}">${l}</button>`).join("")}</div>
    <div id="skBody" class="mt"><div class="card"><div class="empty">${t("Reading…")}</div></div></div>`;
  const qs = () => `company_id=${state.skEntity}&year=${state.year}`;
  const show = async () => {
    $("#skExp").href = `/api/sakep/export.xlsx?${qs()}`;
    const body = $("#skBody");
    body.innerHTML = `<div class="card"><div class="empty">${t("Reading…")}</div></div>`;
    try { await ({ statements: skStatements, harmony: skHarmony, mapping: skMapping, info: skInfo })[state.skTab](body, qs(), show); }
    catch (e) { body.innerHTML = `<div class="card"><p class="neg">${esc(e.message)}</p></div>`; }
  };
  $("#skEntity").onchange = e => { state.skEntity = e.target.value; show(); };
  $$("#skTabs button").forEach(b => b.onclick = () => {
    state.skTab = b.dataset.t;
    $$("#skTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  state.skGo = tab => { state.skTab = tab; $$("#skTabs button").forEach(x => x.classList.toggle("active", x.dataset.t === tab)); show(); };
  await show();
}

async function skStatements(body, qs) {
  const d = await api(`/api/sakep/statements?${qs}`);
  const Y = d.year, C = d.current, P = d.prior, L = {};
  d.lines.forEach(l => L[l.key] = l);
  const ent = d.consolidated ? `${t("Group")} — ${t("consolidated")}` : d.scope;
  const notes = {}; let nn = 6;
  const noteNo = k => notes[k] || (notes[k] = nn++);
  const head = title => `<div class="sk-hd"><b>${esc(ent)}</b><span>${title}</span>
    <small>${t("For the years ended 31 December")} ${Y} ${t("and")} ${Y - 1} · ${t("in Rupiah")}</small></div>`;
  const row = (label, a, b, o = {}) => `<tr class="${o.cls || ""}"><td style="padding-left:${8 + (o.ind || 0) * 18}px">${label}${o.en ? `<span class="sk-en">${esc(o.en)}</span>` : ""}</td>
    <td class="sk-note">${o.note || ""}</td><td class="num">${skFmt(a)}</td><td class="num">${skFmt(b)}</td></tr>`;
  const thead = `<thead><tr><th></th><th class="sk-note">${t("Note")}</th><th class="num">${Y}</th><th class="num">${Y - 1}</th></tr></thead>`;
  const B = (x, k) => (x.bs[k] || {}).total || 0, PL = (x, k) => (x.pl[k] || {}).total || 0;
  const bsSec = (s, title) => {
    const ks = d.lines.filter(l => l.section === s && (B(C, l.key) || B(P, l.key)));
    return row(`<b>${title}</b>`, null, null, { cls: "sk-sec" }) + ks.map(l => row(esc(l.id), B(C, l.key), B(P, l.key), { ind: 1, en: l.en, note: noteNo(l.key) })).join("")
      + row(`<b>${t("Total")} ${title.toLowerCase()}</b>`, C.sections[s], P.sections[s], { cls: "sk-sub" });
  };
  const SEC = {}; d.sections.forEach(([k, id]) => SEC[k] = id);
  const views = {
    bs: () => head("LAPORAN POSISI KEUANGAN") + `<table class="tbl sk-tbl">${thead}<tbody>
      ${row("<b>ASET</b>", null, null, { cls: "sk-grp" })}${bsSec("ca", SEC.ca)}${bsSec("nca", SEC.nca)}
      ${row("<b>TOTAL ASET</b>", C.total_assets, P.total_assets, { cls: "total" })}
      ${row("<b>LIABILITAS DAN EKUITAS</b>", null, null, { cls: "sk-grp" })}${bsSec("cl", SEC.cl)}${bsSec("ncl", SEC.ncl)}
      ${row("<b>TOTAL LIABILITAS</b>", C.total_liabilities, P.total_liabilities, { cls: "sk-sub" })}${bsSec("eq", SEC.eq)}
      ${row("<b>TOTAL LIABILITAS DAN EKUITAS</b>", C.total_liabilities + C.total_equity, P.total_liabilities + P.total_equity, { cls: "total" })}</tbody></table>
      <p class="muted sk-foot">${t("Current / non-current split [4.4-4.8]. Saldo laba includes the profit of every year not yet closed to retained earnings.")}${d.consolidated ? " " + t("Intercompany accounts are eliminated [9.15]; anything they do not net to stays visible as its own line.") : ""}</p>`,
    pl: () => {
      const L2 = (k, sgn) => (PL(C, k) || PL(P, k)) ? row(esc(L[k].id), sgn * PL(C, k), sgn * PL(P, k), { ind: 1, en: L[k].en, note: noteNo(k) }) : "";
      return head("LAPORAN LABA RUGI DAN PENGHASILAN KOMPREHENSIF LAIN") + `<table class="tbl sk-tbl">${thead}<tbody>
        ${L2("pendapatan", 1)}${L2("bpp", -1)}${row("<b>LABA BRUTO</b>", C.gross_profit, P.gross_profit, { cls: "sk-sub" })}
        ${L2("penghasilan_lain", 1)}${L2("beban_penjualan", -1)}${L2("beban_umum", -1)}${L2("beban_lain", -1)}${L2("biaya_keuangan", -1)}${L2("bagian_asosiasi", 1)}
        ${row("<b>LABA SEBELUM PAJAK</b>", C.profit_before_tax, P.profit_before_tax, { cls: "sk-sub" })}${L2("pajak_penghasilan", -1)}
        ${row("<b>LABA TAHUN BERJALAN</b>", C.profit, P.profit, { cls: "sk-sub" })}
        ${row("PENGHASILAN KOMPREHENSIF LAIN", C.oci, P.oci, { ind: 1, en: "Other comprehensive income" })}
        ${row("<b>TOTAL PENGHASILAN KOMPREHENSIF TAHUN BERJALAN</b>", C.profit + C.oci, P.profit + P.oci, { cls: "total" })}
        ${row(`<b>${t("Expenses by nature")}</b> [5.11(b)]`, null, null, { cls: "sk-sec" })}
        ${row("Beban penyusutan dan amortisasi", C.nature.depreciation, P.nature.depreciation, { ind: 1, en: "Depreciation and amortisation" })}
        ${row("Beban imbalan kerja", C.nature.employee, P.nature.employee, { ind: 1, en: "Employee benefits expense" })}</tbody></table>
        <p class="muted sk-foot">${t("Expenses by function [5.11(a)], with depreciation, amortisation and employee benefits disclosed by nature [5.11(b)]. No extraordinary items [5.10].")}</p>`;
    },
    eq: () => {
      const E = d.equity, EP = d.equity_prior, cols = [...E.columns, "total"];
      const lab = { modal: "Modal saham", tambahan_modal: "Tambahan modal disetor", saldo_laba: "Saldo laba", oci: "PKL", knp: "KNP", total: "Total ekuitas" };
      const tr = r => `<tr class="${r.total ? "total" : ""}"><td>${esc(r.label)}<span class="sk-en">${esc(r.label_en)}</span></td>${cols.map(c => `<td class="num">${c in r.values ? skFmt(r.values[c]) : ""}</td>`).join("")}</tr>`;
      return head("LAPORAN PERUBAHAN EKUITAS") + `<div style="overflow-x:auto"><table class="tbl sk-tbl"><thead><tr><th></th>${cols.map(c => `<th class="num">${lab[c]}</th>`).join("")}</tr></thead>
        <tbody>${EP.rows.map(tr).join("")}${E.rows.map(tr).join("")}</tbody></table></div>
        ${E.simplified_allowed ? `<div class="sk-tip">&#10003; ${t("Equity moved only by profit (and dividends / corrections): the simplified Laporan Laba Rugi dan Saldo Laba may replace statements 2 and 3 [3.18].")}
          <table class="tbl sk-tbl" style="max-width:560px;margin-top:8px"><tbody>
          ${row("Saldo laba awal tahun", E.retained.opening, EP.retained.opening)}${row("Laba tahun berjalan", E.retained.profit, EP.retained.profit)}
          ${row("Dividen / penyesuaian lain", E.retained.other, EP.retained.other)}${row("<b>Saldo laba akhir tahun</b>", E.retained.closing, EP.retained.closing, { cls: "total" })}</tbody></table></div>` : ""}`;
    },
    cf: () => {
      const F = d.cash_flow, FP = d.cash_flow_prior;
      const items = (k, pre) => {
        const keys = [...new Set([...F[k], ...FP[k]].map(i => i.key))];
        return keys.map(key => { const x = F[k].find(i => i.key === key), y = FP[k].find(i => i.key === key);
          return row(pre + esc((x || y).label), x ? x.amount : 0, y ? y.amount : 0, { ind: 1, en: (x || y).label_en }); }).join("");
      };
      return head("LAPORAN ARUS KAS") + `<table class="tbl sk-tbl">${thead.replace(`<th class="sk-note">${t("Note")}</th>`, '<th class="sk-note"></th>')}<tbody>
        ${row("<b>ARUS KAS DARI AKTIVITAS OPERASI</b>", null, null, { cls: "sk-sec" })}
        ${row("Laba tahun berjalan", F.profit, FP.profit, { ind: 1 })}${row("Penyesuaian: penyusutan dan amortisasi", F.depreciation, FP.depreciation, { ind: 1 })}
        ${items("operating_items", "Perubahan ")}${row("<b>Kas neto dari aktivitas operasi</b>", F.operating, FP.operating, { cls: "sk-sub" })}
        ${row("<b>ARUS KAS DARI AKTIVITAS INVESTASI</b>", null, null, { cls: "sk-sec" })}${items("investing_items", "")}
        ${row("<b>Kas neto dari aktivitas investasi</b>", F.investing, FP.investing, { cls: "sk-sub" })}
        ${row("<b>ARUS KAS DARI AKTIVITAS PENDANAAN</b>", null, null, { cls: "sk-sec" })}${items("financing_items", "")}
        ${row("<b>Kas neto dari aktivitas pendanaan</b>", F.financing, FP.financing, { cls: "sk-sub" })}
        ${row("<b>KENAIKAN (PENURUNAN) NETO KAS DAN SETARA KAS</b>", F.net_change, FP.net_change, { cls: "sk-sub" })}
        ${row("Kas dan setara kas awal tahun", F.opening_cash, FP.opening_cash)}
        ${row("<b>KAS DAN SETARA KAS AKHIR TAHUN</b>", F.closing_cash, FP.closing_cash, { cls: "total" })}</tbody></table>
        <p class="muted sk-foot">${t("Indirect method [7.7], from the movement of every balance-sheet line.")} ${Math.abs(F.difference) < 1 ? `&#10003; ${t("Reconciles to the cash in the balance sheet [7.20].")}` : `<span class="neg">${t("Differs from the cash movement by")} ${fmtRp(F.difference)}</span>`}</p>`;
    },
    notes: () => {
      views.bs(); views.pl();      // number the notes the way the statements do
      const I = d.info || {};
      const para = (n, title, text, warn) => `<div class="sk-n"><h4>${n}. ${title}</h4><p class="${warn ? "neg" : ""}">${text}</p></div>`;
      const lineNote = (k, no) => {
        const src = L[k].statement === "bs" ? "bs" : "pl", cur = (C[src][k] || {}).accounts || [], prv = (P[src][k] || {}).accounts || [];
        const accs = {};
        cur.forEach(x => { (accs[x.code + "|" + x.name] = accs[x.code + "|" + x.name] || [0, 0])[0] = x.amount; });
        prv.forEach(x => { (accs[x.code + "|" + x.name] = accs[x.code + "|" + x.name] || [0, 0])[1] = x.amount; });
        return `<div class="sk-n"><h4>${no}. ${esc(L[k].id)} <span class="sk-en">${esc(L[k].en)}</span></h4><table class="tbl sk-tbl"><tbody>
          ${Object.entries(accs).map(([key, [x, y]]) => { const [code, name] = key.split("|"); return row(`${esc(code)} ${esc(name)}`, x, y, { ind: 1 }); }).join("")}
          ${row("<b>Total</b>", (C[src][k] || {}).total || 0, (P[src][k] || {}).total || 0, { cls: "sk-sub" })}</tbody></table></div>`;
      };
      return head("CATATAN ATAS LAPORAN KEUANGAN")
        + para(1, "Informasi umum", `${esc(ent)} · ${t("legal form")}: ${esc(I.legal_form || "—")} · ${t("domicile")}: ${esc(I.domicile || "—")} · ${t("activities")}: ${esc(I.activities || "—")}${I.parent ? ` · ${t("parent")}: ${esc(I.parent)}` : ""}. ${t("Authorised for issue by")} ${esc(I.authorised_by || "—")} ${t("on")} ${esc(I.authorised_date ? fmtDate(I.authorised_date) : "—")} [3.24, 32.9].`, !I.authorised_date)
        + para(2, "Pernyataan kepatuhan", I.compliance ? "Laporan keuangan disusun sesuai dengan Standar Akuntansi Keuangan Entitas Privat (SAK EP) [3.3]."
            : t("Not confirmed yet — the statement of compliance may only be made once every SAK EP requirement is met [3.3]. Confirm it in Notes information."), !I.compliance)
        + para(3, "Dasar penyusunan", `Dasar akrual (kecuali arus kas) dan biaya historis; Rupiah sebagai mata uang fungsional dan penyajian [2.36, 30.17]. ${I.going_concern ? "Manajemen telah menilai kelangsungan usaha untuk sekurang-kurangnya 12 bulan [3.8]." : t("Going concern assessment not confirmed [3.8].")}`, !I.going_concern)
        + para(4, "Ikhtisar kebijakan akuntansi signifikan", "Pendapatan jasa dan kontrak konstruksi: persentase penyelesaian, cost-to-cost [23.14, 23.17, 23.22] · instrumen keuangan dasar: biaya perolehan diamortisasi, penurunan nilai incurred-loss [11.14, 11.21] · aset tetap: model biaya [17.15] · pengembangan internal dan riset dibebankan [18.14] · sewa pembiayaan / operasi [20.4] · biaya pinjaman dibebankan [25.2] · imbalan kerja: projected unit credit atau penyederhanaan [28.18-28.19] · pajak kini dan tangguhan [29].")
        + para(5, "Pertimbangan dan sumber estimasi", `${esc(I.judgements || "—")} · ${esc(I.estimates || "—")} [8.6, 8.7]`)
        + Object.entries(notes).sort((x, y) => x[1] - y[1]).map(([k, no]) => lineNote(k, no)).join("")
        + para(nn, "Pihak berelasi", `${t("Key management personnel compensation")}: ${esc(I.kmp_compensation || "—")} [33]. ${t("Related-party balances are in the notes to Piutang / Utang pihak berelasi.")}`)
        + para(nn + 1, "Komitmen dan liabilitas kontinjensi", esc(I.commitments || "—") + " [21]")
        + para(nn + 2, "Peristiwa setelah periode pelaporan", esc(I.subsequent_events || "—") + " [32]");
    },
  };
  const subs = [["bs", "1 · Posisi Keuangan"], ["pl", "2 · Laba Rugi & PKL"], ["eq", "3 · Perubahan Ekuitas"], ["cf", "4 · Arus Kas"], ["notes", "5 · Catatan"]];
  const draw = () => {
    body.innerHTML = `<div class="seg-group sk-subs">${subs.map(([k, l]) => `<button class="seg ${state.skStmt === k ? "active" : ""}" data-s="${k}">${l}</button>`).join("")}</div>
      <div class="card sk-card mt">${views[state.skStmt]()}</div>`;
    $$(".sk-subs .seg", body).forEach(b => b.onclick = () => { state.skStmt = b.dataset.s; draw(); });
  };
  draw();
}

async function skHarmony(body, qs) {
  const d = await api(`/api/sakep/harmony?${qs}`);
  const ring = p => `<div class="sk-ring" style="--p:${p}"><b>${Math.round(p)}%</b><small>${t("harmonized")}</small></div>`;
  const card = e => `<div class="card sk-ent mt"><div class="sk-ent-h">${ring(e.progress)}
      <div><h3 style="margin:0">${esc(e.code)} <span class="muted" style="font-weight:500">${esc(e.name)}</span></h3>
        <div class="sk-prog"><i style="width:${e.progress}%"></i></div>
        <div class="muted" style="font-size:12.5px">${e.counts.ok} ${t("OK")} · ${e.counts.warn} ${t("need attention")} · ${e.counts.fail} ${t("fail")} · ${e.accounts_confirmed}/${e.accounts_used} ${t("accounts confirmed")}</div></div>
      ${e.company_id !== "all" && String(e.company_id) !== state.skEntity ? `<button class="btn btn-sm" data-ent="${e.company_id}" style="margin-left:auto">${t("Open")} &rarr;</button>` : ""}</div>
    <table class="tbl sk-chk"><tbody>${e.checks.map(c => `<tr class="sk-${c.status}"><td><span class="pill ${SK_ST[c.status][0]}">${t(SK_ST[c.status][1])}</span></td>
      <td class="muted" style="white-space:nowrap">[${esc(c.ref)}]</td><td><b>${esc(t(c.title))}</b><br><span class="muted">${esc(c.detail)}</span></td>
      <td>${c.status !== "ok" && (c.key === "mapping" || c.key === "type") ? `<button class="btn btn-sm" data-go="mapping" data-ent2="${e.company_id}">${t("Mapping")}</button>`
        : c.status !== "ok" && c.key === "notes" ? `<button class="btn btn-sm" data-go="info" data-ent2="${e.company_id}">${t("Fill in")}</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`;
  body.innerHTML = `<div class="card sk-intro"><p style="margin:0">${t("The SAK EP checklist run against the ledger, per entity. The score is the weighted share of checks that pass — confirm the account mapping, fill in the notes facts and clear the ledger findings to raise it. An auditor (KAP) gets the same list in the Excel workbook.")}</p></div>
    ${d.entities.map(card).join("")}`;
  $$("[data-ent]", body).forEach(b => b.onclick = () => { state.skEntity = b.dataset.ent; $("#skEntity").value = b.dataset.ent; state.skGo("harmony"); });
  $$("[data-go]", body).forEach(b => b.onclick = () => { state.skEntity = b.dataset.ent2; $("#skEntity").value = b.dataset.ent2; state.skGo(b.dataset.go); });
}

async function skMapping(body, qs, reload) {
  const d = await api(`/api/sakep/accounts?${qs}`);
  const L = {}; d.lines.forEach(l => L[l.key] = l);
  const SECN = { ca: "Aset lancar", nca: "Aset tidak lancar", cl: "Liabilitas jangka pendek", ncl: "Liabilitas jangka panjang", eq: "Ekuitas", rev: "Penghasilan", exp: "Beban" };
  const opts = sel => Object.entries(SECN).map(([s, n]) => `<optgroup label="${n}">${d.lines.filter(l => l.section === s).map(l =>
    `<option value="${l.key}" ${l.key === sel ? "selected" : ""}>${esc(l.id)}</option>`).join("")}</optgroup>`).join("");
  if (state.skUsedOnly == null) state.skUsedOnly = true;
  const rows = d.accounts.filter(x => !state.skUsedOnly || x.lines);
  const pending = {};
  const nUsed = d.accounts.filter(x => x.lines).length, nConf = d.accounts.filter(x => x.lines && x.confirmed).length;
  body.innerHTML = `<div class="card"><div class="page-head"><h3 style="margin:0">${t("Account → SAK EP line")} <span class="muted" style="font-weight:500">· ${esc(d.scope)} · ${nConf}/${nUsed} ${t("accounts in use confirmed")}</span></h3>
      <div class="page-actions"><label class="seg-check"><input type="checkbox" id="skUsed" ${state.skUsedOnly ? "checked" : ""}> ${t("Only accounts with postings")}</label>
        ${canWrite() ? `<button class="btn btn-sm" id="skConfAll">${t("Confirm every suggestion")}</button><button class="btn btn-sm btn-primary" id="skSave" disabled>${t("Save")}</button>` : ""}</div></div>
    <p class="muted" style="margin-top:-4px">${t("Each account is placed on one line of the SAK EP statements. The suggestion comes from its type, code and name; confirming it (or choosing another line) is the accountant's call and counts towards the harmonization score. The chart is shared by every company, so a line chosen here applies to all of them.")}</p>
    <div class="pf-scroll" style="max-height:64vh"><table class="tbl"><thead><tr><th>${t("Code")}</th><th>${t("Account")}</th><th>${t("Type")}</th><th class="num">${t("Lines")}</th><th>${t("SAK EP line")}</th><th>${t("Status")}</th></tr></thead>
      <tbody>${rows.map(x => `<tr data-code="${esc(x.code)}"><td><b>${esc(x.code)}</b></td><td>${esc(x.name)}${x.is_ic ? ' <span class="pill inactive">IC</span>' : ""}${x.nature ? ` <span class="muted" style="font-size:11px">· ${x.nature === "employee" ? t("employee benefit") : t("depreciation")}</span>` : ""}</td>
        <td class="muted">${x.type}</td><td class="num">${x.lines}</td>
        <td>${canWrite() ? `<select class="sk-sel">${opts(x.line)}</select>` : esc(L[x.line].id)}</td>
        <td>${!x.type_ok ? `<span class="pill bad">${t("other kind")}</span>` : x.confirmed ? `<span class="pill posted">${t("confirmed")}</span>` : `<span class="pill draft">${t("suggested")}</span>`}</td></tr>`).join("")}</tbody></table></div></div>`;
  $("#skUsed").onchange = e => { state.skUsedOnly = e.target.checked; reload(); };
  const dirty = () => { if ($("#skSave")) $("#skSave").disabled = !Object.keys(pending).length; };
  $$(".sk-sel", body).forEach(s => s.onchange = () => { pending[s.closest("tr").dataset.code] = s.value; dirty(); });
  if ($("#skConfAll")) $("#skConfAll").onclick = () => {
    rows.forEach(x => { if (x.lines && !x.confirmed) pending[x.code] = x.line; });
    $$(".sk-sel", body).forEach(s => { const c = s.closest("tr").dataset.code; if (pending[c]) s.closest("tr").classList.add("sk-pend"); });
    dirty();
  };
  if ($("#skSave")) $("#skSave").onclick = async () => {
    try { await api("/api/sakep/mapping", { method: "PUT", json: { items: pending } }); toast(t("Saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

async function skInfo(body, qs, reload) {
  const d = await api(`/api/sakep/statements?${qs}`);
  const I = d.info || {}, ro = canWrite() ? "" : "disabled";
  const f = (k, label, ref, area) => `<label class="${area ? "full" : ""}">${label} <span class="muted">[${ref}]</span>
    ${area ? `<textarea id="ski_${k}" rows="2" ${ro}>${esc(I[k] || "")}</textarea>` : `<input id="ski_${k}" value="${esc(I[k] || "")}" ${k === "authorised_date" ? 'type="date"' : ""} ${ro}>`}</label>`;
  body.innerHTML = `<div class="card"><h3>${t("Notes information")} — ${esc(d.consolidated ? t("Group — consolidated") : d.scope)}</h3>
    <p class="muted" style="margin-top:-6px">${t("The facts the notes need that the ledger cannot give. Each one marked required counts towards the harmonization score.")}</p>
    <div class="form-grid">
      ${f("legal_form", t("Legal form") + " *", "3.24")}${f("domicile", t("Domicile") + " *", "3.24")}
      ${f("activities", t("Principal activities") + " *", "3.24", true)}${f("parent", t("Parent / ultimate controlling party"), "33.5")}
      ${f("authorised_date", t("Authorised for issue on") + " *", "32.9")}${f("authorised_by", t("Authorised by") + " *", "32.9")}
      ${f("judgements", t("Significant judgements"), "8.6", true)}${f("estimates", t("Key sources of estimation uncertainty"), "8.7", true)}
      ${f("kmp_compensation", t("Key management personnel compensation (total)"), "33.7", true)}${f("commitments", t("Commitments and contingent liabilities"), "21.15", true)}
      ${f("subsequent_events", t("Events after the reporting period"), "32.10", true)}${f("transition_note", t("First SAK EP year / transition (Bab 35)"), "35.13", true)}
      <label class="full sk-chk-l"><input type="checkbox" id="ski_going_concern" ${I.going_concern ? "checked" : ""} ${ro}> ${t("Management has assessed going concern for at least 12 months")} * [3.8]</label>
      <label class="full sk-chk-l"><input type="checkbox" id="ski_compliance" ${I.compliance ? "checked" : ""} ${ro}> ${t("The statements comply with SAK EP in full — an explicit, unreserved statement")} * [3.3]</label>
    </div>${canWrite() ? `<div class="form-actions"><button class="btn btn-primary" id="skiSave">${t("Save")}</button></div>` : ""}</div>`;
  if ($("#skiSave")) $("#skiSave").onclick = async () => {
    const keys = ["legal_form", "domicile", "activities", "parent", "authorised_date", "authorised_by", "judgements", "estimates", "kmp_compensation", "commitments", "subsequent_events", "transition_note"];
    const p = {}; keys.forEach(k => p[k] = $("#ski_" + k).value);
    p.going_concern = $("#ski_going_concern").checked; p.compliance = $("#ski_compliance").checked;
    try { await api(`/api/sakep/info?${qs}`, { method: "PUT", json: p }); toast(t("Saved")); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ accountant section (audit) */
async function pageAccountant(el) {
  if (!state.acctTab) state.acctTab = "tb";
  if (!state.acctFrom) state.acctFrom = `${state.year}-01-01`;
  if (!state.acctTo) state.acctTo = `${state.year}-12-31`;
  const meta = await api("/api/accountant/meta").catch(() => ({ users: [], accounts: [], sources: [] }));
  const tabs = [["tb", "Trial Balance — per account"], ["ledger", "Audit Ledger — by date / account / user"]];
  el.innerHTML = `
    <div class="page-head"><h2>${t("Accountant Section")} <span class="muted" style="font-size:13px;font-weight:500">· ${t("audit view · all companies")}</span></h2></div>
    <div class="tabs" id="acTabs">${tabs.map(([k, l]) =>
      `<button data-tab="${k}" class="${state.acctTab === k ? "active" : ""}">${l}</button>`).join("")}</div>
    <div class="filters mt">
      <label>From <input type="date" id="acFrom" value="${state.acctFrom}"></label>
      <label>To <input type="date" id="acTo" value="${state.acctTo}"></label>
      <label id="acCodeWrap">Account
        <select id="acCode"><option value="">All accounts</option>${meta.accounts.map(a =>
          `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`).join("")}</select></label>
      <label id="acUserWrap">Inputter
        <select id="acUser"><option value="">All users</option>${meta.users.map(u =>
          `<option value="${esc(u)}">${esc(u)}</option>`).join("")}</select></label>
      <label id="acSrcWrap">Source
        <select id="acSrc"><option value="">All sources</option>${(meta.sources || []).map(s =>
          `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join("")}</select></label>
      <a class="btn btn-sm" id="acExp">&#x2913; ${t("Export Excel")}</a>
    </div>
    <div id="acBody"><div class="empty">Loading…</div></div>`;
  const syncFilterVisibility = () => {
    const isLedger = state.acctTab === "ledger";
    $("#acUserWrap").style.display = isLedger ? "" : "none";
    $("#acSrcWrap").style.display = isLedger ? "" : "none";
  };
  const run = async () => {
    state.acctFrom = $("#acFrom").value; state.acctTo = $("#acTo").value;
    const qs = `date_from=${state.acctFrom}&date_to=${state.acctTo}`;
    if (state.acctTab === "tb") {
      const code = $("#acCode").value;
      $("#acExp").href = `/api/export/trial-balance?company_id=all&${qs}`;
      const d = await api(`/api/accountant/trial-balance?${qs}`);
      renderAcctTB($("#acBody"), d, code);
    } else {
      const code = $("#acCode").value, user = $("#acUser").value, src = $("#acSrc").value;
      $("#acExp").href = "#";
      const d = await api(`/api/accountant/ledger?${qs}&code=${encodeURIComponent(code)}&user=${encodeURIComponent(user)}&source=${encodeURIComponent(src)}`);
      renderAcctLedger($("#acBody"), d);
    }
  };
  $$("#acTabs button").forEach(b => b.onclick = () => {
    state.acctTab = b.dataset.tab;
    $$("#acTabs button").forEach(x => x.classList.toggle("active", x === b));
    syncFilterVisibility(); run();
  });
  ["acFrom", "acTo", "acCode", "acUser", "acSrc"].forEach(id => $("#" + id).onchange = run);
  syncFilterVisibility();
  await run();
}

function renderAcctTB(body, d, focusCode) {
  const disp = (d.grouped && d.grouped.length)
    ? d.grouped : d.rows.map(r => Object.assign({ level: 0, is_group: false }, r));
  const rows = disp.filter(r => !focusCode || r.code === focusCode).map(r => {
    const pad = 8 + r.level * 18;
    const nameCell = r.is_group ? `<b>${esc(r.name)}</b>`
      : `<a href="#" class="ac-code" data-code="${esc(r.code)}">${esc(r.name)}</a>`;
    return `<tr class="${r.is_group ? "tb-group" : ""}">
      <td style="padding-left:${pad}px">${esc(r.code)}</td><td>${nameCell}</td><td class="muted">${r.type}</td>
      <td class="num">${r.debit ? fmt(r.debit) : ""}</td><td class="num">${r.credit ? fmt(r.credit) : ""}</td>
      <td class="num">${fmt(r.balance)}</td></tr>`;
  }).join("");
  body.innerHTML = `<div class="card"><div style="overflow-x:auto"><table class="tbl">
    <thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="num">Debit</th><th class="num">Credit</th><th class="num">Balance</th></tr></thead>
    <tbody>${rows}<tr class="total"><td colspan="3">TOTAL</td><td class="num">${fmt(d.total_debit)}</td>
      <td class="num">${fmt(d.total_credit)}</td><td></td></tr></tbody></table></div>
    <p class="muted mt">Consolidated across all companies, ${esc(fmtDate(d.date_from))} → ${esc(fmtDate(d.date_to))}. Grouped by parent account (bold = subtotal).
      <b>Click an account</b> to see its full audit trail — every entry, its source and who input it.</p></div>`;
  $$("#acBody .ac-code").forEach(a => a.onclick = e => {
    e.preventDefault();
    $("#acCode").value = a.dataset.code;
    // jump to the ledger for this account
    state.acctTab = "ledger";
    $$("#acTabs button").forEach(x => x.classList.toggle("active", x.dataset.tab === "ledger"));
    $("#acUserWrap").style.display = ""; $("#acSrcWrap").style.display = "";
    $("#acCode").dispatchEvent(new Event("change"));
  });
}

function renderAcctLedger(body, d) {
  const rows = d.lines.map(l => `<tr>
    <td>${esc(fmtDate(l.date))}</td>
    <td class="ac-open" data-jid="${l.entry_id}" title="Open this entry — view, edit or move it"><b>${esc(l.entry_no)}</b> &#9998;<br><span class="muted">${esc(l.company_code)}</span></td>
    <td>${esc(l.acc_code)}<br><span class="muted">${esc(l.acc_name)}</span></td>
    <td>${esc(l.line_desc || l.entry_desc || "")}${l.project_code ? `<br><span class="muted">proj ${esc(l.project_code)}</span>` : ""}</td>
    <td><span class="pill ${SOURCE_CLASS[l.source] || "inactive"}">${esc(l.source_label)}</span></td>
    <td><b>${esc(l.inputter)}</b>${l.inputter_name ? `<br><span class="muted">${esc(l.inputter_name)}</span>` : ""}</td>
    <td class="num">${l.debit ? fmt(l.debit) : ""}</td>
    <td class="num">${l.credit ? fmt(l.credit) : ""}</td></tr>`).join("")
    || `<tr><td colspan="8" class="empty">No journal lines match these filters.</td></tr>`;
  body.innerHTML = `<div class="card"><div style="overflow-x:auto"><table class="tbl">
    <thead><tr><th>Date</th><th>Entry / Co.</th><th>Account</th><th>Description</th><th>Source</th><th>Inputter</th>
      <th class="num">Debit</th><th class="num">Credit</th></tr></thead>
    <tbody>${rows}<tr class="total"><td colspan="6">TOTAL — ${d.count} line(s)</td>
      <td class="num">${fmt(d.total_debit)}</td><td class="num">${fmt(d.total_credit)}</td></tr></tbody></table></div>
    <p class="muted mt">Every posted journal line, ${esc(fmtDate(d.date_from))} → ${esc(fmtDate(d.date_to))}, across all companies — with its
      <b>source</b> (manual / bank / credit card / …) and the <b>user who input it</b>. Filter by account, inputter or source above for review.
      <b>Click an entry number</b> to open it, edit it, or move it to another company or project.</p></div>`;
  // re-running the current filter is how this tab reloads; an edit may have
  // moved a line to another account, company or project
  const refresh = () => $("#acCode").dispatchEvent(new Event("change"));
  $$("#acBody .ac-open").forEach(td => td.onclick = () =>
    viewJournal(parseInt(td.dataset.jid, 10), refresh));
}

async function pageSettings(el) {
  const tabs = [["display", "Display"], ["biometric", "Biometric sign-in"], ["coa", "Chart of Accounts"], ["fields", "Custom Fields"],
                ["companies", "Companies"], ["ptypes", "Project types"]];
  if (isAdmin()) tabs.push(["users", "Users"], ["thresholds", "Thresholds"], ["cash", "Cash & Bank"],
                           ["dashboard", "Dashboard"], ["cashplan", "Budget & Oracle"]);
  el.innerHTML = `
    <div class="page-head"><h2>${t("Settings")}</h2></div>
    <div class="tabs" id="sTabs">${tabs.map(([k, l], i) =>
      `<button data-tab="${k}" class="${(state.settingsTab && tabs.some(x => x[0] === state.settingsTab) ? k === state.settingsTab : i === 0) ? "active" : ""}">${l}</button>`).join("")}</div>
    <div id="sBody"></div>`;
  let tab = state.settingsTab && tabs.some(x => x[0] === state.settingsTab) ? state.settingsTab : "display";
  state.settingsTab = null;
  $$("#sTabs button").forEach(b => b.onclick = () => {
    tab = b.dataset.tab;
    $$("#sTabs button").forEach(x => x.classList.toggle("active", x === b));
    show();
  });
  async function show() {
    const body = $("#sBody");
    body.innerHTML = `<div class="card"><div class="empty">Loading…</div></div>`;
    if (tab === "display") await settingsDisplay(body);
    else if (tab === "biometric") await settingsBiometric(body);
    else if (tab === "coa") await settingsCoa(body);
    else if (tab === "fields") await settingsFields(body);
    else if (tab === "companies") await settingsCompanies(body);
    else if (tab === "ptypes") await settingsProjectTypes(body);
    else if (tab === "users") await settingsUsers(body);
    else if (tab === "thresholds") await settingsThresholds(body);
    else if (tab === "cash") await settingsCash(body);
    else if (tab === "dashboard") await settingsDashboard(body);
    else if (tab === "cashplan") await settingsCashPlan(body);
  }
  await show();
}

// Biometric sign-in: each device (Windows Hello, Touch ID, Face ID, an Android
// fingerprint) is set up once here; the sign-in page then offers it.
const bioB64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bioUnb64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
function bioDeviceName() {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone - Face ID" : /iPad/.test(ua) ? "iPad" : /Macintosh/.test(ua) ? "Mac - Touch ID"
    : /Windows/.test(ua) ? "Windows - Windows Hello" : /Android/.test(ua) ? "Android - fingerprint" : "This device";
}
async function settingsBiometric(body) {
  const d = await api("/api/webauthn/credentials");
  const supported = !!(window.PublicKeyCredential && navigator.credentials);
  let platform = supported;
  try { if (supported) platform = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch (_) {}
  const onIp = !d.rp_id;
  const local = "http://localhost" + (location.port ? ":" + location.port : "") + "/";
  body.innerHTML = `<div class="card">
    <div class="page-head"><h3 style="margin:0">${t("Biometric sign-in")}</h3></div>
    <p class="muted" style="margin:0 0 12px;max-width:760px">${t("Sign in with your face or fingerprint instead of the password. Your face or fingerprint never leaves the device - MORES HV keeps only a key that proves it is this device. Set up each laptop or phone once.")}</p>
    ${onIp ? `<div style="margin-bottom:12px;padding:9px 12px;border:1px solid var(--amber, #d59b1c);border-radius:6px;font-size:13px">${t("Biometrics do not work on an IP address.")} <a href="${local}">${t("Open MORES HV at localhost")}</a></div>`
      : !supported ? `<div style="margin-bottom:12px;padding:9px 12px;border:1px solid var(--amber, #d59b1c);border-radius:6px;font-size:13px">${t("This browser does not support biometric sign-in.")}</div>`
      : !platform ? `<div style="margin-bottom:12px;padding:9px 12px;border:1px solid var(--amber, #d59b1c);border-radius:6px;font-size:13px">${t("No face or fingerprint reader found on this device. Turn on Windows Hello, Touch ID or Face ID first.")}</div>` : ""}
    <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px">
      <label>${t("Device name")} <input id="bioLabel" value="${esc(bioDeviceName())}" maxlength="60" style="min-width:240px"></label>
      <button class="btn btn-primary" id="bioAdd" ${onIp || !supported ? "disabled" : ""}>+ ${t("Set up this device")}</button>
    </div>
    <div id="bioErr" style="color:var(--red);font-size:12.5px;min-height:16px"></div>
    <table class="tbl"><thead><tr><th>${t("Device")}</th><th>${t("Address")}</th><th>${t("Set up")}</th><th>${t("Last used")}</th><th></th></tr></thead><tbody>
    ${d.credentials.length ? d.credentials.map(c => `<tr><td><b>${esc(c.label)}</b></td><td class="muted">${esc(c.rp_id)}</td>
      <td>${esc(fmtDate((c.created_at || "").slice(0, 10)))}</td><td>${c.last_used_at ? esc(fmtDate(c.last_used_at.slice(0, 10))) : '<span class="muted">' + t("never") + "</span>"}</td>
      <td style="text-align:right"><button class="btn btn-sm" data-bio-del="${c.id}">${t("Remove")}</button></td></tr>`).join("")
      : `<tr><td colspan="5" class="muted">${t("No device set up yet.")}</td></tr>`}
    </tbody></table>
    <p class="muted" style="margin:12px 0 0;font-size:12px">${t("A device works only at the address it was set up on")} (${esc(d.rp_id || location.hostname)}). ${t("Signed in as")} <b>${esc(d.username)}</b>.</p>
  </div>`;
  $("#bioAdd").onclick = async () => {
    const err = $("#bioErr");
    err.textContent = "";
    $("#bioAdd").disabled = true;
    try {
      const o = await api("/api/webauthn/register/options", { json: {} });
      const cred = await navigator.credentials.create({ publicKey: Object.assign({}, o, {
        challenge: bioUnb64u(o.challenge), user: Object.assign({}, o.user, { id: bioUnb64u(o.user.id) }),
        excludeCredentials: o.excludeCredentials.map(c => ({ type: c.type, id: bioUnb64u(c.id) })) }) });
      const out = await api("/api/webauthn/register", { json: { id: cred.id, label: $("#bioLabel").value,
        clientDataJSON: bioB64u(cred.response.clientDataJSON), attestationObject: bioB64u(cred.response.attestationObject) } });
      try { localStorage.setItem("erp.bioUser", out.username); } catch (_) {}
      toast(t("Biometric sign-in is ready on this device"));
      return settingsBiometric(body);
    } catch (e) {
      err.textContent = e && e.name === "InvalidStateError" ? t("This device is already set up.")
        : e && e.name === "NotAllowedError" ? t("Cancelled, or the face / fingerprint check did not pass.") : (e.message || String(e));
    }
    $("#bioAdd").disabled = false;
  };
  $$("[data-bio-del]").forEach(b => b.onclick = async () => {
    if (!confirm(t("Remove this device? It will no longer sign in with biometrics."))) return;
    try { await api("/api/webauthn/credentials/" + b.dataset.bioDel, { method: "DELETE" }); toast(t("Device removed")); settingsBiometric(body); }
    catch (e) { toast(e.message, true); }
  });
}

function updateDbBadge() {
  // Database management lives on the dedicated /databases picker page; the badge
  // shows the active store and links back to the picker to switch.
  const badge = $("#dbBadge");
  if (!badge) return;
  const active = state.me.active_db;
  const isSandbox = active && active !== "MORES-GROUP";
  const asOf = state.me.data_as_of || "";
  // the cut-off belongs next to the database name: a figure from a ledger that
  // stops in July must never be read as a figure that is current
  badge.textContent = active ? "LIVE · " + active + (asOf ? " · " + t("data to") + " " + fmtDate(asOf) : "") : "";
  badge.hidden = !active;
  badge.className = "db-badge" + (isSandbox ? " sandbox" : "");
  badge.style.cursor = "pointer";
  badge.title = "Switch database";
  badge.onclick = () => { window.location.href = "/databases"; };
}

async function settingsCoa(body) {
  const cid = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  body.innerHTML = `<div class="card">
    <div class="page-head"><h3 style="margin:0">Chart of Accounts <span class="muted">(standardized per company)</span></h3>
      <div class="page-actions">
        <label class="muted">Company <select id="cCompany">${companyOptions(cid)}</select></label>
        <a class="btn btn-sm" href="#" id="cExport">&#x2913; Export</a>
        <a class="btn btn-sm" href="/api/templates/coa">&#x2913; Template</a>
        <button class="btn btn-sm" id="cAudit" title="Scan this company's accounts for self-referencing / looping / orphan parents">&#x26A0; Integrity check</button>
        ${canWrite() ? `<button class="btn btn-sm" id="cImport">&#x2912; Import</button>
        <button class="btn btn-sm" id="cStd">Apply Standard COA</button>
        ${isAdmin() ? `<button class="btn btn-sm" id="cStdAll" title="Apply the standard accounts (incl. intercompany 1900/2900) to every company">Uniform across all companies</button>` : ""}
        <button class="btn btn-sm btn-primary" id="cNew">+ Account</button>` : ""}
      </div></div>
    <div id="cList"></div></div>`;
  const company = () => $("#cCompany").value;
  const load = async () => {
    const rows = await api("/api/accounts?company_id=" + company());
    $("#cExport").href = "/api/export/coa?company_id=" + company();
    // level + ordering from the real parent chain (handles 5100-01-01 and C-AKUN alike)
    const byCode = {}; rows.forEach(a => byCode[a.code] = a);
    // parent-chain walks are cycle-guarded: a self-referencing or cyclic
    // parent_code (e.g. a bad 6600→6600) must never hang the page.
    const levelOf = a => { let lvl = 0, p = a.parent_code; const seen = new Set([a.code]);
      while (p && byCode[p] && !seen.has(p) && lvl < 8) { seen.add(p); lvl++; p = byCode[p].parent_code; } return lvl; };
    const sortKey = a => { const chain = []; const seen = new Set(); let x = a;
      while (x && !seen.has(x.code)) { seen.add(x.code); chain.unshift(x.code); x = x.parent_code ? byCode[x.parent_code] : null; }
      return chain.join("/"); };
    const ordered = rows.slice().sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    $("#cList").innerHTML = `<table class="tbl"><thead><tr><th>Code</th><th>Name <span class="muted" style="font-weight:400;text-transform:none">(3-level: 5100 → 5100-01 → 5100-01-01)</span></th><th>Type</th>
      <th>Parent</th><th>Flags</th><th style="min-width:130px"></th></tr></thead>
      <tbody>${ordered.map(a => {
        const level = levelOf(a);
        return `<tr ${a.is_active ? "" : 'style="opacity:.5"'}>
        <td style="padding-left:${10 + level * 22}px">${level ? '<span class="muted">└</span> ' : ""}<b>${esc(a.code)}</b></td>
        <td style="padding-left:${10 + level * 22}px">${esc(a.name)}</td><td>${a.type}</td><td>${esc(a.parent_code || "")}</td>
        <td>${a.is_intercompany ? '<span class="pill completed">intercompany</span>' : ""}
            ${a.is_active ? "" : '<span class="pill inactive">inactive</span>'}</td>
        <td>${canWrite() ? `<button class="btn btn-sm" data-id="${a.id}">Edit</button>
            ${level < 2 ? `<button class="btn btn-sm" data-child="${a.id}" title="Add derivative account under ${esc(a.code)}">+ Child</button>` : ""}` : ""}</td></tr>`;
      }).join("")}</tbody></table>`;
    $$("#cList [data-id]").forEach(b => b.onclick = () => accountEditor(rows.find(a => a.id == b.dataset.id), load));
    $$("#cList [data-child]").forEach(b => b.onclick = () => {
      const p = rows.find(a => a.id == b.dataset.child);
      accountEditor(null, load, parseInt(company(), 10),
        { code: p.code + "-", type: p.type, parent_code: p.code });
    });
  };
  $("#cCompany").onchange = load;
  $("#cAudit").onclick = async () => {
    try {
      const d = await api("/api/accounts/integrity?company_id=" + company());
      const KIND = { self_parent: "Self-referencing", cycle: "Loop / cycle", orphan_parent: "Missing parent", duplicate_code: "Duplicate code" };
      openModal(`
        <div class="muted" style="margin-top:-4px">${d.accounts} accounts scanned</div>
        ${d.ok
          ? `<p class="pos" style="margin-top:12px">&#10003; <b>No integrity problems.</b> The account tree is clean — no self-referencing, looping, orphaned or duplicate accounts.</p>`
          : `<p class="neg" style="margin-top:12px"><b>${d.issues.length} problem account(s) found.</b> These break the tree view; fix each account's Parent below (edit it and clear/correct the Parent).</p>
             <table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Problem</th><th>Detail</th></tr></thead>
             <tbody>${d.issues.map(i => `<tr><td><b>${esc(i.code)}</b></td><td>${esc(i.name || "")}</td>
               <td><span class="pill bad">${esc(KIND[i.kind] || i.kind)}</span></td>
               <td class="muted">${esc(i.detail)}</td></tr>`).join("")}</tbody></table>
             <p class="muted mt">The app now blocks creating these, and the list still renders safely — but fixing them restores the correct hierarchy &amp; grouped reports.</p>`}`,
        { title: "Chart of Accounts — Integrity check" });
    } catch (e) { toast(e.message, true); }
  };
  if ($("#cNew")) $("#cNew").onclick = () => accountEditor(null, load, parseInt(company(), 10));
  if ($("#cStd")) $("#cStd").onclick = async () => {
    const r = await api("/api/accounts/apply-standard", { json: { company_id: parseInt(company(), 10) } });
    toast(r.added ? `${r.added} standard accounts added` : "Already up to date with the standard COA");
    load();
  };
  if ($("#cStdAll")) $("#cStdAll").onclick = async () => {
    if (!confirm("Apply the standard chart of accounts (incl. intercompany 1900/2900) to EVERY company? Existing accounts are kept; only missing standard accounts are added.")) return;
    try {
      const r = await api("/api/accounts/apply-standard-all", { json: {} });
      toast(r.total_added ? `${r.total_added} accounts added across ${r.companies.length} companies — COA uniform` : "All companies already uniform");
      load();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#cImport")) $("#cImport").onclick = () => importModal({
    title: "Import Chart of Accounts", url: "/api/import/coa", templateUrl: "/api/templates/coa",
    company: company(), onDone: load,
  });
  await load();
}

function accountEditor(a, reload, companyId, prefill) {
  prefill = prefill || {};
  openModal(`
    <div class="form-grid">
      <label>Code <span class="muted" style="font-weight:400">(use dashes for levels: 5100-01-01)</span>
        <input id="aCode" value="${esc(a ? a.code : prefill.code || "")}" ${a ? "disabled" : ""}></label>
      <label>Type <select id="aType">${["asset", "liability", "equity", "revenue", "expense"].map(t =>
        `<option ${(a ? a.type : prefill.type) === t ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="full">Name <input id="aName" value="${esc(a ? a.name : "")}"></label>
      <label>Parent code <span class="muted" style="font-weight:400">(auto from dashes if blank)</span>
        <input id="aParent" value="${esc(a ? a.parent_code || "" : prefill.parent_code || "")}"></label>
      <label style="flex-direction:row;align-items:center;gap:8px;margin-top:18px">
        <input type="checkbox" id="aIc" ${a && a.is_intercompany ? "checked" : ""} style="width:auto"> Intercompany (eliminated in consolidation)</label>
      ${a ? `<label style="flex-direction:row;align-items:center;gap:8px">
        <input type="checkbox" id="aActive" ${a.is_active ? "checked" : ""} style="width:auto"> Active</label>` : ""}
    </div>
    <div class="form-actions">
      ${a ? `<button class="btn btn-danger" id="aDel">Delete</button>` : ""}
      <button class="btn btn-primary" id="aSave">Save</button></div>`,
    { title: a ? "Edit Account " + a.code : "New Account", small: true });
  $("#aSave").onclick = async () => {
    const payload = {
      name: $("#aName").value, type: $("#aType").value,
      parent_code: $("#aParent").value, is_intercompany: $("#aIc").checked,
      is_active: a ? $("#aActive").checked : true,
    };
    try {
      if (a) await api("/api/accounts/" + a.id, { method: "PUT", json: payload });
      else await api("/api/accounts", { json: Object.assign(payload, { company_id: companyId, code: $("#aCode").value }) });
      toast("Account saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
  if ($("#aDel")) $("#aDel").onclick = async () => {
    if (!confirm("Delete account " + a.code + "?")) return;
    try { await api("/api/accounts/" + a.id, { method: "DELETE" }); toast("Account deleted"); closeModal(); reload(); }
    catch (e) { toast(e.message, true); }
  };
}

async function settingsFields(body) {
  const load = async () => {
    const rows = await api("/api/custom-fields");
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">Custom Fields <span class="muted">(extra inputs on journals &amp; projects)</span></h3>
        ${isAdmin() ? `<button class="btn btn-sm btn-primary" id="fNew">+ Field</button>` : ""}</div>
      <table class="tbl"><thead><tr><th>Applies to</th><th>Label</th><th>Key</th><th>Type</th><th>Options</th><th></th></tr></thead>
      <tbody>${rows.map(f => `<tr><td>${f.entity}</td><td>${esc(f.label)}</td><td class="muted">${esc(f.field_key)}</td>
        <td>${f.field_type}</td><td class="muted">${esc(f.options)}</td>
        <td>${isAdmin() ? `<button class="btn btn-sm btn-danger" data-id="${f.id}">Remove</button>` : ""}</td></tr>`).join("") ||
        `<tr><td colspan="6" class="empty">No custom fields</td></tr>`}</tbody></table></div>`;
    $$("#sBody [data-id]").forEach(b => b.onclick = async () => {
      if (!confirm("Remove this field?")) return;
      await api("/api/custom-fields/" + b.dataset.id, { method: "DELETE" });
      toast("Field removed"); load();
    });
    if ($("#fNew")) $("#fNew").onclick = () => {
      openModal(`<div class="form-grid">
        <label>Applies to <select id="cfEntity"><option value="journal">Journal entry</option><option value="project">Project</option></select></label>
        <label>Type <select id="cfType"><option>text</option><option>number</option><option>date</option><option>select</option></select></label>
        <label class="full">Label <input id="cfLabel" placeholder="e.g. Cost Center"></label>
        <label class="full">Options <span class="muted">(for select type, comma separated)</span><input id="cfOptions"></label>
        </div><div class="form-actions"><button class="btn btn-primary" id="cfSave">Add Field</button></div>`,
        { title: "New Custom Field", small: true });
      $("#cfSave").onclick = async () => {
        try {
          await api("/api/custom-fields", { json: {
            entity: $("#cfEntity").value, field_type: $("#cfType").value,
            label: $("#cfLabel").value, options: $("#cfOptions").value,
          }});
          toast("Field added"); closeModal(); load();
        } catch (e) { toast(e.message, true); }
      };
    };
  };
  await load();
}

async function settingsCompanies(body) {
  const load = async () => {
    const rows = await api("/api/companies" + (isAdmin() ? "?include_inactive=1" : ""));
    const byId = {}; rows.forEach(c => byId[c.id] = c);
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">Companies</h3>
        ${isAdmin() ? `<button class="btn btn-sm btn-primary" id="coNew">+ Company</button>` : ""}</div>
      <table class="tbl"><thead><tr><th>Code</th><th>Name</th><th>Currency</th><th></th></tr></thead>
      <tbody>${rows.map(c => `<tr ${c.is_active ? "" : 'style="opacity:.6"'}>
        <td><b>${esc(c.code)}</b></td>
        <td>${esc(c.name)}${c.is_active ? "" : ' <span class="pill inactive">inactive</span>'}</td>
        <td>${esc(c.currency)}</td>
        <td>${isAdmin() ? `<button class="btn btn-sm" data-id="${c.id}">Edit</button>
          ${rows.length > 1 ? `<button class="btn btn-sm btn-danger" data-del="${c.id}">Delete</button>` : ""}` : ""}</td></tr>`).join("")}</tbody></table>
      <p class="muted mt">Deleting a company permanently removes it together with all of its accounts,
        projects, journal entries, budgets and investments.</p>
      ${isAdmin() ? `<div class="filters mt"><label>${t("Main company")} <select id="coMain">${rows.filter(c => c.is_active).map(c =>
          `<option value="${c.id}" ${c.id === state.me.main_company_id ? "selected" : ""}>${esc(c.code)} — ${esc(c.name)}</option>`).join("")}</select></label>
        <span class="muted">${t("Account Parsing opens on it, and it is the default company wherever All is selected.")}</span></div>` : ""}</div>`;
    $$("#sBody [data-id]").forEach(b => b.onclick = () => companyEditor(byId[b.dataset.id], rows, load));
    $$("#sBody [data-del]").forEach(b => b.onclick = () => confirmDeleteCompany(byId[b.dataset.del], load));
    if ($("#coNew")) $("#coNew").onclick = () => companyEditor(null, rows, load);
    if ($("#coMain")) $("#coMain").onchange = async e => {
      try {
        const r = await api("/api/settings/main-company", { method: "PUT", json: { company_id: parseInt(e.target.value, 10) } });
        state.me.main_company_id = r.main_company_id;
        toast(`${t("Main company")}: ${r.code}`);
      } catch (err) { toast(err.message, true); }
    };
  };
  await load();
}

function confirmDeleteCompany(c, reload) {
  openModal(`<div class="confirm-del">
    <p>Delete company <b>${esc(c.code)} — ${esc(c.name)}</b>?</p>
    <p class="muted">This permanently removes the company and <b>all of its data</b> —
      chart of accounts, projects, journal entries, budgets and investments.
      <b>This cannot be undone.</b></p>
    <label class="seg-check"><input type="checkbox" id="coDelConfirm"> Yes, I understand this deletes everything for ${esc(c.code)}</label>
    <div class="form-actions">
      <button class="btn" id="coDelCancel">Cancel</button>
      <button class="btn btn-danger" id="coDelYes" disabled>Delete company &amp; all its data</button>
    </div></div>`, { title: "Delete company", small: true });
  $("#coDelConfirm").onchange = e => { $("#coDelYes").disabled = !e.target.checked; };
  $("#coDelCancel").onclick = closeModal;
  $("#coDelYes").onclick = async () => {
    try {
      await api("/api/companies/" + c.id, { method: "DELETE" });
      toast(`Company ${c.code} deleted`);
      closeModal();
      state.me = await api("/api/me");
      if (String(state.companyId) === String(c.id)) {
        state.companyId = "all"; localStorage.setItem("erp.company", "all");
      }
      renderCompanyChoice();
      reload();
    } catch (e) { toast(e.message, true); }
  };
}

function companyEditor(c, all, reload) {
  openModal(`<div class="form-grid">
    <label>Code <input id="coCode" value="${esc(c ? c.code : "")}" ${c ? "disabled" : ""} placeholder="e.g. SUB1"></label>
    <label>Currency <input id="coCur" value="${esc(c ? c.currency : "IDR")}"></label>
    <label class="full">Name <input id="coName" value="${esc(c ? c.name : "")}"></label>
    ${c ? `<label style="flex-direction:row;align-items:center;gap:8px;margin-top:18px">
      <input type="checkbox" id="coActive" ${c.is_active ? "checked" : ""} style="width:auto"> Active</label>`
      : `<label style="flex-direction:row;align-items:center;gap:8px;margin-top:18px">
      <input type="checkbox" id="coStd" checked style="width:auto"> Apply standard chart of accounts</label>`}
    </div><div class="form-actions"><button class="btn btn-primary" id="coSave">Save Company</button></div>`,
    { title: c ? "Edit Company" : "New Company", small: true });
  $("#coSave").onclick = async () => {
    const body = {
      name: $("#coName").value, currency: $("#coCur").value,
    };
    try {
      if (c) await api("/api/companies/" + c.id, { method: "PUT", json: Object.assign(body, { is_active: $("#coActive").checked }) });
      else await api("/api/companies", { json: Object.assign(body, { code: $("#coCode").value, apply_standard_coa: $("#coStd").checked }) });
      toast("Company saved — re-login may be needed to refresh access");
      closeModal(); state.me = await api("/api/me"); renderCompanyChoice();
      reload();
    } catch (e) { toast(e.message, true); }
  };
}

async function settingsThresholds(body) {
  const METRICS = [
    { key: "cash_buffer_months", label: "Cash Buffer (months)", unit: "mo", dir: "high" },
    { key: "gross_margin", label: "Gross Margin", unit: "%", dir: "high", pct: true },
    { key: "net_margin", label: "Net Margin", unit: "%", dir: "high", pct: true },
    { key: "current_ratio", label: "Current Ratio", unit: "x", dir: "high" },
    { key: "dso_days", label: "DSO (days)", unit: "d", dir: "low" },
    { key: "salary_ratio", label: "Salary / Revenue", unit: "%", dir: "low", pct: true },
  ];
  const load = async () => {
    const d = await api("/api/settings/thresholds");
    const th = d.thresholds;
    const disp = (m, v) => (v == null ? "" : (m.pct ? Math.round(v * 1000) / 10 : v));
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">Warning Thresholds <span class="muted">(owner-watch · Pengawasan)</span></h3>
        <button class="btn btn-sm btn-primary" id="thSave">Save thresholds</button></div>
      <p class="muted" style="margin-top:-6px">Drives the dashboard health indicators &amp; warning banner. <b>Healthy</b> = on target ·
        <b>Watch</b> = approaching · past Watch = <b>Danger</b>. For “lower is better” metrics (DSO, Salary/Revenue) the Healthy number is the lower one.</p>
      <table class="tbl"><thead><tr><th>Metric</th><th>Direction</th><th class="num">Healthy (target)</th><th class="num">Watch</th></tr></thead>
        <tbody>${METRICS.map(m => `<tr>
          <td><b>${m.label}</b></td>
          <td class="muted">${m.dir === "high" ? "higher is better" : "lower is better"}</td>
          <td class="num"><input class="th-in" data-key="${m.key}" data-f="healthy" type="number" step="any" value="${disp(m, th[m.key].healthy)}" style="width:96px;text-align:right"> ${m.unit}</td>
          <td class="num"><input class="th-in" data-key="${m.key}" data-f="watch" type="number" step="any" value="${disp(m, th[m.key].watch)}" style="width:96px;text-align:right"> ${m.unit}</td></tr>`).join("")}
        </tbody></table>
      <p class="muted mt">Percent fields are entered as whole numbers (45 = 45%). Defaults follow your Pengawasan sheet.</p>
    </div>`;
    $("#thSave").onclick = async () => {
      const payload = {};
      METRICS.forEach(m => payload[m.key] = {});
      $$("#sBody .th-in").forEach(inp => {
        const m = METRICS.find(x => x.key === inp.dataset.key);
        let v = parseFloat(inp.value);
        if (!isNaN(v)) payload[inp.dataset.key][inp.dataset.f] = m.pct ? v / 100 : v;
      });
      try {
        await api("/api/settings/thresholds", { json: { thresholds: payload } });
        toast("Thresholds saved — dashboard updated");
        load();
      } catch (e) { toast(e.message, true); }
    };
  };
  await load();
}

// Which cash/bank (11xx) accounts make up "Cash & Bank" - on the dashboard, the
// CEO cash control and the Oracle. Every one counts unless switched off here
// (a credit card does not: it is a debt), so a new bank or wallet account counts
// from its first entry. Only the switched-off ones are stored.
async function settingsCash(body) {
  const load = async () => {
    const d = await api("/api/settings/cash-accounts");
    const left = d.accounts.filter(a => !a.counted && Math.abs(a.balance) >= 1 && !a.card);
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">${t("Dashboard “Cash & Bank” accounts")}</h3>
        <div class="page-actions"><button class="btn btn-sm" id="csReset">${t("Count every cash & bank account")}</button>
          <button class="btn btn-sm btn-primary" id="csSave">${t("Save")}</button></div></div>
      <p class="muted" style="margin-top:-6px">${t("Every cash & bank (11xx) account counts toward Cash & Bank — on the CEO Dashboard, its cash control and the Oracle — unless you untick it here. A credit card (1170) is a debt, so it is left out unless ticked. A new account counts from its first entry.")}</p>
      ${d.legacy ? `<div class="warn watch" style="margin-bottom:10px"><span class="warn-ic">›</span><span>${t("Until now this screen kept a list of the only accounts to count")} (<b>${esc(d.legacy.join(", "))}</b>).
        ${t("That list hid every entry on any other cash or bank account, so it has been retired — untick here what should stay out.")}</span></div>` : ""}
      ${left.length ? `<div class="warn danger" style="margin-bottom:10px"><span class="warn-ic">⚠</span><span>${fmtRp(left.reduce((s, a) => s + a.balance, 0))}
        ${t("sits in account(s) left out of Cash & Bank")}: ${left.map(a => esc(a.code)).join(", ")}.</span></div>` : ""}
      <table class="tbl"><thead><tr><th style="width:44px">${t("Count")}</th><th>${t("Code")}</th><th>${t("Account")}</th>
        <th>${t("By company")}</th><th class="num">${t("Balance today")}</th></tr></thead>
        <tbody>${d.accounts.map(a => `<tr class="${a.counted ? "" : "muted"}">
          <td><input type="checkbox" class="cs-in" value="${esc(a.code)}" ${a.counted ? "checked" : ""}></td>
          <td><b>${esc(a.code)}</b></td>
          <td>${esc(a.name)}${a.card ? ` <span class="pill draft">${t("credit card")}</span>` : ""}</td>
          <td style="font-size:12px">${a.companies.map(c => `${esc(c.company_code)} <span class="${c.balance ? "" : "muted"}">${fmt(c.balance)}</span>`).join(" · ")}</td>
          <td class="num ${a.balance < 0 ? "neg" : ""}"><b>${fmt(a.balance)}</b></td></tr>`).join("")
          || `<tr><td colspan="5" class="empty">${t("No 11xx cash/bank accounts")}</td></tr>`}
          <tr class="total"><td colspan="4">${t("Counted as Cash & Bank today")}</td>
            <td class="num" id="csTot">${fmt(d.accounts.filter(a => a.counted).reduce((s, a) => s + a.balance, 0))}</td></tr>
        </tbody></table></div>`;
    const rows = () => $$("#sBody .cs-in");
    rows().forEach(c => c.onchange = () => {
      $("#csTot").textContent = fmt(d.accounts.filter(a => rows().find(x => x.value === a.code).checked).reduce((s, a) => s + a.balance, 0));
      c.closest("tr").classList.toggle("muted", !c.checked);
    });
    const save = async counted => {
      try { await api("/api/settings/cash-accounts", { json: { counted } }); toast(t("Cash & Bank accounts saved — dashboard updated")); load(); }
      catch (e) { toast(e.message, true); }
    };
    $("#csSave").onclick = () => save(Object.fromEntries(rows().map(c => [c.value, c.checked])));
    $("#csReset").onclick = () => save({});
  };
  await load();
}

async function settingsDashboard(body) {
  const load = async () => {
    const d = await api("/api/settings/dashboard-kpis");
    const sel = new Set(d.selected || []);
    const allOn = sel.size === 0;
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">Dashboard company-information resume</h3>
        <button class="btn btn-sm btn-primary" id="dkSave">Save</button></div>
      <p class="muted" style="margin-top:-6px">Pick which summary tiles appear at the top of the dashboard. Leave <b>all</b> ticked to show every tile.</p>
      <label class="seg-check" style="margin-bottom:8px"><input type="checkbox" id="dkAll" ${allOn ? "checked" : ""}> Show all tiles</label>
      <div class="chk-grid">${d.all.map(a =>
        `<label class="chk"><input type="checkbox" class="dk-in" value="${esc(a.key)}" ${allOn || sel.has(a.key) ? "checked" : ""}> ${esc(a.label)}</label>`).join("")}</div>
      </div>`;
    const rows = () => $$("#sBody .dk-in");
    $("#dkAll").onchange = () => rows().forEach(c => { if ($("#dkAll").checked) c.checked = true; c.disabled = $("#dkAll").checked; });
    if (allOn) rows().forEach(c => c.disabled = true);
    $("#dkSave").onclick = async () => {
      const keys = $("#dkAll").checked ? [] : rows().filter(c => c.checked).map(c => c.value);
      try { await api("/api/settings/dashboard-kpis", { json: { keys } }); toast("Dashboard resume saved"); load(); }
      catch (e) { toast(e.message, true); }
    };
  };
  await load();
}

async function settingsCashPlan(body) {
  // The budget is week-grain everywhere now, so the only conversion left is the
  // bulk one: fold each month back into its first week. It is here rather than
  // on the grid because it rewrites a whole year across every company at once.
  const load = async () => {
    body.innerHTML = `<div class="card">
      <h3>${t("Convert the monthly budget into Week 1")}</h3>
      <p class="muted" style="margin-top:-6px">${t("Folds every month of the")} <b>${state.year}</b>
        ${t("budget into its first week, for company-level and project-level lines alike. Weeks 2-4 are ADDED into week 1, never dropped — the month total is identical before and after, and the result says so.")}</p>
      <p class="muted" style="font-size:12px">${t("A monthly budget tells you the month, not the week. Week 1 is its honest reading and the safest for cash: money out as early as it could go. This is what the Oracle then reads.")}</p>
      <div class="form-grid">
        <label>${t("Company")} <select id="scCompany">
          <option value="">${t("All companies I can access")}</option>
          ${companyOptions(null)}</select></label>
      </div>
      <div class="form-actions"><button class="btn btn-primary" id="scRun">${t("Fold every month into Week 1")}</button></div>
      <div id="scResult"></div>
    </div>

    <div class="card mt">
      <div class="page-head"><h3 style="margin:0">${t("How each account moves cash")}</h3>
        <button class="btn btn-sm btn-primary" id="cfSave">${t("Save")}</button></div>
      <p class="muted" style="margin-top:-6px">${t("Only 'operating' expenses count towards the buffer floor. Depreciation and other non-cash lines must be marked 'noncash' or the Oracle will demand a cash buffer for money that never leaves the bank.")}</p>
      <div id="cfBox" class="empty">${t("Loading")}\u2026</div>
    </div>`;

    $("#scRun").onclick = async () => {
      const cid = $("#scCompany").value;
      if (!confirm(t("Fold every month of") + " " + state.year + " " + t("into Week 1?"))) return;
      try {
        const r = await api("/api/budgets/collapse-to-week1", {
          json: { year: state.year, company_id: cid ? parseInt(cid, 10) : null } });
        $("#scResult").innerHTML = `<p class="${r.unchanged ? "pos" : "neg"}" style="margin-top:10px">
          ${r.months_folded} ${t("account-months folded into Week 1.")}
          ${t("Total budget before")} <b>${fmtRp(r.total_before)}</b>,
          ${t("after")} <b>${fmtRp(r.total_after)}</b> —
          ${r.unchanged ? t("unchanged, as it must be.") : t("THESE DO NOT MATCH. Do not trust this result.")}</p>`;
        toast(`${r.months_folded} ${t("account-months folded into Week 1.")}`);
      } catch (e) { toast(e.message, true); }
    };

    // cash-flow class table loads on its own so a big COA never blocks the page
    try {
      const cf = await api("/api/settings/cash-flow-classes");
      $("#cfBox").className = "";
      $("#cfBox").innerHTML = `<div style="max-height:420px;overflow:auto"><table class="tbl">
        <thead><tr><th>${t("Code")}</th><th>${t("Account")}</th><th>${t("Type")}</th><th>${t("Cash-flow class")}</th></tr></thead>
        <tbody>${cf.accounts.map(a => `<tr><td><code>${esc(a.code)}</code></td><td>${esc(a.name)}</td>
          <td class="muted">${esc(a.type)}</td>
          <td><select class="cf-in" data-code="${esc(a.code)}">
            <option value="">${t("\u2014 unset \u2014")}</option>
            ${cf.classes.map(c => `<option value="${esc(c)}" ${a.cash_flow_class === c ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select></td></tr>`).join("")}</tbody></table></div>`;
      $("#cfSave").onclick = async () => {
        const classes = {};
        $$("#sBody .cf-in").forEach(i => { classes[i.dataset.code] = i.value; });
        try {
          const r = await api("/api/settings/cash-flow-classes", { json: { classes } });
          toast(r.updated + " " + t("accounts updated"));
        } catch (e) { toast(e.message, true); }
      };
    } catch (e) { $("#cfBox").innerHTML = `<p class="neg">${esc(e.message)}</p>`; }
  };
  await load();
}

async function settingsUsers(body) {
  const load = async () => {
    const rows = await api("/api/users");
    body.innerHTML = `<div class="card">
      <div class="page-head"><h3 style="margin:0">Users &amp; Access</h3>
        <button class="btn btn-sm btn-primary" id="uNew">+ Add User</button></div>
      <table class="tbl"><thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Company access</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map(u => `<tr><td><b>${esc(u.username)}</b></td><td>${esc(u.full_name)}</td>
        <td><span class="pill ${u.role === "admin" ? "completed" : u.role === "finance" ? "active" : "inactive"}">${esc(ROLE_LABELS[u.role] || u.role)}</span></td>
        <td class="muted">${esc(u.company_access)}</td>
        <td><span class="pill ${u.is_active ? "active" : "inactive"}">${u.is_active ? "active" : "disabled"}</span></td>
        <td><button class="btn btn-sm" data-id="${u.id}">Edit</button></td></tr>`).join("")}</tbody></table>
      <p class="muted mt"><b>Roles:</b> Admin — ${ROLE_DESC.admin} &middot; Accountant — ${ROLE_DESC.finance} &middot; Viewer/Auditor — ${ROLE_DESC.viewer}.<br>
      Company access: <code>all</code> or comma-separated company ids (e.g. <code>2,3</code>).</p></div>`;
    $$("#sBody [data-id]").forEach(b => b.onclick = () => userEditor(rows.find(u => u.id == b.dataset.id), load));
    $("#uNew").onclick = () => userEditor(null, load);
  };
  await load();
}

function userEditor(u, reload) {
  const companies = state.me.companies.filter(c => !c.is_holding);
  const coAll = !u || u.company_access === "all";
  const coSet = new Set(coAll ? [] : String(u.company_access || "").split(",").map(s => s.trim()));
  const menuAll = !u || (u.menu_access || "all") === "all";
  const menuSet = new Set(menuAll ? [] : String(u.menu_access || "").split(",").map(s => s.trim()));
  const menuItems = NAV_ITEMS.filter(n => n[0] !== "settings");  // settings stays admin-gated
  openModal(`<div class="form-grid">
    <label>Username <input id="uName" value="${esc(u ? u.username : "")}" ${u ? "disabled" : ""}></label>
    <label>Full name <input id="uFull" value="${esc(u ? u.full_name : "")}"></label>
    <label>Role <select id="uRole">${["admin", "finance", "viewer"].map(r =>
      `<option value="${r}" ${u && u.role === r ? "selected" : ""}>${ROLE_LABELS[r]} — ${ROLE_DESC[r]}</option>`).join("")}</select></label>
    <label class="full">${u ? "New password (leave blank to keep)" : "Password"} <input id="uPass" type="password"></label>
    ${u ? `<label style="flex-direction:row;align-items:center;gap:8px">
      <input type="checkbox" id="uActive" ${u.is_active ? "checked" : ""} style="width:auto"> Active</label>` : ""}
    </div>
    <div class="fld-label" style="margin-top:12px">Company access <span class="muted">(which companies this user can see)</span></div>
    <label class="seg-check"><input type="checkbox" id="uCoAll" ${coAll ? "checked" : ""}> All companies</label>
    <div class="chk-grid" id="uCoGrid">${companies.map(c =>
      `<label class="chk"><input type="checkbox" class="uco" value="${c.id}" ${coAll || coSet.has(String(c.id)) ? "checked" : ""}> ${esc(c.code)} — ${esc(c.name)}</label>`).join("")}</div>
    <div class="fld-label" style="margin-top:12px">Menu access <span class="muted">(which left-menu items this user can see — admins always see all)</span></div>
    <label class="seg-check"><input type="checkbox" id="uMenuAll" ${menuAll ? "checked" : ""}> All menus</label>
    <div class="chk-grid" id="uMenuGrid">${menuItems.map(n =>
      `<label class="chk"><input type="checkbox" class="umenu" value="${n[0]}" ${menuAll || menuSet.has(n[0]) ? "checked" : ""}> ${n[1]} ${esc(t(n[2]))}</label>`).join("")}</div>
    <div class="form-actions"><button class="btn btn-primary" id="uSave">Save User</button></div>`,
    { title: u ? "Edit User" : "New User" });
  const wire = (allId, cls, gridId) => {
    const sync = () => $$("#" + gridId + " ." + cls).forEach(c => { if ($("#" + allId).checked) c.checked = true; c.disabled = $("#" + allId).checked; });
    $("#" + allId).onchange = sync; sync();
  };
  wire("uCoAll", "uco", "uCoGrid");
  wire("uMenuAll", "umenu", "uMenuGrid");
  $("#uSave").onclick = async () => {
    const coAllOn = $("#uCoAll").checked;
    const menuAllOn = $("#uMenuAll").checked;
    const coSel = $$("#uCoGrid .uco").filter(c => c.checked).map(c => c.value);
    const menuSel = $$("#uMenuGrid .umenu").filter(c => c.checked).map(c => c.value);
    const body = {
      full_name: $("#uFull").value, role: $("#uRole").value,
      company_access: (coAllOn || !coSel.length) ? "all" : coSel.join(","),
      menu_access: (menuAllOn || !menuSel.length) ? "all" : menuSel.join(","),
    };
    if ($("#uPass").value) body.password = $("#uPass").value;
    try {
      if (u) await api("/api/users/" + u.id, { method: "PUT", json: Object.assign(body, { is_active: $("#uActive").checked }) });
      else await api("/api/users", { json: Object.assign(body, { username: $("#uName").value }) });
      toast("User saved"); closeModal(); reload();
    } catch (e) { toast(e.message, true); }
  };
}

/* ------------------------------------------------------------------ import modal */
function importModal({ title, url, templateUrl, extraFields = "", company, onDone }) {
  const cid = company || (state.companyId === "all" ? firstCompanyId() : state.companyId);
  openModal(`
    <p class="muted">Upload an .xlsx file. <a href="${templateUrl}">Download the template</a> to see the expected columns.</p>
    <form id="impForm" class="form-col" style="display:flex;flex-direction:column;gap:12px">
      <label>Company <select name="company_id">${companyOptions(cid)}</select></label>
      ${extraFields}
      <label>Excel file <input type="file" name="file" accept=".xlsx,.xlsm" required></label>
      <div class="form-actions"><button class="btn btn-primary" type="submit">Import</button></div>
    </form>
    <div id="impResult"></div>`, { title, small: true });
  $("#impForm").addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api(url, { method: "POST", body: fd });
      const errs = res.errors || [];
      let msg = [];
      if (res.created != null) msg.push(`${res.created} entries created`);
      if (res.updated != null) msg.push(`${res.updated} updated`);
      if (res.saved_rows != null) msg.push(`${res.saved_rows} rows saved`);
      const where = res.by_project && Object.keys(res.by_project).length
        ? `<p class="muted">${Object.entries(res.by_project).map(([k, v]) =>
            `${esc(k)}: ${v} ${v === 1 ? t("row") : t("rows")}`).join(" · ")}</p>` : "";
      $("#impResult").innerHTML = `<p class="${errs.length ? "neg" : "pos"}"><b>${msg.join(", ") || "Done"}</b></p>` + where +
        (errs.length ? `<ul>${errs.map(x => `<li class="neg">${esc(x)}</li>`).join("")}</ul>` : "");
      if (!errs.length) { toast(msg.join(", ") || "Imported"); setTimeout(() => { closeModal(); onDone && onDone(); }, 900); }
      else onDone && onDone();
    } catch (err) { $("#impResult").innerHTML = `<p class="neg">${esc(err.message)}</p>`; }
  });
}

boot().catch(e => {
  if (!String(e.message).includes("Session")) {
    document.body.innerHTML = `<div class="empty" style="padding:60px">${esc(e.message)}</div>`;
  }
});

/* ------------------------------------------------------------ v1.09 additions */

// A waterfall: start at a total, take each step out of it, land on the closing
// total. Costs are read one account at a time, which is what a project manager
// argues with - two totals side by side never show where the money went.
function chartWaterfall(steps, opts = {}) {
  const W = opts.width || 720, H = opts.height || 300;
  const padL = 92, padR = 10, padT = 18, padB = 44;
  let run = 0, min = 0, max = 0;
  const bars = steps.map(s => {
    const start = s.kind === "total" ? 0 : run;
    const end = s.kind === "total" ? s.value : run + s.value;
    run = end;
    min = Math.min(min, start, end);
    max = Math.max(max, start, end);
    return { ...s, start, end };
  });
  if (max === min) max = min + 1;
  const pad = (max - min) * 0.12;
  max += pad; min -= pad;
  const y = v => padT + (max - v) / (max - min) * (H - padT - padB);
  const gw = (W - padL - padR) / bars.length;
  const bw = Math.min(gw * 0.62, 54);
  let out = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  for (let i = 0; i <= 4; i++) {
    const v = min + (max - min) * i / 4, yy = y(v);
    out += `<line x1="${padL}" y1="${yy}" x2="${W - padR}" y2="${yy}" style="stroke:var(--border)" stroke-width="1"/>`;
    out += `<text x="${padL - 6}" y="${yy + 4}" text-anchor="end" font-size="10" style="fill:var(--muted)">${esc(fmtShortRp(v))}</text>`;
  }
  if (min < 0) out += `<line x1="${padL}" y1="${y(0)}" x2="${W - padR}" y2="${y(0)}" style="stroke:var(--muted)" stroke-width="1.2"/>`;
  bars.forEach((b, i) => {
    const cx = padL + i * gw + gw / 2, x = cx - bw / 2;
    const top = Math.min(y(b.start), y(b.end));
    const h = Math.max(Math.abs(y(b.end) - y(b.start)), 1.5);
    const color = b.kind === "total" ? (b.value >= 0 ? C_PROFIT : C_EXP) : (b.value >= 0 ? C_REV : C_EXP);
    out += `<rect class="ch-bar" style="animation-delay:${(i * 0.04).toFixed(2)}s" x="${x}" y="${top}" width="${bw}" height="${h}" rx="2" fill="${color}"><title>${esc(b.title || b.label)}: ${esc(fmtRp(b.value))}</title></rect>`;
    out += `<text x="${cx}" y="${top - 5}" text-anchor="middle" font-size="10" font-weight="600" style="fill:var(--text)">${esc(fmtShort(b.value))}</text>`;
    if (i < bars.length - 1 && bars[i + 1].kind !== "total") {
      const nx = padL + (i + 1) * gw + gw / 2 - bw / 2;
      out += `<line x1="${x + bw}" y1="${y(b.end)}" x2="${nx}" y2="${y(b.end)}" style="stroke:var(--muted)" stroke-dasharray="3 3" stroke-width="1"/>`;
    }
    const lb = String(b.label);
    out += `<text x="${cx}" y="${H - 24}" text-anchor="middle" font-size="10" style="fill:var(--muted)">${esc(lb.length > 15 ? lb.slice(0, 14) + "…" : lb)}</text>`;
  });
  out += "</svg>";
  return `<div class="chart-wrap">${out}</div>`;
}

// Revenue, then every cost account taken out of it, ending at gross profit.
// Realization is what happened; Budget is what was promised - the same shape,
// so the two can be read against each other.
function pfWaterfall(perf, view) {
  const val = r => ((view === "budget" ? r.budget : r.actual) || 0);
  const rev = round2(perf.rows.filter(r => r.type === "revenue").reduce((s, r) => s + val(r), 0));
  const costs = perf.rows.filter(r => r.type === "expense" && val(r) > 0)
    .map(r => ({ code: r.code, name: r.name, amount: val(r) }))
    .sort((a, b) => b.amount - a.amount);
  const head = costs.slice(0, 8), rest = costs.slice(8);
  const restSum = round2(rest.reduce((s, r) => s + r.amount, 0));
  const profit = round2(rev - costs.reduce((s, r) => s + r.amount, 0));
  const steps = [{ label: t("Revenue"), title: t("Revenue"), value: rev, kind: "total" }]
    .concat(head.map(r => ({ label: r.code, title: `${r.code} ${r.name}`, value: -r.amount, kind: "down" })))
    .concat(restSum ? [{ label: t("Other costs"), title: `${rest.length} ${t("more cost accounts")}`,
                        value: -restSum, kind: "down" }] : [])
    .concat([{ label: t("Gross profit"), title: t("Gross profit"), value: profit, kind: "total" }]);
  return { steps, rev, profit, costs, margin: rev ? Math.round(1000 * profit / rev) / 10 : 0 };
}

function pfWaterfallCard(perf) {
  const view = state.prjWfView === "budget" ? "budget" : "actual";
  const w = pfWaterfall(perf, view);
  return `<div class="page-head" style="margin-top:16px;align-items:center">
      <h3 style="margin:0">${t("Where the revenue goes")}
        <span class="muted" style="font-weight:500;font-size:13px">· ${view === "budget"
          ? t("budget: the gross profit this project was promised to make")
          : t("realization: revenue less every cost account booked to this project")}</span></h3>
      <div class="page-actions"><div class="seg-group" id="prjWf">
        <button class="seg ${view === "actual" ? "active" : ""}" data-w="actual">${t("Realization")}</button>
        <button class="seg ${view === "budget" ? "active" : ""}" data-w="budget">${t("Budget")}</button>
      </div></div></div>
    ${w.costs.length || w.rev ? chartWaterfall(w.steps, { height: 300 }) : `<p class="empty">${
      view === "budget" ? t("Nothing budgeted on this project yet.") : t("Nothing posted to this project yet.")}</p>`}
    <p class="muted" style="font-size:12px">${t("Gross profit")}: <b class="${w.profit >= 0 ? "pos" : "neg"}">${fmtRp(w.profit)}</b>
      · ${t("margin")} ${w.margin}% · ${w.costs.length} ${t("cost accounts")}</p>`;
}

// Weekly cash the way the planning sheet reads it: consolidated by default,
// weeks along the bottom under their month, money down the side in rupiah.
function renderOracleWeekly(d) {
  const host = $("#orWeekly");
  if (!host) return;
  const ents = (d.entities || []).filter(e => (e.weekly || []).length);
  if (!ents.length) { host.innerHTML = ""; return; }
  const sel = state.oracleCashCo === "all" || ents.some(e => String(e.company_id) === state.oracleCashCo)
    ? state.oracleCashCo : "all";
  const one = ents.find(e => String(e.company_id) === sel);
  const wk = ents[0].weekly.map((w, i) => ({
    ...w,
    ending: one ? ((one.weekly[i] || {}).ending || 0)
                : ents.reduce((s, e) => s + ((e.weekly[i] || {}).ending || 0), 0),
  }));
  const floor = one ? (one.floor || 0) : ents.reduce((s, e) => s + (e.floor || 0), 0);
  const groups = [];
  wk.forEach((w, i) => {
    const g = groups[groups.length - 1];
    if (g && g.month === w.month) g.to = i;
    else groups.push({ month: w.month, text: MONTH_NAMES[w.month - 1], from: i, to: i });
  });
  const worstWeek = wk.reduce((lo, w) => (w.ending < lo.ending ? w : lo), wk[0]);
  host.innerHTML = `<div class="card mt">
    <div class="page-head"><h3 style="margin:0">${t("Weekly cash")} — ${esc(one ? one.company_code : t("All companies (consolidated)"))}
      <span class="muted" style="font-weight:500;font-size:13px">(${t("Bound run")})</span></h3>
      <div class="page-actions"><label class="muted">${t("Show")} <select id="orCashCo">
        <option value="all" ${!one ? "selected" : ""}>${t("All companies (consolidated)")}</option>
        ${ents.map(e => `<option value="${e.company_id}" ${one && one.company_id === e.company_id ? "selected" : ""}>${esc(e.company_code)}</option>`).join("")}
      </select></label></div></div>
    ${chartBars(wk.map(w => "W" + w.week), [
      { name: t("Cash"), color: C_REV, values: wk.map(w => w.ending), type: "line" },
      { name: t("Buffer floor"), color: "#c87a08", values: wk.map(() => floor), type: "line" },
      { name: t("Zero"), color: "#bd362f", values: wk.map(() => 0), type: "line" },
    ], { height: 340, width: 900, axisFmt: fmtShortRp, padL: 96, groupLabels: groups })}
    <p class="muted" style="font-size:12px">${t("Four weeks a month, W4 runs to month end. Bound counts only committed money in, and committed + planned money out.")}
      ${!one ? t("Consolidated adds every company together; the group verdict still follows the weakest company, because cash in one entity does not pay another's bills.") : ""}
      <br>${t("Lowest point")}: <b class="${worstWeek.ending < floor ? "neg" : "pos"}">${fmtRp(worstWeek.ending)}</b>
      ${t("at")} <b>W${worstWeek.week} ${MONTH_NAMES[worstWeek.month - 1]}</b> · ${t("buffer floor")} ${fmtRp(floor)}</p></div>`;
  if ($("#orCashCo")) $("#orCashCo").onchange = e => {
    state.oracleCashCo = e.target.value;
    renderOracleWeekly(d);
  };
}

// Read a hand-kept weekly cashflow sheet into a scenario. It is checked first
// and written only on the second click: an import that silently half-lands is
// worse than one that never ran.
function oracleCashImportModal(onDone) {
  const cid = state.companyId === "all" ? firstCompanyId() : parseInt(state.companyId, 10);
  const certs = ["committed", "planned", "expected", "speculative"];
  const certOpts = pick => certs.map(c =>
    `<option value="${c}" ${c === pick ? "selected" : ""}>${esc(t(c))}</option>`).join("");
  openModal(`
    <p class="muted" style="margin-top:0">${t("Two shapes are read here. The PLAN TEMPLATE is written from your own database: every account and project is a drop-down and this year's budget is already in it, so a row reads \"5100-01 Direct Labor / Consultant Fees · project NX-01 · 25.000.000 · out · W2 December\". A HAND-KEPT CASH SHEET also works: the month over each block, W1..W4 under it, and a label with its amount in the next column (negative = money out).")}</p>
    <p class="muted" style="margin-top:-6px">${t("Either way it becomes a new Oracle scenario; your Budget Center is not touched.")}
      <button class="btn btn-sm" id="cfTpl" type="button" style="margin-left:6px">&#x2913; ${t("Plan template")}</button></p>
    <div class="cf-quarter">
      <b>${t("Quarterly sheet")}</b> <span class="muted">${t("— your Q4 cash-drive layout: per week NAME | KODE | VALUE. NAME is the project or investment, KODE the account number, VALUE positive for revenue and negative for cost. Filled with the quarter's budget.")}</span>
      <div class="filters" style="margin-top:6px"><label>${t("Quarter")} <select id="cfQ">${[1, 2, 3, 4].map(q =>
        `<option value="${q}" ${q === Math.floor(new Date().getMonth() / 3) + 1 ? "selected" : ""}>Q${q}</option>`).join("")}</select></label>
        <button class="btn btn-sm" id="cfQTpl" type="button">&#x2913; ${t("Download quarterly sheet")}</button></div></div>
    <form id="cfImp" class="form-grid">
      <label>${t("Company")} <select name="company_id">${companyOptions(cid)}</select></label>
      <label>${t("Year, if the sheet does not say")} <input name="year" type="number" value="${state.year}"></label>
      <label class="full">${t("Scenario name")} <input name="name" placeholder="${t("e.g. Q4 cash drive")}"></label>
      <label>${t("Count money in as")} <select name="certainty_in">${certOpts("planned")}</select></label>
      <label>${t("Count money out as")} <select name="certainty_out">${certOpts("committed")}</select></label>
      <span class="muted full" style="font-size:12px">${t("Used for a hand-kept sheet, and for any template row that leaves Certainty blank.")}</span>
      <label class="full">${t("Excel file")} <input type="file" name="file" accept=".xlsx,.xlsm" required></label>
    </form>
    <div class="form-actions">
      <button class="btn" id="cfCheck">${t("Check the file")}</button>
      <button class="btn btn-primary" id="cfGo" disabled>${t("Create the scenario")}</button></div>
    <div id="cfOut"></div>`, { title: t("Import a cashflow projection") });
  $("#cfTpl").onclick = () => {
    const f = $("#cfImp").elements;
    window.location = `/api/templates/oracle-plan?company_id=${f.company_id.value}&year=${f.year.value || state.year}`;
  };
  $("#cfQTpl").onclick = () => {
    const f = $("#cfImp").elements;
    window.location = `/api/templates/oracle-quarter?company_id=${f.company_id.value}&year=${f.year.value || state.year}&quarter=${$("#cfQ").value}`;
  };
  const send = preview => {
    const fd = new FormData($("#cfImp"));
    if (preview) fd.append("preview", "1");
    return api("/api/plan/import-cashflow", { method: "POST", body: fd });
  };
  const errs = list => `<p class="neg"><b>${t("Nothing was imported — fix these and try again:")}</b></p>
    <ul>${(list || []).map(x => `<li class="neg">${esc(x)}</li>`).join("")}</ul>`;
  $("#cfCheck").onclick = async () => {
    const out = $("#cfOut");
    out.innerHTML = `<p class="muted">${t("Reading the file…")}</p>`;
    try {
      const r = await send(true);
      if (!r.ok) { out.innerHTML = errs(r.errors); $("#cfGo").disabled = true; return; }
      out.innerHTML = cfPreviewHtml(r);
      $("#cfGo").disabled = false;
    } catch (e) { out.innerHTML = `<p class="neg">${esc(e.message)}</p>`; $("#cfGo").disabled = true; }
  };
  $("#cfGo").onclick = async () => {
    try {
      const r = await send(false);
      if (!r.ok) { $("#cfOut").innerHTML = errs(r.errors); return; }
      toast(`${t("Scenario created")}: ${r.name} · ${r.count} ${t("cash items")}`);
      closeModal();
      onDone(r.version_id);
    } catch (e) { toast(e.message, true); }
  };
}

function cfPreviewHtml(r) {
  const net = r.total_in - r.total_out;
  const acc = (r.by_account || []).slice(0, 12);
  return `<div class="mt"><b>${esc(r.sheet)}</b> · ${r.count} ${t("cash items")} · ${r.months.length} ${t("months")}
      (${esc(r.months.map(fmtYM).join(", "))})<br>
      ${t("Money in")} <b class="pos">${fmtRp(r.total_in)}</b> · ${t("Money out")} <b class="neg">${fmtRp(r.total_out)}</b>
      · ${t("Net")} <b class="${net >= 0 ? "pos" : "neg"}">${fmtRp(net)}</b>
      ${r.accounts ? `<br><span class="muted">${r.coded ? `${r.coded} ${t("row(s) book on their own KODE")}; ${t("the rest")}: ` : ""}${t("money in books to")} ${esc(r.accounts.in)} · ${t("money out to")} ${esc(r.accounts.out)}</span>`
        : `<br><span class="muted">${t("Every row carries its own account and project.")}</span>`}
      ${r.tagged ? `<br><span class="muted">${r.tagged} ${t("row(s) named a project or investment and are tagged to it")}</span>` : ""}</div>
    ${r.reconciled ? `<p class="pos" style="margin:6px 0 0">&#10003; ${t("The sheet's own weekly balances add up: every week's opening plus its rows equals the next week's opening.")}</p>`
      : (r.checks || []).length ? `<div class="warn mt"><span class="warn-ic">&#9888;</span><span>${t("The sheet does not add up week to week — it still imports, but check these:")}
        <ul style="margin:4px 0 0 16px">${r.checks.map(c => `<li>${esc(c)}</li>`).join("")}</ul></span></div>` : ""}
    ${acc.length ? `<h4 style="margin:12px 0 4px">${t("By account")}</h4>
      <div class="pf-scroll" style="max-height:24vh"><table class="tbl">
        <thead><tr><th>${t("Account")}</th><th>${t("Project")}</th><th class="num">${t("Rows")}</th>
          <th class="num">${t("Money in")}</th><th class="num">${t("Money out")}</th></tr></thead>
        <tbody>${acc.map(x => `<tr><td>${esc(x.code)} <span class="muted">${esc(x.name)}</span></td>
          <td>${x.project ? esc(x.project) : `<span class="muted">${t("company level")}</span>`}</td>
          <td class="num muted">${x.rows}</td>
          <td class="num ${x.in ? "pos" : "muted"}">${x.in ? fmt(x.in) : "—"}</td>
          <td class="num ${x.out ? "neg" : "muted"}">${x.out ? fmt(x.out) : "—"}</td></tr>`).join("")}</tbody></table></div>
      ${(r.by_account || []).length > acc.length ? `<p class="muted" style="font-size:12px">${t("and")} ${(r.by_account || []).length - acc.length} ${t("more accounts")}</p>` : ""}` : ""}
    <h4 style="margin:12px 0 4px">${t("By week")}</h4>
    <div class="pf-scroll" style="max-height:32vh"><table class="tbl">
      <thead><tr><th>${t("Week")}</th><th class="num">${t("Items")}</th><th class="num">${t("Money in")}</th>
        <th class="num">${t("Money out")}</th><th class="num">${t("Net")}</th></tr></thead>
      <tbody>${r.weeks.map(w => `<tr><td>${esc(w.label)}</td><td class="num muted">${w.items.length}</td>
        <td class="num ${w.in ? "pos" : "muted"}">${w.in ? fmt(w.in) : "—"}</td>
        <td class="num ${w.out ? "neg" : "muted"}">${w.out ? fmt(w.out) : "—"}</td>
        <td class="num">${fmt(w.in - w.out)}</td></tr>`).join("")}</tbody></table></div>
    ${(r.warnings || []).length ? `<ul class="muted mt" style="margin-left:18px;font-size:12.5px;line-height:1.6">
      ${r.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}`;
}

// Progress: what the investment promised, what is ticked off, and the money
// beside it. Weighted, because "pilot signed off" is not half of a rollout.
function invProgressCard(inv) {
  const p = inv.progress || {};
  const committed = inv.committed_amount || 0, paid = inv.invested || 0, outcome = inv.benefit || 0;
  const pct = p.pct == null ? 0 : p.pct;
  const today = new Date().toISOString().slice(0, 10);
  return `<div class="card" style="margin-top:14px;background:var(--panel)">
    <div class="page-head"><h3 style="margin:0">${t("Progress & outcome")}</h3>
      <div class="page-actions muted">${p.milestones
        ? `${p.done}/${p.milestones} ${t("milestones done")}` : t("no milestones yet")}</div></div>
    <div class="bar" style="height:12px"><span style="width:${Math.min(100, pct)}%;background:${pct >= 100 ? "#1f9d57" : "var(--accent)"}"></span></div>
    <div class="muted" style="font-size:12px;margin-top:6px">${p.pct == null
      ? t("Add the milestones this investment must hit — progress is measured against them, not against how much money has left.")
      : `<b>${pct}%</b> ${t("of the weighted plan is done")}`}</div>
    <div class="grid kpis mt">
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value">${fmtShortRp(committed)}</div>
        <div class="kpi-sub">${t("scheduled")} ${fmtShortRp(inv.commitments_total || 0)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Paid so far")}</div><div class="kpi-value">${fmtShortRp(paid)}</div>
        <div class="kpi-sub">${committed ? Math.round(100 * paid / committed) + "% " + t("of budget") : "—"}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Still to pay")}</div>
        <div class="kpi-value">${fmtShortRp(Math.max(0, committed - paid))}</div></div>
      <div class="kpi ${outcome >= paid && paid ? "green" : ""}"><div class="kpi-label">${t("Outcome")}</div>
        <div class="kpi-value">${fmtShortRp(outcome)}</div>
        <div class="kpi-sub">${paid ? Math.round(100 * outcome / paid) + "% " + t("of money spent") : t("nothing spent yet")}</div></div>
    </div>
    <table class="tbl mt"><thead><tr><th style="width:28px"></th><th>${t("Milestone")}</th><th>${t("Due")}</th>
      <th class="num">${t("Weight")}</th>${canWrite() ? "<th></th>" : ""}</tr></thead>
      <tbody>${(inv.milestones || []).map(m => `<tr>
        <td><input type="checkbox" data-ms="${m.id}" ${m.done_at ? "checked" : ""} ${canWrite() ? "" : "disabled"}></td>
        <td>${m.done_at ? `<s class="muted">${esc(m.title)}</s>` : esc(m.title)}</td>
        <td class="${!m.done_at && m.due_date && m.due_date < today ? "neg" : "muted"}">${m.due_date ? esc(fmtDate(m.due_date)) : "—"}${
          !m.done_at && m.due_date && m.due_date < today ? " · " + t("overdue")
          : m.done_at ? " · " + t("done") + " " + esc(fmtDate(m.done_at)) : ""}</td>
        <td class="num muted">${m.weight}</td>
        ${canWrite() ? `<td><button class="btn btn-sm btn-ghost" data-ms-del="${m.id}">&times;</button></td>` : ""}</tr>`).join("")
        || `<tr><td colspan="5" class="empty">${t("No milestones yet")}</td></tr>`}</tbody></table>
    ${canWrite() ? `<div class="filters mt">
      <input id="msTitle" placeholder="${t("Milestone — e.g. pilot signed off")}" style="flex:1;min-width:190px">
      <input id="msDue" type="date" title="${t("Due date")}">
      <input id="msWeight" type="number" min="0" step="0.5" value="1" style="width:84px" title="${t("Weight")}">
      <button class="btn btn-primary" id="msAdd">+ ${t("Add milestone")}</button></div>` : ""}</div>`;
}

function invWireMilestones(iid, reload) {
  $$("#modalRoot [data-ms]").forEach(cb => cb.onchange = async () => {
    try {
      await api(`/api/investments/${iid}/milestones/${cb.dataset.ms}`, {
        method: "PUT", json: { done: cb.checked } });
      reload();
    } catch (e) { toast(e.message, true); cb.checked = !cb.checked; }
  });
  $$("#modalRoot [data-ms-del]").forEach(b => b.onclick = async () => {
    if (!confirm(t("Remove this milestone?"))) return;
    try {
      await api(`/api/investments/${iid}/milestones/${b.dataset.msDel}`, { method: "DELETE" });
      reload();
    } catch (e) { toast(e.message, true); }
  });
  if ($("#msAdd")) $("#msAdd").onclick = async () => {
    const title = $("#msTitle").value.trim();
    if (!title) { toast(t("Give the milestone a name"), true); return; }
    try {
      await api(`/api/investments/${iid}/milestones`, { json: {
        title, due_date: $("#msDue").value, weight: parseFloat($("#msWeight").value) || 1 } });
      reload();
    } catch (e) { toast(e.message, true); }
  };
}

// A project funded as an investment is not ordinary project work: its payments
// are a commitment the Oracle already counts, so the project shows that same
// schedule instead of inviting a second, disagreeing one.
function invOnProjectCard(inv) {
  if (!inv) return "";
  const p = inv.progress || {};
  const rows = (inv.commitments || []).map(c => `<tr>
    <td>W${c.week} ${MONTH_NAMES[c.month - 1]} ${c.year}</td><td>${esc(c.note || "—")}</td>
    <td><span class="pill ${CERTAINTY_PILL[c.certainty] || "inactive"}">${esc(c.certainty)}</span></td>
    <td class="num">${fmt(c.amount)}</td></tr>`).join("");
  return `<div class="card" style="margin-bottom:12px;border-color:var(--accent)">
    <div class="page-head"><h3 style="margin:0"><span class="pill posted">${t("INVESTMENT")}</span> ${esc(inv.name)}</h3>
      <div class="page-actions"><button class="btn btn-sm" id="prjInvOpen" data-inv="${inv.id}">${t("Open in Investment Center")} &rarr;</button></div></div>
    <p class="muted" style="margin-top:-4px">${t("This project is funded as an investment. Its payments are planned in the Investment Center, and the Oracle already counts them as cash leaving on those weeks.")}</p>
    <div class="grid kpis">
      <div class="kpi"><div class="kpi-label">${t("Budget")}</div><div class="kpi-value">${fmtShortRp(inv.committed_amount || 0)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Paid so far")}</div><div class="kpi-value">${fmtShortRp(inv.invested || 0)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Outcome")}</div><div class="kpi-value">${fmtShortRp(inv.benefit || 0)}</div></div>
      <div class="kpi"><div class="kpi-label">${t("Progress")}</div>
        <div class="kpi-value">${p.pct == null ? "—" : p.pct + "%"}</div>
        <div class="kpi-sub">${p.milestones ? `${p.done}/${p.milestones} ${t("milestones done")}` : t("no milestones yet")}</div></div>
    </div>
    <h4 style="margin:12px 0 4px">${t("Cashflow payments")}</h4>
    <table class="tbl"><thead><tr><th>${t("Week")}</th><th>${t("What")}</th><th>${t("Certainty")}</th>
      <th class="num">${t("Amount")}</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="4" class="empty">${t("No payment schedule yet — set one in the Investment Center so the Oracle knows when this money leaves.")}</td></tr>`}
      ${inv.unscheduled ? `<tr class="total"><td colspan="3">${t("Committed but not scheduled")}</td>
        <td class="num neg">${fmt(inv.unscheduled)}</td></tr>` : ""}</tbody></table></div>`;
}

/* ------------------------------------------------------------ v1.10 additions */

const FONT_SIZES = [["small", "Small"], ["normal", "Normal"], ["large", "Large"], ["xlarge", "Extra large"]];

function currentFontSize() {
  try { return localStorage.getItem("erp.fontsize") || "normal"; } catch (e) { return "normal"; }
}

function applyFontSize(v) {
  document.documentElement.dataset.fontsize = v;
  try { localStorage.setItem("erp.fontsize", v); } catch (e) { /* private window */ }
}

// Project types = the sectors Project Details groups by and the Money Tracker
// flags. Edits save as they are made; a type still in use can be switched off
// but not deleted, so no project silently loses its sector.
async function settingsProjectTypes(body) {
  const types = await api("/api/project-types");
  const ro = canWrite() ? "" : "disabled";
  body.innerHTML = `<div class="card">
    <h3>${t("Project types")} <span class="muted" style="font-weight:500">· ${t("the sector each project belongs to")}</span></h3>
    <p class="muted" style="margin-top:-6px">${t("Project Details groups its projects by these, and the Money Tracker can flag a track with one. Changes save as you make them.")}</p>
    <table class="tbl ptype-tbl"><thead><tr><th style="width:60px">${t("Colour")}</th><th>${t("Name")}</th>
      <th class="num">${t("Projects")}</th><th class="num">${t("Tracks without a project")}</th><th>${t("In use")}</th><th style="width:150px"></th></tr></thead>
      <tbody>${types.map((x, i) => `<tr data-id="${x.id}">
        <td><input type="color" class="pt-color" value="${esc(x.color)}" ${ro}></td>
        <td><input class="pt-name" value="${esc(x.name)}" ${ro} style="min-width:220px"></td>
        <td class="num">${x.projects}</td><td class="num">${x.tracks}</td>
        <td><label class="chk"><input type="checkbox" class="pt-active" ${x.is_active ? "checked" : ""} ${ro}> ${t("active")}</label></td>
        <td style="white-space:nowrap">${canWrite() ? `<button class="btn btn-sm btn-ghost pt-up" ${i === 0 ? "disabled" : ""} title="${t("Move up")}">&uarr;</button>
          <button class="btn btn-sm btn-ghost pt-down" ${i === types.length - 1 ? "disabled" : ""} title="${t("Move down")}">&darr;</button>
          <button class="btn btn-sm btn-danger pt-del" ${x.projects || x.tracks ? `disabled title="${t("Still in use — switch it off instead")}"` : ""}>${t("Delete")}</button>` : ""}</td></tr>`).join("")
        || `<tr><td colspan="6" class="empty">${t("No project types yet.")}</td></tr>`}</tbody></table>
    ${canWrite() ? `<div class="filters mt"><input type="color" id="ptNewColor" value="#00a2b6">
      <input id="ptNewName" placeholder="${t("e.g. Infrastructure")}" style="min-width:240px">
      <button class="btn btn-primary" id="ptAdd">+ ${t("Add project type")}</button></div>` : ""}
  </div>`;
  const reload = () => settingsProjectTypes(body);
  const save = async (tr, extra = {}) => {
    const x = types.find(y => String(y.id) === tr.dataset.id);
    try {
      await api(`/api/project-types/${x.id}`, { method: "PUT", json: Object.assign({
        name: $(".pt-name", tr).value, color: $(".pt-color", tr).value,
        is_active: $(".pt-active", tr).checked, sort: x.sort }, extra) });
      toast(t("Saved"));
    } catch (e) { toast(e.message, true); reload(); }
  };
  $$("#sBody .ptype-tbl tbody tr[data-id]").forEach(tr => {
    $(".pt-name", tr).onchange = () => save(tr);
    $(".pt-color", tr).onchange = () => save(tr);
    $(".pt-active", tr).onchange = () => save(tr);
    const move = async dir => {
      const i = types.findIndex(y => String(y.id) === tr.dataset.id), j = i + dir;
      if (j < 0 || j >= types.length) return;
      const order = types.map(y => y.id);
      [order[i], order[j]] = [order[j], order[i]];
      try {
        for (let k = 0; k < order.length; k++) {
          const y = types.find(z => z.id === order[k]);
          if (y.sort !== k) await api(`/api/project-types/${y.id}`, { method: "PUT", json: { name: y.name, color: y.color, is_active: y.is_active, sort: k } });
        }
        reload();
      } catch (e) { toast(e.message, true); }
    };
    if ($(".pt-up", tr)) $(".pt-up", tr).onclick = () => move(-1);
    if ($(".pt-down", tr)) $(".pt-down", tr).onclick = () => move(1);
    if ($(".pt-del", tr)) $(".pt-del", tr).onclick = async () => {
      if (!confirm(t("Delete this project type?"))) return;
      try { await api(`/api/project-types/${tr.dataset.id}`, { method: "DELETE" }); toast(t("Deleted")); reload(); }
      catch (e) { toast(e.message, true); }
    };
  });
  if ($("#ptAdd")) $("#ptAdd").onclick = async () => {
    try {
      await api("/api/project-types", { json: { name: $("#ptNewName").value, color: $("#ptNewColor").value } });
      toast(t("Project type added")); reload();
    } catch (e) { toast(e.message, true); }
  };
}

async function settingsDisplay(body) {
  const draw = () => {
    const cur = currentFontSize();
    body.innerHTML = `<div class="card"><h3>${t("Reading size")}</h3>
      <p class="muted" style="margin-top:-6px">${t("Everything scales together — text, tables and charts — so columns keep lining up. Saved on this device, for every database you open.")}</p>
      <div class="seg-group" id="fsPick">${FONT_SIZES.map(([k, l]) =>
        `<button class="seg ${cur === k ? "active" : ""}" data-fs="${k}">${t(l)}</button>`).join("")}</div>
      <div class="card mt" style="background:var(--panel)">
        <div class="kpi-label">${t("Sample")}</div>
        <div style="font-size:20px;font-weight:700">Rp 1.234.567.890</div>
        <p class="muted" style="margin:4px 0 0">${t("This is how the app reads at this size.")}</p>
      </div></div>`;
    $$("#fsPick .seg").forEach(btn => btn.onclick = () => { applyFontSize(btn.dataset.fs); draw(); });
  };
  draw();
}

// Contract value, what it cost to deliver, and what is left - the shape finance
// already keeps by hand. COGS here is EVERY cost account tagged to the project
// (5000 and 6000 alike), which is the same figure the project screen shows:
// counting only the 5000 family reported no cost at all on a real ledger.
function phContractTable(rows, types) {
  // (v1.12b) synced with Project Details: the same projects (every one in the
  // scope, figures or not), the same sectors, and the contract value exactly as
  // set on the project - no stand-in from the revenue budget
  const val = r => r.contract_value || 0;
  const list = rows.slice().sort((x, y) => (val(y) - val(x)) || ((y.revenue || 0) - (x.revenue || 0)) || String(x.code).localeCompare(String(y.code)));
  const totals = {};
  list.forEach(r => Object.values(r.cost_by || {}).forEach(a => {
    totals[a.code] = { code: a.code, name: a.name, amount: (totals[a.code] || { amount: 0 }).amount + a.amount };
  }));
  // the four biggest cost accounts get a column each; the rest is "Other COGS"
  const cols = Object.values(totals).sort((x, y) => y.amount - x.amount).slice(0, 4);
  const cogsOf = (r, code) => ((r.cost_by || {})[code] || {}).amount || 0;
  const other = r => round2((r.expense || 0) - cols.reduce((a, c) => a + cogsOf(r, c.code), 0));
  const anyOther = list.some(r => Math.abs(other(r)) > 0.5);
  const span = 8 + cols.length + (anyOther ? 1 : 0);
  const cell = (v, cls) => `<td class="num ${cls || ""}">${v ? fmt(v) : "—"}</td>`;
  const nct = (rev, gp) => rev ? Math.round(1000 * gp / rev) / 10 : null;
  const sumLine = (rs, label, cls) => {
    const sum = f => round2(rs.reduce((a, r) => a + (f(r) || 0), 0));
    const rev = sum(r => r.revenue), cogs = sum(r => r.expense), gp = round2(rev - cogs), n = nct(rev, gp);
    return `<tr class="${cls}"><td></td><td>${label}</td><td></td>
      <td class="num contract">${fmt(sum(val))}</td><td class="num">${fmt(rev)}</td>
      ${cols.map(c => `<td class="num cogs">${fmt(sum(r => cogsOf(r, c.code)))}</td>`).join("")}
      ${anyOther ? `<td class="num cogs">${fmt(sum(other))}</td>` : ""}
      <td class="num cogs">${fmt(cogs)}</td>
      <td class="num ${gp >= 0 ? "pos" : "neg"}"><b>${fmt(gp)}</b></td>
      <td class="num ${n != null && n < 0 ? "neg" : ""}">${n == null ? "—" : n + "%"}</td></tr>`;
  };
  let i = 0;
  const groups = phSectorGroups(list, types);
  const body = groups.map(g => phSecRow(g, span, (() => { const d = g.list.filter(r => r.status === "completed").length; return d ? ` <span class="muted">· ${d} ${t("done")}</span>` : ""; })()) + g.list.map(r => {
    const contract = val(r), gp = round2((r.revenue || 0) - (r.expense || 0)), n = nct(r.revenue, gp);
    return `<tr><td class="muted">${++i}</td>
      <td><b>${esc(r.code)}</b> ${esc(r.name)}${r.status === "completed" ? ` <span class="pill posted" style="font-size:9.5px">${t("DONE")}</span>` : ""}</td>
      <td>${esc(r.company || "")}</td>
      ${cell(contract, "contract")}${cell(r.revenue)}
      ${cols.map(c => cell(cogsOf(r, c.code), "cogs")).join("")}
      ${anyOther ? cell(other(r), "cogs") : ""}
      ${cell(r.expense, "cogs")}
      <td class="num ${gp >= 0 ? "pos" : "neg"}"><b>${fmt(gp)}</b></td>
      <td class="num ${n != null && n < 0 ? "neg" : ""}">${n == null ? "—" : n + "%"}</td></tr>`;
  }).join("") + (groups.length > 1 ? sumLine(g.list, `${t("Subtotal")} ${esc(g.name)}`, "ph-sub") : "")).join("");
  return `<div class="card"><h3>${t("Contract value · COGS · Gross profit")}
      <span class="muted" style="font-weight:500;font-size:13px">· ${t("per project, by sector")} · IDR ${state.year}</span></h3>
    <p class="muted" style="margin-top:-6px">${t("Synced with Project Details: the same projects, sectors and contract values (set on the project; blank shows —), and the same revenue and cost per project as its own screen. COGS is every cost account tagged to the project — the 5000 and 6000 families alike. Gross profit is realized revenue less that cost.")} ${t("NCT = gross profit over realized revenue.")}</p>
    <div class="ph-gp-scroll ph-fit"><table class="tbl">
      <thead><tr><th style="width:26px">#</th><th>${t("Project")}</th><th>Co.</th>
        <th class="num contract">${t("Contract value")}</th><th class="num">${t("Revenue realized")}</th>
        ${cols.map(c => `<th class="num cogs" title="${esc(c.code + " " + c.name)}">${esc(c.code)}</th>`).join("")}
        ${anyOther ? `<th class="num cogs">${t("Other COGS")}</th>` : ""}
        <th class="num cogs">${t("COGS total")}</th><th class="num">${t("Gross profit")}</th>
        <th class="num" title="${t("NCT = gross profit over realized revenue.")}">NCT</th></tr></thead>
      <tbody>${body || `<tr><td colspan="${span}" class="empty">${t("No contract value, revenue or COGS on any project yet.")}</td></tr>`}
      ${list.length ? sumLine(list, t("TOTAL"), "total") : ""}</tbody></table></div>
    ${list.some(r => !r.contract_value) ? `<p class="muted" style="font-size:12px">— ${t("no contract value yet: set it in Project Details → Edit project")}</p>` : ""}</div>`;
}
