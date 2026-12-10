#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  echo "创建 Python 虚拟环境..."
  python3 -m venv .venv
  .venv/bin/pip install -r requirements.txt
fi

if [ ! -f ".env" ]; then
  cp .env.example .env
  echo "已生成默认 .env（默认登录密码：tempo1234，可按需修改）"
fi

echo "🚀 启动 Clotho：http://127.0.0.1:${PORT:-8000}（已开启后端代码热重载）"
exec .venv/bin/uvicorn backend.main:app --host 0.0.0.0 --port "${PORT:-8000}" --reload --reload-dir backend
