import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const valid = {
  schema: "bp@1",
  goal: "save",
  scope: { task: "t", tab: "p", document: "d", revision: 2 },
  target: "b",
  operation: "o",
  expected: "v2",
  events: [],
};

async function fixture(content) {
  const directory = await mkdtemp(join(tmpdir(), "bp cli "));
  const path = join(directory, "input.json");
  await writeFile(path, content, "utf8");
  return path;
}

function run(path) {
  return spawnSync(process.execPath, [cli, "check", "--input", path], { encoding: "utf8" });
}

test("CLI prints one compact JSON line for a valid negative outcome", async () => {
  const path = await fixture(JSON.stringify(valid));
  const result = run(path);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '{"decision":"blocked","reason":"missing","dispatches":0}\n');
  assert.equal(result.stderr, "");
});

test("CLI accepts a verified scenario", async () => {
  const value = {
    ...valid,
    events: [
      { kind: "resolve", scope: valid.scope, target: "b", matches: 1, enabled: true, visible: true },
      { kind: "approval", operation: "o", target: "b", scope: valid.scope, allow: true },
      { kind: "dispatch", operation: "o", target: "b", scope: valid.scope },
      { kind: "effect", operation: "o", task: "t", source: "store", value: "v2" },
    ],
  };
  const result = run(await fixture(JSON.stringify(value)));
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '{"decision":"verified","reason":"confirmed","dispatches":1}\n');
});

test("CLI rejects malformed JSON with exit 3", async () => {
  const result = run(await fixture("{not json"));
  assert.equal(result.status, 3);
  assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
  assert.equal(result.stderr, "");
});

test("CLI rejects invalid schema with exit 3", async () => {
  const result = run(await fixture(JSON.stringify({ ...valid, schema: "bp@2" })));
  assert.equal(result.status, 3);
  assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
});

test("CLI reports missing input as IO error with exit 2", () => {
  const result = run(join(tmpdir(), "browserpilot-definitely-missing.json"));
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '{"error":"IO_OR_INTERNAL"}\n');
  assert.equal(result.stderr, "");
});

test("CLI rejects invalid arguments without a stack trace", () => {
  const result = spawnSync(process.execPath, [cli, "check"], { encoding: "utf8" });
  assert.equal(result.status, 3);
  assert.equal(result.stdout, '{"error":"INVALID_INPUT"}\n');
  assert.doesNotMatch(result.stdout, /at |Error/);
});
