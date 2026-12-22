import type { Scope } from "./core.js";
import type {
  BudgetTooSmall,
  Snapshot,
  SnapshotMessage,
  SnapshotNode,
  SnapshotRequest,
  SnapshotResult,
} from "./ports.js";

const textLimit = 240;
const nameLimit = 160;

function hash(value: string): string {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 0x01000193);
  }
  return (result >>> 0).toString(16).padStart(8, "0");
}

function bounded(value: string, limit: number): string {
  return Array.from(value).slice(0, limit).join("");
}

function compactNode(node: Omit<SnapshotNode, "ref">, ref: string): SnapshotNode {
  return {
    ref,
    key: node.key,
    role: bounded(node.role, 80),
    name: bounded(node.name, nameLimit),
    state: node.state.slice(0, 20).map((item) => bounded(item, 80)),
    labels: node.labels.slice(0, 20).map((item) => bounded(item, nameLimit)),
    frame: bounded(node.frame, 160),
    visible: node.visible,
    enabled: node.enabled,
    text: bounded(node.text, textLimit),
  };
}

export interface SnapshotMetadataInput {
  intendedTarget?: string | null;
  requiredActions?: string[];
  errors?: string[];
}

export function createSnapshot(
  scope: Scope,
  input: Array<Omit<SnapshotNode, "ref">>,
  unsupported: string[] = [],
  metadata: SnapshotMetadataInput = {},
): Snapshot {
  const occurrences = new Map<string, number>();
  const nodes = input.map((node) => {
    const identity = `${node.frame}\u0000${node.key}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    const ref = `r_${hash(JSON.stringify([scope, identity, occurrence]))}`;
    return compactNode(node, ref);
  });
  const intendedTarget = metadata.intendedTarget == null ? null : bounded(metadata.intendedTarget, 160);
  const requiredActions = (metadata.requiredActions ?? []).slice(0, 20).map((item) => bounded(item, 80));
  const errors = (metadata.errors ?? []).slice(0, 20).map((item) => bounded(item, 240));
  return {
    id: `s_${hash(JSON.stringify([scope, nodes, unsupported, intendedTarget, requiredActions, errors]))}`,
    scope: { ...scope },
    nodes,
    unsupported: unsupported.slice(0, 20).map((item) => bounded(item, 160)),
    intendedTarget,
    requiredActions,
    errors,
  };
}

function changed(left: SnapshotNode, right: SnapshotNode): boolean {
  return JSON.stringify({ ...left, ref: undefined }) !== JSON.stringify({ ...right, ref: undefined });
}

export function diffSnapshots(base: Snapshot, next: Snapshot): Pick<SnapshotMessage, "nodes" | "removed" | "unsupported"> {
  const previous = new Map(base.nodes.map((node) => [node.ref, node]));
  const current = new Map(next.nodes.map((node) => [node.ref, node]));
  const nodes = next.nodes.filter((node) => {
    const old = previous.get(node.ref);
    return old === undefined || changed(old, node);
  });
  const removed = base.nodes.filter((node) => !current.has(node.ref)).map((node) => node.ref);
  return { nodes, removed, unsupported: next.unsupported };
}

export function serializeSnapshot(message: SnapshotMessage): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(message));
}

export function snapshotMessage(request: SnapshotRequest, base: Snapshot | undefined, next: Snapshot): SnapshotResult {
  const canDelta = base !== undefined && JSON.stringify(base.scope) === JSON.stringify(next.scope);
  const requestedTarget = request.intendedTarget !== undefined ? request.intendedTarget : next.intendedTarget;
  const intendedTarget = requestedTarget == null ? null : bounded(requestedTarget, 160);
  const requiredActions = (request.requiredActions ?? next.requiredActions).slice(0, 20).map((item) => bounded(item, 80));
  const errors = (request.errors ?? next.errors).slice(0, 20).map((item) => bounded(item, 240));
  const message: SnapshotMessage = canDelta && base !== undefined
    ? {
        kind: "delta",
        base: base.id,
        id: next.id,
        scope: { ...next.scope },
        ...diffSnapshots(base, next),
        intendedTarget,
        requiredActions,
        errors,
      }
    : {
        kind: "full",
        base: null,
        id: next.id,
        scope: { ...next.scope },
        nodes: next.nodes,
        removed: [],
        unsupported: next.unsupported,
        intendedTarget,
        requiredActions,
        errors,
      };
  const bytes = serializeSnapshot(message).byteLength;
  if (bytes > request.budget) {
    const error: BudgetTooSmall = { kind: "budget_too_small", required: bytes, limit: request.budget };
    return error;
  }
  return { kind: message.kind, message, bytes };
}
