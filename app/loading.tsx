export default function Loading() {
  return (
    <div className="space-y-5 animate-in fade-in duration-100" aria-busy="true" aria-label="جارٍ التحميل">
      <div className="bento-card bento-hero">
        <div className="h-3 w-40 rounded bg-slate-200 motion-safe:animate-pulse" />
        <div className="mt-4 h-8 w-64 max-w-full rounded bg-slate-200 motion-safe:animate-pulse" />
        <div className="mt-3 h-4 w-80 max-w-full rounded bg-slate-200/70 motion-safe:animate-pulse" />
      </div>
      <div className="bento-grid">
        <div className="bento-card bento-wide h-28">
          <div className="h-full w-full rounded bg-slate-200/60 motion-safe:animate-pulse" />
        </div>
        <div className="bento-card bento-half h-36">
          <div className="h-full w-full rounded bg-slate-200/60 motion-safe:animate-pulse" />
        </div>
        <div className="bento-card bento-half h-36">
          <div className="h-full w-full rounded bg-slate-200/60 motion-safe:animate-pulse" />
        </div>
        <div className="bento-card bento-wide h-40">
          <div className="h-full w-full rounded bg-slate-200/60 motion-safe:animate-pulse" />
        </div>
      </div>
    </div>
  );
}
