#!/usr/bin/env bash
set -euo pipefail

FIBER_DIR="${FIBER_DATA_DIR:-/data/fiber}"
mkdir -p "$FIBER_DIR/ckb"

if [ ! -f "$FIBER_DIR/config.yml" ] && [ -f "/opt/fiber/config/testnet/config.yml" ]; then
  cp "/opt/fiber/config/testnet/config.yml" "$FIBER_DIR/config.yml"
fi

if [ -n "${FIBER_CKB_KEY:-}" ]; then
  printf '%s\n' "$FIBER_CKB_KEY" > "$FIBER_DIR/ckb/key"
  chmod 600 "$FIBER_DIR/ckb/key"
elif [ ! -f "$FIBER_DIR/ckb/key" ]; then
  node -e "const c=require('crypto'); process.stdout.write(c.randomBytes(32).toString('hex') + '\n')" > "$FIBER_DIR/ckb/key"
  chmod 600 "$FIBER_DIR/ckb/key"
fi

export FIBER_SECRET_KEY_PASSWORD="${FIBER_SECRET_KEY_PASSWORD:-killshot_fiber_pass}"

if [ -x "/opt/fiber/fnn" ] && [ -f "$FIBER_DIR/config.yml" ]; then
  echo "[FIBER] Starting fnn in $FIBER_DIR..."
  /opt/fiber/fnn -c "$FIBER_DIR/config.yml" -d "$FIBER_DIR" &
  for _ in $(seq 1 20); do
    if curl -sf -X POST http://127.0.0.1:8227 -H "Content-Type: application/json" \
      -d '{"id":1,"jsonrpc":"2.0","method":"node_info","params":[]}' >/dev/null 2>&1; then
      echo "[FIBER] RPC ready on 127.0.0.1:8227"
      break
    fi
    sleep 1
  done
fi

exec npx tsx server/index.ts
