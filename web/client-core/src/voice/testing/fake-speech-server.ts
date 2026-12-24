/** A speech service on this computer. It writes down every request as it came over the wire and answers from a script. */
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";

export interface SeenRequest {
  readonly method: string;
  /** With its query. */
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

export interface ScriptedAnswer {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly chunks?: readonly (Uint8Array | string)[];
  /**
   * `hold`: say nothing until `release`. `stall`: send the chunks and never end. `break`: send them and drop the connection.
   * `slow`: 50 ms before each chunk.
   */
  readonly ending?: "hold" | "stall" | "break" | "slow";
}

export interface FormFile {
  readonly field: string;
  readonly filename: string;
  readonly type: string;
  readonly data: Buffer;
}

export class FakeSpeechServer {
  readonly requests: SeenRequest[] = [];
  /** Used in order; the last one stays. */
  script: ScriptedAnswer[] = [{}];
  open = 0;
  mostOpen = 0;
  private readonly held: (() => void)[] = [];

  private constructor(private readonly server: Server, readonly url: string) {}

  static async start(): Promise<FakeSpeechServer> {
    const server = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on("data", (chunk: Buffer) => parts.push(chunk));
      request.on("end", () => fake.answer({ method: request.method ?? "", path: request.url ?? "", headers: request.headers, body: Buffer.concat(parts) }, response));
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    const fake: FakeSpeechServer = new FakeSpeechServer(server, `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`);
    return fake;
  }

  get heldCount(): number {
    return this.held.length;
  }

  /** Answers the newest request that is held. */
  releaseLatest(): void {
    this.held.pop()?.();
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => { this.server.close(resolve); });
  }

  private answer(request: SeenRequest, response: ServerResponse): void {
    this.requests.push(request);
    this.open += 1;
    this.mostOpen = Math.max(this.mostOpen, this.open);
    response.on("close", () => { this.open -= 1; });
    const { status = 200, headers = {}, chunks = [], ending } = (this.script.length > 1 ? this.script.shift() : this.script[0]) ?? {};
    const send = (): void => {
      response.writeHead(status, headers);
      if (ending === "slow") return void sendSlowly(response, chunks);
      for (const chunk of chunks) response.write(chunk);
      if (ending === "break") setTimeout(() => response.destroy(), 20);
      else if (ending === "stall") response.flushHeaders();
      else response.end();
    };
    if (ending === "hold") this.held.push(send);
    else send();
  }
}

async function sendSlowly(response: ServerResponse, chunks: readonly (Uint8Array | string)[]): Promise<void> {
  for (const chunk of chunks) {
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    response.write(chunk);
  }
  response.end();
}

/** The fields of a multipart form in their order, and its file. */
export function readForm({ headers, body }: SeenRequest): { readonly fields: readonly (readonly [string, string])[]; readonly file: FormFile } {
  const boundary = /boundary=(.+)$/.exec(headers["content-type"] ?? "")?.[1];
  if (boundary === undefined) throw new Error("not a form");
  const text = body.toString("latin1");
  const parts = text.split(`--${boundary}`).slice(1, -1).map((part) => {
    const split = part.indexOf("\r\n\r\n");
    const head = Buffer.from(part.slice(0, split), "latin1").toString("utf8");
    return { head, data: Buffer.from(part.slice(split + 4, -2), "latin1") };
  });
  const named = parts.map(({ head, data }) => ({ name: /name="([^"]*)"/.exec(head)?.[1] ?? "", filename: /filename="([^"]*)"/.exec(head)?.[1], type: /Content-Type: (.+)/i.exec(head)?.[1]?.trim() ?? "", data }));
  const file = named.find(({ filename }) => filename !== undefined);
  if (!file) throw new Error("no file");
  return {
    fields: named.filter(({ filename }) => filename === undefined).map(({ name, data }) => [name, data.toString("utf8")] as const),
    file: { field: file.name, filename: file.filename ?? "", type: file.type, data: file.data },
  };
}
