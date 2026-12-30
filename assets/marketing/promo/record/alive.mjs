/**
 * Runs in the page. Brings the app's own panels to life: cards rise in one after another, lines draw, and numbers count up to their real value.
 * Everything starts when it first comes into view, so a scroll brings the next panels in the same way. `step(t)` sets one moment, in seconds.
 */
export const alive = () => {
  const vw = innerWidth, vh = innerHeight, clamp = x => Math.min(1, Math.max(0, x)), out = x => 1 - (1 - clamp(x)) ** 3;
  const seen = e => { const q = getComputedStyle(e); return q.visibility !== "hidden" && q.display !== "none"; };
  const isCard = e => {
    const r = e.getBoundingClientRect(), q = getComputedStyle(e);
    return r.width > 110 && r.height > 48 && r.left > 50 && r.width * r.height < vw * vh * 0.62 && parseFloat(q.borderTopLeftRadius) >= 6 && !/, 0\)$|transparent/.test(q.backgroundColor) && seen(e);
  };
  const cards = [];
  const walk = e => { for (const c of e.children) if (!(c instanceof SVGElement)) { if (isCard(c)) cards.push({ e: c }); else walk(c); } };
  walk(document.body);
  const owner = e => cards.find(c => c.e.contains(e));
  const lines = [...document.querySelectorAll("svg path, svg polyline")].filter(e => {
    const q = getComputedStyle(e); if (q.stroke === "none" || q.fill !== "none" || q.strokeDasharray !== "none") return false;
    const r = e.getBoundingClientRect(); return Math.max(r.width, r.height) > 60 && r.left > 50;
  }).map(e => { e.setAttribute("pathLength", "1"); return { e, card: owner(e) }; });
  const plots = [...document.querySelectorAll("canvas")].filter(e => e.getBoundingClientRect().width > 120).map(e => ({ e, card: owner(e) }));
  const numbers = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const text = n.nodeValue, clock = text.trim().match(/^(\d+):(\d\d)\.(\d{3})$/), plain = text.trim().match(/^([+\u2212-]?)(\d[\d,]*)(\.\d+)?$/);
    if ((!clock && !plain) || !n.parentElement || parseFloat(getComputedStyle(n.parentElement).fontSize) < 17) continue;
    numbers.push({ n, text, card: owner(n.parentElement), at: clock
      ? k => { const ms = Math.round((clock[1] * 60000 + clock[2] * 1000 + +clock[3]) * k); return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`; }
      : k => { const v = +(plain[2].replaceAll(",", "") + (plain[3] ?? "")) * k; return plain[1] + (plain[2].includes(",") ? Math.round(v).toLocaleString("en-US") : v.toFixed((plain[3] ?? ".").length - 1)); } });
  }
  const loose = { start: 0 }, top = c => c.e.getBoundingClientRect().top;
  window.__alive = t => {
    const fresh = cards.filter(c => c.start === undefined && top(c) < vh * 0.94 && c.e.getBoundingClientRect().bottom > 0).sort((a, b) => top(a) - top(b) || a.e.getBoundingClientRect().left - b.e.getBoundingClientRect().left);
    const gap = Math.min(0.06, 0.3 / fresh.length);
    fresh.forEach((c, i) => { c.start = t + i * gap; });
    if (t === 0) for (const c of fresh) c.start -= 0.12;
    const since = c => t - ((c ?? loose).start ?? 1e9);
    for (const c of cards) { const k = out(since(c) / 0.5); c.e.style.opacity = k; c.e.style.translate = k < 1 ? `0 ${(56 * (1 - k)).toFixed(2)}px` : ""; }
    for (const l of lines) { const k = out((since(l.card) - 0.1) / 1); l.e.style.strokeDasharray = k < 1 ? `${k} 2` : ""; }
    for (const p of plots) { const k = out((since(p.card) - 0.1) / 1); p.e.style.clipPath = k < 1 ? `inset(0 ${(100 * (1 - k)).toFixed(2)}% 0 0)` : ""; }
    for (const m of numbers) { const k = out((since(m.card) - 0.05) / 0.9), next = k < 1 ? m.at(k) : m.text; if (m.n.nodeValue !== next) m.n.nodeValue = next; }
  };
  return { cards: cards.length, lines: lines.length, plots: plots.length, numbers: numbers.length };
};
