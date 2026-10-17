#!/usr/bin/env bash
# Approximate Picky install and download counts from Cloudflare's edge logs for
# dl.picky.day. Nothing is sent by the app beyond Sparkle's normal update check;
# this only reads the zone's aggregated HTTP analytics.
#
# Usage: scripts/dl-stats.sh [HOURS]    (default 24, max 720 = 30 days)
#
# - Active installs: distinct client IPs that fetched /appcast.xml with a
#   Sparkle User-Agent ("Picky/<version> Sparkle/<version>"), split by app
#   version. Installs check every 4 hours while running, so a 24-hour window
#   approximates installs used that day. IPs are not people: NAT/VPN merges
#   users, roaming laptops split one user.
# - Downloads: successful requests and distinct IPs per release dmg/zip.
#
# Needs ~/.config/picky/cf-analytics.env with CF_ANALYTICS_TOKEN (zone
# Analytics Read on picky.day) and CF_ZONE_ID. Free plan: 31 days retention,
# 30 days per query, unsampled at this volume.
set -euo pipefail

hours="${1:-24}"
[[ "${hours}" =~ ^[0-9]+$ && "${hours}" -ge 1 && "${hours}" -le 720 ]] || {
  echo "usage: scripts/dl-stats.sh [HOURS 1-720]" >&2; exit 64; }
env_file="${PICKY_CF_ANALYTICS_ENV:-${HOME}/.config/picky/cf-analytics.env}"
[[ -f "${env_file}" ]] || { echo "missing ${env_file}" >&2; exit 1; }
# shellcheck disable=SC1090
source "${env_file}"
: "${CF_ANALYTICS_TOKEN:?}" "${CF_ZONE_ID:?}"

since="$(date -u -v-"${hours}"H +%Y-%m-%dT%H:%M:%SZ)"
until_="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

python3 - "${CF_ANALYTICS_TOKEN}" "${CF_ZONE_ID}" "${since}" "${until_}" "${hours}" <<'PY'
import collections, json, re, sys, urllib.request

token, zone, since, until, hours = sys.argv[1:]
LIMIT = 10000
query = """
query ($zone: string!, $since: Time!, $until: Time!, $limit: uint64!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    httpRequestsAdaptiveGroups(limit: $limit, filter: {
      datetime_geq: $since, datetime_lt: $until,
      clientRequestHTTPHost: "dl.picky.day",
      clientRequestPath_in: ["/appcast.xml", "/Picky.dmg"]
    }) { count avg { sampleInterval } dimensions { clientRequestPath clientIP userAgent edgeResponseStatus } }
    releases: httpRequestsAdaptiveGroups(limit: $limit, filter: {
      datetime_geq: $since, datetime_lt: $until,
      clientRequestHTTPHost: "dl.picky.day",
      clientRequestPath_like: "/releases/%"
    }) { count avg { sampleInterval } dimensions { clientRequestPath clientIP userAgent edgeResponseStatus } }
  } }
}"""
body = json.dumps({"query": query, "variables": {"zone": zone, "since": since, "until": until, "limit": LIMIT}}).encode()
request = urllib.request.Request("https://api.cloudflare.com/client/v4/graphql", data=body,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
data = json.load(urllib.request.urlopen(request, timeout=30))
if data.get("errors"):
    sys.exit(f"GraphQL error: {data['errors']}")
zone_data = data["data"]["viewer"]["zones"][0]
rows = zone_data["httpRequestsAdaptiveGroups"] + zone_data["releases"]
for name in ("httpRequestsAdaptiveGroups", "releases"):
    if len(zone_data[name]) >= LIMIT:
        print(f"warning: {name} hit the {LIMIT}-row limit; shorten the window", file=sys.stderr)
sampled = max((r["avg"]["sampleInterval"] for r in rows), default=1)

sparkle = re.compile(r"^Picky/(\S+) Sparkle/")
install_ips = collections.defaultdict(set)
other_appcast = 0
downloads = collections.defaultdict(lambda: [0, set()])
for row in rows:
    dim = row["dimensions"]
    if dim["edgeResponseStatus"] not in (200, 206, 304):
        continue
    path, ip = dim["clientRequestPath"], dim["clientIP"]
    if path == "/appcast.xml":
        match = sparkle.match(dim["userAgent"] or "")
        if match:
            install_ips[match.group(1)].add(ip)
        else:
            other_appcast += row["count"]
        continue
    if path == "/Picky.dmg":
        key = ("latest stable", "dmg")
    else:
        parts = path.split("/")  # /releases/<tag>/<file>
        if len(parts) < 4:
            continue
        key = (parts[2], "zip" if parts[3].endswith("-update.zip") else "dmg")
    downloads[key][0] += row["count"]
    downloads[key][1].add(ip)

print(f"dl.picky.day, last {hours}h ({since} .. {until})" + ("" if sampled <= 1 else f", SAMPLED x{sampled}"))
all_ips = set().union(*install_ips.values()) if install_ips else set()
print(f"\nActive installs (distinct IPs checking for updates): {len(all_ips)}")
for version in sorted(install_ips, key=lambda v: [int(x) if x.isdigit() else x for x in re.split(r"[.-]", v)], reverse=True):
    print(f"  Picky {version:12} {len(install_ips[version]):5}")
if other_appcast:
    print(f"  (non-Sparkle appcast requests ignored: {other_appcast})")
print("\nDownloads (requests / distinct IPs):")
if not downloads:
    print("  none")
for (tag, kind), (count, ips) in sorted(downloads.items(), key=lambda item: item[0], reverse=True):
    print(f"  {tag:16} {kind:4} {count:5} / {len(ips)}")
PY
