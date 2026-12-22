#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { InvalidInputError, evaluate } from "./core.js";

function write(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "check" || args[1] !== "--input" || typeof args[2] !== "string") {
    write({ error: "INVALID_INPUT" });
    process.exitCode = 3;
    return;
  }

  let source: string;
  try {
    source = await readFile(args[2], "utf8");
  } catch {
    write({ error: "IO_OR_INTERNAL" });
    process.exitCode = 2;
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    write({ error: "INVALID_INPUT" });
    process.exitCode = 3;
    return;
  }

  try {
    write(evaluate(parsed));
  } catch (error) {
    if (error instanceof InvalidInputError) {
      write({ error: "INVALID_INPUT" });
      process.exitCode = 3;
      return;
    }
    write({ error: "IO_OR_INTERNAL" });
    process.exitCode = 2;
  }
}

await main();
