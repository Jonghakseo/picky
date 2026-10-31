/**
 * Which models accept a provider "fast mode" request, and how a provider request
 * body opts into it. Single source of truth for both the request rewrite and the
 * clients' "is fast mode available" signal, so the toggle is never offered for a
 * model whose requests would be sent unchanged.
 *
 * Only the OpenAI Codex subscription endpoint (`openai-codex`) is supported:
 * `service_tier: "priority"`. OpenAI renamed priority processing to Fast mode
 * and accepts both "priority" and "fast"; "priority" is the value every
 * supported model and the Codex endpoint already understand.
 *
 * Anthropic is excluded on purpose: Claude fast mode on a Claude subscription
 * (OAuth) fails and asks for extra usage credits, so offering the toggle there
 * only produces errors. The pay-per-token OpenAI API and proxies (Azure,
 * Bedrock, Vertex, OpenRouter) are excluded as well.
 */
export interface FastModeModel {
  readonly provider: string;
  readonly id: string;
}

const FAST_MODE_PROVIDERS = new Set(["openai-codex"]);
const FAST_MODE_MODELS = /^gpt-(5\.4|5\.5|5\.6(-[a-z0-9]+)?|6(\.\d+)?(-[a-z0-9]+)?)$/;

export function isFastModeSupported(model: FastModeModel | undefined): boolean {
  if (!model) return false;
  return FAST_MODE_PROVIDERS.has(model.provider) && FAST_MODE_MODELS.test(model.id);
}

/**
 * Returns the request body with fast mode applied, or the original body when the
 * model is unsupported or the body is not a JSON object.
 */
export function applyFastModeToPayload(payload: unknown, model: FastModeModel | undefined): unknown {
  if (!isFastModeSupported(model) || !isRecord(payload)) return payload;
  return { ...payload, service_tier: "priority" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
