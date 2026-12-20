#!/bin/sh
# Stands in for landrun on a kernel with Landlock ABI 5, too old to scope signals.
echo "[landrun:debug] Detected Landlock ABI v5" >&2
printf 'ran\n'
