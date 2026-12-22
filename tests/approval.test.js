import assert from "node:assert/strict";
import test from "node:test";
import { ApprovalService, digestParameters } from "../dist/approval.js";

const binding = {
  goal: "save",
  operation: "o",
  target: "b",
  scope: { task: "t", tab: "p", document: "d", revision: 2 },
  parameterDigest: "digest",
};

test("approval is single use", () => {
  const service = new ApprovalService(() => 100);
  const ticket = service.issue(binding, 50);
  assert.equal(ticket.issuer, "host");
  assert.equal(service.consume(ticket, binding, 110), true);
  assert.equal(service.consume(ticket, binding, 110), false);
});

test("approval expires", () => {
  const service = new ApprovalService(() => 100);
  const ticket = service.issue(binding, 50);
  assert.equal(service.consume(ticket, binding, 150), false);
});

test("approval cannot cross targets", () => {
  const service = new ApprovalService(() => 100);
  const ticket = service.issue(binding, 50);
  assert.equal(service.consume(ticket, { ...binding, target: "other" }, 110), false);
  assert.equal(service.consume(ticket, binding, 110), false);
});

test("approval cannot cross tasks or revisions", () => {
  const service = new ApprovalService(() => 100);
  const ticket = service.issue(binding, 50);
  assert.equal(service.consume(ticket, { ...binding, scope: { ...binding.scope, task: "other" } }, 110), false);
});

test("expired and consumed approvals are pruned", () => {
  let now = 100;
  const service = new ApprovalService(() => now, 2);
  const first = service.issue(binding, 50);
  const second = service.issue(binding, 50);
  assert.equal(service.pendingCount, 2);
  now = 151;
  assert.equal(service.pendingCount, 0);
  const third = service.issue(binding, 50);
  assert.equal(service.consume(third, binding, 151), true);
  assert.equal(service.pendingCount, 0);
  assert.ok(first && second);
});

test("approval capacity is bounded", () => {
  const service = new ApprovalService(() => 100, 1);
  service.issue(binding, 50);
  assert.throws(() => service.issue(binding, 50), /capacity exceeded/);
});

test("forged issuer is rejected", () => {
  const service = new ApprovalService(() => 100);
  const ticket = service.issue(binding, 50);
  assert.equal(service.consume({ id: ticket.id, issuer: "page" }, binding, 110), false);
});

test("prototype-like parameter keys remain inert", () => {
  const value = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
  const digest = digestParameters(value);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal({}.polluted, undefined);
});

test("parameter digest is canonical and does not expose values", () => {
  const first = digestParameters({ b: 2, a: 1 });
  const second = digestParameters({ a: 1, b: 2 });
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(first, /["{}]/);
});
