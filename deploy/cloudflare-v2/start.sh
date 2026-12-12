#!/bin/sh
# Container entry point (PID 1). The API and ClamAV start side by side. The API listens
# once it has connected to the database and synced its indexes (apps/api/src/server.ts), so
# a 200 from /api/v1/health also means Atlas is reachable. Until clamd answers, every scan
# fails closed ("not answering"; files wait unparsed), and the API's scan retry window
# (apps/api document-processing worker) keeps jobs waiting instead of failing them. The disk
# is ephemeral on Cloudflare Containers, so the virus definitions are downloaded again on
# every start; the logs show how long that takes.
#
# This script keeps both parts alive and passes a stop signal (SIGTERM from Cloudflare)
# to the API, so the API's own graceful shutdown (apps/api/src/server.ts) runs.
#
# The container's environment holds the API's secrets. ClamAV parses untrusted files, so
# its programs are started with a cleaned environment and never see them.
set -u

# Runs a ClamAV program as the "clamav" user with only PATH in its environment.
as_clamav() { runuser -u clamav -- env -i PATH="$PATH" "$@"; }

# ClamAV: download definitions (retry with a growing wait, so a refusal from the mirror is
# not hammered), start clamd, restart it if it ever exits, and check for new definitions
# once an hour. freshclam runs one update at a time here, not as its own daemon: no
# option for running it in the foreground needs to be assumed.
clam_loop() {
  began=$(date +%s)
  delay=30
  until as_clamav freshclam --stdout; do
    echo "[clam] freshclam failed; trying again in ${delay}s" >&2
    sleep "$delay"
    delay=$((delay * 2))
    if [ "$delay" -gt 600 ]; then delay=600; fi
  done
  echo "[clam] signatures ready after $(($(date +%s) - began))s; starting clamd"
  (
    while true; do
      sleep 3600
      as_clamav freshclam --stdout || echo "[clam] signature update failed; trying again in an hour" >&2
    done
  ) &
  while true; do
    # clamd starts as root and drops to the user named in clamd.conf.
    env -i PATH="$PATH" clamd
    echo "[clam] clamd exited; restarting in 5s" >&2
    sleep 5
  done
}

clam_loop &
clam_pid=$!

# The API: run as the unprivileged "node" user. setpriv switches user and then runs
# node itself (no wrapper process), so node receives signals directly.
HOME=/home/node setpriv --reuid=node --regid=node --init-groups \
  node /app/apps/api/dist/server.js &
api_pid=$!

stop_api() { kill -TERM "$api_pid" 2>/dev/null; }
trap stop_api TERM INT

wait "$api_pid"
status=$?
# A trapped signal ends the first wait early; wait again for the API to finish.
if kill -0 "$api_pid" 2>/dev/null; then
  wait "$api_pid"
  status=$?
fi

kill "$clam_pid" 2>/dev/null
exit "$status"
