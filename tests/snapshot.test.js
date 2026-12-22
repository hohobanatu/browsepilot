import assert from "node:assert/strict";
import test from "node:test";
import { createSnapshot, diffSnapshots, serializeSnapshot, snapshotMessage } from "../dist/snapshot.js";

const scope = { task: "t", tab: "p", document: "d", revision: 1 };
const node = (key, extra = {}) => ({
  key,
  role: "button",
  name: key,
  state: [],
  labels: [],
  frame: "main",
  visible: true,
  enabled: true,
  text: key,
  ...extra,
});

test("full snapshot byte count is measured after UTF-8 serialization", () => {
  const snapshot = createSnapshot(scope, [node("save", { text: "héllo 😀" })]);
  const result = snapshotMessage({ scope, base: null, budget: 10_000 }, undefined, snapshot);
  assert.equal(result.kind, "full");
  assert.equal(result.bytes, serializeSnapshot(result.message).byteLength);
  assert.ok(result.bytes > JSON.stringify(result.message).length);
});

test("delta includes changed values and removals", () => {
  const before = createSnapshot(scope, [node("a"), node("b")]);
  const after = createSnapshot(scope, [node("a", { name: "renamed" })]);
  const result = snapshotMessage({ scope, base: before.id, budget: 10_000 }, before, after);
  assert.equal(result.kind, "delta");
  assert.equal(result.message.base, before.id);
  assert.equal(result.message.nodes.length, 1);
  assert.equal(result.message.nodes[0].name, "renamed");
  assert.equal(result.message.removed.length, 1);
});

test("missing base returns a bounded full snapshot", () => {
  const snapshot = createSnapshot(scope, [node("a")]);
  const result = snapshotMessage({ scope, base: "unknown", budget: 10_000 }, undefined, snapshot);
  assert.equal(result.kind, "full");
  assert.equal(result.message.base, null);
  assert.equal(result.message.nodes.length, 1);
});

test("different scope cannot produce a delta", () => {
  const before = createSnapshot(scope, [node("a")]);
  const nextScope = { ...scope, revision: 2 };
  const after = createSnapshot(nextScope, [node("a")]);
  const result = snapshotMessage({ scope: nextScope, base: before.id, budget: 10_000 }, before, after);
  assert.equal(result.kind, "full");
});

test("too-small budget returns explicit required and limit", () => {
  const snapshot = createSnapshot(scope, [node("a")]);
  const result = snapshotMessage({ scope, base: null, budget: 1 }, undefined, snapshot);
  assert.equal(result.kind, "budget_too_small");
  assert.equal(result.limit, 1);
  assert.ok(result.required > 1);
});

test("text and labels are bounded", () => {
  const snapshot = createSnapshot(scope, [node("a", { text: "x".repeat(1000), labels: Array.from({ length: 30 }, (_, i) => String(i)) })]);
  assert.ok(snapshot.nodes[0].text.length <= 240);
  assert.equal(snapshot.nodes[0].labels.length, 20);
});

test("refs are scoped by document revision", () => {
  const first = createSnapshot(scope, [node("a")]);
  const second = createSnapshot({ ...scope, revision: 2 }, [node("a")]);
  assert.notEqual(first.nodes[0].ref, second.nodes[0].ref);
});

test("snapshot metadata preserves intended target and required actions", () => {
  const snapshot = createSnapshot(scope, [node("a")], [], { intendedTarget: "a", requiredActions: ["resolve", "act"] });
  const result = snapshotMessage({ scope, base: null, budget: 10_000, intendedTarget: "a", requiredActions: ["resolve", "act"] }, undefined, snapshot);
  assert.equal(result.message.intendedTarget, "a");
  assert.deepEqual(result.message.requiredActions, ["resolve", "act"]);
  assert.deepEqual(result.message.errors, []);
});

test("diff function exposes stable node identity", () => {
  const before = createSnapshot(scope, [node("a")]);
  const after = createSnapshot(scope, [node("a", { visible: false })]);
  const delta = diffSnapshots(before, after);
  assert.equal(delta.nodes[0].visible, false);
  assert.deepEqual(delta.removed, []);
});
