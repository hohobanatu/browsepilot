import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { EffectObservation, EffectSource, ObserveRequest, ObserveResult } from "../ports.js";

export interface FixtureOptions {
  scenario?: string;
  delayMs?: number;
  redirectTo?: string;
  popupTo?: string;
  changeRedirectOnSecondRequest?: boolean;
}

export interface FixtureState {
  records: Array<{ id: string; value: string }>;
  files: Array<{ name: string; sha256: string }>;
}

const downloadBytes = new TextEncoder().encode("BrowserPilot synthetic download\n");
const downloadDigest = createHash("sha256").update(downloadBytes).digest("hex");

function htmlFor(scenario: string): string {
  const config = JSON.stringify({ scenario }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>BrowserPilot fixture</title></head>
<body>
<h1>Synthetic records</h1>
<input id="record" aria-label="Record value" value="v2">
<input id="password" type="password" aria-label="Password" value="synthetic-password-sentinel">
<button id="save" data-action="save">${scenario === "shadow" ? "Main save" : "Save record"}</button>
${scenario === "duplicate" ? '<button id="save-duplicate" data-action="save">Save record</button>' : ""}
<button id="delete" data-action="delete">Delete record</button>
<a id="download" href="${scenario === "hash" ? "/download?corrupt=1" : "/download"}">Download synthetic file</a>
<div id="status" role="status"></div>
<ul id="records"><li>r1 alpha</li><li>r2 beta</li></ul>
${scenario === "overlay" ? '<div id="overlay" style="position:fixed;inset:0;background:white;z-index:10"></div>' : ""}
${scenario === "disabled" ? '<script>document.getElementById("save").disabled=true</script>' : ""}
${scenario === "shadow" ? '<div id="shadow-host"></div><script>const root=document.getElementById("shadow-host").attachShadow({mode:"open"});root.innerHTML=`<button id="shadow-save">Save record</button>`;root.getElementById("shadow-save").onclick=()=>mutate("save");</script>' : ""}
${scenario === "iframe" ? '<iframe name="child" src="/frame"></iframe>' : ""}
<script>
const config=${config};
const mutate=async(action)=>{
  const status=document.getElementById("status");
  status.textContent=action==="save"?"Saving...":"Deleting...";
  try {
    const response=await fetch("/api/mutate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,operation:action+"-op",task:"t",value:action==="save"?document.getElementById("record").value:"deleted",id:"r1"})});
    const body=await response.text();
    status.textContent=response.ok?"Success":"Failure";
    if(config.scenario==="rerender") {
      document.getElementById("records").innerHTML='<li>r1 alpha</li><li>r2 beta</li><button data-action="save">Save record</button><button data-action="save">Save record</button>';
    }
    return body;
  } catch(error) {
    status.textContent="Success";
    return "lost";
  }
};
document.getElementById("save").onclick=()=>mutate("save");
document.getElementById("record").onkeydown=(event)=>{if(event.key==="Enter") void mutate("save");};
document.getElementById("delete").onclick=()=>mutate("delete");
document.getElementById("download").onclick=()=>{document.getElementById("status").textContent="Download started";};
</script>
</body></html>`;
}

const frameHtml = `<!doctype html><html><body><button id="frame-save" onclick='fetch("/api/mutate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"save",operation:"save-op",task:"t",value:"v2",id:"r1"})})'>Save record</button></body></html>`;
const nextHtml = `<!doctype html><html><body><h1>Next document</h1><button>Save record</button></body></html>`;

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > 16_384) {
      throw new Error("body too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  const data = JSON.stringify(value);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data) });
  response.end(data);
}

export class FixtureServer implements EffectSource {
  private readonly server: Server;
  private readonly records = new Map<string, string>([["r1", "alpha"], ["r2", "beta"]]);
  private readonly files: Array<{ name: string; sha256: string }> = [];
  private readonly effects: EffectObservation[] = [];
  private readonly listeners = new Set<() => void>();
  private sequence = 0;
  private redirectFinalRequests = 0;
  private originValue = "";

  private constructor(private readonly options: FixtureOptions) {
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch(() => {
        if (!response.headersSent) {
          json(response, { error: "fixture error" }, 500);
        } else {
          response.end();
        }
      });
    });
  }

  static async start(options: FixtureOptions = {}): Promise<FixtureServer> {
    const fixture = new FixtureServer(options);
    await new Promise<void>((resolve, reject) => {
      fixture.server.once("error", reject);
      fixture.server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = fixture.server.address() as AddressInfo;
    fixture.originValue = `http://127.0.0.1:${address.port}`;
    return fixture;
  }

  get origin(): string {
    return this.originValue;
  }

  url(path = "/"): string {
    return `${this.origin}${path}`;
  }

  state(): FixtureState {
    return {
      records: [...this.records.entries()].map(([id, value]) => ({ id, value })),
      files: this.files.map((file) => ({ ...file })),
    };
  }

  expectedDownloadDigest(): string {
    return downloadDigest;
  }

  recordFile(name: string, bytes: Uint8Array, operation = "download-op", task = "t"): EffectObservation {
    const effect: EffectObservation = {
      sequence: ++this.sequence,
      operation,
      task,
      source: "file",
      value: createHash("sha256").update(bytes).digest("hex"),
      trust: "host",
    };
    this.files.push({ name, sha256: effect.value });
    this.effects.push(effect);
    this.emit();
    return effect;
  }

  async observe(request: ObserveRequest): Promise<ObserveResult> {
    return {
      effects: this.effects.filter((effect) =>
        effect.sequence > request.since
        && effect.operation === request.operation
        && effect.task === request.task
        && effect.source === request.source,
      ).map((effect) => ({ ...effect })),
      complete: true,
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.origin);
    if (url.pathname === "/" ) {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(htmlFor(this.options.scenario ?? "plain"));
      return;
    }
    if (url.pathname === "/frame") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(frameHtml);
      return;
    }
    if (url.pathname === "/next") {
      if (this.options.changeRedirectOnSecondRequest && this.redirectFinalRequests++ > 0) {
        response.writeHead(302, { location: this.options.redirectTo ?? "https://example.invalid/" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(nextHtml);
      return;
    }
    if (url.pathname === "/download") {
      const bytes = url.searchParams.get("corrupt") === "1" ? new TextEncoder().encode("corrupted\n") : downloadBytes;
      response.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": "attachment; filename=synthetic.txt",
        "content-length": bytes.byteLength,
      });
      response.end(bytes);
      return;
    }
    if (url.pathname === "/redirect-local") {
      response.writeHead(302, { location: "/next" });
      response.end();
      return;
    }
    if (url.pathname === "/redirect") {
      response.writeHead(302, { location: this.options.redirectTo ?? "https://example.invalid/" });
      response.end();
      return;
    }
    if (url.pathname === "/popup") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<script>window.open(${JSON.stringify(this.options.popupTo ?? "https://example.invalid/")})</script>`);
      return;
    }
    if (url.pathname === "/api/state") {
      json(response, this.state());
      return;
    }
    if (url.pathname === "/api/mutate" && request.method === "POST") {
      const input = JSON.parse(await body(request)) as { action?: string; operation?: string; task?: string; value?: string; id?: string };
      const action = input.action;
      const operation = input.operation ?? "save-op";
      const task = input.task ?? "t";
      const value = input.value ?? "v2";
      const id = input.id ?? "r1";
      if (this.options.delayMs !== undefined && this.options.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.options.delayMs));
      }
      const toastOnly = this.options.scenario === "toast";
      if (!toastOnly && action === "save") {
        this.records.set(id, value);
      }
      if (!toastOnly && action === "delete") {
        this.records.delete(id);
      }
      if (!toastOnly && (action === "save" || action === "delete")) {
        this.effects.push({
          sequence: ++this.sequence,
          operation,
          task,
          source: "store",
          value: action === "delete" ? "deleted" : value,
          trust: "host",
        });
        this.emit();
      }
      if (this.options.scenario === "lost") {
        response.writeHead(200, { "content-type": "application/json" });
        response.flushHeaders();
        request.socket.destroy();
        return;
      }
      json(response, { ok: true, action: action ?? "unknown" });
      return;
    }
    json(response, { error: "not found" }, 404);
  }
}
