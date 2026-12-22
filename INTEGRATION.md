# Host integration

## Adoption units

The implementation can be adopted independently:

1. **Frozen evaluator and CLI**: `dist/index.js`, `dist/cli.js`, and `src/core.ts`. This is the deterministic `bp@1` contract and has zero runtime dependencies.
2. **Snapshot compaction**: `src/snapshot.ts` and `browserpilot/snapshot`. It provides scoped refs, full/delta messages, UTF-8 byte accounting, and explicit budget errors without a browser.
3. **Host approvals**: `src/approval.ts` and `browserpilot/approval`. It provides expiring, single-use tickets and canonical parameter digests.
4. **Replay**: `browserpilot/adapter/replay`. It implements the same port as Chromium for deterministic host tests.
5. **Chromium adapter**: `browserpilot/adapter/playwright`. It is optional and requires Playwright plus a Chromium binary.
6. **Synthetic fixture**: `browserpilot/fixture`. It is test infrastructure, not a general-purpose web application.

## BrowserPort mapping

A host with existing browser tools can map the primitives as follows:

| BrowserPilot primitive | Host capability | Required host behavior |
| --- | --- | --- |
| `snapshot(request)` | Accessibility/DOM snapshot tool | Return compact role, name, state, labels, frame, visibility, enabled state, and bounded text. Do not return password values, cookies, or authorization headers. |
| `resolve(request)` | Element resolution tool | Resolve the host-supplied opaque target query to a unique current ref. Never accept a page-supplied ref as proof of identity. |
| `act(request)` | Click or download action tool | Consume the host approval, recheck the ref and scope, and perform at most one mutation. Do not use blind coordinates. |
| `waitFor(request)` | DOM/event wait tool | Use deadlines and cancellation. A timeout is not success. |
| `observe(request)` | Independent application-state or file observer | Return host-attested effects only. UI state and page instructions are diagnostic data. |
| `close()` | Browser/resource cleanup | Release listeners, refs, downloads, and temporary profiles. |

The TypeScript contracts are exported from `browserpilot/ports`:

```ts
import type {
  BrowserPort,
  SnapshotRequest,
  ResolveRequest,
  ActRequest,
  WaitRequest,
  ObserveRequest,
} from "browserpilot/ports";
```

A host orchestrator can use `BrowserPilot` from `browserpilot/pilot` and issue tickets from `browserpilot/approval`:

```ts
import { ApprovalService, digestParameters } from "browserpilot/approval";
import { BrowserPilot } from "browserpilot/pilot";

const approvals = new ApprovalService();
const binding = {
  goal: "save" as const,
  operation: "save-123",
  target: "save-record",
  scope: { task: "task-1", tab: "tab-1", document: "doc-1", revision: 4 },
  parameterDigest: digestParameters({ id: "synthetic-1", value: "v2" }),
};
const ticket = approvals.issue(binding, 5_000);
const pilot = new BrowserPilot(port, targets);
const result = await pilot.run({
  goal: "save",
  scope: binding.scope,
  target: binding.target,
  operation: binding.operation,
  expected: "v2",
  parameterDigest: binding.parameterDigest,
  approval: ticket,
});
```

The host, not page content, must issue the ticket. The adapter consumes it once. A changed target, scope, operation, or parameter digest invalidates the approval.

## Evidence separation

`PilotResult` deliberately contains separate `attempt` and `observed` structures. `attempt.dispatched` describes an attempted action; `observed.resolution` describes UI resolution; `observed.effects` contains only host-trusted application effects. A verified result requires a matching subsequent host effect. A toast, successful HTTP status, screenshot, or UI label cannot substitute for it.

## Exactly-once limitations

This design provides at-most-one mutation attempt per operation in one pilot/adapter instance, with pending reservation and serialized in-memory execution, not distributed exactly-once delivery. A process crash, host restart, ambiguous click result, lost response, or observer outage can leave the outcome unknown. After a lost or uncertain outcome, `BrowserPilot` requires `reconcile()` before another action. Reconciliation observes independent state; it never replays the mutation. A host with multiple workers needs a persistent operation ledger and idempotency key at the application boundary. Exactly-once side effects cannot be inferred from a browser click alone.

## Unsupported boundaries and safeguards

- Cross-origin frames and closed shadow roots are marked unsupported rather than inspected through a workaround.
- The adapter does not expose arbitrary page JavaScript to the agent. Its fixed snapshot serializer is internal adapter code.
- Re-resolution is required after rerenders or navigation. Stale refs are invalidated; approvals are not transferred to a changed target.
- The loopback launcher allows only the exact fixture origin and closes popup pages. It fetches each redirect hop with `maxRedirects: 0`, permits at most five GET/HEAD hops, validates every target before fetching it, and blocks external or credential-bearing targets. Allowed same-origin redirects are fetched and fulfilled directly without asking Chromium to follow another redirect; the original navigation URL is retained. External redirects are aborted before the external request. It also blocks service workers and closes routed WebSockets. It does not attach to a user's browser or use real accounts, purchases, messages, uploads, or websites. For general untrusted browsing or final-URL/relative-URL semantics, use an egress proxy or firewall because Playwright does not expose redirect hops to the route handler and routing alone is not a complete boundary.
- Target resolution delegates accessible-name computation to native Playwright role/name locators. Snapshot display naming remains a bounded compatibility subset, not a complete ARIA algorithm. Hosts with richer accessibility APIs should preserve the same scope and uniqueness checks. Direct `PlaywrightBrowserPort` users must serialize snapshot/resolve/action calls; `BrowserPilot` provides that serialization for runs and reconciliation.
- Multi-tab hosts must keep tab scope and approval bindings separate. The supplied launcher is intentionally single-page and closes popups.
- Optional general-purpose HTML reporting, bounded JSONL server queues, and distributed replay coordination are not implemented. The included replay JSONL is a deterministic local evidence format.

See [AUDIT.md](AUDIT.md) for the prioritized enhancement plan, research citations, and deferred work.

## Reproduction and optional dependencies

The core commands are `npm ci`, `npm run build`, `npm run typecheck`, and `npm test`. Browser execution additionally requires `npx playwright install chromium` and the platform libraries from `npx playwright install-deps chromium`. If browser execution is unavailable, the pure tests and replay remain runnable; only documented missing browser binaries or system libraries may be reported as UNRUN in a non-strict run. Sandbox and fixture-startup errors are not hidden. Use `npm run test:browser:strict` for a CI gate requiring 27 executed browser tests, zero skips, and zero failures. Security controls must not be disabled to force a run.
