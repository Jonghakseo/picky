#!/bin/sh
# The fictional shop site the code case works on: a checkout page whose pay
# button never becomes clickable. Run in the guest: shop.sh ~/Projects/haneul-shop [ko|en]
set -eu
REPO="${1:?usage: shop.sh <path> [ko|en]}"
LANG_CODE="${2:-ko}"
if [ "$LANG_CODE" = en ]; then
  SHOP="Haneul Shop"; TITLE="Checkout"; AGREE="I have checked my order and the refund notice"; PAY="Pay ₩36,000"
  PAYING="Paying…"; PAID="Payment complete."; FAILED="Payment failed. Please try again."
  ABOUT="The checkout page of a small online shop. Open \`index.html\` in a browser."
else
  SHOP="하늘상점"; TITLE="결제"; AGREE="주문 내용과 환불 안내를 확인했습니다"; PAY="36,000원 결제하기"
  PAYING="결제 중…"; PAID="결제가 완료됐어요."; FAILED="결제에 실패했어요. 다시 시도해 주세요."
  ABOUT="작은 온라인 가게의 결제 페이지. \`index.html\`을 브라우저로 연다."
fi
rm -rf "$REPO"; mkdir -p "$REPO/src"; cd "$REPO"
export GIT_AUTHOR_NAME="You" GIT_AUTHOR_EMAIL="you@example.com" GIT_COMMITTER_NAME="You" GIT_COMMITTER_EMAIL="you@example.com"
git init -q -b main
cat > index.html <<HTML
<!doctype html>
<html lang="$LANG_CODE">
<head><meta charset="utf-8"><title>$SHOP · $TITLE</title><link rel="stylesheet" href="src/checkout.css"></head>
<body>
  <main class="checkout">
    <h1>$TITLE</h1>
    <label><input type="checkbox" id="agree"> $AGREE</label>
    <button id="pay" disabled>$PAY</button>
    <p id="status" role="status"></p>
  </main>
  <script type="module" src="src/checkout.js"></script>
</body>
</html>
HTML
cat > src/checkout.css <<'CSS'
.checkout { max-width: 420px; margin: 80px auto; font: 16px/1.5 -apple-system, sans-serif; }
#pay { margin-top: 16px; width: 100%; padding: 14px; border: 0; border-radius: 10px; background: #2563eb; color: #fff; font-weight: 700; }
#pay:disabled { background: #c7cdd6; }
CSS
cat > src/checkout.js <<JS
import { submitOrder } from "./orders.js";

const agree = document.querySelector("#agree");
const pay = document.querySelector("#pay");
const status = document.querySelector("#status");

// The button stays disabled until the customer confirms the order.
agree.addEventListener("click", () => {
  pay.disabled = agree.checked;
});

pay.addEventListener("click", async () => {
  pay.disabled = true;
  status.textContent = "$PAYING";
  const result = await submitOrder({ amount: 36000 });
  status.textContent = result.ok ? "$PAID" : "$FAILED";
});
JS
cat > src/orders.js <<'JS'
export async function submitOrder(order) {
  const response = await fetch("/api/orders", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(order),
  });
  return { ok: response.ok };
}
JS
cat > README.md <<MD
# $SHOP

$ABOUT
MD
git add -A && git commit -q -m "checkout page"
