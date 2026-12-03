import { getStore } from "@netlify/blobs";
import { timingSafeEqual, randomUUID } from "node:crypto";

// All drugs live in one JSON blob so the page can load everything in one request.
// Writes are semantic operations applied server-side with an ETag check and retry,
// so two people saving at the same time never overwrite each other.
const KEY = "all";
const store = () => getStore({ name: "pharmacy-shelf", consistency: "strong" });

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const str = (v, max = 200) => String(v ?? "").trim().slice(0, max);
const normLoc = (v) => str(v, 40).toUpperCase().replace(/\s+/g, "");
// A drug can sit in several locations. Accepts an array or a string separated by 、 , ; | or newlines.
const LOC_SPLIT = /[、,，;；|\n]+/;
const normLocs = (v) => {
  const list = Array.isArray(v) ? v : String(v ?? "").split(LOC_SPLIT);
  return [...new Set(list.map(normLoc).filter(Boolean))].slice(0, 20);
};
// Older records stored a single `location`; convert them to `locations` on the fly.
function upgrade(d) {
  if (!d || Array.isArray(d.locations)) return d;
  const { location, ...rest } = d;
  return { ...rest, locations: normLocs(location) };
}
const upgradeAll = (items) => Object.fromEntries(Object.entries(items || {}).map(([id, d]) => [id, upgrade(d)]));
const need = (items, id) => { const cur = items[id]; if (!cur) throw new Error("此品項已被其他人刪除"); return cur; };
const flat = (s) => String(s || "").toLowerCase().replace(/[\s\-_.\/]/g, "");
const keyOf = (d) => flat(d.brand) + "|" + flat(d.spec) + "|" + flat(d.name);

// Finds the existing item an import row refers to. Same 商品名＋規格＋學名 is a match.
// When either side has no 學名, 商品名＋規格 alone is enough, as long as it points to
// exactly one item; if it points to several, the row is ambiguous and skipped.
const looseKey = (d) => flat(d.brand) + "|" + flat(d.spec);
function makeMatcher(items) {
  const exact = new Map(), loose = new Map();
  const add = (id, d) => {
    exact.set(keyOf(d), id);
    if (flat(d.brand)) loose.set(looseKey(d), [...new Set([...(loose.get(looseKey(d)) || []), id])]);
  };
  for (const [id, d] of Object.entries(items)) add(id, d);
  return {
    add,
    find(d) {
      const id = exact.get(keyOf(d));
      if (id && items[id]) return { id };
      if (!flat(d.brand)) return { id: null };
      const c = (loose.get(looseKey(d)) || []).filter((i) => items[i] && (!flat(items[i].name) || !flat(d.name)));
      return c.length === 1 ? { id: c[0] } : c.length > 1 ? { ambiguous: true } : { id: null };
    },
  };
}


function passOk(req) {
  const expected = process.env.SHELF_PASSWORD || "";
  const given = req.headers.get("x-shelf-pass") || "";
  if (!expected) return false;
  const a = Buffer.from(expected), b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function clean(d) {
  return { brand: str(d.brand), spec: str(d.spec, 100), name: str(d.name), locations: normLocs(d.locations ?? d.location), note: str(d.note, 300) };
}

function apply(items, op, now) {
  switch (op.op) {
    case "add": {
      const d = clean(op.data || {});
      if (!(d.name || d.brand) || !d.locations.length) throw new Error("商品名或學名，以及至少一個儲位為必填");
      const id = randomUUID();
      items[id] = { ...d, low: false, lowAt: null, createdAt: now, updatedAt: now };
      return id;
    }
    case "edit": {
      const cur = items[op.id];
      if (!cur) throw new Error("此品項已被其他人刪除");
      const d = clean(op.data || {});
      if (!(d.name || d.brand) || !d.locations.length) throw new Error("商品名或學名，以及至少一個儲位為必填");
      items[op.id] = { ...cur, ...d, updatedAt: now };
      return op.id;
    }
    case "low": {
      const cur = items[op.id];
      if (!cur) throw new Error("此品項已被其他人刪除");
      const low = !!op.low;
      items[op.id] = { ...cur, low, lowAt: low ? now : null, updatedAt: now };
      return op.id;
    }
    case "locAdd": {
      const cur = need(items, op.id);
      const loc = normLoc(op.loc);
      if (!loc) throw new Error("請輸入儲位編號");
      items[op.id] = { ...cur, locations: normLocs([...cur.locations, loc]), updatedAt: now };
      return op.id;
    }
    case "locRename": {
      const cur = need(items, op.id);
      const from = normLoc(op.from), to = normLoc(op.to);
      if (!to) throw new Error("請輸入儲位編號");
      const list = cur.locations.includes(from) ? cur.locations.map((l) => (l === from ? to : l)) : [...cur.locations, to];
      items[op.id] = { ...cur, locations: normLocs(list), updatedAt: now };
      return op.id;
    }
    case "locRemove": {
      const cur = need(items, op.id);
      const loc = normLoc(op.loc);
      const list = cur.locations.filter((l) => l !== loc);
      if (!list.length) throw new Error("每項藥品至少要有一個儲位");
      items[op.id] = { ...cur, locations: list, updatedAt: now };
      return op.id;
    }
    case "locRenameAll": {
      // Rename a location for every drug stored there. Renaming onto an existing
      // location merges the two.
      const from = normLoc(op.from), to = normLoc(op.to);
      if (!to) throw new Error("請輸入新的儲位編號");
      let count = 0;
      for (const [id, d] of Object.entries(items)) {
        if (!d.locations.includes(from)) continue;
        items[id] = { ...d, locations: normLocs(d.locations.map((l) => (l === from ? to : l))), updatedAt: now };
        count++;
      }
      return count;
    }
    case "delete":
      delete items[op.id];
      return op.id;
    case "import": {
      // Locations in the file replace an existing item's locations; several rows for the
      // same item within one import are merged into one item with all their locations.
      const m = makeMatcher(items);
      const touched = new Set();
      let added = 0, updated = 0, skipped = 0;
      for (const raw of (op.records || []).slice(0, 5000)) {
        const d = clean(raw);
        if (!(d.name || d.brand) || !d.locations.length) continue;
        const low = !!raw.low;
        const found = m.find(d);
        if (found.ambiguous) { skipped++; continue; }
        const id = found.id;
        if (id) {
          const cur = items[id];
          const locations = touched.has(id) ? normLocs([...cur.locations, ...d.locations]) : d.locations;
          const lowNow = touched.has(id) ? (cur.low || low) : low;
          items[id] = { ...cur, name: cur.name || d.name, locations, note: d.note || cur.note, low: lowNow, lowAt: lowNow ? (cur.lowAt || now) : null, updatedAt: now };
          if (!cur.name && d.name) m.add(id, items[id]);
          if (!touched.has(id)) updated++;
          touched.add(id);
        } else {
          const nid = randomUUID();
          items[nid] = { ...d, low, lowAt: low ? now : null, createdAt: now, updatedAt: now };
          m.add(nid, items[nid]);
          touched.add(nid);
          added++;
        }
      }
      return { added, updated, skipped };
    }
    default:
      throw new Error("未知的操作");
  }
}

export default async (req) => {
  const s = store();

  if (req.method === "GET") {
    const url = new URL(req.url);
    if (url.searchParams.has("check")) {
      if (!passOk(req)) { await new Promise((r) => setTimeout(r, 600)); return json({ ok: false }, 401); }
      return json({ ok: true });
    }
    const entry = await s.getWithMetadata(KEY, { type: "json" });
    const etag = entry?.etag || '"empty"';
    if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
    const items = upgradeAll(entry?.data?.items);
    return json({ items: Object.entries(items).map(([id, d]) => ({ id, ...d })) }, 200, { etag });
  }

  if (req.method === "POST") {
    if (!passOk(req)) { await new Promise((r) => setTimeout(r, 600)); return json({ error: "密碼錯誤" }, 401); }
    let body;
    try { body = await req.json(); } catch { return json({ error: "格式錯誤" }, 400); }
    const ops = Array.isArray(body.ops) ? body.ops.slice(0, 20) : [];
    if (!ops.length) return json({ error: "沒有任何操作" }, 400);

    for (let attempt = 0; attempt < 8; attempt++) {
      const entry = await s.getWithMetadata(KEY, { type: "json" });
      const items = upgradeAll(entry?.data?.items);
      const now = new Date().toISOString();
      let results;
      try { results = ops.map((op) => apply(items, op, now)); }
      catch (e) { return json({ error: e.message }, 409); }
      const opts = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
      const { modified } = await s.setJSON(KEY, { items, savedAt: now }, opts);
      if (modified) return json({ ok: true, results });
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
    }
    return json({ error: "同時有太多人在修改，請再試一次" }, 503);
  }

  return json({ error: "Method not allowed" }, 405);
};

export const config = { path: "/api/drugs" };
