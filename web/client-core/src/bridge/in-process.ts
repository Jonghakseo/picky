import type { ClientCore } from "../client-core";
import { PageClient } from "../page/client";

export interface InProcessPage {
  client: PageClient;
  /** Every message the page was sent, as text. */
  received: string[];
  close(): void;
}

/** A page in this process, over the same text messages as a real one. */
export function connectInProcess(core: Pick<ClientCore, "connectPage">): InProcessPage {
  const client = new PageClient();
  const received: string[] = [];
  const connection = core.connectPage({
    send: (text) => {
      received.push(text);
      client.receive(text);
    },
    bufferedBytes: () => 0,
  });
  client.opened((text) => connection.receive(text));
  return {
    client,
    received,
    close: () => {
      connection.close();
      client.closed();
    },
  };
}
