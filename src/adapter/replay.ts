import { createSnapshot, snapshotMessage } from "../snapshot.js";
import type { Scope } from "../core.js";
import type {
  ActRequest,
  ActResult,
  ApprovalConsumer,
  BrowserPort,
  EffectObservation,
  ObserveRequest,
  ObserveResult,
  ResolveRequest,
  ResolveResult,
  Snapshot,
  SnapshotRequest,
  SnapshotResult,
  WaitRequest,
  WaitResult,
} from "../ports.js";
import type { SnapshotNode } from "../ports.js";

export interface ReplayOptions {
  scope: Scope;
  nodes?: Array<Omit<SnapshotNode, "ref">>;
  unsupported?: string[];
  resolution?: ResolveResult;
  act?: ActResult;
  effects?: EffectObservation[];
  approvals?: ApprovalConsumer;
}

const defaultNode: Omit<SnapshotNode, "ref"> = {
  key: "save",
  role: "button",
  name: "Save",
  state: [],
  labels: [],
  frame: "main",
  visible: true,
  enabled: true,
  text: "Save",
};

export class ReplayBrowserPort implements BrowserPort {
  private readonly snapshotValue: Snapshot;
  private readonly effects: EffectObservation[];
  private last: Snapshot | undefined;
  private closed = false;
  private attempts = 0;

  constructor(private readonly options: ReplayOptions) {
    this.snapshotValue = createSnapshot(options.scope, options.nodes ?? [defaultNode], options.unsupported);
    this.effects = (options.effects ?? []).map((effect) => ({ ...effect }));
  }

  get actCount(): number {
    return this.attempts;
  }

  recordEffect(effect: EffectObservation): void {
    this.effects.push({ ...effect });
  }

  async snapshot(request: SnapshotRequest): Promise<SnapshotResult> {
    if (this.closed) {
      throw new Error("closed");
    }
    const base = request.base === null ? undefined : this.last?.id === request.base ? this.last : undefined;
    const result = snapshotMessage(request, base, this.snapshotValue);
    if (result.kind !== "budget_too_small") {
      this.last = this.snapshotValue;
    }
    return result;
  }

  async resolve(_request: ResolveRequest): Promise<ResolveResult> {
    if (this.options.resolution !== undefined) {
      return { ...this.options.resolution };
    }
    const node = this.snapshotValue.nodes[0];
    return {
      matches: node === undefined ? 0 : 1,
      enabled: node?.enabled ?? false,
      visible: node?.visible ?? false,
      scope: { ...this.options.scope },
      ref: node?.ref ?? null,
      reason: node === undefined ? "missing" : "ok",
    };
  }

  async act(request: ActRequest): Promise<ActResult> {
    this.attempts += 1;
    if (this.options.approvals !== undefined && !this.options.approvals.consume(request.approval, request.binding)) {
      return { dispatched: false, responseLost: false, error: "permission" };
    }
    if (this.options.act !== undefined) {
      return { ...this.options.act };
    }
    return { dispatched: true, responseLost: false, error: null };
  }

  async waitFor(request: WaitRequest): Promise<WaitResult> {
    const effect = this.effects.find((item) => item.operation === request.operation && item.trust === "host");
    if (request.predicate === "effect" && effect !== undefined) {
      return { kind: "effect", sequence: effect.sequence };
    }
    if (request.predicate === "resolved") {
      return { kind: "ready", sequence: null };
    }
    return { kind: "timeout", sequence: null };
  }

  async observe(request: ObserveRequest): Promise<ObserveResult> {
    const effects = this.effects.filter((effect) =>
      effect.trust === "host"
      && effect.sequence > request.since
      && effect.operation === request.operation
      && effect.task === request.task
      && effect.source === request.source,
    );
    return { effects: effects.map((effect) => ({ ...effect })), complete: true };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}
