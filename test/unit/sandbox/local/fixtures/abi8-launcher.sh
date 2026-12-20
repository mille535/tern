#!/bin/sh
# Stands in for landrun: reports ABI 8 (UDP not restricted), then prints its arguments and environment.
echo "[landrun:debug] Detected Landlock ABI v8" >&2
printf 'ARG:%s\n' "$@"
env | sed 's/^/ENV:/'
pwd | sed 's/^/PWD:/'
