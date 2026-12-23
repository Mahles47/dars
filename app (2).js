/* app.js — دَرس: مكتبة كتب، توليد دروس، مذاكرة، مراجعة، تقدم. */

import {
  openPdf, buildContents, extractPages, callModel, parseJsonLoose, normalizePack, mergePacks,
  readContents, suggestLessons, detectLang, listModels, pickModel, imageTokens, textTokens,
  costOf, PRICES, MODEL_ORDER
} from "./engine.js";
import * as DB from "./db.js";
import { buildPackHtml } from "./pack.js";

const $ = (id) => document.getElementById(id);
const LS = { key: "dars.key", model: "dars.model", chunk: "dars.chunk", quality: "dars.quality", usage: "dars.usage" };
const TABS = ["library", "lesson", "review", "progress", "settings"];
migrateSettings();
const TIMEOUT_MS = (() => {
  const q = parseInt(new URLSearchParams(location.search).get("timeout") || "", 10);
  return Number.isFinite(q) && q >= 1000 ? q : 120000;
})();
const VIEWS = { library: "view-library", book: "view-book", lesson: "view-lesson", review: "view-review", progress: "view-progress", settings: "view-settings", generate: "view-generate" };

const S = {
  key: localStorage.getItem(LS.key) || "",
  model: localStorage.getItem(LS.model) || "",
  chunk: parseInt(localStorage.getItem(LS.chunk) || "6", 10),
  quality: parseInt(localStorage.getItem(LS.quality) || "1100", 10),
  diag: [],
  lastGen: null,
  level: "متوسط",
  models: [],
  books: [],
  book: null,
  lesson: null,
  cards: new Map(),
  lessonsCache: new Map(),
  running: false,
  abort: null,
  tokens: { in: 0, out: 0 },
  tab: "library",
  fontCss: ""
};

/* ---------------- helpers ---------------- */

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (n) => new Intl.NumberFormat("en-US").format(Math.round(n || 0));
const pct = (r, t) => (t ? Math.round((r / t) * 100) : 0);
const qWord = (n) => (n === 1 ? "سؤال" : n === 2 ? "سؤالين" : n >= 3 && n <= 10 ? "أسئلة" : "سؤال");
const arDate = (ts) => new Date(ts).toLocaleDateString("ar-EG", { day: "numeric", month: "short" });

let toastT = null;
function toast(msg, ms = 2600) {
  const t = $("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.hidden = true; }, ms);
}

function setHint(el, text, kind) {
  if (!el) return;
  el.textContent = text || "";
  el.className = "hint" + (kind ? " " + kind : "");
}

function showView(name) {
  for (const k of Object.values(VIEWS)) $(k).hidden = k !== VIEWS[name];
  if (VIEWS[name]) $(VIEWS[name]).classList.add("is-live");
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

async function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("is-on", b.dataset.tab === tab));
  if (tab === "library") { await renderLibrary(); showView(S.book ? "book" : "library"); return; }
  if (tab === "lesson") { renderLessonTab(); showView("lesson"); return; }
  if (tab === "review") { await renderReviewHome(); showView("review"); return; }
  if (tab === "progress") { await renderProgress(); showView("progress"); return; }
  if (tab === "settings") { renderSettings(); showView("settings"); return; }
}

function sheet(html, { onOpen } = {}) {
  const el = $("sheet");
  el.innerHTML = `<div class="sheet-grab"></div>${html}`;
  $("sheetBack").hidden = false;
  el.hidden = false;
  el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeSheet));
  if (onOpen) onOpen(el);
}
function closeSheet() { $("sheetBack").hidden = true; $("sheet").hidden = true; }

/* ---------------- settings ---------------- */

function migrateSettings() {
  // first run after the speed fix: drop the old heavy defaults (10 pages / 1500px)
  if (!localStorage.getItem("dars.settingsV2")) {
    if (localStorage.getItem(LS.chunk) === "10") localStorage.setItem(LS.chunk, "6");
    if (localStorage.getItem(LS.quality) === "1500") localStorage.setItem(LS.quality, "1100");
    localStorage.setItem("dars.settingsV2", "1");
  }
}

function diag(rec) {
  const row = { t: new Date().toLocaleTimeString("ar-EG"), ...rec };
  S.diag.push(row);
  if (S.diag.length > 40) S.diag.shift();
  try { console.log("[dars]", row); } catch (_) { /* ignore */ }
  const out = $("diagOut");
  if (out) {
    out.textContent = S.diag.map((d) => `${d.t} · ${d.model || ""} · ${d.bytes ? Math.round(d.bytes / 1024) + "KB" : ""} · ${d.images || 0}img · ${d.status || d.code || ""} · ${d.ms || 0}ms${d.message ? " · " + String(d.message).slice(0, 160) : ""}`).join("\n");
    $("diagFold").hidden = false;
  }
}

function saveSetting(k, v) { if (v === "" || v == null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); }

function usageTotals() { try { return JSON.parse(localStorage.getItem(LS.usage) || "{}"); } catch (_) { return {}; } }
function addUsage(input, output) {
  const u = usageTotals();
  u.input = (u.input || 0) + (input || 0);
  u.output = (u.output || 0) + (output || 0);
  u.runs = (u.runs || 0) + 1;
  localStorage.setItem(LS.usage, JSON.stringify(u));
}

function modelOptions() {
  const list = S.models.length ? S.models.slice() : MODEL_ORDER.slice();
  const ordered = [...MODEL_ORDER.filter((m) => list.includes(m)), ...list.filter((m) => !MODEL_ORDER.includes(m)).sort()];
  return ordered.map((m) => `<option value="${m}">${m}</option>`).join("");
}

function renderKey() {
  const has = !!S.key;
  $("keySaved").hidden = !has;
  $("keyBox").hidden = has;
  $("keyChip").textContent = has ? "متصل" : "مش متظبط";
  if (has) $("keyMask").textContent = `${S.key.slice(0, 6)}…${S.key.slice(-4)} · محفوظ على الجهاز بس`;
}

async function saveKey(raw) {
  const key = String(raw || "").trim();
  if (!key) return setHint($("keyStatus"), "اكتب المفتاح الأول.", "err");
  if (key.length < 20) return setHint($("keyStatus"), "المفتاح شكله ناقص — عادةً بيبدأ بـ AIza.", "err");
  setHint($("keyStatus"), "بنتأكد من المفتاح…");
  $("btnSaveKey").disabled = true;
  try {
    const models = await listModels(key);
    if (!models.length) throw new Error("مفيش موديلات متاحة للمفتاح ده.");
    S.key = key; S.models = models;
    saveSetting(LS.key, key);
    if (!S.model || !models.includes(S.model)) { S.model = pickModel(models); saveSetting(LS.model, S.model); }
    setHint($("keyStatus"), `المفتاح شغال · الموديل: ${S.model}`, "ok");
    renderKey();
    renderSettings();
  } catch (e) {
    const msg = /fetch|network|Failed/i.test(e.message || "") ? "مفيش اتصال بجوجل. اتأكد من الإنترنت وجرّب تاني." : (e.message || "المفتاح مش شغال.");
    setHint($("keyStatus"), msg, "err");
  } finally { $("btnSaveKey").disabled = false; }
}

function renderSettings() {
  renderKey();
  $("modelSelect").innerHTML = S.models.length || S.model ? modelOptions() : `<option value="">بيتحدد بعد ما تحط المفتاح</option>`;
  $("modelSelect").value = S.model || "";
  $("modelHint").textContent = S.models.length ? `${S.models.length} موديل متاح لمفتاحك` : "بيتحدد تلقائي حسب مفتاحك";
  $("chunkSelect").value = String(S.chunk);
  $("qualitySelect").value = String(S.quality);
  const u = usageTotals();
  $("usageLine").textContent = u.runs
    ? `على الجهاز ده: ${u.runs} طلب · ${fmt(u.input)} توكن إدخال · ${fmt(u.output)} توكن إخراج.`
    : "لسه مفيش استخدام محسوب على الجهاز ده.";
  DB.usage().then(({ used, quota }) => {
    $("storageLine").textContent = used
      ? `مساحة مستخدمة: ${(used / 1048576).toFixed(1)} ميجا${quota ? ` من ${(quota / 1048576).toFixed(0)} ميجا` : ""}.`
      : "";
  });
}

/* ---------------- library ---------------- */

async function refreshBooks() {
  S.books = await DB.listBooks();
  const cards = await DB.allCards();
  S.cards = new Map(cards.map((c) => [c.id, c]));
}

async function renderLibrary() {
  await refreshBooks();
  const list = $("libraryList");
  const empty = $("libraryEmpty");
  if (!S.books.length) { list.innerHTML = ""; empty.hidden = false; return; }
  empty.hidden = true;
  const lessons = await DB.listLessons();
  list.innerHTML = S.books.map((b) => {
    const bl = lessons.filter((l) => l.bookId === b.id);
    const total = (b.lessons || []).length || bl.length;
    const ready = bl.filter((l) => l.questions && l.questions.length).length;
    const p = total ? pct(ready, total) : 0;
    const letter = (b.name || "؟").trim().charAt(0);
    return `<button class="book-tile" type="button" data-book="${b.id}">
      <span class="book-spine">${esc(letter)}</span>
      <span class="book-info">
        <b>${esc(b.name)}</b>
        <small>${b.numPages} صفحة · ${b.lang === "en" ? "إنجليزي" : "عربي"} · ${total} درس</small>
        <span class="bar"><i style="width:${p}%"></i></span>
      </span>
      <span class="book-prog"><b>${ready}/${total}</b><small>جاهز</small></span>
    </button>`;
  }).join("");
  list.querySelectorAll("[data-book]").forEach((el) => el.addEventListener("click", () => openBook(el.dataset.book)));
}

async function openBook(id) {
  const book = await DB.getBook(id);
  if (!book) return;
  S.book = book;
  await DB.touchBook(id);
  S.lessonsCache.clear();
  await renderBook();
  showView("book");
}

async function renderBook() {
  const b = S.book;
  if (!b) { showView("library"); return; }
  $("bookTitle").textContent = b.name;
  const lessons = await DB.listLessons(b.id);
  lessons.forEach((l) => S.lessonsCache.set(l.id, l));
  const split = (b.lessons && b.lessons.length) ? b.lessons : lessons.map((l) => ({ title: l.title, from: l.from, to: l.to }));
  const langLabel = b.lang === "en" ? "إنجليزي" : "عربي";
  $("bookMeta").textContent = `${b.numPages} صفحة · ${langLabel} · ${split.length} درس · ${lessons.length} جاهز`;

  $("lessonList").innerHTML = split.map((s, i) => {
    const gen = lessons.find((l) => l.index === i) || null;
    const sameRange = gen && gen.from === s.from && gen.to === s.to;
    const ready = gen && gen.questions && gen.questions.length && sameRange;
    const stale = gen && !sameRange;
    const cards = ready ? gen.questions.map((q) => S.cards.get(`${gen.id}:${q.id}`)).filter(Boolean) : [];
    const seen = cards.filter((c) => c.seen).length;
    const acc = ready ? pct(cards.reduce((a, c) => a + c.right, 0), cards.reduce((a, c) => a + c.right + c.wrong, 0)) : 0;
    const state = ready
      ? (gen.partial ? `ناقص ${gen.missing.map((m) => (m[0] === m[1] ? m[0] : m[0] + "–" + m[1])).join("، ")}` : (seen === cards.length && cards.length ? `${acc}% · خلصت` : `${seen}/${cards.length} اتذاكر`))
      : (stale ? "اتغير — ولّد تاني" : "لسه");
    return `<button class="lesson-row ${ready ? "ready" : ""} ${ready && seen === cards.length && cards.length ? "done" : ""}" type="button" data-lesson="${i}">
      <span class="l-num">${String(i + 1).padStart(2, "0")}</span>
      <span class="l-body">
        <b>${esc(s.title)}</b>
        <small>من ${s.from} إلى ${s.to}</small>
      </span>
      <span class="l-state">${state}</span>
    </button>`;
  }).join("");

  $("lessonList").querySelectorAll("[data-lesson]").forEach((el) => {
    el.addEventListener("click", () => onLessonTap(parseInt(el.dataset.lesson, 10)));
  });
}

async function onLessonTap(index) {
  const b = S.book;
  const split = b.lessons || [];
  const def = split[index];
  if (!def) return;
  const lessons = await DB.listLessons(b.id);
  const gen = lessons.find((l) => l.index === index);
  if (gen && gen.questions && gen.questions.length && gen.from === def.from && gen.to === def.to) {
    return openLesson(gen.id);
  }
  lessonSheet(def, index);
}

function lessonSheet(def, index) {
  const pages = def.to - def.from + 1;
  const chunks = Math.ceil(pages / Math.max(2, S.chunk));
  sheet(`
    <h2>${esc(def.title)}</h2>
    <p class="muted">صفحات ${def.from}–${def.to} · ${pages} صفحة · ${chunks} طلب للموديل</p>
    <div class="levels" id="levelPick">
      <button class="level" data-level="بسيط" type="button"><b>بسيط</b><small>كلام سهل ومباشر</small></button>
      <button class="level is-on" data-level="متوسط" type="button"><b>متوسط</b><small>شرح مدرسي منظم</small></button>
      <button class="level" data-level="متقدم" type="button"><b>متقدم</b><small>تفاصيل وربط بين الأفكار</small></button>
    </div>
    <div class="estimate" id="estBox">${S.key ? "التكلفة بتتحسب بعد التوليد من رد الموديل." : "محتاج تحط مفتاحك الأول من الإعدادات."}</div>
    <button class="btn primary wide" id="btnGen" type="button" ${S.key ? "" : "disabled"}>ابدأ التوليد</button>
    <p class="hint" id="genHint"></p>
  `, {
    onOpen(el) {
      el.querySelectorAll("#levelPick .level").forEach((btn) => btn.addEventListener("click", () => {
        el.querySelectorAll("#levelPick .level").forEach((x) => x.classList.remove("is-on"));
        btn.classList.add("is-on");
        S.level = btn.dataset.level;
      }));
      el.querySelector("#btnGen").addEventListener("click", () => { closeSheet(); generateLesson(def, index); });
    }
  });
}

/* ---------------- add book ---------------- */

function pickBook() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "application/pdf,.pdf";
  input.addEventListener("change", () => { if (input.files[0]) addBook(input.files[0]); });
  input.click();
}

async function addBook(file) {
  if (!S.key) { toast("حط مفتاحك الأول من الإعدادات."); setTab("settings"); return; }
  showView("library");
  const banner = document.createElement("div");
  banner.className = "card";
  banner.innerHTML = `<h2>بنجهز الكتاب</h2><p class="hint" id="addHint">بيفتح الملف…</p>`;
  $("libraryList").prepend(banner);
  const hint = () => $("addHint");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await openPdf(bytes.slice().buffer);
    const numPages = doc.numPages;
    hint().textContent = `الكتاب ${numPages} صفحة. بدور على الفهرس…`;

    let lang = "ar";
    try {
      const samplePages = [1, Math.min(3, numPages), Math.min(10, numPages)];
      let sample = "";
      for (const n of samplePages) {
        const r = await (async () => {
          const p = await doc.getPage(n);
          const tc = await p.getTextContent();
          return tc.items.map((i) => i.str || "").join(" ");
        })();
        sample += " " + r;
      }
      lang = detectLang(sample);
    } catch (_) { /* default ar */ }

    let toc = [];
    try {
      const c = await buildContents(doc);
      toc = c.items || [];
      if (!toc.length) {
        hint().textContent = "مفيش فهرس نصي — بقرا أول صفحات الكتاب بالموديل…";
        const upto = Math.min(numPages, 6);
        const { parts } = await extractPages(doc, 1, upto, { widthPx: Math.min(S.quality, 1500) });
        const model = S.model || pickModel(S.models);
        const res = await readContents({ key: S.key, model, parts });
        toc = res.items || [];
        addUsage(res.usage.promptTokenCount || 0, (res.usage.candidatesTokenCount || 0) + (res.usage.thoughtsTokenCount || 0));
      }
    } catch (e) {
      toast(e.message || "مقدرتش أقرا الفهرس، هقسم الكتاب بصفحات متساوية.");
    }

    hint().textContent = "بجهز تقسيم الدروس…";
    const lessons = suggestLessons(toc, numPages, 12);
    const name = file.name.replace(/\.pdf$/i, "");
    const book = await DB.addBook({ name, blob: new Blob([bytes], { type: "application/pdf" }), numPages, lang, toc, lessons });
    await refreshBooks();
    await openBook(book.id);
    toast(lang === "en" ? "الكتاب إنجليزي — الشرح هيكون بالمصري." : "الكتاب اتضاف.");
  } catch (e) {
    banner.innerHTML = `<h2>مقدرتش أضيف الكتاب</h2><p class="hint err">${esc(e.message || "حصل خطأ.")}</p>`;
  }
}

/* ---------------- split editor ---------------- */

function editSplit() {
  const b = S.book;
  const rows = (b.lessons || []).map((l) => ({ ...l }));
  const paint = () => {
    $("splitList").innerHTML = rows.map((l, i) => `
      <div class="split-row" data-i="${i}">
        <input class="num" type="number" min="1" max="${b.numPages}" value="${l.from}" data-f="from">
        <input class="num" type="number" min="1" max="${b.numPages}" value="${l.to}" data-f="to">
        <input type="text" value="${esc(l.title)}" data-f="title">
        <button class="x" type="button" data-del="${i}" aria-label="حذف">×</button>
      </div>`).join("");
    $("splitList").querySelectorAll("[data-f]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = parseInt(inp.closest("[data-i]").dataset.i, 10);
        const f = inp.dataset.f;
        rows[i][f] = f === "title" ? inp.value : parseInt(inp.value || "1", 10);
      });
    });
    $("splitList").querySelectorAll("[data-del]").forEach((btn) => {
      btn.addEventListener("click", () => { rows.splice(parseInt(btn.dataset.del, 10), 1); paint(); });
    });
  };
  sheet(`
    <h2>تعديل التقسيم</h2>
    <p class="muted">عدّل بداية ونهاية كل درس، أو احذف درس. التعديل بيأثر على الدروس اللي لسه ما اتولدتش.</p>
    <div id="splitList"></div>
    <div class="row tight"><button class="btn small" id="btnAddSplit" type="button">+ درس</button></div>
    <button class="btn primary wide" id="btnSaveSplit" type="button">حفظ</button>
  `, {
    onOpen(el) {
      paint();
      el.querySelector("#btnAddSplit").addEventListener("click", () => {
        const last = rows[rows.length - 1];
        const from = last ? Math.min(b.numPages, last.to + 1) : 1;
        rows.push({ title: `صفحات ${from}–${Math.min(b.numPages, from + 9)}`, from, to: Math.min(b.numPages, from + 9) });
        paint();
      });
      el.querySelector("#btnSaveSplit").addEventListener("click", async () => {
        const clean = rows
          .filter((r) => r.from >= 1 && r.to >= r.from && r.to <= b.numPages)
          .map((r) => ({ title: r.title || `صفحات ${r.from}–${r.to}`, from: r.from, to: r.to }));
        if (!clean.length) return toast("التقسيم مش صالح.");
        b.lessons = clean;
        await DB.saveBook({ id: b.id, lessons: clean });
        closeSheet();
        await renderBook();
        toast("التقسيم اتحفظ.");
      });
    }
  });
}

function customLesson() {
  const b = S.book;
  sheet(`
    <h2>درس مخصص</h2>
    <p class="muted">حدد نطاق صفحات واعمله درس لوحده.</p>
    <div class="two">
      <label class="field"><span>من صفحة</span><input id="cFrom" type="number" min="1" max="${b.numPages}" value="1"></label>
      <label class="field"><span>لصفحة</span><input id="cTo" type="number" min="1" max="${b.numPages}" value="${Math.min(b.numPages, 10)}"></label>
    </div>
    <label class="field"><span>اسم الدرس (اختياري)</span><input id="cTitle" type="text" placeholder="مثلاً: مراجعة الفصل الأول"></label>
    <button class="btn primary wide" id="btnCustom" type="button">التالي</button>
  `, {
    onOpen(el) {
      el.querySelector("#btnCustom").addEventListener("click", async () => {
        const from = parseInt(el.querySelector("#cFrom").value || "1", 10);
        const to = parseInt(el.querySelector("#cTo").value || "1", 10);
        if (!(from >= 1 && to >= from && to <= b.numPages)) return toast("نطاق الصفحات مش صح.");
        const title = el.querySelector("#cTitle").value.trim() || `صفحات ${from}–${to}`;
        const lessons = b.lessons || [];
        lessons.push({ title, from, to, custom: true });
        b.lessons = lessons;
        await DB.saveBook({ id: b.id, lessons });
        closeSheet();
        await renderBook();
        lessonSheet({ title, from, to }, lessons.length - 1);
      });
    }
  });
}

/* ---------------- generation ---------------- */

function stepAdd(label, note) {
  const el = document.createElement("div");
  el.className = "step";
  el.innerHTML = `<span class="dot"></span><span class="step-body">${esc(label)}${note ? `<span class="step-note">${esc(note)}</span>` : ""}</span>`;
  $("steps").appendChild(el);
  el.scrollIntoView({ block: "nearest" });
  return el;
}
function stepState(el, kind, note) {
  el.classList.remove("is-on", "is-done", "is-bad");
  if (kind) el.classList.add("is-" + kind);
  if (note != null) {
    let n = el.querySelector(".step-note");
    if (!n) { n = document.createElement("span"); n.className = "step-note"; el.querySelector(".step-body").appendChild(n); }
    n.textContent = note;
  }
}

function showGenError({ message, detail, canRetry, canKeep, onRetry, onKeep }) {
  const box = $("genError");
  box.innerHTML = `
    <div class="gen-err">
      <b>الجيل وقف</b>
      <p>${esc(message)}</p>
      ${detail ? `<p class="muted small">${esc(detail)}</p>` : ""}
      <div class="row wrap tight">
        ${canRetry ? `<button class="btn small primary" id="btnRetry" type="button">إعادة المحاولة</button>` : ""}
        ${canKeep ? `<button class="btn small" id="btnKeep" type="button">احفظ الجزء اللي خلص</button>` : ""}
      </div>
    </div>`;
  if (canRetry) $("btnRetry").addEventListener("click", onRetry);
  if (canKeep) $("btnKeep").addEventListener("click", onKeep);
}

async function generateLesson(def, index, opts = {}) {
  const b = S.book;
  if (!b || S.running) return;
  if (!S.key) { setTab("settings"); return; }
  S.running = true;
  S.abort = new AbortController();
  S.tokens = { in: 0, out: 0 };
  S.diag = [];
  $("steps").innerHTML = "";
  $("genError").innerHTML = "";
  $("diagFold").hidden = true;
  $("progressFill").style.width = "0%";
  setHint($("progressHint"), "");
  $("progressTitle").textContent = `بنجهز: ${def.title}`;
  showView("generate");

  const from = def.from, to = def.to, level = S.level;
  const ranges = opts.missing && opts.missing.length ? opts.missing : [[from, to]];
  const chunkSize = Math.max(2, S.chunk);
  const chunks = [];
  for (const [a, b2] of ranges) for (let s2 = a; s2 <= b2; s2 += chunkSize) chunks.push([s2, Math.min(b2, s2 + chunkSize - 1)]);

  const doc = await openPdf(await b.blob.arrayBuffer());
  const totalPages = ranges.reduce((n, [a, b2]) => n + (b2 - a + 1), 0);
  const s1 = stepAdd("قراءة الصفحات من الملف", `${totalPages} صفحة`);
  stepState(s1, "on");
  let extractedParts = [];
  let failedLocal = [];
  try {
    let done = 0;
    for (const [a, b2] of ranges) {
      const r = await extractPages(doc, a, b2, {
        widthPx: S.quality,
        onPage: (n, mode) => {
          done++;
          $("progressFill").style.width = `${Math.round((done / totalPages) * 22)}%`;
          stepState(s1, "on", `صفحة ${n} — ${mode === "text" ? "نص" : mode === "image" ? "صورة" : "مقروءتش"}`);
        }
      });
      extractedParts.push(...r.parts);
      failedLocal.push(...r.unreadable);
    }
  } catch (e) {
    stepState(s1, "bad", "القراءة وقفت");
    setHint($("progressHint"), e.message || "مقدرتش أقرا الصفحات.", "err");
    S.running = false;
    return;
  }
  stepState(s1, "done", `${extractedParts.length} صفحة اتقرأت`);
  $("progressFill").style.width = "22%";

  const perChunk = chunks.map(([a, b2]) => extractedParts.filter((p) => p.page >= a && p.page <= b2));
  const results = [];
  const failedChunks = [];
  const chunkSteps = chunks.map(([a, b2], i) => stepAdd(`إرسال الجزء ${i + 1} من ${chunks.length}`, `صفحات ${a}–${b2}`));
  const s3 = stepAdd("دمج الأجزاء", "");
  const s4 = stepAdd("تجهيز الدرس", "");

  let model = S.model || pickModel(S.models);
  let fatal = null;

  for (let i = 0; i < chunks.length; i++) {
    if (!S.running) return;
    const el = chunkSteps[i];
    const [a, b2] = chunks[i];
    const parts = perChunk[i];
    if (!parts.length) { stepState(el, "done", "مفيش صفحات مقروءة هنا"); continue; }

    let secs = 0;
    stepState(el, "on", "بنستنى رد الموديل… 0 ث");
    const ticker = setInterval(() => {
      secs += 1;
      stepState(el, "on", `بنستنى رد الموديل… ${secs} ث`);
    }, 1000);
    $("progressHint").textContent = `الجزء ${i + 1} من ${chunks.length} — لو عدّى دقيقتين من غير رد هقف وأقولك.`;

    let done = false, tries = 0;
    while (!done && tries < 2) {
      tries++;
      try {
        const { text, usage } = await callModel({
          key: S.key, model, parts, level, from: a, to: b2,
          partIndex: i + 1, partCount: chunks.length, lang: b.lang,
          signal: S.abort.signal, timeoutMs: TIMEOUT_MS, onDiag: diag
        });
        S.tokens.in += usage.promptTokenCount || 0;
        S.tokens.out += (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0);
        const raw = parseJsonLoose(text);
        if (!raw) throw new Error("الرد مش JSON صالح");
        results.push(normalizePack(raw, { from: a, to: b2, lang: b.lang }));
        done = true;
        clearInterval(ticker);
        stepState(el, "done", `خلص في ${secs} ث · ${fmt(usage.promptTokenCount || 0)} توكن إدخال`);
        $("progressFill").style.width = `${22 + Math.round(((i + 1) / chunks.length) * 66)}%`;
      } catch (e) {
        if (e.name === "AbortError" || !S.running) { clearInterval(ticker); stepState(el, "bad", "اتلغى"); S.running = false; return; }
        diag({ model, code: e.code || "ERR", message: e.message });
        if (e.code === "NO_MODEL" || e.code === "NO_ACCESS") {
          const next = MODEL_ORDER.find((m) => m !== model && (S.models.length ? S.models.includes(m) : true));
          if (next) {
            model = next; S.model = next; saveSetting(LS.model, next);
            stepState(el, "on", `الموديل ده مش متاح لمفتاحك — بنجرب ${next}…`);
            tries--;
            continue;
          }
        }
        if (tries < 2 && !["BAD_KEY", "QUOTA", "REFUSED", "MAX_TOKENS", "TOO_BIG", "TIMEOUT"].includes(e.code)) {
          stepState(el, "on", "بنعيد المحاولة…");
          continue;
        }
        clearInterval(ticker);
        stepState(el, "bad", e.code === "TIMEOUT" ? "مفيش رد في دقيقتين" : "وقفت");
        failedChunks.push([a, b2]);
        fatal = e;
        break;
      }
    }
    if (!done && fatal) break;
  }

  if (fatal) {
    S.running = false;
    $("progressHint").className = "hint err";
    $("progressHint").textContent = fatal.message || "حصل خطأ.";
    const keep = results.length > 0;
    showGenError({
      message: fatal.message || "حصل خطأ.",
      detail: keep ? "الجزء اللي نجح محفوظ في الذاكرة — تقدر تحفظه وتكمّل الباقي بعدين." : "مفيش جزء خلص.",
      canRetry: true,
      canKeep: keep,
      onRetry: () => {
        $("genError").innerHTML = "";
        generateLesson(def, index, { ...opts, missing: failedChunks.length ? failedChunks : null });
      },
      onKeep: () => savePartialLesson(def, index, results, failedChunks, failedLocal, model)
    });
    if (fatal.code === "BAD_KEY") setTab("settings");
    return;
  }

  stepState(s3, "on");
  const merged = mergePacks(results, { from, to });
  merged.unreadablePages = [...new Set([...merged.unreadablePages, ...failedLocal])].sort((a, b2) => a - b2);
  $("progressFill").style.width = "94%";
  stepState(s3, "done", `${merged.sections.length} قسم · ${merged.questions.length} ${qWord(merged.questions.length)}`);

  stepState(s4, "on");
  await persistLesson({ def, index, merged, from, to, model, opts, partial: false, missing: [] });
  stepState(s4, "done");
  $("progressFill").style.width = "100%";
  setHint($("progressHint"), "خلصت.", "ok");
  S.running = false;

  const cost = costOf(model, S.tokens.in, S.tokens.out);
  toast(`الدرس جاهز · ${merged.questions.length} ${qWord(merged.questions.length)}${cost ? ` · ${cost.toFixed(3)} دولار لو مدفوعة` : ""}`, 4000);
  await openLesson(S.lastLessonId);
}

async function persistLesson({ def, index, merged, from, to, model, opts, partial, missing }) {
  const b = S.book;
  const existing = opts.lessonId ? await DB.getLesson(opts.lessonId) : null;
  const lesson = existing || { id: DB.uid(), bookId: b.id, index, createdAt: Date.now() };
  Object.assign(lesson, {
    title: existing && existing.title ? existing.title : (merged.title || def.title),
    from: def.from, to: def.to, level: S.level, lang: b.lang, model,
    sections: merged.sections, memorize: merged.memorize, questions: merged.questions,
    flashcards: merged.flashcards, unreadablePages: merged.unreadablePages, notes: merged.notes,
    partial: !!partial, missing: missing || [],
    tokens: existing && existing.tokens ? { in: existing.tokens.in + S.tokens.in, out: existing.tokens.out + S.tokens.out } : { ...S.tokens }
  });
  await DB.saveLesson(lesson);
  await DB.seedCards(lesson);
  addUsage(S.tokens.in, S.tokens.out);
  await refreshBooks();
  S.lastLessonId = lesson.id;
  return lesson;
}

async function savePartialLesson(def, index, results, failedChunks, failedLocal, model) {
  const merged = mergePacks(results, { from: def.from, to: def.to });
  merged.unreadablePages = [...new Set([...merged.unreadablePages, ...failedLocal])].sort((a, b2) => a - b2);
  const missing = failedChunks.slice();
  await persistLesson({ def, index, merged, from: def.from, to: def.to, model, opts: {}, partial: true, missing });
  S.running = false;
  toast("اتحفظ الجزء اللي خلص. تقدر تكمّل الباقي من الدرس.", 4000);
  await openLesson(S.lastLessonId);
}

/* ---------------- lesson view ---------------- */

function schedule(card, correct) {
  const now = Date.now();
  const DAY = 86400000;
  if (correct) {
    card.reps = (card.reps || 0) + 1;
    card.interval = card.interval ? Math.round(card.interval * card.ease) : 1;
    card.ease = Math.min(3, (card.ease || 2.3) + 0.05);
    card.right = (card.right || 0) + 1;
    card.dueAt = now + Math.max(1, card.interval) * DAY;
  } else {
    card.lapses = (card.lapses || 0) + 1;
    card.ease = Math.max(1.5, (card.ease || 2.3) - 0.25);
    card.interval = 0;
    card.wrong = (card.wrong || 0) + 1;
    card.dueAt = now + 10 * 60000;
  }
  card.seen = true;
  card.lastSeen = now;
  return card;
}

async function recordAnswer(lessonId, q, correct) {
  const key = `${lessonId}:${q.id}`;
  let card = S.cards.get(key) || await DB.getCard(lessonId, q.id) || {
    id: key, lessonId, bookId: S.lesson?.bookId || S.book?.id, qid: q.id,
    section: q.section || "", dueAt: Date.now(), interval: 0, ease: 2.3, reps: 0, lapses: 0,
    right: 0, wrong: 0, lastSeen: 0, seen: false
  };
  card = schedule(card, correct);
  await DB.saveCard(card);
  S.cards.set(key, card);
  await DB.logAttempt(correct);
  updateDueBadge();
  return card;
}

function questionCard(q, idx, { mode = "study", lessonId, onDone } = {}) {
  const el = document.createElement("article");
  el.className = "qcard";
  const letters = ["أ", "ب", "ج", "د", "هـ"];
  el.innerHTML = `
    <div class="q-top">
      <span class="q-idx">${idx}</span>
      <p class="q-t">${esc(q.q)}</p>
      <span class="q-kind">${q.type === "tf" ? "صح / خطأ" : "اختيار"}</span>
    </div>
    <div class="opts">
      ${q.options.map((o, i) => `<button class="opt" type="button" data-i="${i}">
        <span class="opt-k">${q.type === "tf" ? "" : letters[i] || i + 1}</span>
        <span class="opt-t">${esc(o)}</span>
      </button>`).join("")}
    </div>
    <div class="why" hidden></div>`;

  const why = el.querySelector(".why");
  const buttons = [...el.querySelectorAll(".opt")];
  let answered = false;

  buttons.forEach((btn) => btn.addEventListener("click", async () => {
    if (answered) return;
    answered = true;
    const picked = parseInt(btn.dataset.i, 10);
    const ok = picked === q.answer;
    buttons.forEach((b) => { b.disabled = true; });
    btn.classList.add(ok ? "is-right" : "is-wrong");
    if (!ok) buttons[q.answer]?.classList.add("is-right");
    why.hidden = false;
    why.innerHTML = `<b>${ok ? "صح" : "الإجابة الصح: " + esc(q.options[q.answer])}</b>
      ${q.why ? `<div>${esc(q.why)}</div>` : ""}
      ${q.page ? `<div class="why-p">صفحة ${q.page}${q.section ? " · " + esc(q.section) : ""}</div>` : ""}`;
    await recordAnswer(lessonId, q, ok);
    if (onDone) onDone(ok);
  }));

  return el;
}

async function openLesson(id) {
  const lesson = await DB.getLesson(id);
  if (!lesson) return;
  S.lesson = lesson;
  const book = await DB.getBook(lesson.bookId);
  S.book = book || S.book;
  const cards = await DB.lessonCards(lesson.id);
  cards.forEach((c) => S.cards.set(c.id, c));
  setTab("lesson");
  window.scrollTo({ top: 0 });
}

function renderLessonTab() {
  const box = $("lessonBody");
  const empty = $("lessonEmpty");
  const l = S.lesson;
  if (!l) { box.innerHTML = ""; empty.hidden = false; return; }
  empty.hidden = true;

  const cards = l.questions.map((q) => S.cards.get(`${l.id}:${q.id}`)).filter(Boolean);
  const seen = cards.filter((c) => c.seen).length;
  const right = cards.reduce((a, c) => a + (c.right || 0), 0);
  const wrong = cards.reduce((a, c) => a + (c.wrong || 0), 0);
  const acc = pct(right, right + wrong);
  const warm = l.questions.find((q) => !(S.cards.get(`${l.id}:${q.id}`) || {}).seen) || l.questions[0];

  const memGroups = ["fact", "number", "name", "date", "place"]
    .map((t) => ({ t, items: l.memorize.filter((m) => (m.type || "fact") === t) }))
    .filter((g) => g.items.length);
  const memLabels = { fact: "حقائق", number: "أرقام", name: "أسماء", date: "تواريخ", place: "أماكن" };

  box.innerHTML = `
    <button class="back" id="btnLessonBack" type="button">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>
      ${esc(S.book ? S.book.name : "مكتبتي")}
    </button>
    <div class="lesson-head">
      <h1>${esc(l.title)}</h1>
      <div class="book-meta">من صفحة ${l.from} إلى ${l.to} · شرح ${esc(l.level)} · ${l.questions.length} ${qWord(l.questions.length)} · ${l.flashcards.length} كارت</div>
      ${l.partial ? `<div class="gen-err" style="margin-top:10px">
        <b>الدرس ناقص</b>
        <p>${l.missing.map((m) => (m[0] === m[1] ? `صفحة ${m[0]}` : `صفحات ${m[0]}–${m[1]}`)).join("، ")} مولدتش. اللي موجود منها هنا كامل.</p>
        <button class="btn small primary" id="btnComplete" type="button">كمّل الصفحات الناقصة</button>
      </div>` : ""}
      ${l.unreadablePages.length ? `<p class="hint warn" style="margin-top:10px">صفحات مقروءتش: ${l.unreadablePages.join("، ")} — مفيش حاجة اتاخدت منها.</p>` : ""}
      <div class="lesson-tools">
        <button class="btn small" id="btnExportHtml" type="button">تصدير HTML</button>
        <button class="btn small" id="btnPrintLesson" type="button">طباعة / PDF</button>
        <button class="btn small" id="btnReviewThis" type="button">راجع أسئلته</button>
      </div>
      <div class="bar" style="margin-top:14px"><i style="width:${pct(seen, l.questions.length)}%"></i></div>
      <div class="book-meta" style="margin-top:6px">${seen} من ${l.questions.length} اتذاكروا${right + wrong ? ` · دقة ${acc}%` : ""}</div>
    </div>

    <div class="warmup" id="warmup">
      <div class="kicker">قبل ما تقرا الشرح — جرّب السؤال ده</div>
      <div id="warmupSlot"></div>
    </div>

    <div id="sectionsBlock">
      ${l.sections.length ? `<div class="blk-title">الشرح</div>` : ""}
      ${l.sections.map((s, i) => `<div class="sec-card" id="sec${i}">
        <h3>${esc(s.heading)}</h3>
        ${s.summary ? `<p>${esc(s.summary)}</p>` : ""}
        ${s.points.length ? `<ul>${s.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
      </div>`).join("")}
    </div>

    ${memGroups.length ? `<div class="blk-title">اللي لازم تحفظه</div>` + memGroups.map((g) => `
      <div class="mem-card"><h3>${memLabels[g.t]}</h3><ul>
        ${g.items.map((m) => `<li>${esc(m.text)}${m.page ? `<span class="pg">ص ${m.page}</span>` : ""}</li>`).join("")}
      </ul></div>`).join("") : ""}

    <div class="blk-title">أسئلة الدرس (${l.questions.length})</div>
    <div id="questionsBlock"></div>

    ${l.flashcards.length ? `<div class="blk-title">كروت مراجعة</div><div class="fcs" id="fcBlock"></div>` : ""}
  `;

  $("btnLessonBack").addEventListener("click", () => { setTab("library"); });
  $("btnExportHtml").addEventListener("click", exportLessonHtml);
  $("btnPrintLesson").addEventListener("click", printLesson);
  $("btnReviewThis").addEventListener("click", () => startReview(l.id));
  const completeBtn = $("btnComplete");
  if (completeBtn) completeBtn.addEventListener("click", async () => {
    const book = await DB.getBook(l.bookId);
    const def = book && book.lessons ? book.lessons[l.index] : null;
    if (!def) { toast("مش لاقي الكتاب."); return; }
    S.book = book;
    generateLesson(def, l.index, { missing: l.missing, lessonId: l.id });
  });

  if (warm) {
    $("warmupSlot").appendChild(questionCard(warm, "", {
      lessonId: l.id,
      onDone: () => { $("sectionsBlock").scrollIntoView({ behavior: "smooth", block: "start" }); }
    }));
  } else {
    $("warmup").hidden = true;
  }

  const qb = $("questionsBlock");
  l.questions.forEach((q, i) => qb.appendChild(questionCard(q, i + 1, { lessonId: l.id })));

  const fcb = $("fcBlock");
  if (fcb) {
    l.flashcards.forEach((f) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "fc";
      el.innerHTML = `<span class="fc-face fc-front">${esc(f.front)}</span><span class="fc-face fc-back">${esc(f.back)}</span>`;
      el.addEventListener("click", () => el.classList.toggle("is-open"));
      fcb.appendChild(el);
    });
  }
}

/* ---------------- review ---------------- */

async function updateDueBadge() {
  const due = await DB.dueCards();
  const badge = $("dueBadge");
  if (due.length) { badge.hidden = false; badge.textContent = due.length > 99 ? "99+" : String(due.length); }
  else badge.hidden = true;
  const chip = $("dueChip");
  if (chip) chip.textContent = due.length ? `${due.length} مستني` : "مفيش مستني";
}

async function renderReviewHome() {
  $("reviewSession").hidden = true;
  const home = $("reviewHome");
  home.hidden = false;
  await updateDueBadge();
  const all = await DB.allCards();
  const now = Date.now();
  const due = all.filter((c) => c.dueAt <= now);
  const tomorrow = all.filter((c) => c.dueAt > now && c.dueAt <= now + 86400000);
  const week = all.filter((c) => c.dueAt > now + 86400000 && c.dueAt <= now + 7 * 86400000);
  const wrongEver = all.filter((c) => (c.wrong || 0) > 0);

  if (!all.length) {
    home.innerHTML = `<div class="empty"><h2>مفيش حاجة للمراجعة</h2><p class="muted">لما تجاوب على أسئلة درس، اللي بتغلط فيه بيرجعلك هنا حسب جدول مراجعة متباعد.</p></div>`;
    return;
  }

  const byLesson = {};
  due.forEach((c) => { byLesson[c.lessonId] = (byLesson[c.lessonId] || 0) + 1; });
  const rows = await Promise.all(Object.entries(byLesson).map(async ([lid, n]) => {
    const l = S.lessonsCache.get(lid) || await DB.getLesson(lid);
    if (l) S.lessonsCache.set(lid, l);
    return { lid, n, title: l ? l.title : "درس" };
  }));

  home.innerHTML = `
    <div class="review-card">
      <div class="review-top"><h2>${due.length ? `${due.length} ${qWord(due.length)} مستني` : "كله متظبط"}</h2><small>${due.length ? "ابدأ لما تكون جاهز" : "ارجع بكرة"}</small></div>
      <div class="rev-stat">
        <div><b>${due.length}</b><small>دلوقتي</small></div>
        <div><b>${tomorrow.length}</b><small>بكرة</small></div>
        <div><b>${week.length}</b><small>الأسبوع ده</small></div>
        <div><b>${wrongEver.length}</b><small>غلطت فيهم</small></div>
      </div>
      <div class="row"><button class="btn primary wide" id="btnStartReview" type="button" ${due.length ? "" : "disabled"}>ابدأ المراجعة</button></div>
    </div>
    ${rows.length ? `<div class="blk-title">مستني من كل درس</div>` + rows.map((r) => `
      <div class="lesson-row"><span class="l-num">${r.n}</span><span class="l-body"><b>${esc(r.title)}</b><small>${r.n} ${qWord(r.n)} مستني</small></span>
      <span class="l-state"><button class="btn small" data-rev="${r.lid}" type="button">راجع</button></span></div>`).join("") : ""}
  `;
  $("btnStartReview")?.addEventListener("click", () => startReview());
  home.querySelectorAll("[data-rev]").forEach((b) => b.addEventListener("click", () => startReview(b.dataset.rev)));
}

async function startReview(lessonId) {
  const now = Date.now();
  let queue = (await DB.allCards()).filter((c) => c.dueAt <= now);
  if (lessonId) queue = queue.filter((c) => c.lessonId === lessonId);
  queue.sort((a, b) => a.dueAt - b.dueAt);
  queue = queue.slice(0, 25);
  if (!queue.length) { toast("مفيش أسئلة مستنية."); return; }

  $("reviewHome").hidden = true;
  const box = $("reviewSession");
  box.hidden = false;
  let i = 0, right = 0, wrong = 0;

  const paint = async () => {
    if (i >= queue.length) {
      box.innerHTML = `<div class="review-card">
        <h2>خلصت المراجعة</h2>
        <div class="rev-stat">
          <div><b>${right}</b><small>صح</small></div>
          <div><b>${wrong}</b><small>غلط</small></div>
          <div><b>${pct(right, right + wrong)}%</b><small>الدقة</small></div>
        </div>
        <div class="row"><button class="btn primary wide" id="btnReviewDone" type="button">تمام</button></div>
      </div>`;
      $("btnReviewDone").addEventListener("click", () => { renderReviewHome(); });
      updateDueBadge();
      return;
    }
    const card = queue[i];
    let lesson = S.lessonsCache.get(card.lessonId);
    if (!lesson) { lesson = await DB.getLesson(card.lessonId); if (lesson) S.lessonsCache.set(card.lessonId, lesson); }
    const q = lesson && lesson.questions.find((x) => x.id === card.qid);
    if (!q) { i++; return paint(); }
    box.innerHTML = `<div class="review-card">
      <div class="review-top"><small>${esc(lesson.title)}</small><small>${i + 1} / ${queue.length}</small></div>
      <div id="revSlot"></div>
      <div class="review-actions"><button class="btn" id="btnSkip" type="button">تخطي</button><button class="btn primary" id="btnNext" type="button" hidden>التالي</button></div>
    </div>`;
    const slot = $("revSlot");
    slot.appendChild(questionCard(q, i + 1, {
      lessonId: card.lessonId,
      onDone: (ok) => {
        if (ok) right++; else wrong++;
        $("btnNext").hidden = false;
        $("btnSkip").hidden = true;
      }
    }));
    $("btnNext").addEventListener("click", () => { i++; paint(); });
    $("btnSkip").addEventListener("click", () => { i++; paint(); });
  };
  paint();
}

/* ---------------- progress ---------------- */

async function renderProgress() {
  const box = $("progressBody");
  const cards = await DB.allCards();
  const lessons = await DB.listLessons();
  const log = await DB.getLog();
  const right = cards.reduce((a, c) => a + (c.right || 0), 0);
  const wrong = cards.reduce((a, c) => a + (c.wrong || 0), 0);
  const answered = right + wrong;

  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const v = log[key] || { r: 0, w: 0 };
    days.push({ label: d.toLocaleDateString("ar-EG", { weekday: "short" }).replace(/^ال/, ""), r: v.r, w: v.w });
  }
  const maxDay = Math.max(1, ...days.map((d) => d.r + d.w));

  let streak = 0;
  for (let i = 0; i < 60; i++) {
    const key = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const v = log[key];
    if (v && v.r + v.w > 0) streak++;
    else if (i > 0) break;
  }

  const secMap = new Map();
  for (const c of cards) {
    if (!c.seen) continue;
    const k = c.section || "عام";
    const cur = secMap.get(k) || { r: 0, w: 0 };
    cur.r += c.right || 0; cur.w += c.wrong || 0;
    secMap.set(k, cur);
  }
  const weak = [...secMap.entries()]
    .map(([k, v]) => ({ k, ...v, total: v.r + v.w, acc: pct(v.r, v.r + v.w) }))
    .filter((x) => x.total >= 2)
    .sort((a, b) => a.acc - b.acc)
    .slice(0, 6);

  const bookStats = await Promise.all(S.books.map(async (b) => {
    const bl = lessons.filter((l) => l.bookId === b.id);
    const cs = cards.filter((c) => c.bookId === b.id && c.seen);
    const r = cs.reduce((a, c) => a + (c.right || 0), 0);
    const w = cs.reduce((a, c) => a + (c.wrong || 0), 0);
    return { name: b.name, lessons: bl.length, ready: bl.length, acc: pct(r, r + w), total: r + w };
  }));

  box.innerHTML = `
    <div class="grid2">
      <div class="kpi"><b>${fmt(answered)}</b><small>إجابة اتسجلت</small></div>
      <div class="kpi"><b>${pct(right, answered)}%</b><small>دقة الإجابات</small></div>
      <div class="kpi"><b>${streak}</b><small>يوم متواصل</small></div>
      <div class="kpi"><b>${lessons.length}</b><small>درس جاهز</small></div>
    </div>

    <div class="card" style="margin-top:12px">
      <h2>آخر ٧ أيام</h2>
      <div class="chart">
        ${days.map((d) => `<div class="col"><i style="height:${Math.round(((d.r + d.w) / maxDay) * 100)}%;opacity:${d.r + d.w ? 1 : .25}"></i><span>${d.label}</span></div>`).join("")}
      </div>
      <p class="hint">الأعمدة بعدد الإجابات في اليوم.</p>
    </div>

    ${weak.length ? `<div class="card" style="margin-top:12px">
      <h2>أضعف الأجزاء</h2>
      ${weak.map((w) => `<div class="weak-row"><span class="w-name">${esc(w.k)}</span>
        <span class="w-bar"><i style="width:${w.acc}%"></i></span>
        <span class="w-pct">${w.acc}%</span></div>`).join("")}
    </div>` : ""}

    ${bookStats.length ? `<div class="card" style="margin-top:12px">
      <h2>بالكتاب</h2>
      ${bookStats.map((b) => `<div class="weak-row"><span class="w-name">${esc(b.name)}</span>
        <span class="w-pct">${b.acc}%</span>
        <span class="w-bar"><i style="width:${b.acc}%;background:var(--ok)"></i></span></div>`).join("")}
    </div>` : ""}

    ${!answered ? `<p class="hint" style="text-align:center;margin-top:16px">لسه مفيش إجابات. افتح درس وابدأ.</p>` : ""}
  `;
}

/* ---------------- export ---------------- */

async function fontCss() {
  if (S.fontCss) return S.fontCss;
  let css = "";
  for (const w of [400, 600, 700]) {
    try {
      const res = await fetch(`fonts/plex-arabic-${w}.woff2`);
      if (!res.ok) continue;
      const buf = new Uint8Array(await res.arrayBuffer());
      let bin = "";
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
      css += `@font-face{font-family:"PlexArabic";src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2");font-weight:${w};font-display:swap}\n`;
    } catch (_) { /* system font */ }
  }
  S.fontCss = css;
  return css;
}

async function lessonHtml(lesson) {
  const l = lesson || S.lesson;
  const book = S.book || (l ? await DB.getBook(l.bookId) : null);
  const css = await fontCss();
  return buildPackHtml({
    pack: {
      title: l.title, sections: l.sections, memorize: l.memorize,
      questions: l.questions, flashcards: l.flashcards, unreadablePages: l.unreadablePages
    },
    meta: {
      book: book ? book.name : "", pages: `من ${l.from} إلى ${l.to}`, level: l.level,
      date: new Date().toLocaleDateString("ar-EG", { year: "numeric", month: "long", day: "numeric" }),
      lang: l.lang
    },
    fontCss: css
  });
}

function download(html, name) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function exportLessonHtml() {
  if (!S.lesson) return;
  const html = await lessonHtml(S.lesson);
  const safe = (S.lesson.title || "درس").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 40);
  download(html, `${safe} — دَرس.html`);
  toast("اتحفظ على جهازك. يفتح بدون إنترنت.");
}

async function printLesson() {
  if (!S.lesson) return;
  const html = await lessonHtml(S.lesson);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0";
  document.body.appendChild(frame);
  frame.srcdoc = html;
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); }
    catch (_) { toast("مقدرتش أفتح الطباعة. استخدم تصدير HTML."); }
    setTimeout(() => frame.remove(), 60000);
  };
}

/* ---------------- backup ---------------- */

async function backup() {
  const data = await DB.exportAll();
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `dars-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast("النسخة الاحتياطية نزلت. الكتب نفسها مش جواها — اكتبها في مكان تاني.");
}

/* ---------------- wiring ---------------- */

function wire() {
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  $("brandHome").addEventListener("click", () => { S.book = null; setTab("library"); });
  $("btnQuickSettings").addEventListener("click", () => setTab("settings"));

  $("btnAddBook").addEventListener("click", pickBook);
  $("btnBookBack").addEventListener("click", async () => { S.book = null; await renderLibrary(); showView("library"); });
  $("btnEditSplit").addEventListener("click", editSplit);
  $("btnCustomLesson").addEventListener("click", customLesson);
  $("btnDeleteBook").addEventListener("click", async () => {
    if (!S.book) return;
    sheet(`<h2>حذف الكتاب؟</h2><p class="muted">هيتشال الكتاب ودروسه ومراجعاته من الجهاز. مفيش رجوع.</p>
      <div class="row"><button class="btn" data-close type="button">إلغاء</button><button class="btn danger" id="btnConfirmDelete" type="button">احذف</button></div>`, {
      onOpen(el) {
        el.querySelector("#btnConfirmDelete").addEventListener("click", async () => {
          await DB.deleteBook(S.book.id);
          closeSheet();
          S.book = null; S.lesson = null;
          await refreshBooks();
          await renderLibrary();
          showView("library");
          toast("الكتاب اتحذف.");
        });
      }
    });
  });

  $("btnGoLibrary").addEventListener("click", () => setTab("library"));
  $("btnCancel").addEventListener("click", () => {
    S.running = false;
    if (S.abort) S.abort.abort();
    setHint($("progressHint"), "اتلغى.", "err");
    if (S.book) { showView("book"); } else setTab("library");
  });

  $("btnSaveKey").addEventListener("click", () => saveKey($("keyInput").value));
  $("keyInput").addEventListener("keydown", (e) => { if (e.key === "Enter") saveKey($("keyInput").value); });
  $("btnChangeKey").addEventListener("click", () => { S.key = ""; saveSetting(LS.key, ""); renderKey(); $("keyInput").value = ""; });
  $("btnRemoveKey").addEventListener("click", () => {
    S.key = ""; saveSetting(LS.key, "");
    renderKey();
    toast("المفتاح اتشال من الجهاز.");
  });
  $("modelSelect").addEventListener("change", (e) => { S.model = e.target.value; saveSetting(LS.model, S.model); });
  $("chunkSelect").addEventListener("change", (e) => { S.chunk = parseInt(e.target.value, 10); saveSetting(LS.chunk, S.chunk); });
  $("qualitySelect").addEventListener("change", (e) => { S.quality = parseInt(e.target.value, 10); saveSetting(LS.quality, S.quality); });
  $("btnBackup").addEventListener("click", backup);
  $("btnRestore").addEventListener("click", () => $("restoreInput").click());
  $("restoreInput").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const n = await DB.importAll(data);
      await refreshBooks();
      await renderLibrary();
      toast(`اتسترجع ${n} درس.`);
    } catch (err) { toast(err.message || "الملف مش صالح."); }
    e.target.value = "";
  });

  $("sheetBack").addEventListener("click", closeSheet);
}

/* ---------------- init ---------------- */

async function init() {
  wire();
  renderKey();
  await refreshBooks();
  updateDueBadge();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  setTab("library");
  if (S.key) {
    listModels(S.key).then((models) => {
      S.models = models;
      if (!S.model || !models.includes(S.model)) { S.model = pickModel(models); saveSetting(LS.model, S.model); }
      if (S.tab === "settings") renderSettings();
    }).catch(() => {});
  }
}

window.__dars = S;
init();
