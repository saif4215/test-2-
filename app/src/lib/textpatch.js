import { StyleSheet, Text, TextInput } from "react-native";
import { scaleTextStyle, textFactor } from "./prefs-util";
import { translate, translateChildren } from "./i18n";

// Two Settings choices, for the web app, done in one place because the web draws every word through one component: "Text size" (the font size and line height are
// multiplied) and "Language" (each English line is swapped for its translation). On a phone the phone's own text size setting already scales every word, so the size does nothing there.
let factor = 1, dict = null;
export function setTextScale(name) { factor = textFactor(name); }
export function setDictionary(d) { dict = d || null; }
export const activeDictionary = () => dict;

let patched = false;
export function installTextPatch() {
  if (patched || typeof document === "undefined" || !Text || typeof Text.render !== "function") return;
  patched = true;
  const render = Text.render;
  Text.render = function patchedText(props, ref) {
    let p = props;
    if (dict) { const children = translateChildren(dict, props.children); if (children !== props.children) p = { ...p, children }; }
    if (factor > 1) p = { ...p, style: scaleTextStyle(StyleSheet.flatten(p.style) || {}, factor) };
    return p === props ? render.call(this, props, ref) : render.call(this, p, ref);
  };
  if (TextInput && typeof TextInput.render === "function") {
    const input = TextInput.render;
    TextInput.render = function patchedInput(props, ref) {
      if (!dict || typeof props.placeholder !== "string") return input.call(this, props, ref);
      return input.call(this, { ...props, placeholder: translate(dict, props.placeholder) }, ref);
    };
  }
}
