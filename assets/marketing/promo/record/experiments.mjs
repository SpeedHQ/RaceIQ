import { session, ease, path } from "./page-recorder.mjs"; const W = { width: 1280, height: 720 };
const C = async l => { const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const open = async n => { const s = await session(n, W, {}), p = s.p; await p.addInitScript(() => setInterval(() => { for (const e of document.querySelectorAll("button,p,span,div")) { const t = e.textContent.trim(); if (e.children.length < 4 && (/^local-model$/.test(t) || /^Image support for selected/.test(t) || /^\d+ \/ \?$/.test(t) || /^AI chat$/.test(t))) e.style.setProperty("visibility", "hidden", "important"); } }, 30)); await s.go("/acc/experiments/3", p => p.locator(".aui-composer-input").filter({ visible: true }).first().waitFor({ timeout: 90000 })); await p.waitForTimeout(6000); return s; };
const inp = p => p.locator(".aui-composer-input").filter({ visible: true }).first();
async function flow(s, Q1, Q2, grown, max) {
  const p = s.p, i = inp(p); await i.click(); const [ix, iy] = await C(i); let phase = 0, k = 0, m = 0; await s.ev("composer", i); s.pos = [ix + 60, iy + 40];
  await s.run(max, async (t, f) => {
    await s.cursor(...s.pos);
    if (phase === 0) { const to = Math.min(Q1.length, Math.round((f - 4) * Q1.length / 24)); if (to > k) { await p.keyboard.type(Q1.slice(k, to)); k = to; } if (f === 32) { await p.keyboard.press("Enter"); await s.ev("sent 1"); phase = 1; } }
    else if (phase === 1) { const l = p.getByText("Apply it?").last(); if (await l.count()) { await s.ev("proposal", l); phase = 2; m = f; k = 0; await inp(p).click(); } }
    else if (phase === 2) { if (f > m + 34) { const to = Math.min(Q2.length, Math.round((f - m - 34) * Q2.length / 14)); if (to > k) { await p.keyboard.type(Q2.slice(k, to)); k = to; } if (f === m + 52) { await p.keyboard.press("Enter"); await s.ev("sent 2"); phase = 3; } } }
    else if (phase === 3) { const l = p.getByText(grown, { exact: true }).first(); if (await l.count()) { await s.ev("version " + grown, l); phase = 4; } }
    else if (phase === 4) { const l = p.getByText(/is saved/).last(); if (await l.count()) { await s.ev("done text", l); phase = 5; } }
  });
}
const J = {
  async apply1() { const s = await open("apply1"); await flow(s, "Why does it push wide on entry?", "Yes, apply it", "v1.1", 9.5); },
  async apply2() { const s = await open("apply2"); const l = s.p.getByText(/No significant difference|Inconclusive/).first(); await s.ev("verdict", l).catch(() => {}); await flow(s, "What should I try next?", "Yes, apply that", "v1.2", 9.5); },
};
for (const n of process.argv.slice(2)) await J[n]().catch(e => { console.log("FAIL", n, e.stack.slice(0, 700)); process.exitCode = 1; });
