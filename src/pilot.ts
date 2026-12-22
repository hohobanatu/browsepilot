import type { Decision, Goal, Reason, Scope } from "./core.js";
import type {
  ActResult,
  ApprovalTicket,
  BrowserPort,
  EffectObservation,
  ObserveResult,
  ResolveResult,
  TargetQuery,
} from "./ports.js";

export interface PilotRequest {
  goal: Goal;
  scope: Scope;
  target: string;
  operation: string;
  expected: string;
  parameterDigest: string;
  approval: ApprovalTicket;
  since?: number;
  timeoutMs?: number;
  budget?: number;
}

export interface PilotResult {
  decision: Decision;
  reason: Reason | "snapshot_budget" | "unsupported" | "action_failed" | "reconciliation_required";
  attempt: {
    dispatched: boolean;
    responseLost: boolean;
    error: string | null;
  };
  observed: {
    snapshot: string | null;
    resolution: ResolveResult | null;
    effects: EffectObservation[];
  };
  reconciliationRequired: boolean;
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.task === right.task && left.tab === right.tab && left.document === right.document && left.revision === right.revision;
}

function emptyResult(reason: PilotResult["reason"], decision: Decision = "blocked"): PilotResult {
  return {
    decision,
    reason,
    attempt: { dispatched: false, responseLost: false, error: null },
    observed: { snapshot: null, resolution: null, effects: [] },
    reconciliationRequired: false,
  };
}

export class BrowserPilot {
  private readonly attempted = new Set<string>();
  private readonly pending = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private reconciliationRequired = false;

  constructor(
    private readonly port: BrowserPort,
    private readonly targets: ReadonlyMap<string, TargetQuery>,
  ) {}

  async run(request: PilotRequest): Promise<PilotResult> {
    if (this.reconciliationRequired) {
      const result = emptyResult("reconciliation_required", "unknown");
      result.attempt.error = "reconcile before another action";
      result.reconciliationRequired = true;
      return result;
    }
    if (this.attempted.has(request.operation) || this.pending.has(request.operation)) {
      const result = emptyResult("duplicate", "unsafe");
      result.attempt.error = "operation already attempted or pending";
      return result;
    }
    this.pending.add(request.operation);
    try {
      return await this.exclusive(() => this.runReserved(request));
    } finally {
      this.pending.delete(request.operation);
    }
  }

  private async exclusive<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release: () => void = () => undefined;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await action();
    } finally {
      release();
    }
  }

  private async runReserved(request: PilotRequest): Promise<PilotResult> {
    const query = this.targets.get(request.target);
    if (query === undefined) {
      return emptyResult("unsupported");
    }

    let snapshotId: string | null = null;
    try {
      const snapshot = await this.port.snapshot({
        scope: request.scope,
        base: null,
        budget: request.budget ?? 65_536,
        intendedTarget: request.target,
        requiredActions: ["resolve", "approval", "act", "observe"],
      });
      if (snapshot.kind === "budget_too_small") {
        return emptyResult("snapshot_budget");
      }
      snapshotId = snapshot.message.id;
      if (!sameScope(snapshot.message.scope, request.scope)) {
        return emptyResult("stale");
      }
    } catch {
      return emptyResult("action_failed", "unknown");
    }

    let resolution: ResolveResult;
    try {
      resolution = await this.port.resolve({ target: request.target, scope: request.scope, query });
    } catch {
      return emptyResult("action_failed", "unknown");
    }
    if (!sameScope(resolution.scope, request.scope)) {
      return emptyResult("stale");
    }
    if (resolution.reason === "missing" || resolution.matches === 0) {
      return emptyResult("missing");
    }
    if (resolution.reason === "ambiguous" || resolution.matches > 1) {
      return emptyResult("ambiguous");
    }
    if (resolution.ref === null) {
      return emptyResult("missing");
    }
    if (resolution.reason === "unavailable" || !resolution.visible || !resolution.enabled) {
      return emptyResult("unavailable");
    }
    if (resolution.reason === "stale") {
      return emptyResult("stale");
    }
    if (resolution.reason !== "ok") {
      return emptyResult("unsupported");
    }

    this.attempted.add(request.operation);
    let act: ActResult;
    try {
      act = await this.port.act({
        operation: request.operation,
        target: request.target,
        scope: request.scope,
        ref: resolution.ref,
        query,
        binding: {
          goal: request.goal,
          operation: request.operation,
          target: request.target,
          scope: request.scope,
          parameterDigest: request.parameterDigest,
        },
        approval: request.approval,
      });
    } catch {
      const result = emptyResult("no_effect", "unknown");
      result.attempt = { dispatched: false, responseLost: true, error: "action threw" };
      result.reconciliationRequired = true;
      this.reconciliationRequired = true;
      return result;
    }

    if (!act.dispatched) {
      const result = emptyResult(act.error === "permission" ? "permission" : "no_effect", act.error === "permission" ? "blocked" : "unknown");
      result.attempt = { dispatched: false, responseLost: act.responseLost, error: act.error };
      result.observed = { snapshot: snapshotId, resolution, effects: [] };
      result.reconciliationRequired = act.responseLost || act.error !== null && act.error !== "permission";
      this.reconciliationRequired = result.reconciliationRequired;
      return result;
    }

    const since = request.since ?? 0;
    const timeoutMs = request.timeoutMs ?? 1_000;
    try {
      await this.port.waitFor({
        operation: request.operation,
        target: request.target,
        scope: request.scope,
        query,
        predicate: "effect",
        source: request.goal === "download" ? "file" : "store",
        timeoutMs,
      });
    } catch {
    }

    let observed: ObserveResult;
    try {
      observed = await this.port.observe({
        operation: request.operation,
        task: request.scope.task,
        source: request.goal === "download" ? "file" : "store",
        since,
      });
    } catch {
      const result = emptyResult("no_effect", "unknown");
      result.attempt = { dispatched: true, responseLost: act.responseLost, error: act.error };
      result.observed = { snapshot: snapshotId, resolution, effects: [] };
      result.reconciliationRequired = true;
      this.reconciliationRequired = true;
      return result;
    }
    return this.outcome(request, act, snapshotId, resolution, observed.effects, since);
  }

  async reconcile(request: PilotRequest): Promise<PilotResult> {
    return this.exclusive(() => this.reconcileReserved(request));
  }

  private async reconcileReserved(request: PilotRequest): Promise<PilotResult> {
    const since = request.since ?? 0;
    try {
      const observed = await this.port.observe({
        operation: request.operation,
        task: request.scope.task,
        source: request.goal === "download" ? "file" : "store",
        since,
      });
      const result = this.outcome(
        request,
        { dispatched: false, responseLost: true, error: null },
        null,
        null,
        observed.effects,
        since,
      );
      result.reconciliationRequired = result.decision === "unknown";
      this.reconciliationRequired = result.reconciliationRequired;
      return result;
    } catch {
      const result = emptyResult("no_effect", "unknown");
      result.attempt = { dispatched: false, responseLost: true, error: null };
      result.reconciliationRequired = true;
      this.reconciliationRequired = true;
      return result;
    }
  }

  async close(): Promise<void> {
    await this.port.close();
  }

  private outcome(
    request: PilotRequest,
    act: ActResult,
    snapshotId: string | null,
    resolution: ResolveResult | null,
    effects: EffectObservation[],
    since: number,
  ): PilotResult {
    const source = request.goal === "download" ? "file" : "store";
    const matching = effects.filter((effect) =>
      effect.trust === "host"
      && effect.sequence > since
      && effect.operation === request.operation
      && effect.task === request.scope.task
      && effect.source === source,
    );
    let decision: Decision = "unknown";
    let reason: PilotResult["reason"] = "no_effect";
    if (matching.some((effect) => effect.value !== request.expected)) {
      decision = "failed";
      reason = "contradiction";
    } else if (matching.some((effect) => effect.value === request.expected)) {
      decision = "verified";
      reason = "confirmed";
    }
    const result: PilotResult = {
      decision,
      reason,
      attempt: { dispatched: act.dispatched, responseLost: act.responseLost, error: act.error },
      observed: { snapshot: snapshotId, resolution, effects: matching },
      reconciliationRequired: act.responseLost || decision !== "verified",
    };
    this.reconciliationRequired = result.reconciliationRequired;
    return result;
  }
}
