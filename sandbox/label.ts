import raw from "./public/label/label.json" with { type: "json" };

// The brand of the installation. An organization changes only the files in
// `sandbox/public/label/` (label.json, theme.css, the logos and the icon) and
// no code. See LICENSE-BRAND.md: the brand that ships here is Moljud's.

const data: Record<string, unknown> = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
const text = (value: unknown, fallback: string) => (typeof value === "string" && value.trim() !== "" ? value.trim() : fallback);
/** A local path such as "/label/logo.svg": never an address on another site. */
const path = (value: unknown, fallback: string) => (typeof value === "string" && /^\/[^/\\]/.test(value) ? value : fallback);

const logo = path(data.logo, "/label/logo.svg");

export const label = {
  /** The name of this app, in page titles, in the header and in e-mail reminders. */
  name: text(data.name, "Task Manager"),
  /** The logo for light backgrounds, and the one for dark backgrounds (the same file when there is only one). */
  logo,
  logoDark: path(data.logoDark, logo),
  /** What a screen reader says for the logo. */
  logoAlt: text(data.logoAlt, ""),
  favicon: path(data.favicon, "/label/favicon.svg"),
};
