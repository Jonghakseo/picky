/** One request to a voice service. Like `URLRequest.timeoutInterval`, the limit is on silence: every byte that arrives starts it again. */
import { VoiceProblem } from "./provider-errors";

export interface VoiceRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Buffer;
  readonly timeoutSeconds: number;
}

export interface VoiceResponse {
  readonly status: number;
  readonly headers: Headers;
  /** Throws a `VoiceProblem` when the connection breaks or falls silent. */
  readonly chunks: AsyncIterable<Uint8Array>;
}

export const isSuccess = ({ status }: { readonly status: number }): boolean => status >= 200 && status < 300;

export async function sendRequest(request: VoiceRequest, signal: AbortSignal): Promise<VoiceResponse> {
  const control = new AbortController();
  let isSilent = false;
  let timer: NodeJS.Timeout | undefined;
  const expectBytes = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      isSilent = true;
      control.abort();
    }, request.timeoutSeconds * 1000);
  };
  const giveUp = (): void => control.abort();
  const finish = (): void => {
    clearTimeout(timer);
    signal.removeEventListener("abort", giveUp);
  };
  const problem = (): VoiceProblem => (isSilent ? new VoiceProblem("timeout", "The request timed out.") : new VoiceProblem("network", "The network connection was lost."));

  signal.addEventListener("abort", giveUp, { once: true });
  if (signal.aborted) giveUp();
  expectBytes();
  let response: Response;
  try {
    const { url, method, headers, body } = request;
    response = await fetch(url, { method, headers, body: typeof body === "object" ? new Uint8Array(body) : body, signal: control.signal });
  } catch {
    finish();
    throw problem();
  }
  expectBytes();
  async function* chunks(): AsyncGenerator<Uint8Array> {
    try {
      const reader = response.body?.getReader();
      for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
        expectBytes();
        yield part.value;
      }
    } catch {
      throw problem();
    } finally {
      finish();
      control.abort();
    }
  }
  return { status: response.status, headers: response.headers, chunks: chunks() };
}

export async function readAll({ chunks }: VoiceResponse, limit = Number.POSITIVE_INFINITY): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    parts.push(chunk);
    size += chunk.length;
    if (size >= limit) break;
  }
  return Buffer.concat(parts);
}
