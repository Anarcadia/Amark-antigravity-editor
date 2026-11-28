#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/amark"

if [ ! -d "${REPO_DIR}/release/amark" ]; then
  if [ -f "${REPO_DIR}/package.json" ]; then
    echo "[Amark] Building self-contained plugin bundle..."
    (cd "${REPO_DIR}" && pnpm install && pnpm run release:pack)
  else
    echo "Error: release/amark bundle not found." >&2
    exit 1
  fi
fi

mkdir -p "${HOME}/.gemini/config/plugins"
rm -rf "${TARGET_DIR}"
cp -R "${REPO_DIR}/release/amark" "${TARGET_DIR}"
chmod +x "${TARGET_DIR}/bin/amark-server" "${TARGET_DIR}/bin/amark-hook"

echo "✅ Installed Amark to ${TARGET_DIR}"
echo "   Open Google Antigravity -> Side Pane (+) -> Amark to start editing."
