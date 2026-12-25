/** What the main agent and Picky itself ask, for the question panel's scene. */
import type { PickyExtensionUiRequest } from "@src/protocol";

export const createdAt = new Date().toISOString();
const ask = (id: string, rest: Partial<PickyExtensionUiRequest>): PickyExtensionUiRequest => ({ id, sessionId: "main", method: "askUserQuestion", createdAt, ...rest });
const options = (...labels: string[]) => labels.map((label) => ({ value: label.toLowerCase(), label }));
const vault = (id: string, scopes: ("once" | "session" | "always")[], more: object = {}): PickyExtensionUiRequest => ask(id, {
  title: "Use?", description: "English", questions: [{ id: "scope", type: "radio", options: scopes.map((value) => ({ value, label: value })), allowOther: false }],
  presentation: { code: "vaultUseApproval", params: { item: "Sentry_API", requesterKind: "main", target: "GET sentry.io/api", scopes, ...more } } as PickyExtensionUiRequest["presentation"],
});

export const QUESTIONS: Readonly<Record<string, PickyExtensionUiRequest>> = {
  one: ask("one", { title: "Which **branch** should I use?", description: "See [the guide](https://example.com/guide) or `main`.", questions: [{ id: "branch", type: "radio", options: [{ value: "main", label: "main", description: "What *ships*" }, { value: "beta", label: "beta" }] }] }),
  steps: ask("steps", {
    title: "Before I start", description: "Three things.",
    questions: [
      { id: "when", type: "radio", label: "When", prompt: "When?", options: options("Today", "Tomorrow"), allowOther: false },
      { id: "what", type: "checkbox", label: "What", prompt: "What goes along?", options: options("Notes", "Files", "Logs"), default: ["notes", "files"] },
      { id: "why", type: "text", prompt: "Why?", placeholder: "In a few words" },
    ],
  }),
  optional: ask("optional", { questions: [{ type: "text", prompt: "Anything else?", required: false }] }),
  long: ask("long", { title: "Pick one", questions: [{ id: "q", type: "radio", options: Array.from({ length: 24 }, (_, index) => ({ value: `${index}`, label: `Option ${index + 1}` })) }] }),
  vault: vault("vault", ["once", "session"], { timeoutSeconds: 45 }),
  vaultOnce: vault("vaultOnce", ["once"], { route: "command", target: "KEY=\u2026 python3 a_b.py" }),
  gmail: ask("gmail", { title: "Search?", questions: [{ id: "allow", type: "radio", options: [{ value: "allow", label: "Allow" }, { value: "deny", label: "Don't allow" }], allowOther: false }], presentation: { code: "connectorGmailSearch", params: { query: "invoice" } } }),
};
