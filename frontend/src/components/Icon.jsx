// Small line icons for the menu and buttons.
const PATHS = {
  home: <path d="M2.5 8 9 2.5 15.5 8v7.5h-4.5v-5h-4v5H2.5z" />,
  envelope: <><rect x="2" y="3.5" width="14" height="11" rx="1.5" /><path d="m2.5 4.5 6.5 5 6.5-5" /></>,
  template: <><rect x="3" y="2" width="12" height="14" rx="1.5" /><path d="M6 6h6M6 9h6M6 12h3" /></>,
  contacts: <><circle cx="7" cy="6.5" r="3" /><path d="M1.5 15.5c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5M12 3.5a3 3 0 0 1 0 6M14 11.5c1.3.8 2.1 2.1 2.5 4" /></>,
  mail: <><path d="M2 10.5V4.5A1.5 1.5 0 0 1 3.5 3h11A1.5 1.5 0 0 1 16 4.5v6" /><path d="M2 10.5h4l1 2h4l1-2h4V14a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 2 14z" /></>,
  settings: <><circle cx="9" cy="9" r="2.5" /><path d="M9 1.5v2M9 14.5v2M1.5 9h2M14.5 9h2M3.7 3.7l1.4 1.4M12.9 12.9l1.4 1.4M3.7 14.3l1.4-1.4M12.9 5.1l1.4-1.4" /></>,
  plus: <path d="M9 3.5v11M3.5 9h11" />,
  chevronDown: <path d="m5 7 4 4 4-4" />,
  chevronLeft: <path d="M11 4 6 9l5 5" />,
  upload: <><path d="M9 12V3M5.5 6.5 9 3l3.5 3.5" /><path d="M3 12.5v2A1.5 1.5 0 0 0 4.5 16h9a1.5 1.5 0 0 0 1.5-1.5v-2" /></>,
  check: <path d="M4 9.5 7.5 13 14 5.5" />,
  signature: <><path d="M11.5 2.5 14 5l-7.5 7.5H4V10z" /><path d="M2 15.5c2-1 3.5-1 5 0s3 1 4.5 0 2.5-1 4.5 0" /></>,
  pen: <><path d="M11.5 2.5 14 5l-7.5 7.5H4V10z" /><path d="M9.5 4.5 12 7" /><path d="M3 15.5h12" /></>,
  clock: <><circle cx="9" cy="9" r="7" /><path d="M9 5v4l2.5 2" /></>,
  draft: <><path d="M10.5 2H4.5A1.5 1.5 0 0 0 3 3.5v11A1.5 1.5 0 0 0 4.5 16h9a1.5 1.5 0 0 0 1.5-1.5V6.5z" /><path d="M10.5 2v4.5H15M6 10h6M6 13h3.5" /></>,
  done: <><circle cx="9" cy="9" r="7" /><path d="m5.8 9.2 2.2 2.2 4.2-4.6" /></>,
  closed: <><circle cx="9" cy="9" r="7" /><path d="m4.1 13.9 9.8-9.8" /></>,
  info: <><circle cx="9" cy="9" r="7.5" /><path d="M9 8v4.5" /><circle cx="9" cy="5.5" r=".6" fill="currentColor" /></>,
};

export default function Icon({ name, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      {PATHS[name]}
    </svg>
  );
}
