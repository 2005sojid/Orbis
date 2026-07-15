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

export const IconSelect = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 3l14 7-6.5 1.8L10 18z" />
  </Svg>
);
export const IconDraw = (p: IconProps) => (
  <Svg {...p}>
    <path d="M13 6l5 5" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4z" />
  </Svg>
);
export const IconSignal = (p: IconProps) => (
  <Svg {...p}>
    <rect x="8.5" y="3" width="7" height="15" rx="3" />
    <circle cx="12" cy="7" r="1" />
    <circle cx="12" cy="10.5" r="1" />
    <circle cx="12" cy="14" r="1" />
    <path d="M12 18v3" />
  </Svg>
);
export const IconEndpoint = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 21V4" />
    <path d="M5 4h11l-2 3 2 3H5" />
  </Svg>
);
export const IconBlock = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M5.6 5.6l12.8 12.8" />
  </Svg>
);
export const IconDelete = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M6 6l1 14h10l1-14" />
  </Svg>
);
export const IconPlay = (p: IconProps) => (
  <Svg {...p} fill="currentColor">
    <path d="M7 4.5v15l12-7.5z" stroke="none" />
  </Svg>
);
export const IconPause = (p: IconProps) => (
  <Svg {...p} fill="currentColor">
    <rect x="6" y="4.5" width="4" height="15" rx="1" stroke="none" />
    <rect x="14" y="4.5" width="4" height="15" rx="1" stroke="none" />
  </Svg>
);
export const IconReset = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.8-6.3L3 8.5" />
    <path d="M3 3.5V9h5.5" />
  </Svg>
);
export const IconPlus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const IconDownload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3v12" />
    <path d="M7 10l5 5 5-5" />
    <path d="M5 21h14" />
  </Svg>
);
export const IconUpload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 21V9" />
    <path d="M7 14l5-5 5 5" />
    <path d="M5 3h14" />
  </Svg>
);
export const IconLayers = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3l9 5-9 5-9-5z" />
    <path d="M3 13l9 5 9-5" />
  </Svg>
);
export const IconMap = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z" />
    <path d="M9 4v14M15 6v14" />
  </Svg>
);
export const IconBuilding = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 21V5l8-2v18" />
    <path d="M13 9h6v12h-6" />
    <path d="M8 8h1M8 12h1M8 16h1M16 13h1M16 17h1" />
  </Svg>
);
export const IconDownloadCloud = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 8.5 3.5 3.5 0 0 1 17.5 18" />
    <path d="M12 12v6M9.5 15.5L12 18l2.5-2.5" />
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
