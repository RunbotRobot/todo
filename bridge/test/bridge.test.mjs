import test from "node:test";
import assert from "node:assert/strict";
import { editAllowed, stripMarker } from "../src/guard.js";
import { applyOps, OpError } from "../src/ops.js";
import { toValue, fromValue } from "../src/firestore.js";

test("guard: adding a line under the owner's task, and removing ?? , is allowed", () => {
  assert.ok(editAllowed("Deliveries\n?? take this over", "Deliveries\ntake this over\nClaude: yes, done"));
  assert.ok(editAllowed("... buy milk", "buy milk"));
  assert.ok(editAllowed("a\nb", "a\nnew\nb"));
});
test("guard: rewording, deleting a line, or emptying the owner's task is refused", () => {
  assert.ok(!editAllowed("buy milk", "buy oat milk"));
  assert.ok(!editAllowed("a\nb", "a"));
  assert.ok(!editAllowed("a\nb", "b\na"));
  assert.ok(!editAllowed("buy milk", "  "));
});
test("guard: Claude's own higglehaven: tasks can be rewritten freely", () => {
  assert.ok(editAllowed("higglehaven: decide X\nold detail", "higglehaven: decide X\nnew detail"));
});
test("guard: the marker only comes off the start of a line", () => {
  assert.equal(stripMarker("?? why"), "why");
  assert.equal(stripMarker("why ?? not"), "why ?? not");
});

const base = () => ({
  tasks: [{ id: "t1", text: "Deliveries\n?? take over", createdAt: "x" }, { id: "t2", text: "buy milk", createdAt: "x" }],
  calendar: [], completed: [{ id: "c" }], deleted: [], changes: [], changeSeq: 4, rev: 9,
});

test("ops: addTask puts the task on top and logs it like the app does", () => {
  const { fields, results } = applyOps(base(), [{ type: "addTask", args: { text: "higglehaven: hi" } }], new Date("2026-11-30T15:00:00Z"));
  assert.equal(fields.tasks[0].text, "higglehaven: hi");
  assert.equal(fields.tasks[0].id, results[0].id);
  assert.equal(fields.changeSeq, 5);
  assert.equal(fields.rev, 10);
  assert.deepEqual(Object.keys(fields).sort(), ["calendar", "changeSeq", "changes", "rev", "tasks", "updatedAt"]);
  assert.equal(fields.changes.at(-1).type, "addTask");
});
test("ops: editTaskText answers a ?? and a bad edit is refused", () => {
  const ok = applyOps(base(), [{ type: "editTaskText", args: { id: "t1", text: "Deliveries\ntake over\nClaude: ok" } }]);
  assert.equal(ok.fields.tasks[0].text, "Deliveries\ntake over\nClaude: ok");
  assert.throws(() => applyOps(base(), [{ type: "editTaskText", args: { id: "t2", text: "buy beer" } }]), OpError);
});
test("ops: complete/delete are not available at all", () => {
  for (const type of ["completeTask", "deleteTask", "permanentlyDeleteTask", "replaceState", "moveToCalendar"]) {
    assert.throws(() => applyOps(base(), [{ type, args: { id: "t1" } }]), OpError);
  }
});
test("ops: moveTask reorders; a failed op changes nothing (atomic)", () => {
  const { fields } = applyOps(base(), [{ type: "moveTask", args: { id: "t2", beforeId: "t1" } }]);
  assert.deepEqual(fields.tasks.map((t) => t.id), ["t2", "t1"]);
  assert.throws(() => applyOps(base(), [{ type: "moveTask", args: { id: "t2", beforeId: "t1" } }, { type: "bogus" }]), OpError);
});
test("ops: never touches completed or deleted", () => {
  const { fields } = applyOps(base(), [{ type: "addTask", args: { text: "x" } }]);
  assert.ok(!("completed" in fields) && !("deleted" in fields));
});
test("firestore values round-trip", () => {
  const v = { a: "s", b: 3, c: [1, { d: null }], e: true, f: 1.5 };
  assert.deepEqual(fromValue(toValue(v)), v);
});

test("ops: moveToCalendar adds the note, moves it, drops colour/folder, and logs both", () => {
  const data = base();
  data.tasks[1].color = "green";
  const { fields } = applyOps(data, [{ type: "moveToCalendar", args: { id: "t2", targetDate: "2026-12-05", note: "Store is closed until Dec 5." } }], new Date("2026-11-30T16:00:00Z"));
  assert.deepEqual(fields.tasks.map((t) => t.id), ["t1"]);
  const moved = fields.calendar[0];
  assert.equal(moved.text, "buy milk\nClaude: Store is closed until Dec 5.");
  assert.equal(moved.targetDate, "2026-12-05");
  assert.ok(!("color" in moved) && moved.sentAt);
  assert.deepEqual(fields.changes.slice(-2).map((c) => c.type), ["editTaskText", "moveToCalendar"]);
});
test("ops: moveToCalendar refuses a missing note, a bad date, or a past date", () => {
  const t = new Date("2026-11-30T16:00:00Z");
  const go = (args) => applyOps(base(), [{ type: "moveToCalendar", args: { id: "t2", ...args } }], t);
  assert.throws(() => go({ targetDate: "2026-12-05" }), OpError);
  assert.throws(() => go({ targetDate: "2026-02-31", note: "x" }), OpError);
  assert.throws(() => go({ targetDate: "2026-11-01", note: "x" }), OpError);
});

import { parseKey } from "../src/key.js";
const pem = "-----BEGIN PRIVATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----\n";
const good = { type: "service_account", project_id: "p", client_email: "a@p.iam.gserviceaccount.com", private_key: pem };
test("key: plain JSON file contents parse", () => {
  assert.ok(parseKey(JSON.stringify(good, null, 2)).key);
});
test("key: JSON wrapped in quotes once more, or with a BOM and spaces, still parses", () => {
  assert.ok(parseKey(JSON.stringify(JSON.stringify(good))).key);
  assert.ok(parseKey("﻿  " + JSON.stringify(good) + "\n").key);
});
test("key: real line breaks inside the private key (broken JSON) are recovered", () => {
  const broken = `{"project_id":"p","client_email":"a@p.iam.gserviceaccount.com","private_key":"${pem}"}`;
  assert.throws(() => JSON.parse(broken));
  assert.equal(parseKey(broken).key.project_id, "p");
});
test("key: a truncated or missing value reports what it saw, never the contents", () => {
  const cut = JSON.stringify(good).slice(0, 80);
  const r = parseKey(cut);
  assert.equal(r.error, "incomplete");
  assert.ok(!JSON.stringify(r.info).includes("a@p.iam"));
  assert.equal(parseKey(undefined).error, "not set");
});
