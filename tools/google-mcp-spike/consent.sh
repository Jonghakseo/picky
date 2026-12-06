#!/bin/bash
# Drives the Google consent page for the probe in the user's Chrome: same account, only the requested scopes.
for i in $(seq 1 30); do test -s /tmp/picky-probe-authurl && break; sleep 1; done
test -s /tmp/picky-probe-authurl || { echo "no auth url"; exit 1; }
id=$(picky chrome new_page "$(cat /tmp/picky-probe-authurl)" 2>&1 | grep -E '^[0-9]+: .*\[selected\]' | cut -d: -f1)
snap() { picky chrome take_snapshot "$id" 2>&1; }
click() { u=$(snap | grep -E "$1" | head -1 | sed -E 's/.*uid=([0-9_]+).*/\1/'); [ -n "$u" ] && { picky chrome click "$id" "$u" >/dev/null 2>&1; echo "clicked: $2"; sleep 3; return 0; }; return 1; }
sleep 2
for step in 1 2 3 4 5 6 7; do
  picky chrome list_pages --query 127.0.0.1 2>&1 | grep -qE "^$id: [^(]*\(http://127\.0\.0\.1" && { echo "consent finished"; break; }
  s=$(snap)
  if echo "$s" | grep -q '비밀번호 입력\|본인 인증\|2단계'; then echo "Google asks to re-authenticate; stopping"; exit 2; fi
  click "link \"[^\"]+ ${SPIKE_ACCOUNT:?set SPIKE_ACCOUNT to the Google account that signs in}\"" account && continue
  click 'link "고급"' advanced && continue
  click 'link "Picky\(으\)로 이동' proceed && continue
  if echo "$s" | grep -F 'checkbox "모두 선택"' | grep -qv ' checked'; then click 'checkbox "모두 선택"' select-all; fi
  click 'button "계속"' continue && continue
  sleep 2
done
picky chrome close_page "$id" >/dev/null 2>&1
rm -f /tmp/picky-probe-authurl
