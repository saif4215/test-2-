// Small perks that need no server: the weekly streak. Plain functions, tested in Node.

const DAY = 86400000;
/** Midnight at the start of the Monday of the week that `ms` is in, in the phone's own time zone. */
export function weekStart(ms) {
  const d = new Date(ms);
  const day = (d.getDay() + 6) % 7;   // Monday = 0
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - day).getTime();
}
/** Weeks are counted as whole steps (the Monday's calendar date taken as UTC), so a daylight-saving change or a time zone can never split or merge one. */
const weekIndex = (ms) => {
  const d = new Date(ms), day = (d.getDay() + 6) % 7;
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() - day) / (7 * DAY));
};

/** The streak milestones people can aim for. */
export const STREAK_GOALS = [2, 4, 8, 12, 26, 52];

/**
 * The weekly streak from the orders placed in the app (history is newest first, each with `at`): how many weeks in a row (Monday to Sunday)
 * have an order, counting back from this week. If nothing was ordered yet this week but last week had an order, the streak is still alive: order before Sunday ends to keep it.
 * Returns { weeks, alive, thisWeek, days, daysLeft, next }:
 *   days: seven true/false, Monday first, for this week's orders;  daysLeft: days left this week including today;  next: the next milestone, or 0.
 */
export function weekStreak(history, now = Date.now()) {
  const stamps = (Array.isArray(history) ? history : []).map((h) => Number(h && h.at)).filter((t) => Number.isFinite(t) && t > 0 && t <= now + DAY);
  const days = [false, false, false, false, false, false, false];
  const start = weekStart(now), nowWeek = weekIndex(now);
  for (const t of stamps) if (weekStart(t) === start) days[(new Date(t).getDay() + 6) % 7] = true;
  const weeks = new Set(stamps.map(weekIndex));
  const thisWeek = weeks.has(nowWeek);
  let n = 0, w = thisWeek ? nowWeek : nowWeek - 1;
  while (weeks.has(w)) { n += 1; w -= 1; }
  const daysLeft = 7 - ((new Date(now).getDay() + 6) % 7);
  return { weeks: n, alive: n > 0, thisWeek, days, daysLeft, next: STREAK_GOALS.find((g) => g > n) || 0 };
}

/** What to say under the streak: plain and honest (no reward is promised, it is only a streak). */
export function streakLine(s) {
  if (!s.alive) return "";
  if (s.weeks === 1 && s.thisWeek) return "Your first week. Order again next week to start a streak.";
  if (!s.thisWeek) return s.daysLeft === 1 ? "Order today to keep your streak going." : `Order in the next ${s.daysLeft} days to keep your streak going.`;
  const more = s.next ? s.next - s.weeks : 0;
  return more ? `${more} more ${more === 1 ? "week" : "weeks"} to reach ${s.next}.` : "What a run. Thank you for coming so often!";
}

/** The three steps of "How it works" on Home. When customers pay in the app the middle step says so; otherwise they pay at the counter. */
export function howItWorks(paysInApp) {
  return [
    { icon: "restaurant-outline", title: "Pick", text: "Choose your food and drinks, and make them your way." },
    paysInApp ? { icon: "card-outline", title: "Pay", text: "Pay right here with a card, Apple Pay or Google Pay." } : { icon: "receipt-outline", title: "Send", text: "Send your order. You pay at the counter." },
    { icon: "bag-check-outline", title: "Pick up", text: "Watch the cup fill, then walk in and grab it." },
  ];
}

// ── "your usual", by the time of day ──────────────────────────────────────────────────────────────
/** The part of the day an hour belongs to, in the phone's own time. */
export function daypartOf(ms) {
  const h = new Date(ms).getHours();
  if (h >= 5 && h < 11) return { id: "morning", title: "Your usual morning pick" };
  if (h >= 11 && h < 15) return { id: "midday", title: "Your usual lunch pick" };
  if (h >= 15 && h < 19) return { id: "afternoon", title: "Your usual afternoon pick" };
  return { id: "evening", title: "Your usual evening pick" };
}

/**
 * What this customer usually orders at this time of day, from the orders in their history (newest first, each with `at` and `lines`):
 * the same item made the same way, ordered in this part of the day at least `minTimes` different times (once per order). Ties go to the most recent. null when nothing repeats.
 */
export function usualForNow(history, now = Date.now(), minTimes = 2) {
  const part = daypartOf(now), seen = new Map();
  for (const o of Array.isArray(history) ? history : []) {
    if (!o || !Number.isFinite(Number(o.at)) || daypartOf(Number(o.at)).id !== part.id || !Array.isArray(o.lines)) continue;
    const inThisOrder = new Set();
    for (const l of o.lines) {
      if (!l || typeof l.id !== "string") continue;
      const key = `${l.id}|${JSON.stringify(l.choice || {})}`;
      if (inThisOrder.has(key)) continue;
      inThisOrder.add(key);
      const cur = seen.get(key);
      if (cur) cur.count += 1; else seen.set(key, { id: l.id, choice: l.choice || undefined, count: 1, latest: Number(o.at) });
    }
  }
  let best = null;
  for (const c of seen.values()) if (c.count >= minTimes && (!best || c.count > best.count || (c.count === best.count && c.latest > best.latest))) best = c;
  return best ? { part, id: best.id, choice: best.choice, count: best.count } : null;
}
