#!/bin/sh
# Stands in for landrun on a kernel without Landlock.
echo "[landrun:error] Landlock is not supported by the running kernel" >&2
exit 1
