import { editAllowed, firstLine } from "./guard.js";

const CHANGE_LOG_MAX_ENTRIES = 200;
const CHANGE_LOG_MAX_CHARS = 100 * 1000;
const MAX_TEXT = 20000;
const LISTS = ["tasks", "calendar"];

export class OpError extends Error {}

function trimLog(changes) {
  let log = changes.slice(-CHANGE_LOG_MAX_ENTRIES);
  while (log.length > 1 && JSON.stringify(log).length > CHANGE_LOG_MAX_CHARS) log = log.slice(1);
  return log;
}

const clip = (t) => (t.length > 2000 ? `${t.slice(0, 2000)}…` : t);

function find(st, id) {
  for (const listName of LISTS) {
    const task = st[listName].find((t) => t.id === id);
    if (task) return { task, listName };
  }
  return null;
}

// Same placement rule as the app's placeTask.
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

// Only three actions exist here on purpose: add a task, edit a task's text
// (under the guard), and move a task within Tasks. There is no complete,
// delete, pause or send-away action to misuse.
export function applyOps(data, ops, now = new Date()) {
  const st = {
    tasks: Array.isArray(data.tasks) ? structuredClone(data.tasks) : [],
    calendar: Array.isArray(data.calendar) ? structuredClone(data.calendar) : [],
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
      updatedAt: at,
    },
    results,
  };
}
