import type { ReactNode } from "react";

const FILL = "group-data-[status=active]/item:fill-current";
const INNER = "group-data-[status=active]/item:stroke-app-selected";

function icon(shape: ReactNode) {
  return function SidebarIcon({ className }: { className?: string }) {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className}>
        {shape}
      </svg>
    );
  };
}

export const HomeIcon = icon(
  <>
    <path className={FILL} d="M4 10.6 12 4l8 6.6V18.5A1.5 1.5 0 0 1 18.5 20H15v-5.5H9V20H5.5A1.5 1.5 0 0 1 4 18.5z" />
  </>,
);

export const DashboardIcon = icon(
  <>
    <path className={FILL} d="M5.2 18.5a8.7 8.7 0 1 1 13.6 0z" />
    <path className={INNER} d="m12 14 3.6-4.6" />
  </>,
);

export const SessionsIcon = icon(
  <>
    <circle className={FILL} cx="12" cy="13.5" r="7.5" />
    <path d="M9.5 3h5" />
    <path className={INNER} d="M12 9.5v4.2l2.6 1.6" />
  </>,
);

export const CompareIcon = icon(
  <>
    <path d="M3 17c3.5 0 3.5-11 7-11s3.5 9 6 9 2.5-3 5-3" />
    <path opacity=".55" d="M3 20.5c4.5 0 4.5-9 7.5-9s3 7.5 5.5 7.5 2.5-2.5 5-2.5" />
  </>,
);

export const DriverIcon = icon(
  <>
    <path className={FILL} d="M3.8 13.5a8.2 8.2 0 0 1 16.4-.9v2.4a2 2 0 0 1-2 2h-2.7l-2 3H7.3a3.5 3.5 0 0 1-3.5-3.5z" />
    <path className={INNER} d="M20 11h-6.7a2 2 0 0 0-2 2v.3a2 2 0 0 0 2 2H20" />
  </>,
);

export const RacePlansIcon = icon(
  <>
    <path d="M5 21V4" />
    <path className={FILL} d="M5 5c3-1.8 5.5 1.3 8.300.5C15.5 4.9 17 4.5 19.5 5v9c-2.5-.5-4-.1-6.200.5C10.5 15.3 8 12.2 5 14z" />
  </>,
);

export const ExperimentsIcon = icon(
  <>
    <path className={FILL} d="M10.3 3.5v6L5 18.2A1.9 1.9 0 0 0 6.6 21h10.8a1.9 1.9 0 0 0 1.6-2.8l-5.3-8.7v-6" />
    <path d="M8.8 3.5h6.4" />
    <path className={INNER} d="M8 15.5h8" />
  </>,
);

export const SetupsIcon = icon(
  <>
    <path className={FILL} d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  </>,
);

export const ChatsIcon = icon(
  <>
    <path className={FILL} d="M20.5 11.5c0 4-3.7 7-8.3 7a9.7 9.7 0 0 1-3-.5L4 19.8l1.5-4a6.5 6.5 0 0 1-1.7-4.3c0-4 3.8-7 8.4-7s8.3 3 8.3 7z" />
    <path className={INNER} d="M8.7 11.5h7" />
  </>,
);

export const LeaderboardIcon = icon(
  <>
    <path className={FILL} d="M9 20V6.5A1.5 1.5 0 0 1 10.5 5h3A1.5 1.5 0 0 1 15 6.5V20z" />
    <path className={FILL} d="M9 11H5.5A1.5 1.5 0 0 0 4 12.5V20h5zM15 14h3.5a1.5 1.5 0 0 1 1.5 1.5V20h-5z" />
  </>,
);

export const TracksIcon = icon(
  <>
    <path className={FILL} d="M7 19.5a3.6 3.6 0 0 1-3.1-5.4l4-7A4.6 4.6 0 0 1 12 4.7h4.8a3.1 3.1 0 0 1 1.6 5.7L16 11.9a2 2 0 0 0 0 3.5l1.7 1a1.7 1.7 0 0 1-.9 3.1z" />
  </>,
);

export const CarsIcon = icon(
  <>
    <path className={FILL} d="M5 16.5H3.5v-3a1.6 1.6 0 0 1 1.2-1.5l3.4-1 2.3-2.5a3 3 0 0 1 2.2-1h2.7a4 4 0 0 1 3.3 1.7l1.2 1.700.7.4a1.5 1.5 0 0 1 .8 1.3v3.9H19" />
    <circle cx="7.2" cy="16.5" r="2.2" />
    <circle cx="16.8" cy="16.5" r="2.2" />
    <path d="M9.5 16.5h5" />
  </>,
);

export const PaintShopIcon = icon(
  <>
    <rect className={FILL} x="4" y="3.5" width="14" height="6" rx="1.5" />
    <path d="M18 6.5h2.5v5.5H12v3" />
    <path className={FILL} d="M10.5 15h3v5.5h-3z" />
  </>,
);

export const RawIcon = icon(
  <>
    <path d="M8 3.5H7a2 2 0 0 0-2 2V10a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4.5a2 2 0 0 0 2 2h1M16 20.5h1a2 2 0 0 0 2-2V14a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5.5a2 2 0 0 0-2-2h-1" />
  </>,
);

export const LiveIcon = icon(
  <>
    <circle className={FILL} cx="12" cy="12" r="2.2" />
    <path d="M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2" />
  </>,
);

export const OverlaysIcon = icon(
  <>
    <rect className={FILL} x="3" y="4" width="18" height="13" rx="2.5" />
    <path d="M9 20.5h6" />
    <path className={INNER} d="M12.5 13h5" />
  </>,
);

export const SettingsIcon = icon(
  <>
    <path className={FILL} d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle className={INNER} cx="12" cy="12" r="3" />
  </>,
);

export const DevIcon = icon(
  <>
    <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />
  </>,
);
