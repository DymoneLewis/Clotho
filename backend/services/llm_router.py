from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import httpx

from backend.config import settings
from backend.database import Database, db

RETRYABLE_STATUS_CODES = {429, 500, 502, 503, 504}

PROVIDER_PRESETS: Dict[str, Dict[str, Any]] = {
    "openai": {
        "label": "OpenAI",
        "short_label": "OpenAI",
        "default_base_url": "https://api.openai.com/v1",
        "quick_models": ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
        "suggested_models": [
            "gpt-6.3-astra",
            "gpt-6.2-sol",
            "gpt-6.1-terra",
            "gpt-6-luna",
            "gpt-5.4",
            "gpt-5-mini",
            "gpt-4.1",
            "gpt-4o",
        ],
        "needs_api_key": True,
        "api_key_url": "https://platform.openai.com/api-keys",
        "api_key_link_label": "前往 OpenAI 控制台获取 API Key",
        "docs_url": "https://platform.openai.com/docs/models",
        "docs_link_label": "OpenAI 模型文档",
        "api_key_placeholder": "sk-proj-...",
        "guide_title": "OpenAI 官方接口配置指南",
        "guide_steps": [
            "登录 OpenAI Platform 并进入 API Keys 页面，点击「Create new secret key」生成密钥（以 sk-proj- 或 sk- 开头）。",
            "在 Billing 页面为账号充值至少 $5 余额（ChatGPT Plus 订阅不包含 API 额度）。",
            "Base URL 保持默认 https://api.openai.com/v1；若使用国内中转代理，可替换为中转地址（需保留 /v1）。",
            "日常日程重排推荐低延迟的 gpt-6-luna / gpt-6.2-sol，复杂规划与深度复盘可选 gpt-6.3-astra。",
        ],
        "guide_tip": "若服务器无法直连 api.openai.com，可改填兼容中转 Base URL 或改用 OpenRouter / DeepSeek。",
    },
    "anthropic": {
        "label": "Anthropic (Claude)",
        "short_label": "Claude",
        "default_base_url": "https://api.anthropic.com/v1",
        "quick_models": ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-fable-5-2"],
        "suggested_models": [
            "claude-sonnet-5-6",
            "claude-opus-5-6",
            "claude-haiku-5-5",
            "claude-fable-5-2",
            "claude-sonnet-4-20250514",
            "claude-3-7-sonnet-latest",
        ],
        "needs_api_key": True,
        "api_key_url": "https://console.anthropic.com/settings/keys",
        "api_key_link_label": "前往 Anthropic Console 获取 API Key",
        "docs_url": "https://docs.anthropic.com/en/docs/about-claude/models/overview",
        "docs_link_label": "Claude 模型列表",
        "api_key_placeholder": "sk-ant-api03-...",
        "guide_title": "Anthropic Claude 配置指南",
        "guide_steps": [
            "登录 Anthropic Console，打开 Settings → API Keys，点击「Create Key」创建密钥（以 sk-ant- 开头）。",
            "在 Plans & Billing 中预充 API 额度（Claude.ai 网页会员与 API 计费独立）。",
            "Base URL 保持默认 https://api.anthropic.com/v1，Clotho 会自动使用原生 Messages API 协议。",
            "日常规划与复盘推荐 claude-sonnet-5-6 / claude-opus-5-6，高频快速重排推荐 claude-haiku-5-5。",
        ],
        "guide_tip": "Claude 对结构化长文本 SOP 与复盘总结表现出色；若通过中转站调用 OpenAI 格式接口，请改选「OpenRouter」或「自定义兼容接口」。",
    },
    "gemini": {
        "label": "Google Gemini",
        "short_label": "Gemini",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta",
        "quick_models": ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-3.8-flash", "gemini-3.5-flash-lite"],
        "suggested_models": [
            "gemini-4-hydrogen",
            "gemini-4-carbon",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
            "gemini-2.5-pro",
            "gemini-2.5-flash",
        ],
        "needs_api_key": True,
        "api_key_url": "https://aistudio.google.com/apikey",
        "api_key_link_label": "前往 Google AI Studio 获取 API Key",
        "docs_url": "https://ai.google.dev/gemini-api/docs/models",
        "docs_link_label": "Gemini 模型文档",
        "api_key_placeholder": "AIzaSy...",
        "guide_title": "Google Gemini 配置指南",
        "guide_steps": [
            "打开 Google AI Studio 的 API Keys 页面，点击「Create API key」并关联 Google Cloud 项目（密钥以 AIzaSy 开头）。",
            "Base URL 保持默认 https://generativelanguage.googleapis.com/v1beta。",
            "Model ID 填写官方模型名（如 gemini-4-hydrogen、gemini-3.8-flash），无需加 models/ 前缀。",
            "免费层级即可直接调用；若遇到 503 高负载或 429 限流，建议绑定结算升级 Pay-as-you-go，或再配一个备用模型开启自动回退。",
        ],
        "guide_tip": "同一枚 Gemini API Key 可同时创建多条模型配置（例如主力用 gemini-4-hydrogen，备用配一条 gemini-3.8-flash），并在下方开启自动回退。",
    },
    "deepseek": {
        "label": "DeepSeek",
        "short_label": "DeepSeek",
        "default_base_url": "https://api.deepseek.com/v1",
        "quick_models": ["deepseek-v4-pro", "deepseek-flash", "deepseek-chat", "deepseek-reasoner"],
        "suggested_models": [
            "deepseek-v4-pro",
            "deepseek-flash",
            "deepseek-chat",
            "deepseek-reasoner",
        ],
        "needs_api_key": True,
        "api_key_url": "https://platform.deepseek.com/api_keys",
        "api_key_link_label": "前往 DeepSeek 开放平台获取 API Key",
        "docs_url": "https://api-docs.deepseek.com/zh-cn/",
        "docs_link_label": "DeepSeek 中文文档",
        "api_key_placeholder": "sk-...",
        "guide_title": "DeepSeek 开放平台配置指南",
        "guide_steps": [
            "登录 DeepSeek 开放平台，进入左侧「API keys」页面，点击「创建 API key」并立即复制保存（关闭弹窗后无法再次查看）。",
            "在「充值」页面充入少量余额（支持微信/支付宝，性价比极高）。",
            "Base URL 保持默认 https://api.deepseek.com/v1，国内服务器可直接高速稳定连接。",
            "通用对话与日程重排推荐 deepseek-flash（或兼容别名 deepseek-chat）；复杂深度规划与复盘可选 deepseek-v4-pro。",
        ],
        "guide_tip": "国内网络直连延迟低、稳定性高，非常适合作为主力模型或海外模型的备用回退节点。",
    },
    "openrouter": {
        "label": "OpenRouter",
        "short_label": "OpenRouter",
        "default_base_url": "https://openrouter.ai/api/v1",
        "quick_models": [
            "openai/gpt-6.2-sol",
            "anthropic/claude-sonnet-5-6",
            "google/gemini-4-hydrogen",
            "deepseek/deepseek-v4.1-flash-1214",
        ],
        "suggested_models": [
            "openai/gpt-6.2-sol",
            "anthropic/claude-sonnet-5-6",
            "google/gemini-4-hydrogen",
            "deepseek/deepseek-v4.1-flash-1214",
            "openai/gpt-5.4",
            "anthropic/claude-sonnet-4.5",
            "google/gemini-2.5-pro",
        ],
        "needs_api_key": True,
        "api_key_url": "https://openrouter.ai/settings/keys",
        "api_key_link_label": "前往 OpenRouter 获取 API Key",
        "docs_url": "https://openrouter.ai/models",
        "docs_link_label": "OpenRouter 全模型目录",
        "api_key_placeholder": "sk-or-v1-...",
        "guide_title": "OpenRouter 聚合网关配置指南",
        "guide_steps": [
            "登录 OpenRouter，进入 Settings → Keys 页面点击「Create Key」生成密钥（以 sk-or-v1- 开头）。",
            "在 Credits 页面充值后，即可用一个 Key 统一调用 OpenAI、Claude、Gemini、DeepSeek 等数百家模型。",
            "Base URL 保持默认 https://openrouter.ai/api/v1。",
            "Model ID 必须带厂商前缀（例如 anthropic/claude-sonnet-5-6、openai/gpt-6.2-sol），可在模型目录页一键复制。",
        ],
        "guide_tip": "OpenRouter 自带多节点容灾路由，适合希望只维护一个 API Key 并自由切换各家旗舰模型的用户。",
    },
    "custom": {
        "label": "自定义 OpenAI 兼容接口（中转站 / Ollama 等）",
        "short_label": "自定义兼容",
        "default_base_url": "http://localhost:11434/v1",
        "quick_models": ["qwen3:14b", "deepseek-r1:14b", "llama3.3:70b", "gemma3:12b"],
        "suggested_models": [
            "qwen3:14b",
            "deepseek-r1:14b",
            "llama3.3:70b",
            "gemma3:12b",
            "qwen2.5:14b",
            "gpt-6.2-sol",
        ],
        "needs_api_key": False,
        "api_key_url": "https://ollama.com/download",
        "api_key_link_label": "获取 Ollama（本地模型）",
        "docs_url": "https://github.com/ollama/ollama/blob/main/docs/openai.md",
        "docs_link_label": "OpenAI 兼容接口规范",
        "api_key_placeholder": "本地 Ollama 可留空；第三方中转站请填对应 Key",
        "guide_title": "自定义 OpenAI 兼容接口配置指南",
        "guide_steps": [
            "支持任意兼容 /v1/chat/completions 协议的服务：本地 Ollama、vLLM、LM Studio、OneAPI/NewAPI 或第三方中转站。",
            "Base URL 填写到 /v1 为止（例如本地 Ollama 填 http://localhost:11434/v1，Docker 部署时宿主机可填 http://host.docker.internal:11434/v1）。",
            "模型名称填写目标服务支持的准确 Model ID（如 Ollama 中执行 ollama list 看到的模型标签）。",
            "本地 Ollama / LM Studio 无需密钥可留空；第三方 API 聚合或中转站请在对应后台生成令牌并填入 API Key。",
        ],
        "guide_tip": "若测试连通报 404，请重点检查 Base URL 末尾是否遗漏 /v1（无需填写 /chat/completions）。",
    },
}


class LLMError(RuntimeError):
    """Raised when an LLM provider call fails or no model is configured."""


class TransientLLMError(LLMError):
    """Raised on temporary upstream capacity/rate-limit errors (429/503/timeout)."""


@dataclass
class LLMResponse:
    content: str
    model_used: str
    provider_name: str
    provider_type: str
    latency_ms: int
    usage: Dict[str, Any]


def extract_json_payload(text: str) -> Dict[str, Any]:
    """Robustly extract a JSON object from an LLM reply (handles ```json blocks and prose)."""
    cleaned = text.strip()
    if not cleaned:
        raise ValueError("LLM 返回内容为空，无法解析 JSON。")

    # 1. Direct JSON
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # 2. Fenced code block ```json ... ```
    fence_matches = re.findall(r"```(?:json)?\s*([\s\S]*?)```", cleaned, flags=re.IGNORECASE)
    for block in fence_matches:
        try:
            parsed = json.loads(block.strip())
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            continue

    # 3. Balanced outermost braces
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        candidate = cleaned[start : end + 1]
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    raise ValueError(f"无法从模型返回中解析出合法 JSON 对象，原始片段：{cleaned[:260]}")


class LLMRouter:
    def __init__(self, database: Optional[Database] = None) -> None:
        self.db = database or db

    def list_providers(self, include_secret: bool = False) -> List[Dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                "SELECT * FROM llm_providers ORDER BY is_default DESC, created_at ASC"
            ).fetchall()
        items: List[Dict[str, Any]] = []
        for r in rows:
            plain_key = settings.decrypt_secret(r["api_key_enc"])
            item = {
                "id": r["id"],
                "name": r["name"],
                "provider_type": r["provider_type"],
                "base_url": r["base_url"],
                "model_name": r["model_name"],
                "is_default": bool(r["is_default"]),
                "role": r["role"],
                "extra": json.loads(r["extra_json"] or "{}"),
                "has_api_key": bool(plain_key),
                "api_key_masked": settings.mask_secret(plain_key),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            if include_secret:
                item["api_key"] = plain_key
            items.append(item)
        return items

    def get_provider(self, provider_id: str, include_secret: bool = True) -> Optional[Dict[str, Any]]:
        with self.db.session() as conn:
            r = conn.execute("SELECT * FROM llm_providers WHERE id = ?", (provider_id,)).fetchone()
        if not r:
            return None
        plain_key = settings.decrypt_secret(r["api_key_enc"])
        item = {
            "id": r["id"],
            "name": r["name"],
            "provider_type": r["provider_type"],
            "base_url": r["base_url"],
            "model_name": r["model_name"],
            "is_default": bool(r["is_default"]),
            "role": r["role"],
            "extra": json.loads(r["extra_json"] or "{}"),
            "has_api_key": bool(plain_key),
            "api_key_masked": settings.mask_secret(plain_key),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }
        if include_secret:
            item["api_key"] = plain_key
        return item

    def resolve_provider(self, role: str = "default", provider_id: Optional[str] = None) -> Dict[str, Any]:
        if provider_id:
            chosen = self.get_provider(provider_id, include_secret=True)
            if chosen:
                return chosen

        routing = self.db.get_setting("model_routing", {}) or {}
        role_key_map = {
            "planning": "planning_provider_id",
            "reschedule": "reschedule_provider_id",
            "default": "default_provider_id",
        }
        preferred_id = routing.get(role_key_map.get(role, "default_provider_id")) or routing.get(
            "default_provider_id"
        )
        if preferred_id:
            chosen = self.get_provider(preferred_id, include_secret=True)
            if chosen:
                return chosen

        all_providers = self.list_providers(include_secret=True)
        for p in all_providers:
            if p["is_default"]:
                return p
        if all_providers:
            return all_providers[0]

        raise LLMError("尚未配置任何 AI 模型，请先前往「设置 → 模型管理」添加 OpenAI / Claude / Gemini / DeepSeek 等 API Key。")

    def _get_pooled_http_client(self) -> httpx.AsyncClient:
        """Return a warm, keep-alive pooled httpx.AsyncClient bound to the current running event loop."""
        try:
            loop_id = id(asyncio.get_running_loop())
        except RuntimeError:
            loop_id = 0
        cached = getattr(self, "_http_pool", None)
        if cached and cached[0] == loop_id and not cached[1].is_closed:
            return cached[1]
        client = httpx.AsyncClient(
            limits=httpx.Limits(max_keepalive_connections=16, max_connections=40, keepalive_expiry=60.0),
        )
        self._http_pool = (loop_id, client)
        return client

    async def _post_with_retry(
        self,
        url: str,
        label: str,
        *,
        headers: Optional[Dict[str, str]] = None,
        params: Optional[Dict[str, Any]] = None,
        json_body: Optional[Dict[str, Any]] = None,
        timeout: float = 90.0,
        max_retries: int = 3,
    ) -> httpx.Response:
        attempts = max(1, max_retries)
        last_err: Optional[Exception] = None
        client = self._get_pooled_http_client()

        for attempt in range(1, attempts + 1):
            try:
                resp = await client.post(url, headers=headers, params=params, json=json_body, timeout=timeout)
            except (httpx.TimeoutException, httpx.ConnectError, httpx.RemoteProtocolError) as exc:
                last_err = TransientLLMError(f"调用 {label} 网络超时或连接中断：{exc}")
                if attempt < attempts:
                    await asyncio.sleep(min(4.0, 1.0 * (2 ** (attempt - 1))))
                    continue
                raise last_err

            if resp.status_code < 400:
                return resp

            snippet = resp.text[:350]
            if resp.status_code in RETRYABLE_STATUS_CODES:
                if resp.status_code == 503:
                    msg = f"调用 {label} 失败 [503]：上游模型当前高负载/暂时不可用（已重试 {attempt}/{attempts} 次）。建议稍后再试或切换其他模型。原始信息：{snippet}"
                elif resp.status_code == 429:
                    msg = f"调用 {label} 失败 [429]：触发限流或配额不足（已重试 {attempt}/{attempts} 次）。原始信息：{snippet}"
                else:
                    msg = f"调用 {label} 失败 [{resp.status_code}]：上游服务临时异常（已重试 {attempt}/{attempts} 次）。原始信息：{snippet}"
                last_err = TransientLLMError(msg)
                if attempt < attempts:
                    retry_after = resp.headers.get("retry-after")
                    delay = float(retry_after) if (retry_after and retry_after.isdigit()) else 1.0 * (2 ** (attempt - 1))
                    await asyncio.sleep(min(5.0, delay))
                    continue
                raise last_err

            raise LLMError(f"调用 {label} 失败 [{resp.status_code}]: {snippet}")

        raise last_err or LLMError(f"调用 {label} 失败。")

    async def _invoke_provider(
        self,
        provider: Dict[str, Any],
        messages: List[Dict[str, str]],
        temperature: float,
        expect_json: bool,
        timeout: float,
        max_retries: int,
    ) -> LLMResponse:
        ptype = provider["provider_type"]
        model_name = provider["model_name"]
        base_url = (provider.get("base_url") or PROVIDER_PRESETS.get(ptype, {}).get("default_base_url", "")).rstrip("/")
        api_key = provider.get("api_key", "")

        if PROVIDER_PRESETS.get(ptype, {}).get("needs_api_key", False) and not api_key:
            raise LLMError(f"模型配置「{provider['name']}」缺少 API Key，请在设置中补充。")

        started = time.perf_counter()
        if ptype == "anthropic":
            content, usage = await self._call_anthropic(
                base_url, api_key, model_name, messages, temperature, timeout, max_retries
            )
        elif ptype == "gemini":
            content, usage = await self._call_gemini(
                base_url, api_key, model_name, messages, temperature, expect_json, timeout, max_retries
            )
        else:
            content, usage = await self._call_openai_compat(
                ptype, base_url, api_key, model_name, messages, temperature, expect_json, timeout, max_retries
            )

        latency_ms = int((time.perf_counter() - started) * 1000)
        return LLMResponse(
            content=content,
            model_used=f"{ptype}/{model_name}",
            provider_name=provider["name"],
            provider_type=ptype,
            latency_ms=latency_ms,
            usage=usage,
        )

    async def chat(
        self,
        messages: List[Dict[str, str]],
        role: str = "default",
        temperature: float = 0.4,
        expect_json: bool = False,
        provider_id: Optional[str] = None,
        provider_override: Optional[Dict[str, Any]] = None,
        timeout: float = 90.0,
        max_retries: int = 3,
        allow_fallback: bool = True,
    ) -> LLMResponse:
        primary = provider_override or self.resolve_provider(role=role, provider_id=provider_id)
        try:
            return await self._invoke_provider(primary, messages, temperature, expect_json, timeout, max_retries)
        except TransientLLMError as primary_err:
            if not allow_fallback or provider_id is not None or provider_override is not None:
                raise
            # Automatically fall back to any other configured provider during upstream 503/429 outages
            backups = [p for p in self.list_providers(include_secret=True) if p["id"] != primary["id"]]
            for backup in backups:
                try:
                    fb_res = await self._invoke_provider(
                        backup, messages, temperature, expect_json, timeout, max_retries=2
                    )
                    fb_res.model_used = f"{fb_res.model_used} (回退自 {primary['model_name']})"
                    return fb_res
                except LLMError:
                    continue
            raise primary_err

    async def _call_openai_compat(
        self,
        ptype: str,
        base_url: str,
        api_key: str,
        model_name: str,
        messages: List[Dict[str, str]],
        temperature: float,
        expect_json: bool,
        timeout: float,
        max_retries: int = 3,
    ) -> Tuple[str, Dict[str, Any]]:
        url = f"{base_url}/chat/completions"
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        if ptype == "openrouter":
            headers["HTTP-Referer"] = "https://clotho.local"
            headers["X-Title"] = "Clotho"

        payload: Dict[str, Any] = {
            "model": model_name,
            "messages": messages,
        }
        # Reasoning models like o1/o3/deepseek-reasoner often disallow temperature or response_format
        is_reasoning = any(tag in model_name.lower() for tag in ("o1", "o3", "reasoner"))
        if not is_reasoning:
            payload["temperature"] = temperature
            if expect_json and ptype in ("openai", "deepseek", "openrouter"):
                payload["response_format"] = {"type": "json_object"}

        resp = await self._post_with_retry(
            url, f"{ptype} ({model_name})", headers=headers, json_body=payload, timeout=timeout, max_retries=max_retries
        )

        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            raise LLMError(f"{ptype} 返回结果缺少 choices 字段。")
        content = choices[0].get("message", {}).get("content", "")
        if isinstance(content, list):
            content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
        return str(content).strip(), data.get("usage", {})

    async def _call_anthropic(
        self,
        base_url: str,
        api_key: str,
        model_name: str,
        messages: List[Dict[str, str]],
        temperature: float,
        timeout: float,
        max_retries: int = 3,
    ) -> Tuple[str, Dict[str, Any]]:
        url = f"{base_url}/messages"
        system_parts: List[str] = []
        chat_messages: List[Dict[str, str]] = []
        for m in messages:
            if m["role"] == "system":
                system_parts.append(m["content"])
            else:
                chat_messages.append({"role": m["role"], "content": m["content"]})

        payload: Dict[str, Any] = {
            "model": model_name,
            "max_tokens": 4096,
            "temperature": temperature,
            "messages": chat_messages or [{"role": "user", "content": "Hello"}],
        }
        if system_parts:
            payload["system"] = "\n\n".join(system_parts)

        headers = {
            "Content-Type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
        resp = await self._post_with_retry(
            url, f"Anthropic ({model_name})", headers=headers, json_body=payload, timeout=timeout, max_retries=max_retries
        )

        data = resp.json()
        blocks = data.get("content") or []
        text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
        return text.strip(), data.get("usage", {})

    async def _call_gemini(
        self,
        base_url: str,
        api_key: str,
        model_name: str,
        messages: List[Dict[str, str]],
        temperature: float,
        expect_json: bool,
        timeout: float,
        max_retries: int = 3,
    ) -> Tuple[str, Dict[str, Any]]:
        clean_model = model_name.replace("models/", "")
        url = f"{base_url}/models/{clean_model}:generateContent"
        system_parts: List[str] = []
        contents: List[Dict[str, Any]] = []
        for m in messages:
            if m["role"] == "system":
                system_parts.append(m["content"])
            else:
                role = "model" if m["role"] == "assistant" else "user"
                contents.append({"role": role, "parts": [{"text": m["content"]}]})

        generation_config: Dict[str, Any] = {"temperature": temperature}
        if expect_json:
            generation_config["responseMimeType"] = "application/json"

        payload: Dict[str, Any] = {
            "contents": contents or [{"role": "user", "parts": [{"text": "Hello"}]}],
            "generationConfig": generation_config,
        }
        if system_parts:
            payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}

        resp = await self._post_with_retry(
            url,
            f"Gemini ({model_name})",
            params={"key": api_key},
            json_body=payload,
            timeout=timeout,
            max_retries=max_retries,
        )

        data = resp.json()
        candidates = data.get("candidates") or []
        if not candidates:
            raise LLMError("Gemini 未返回候选回复。")
        parts = candidates[0].get("content", {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
        return text.strip(), data.get("usageMetadata", {})

    async def test_provider(self, provider_id: str) -> Dict[str, Any]:
        res = await self.chat(
            messages=[
                {"role": "system", "content": "You are a connectivity test assistant. Reply briefly in Chinese."},
                {"role": "user", "content": "请回复：连接成功"},
            ],
            provider_id=provider_id,
            temperature=0.0,
            timeout=30.0,
            max_retries=2,
            allow_fallback=False,
        )
        return {
            "ok": True,
            "model_used": res.model_used,
            "provider_name": res.provider_name,
            "latency_ms": res.latency_ms,
            "reply": res.content[:120],
        }


llm_router = LLMRouter()
