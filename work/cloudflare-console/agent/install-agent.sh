#!/usr/bin/env bash
set -euo pipefail

PANEL_URL=""
NODE_ID=""
AGENT_TOKEN=""
INBOUND_TAG="vless-in"
XRAY_BIN=""
XRAY_API_ADDR="127.0.0.1:10085"
XRAY_CONFIG=""
LOCAL_TX_FILE=""
SYNC_WRITE_CONFIG="0"
SKIP_TUNE="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url) PANEL_URL="$2"; shift 2 ;;
    --node-id) NODE_ID="$2"; shift 2 ;;
    --token) AGENT_TOKEN="$2"; shift 2 ;;
    --inbound-tag) INBOUND_TAG="$2"; shift 2 ;;
    --xray-bin) XRAY_BIN="$2"; shift 2 ;;
    --api-addr) XRAY_API_ADDR="$2"; shift 2 ;;
    --xray-config) XRAY_CONFIG="$2"; shift 2 ;;
    --local-tx-file) LOCAL_TX_FILE="$2"; shift 2 ;;
    --write-config) SYNC_WRITE_CONFIG="1"; shift 1 ;;
    --skip-tune) SKIP_TUNE="1"; shift 1 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$PANEL_URL" || -z "$NODE_ID" || -z "$AGENT_TOKEN" ]]; then
  echo "Usage: sudo bash install-agent.sh --url <PANEL_URL> --node-id <NODE_ID> --token <TOKEN> [options]" >&2
  exit 2
fi

if [[ -z "$XRAY_BIN" ]]; then
  XRAY_BIN="$(command -v xray || find /usr/local/bin /usr/bin /opt -maxdepth 3 -name xray 2>/dev/null | head -n1 || true)"
fi
if [[ -z "$XRAY_BIN" ]]; then
  echo "ERROR: xray binary not found; specify --xray-bin" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
install -d -m 755 /opt/xray-sync /var/lib/xray-sync
install -m 755 "${SCRIPT_DIR}/xray-sync.py" /opt/xray-sync/xray-sync.py

umask 077
cat > /etc/xray-sync.env <<EOF
PANEL_URL=${PANEL_URL}
NODE_ID=${NODE_ID}
AGENT_TOKEN=${AGENT_TOKEN}
XRAY_BIN=${XRAY_BIN}
XRAY_API_ADDR=${XRAY_API_ADDR}
INBOUND_TAG=${INBOUND_TAG}
STATE_DIR=/var/lib/xray-sync
XRAY_CONFIG=${XRAY_CONFIG}
LOCAL_TX_FILE=${LOCAL_TX_FILE}
SYNC_WRITE_CONFIG=${SYNC_WRITE_CONFIG}
EOF
chmod 600 /etc/xray-sync.env

install -m 644 "${SCRIPT_DIR}/xray-sync.service" /etc/systemd/system/xray-sync.service
install -m 644 "${SCRIPT_DIR}/xray-sync.timer" /etc/systemd/system/xray-sync.timer

systemctl daemon-reload
systemctl enable --now xray-sync.timer
systemctl start xray-sync.service || true

if [[ "$SKIP_TUNE" != "1" && -f "${SCRIPT_DIR}/tune-node.sh" ]]; then
  TUNE_ARGS=(--xray-bin "${XRAY_BIN}")
  if [[ -n "$XRAY_CONFIG" ]]; then
    TUNE_ARGS+=(--xray-config "${XRAY_CONFIG}")
  fi
  bash "${SCRIPT_DIR}/tune-node.sh" "${TUNE_ARGS[@]}"
fi

echo "xray-sync installed and started for node ${NODE_ID}."
systemctl status xray-sync.timer --no-pager || true
