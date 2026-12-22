import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { ApprovalService, digestParameters } from "../dist/approval.js";
import { launchPlaywrightPort } from "../dist/adapter/playwright.js";
import { FixtureServer } from "../dist/fixture/server.js";
import { evaluate } from "../dist/index.js";
import { BrowserPilot } from "../dist/pilot.js";
import { createSnapshot, serializeSnapshot, snapshotMessage } from "../dist/snapshot.js";

const scope = { task: "t", tab: "p", document: "d", revision: 2 };
const input = {
  schema: "bp@1",
  goal: "save",
  scope,
  target: "b",
  operation: "o",
  expected: "v2",
  events: [
    { kind: "resolve", scope, target: "b", matches: 1, enabled: true, visible: true },
    { kind: "approval", operation: "o", target: "b", scope, allow: true },
    { kind: "dispatch", operation: "o", target: "b", scope },
    { kind: "effect", operation: "o", task: "t", source: "store", value: "v2" },
  ],
};
const coldStart = performance.now();
const coldResult = evaluate(input);
const coldMs = performance.now() - coldStart;
const warmSamples = [];
for (let index = 0; index < 200; index += 1) {
  const start = performance.now();
  evaluate(input);
  warmSamples.push(performance.now() - start);
}
const sorted = [...warmSamples].sort((a, b) => a - b);
const rss = process.memoryUsage().rss;

const largeNodes = Array.from({ length: 2_000 }, (_, index) => ({
  key: `node-${index}`,
  role: "button",
  name: `Record ${index}`,
  state: [],
  labels: [`label-${index}`],
  frame: "main",
  visible: true,
  enabled: true,
  text: `synthetic text ${index} 😀`,
}));
const large = createSnapshot(scope, largeNodes);
const full = snapshotMessage({ scope, base: null, budget: 50_000_000 }, undefined, large);
if (full.kind === "budget_too_small") throw new Error("benchmark budget too small");
const changedNodes = largeNodes.slice(1).map((node, index) => index === 0 ? { ...node, name: "changed" } : node);
const changed = createSnapshot(scope, changedNodes);
const delta = snapshotMessage({ scope, base: large.id, budget: 50_000_000 }, large, changed);
if (delta.kind === "budget_too_small") throw new Error("benchmark delta budget too small");
const fullBytes = serializeSnapshot(full.message).byteLength;
const deltaBytes = serializeSnapshot(delta.message).byteLength;

let duplicateEvidence = { status: "UNRUN", reason: "not run" };
let liveSnapshotEvidence = { status: "UNRUN", reason: "not run" };
let fixture;
let launched;
try {
  fixture = await FixtureServer.start();
  const approvals = new ApprovalService();
  const liveScope = { task: "t", tab: "p", document: "d", revision: 0 };
  const parameterDigest = digestParameters({ id: "r1", value: "v2" });
  const binding = { goal: "save", operation: "save-op", target: "save", scope: liveScope, parameterDigest };
  const ticket = approvals.issue(binding, 10_000);
  launched = await launchPlaywrightPort({ origin: fixture.origin, scope: liveScope, approvals, effectSource: fixture });
  const pilot = new BrowserPilot(launched.port, new Map([["save", { role: "button", name: "Save record" }]]));
  const request = { goal: "save", scope: liveScope, target: "save", operation: "save-op", expected: "v2", parameterDigest, approval: ticket, timeoutMs: 1_000 };
  const first = await pilot.run(request);
  const second = await pilot.run(request);
  const effects = await fixture.observe({ operation: "save-op", task: "t", source: "store", since: 0 });
  duplicateEvidence = {
    status: "completed",
    firstDecision: first.decision,
    secondDecision: second.decision,
    secondReason: second.reason,
    duplicateMutationCount: effects.effects.length,
  };
  const liveFullStart = performance.now();
  const liveFull = await launched.port.snapshot({ scope: liveScope, base: null, budget: 1_000_000 });
  const liveFullMs = performance.now() - liveFullStart;
  if (liveFull.kind === "budget_too_small") throw new Error("live snapshot budget too small");
  await launched.page.evaluate(() => {
    const status = document.getElementById("status");
    if (status) status.textContent = "benchmark-delta";
  });
  const liveDeltaStart = performance.now();
  const liveDelta = await launched.port.snapshot({ scope: liveScope, base: liveFull.message.id, budget: 1_000_000 });
  const liveDeltaMs = performance.now() - liveDeltaStart;
  if (liveDelta.kind === "budget_too_small") throw new Error("live delta budget too small");
  liveSnapshotEvidence = {
    status: "completed",
    nodes: liveFull.message.nodes.length,
    fullBytes: serializeSnapshot(liveFull.message).byteLength,
    deltaBytes: serializeSnapshot(liveDelta.message).byteLength,
    fullMs: liveFullMs,
    deltaMs: liveDeltaMs,
  };
} catch (error) {
  duplicateEvidence = { status: "UNRUN", reason: error instanceof Error ? error.message : "browser unavailable" };
  liveSnapshotEvidence = { status: "UNRUN", reason: error instanceof Error ? error.message : "browser unavailable" };
} finally {
  if (launched !== undefined) await launched.close();
  if (fixture !== undefined) await fixture.close();
}

const report = {
  status: duplicateEvidence.status === "completed" && liveSnapshotEvidence.status === "completed" ? "completed" : "partial",
  latency: {
    method: "in-process performance.now; cold is first evaluate call after module import, warm is 200 subsequent calls",
    coldMs,
    coldResult,
    warmMeanMs: warmSamples.reduce((sum, value) => sum + value, 0) / warmSamples.length,
    warmMedianMs: sorted[Math.floor(sorted.length / 2)],
    warmP95Ms: sorted[Math.floor(sorted.length * 0.95)],
    warmSamplesMs: warmSamples,
  },
  rss: { method: "process.memoryUsage().rss after warm samples", bytes: rss },
  snapshots: {
    nodes: largeNodes.length,
    fullBytes,
    deltaBytes,
    fullMessageBytes: full.bytes,
    deltaMessageBytes: delta.bytes,
  },
  duplicateMutations: duplicateEvidence,
  liveSnapshots: liveSnapshotEvidence,
};
await mkdir(new URL("../evidence/", import.meta.url), { recursive: true });
await writeFile(new URL("../evidence/benchmark.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
