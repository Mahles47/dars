/* engine.js — PDF reading, page extraction, model calls, merging. No UI here. */

import * as pdfjsLib from "./pdf.min.mjs";
pdfjsLib.GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";

export const API = "https://generativelanguage.googleapis.com/v1beta";

/* Model preference: first one the key can actually call wins. */
export const MODEL_ORDER = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-helium",
  "gemini-4-hydrogen",
  "gemini-2.5-flash-lite"
];

/* Paid-tier prices per 1M tokens, from ai.google.dev/gemini-api/docs/pricing (read 2026-12-23). */
export const PRICES = {
  "gemini-3.8-flash": { in: 0.75, out: 3.75, note: "سعر مخفّض لحد 31 ديسمبر 2026" },
  "gemini-3.6-flash": { in: 0.75, out: 3.75, note: "سعر مخفّض لحد 31 ديسمبر 2026" },
  "gemini-3.5-flash-lite": { in: 0.3, out: 2.5 },
  "gemini-helium": { in: 1.5, out: 7.5 },
  "gemini-4-hydrogen": { in: 1.5, out: 7.5 },
  "gemini-4-neon": { in: 3.0, out: 15.0 },
  "gemini-4-carbon": { in: 4.0, out: 20.0 },
  "gemini-2.5-flash-lite": { in: 0.1, out: 0.4 }
};

export function costOf(model, inTok, outTok) {
  const p = PRICES[model];
  if (!p) return null;
  return (inTok / 1e6) * p.in + (outTok / 1e6) * p.out;
}

/* ---------- PDF ---------- */

export async function openPdf(arrayBuffer) {
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer), isEvalSupported: false }).promise;
  return doc;
}

export async function pageText(doc, n) {
  const page = await doc.getPage(n);
  const tc = await page.getTextContent();
  const items = (tc.items || []).filter((i) => i.str && i.str.trim());
  const lines = [];
  let cur = [];
  let lastY = null;
  for (const it of items) {
    const y = it.transform ? Math.round(it.transform[5]) : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4 && cur.length) {
      lines.push(cur.join(" "));
      cur = [];
    }
    cur.push(it.str);
    lastY = y;
    if (it.hasEOL) { lines.push(cur.join(" ")); cur = []; lastY = null; }
  }
  if (cur.length) lines.push(cur.join(" "));
  const text = lines.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n").trim();
  const toks = text.split(/\s+/).filter(Boolean);
  const avg = toks.length ? toks.reduce((a, t) => a + t.length, 0) / toks.length : 99;
  const spaced = toks.length >= 20 && avg < 1.8; // glyph-by-glyph text layer: treat as image
  return { text, chars: text.replace(/\s/g, "").length, spaced, page };
}

/* Render one page to JPEG data (no prefix). widthPx controls legibility vs tokens. */
export async function pageImage(page, widthPx) {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(4, Math.max(0.5, widthPx / base.width));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const url = canvas.toDataURL("image/jpeg", 0.85);
  return { data: url.split(",")[1] || "", w: canvas.width, h: canvas.height };
}

/* Gemini bills 258 tokens per 768x768 tile (images <=384px are 258 total). */
export function imageTokens(w, h) {
  if (w <= 384 && h <= 384) return 258;
  const unit = Math.floor(Math.min(w, h) / 1.5);
  if (!unit) return 258;
  return Math.max(1, Math.ceil(w / unit)) * Math.max(1, Math.ceil(h / unit)) * 258;
}

export function detectLang(sample) {
  const t = String(sample || "");
  const arabic = (t.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  if (!arabic && !latin) return "ar";
  return arabic >= latin * 0.6 ? "ar" : "en";
}

export function textTokens(chars) {
  return Math.ceil(chars / 2.2);
}

/* Contents: real PDF outline when it exists, otherwise a light scan for headings. */
export async function buildContents(doc) {
  const items = [];
  try {
    const outline = await doc.getOutline();
    if (outline && outline.length) {
      const walk = async (nodes, depth) => {
        for (const node of nodes) {
          let pageNo = null;
          try {
            let dest = node.dest;
            if (typeof dest === "string") dest = await doc.getDestination(dest);
            if (Array.isArray(dest) && dest[0]) pageNo = (await doc.getPageIndex(dest[0])) + 1;
          } catch (_) { /* keep null */ }
          if (node.title && node.title.trim()) {
            items.push({ title: node.title.trim(), page: pageNo, depth: Math.min(depth, 1) });
          }
          if (node.items && node.items.length) await walk(node.items, depth + 1);
        }
      };
      await walk(outline, 0);
      if (items.length) return { source: "outline", items: items.filter((i) => i.page) };
    }
  } catch (_) { /* fall through */ }

  const scanLimit = Math.min(24, doc.numPages);
  const headRe = /(الوحدة|الفصل|الباب|الدرس|المبحث|chapter|unit|lesson|section|part)\b/i;
  for (let n = 1; n <= scanLimit; n++) {
    let text = "";
    try {
      const r = await pageText(doc, n);
      if (r.spaced) continue;
      text = r.text;
    } catch (_) { continue; }
    if (!text) continue;
    const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 3 && l.length < 90);
    for (const line of lines) {
      if (!headRe.test(line)) continue;
      const digits = line.match(/([0-9٠-٩]{1,4})\s*[.\u2026·\-–—]*\s*$/);
      let page = null;
      if (digits) {
        const d = digits[1].replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c));
        const v = parseInt(d, 10);
        if (v >= 1 && v <= doc.numPages) page = v;
      }
      items.push({ title: line.replace(/\s+/g, " "), page, depth: 0 });
    }
  }
  const withPage = items.filter((i) => i.page);
  return { source: withPage.length ? "scan" : "none", items: withPage };
}

/* ---------- extraction ---------- */

/* Turns selected pages into model parts + a report of what could not be read. */
export async function extractPages(doc, from, to, { widthPx, onPage }) {
  const parts = [];
  const unreadable = [];
  const meta = [];
  for (let n = from; n <= to; n++) {
    let page = null;
    let text = "";
    let chars = 0;
    let spaced = false;
    try {
      const r = await pageText(doc, n);
      page = r.page;
      text = r.text;
      chars = r.chars;
      spaced = r.spaced;
    } catch (e) {
      unreadable.push(n);
      meta.push({ page: n, mode: "failed", tokens: 0 });
      if (onPage) onPage(n, "failed");
      continue;
    }
    if (chars >= 40 && !spaced) {
      parts.push({ kind: "text", page: n, text });
      meta.push({ page: n, mode: "text", tokens: textTokens(chars) });
      if (onPage) onPage(n, "text");
    } else {
      try {
        const img = await pageImage(page, widthPx);
        if (!img.data) throw new Error("empty render");
        parts.push({ kind: "image", page: n, data: img.data, w: img.w, h: img.h });
        meta.push({ page: n, mode: "image", tokens: imageTokens(img.w, img.h) });
        if (onPage) onPage(n, "image");
      } catch (e) {
        unreadable.push(n);
        meta.push({ page: n, mode: "failed", tokens: 0 });
        if (onPage) onPage(n, "failed");
      }
    }
  }
  return { parts, unreadable, meta };
}

/* ---------- prompts ---------- */

const SYSTEM = `أنت مساعد مذاكرة بيشتغل على درس واحد من كتاب.
قواعد صارمة:
1) كل معلومة تكتبها لازم تكون موجودة حرفياً أو بمعناها المباشر في الصفحات المرفقة. ممنوع منعاً قاطعاً تضيف معلومة من معرفتك العامة أو من برة الكتاب، وممنوع تخمّن رقم أو اسم ناقص.
2) لو صفحة مش واضحة أو مقروءة (صورة مشوشة، خط مش مفهوم، جزء مقطوع)، حط رقمها في unreadablePages وما تخمّنش محتواها.
3) الشرح والتوضيح والملخصات بالمصري المبسط، وكلام علمي دقيق.
4) نص الأسئلة والاختيارات والمصطلحات بلغة الكتاب نفسها.
5) الأسئلة تكون من محتوى الصفحات بس، وكل سؤال له إجابة واحدة صح، والإجابة في صيغة رقم الاختيار الصحيح (0 لأول اختيار).
6) ممنوع أي إيموجي.
7) رجّع JSON صالح بس، بدون أي كلام قبله أو بعده، وبدون Markdown.`;

function userPrompt({ level, from, to, pages, partIndex, partCount, lang }) {
  const isEn = lang === "en";
  const langLine = isEn
    ? "لغة الكتاب: إنجليزي. اكتب نص الأسئلة والاختيارات والمصطلحات والملخصات القصيرة بالإنجليزي، واكتب الشرح (why) والملخص الشرحي بالمصري."
    : "لغة الكتاب: عربي. اكتب كل حاجة بالعربي، والشرح بالمصري.";
  const tfOpts = isEn ? '["True","False"]' : '["صح","خطأ"]';
  const shape = `{
  "title": "عنوان الدرس كما هو في الصفحات",
  "sections": [{"heading": "عنوان القسم بلغة الكتاب", "summary": "شرح القسم بالمصري في 2-4 جمل", "points": ["نقطة مهمة بلغة الكتاب"]}],
  "memorize": [{"type": "fact|number|name|date|place", "text": "المعلومة بلغة الكتاب", "page": 12}],
  "questions": [
    {"type": "mcq", "q": "نص السؤال", "options": ["أ","ب","ج","د"], "answer": 0, "why": "ليه الإجابة صح بالمصري", "section": "اسم القسم", "page": 12},
    {"type": "tf", "q": "جملة تتقيّم صح أو خطأ", "options": ${tfOpts}, "answer": 0, "why": "التوضيح بالمصري", "section": "اسم القسم", "page": 12}
  ],
  "flashcards": [{"front": "وش الكارت بلغة الكتاب", "back": "ظهر الكارت قصير${isEn ? " + المعنى بالعربي بين قوسين" : ""}"}],
  "unreadablePages": [14],
  "notes": "أي حاجة مهمة عن جودة الصفحات، أو فاضي"
}`;
  return `الدرس: صفحات ${from} إلى ${to} من الكتاب. مستوى الشرح المطلوب: ${level}.
${langLine}
${partCount > 1 ? `دي الجزء ${partIndex} من ${partCount} من نفس الدرس، فغطّي محتوى الصفحات المرفقة في الجزء ده بس.` : ""}

اعمل حزمة مذاكرة كاملة من الصفحات دي بس. المطلوب:
- sections: تقسيم الدرس لأقسام منطقية زي ما هي في الكتاب، لكل قسم ملخص بالمصري ونقاط أساسية.
- memorize: كل رقم واسم وتاريخ ومكان وحقيقة أساسية لازم تتحفظ.
- questions: مفيش عدد محدد. استخرج كل حقيقة قابلة للاختبار في الصفحات، واعمل لكل حقيقة سؤال واحد بس. درس كبيف وكثيف لازم يطلع أسئلة كتير، ودرس خفيف لازم يطلع أسئلة قليلة. ممنوع تحشو أسئلة عشان توصل لرقم، وممنوع سؤالين بيختبروا نفس الحاجة أو صيغتين لنفس السؤال. كل سؤال لازم يتجاوب من الصفحات بس. خليك حوالي ثلاثة أرباع اختيار من متعدد والباقي صح/خطأ. كل سؤال ياخد اسم القسم اللي جه منه في section.
- flashcards: كروت مراجعة قصيرة تغطي المصطلحات والأفكار الأساسية.
- كل عنصر ياخد رقم الصفحة اللي جه منها في الحقل page لو متاح.

الصفحات المرفقة ${pages} صفحة. رجّع JSON بالشكل ده بالظبط ومفيش أي حاجة غيره:
${shape}`;
}

/* Splits a contents list into lessons of at most maxPages each. */
export function suggestLessons(items, numPages, maxPages = 12) {
  const list = (items || []).filter((i) => i.page >= 1 && i.page <= numPages).sort((a, b) => a.page - b.page);
  if (!list.length) {
    const out = [];
    for (let p = 1; p <= numPages; p += maxPages) {
      out.push({ title: `صفحات ${p}–${Math.min(numPages, p + maxPages - 1)}`, from: p, to: Math.min(numPages, p + maxPages - 1) });
    }
    return out;
  }
  const lessons = [];
  for (let i = 0; i < list.length; i++) {
    const from = list[i].page;
    const next = list.slice(i + 1).find((x) => x.page > from);
    let to = next ? next.page - 1 : numPages;
    if (to - from + 1 > maxPages) to = Math.min(numPages, from + maxPages - 1);
    lessons.push({ title: list[i].title, from, to });
    while (to < numPages && i + 1 < list.length && list[i + 1].page <= to) i++;
  }
  // merge tiny trailing lessons
  const merged = [];
  for (const l of lessons) {
    const prev = merged[merged.length - 1];
    if (prev && l.to - l.from + 1 < 3 && prev.to + 1 === l.from && (prev.to - prev.from + 1) + (l.to - l.from + 1) <= maxPages) {
      prev.to = l.to; prev.title = `${prev.title} / ${l.title}`;
    } else merged.push({ ...l });
  }
  return merged;
}

/* ---------- API ---------- */

export class ApiError extends Error {
  constructor(message, { status, code, model } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.model = model;
  }
}

function describeHttpError(status, body, model) {
  const err = (body && body.error) || {};
  const msg = err.message || "";
  const status2 = err.status || "";
  if (status === 400 && /API key not valid|API_KEY_INVALID|invalid api key/i.test(msg + status2)) {
    return new ApiError("المفتاح مش صح. راجع المفتاح من الإعدادات.", { status, code: "BAD_KEY", model });
  }
  if (status === 401 || status === 403) {
    return new ApiError("المفتاح مش مسموح له يستخدم الموديل ده. جرّب موديل تاني من الإعدادات.", { status, code: "NO_ACCESS", model });
  }
  if (status === 404) {
    return new ApiError(`الموديل ${model} مش متاح على مفتاحك.`, { status, code: "NO_MODEL", model });
  }
  if (status === 429) {
    const retry = (err.details || []).find((d) => /retry/i.test(d["@type"] || ""))?.retryDelay;
    return new ApiError(`وصلت لحد الاستخدام المسموح (${retry ? "استنى " + retry : "استنى شوية"}) — الحصة المجانية بتتجدد بعد وقت.`, { status, code: "QUOTA", model });
  }
  if (status === 413) {
    return new ApiError("الجزء كبير على الطلب. قلل عدد الصفحات في الجزء من الإعدادات.", { status, code: "TOO_BIG", model });
  }
  if (status >= 500) {
    return new ApiError("جوجل رد بخطأ مؤقت (مشكلة من عندهم). جرّب تاني بعد شوية.", { status, code: "SERVER", model });
  }
  return new ApiError(msg || `خطأ ${status} من الموديل.`, { status, code: "HTTP", model });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function anySignal(signals) {
  if (typeof AbortSignal !== "undefined" && AbortSignal.any) return AbortSignal.any(signals);
  const ctrl = new AbortController();
  for (const sig of signals) {
    if (!sig) continue;
    if (sig.aborted) { ctrl.abort(sig.reason); break; }
    sig.addEventListener("abort", () => ctrl.abort(sig.reason), { once: true });
  }
  return ctrl.signal;
}

export async function postGemini({ key, model, body, signal, retries = 3, timeoutMs = 120000, onDiag }) {
  const diag = (rec) => { try { if (onDiag) onDiag(rec); } catch (_) { /* ignore */ } };
  let attempt = 0;
  for (;;) {
    const t0 = Date.now();
    const bytes = JSON.stringify(body).length;
    const images = (body.contents?.[0]?.parts || []).filter((p) => p.inlineData).length;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(new DOMException("timeout", "TimeoutError")); }, timeoutMs);
    const sig = anySignal([signal, ctrl.signal].filter(Boolean));

    let res;
    try {
      res = await fetch(`${API}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: sig
      });
    } catch (e) {
      clearTimeout(timer);
      if (e.name === "AbortError" || e.name === "TimeoutError" || timedOut) {
        if (!timedOut) throw e;
        diag({ model, bytes, images, ms: Date.now() - t0, code: "TIMEOUT", message: `مفيش رد في ${Math.round(timeoutMs / 1000)} ثانية` });
        throw new ApiError(`الموديل ماخدش رد في ${Math.round(timeoutMs / 1000)} ثانية. جرّب تاني، أو قلل عدد الصفحات في الجزء من الإعدادات.`, { code: "TIMEOUT", model });
      }
      diag({ model, bytes, images, ms: Date.now() - t0, code: "NETWORK", message: e.message || "fetch failed" });
      if (attempt++ < retries) { await sleep(800 * attempt); continue; }
      throw new ApiError("مفيش اتصال بالإنترنت أو الطلب اتقطع.", { code: "NETWORK", model });
    }
    clearTimeout(timer);

    if (!res.ok) {
      let payload = null;
      let raw = "";
      try { raw = await res.text(); payload = JSON.parse(raw); } catch (_) { /* keep raw */ }
      const err = describeHttpError(res.status, payload, model);
      diag({ model, bytes, images, status: res.status, ms: Date.now() - t0, code: err.code, message: (payload && payload.error && payload.error.message) || raw.slice(0, 300) });
      if (err.code === "SERVER" && attempt++ < retries) { await sleep(900 * attempt); continue; }
      if (err.code === "QUOTA" && attempt++ < 1) { await sleep(4000); continue; }
      throw err;
    }

    const data = await res.json();
    const usage = data.usageMetadata || {};
    if (data.promptFeedback && data.promptFeedback.blockReason) {
      diag({ model, bytes, images, status: res.status, ms: Date.now() - t0, code: "REFUSED", message: data.promptFeedback.blockReason });
      throw new ApiError("الموديل رفض يشتغل على الصفحات دي. جرّب صفحات تانية.", { code: "REFUSED", model });
    }
    const cand = (data.candidates || [])[0];
    if (!cand) {
      diag({ model, bytes, images, status: res.status, ms: Date.now() - t0, code: "EMPTY", message: JSON.stringify(data).slice(0, 200) });
      throw new ApiError("الموديل رجّع رد فاضي. جرّب تاني.", { code: "EMPTY", model });
    }
    if (cand.finishReason === "SAFETY" || cand.finishReason === "PROHIBITED_CONTENT") {
      diag({ model, bytes, images, status: res.status, ms: Date.now() - t0, code: "REFUSED", message: cand.finishReason });
      throw new ApiError("الموديل رفض يشتغل على الصفحات دي.", { code: "REFUSED", model });
    }
    const text = (cand.content?.parts || []).map((p) => p.text || "").join("").trim();
    diag({ model, bytes, images, status: res.status, ms: Date.now() - t0, code: cand.finishReason || "OK", inTok: usage.promptTokenCount || 0, outTok: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0), chars: text.length });
    if (cand.finishReason === "MAX_TOKENS") {
      throw new ApiError("رد الموديل اتقطع لأنه طويل. قلل عدد الصفحات في الجزء من الإعدادات.", { code: "MAX_TOKENS", model, usage });
    }
    return { text, usage, finishReason: cand.finishReason };
  }
}

export async function callModel({ key, model, parts, level, from, to, partIndex, partCount, lang, signal, retries = 3, timeoutMs = 120000, onDiag }) {
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{
      role: "user",
      parts: [
        { text: userPrompt({ level, from, to, pages: parts.length, partIndex, partCount, lang }) },
        ...parts.flatMap((p) => p.kind === "text"
          ? [{ text: `\n\n[[صفحة ${p.page}]]\n${p.text}` }]
          : [{ text: `\n\n[[صفحة ${p.page} — صورة]]` }, { inlineData: { mimeType: "image/jpeg", data: p.data } }])
      ]
    }],
    generationConfig: { responseMimeType: "application/json", maxOutputTokens: 32768 }
  };
  return postGemini({ key, model, body, signal, retries, timeoutMs, onDiag });
}

const TOC_SYSTEM = `أنت بتقرأ صفحة محتويات (فهرس) من كتاب مدرسي.
مهمتك: ترجّع عناوين الدروس/الفصول زي ما هي مكتوبة، مع رقم الصفحة المكتوب جانب كل عنوان.
لو الصفحات مش فهرس فعلاً، رجّع items فاضية. ممنوع تخترع عنوان مش موجود.
رجّع JSON صالح بس بدون أي كلام أو Markdown.`;

export async function readContents({ key, model, parts, signal, timeoutMs = 90000, onDiag }) {
  const body = {
    systemInstruction: { parts: [{ text: TOC_SYSTEM }] },
    contents: [{
      role: "user",
      parts: [
        { text: `دي أول صفحات من الكتاب. لو فيها فهرس/محتويات، استخرج العناوين وأرقام صفحاتها.
رجّع JSON بالشكل: {"items":[{"title":"عنوان الدرس","page":12}],"found":true}` },
        ...parts.flatMap((p) => p.kind === "text"
          ? [{ text: `\n\n[[صفحة ${p.page}]]\n${p.text}` }]
          : [{ text: `\n\n[[صفحة ${p.page} — صورة]]` }, { inlineData: { mimeType: "image/jpeg", data: p.data } }])
      ]
    }],
    generationConfig: { responseMimeType: "application/json", maxOutputTokens: 4096 }
  };
  const { text, usage } = await postGemini({ key, model, body, signal, retries: 1, timeoutMs, onDiag });
  const raw = parseJsonLoose(text);
  const items = Array.isArray(raw && raw.items) ? raw.items : [];
  const clean = items.map((it) => ({
    title: String(it.title || "").trim(),
    page: parseInt(String(it.page || "").replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)), 10)
  })).filter((it) => it.title && Number.isFinite(it.page) && it.page > 0);
  return { items: clean, usage };
}

/* ---------- JSON ---------- */

export function parseJsonLoose(text) {
  let t = String(text || "").trim();
  t = t.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start > 0 || end < t.length - 1) t = t.slice(start === -1 ? 0 : start, end === -1 ? t.length : end + 1);
  const tries = [
    t,
    t.replace(/,\s*([}\]])/g, "$1"),
    t.replace(/[\u201c\u201d]/g, '"').replace(/,\s*([}\]])/g, "$1")
  ];
  for (const cand of tries) {
    try { return JSON.parse(cand); } catch (_) { /* next */ }
  }
  return null;
}

export function normalizePack(raw, { from, to, lang = "ar" } = {}) {
  const p = raw && typeof raw === "object" ? raw : {};
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const num = (v) => {
    const n = parseInt(String(v).replace(/[٠-٩]/g, (c) => "٠١٢٣٤٥٦٧٨٩".indexOf(c)), 10);
    return Number.isFinite(n) ? n : undefined;
  };
  const arr = (v) => (Array.isArray(v) ? v : []);

  const sections = arr(p.sections).map((s) => ({
    heading: str(s.heading || s.title) || "قسم",
    summary: str(s.summary || s.text),
    points: arr(s.points).map(str).filter(Boolean)
  })).filter((s) => s.summary || s.points.length);

  const memorize = arr(p.memorize).map((m) => ({
    type: ["fact", "number", "name", "date", "place"].includes(str(m.type)) ? str(m.type) : "fact",
    text: str(m.text || m.fact || m.value),
    page: num(m.page)
  })).filter((m) => m.text);

  const questions = arr(p.questions).map((q, i) => {
    let options = arr(q.options).map(str).filter(Boolean);
    const qtext = str(q.q || q.question || q.statement);
    let type = str(q.type).toLowerCase();
    if (type !== "tf" && type !== "mcq") {
      type = options.length === 2 && options.some((o) => /^(true|false|صح|خطأ|صواب|خطا)$/i.test(o)) ? "tf" : "mcq";
    }
    if (type === "tf" && options.length !== 2) options = lang === "en" ? ["True", "False"] : ["صح", "خطأ"];
    let answer = num(q.answer);
    if (!Number.isFinite(answer)) {
      const letter = str(q.answer).toLowerCase();
      const idx = ["a", "b", "c", "d", "أ", "ب", "ج", "د"].indexOf(letter);
      answer = idx >= 0 ? idx % 4 : 0;
    }
    if (type === "tf") answer = answer ? 1 : 0;
    return {
      id: `q${i + 1}`,
      type,
      q: qtext,
      options,
      answer: Math.min(Math.max(answer || 0, 0), Math.max(options.length - 1, 0)),
      why: str(q.why || q.explanation),
      section: str(q.section || q.sectionName),
      page: num(q.page)
    };
  }).filter((q) => q.q && q.options.length >= 2);

  const flashcards = arr(p.flashcards).map((f) => ({
    front: str(f.front || f.q || f.term),
    back: str(f.back || f.a || f.answer)
  })).filter((f) => f.front && f.back);

  const unreadablePages = arr(p.unreadablePages).map(num).filter((n) => Number.isFinite(n) && n >= from && n <= to);

  return {
    title: str(p.title),
    sections, memorize, questions, flashcards,
    unreadablePages: [...new Set(unreadablePages)].sort((a, b) => a - b),
    notes: str(p.notes)
  };
}

const normQ = (t) => String(t || "")
  .replace(/[\u064B-\u0652\u0670\u0640]/g, "")
  .replace(/[\u061F?!.,،؛:;'"“”()\[\]\-–—]/g, " ")
  .replace(/\s+/g, " ").trim().toLowerCase();

function isNearDup(key, existing) {
  const a = new Set(key.split(" ").filter(Boolean));
  if (a.size < 4) return false;
  for (const q of existing) {
    const b = new Set(normQ(q.q).split(" ").filter(Boolean));
    if (!b.size) continue;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    if (inter / (a.size + b.size - inter) >= 0.82) return true;
  }
  return false;
}

export function mergePacks(list, fallback) {
  const out = { title: "", sections: [], memorize: [], questions: [], flashcards: [], unreadablePages: [], notes: "" };
  const seenQ = new Set();
  const seenF = new Set();
  const seenM = new Set();
  for (const p of list) {
    if (!out.title && p.title) out.title = p.title;
    out.sections.push(...p.sections);
    for (const m of p.memorize) {
      const k = m.text.replace(/\s+/g, " ").toLowerCase();
      if (seenM.has(k)) continue;
      seenM.add(k); out.memorize.push(m);
    }
    for (const q of p.questions) {
      const k = normQ(q.q);
      if (seenQ.has(k) || isNearDup(k, out.questions)) continue;
      seenQ.add(k); out.questions.push(q);
    }
    for (const f of p.flashcards) {
      const k = f.front.replace(/\s+/g, " ").toLowerCase();
      if (seenF.has(k)) continue;
      seenF.add(k); out.flashcards.push(f);
    }
    out.unreadablePages.push(...p.unreadablePages);
    if (p.notes) out.notes = out.notes ? out.notes + " | " + p.notes : p.notes;
  }
  out.unreadablePages = [...new Set(out.unreadablePages)].sort((a, b) => a - b);
  out.questions = out.questions.map((q, i) => ({ ...q, id: `q${i + 1}` }));
  if (!out.title) out.title = `درس صفحات ${fallback.from}–${fallback.to}`;
  return out;
}

/* ---------- models ---------- */

export async function listModels(key) {
  const res = await fetch(`${API}/models?pageSize=200&key=${encodeURIComponent(key)}`);
  if (!res.ok) {
    let payload = null;
    try { payload = await res.json(); } catch (_) { /* ignore */ }
    throw describeHttpError(res.status, payload, "models.list");
  }
  const data = await res.json();
  const models = (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => String(m.name || "").replace(/^models\//, ""))
    .filter((n) => n && !/embedding|image|tts|transcribe|live|native-audio|computer|nano-banana|omni/i.test(n));
  return models;
}

export function pickModel(available) {
  for (const m of MODEL_ORDER) if (available.includes(m)) return m;
  const flash = available.filter((m) => /flash/i.test(m)).sort().pop();
  return flash || available[0] || MODEL_ORDER[0];
}
