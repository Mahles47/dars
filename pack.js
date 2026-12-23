/* pack.js — builds the self-contained study pack HTML (offline, no external requests). */

const esc = (s) => String(s == null ? "" : s)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

const TYPE_LABEL = {
  fact: "حقائق", number: "أرقام", name: "أسماء", date: "تواريخ", place: "أماكن"
};
const TYPE_ORDER = ["fact", "number", "name", "date", "place"];

export function buildPackHtml({ pack, meta, fontCss = "" }) {
  const p = pack || {};
  const sections = Array.isArray(p.sections) ? p.sections : [];
  const memorize = Array.isArray(p.memorize) ? p.memorize : [];
  const questions = Array.isArray(p.questions) ? p.questions : [];
  const flashcards = Array.isArray(p.flashcards) ? p.flashcards : [];
  const unreadable = Array.isArray(p.unreadablePages) ? p.unreadablePages : [];

  const title = (p.title && String(p.title).trim()) || meta.title || "حزمة مذاكرة";
  const metaLine = [
    meta.book ? esc(meta.book) : "",
    meta.pages ? `صفحات ${esc(meta.pages)}` : "",
    meta.level ? `شرح ${esc(meta.level)}` : "",
    meta.date ? esc(meta.date) : ""
  ].filter(Boolean).join(" · ");

  const toc = sections.map((s, i) =>
    `<a class="toc-i" href="#s${i}"><span class="toc-n">${String(i + 1).padStart(2, "0")}</span><span>${esc(s.heading || "قسم")}</span></a>`
  ).join("");

  const sectionsHtml = sections.map((s, i) => `
    <section class="sec" id="s${i}">
      <div class="sec-head"><span class="sec-n">${String(i + 1).padStart(2, "0")}</span><h2>${esc(s.heading || "قسم")}</h2></div>
      ${s.summary ? `<p class="sum">${esc(s.summary)}</p>` : ""}
      ${(Array.isArray(s.points) && s.points.length
        ? `<ul class="pts">${s.points.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
        : "")}
    </section>`).join("");

  const groups = TYPE_ORDER
    .map((t) => ({ t, items: memorize.filter((m) => (m.type || "fact") === t) }))
    .filter((g) => g.items.length);

  const memHtml = groups.map((g) => `
    <div class="mem-g">
      <h3>${TYPE_LABEL[g.t]}</h3>
      <ul>${g.items.map((m) => `<li>${esc(m.text)}${m.page ? `<span class="pg">ص ${esc(m.page)}</span>` : ""}</li>`).join("")}</ul>
    </div>`).join("");

  const qHtml = questions.map((q, i) => {
    const opts = Array.isArray(q.options) ? q.options : [];
    const ans = Number(q.answer);
    return `
    <article class="q" data-q="${i}" data-ans="${Number.isFinite(ans) ? ans : 0}">
      <div class="q-head"><span class="q-n">${i + 1}</span><p class="q-t">${esc(q.q)}</p></div>
      <div class="opts">
        ${opts.map((o, oi) => `<button class="opt" type="button" data-i="${oi}"><span class="opt-k">${q.type === "tf" ? "" : (["أ", "ب", "ج", "د", "هـ"][oi] || oi + 1)}</span><span class="opt-t">${esc(o)}</span></button>`).join("")}
      </div>
      <div class="why" hidden>
        <p><b>الإجابة:</b> ${esc(opts[Number.isFinite(ans) ? ans : 0] || "")}</p>
        ${q.why ? `<p class="why-t">${esc(q.why)}</p>` : ""}
        ${q.page ? `<p class="why-p">صفحة ${esc(q.page)}</p>` : ""}
      </div>
    </article>`;
  }).join("");

  const fcHtml = flashcards.map((f, i) => `
    <button class="fc" type="button" data-fc="${i}">
      <span class="fc-face fc-front">${esc(f.front)}</span>
      <span class="fc-face fc-back">${esc(f.back)}</span>
    </button>`).join("");

  const keyHtml = questions.map((q, i) => {
    const opts = Array.isArray(q.options) ? q.options : [];
    const ans = Number(q.answer);
    return `<li><span class="k-n">${i + 1}</span><span class="k-a">${q.type === "tf" ? "" : (["أ", "ب", "ج", "د", "هـ"][ans] || ans + 1)}</span><span class="k-t">${esc(opts[ans] || "")}</span></li>`;
  }).join("");

  const warnHtml = unreadable.length
    ? `<div class="warn"><b>صفحات اتخطت:</b> <span dir="ltr">${unreadable.join(", ")}</span> — الصور دي مقروءتش بوضوح، فمفيش حاجة اتاخدت منها.</div>`
    : "";

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
${fontCss}
:root{
  --ink:#0f1b2d;--paper:#f7f4ed;--card:#fffdf8;--line:#e3dccd;--text:#18212f;--muted:#6b7285;
  --gold:#b8873b;--ok:#2c7a5b;--bad:#a8423a;--radius:16px;
}
html[data-theme="dark"]{--ink:#e7eaf1;--paper:#101724;--card:#151e2e;--line:#27334a;--text:#e7eaf1;--muted:#98a1b4;--gold:#d9ab63}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--text);font-family:"PlexArabic","Noto Naskh Arabic",system-ui,-apple-system,sans-serif;line-height:1.85;-webkit-font-smoothing:antialiased}
.wrap{max-width:720px;margin:0 auto;padding:0 18px 60px}
header.top{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--paper) 94%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);padding:12px 0 9px;margin-bottom:16px}
.bar{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
h1{font-size:1.12rem;margin:0;font-weight:700;letter-spacing:-.2px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.meta{font-size:.74rem;color:var(--muted);margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tools{display:flex;gap:6px;flex:0 0 auto}
.tool{border:1px solid var(--line);background:var(--card);color:var(--text);border-radius:9px;padding:6px 10px;font-family:inherit;font-size:.76rem;cursor:pointer;white-space:nowrap}
.warn{margin:0 0 16px;background:#fbeee0;border:1px solid #ecd3b3;color:#7a4a15;border-radius:12px;padding:11px 13px;font-size:.85rem}
html[data-theme="dark"] .warn{background:#2a2118;border-color:#4a3a24;color:#e2c79a}
.tocbox{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px;margin-bottom:20px}
.tocbox h2{font-size:.82rem;color:var(--muted);font-weight:500;margin:0 0 8px}
.toc-i{display:flex;gap:10px;align-items:baseline;color:var(--text);text-decoration:none;padding:6px 0;font-size:.9rem;border-bottom:1px solid var(--line)}
.toc-i:last-child{border-bottom:0}
.toc-n{color:var(--gold);font-size:.72rem;font-variant-numeric:tabular-nums;min-width:20px}
.sec{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px 18px;margin-bottom:14px;scroll-margin-top:132px}
.sec-head{display:flex;gap:10px;align-items:baseline;margin-bottom:8px}
.sec-n{color:var(--gold);font-size:.72rem;font-variant-numeric:tabular-nums}
.sec h2{font-size:1.05rem;margin:0;font-weight:600}
.sum{margin:0;font-size:.95rem}
.pts{margin:8px 0 0;padding-inline-start:18px;font-size:.92rem}
.pts li{margin:5px 0}
h2.blk{font-size:.95rem;margin:26px 0 10px;color:var(--muted);font-weight:500}
.mem-g{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px;margin-bottom:10px}
.mem-g h3{font-size:.85rem;margin:0 0 6px;color:var(--gold);font-weight:600}
.mem-g ul{margin:0;padding-inline-start:16px;font-size:.92rem}
.mem-g li{margin:5px 0}
.pg{color:var(--muted);font-size:.72rem;margin-inline-start:6px}
.q{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:15px 16px;margin-bottom:10px}
.q-head{display:flex;gap:10px;align-items:baseline;margin-bottom:10px}
.q-n{color:var(--gold);font-size:.75rem;font-variant-numeric:tabular-nums;min-width:18px}
.q-t{margin:0;font-size:.96rem;font-weight:500}
.opts{display:flex;flex-direction:column;gap:6px}
.opt{display:flex;gap:10px;align-items:flex-start;text-align:right;background:transparent;border:1px solid var(--line);border-radius:11px;padding:10px 12px;font-family:inherit;font-size:.9rem;color:var(--text);cursor:pointer;line-height:1.6}
.opt:hover{border-color:var(--gold)}
.opt-k{color:var(--muted);font-size:.75rem;min-width:14px;padding-top:3px}
.opt.is-right{border-color:var(--ok);background:color-mix(in srgb,var(--ok) 10%,transparent)}
.opt.is-wrong{border-color:var(--bad);background:color-mix(in srgb,var(--bad) 9%,transparent)}
.why{margin-top:10px;border-top:1px dashed var(--line);padding-top:9px;font-size:.86rem}
.why p{margin:3px 0}
.why-t{color:var(--text)}
.why-p{color:var(--muted);font-size:.75rem}
.fcs{display:grid;grid-template-columns:1fr;gap:10px}
.fc{position:relative;min-height:96px;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;font-family:inherit;font-size:.95rem;color:var(--text);cursor:pointer;text-align:center;display:grid;place-items:center;transition:border-color .15s}
.fc.is-open{border-color:var(--gold)}
.fc-face{grid-area:1/1}
.fc-front{font-weight:500}
.fc-back{display:none;color:var(--muted);font-size:.9rem;line-height:1.8}
.fc.is-open .fc-front{display:none}
.fc.is-open .fc-back{display:block}
.keybox{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:14px 16px;margin-top:8px}
.keybox ol{list-style:none;margin:0;padding:0;font-size:.88rem}
.keybox li{display:flex;gap:10px;align-items:baseline;padding:5px 0;border-bottom:1px solid var(--line)}
.keybox li:last-child{border-bottom:0}
.k-n{color:var(--muted);font-size:.72rem;min-width:18px;font-variant-numeric:tabular-nums}
.k-a{color:var(--ok);font-weight:600;min-width:16px}
.k-t{flex:1}
footer.bot{margin-top:30px;text-align:center;color:var(--muted);font-size:.72rem}
@media print{
  :root{--paper:#fff;--card:#fff;--line:#ccc;--text:#000;--muted:#555}
  header.top{position:static;border:0;padding:0 0 8px}
  .tools,.tocbox{display:none}
  .q{break-inside:avoid;border:0;border-bottom:1px solid #ddd;border-radius:0;padding:8px 0}
  .opt{pointer-events:none}
  .why{display:block!important}
  .why{border:0;padding-top:2px}
  .sec{break-inside:avoid;border:0;border-bottom:1px solid #ddd;border-radius:0;padding:8px 0}
  .fc{min-height:auto;break-inside:avoid}
  .fc-back{display:block!important}
  .fc-front{font-weight:600}
  body{line-height:1.6}
}
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="bar">
      <h1>${esc(title)}</h1>
      <div class="tools">
        <button class="tool" id="tTheme" type="button">ليلي</button>
        <button class="tool" id="tPrint" type="button">طباعة</button>
      </div>
    </div>
    <div class="meta">${metaLine}</div>
  </header>

  ${warnHtml}

  ${sections.length ? `<nav class="tocbox"><h2>الفهرس</h2>${toc}</nav>` : ""}
  ${sectionsHtml ? `<h2 class="blk">الشرح</h2>${sectionsHtml}` : ""}
  ${memHtml ? `<h2 class="blk">اللي لازم تحفظه</h2>${memHtml}` : ""}
  ${qHtml ? `<h2 class="blk">أسئلة (${questions.length})</h2>${qHtml}` : ""}
  ${keyHtml ? `<h2 class="blk">مفتاح الإجابات</h2><div class="keybox"><ol>${keyHtml}</ol></div>` : ""}
  ${fcHtml ? `<h2 class="blk">كروت مراجعة (${flashcards.length})</h2><div class="fcs">${fcHtml}</div>` : ""}

  <footer class="bot">اتولدت على جهازك من صفحات ${esc(meta.pages || "")} — مفيش حاجة اترفعت لأي سيرفر.</footer>
</div>
<script>
(function(){
  var root=document.documentElement;
  try{var t=localStorage.getItem("dars.pack.theme"); if(t) root.setAttribute("data-theme",t);}catch(e){}
  var btn=document.getElementById("tTheme");
  function label(){ btn.textContent = root.getAttribute("data-theme")==="dark" ? "نهاري" : "ليلي"; }
  label();
  btn.addEventListener("click",function(){
    var next = root.getAttribute("data-theme")==="dark" ? "light":"dark";
    root.setAttribute("data-theme",next);
    try{localStorage.setItem("dars.pack.theme",next);}catch(e){}
    label();
  });
  document.getElementById("tPrint").addEventListener("click",function(){window.print();});

  document.querySelectorAll(".q").forEach(function(q){
    var ans=parseInt(q.getAttribute("data-ans"),10)||0;
    var why=q.querySelector(".why");
    q.querySelectorAll(".opt").forEach(function(o){
      o.addEventListener("click",function(){
        var i=parseInt(o.getAttribute("data-i"),10);
        q.querySelectorAll(".opt").forEach(function(x){x.classList.remove("is-right","is-wrong");});
        o.classList.add(i===ans?"is-right":"is-wrong");
        if(i!==ans){var r=q.querySelector('.opt[data-i="'+ans+'"]'); if(r) r.classList.add("is-right");}
        why.hidden=false;
      });
    });
  });
  document.querySelectorAll(".fc").forEach(function(c){
    c.addEventListener("click",function(){c.classList.toggle("is-open");});
  });
})();
</script>
</body>
</html>`;
}
