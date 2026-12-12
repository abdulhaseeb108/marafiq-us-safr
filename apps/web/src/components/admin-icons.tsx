/** Line icons for the staff frame and dashboard. Decorative: the text beside them names things. */
export const ICONS = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  people:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5m2 3a6 6 0 0 1 3 6',
  sheet: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h7',
  hotel: 'M5 21V4h14v17M3 21h18M9 8h2m3 0h1M9 12h2m3 0h1M10 21v-4h4v4',
  supplier: 'M3 8h18v12H3zM9 8V4h6v4',
  flight: 'M21 3 3 11l7 3 3 7zM10 14l5-5',
  fx: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm3-12c-1-1.5-6-1.5-6 1s6 1.5 6 4-5 2.5-6 1M12 6v12',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0-12v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.2 2.2m8.4 8.4 2.2 2.2m0-12.8-2.2 2.2m-8.4 8.4-2.2 2.2',
  clock: 'M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v4l3 2M9 2h6',
  warning: 'M4 6h16v15H4zM4 10h16M8 3v5M16 3v5M12 13v3m0 2v.5',
  plus: 'M12 5v14M5 12h14',
  swap: 'M4 8h15l-4-4M20 16H5l4 4',
  edit: 'M4 20h4L20 8l-4-4L4 16zM14 6l4 4',
  tag: 'M3 12V4h8l10 10-8 8zM8 8.5v.01',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  download: 'M12 4v11m-4-4 4 4 4-4M4 20h16',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm5-1.5L21 21',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-13v5m0 3v.01',
  caution: 'M12 4 2 20h20zM12 10v4m0 3v.01',
  chevron: 'm6 9 6 6 6-6',
  phone: 'M5 4h4l2 5-3 2a12 12 0 0 0 5 5l2-3 5 2v4c0 1-1 2-2 2A16 16 0 0 1 3 6c0-1 1-2 2-2Z',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  signOut: 'M10 4H4v16h6M9 12h12m-4-4 4 4-4 4',
};

export type IconName = keyof typeof ICONS;

export function Icon({ name, className = 'size-5' }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}
