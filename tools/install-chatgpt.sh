#!/usr/bin/env bash
# Installs the ChatGPT desktop app (Linux preview) on Fedora from OpenAI's rpm. The rpm adds
# OpenAI's signed dnf repo, so later updates come from `sudo dnf upgrade --refresh chatgpt`.
# Skips the 500 MB download when the app is already installed.
# https://learn.chatgpt.com/docs/linux/linux-app
set -euo pipefail

command -v dnf >/dev/null || { echo "ChatGPT: no dnf, skipping"; exit 0; }
rpm -q chatgpt >/dev/null 2>&1 && { echo "ChatGPT: already installed"; exit 0; }
sudo dnf install -y "https://persistent.oaistatic.com/codex-app-prod/linux/rpm/latest/chatgpt.$(uname -m).rpm"
