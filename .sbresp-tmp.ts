import { chromium } from "@playwright/test";
const base = "http://127.0.0.1:54942";
const browser = await chromium.launch();
const ids = ["dashboards-acclivedashboard--fuel-shortfall","dashboards-acclivedashboard--visual-contract","dashboards-f1livedashboard--adherence-within","dashboards-f1livedashboard--visual-contract"];
for (const width of [390, 1024, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  for (const id of ids) {
    await page.goto(`${base}/iframe.html?id=${id}&viewMode=story`); await page.waitForTimeout(1200);
    const r = await page.evaluate(() => {
      const sec = document.querySelector('[data-testid="race-strategy-live"],[data-testid="pit-estimate-live"]') as HTMLElement | null;
      if (!sec) return { missing: true };
      const box = sec.getBoundingClientRect();
      const over: string[] = [];
      sec.querySelectorAll("*").forEach((el) => {
        const b = (el as HTMLElement).getBoundingClientRect();
        if (b.width > 0 && (b.right > box.right + 1 || b.left < box.left - 1)) over.push(`${el.tagName}.${(el.getAttribute("class")||"").slice(0,40)}:${(el.textContent||"").slice(0,20)} ${Math.round(b.left-box.left)}..${Math.round(b.right-box.left)}/${Math.round(box.width)}`);
        const h = el as HTMLElement;
        if (h.children.length === 0 && h.scrollWidth > h.clientWidth + 1 && h.clientWidth > 0 && getComputedStyle(h).overflow !== "visible") over.push(`clip ${el.tagName}:${(h.textContent||"").slice(0,20)}`);
      });
      const yl = [...sec.querySelectorAll('[aria-hidden="true"].w-9 span')].map((s) => { const sb = s.getBoundingClientRect(); const pb = s.parentElement!.getBoundingClientRect(); return `${s.textContent}:${Math.round(sb.width)}>${Math.round(pb.width)}`; }).filter((t) => { const [a,b] = t.split(":")[1].split(">").map(Number); return a > b; });
      return { w: Math.round(box.width), testid: sec.dataset.testid, over: over.slice(0, 6), ylabelOverflow: yl.slice(0, 4), tableW: Math.round(sec.querySelector("table")?.getBoundingClientRect().width ?? 0) };
    });
    console.log(width, id.split("--")[0].slice(11), id.split("--")[1], JSON.stringify(r));
  }
  await page.close();
}
await browser.close();
