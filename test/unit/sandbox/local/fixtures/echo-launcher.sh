#!/bin/sh
# Stands in for landrun: reports an ABI, then prints its arguments and environment.
echo "[landrun:debug] Detected Landlock ABI v11" >&2
printf 'ARG:%s\n' "$@"
env | sed 's/^/ENV:/'
pwd | sed 's/^/PWD:/'
