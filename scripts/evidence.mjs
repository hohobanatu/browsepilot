import { appendFile, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const evidence = join(root, "evidence");
await mkdir(evidence, { recursive: true });
const logPath = join(root, "verification.log");
await writeFile(logPath, `BrowserPilot verification\nnode=${process.version}\n`, "utf8");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const commands = [
  { name: "npm-ci", args: ["ci"] },
  { name: "build", args: ["run", "build"] },
  { name: "typecheck", args: ["run", "typecheck"] },
  { name: "test", args: ["test"] },
  { name: "benchmark", args: ["run", "benchmark"] },
  { name: "mutation", args: ["run", "mutate"] },
  { name: "replay", args: ["run", "replay"] },
  { name: "demo", args: ["run", "demo"] },
];
const records = [];
let testOutput = "";
for (const command of commands) {
  const header = `\n$ npm ${command.args.join(" ")}\n`;
  await appendFile(logPath, header, "utf8");
  const result = spawnSync(npm, command.args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 30 * 1024 * 1024,
    timeout: 570_000,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  await appendFile(logPath, `exit=${result.status}\n${output}`, "utf8");
  if (command.name === "test") testOutput = output;
  if (command.name === "demo" && result.status === 0) {
    const lines = result.stdout.trim().split("\n");
    const demoLine = [...lines].reverse().find((line) => line.startsWith('{"status"'));
    await writeFile(join(evidence, "demo.json"), `${demoLine ?? "{\"status\":\"UNRUN\"}"}\n`, "utf8");
  }
  records.push({ name: command.name, command: `npm ${command.args.join(" ")}`, exitCode: result.status, signal: result.signal });
}

function number(pattern, fallback = 0) {
  const match = testOutput.match(pattern);
  return match === null ? fallback : Number(match[1]);
}

async function jsonFile(name, fallback) {
  try {
    return JSON.parse(await readFile(join(evidence, name), "utf8"));
  } catch {
    return fallback;
  }
}

const benchmark = await jsonFile("benchmark.json", { status: "UNRUN" });
const mutation = await jsonFile("mutation-results.json", { status: "UNRUN" });
const demo = await jsonFile("demo.json", { status: "UNRUN" });
let replayLines = 0;
try {
  replayLines = (await readFile(join(evidence, "replay.jsonl"), "utf8")).trim().split("\n").length;
} catch {
  replayLines = 0;
}
const failed = records.filter((record) => record.exitCode !== 0);
const skippedTests = number(/ℹ skipped (\d+)/);
const totalTests = number(/ℹ tests (\d+)/);
const unrun = [];
if (totalTests === 0) unrun.push("test summary unavailable");
if (skippedTests > 0) unrun.push(`${skippedTests} browser scenarios UNRUN`);
if (benchmark.duplicateMutations?.status === "UNRUN") unrun.push("browser duplicate-mutation benchmark");
if (benchmark.liveSnapshots?.status === "UNRUN") unrun.push("live snapshot benchmark");
if (demo.status === "UNRUN") unrun.push("loopback Chromium demo");
if (mutation.status !== "completed") unrun.push("mutation analysis incomplete");
if (mutation.survived > 0) unrun.push(`${mutation.survived} mutation survivors require review`);
if (benchmark.status !== "completed") unrun.push("benchmark incomplete");
if (replayLines === 0) unrun.push("replay evidence unavailable");
const complete = failed.length === 0
  && unrun.length === 0
  && mutation.status === "completed"
  && mutation.compileErrors === 0
  && mutation.survived === 0
  && benchmark.status === "completed"
  && replayLines > 0
  && demo.status === "completed";
const results = {
  schema: "bp-evidence@1",
  status: complete ? "completed" : "partial",
  commands: records,
  tests: {
    total: totalTests,
    pass: number(/ℹ pass (\d+)/),
    fail: number(/ℹ fail (\d+)/),
    skipped: skippedTests,
  },
  benchmark: { status: benchmark.status, duplicateMutations: benchmark.duplicateMutations },
  mutation: { status: mutation.status, total: mutation.total, killed: mutation.killed, survived: mutation.survived, compileErrors: mutation.compileErrors, survivors: mutation.survivors },
  replay: { status: replayLines > 0 ? "completed" : "UNRUN", records: replayLines },
  demo: { status: demo.status },
  unrun,
  skippedChecks: unrun,
};
await writeFile(join(root, "results.json"), `${JSON.stringify(results, null, 2)}\n`, "utf8");
await writeFile(join(evidence, "results.json"), `${JSON.stringify(results, null, 2)}\n`, "utf8");
await copyFile(logPath, join(evidence, "verification.log"));
process.stdout.write(`${JSON.stringify({ status: results.status, tests: results.tests, failedCommands: failed.map((record) => record.name), unrun }, null, 2)}\n`);
if (failed.length > 0) process.exitCode = 1;
