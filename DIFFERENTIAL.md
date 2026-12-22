# Differential integration notes

This document compares BrowserPilot's two execution modes; it does not use or fetch another coding assistant or implementation.

| Concern | Frozen `bp@1` synthetic contract | Live adapter and fixture |
| --- | --- | --- |
| Input | Ordered, pre-classified events with exact schema validation | Host port calls and compact accessibility snapshots |
| Target readiness | Latest same-target resolve in the readiness prefix | Fresh native Playwright role/name resolution scoped by tab, frame, document, and revision, with scoped snapshot refs and DOM identity checks |
| Approval | Approval events supplied as inert observations | Host-issued expiring single-use ticket bound to operation and parameter digest |
| Action | Dispatch events, including invalid ones for counting | Opaque ref plus fresh visibility/enabled recheck before one click or download |
| UI result | `ui` events are diagnostic only | Snapshot text, focus, status, and toasts remain diagnostic only |
| Application effect | Subsequent matching `effect` events | Independent server-state observer or downloaded-file hash observer |
| Uncertain outcome | `unknown/no_effect`; never replay | `reconciliationRequired` blocks further actions until independent reconciliation |
| Negative controls | Duplicate, stale, ambiguous, denied, contradictory, and UI-only streams | Duplicate buttons, same-path rerenders, concurrent retries with one mutation, overlays, disabled controls, stale scopes, toast-only saves, lost responses, hash mismatches, allowed same-origin redirects, blocked two-origin redirects, and distinct-origin popup denial |
| Network boundary | Not applicable to inert synthetic events | Exact-origin routing, at most five validated GET/HEAD redirect hops, external-hop denial before fetching, blocked service workers, and closed routed WebSockets/popups; general egress requires a proxy or firewall |

## Paired controls

The pure suite pairs a verified stream with its missing-witness, UI-substituted, duplicate-dispatch, changed-scope, and contradictory-value variants. The browser suite pairs real save/delete/download success with toast-only, ambiguous, disabled, stale, denied, lost-response, timeout, and hash-mismatch variants. Independent assertions inspect fixture records or downloaded bytes rather than trusting the page.

## Intentional differences

The frozen evaluator is deterministic and side-effect free; it cannot establish real persistence by itself. The live adapter adds host policy and browser I/O, so its results can be partial or UNRUN when optional browser dependencies are unavailable. The live adapter does not weaken the frozen rule that a click or success message is not confirmation.

## Exactly-once boundary

Both modes reject automatic replay after an uncertain mutation. The live system still needs a persistent host operation ledger for crash recovery and multi-worker idempotency; exactly-once application effects are outside what a browser adapter can prove.
