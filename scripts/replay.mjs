import { writeFile, mkdir } from "node:fs/promises";
import { ApprovalService, digestParameters } from "../dist/approval.js";
import { ReplayBrowserPort } from "../dist/adapter/replay.js";
import { BrowserPilot } from "../dist/pilot.js";

const scope = { task: "t", tab: "p", document: "d", revision: 2 };
const approvals = new ApprovalService(() => 100);
const parameterDigest = digestParameters({ id: "r1", value: "v2" });
const binding = { goal: "save", operation: "o", target: "b", scope, parameterDigest };
const ticket = approvals.issue(binding, 1_000);
const port = new ReplayBrowserPort({
  scope,
  approvals,
  effects: [{ sequence: 1, operation: "o", task: "t", source: "store", value: "v2", trust: "host" }],
});
const pilot = new BrowserPilot(port, new Map([["b", { role: "button", name: "Save" }]]));
const request = { goal: "save", scope, target: "b", operation: "o", expected: "v2", parameterDigest, approval: ticket, timeoutMs: 0 };
const result = await pilot.run(request);
const duplicate = await pilot.run(request);
const records = [
  { requestId: "replay-1", type: "attempt", operation: request.operation, dispatched: result.attempt.dispatched },
  { requestId: "replay-1", type: "observation", snapshot: result.observed.snapshot, effects: result.observed.effects },
  { requestId: "replay-1", type: "result", decision: result.decision, reason: result.reason },
  { requestId: "replay-2", type: "result", decision: duplicate.decision, reason: duplicate.reason, adapterActCount: port.actCount },
];
const jsonl = `${records.map((record) => JSON.stringify(record)).join("\n")}\n`;
await mkdir(new URL("../evidence/", import.meta.url), { recursive: true });
await writeFile(new URL("../evidence/replay.jsonl", import.meta.url), jsonl, "utf8");
process.stdout.write(jsonl);
if (result.decision !== "verified" || duplicate.reason !== "duplicate" || port.actCount !== 1) {
  process.exitCode = 1;
}
