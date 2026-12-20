// ---------------------------------------------------------------------------
// Skeleton placeholders — the design system's loading state for content
// blocks. A skeleton mirrors the shape of what is coming (text lines, cards,
// stat tiles) instead of a bare spinner, keeps layout stable while data
// loads, and respects prefers-reduced-motion via the CSS animation rules.
// ---------------------------------------------------------------------------

export function Skeleton({ width = '100%', height = 16, radius = 8, className = '' }) {
  return (
    <span
      className={`skeleton ${className}`}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

export function SkeletonText({ lines = 3, className = '' }) {
  return (
    <div className={`skeleton-text ${className}`} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={i === lines - 1 ? '60%' : '100%'} height={14} />
      ))}
    </div>
  );
}

export function SkeletonCard({ className = '' }) {
  return (
    <div className={`skeleton-card ${className}`} aria-hidden="true">
      <Skeleton height={160} radius={12} />
      <SkeletonText lines={2} />
      <Skeleton width="40%" height={18} />
    </div>
  );
}

export function SkeletonGrid({ count = 6, className = '' }) {
  return (
    <div className={`grid grid--products ${className}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <SkeletonCard key={i} />
      ))}
    </div>
  );
}

export default Skeleton;
