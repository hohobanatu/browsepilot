import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import nodeTest from "node:test";
import { chromium } from "playwright";
import { ApprovalService, digestParameters } from "../dist/approval.js";
import { launchPlaywrightPort } from "../dist/adapter/playwright.js";
import { FixtureServer } from "../dist/fixture/server.js";
import { BrowserPilot } from "../dist/pilot.js";

const baseScope = { task: "t", tab: "p", document: "d", revision: 0 };
const targets = new Map([
  ["save", { role: "button", name: "Save record" }],
  ["delete", { role: "button", name: "Delete record" }],
  ["download", { role: "link", name: "Download synthetic file" }],
  ["frameSave", { role: "button", name: "Save record", frame: "child" }],
  ["shadowSave", { role: "button", name: "Save record" }],
]);

let browserProbe;
function missingBrowserEnvironment(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/Executable doesn't exist|browserType\.launch: Executable doesn't exist/.test(message)) {
    return "Playwright Chromium is not installed; run `npx playwright install chromium`.";
  }
  if (/error while loading shared libraries|libglib-2\.0\.so|libnss3\.so/.test(message)) {
    return "Playwright Chromium system libraries are missing; run `npx playwright install-deps chromium`.";
  }
  return null;
}

function probeBrowser() {
  if (browserProbe === undefined) {
    browserProbe = (async () => {
      let browser;
      try {
        browser = await chromium.launch({ headless: true, chromiumSandbox: true });
        return null;
      } catch (error) {
        const reason = missingBrowserEnvironment(error);
        if (reason !== null) return reason;
        throw error;
      } finally {
        if (browser !== undefined) await browser.close().catch(() => undefined);
      }
    })();
  }
  return browserProbe;
}

function browserTest(name, options, fn) {
  nodeTest(name, { ...options, timeout: 30_000 }, async (context) => {
    const unavailable = await probeBrowser();
    if (unavailable !== null) {
      if (process.env.BROWSERPILOT_STRICT_BROWSER === "1") {
        throw new Error(`Browser environment unavailable: ${unavailable}`);
      }
      context.diagnostic(`UNRUN: ${unavailable}`);
      context.skip(`UNRUN: ${unavailable}`);
      return;
    }
    await fn();
  });
}

async function makeHarness(scenario = "plain", options = {}) {
  const fixture = await FixtureServer.start({ scenario, ...options });
  const approvals = new ApprovalService();
  let launched;
  try {
    launched = await launchPlaywrightPort({
      origin: fixture.origin,
      scope: baseScope,
      approvals,
      effectSource: fixture,
      actionTimeoutMs: options.actionTimeoutMs,
      simulateLostResponse: options.simulateLostResponse,
    });
  } catch (error) {
    await fixture.close();
    throw error;
  }
  return {
    fixture,
    approvals,
    launched,
    scope: baseScope,
    async close() {
      await launched.close();
      await fixture.close();
    },
  };
}

async function withHarness(scenario, options, fn) {
  const harness = await makeHarness(scenario, options);
  try {
    await fn(harness);
  } finally {
    await harness.close();
  }
}

function call(harness, config = {}) {
  const goal = config.goal ?? "save";
  const target = config.target ?? "save";
  const operation = config.operation ?? `${goal}-op`;
  const scope = config.scope ?? harness.scope;
  const expected = config.expected ?? (goal === "download" ? harness.fixture.expectedDownloadDigest() : goal === "delete" ? "deleted" : "v2");
  const parameterDigest = digestParameters(config.parameters ?? { id: "r1", value: expected });
  const binding = { goal, operation, target, scope: config.bindingScope ?? scope, parameterDigest };
  const ticket = harness.approvals.issue(binding, 10_000);
  if (config.revoke) harness.approvals.revoke(ticket);
  const pilot = new BrowserPilot(harness.launched.port, targets);
  const request = {
    goal,
    scope,
    target,
    operation,
    expected,
    parameterDigest,
    approval: ticket,
    timeoutMs: config.timeoutMs ?? 1_000,
  };
  return { pilot, request, ticket, binding };
}

browserTest("real save is confirmed by independent server state", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    assert.equal(result.attempt.dispatched, true);
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "v2");
  });
});

browserTest("toast without persistence is unknown", { timeout: 30_000 }, async () => {
  await withHarness("toast", {}, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "unknown");
    assert.equal(result.reason, "no_effect");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
    await harness.launched.page.waitForFunction(() => document.getElementById("status")?.textContent === "Success");
  });
});

browserTest("delayed update is waited on by events", { timeout: 30_000 }, async () => {
  await withHarness("plain", { delayMs: 100 }, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "v2");
  });
});

browserTest("duplicate buttons are ambiguous and do not mutate", { timeout: 30_000 }, async () => {
  await withHarness("duplicate", {}, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "blocked");
    assert.equal(result.reason, "ambiguous");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("rerender invalidates a previously unique target", { timeout: 30_000 }, async () => {
  await withHarness("rerender", {}, async (harness) => {
    const first = call(harness);
    assert.equal((await first.pilot.run(first.request)).decision, "verified");
    await harness.launched.page.waitForFunction(() => document.querySelectorAll('button[data-action="save"]').length >= 3);
    const resolved = await harness.launched.port.resolve({ target: "save", scope: harness.scope, query: targets.get("save") });
    assert.equal(resolved.reason, "ambiguous");
    assert.ok(resolved.matches > 1);
  });
});

browserTest("rerendered replacement cannot inherit an old ref approval", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const resolved = await harness.launched.port.resolve({ target: "save", scope: harness.scope, query: targets.get("save") });
    assert.equal(resolved.reason, "ok");
    await harness.launched.page.evaluate(() => {
      const button = document.getElementById("save");
      button?.replaceWith(button.cloneNode(true));
    });
    const parameterDigest = digestParameters({ id: "r1", value: "v2" });
    const binding = { goal: "save", operation: "save-op", target: "save", scope: harness.scope, parameterDigest };
    const ticket = harness.approvals.issue(binding, 10_000);
    const result = await harness.launched.port.act({
      operation: "save-op",
      target: "save",
      scope: harness.scope,
      ref: resolved.ref,
      query: targets.get("save"),
      binding,
      approval: ticket,
    });
    assert.equal(result.dispatched, false);
    assert.equal(result.error, "stale");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("snapshot honors aria labels and native states", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    await harness.launched.page.evaluate(() => {
      const button = document.getElementById("save");
      const label = document.createElement("span");
      label.id = "dynamic-save-label";
      label.textContent = "Save record";
      document.body.append(label);
      button?.setAttribute("aria-labelledby", label.id);
      if (button) button.textContent = "Changed";
      button?.setAttribute("aria-pressed", "true");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", "Terms");
      document.body.append(checkbox);
    });
    const snapshot = await harness.launched.port.snapshot({ scope: harness.scope, base: null, budget: 100_000 });
    assert.equal(snapshot.kind, "full");
    const save = snapshot.message.nodes.find((node) => node.role === "button" && node.name === "Save record");
    const checkbox = snapshot.message.nodes.find((node) => node.role === "checkbox" && node.name === "Terms");
    assert.equal(save?.state.includes("pressed"), true);
    assert.equal(checkbox !== undefined, true);
    const resolved = await harness.launched.port.resolve({ target: "save", scope: harness.scope, query: targets.get("save") });
    assert.equal(resolved.reason, "ok");
  });
});

browserTest("overlay blocks click without blind coordinate fallback", { timeout: 30_000 }, async () => {
  await withHarness("overlay", { actionTimeoutMs: 100 }, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.notEqual(result.decision, "verified");
    assert.equal(result.attempt.dispatched, false);
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("disabled target is unavailable", { timeout: 30_000 }, async () => {
  await withHarness("disabled", {}, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "blocked");
    assert.equal(result.reason, "unavailable");
  });
});

browserTest("iframe target resolves in its frame", { timeout: 30_000 }, async () => {
  await withHarness("iframe", {}, async (harness) => {
    const { pilot, request } = call(harness, { target: "frameSave" });
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    assert.equal(result.observed.resolution.ref !== null, true);
  });
});

browserTest("open shadow root target resolves", { timeout: 30_000 }, async () => {
  await withHarness("shadow", {}, async (harness) => {
    const { pilot, request } = call(harness, { target: "shadowSave" });
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
  });
});

browserTest("navigation invalidates old scope and refs", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const navigated = harness.launched.page.waitForEvent("framenavigated");
    await harness.launched.page.goto(harness.fixture.url("/next"));
    await navigated;
    const resolved = await harness.launched.port.resolve({ target: "save", scope: harness.scope, query: targets.get("save") });
    assert.equal(resolved.reason, "stale");
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.reason, "stale");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("cross-tab approval binding cannot leak", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const { pilot, request } = call(harness, { scope: { ...harness.scope, tab: "other" } });
    const result = await pilot.run(request);
    assert.equal(result.reason, "stale");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("delete requires and verifies explicit approval", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const denied = call(harness, { goal: "delete", target: "delete", revoke: true });
    assert.equal((await denied.pilot.run(denied.request)).reason, "permission");
    assert.equal(harness.fixture.state().records.some((record) => record.id === "r1"), true);
    const approved = call(harness, { goal: "delete", target: "delete" });
    const result = await approved.pilot.run(approved.request);
    assert.equal(result.decision, "verified");
    assert.equal(harness.fixture.state().records.some((record) => record.id === "r1"), false);
  });
});

browserTest("concurrent retry prevention allows one mutation", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const { pilot, request } = call(harness);
    const [first, second] = await Promise.all([pilot.run(request), pilot.run(request)]);
    assert.deepEqual([first.decision, second.decision].sort(), ["unsafe", "verified"]);
    assert.equal([first, second].find((result) => result.decision === "unsafe")?.reason, "duplicate");
    const observed = await harness.fixture.observe({ operation: "save-op", task: "t", source: "store", since: 0 });
    assert.equal(observed.effects.length, 1);
  });
});

browserTest("lost response is reconciled without replay", { timeout: 30_000 }, async () => {
  await withHarness("lost", { simulateLostResponse: true }, async (harness) => {
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    assert.equal(result.reconciliationRequired, true);
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "v2");
    const reconciled = await pilot.reconcile(request);
    assert.equal(reconciled.decision, "verified");
  });
});

browserTest("download digest is independently checked", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const { pilot, request } = call(harness, { goal: "download", target: "download" });
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    const names = await readdir(harness.launched.downloadDirectory);
    assert.equal(names.length, 1);
    const bytes = await readFile(join(harness.launched.downloadDirectory, names[0]));
    const digest = createHash("sha256").update(bytes).digest("hex");
    assert.equal(digest, harness.fixture.expectedDownloadDigest());
    assert.equal(harness.fixture.state().files[0].sha256, digest);
  });
});

browserTest("hash mismatch contradicts expected download", { timeout: 30_000 }, async () => {
  await withHarness("hash", {}, async (harness) => {
    const { pilot, request } = call(harness, { goal: "download", target: "download" });
    const result = await pilot.run(request);
    assert.equal(result.decision, "failed");
    assert.equal(result.reason, "contradiction");
    assert.notEqual(harness.fixture.state().files[0].sha256, harness.fixture.expectedDownloadDigest());
  });
});

browserTest("file collision produces distinct verified downloads", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const first = call(harness, { goal: "download", target: "download", operation: "download-op-1" });
    const second = call(harness, { goal: "download", target: "download", operation: "download-op-2" });
    assert.equal((await first.pilot.run(first.request)).decision, "verified");
    assert.equal((await second.pilot.run(second.request)).decision, "verified");
    const names = await readdir(harness.launched.downloadDirectory);
    assert.equal(names.length, 2);
    for (const name of names) {
      const bytes = await readFile(join(harness.launched.downloadDirectory, name));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), harness.fixture.expectedDownloadDigest());
    }
    assert.equal(harness.fixture.state().files.length, 2);
  });
});

browserTest("timeout can be reconciled without another dispatch", { timeout: 30_000 }, async () => {
  await withHarness("plain", { delayMs: 150 }, async (harness) => {
    const { pilot, request } = call(harness, { timeoutMs: 0 });
    const changed = new Promise((resolve) => {
      const unsubscribe = harness.fixture.subscribe(() => {
        unsubscribe();
        resolve();
      });
    });
    const first = await pilot.run(request);
    assert.equal(first.decision, "unknown");
    await changed;
    const second = await pilot.reconcile(request);
    assert.equal(second.decision, "verified");
  });
});

browserTest("snapshot budget recovery and secret redaction", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const small = await harness.launched.port.snapshot({ scope: harness.scope, base: null, budget: 1 });
    assert.equal(small.kind, "budget_too_small");
    const full = await harness.launched.port.snapshot({ scope: harness.scope, base: null, budget: 100_000 });
    assert.equal(full.kind, "full");
    const serialized = JSON.stringify(full.message);
    assert.doesNotMatch(serialized, /synthetic-password-sentinel|authorization|cookie/i);
  });
});

browserTest("same-origin redirects work and external redirects cannot reach a second origin", { timeout: 30_000 }, async () => {
  const hits = [];
  const other = createServer((request, response) => {
    hits.push(request.url);
    response.end("external");
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherOrigin = `http://127.0.0.1:${other.address().port}`;
  try {
    await withHarness("plain", { redirectTo: otherOrigin, changeRedirectOnSecondRequest: true }, async (harness) => {
      const response = await harness.launched.page.goto(harness.fixture.url("/redirect-local"));
      assert.equal(response?.status(), 200);
      assert.equal(new URL(harness.launched.page.url()).origin, harness.fixture.origin);
      assert.equal(await harness.launched.page.locator("h1").innerText(), "Next document");
      assert.deepEqual(hits, []);
      await assert.rejects(harness.launched.page.goto(harness.fixture.url("/redirect")));
      assert.deepEqual(hits, []);
    });
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

browserTest("redirects outside fixture allowlist are denied", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    await assert.rejects(harness.launched.page.goto(harness.fixture.url("/redirect")));
    assert.equal(harness.launched.page.url().startsWith(harness.fixture.origin), true);
  });
});

browserTest("cancellation before dispatch blocks and after dispatch preserves evidence", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const before = call(harness, { revoke: true });
    assert.equal((await before.pilot.run(before.request)).reason, "permission");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
    const after = call(harness);
    assert.equal((await after.pilot.run(after.request)).decision, "verified");
    harness.approvals.revoke(after.ticket);
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "v2");
    const effects = await harness.fixture.observe({ operation: "save-op", task: "t", source: "store", since: 0 });
    assert.equal(effects.effects.length, 1);
  });
});

browserTest("stale approval revision is denied", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    const { pilot, request } = call(harness, { bindingScope: { ...harness.scope, revision: 99 } });
    const result = await pilot.run(request);
    assert.equal(result.reason, "permission");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "alpha");
  });
});

browserTest("popup navigation is closed by fixture policy", { timeout: 30_000 }, async () => {
  const hits = [];
  const other = createServer((request, response) => {
    hits.push(request.url);
    response.end("external");
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherOrigin = `http://127.0.0.1:${other.address().port}`;
  try {
    await withHarness("plain", { popupTo: otherOrigin }, async (harness) => {
      const popupEvent = harness.launched.context.waitForEvent("page", { timeout: 2_000 }).catch(() => null);
      await harness.launched.page.goto(harness.fixture.url("/popup"));
      const popup = await popupEvent;
      if (popup !== null && !popup.isClosed()) {
        await popup.waitForEvent("close", { timeout: 2_000 }).catch(() => undefined);
      }
      assert.equal(popup === null || popup.isClosed(), true);
      assert.equal(harness.launched.context.pages().length, 1);
      assert.deepEqual(hits, []);
    });
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});

browserTest("keyboard input can set synthetic value before approved save", { timeout: 30_000 }, async () => {
  await withHarness("plain", {}, async (harness) => {
    await harness.launched.page.locator("#record").fill("v2");
    await harness.launched.page.locator("#record").press("Tab");
    const { pilot, request } = call(harness);
    const result = await pilot.run(request);
    assert.equal(result.decision, "verified");
    assert.equal(harness.fixture.state().records.find((record) => record.id === "r1").value, "v2");
  });
});
