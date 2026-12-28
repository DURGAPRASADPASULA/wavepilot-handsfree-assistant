#!/usr/bin/env bash
set -euo pipefail

# Convenience wrapper for downloading WavePilot offline AI models.
# Usage:
#   ./scripts/download-models.sh
#   ./scripts/download-models.sh --with-vosk

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "${SCRIPT_DIR}/download-models.mjs" "$@"
