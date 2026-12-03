import { useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

// The choices a customer makes in Settings, kept on their own phone: how the app looks (follow the phone, always light, always dark), high contrast, text size, and how the Menu is laid out.
const KEYS = { appearance: "maruf:appearance", menuLayout: "maruf:menu-layout", contrast: "maruf:contrast", textScale: "maruf:text-scale", lang: "maruf:lang" };
import { DEFAULTS, cleanPref } from "./prefs-util";

let state = { ...DEFAULTS };
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());

// Load what was saved, once, then tell whoever is listening.
AsyncStorage.multiGet(Object.values(KEYS)).then((pairs) => {
  const got = Object.fromEntries(pairs || []);
  state = Object.fromEntries(Object.keys(KEYS).map((k) => [k, cleanPref(k, got[KEYS[k]])]));
  emit();
}).catch(() => {});

export function setPref(name, value) {
  const v = cleanPref(name, value);
  if (state[name] === v) return;
  state = { ...state, [name]: v };
  AsyncStorage.setItem(KEYS[name], v).catch(() => {});
  emit();
}

/** Back to the defaults (used by "Clear everything on this phone"). */
export function resetPrefs() { state = { ...DEFAULTS }; emit(); }

/** { appearance, menuLayout, contrast, textScale }, redrawing the screen when any changes. */
export const usePrefs = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state, () => state);
