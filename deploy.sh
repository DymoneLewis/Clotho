#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
REMOTE_DIR="${CLOTHO_REMOTE_DIR:-/opt/clotho}"
SSH_USER="${CLOTHO_SSH_USER:-root}"
HEALTH_URL="${CLOTHO_HEALTH_URL:-https://clotho-server.top/api/health}"
LAST_HOST_FILE="$PROJECT_DIR/.deploy_host"

# 1. Resolve target server IP / host (CLI arg -> env var -> interactive prompt with last-used default)
RAW_TARGET="${1:-${CLOTHO_SERVER_HOST:-}}"
LAST_HOST=""
if [ -f "$LAST_HOST_FILE" ]; then
  LAST_HOST="$(tr -d '[:space:]' < "$LAST_HOST_FILE")"
fi

if [ -z "$RAW_TARGET" ]; then
  if [ -n "$LAST_HOST" ]; then
    read -r -p "请输入云服务器 IP（直接回车使用上次的 ${LAST_HOST}）: " INPUT_HOST
    RAW_TARGET="${INPUT_HOST:-$LAST_HOST}"
  else
    read -r -p "请输入云服务器 IP（例如 47.xx.xx.xx）: " INPUT_HOST
    RAW_TARGET="$INPUT_HOST"
  fi
fi

RAW_TARGET="$(echo "$RAW_TARGET" | tr -d '[:space:]')"
if [ -z "$RAW_TARGET" ]; then
  echo "❌ 未输入服务器 IP，已取消部署。"
  exit 1
fi

if [[ "$RAW_TARGET" == *"@"* ]]; then
  SERVER="$RAW_TARGET"
  SAVE_HOST="$RAW_TARGET"
else
  SERVER="${SSH_USER}@${RAW_TARGET}"
  SAVE_HOST="$RAW_TARGET"
fi

# Remember last used host locally (gitignored)
printf "%s\n" "$SAVE_HOST" > "$LAST_HOST_FILE"

# Reuse one SSH connection across rsync + remote docker compose so password is only asked once
SSH_CTL="/tmp/clotho-deploy-ctl-$$"
SSH_OPTS=(
  -o ControlMaster=auto
  -o "ControlPath=$SSH_CTL"
  -o ControlPersist=60
  -o ServerAliveInterval=15
)

cleanup() {
  ssh -O exit -o "ControlPath=$SSH_CTL" "$SERVER" >/dev/null 2>&1 || true
  rm -f "$SSH_CTL"
}
trap cleanup EXIT

echo ""
echo "🎯 目标服务器: $SERVER:$REMOTE_DIR"
echo "📤 [1/3] 正在同步代码到云服务器（保留云端 data/ 与 .env）..."
rsync -avz \
  -e "ssh ${SSH_OPTS[*]}" \
  --exclude '.venv' \
  --exclude 'data' \
  --exclude '.env' \
  --exclude '.deploy_host' \
  --exclude 'Clotho.app' \
  --exclude 'desktop/.build' \
  --exclude 'desktop/.build_venv' \
  --exclude 'desktop/dist' \
  --exclude 'xcuserdata' \
  --exclude '.git' \
  --exclude '__pycache__' \
  --exclude '.pytest_cache' \
  --exclude '.DS_Store' \
  "$PROJECT_DIR/" "$SERVER:$REMOTE_DIR/"

echo ""
echo "🚀 [2/3] 正在云端自动构建并重启 clotho 容器..."
ssh "${SSH_OPTS[@]}" "$SERVER" "cd '$REMOTE_DIR' && docker compose up -d --build clotho"

echo ""
echo "🩺 [3/3] 正在检查线上服务健康状态 ($HEALTH_URL)..."
OK=0
for i in 1 2 3 4 5; do
  if RESP="$(curl -fsS --max-time 8 "$HEALTH_URL" 2>/dev/null)"; then
    echo "✅ 云端部署成功！响应: $RESP"
    OK=1
    break
  fi
  echo "   等待服务就绪 (${i}/5)..."
  sleep 2
done

if [ "$OK" -ne 1 ]; then
  echo "⚠️  容器已重启，但暂未从 $HEALTH_URL 收到 200 响应，请检查服务器日志：ssh $SERVER 'cd $REMOTE_DIR && docker compose logs --tail=50 clotho'"
  exit 1
fi
