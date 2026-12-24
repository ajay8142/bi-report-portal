import { useRef, useState } from 'react';

// Rounds a max value up to a clean gridline step (5, 10, 15, 20, 25, 50, 100, ...)
// instead of plotting against the raw data max, so the y-axis reads 0 / half / max
// in round numbers rather than something like "0 / 3.5 / 7".
function niceMax(max) {
  if (max <= 5) return 5;
  const step = max <= 20 ? 5 : max <= 100 ? 10 : Math.pow(10, Math.floor(Math.log10(max)));
  return Math.ceil(max / step) * step;
}

const W = 640, H = 200;
const PAD = { top: 30, right: 16, bottom: 26, left: 30 };

// A single-series line chart (one accent colour — a single series needs no
// legend; the title says what's plotted). Built as plain inline SVG rather
// than a charting library, since there isn't one in this project's
// dependencies yet and one point of trend data doesn't warrant adding one.
export default function TrendChart({ title, points }) {
  const wrapRef = useRef(null);
  const [hoverIdx, setHoverIdx] = useState(null);

  const max = niceMax(Math.max(1, ...points.map(p => p.value)));
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const xStep = points.length > 1 ? plotW / (points.length - 1) : 0;
  const xAt = i => PAD.left + i * xStep;
  const yAt = v => PAD.top + plotH * (1 - v / max);

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i)},${yAt(p.value)}`).join(' ');
  const last = points[points.length - 1];
  const lastIdx = points.length - 1;

  const handleMove = (e) => {
    const rect = wrapRef.current.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    const dataX = frac * W;
    let idx = Math.round((dataX - PAD.left) / (xStep || 1));
    idx = Math.min(points.length - 1, Math.max(0, idx));
    setHoverIdx(idx);
  };

  const ticks = [0, max / 2, max];
  const hover = hoverIdx != null ? points[hoverIdx] : null;

  return (
    <figure style={s.figure}>
      <div style={s.titleRow}>
        <span style={s.title}>{title}</span>
        <span style={s.endValue}>{last.value}</span>
      </div>

      <div
        ref={wrapRef}
        style={s.wrap}
        onPointerMove={handleMove}
        onPointerLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} style={s.svg}>
          {ticks.map(t => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yAt(t)} y2={yAt(t)} stroke="var(--border-soft)" strokeWidth="1" />
              <text x={PAD.left - 8} y={yAt(t)} textAnchor="end" dominantBaseline="middle" style={s.axisLabel}>{Math.round(t)}</text>
            </g>
          ))}

          {hover && (
            <line x1={xAt(hoverIdx)} x2={xAt(hoverIdx)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--border)" strokeWidth="1" />
          )}

          <path d={linePath} fill="none" stroke="var(--brand)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

          {points.map((p, i) => (
            <circle key={p.day} cx={xAt(i)} cy={yAt(p.value)} r={i === lastIdx || i === hoverIdx ? 5 : 3}
              fill="var(--brand)" stroke="var(--surface)" strokeWidth="2" />
          ))}

          {points.map((p, i) => (
            <text key={p.day} x={xAt(i)} y={H - 6} textAnchor="middle" style={s.axisLabel}>{p.label}</text>
          ))}
        </svg>

        {hover && (
          <div style={{ ...s.tooltip, left: `${(xAt(hoverIdx) / W) * 100}%` }}>
            <div style={s.tooltipValue}>{hover.value}</div>
            <div style={s.tooltipLabel}>{hover.dateLabel}</div>
          </div>
        )}
      </div>

      {/* Table-view fallback for assistive tech — same data as the plot, read as a list. */}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead><tr><th>Day</th><th>Runs</th></tr></thead>
        <tbody>
          {points.map(p => <tr key={p.day}><td>{p.dateLabel}</td><td>{p.value}</td></tr>)}
        </tbody>
      </table>
    </figure>
  );
}

const s = {
  figure:      { margin: 0 },
  titleRow:    { display:'flex', alignItems:'baseline', justifyContent:'space-between', marginBottom:'4px' },
  title:       { fontSize:'13px', fontWeight:600, color:'var(--text-3)' },
  endValue:    { fontSize:'20px', fontWeight:800, color:'var(--heading)' },
  wrap:        { position:'relative' },
  svg:         { width:'100%', height:'auto', display:'block' },
  axisLabel:   { fontSize:'11px', fill:'var(--text-3)' },
  tooltip:     { position:'absolute', top:0, transform:'translate(-50%,-2px)', background:'var(--heading)', color:'var(--on-brand)', borderRadius:'6px', padding:'6px 10px', fontSize:'12px', whiteSpace:'nowrap', pointerEvents:'none', boxShadow:'0 4px 12px rgba(0,0,0,0.18)' },
  tooltipValue:{ fontWeight:700, fontSize:'13px' },
  tooltipLabel:{ opacity:0.85 },
};
