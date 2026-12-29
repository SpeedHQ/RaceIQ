/** The large line of a preview, with an explanation under it. */
export function PreviewText({ title, detail }: { title: string; detail?: string }) {
  return (
    <div>
      <strong className="block text-4xl leading-[1.1] font-semibold tracking-tight text-app-text [overflow-wrap:anywhere] @min-[640px]/onboarding:text-5xl">{title}</strong>
      {detail && <p className="mt-2.5 text-lg text-app-text-secondary">{detail}</p>}
    </div>
  );
}
