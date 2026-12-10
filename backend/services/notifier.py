from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import os
import socket
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from backend.config import settings
from backend.database import Database, db, new_id, utc_now_iso

try:
    from pywebpush import WebPushException, webpush
except Exception:  # pragma: no cover
    webpush = None  # type: ignore
    WebPushException = Exception  # type: ignore


def get_server_lan_ips() -> List[str]:
    """Return local non-loopback IPv4 addresses bound on this PC/Mac host."""
    ips: List[str] = []
    # Method 1: outbound route probe (does not transmit packets)
    for target in (("192.168.1.1", 80), ("10.0.0.1", 80), ("8.8.8.8", 80)):
        sock = None
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.settimeout(0.2)
            sock.connect(target)
            ip_str = sock.getsockname()[0]
            if ip_str and not ip_str.startswith("127.") and ip_str not in ips:
                ips.append(ip_str)
        except Exception:
            pass
        finally:
            if sock is not None:
                try:
                    sock.close()
                except Exception:
                    pass

    # Method 2: host addrinfo
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip_str = info[4][0]
            if ip_str and not ip_str.startswith("127.") and ip_str not in ips:
                ips.append(ip_str)
    except Exception:
        pass
    return ips


def _clean_ip(raw_ip: str) -> str:
    ip = (raw_ip or "").strip()
    if "," in ip:
        ip = ip.split(",")[0].strip()
    if ip.startswith("::ffff:"):
        ip = ip[7:]
    return ip


def is_ip_same_lan(client_ip: str, server_ips: Optional[List[str]] = None) -> bool:
    """Determine whether `client_ip` shares a private LAN /24 subnet with this PC server."""
    cleaned = _clean_ip(client_ip)
    if not cleaned:
        return False
    try:
        c_addr = ipaddress.ip_address(cleaned)
    except ValueError:
        return False
    if not isinstance(c_addr, ipaddress.IPv4Address):
        return False
    # Exclude loopback and CGNAT/VPN ranges like 100.64.0.0/10 unless matching exact server LAN subnet
    if c_addr.is_loopback or not c_addr.is_private:
        return False

    s_ips = server_ips if server_ips is not None else get_server_lan_ips()
    if not s_ips:
        return False

    for sip in s_ips:
        try:
            s_addr = ipaddress.ip_address(_clean_ip(sip))
            if not isinstance(s_addr, ipaddress.IPv4Address) or not s_addr.is_private:
                continue
            net = ipaddress.ip_network(f"{s_addr}/24", strict=False)
            if c_addr in net:
                return True
        except ValueError:
            continue
    return False


class NotificationService:
    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db
        self._vapid_cache: Optional[Tuple[str, str, str]] = None

    def _vapid_key_file(self) -> Path:
        return self.db.db_path.parent / ".vapid_keys.json"

    def _ensure_vapid_keys(self) -> Tuple[str, str]:
        """Return (public_key_b64url, private_key_b64url), auto-generating and persisting once if missing."""
        if settings.vapid_public_key and settings.vapid_private_key:
            return settings.vapid_public_key, settings.vapid_private_key

        key_file = self._vapid_key_file()
        key_file_str = str(key_file.resolve())
        if self._vapid_cache and self._vapid_cache[0] == key_file_str:
            return self._vapid_cache[1], self._vapid_cache[2]

        if key_file.exists():
            try:
                data = json.loads(key_file.read_text(encoding="utf-8"))
                pub = str(data.get("public_key") or "").strip()
                priv_enc = str(data.get("private_key_enc") or "").strip()
                priv = settings.decrypt_secret(priv_enc) if priv_enc else ""
                if pub and priv:
                    self._vapid_cache = (key_file_str, pub, priv)
                    return pub, priv
            except Exception:
                pass

        # Generate standards-compliant P-256 EC key pair for Web Push (RFC 8292)
        priv_obj = ec.generate_private_key(ec.SECP256R1())
        raw_pub = priv_obj.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        raw_priv = priv_obj.private_numbers().private_value.to_bytes(32, "big")
        pub_b64 = base64.urlsafe_b64encode(raw_pub).rstrip(b"=").decode("ascii")
        priv_b64 = base64.urlsafe_b64encode(raw_priv).rstrip(b"=").decode("ascii")

        key_file.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "public_key": pub_b64,
            "private_key_enc": settings.encrypt_secret(priv_b64),
            "created_at": utc_now_iso(),
        }
        key_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        try:
            os.chmod(key_file, 0o600)
        except OSError:
            pass
        self._vapid_cache = (key_file_str, pub_b64, priv_b64)
        return pub_b64, priv_b64

    def get_vapid_public_key(self) -> str:
        pub, _ = self._ensure_vapid_keys()
        return pub

    def _get_vapid_private_key(self) -> str:
        _, priv = self._ensure_vapid_keys()
        return priv

    def register_push_subscription(
        self, endpoint: str, p256dh: str, auth: str, user_agent: str = ""
    ) -> Dict[str, Any]:
        now_iso = utc_now_iso()
        sid = new_id("sub")
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_agent, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent
                """,
                (sid, endpoint, p256dh, auth, user_agent[:200], now_iso),
            )
        return {"ok": True, "endpoint": endpoint}

    def unregister_push_subscription(self, endpoint: str) -> Dict[str, Any]:
        with self.db.session() as conn:
            cur = conn.execute("DELETE FROM push_subscriptions WHERE endpoint = ?", (endpoint.strip(),))
            deleted = cur.rowcount or 0
        return {"ok": True, "deleted": deleted}

    def list_push_subscriptions(self) -> List[Dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                "SELECT id, endpoint, user_agent, created_at FROM push_subscriptions ORDER BY created_at DESC"
            ).fetchall()
        out: List[Dict[str, Any]] = []
        for r in rows:
            ua = str(r["user_agent"] or "")
            ep = str(r["endpoint"] or "")
            if "web.push.apple.com" in ep:
                platform_label = "Apple (iOS / macOS)"
            elif "fcm.googleapis.com" in ep:
                platform_label = "Chrome / Android (FCM)"
            elif "mozilla.com" in ep:
                platform_label = "Firefox"
            elif "windows.com" in ep or "notify.windows.com" in ep:
                platform_label = "Edge / Windows"
            else:
                platform_label = "Web Push"
            out.append(
                {
                    "id": r["id"],
                    "endpoint": ep,
                    "platform": platform_label,
                    "user_agent": ua,
                    "created_at": r["created_at"],
                }
            )
        return out

    def record_mobile_heartbeat(
        self,
        client_ip: str,
        *,
        device_name: str = "",
        client_type: str = "mobile",
        server_ips_override: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        cleaned_ip = _clean_ip(client_ip)
        s_ips = server_ips_override if server_ips_override is not None else get_server_lan_ips()
        same_lan = is_ip_same_lan(cleaned_ip, server_ips=s_ips)
        now_ts = time.time()
        record = {
            "client_ip": cleaned_ip,
            "same_lan": same_lan,
            "server_lan_ips": s_ips,
            "device_name": (device_name or "")[:80],
            "client_type": (client_type or "mobile")[:32],
            "last_seen_ts": now_ts,
            "last_seen_at": utc_now_iso(),
        }
        self.db.set_setting("mobile_lan_presence", record)
        return self.get_mobile_lan_status()

    def get_mobile_lan_status(self, ttl_seconds: Optional[int] = None) -> Dict[str, Any]:
        cfg = self.db.get_setting("notification_config", {}) or {}
        eff_ttl = int(ttl_seconds if ttl_seconds is not None else (cfg.get("lan_heartbeat_ttl_seconds") or 180))
        eff_ttl = max(30, min(3600, eff_ttl))
        presence = self.db.get_setting("mobile_lan_presence", {}) or {}
        last_ts = float(presence.get("last_seen_ts") or 0)
        age = max(0, int(time.time() - last_ts)) if last_ts else None
        online = age is not None and age <= eff_ttl
        same_lan_recorded = bool(presence.get("same_lan"))
        mobile_on_same_lan = bool(online and same_lan_recorded)
        return {
            "lan_prefer_in_app": bool(cfg.get("lan_prefer_in_app", True)),
            "ttl_seconds": eff_ttl,
            "mobile_on_same_lan": mobile_on_same_lan,
            "online": online,
            "same_lan": same_lan_recorded,
            "client_ip": presence.get("client_ip", ""),
            "server_lan_ips": presence.get("server_lan_ips") or get_server_lan_ips(),
            "device_name": presence.get("device_name", ""),
            "client_type": presence.get("client_type", ""),
            "last_seen_at": presence.get("last_seen_at", ""),
            "age_seconds": age,
        }

    def _log(self, title: str, body: str, channel: str, status: str, meta: Optional[Dict[str, Any]] = None) -> str:
        nid = new_id("ntf")
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO notifications_log (id, title, body, channel, status, meta_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (nid, title, body, channel, status, json.dumps(meta or {}, ensure_ascii=False), utc_now_iso()),
            )
        return nid

    async def notify(self, title: str, body: str, url: str = "/") -> Dict[str, Any]:
        cfg = self.db.get_setting("notification_config", {}) or {}
        lan_prefer = bool(cfg.get("lan_prefer_in_app", True))
        lan_status = self.get_mobile_lan_status()
        use_lan_in_app_only = bool(lan_prefer and lan_status["mobile_on_same_lan"])

        results: Dict[str, Any] = {
            "delivery_channel": "in_app_lan" if use_lan_in_app_only else "external",
            "lan_prefer_in_app": lan_prefer,
            "mobile_on_same_lan": lan_status["mobile_on_same_lan"],
            "bark": None,
            "webhook": None,
            "web_push": [],
        }

        # 1. Bark (iOS strong push) — disabled by default unless `bark_enabled` is explicitly enabled
        bark_enabled = bool(cfg.get("bark_enabled", False))
        bark_url = (cfg.get("bark_url") or "").strip().rstrip("/")
        if bark_url and not bark_enabled:
            results["bark"] = {"skipped": True, "reason": "bark_disabled"}
        elif bark_enabled and bark_url:
            if use_lan_in_app_only:
                results["bark"] = {
                    "skipped": True,
                    "reason": "mobile_on_same_lan",
                    "client_ip": lan_status.get("client_ip", ""),
                }
            else:
                try:
                    async with httpx.AsyncClient(timeout=15.0) as client:
                        bark_payload: Dict[str, Any] = {
                            "title": title,
                            "body": body,
                            "group": "Clotho",
                            "sound": "minuet",
                        }
                        if url:
                            bark_payload["url"] = (
                                url if url.startswith("http") else f"https://clotho-server.top{url if url.startswith('/') else '/' + url}"
                            )
                        resp = await client.post(bark_url, json=bark_payload)
                    ok = resp.status_code < 400
                    results["bark"] = {"ok": ok, "status_code": resp.status_code}
                    results["delivery_channel"] = "bark_fallback" if lan_prefer else "bark"
                    self._log(title, body, "bark", "sent" if ok else "failed", results["bark"])
                except Exception as exc:
                    results["bark"] = {"ok": False, "error": str(exc)}
                    self._log(title, body, "bark", "failed", results["bark"])

        # 2. Generic Webhook (Feishu / DingTalk / Slack / Discord)
        webhook_url = (cfg.get("webhook_url") or "").strip()
        if webhook_url:
            try:
                if "feishu" in webhook_url or "larksuite" in webhook_url:
                    payload: Dict[str, Any] = {
                        "msg_type": "text",
                        "content": {"text": f"【{title}】\n{body}"},
                    }
                elif "dingtalk" in webhook_url:
                    payload = {"msgtype": "text", "text": {"content": f"【{title}】\n{body}"}}
                elif "discord" in webhook_url:
                    payload = {"content": f"**{title}**\n{body}"}
                else:
                    payload = {"text": f"【{title}】\n{body}"}

                async with httpx.AsyncClient(timeout=15.0) as client:
                    resp = await client.post(webhook_url, json=payload)
                ok = resp.status_code < 400
                results["webhook"] = {"ok": ok, "status_code": resp.status_code}
                self._log(title, body, "webhook", "sent" if ok else "failed", results["webhook"])
            except Exception as exc:
                results["webhook"] = {"ok": False, "error": str(exc)}
                self._log(title, body, "webhook", "failed", results["webhook"])

        # 3. Web Push (iPhone PWA / Android Chrome / macOS Safari & Chrome)
        vapid_priv = self._get_vapid_private_key()
        vapid_sub = settings.get_effective_vapid_email()
        if cfg.get("web_push_enabled", True) and webpush and vapid_priv:
            with self.db.session() as conn:
                subs = [dict(r) for r in conn.execute("SELECT * FROM push_subscriptions").fetchall()]
            stale_endpoints: List[str] = []
            payload_json = json.dumps({"title": title, "body": body, "url": url}, ensure_ascii=False)
            for sub in subs:
                try:
                    await asyncio.to_thread(
                        webpush,
                        subscription_info={
                            "endpoint": sub["endpoint"],
                            "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
                        },
                        data=payload_json,
                        vapid_private_key=vapid_priv,
                        vapid_claims={"sub": vapid_sub},
                        ttl=3600,
                        headers={"Urgency": "high"},
                    )
                    results["web_push"].append({"id": sub["id"], "ok": True})
                except WebPushException as exc:
                    status_code = getattr(getattr(exc, "response", None), "status_code", None)
                    if status_code in (404, 410):
                        stale_endpoints.append(sub["endpoint"])
                    results["web_push"].append(
                        {"id": sub["id"], "ok": False, "status_code": status_code, "error": str(exc)}
                    )
                except Exception as exc:
                    results["web_push"].append({"id": sub["id"], "ok": False, "error": str(exc)})
            if stale_endpoints:
                with self.db.session() as conn:
                    for ep in stale_endpoints:
                        conn.execute("DELETE FROM push_subscriptions WHERE endpoint = ?", (ep,))
            if subs:
                ok_cnt = sum(1 for r in results["web_push"] if r.get("ok"))
                self._log(
                    title,
                    body,
                    "web_push",
                    "sent" if ok_cnt > 0 else "failed",
                    {"total": len(subs), "ok": ok_cnt, "pruned": len(stale_endpoints)},
                )

        # Always log an in-app notification record so Clotho station push & bell deliver it immediately
        nid = self._log(
            title,
            body,
            "in_app",
            "sent",
            {
                "url": url,
                "delivery_channel": results["delivery_channel"],
                "mobile_on_same_lan": lan_status["mobile_on_same_lan"],
            },
        )
        results["in_app_id"] = nid
        return results

    def list_recent(self, limit: int = 20) -> List[Dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                "SELECT * FROM notifications_log WHERE channel = 'in_app' ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [dict(r) for r in rows]


notifier = NotificationService()
