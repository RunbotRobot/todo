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
