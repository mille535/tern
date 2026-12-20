#!/bin/sh
# Stands in for landrun on a kernel with Landlock ABI 9, too old to restrict UDP.
echo "[landrun:debug] Detected Landlock ABI v9" >&2
printf 'ran\n'
