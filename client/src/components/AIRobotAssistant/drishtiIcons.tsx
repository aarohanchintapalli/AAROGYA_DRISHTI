import React from 'react';

/** Line icons for the Dr. Drishti panel, drawn in the same style as the portal icon set (portal/icons.tsx). */
type IconProps = { size?: number };
const make = (paths: React.ReactNode) => ({ size = 20 }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths}</svg>
);

export const DIcon = {
  camera: make(<><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" /><circle cx="12" cy="13.5" r="3.5" /></>),
  image: make(<><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-8.5 8.5" /></>),
  volume: make(<><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></>),
  volumeOff: make(<><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="m16 9.5 5 5M21 9.5l-5 5" /></>),
  mic: make(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" /></>),
  send: make(<><path d="M4.5 12 20 4.5 15 20l-3-6.5z" /><path d="m12 13.5 3.5-3.5" /></>),
  globe: make(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>),
  bolt: make(<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />),
  x: make(<path d="M6 6l12 12M18 6 6 18" />),
  chevron: make(<path d="m9 6 6 6-6 6" />),
  arrow: make(<path d="M5 12h14M13 6l6 6-6 6" />),
  stop: make(<rect x="6.5" y="6.5" width="11" height="11" rx="2" />),
  play: make(<path d="M7 4.5v15l12-7.5z" />),
  alert: make(<><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17.5v.01" /></>),
  shield: make(<><path d="M12 3 4.5 6v5.5c0 4.5 3.2 8.4 7.5 9.5 4.3-1.1 7.5-5 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>),
  stethoscope: make(<><path d="M6 3v5a4 4 0 0 0 8 0V3" /><path d="M10 12v3a5 5 0 0 0 10 0v-2" /><circle cx="20" cy="11" r="2" /></>),
  clinic: make(<><path d="M4 21V8l8-5 8 5v13" /><path d="M10 21v-5h4v5M12 8v4M10 10h4" /></>),
  clock: make(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
};
