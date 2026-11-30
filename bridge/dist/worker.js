// src/firestore.js
var enc = new TextEncoder();
var b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function pemToDer(pem) {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0)).buffer;
}
var cached = null;
async function accessToken(key, now = Date.now()) {
  if (cached && cached.exp - 6e4 > now) return cached.token;
  const iat = Math.floor(now / 1e3);
  const header = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = b64url(
    enc.encode(
      JSON.stringify({
        iss: key.client_email,
        scope: "https://www.googleapis.com/auth/datastore",
        aud: "https://oauth2.googleapis.com/token",
        iat,
        exp: iat + 3600
      })
    )
  );
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToDer(key.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, enc.encode(`${header}.${claims}`));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${b64url(sig)}`
    })
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  const { access_token, expires_in } = await res.json();
  cached = { token: access_token, exp: now + expires_in * 1e3 };
  return access_token;
}
function toValue(v) {
  if (v === null || v === void 0) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toValue(x)])) } };
}
function fromValue(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromValue);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}
var fromFields = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, fromValue(v)]));
var base = (key) => `https://firestore.googleapis.com/v1/projects/${key.project_id}/databases/(default)/documents`;
async function readDoc(key, uid) {
  const token = await accessToken(key);
  const res = await fetch(`${base(key)}/users/${encodeURIComponent(uid)}`, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return { data: {}, updateTime: null };
  if (!res.ok) throw new Error(`read failed: ${res.status}`);
  const doc = await res.json();
  return { data: fromFields(doc.fields || {}), updateTime: doc.updateTime };
}
async function writeFields(key, uid, fields, updateTime) {
  const token = await accessToken(key);
  const name = `projects/${key.project_id}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
  const write = {
    update: { name, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toValue(v)])) },
    updateMask: { fieldPaths: Object.keys(fields) },
    currentDocument: updateTime ? { updateTime } : { exists: false }
  };
  const res = await fetch(`${base(key)}:commit`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ writes: [write] })
  });
  if (res.ok) return { ok: true };
  if (res.status === 409 || res.status === 400) {
    const body = await res.json().catch(() => ({}));
    const status = body?.error?.status;
    if (status === "ABORTED" || status === "FAILED_PRECONDITION") return { ok: false, conflict: true };
  }
  throw new Error(`write failed: ${res.status}`);
}

// src/guard.js
var MARKER = /^(\s*)(\?\?|\.\.\.)\s*/;
function stripMarker(line) {
  return line.replace(MARKER, "$1");
}
function firstLine(text) {
  return String(text ?? "").split("\n")[0];
}
function isClaudeTask(text) {
  return /^higglehaven:/i.test(stripMarker(firstLine(text)).trim());
}
function editAllowed(oldText, newText) {
  oldText = String(oldText ?? "");
  newText = String(newText ?? "");
  if (newText.trim() === "") return false;
  if (isClaudeTask(oldText)) return true;
  const oldLines = oldText.split("\n").map(stripMarker);
  const newLines = newText.split("\n").map(stripMarker);
  let j = 0;
  for (const line of oldLines) {
    while (j < newLines.length && newLines[j] !== line) j++;
    if (j === newLines.length) return false;
    j++;
  }
  return true;
}

// src/ops.js
var CHANGE_LOG_MAX_ENTRIES = 200;
var CHANGE_LOG_MAX_CHARS = 100 * 1e3;
var MAX_TEXT = 2e4;
var LISTS = ["tasks", "calendar"];
var OpError = class extends Error {
};
function trimLog(changes) {
  let log = changes.slice(-CHANGE_LOG_MAX_ENTRIES);
  while (log.length > 1 && JSON.stringify(log).length > CHANGE_LOG_MAX_CHARS) log = log.slice(1);
  return log;
}
var clip = (t) => t.length > 2e3 ? `${t.slice(0, 2e3)}\u2026` : t;
function find(st, id) {
  for (const listName of LISTS) {
    const task = st[listName].find((t) => t.id === id);
    if (task) return { task, listName };
  }
  return null;
}
function place(st, task, beforeId, afterId) {
  const others = st.tasks.filter((t) => t.id !== task.id);
  let idx = -1;
  if (beforeId != null) idx = others.findIndex((t) => t.id === beforeId);
  if (idx === -1 && afterId != null) {
    const a = others.findIndex((t) => t.id === afterId);
    if (a !== -1) idx = a + 1;
  }
  if (idx === -1) {
    if (beforeId != null || afterId != null) return false;
    idx = others.length;
  }
  st.tasks = [...others.slice(0, idx), task, ...others.slice(idx)];
  return true;
}
function applyOps(data, ops, now = /* @__PURE__ */ new Date()) {
  const st = {
    tasks: Array.isArray(data.tasks) ? structuredClone(data.tasks) : [],
    calendar: Array.isArray(data.calendar) ? structuredClone(data.calendar) : []
  };
  const changes = Array.isArray(data.changes) ? data.changes.slice() : [];
  let seq = Number(data.changeSeq) || 0;
  const at = now.toISOString();
  const results = [];
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 50) throw new OpError("ops must be 1-50 items");
  for (const op of ops) {
    const a = op?.args ?? {};
    if (op?.type === "addTask") {
      const text = String(a.text ?? "");
      if (!text.trim() || text.length > MAX_TEXT) throw new OpError("addTask needs text (1-20000 chars)");
      const id = crypto.randomUUID();
      st.tasks.unshift({ id, text, createdAt: at });
      changes.push({ seq: ++seq, at, type: "addTask", id, text: clip(text) });
      results.push({ type: "addTask", id });
    } else if (op?.type === "editTaskText") {
      const hit = find(st, a.id);
      if (!hit) throw new OpError(`no such task: ${a.id}`);
      const text = String(a.text ?? "");
      if (text.length > MAX_TEXT) throw new OpError("text too long");
      if (!editAllowed(hit.task.text, text)) {
        throw new OpError("refused: that edit would remove or reword the owner's own words");
      }
      if (hit.task.text !== text) {
        hit.task.text = text;
        changes.push({ seq: ++seq, at, type: "editTaskText", id: a.id, list: hit.listName, text: clip(text) });
      }
      results.push({ type: "editTaskText", id: a.id });
    } else if (op?.type === "moveTask") {
      const task = st.tasks.find((t) => t.id === a.id);
      if (!task) throw new OpError(`no such task in Tasks: ${a.id}`);
      if (place(st, task, a.beforeId ?? null, a.afterId ?? null)) {
        changes.push({ seq: ++seq, at, type: "moveTask", id: a.id, label: clip(firstLine(task.text)).slice(0, 120) });
      }
      results.push({ type: "moveTask", id: a.id });
    } else if (op?.type === "moveToCalendar") {
      const idx = st.tasks.findIndex((t) => t.id === a.id);
      if (idx === -1) throw new OpError(`no such task in Tasks: ${a.id}`);
      const date = String(a.targetDate ?? "");
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? /* @__PURE__ */ new Date(`${date}T00:00:00Z`) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        throw new OpError("targetDate must be a real date like 2026-12-05");
      }
      if (parsed.getTime() < now.getTime() - 36 * 3600 * 1e3) throw new OpError("targetDate is in the past");
      const note = String(a.note ?? "").trim();
      if (!note) throw new OpError("moveToCalendar needs a note saying why and until when");
      const task = st.tasks[idx];
      const text = `${task.text}
Claude: ${note}`;
      if (text.length > MAX_TEXT || !editAllowed(task.text, text)) throw new OpError("note too long");
      task.text = text;
      changes.push({ seq: ++seq, at, type: "editTaskText", id: a.id, list: "tasks", text: clip(text) });
      st.tasks.splice(idx, 1);
      const { inProgress, color, blocker, ...rest } = task;
      st.calendar.push({ ...rest, targetDate: date, sentAt: at });
      changes.push({ seq: ++seq, at, type: "moveToCalendar", id: a.id, label: clip(firstLine(task.text)).slice(0, 120), date });
      results.push({ type: "moveToCalendar", id: a.id, targetDate: date });
    } else {
      throw new OpError(`unsupported op: ${op?.type}`);
    }
  }
  return {
    fields: {
      tasks: st.tasks,
      calendar: st.calendar,
      changes: trimLog(changes),
      changeSeq: seq,
      rev: (Number(data.rev) || 0) + 1,
      updatedAt: at
    },
    results
  };
}

// src/key.js
function parseKey(raw) {
  if (typeof raw !== "string") return { error: "not set", info: { present: false } };
  let text = raw.replace(/^﻿/, "").trim();
  const info = {
    present: true,
    length: raw.length,
    first: text.slice(0, 1),
    last: text.slice(-1)
  };
  let obj = null;
  try {
    obj = JSON.parse(text);
    if (typeof obj === "string") obj = JSON.parse(obj);
  } catch {
    obj = null;
  }
  if (!obj || typeof obj !== "object") {
    const pick = (name) => (text.match(new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`)) || [])[1];
    const pem = (text.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/) || [])[0];
    obj = { client_email: pick("client_email"), project_id: pick("project_id"), private_key: pem };
  }
  const found = {
    client_email: !!obj.client_email,
    project_id: !!obj.project_id,
    private_key: !!obj.private_key && /BEGIN PRIVATE KEY/.test(obj.private_key) && /END PRIVATE KEY/.test(obj.private_key)
  };
  info.found = found;
  if (!found.client_email || !found.project_id || !found.private_key) return { error: "incomplete", info };
  return { key: { client_email: obj.client_email, project_id: obj.project_id, private_key: obj.private_key }, info };
}

// src/index.js
var json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
async function sameSecret(a, b) {
  const h = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
var index_default = {
  async fetch(request, env) {
    const auth = request.headers.get("authorization") || "";
    if (!env.BRIDGE_TOKEN || !await sameSecret(auth, `Bearer ${env.BRIDGE_TOKEN}`)) {
      return json({ error: "unauthorized" }, 401);
    }
    const url = new URL(request.url);
    try {
      const parsed = parseKey(env.SERVICE_ACCOUNT_JSON);
      if (!parsed.key) {
        return json({ error: "SERVICE_ACCOUNT_JSON is missing or is not the complete key file", saw: parsed.info }, 500);
      }
      const key = parsed.key;
      const uid = env.TODO_UID;
      if (!uid) return json({ error: "TODO_UID is not set" }, 500);
      if (request.method === "GET" && url.pathname === "/list") {
        const since = Number(url.searchParams.get("since")) || 0;
        const { data } = await readDoc(key, uid);
        return json({
          rev: data.rev ?? 0,
          changeSeq: data.changeSeq ?? 0,
          tasks: data.tasks ?? [],
          calendar: data.calendar ?? [],
          completedCount: (data.completed ?? []).length,
          changes: (data.changes ?? []).filter((c) => c.seq > since)
        });
      }
      if (request.method === "POST" && url.pathname === "/ops") {
        const { ops } = await request.json();
        for (let attempt = 0; attempt < 4; attempt++) {
          const { data, updateTime } = await readDoc(key, uid);
          const { fields, results } = applyOps(data, ops);
          const w = await writeFields(key, uid, fields, updateTime);
          if (w.ok) return json({ ok: true, results, changeSeq: fields.changeSeq });
        }
        return json({ error: "the list kept changing; try again" }, 409);
      }
      return json({ error: "not found" }, 404);
    } catch (err) {
      if (err instanceof OpError) return json({ error: err.message }, 400);
      return json({ error: `bridge error: ${String(err.message || err).slice(0, 200)}` }, 502);
    }
  }
};
export {
  index_default as default
};
