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

// Only four actions exist here on purpose: add a task, edit a task's text
// (under the guard), move a task within Tasks, and send a task to the
// Calendar with a note. There is no complete, delete or pause action.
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
    } else if (op?.type === "moveToCalendar") {
      // The protocol: when nothing can be done on a task that day, Claude may
      // send it to the Calendar, with a line under it saying why and until when.
      const idx = st.tasks.findIndex((t) => t.id === a.id);
      if (idx === -1) throw new OpError(`no such task in Tasks: ${a.id}`);
      const date = String(a.targetDate ?? "");
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : null;
      if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
        throw new OpError("targetDate must be a real date like 2026-12-05");
      }
      if (parsed.getTime() < now.getTime() - 36 * 3600 * 1000) throw new OpError("targetDate is in the past");
      const note = String(a.note ?? "").trim();
      if (!note) throw new OpError("moveToCalendar needs a note saying why and until when");
      const task = st.tasks[idx];
      const text = `${task.text}\nClaude: ${note}`;
      if (text.length > MAX_TEXT || !editAllowed(task.text, text)) throw new OpError("note too long");
      task.text = text;
      changes.push({ seq: ++seq, at, type: "editTaskText", id: a.id, list: "tasks", text: clip(text) });
      st.tasks.splice(idx, 1);
      // Same shape the app writes: colour, in-progress and folder drop away.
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
      updatedAt: at,
    },
    results,
  };
}
