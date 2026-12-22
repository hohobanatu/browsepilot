import assert from "node:assert/strict";
import test from "node:test";
import { ApprovalService, digestParameters } from "../dist/approval.js";
import { ReplayBrowserPort } from "../dist/adapter/replay.js";
import { BrowserPilot } from "../dist/pilot.js";

const scope = { task: "t", tab: "p", document: "d", revision: 2 };
const targets = new Map([["b", { role: "button", name: "Save" }]]);
const hostEffect = (extra = {}) => ({ sequence: 1, operation: "o", task: "t", source: "store", value: "v2", trust: "host", ...extra });

function setup(options = {}) {
  const approvals = new ApprovalService(() => 100);
  const binding = { goal: "save", operation: "o", target: "b", scope, parameterDigest: digestParameters({ id: "r1" }) };
  const ticket = approvals.issue(binding, 1_000);
  const port = new ReplayBrowserPort({ scope, approvals, effects: options.effects ?? [hostEffect()], ...options });
  const pilot = new BrowserPilot(port, targets);
  const request = { goal: "save", scope, target: "b", operation: "o", expected: "v2", parameterDigest: binding.parameterDigest, approval: ticket, timeoutMs: 0 };
  return { approvals, binding, ticket, port, pilot, request };
}

test("replay verifies only after host effect", async () => {
  const { pilot, request, port } = setup();
  const result = await pilot.run(request);
  assert.equal(result.decision, "verified");
  assert.equal(result.reason, "confirmed");
  assert.equal(result.attempt.dispatched, true);
  assert.equal(result.observed.effects.length, 1);
  assert.equal(port.actCount, 1);
});

test("replay UI-only outcome remains unknown", async () => {
  const { pilot, request } = setup({ effects: [] });
  const result = await pilot.run(request);
  assert.equal(result.decision, "unknown");
  assert.equal(result.reason, "no_effect");
});

test("page-trusted effect is ignored", async () => {
  const { pilot, request } = setup({ effects: [{ ...hostEffect(), trust: "page" }] });
  const result = await pilot.run(request);
  assert.equal(result.decision, "unknown");
  assert.equal(result.observed.effects.length, 0);
});

test("contradictory host effect fails", async () => {
  const { pilot, request } = setup({ effects: [hostEffect({ value: "wrong" })] });
  const result = await pilot.run(request);
  assert.equal(result.decision, "failed");
  assert.equal(result.reason, "contradiction");
});

test("operation cannot be dispatched twice", async () => {
  const { pilot, request, port } = setup();
  await pilot.run(request);
  const second = await pilot.run(request);
  assert.equal(second.decision, "unsafe");
  assert.equal(second.reason, "duplicate");
  assert.equal(port.actCount, 1);
});

test("concurrent duplicate runs reserve the operation immediately", async () => {
  const { pilot, request, port } = setup();
  const [first, second] = await Promise.all([pilot.run(request), pilot.run(request)]);
  assert.deepEqual([first.decision, second.decision].sort(), ["unsafe", "verified"]);
  assert.equal(port.actCount, 1);
});

test("stale approval cannot dispatch", async () => {
  const { pilot, request, port, binding } = setup();
  request.parameterDigest = "different";
  const result = await pilot.run(request);
  assert.equal(result.decision, "blocked");
  assert.equal(result.reason, "permission");
  assert.equal(port.actCount, 1);
  assert.equal(result.attempt.dispatched, false);
  assert.ok(binding);
});

test("lost response requires reconciliation even with effect", async () => {
  const { pilot, request } = setup({ act: { dispatched: true, responseLost: true, error: null } });
  const result = await pilot.run(request);
  assert.equal(result.decision, "verified");
  assert.equal(result.reconciliationRequired, true);
});

test("lost response without effect can be reconciled without another act", async () => {
  const { pilot, request, port } = setup({ effects: [], act: { dispatched: true, responseLost: true, error: null } });
  const first = await pilot.run(request);
  assert.equal(first.decision, "unknown");
  port.recordEffect(hostEffect({ sequence: 2 }));
  const second = await pilot.reconcile(request);
  assert.equal(second.decision, "verified");
  assert.equal(port.actCount, 1);
});

test("uncertain outcome blocks unrelated actions until reconciliation", async () => {
  const { pilot, request, port } = setup({ effects: [], act: { dispatched: true, responseLost: true, error: null } });
  assert.equal((await pilot.run(request)).decision, "unknown");
  const blocked = await pilot.run({ ...request, operation: "other" });
  assert.equal(blocked.reason, "reconciliation_required");
  assert.equal(port.actCount, 1);
  port.recordEffect(hostEffect({ sequence: 2 }));
  assert.equal((await pilot.reconcile(request)).decision, "verified");
});

test("stale resolution stops before approval consumption", async () => {
  const { pilot, request, port } = setup({ resolution: { matches: 1, enabled: true, visible: true, scope: { ...scope, revision: 3 }, ref: "r", reason: "stale" } });
  const result = await pilot.run(request);
  assert.equal(result.reason, "stale");
  assert.equal(port.actCount, 0);
});
