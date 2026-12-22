import { createHash, randomUUID } from "node:crypto";
import type { ApprovalBinding, ApprovalConsumer, ApprovalTicket } from "./ports.js";

interface StoredApproval {
  binding: ApprovalBinding;
  expiresAt: number;
  used: boolean;
}

function sameScope(left: ApprovalBinding["scope"], right: ApprovalBinding["scope"]): boolean {
  return left.task === right.task
    && left.tab === right.tab
    && left.document === right.document
    && left.revision === right.revision;
}

function sameBinding(left: ApprovalBinding, right: ApprovalBinding): boolean {
  return left.goal === right.goal
    && left.operation === right.operation
    && left.target === right.target
    && left.parameterDigest === right.parameterDigest
    && sameScope(left.scope, right.scope);
}

export class ApprovalService implements ApprovalConsumer {
  private readonly approvals = new Map<string, StoredApproval>();

  constructor(private readonly now: () => number = Date.now, private readonly capacity = 1_000) {
    if (!Number.isSafeInteger(capacity) || capacity <= 0) {
      throw new RangeError("approval capacity must be positive");
    }
  }

  get pendingCount(): number {
    this.prune();
    return this.approvals.size;
  }

  issue(binding: ApprovalBinding, ttlMs: number): ApprovalTicket {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError("approval TTL must be positive");
    }
    this.prune();
    if (this.approvals.size >= this.capacity) {
      throw new RangeError("approval capacity exceeded");
    }
    const id = randomUUID();
    this.approvals.set(id, { binding: structuredClone(binding), expiresAt: this.now() + ttlMs, used: false });
    return { id, issuer: "host" };
  }

  consume(ticket: ApprovalTicket, binding: ApprovalBinding, now = this.now()): boolean {
    this.prune(now);
    if (typeof ticket?.id !== "string" || ticket.issuer !== "host") {
      return false;
    }
    const stored = this.approvals.get(ticket.id);
    if (stored === undefined || stored.used || now >= stored.expiresAt) {
      return false;
    }
    stored.used = true;
    return sameBinding(stored.binding, binding);
  }

  private prune(now = this.now()): void {
    for (const [id, approval] of this.approvals) {
      if (approval.used || now >= approval.expiresAt) this.approvals.delete(id);
    }
  }

  revoke(ticket: ApprovalTicket): void {
    this.prune();
    const stored = this.approvals.get(ticket.id);
    if (stored !== undefined) {
      stored.used = true;
    }
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(source).sort()) {
      result[key] = canonical(source[key]);
    }
    return result;
  }
  return value;
}

export function digestParameters(value: unknown): string {
  const serialized = JSON.stringify(canonical(value)) ?? "null";
  return createHash("sha256").update(serialized).digest("hex");
}
