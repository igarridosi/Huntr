/**
 * The portfolio's icon, wherever the section is named: a solid pie with one
 * slice cut out. The cuts are gaps, not lines, so whatever is behind shows
 * through. Drawn here because lucide only has pies in outline.
 */
export function PortfolioIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.508 13.09 16.207 2.925A10 10 0 1 1 2.343 9.391Z" />
      <path d="M11.492 10.91 2.925 7.793A10 10 0 0 1 14.609 2.343Z" />
    </svg>
  );
}
