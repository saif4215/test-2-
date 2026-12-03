import { Appearance, Platform } from "react-native";

import { paletteFor } from "./palettes";

/** The colours in use. One shared object: switching the look changes its values in place, and screens read them as they draw. */
export const colors = { ...paletteFor("light", false) };
let scheme = "light", high = false;
export const isDark = () => scheme === "dark";
export const isHighContrast = () => high;

/** Switch the look ("light" or "dark") and, optionally, to high contrast. Returns true when something changed. */
export function applyScheme(name, highContrast = false) {
  const next = name === "dark" ? "dark" : "light", nextHigh = highContrast === true;
  if (next === scheme && nextHigh === high) return false;
  Object.assign(colors, paletteFor(next, nextHigh));
  scheme = next; high = nextHigh;
  return true;
}
// Start in the look the phone is in, so the first screen is already right.
try { applyScheme(Appearance.getColorScheme()); } catch { /* no appearance: stay light */ }

export const radius = { card: 22, button: 16, chip: 999, field: 14, hero: 30, image: 18 };

// The display face is DM Serif Display (assets/fonts, loaded in the root layout). On the web the stack falls back to Georgia
// until it has loaded; on phones the root layout waits for it.
export const fonts = {
  display: Platform.OS === "web" ? "DMSerifDisplay, Georgia, 'Times New Roman', serif" : "DMSerifDisplay",
};

// Soft, warm shadows (React Native 0.76+ draws boxShadow on phones too; the web uses it directly).
export const shadow = { boxShadow: "0px 1px 2px rgba(36,26,18,0.06), 0px 8px 24px rgba(36,26,18,0.07)" };
export const shadowStrong = { boxShadow: "0px 2px 4px rgba(36,26,18,0.10), 0px 16px 36px rgba(36,26,18,0.18)" };

/** A linear gradient as a style. The base colour is the fallback if a platform ignores gradients. */
export function gradient(base, css) {
  return Platform.OS === "web" ? { backgroundColor: base, backgroundImage: css } : { backgroundColor: base, experimental_backgroundImage: css };
}

// Text styles are read each time they are used (getters), so they follow the look.
export const text = {
  get display() { return { fontFamily: fonts.display, fontWeight: "400", fontSize: 40, lineHeight: 44, letterSpacing: -0.4, color: colors.ink }; },
  get h1() { return { fontFamily: fonts.display, fontWeight: "400", fontSize: 31, lineHeight: 37, letterSpacing: -0.2, color: colors.ink }; },
  get h2() { return { fontFamily: fonts.display, fontWeight: "400", fontSize: 24, lineHeight: 30, color: colors.ink }; },
  get h3() { return { fontSize: 17, lineHeight: 23, fontWeight: "700", color: colors.ink }; },
  get body() { return { fontSize: 16, lineHeight: 25, color: colors.muted }; },
  get small() { return { fontSize: 14, lineHeight: 20, color: colors.muted }; },
  get eyebrow() { return { fontSize: 12, lineHeight: 16, fontWeight: "700", letterSpacing: 1.8, textTransform: "uppercase", color: colors.goldText }; },
};
