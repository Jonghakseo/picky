// Answers one repository query for the product-content renderer with the Host's own code (queryRepository and its
// serializer), so the coding scenes show what the app shows. The renderer starts no Host; it runs this per query.
// Input on stdin: {"cwd": string, "query": RepositoryQuery}. Output on stdout: {"text": string, "fingerprint": string}.

import { ProcessRunner } from "../../../agentd/src/host/repository/process-runner.js";
import { serializeRepositoryDocument } from "../../../agentd/src/host/repository/repository-document.js";
import { queryRepository } from "../../../agentd/src/host/repository/repository-service.js";
import type { RepositoryQuery } from "../../../agentd/src/host/repository/repository-types.js";

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { cwd: string; query: RepositoryQuery };
const document = await queryRepository({ runner: new ProcessRunner() }, input.cwd, input.query);
const serialized = serializeRepositoryDocument(document);
process.stdout.write(JSON.stringify({ text: serialized.text, fingerprint: serialized.fingerprint }));
