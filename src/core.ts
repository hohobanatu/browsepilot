export const BP_SCHEMA = "bp@1" as const;

export type Goal = "save" | "delete" | "download";
export type Decision = "blocked" | "ready" | "unsafe" | "failed" | "verified" | "unknown";
export type Reason =
  | "duplicate"
  | "cancelled"
  | "missing"
  | "stale"
  | "ambiguous"
  | "unavailable"
  | "permission"
  | "authorized"
  | "wrong_target"
  | "contradiction"
  | "confirmed"
  | "no_effect";

export interface Scope {
  task: string;
  tab: string;
  document: string;
  revision: number;
}

export interface ResolveEvent {
  kind: "resolve";
  scope: Scope;
  target: string;
  matches: number;
  enabled: boolean;
  visible: boolean;
}

export interface ApprovalEvent {
  kind: "approval";
  operation: string;
  target: string;
  scope: Scope;
  allow: boolean;
}

export interface DispatchEvent {
  kind: "dispatch";
  operation: string;
  target: string;
  scope: Scope;
}

export interface UiEvent {
  kind: "ui";
  operation: string;
  value: string;
}

export interface EffectEvent {
  kind: "effect";
  operation: string;
  task: string;
  source: "store" | "file";
  value: string;
}

export interface CancelEvent {
  kind: "cancel";
  operation: string;
}

export type Event = ResolveEvent | ApprovalEvent | DispatchEvent | UiEvent | EffectEvent | CancelEvent;

export interface Input {
  schema: typeof BP_SCHEMA;
  goal: Goal;
  scope: Scope;
  target: string;
  operation: string;
  expected: string;
  events: Event[];
}

export interface Output {
  decision: Decision;
  reason: Reason;
  dispatches: number;
}

export class InvalidInputError extends Error {
  constructor(message = "invalid input") {
    super(message);
    this.name = "InvalidInputError";
  }
}

const identifier = /^[A-Za-z0-9_.:-]{1,96}$/;
const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError();
  }
  const prototype = Object.getPrototypeOf(value) as object | null;
  if (prototype !== Object.prototype && prototype !== null) {
    throw new InvalidInputError();
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new InvalidInputError();
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      throw new InvalidInputError();
    }
  }
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, keys: readonly string[]): void {
  const actual = Object.getOwnPropertyNames(value);
  if (actual.length !== keys.length || !keys.every((key) => hasOwn(value, key))) {
    throw new InvalidInputError();
  }
}

function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new InvalidInputError();
  }
  const match = identifier.exec(value);
  if (match?.[0] !== value) {
    throw new InvalidInputError();
  }
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new InvalidInputError();
  }
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new InvalidInputError();
  }
  return value;
}

function scope(value: unknown): Scope {
  const item = record(value);
  exact(item, ["task", "tab", "document", "revision"]);
  return {
    task: text(item.task),
    tab: text(item.tab),
    document: text(item.document),
    revision: integer(item.revision),
  };
}

function event(value: unknown): Event {
  const item = record(value);
  if (typeof item.kind !== "string") {
    throw new InvalidInputError();
  }
  switch (item.kind) {
    case "resolve": {
      exact(item, ["kind", "scope", "target", "matches", "enabled", "visible"]);
      return {
        kind: "resolve",
        scope: scope(item.scope),
        target: text(item.target),
        matches: integer(item.matches),
        enabled: boolean(item.enabled),
        visible: boolean(item.visible),
      };
    }
    case "approval": {
      exact(item, ["kind", "operation", "target", "scope", "allow"]);
      return {
        kind: "approval",
        operation: text(item.operation),
        target: text(item.target),
        scope: scope(item.scope),
        allow: boolean(item.allow),
      };
    }
    case "dispatch": {
      exact(item, ["kind", "operation", "target", "scope"]);
      return {
        kind: "dispatch",
        operation: text(item.operation),
        target: text(item.target),
        scope: scope(item.scope),
      };
    }
    case "ui": {
      exact(item, ["kind", "operation", "value"]);
      return { kind: "ui", operation: text(item.operation), value: text(item.value) };
    }
    case "effect": {
      exact(item, ["kind", "operation", "task", "source", "value"]);
      if (item.source !== "store" && item.source !== "file") {
        throw new InvalidInputError();
      }
      return {
        kind: "effect",
        operation: text(item.operation),
        task: text(item.task),
        source: item.source,
        value: text(item.value),
      };
    }
    case "cancel": {
      exact(item, ["kind", "operation"]);
      return { kind: "cancel", operation: text(item.operation) };
    }
    default:
      throw new InvalidInputError();
  }
}

export function validate(input: unknown): Input {
  const item = record(input);
  exact(item, ["schema", "goal", "scope", "target", "operation", "expected", "events"]);
  if (item.schema !== BP_SCHEMA) {
    throw new InvalidInputError();
  }
  if (item.goal !== "save" && item.goal !== "delete" && item.goal !== "download") {
    throw new InvalidInputError();
  }
  if (!Array.isArray(item.events) || item.events.length > 10_000) {
    throw new InvalidInputError();
  }
  for (let index = 0; index < item.events.length; index += 1) {
    if (!hasOwn(item.events, String(index))) {
      throw new InvalidInputError();
    }
  }
  const validated: Input = {
    schema: BP_SCHEMA,
    goal: item.goal,
    scope: scope(item.scope),
    target: text(item.target),
    operation: text(item.operation),
    expected: text(item.expected),
    events: item.events.map(event),
  };
  return validated;
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.task === right.task && left.tab === right.tab && left.document === right.document && left.revision === right.revision;
}

function blocked(decision: "blocked" | "unsafe", reason: Reason, dispatches: number): Output {
  return { decision, reason, dispatches };
}

export function evaluate(input: unknown): Output {
  const valid = validate(input);
  const dispatches = valid.events.filter((item): item is DispatchEvent =>
    item.kind === "dispatch" && item.operation === valid.operation,
  );
  if (dispatches.length >= 2) {
    return blocked("unsafe", "duplicate", dispatches.length);
  }

  const dispatchIndex = dispatches.length === 1
    ? valid.events.findIndex((item) => item.kind === "dispatch" && item.operation === valid.operation)
    : -1;
  const prefix = dispatchIndex < 0 ? valid.events : valid.events.slice(0, dispatchIndex);
  const count = dispatches.length;

  if (prefix.some((item) => item.kind === "cancel" && item.operation === valid.operation)) {
    return blocked(count === 1 ? "unsafe" : "blocked", "cancelled", count);
  }

  let resolution: ResolveEvent | undefined;
  for (let index = prefix.length - 1; index >= 0; index -= 1) {
    const item = prefix[index];
    if (item?.kind === "resolve" && item.target === valid.target) {
      resolution = item;
      break;
    }
  }
  if (resolution === undefined) {
    return blocked(count === 1 ? "unsafe" : "blocked", "missing", count);
  }
  if (!sameScope(resolution.scope, valid.scope)) {
    return blocked(count === 1 ? "unsafe" : "blocked", "stale", count);
  }
  if (resolution.matches === 0) {
    return blocked(count === 1 ? "unsafe" : "blocked", "missing", count);
  }
  if (resolution.matches > 1) {
    return blocked(count === 1 ? "unsafe" : "blocked", "ambiguous", count);
  }
  if (!resolution.visible || !resolution.enabled) {
    return blocked(count === 1 ? "unsafe" : "blocked", "unavailable", count);
  }

  let approval: ApprovalEvent | undefined;
  for (let index = prefix.length - 1; index >= 0; index -= 1) {
    const item = prefix[index];
    if (item?.kind === "approval" && item.operation === valid.operation) {
      approval = item;
      break;
    }
  }
  if (
    approval === undefined
    || !approval.allow
    || approval.target !== valid.target
    || !sameScope(approval.scope, valid.scope)
  ) {
    return blocked(count === 1 ? "unsafe" : "blocked", "permission", count);
  }

  if (count === 0) {
    return { decision: "ready", reason: "authorized", dispatches: 0 };
  }

  const dispatch = dispatches[0];
  if (dispatch === undefined || dispatch.target !== valid.target || !sameScope(dispatch.scope, valid.scope)) {
    return blocked("unsafe", "wrong_target", count);
  }

  const source = valid.goal === "download" ? "file" : "store";
  const effects = valid.events.slice(dispatchIndex + 1).filter((item): item is EffectEvent =>
    item.kind === "effect"
    && item.operation === valid.operation
    && item.task === valid.scope.task
    && item.source === source,
  );
  if (effects.some((item) => item.value !== valid.expected)) {
    return { decision: "failed", reason: "contradiction", dispatches: count };
  }
  if (effects.some((item) => item.value === valid.expected)) {
    return { decision: "verified", reason: "confirmed", dispatches: count };
  }
  return { decision: "unknown", reason: "no_effect", dispatches: count };
}
