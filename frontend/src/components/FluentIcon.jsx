import { FLUENT } from "../lib/fluentIcons.js";

/** A Fluent UI System Icon in the current text colour. */
export default function FluentIcon({ name, size = 24, title }) {
  const paths = FLUENT[name] || [];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : "true"}
      style={{ flex: "none" }}
    >
      {paths.map((d, i) => <path key={i} d={d} />)}
    </svg>
  );
}
