import { useState } from "react";
import pilotReference from "./splat-previews/source-000959.jpg";
import colmap from "./splat-previews/colmap.png";
import fastmap from "./splat-previews/fastmap.png";
import dpvo from "./splat-previews/dpvo.png";
import instant from "./splat-previews/instantsfm.png";
import parallel from "./splat-previews/parallel.png";
import caspar from "./splat-previews/caspar.png";
import baseline from "./splat-previews/existing-matches.png";
import withLoops from "./splat-previews/cross-lap-matches.png";
import reference from "./splat-previews/source-003736.jpg";

const revisit = [
  { name: "Existing matches", image: baseline, time: "5m 23s", error: "225.7 px", psnr: "15.38 dB" },
  { name: "Seven cross-lap pairs added", image: withLoops, time: "5m 54s", error: "21.2 px", psnr: "15.83 dB" },
];

const pilot = [
  { name: "Global COLMAP · CASPAR", image: caspar, time: "129.78 s", error: "0.557 px", psnr: "22.33 dB" },
  { name: "Optimized COLMAP", image: colmap, time: "65.37 s", error: "0.607 px", psnr: "22.21 dB" },
  { name: "Parallel COLMAP", image: parallel, time: "≈45.22 s", error: "0.780 px", psnr: "21.20 dB" },
  { name: "FastMap · compiled CUDA", image: fastmap, time: "43.21 s", error: "1.109 px", psnr: "22.22 dB" },
  { name: "DPVO", image: dpvo, time: "23.80 s", error: "Not comparable", psnr: "21.21 dB" },
  { name: "InstantSfM", image: instant, time: "61.44 s", error: "6.084 px", psnr: "17.64 dB" },
];

export function SplatComparison() {
  const [experiment, setExperiment] = useState("revisit");
  const isPilot = experiment === "pilot";
  const runs = isPilot ? pilot : revisit;
  const frame = isPilot ? "000959" : "003736";
  return (
    <section className="h-full overflow-y-auto p-6 text-app-text" aria-labelledby="splat-title">
      <h2 id="splat-title" className="text-xl font-semibold">Brands Hatch Indy · Replay splats</h2>
      <label className="my-3 flex flex-wrap items-center gap-2">
        Experiment
        <select className="rounded border border-app-border bg-app-surface-alt p-2" value={experiment} onChange={(event) => setExperiment(event.target.value)}>
          <option value="revisit">1,860-frame FastMap revisit</option>
          <option value="pilot">144-frame solver comparison</option>
        </select>
      </label>
      <p className="mt-1 text-sm text-app-text-muted">All runs registered {isPilot ? "144" : "1,860"} frames. Compare held-out frame {frame} after 400 training steps.</p>
      <div className="mt-5 grid gap-4 lg:grid-cols-3">
        {[{ name: "Recorded frame", image: isPilot ? pilotReference : reference }, ...runs].map(({ name, image }) => (
          <figure key={name}>
            <figcaption className="mb-2 font-medium">{name}</figcaption>
            <img className="aspect-video w-full rounded object-contain" src={image} alt={`${name}, Brands Hatch Indy frame ${frame}`} />
          </figure>
        ))}
      </div>
      <div className="mt-6 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="mb-2 text-left font-medium">Reconstruction results</caption>
          <thead><tr>{["Run", "Reconstruction time", isPilot ? "Reprojection error ↓" : "Revisit error ↓", "Held-out PSNR ↑"].map((label) => <th key={label} scope="col" className="border-b border-app-border p-2">{label}</th>)}</tr></thead>
          <tbody>{runs.map((run) => <tr key={run.name}>
            <th scope="row" className="p-2 font-medium">{run.name}</th><td className="p-2">{run.time}</td><td className="p-2">{run.error}</td><td className="p-2">{run.psnr}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="mt-3 text-sm text-app-text-muted">{isPilot
        ? "PSNR uses the same 18 held-out views. Timings exclude splat training; the original global COLMAP trial ran alongside production mapping. DPVO did not export comparable observation tracks."
        : "Revisit error uses seven independent image pairs excluded from both solves. PSNR covers the same 232 held-out views. Cross-lap matches improved alignment but did not close the loop reliably."}</p>
    </section>
  );
}
