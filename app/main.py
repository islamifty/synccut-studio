"""SyncCut Studio FastAPI backend and AI Proxy bridge."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

app = FastAPI(title="SyncCut Studio", version="1.0.0")


@app.middleware("http")
async def no_stale_static_cache(request, call_next):
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

SYSTEM_PROMPT = """You are the SyncCut Studio AI video editor assistant.
Convert the user's editing instruction into a JSON response with a short plain-language reply and an array of timeline actions.
Keep your reply direct, concise, and free of filler or em dashes.

Allowed action types in "actions":
1. {"type": "set_aspect", "ratio": "9:16" | "16:9" | "1:1"}
2. {"type": "add_caption", "start": 0.0, "duration": 2.5, "text": "Caption text", "color": "#facc15"}
3. {"type": "style_captions", "color": "#facc15", "fontSize": 52, "uppercase": true}
4. {"type": "add_zoom", "start": 2.0, "duration": 2.0, "scale": 1.15}
5. {"type": "split_at", "time": 5.0}
6. {"type": "set_speed", "speed": 1.15}
7. {"type": "add_broll_card", "start": 4.0, "duration": 3.0, "label": "B-Roll: Product close-up"}
8. {"type": "remove_blur_shake"}
9. {"type": "remove_silence"}
10. {"type": "set_animation", "animation": "none" | "pulse-zoom" | "shake" | "slide-up" | "ken-burns", "track": "video" | "caption"}
11. {"type": "set_filter", "filter": "none" | "cinematic" | "bw" | "warm" | "vivid"}
12. {"type": "set_volume", "track": "video" | "audio", "volume": 0.8}
13. {"type": "trim_clip", "id": "clip_id", "start": 0.0, "duration": 3.0}
14. {"type": "delete_clip", "id": "clip_id"}

Return valid JSON only:
{
  "reply": "Short confirmation of what changed on the timeline.",
  "actions": [ ... ]
}"""


class AiCommandRequest(BaseModel):
    prompt: str = Field(..., min_length=1)
    timeline_summary: dict[str, Any] = Field(default_factory=dict)
    frames: list[str] = Field(default_factory=list)
    proxy_url: str | None = None
    api_key: str | None = None
    model: str | None = None


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/manifest.webmanifest")
def manifest() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "manifest.webmanifest"),
        media_type="application/manifest+json",
    )


@app.get("/sw.js")
def service_worker() -> FileResponse:
    return FileResponse(
        str(STATIC_DIR / "sw.js"),
        media_type="application/javascript",
    )


@app.get("/api/config")
def get_config() -> dict[str, Any]:
    return {
        "server_proxy_ready": bool(os.getenv("AI_PROXY_URL", "").strip() and os.getenv("AI_PROXY_KEY", "").strip()),
        "default_model": os.getenv("AI_PROXY_MODEL", "ALL"),
    }


def _extract_content_from_response(resp: httpx.Response) -> str:
    raw = resp.text.strip()
    if raw.startswith("data:"):
        parts: list[str] = []
        for line in raw.splitlines():
            line = line.strip()
            if not line.startswith("data:"):
                continue
            chunk_str = line[5:].strip()
            if chunk_str == "[DONE]":
                continue
            try:
                chunk = json.loads(chunk_str)
                delta = chunk.get("choices", [{}])[0].get("delta", {})
                if "content" in delta and delta["content"]:
                    parts.append(delta["content"])
                elif "message" in chunk.get("choices", [{}])[0]:
                    parts.append(chunk["choices"][0]["message"].get("content", ""))
            except Exception:
                continue
        return "".join(parts).strip()
    data = resp.json()
    return data["choices"][0]["message"]["content"].strip()


@app.post("/api/ai/edit-command")
async def ai_edit_command(req: AiCommandRequest) -> dict[str, Any]:
    proxy_url = (req.proxy_url or os.getenv("AI_PROXY_URL", "")).strip().rstrip("/")
    api_key = (req.api_key or os.getenv("AI_PROXY_KEY", "")).strip()
    model = (req.model or os.getenv("AI_PROXY_MODEL", "ALL")).strip()

    if not proxy_url:
        proxy_url = "https://api.openai.com/v1"

    if not api_key:
        raise HTTPException(
            status_code=400,
            detail="No AI Proxy key set. Open AI Proxy settings to add your proxy URL and key.",
        )

    endpoint = proxy_url if proxy_url.endswith("/chat/completions") else f"{proxy_url}/chat/completions"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    user_msg = (
        f"Current timeline state:\n{json.dumps(req.timeline_summary)}\n\n"
        f"User instruction: {req.prompt}"
    )
    if req.frames:
        user_content: Any = [{"type": "text", "text": user_msg}] + [
            {"type": "image_url", "image_url": {"url": f}} for f in req.frames[:3]
        ]
    else:
        user_content = user_msg

    payload = {
        "model": model,
        "stream": False,
        "response_format": {"type": "json_object"},
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
    }

    async with httpx.AsyncClient(timeout=40.0) as client:
        resp = await client.post(endpoint, headers=headers, json=payload)
        if resp.status_code == 400 and req.frames:
            text_only_payload = {
                **payload,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_msg},
                ],
            }
            resp = await client.post(endpoint, headers=headers, json=text_only_payload)
        if resp.status_code == 400 and "response_format" in payload:
            fallback_payload = {k: v for k, v in payload.items() if k != "response_format"}
            fallback_payload["messages"] = [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_msg},
            ]
            resp = await client.post(endpoint, headers=headers, json=fallback_payload)
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail=f"AI Proxy error ({resp.status_code}): {resp.text[:250]}",
            )
        content = _extract_content_from_response(resp)
        if content.startswith("```"):
            lines = content.splitlines()
            if len(lines) >= 3:
                content = "\n".join(lines[1:-1]).strip()
        try:
            return json.loads(content)
        except Exception as exc:
            raise HTTPException(status_code=502, detail="AI Proxy returned invalid JSON.") from exc
