# BrowserPilot 1.0

BrowserPilot is an independent, local-first implementation of a deterministic browser-action verifier. The portable `bp@1` core has no runtime dependencies and does not import Playwright, a browser, a clock, randomness, network, or subprocess APIs. The optional Chromium adapter and synthetic fixture are separate entry points.

## Quick start

Requirements: Node.js 22 or newer and npm.

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run test:browser:strict
```

The core and replay tests do not need a browser binary. To run the real offline Chromium scenarios, install the optional browser and its platform libraries:

```sh
npx playwright install chromium
npx playwright install-deps chromium
```

No Electron dependency is used. Chromium is launched with a fresh temporary profile, an ephemeral loopback fixture port, and `chromiumSandbox: true`; the adapter never attaches to an existing browser profile.

The browser probe launches only Chromium, separately from fixture startup. In a normal local run, only a missing Chromium binary or documented missing system libraries produce `UNRUN` skips; sandbox and application-startup failures remain failures. `npm run test:browser:strict` sets strict mode and requires exactly 27 browser tests executed, with zero skipped and zero failed. GitHub Actions runs the pure and strict browser jobs separately.

## Frozen `bp@1` contract

`dist/index.js` exports `evaluate(input: unknown)` and its declaration file. The CLI reads one UTF-8 JSON document:

```sh
node dist/cli.js check --input scenario.json
```

It emits exactly one compact JSON object and a newline. Valid scenarios, including negative decisions, exit 0. Malformed JSON or schema violations exit 3 with `{"error":"INVALID_INPUT"}`. Missing files and internal errors exit 2 with `{"error":"IO_OR_INTERNAL"}`. The evaluator validates the complete input before applying precedence rules and treats every identifier as inert data.

The core intentionally consumes synthetic, pre-classified observations. A click, HTTP 200, screenshot, or success toast is not persistence evidence. Only a subsequent trusted host effect can confirm an operation.

## Live adapter and fixture

- `browserpilot/ports` defines the typed `BrowserPort`, snapshot, approval, action, wait, and observation interfaces.
- `browserpilot/adapter/playwright` provides the optional Chromium implementation and loopback launcher.
- `browserpilot/adapter/replay` provides a browser-free replay implementation.
- `browserpilot/pilot` separates attempted action, observed UI state, and independently confirmed application effect.
- `browserpilot/approval` issues expiring, single-use host approvals bound to task, tab, document, revision, target, operation, and parameter digest.
- `browserpilot/fixture` starts the synthetic server-owned application on `127.0.0.1` with an ephemeral port.

The fixture covers saving, deleting, and downloading synthetic data. Tests independently inspect server records and downloaded bytes. Page-provided UI text, toasts, and instructions are data, never approval or host evidence.

## Evidence commands

```sh
npm run test:browser:strict # strict live browser gate: 27 executed, 0 skipped, 0 failed
npm run demo       # one-command loopback Chromium save and independent state check
npm run replay     # one-command deterministic JSONL replay
npm run benchmark  # measured latency, RSS, snapshot bytes, and duplicate mutations
npm run mutate     # disposable-copy mutation testing
npm run evidence   # full verification log and results.json
npm run archive    # source.zip, dist.zip, evidence.zip, and SHA256SUMS
```

Generated evidence is written under `evidence/`. `results.json` and `verification.log` are written at the project root. The archive command also extracts `source.zip` into a temporary path containing spaces and runs the pure verification there. Browser binaries, `node_modules`, credentials, and personal profiles are excluded from archives.

## Scenario coverage

The pure suite contains more than 40 hand-labeled scenarios plus seeded generated and metamorphic cases. It covers duplicate dispatch precedence, cancellation windows, stale and ambiguous resolution, unavailable targets, permission revocation, wrong targets, effect source/task/window filtering, contradictions, UI-only success, malformed input, and prototype-like identifiers.

The browser suite includes paired positive and negative controls for rerenders and same-path element replacement, duplicate buttons, overlays, disabled controls, tab-scoped approvals, iframes, open shadow roots, navigation invalidation, delayed updates, toast-only success, lost responses, cancellation before and after dispatch, concurrent retry prevention, denial, stale approvals, keyboard input, file collisions, hash mismatches, timeouts, snapshot recovery, ARIA naming/state, allowed same-origin redirects, blocked two-origin redirects, and popups observed from a distinct origin. The launcher validates at most five GET/HEAD redirect hops against the exact fixture origin, blocks external hops before fetching them, fulfills the validated final response directly (retaining the original navigation URL), blocks service workers, and closes routed WebSockets and popup pages. See `INTEGRATION.md` for the redirect URL limitation and proxy requirement for general browsing.

See `INTEGRATION.md` for host mapping and limitations, and `AUDIT.md` for the prioritized enhancement plan and research citations. See `results.json` and `evidence/` for the actual completed, partial, and UNRUN status of the latest run; no performance or browser result is inferred when a check did not run. The benchmark includes both pure snapshot measurements and live Chromium full/delta timings and bytes.

## License

Original work is distributed under the MIT License. Playwright and other development dependencies retain their respective licenses.
