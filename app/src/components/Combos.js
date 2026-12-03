import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Button, Card, Field, Small } from "./ui";
import { useMemory } from "../lib/memory";
import { money, useOrder } from "../lib/order";
import { describeCustom, unitCents } from "../lib/customize";
import { indexMenu } from "../lib/site-merge";
import { useSite } from "../lib/site";
import { success } from "../lib/haptics";
import { colors, fonts } from "../theme";

/** On My order, with two or more different items: "Save this order as a combo", with a name, so it can be added again in one tap from Home. */
export function SaveCombo({ entries }) {
  const { addCombo } = useMemory();
  const [open, setOpen] = useState(false), [name, setName] = useState("My combo"), [saved, setSaved] = useState(false);
  if (!entries || entries.length < 2) return null;
  if (saved) return <Small accessibilityRole="alert" style={{ color: colors.success, fontWeight: "800" }}>Saved. You will find it on Home under My combos.</Small>;
  if (!open) return <Button title="Save this order as a combo" variant="outline" size="medium" icon="albums-outline" onPress={() => setOpen(true)} />;
  return (
    <Card style={{ padding: 14, gap: 10 }}>
      <Field label="Combo name" value={name} onChangeText={setName} maxLength={40} placeholder="My morning combo" />
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}><Button title="Not now" variant="outline" size="medium" onPress={() => setOpen(false)} /></View>
        <View style={{ flex: 1 }}><Button title="Save combo" variant="gold" size="medium" onPress={() => { addCombo({ name: name.trim() || "My combo", lines: entries }); success(); setSaved(true); }} /></View>
      </View>
    </Card>
  );
}

/** One saved combo: what is in it, today's price from the café's menu, and one tap to add everything. */
function ComboCard({ combo, lines, gone, width }) {
  const order = useOrder();
  const { removeCombo } = useMemory();
  const [added, setAdded] = useState(false);
  useEffect(() => { if (!added) return undefined; const t = setTimeout(() => setAdded(false), 1800); return () => clearTimeout(t); }, [added]);
  const prices = lines.map((l) => { const u = unitCents(l.item, l.choice); return u == null ? null : u * l.qty; });
  const total = prices.every((p) => p != null) ? prices.reduce((a, b) => a + b, 0) : null;
  return (
    <Card style={{ width, padding: 14, gap: 8 }}>
      <Text numberOfLines={1} style={{ fontWeight: "800", fontSize: 17, color: colors.ink }}>{combo.name}</Text>
      <View style={{ gap: 3 }}>
        {lines.map((l) => (
          <Text key={l.item.id} numberOfLines={2} style={{ fontSize: 14, lineHeight: 19, color: colors.muted }}>
            <Text style={{ fontWeight: "700", color: colors.ink }}>{l.qty} × {l.item.name}</Text>{describeCustom(l.item, l.choice) ? ` (${describeCustom(l.item, l.choice)})` : ""}
          </Text>
        ))}
      </View>
      {gone ? <Small>{gone === 1 ? "1 item is" : `${gone} items are`} no longer on the menu.</Small> : null}
      <Text style={{ fontWeight: "800", color: colors.goldText, fontSize: 15 }}>{total != null ? money(total) : "Price depends on size"}</Text>
      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <View style={{ flex: 1 }}>
          <Button title={added ? "Added" : "Add all"} variant={added ? "primary" : "gold"} size="medium" icon={added ? "checkmark" : "add"} accessibilityLabel={added ? `${combo.name} added to your order` : `Add all of ${combo.name} to my order`}
            onPress={() => { order.addMany(lines.map((l) => ({ id: l.item.id, qty: l.qty, choice: l.choice }))); success(); setAdded(true); }} />
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${combo.name} from my combos`} onPress={() => removeCombo(combo.id)} hitSlop={8} style={{ width: 40, height: 44, alignItems: "center", justifyContent: "center" }}><Ionicons name="trash-outline" size={20} color={colors.muted} /></Pressable>
      </View>
    </Card>
  );
}

/** Home: the customer's saved combos, side by side. Nothing shows until they save one. A combo with items the café has taken off the menu shows what is left (and says so); one with nothing left is not shown. */
export function ComboRow({ style }) {
  const { menu } = useSite();
  const { combos } = useMemory();
  const { width } = useWindowDimensions();
  const byId = useMemo(() => indexMenu(menu), [menu]);
  const shown = combos.map((c) => {
    const lines = c.lines.map((l) => ({ ...l, item: byId.get(l.id) })).filter((l) => l.item && !l.item.hidden);
    return { combo: c, lines, gone: c.lines.length - lines.length };
  }).filter((x) => x.lines.length);
  if (!shown.length) return null;
  const pad = width >= 768 ? 32 : 20;
  return (
    <View style={style}>
      <Text accessibilityRole="header" style={{ fontFamily: fonts.display, fontSize: 26, lineHeight: 32, color: colors.ink, marginBottom: 12 }}>My combos</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingRight: pad }} style={{ marginHorizontal: -pad, paddingLeft: pad }}>
        {shown.map((x) => <ComboCard key={x.combo.id} combo={x.combo} lines={x.lines} gone={x.gone} width={250} />)}
      </ScrollView>
    </View>
  );
}
