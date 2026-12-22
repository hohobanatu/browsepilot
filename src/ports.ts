import type { Goal, Scope } from "./core.js";

export interface TargetQuery {
  role: string;
  name: string;
  frame?: string;
}

export interface SnapshotNode {
  ref: string;
  key: string;
  role: string;
  name: string;
  state: string[];
  labels: string[];
  frame: string;
  visible: boolean;
  enabled: boolean;
  text: string;
}

export interface Snapshot {
  id: string;
  scope: Scope;
  nodes: SnapshotNode[];
  unsupported: string[];
  intendedTarget: string | null;
  requiredActions: string[];
  errors: string[];
}

export interface SnapshotMessage {
  kind: "full" | "delta";
  base: string | null;
  id: string;
  scope: Scope;
  nodes: SnapshotNode[];
  removed: string[];
  unsupported: string[];
  intendedTarget: string | null;
  requiredActions: string[];
  errors: string[];
}

export interface SnapshotSuccess {
  kind: "full" | "delta";
  message: SnapshotMessage;
  bytes: number;
}

export interface BudgetTooSmall {
  kind: "budget_too_small";
  required: number;
  limit: number;
}

export type SnapshotResult = SnapshotSuccess | BudgetTooSmall;

export interface SnapshotRequest {
  scope: Scope;
  base: string | null;
  budget: number;
  intendedTarget?: string;
  requiredActions?: string[];
  errors?: string[];
}

export interface ResolveRequest {
  target: string;
  scope: Scope;
  query: TargetQuery;
}

export interface ResolveResult {
  matches: number;
  enabled: boolean;
  visible: boolean;
  scope: Scope;
  ref: string | null;
  reason: "ok" | "missing" | "ambiguous" | "unavailable" | "stale" | "unsupported";
}

export interface ApprovalBinding {
  goal: Goal;
  operation: string;
  target: string;
  scope: Scope;
  parameterDigest: string;
}

export interface ApprovalTicket {
  readonly id: string;
  readonly issuer: "host";
}

export interface ActRequest {
  operation: string;
  target: string;
  scope: Scope;
  ref: string;
  query: TargetQuery;
  binding: ApprovalBinding;
  approval: ApprovalTicket;
}

export interface ActResult {
  dispatched: boolean;
  responseLost: boolean;
  error: string | null;
}

export interface EffectObservation {
  sequence: number;
  operation: string;
  task: string;
  source: "store" | "file";
  value: string;
  trust: "host";
}

export interface ObserveRequest {
  operation: string;
  task: string;
  source: "store" | "file";
  since: number;
}

export interface ObserveResult {
  effects: EffectObservation[];
  complete: boolean;
}

export interface WaitRequest {
  operation: string;
  target: string;
  scope: Scope;
  query: TargetQuery;
  predicate: "resolved" | "effect";
  source: "store" | "file";
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface WaitResult {
  kind: "ready" | "effect" | "timeout" | "cancelled" | "unsupported";
  sequence: number | null;
}

export interface BrowserPort {
  snapshot(request: SnapshotRequest): Promise<SnapshotResult>;
  resolve(request: ResolveRequest): Promise<ResolveResult>;
  act(request: ActRequest): Promise<ActResult>;
  waitFor(request: WaitRequest): Promise<WaitResult>;
  observe(request: ObserveRequest): Promise<ObserveResult>;
  close(): Promise<void>;
}

export interface EffectSource {
  observe(request: ObserveRequest): Promise<ObserveResult>;
  subscribe(listener: () => void): () => void;
}

export interface ApprovalConsumer {
  consume(ticket: ApprovalTicket, binding: ApprovalBinding, now?: number): boolean;
}
