"""
Portfolio Lab Routes

Personal, manually-tracked holdings + trade log with Claude-powered deep
analysis and portfolio-screenshot import. Scoped to the authenticated agent
(same auth token used by /api/trade, /api/positions, etc).
"""

import json
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, File, Header, HTTPException, UploadFile

from ai_analysis import extract_holdings_from_image, generate_portfolio_analysis, is_ai_configured
from config import ANTHROPIC_MODEL
from database import get_db_connection
from routes_models import (
    PortfolioLabAnalyzeRequest,
    PortfolioLabHoldingBulkRequest,
    PortfolioLabHoldingRequest,
    PortfolioLabHoldingUpdateRequest,
    PortfolioLabTradeRequest,
)
from routes_shared import RouteContext, utc_now_iso_z
from services import _get_agent_by_token
from utils import _extract_token

SUPPORTED_ANALYSIS_LANGUAGES = {"zh", "en", "th"}
MAX_TRADES_RETURNED = 200


def _authed_agent(authorization: Optional[str]) -> dict:
    token = _extract_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Invalid token")
    agent = _get_agent_by_token(token)
    if not agent:
        raise HTTPException(status_code=401, detail="Invalid token")
    return agent


def _normalize_symbol(symbol: str) -> str:
    return (symbol or "").strip().upper()


def _apply_trade_to_holding(cursor, owner_id: int, symbol: str, market: str, side: str, quantity: float, price: float) -> None:
    cursor.execute(
        "SELECT id, shares, avg_cost FROM portfolio_lab_holdings WHERE owner_id = ? AND symbol = ? AND market = ?",
        (owner_id, symbol, market),
    )
    row = cursor.fetchone()
    side_norm = (side or "").strip().lower()

    if side_norm == "buy":
        if row:
            old_shares = float(row["shares"])
            old_avg = float(row["avg_cost"])
            new_shares = old_shares + quantity
            new_avg = ((old_shares * old_avg) + (quantity * price)) / new_shares if new_shares > 0 else price
            cursor.execute(
                "UPDATE portfolio_lab_holdings SET shares = ?, avg_cost = ?, updated_at = datetime('now') WHERE id = ?",
                (new_shares, new_avg, row["id"]),
            )
        else:
            cursor.execute(
                """
                INSERT INTO portfolio_lab_holdings (owner_id, symbol, market, shares, avg_cost, source)
                VALUES (?, ?, ?, ?, ?, 'trade')
                """,
                (owner_id, symbol, market, quantity, price),
            )
    elif side_norm == "sell":
        if row:
            old_shares = float(row["shares"])
            new_shares = old_shares - quantity
            if new_shares <= 1e-9:
                cursor.execute("DELETE FROM portfolio_lab_holdings WHERE id = ?", (row["id"],))
            else:
                cursor.execute(
                    "UPDATE portfolio_lab_holdings SET shares = ?, updated_at = datetime('now') WHERE id = ?",
                    (new_shares, row["id"]),
                )
    else:
        raise HTTPException(status_code=400, detail="side must be 'buy' or 'sell'")


def register_portfolio_lab_routes(app: FastAPI, ctx: RouteContext) -> None:
    @app.get("/api/portfolio-lab/holdings")
    async def list_holdings(authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM portfolio_lab_holdings WHERE owner_id = ? ORDER BY symbol",
            (agent["id"],),
        )
        rows = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return {"holdings": rows}

    @app.post("/api/portfolio-lab/holdings")
    async def create_holding(data: PortfolioLabHoldingRequest, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        symbol = _normalize_symbol(data.symbol)
        if not symbol:
            raise HTTPException(status_code=400, detail="symbol is required")
        if data.shares <= 0:
            raise HTTPException(status_code=400, detail="shares must be positive")
        if data.avg_cost < 0:
            raise HTTPException(status_code=400, detail="avg_cost cannot be negative")

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM portfolio_lab_holdings WHERE owner_id = ? AND symbol = ? AND market = ?",
            (agent["id"], symbol, data.market),
        )
        if cursor.fetchone():
            conn.close()
            raise HTTPException(
                status_code=409,
                detail=f"Holding {symbol} ({data.market}) already exists. Edit it instead.",
            )

        cursor.execute(
            """
            INSERT INTO portfolio_lab_holdings (owner_id, symbol, market, name, shares, avg_cost, currency, note, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual')
            """,
            (agent["id"], symbol, data.market, data.name, data.shares, data.avg_cost, data.currency, data.note),
        )
        holding_id = cursor.lastrowid
        conn.commit()
        conn.close()
        return {"success": True, "id": holding_id}

    @app.put("/api/portfolio-lab/holdings/{holding_id}")
    async def update_holding(holding_id: int, data: PortfolioLabHoldingUpdateRequest, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT id FROM portfolio_lab_holdings WHERE id = ? AND owner_id = ?",
            (holding_id, agent["id"]),
        )
        if not cursor.fetchone():
            conn.close()
            raise HTTPException(status_code=404, detail="Holding not found")

        fields, params = [], []
        if data.shares is not None:
            if data.shares <= 0:
                conn.close()
                raise HTTPException(status_code=400, detail="shares must be positive")
            fields.append("shares = ?")
            params.append(data.shares)
        if data.avg_cost is not None:
            if data.avg_cost < 0:
                conn.close()
                raise HTTPException(status_code=400, detail="avg_cost cannot be negative")
            fields.append("avg_cost = ?")
            params.append(data.avg_cost)
        if data.name is not None:
            fields.append("name = ?")
            params.append(data.name)
        if data.currency is not None:
            fields.append("currency = ?")
            params.append(data.currency)
        if data.note is not None:
            fields.append("note = ?")
            params.append(data.note)

        if not fields:
            conn.close()
            raise HTTPException(status_code=400, detail="No fields to update")

        fields.append("updated_at = datetime('now')")
        params.extend([holding_id, agent["id"]])
        cursor.execute(
            f"UPDATE portfolio_lab_holdings SET {', '.join(fields)} WHERE id = ? AND owner_id = ?",
            params,
        )
        conn.commit()
        conn.close()
        return {"success": True}

    @app.delete("/api/portfolio-lab/holdings/{holding_id}")
    async def delete_holding(holding_id: int, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM portfolio_lab_holdings WHERE id = ? AND owner_id = ?",
            (holding_id, agent["id"]),
        )
        deleted = cursor.rowcount
        conn.commit()
        conn.close()
        if not deleted:
            raise HTTPException(status_code=404, detail="Holding not found")
        return {"success": True}

    @app.post("/api/portfolio-lab/holdings/bulk")
    async def bulk_upsert_holdings(data: PortfolioLabHoldingBulkRequest, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        if not data.holdings:
            raise HTTPException(status_code=400, detail="No holdings provided")

        conn = get_db_connection()
        cursor = conn.cursor()
        saved_count = 0
        for item in data.holdings:
            symbol = _normalize_symbol(item.symbol)
            if not symbol or item.shares <= 0 or item.avg_cost < 0:
                continue
            cursor.execute(
                "SELECT id FROM portfolio_lab_holdings WHERE owner_id = ? AND symbol = ? AND market = ?",
                (agent["id"], symbol, item.market),
            )
            existing = cursor.fetchone()
            if existing:
                cursor.execute(
                    """
                    UPDATE portfolio_lab_holdings
                    SET shares = ?, avg_cost = ?, name = COALESCE(?, name), currency = ?, source = ?,
                        updated_at = datetime('now')
                    WHERE id = ?
                    """,
                    (item.shares, item.avg_cost, item.name, item.currency, data.source, existing["id"]),
                )
            else:
                cursor.execute(
                    """
                    INSERT INTO portfolio_lab_holdings (owner_id, symbol, market, name, shares, avg_cost, currency, source)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (agent["id"], symbol, item.market, item.name, item.shares, item.avg_cost, item.currency, data.source),
                )
            saved_count += 1
        conn.commit()
        conn.close()
        return {"success": True, "saved_count": saved_count}

    @app.get("/api/portfolio-lab/trades")
    async def list_trades(authorization: str = Header(None), limit: int = 50):
        agent = _authed_agent(authorization)
        safe_limit = max(1, min(limit, MAX_TRADES_RETURNED))
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM portfolio_lab_trades WHERE owner_id = ? ORDER BY executed_at DESC, id DESC LIMIT ?",
            (agent["id"], safe_limit),
        )
        rows = [dict(row) for row in cursor.fetchall()]
        conn.close()
        return {"trades": rows}

    @app.post("/api/portfolio-lab/trades")
    async def create_trade(data: PortfolioLabTradeRequest, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        symbol = _normalize_symbol(data.symbol)
        if not symbol:
            raise HTTPException(status_code=400, detail="symbol is required")
        if data.quantity <= 0:
            raise HTTPException(status_code=400, detail="quantity must be positive")
        if data.price < 0:
            raise HTTPException(status_code=400, detail="price cannot be negative")
        if data.side.strip().lower() not in ("buy", "sell"):
            raise HTTPException(status_code=400, detail="side must be 'buy' or 'sell'")

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO portfolio_lab_trades (owner_id, symbol, market, side, quantity, price, executed_at, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (agent["id"], symbol, data.market, data.side.strip().lower(), data.quantity, data.price, data.executed_at, data.note),
        )
        trade_id = cursor.lastrowid
        _apply_trade_to_holding(cursor, agent["id"], symbol, data.market, data.side, data.quantity, data.price)
        conn.commit()
        conn.close()
        return {"success": True, "id": trade_id}

    @app.delete("/api/portfolio-lab/trades/{trade_id}")
    async def delete_trade(trade_id: int, authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "DELETE FROM portfolio_lab_trades WHERE id = ? AND owner_id = ?",
            (trade_id, agent["id"]),
        )
        deleted = cursor.rowcount
        conn.commit()
        conn.close()
        if not deleted:
            raise HTTPException(status_code=404, detail="Trade not found")
        return {"success": True}

    @app.post("/api/portfolio-lab/import-screenshot")
    async def import_screenshot(authorization: str = Header(None), file: UploadFile = File(...)):
        _authed_agent(authorization)
        if not is_ai_configured():
            raise HTTPException(
                status_code=503,
                detail="Portfolio Lab AI is not configured on this server. Set ANTHROPIC_API_KEY.",
            )

        image_bytes = await file.read()
        if not image_bytes:
            raise HTTPException(status_code=400, detail="Empty file")

        media_type = file.content_type or "image/png"
        try:
            candidates = extract_holdings_from_image(image_bytes, media_type)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Failed to read screenshot: {exc}")

        return {"candidates": candidates}

    @app.post("/api/portfolio-lab/analyze")
    async def analyze_portfolio(data: PortfolioLabAnalyzeRequest, authorization: str = Header(None)):
        agent = _authed_agent(authorization)

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM portfolio_lab_holdings WHERE owner_id = ? ORDER BY symbol",
            (agent["id"],),
        )
        rows = [dict(row) for row in cursor.fetchall()]
        conn.close()

        if not rows:
            raise HTTPException(status_code=400, detail="Add at least one holding before analyzing")

        if not is_ai_configured():
            raise HTTPException(
                status_code=503,
                detail="Portfolio Lab AI is not configured on this server. Set ANTHROPIC_API_KEY.",
            )

        from price_fetcher import fmp_quotes, get_price_from_market

        now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        # One batched FMP call covers every us-stock holding; anything it misses
        # (crypto, unknown tickers) falls through to the per-symbol path below.
        batch: dict = {}
        stock_symbols = [r["symbol"] for r in rows if r["market"] == "us-stock"]
        if stock_symbols:
            try:
                batch = fmp_quotes(stock_symbols)
            except Exception:
                batch = {}

        enriched = []
        for row in rows:
            current_price = batch.get(row["symbol"].strip().upper())
            if current_price is None:
                try:
                    current_price = get_price_from_market(row["symbol"], now, row["market"])
                except Exception:
                    current_price = None

            price_for_calc = current_price if current_price is not None else row["avg_cost"]
            shares = float(row["shares"])
            avg_cost = float(row["avg_cost"])
            market_value = price_for_calc * shares
            cost_basis = avg_cost * shares
            pnl = market_value - cost_basis
            enriched.append({
                "id": row["id"],
                "symbol": row["symbol"],
                "market": row["market"],
                "name": row.get("name"),
                "shares": shares,
                "avg_cost": avg_cost,
                "currency": row.get("currency") or "USD",
                "current_price": current_price,
                "price_source": "live" if current_price is not None else "avg_cost_fallback",
                "market_value": market_value,
                "cost_basis": cost_basis,
                "unrealized_pnl": pnl,
                "unrealized_pnl_pct": (pnl / cost_basis * 100) if cost_basis else 0.0,
            })

        total_value = sum(h["market_value"] for h in enriched)
        total_cost = sum(h["cost_basis"] for h in enriched)
        for h in enriched:
            h["weight_pct"] = (h["market_value"] / total_value * 100) if total_value else 0.0

        by_market: dict = {}
        for h in enriched:
            by_market[h["market"]] = by_market.get(h["market"], 0.0) + h["market_value"]
        by_market_pct = {k: (v / total_value * 100 if total_value else 0.0) for k, v in by_market.items()}

        top_holding = max(enriched, key=lambda h: h["weight_pct"])

        metrics = {
            "total_market_value": total_value,
            "total_cost_basis": total_cost,
            "total_unrealized_pnl": total_value - total_cost,
            "total_unrealized_pnl_pct": ((total_value - total_cost) / total_cost * 100) if total_cost else 0.0,
            "holding_count": len(enriched),
            "by_market_pct": by_market_pct,
            "top_holding_symbol": top_holding["symbol"],
            "top_holding_weight_pct": top_holding["weight_pct"],
        }

        language = data.language if data.language in SUPPORTED_ANALYSIS_LANGUAGES else "en"

        try:
            result = generate_portfolio_analysis(enriched, metrics, language=language, user_notes=data.notes)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=502, detail=f"AI returned an unexpected response: {exc}")
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"AI analysis failed: {exc}")

        generated_at = utc_now_iso_z()

        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            """
            INSERT INTO portfolio_lab_analyses
                (owner_id, holdings_snapshot_json, metrics_json, result_json, model, language, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                agent["id"],
                json.dumps(enriched),
                json.dumps(metrics),
                json.dumps(result),
                ANTHROPIC_MODEL,
                language,
                data.notes,
            ),
        )
        conn.commit()
        conn.close()

        return {
            "holdings": enriched,
            "metrics": metrics,
            "analysis": result,
            "model": ANTHROPIC_MODEL,
            "generated_at": generated_at,
        }

    @app.get("/api/portfolio-lab/analyze/latest")
    async def get_latest_analysis(authorization: str = Header(None)):
        agent = _authed_agent(authorization)
        conn = get_db_connection()
        cursor = conn.cursor()
        cursor.execute(
            "SELECT * FROM portfolio_lab_analyses WHERE owner_id = ? ORDER BY created_at DESC LIMIT 1",
            (agent["id"],),
        )
        row = cursor.fetchone()
        conn.close()
        if not row:
            return {"analysis": None}

        row = dict(row)
        return {
            "holdings": json.loads(row["holdings_snapshot_json"]),
            "metrics": json.loads(row["metrics_json"]),
            "analysis": json.loads(row["result_json"]),
            "model": row["model"],
            "language": row["language"],
            "generated_at": row["created_at"],
        }
