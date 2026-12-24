/** Types into a stored draft without a pause until it is killed, and prints what it typed when (`sqlite-stores.test.ts`). */
import { openClientStores } from "../sqlite-stores";

const stores = openClientStores(process.argv[2]!);
let count = 0;
setInterval(() => {
  count += 1;
  stores.drafts.set("a", { text: String(count), attachments: [], replyTo: null, editorRevision: count });
  process.stdout.write(`${JSON.stringify({ count, at: Date.now() })}\n`);
}, 5);
