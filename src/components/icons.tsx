/** Compact inline SVG icons (currentColor, no icon-font dependency). */
import type { ReactNode } from 'react';

interface IconProps {
  size?: number;
}

function Svg({ size = 18, children, fill = 'none' }: { size?: number; children: ReactNode; fill?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={fill}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const IconBuilding = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 21V5l8-2v18" />
    <path d="M13 9h6v12h-6" />
    <path d="M8 8h1M8 12h1M8 16h1M16 13h1M16 17h1" />
  </Svg>
);
export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const IconSearch = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.6-3.6" />
  </Svg>
);
export const IconRoad = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 21L8 3M19 21L16 3" />
    <path d="M12 5v3M12 11v2M12 16v3" />
  </Svg>
);
