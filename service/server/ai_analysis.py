"""
Portfolio Lab AI

Claude-powered helpers for Portfolio Lab:
- extract_holdings_from_image(): read a portfolio screenshot and propose holdings
- generate_portfolio_analysis(): produce a deep, structured portfolio review
"""

import base64
import json
import re
from typing import Any, Dict, List, Optional

from config import ANTHROPIC_API_KEY, ANTHROPIC_MODEL

MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024
ALLOWED_IMAGE_MEDIA_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"}

_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)

LANGUAGE_NAMES = {
    "zh": "Simplified Chinese (简体中文)",
    "en": "English",
    "th": "Thai (ภาษาไทย)",
}

# Adaptive thinking exists on Claude 4.6 and newer. Older models want the legacy
# budget_tokens shape instead, so we simply skip thinking for them rather than
# sending a parameter the API would reject.
_ADAPTIVE_THINKING_PREFIXES = (
    "claude-opus-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-sonnet-5",
    "claude-sonnet-4-6",
    "claude-fable-5",
)


def _thinking_param(model: str) -> Optional[Dict[str, str]]:
    if model.startswith(_ADAPTIVE_THINKING_PREFIXES):
        return {"type": "adaptive"}
    return None


def is_ai_configured() -> bool:
    return bool(ANTHROPIC_API_KEY)


def _require_client():
    if not is_ai_configured():
        raise RuntimeError(
            "Portfolio Lab AI is not configured. Set ANTHROPIC_API_KEY in the server environment."
        )
    try:
        import anthropic
    except ImportError as exc:  # pragma: no cover - dependency guard
        raise RuntimeError(
            "The 'anthropic' package is not installed. Run `pip install -r service/requirements.txt`."
        ) from exc
    return anthropic.Anthropic(api_key=ANTHROPIC_API_KEY)


def _extract_json(text: str) -> Any:
    """Best-effort extraction of a JSON value from a model response."""
    cleaned = (text or "").strip()

    fence_match = _JSON_FENCE_RE.search(cleaned)
    if fence_match:
        cleaned = fence_match.group(1).strip()

    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    obj_start, obj_end = cleaned.find("{"), cleaned.rfind("}")
    arr_start, arr_end = cleaned.find("["), cleaned.rfind("]")

    candidates: List[tuple] = []
    if obj_start != -1 and obj_end > obj_start:
        candidates.append((obj_start, obj_end, cleaned[obj_start:obj_end + 1]))
    if arr_start != -1 and arr_end > arr_start:
        candidates.append((arr_start, arr_end, cleaned[arr_start:arr_end + 1]))
    candidates.sort(key=lambda item: item[0])

    for _, _, snippet in candidates:
        try:
            return json.loads(snippet)
        except json.JSONDecodeError:
            continue

    raise ValueError("Model response did not contain valid JSON")


IMAGE_EXTRACTION_PROMPT = """You are reading a screenshot of a brokerage app, exchange app, or portfolio \
tracker. It may be in any language (English, Chinese, Thai, etc.) and may show a portfolio/holdings \
list, a positions table, or a watchlist.

Extract every distinct holding/position visible into a JSON array. For each item include:
- "symbol": ticker or asset code as shown (uppercase for stock tickers), best guess if partially cropped
- "name": company/asset display name if visible, else null
- "shares": number of shares/units held, numeric, null if not visible
- "avg_cost": average cost per share/unit if visible, numeric, null if not visible
- "current_price": last/current price per share/unit if visible, numeric, null if not visible
- "market_value": total position value if visible, numeric, null if not visible
- "currency": ISO-ish currency code guessed from symbols (e.g. USD, THB, HKD, CNY), default "USD" if unclear
- "market": best guess among "us-stock", "crypto", "a-stock", "other"

Rules:
- Only include rows that look like actual holdings (skip index/market summary rows, ads, navigation chrome).
- If a numeric value has a % sign or is clearly a percentage/return, do not put it in shares/avg_cost/current_price/market_value.
- Respond with ONLY a raw JSON array (no prose, no markdown fences). If nothing readable is found, respond with []."""


def extract_holdings_from_image(image_bytes: bytes, media_type: str) -> List[Dict[str, Any]]:
    if media_type not in ALLOWED_IMAGE_MEDIA_TYPES:
        raise ValueError(f"Unsupported image type: {media_type}")
    if len(image_bytes) > MAX_SCREENSHOT_BYTES:
        raise ValueError("Screenshot is too large (max 8MB)")

    client = _require_client()
    encoded = base64.b64encode(image_bytes).decode("ascii")

    request: Dict[str, Any] = {
        "model": ANTHROPIC_MODEL,
        "max_tokens": 8192,
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": media_type, "data": encoded},
                    },
                    {"type": "text", "text": IMAGE_EXTRACTION_PROMPT},
                ],
            }
        ],
    }
    thinking = _thinking_param(ANTHROPIC_MODEL)
    if thinking:
        request["thinking"] = thinking

    # Streaming keeps a slow vision pass from tripping the request timeout.
    with client.messages.stream(**request) as stream:
        response = stream.get_final_message()

    text = "".join(block.text for block in response.content if getattr(block, "type", None) == "text")
    parsed = _extract_json(text)
    if not isinstance(parsed, list):
        raise ValueError("Expected a JSON array of holdings from the model")

    holdings = []
    for item in parsed:
        if not isinstance(item, dict) or not item.get("symbol"):
            continue
        holdings.append({
            "symbol": str(item.get("symbol")).strip().upper()[:32],
            "name": (str(item["name"]).strip() if item.get("name") else None),
            "shares": _safe_float(item.get("shares")),
            "avg_cost": _safe_float(item.get("avg_cost")),
            "current_price": _safe_float(item.get("current_price")),
            "market_value": _safe_float(item.get("market_value")),
            "currency": (str(item.get("currency")).strip().upper()[:8] if item.get("currency") else "USD"),
            "market": item.get("market") if item.get("market") in {"us-stock", "crypto", "a-stock", "other"} else "us-stock",
        })
    return holdings


def _safe_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


ANALYSIS_SYSTEM_PROMPT = """You are a senior, meticulous, and genuinely caring portfolio advisor writing a \
deep-dive review for a retail investor. You have full risk-disclosure freedom: be direct and specific about \
weaknesses, concentration, and risk, while staying warm, encouraging, and easy to understand for a non-expert. \
Never use unexplained jargon; when you use a technical term, briefly explain it in plain words. Ground every \
claim in the numbers you were given -- do not invent facts about specific companies you're not certain about. \
This is not financial advice and the user understands that; still, be as concretely useful as a thoughtful \
human advisor would be, with specific, actionable next steps.

Respond with ONLY a single raw JSON object (no markdown fences, no prose outside the JSON) matching exactly \
this shape:

{
  "health_score": <int 0-100, overall portfolio health>,
  "risk_level": <"low" | "moderate" | "high" | "very_high">,
  "headline": <string, one punchy sentence capturing the portfolio's current state>,
  "summary": <string, 3-5 sentences, warm but honest overview>,
  "diversification_score": <int 0-100>,
  "diversification_commentary": <string, 2-4 sentences>,
  "concentration_warnings": [<string>, ...],
  "theme_breakdown": [
    {"label": <string, sector/theme/asset-class name inferred from the holdings>, "weight_pct": <number>, "commentary": <string>}
  ],
  "position_notes": [
    {"symbol": <string>, "verdict": <"strong" | "watch" | "caution" | "trim">, "commentary": <string, 1-3 sentences>}
  ],
  "strengths": [<string>, ...],
  "weaknesses": [<string>, ...],
  "recommendations": [
    {"title": <string>, "detail": <string>, "priority": <"high" | "medium" | "low">}
  ],
  "action_plan": [<string, ordered concrete next steps>, ...],
  "closing_note": <string, 2-3 sentences, encouraging and human>
}

Write every string value in {{LANGUAGE}}. theme_breakdown weight_pct values should roughly sum to 100. \
Cover every holding you were given in position_notes."""


def generate_portfolio_analysis(
    holdings: List[Dict[str, Any]],
    metrics: Dict[str, Any],
    language: str = "en",
    user_notes: Optional[str] = None,
) -> Dict[str, Any]:
    if not holdings:
        raise ValueError("No holdings to analyze")

    client = _require_client()
    language_name = LANGUAGE_NAMES.get(language, LANGUAGE_NAMES["en"])
    # Plain replace, not str.format: the prompt contains a literal JSON schema
    # whose braces would be read as format fields.
    system_prompt = ANALYSIS_SYSTEM_PROMPT.replace("{{LANGUAGE}}", language_name)

    user_payload = {
        "portfolio_metrics": metrics,
        "holdings": holdings,
        "investor_notes": (user_notes or "").strip() or None,
    }

    request: Dict[str, Any] = {
        "model": ANTHROPIC_MODEL,
        "max_tokens": 16000,
        "system": system_prompt,
        "messages": [
            {
                "role": "user",
                "content": (
                    "Here is the investor's current portfolio data as JSON. Analyze it deeply and "
                    "respond with the JSON object described in your instructions.\n\n"
                    + json.dumps(user_payload, ensure_ascii=False, indent=2)
                ),
            }
        ],
    }
    thinking = _thinking_param(ANTHROPIC_MODEL)
    if thinking:
        request["thinking"] = thinking

    # A deep review is a long generation; stream it so we never hit the
    # non-streaming request timeout.
    with client.messages.stream(**request) as stream:
        response = stream.get_final_message()

    text = "".join(block.text for block in response.content if getattr(block, "type", None) == "text")
    parsed = _extract_json(text)
    if not isinstance(parsed, dict):
        raise ValueError("Expected a JSON object from the model")
    return parsed
