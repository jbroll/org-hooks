#!/usr/bin/env bash
# Checks the shell files among the given paths and ignores the rest.
#
#   check-shell.sh syntax|lint <file>...
#
# Which files count as shell, and which findings block: docs/user-manual.md, "Shell checks".
set -euo pipefail

check="${1:-}"
case "$check" in
  syntax|lint) shift ;;
  *) echo "usage: check-shell.sh syntax|lint <file>..." >&2; exit 2 ;;
esac

# Prints the shell that runs file $1, or nothing when it is not a shell file.
shell_of() {
  local first words name
  if [ -L "$1" ] || [ ! -f "$1" ]; then return; fi
  grep -Iq . "$1" || return 0
  IFS= read -r first <"$1" || true
  if [[ $first != '#!'* ]]; then
    case "$1" in *.sh|*.bash) echo bash ;; esac
    return
  fi
  first="${first#'#!'}"
  read -ra words <<<"${first%$'\r'}"
  set -- "${words[@]}" ""
  if [ "${1##*/}" = env ]; then
    shift
    while [[ $1 == -* || $1 == *=* ]]; do shift; done
  fi
  name="${1##*/}"
  case "$name" in sh|bash|dash|ksh) echo "$name" ;; esac
}

files=()
shells=()
for f in "$@"; do
  case "$f" in -*) f="./$f" ;; esac
  shell=$(shell_of "$f")
  [ -n "$shell" ] || continue
  files+=("$f")
  shells+=("$shell")
done
[ "${#files[@]}" -gt 0 ] || exit 0

if [ "$check" = syntax ]; then
  fail=0
  for i in "${!files[@]}"; do
    # Few machines have ksh, and shellcheck reports its syntax errors too.
    [ "${shells[i]}" != ksh ] || continue
    "${shells[i]}" -n "${files[i]}" || fail=1
  done
  exit "$fail"
fi

if ! command -v shellcheck >/dev/null; then
  echo "check-shell.sh: no shellcheck on PATH; install the package shellcheck" >&2
  exit 1
fi

status=0
found=$(shellcheck --format=gcc --exclude=SC1090,SC2148,SC2155,SC2337 "${files[@]}") || status=$?
# SC2086 is a note. --severity would drop it, and --include would drop the warnings.
blocked=$(grep -E ':[0-9]+:[0-9]+: (error|warning): |\[SC2086\]$' <<<"$found") || true
[ -z "$blocked" ] || printf '%s\n' "$blocked"
# Status 1 only says that there are findings, which may all be notes.
[ -z "$blocked" ] && [ "$status" -le 1 ]
