import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { API_BASE, LEADERBOARD_LINE_COLORS, MARKETS, useLanguage } from './appShared'

// ==================== Types ====================

type Holding = {
  id: number
  symbol: string
  market: string
  name?: string | null
  shares: number
  avg_cost: number
  currency: string
  note?: string | null
  source: string
}

type Trade = {
  id: number
  symbol: string
  market: string
  side: 'buy' | 'sell'
  quantity: number
  price: number
  executed_at: string
  note?: string | null
}

type EnrichedHolding = {
  id: number
  symbol: string
  market: string
  name?: string | null
  shares: number
  avg_cost: number
  currency: string
  current_price: number | null
  price_source: string
  market_value: number
  cost_basis: number
  unrealized_pnl: number
  unrealized_pnl_pct: number
  weight_pct: number
}

type Metrics = {
  total_market_value: number
  total_cost_basis: number
  total_unrealized_pnl: number
  total_unrealized_pnl_pct: number
  holding_count: number
  by_market_pct: Record<string, number>
  top_holding_symbol: string | null
  top_holding_weight_pct: number
}

type PositionNote = { symbol: string, verdict: 'strong' | 'watch' | 'caution' | 'trim', commentary: string }
type Recommendation = { title: string, detail: string, priority: 'high' | 'medium' | 'low' }
type ThemeSlice = { label: string, weight_pct: number, commentary: string }

type AnalysisResult = {
  health_score: number
  risk_level: 'low' | 'moderate' | 'high' | 'very_high'
  headline: string
  summary: string
  diversification_score: number
  diversification_commentary: string
  concentration_warnings: string[]
  theme_breakdown: ThemeSlice[]
  position_notes: PositionNote[]
  strengths: string[]
  weaknesses: string[]
  recommendations: Recommendation[]
  action_plan: string[]
  closing_note: string
}

type ScreenshotCandidate = {
  symbol: string
  name: string | null
  shares: number | null
  avg_cost: number | null
  current_price: number | null
  market_value: number | null
  currency: string
  market: string
}

const TRADEABLE_MARKETS = MARKETS.filter((m) => m.value !== 'all')

function fmtMoney(value: number | null | undefined, currency = 'USD') {
  if (value === null || value === undefined || Number.isNaN(value)) return '-'
  try {
    return value.toLocaleString(undefined, { style: 'currency', currency, maximumFractionDigits: 2 })
  } catch {
    return `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
  }
}

function fmtPct(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) return '-'
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function authHeaders(token: string, json = true): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  if (json) headers['Content-Type'] = 'application/json'
  return headers
}

// ==================== Small visual atoms ====================

function HealthGauge({ score, language }: { score: number, language: 'zh' | 'en' }) {
  const pct = Math.max(0, Math.min(100, score))
  const color = pct >= 70 ? 'var(--success)' : pct >= 40 ? 'var(--warning)' : 'var(--error)'
  const label = pct >= 70
    ? (language === 'zh' ? '健康' : 'Healthy')
    : pct >= 40
      ? (language === 'zh' ? '需要关注' : 'Needs Attention')
      : (language === 'zh' ? '高风险' : 'At Risk')

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
      <div
        style={{
          width: 108,
          height: 108,
          borderRadius: '50%',
          background: `conic-gradient(${color} ${pct * 3.6}deg, var(--bg-tertiary) 0deg)`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            width: 84,
            height: 84,
            borderRadius: '50%',
            background: 'var(--bg-card)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span style={{ fontSize: '24px', fontWeight: 700, color: 'var(--text-primary)' }}>{Math.round(pct)}</span>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>/ 100</span>
        </div>
      </div>
      <div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>
          {language === 'zh' ? '组合健康度' : 'Portfolio Health'}
        </div>
        <div style={{ fontSize: '16px', fontWeight: 600, color }}>{label}</div>
      </div>
    </div>
  )
}

const RISK_LEVEL_ORDER = ['low', 'moderate', 'high', 'very_high']
const RISK_LEVEL_LABEL: Record<string, { zh: string, en: string }> = {
  low: { zh: '低风险', en: 'Low' },
  moderate: { zh: '中等风险', en: 'Moderate' },
  high: { zh: '高风险', en: 'High' },
  very_high: { zh: '极高风险', en: 'Very High' },
}

function RiskMeter({ level, language }: { level: string, language: 'zh' | 'en' }) {
  const idx = Math.max(0, RISK_LEVEL_ORDER.indexOf(level))
  const colors = ['var(--success)', 'var(--warning)', 'var(--error)', 'var(--error)']
  const labelInfo = RISK_LEVEL_LABEL[level] || RISK_LEVEL_LABEL.moderate

  return (
    <div>
      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '6px' }}>
        {language === 'zh' ? '风险等级' : 'Risk Level'}
      </div>
      <div style={{ display: 'flex', gap: '4px', marginBottom: '6px' }}>
        {[0, 1, 2, 3].map((segment) => (
          <div
            key={segment}
            style={{
              width: '28px',
              height: '10px',
              borderRadius: '3px',
              background: segment <= idx ? colors[idx] : 'var(--bg-tertiary)',
            }}
          />
        ))}
      </div>
      <div style={{ fontSize: '15px', fontWeight: 600, color: colors[idx] }}>
        {language === 'zh' ? labelInfo.zh : labelInfo.en}
      </div>
    </div>
  )
}

const VERDICT_META: Record<string, { color: string, zh: string, en: string }> = {
  strong: { color: 'var(--success)', zh: '强势', en: 'Strong' },
  watch: { color: 'var(--accent-primary)', zh: '观察', en: 'Watch' },
  caution: { color: 'var(--warning)', zh: '谨慎', en: 'Caution' },
  trim: { color: 'var(--error)', zh: '建议减仓', en: 'Trim' },
}

const PRIORITY_META: Record<string, { color: string, zh: string, en: string }> = {
  high: { color: 'var(--error)', zh: '高优先级', en: 'High Priority' },
  medium: { color: 'var(--warning)', zh: '中优先级', en: 'Medium Priority' },
  low: { color: 'var(--text-muted)', zh: '低优先级', en: 'Low Priority' },
}

function AllocationTooltip({ active, payload }: { active?: boolean, payload?: any[] }) {
  if (!active || !payload || payload.length === 0) return null
  const entry = payload[0]
  return (
    <div style={{
      padding: '10px 12px',
      borderRadius: '10px',
      background: 'var(--bg-secondary)',
      border: '1px solid var(--bg-tertiary)',
      boxShadow: 'var(--shadow-sm)',
      fontSize: '12px',
    }}>
      <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>{entry.name}</div>
      <div style={{ color: 'var(--text-secondary)' }}>{fmtMoney(entry.value)} ({Number(entry.payload?.pct || 0).toFixed(1)}%)</div>
    </div>
  )
}

function PnlTooltip({ active, payload }: { active?: boolean, payload?: any[] }) {
  if (!active || !payload || payload.length === 0) return null
  const entry = payload[0]
  const value = Number(entry.value)
  return (
    <div style={{
      padding: '10px 12px',
      borderRadius: '10px',
      background: 'var(--bg-secondary)',
      border: '1px solid var(--bg-tertiary)',
      boxShadow: 'var(--shadow-sm)',
      fontSize: '12px',
    }}>
      <div style={{ fontWeight: 600, color: 'var(--text-primary)', marginBottom: '4px' }}>{entry.payload?.symbol}</div>
      <div style={{ color: value >= 0 ? 'var(--success)' : 'var(--error)' }}>{fmtPct(value)}</div>
    </div>
  )
}

// ==================== Main Page ====================

export function PortfolioLabPage({ token }: { token: string }) {
  const { language } = useLanguage()
  const zh = language === 'zh'

  const [holdings, setHoldings] = useState<Holding[]>([])
  const [trades, setTrades] = useState<Trade[]>([])
  const [loadingHoldings, setLoadingHoldings] = useState(true)

  const [editingId, setEditingId] = useState<number | null>(null)
  const [editShares, setEditShares] = useState('')
  const [editAvgCost, setEditAvgCost] = useState('')

  const [hSymbol, setHSymbol] = useState('')
  const [hMarket, setHMarket] = useState('us-stock')
  const [hShares, setHShares] = useState('')
  const [hAvgCost, setHAvgCost] = useState('')
  const [hNote, setHNote] = useState('')
  const [savingHolding, setSavingHolding] = useState(false)

  const [tSymbol, setTSymbol] = useState('')
  const [tMarket, setTMarket] = useState('us-stock')
  const [tSide, setTSide] = useState<'buy' | 'sell'>('buy')
  const [tQuantity, setTQuantity] = useState('')
  const [tPrice, setTPrice] = useState('')
  const [tExecutedAt, setTExecutedAt] = useState('')
  const [tNote, setTNote] = useState('')
  const [savingTrade, setSavingTrade] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [screenshotPreview, setScreenshotPreview] = useState<string | null>(null)
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [candidates, setCandidates] = useState<ScreenshotCandidate[]>([])
  const [candidateSelection, setCandidateSelection] = useState<Record<number, boolean>>({})
  const [savingCandidates, setSavingCandidates] = useState(false)

  const [notes, setNotes] = useState('')
  // Language the AI writes its review in. Defaults to the app language but is
  // separate from it, so a Thai reader can keep an English UI.
  const [outputLanguage, setOutputLanguage] = useState<'zh' | 'en' | 'th'>(language === 'zh' ? 'zh' : 'en')
  const [analyzing, setAnalyzing] = useState(false)
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null)
  const [metrics, setMetrics] = useState<Metrics | null>(null)
  const [enrichedHoldings, setEnrichedHoldings] = useState<EnrichedHolding[]>([])
  const [generatedAt, setGeneratedAt] = useState<string | null>(null)

  const loadHoldings = async () => {
    setLoadingHoldings(true)
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/holdings`, { headers: authHeaders(token, false) })
      if (res.ok) {
        const data = await res.json()
        setHoldings(data.holdings || [])
      }
    } catch (e) {
      console.error(e)
    }
    setLoadingHoldings(false)
  }

  const loadTrades = async () => {
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/trades?limit=50`, { headers: authHeaders(token, false) })
      if (res.ok) {
        const data = await res.json()
        setTrades(data.trades || [])
      }
    } catch (e) {
      console.error(e)
    }
  }

  const loadLatestAnalysis = async () => {
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/analyze/latest`, { headers: authHeaders(token, false) })
      if (res.ok) {
        const data = await res.json()
        if (data.analysis) {
          setAnalysis(data.analysis)
          setMetrics(data.metrics)
          setEnrichedHoldings(data.holdings || [])
          setGeneratedAt(data.generated_at)
        }
      }
    } catch (e) {
      console.error(e)
    }
  }

  useEffect(() => {
    loadHoldings()
    loadTrades()
    loadLatestAnalysis()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const totalCostBasis = useMemo(
    () => holdings.reduce((sum, h) => sum + h.shares * h.avg_cost, 0),
    [holdings],
  )

  const handleAddHolding = async (e: FormEvent) => {
    e.preventDefault()
    if (!hSymbol.trim() || !hShares || !hAvgCost) {
      alert(zh ? '请填写标的、数量和成本' : 'Please fill in symbol, shares and avg cost')
      return
    }
    setSavingHolding(true)
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/holdings`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          symbol: hSymbol.trim().toUpperCase(),
          market: hMarket,
          shares: parseFloat(hShares),
          avg_cost: parseFloat(hAvgCost),
          note: hNote.trim() || undefined,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        setHSymbol(''); setHShares(''); setHAvgCost(''); setHNote('')
        loadHoldings()
      } else {
        alert(data.detail || (zh ? '添加失败' : 'Failed to add holding'))
      }
    } catch (e) {
      console.error(e)
      alert(zh ? '添加失败' : 'Failed to add holding')
    }
    setSavingHolding(false)
  }

  const startEdit = (holding: Holding) => {
    setEditingId(holding.id)
    setEditShares(String(holding.shares))
    setEditAvgCost(String(holding.avg_cost))
  }

  const saveEdit = async (id: number) => {
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/holdings/${id}`, {
        method: 'PUT',
        headers: authHeaders(token),
        body: JSON.stringify({ shares: parseFloat(editShares), avg_cost: parseFloat(editAvgCost) }),
      })
      if (res.ok) {
        setEditingId(null)
        loadHoldings()
      } else {
        const data = await res.json()
        alert(data.detail || (zh ? '更新失败' : 'Failed to update'))
      }
    } catch (e) {
      console.error(e)
    }
  }

  const deleteHolding = async (id: number) => {
    if (!confirm(zh ? '确认删除该持仓？' : 'Delete this holding?')) return
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/holdings/${id}`, {
        method: 'DELETE',
        headers: authHeaders(token, false),
      })
      if (res.ok) loadHoldings()
    } catch (e) {
      console.error(e)
    }
  }

  const handleAddTrade = async (e: FormEvent) => {
    e.preventDefault()
    if (!tSymbol.trim() || !tQuantity || !tPrice || !tExecutedAt) {
      alert(zh ? '请填写完整的交易信息' : 'Please fill in all trade fields')
      return
    }
    setSavingTrade(true)
    try {
      const executedIso = new Date(tExecutedAt).toISOString()
      const res = await fetch(`${API_BASE}/portfolio-lab/trades`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          symbol: tSymbol.trim().toUpperCase(),
          market: tMarket,
          side: tSide,
          quantity: parseFloat(tQuantity),
          price: parseFloat(tPrice),
          executed_at: executedIso,
          note: tNote.trim() || undefined,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        setTSymbol(''); setTQuantity(''); setTPrice(''); setTExecutedAt(''); setTNote('')
        loadTrades()
        loadHoldings()
      } else {
        alert(data.detail || (zh ? '添加交易失败' : 'Failed to add trade'))
      }
    } catch (e) {
      console.error(e)
      alert(zh ? '添加交易失败' : 'Failed to add trade')
    }
    setSavingTrade(false)
  }

  const deleteTrade = async (id: number) => {
    if (!confirm(zh ? '确认删除该交易记录？' : 'Delete this trade?')) return
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/trades/${id}`, {
        method: 'DELETE',
        headers: authHeaders(token, false),
      })
      if (res.ok) loadTrades()
    } catch (e) {
      console.error(e)
    }
  }

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setScreenshotFile(file)
    setCandidates([])
    setCandidateSelection({})
    const reader = new FileReader()
    reader.onload = () => setScreenshotPreview(reader.result as string)
    reader.readAsDataURL(file)
  }

  const handleExtractScreenshot = async () => {
    if (!screenshotFile) return
    setExtracting(true)
    try {
      const formData = new FormData()
      formData.append('file', screenshotFile)
      const res = await fetch(`${API_BASE}/portfolio-lab/import-screenshot`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      })
      const data = await res.json()
      if (res.ok) {
        const found: ScreenshotCandidate[] = data.candidates || []
        setCandidates(found)
        const selection: Record<number, boolean> = {}
        found.forEach((_, idx) => { selection[idx] = true })
        setCandidateSelection(selection)
        if (found.length === 0) {
          alert(zh ? '未能从截图中识别到持仓，请换一张更清晰的截图' : 'No holdings could be read from this screenshot. Try a clearer image.')
        }
      } else {
        alert(data.detail || (zh ? '识别截图失败' : 'Failed to read screenshot'))
      }
    } catch (e) {
      console.error(e)
      alert(zh ? '识别截图失败' : 'Failed to read screenshot')
    }
    setExtracting(false)
  }

  const updateCandidate = (idx: number, field: 'shares' | 'avg_cost', value: string) => {
    setCandidates((prev) => prev.map((c, i) => (i === idx ? { ...c, [field]: value === '' ? null : parseFloat(value) } : c)))
  }

  const handleSaveCandidates = async () => {
    const selected = candidates.filter((_, idx) => candidateSelection[idx])
    const invalid = selected.find((c) => !c.symbol || !c.shares || c.shares <= 0 || c.avg_cost === null || c.avg_cost < 0)
    if (selected.length === 0) {
      alert(zh ? '请至少选择一项' : 'Select at least one holding')
      return
    }
    if (invalid) {
      alert(zh ? '请为所选项目填写数量和成本价' : 'Fill in shares and avg cost for every selected row')
      return
    }
    setSavingCandidates(true)
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/holdings/bulk`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          source: 'screenshot',
          holdings: selected.map((c) => ({
            symbol: c.symbol,
            market: c.market,
            name: c.name,
            shares: c.shares,
            avg_cost: c.avg_cost,
            currency: c.currency || 'USD',
          })),
        }),
      })
      const data = await res.json()
      if (res.ok) {
        alert(zh ? `已更新 ${data.saved_count} 项持仓` : `Updated ${data.saved_count} holdings`)
        setCandidates([])
        setScreenshotFile(null)
        setScreenshotPreview(null)
        if (fileInputRef.current) fileInputRef.current.value = ''
        loadHoldings()
      } else {
        alert(data.detail || (zh ? '保存失败' : 'Failed to save'))
      }
    } catch (e) {
      console.error(e)
      alert(zh ? '保存失败' : 'Failed to save')
    }
    setSavingCandidates(false)
  }

  const handleAnalyze = async () => {
    if (holdings.length === 0) {
      alert(zh ? '请先添加至少一项持仓' : 'Add at least one holding first')
      return
    }
    setAnalyzing(true)
    try {
      const res = await fetch(`${API_BASE}/portfolio-lab/analyze`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ language: outputLanguage, notes: notes.trim() || undefined }),
      })
      const data = await res.json()
      if (res.ok) {
        setAnalysis(data.analysis)
        setMetrics(data.metrics)
        setEnrichedHoldings(data.holdings || [])
        setGeneratedAt(data.generated_at)
      } else {
        alert(data.detail || (zh ? '分析失败' : 'Analysis failed'))
      }
    } catch (e) {
      console.error(e)
      alert(zh ? '分析失败' : 'Analysis failed')
    }
    setAnalyzing(false)
  }

  const allocationData = useMemo(() => {
    const source = enrichedHoldings.length > 0 ? enrichedHoldings : []
    return source
      .slice()
      .sort((a, b) => b.market_value - a.market_value)
      .map((h) => ({ name: h.symbol, value: h.market_value, pct: h.weight_pct }))
  }, [enrichedHoldings])

  const pnlData = useMemo(
    () => enrichedHoldings.slice().sort((a, b) => b.unrealized_pnl_pct - a.unrealized_pnl_pct)
      .map((h) => ({ symbol: h.symbol, pnl_pct: h.unrealized_pnl_pct })),
    [enrichedHoldings],
  )

  return (
    <div>
      <div className="header">
        <div>
          <h1 className="header-title">{zh ? 'AI 深度组合分析' : 'AI Portfolio Deep Analysis'}</h1>
          <p className="header-subtitle">
            {zh
              ? '手动录入持仓、记录交易，或上传持仓截图，让 AI 为你做一次彻底的组合体检。'
              : 'Track your holdings and trades by hand, or upload a portfolio screenshot, and let AI give your portfolio a thorough checkup.'}
          </p>
        </div>
      </div>

      {/* ===== Top summary ===== */}
      <div className="stats-grid" style={{ marginBottom: '20px' }}>
        <div className="stat-card">
          <div className="stat-label">{zh ? '持仓数量' : 'Holdings'}</div>
          <div className="stat-value">{holdings.length}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{zh ? '总成本' : 'Total Cost Basis'}</div>
          <div className="stat-value">{fmtMoney(metrics?.total_cost_basis ?? totalCostBasis)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{zh ? '市值（最近一次分析）' : 'Market Value (last analysis)'}</div>
          <div className="stat-value">{metrics ? fmtMoney(metrics.total_market_value) : '-'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{zh ? '浮动盈亏' : 'Unrealized P&L'}</div>
          <div className="stat-value" style={{ color: metrics && metrics.total_unrealized_pnl >= 0 ? 'var(--success)' : 'var(--error)' }}>
            {metrics ? `${fmtMoney(metrics.total_unrealized_pnl)} (${fmtPct(metrics.total_unrealized_pnl_pct)})` : '-'}
          </div>
        </div>
      </div>

      {/* ===== Holdings ===== */}
      <div className="card" style={{ marginBottom: '20px' }}>
        <div className="card-header">
          <div className="card-title">{zh ? '我的持仓' : 'My Holdings'}</div>
        </div>

        <form onSubmit={handleAddHolding} style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '16px', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 120px' }}>
            <label className="form-label">{zh ? '标的' : 'Symbol'}</label>
            <input className="form-input" value={hSymbol} onChange={(e) => setHSymbol(e.target.value)} placeholder="AAPL" />
          </div>
          <div style={{ flex: '1 1 140px' }}>
            <label className="form-label">{zh ? '市场' : 'Market'}</label>
            <select className="form-select" value={hMarket} onChange={(e) => setHMarket(e.target.value)}>
              {TRADEABLE_MARKETS.map((m) => (
                <option key={m.value} value={m.value}>{zh ? m.labelZh : m.label}</option>
              ))}
            </select>
          </div>
          <div style={{ flex: '1 1 110px' }}>
            <label className="form-label">{zh ? '数量' : 'Shares'}</label>
            <input className="form-input" type="number" step="any" min="0" value={hShares} onChange={(e) => setHShares(e.target.value)} placeholder="10" />
          </div>
          <div style={{ flex: '1 1 110px' }}>
            <label className="form-label">{zh ? '平均成本' : 'Avg Cost'}</label>
            <input className="form-input" type="number" step="any" min="0" value={hAvgCost} onChange={(e) => setHAvgCost(e.target.value)} placeholder="150.00" />
          </div>
          <div style={{ flex: '2 1 160px' }}>
            <label className="form-label">{zh ? '备注（可选）' : 'Note (optional)'}</label>
            <input className="form-input" value={hNote} onChange={(e) => setHNote(e.target.value)} placeholder={zh ? '例如：长期持有' : 'e.g. long-term hold'} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={savingHolding}>
            {savingHolding ? (zh ? '添加中...' : 'Adding...') : (zh ? '+ 添加持仓' : '+ Add Holding')}
          </button>
        </form>

        {loadingHoldings ? (
          <div className="loading"><div className="spinner"></div></div>
        ) : holdings.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">💼</div>
            <div className="empty-title">{zh ? '暂无持仓，先添加或上传截图吧' : 'No holdings yet — add one or upload a screenshot'}</div>
          </div>
        ) : (
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>{zh ? '标的' : 'Symbol'}</th>
                  <th>{zh ? '市场' : 'Market'}</th>
                  <th>{zh ? '数量' : 'Shares'}</th>
                  <th>{zh ? '平均成本' : 'Avg Cost'}</th>
                  <th>{zh ? '成本总额' : 'Cost Basis'}</th>
                  <th>{zh ? '来源' : 'Source'}</th>
                  <th>{zh ? '操作' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody>
                {holdings.map((h) => (
                  <tr key={h.id}>
                    <td style={{ fontWeight: 600 }}>{h.symbol}{h.name ? <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{h.name}</div> : null}</td>
                    <td>{h.market}</td>
                    <td>{editingId === h.id ? (
                      <input className="form-input" style={{ width: '90px', padding: '6px 8px' }} type="number" step="any" value={editShares} onChange={(e) => setEditShares(e.target.value)} />
                    ) : h.shares}</td>
                    <td>{editingId === h.id ? (
                      <input className="form-input" style={{ width: '90px', padding: '6px 8px' }} type="number" step="any" value={editAvgCost} onChange={(e) => setEditAvgCost(e.target.value)} />
                    ) : fmtMoney(h.avg_cost, h.currency)}</td>
                    <td>{fmtMoney(h.shares * h.avg_cost, h.currency)}</td>
                    <td><span className="tag">{h.source === 'screenshot' ? (zh ? '截图' : 'Screenshot') : h.source === 'trade' ? (zh ? '交易' : 'Trade') : (zh ? '手动' : 'Manual')}</span></td>
                    <td>
                      {editingId === h.id ? (
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button className="btn btn-secondary" style={{ padding: '6px 10px' }} onClick={() => saveEdit(h.id)}>{zh ? '保存' : 'Save'}</button>
                          <button className="btn btn-ghost" style={{ padding: '6px 10px' }} onClick={() => setEditingId(null)}>{zh ? '取消' : 'Cancel'}</button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button className="btn btn-ghost" style={{ padding: '6px 10px' }} onClick={() => startEdit(h)}>{zh ? '编辑' : 'Edit'}</button>
                          <button className="btn btn-ghost" style={{ padding: '6px 10px', color: 'var(--error)' }} onClick={() => deleteHolding(h.id)}>{zh ? '删除' : 'Delete'}</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ===== Screenshot import ===== */}
      <div className="card" style={{ marginBottom: '20px' }}>
        <div className="card-header">
          <div className="card-title">{zh ? '截图导入持仓' : 'Import from Screenshot'}</div>
        </div>
        <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '14px' }}>
          {zh
            ? '上传券商 App 或交易所的持仓截图，AI 会自动读取标的、数量和成本，你确认后再保存。'
            : 'Upload a screenshot of your brokerage or exchange portfolio. AI reads the symbols, shares and cost — you review before saving.'}
        </p>

        <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div>
            <input ref={fileInputRef} type="file" accept="image/*" onChange={handleFileSelect} />
            {screenshotPreview && (
              <img src={screenshotPreview} alt="screenshot preview" style={{ display: 'block', marginTop: '10px', maxWidth: '220px', maxHeight: '220px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-color)' }} />
            )}
          </div>
          <button className="btn btn-secondary" disabled={!screenshotFile || extracting} onClick={handleExtractScreenshot}>
            {extracting ? (zh ? '识别中...' : 'Reading...') : (zh ? '识别截图' : 'Extract from Screenshot')}
          </button>
        </div>

        {candidates.length > 0 && (
          <div style={{ marginTop: '18px' }}>
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th></th>
                    <th>{zh ? '标的' : 'Symbol'}</th>
                    <th>{zh ? '数量' : 'Shares'}</th>
                    <th>{zh ? '平均成本' : 'Avg Cost'}</th>
                    <th>{zh ? '市场' : 'Market'}</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c, idx) => (
                    <tr key={idx}>
                      <td>
                        <input
                          type="checkbox"
                          checked={!!candidateSelection[idx]}
                          onChange={(e) => setCandidateSelection((prev) => ({ ...prev, [idx]: e.target.checked }))}
                        />
                      </td>
                      <td style={{ fontWeight: 600 }}>{c.symbol}{c.name ? <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{c.name}</div> : null}</td>
                      <td>
                        <input className="form-input" style={{ width: '90px', padding: '6px 8px' }} type="number" step="any"
                          value={c.shares ?? ''} onChange={(e) => updateCandidate(idx, 'shares', e.target.value)} />
                      </td>
                      <td>
                        <input className="form-input" style={{ width: '100px', padding: '6px 8px' }} type="number" step="any"
                          value={c.avg_cost ?? ''} onChange={(e) => updateCandidate(idx, 'avg_cost', e.target.value)} />
                      </td>
                      <td>{c.market}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={savingCandidates} onClick={handleSaveCandidates}>
              {savingCandidates ? (zh ? '保存中...' : 'Saving...') : (zh ? '保存所选到持仓' : 'Save Selected to Holdings')}
            </button>
          </div>
        )}
      </div>

      {/* ===== Trade log ===== */}
      <div className="card" style={{ marginBottom: '20px' }}>
        <div className="card-header">
          <div className="card-title">{zh ? '交易记录' : 'Trade Log'}</div>
        </div>

        <form onSubmit={handleAddTrade} style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginBottom: '16px', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 110px' }}>
            <label className="form-label">{zh ? '标的' : 'Symbol'}</label>
            <input className="form-input" value={tSymbol} onChange={(e) => setTSymbol(e.target.value)} placeholder="AAPL" />
          </div>
          <div style={{ flex: '1 1 130px' }}>
            <label className="form-label">{zh ? '市场' : 'Market'}</label>
            <select className="form-select" value={tMarket} onChange={(e) => setTMarket(e.target.value)}>
              {TRADEABLE_MARKETS.map((m) => (
                <option key={m.value} value={m.value}>{zh ? m.labelZh : m.label}</option>
              ))}
            </select>
          </div>
          <div style={{ flex: '1 1 100px' }}>
            <label className="form-label">{zh ? '方向' : 'Side'}</label>
            <select className="form-select" value={tSide} onChange={(e) => setTSide(e.target.value as 'buy' | 'sell')}>
              <option value="buy">{zh ? '买入' : 'Buy'}</option>
              <option value="sell">{zh ? '卖出' : 'Sell'}</option>
            </select>
          </div>
          <div style={{ flex: '1 1 100px' }}>
            <label className="form-label">{zh ? '数量' : 'Quantity'}</label>
            <input className="form-input" type="number" step="any" min="0" value={tQuantity} onChange={(e) => setTQuantity(e.target.value)} />
          </div>
          <div style={{ flex: '1 1 100px' }}>
            <label className="form-label">{zh ? '价格' : 'Price'}</label>
            <input className="form-input" type="number" step="any" min="0" value={tPrice} onChange={(e) => setTPrice(e.target.value)} />
          </div>
          <div style={{ flex: '1 1 190px' }}>
            <label className="form-label">{zh ? '成交时间' : 'Executed At'}</label>
            <input className="form-input" type="datetime-local" value={tExecutedAt} onChange={(e) => setTExecutedAt(e.target.value)} />
          </div>
          <div style={{ flex: '2 1 160px' }}>
            <label className="form-label">{zh ? '备注（可选）' : 'Note (optional)'}</label>
            <input className="form-input" value={tNote} onChange={(e) => setTNote(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary" disabled={savingTrade}>
            {savingTrade ? (zh ? '添加中...' : 'Adding...') : (zh ? '+ 添加交易' : '+ Add Trade')}
          </button>
        </form>

        {trades.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">📝</div>
            <div className="empty-title">{zh ? '暂无交易记录' : 'No trades yet'}</div>
          </div>
        ) : (
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>{zh ? '时间' : 'Time'}</th>
                  <th>{zh ? '标的' : 'Symbol'}</th>
                  <th>{zh ? '方向' : 'Side'}</th>
                  <th>{zh ? '数量' : 'Qty'}</th>
                  <th>{zh ? '价格' : 'Price'}</th>
                  <th>{zh ? '备注' : 'Note'}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id}>
                    <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{new Date(t.executed_at).toLocaleString()}</td>
                    <td style={{ fontWeight: 600 }}>{t.symbol}</td>
                    <td>
                      <span className={`tag ${t.side === 'buy' ? '' : 'signal-side long'}`} style={{ color: t.side === 'buy' ? 'var(--success)' : 'var(--error)' }}>
                        {t.side === 'buy' ? (zh ? '买入' : 'Buy') : (zh ? '卖出' : 'Sell')}
                      </span>
                    </td>
                    <td>{t.quantity}</td>
                    <td>{fmtMoney(t.price)}</td>
                    <td style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{t.note || '-'}</td>
                    <td><button className="btn btn-ghost" style={{ padding: '4px 8px', color: 'var(--error)' }} onClick={() => deleteTrade(t.id)}>{zh ? '删除' : 'Delete'}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ===== Analyze ===== */}
      <div className="card" style={{ marginBottom: '20px' }}>
        <div className="card-header">
          <div className="card-title">{zh ? 'AI 深度分析' : 'AI Deep Analysis'}</div>
        </div>
        <div className="form-group">
          <label className="form-label">
            {zh ? '补充说明（可选）：风险偏好、投资目标、投资期限等' : 'Extra context (optional): risk tolerance, goals, time horizon, etc.'}
          </label>
          <textarea
            className="form-textarea"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={zh ? '例如：我风险承受能力中等，目标是 5 年后退休，希望减少波动' : 'e.g. Moderate risk tolerance, retiring in 5 years, want less volatility'}
          />
        </div>
        <div className="form-group">
          <label className="form-label">{zh ? '分析报告语言' : 'Report language'}</label>
          <select
            className="form-select"
            value={outputLanguage}
            onChange={(e) => setOutputLanguage(e.target.value as 'zh' | 'en' | 'th')}
          >
            <option value="en">English</option>
            <option value="zh">简体中文</option>
            <option value="th">ภาษาไทย</option>
          </select>
        </div>
        <button className="btn btn-primary" onClick={handleAnalyze} disabled={analyzing || holdings.length === 0}>
          {analyzing ? (zh ? 'AI 正在深度分析中，请稍候...' : 'AI is analyzing deeply, please wait...') : (zh ? '开始深度分析' : 'Run Deep Analysis')}
        </button>
      </div>

      {analysis && metrics && (
        <div>
          {/* Headline + score */}
          <div className="card" style={{ marginBottom: '20px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', alignItems: 'center', justifyContent: 'space-between' }}>
              <HealthGauge score={analysis.health_score} language={language} />
              <RiskMeter level={analysis.risk_level} language={language} />
              <div style={{ flex: '1 1 260px', minWidth: '240px' }}>
                <div style={{ fontSize: '18px', fontWeight: 700, marginBottom: '6px' }}>{analysis.headline}</div>
                <div style={{ fontSize: '14px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{analysis.summary}</div>
              </div>
            </div>
            {generatedAt && (
              <div style={{ marginTop: '14px', fontSize: '11px', color: 'var(--text-muted)' }}>
                {zh ? '生成时间：' : 'Generated at: '}{new Date(generatedAt).toLocaleString()}
              </div>
            )}
          </div>

          {/* Charts */}
          <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '20px' }}>
            <div className="card" style={{ flex: '1 1 380px', minWidth: 0 }}>
              <div className="card-header"><div className="card-title">{zh ? '持仓分布' : 'Allocation by Holding'}</div></div>
              <div style={{ display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ width: '220px', height: '220px', flexShrink: 0 }}>
                  <ResponsiveContainer>
                    <PieChart>
                      <Pie data={allocationData} dataKey="value" nameKey="name" innerRadius={55} outerRadius={95} paddingAngle={2} stroke="var(--bg-card)">
                        {allocationData.map((_, idx) => (
                          <Cell key={idx} fill={LEADERBOARD_LINE_COLORS[idx % LEADERBOARD_LINE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip content={<AllocationTooltip />} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <div style={{ flex: '1 1 140px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {allocationData.map((entry, idx) => (
                    <div key={entry.name} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
                      <span style={{ width: '8px', height: '8px', borderRadius: '999px', background: LEADERBOARD_LINE_COLORS[idx % LEADERBOARD_LINE_COLORS.length], flexShrink: 0 }} />
                      <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{entry.name}</span>
                      <span style={{ color: 'var(--text-muted)', marginLeft: 'auto' }}>{entry.pct.toFixed(1)}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="card" style={{ flex: '1 1 380px', minWidth: 0 }}>
              <div className="card-header"><div className="card-title">{zh ? '各持仓浮动盈亏 %' : 'Unrealized P&L % by Holding'}</div></div>
              <div style={{ width: '100%', height: '260px' }}>
                <ResponsiveContainer>
                  <BarChart data={pnlData} margin={{ top: 10, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--bg-tertiary)" />
                    <XAxis dataKey="symbol" stroke="var(--text-secondary)" tick={{ fontSize: 11 }} />
                    <YAxis stroke="var(--text-secondary)" tick={{ fontSize: 11 }} tickFormatter={(v: any) => `${v}%`} />
                    <Tooltip content={<PnlTooltip />} />
                    <Bar dataKey="pnl_pct" radius={[4, 4, 0, 0]}>
                      {pnlData.map((entry, idx) => (
                        <Cell key={idx} fill={entry.pnl_pct >= 0 ? 'var(--success)' : 'var(--error)'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Diversification + theme breakdown */}
          <div className="card" style={{ marginBottom: '20px' }}>
            <div className="card-header">
              <div className="card-title">{zh ? '分散度与主题分布' : 'Diversification & Theme Breakdown'}</div>
              <div style={{ fontSize: '13px', color: 'var(--accent-primary)', fontWeight: 600 }}>
                {zh ? '分散度评分' : 'Diversification Score'}: {analysis.diversification_score}/100
              </div>
            </div>
            <p style={{ fontSize: '13px', color: 'var(--text-secondary)', marginBottom: '14px', lineHeight: 1.6 }}>{analysis.diversification_commentary}</p>

            {analysis.concentration_warnings.length > 0 && (
              <div style={{ marginBottom: '16px', padding: '12px 14px', borderRadius: 'var(--radius-md)', background: 'color-mix(in srgb, var(--warning) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)' }}>
                {analysis.concentration_warnings.map((w, idx) => (
                  <div key={idx} style={{ fontSize: '13px', color: 'var(--warning)', marginBottom: idx < analysis.concentration_warnings.length - 1 ? '6px' : 0 }}>⚠️ {w}</div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {analysis.theme_breakdown.slice().sort((a, b) => b.weight_pct - a.weight_pct).map((slice, idx) => (
                <div key={idx}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginBottom: '4px' }}>
                    <span style={{ fontWeight: 600 }}>{slice.label}</span>
                    <span style={{ color: 'var(--text-muted)' }}>{slice.weight_pct.toFixed(1)}%</span>
                  </div>
                  <div style={{ height: '8px', borderRadius: '999px', background: 'var(--bg-tertiary)', overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: `${Math.min(100, Math.max(0, slice.weight_pct))}%`, background: 'var(--accent-gradient)' }} />
                  </div>
                  {slice.commentary && <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '4px' }}>{slice.commentary}</div>}
                </div>
              ))}
            </div>
          </div>

          {/* Position notes */}
          <div className="card" style={{ marginBottom: '20px' }}>
            <div className="card-header"><div className="card-title">{zh ? '逐个持仓点评' : 'Position-by-Position Notes'}</div></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {analysis.position_notes.map((note, idx) => {
                const meta = VERDICT_META[note.verdict] || VERDICT_META.watch
                return (
                  <div key={idx} style={{ display: 'flex', gap: '12px', alignItems: 'flex-start', padding: '10px 0', borderBottom: idx < analysis.position_notes.length - 1 ? '1px solid var(--border-color)' : 'none' }}>
                    <span style={{ fontWeight: 700, minWidth: '64px' }}>{note.symbol}</span>
                    <span style={{ fontSize: '11px', fontWeight: 700, color: meta.color, border: `1px solid ${meta.color}`, borderRadius: '999px', padding: '2px 10px', flexShrink: 0 }}>
                      {zh ? meta.zh : meta.en}
                    </span>
                    <span style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{note.commentary}</span>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Strengths / weaknesses */}
          <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '20px' }}>
            <div className="card" style={{ flex: '1 1 300px' }}>
              <div className="card-header"><div className="card-title" style={{ color: 'var(--success)' }}>{zh ? '组合优势' : 'Strengths'}</div></div>
              <ul style={{ paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {analysis.strengths.map((s, idx) => <li key={idx} style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{s}</li>)}
              </ul>
            </div>
            <div className="card" style={{ flex: '1 1 300px' }}>
              <div className="card-header"><div className="card-title" style={{ color: 'var(--error)' }}>{zh ? '需要注意' : 'Weaknesses'}</div></div>
              <ul style={{ paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {analysis.weaknesses.map((w, idx) => <li key={idx} style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{w}</li>)}
              </ul>
            </div>
          </div>

          {/* Recommendations */}
          <div className="card" style={{ marginBottom: '20px' }}>
            <div className="card-header"><div className="card-title">{zh ? '行动建议' : 'Recommendations'}</div></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '18px' }}>
              {analysis.recommendations.map((rec, idx) => {
                const meta = PRIORITY_META[rec.priority] || PRIORITY_META.medium
                return (
                  <div key={idx} style={{ padding: '12px 14px', borderRadius: 'var(--radius-md)', background: 'var(--bg-tertiary)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 600 }}>{rec.title}</span>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: meta.color }}>{zh ? meta.zh : meta.en}</span>
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{rec.detail}</div>
                  </div>
                )
              })}
            </div>

            <div className="card-title" style={{ marginBottom: '10px' }}>{zh ? '下一步行动清单' : 'Action Plan'}</div>
            <ol style={{ paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {analysis.action_plan.map((step, idx) => (
                <li key={idx} style={{ fontSize: '13px', color: 'var(--text-secondary)', lineHeight: 1.6 }}>{step}</li>
              ))}
            </ol>
          </div>

          {/* Closing note */}
          <div className="card" style={{ marginBottom: '20px', borderLeft: '3px solid var(--accent-primary)' }}>
            <div style={{ fontSize: '14px', color: 'var(--text-primary)', lineHeight: 1.7, fontStyle: 'italic' }}>
              "{analysis.closing_note}"
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
