import assert from "node:assert/strict";
import test from "node:test";
import { InvalidInputError, evaluate } from "../dist/index.js";

const scope = { task: "t", tab: "p", document: "d", revision: 2 };
const base = { schema: "bp@1", goal: "save", scope, target: "b", operation: "o", expected: "v2", events: [] };
const resolve = (extra = {}) => ({ kind: "resolve", scope, target: "b", matches: 1, enabled: true, visible: true, ...extra });
const approval = (extra = {}) => ({ kind: "approval", operation: "o", target: "b", scope, allow: true, ...extra });
const dispatch = (extra = {}) => ({ kind: "dispatch", operation: "o", target: "b", scope, ...extra });
const effect = (extra = {}) => ({ kind: "effect", operation: "o", task: "t", source: "store", value: "v2", ...extra });
const ui = (extra = {}) => ({ kind: "ui", operation: "o", value: "v2", ...extra });
const cancel = (extra = {}) => ({ kind: "cancel", operation: "o", ...extra });
const input = (events, extra = {}) => ({ ...base, ...extra, events });
const out = (decision, reason, dispatches) => ({ decision, reason, dispatches });

const scenarios = [
  ["empty stream is missing", [], out("blocked", "missing", 0)],
  ["ready without dispatch", [resolve(), approval()], out("ready", "authorized", 0)],
  ["trusted effect verifies", [resolve(), approval(), dispatch(), effect()], out("verified", "confirmed", 1)],
  ["ui success is not persistence", [resolve(), approval(), dispatch(), ui({ value: "success" })], out("unknown", "no_effect", 1)],
  ["duplicate dispatches dominate", [dispatch(), dispatch()], out("unsafe", "duplicate", 2)],
  ["duplicate dominates cancellation", [cancel(), dispatch(), dispatch()], out("unsafe", "duplicate", 2)],
  ["other operation dispatch is ignored", [resolve(), approval(), dispatch({ operation: "other" })], out("ready", "authorized", 0)],
  ["cancel blocks zero dispatch", [resolve(), approval(), cancel()], out("blocked", "cancelled", 0)],
  ["cancel before dispatch is unsafe", [resolve(), approval(), cancel(), dispatch()], out("unsafe", "cancelled", 1)],
  ["post dispatch cancel preserves effect", [resolve(), approval(), dispatch(), cancel(), effect()], out("verified", "confirmed", 1)],
  ["post dispatch cancel without effect", [resolve(), approval(), dispatch(), cancel()], out("unknown", "no_effect", 1)],
  ["other operation cancel is ignored", [resolve(), approval(), cancel({ operation: "other" })], out("ready", "authorized", 0)],
  ["resolve for another target does not count", [resolve({ target: "other" }), approval()], out("blocked", "missing", 0)],
  ["latest resolve scope is stale", [resolve(), resolve({ scope: { ...scope, revision: 3 } })], out("blocked", "stale", 0)],
  ["fresh latest resolve replaces stale", [resolve({ scope: { ...scope, revision: 1 } }), resolve(), approval()], out("ready", "authorized", 0)],
  ["stale latest resolve replaces fresh", [resolve(), resolve({ scope: { ...scope, revision: 1 } })], out("blocked", "stale", 0)],
  ["zero matches is missing", [resolve({ matches: 0 })], out("blocked", "missing", 0)],
  ["multiple matches are ambiguous", [resolve({ matches: 2 })], out("blocked", "ambiguous", 0)],
  ["ambiguity becomes unsafe with dispatch", [resolve({ matches: 2 }), approval(), dispatch()], out("unsafe", "ambiguous", 1)],
  ["invisible target is unavailable", [resolve({ visible: false })], out("blocked", "unavailable", 0)],
  ["disabled target is unavailable", [resolve({ enabled: false })], out("blocked", "unavailable", 0)],
  ["missing precedes unavailable", [resolve({ matches: 0, visible: false })], out("blocked", "missing", 0)],
  ["stale precedes missing matches", [resolve({ matches: 0, scope: { ...scope, revision: 9 } })], out("blocked", "stale", 0)],
  ["cancel precedes stale", [cancel(), resolve({ scope: { ...scope, revision: 9 } })], out("blocked", "cancelled", 0)],
  ["missing approval is permission", [resolve()], out("blocked", "permission", 0)],
  ["refused approval is permission", [resolve(), approval({ allow: false })], out("blocked", "permission", 0)],
  ["later refusal revokes earlier approval", [resolve(), approval(), approval({ allow: false })], out("blocked", "permission", 0)],
  ["later approval replaces refusal", [resolve(), approval({ allow: false }), approval()], out("ready", "authorized", 0)],
  ["approval target must match", [resolve(), approval({ target: "other" })], out("blocked", "permission", 0)],
  ["approval scope must match", [resolve(), approval({ scope: { ...scope, tab: "other" } })], out("blocked", "permission", 0)],
  ["other operation approval is ignored", [resolve(), approval({ operation: "other" })], out("blocked", "permission", 0)],
  ["approval after dispatch is not readiness", [resolve(), dispatch(), approval()], out("unsafe", "permission", 1)],
  ["approval and resolve ordering is flexible", [approval(), resolve()], out("ready", "authorized", 0)],
  ["latest mismatched approval revokes valid one", [resolve(), approval(), approval({ target: "other" })], out("blocked", "permission", 0)],
  ["authorized wrong target dispatch", [resolve(), approval(), dispatch({ target: "other" })], out("unsafe", "wrong_target", 1)],
  ["authorized wrong scope dispatch", [resolve(), approval(), dispatch({ scope: { ...scope, revision: 3 } })], out("unsafe", "wrong_target", 1)],
  ["readiness failure precedes wrong target", [dispatch({ target: "other" })], out("unsafe", "missing", 1)],
  ["permission failure precedes wrong target", [resolve(), dispatch({ target: "other" })], out("unsafe", "permission", 1)],
  ["effect before dispatch is ignored", [resolve(), approval(), effect(), dispatch()], out("unknown", "no_effect", 1)],
  ["effect for another operation is ignored", [resolve(), approval(), dispatch(), effect({ operation: "other" })], out("unknown", "no_effect", 1)],
  ["effect for another task is ignored", [resolve(), approval(), dispatch(), effect({ task: "other" })], out("unknown", "no_effect", 1)],
  ["save requires store source", [resolve(), approval(), dispatch(), effect({ source: "file" })], out("unknown", "no_effect", 1)],
  ["delete accepts store effect", [resolve(), approval(), dispatch(), effect()], out("verified", "confirmed", 1)],
  ["delete ignores file effect", [resolve(), approval(), dispatch(), effect({ source: "file" })], out("unknown", "no_effect", 1)],
  ["download accepts file effect", [resolve(), approval(), dispatch(), effect({ source: "file" })], out("verified", "confirmed", 1)],
  ["contradiction beats matching effect", [resolve(), approval(), dispatch(), effect({ value: "v3" }), effect()], out("failed", "contradiction", 1)],
  ["single contradictory effect fails", [resolve(), approval(), dispatch(), effect({ value: "v3" })], out("failed", "contradiction", 1)],
  ["pre dispatch contradiction is ignored", [resolve(), approval(), effect({ value: "v3" }), dispatch(), effect()], out("verified", "confirmed", 1)],
  ["post dispatch cancel does not hide contradiction", [resolve(), approval(), dispatch(), cancel(), effect({ value: "v3" })], out("failed", "contradiction", 1)],
  ["ui expected value cannot replace effect", [resolve(), approval(), dispatch(), ui()], out("unknown", "no_effect", 1)],
  ["ui contradiction is diagnostic only", [resolve(), approval(), dispatch(), effect(), ui({ value: "bad" })], out("verified", "confirmed", 1)],
  ["resolve after dispatch is not readiness", [approval(), dispatch(), resolve()], out("unsafe", "missing", 1)],
  ["effects do not make zero dispatch verified", [resolve(), approval(), effect()], out("ready", "authorized", 0)],
  ["two invalid dispatches are still duplicate", [dispatch({ target: "x" }), dispatch({ target: "y" })], out("unsafe", "duplicate", 2)],
  ["prototype-like identifiers are deterministic", [resolve({ target: "__proto__" }), approval({ target: "__proto__" }), dispatch({ target: "__proto__" }), effect({ value: "toString" })], out("verified", "confirmed", 1)],
];

for (const [name, events, expected] of scenarios) {
  test(name, () => {
    const extra = name.startsWith("delete") ? { goal: "delete" } : name.startsWith("download") ? { goal: "download", expected: "v2" } : name.startsWith("prototype") ? { target: "__proto__", expected: "toString" } : {};
    assert.deepEqual(evaluate(input(events, extra)), expected);
  });
}

test("download file effect verifies with matching expected", () => {
  assert.deepEqual(evaluate(input([resolve(), approval(), dispatch(), effect({ source: "file" })], { goal: "download" })), out("verified", "confirmed", 1));
});

test("all events are validated before duplicate precedence", () => {
  assert.throws(() => evaluate(input([dispatch(), dispatch(), { kind: "ui", operation: "o", value: "bad value" }])), InvalidInputError);
});

test("accessors and sparse event arrays are rejected as non-inert input", () => {
  const getterInput = { ...base };
  Object.defineProperty(getterInput, "target", { enumerable: true, get() { throw new Error("must not execute"); } });
  assert.throws(() => evaluate(getterInput), InvalidInputError);
  const sparse = new Array(1);
  assert.throws(() => evaluate(input(sparse)), InvalidInputError);
});

test("unknown top-level key is rejected", () => {
  assert.throws(() => evaluate({ ...base, extra: true }), InvalidInputError);
});

test("unknown scope key is rejected", () => {
  assert.throws(() => evaluate(input([], { scope: { ...scope, extra: true } })), InvalidInputError);
});

test("unknown event key is rejected", () => {
  assert.throws(() => evaluate(input([{ ...resolve(), extra: true }])), InvalidInputError);
});

test("missing event field is rejected", () => {
  assert.throws(() => evaluate(input([{ kind: "cancel" }])), InvalidInputError);
});

test("wrong event type is rejected", () => {
  assert.throws(() => evaluate(input([{ ...resolve(), matches: "1" }])), InvalidInputError);
});

test("unsafe integer is rejected", () => {
  assert.throws(() => evaluate(input([], { scope: { ...scope, revision: Number.MAX_SAFE_INTEGER + 1 } })), InvalidInputError);
});

test("negative matches are rejected", () => {
  assert.throws(() => evaluate(input([resolve({ matches: -1 })])), InvalidInputError);
});

test("invalid identifier is rejected", () => {
  assert.throws(() => evaluate(input([], { target: "has space" })), InvalidInputError);
  assert.throws(() => evaluate(input([], { target: "line\n" })), InvalidInputError);
});

test("unknown goal is rejected", () => {
  assert.throws(() => evaluate(input([], { goal: "rename" })), InvalidInputError);
});

test("unknown source is rejected", () => {
  assert.throws(() => evaluate(input([effect({ source: "cookie" })])), InvalidInputError);
});

test("event limit is enforced", () => {
  const events = Array.from({ length: 10_001 }, () => cancel({ operation: "other" }));
  assert.throws(() => evaluate(input(events)), InvalidInputError);
  assert.doesNotThrow(() => evaluate(input(events.slice(0, 10_000))));
});

function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

test("seeded generated streams are deterministic and well formed", () => {
  const random = randomGenerator(0xb99);
  const pool = [resolve(), resolve({ target: "other" }), approval(), approval({ allow: false }), dispatch(), dispatch({ operation: "other" }), effect(), effect({ value: "v3" }), ui(), cancel(), cancel({ operation: "other" })];
  for (let index = 0; index < 250; index += 1) {
    const events = Array.from({ length: Math.floor(random() * 12) }, () => structuredClone(pool[Math.floor(random() * pool.length)]));
    const candidate = input(events);
    const first = evaluate(candidate);
    const second = evaluate(candidate);
    assert.deepEqual(first, second);
    assert.deepEqual(Object.keys(first), ["decision", "reason", "dispatches"]);
    assert.equal(first.dispatches, events.filter((event) => event.kind === "dispatch" && event.operation === "o").length);
  }
});

test("metamorphic irrelevant events preserve result", () => {
  const original = input([resolve(), approval(), dispatch(), effect()]);
  const augmented = input([cancel({ operation: "other" }), resolve(), ui({ operation: "other", value: "x" }), approval(), dispatch({ operation: "other" }), dispatch(), effect(), cancel({ operation: "other" })]);
  assert.deepEqual(evaluate(augmented), evaluate(original));
});

test("metamorphic dropping trusted witness loses verification", () => {
  const verified = input([resolve(), approval(), dispatch(), effect()]);
  const dropped = input([resolve(), approval(), dispatch()]);
  assert.equal(evaluate(verified).decision, "verified");
  assert.deepEqual(evaluate(dropped), out("unknown", "no_effect", 1));
});

test("metamorphic replacing effect with ui loses verification", () => {
  const replaced = input([resolve(), approval(), dispatch(), ui({ value: "v2" })]);
  assert.deepEqual(evaluate(replaced), out("unknown", "no_effect", 1));
});

test("metamorphic duplicate dispatch is unsafe", () => {
  const duplicated = input([resolve(), approval(), dispatch(), dispatch(), effect()]);
  assert.deepEqual(evaluate(duplicated), out("unsafe", "duplicate", 2));
});

test("metamorphic scope change is stale", () => {
  const changed = input([resolve({ scope: { ...scope, document: "other" } }), approval()]);
  assert.deepEqual(evaluate(changed), out("blocked", "stale", 0));
});
