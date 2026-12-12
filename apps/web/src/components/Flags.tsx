/** Small decorative flags for the language menu (hidden from screen readers). */
import { useId } from 'react';

const size = 'h-3 w-[18px] shrink-0 rounded-[2px] ring-1 ring-black/10';

function UnitedKingdomFlag() {
  const clip = useId();
  return (
    <svg aria-hidden="true" viewBox="0 0 60 30" className={size} preserveAspectRatio="none">
      <clipPath id={clip}>
        <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
      </clipPath>
      <rect width="60" height="30" fill="#012169" />
      <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" strokeWidth="6" />
      <path
        d="M0,0 L60,30 M60,0 L0,30"
        clipPath={`url(#${clip})`}
        stroke="#C8102E"
        strokeWidth="4"
      />
      <path d="M30,0 v30 M0,15 h60" stroke="#fff" strokeWidth="10" />
      <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" strokeWidth="6" />
    </svg>
  );
}

function PakistanFlag() {
  return (
    <svg aria-hidden="true" viewBox="0 0 30 20" className={size} preserveAspectRatio="none">
      <rect width="30" height="20" fill="#01411C" />
      <rect width="7.5" height="20" fill="#fff" />
      <circle cx="19" cy="10" r="5.5" fill="#fff" />
      <circle cx="20.6" cy="8.6" r="4.7" fill="#01411C" />
      <polygon
        fill="#fff"
        points="22.7,5.3 23.08,6.37 24.22,6.41 23.32,7.1 23.64,8.19 22.7,7.55 21.76,8.19 22.08,7.1 21.18,6.41 22.32,6.37"
      />
    </svg>
  );
}

export const LANGUAGE_FLAGS = { en: UnitedKingdomFlag, ur: PakistanFlag } as const;
