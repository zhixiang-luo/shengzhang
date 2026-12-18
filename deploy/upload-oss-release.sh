#!/usr/bin/env bash
set -euo pipefail

usage() {
  printf '用法: %s <signed-apk> <version> [--force|--check-only]\n' "$0" >&2
  printf '示例: %s apps/mobile/build-production.apk 0.3.3\n' "$0" >&2
}

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  usage
  exit 2
fi

apk="$1"
version="$2"
mode="${3:-}"

case "$mode" in
  ""|--force|--check-only) ;;
  *)
    usage
    exit 2
    ;;
esac

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
args=("$apk" "$version")
if [ -n "$mode" ]; then
  args+=("$mode")
fi

exec python3 "$script_dir/oss-release-upload.py" "${args[@]}"
