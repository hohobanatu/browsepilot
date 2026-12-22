import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  chromium,
  type BrowserContext,
  type ElementHandle,
  type Locator,
  type Page,
} from "playwright";
import type { Scope } from "../core.js";
import { createSnapshot, snapshotMessage, type SnapshotMetadataInput } from "../snapshot.js";
import type {
  ActRequest,
  ActResult,
  ApprovalConsumer,
  BrowserPort,
  EffectSource,
  ObserveRequest,
  ObserveResult,
  ResolveRequest,
  ResolveResult,
  Snapshot,
  SnapshotNode,
  SnapshotRequest,
  SnapshotResult,
  TargetQuery,
  WaitRequest,
  WaitResult,
} from "../ports.js";

interface RawNode {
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

interface RefRecord {
  scope: Scope;
  node: SnapshotNode;
  element: ElementHandle<Element>;
}

interface RawSnapshot {
  nodes: RawNode[];
  elements: Element[];
  unsupported: string[];
}

interface CaptureResult {
  snapshot: Snapshot;
  elements: Map<string, ElementHandle<Element>>;
}

export interface HostEffectSource extends EffectSource {
  recordFile?(name: string, bytes: Uint8Array, operation: string, task: string): unknown;
}

export interface PlaywrightPortOptions {
  context: BrowserContext;
  page: Page;
  scope: Scope;
  approvals: ApprovalConsumer;
  effectSource: HostEffectSource;
  downloadDirectory: string;
  actionTimeoutMs?: number;
  simulateLostResponse?: boolean;
}

export interface LaunchedPlaywright {
  port: PlaywrightBrowserPort;
  context: BrowserContext;
  page: Page;
  downloadDirectory: string;
  close(): Promise<void>;
}

type Role = Parameters<Page["getByRole"]>[0];

function domSnapshot(): RawSnapshot {
  const result: RawNode[] = [];
  const elements: Element[] = [];
  const unsupported: string[] = [];
  const role = (element: Element): string => {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "input") {
      if (element instanceof HTMLInputElement) {
        if (element.type === "checkbox") return "checkbox";
        if (element.type === "radio") return "radio";
        if (element.type === "button" || element.type === "submit" || element.type === "reset") return "button";
        if (element.type === "range") return "slider";
      }
      return "textbox";
    }
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "h1" || tag === "h2" || tag === "h3") return "heading";
    if (tag === "li") return "listitem";
    if (tag === "p") return "paragraph";
    return tag;
  };
  const name = (element: Element, root: Document | ShadowRoot): string => {
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const labels = labelledBy.split(/\s+/).map((id) => root.getElementById(id)?.textContent ?? "").filter(Boolean).join(" ").trim();
      if (labels) return labels;
    }
    const aria = element.getAttribute("aria-label");
    if (aria) return aria;
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      const labels = element.labels ? Array.from(element.labels).map((label) => label.textContent ?? "").join(" ") : "";
      if (labels.trim()) return labels.trim();
    }
    return (element.getAttribute("alt") ?? element.textContent ?? element.getAttribute("placeholder") ?? element.getAttribute("title") ?? "").trim();
  };
  const walk = (root: Document | ShadowRoot, frame: string, path: string): void => {
    const descendants = Array.from(root.querySelectorAll("*"));
    for (let index = 0; index < descendants.length; index += 1) {
      const element = descendants[index];
      if (!element) continue;
      const key = `${path}/${index}`;
      const interesting = element.matches("button,a,input,select,textarea,[role],h1,h2,h3,p,li,iframe");
      const hasShadowRoot = element.shadowRoot !== null;
      const isFrame = element instanceof HTMLIFrameElement;
      if (!interesting && !hasShadowRoot && !isFrame) continue;
      const isPassword = element instanceof HTMLInputElement && element.type === "password";
      const isValueInput = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement;
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      const visible = element.getClientRects().length > 0 && style?.display !== "none" && style?.visibility !== "hidden";
      const enabled = !(element instanceof HTMLButtonElement && element.disabled)
        && !(element instanceof HTMLInputElement && element.disabled)
        && !(element instanceof HTMLSelectElement && element.disabled)
        && !(element instanceof HTMLTextAreaElement && element.disabled)
        && element.getAttribute("aria-disabled") !== "true";
      const state: string[] = [];
      if (!enabled) state.push("disabled");
      if (root.activeElement === element) state.push("focused");
      if (element.getAttribute("aria-invalid") === "true") state.push("error");
      if (element.getAttribute("aria-checked") === "true" || (element instanceof HTMLInputElement && element.checked)) state.push("checked");
      if (element.getAttribute("aria-expanded") === "true") state.push("expanded");
      if (element.getAttribute("aria-pressed") === "true") state.push("pressed");
      if (element.getAttribute("aria-selected") === "true") state.push("selected");
      if (element.getAttribute("aria-required") === "true" || (element instanceof HTMLInputElement && element.required)) state.push("required");
      if (element.getAttribute("aria-readonly") === "true" || (element instanceof HTMLInputElement && element.readOnly)) state.push("readonly");
      const labels = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
        ? Array.from(element.labels ?? []).map((label) => (label.textContent ?? "").trim()).filter(Boolean)
        : [];
      if (interesting) {
        elements.push(element);
        result.push({
        key,
        role: role(element),
        name: name(element, root),
        state,
        labels,
        frame,
        visible,
        enabled,
        text: isPassword || isValueInput ? "" : (element.textContent ?? "").trim().slice(0, 2_000),
        });
      }
      if (element instanceof HTMLIFrameElement) {
        const childFrame = element.getAttribute("name") || element.id || key;
        try {
          const child = element.contentDocument;
          if (child) walk(child, childFrame, key);
          else unsupported.push(`cross-origin:${childFrame}`);
        } catch {
          unsupported.push(`cross-origin:${childFrame}`);
        }
      }
      if (element.shadowRoot) walk(element.shadowRoot, frame, `${key}/shadow`);
    }
  };
  walk(document, "main", "main");
  return { nodes: result, elements, unsupported };
}

function sameScope(left: Scope, right: Scope): boolean {
  return left.task === right.task && left.tab === right.tab && left.document === right.document && left.revision === right.revision;
}

function scopeKey(scope: Scope): string {
  return JSON.stringify(scope);
}

export class PlaywrightBrowserPort implements BrowserPort {
  private readonly page: Page;
  private readonly approvals: ApprovalConsumer;
  private readonly effectSource: HostEffectSource;
  private readonly downloadDirectory: string;
  private readonly actionTimeoutMs: number;
  private readonly simulateLostResponse: boolean;
  private currentScope: Scope;
  private readonly refs = new Map<string, RefRecord>();
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly mutations = new Set<string>();
  private lastScope = "";
  private documentCounter = 0;
  private closed = false;
  private readonly navigationListener: (frame: unknown) => void;

  constructor(options: PlaywrightPortOptions) {
    this.page = options.page;
    this.approvals = options.approvals;
    this.effectSource = options.effectSource;
    this.downloadDirectory = options.downloadDirectory;
    this.actionTimeoutMs = options.actionTimeoutMs ?? 5_000;
    this.simulateLostResponse = options.simulateLostResponse ?? false;
    this.currentScope = { ...options.scope };
    this.navigationListener = (frame: unknown) => {
      if (frame === this.page.mainFrame()) {
        this.documentCounter += 1;
        this.currentScope = { ...this.currentScope, document: `document_${this.documentCounter}`, revision: this.currentScope.revision + 1 };
      }
      for (const record of this.refs.values()) void record.element.dispose().catch(() => undefined);
      this.refs.clear();
      this.snapshots.clear();
    };
    this.page.on("framenavigated", this.navigationListener);
  }

  getScope(): Scope {
    return { ...this.currentScope };
  }

  async snapshot(request: SnapshotRequest): Promise<SnapshotResult> {
    const { snapshot: next } = await this.capture({
      intendedTarget: request.intendedTarget ?? null,
      requiredActions: request.requiredActions ?? [],
      ...(request.errors === undefined ? {} : { errors: request.errors }),
    });
    const base = request.base === null ? undefined : this.snapshots.get(request.base);
    const result = snapshotMessage({ ...request, scope: next.scope }, base, next);
    this.snapshots.set(next.id, next);
    return result;
  }

  async resolve(request: ResolveRequest): Promise<ResolveResult> {
    const { snapshot: current } = await this.capture();
    if (!sameScope(current.scope, request.scope)) {
      return { matches: 0, enabled: false, visible: false, scope: current.scope, ref: null, reason: "stale" };
    }
    const locator = await this.locator(request.query, true);
    if (locator === null) {
      return { matches: 0, enabled: false, visible: false, scope: current.scope, ref: null, reason: "unsupported" };
    }
    const candidates = await locator.elementHandles();
    try {
      if (candidates.length === 0) {
        return { matches: 0, enabled: false, visible: false, scope: current.scope, ref: null, reason: "missing" };
      }
      if (candidates.length > 1) {
        return { matches: candidates.length, enabled: false, visible: false, scope: current.scope, ref: null, reason: "ambiguous" };
      }
      const candidate = candidates[0];
      if (candidate === undefined) {
        return { matches: 0, enabled: false, visible: false, scope: current.scope, ref: null, reason: "missing" };
      }
      let matched: SnapshotNode | undefined;
      for (const node of current.nodes) {
        const record = this.refs.get(node.ref);
        if (record !== undefined && await record.element.evaluate((oldElement, newElement) => oldElement === newElement, candidate)) {
          matched = node;
          break;
        }
      }
      if (matched === undefined) {
        return { matches: 1, enabled: false, visible: false, scope: current.scope, ref: null, reason: "unsupported" };
      }
      if (!matched.visible || !matched.enabled) {
        return { matches: 1, enabled: matched.enabled, visible: matched.visible, scope: current.scope, ref: matched.ref, reason: "unavailable" };
      }
      return { matches: 1, enabled: true, visible: true, scope: current.scope, ref: matched.ref, reason: "ok" };
    } finally {
      await Promise.all(candidates.map((candidate) => candidate.dispose().catch(() => undefined)));
    }
  }

  async act(request: ActRequest): Promise<ActResult> {
    if (this.closed || this.mutations.has(request.operation)) {
      return { dispatched: false, responseLost: false, error: "duplicate" };
    }
    if (!this.approvals.consume(request.approval, request.binding)) {
      return { dispatched: false, responseLost: false, error: "permission" };
    }
    const previous = this.refs.get(request.ref);
    if (previous === undefined || !sameScope(previous.scope, request.scope) || !sameScope(previous.scope, this.currentScope)) {
      return { dispatched: false, responseLost: false, error: "stale" };
    }
    try {
      const { snapshot: current, elements } = await this.capture({}, request.ref);
      const currentElement = elements.get(request.ref);
      if (currentElement === undefined) {
        return { dispatched: false, responseLost: false, error: "stale" };
      }
      const identical = await previous.element.evaluate((oldElement, newElement) => oldElement === newElement, currentElement);
      if (!identical) {
        return { dispatched: false, responseLost: false, error: "stale" };
      }
      const matches = current.nodes.filter((node) => node.ref === request.ref && node.role === request.query.role && node.name === request.query.name && (request.query.frame === undefined || node.frame === request.query.frame));
      if (matches.length !== 1 || !matches[0]?.visible || !matches[0]?.enabled) {
        return { dispatched: false, responseLost: false, error: "stale" };
      }
      this.mutations.add(request.operation);
      const locator = await this.locator(request.query);
      if (locator === null) {
        return { dispatched: false, responseLost: false, error: "unsupported" };
      }
      if (request.binding.goal === "download") {
        return await this.download(locator, request);
      }
      try {
        await locator.click({ timeout: this.actionTimeoutMs });
        return { dispatched: true, responseLost: this.simulateLostResponse, error: this.simulateLostResponse ? "response_lost" : null };
      } catch {
        return { dispatched: false, responseLost: true, error: "action_failed" };
      }
    } catch {
      return { dispatched: false, responseLost: false, error: "stale" };
    } finally {
      await previous.element.dispose().catch(() => undefined);
    }
  }

  async waitFor(request: WaitRequest): Promise<WaitResult> {
    if (request.signal?.aborted) return { kind: "cancelled", sequence: null };
    if (request.predicate === "resolved") {
      const locator = await this.locator(request.query);
      if (locator === null) return { kind: "unsupported", sequence: null };
      let abort: (() => void) | undefined;
      const cancelled = request.signal === undefined ? null : new Promise<WaitResult>((resolve) => {
        abort = () => resolve({ kind: "cancelled", sequence: null });
        request.signal?.addEventListener("abort", abort, { once: true });
      });
      try {
        const waiting = locator.waitFor({ state: "visible", timeout: Math.max(0, request.timeoutMs) }).then(
          () => ({ kind: "ready", sequence: null }) as WaitResult,
          () => ({ kind: request.signal?.aborted ? "cancelled" : "timeout", sequence: null }) as WaitResult,
        );
        return cancelled === null ? waiting : await Promise.race([waiting, cancelled]);
      } finally {
        if (abort !== undefined && request.signal !== undefined) request.signal.removeEventListener("abort", abort);
      }
    }
    return this.waitForEffect(request);
  }

  async observe(request: ObserveRequest): Promise<ObserveResult> {
    return this.effectSource.observe(request);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.page.off("framenavigated", this.navigationListener);
    for (const record of this.refs.values()) await record.element.dispose().catch(() => undefined);
    this.refs.clear();
    this.snapshots.clear();
    if (!this.page.isClosed()) await this.page.close();
  }

  private async capture(metadata: SnapshotMetadataInput = {}, preserveRef?: string): Promise<CaptureResult> {
    if (this.closed) throw new Error("closed");
    const key = scopeKey(this.currentScope);
    if (key !== this.lastScope) {
      this.snapshots.clear();
      this.lastScope = key;
    }
    const preserved = preserveRef === undefined ? undefined : this.refs.get(preserveRef);
    for (const record of this.refs.values()) {
      if (record !== preserved) await record.element.dispose().catch(() => undefined);
    }
    this.refs.clear();

    const handle = await this.page.evaluateHandle(domSnapshot);
    const nodesHandle = await handle.getProperty("nodes");
    const elementsHandle = await handle.getProperty("elements");
    const unsupportedHandle = await handle.getProperty("unsupported");
    const raw = await nodesHandle.jsonValue() as RawNode[];
    const unsupported = await unsupportedHandle.jsonValue() as string[];
    const elementHandles: Array<ElementHandle<Element>> = [];
    for (let index = 0; index < raw.length; index += 1) {
      const elementHandle = await elementsHandle.getProperty(String(index));
      const element = elementHandle.asElement();
      if (element === null) throw new Error("snapshot element handle unavailable");
      elementHandles.push(element);
    }
    await Promise.all([handle, nodesHandle, elementsHandle, unsupportedHandle].map((item) => item.dispose()));

    const input: Array<Omit<SnapshotNode, "ref">> = raw.map((node) => ({
      key: node.key,
      role: node.role,
      name: node.name,
      state: node.state,
      labels: node.labels,
      frame: node.frame,
      visible: node.visible,
      enabled: node.enabled,
      text: node.text,
    }));
    const errors = raw.filter((node) => node.role === "alert" || node.state.includes("error")).map((node) => node.text || node.name);
    const snapshot = createSnapshot(this.currentScope, input, unsupported, { ...metadata, errors: metadata.errors ?? errors });
    const elements = new Map<string, ElementHandle<Element>>();
    for (let index = 0; index < snapshot.nodes.length; index += 1) {
      const node = snapshot.nodes[index];
      const element = elementHandles[index];
      if (node === undefined || element === undefined) throw new Error("snapshot identity mismatch");
      this.refs.set(node.ref, { scope: { ...this.currentScope }, node, element });
      elements.set(node.ref, element);
    }
    return { snapshot, elements };
  }

  private async locator(query: TargetQuery, includeHidden = false): Promise<Locator | null> {
    if (query.frame !== undefined) {
      const frame = this.page.frames().find((candidate) => candidate.name() === query.frame);
      if (frame === undefined) return null;
      return frame.getByRole(query.role as Role, { name: query.name, exact: true, includeHidden });
    }
    return this.page.getByRole(query.role as Role, { name: query.name, exact: true, includeHidden });
  }

  private async download(locator: Locator, request: ActRequest): Promise<ActResult> {
    const downloadPromise = this.page.waitForEvent("download", { timeout: this.actionTimeoutMs }).catch(() => null);
    try {
      await locator.click({ timeout: this.actionTimeoutMs });
    } catch {
      return { dispatched: false, responseLost: true, error: "action_failed" };
    }
    const download = await downloadPromise;
    if (download === null) {
      return { dispatched: true, responseLost: true, error: "download_unconfirmed" };
    }
    const suggested = basename(download.suggestedFilename()).replace(/[^A-Za-z0-9_.-]/g, "_") || "download.bin";
    const destination = join(this.downloadDirectory, `${randomUUID()}-${suggested}`);
    try {
      await download.saveAs(destination);
      const bytes = await readFile(destination);
      await this.effectSource.recordFile?.(suggested, bytes, request.operation, request.scope.task);
      return { dispatched: true, responseLost: this.simulateLostResponse, error: this.simulateLostResponse ? "response_lost" : null };
    } catch {
      return { dispatched: true, responseLost: true, error: "download_unconfirmed" };
    }
  }

  private async waitForEffect(request: WaitRequest): Promise<WaitResult> {
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await new Promise<WaitResult>((resolve) => {
        let done = false;
        const finish = (result: WaitResult): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          unsubscribe?.();
          if (abort !== undefined && request.signal !== undefined) request.signal.removeEventListener("abort", abort);
          resolve(result);
        };
        const check = (): void => {
          void this.effectSource.observe({ operation: request.operation, task: request.scope.task, source: request.source, since: 0 }).then((result) => {
            const effect = result.effects.find((item) => item.trust === "host");
            if (effect !== undefined) finish({ kind: "effect", sequence: effect.sequence });
          }).catch(() => undefined);
        };
        unsubscribe = this.effectSource.subscribe(check);
        timer = setTimeout(() => finish({ kind: "timeout", sequence: null }), Math.max(0, request.timeoutMs));
        abort = () => finish({ kind: "cancelled", sequence: null });
        request.signal?.addEventListener("abort", abort, { once: true });
        check();
      });
    } catch {
      return { kind: "unsupported", sequence: null };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe?.();
      if (abort !== undefined && request.signal !== undefined) request.signal.removeEventListener("abort", abort);
    }
  }
}

export async function launchPlaywrightPort(options: {
  origin: string;
  scope: Scope;
  approvals: ApprovalConsumer;
  effectSource: HostEffectSource;
  actionTimeoutMs?: number;
  simulateLostResponse?: boolean;
}): Promise<LaunchedPlaywright> {
  const profile = await mkdtemp(join(tmpdir(), "browserpilot-profile-"));
  const downloads = await mkdtemp(join(tmpdir(), "browserpilot-downloads-"));
  let context: BrowserContext;
  try {
    context = await chromium.launchPersistentContext(profile, {
      headless: true,
      chromiumSandbox: true,
      serviceWorkers: "block",
    });
  } catch (error) {
    await rm(profile, { recursive: true, force: true });
    await rm(downloads, { recursive: true, force: true });
    throw error;
  }

  try {
    const allowed = new URL(options.origin).origin;
    await context.routeWebSocket("**/*", (socket) => {
      socket.close({ code: 1008, reason: "Blocked by BrowserPilot policy" });
    });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (
        (url.protocol !== "http:" && url.protocol !== "https:")
        || url.origin !== allowed
        || url.username !== ""
        || url.password !== ""
      ) {
        await route.abort("blockedbyclient");
        return;
      }
      try {
        const method = route.request().method();
        let currentUrl = url;
        let response = await route.fetch({ maxRedirects: 0 });
        for (let redirects = 0; response.status() >= 300 && response.status() < 400; redirects += 1) {
          const location = response.headers().location;
          if (redirects >= 5 || (method !== "GET" && method !== "HEAD") || location === undefined) {
            await route.abort("blockedbyclient");
            return;
          }
          const target = new URL(location, currentUrl);
          if (
            (target.protocol !== "http:" && target.protocol !== "https:")
            || target.origin !== allowed
            || target.username !== ""
            || target.password !== ""
          ) {
            await route.abort("blockedbyclient");
            return;
          }
          response = await context.request.fetch(target.toString(), { method, maxRedirects: 0 });
          currentUrl = target;
        }
        await route.fulfill({ response });
      } catch {
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    });
    const page = context.pages()[0] ?? await context.newPage();
    context.on("page", (candidate) => {
      if (candidate !== page) void candidate.close();
    });
    await page.goto(options.origin, { waitUntil: "domcontentloaded" });
    const port = new PlaywrightBrowserPort({
      context,
      page,
      scope: options.scope,
      approvals: options.approvals,
      effectSource: options.effectSource,
      downloadDirectory: downloads,
      ...(options.actionTimeoutMs === undefined ? {} : { actionTimeoutMs: options.actionTimeoutMs }),
      ...(options.simulateLostResponse === undefined ? {} : { simulateLostResponse: options.simulateLostResponse }),
    });
    return {
      port,
      context,
      page,
      downloadDirectory: downloads,
      close: async () => {
        await context.close();
        await rm(profile, { recursive: true, force: true });
        await rm(downloads, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await context.close().catch(() => undefined);
    await rm(profile, { recursive: true, force: true });
    await rm(downloads, { recursive: true, force: true });
    throw error;
  }
}
