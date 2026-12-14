// Shared route skeletons (Phase 1): per-route loading.tsx files render
// these variants so navigation responds instantly with a warm, familiar
// shape instead of a blank wait. Motion is disabled under reduced-motion
// via Tailwind's motion-safe variant.
export default function RouteSkeleton({
  variant = "cards",
}: {
  variant?: "cards" | "list" | "form" | "chat";
}) {
  const block = "rounded bg-slate-200/70 motion-safe:animate-pulse";
  if (variant === "chat") {
    return (
      <div className="bento-card bento-wide space-y-4" aria-busy="true">
        <div className={`h-16 w-3/4 rounded-2xl ${block}`} />
        <div className={`h-16 w-2/3 mr-auto rounded-2xl ${block}`} />
        <div className={`h-12 w-full rounded-2xl ${block}`} />
      </div>
    );
  }
  if (variant === "form") {
    return (
      <div className="bento-card bento-wide space-y-4" aria-busy="true">
        <div className={`h-7 w-56 rounded ${block}`} style={{ borderRadius: 8 }} />
        <div className={`h-12 w-full ${block}`} style={{ borderRadius: 12 }} />
        <div className={`h-12 w-full ${block}`} style={{ borderRadius: 12 }} />
        <div className={`h-12 w-48 ${block}`} style={{ borderRadius: 12 }} />
      </div>
    );
  }
  if (variant === "list") {
    return (
      <div className="bento-grid" aria-busy="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="bento-card bento-wide h-24">
            <div className={`h-full w-full ${block}`} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="bento-grid" aria-busy="true">
      <div className="bento-card bento-wide h-28">
        <div className={`h-full w-full ${block}`} />
      </div>
      <div className="bento-card bento-half h-36">
        <div className={`h-full w-full ${block}`} />
      </div>
      <div className="bento-card bento-half h-36">
        <div className={`h-full w-full ${block}`} />
      </div>
    </div>
  );
}
