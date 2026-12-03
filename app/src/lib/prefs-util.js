// The choices Settings can make, and the check that keeps a bad saved value from breaking the app. Pure, so it is tested without a phone.
export const ALLOWED = { appearance: ["auto", "light", "dark"], menuLayout: ["swipe", "list"], contrast: ["normal", "high"], textScale: ["normal", "large", "xlarge"], lang: ["auto", "en", "es", "ar", "bn"] };
export const DEFAULTS = { appearance: "auto", menuLayout: "swipe", contrast: "normal", textScale: "normal", lang: "auto" };

/** How much bigger the words are drawn for each text size choice. */
export const TEXT_FACTORS = { normal: 1, large: 1.15, xlarge: 1.3 };
export const textFactor = (v) => TEXT_FACTORS[v] || 1;

/** A text style with its sizes multiplied (font size and line height); everything else is left as it was. A style with no font size is drawn at 14, the usual small text. */
export function scaleTextStyle(style, factor) {
  if (!style || typeof style !== "object" || !(factor > 1)) return style;
  const out = { ...style };
  out.fontSize = Math.round((Number(style.fontSize) || 14) * factor * 10) / 10;
  if (Number(style.lineHeight) > 0) out.lineHeight = Math.round(Number(style.lineHeight) * factor * 10) / 10;
  return out;
}

/** The value if it is one we know, otherwise the default. */
export const cleanPref = (name, value) => (ALLOWED[name] && ALLOWED[name].includes(value) ? value : DEFAULTS[name]);
