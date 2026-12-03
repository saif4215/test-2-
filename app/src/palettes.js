// The app's colours as plain data (no screen code), so they can be tested. theme.js turns them into the live `colors` object.
// Warm palette taken from the Maruf logo (black and gold) on a warm white ground.

export const light = {
  bg: "#FBF8F2", surface: "#FFFFFF", tint: "#F3EBDC", line: "#ECE3D4", outline: "#CDBFAB", edge: "rgba(36,26,18,0.06)",
  ink: "#1B1511", muted: "#6B6158", placeholder: "#9A9087",
  gold: "#D9A441",        // fills and accents
  goldDeep: "#B9821F",    // pressed gold, icons on cream
  goldSoft: "#F7ECD1",    // pale gold wash behind icons and active tabs
  goldText: "#8A5F1B",    // gold used for text on light backgrounds (passes contrast)
  espresso: "#241A12", espressoLift: "#3A2A1C", cream: "#F6F1E7", creamMuted: "#D9CFBF",
  danger: "#B3261E", dangerSoft: "#FBEAE8", success: "#2E7D4F", successSoft: "#DDF0E4",
  onGold: "#1B1511",      // text and icons on gold: dark in both looks
  onDark: "#F6F1E7", onDarkMuted: "#D9CFBF",   // text on the dark brown cards: light in both looks
};

// The dark look: the same warm browns, turned around. `ink` is the main text colour and `cream` is the text that sits ON ink (buttons, the chosen chip), so both swap.
export const dark = {
  bg: "#14100C", surface: "#1F1913", tint: "#2A2118", line: "#392E22", outline: "#5A4B3A", edge: "rgba(255,244,225,0.07)",
  ink: "#F3EBDD", muted: "#B5A998", placeholder: "#8F8372",
  gold: "#D9A441", goldDeep: "#B9821F", goldSoft: "#3A2C14", goldText: "#E5B960",
  espresso: "#241A12", espressoLift: "#3A2A1C", cream: "#1B1511", creamMuted: "#3A2F23",
  danger: "#F0867C", dangerSoft: "#3B1F1C", success: "#6FCB97", successSoft: "#1C3326",
  onGold: "#1B1511", onDark: "#F6F1E7", onDarkMuted: "#D9CFBF",
};

// High contrast: the same looks with darker (or lighter) text, firmer borders and no pale greys, for people who find the normal look faint.
export const lightHigh = {
  ink: "#000000", muted: "#2E2822", placeholder: "#4A423A", line: "#8A7C68", outline: "#4F4437", edge: "rgba(0,0,0,0.45)",
  goldText: "#5E3F0C", goldDeep: "#7A5210", danger: "#8F1710", success: "#1B5E37",
  creamMuted: "#F0E6D2",
};
export const darkHigh = {
  ink: "#FFFFFF", muted: "#EFE6D6", placeholder: "#CFC2AD", line: "#9C8A72", outline: "#D4C3A8", edge: "rgba(255,244,225,0.55)",
  goldText: "#F5D08A", goldDeep: "#E5B960", danger: "#FFB1A8", success: "#8FE0B2",
};

/** The palette for a look ("light" or "dark") and a contrast ("normal" or "high"). */
export const paletteFor = (look, high) => (look === "dark" ? { ...dark, ...(high ? darkHigh : {}) } : { ...light, ...(high ? lightHigh : {}) });
