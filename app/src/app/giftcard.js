import { useEffect, useRef, useState } from "react";
import { Platform, Share, Text, View } from "react-native";
import { Stack, router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Body, Button, Card, Chip, Field, H1, Small } from "../components/ui";
import { FormShell, SendError } from "../components/FormShell";
import { Celebrate } from "../components/Celebrate";
import { PayForm } from "../components/PayForm";
import { money } from "../lib/order";
import { buildPickup, giftAmount, groupedNumber, keyFor } from "../lib/order-util";
import { sendGiftSale, useOrderingConfig } from "../lib/ordering";
import { useMemory } from "../lib/memory";
import { useSite } from "../lib/site";
import { openLink } from "../lib/links";
import { success, warn } from "../lib/haptics";
import { colors, fonts } from "../theme";

/**
 * Buy a gift card: choose an amount, say who it is from (and, if you like, who it is for), pay with Square, and get the card number at once.
 * The card is made and activated in the café's Square for exactly the payment. If the café's server cannot do this (not switched on, or no payment in the app) the screen says so.
 */
export default function BuyGiftCard() {
  const { giftSales, payments, on } = useOrderingConfig();
  const { business } = useSite();
  const { contact, rememberContact } = useMemory();
  const [mode, setMode] = useState(2500), [custom, setCustom] = useState("");
  const [v, setV] = useState({ name: "", phone: "", recipientName: "", recipientEmail: "", message: "" });
  const [errors, setErrors] = useState({}), [state, setState] = useState({ busy: false, error: "" }), [done, setDone] = useState(null), [copied, setCopied] = useState(false);
  const key = useRef(null);
  useEffect(() => { setV((cur) => ({ ...cur, name: cur.name || contact.name, phone: cur.phone || contact.phone })); }, [contact.name, contact.phone]);   // what the app remembers fills in once it has loaded
  const set = (k) => (t) => { setV((cur) => ({ ...cur, [k]: t })); if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined })); setState((s) => (s.error && !s.busy ? { ...s, error: "" } : s)); };
  const limits = giftSales || { min: 500, max: 20000, amounts: [] };
  const amount = giftAmount(mode, custom, limits);

  async function submit(tokenize) {
    if (amount.cents < limits.min) { setState({ busy: false, error: amount.error || "Choose an amount." }); return; }
    const built = buildPickup({ name: v.name, phone: v.phone, note: "" });
    const bad = { ...built.errors };
    const email = v.recipientEmail.trim();
    if (email && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(email)) bad.recipientEmail = "That email address doesn't look right.";
    setErrors(bad);
    if (Object.keys(bad).length) { setState({ busy: false, error: "Please check the highlighted fields." }); return; }
    const body = { amountCents: amount.cents, name: built.fields.name, phone: built.fields.phone, recipientName: v.recipientName.trim(), recipientEmail: email, message: v.message.trim() };
    key.current = keyFor(key.current, body);
    setState({ busy: true, error: "" });
    const t = tokenize ? await tokenize() : { ok: false, error: "Please enter your card details." };
    if (!t.ok) { warn(); setState({ busy: false, error: t.error }); return; }
    const res = await sendGiftSale({ ...body, idempotencyKey: key.current.key, paymentToken: t.token });
    if (!res.ok) { warn(); if (res.newKey) key.current = null; setState({ busy: false, error: res.error }); return; }
    success();
    rememberContact(built.fields.name, v.phone.trim());
    setState({ busy: false, error: "" });
    setDone({ ...res, forName: v.recipientName.trim(), email, phone: built.fields.phone, buyer: built.fields.name });
  }

  async function share() {
    const text = `${done.buyer} sent you a ${business.name} gift card worth ${money(done.amountCents)}.\nCard number: ${groupedNumber(done.gan)}\nShow it at ${business.name} to use it.`;
    try {
      if (Platform.OS !== "web") await Share.share({ message: text });
      else if (typeof navigator !== "undefined" && navigator.share) await navigator.share({ title: `${business.name} gift card`, text });
      else { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    } catch { /* the share sheet was closed, or sharing is not available here */ }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(groupedNumber(done.gan)); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* no clipboard here */ }
  }

  if (done) {
    return (
      <FormShell>
        <Stack.Screen options={{ title: "Gift card" }} />
        <Celebrate play={done.delivered ? 1 : 0} />
        {done.delivered ? (
          <View style={{ gap: 14, paddingTop: 10 }}>
            <H1>Your gift card is ready</H1>
            <Card style={{ padding: 20, gap: 8, backgroundColor: colors.espresso }}>
              <Text style={{ fontSize: 13, fontWeight: "800", letterSpacing: 1.6, textTransform: "uppercase", color: "#E8C46A" }}>Maruf Cafe gift card</Text>
              <Text style={{ fontFamily: fonts.display, fontSize: 40, lineHeight: 46, color: colors.onDark }}>{money(done.amountCents)}</Text>
              <Text accessibilityLabel={`Card number ${groupedNumber(done.gan).split("").join(" ")}`} selectable style={{ fontSize: 24, fontWeight: "800", letterSpacing: 2, color: colors.onDark }}>{groupedNumber(done.gan)}</Text>
            </Card>
            <Body>Show this number at the café to use it. It is also saved by Square, so the balance can be checked on the Contact tab.</Body>
            {done.emailed ? <Small style={{ color: colors.success, fontWeight: "800" }}>We emailed the card to {done.email}.</Small> : null}
            <Button title={copied ? "Copied" : "Copy the number"} variant="gold" icon={copied ? "checkmark" : "copy-outline"} onPress={copy} />
            <Button title="Share it with someone" variant="outline" icon="share-outline" onPress={share} />
            <Small>Keep this number safe: anyone who has it can use the card.</Small>
            <Button title="Done" variant="primary" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
          </View>
        ) : (
          <View style={{ gap: 14, paddingTop: 10 }}>
            <View style={{ width: 70, height: 70, borderRadius: 35, backgroundColor: colors.goldSoft, alignItems: "center", justifyContent: "center" }}><Ionicons name="time-outline" size={34} color={colors.goldText} /></View>
            <H1>You paid. We're finishing your card</H1>
            <Body>Your payment of {money(done.amountCents)} went through, and you will not be charged again. The café was told, and will call you at {done.phone.replace(/^\+1/, "")} with your card number.</Body>
            <Button title={`Call ${business.name}`} variant="outline" icon="call-outline" onPress={() => openLink(`tel:${business.phoneTel}`)} />
            <Button title="Done" variant="primary" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
          </View>
        )}
      </FormShell>
    );
  }

  if (on === null) return <FormShell><Stack.Screen options={{ title: "Gift card" }} /><Small>Loading…</Small></FormShell>;
  if (!giftSales || !payments) {
    return (
      <FormShell>
        <Stack.Screen options={{ title: "Gift card" }} />
        <H1>Gift cards</H1>
        <Body>Gift cards can't be bought in the app right now. Please ask at the café.</Body>
        {business.giftCardsUrl ? <Button title="Buy a gift card" variant="gold" icon="open-outline" onPress={() => openLink(business.giftCardsUrl)} /> : null}
      </FormShell>
    );
  }
  return (
    <FormShell>
      <Stack.Screen options={{ title: "Gift card" }} />
      <H1>Buy a gift card</H1>
      <Body>Pay here and the card number is yours straight away. Send it to a friend, or keep it for yourself.</Body>
      <View accessibilityRole="radiogroup" accessibilityLabel="Amount" style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {limits.amounts.map((c) => <Chip key={c} label={money(c)} active={mode === c} onPress={() => { setMode(c); setCustom(""); }} />)}
        <Chip label="Other" active={mode === "custom"} onPress={() => setMode("custom")} />
      </View>
      {mode === "custom" ? <Field label="Amount in dollars" value={custom} onChangeText={setCustom} keyboardType="number-pad" placeholder="30" error={amount.error} hint={`From ${money(limits.min)} to ${money(limits.max)}, in whole dollars.`} /> : null}
      <Card style={{ padding: 16, gap: 12 }}>
        <Text style={{ fontSize: 16, fontWeight: "800", color: colors.ink }}>From you</Text>
        <Field label="Your name" required value={v.name} onChangeText={set("name")} error={errors.name} autoComplete="name" textContentType="name" maxLength={60} />
        <Field label="Your phone number" required value={v.phone} onChangeText={set("phone")} error={errors.phone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" hint="Only so the café can reach you about this gift card." />
      </Card>
      <Card style={{ padding: 16, gap: 12 }}>
        <Text style={{ fontSize: 16, fontWeight: "800", color: colors.ink }}>For someone else? (optional)</Text>
        <Field label="Their name" value={v.recipientName} onChangeText={set("recipientName")} maxLength={60} />
        <Field label="Their email" value={v.recipientEmail} onChangeText={set("recipientEmail")} error={errors.recipientEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} hint="If you add it, the café emails them the card (when the café has email set up). You also get the number here." />
        <Field label="A message" multiline value={v.message} onChangeText={set("message")} maxLength={200} placeholder="Happy birthday!" />
      </Card>
      <SendError message={state.error} />
      <PayForm payments={payments} totalCents={amount.cents} disabled={amount.cents < limits.min} busy={state.busy} onSubmit={submit} action="buy the gift card" />
      <Small>A gift card is not taxed. It can be used at Maruf Cafe.</Small>
    </FormShell>
  );
}
