#!/bin/sh
# Runs ${TEST:-test/e2e.mjs} in a container (see test/Dockerfile): no internet, a relay of its own, everything on made-up screens.
IP=$(hostname -i | cut -d' ' -f1)
turnserver -n --listening-ip=127.0.0.1 --listening-port=3478 --relay-ip=$IP --min-port=50000 --max-port=50200 --use-auth-secret --static-auth-secret=testkey --realm=towline --no-udp --no-tls --no-dtls --no-cli --allow-loopback-peers --denied-peer-ip=0.0.0.0-255.255.255.255 --allowed-peer-ip=$IP --pidfile=/tmp/turn.pid --log-file=/tmp/turn.log >/dev/null 2>&1 &
cd /app && TURN=127.0.0.1:3478 OUT=${OUT:-/out} exec dbus-run-session -- node ${TEST:-test/e2e.mjs}
