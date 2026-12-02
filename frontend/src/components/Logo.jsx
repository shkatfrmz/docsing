// DocySign mark: a page with a signature stroke. Drawn in the current text
// colour, so it works on the blue bar and on white.
export default function Logo({ size = 22, withWordmark = true }) {
  return (
    <>
      <svg
        className="brand-logo"
        width={size}
        height={size}
        viewBox="0 0 22 22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="2" width="14" height="18" rx="2" />
        <path d="M7 15c2-4 3-4 4-1.5s2 1 4-2" />
      </svg>
      {withWordmark && <span className="brand-word">DocySign</span>}
    </>
  );
}
