"""Central Cloud Feedback Hub Proxy & Public Relay Helper.

Ensures GitHub feedback repository configuration is managed ONCE by an admin on
the central cloud server (default https://clotho-server.top) and shared across
all platforms (Web, Mobile, Desktop Cloud, Desktop Local+Cloud, and Desktop
Pure-Local via relay) without ever distributing the GitHub PAT to user devices.
"""

from __future__ import annotations

import hashlib
import secrets
from typing import Any, Dict, Optional, Tuple

import httpx
from fastapi import HTTPException, Request

from backend.config import settings
from backend.services.cloud_sync_service import (
    CLOUD_SYNC_CONFIG_KEY,
    DEFAULT_CLOUD_SERVER_URL,
    _load_raw_cloud_config,
    normalize_server_url,
)


def is_local_desktop_request(request: Request) -> bool:
    """Return True when served by a local loopback instance (e.g. standalone Clotho.app)."""
    host = (request.headers.get("host") or request.url.hostname or "").strip().lower()
    return host.startswith("127.0.0.1") or host.startswith("localhost") or host.startswith("[::1]")


def resolve_feedback_hub_connection(request: Request) -> Dict[str, Any]:
    """Resolve whether this request should talk to a remote central cloud feedback hub."""
    is_local = is_local_desktop_request(request)
    if not is_local:
        return {
            "is_local": False,
            "use_cloud_proxy": False,
            "hub_url": "",
            "cloud_token": "",
            "cloud_username": "",
        }

    cfg = _load_raw_cloud_config()
    raw_url = str(cfg.get("server_url") or DEFAULT_CLOUD_SERVER_URL).strip()
    try:
        hub_url = normalize_server_url(raw_url)
    except ValueError:
        hub_url = DEFAULT_CLOUD_SERVER_URL

    # Avoid proxying to ourselves if hub_url points at loopback
    if "127.0.0.1" in hub_url or "localhost" in hub_url:
        hub_url = DEFAULT_CLOUD_SERVER_URL

    token_enc = str(cfg.get("token_enc") or "")
    cloud_token = settings.decrypt_secret(token_enc) if token_enc else ""
    return {
        "is_local": True,
        "use_cloud_proxy": bool(cloud_token),
        "hub_url": hub_url,
        "cloud_token": cloud_token,
        "cloud_username": str(cfg.get("username") or "") if cloud_token else "",
    }


def _build_async_client(timeout: float = 20.0) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, follow_redirects=True)


async def proxy_feedback_request(
    *,
    hub_url: str,
    cloud_token: str,
    method: str,
    path: str,
    params: Optional[Dict[str, Any]] = None,
    json_body: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Forward an authenticated feedback API call from a local desktop instance to the central cloud hub."""
    url = f"{hub_url.rstrip('/')}{path}"
    headers = {
        "Authorization": f"Bearer {cloud_token}",
        "Accept": "application/json",
    }
    try:
        async with _build_async_client(timeout=25.0) as client:
            resp = await client.request(method, url, params=params, json=json_body, headers=headers)
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail=f"连接云端反馈中心超时（{hub_url}），请检查网络后重试。")
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"无法连接云端反馈中心（{hub_url}）：{exc}")

    if resp.status_code >= 400:
        detail = ""
        try:
            detail = str(resp.json().get("detail") or "")
        except Exception:
            detail = resp.text[:240]
        if resp.status_code == 401:
            detail = detail or "云端账号登录已失效，请前往「系统设置 → 安全与数据」重新连接云端账号。"
        elif resp.status_code == 403:
            detail = detail or "仅云端管理员可修改全局 GitHub 反馈仓库配置。"
        raise HTTPException(status_code=resp.status_code, detail=detail or f"云端反馈中心返回 HTTP {resp.status_code}")

    return resp.json() if resp.content else {"ok": True}


async def fetch_public_hub_status(hub_url: str) -> Optional[Dict[str, Any]]:
    """Query non-secret GitHub feedback readiness from the central cloud hub."""
    try:
        async with _build_async_client(timeout=8.0) as client:
            resp = await client.get(
                f"{hub_url.rstrip('/')}/api/feedback/relay/status",
                headers={"Accept": "application/json"},
            )
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict):
                    return data
    except Exception:
        pass
    return None


async def relay_submit_to_hub(hub_url: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Submit a local-only user's feedback through the central cloud hub so GitHub Issue is created without local PAT."""
    try:
        async with _build_async_client(timeout=20.0) as client:
            resp = await client.post(
                f"{hub_url.rstrip('/')}/api/feedback/relay/submit",
                json=payload,
                headers={"Accept": "application/json"},
            )
            if resp.status_code == 200:
                return resp.json()
    except Exception:
        pass
    return None


async def relay_refresh_from_hub(hub_url: str, relay_id: str, relay_token: str) -> Optional[Dict[str, Any]]:
    """Fetch latest progress/comments for a relayed feedback item from the central cloud hub."""
    if not relay_id or not relay_token:
        return None
    try:
        async with _build_async_client(timeout=12.0) as client:
            resp = await client.get(
                f"{hub_url.rstrip('/')}/api/feedback/relay/item/{relay_id}",
                headers={"X-Clotho-Relay-Token": relay_token, "Accept": "application/json"},
            )
            if resp.status_code == 200:
                return resp.json()
    except Exception:
        pass
    return None


async def relay_post_comment_to_hub(
    hub_url: str,
    relay_id: str,
    relay_token: str,
    body_text: str,
    author_name: str = "",
) -> Optional[Dict[str, Any]]:
    """Forward a local-only user's follow-up reply through the central cloud hub."""
    if not relay_id or not relay_token:
        return None
    try:
        async with _build_async_client(timeout=15.0) as client:
            resp = await client.post(
                f"{hub_url.rstrip('/')}/api/feedback/relay/item/{relay_id}/comments",
                json={"body": body_text, "author_name": author_name},
                headers={"X-Clotho-Relay-Token": relay_token, "Accept": "application/json"},
            )
            if resp.status_code == 200:
                return resp.json()
    except Exception:
        pass
    return None


def hash_relay_token(token: str) -> str:
    return hashlib.sha256((token or "").encode("utf-8")).hexdigest()


def generate_relay_token() -> Tuple[str, str]:
    plain = f"fb_{secrets.token_urlsafe(24)}"
    return plain, hash_relay_token(plain)
