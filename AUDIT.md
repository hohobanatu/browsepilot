# BrowserPilot audit and enhancement plan

## Audit summary

The project has a strong foundation: the frozen evaluator is deterministic and dependency-free, approvals are host-issued and bound to scope, UI observations are separated from host effects, and the offline fixture has independent state checks. The existing pure tests, browser controls, mutation runs, benchmarks, and archives provide useful regression evidence.

The audit found and addressed four substantive gaps:

1. **Network egress:** Playwright can follow redirect hops without calling the route handler again. A two-loopback-origin reproduction reached the second origin. The launcher now fetches with `maxRedirects: 0`, fails closed on every redirect, blocks service workers, and closes routed WebSockets. Chromium sandboxing remains enabled.
2. **Concurrent mutations:** simultaneous runs of one operation could pass the old duplicate check before either reached `act`. Pending reservation and serialized pilot execution now prevent that race.
3. **Element identity:** path-based refs could be reused by a replacement element with the same label. Refs now retain Playwright element handles and verify actual DOM identity before action.
4. **Lifecycle and snapshot quality:** approval tickets are pruned and capacity-bounded, launcher failures clean up resources, frame navigation invalidates refs, and snapshot serialization skips expensive non-interactive work while honoring `aria-labelledby` and additional states. Target resolution now delegates accessible-name computation to native Playwright role/name locators while retaining BrowserPilot’s scoped refs and identity checks.

## Prioritized enhancements

Impact, effort, and risk are qualitative engineering judgments, not benchmark measurements.

| Priority | Enhancement | Impact | Effort | Risk | Decision |
| --- | --- | --- | --- | --- | --- |
| 1 | Fail-closed redirects, service-worker blocking, and WebSocket policy | High security | Medium | High if done with a proxy; contained here | **Implemented** |
| 2 | Atomic pending reservation and serialized pilot execution | High reliability | Low | Medium | **Implemented** |
| 3 | DOM-identity-bound opaque refs | High safety | Medium | High if based on page-supplied IDs | **Implemented with element handles** |
| 4 | Frame and document navigation invalidation | Medium reliability | Low | Medium | **Implemented** |
| 5 | Compact, accessible, performant snapshots and native target resolution | Medium context/performance | Medium | Low | **Implemented** |
| 6 | Approval expiry pruning and bounded capacity | Medium resource safety | Low | Low | **Implemented** |
| 7 | Launcher and temporary-resource cleanup | Medium reliability | Low | Low | **Implemented** |
| 8 | Durable cross-process operation journal and idempotency ledger | High exactly-once capability | High | High | **Deferred** |
| 9 | General multi-tab and cross-origin browsing | High capability | High | High | **Deferred** |
| 10 | General HTML reporting and a second JSONL server protocol | Medium operability | Medium | Medium | **Deferred** |

## Why the last three are deferred

- **Durable idempotency:** the current pilot intentionally provides at-most-one attempt per process and requires reconciliation after uncertainty. A crash-safe ledger needs durable atomic writes, recovery semantics, retention, and host idempotency keys. Adding a partial journal would create false exactly-once confidence and duplicate the host's future persistence layer.
- **General multi-tab/cross-origin support:** the fixture is deliberately single-page and closes popups. Cross-origin frames and closed shadow roots remain explicitly unsupported. General browser coverage would be a separate product boundary, not a safe incremental fix.
- **Another reporting subsystem:** deterministic replay JSONL, raw verification logs, benchmark JSON, mutation logs, and ZIP evidence already cover the current need. A general HTML report or network JSONL server would duplicate those compartments and expand attack surface without improving the core workflow.

## Research consulted

- [Playwright network guide](https://playwright.dev/docs/network) — routing applies to popups, but redirect handling is a single unit and service workers can hide requests.
- [Playwright ARIA snapshots](https://playwright.dev/docs/aria-snapshots) — roles, accessible names, attributes, and values are the appropriate accessibility representation.
- [Playwright browser contexts](https://playwright.dev/docs/browser-contexts) — isolated contexts are the appropriate boundary for general multi-page expansion; the fixture intentionally remains single-page.
- [W3C accessible name computation](https://www.w3.org/TR/accname-1.2/) and [WAI naming guidance](https://www.w3.org/WAI/ARIA/apg/practices/names-and-descriptions/) — accessible naming and state semantics.
- [OWASP MCP Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html) and [AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html) — validate every request hop, use egress controls, require host approval, and make high-impact actions idempotent where possible.
- [Martin Fowler on mutation testing](https://martinfowler.com/bliki/MutationTesting.html) — mutation testing probes whether tests detect deliberate faults; it is evidence about tests, not a production reliability guarantee.
- [Node.js file-system documentation](https://nodejs.org/api/fs.html) — atomic rename and fsync considerations for any future durable ledger; no partial journal was added.

## Remaining limitations and technical debt

- Target resolution uses native Playwright role/name locators. The compact snapshot’s display-name serialization remains a bounded compatibility subset, not a complete ARIA accessible-name algorithm; hosts needing richer snapshot semantics should provide a richer accessibility port.
- The isolated launcher denies all HTTP redirects rather than following same-origin redirects. This is deliberate fail-closed behavior for the fixture. General untrusted browsing requires an egress proxy or firewall, not just Playwright routing.
- Pilot execution is serialized in memory. It does not survive a process crash or coordinate multiple workers; see the deferred durable-ledger item.
- Snapshot/resolve/action calls should remain serialized through `BrowserPilot`. Direct users of `PlaywrightBrowserPort` must preserve that ordering.
- Browser tests can be UNRUN when optional Chromium dependencies are unavailable; pure tests and replay remain independent.

## Verification after integration

The regression suite now includes a two-origin redirect assertion with zero external requests, same-path element replacement, concurrent duplicate execution, native ARIA target resolution and state checks, approval pruning, and live snapshot benchmarks. See `results.json`, `verification.log`, `evidence/benchmark.json`, and `evidence/mutation-results.json` for the latest raw results.
