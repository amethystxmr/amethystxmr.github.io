#!/bin/sh
set -eu

target_dir="$1"
patch_file="$2"

cd "$target_dir"
if patch --batch --forward --dry-run -F 3 -p1 -i "$patch_file" >/dev/null 2>&1; then
    patch --batch --forward -F 3 -p1 -i "$patch_file"
elif patch --batch --reverse --dry-run -F 3 -p1 -i "$patch_file" >/dev/null 2>&1; then
    echo "Patch already applied: $patch_file"
else
    echo "Failed to apply patch cleanly: $patch_file" >&2
    exit 1
fi
