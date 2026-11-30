import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { router } from "expo-router";
import { ItemBadge, ItemPhoto } from "./MenuBrowser";
import { motionOff } from "./Motion";
import { priceText } from "../lib/order";
import { spotlightItems } from "../lib/site-merge";
import { useSite } from "../lib/site";
import { colors, fonts, gradient, radius, shadowStrong } from "../theme";

const EVERY_MS = 5000, PAUSE_MS = 12000;

/** One dot under the carousel; the one for the card on screen stretches out. */
function Dot({ on }) {
  const w = useRef(new Animated.Value(on ? 22 : 8)).current;
  useEffect(() => { Animated.spring(w, { toValue: on ? 22 : 8, friction: 7, tension: 140, useNativeDriver: false }).start(); }, [on, w]);
  return <Animated.View style={{ width: w, height: 8, borderRadius: 4, backgroundColor: on ? colors.gold : colors.outline }} />;
}

/**
 * Big picture cards at the top of Home, like a food app's front page: what the café labelled New or Seasonal, then its own Home picks.
 * Swipe sideways, or wait: it moves on by itself every few seconds, and stops for a while once a customer touches it (and never moves for people who asked for less motion).
 * Nothing shows until the café has chosen some.
 */
export function Spotlight({ style }) {
  const { menu } = useSite();
  const items = useMemo(() => spotlightItems(menu, 5), [menu]);
  const { width } = useWindowDimensions();
  const inner = Math.min(width, 980) - (width >= 768 ? 64 : 40);
  const [index, setIndex] = useState(0);
  const ref = useRef(null), at = useRef(0), touched = useRef(0);
  useEffect(() => {
    if (items.length < 2 || motionOff()) return undefined;
    const t = setInterval(() => {
      if (Date.now() - touched.current < PAUSE_MS) return;
      const next = (Math.round(at.current / inner) + 1) % items.length;
      ref.current?.scrollTo({ x: next * inner, animated: true });
    }, EVERY_MS);
    return () => clearInterval(t);
  }, [items.length, inner]);
  if (!items.length) return null;
  const h = Math.round(Math.min(260, Math.max(190, inner * 0.5)));
  return (
    <View style={style}>
      <ScrollView ref={ref} horizontal pagingEnabled showsHorizontalScrollIndicator={false} scrollEventThrottle={16} decelerationRate="fast"
        onScrollBeginDrag={() => { touched.current = Date.now(); }}
        onScroll={(e) => { at.current = e.nativeEvent.contentOffset.x; const i = Math.round(at.current / inner); if (i !== index && i >= 0 && i < items.length) setIndex(i); }}
        style={{ borderRadius: radius.hero }} accessibilityLabel="Today's picks. Swipe sideways for more." {...(Platform.OS === "web" ? { dataSet: { spotlight: "1" } } : {})}>
        {items.map((it, i) => (
          <Pressable key={it.id} accessibilityRole="button" accessibilityLabel={`${it.name}, ${priceText(it)}. Details`} onPress={() => router.push({ pathname: "/item", params: { id: it.id } })}
            style={[{ width: inner, height: h, borderRadius: radius.hero, overflow: "hidden", backgroundColor: colors.espresso }, shadowStrong]}>
            <ItemPhoto item={it} size={h} always box={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", borderRadius: 0 }} />
            <View style={[{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }, gradient("transparent", "linear-gradient(180deg, rgba(26,17,9,0) 30%, rgba(26,17,9,0.86) 100%)")]} />
            <View style={{ position: "absolute", left: 18, right: 18, bottom: 16, gap: 4 }}>
              <ItemBadge item={it} style={{ marginBottom: 2 }} />
              <Text numberOfLines={2} style={{ fontFamily: fonts.display, fontSize: 28, lineHeight: 33, color: colors.onDark }}>{it.name}</Text>
              <Text style={{ fontSize: 16, fontWeight: "800", color: "#E8C46A" }}>{priceText(it)}  ·  Tap to order</Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
      {items.length > 1 ? (
        <View accessible accessibilityLabel={`Card ${index + 1} of ${items.length}`} style={{ flexDirection: "row", gap: 6, justifyContent: "center", marginTop: 12 }}>
          {items.map((it, i) => <Dot key={it.id} on={i === index} />)}
        </View>
      ) : null}
    </View>
  );
}
