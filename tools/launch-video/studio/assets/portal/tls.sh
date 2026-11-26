#!/bin/sh
# Makes a private CA and a certificate for gw.haneulshop.example, for the
# fictional portal only. Keys stay in build/launch-video/studio/portal-tls/
# (git-ignored) unless a directory is given. Existing files are kept.
#
#   tls.sh [dir]     -> ca.pem ca-key.pem gw.pem gw-key.pem
set -eu
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="${1:-$ROOT/build/launch-video/studio/portal-tls}"
HOST=gw.haneulshop.example
mkdir -p "$DIR"; chmod 700 "$DIR"; cd "$DIR"
if [ ! -f ca.pem ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca-key.pem -out ca.pem \
    -subj "/O=Haneul Shop/CN=Haneul Shop Film CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
fi
if [ ! -f gw.pem ]; then
  openssl req -newkey rsa:2048 -nodes -keyout gw-key.pem -out gw.csr -subj "/O=Haneul Shop/CN=$HOST" 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s\n' "$HOST" > gw.ext
  # Apple accepts at most 398 days for a TLS server certificate.
  openssl x509 -req -in gw.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 397 -sha256 -extfile gw.ext -out gw.pem 2>/dev/null
  rm -f gw.csr gw.ext
fi
chmod 600 ./*-key.pem
openssl x509 -in gw.pem -noout -subject -enddate -ext subjectAltName
echo "$DIR"
