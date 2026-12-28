import * as THREE from "three";
import type { SceneRuntime } from "@raceiq/scene-3d/wireframe/SceneRuntime";

export async function attachReplay(runtime: SceneRuntime) {
  const panel = document.querySelector<HTMLElement>("#replay")!;
  const response = await fetch("/recording");
  if (response.status === 204) { panel.textContent = "No Brands Hatch Indy splat capture found."; return; }
  if (!response.ok) throw new Error(`Recording: HTTP ${response.status}`);
  const samples = new Float32Array(await response.arrayBuffer());
  const end = samples.length - 4, duration = samples[end]!;
  const label = document.createElement("span");
  label.textContent = decodeURIComponent(response.headers.get("X-Capture")!) + " · ";
  const play = document.createElement("button");
  play.type = "button"; play.textContent = "Play recording";
  const seek = document.createElement("input");
  seek.type = "range"; seek.min = "0"; seek.max = String(duration); seek.step = "0.01";
  seek.setAttribute("aria-label", "Recording time in seconds");
  const time = document.createElement("span");
  panel.replaceChildren(label, play, seek, time);

  // Tip is the recorded car position; body extends above the road for visibility from the overview.
  const geometry = new THREE.ConeGeometry(3, 9, 16);
  geometry.rotateZ(Math.PI); geometry.translate(0, 4.5, 0);
  const marker = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xff3c9a }));
  runtime.scene.add(marker);
  let t = 0, started = 0, playing = false, raf = 0;
  function display(seconds: number) {
    t = Math.min(duration, Math.max(0, seconds));
    let lo = 0, hi = end / 4;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (samples[mid * 4]! <= t) lo = mid; else hi = mid - 1;
    }
    const a = lo * 4, b = Math.min(a + 4, end), gap = samples[b]! - samples[a]!;
    // Hold the last observation through a dropout instead of drawing a fictional shortcut.
    const f = gap > 0 && gap <= 0.25 ? (t - samples[a]!) / gap : 0;
    marker.position.set(samples[a+1]! + (samples[b+1]!-samples[a+1]!)*f,
      samples[a+2]! + (samples[b+2]!-samples[a+2]!)*f, samples[a+3]! + (samples[b+3]!-samples[a+3]!)*f);
    seek.value = String(t);
    time.textContent = `${t.toFixed(1)} / ${duration.toFixed(1)} s · XYZ ${marker.position.toArray().map(n => n.toFixed(1)).join(", ")}`;
    void runtime.requestFrame().catch(stop);
  }
  function stop() { playing = false; cancelAnimationFrame(raf); play.textContent = t >= duration ? "Replay recording" : "Play recording"; }
  function tick(now: number) {
    if (!playing) return;
    display((now - started) / 1000);
    if (t >= duration) stop(); else raf = requestAnimationFrame(tick);
  }
  play.onclick = () => {
    if (playing) { stop(); return; }
    if (t >= duration) display(0);
    started = performance.now() - t * 1000; playing = true; play.textContent = "Pause recording";
    raf = requestAnimationFrame(tick);
  };
  seek.oninput = () => { display(seek.valueAsNumber); started = performance.now() - t * 1000; };
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
  display(0);
}
