#!/usr/bin/env bash
# 作業役（morrow-worker）の古い会話を消す（#1574）。Hermesは会話を自動では消さないので、subpcのcronで流す。
#
#   30 4 * * * $HOME/apps/morrow-hermes-bridge/hermes-bridge/prune-worker-sessions.sh
#
# 保持はMorrowの記録（`WebTask`）と同じ30日。
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"
exec hermes -p morrow-worker sessions prune --older-than "${MORROW_WORKER_KEEP_DAYS:-30}" --yes
