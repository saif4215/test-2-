import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Button, Card, Small } from "./ui";
import { useMemory } from "../lib/memory";
import { money, useOrder } from "../lib/order";
import { describeCustom, unitCents } from "../lib/customize";
import { usualForNow } from "../lib/perks-util";
import { indexMenu } from "../lib/site-merge";
import { useSite } from "../lib/site";
import { success } from "../lib/haptics";
import { colors, fonts } from "../theme";

const KEY = "maruf:usual-hide";
const todayKey = (part) => `${new Date().toDateString()}|${part}`;

/**
 * Home: "Your usual morning pick: Latte, Large, Oat milk" with one tap to add it, shown when the customer has ordered the same thing at this time of day at least twice.
 * "Not now" puts it away until the next part of the day. Nothing shows for someone with no repeating order, for an item the café has taken off the menu, or one already in the order.
 */
export function YourUsual({ style }) {
  const { menu } = useSite();
  const { history } = useMemory();
  const order = useOrder();
  const byId = useMemo(() => indexMenu(menu), [menu]);
  const usual = useMemo(() => usualForNow(history), [history]);
  const [hidden, setHidden] = useState(null);   // what was put away (null until the saved choice has been read)
  useEffect(() => { let live = true; AsyncStorage.getItem(KEY).then((v) => { if (live) setHidden(v || ""); }).catch(() => { if (live) setHidden(""); }); return () => { live = false; }; }, []);
  const item = usual ? byId.get(usual.id) : null;
  if (!usual || !item || item.hidden || hidden === null || hidden === todayKey(usual.part.id) || order.lines[item.id]) return null;
  const text = describeCustom(item, usual.choice), unit = unitCents(item, usual.choice);
  return (
    <Card style={[{ padding: 16, gap: 10 }, style]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Ionicons name="sparkles" size={18} color={colors.goldText} />
        <Text accessibilityRole="header" style={{ fontSize: 12, fontWeight: "800", letterSpacing: 1.6, textTransform: "uppercase", color: colors.goldText }}>{usual.part.title}</Text>
      </View>
      <View style={{ gap: 2 }}>
        <Text style={{ fontFamily: fonts.display, fontSize: 26, lineHeight: 32, color: colors.ink }}>{item.name}</Text>
        <Text style={{ fontSize: 15, color: colors.muted }}>{[text, unit != null ? money(unit) : ""].filter(Boolean).join("  ·  ") || "As it comes"}</Text>
      </View>
      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
        <Button title="Add to my order" variant="gold" size="medium" icon="add" accessibilityLabel={`Add my usual ${item.name} to my order`} onPress={() => { order.addMany([{ id: item.id, qty: 1, choice: usual.choice }]); success(); router.push("/order"); }} />
        <Button title="Not now" variant="outline" size="medium" onPress={() => { const k = todayKey(usual.part.id); setHidden(k); AsyncStorage.setItem(KEY, k).catch(() => {}); }} />
      </View>
      <Small>Because you have ordered it {usual.count} times at this time of day.</Small>
    </Card>
  );
}
