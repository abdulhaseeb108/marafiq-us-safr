import { useEffect, useState } from 'react';

/** A phone held upright: below the "sm" width the styles use. */
const NARROW = '(max-width: 639.98px)';

const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null);

/**
 * True on a phone-sized screen, for what styles alone cannot do: leaving something out.
 * Where the browser cannot say, the screen counts as wide.
 */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const media = query();
    if (!media) return;
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}
