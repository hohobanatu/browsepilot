import { ApprovalService, digestParameters } from "../dist/approval.js";
import { launchPlaywrightPort } from "../dist/adapter/playwright.js";
import { FixtureServer } from "../dist/fixture/server.js";
import { BrowserPilot } from "../dist/pilot.js";

const fixture = await FixtureServer.start();
const approvals = new ApprovalService();
const scope = { task: "t", tab: "p", document: "d", revision: 0 };
const parameterDigest = digestParameters({ id: "r1", value: "v2" });
const binding = { goal: "save", operation: "save-op", target: "save", scope, parameterDigest };
const ticket = approvals.issue(binding, 10_000);
let launched;
try {
  launched = await launchPlaywrightPort({ origin: fixture.origin, scope, approvals, effectSource: fixture });
  const pilot = new BrowserPilot(launched.port, new Map([["save", { role: "button", name: "Save record" }]]));
  const result = await pilot.run({
    goal: "save",
    scope,
    target: "save",
    operation: "save-op",
    expected: "v2",
    parameterDigest,
    approval: ticket,
    timeoutMs: 2_000,
  });
  const state = fixture.state();
  process.stdout.write(`${JSON.stringify({ status: "completed", decision: result.decision, reason: result.reason, persisted: state.records.find((record) => record.id === "r1")?.value === "v2" })}\n`);
  if (result.decision !== "verified" || !state.records.some((record) => record.id === "r1" && record.value === "v2")) {
    process.exitCode = 1;
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify({ status: "UNRUN", reason: error instanceof Error ? error.message : "browser unavailable" })}\n`);
} finally {
  if (launched !== undefined) await launched.close();
  await fixture.close();
}
