import { useEffect, useRef, useState } from "react";
import { Animated, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";
import { Button, Card, Small } from "./ui";
import { motionOff } from "./Motion";
import { useMemory } from "../lib/memory";
import { useOrderingConfig } from "../lib/ordering";
import { howItWorks } from "../lib/perks-util";
import { colors, fonts } from "../theme";

const KEY = "maruf:howto";

/** One step: its round icon pops in, one after another. */
function Step({ s, i }) {
  const v = useRef(new Animated.Value(motionOff() ? 1 : 0)).current;
  useEffect(() => {
    if (motionOff()) { v.setValue(1); return undefined; }
    const run = Animated.spring(v, { toValue: 1, delay: 150 + i * 160, friction: 5, tension: 150, useNativeDriver: true });
    run.start();
    return () => run.stop();
  }, [v, i]);
  return (
    <View style={{ flex: 1, alignItems: "center", gap: 6 }}>
      <Animated.View style={{ width: 54, height: 54, borderRadius: 27, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center", opacity: v, transform: [{ scale: v }] }}>
        <Ionicons name={s.icon} size={26} color={colors.goldText} />
      </Animated.View>
      <Text style={{ fontSize: 13, fontWeight: "800", letterSpacing: 1.2, textTransform: "uppercase", color: colors.goldText }}>{i + 1}. {s.title}</Text>
      <Text style={{ fontSize: 13, lineHeight: 18, color: colors.muted, textAlign: "center" }}>{s.text}</Text>
    </View>
  );
}

/**
 * Home, for someone who has not ordered yet: three steps (pick, pay, pick up) and a "Got it" that puts it away for good on this phone.
 * It disappears by itself after the first order, and only shows where the café takes orders in the app.
 */
export function HowItWorks({ style }) {
  const { on, payments } = useOrderingConfig();
  const { history } = useMemory();
  const [gone, setGone] = useState(true);   // hidden until the saved choice has been read, so it never flashes up for someone who already closed it
  useEffect(() => {
    let live = true;
    AsyncStorage.getItem(KEY).then((v) => { if (live) setGone(v === "1"); }).catch(() => { if (live) setGone(false); });
    return () => { live = false; };
  }, []);
  if (on !== true || gone || history.length > 0) return null;
  const steps = howItWorks(!!payments);
  return (
    <Card style={[{ padding: 18, gap: 14 }, style]}>
      <Text accessibilityRole="header" style={{ fontFamily: fonts.display, fontSize: 24, lineHeight: 30, color: colors.ink }}>How it works</Text>
      <View style={{ flexDirection: "row", gap: 8 }}>{steps.map((s, i) => <Step key={s.title} s={s} i={i} />)}</View>
      <Small>You can order from anywhere and skip the line.</Small>
      <Button title="Got it" variant="outline" size="medium" onPress={() => { setGone(true); AsyncStorage.setItem(KEY, "1").catch(() => {}); }} />
    </Card>
  );
}
