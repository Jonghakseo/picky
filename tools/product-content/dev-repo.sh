#!/usr/bin/env bash
# Throwaway git repository for the 09-review, 10-projects and 11-terminal scenes.
# The conversation card's git chip and the review window read it with Picky's own
# git code. render.sh creates it before rendering and removes it afterwards.
#
#   tools/product-content/dev-repo.sh <path>
#
# The path shows in the terminal panel's header, so render.sh uses /Users/Shared/shop.
# A folder is replaced only if this script created it (marker inside .git); anything
# else at that path stops the script. The local origin lives inside .git too, so the
# working tree holds only the sample project.
set -euo pipefail
REPO="${1:?usage: dev-repo.sh <path>}"
MARKER=".git/picky-product-content-demo"
if [ -e "$REPO" ]; then
  [ -f "$REPO/$MARKER" ] || { echo "dev-repo: $REPO exists and was not created by this script; set PICKY_PRODUCT_CONTENT_DEV_REPO to another path" >&2; exit 1; }
  rm -rf "$REPO"
fi
mkdir -p "$REPO/src/payments"
# The chip names a repository after its origin's last path segment, so the remote is shop.git.
ORIGIN="$REPO/.git/demo-remote/shop.git"
cd "$REPO"
export GIT_AUTHOR_NAME="You" GIT_AUTHOR_EMAIL="you@example.com" GIT_COMMITTER_NAME="You" GIT_COMMITTER_EMAIL="you@example.com"
export GIT_AUTHOR_DATE="2026-10-12T10:00:00+09:00" GIT_COMMITTER_DATE="2026-10-12T10:00:00+09:00"
git init -q -b main
touch "$MARKER"
mkdir -p "$(dirname "$ORIGIN")"
git init -q --bare -b main "$ORIGIN"
git config commit.gpgsign false

cat > package.json <<'JSON'
{
  "name": "shop",
  "private": true,
  "type": "module",
  "scripts": { "test": "vitest run" }
}
JSON
cat > src/payments/gateway.ts <<'TS'
export type Order = { id: string; amount: number };
export type Charge = { id: string; orderId: string; status: "paid" };

export const gateway = {
  async charge(order: Order): Promise<Charge> {
    const response = await fetch("https://pay.example.com/charges", {
      method: "POST",
      body: JSON.stringify(order),
    });
    if (!response.ok) throw new GatewayError(response.status);
    return response.json();
  },
};

export class GatewayError extends Error {
  constructor(readonly status: number) {
    super(`gateway responded ${status}`);
  }
}

export function isRetryable(error: unknown): boolean {
  return error instanceof GatewayError && error.status >= 500;
}
TS
cat > src/payments/retry.ts <<'TS'
import { gateway, isRetryable, type Charge, type Order } from "./gateway";

export async function chargeWithRetry(order: Order): Promise<Charge> {
  try {
    return await gateway.charge(order);
  } catch (error) {
    if (isRetryable(error)) {
      return chargeWithRetry(order);
    }
    throw error;
  }
}
TS
git add -A
git commit -q -m "Add payment gateway client"
# A local remote, so the review window can compare the whole branch with origin/main.
git remote add origin "$ORIGIN"
git push -q -u origin main
git remote set-head origin main
git checkout -q -b fix/payment-retry

# The Pickle's uncommitted fix and its new test file.
cat > src/payments/retry.ts <<'TS'
import { gateway, isRetryable, type Charge, type Order } from "./gateway";

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 200;

export async function chargeWithRetry(order: Order, attempt = 1): Promise<Charge> {
  try {
    return await gateway.charge(order);
  } catch (error) {
    if (isRetryable(error) && attempt < MAX_ATTEMPTS) {
      await sleep(backoff(attempt));
      return chargeWithRetry(order, attempt + 1);
    }
    throw error;
  }
}

export function backoff(attempt: number): number {
  return BASE_DELAY_MS * 2 ** (attempt - 1);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
TS
cat > src/payments/retry.test.ts <<'TS'
import { describe, expect, it, vi } from "vitest";
import { GatewayError, gateway } from "./gateway";
import { backoff, chargeWithRetry } from "./retry";

const order = { id: "order-1042", amount: 39_000 };

describe("chargeWithRetry", () => {
  it("stops after five attempts", async () => {
    vi.useFakeTimers();
    const charge = vi.spyOn(gateway, "charge").mockRejectedValue(new GatewayError(503));
    const result = chargeWithRetry(order);
    await vi.runAllTimersAsync();
    await expect(result).rejects.toThrow("gateway responded 503");
    expect(charge).toHaveBeenCalledTimes(5);
  });

  it("does not retry a declined card", async () => {
    const charge = vi.spyOn(gateway, "charge").mockRejectedValue(new GatewayError(402));
    await expect(chargeWithRetry(order)).rejects.toThrow("402");
    expect(charge).toHaveBeenCalledTimes(1);
  });

  it("waits longer before each retry", () => {
    expect([1, 2, 3].map(backoff)).toEqual([200, 400, 800]);
  });
});
TS
echo "dev-repo: $(git -C "$REPO" diff --shortstat) on $(git -C "$REPO" branch --show-current) in $REPO"
