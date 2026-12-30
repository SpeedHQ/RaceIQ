// The finale: over the filmed F1 lap, a field of circuits draws itself while the camera pans, then every line flows into the logo's own racing line.
// LAPS holds the field and camera from record/circuits.mjs; "hit" is the moment the logo must stand complete.
function buildLaps(tl, { from, hit, end, rate, clip, field: F, line: mark }) {
  const canvas = document.querySelector("#art-laps canvas"), g = canvas.getContext("2d"), W = 1920, H = 1080, FOV = Math.tan(24 * Math.PI / 180), LIFT = 0.04;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), ease = v => { v = clamp(v); return v * v * v * (v * (6 * v - 15) + 10); }, mix = (a, b, k) => a + (b - a) * k;
  const last = F.camera.length - 1, MERGE = 1.47, FLOW = 0.95, WAIT = 0.34, WHIP = 0.26;
  const view = v => {
    const at = clamp((v - F.first) / F.step, 0, last - 0.001), i = Math.floor(at), k = at - i, [ax, ay, az, D, turn, tilt] = F.camera[i].map((a, j) => mix(a, F.camera[i + 1][j], k));
    const f = [-Math.cos(turn) * Math.cos(tilt), -Math.sin(tilt), -Math.sin(turn) * Math.cos(tilt)], n = Math.hypot(f[0], f[2]), R = [-f[2] / n, 0, f[0] / n], U = [-R[2] * f[1], R[2] * f[0] - R[0] * f[2], R[0] * f[1]], p = [ax - f[0] * D, ay - f[1] * D, az - f[2] * D];
    return { D, at: (x, y, z) => { const a = x - p[0], b = y - p[1], c = z - p[2], far = Math.max(1, a * f[0] + b * f[1] + c * f[2]), s = H / 2 / (far * FOV); return [W / 2 + (a * R[0] + c * R[2]) * s, H / 2 - (a * U[0] + b * U[1] + c * U[2]) * s]; } };
  };
  const trace = (P, a, b) => { g.beginPath(); for (let i = a; i <= b; i++) i === a ? g.moveTo(P[i][0], P[i][1]) : g.lineTo(P[i][0], P[i][1]); };
  const wall = (low, high, a, b, rgb, alpha) => {
    g.beginPath(); for (let i = a; i <= b; i++) i === a ? g.moveTo(low[i][0], low[i][1]) : g.lineTo(low[i][0], low[i][1]); for (let i = b; i >= a; i--) g.lineTo(high[i][0], high[i][1]); g.closePath();
    g.fillStyle = `rgba(${rgb},${0.5 * alpha})`; g.fill(); trace(high, a, b); g.strokeStyle = `rgba(${rgb},${alpha})`; g.lineWidth = 2; g.stroke();
  };
  const GREEN = "52,211,153", RED = "239,68,68", total = F.laps.length + 1;
  // Where each lap's point ends up: spread across the width of the logo's line, so together they fill it.
  const goal = (s, lane) => { const at = s * (mark.length - 1), i = Math.min(mark.length - 2, Math.floor(at)), k = at - i, a = mark[i], b = mark[i + 1], o = lane * mix(a[4], b[4], k) * 0.5; return [mix(a[0], b[0], k) + a[2] * o, mix(a[1], b[1], k) + a[3] * o]; };
  const flow = (P, lane, wait, t) => { const n = P.length - 1, out = Array(n + 1); let sum = 0; for (let i = 0; i <= n; i++) { const s = i / n, k = ease((t - wait - (1 - s) * WHIP) / FLOW), q = goal(s, lane); sum += k; out[i] = [mix(P[i][0], q[0], k), mix(P[i][1], q[1], k)]; } return [out, sum / (n + 1)]; };
  const ink = (P, a, b, k, base) => { const c = [mix(base[0], 12, k), mix(base[1], 252, k), mix(base[2], 255, k)].map(Math.round); trace(P, a, b); g.lineWidth = mix(10, 10, k); g.strokeStyle = `rgba(${c},${mix(0.16, 0.12, k)})`; g.stroke(); g.lineWidth = mix(3, 2.8, k); g.strokeStyle = `rgba(${c},${mix(0.95, 1, k)})`; g.stroke(); };
  const dot = (q, r, alpha) => { g.beginPath(); g.arc(q[0], q[1], r * 3, 0, 7); g.fillStyle = `rgba(34,211,238,${0.2 * alpha})`; g.fill(); g.beginPath(); g.arc(q[0], q[1], r, 0, 7); g.fillStyle = `rgba(242,253,255,${alpha})`; g.fill(); };
  const paint = now => {
    const v = (now - clip) * rate, V = view(v), t = now - (hit - MERGE), h = LIFT * V.D, gone = clamp((now - hit) / 0.22);
    g.globalAlpha = 1; g.clearRect(0, 0, W, H); g.globalAlpha = 1 - gone; g.fillStyle = "#050607";
    g.save(); g.globalAlpha *= ease((v - 3.0) / 0.3); g.fillRect(0, 0, W, H); g.restore();
    g.lineJoin = g.lineCap = "round";
    const first = ease((v - 2.86) / 0.18), leave = clamp(1 - t / 0.35);
    // The filmed lap, redrawn in place so the hand-over from the footage cannot be seen.
    if (first > 0) {
      g.save(); g.globalAlpha *= first;
      if (leave > 0) for (const r of F.f1.runs) { const low = r.pts.map(q => V.at(q[0], q[1], q[2])); if (r.color === "#999999") continue; const high = r.pts.map(q => V.at(q[0], q[1] + q[3] * h, q[2])); wall(low, high, 0, low.length - 1, r.color === "#34d399" ? GREEN : RED, leave); }
      const [P, k] = flow(F.f1.path.map(q => V.at(...q)), 0, 0, t); ink(P, 0, P.length - 1, k, [228, 234, 238]); g.restore();
    }
    F.laps.forEach((lap, j) => {
      const u = (v - lap.start) / lap.time; if (u <= 0) return;
      const n = lap.path.length - 1, drawn = clamp(1 - Math.pow(1 - clamp(u), 1.7)), to = Math.max(1, Math.round(drawn * n)), low = lap.path.map(q => V.at(q[0], F.ground, q[1])), lane = ((j * 0.618034) % 1) * 2 - 1, wait = ((j * 0.754878) % 1) * WAIT;
      const stay = clamp(1 - (t - wait) / 0.35);
      if (lap.pedal && stay > 0) { const high = lap.path.map((q, i) => V.at(q[0], F.ground + Math.abs(lap.pedal[i]) * h, q[1])); for (let a = 0; a < to;) { const s = Math.sign(lap.pedal[a]); let b = a; while (b < to && Math.sign(lap.pedal[b + 1]) === s) b++; if (s) wall(low, high, a, Math.min(to, b + 1), s > 0 ? GREEN : RED, stay); a = b + 1; } }
      const [P, k] = flow(low, lane, wait, t); ink(P, 0, to, k, lap.pedal ? [228, 234, 238] : [120, 226, 244]);
      // The pen draws the lap, then keeps circulating.
      const run = u < 1 ? drawn : (u - 1) * 0.22 % 1, at = run * n, i = Math.min(n - 1, Math.floor(at)); if (k < 0.5) dot([mix(P[i][0], P[i + 1][0], at - i), mix(P[i][1], P[i + 1][1], at - i)], u < 1 ? 4.5 : 3, 1 - 2 * k);
    });
  };
  const clock = { get t() { return this.v ?? from; }, set t(v) { this.v = v; paint(v); } };
  tl.fromTo(clock, { t: from }, { t: end, duration: end - from, ease: "none", immediateRender: false }, from);
}
