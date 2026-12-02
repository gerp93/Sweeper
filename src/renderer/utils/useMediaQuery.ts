import { useEffect, useState } from 'react';

/**
 * The one definition of "phone-sized" for the code. It has to match the `@media` condition in mobile.css, which
 * cannot share a constant: a phone in portrait, a small tablet in portrait, or any device held in landscape with
 * very little height (a phone on its side, where a 220px sidebar would eat a third of the screen), or a touch
 * screen up to 1100px (an iPad held either way, where two sidebars would leave the ledger about 600px).
 */
export const MOBILE_QUERY =
  '(max-width: 900px), (max-height: 500px) and (orientation: landscape), (pointer: coarse) and (max-width: 1100px)';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** Live `window.matchMedia`: re-renders when the condition starts or stops being true (rotation, window resize). */
export function useMediaQuery(query: string): boolean {
  const [value, setValue] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = () => setValue(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return value;
}

export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}

/**
 * Whether to focus a modal's first field as soon as it opens. On a desktop that saves a click; on a touch screen it
 * throws the keyboard up over half of a bottom sheet before the person has even read it.
 */
export const AUTOFOCUS_FIRST_FIELD = !matches('(pointer: coarse)');
