// The volume infographic: a port of the shadcn "area chart with glowing dots" (c-chart-16) to
// Jimo's design system. React + Recharts, bundled by esbuild into app/renderer/chart/; no
// Tailwind, the Card / Badge / Chart pieces are plain CSS classes with the same structure.
// Lives in its own window beside Jimo (opened from the volume thermometer).
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

type Point = { t: number; v: number };
type Series = { range: string; unit: string; source: string; points: Point[]; since?: number | null; coverageMin?: number };
type Why = { verdict: string; lines: string[]; ratio24h?: number | null };
type Pulse = { score: number; label: string; components: Record<string, number | null>; why: Why };

const CORE = `http://${location.host || "127.0.0.1:8787"}`;
const RANGES = ["4h", "1d", "1w", "1m", "6m"] as const;

const fmtVol = (v: number) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e7 ? `$${Math.round(v / 1e6)}M` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${Math.round(v / 1e3)}k` : `$${Math.round(v)}`);
const fmtT = (t: number, daily: boolean) => { const d = new Date(t); return daily ? `${d.getDate()}/${d.getMonth() + 1}` : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

async function command(body: unknown) {
  const r = await fetch(`${CORE}/api/command`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

// --- the shadcn pieces, as Jimo classes
const Card = ({ children }: { children: React.ReactNode }) => <div className="card">{children}</div>;
const CardHeader = ({ children }: { children: React.ReactNode }) => <div className="card-header">{children}</div>;
const CardTitle = ({ children }: { children: React.ReactNode }) => <h3 className="card-title">{children}</h3>;
const CardDescription = ({ children }: { children: React.ReactNode }) => <p className="card-desc">{children}</p>;
const CardContent = ({ children }: { children: React.ReactNode }) => <div className="card-content">{children}</div>;
const Badge = ({ children, tone }: { children: React.ReactNode; tone: "up" | "down" | "flat" }) => <span className={`badge ${tone}`}>{children}</span>;

function ChartTooltipContent({ active, payload, daily, unit }: { active?: boolean; payload?: any[]; daily: boolean; unit: string }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as Point;
  return (
    <div className="tip">
      <div className="tip-label">{daily ? new Date(p.t).toLocaleDateString() : new Date(p.t).toLocaleTimeString()}</div>
      <div className="tip-row"><span className="tip-dot" /><span className="muted">{unit}</span><span className="tip-val">{fmtVol(p.v)}</span></div>
    </div>
  );
}

function App() {
  const [range, setRange] = useState<(typeof RANGES)[number]>("1d");
  const [series, setSeries] = useState<Series | null>(null);
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const [loading, setLoading] = useState(false);
  const timer = useRef<number | null>(null);

  const load = async (r = range) => {
    setLoading(true);
    try { const j = await command({ type: "volume", range: r }); if (j.volume) { setSeries(j.volume); setPulse(j.pulse); } }
    finally { setLoading(false); }
  };
  useEffect(() => { load(range); if (timer.current) clearInterval(timer.current); timer.current = window.setInterval(() => load(range), range === "4h" || range === "1d" ? 60000 : 600000); return () => { if (timer.current) clearInterval(timer.current); }; }, [range]);

  const daily = !!series?.unit.includes("day");
  const pts = series?.points || [];
  const stats = useMemo(() => {
    if (pts.length < 2) return null;
    const vals = pts.map(p => p.v); const max = Math.max(...vals), min = Math.min(...vals), avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const chg = vals[0] ? (vals[vals.length - 1] / vals[0] - 1) * 100 : 0;
    return { max, min, avg, chg, last: vals[vals.length - 1] };
  }, [series]);
  const tone: "up" | "down" | "flat" = !stats ? "flat" : stats.chg > 5 ? "up" : stats.chg < -5 ? "down" : "flat";
  const ticks = useMemo(() => (pts.length ? [pts[0].t, pts[Math.floor(pts.length / 2)].t, pts[pts.length - 1].t] : []), [series]);

  return (
    <div className="win">
      <div className="titlebar">
        <span className="brand"><i className="led" />Trench volume · Solana</span>
        <button className="close" title="Close" onClick={() => window.close()}>✕</button>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>
            {stats ? fmtVol(stats.last) : "…"} <span className="unit">{series?.unit || ""}</span>
            {stats && <Badge tone={tone}>{tone === "up" ? "▲" : tone === "down" ? "▼" : "■"} {stats.chg > 0 ? "+" : ""}{stats.chg.toFixed(0)}% vs start</Badge>}
          </CardTitle>
          <CardDescription>{pulse?.why?.verdict ? <b>{pulse.why.verdict}</b> : "reading the trenches…"}{pulse?.why?.lines?.length ? ` · ${pulse.why.lines.slice(0, 2).join(" · ")}` : ""}</CardDescription>
          <div className="ranges">{RANGES.map(r => <button key={r} className={r === range ? "on" : ""} onClick={() => setRange(r)}>{r}</button>)}{loading && <span className="muted small">loading…</span>}</div>
        </CardHeader>
        <CardContent>
          <div className="chart">
            {pts.length < 2 ? (
              <div className="empty">{range === "4h" || range === "1d" ? `collecting samples… ${series?.coverageMin || 0} min so far (Jimo records the trenches every minute while it runs)` : "no data"}</div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={pts} margin={{ top: 18, right: 8, bottom: 0, left: 0 }}>
                  <defs>
                    <linearGradient id="chart16-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#9945FF" stopOpacity={0.4} />
                      <stop offset="60%" stopColor="#5A8FE0" stopOpacity={0.15} />
                      <stop offset="95%" stopColor="#14F195" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="chart16-stroke" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#9945FF" /><stop offset="50%" stopColor="#5A8FE0" /><stop offset="100%" stopColor="#14F195" />
                    </linearGradient>
                    <filter id="chart16-dot-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3" result="blur" /><feComposite in="SourceGraphic" in2="blur" operator="over" /></filter>
                    <filter id="chart16-line-glow" x="-10%" y="-20%" width="120%" height="140%"><feGaussianBlur stdDeviation="6" result="blur" /><feComposite in="SourceGraphic" in2="blur" operator="over" /></filter>
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                  <XAxis dataKey="t" ticks={ticks} tickFormatter={t => fmtT(t, daily)} tickLine={false} axisLine={false} tickMargin={8} stroke="#9a93b3" fontSize={10} />
                  <YAxis tickFormatter={v => fmtVol(v)} tickLine={false} axisLine={false} width={54} stroke="#9a93b3" fontSize={10} />
                  {stats && <ReferenceLine y={stats.avg} stroke="rgba(245,197,66,0.55)" strokeDasharray="3 4" />}
                  <Tooltip cursor={{ stroke: "rgba(255,255,255,0.15)" }} content={<ChartTooltipContent daily={daily} unit={series?.unit || ""} />} />
                  <Area dataKey="v" type="natural" fill="url(#chart16-fill)" stroke="url(#chart16-stroke)" strokeWidth={2} filter="url(#chart16-line-glow)" isAnimationActive={false}
                    dot={pts.length <= 60 ? { r: 3.5, fill: "#14F195", strokeWidth: 2, stroke: "#0d0a1a", filter: "url(#chart16-dot-glow)" } : false}
                    activeDot={{ r: 6, strokeWidth: 3, stroke: "#0d0a1a", fill: "#14F195" }} />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
          {stats && (
            <div className="stats">
              <div><span>now</span><b>{fmtVol(stats.last)}</b></div>
              <div><span>avg</span><b>{fmtVol(stats.avg)}</b></div>
              <div><span>high</span><b>{fmtVol(stats.max)}</b></div>
              <div><span>low</span><b>{fmtVol(stats.min)}</b></div>
            </div>
          )}
          {pulse?.why?.lines?.length ? <ul className="why">{pulse.why.lines.map((l, i) => <li key={i}>{l}</li>)}</ul> : null}
          <div className="source">{series?.unit} · {series?.source}{series?.since ? ` · recording since ${new Date(series.since).toLocaleString()}` : ""}</div>
        </CardContent>
      </Card>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
