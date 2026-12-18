"""Standalone FastAPI/Uvicorn entrypoint bundled inside Clotho.app."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Clotho Standalone Local Backend")
    parser.add_argument("--host", default=os.getenv("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8000")))
    args = parser.parse_args()

    # Ensure settings.port reflects the actual listening port (used by Bonjour / LAN info)
    os.environ["HOST"] = args.host
    os.environ["PORT"] = str(args.port)

    # Ensure repository root is importable when invoked outside PyInstaller
    if not getattr(sys, "frozen", False):
        repo_root = Path(__file__).resolve().parent.parent.parent
        if str(repo_root) not in sys.path:
            sys.path.insert(0, str(repo_root))

    import uvicorn
    from backend.main import app

    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
