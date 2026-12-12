/** Minaret beside the Kaaba; decorative, so the site name next to it carries the meaning. */
export function LogoMark({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={`shrink-0 ${className}`}>
      <path d="M7.5 2.5 L10.5 8 H4.5 Z" fill="#047857" />
      <rect x="5" y="8" width="5" height="20" rx="0.5" fill="#065f46" />
      <rect x="4" y="13" width="7" height="1.5" rx="0.5" fill="#047857" />
      <rect x="6.5" y="17" width="2" height="3" rx="1" fill="#ecfdf5" />
      <rect x="13" y="13" width="15" height="15" rx="0.5" fill="#022c22" />
      <rect x="13" y="16" width="15" height="2" fill="#d4a017" />
      <rect x="2" y="28" width="28" height="1.5" rx="0.75" fill="#065f46" />
    </svg>
  );
}
