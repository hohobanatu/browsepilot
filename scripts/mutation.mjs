import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const evidence = join(root, "evidence");
await mkdir(evidence, { recursive: true });
const coreTests = ["tests/core.test.js", "tests/contract-cli.test.js"];
const mutants = [
  { name: "duplicate-dispatch", file: "src/core.ts", search: "if (dispatches.length >= 2)", replace: "if (dispatches.length > 2)", tests: coreTests },
  { name: "cancel-prefix", file: "src/core.ts", search: "prefix.some((item) => item.kind === \"cancel\" && item.operation === valid.operation)", replace: "prefix.some(() => false)", tests: coreTests },
  { name: "resolve-scan", file: "src/core.ts", search: "for (let index = prefix.length - 1; index >= 0; index -= 1) {\n    const item = prefix[index];\n    if (item?.kind === \"resolve\"", replace: "for (let index = -1; index >= 0; index -= 1) {\n    const item = prefix[index];\n    if (item?.kind === \"resolve\"", tests: coreTests },
  { name: "stale-scope", file: "src/core.ts", search: "if (!sameScope(resolution.scope, valid.scope))", replace: "if (false)", tests: coreTests },
  { name: "zero-matches", file: "src/core.ts", search: "if (resolution.matches === 0)", replace: "if (false)", tests: coreTests },
  { name: "ambiguous-matches", file: "src/core.ts", search: "if (resolution.matches > 1)", replace: "if (false)", tests: coreTests },
  { name: "unavailable-state", file: "src/core.ts", search: "if (!resolution.visible || !resolution.enabled)", replace: "if (false)", tests: coreTests },
  { name: "approval-refusal", file: "src/core.ts", search: "!approval.allow", replace: "false", tests: coreTests },
  { name: "approval-target", file: "src/core.ts", search: "approval.target !== valid.target", replace: "false", tests: coreTests },
  { name: "dispatch-target", file: "src/core.ts", search: "dispatch.target !== valid.target", replace: "false", tests: coreTests },
  { name: "download-source", file: "src/core.ts", search: "const source = valid.goal === \"download\" ? \"file\" : \"store\";", replace: "const source = \"store\";", tests: coreTests },
  { name: "contradiction-precedence", file: "src/core.ts", search: "if (effects.some((item) => item.value !== valid.expected))", replace: "if (false)", tests: coreTests },
  { name: "post-dispatch-window", file: "src/core.ts", search: "valid.events.slice(dispatchIndex + 1)", replace: "valid.events.slice(0)", tests: coreTests },
  { name: "other-task-effects", file: "src/core.ts", search: "item.task === valid.scope.task", replace: "true", tests: coreTests },
  { name: "exact-keys", file: "src/core.ts", search: "actual.length !== keys.length", replace: "false", tests: coreTests },
  { name: "event-limit", file: "src/core.ts", search: "item.events.length > 10_000", replace: "false", tests: coreTests },
  { name: "identifier-boundary", file: "src/core.ts", search: "match?.[0] !== value", replace: "false", tests: coreTests },
  { name: "scope-revision", file: "src/core.ts", search: "left.revision === right.revision", replace: "true", tests: coreTests },
  { name: "pilot-duplicate-guard", file: "src/pilot.ts", search: "if (this.attempted.has(request.operation) || this.pending.has(request.operation))", replace: "if (false)", tests: ["tests/pilot.test.js"] },
  { name: "pilot-pending-reservation", file: "src/pilot.ts", search: "this.pending.add(request.operation);", replace: "this.pending.delete(request.operation);", tests: ["tests/pilot.test.js"] },
  { name: "host-evidence-trust", file: "src/pilot.ts", search: "effect.trust === \"host\"", replace: "effect.trust !== \"host\"", tests: ["tests/pilot.test.js"] },
  { name: "approval-single-use", file: "src/approval.ts", search: "stored.used = true;\n    return sameBinding", replace: "stored.used = false;\n    return sameBinding", tests: ["tests/approval.test.js"] },
  { name: "approval-pruning", file: "src/approval.ts", search: "if (approval.used || now >= approval.expiresAt) this.approvals.delete(id);", replace: "if (false) this.approvals.delete(id);", tests: ["tests/approval.test.js"] },
  { name: "dom-element-identity", file: "src/adapter/playwright.ts", search: "const identical = await previous.element.evaluate((oldElement, newElement) => oldElement === newElement, currentElement);", replace: "const identical = await previous.element.evaluate(() => true, currentElement);", tests: ["tests/browser.test.js"] },
  { name: "redirect-fail-closed", file: "src/adapter/playwright.ts", search: "if (response.status() >= 300 && response.status() < 400)", replace: "if (false)", tests: ["tests/browser.test.js"] },
];

const workspace = await mkdtemp(join(tmpdir(), "browserpilot-mutations-"));
const results = [];
function run(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 20 * 1024 * 1024, timeout: 60_000 });
}

for (const mutant of mutants) {
  const directory = join(workspace, mutant.name);
  await cp(join(root, "src"), join(directory, "src"), { recursive: true });
  await cp(join(root, "tests"), join(directory, "tests"), { recursive: true });
  await cp(join(root, "package.json"), join(directory, "package.json"));
  await cp(join(root, "tsconfig.json"), join(directory, "tsconfig.json"));
  await cp(join(root, "node_modules"), join(directory, "node_modules"), { recursive: true, dereference: false });
  const sourcePath = join(directory, mutant.file);
  const source = await readFile(sourcePath, "utf8");
  const occurrences = source.split(mutant.search).length - 1;
  let status = "config_error";
  let compileStatus = null;
  let testStatus = null;
  let output = `mutant=${mutant.name}\nfile=${mutant.file}\noccurrences=${occurrences}\n`;
  if (occurrences === 1) {
    await writeFile(sourcePath, source.replace(mutant.search, mutant.replace), "utf8");
    const compilation = run(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], directory);
    compileStatus = compilation.status;
    output += `$ tsc -p tsconfig.json\nexit=${compilation.status}\n${compilation.stdout ?? ""}${compilation.stderr ?? ""}\n`;
    if (compilation.status === 0) {
      const tested = run(process.execPath, ["--test", ...mutant.tests], directory);
      testStatus = tested.status;
      output += `$ node --test ${mutant.tests.join(" ")}\nexit=${tested.status}\n${tested.stdout ?? ""}${tested.stderr ?? ""}\n`;
      status = tested.status === 0 ? "survived" : "killed";
    } else {
      status = "compile_error";
    }
  } else {
    output += "mutation search did not occur exactly once\n";
  }
  const logName = `mutation-${mutant.name}.log`;
  await writeFile(join(evidence, logName), output, "utf8");
  results.push({ name: mutant.name, file: mutant.file, status, compileStatus, testStatus, log: `evidence/${logName}` });
  await rm(directory, { recursive: true, force: true });
}
await rm(workspace, { recursive: true, force: true });
const summary = {
  status: results.every((result) => result.status === "killed" || result.status === "survived") ? "completed" : "partial",
  total: results.length,
  killed: results.filter((result) => result.status === "killed").length,
  survived: results.filter((result) => result.status === "survived").length,
  compileErrors: results.filter((result) => result.status === "compile_error").length,
  survivors: results.filter((result) => result.status === "survived").map((result) => result.name),
  results,
};
await writeFile(join(evidence, "mutation-results.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
