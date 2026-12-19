"use client";
// Graphiques SVG légers pour la page de monitoring (aucune librairie externe).
// Palette : mode sombre validé (bleu #338ced / orange #e76624 sur #191919).
import React, { useEffect, useMemo, useRef, useState } from "react";

export const C = {
  page: "#0b0b0b",
  surface: "#191919",
  ink: "#efefef",
  ink2: "#9c9c9c",
  grid: "#303030",
  axis: "#474747",
  border: "rgba(255,255,255,0.10)",
  s1: "#338ced",
  s2: "#e76624",
  empty: "#232323",
};

// Rampe séquentielle bleue (sombre → clair = peu → beaucoup)
const RAMP = ["#0f4a96", "#1757ac", "#1b64be", "#2370cd", "#338ced", "#519ced", "#6aabf1", "#84b9f3", "#9dc8f7"];

export function rampColor(v: number, max: number) {
  if (max <= 0 || v <= 0) return C.empty;
  const i = Math.min(RAMP.length - 1, Math.floor((v / max) * (RAMP.length - 1) + 0.0001));
  return RAMP[i];
}

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Graduations rondes : pas de 1, 2 ou 5 × 10^n (entiers pour des comptages), ~4 intervalles
export function niceTicks(raw: number, integer = true) {
  const target = Math.max(raw, integer ? 1 : 0.0001) / 4;
  const p = 10 ** Math.floor(Math.log10(target));
  let step = [1, 2, 5, 10].map((m) => m * p).find((st) => st >= target) ?? 10 * p;
  if (integer) step = Math.max(1, Math.round(step));
  const max = Math.max(step, Math.ceil(raw / step) * step);
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(v);
  return { max, ticks };
}

export function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export function fmtNum(n: number) {
  if (!Number.isFinite(n)) return "–";
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")} M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)} k`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, "")} k`;
  return String(Math.round(n * 10) / 10);
}

export const fmtFull = (n: number) => new Intl.NumberFormat("fr-FR").format(Math.round(n));

export interface Series {
  key: string;
  label: string;
  color: string;
}

type Row = { t: string } & Record<string, number | string>;

const M = { l: 44, r: 12, t: 10, b: 26 };

function Tooltip({ x, y, width, title, rows }: { x: number; y: number; width: number; title: string; rows: { label: string; value: string; color?: string }[] }) {
  const left = Math.min(Math.max(x + 12, 0), Math.max(0, width - 200));
  return (
    <div
      role="status"
      className="pointer-events-none absolute z-10 rounded-md px-3 py-2 text-xs shadow-lg"
      style={{ left, top: y, background: "#0b0b0b", border: `1px solid ${C.border}`, color: C.ink, minWidth: 150 }}
    >
      <div style={{ color: C.ink2 }} className="mb-1">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2 leading-5">
          {r.color && <span style={{ width: 12, height: 2, background: r.color, display: "inline-block" }} />}
          <span className="font-semibold tabular-nums">{r.value}</span>
          <span style={{ color: C.ink2 }}>{r.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Legend({ series, shape = "rect" }: { series: Series[]; shape?: "rect" | "line" }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-4 text-xs" style={{ color: C.ink2 }}>
      {series.map((s) => (
        <span key={s.key} className="flex items-center gap-1.5">
          <span
            style={{
              display: "inline-block",
              width: shape === "rect" ? 10 : 14,
              height: shape === "rect" ? 10 : 2,
              borderRadius: shape === "rect" ? 2 : 0,
              background: s.color,
            }}
          />
          {s.label}
        </span>
      ))}
    </div>
  );
}

function xTickIdx(n: number, target = 6) {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const step = Math.max(1, Math.round((n - 1) / (target - 1)));
  const out: number[] = [];
  for (let i = 0; i < n; i += step) out.push(i);
  return out;
}

function YAxis({ max, ticks, plotW, plotH, unit = "" }: { max: number; ticks: number[]; plotW: number; plotH: number; unit?: string }) {
  return (
    <g>
      {ticks.map((v, i) => {
        const y = M.t + plotH - (v / max) * plotH;
        return (
          <g key={i}>
            <line x1={M.l} x2={M.l + plotW} y1={y} y2={y} stroke={i === 0 ? C.axis : C.grid} strokeWidth={1} />
            <text x={M.l - 6} y={y + 3} textAnchor="end" fontSize={10} fill={C.ink2} style={{ fontVariantNumeric: "tabular-nums" }}>
              {fmtNum(v)}{unit}
            </text>
          </g>
        );
      })}
    </g>
  );
}

// ── Barres empilées (requêtes par créneau) ──
export function StackedBars({
  data,
  series,
  height = 220,
  formatX,
  formatTip,
  unit = "",
}: {
  data: Row[];
  series: Series[];
  height?: number;
  formatX: (t: string) => string;
  formatTip: (t: string) => string;
  unit?: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = data.length;
  const plotW = Math.max(0, width - M.l - M.r);
  const plotH = height - M.t - M.b;
  const totals = useMemo(() => data.map((d) => series.reduce((s, se) => s + (Number(d[se.key]) || 0), 0)), [data, series]);
  const { max, ticks } = niceTicks(Math.max(0, ...totals));
  const bw = n ? plotW / n : 0;
  const gap = bw > 6 ? 2 : bw > 3 ? 1 : 0;
  const barW = Math.min(40, Math.max(1, bw - gap)); // barres fines même avec peu de créneaux
  const inset = (bw - barW) / 2;
  const radius = barW >= 8 ? 4 : barW >= 4 ? 2 : 0;

  const onKey = (e: React.KeyboardEvent) => {
    if (!n) return;
    if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n) - 1));
    if (e.key === "Escape") setHover(null);
  };

  return (
    <div ref={ref} className="relative w-full" onMouseLeave={() => setHover(null)}>
      {n === 0 && (
        <div className="flex items-center justify-center text-xs" style={{ height, color: C.ink2 }}>
          Pas encore de données
        </div>
      )}
      {width > 0 && n > 0 && (
        <svg width={width} height={height} tabIndex={0} onKeyDown={onKey} onBlur={() => setHover(null)} aria-label="Graphique en barres" style={{ outline: "none" }}>
          <YAxis max={max} ticks={ticks} plotW={plotW} plotH={plotH} unit={unit} />
          {data.map((d, i) => {
            const x = M.l + i * bw + inset;
            let y0 = M.t + plotH;
            const segs = series.map((se, si) => {
              const v = Number(d[se.key]) || 0;
              const h = (v / max) * plotH;
              y0 -= h;
              const isTop = si === series.length - 1 || series.slice(si + 1).every((s2) => !(Number(d[s2.key]) > 0));
              if (h <= 0) return null;
              const r = isTop ? Math.min(radius, h) : 0;
              const yTop = y0;
              const path = r
                ? `M${x},${yTop + h} V${yTop + r} Q${x},${yTop} ${x + r},${yTop} H${x + barW - r} Q${x + barW},${yTop} ${x + barW},${yTop + r} V${yTop + h} Z`
                : `M${x},${yTop + h} V${yTop} H${x + barW} V${yTop + h} Z`;
              return <path key={se.key} d={path} fill={se.color} stroke={gap ? C.surface : "none"} strokeWidth={gap ? 1 : 0} opacity={hover === null || hover === i ? 1 : 0.55} />;
            });
            return (
              <g key={d.t}>
                {hover === i && <rect x={M.l + i * bw} y={M.t} width={bw} height={plotH} fill="rgba(255,255,255,0.06)" />}
                {segs}
                <rect x={M.l + i * bw} y={M.t} width={Math.max(bw, 1)} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            );
          })}
          {xTickIdx(n).map((i) => (
            <text key={i} x={M.l + i * bw + bw / 2} y={height - 8} fontSize={10} fill={C.ink2} textAnchor="middle">
              {formatX(data[i].t)}
            </text>
          ))}
        </svg>
      )}
      {hover !== null && data[hover] && (
        <Tooltip
          x={M.l + hover * bw + bw / 2}
          y={8}
          width={width}
          title={formatTip(data[hover].t)}
          rows={[
            { label: "au total", value: fmtFull(totals[hover]) },
            ...series.slice().reverse().map((s) => ({ label: s.label, value: fmtFull(Number(data[hover][s.key]) || 0), color: s.color })),
          ]}
        />
      )}
    </div>
  );
}

// ── Courbes (connexions simultanées, CPU) ──
export function Lines({
  data,
  series,
  height = 200,
  formatX,
  formatTip,
  unit = "",
  fixedMax,
}: {
  data: Row[];
  series: Series[];
  height?: number;
  formatX: (t: string) => string;
  formatTip: (t: string) => string;
  unit?: string;
  fixedMax?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = data.length;
  const labelW = 70; // place pour les étiquettes en bout de courbe
  const plotW = Math.max(0, width - M.l - M.r - labelW);
  const plotH = height - M.t - M.b;
  const rawMax = Math.max(0, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0)));
  const { max, ticks } = fixedMax ? { max: fixedMax, ticks: [0, 0.25, 0.5, 0.75, 1].map((f) => f * fixedMax) } : niceTicks(rawMax, unit === "");
  const xAt = (i: number) => M.l + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yAt = (v: number) => M.t + plotH - (Math.min(v, max) / max) * plotH;

  // Étiquettes directes en bout de courbe, écartées si elles se chevauchent
  const ends = series
    .map((s) => ({ s, y: yAt(Number(data[n - 1]?.[s.key]) || 0) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect();
    const rel = (e.clientX - rect.left) / Math.max(1, rect.width);
    setHover(Math.round(rel * (n - 1)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!n) return;
    if (e.key === "ArrowRight") setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? n) - 1));
    if (e.key === "Escape") setHover(null);
  };

  return (
    <div ref={ref} className="relative w-full" onMouseLeave={() => setHover(null)}>
      {width > 0 && n > 0 && (
        <svg width={width} height={height} tabIndex={0} onKeyDown={onKey} onBlur={() => setHover(null)} aria-label="Graphique en courbes" style={{ outline: "none" }}>
          <YAxis max={max} ticks={ticks} plotW={plotW} plotH={plotH} unit={unit} />
          {series.map((s) => (
            <polyline
              key={s.key}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              points={data.map((d, i) => `${xAt(i)},${yAt(Number(d[s.key]) || 0)}`).join(" ")}
            />
          ))}
          {series.length > 1 &&
            ends.map(({ s, y }) => (
              <text key={s.key} x={M.l + plotW + 8} y={y + 3} fontSize={11} fill={C.ink}>
                {s.label}
              </text>
            ))}
          {hover !== null && data[hover] && (
            <g>
              <line x1={xAt(hover)} x2={xAt(hover)} y1={M.t} y2={M.t + plotH} stroke={C.ink2} strokeWidth={1} />
              {series.map((s) => (
                <circle key={s.key} cx={xAt(hover)} cy={yAt(Number(data[hover][s.key]) || 0)} r={4} fill={s.color} stroke={C.surface} strokeWidth={2} />
              ))}
            </g>
          )}
          {xTickIdx(n).map((i) => (
            <text key={i} x={xAt(i)} y={height - 8} fontSize={10} fill={C.ink2} textAnchor="middle">
              {formatX(data[i].t)}
            </text>
          ))}
          <rect x={M.l} y={M.t} width={plotW} height={plotH} fill="transparent" onMouseMove={onMove} />
        </svg>
      )}
      {hover !== null && data[hover] && (
        <Tooltip
          x={xAt(hover)}
          y={8}
          width={width}
          title={formatTip(data[hover].t)}
          rows={series.map((s) => ({ label: s.label, value: `${fmtFull(Number(data[hover][s.key]) || 0)}${unit}`, color: s.color }))}
        />
      )}
    </div>
  );
}

// ── Carte de chaleur jour × heure ──
const DAYS = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];
const DAYS_FULL = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

export function Heatmap({
  cells,
  valueKey,
  valueLabel,
}: {
  cells: { dow: number; hour: number; reqAvg: number; connAvg: number; connMax: number }[];
  valueKey: "reqAvg" | "connAvg";
  valueLabel: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  // Mongo : 1 = dimanche … 7 = samedi → on range du lundi (0) au dimanche (6)
  const grid = useMemo(() => {
    const g: (typeof cells[number] | null)[][] = Array.from({ length: 7 }, () => Array(24).fill(null));
    for (const c of cells) g[(c.dow + 5) % 7][c.hour] = c;
    return g;
  }, [cells]);
  const max = Math.max(0, ...cells.map((c) => c[valueKey]));
  const left = 36;
  const top = 16;
  const cw = Math.max(8, (width - left - 4) / 24);
  const ch = Math.min(26, Math.max(14, cw * 0.8));
  const height = top + ch * 7 + 4;
  const cur = hover ? grid[hover.d][hover.h] : null;

  return (
    <div ref={ref} className="relative w-full" onMouseLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} aria-label="Carte de chaleur de l'activité par jour et par heure">
          {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => (
            <text key={h} x={left + h * cw + cw / 2} y={11} fontSize={10} fill={C.ink2} textAnchor="middle">
              {h}h
            </text>
          ))}
          {grid.map((row, d) => (
            <g key={d}>
              <text x={left - 6} y={top + d * ch + ch / 2 + 3} fontSize={10} fill={C.ink2} textAnchor="end">
                {DAYS[d]}
              </text>
              {row.map((c, h) => (
                <rect
                  key={h}
                  x={left + h * cw + 1}
                  y={top + d * ch + 1}
                  width={cw - 2}
                  height={ch - 2}
                  rx={2}
                  fill={c ? rampColor(c[valueKey], max) : C.empty}
                  stroke={hover?.d === d && hover?.h === h ? C.ink : "none"}
                  strokeWidth={1.5}
                  onMouseEnter={() => setHover({ d, h })}
                />
              ))}
            </g>
          ))}
        </svg>
      )}
      {hover && (
        <Tooltip
          x={left + hover.h * cw}
          y={top + hover.d * ch + ch + 4}
          width={width}
          title={`${DAYS_FULL[hover.d]}, ${hover.h}h – ${hover.h + 1}h`}
          rows={
            cur
              ? [
                  { label: "requêtes / heure (moyenne)", value: fmtFull(cur.reqAvg) },
                  { label: "connectés en moyenne", value: String(cur.connAvg) },
                  { label: "connectés au maximum", value: String(cur.connMax) },
                ]
              : [{ label: "aucune donnée", value: "–" }]
          }
        />
      )}
      <div className="mt-2 flex items-center gap-2 text-xs" style={{ color: C.ink2 }}>
        <span>Peu</span>
        <span className="flex">
          {RAMP.map((c) => (
            <span key={c} style={{ width: 16, height: 8, background: c, display: "inline-block" }} />
          ))}
        </span>
        <span>
          Beaucoup ({valueLabel}, max {fmtFull(max)})
        </span>
      </div>
    </div>
  );
}

export function StatTile({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div className="rounded-xl p-4" style={{ background: C.surface, border: `1px solid ${C.border}` }}>
      <div className="text-xs" style={{ color: C.ink2 }}>{label}</div>
      <div className="mt-1 text-2xl font-semibold" style={{ color: accent || C.ink }}>{value}</div>
      {sub && <div className="mt-1 text-xs" style={{ color: C.ink2 }}>{sub}</div>}
    </div>
  );
}

export function Card({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl p-4" style={{ background: C.surface, border: `1px solid ${C.border}` }}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold" style={{ color: C.ink }}>{title}</h2>
          {subtitle && <p className="text-xs" style={{ color: C.ink2 }}>{subtitle}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}
