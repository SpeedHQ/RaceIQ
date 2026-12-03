import { useEffect, useRef, useState, type FormEvent } from "react";

export interface SearchLabels {
  model_search_online: () => string;
  model_search_query: () => string;
  model_search_submit: () => string;
  model_search_empty: () => string;
  model_search_error: () => string;
  model_search_no_image: () => string;
  model_search_view: () => string;
  common_loading: () => string;
}

interface SearchModel {
  uid: string;
  name: string;
  user: { displayName: string };
  license?: { label: string } | null;
  thumbnails?: { images: { width: number; url: string }[] };
}

const link = "cursor-pointer text-app-accent underline underline-offset-2 focus-visible:outline-app-accent";

function Thumbnail({ model, fallback }: { model: SearchModel; fallback: string }) {
  const [failed, setFailed] = useState(false);
  const images = model.thumbnails?.images ?? [];
  const src = (images.find(image => image.width >= 256) ?? images[0])?.url;
  return src?.startsWith("https://media.sketchfab.com/") && !failed
    ? <img src={src} alt="" width={256} height={144} loading="lazy" onError={() => setFailed(true)} className="aspect-video w-full object-contain" />
    : <span className="grid aspect-video place-items-center text-sm text-app-text-secondary">{fallback}</span>;
}

export function OnlineModelSearch({ m }: { m: SearchLabels }) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchModel[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = input.trim();
    if (!term) return;
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setQuery(term);
    setResults([]);
    setStatus("loading");
    try {
      const params = new URLSearchParams({ type: "models", q: term, downloadable: "true", count: "12" });
      const response = await fetch(`https://api.sketchfab.com/v3/search?${params}`, { signal: request.signal, credentials: "omit" });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!Array.isArray(data.results)) throw Error();
      if (!request.signal.aborted) {
        setResults(data.results.filter((model: SearchModel | null) => model && /^[a-f\d]{32}$/i.test(model.uid) && typeof model.name === "string" && typeof model.user?.displayName === "string"));
        setStatus("ready");
      }
    } catch {
      if (!request.signal.aborted) setStatus("error");
    }
  }

  return (
    <details className="rounded-lg border border-app-border bg-app-surface p-4 text-app-text">
      <summary className="cursor-pointer font-semibold focus-visible:outline-app-accent">{m.model_search_online()}</summary>
      <form onSubmit={search} className="mt-4 flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1 text-sm">{m.model_search_query()}
          <input type="search" value={input} onChange={event => setInput(event.target.value)} className="min-w-0 rounded border border-app-border bg-app-bg px-3 py-2 focus-visible:outline-app-accent" />
        </label>
        <button type="submit" disabled={!input.trim()} className="cursor-pointer rounded border border-app-border px-3 py-2 text-sm font-medium hover:border-app-accent focus-visible:outline-app-accent disabled:opacity-50">{m.model_search_submit()}</button>
      </form>
      {query && <div className="mt-3 flex flex-wrap gap-4 text-sm">
        <a className={link} href={`https://www.cgtrader.com/3d-models?keywords=${encodeURIComponent(query)}`} target="_blank" rel="noreferrer">CGTrader: {query}</a>
        <a className={link} href={`https://www.turbosquid.com/Search/Index.cfm?keyword=${encodeURIComponent(query)}`} target="_blank" rel="noreferrer">TurboSquid: {query}</a>
      </div>}
      <p role="status" className="text-sm text-app-text-secondary not-empty:mt-3">{status === "loading" ? m.common_loading() : status === "error" ? m.model_search_error() : status === "ready" && !results.length ? m.model_search_empty() : ""}</p>
      {results.length > 0 && <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {results.map(model => <li key={model.uid} className="min-w-0 space-y-1">
          <Thumbnail model={model} fallback={m.model_search_no_image()} />
          <p className="break-words font-semibold">{model.name}</p>
          <p className="break-words text-sm text-app-text-secondary">{[model.user.displayName, model.license?.label].filter(Boolean).join(" · ")}</p>
          <a className={`${link} text-sm`} href={`https://sketchfab.com/models/${model.uid}`} target="_blank" rel="noreferrer">{m.model_search_view()}<span className="sr-only">: {model.name}</span></a>
        </li>)}
      </ul>}
    </details>
  );
}
