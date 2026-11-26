#!/bin/bash
# Walks the whole portal with curl on a spare port: wrong password, wrong OTP,
# sign-in, the certificate form, issuing, and the PDF download. Also runs the
# no-OTP mode. Uses a throwaway data directory; prints the access log at the end.
#
#   check.sh [port]          (needs Node; set CHROME=none to skip the PDF)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PORT="${1:-18443}"
HOST=gw.haneulshop.example
NODE="${NODE:-node}"
TLS="$(sh "$HERE/tls.sh" | tail -1)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/haneul-portal-check.XXXXXX")"
PID=""
trap '[ -n "$PID" ] && kill $PID 2>/dev/null; rm -rf "$WORK"' EXIT
CHROME_ARGS=(); [ -n "${CHROME:-}" ] && CHROME_ARGS=(--chrome "$CHROME")

start() { # extra server options...
  [ -n "$PID" ] && { kill $PID; wait $PID 2>/dev/null || true; }
  "$NODE" "$HERE/server.mjs" --port "$PORT" --cert "$TLS/gw.pem" --key "$TLS/gw-key.pem" --data "$WORK/data" ${CHROME_ARGS[@]+"${CHROME_ARGS[@]}"} "$@" >"$WORK/server.log" 2>&1 &
  PID=$!
  for _ in $(seq 1 50); do grep -q "haneul portal" "$WORK/server.log" && return; sleep 0.1; done
  cat "$WORK/server.log"; exit 1
}
# The CA is checked for real (no -k) through --cacert, with the name resolved to this machine.
req() { curl -sS --cacert "$TLS/ca.pem" --resolve "$HOST:$PORT:127.0.0.1" -b "$WORK/jar" -c "$WORK/jar" "$@"; }
status() { req -o /dev/null -w '%{http_code} %{redirect_url}' "$@"; }
expect() { # label actual wanted-prefix
  case "$2" in "$3"*) echo "ok   $1: $2" ;; *) echo "FAIL $1: got '$2', wanted '$3'"; exit 1 ;; esac
}
U="https://$HOST:$PORT"

start --lang ko
expect "/ without a session"    "$(status "$U/")"                                    "303 $U/login"
expect "login page"             "$(status "$U/login")"                               "200"
expect "wrong password"         "$(status -d username=seoyeon.kim -d password=nope "$U/login")" "401"
req -d username=seoyeon.kim -d password=nope "$U/login" | grep -q '아이디 또는 비밀번호가 올바르지 않습니다' && echo "ok   wrong password message"
expect "right password"         "$(status -d username=seoyeon.kim -d password=haneul-demo-2026 "$U/login")" "303 $U/otp"
expect "home before OTP"        "$(status "$U/home")"                                "303 $U/otp"
req "$U/otp" | grep -q '인증 앱에 표시된 6자리 코드를 입력하세요' && echo "ok   OTP page text"
expect "wrong OTP"              "$(status -d code=000000 "$U/otp")"                  "401"
CODE="$("$NODE" "$HERE/server.mjs" --totp)"
expect "right OTP ($CODE)"      "$(status -d code="$CODE" "$U/otp")"                 "303 $U/home"
expect "home"                   "$(status "$U/home")"                                "200"
req "$U/home" | grep -q '증명서 발급' && echo "ok   menu has 증명서 발급"
req "$U/certificates" | grep -q '원천징수영수증' && echo "ok   certificate list"
req "$U/certificates/employment" | grep -q '<label for="recipient">제출처</label>' && echo "ok   form labels"
expect "incomplete form"        "$(status -d purpose= -d recipient= "$U/certificates/employment")" "422"
expect "issue"                  "$(status --data-urlencode purpose='금융기관 제출' --data-urlencode recipient='모아은행' -d copies=1 -d language=ko -d idNumber=masked "$U/certificates/employment")" "303 $U/certificates/issued/1"
req "$U/certificates/issued/1" | grep -q '발급이 완료되었습니다' && echo "ok   issued page"
if [ "${CHROME:-}" != none ]; then
  req -D "$WORK/pdf-headers" -o "$WORK/cert.pdf" "$U/certificates/issued/1/pdf"
  grep -i '^content-disposition' "$WORK/pdf-headers"
  head -c 5 "$WORK/cert.pdf" | grep -q '%PDF-' && echo "ok   PDF ($(wc -c <"$WORK/cert.pdf") bytes)"
  [ -n "${KEEP_PDF:-}" ] && cp "$WORK/cert.pdf" "$KEEP_PDF"
fi
expect "logout"                 "$(status "$U/logout")"                              "303 $U/login"
expect "home after logout"      "$(status "$U/home")"                                "303 $U/login"
expect "reset"                  "$(status "$U/__reset")"                             "200"
expect "sign-in after reset"   "$(status -d username=seoyeon.kim -d password=haneul-demo-2026 "$U/login")" "303 $U/otp"

start --lang en --no-otp
rm -f "$WORK/jar"
expect "en, no OTP: sign-in"    "$(status -d username=seoyeon.kim -d password=haneul-demo-2026 "$U/login")" "303 $U/home"
req "$U/home" | grep -q 'Certificates' && echo "ok   en menu"

echo "--- access log"
cat "$WORK/data/access.log"
