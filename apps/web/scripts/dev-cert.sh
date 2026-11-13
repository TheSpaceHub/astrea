#!/bin/sh
# Self-signed certificate for `npm run dev:https`, so phones on the same Wi-Fi get a
# secure context (needed for the gyroscope in "Stand on the Moon").
# Nothing is added to any system trust store: the phone shows a one-time warning instead.
# Regenerates when the machine's LAN IP is not in the existing certificate.
set -e
cd "$(dirname "$0")/.."
mkdir -p certificates

IPS=$(node -e 'const o=require("os");console.log(Object.values(o.networkInterfaces()).flat().filter(a=>a&&a.family==="IPv4"&&!a.internal).map(a=>a.address).join(" "))')
SAN="DNS:localhost,IP:127.0.0.1"
for ip in $IPS; do SAN="$SAN,IP:$ip"; done

if [ -f certificates/dev.crt ] && openssl x509 -in certificates/dev.crt -noout -ext subjectAltName 2>/dev/null | tr -d ' ' | grep -q "$(echo "$SAN" | sed 's/IP:/IPAddress:/g')"; then
  exit 0
fi

openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout certificates/dev.key -out certificates/dev.crt \
  -subj "/CN=lunar-planner-dev" -addext "subjectAltName=$SAN" 2>/dev/null
echo "dev certificate written for: $SAN"
