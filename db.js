/* db.js — local storage for books, lessons, review state. IndexedDB, nothing leaves the device. */

const DB_NAME = "dars-db";
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("books")) db.createObjectStore("books", { keyPath: "id" });
      if (!db.objectStoreNames.contains("lessons")) {
        const s = db.createObjectStore("lessons", { keyPath: "id" });
        s.createIndex("bookId", "bookId");
      }
      if (!db.objectStoreNames.contains("cards")) {
        const s = db.createObjectStore("cards", { keyPath: "id" });
        s.createIndex("lessonId", "lessonId");
        s.createIndex("dueAt", "dueAt");
      }
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    try { out = fn(s); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(out && out.__req ? out.__req.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const req = (r) => ({ __req: r });

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- books ---------- */

export async function addBook({ name, blob, numPages, lang, toc, lessons }) {
  const book = {
    id: uid(), name, numPages, lang: lang || "ar", toc: toc || [], lessons: lessons || [],
    size: blob ? blob.size : 0, createdAt: Date.now(), lastOpened: Date.now()
  };
  await tx("books", "readwrite", (s) => { s.put({ ...book, blob }); return null; });
  return book;
}

export async function listBooks() {
  const all = await tx("books", "readonly", (s) => req(s.getAll()));
  return (all || []).map(({ blob, ...b }) => ({ ...b, hasBlob: !!blob })).sort((a, b) => b.lastOpened - a.lastOpened);
}

export async function getBook(id) {
  return tx("books", "readonly", (s) => req(s.get(id)));
}

export async function saveBook(book) {
  const full = await getBook(book.id);
  if (!full) return;
  await tx("books", "readwrite", (s) => { s.put({ ...full, ...book }); return null; });
}

export async function touchBook(id) {
  const b = await getBook(id);
  if (!b) return;
  b.lastOpened = Date.now();
  await tx("books", "readwrite", (s) => { s.put(b); return null; });
}

export async function deleteBook(id) {
  const lessons = await listLessons(id);
  for (const l of lessons) await deleteLesson(l.id);
  await tx("books", "readwrite", (s) => { s.delete(id); return null; });
}

/* ---------- lessons ---------- */

export async function saveLesson(lesson) {
  await tx("lessons", "readwrite", (s) => { s.put(lesson); return null; });
  return lesson;
}

export async function getLesson(id) {
  return tx("lessons", "readonly", (s) => req(s.get(id)));
}

export async function listLessons(bookId) {
  if (bookId) {
    const all = await tx("lessons", "readonly", (s) => req(s.index("bookId").getAll(bookId)));
    return (all || []).sort((a, b) => a.from - b.from);
  }
  return (await tx("lessons", "readonly", (s) => req(s.getAll()))) || [];
}

export async function deleteLesson(id) {
  const cards = await tx("cards", "readonly", (s) => req(s.index("lessonId").getAll(id)));
  await tx("cards", "readwrite", (s) => { (cards || []).forEach((c) => s.delete(c.id)); return null; });
  await tx("lessons", "readwrite", (s) => { s.delete(id); return null; });
}

/* ---------- review cards ---------- */

export async function seedCards(lesson) {
  const existing = await tx("cards", "readonly", (s) => req(s.index("lessonId").getAll(lesson.id)));
  const have = new Set((existing || []).map((c) => c.qid));
  const now = Date.now();
  const rows = (lesson.questions || [])
    .filter((q) => !have.has(q.id))
    .map((q) => ({
      id: `${lesson.id}:${q.id}`, lessonId: lesson.id, bookId: lesson.bookId, qid: q.id,
      section: q.section || "", dueAt: now, interval: 0, ease: 2.3, reps: 0, lapses: 0,
      right: 0, wrong: 0, lastSeen: 0, seen: false
    }));
  if (!rows.length) return 0;
  await tx("cards", "readwrite", (s) => { rows.forEach((r) => s.put(r)); return null; });
  return rows.length;
}

export async function getCard(lessonId, qid) {
  return tx("cards", "readonly", (s) => req(s.get(`${lessonId}:${qid}`)));
}

export async function saveCard(card) {
  await tx("cards", "readwrite", (s) => { s.put(card); return null; });
  return card;
}

export async function allCards() {
  return (await tx("cards", "readonly", (s) => req(s.getAll()))) || [];
}

export async function dueCards(now = Date.now()) {
  const all = await allCards();
  return all.filter((c) => c.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt);
}

export async function lessonCards(lessonId) {
  return (await tx("cards", "readonly", (s) => req(s.index("lessonId").getAll(lessonId)))) || [];
}

/* ---------- backup ---------- */

export async function exportAll() {
  const books = (await tx("books", "readonly", (s) => req(s.getAll()))) || [];
  const lessons = await listLessons();
  const cards = await allCards();
  return {
    app: "dars", version: 1, exportedAt: new Date().toISOString(),
    books: books.map(({ blob, ...b }) => b), lessons, cards
  };
}

export async function importAll(data) {
  if (!data || data.app !== "dars") throw new Error("الملف مش نسخة احتياطية من دَرس.");
  let n = 0;
  for (const l of data.lessons || []) { await saveLesson(l); n++; }
  for (const c of data.cards || []) { await saveCard(c); }
  for (const b of data.books || []) {
    const old = await getBook(b.id);
    await tx("books", "readwrite", (s) => { s.put({ ...b, blob: old ? old.blob : undefined }); return null; });
  }
  return n;
}

export async function logAttempt(ok) {
  const day = new Date().toISOString().slice(0, 10);
  const cur = (await tx("meta", "readonly", (s) => req(s.get("log")))) || { k: "log", days: {} };
  const d = cur.days[day] || { r: 0, w: 0 };
  if (ok) d.r++; else d.w++;
  cur.days[day] = d;
  const keys = Object.keys(cur.days).sort();
  while (keys.length > 60) delete cur.days[keys.shift()];
  await tx("meta", "readwrite", (s) => { s.put(cur); return null; });
  return cur.days;
}

export async function getLog() {
  const cur = (await tx("meta", "readonly", (s) => req(s.get("log")))) || { days: {} };
  return cur.days || {};
}

export async function usage() {
  if (navigator.storage && navigator.storage.estimate) {
    try {
      const e = await navigator.storage.estimate();
      return { used: e.usage || 0, quota: e.quota || 0 };
    } catch (_) { /* ignore */ }
  }
  return { used: 0, quota: 0 };
}
