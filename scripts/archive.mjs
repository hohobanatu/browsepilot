import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = (command, args, cwd = root) => spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 30 * 1024 * 1024, timeout: 570_000 });
const requireSuccess = (result, label) => {
  if (result.status !== 0) {
    throw new Error(`${label} failed (${result.status})\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
};
const makeZip = async (name, entries, exclusions = []) => {
  const output = join(root, name);
  await rm(output, { force: true });
  const args = ["-q", "-r", output, ...entries];
  if (exclusions.length > 0) args.push("-x", ...exclusions);
  const result = run("zip", args);
  requireSuccess(result, `zip ${name}`);
  const listing = run("unzip", ["-Z1", output]);
  requireSuccess(listing, `list ${name}`);
  const forbidden = listing.stdout.split("\n").filter((entry) => entry.includes("node_modules/") || entry.includes("ms-playwright") || entry.includes(".env") || entry.includes("credentials"));
  if (forbidden.length > 0) throw new Error(`forbidden archive entries in ${name}: ${forbidden.join(", ")}`);
};

await makeZip("source.zip", [
  "src",
  "tests",
  "scripts",
  ".github",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "README.md",
  "INTEGRATION.md",
  "DIFFERENTIAL.md",
  "AUDIT.md",
  "LICENSE",
  ".gitignore",
]);
await makeZip("dist.zip", ["dist", "package.json", "README.md", "LICENSE"]);

const extraction = await mkdtemp(join(tmpdir(), "browserpilot clean extraction "));
const extractionLog = [];
try {
  const unzip = run("unzip", ["-q", join(root, "source.zip"), "-d", extraction]);
  requireSuccess(unzip, "clean extraction unzip");
  extractionLog.push(`cwd=${extraction}\n$ unzip source.zip\nexit=0\n`);
  const commands = [
    ["npm", ["ci"]],
    ["npm", ["run", "build"]],
    ["npm", ["run", "typecheck"]],
    [process.execPath, ["--test", "tests/core.test.js", "tests/contract-cli.test.js", "tests/snapshot.test.js", "tests/approval.test.js", "tests/pilot.test.js"]],
  ];
  for (const [command, args] of commands) {
    const result = run(command, args, extraction);
    extractionLog.push(`$ ${command} ${args.join(" ")}\nexit=${result.status}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
    requireSuccess(result, `clean extraction ${args.join(" ")}`);
  }
  extractionLog.push("browser tests in clean extraction: not run; pure offline extraction verification completed\n");
} catch (error) {
  extractionLog.push(`${error instanceof Error ? error.message : String(error)}\n`);
  await writeFile(join(root, "evidence/clean-extraction.log"), extractionLog.join("\n"), "utf8");
  await rm(extraction, { recursive: true, force: true });
  throw error;
}
await writeFile(join(root, "evidence/clean-extraction.log"), extractionLog.join("\n"), "utf8");
await rm(extraction, { recursive: true, force: true });

await makeZip("evidence.zip", ["evidence", "results.json", "verification.log", "DIFFERENTIAL.md", "AUDIT.md"]);
const hashes = [];
for (const name of ["source.zip", "dist.zip", "evidence.zip", "results.json", "verification.log", "DIFFERENTIAL.md", "AUDIT.md", "evidence/benchmark.json", "evidence/mutation-results.json", "evidence/replay.jsonl", "evidence/clean-extraction.log"]) {
  const digest = createHash("sha256").update(await readFile(join(root, name))).digest("hex");
  hashes.push(`${digest}  ${name}`);
}
await writeFile(join(root, "SHA256SUMS"), `${hashes.join("\n")}\n`, "utf8");
process.stdout.write(`${JSON.stringify({ status: "completed", archives: ["source.zip", "dist.zip", "evidence.zip"], cleanExtraction: "completed under a path with spaces", checksums: "SHA256SUMS" }, null, 2)}\n`);
