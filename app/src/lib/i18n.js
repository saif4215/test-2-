// Languages. The app's words are written in English; for another language each English line is looked up in that language's list (lib/strings/<language>.js)
// and swapped for its translation. A line that is not in the list stays in English, so nothing is ever blank or broken. Pure, so it is tested without a phone.

export const LANGS = [
  { id: "en", name: "English", rtl: false },
  { id: "es", name: "Español", rtl: false },
  { id: "ar", name: "العربية", rtl: true },
  { id: "bn", name: "বাংলা", rtl: false },
];
export const LANG_IDS = LANGS.map((l) => l.id);
export const isRtl = (id) => !!(LANGS.find((l) => l.id === id) || {}).rtl;

/** The language to use: the one chosen in Settings, or (when the choice is "auto") the phone's own language if the app has it, else English. */
export function resolveLang(pref, deviceLanguage = "") {
  if (LANG_IDS.includes(pref)) return pref;
  const base = String(deviceLanguage || "").toLowerCase().split(/[-_]/)[0];
  return LANG_IDS.includes(base) ? base : "en";
}

const compiledFor = new Map();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A language list turned into quick lookups: whole lines, and lines with {holes} (like "Pay {amount}") as patterns. */
function compile(dict) {
  const exact = new Map(), patterns = [];
  for (const [en, out] of Object.entries(dict || {})) {
    if (typeof out !== "string") continue;
    if (!/\{\w+\}/.test(en)) { exact.set(en, out); continue; }
    const names = [];
    const source = en.split(/(\{\w+\})/).map((part) => { const m = /^\{(\w+)\}$/.exec(part); if (!m) return escapeRe(part); names.push(m[1]); return "(.+?)"; }).join("");
    patterns.push({ re: new RegExp(`^${source}$`), names, out, weight: en.replace(/\{\w+\}/g, "").length });
  }
  patterns.sort((a, b) => b.weight - a.weight);   // the most specific pattern first
  return { exact, patterns };
}

/** Swap one English line for its translation (spaces around it are kept). Anything the list does not have comes back unchanged. */
export function translate(dict, text) {
  if (!dict || typeof text !== "string") return text;
  let c = compiledFor.get(dict);
  if (!c) { c = compile(dict); compiledFor.set(dict, c); }
  const t = text.trim();
  if (!t) return text;
  const at = text.indexOf(t), lead = text.slice(0, at), trail = text.slice(at + t.length);
  const hit = c.exact.get(t);
  if (hit !== undefined) return lead + hit + trail;
  for (const p of c.patterns) {
    const m = p.re.exec(t);
    if (m) return lead + p.out.replace(/\{(\w+)\}/g, (_, k) => { const i = p.names.indexOf(k); return i >= 0 ? translate(dict, m[i + 1]) : ""; }) + trail;   // what fills a hole is translated too ("{r}" may itself be a line)
  }
  return text;
}

/** The words inside a Text: one string, or several pieces that are all strings or numbers (joined, so "3" + " items" matches "{n} items"), or pieces with other Text inside (each string piece on its own). */
export function translateChildren(dict, children) {
  if (typeof children === "string") return translate(dict, children);
  if (!Array.isArray(children)) return children;
  const flat = children.flat(Infinity);
  if (flat.length && flat.every((c) => typeof c === "string" || typeof c === "number")) {
    const joined = flat.join(""), out = translate(dict, joined);
    if (out !== joined) return out;
    return children.map((c) => (typeof c === "string" ? translate(dict, c) : c));   // no whole-line translation: each piece on its own
  }
  return children.map((c) => (typeof c === "string" ? translate(dict, c) : c));
}
