#!/bin/bash
# Starts and stops the installed app. The app in ~/Applications calls this.
#   insa.sh start [app process id] | stop | status | open | error
set -euo pipefail

support="$(cd "$(dirname "$0")" && pwd)"
state="$support/run"
log="$support/logs/insa-url.log"

# The recorded process id, but only if it is still this app's runner: ids get reused.
running_pid() {
  local pid command
  pid="$(cat "$state/pid" 2>/dev/null || true)"
  case "$pid" in "" | *[!0-9]*) return 1 ;; esac
  command="$(ps -ww -p "$pid" -o command= 2>/dev/null || true)"
  case "$command" in
  *"$support/versions/"*"scripts/run.mjs"*) printf '%s\n' "$pid" ;;
  *) return 1 ;;
  esac
}

start() {
  mkdir -p "$state" "$support/logs"
  if running_pid >/dev/null; then
    watch_app "${1:-}"
    return 0
  fi
  rm -f "${state:?}/stopped"
  # After an update the page is already open. The installer says so with a file, because
  # opening the app passes nothing on; an old one is left over and ignored.
  local dir pid browser="--open"
  [ -z "$(find "$state/no-browser" -mmin -5 2>/dev/null)" ] || browser=""
  rm -f "${state:?}/no-browser"
  dir="$support/versions/$(cat "$support/current")"
  : >"$log"
  INSA_HOME="$support" INSA_PYTHON="$dir/venv/bin/python" LANG="${LANG:-en_US.UTF-8}" \
    nohup "$dir/runtime/node" "$dir/scripts/run.mjs" launch ${browser:+"$browser"} </dev/null >>"$log" 2>&1 &
  pid=$!
  printf '%s\n' "$pid" >"$state/pid"
  watch_app "${1:-}"
}

# Stops everything if the app goes away without saying so, for example after Force Quit.
watch_app() {
  case "$1" in "" | *[!0-9]*) return 0 ;; esac
  nohup /bin/bash "$support/insa.sh" watch "$1" </dev/null >/dev/null 2>&1 &
}

watch() {
  # Gives the runner a moment to replace the shell that is starting it.
  sleep 2
  # Only the runner that is there now: an update starts another one, which is not ours to stop.
  local runner
  runner="$(running_pid)" || return 0
  while [ "$(running_pid)" = "$runner" ]; do
    if ! kill -0 "$1" 2>/dev/null; then
      stop
      return 0
    fi
    sleep 2
  done
}

stop() {
  mkdir -p "$state"
  : >"$state/stopped"
  local pid tries=0
  if pid="$(running_pid)"; then
    # The runner stops the web server, the worker and phone access itself.
    kill -TERM "$pid" 2>/dev/null || true
    while running_pid >/dev/null && [ "$tries" -lt 50 ]; do
      sleep 0.2
      tries=$((tries + 1))
    done
    if running_pid >/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
  fi
  rm -f "${state:?}/pid"
}

status() {
  if running_pid >/dev/null; then
    if grep -q "insa-url is ready at" "$log" 2>/dev/null; then echo ready; else echo starting; fi
  elif [ -f "$state/stopped" ]; then
    echo stopped
  else
    echo failed
  fi
}

# What went wrong, in words for a dialog.
show_error() {
  grep -v -e '^worker |' -e '^web ' -e '^phone ' -e '^$' "$log" 2>/dev/null | tail -n 8 || true
}

case "${1:-}" in
start) start "${2:-}" ;;
stop) stop ;;
status) status ;;
watch) watch "${2:?}" ;;
open) /usr/bin/open "http://localhost:3000" ;;
error) show_error ;;
*)
  echo "Usage: insa.sh start|stop|status|open|error" >&2
  exit 2
  ;;
esac
