import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const expected = 27;
const source = await readFile(new URL("../tests/browser.test.js", import.meta.url), "utf8");
const declared = (source.match(/^browserTest\("/gm) ?? []).length;
if (declared !== expected) {
  throw new Error(`Expected ${expected} browser test declarations, found ${declared}`);
}

const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/browser.test.js"], {
  cwd: root,
  env: { ...process.env, BROWSERPILOT_STRICT_BROWSER: "1" },
  encoding: "utf8",
  maxBuffer: 20 * 1024 * 1024,
  timeout: 240_000,
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) throw result.error;

const summary = {};
for (const line of result.stdout.split(/\r?\n/)) {
  const match = line.match(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)$/);
  if (match) summary[match[1]] = Number(match[2]);
}
const valid = result.status === 0
  && summary.tests === expected
  && summary.pass === expected
  && summary.fail === 0
  && summary.skipped === 0
  && summary.cancelled === 0
  && summary.todo === 0;
if (!valid) {
  throw new Error(`Strict browser verification failed: ${JSON.stringify({ exit: result.status, ...summary })}`);
}
process.stdout.write(`Strict browser verification: ${expected} executed, 0 skipped, 0 failed\n`);
