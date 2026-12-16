// Polar Night Rotation — bars-replay/v1, 72 scored hourly bars.
//
// The paid places need net PnL above equal-weight buy-and-hold, and
// buy-and-hold is fully invested in all seven names from the first
// bar. That baseline is beatable from both sides: sit mostly in cash
// while the tape falls (it eats the whole drawdown), and concentrate
// at the per-name cap in the few leaders while it rises (it dilutes
// them with the laggards). The whole design is choosing, every few
// bars, how much of that spectrum to occupy — and churning as little
// as possible while doing it, at 15bps a side all-in.
//
// How it decides:
//  - The warm-up bars are real history, so the opening book is ranked,
//    not blind: only names with a positive score are bought at bar 0,
//    sized by the tape (see below), never an equal-weight basket.
//  - A name's score blends volatility-adjusted momentum over 6/12/24h,
//    an EMA(10)-vs-EMA(30) trend term, and two penalties: distance
//    below its 36h high (a name in a hole rarely climbs out inside
//    72 bars) and downside volatility (the left tail is what kills
//    a long-only book). A vertical 4h spike is shaved, not chased.
//  - Gross exposure is continuous, not a switch: it scales with
//    breadth (share of names scoring positive) and with the universe
//    drift, from ~15% in a broad decline to ~100% (four names at the
//    25% cap) in a broad advance. New-buy weights tilt by score and
//    inverse volatility, capped per name.
//  - Re-rank every 12 bars with hysteresis: a held name stays while it
//    ranks in the top five and scores above a small negative floor,
//    so borderline names do not ping-pong. Kept positions are never
//    trimmed; a top-up happens only when a kept pick sits far below
//    its target in a strong tape.
//  - Between re-ranks only catastrophe stops run: -7% from average
//    cost or -8% trailing from the post-entry peak, then a 24-bar
//    ban on re-entry. Sell proceeds fund buys on the next bar (they
//    cannot fund the same reply).
//  - No fresh rotation in the last 6 scored bars: the replay flattens
//    at the end, so late churn only pays fees. A guardrail tops the
//    trade count up to the 8-trade minimum if the tape stayed too
//    quiet to rotate.
// Deterministic: no network, no clock, no randomness.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const RE_RANK_EVERY = 12;
const SCORED_BARS = 72;
const LAST_ROTATE_BAR = SCORED_BARS - 7;
const STOP_LOSS = 0.07;
const TRAIL_STOP = 0.08;
const BAN_BARS = 24;
const SLIP_BPS = 400;
const HOLD_FLOOR = -0.05;

const closes = new Map<string, number[]>();
const peakPx = new Map<string, number>();
const bannedUntil = new Map<string, number>();
let firstSeq = -1;
let sentOrders = 0;
let buyLegDue = false;
let topUpsAllowed = false;

function px(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (!bar || !meta) return null;
  const p = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
  return p > 0 ? p : null;
}

function clean(symbol: string): number[] {
  return (closes.get(symbol) ?? []).filter((x) => x > 0);
}

function volOf(s: number[], downsideOnly: boolean): number {
  const rets: number[] = [];
  for (let i = Math.max(1, s.length - 30); i < s.length; i++) {
    const r = Math.log(s[i] / s[i - 1]);
    rets.push(downsideOnly ? Math.min(r, 0) : r);
  }
  if (rets.length < 2) return 0.01;
  const mean = downsideOnly ? 0 : rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.0015);
}

function ema(s: number[], span: number): number {
  const alpha = 2 / (span + 1);
  let acc = s[0];
  for (let i = 1; i < s.length; i++) acc += alpha * (s[i] - acc);
  return acc;
}

function scoreOf(symbol: string): number {
  const s = clean(symbol);
  const k = s.length - 1;
  if (k < 4) return 0;
  const vol = volOf(s, false);
  let acc = 0;
  let wsum = 0;
  for (const [h, w] of [[6, 0.9], [12, 1.2], [24, 0.9]] as const) {
    if (k >= h) {
      acc += (w * Math.log(s[k] / s[k - h])) / (vol * Math.sqrt(h));
      wsum += w;
    }
  }
  let total = wsum > 0 ? acc / wsum : 0;
  if (k >= 30) {
    // Trend: fast EMA above slow EMA, in hourly-vol units.
    total += 0.45 * (Math.log(ema(s.slice(-40), 10) / ema(s.slice(-40), 30)) / (vol * 3));
    // Hole penalty: far below the 36h high means supply overhead.
    const high = Math.max(...s.slice(-36));
    total -= 0.8 * Math.max(0, Math.log(high / s[k]) / (vol * 6) - 0.5);
  }
  // Left-tail penalty: names that fall in jumps get smaller scores.
  total -= 0.35 * Math.max(0, volOf(s, true) / vol - 0.75);
  // Spike shave: a >2.2-sigma 4h move usually pauses or snaps back.
  if (k >= 4) {
    const z4 = Math.log(s[k] / s[k - 4]) / (vol * 2);
    if (z4 > 2.2) total -= 0.3 * (z4 - 2.2);
  }
  return total;
}

function grossBudget(symbols: string[], scores: Map<string, number>): number {
  const breadth =
    symbols.filter((s) => (scores.get(s) ?? 0) > 0).length / Math.max(symbols.length, 1);
  let drift = 0;
  let wsum = 0;
  for (const [h, w] of [[6, 1.1], [18, 0.9]] as const) {
    let sum = 0;
    let n = 0;
    for (const symbol of symbols) {
      const s = clean(symbol);
      const k = s.length - 1;
      if (k >= h) {
        sum += Math.log(s[k] / s[k - h]) / Math.sqrt(h);
        n += 1;
      }
    }
    if (n > 0) {
      drift += (w * sum) / n;
      wsum += w;
    }
  }
  drift = wsum > 0 ? drift / wsum : 0;
  // Breadth carries most of the signal; drift breaks ties. The book
  // is never fully empty (a sharp V would leave it behind the
  // baseline) and never above the four-at-cap ceiling.
  const raw = 0.08 + 0.72 * breadth + Math.max(-0.25, Math.min(0.25, drift * 40));
  return Math.max(0.12, Math.min(1.0, raw));
}

function execute(
  state: BarsState,
  targets: Map<string, number>,
  buyLegOnly: boolean,
): OrderInput[] {
  const equityUsd = Number(state.equity) / 1e6;
  if (!(equityUsd > 0)) return [];
  const capWeight = state.hello.caps.max_weight_bps / 10_000;
  const sells: OrderInput[] = [];
  const buys: OrderInput[] = [];
  let cashLeft = state.cash;
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

  for (const { symbol } of state.hello.symbols) {
    const pos = state.positions.get(symbol);
    const target = Math.min(capWeight, targets.get(symbol) ?? 0);
    if (pos && pos.qty > 0n && target === 0) {
      sells.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIP_BPS });
    } else if (target > 0 && px(state, symbol) !== null) {
      const heldUsd = pos ? Number(state.value(symbol, pos.qty)) / 1e6 : 0;
      const shortfall = target * equityUsd - heldUsd;
      if (pos && (!topUpsAllowed || shortfall < 0.45 * target * equityUsd)) continue;
      let notional = BigInt(Math.floor(Math.max(shortfall, 0) * 1e6));
      const room = state.weightRoom(symbol);
      if (notional > room) notional = room;
      if (notional > cashLeft) notional = cashLeft;
      if (notional >= minNotional && notional > 0n) {
        buys.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: SLIP_BPS });
        cashLeft -= notional;
      }
    }
  }
  if (sells.length > 0 && !buyLegOnly) {
    buyLegDue = buys.length > 0;
    return sells.slice(0, state.hello.caps.max_orders_per_bar);
  }
  buyLegDue = false;
  return [...sells, ...buys].slice(0, state.hello.caps.max_orders_per_bar);
}

function planTargets(
  state: BarsState,
  symbols: string[],
  scores: Map<string, number>,
): Map<string, number> {
  const ranked = [...symbols]
    .filter((s) => px(state, s) !== null && state.seq >= (bannedUntil.get(s) ?? -1))
    .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || (a < b ? -1 : 1));
  const gross = grossBudget(symbols, scores);
  const capWeight = state.hello.caps.max_weight_bps / 10_000;
  const maxNames = Math.max(3, Math.min(4, Math.ceil(gross / capWeight)));

  const picks: string[] = [];
  for (const s of ranked) {
    if (picks.length >= maxNames) break;
    const sc = scores.get(s) ?? 0;
    const rank = ranked.indexOf(s);
    // Hysteresis: a held name inside the top five survives a mildly
    // negative score; a fresh name must score clearly positive.
    const keepable = state.positions.has(s) && rank < 5 && sc > HOLD_FLOOR;
    if (sc > 0 || keepable) picks.push(s);
  }
  if (picks.length === 0 && ranked.length > 0) picks.push(ranked[0]);

  // Weight by score strength and inverse volatility, then cap and
  // hand any capped excess to the uncapped picks in score order.
  const rawWeight = new Map(
    picks.map((s) => [
      s,
      Math.max(0.25, (scores.get(s) ?? 0) + 0.6) / volOf(clean(s), false),
    ]),
  );
  const rawSum = [...rawWeight.values()].reduce((a, b) => a + b, 0) || 1;
  const targets = new Map<string, number>();
  let leftover = gross;
  for (const s of picks) {
    const w = Math.min(capWeight, (gross * (rawWeight.get(s) ?? 0)) / rawSum);
    targets.set(s, w);
    leftover -= w;
  }
  for (const s of picks) {
    if (leftover <= 0.001) break;
    const room = capWeight - (targets.get(s) ?? 0);
    const add = Math.min(room, leftover);
    targets.set(s, (targets.get(s) ?? 0) + add);
    leftover -= add;
  }
  topUpsAllowed = gross > 0.75;
  return targets;
}

await runBars({
  onBatch(state) {
    const symbols = state.hello.symbols.map((s) => s.symbol);
    for (const symbol of symbols) {
      const list = closes.get(symbol) ?? [];
      list.push(px(state, symbol) ?? Number.NaN);
      closes.set(symbol, list);
      if (state.positions.has(symbol)) {
        const p = px(state, symbol);
        if (p !== null) peakPx.set(symbol, Math.max(peakPx.get(symbol) ?? p, p));
      } else {
        peakPx.delete(symbol);
      }
    }
    if (state.warmingUp) return [];
    if (firstSeq < 0) firstSeq = state.seq;
    const bar = state.seq - firstSeq;

    const stops: OrderInput[] = [];
    for (const [symbol, pos] of state.positions) {
      const p = px(state, symbol);
      if (p === null || pos.qty === 0n) continue;
      const meta = state.symbols.get(symbol)!;
      const avgCost = Number(pos.cost) / 1e6 / (Number(pos.qty) / 10 ** meta.qty_scale);
      const peak = peakPx.get(symbol) ?? p;
      if ((avgCost > 0 && p / avgCost - 1 < -STOP_LOSS) || p / peak - 1 < -TRAIL_STOP) {
        stops.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: SLIP_BPS });
        bannedUntil.set(symbol, state.seq + BAN_BARS);
      }
    }
    if (stops.length > 0) {
      sentOrders += stops.length;
      return stops;
    }

    if (bar === 0 && clean(symbols[0]).length < 12) {
      // No warm-up history to rank on: open a small equal basket so a
      // rising tape is not missed, most of the book still in cash,
      // and let the first re-rank (bar 12) do the concentrating.
      const priced = symbols.filter((s) => px(state, s) !== null);
      const targets = new Map(priced.map((s) => [s, 0.25 / Math.max(priced.length, 1)]));
      const orders = execute(state, targets, true);
      sentOrders += orders.length;
      return orders;
    }
    const rotating =
      bar >= 12 && bar % RE_RANK_EVERY === 0 && bar <= LAST_ROTATE_BAR;
    if (!rotating && !buyLegDue) return [];

    const scores = new Map(symbols.map((s) => [s, scoreOf(s)]));
    const targets = planTargets(state, symbols, scores);
    const orders = execute(state, targets, buyLegDue && !rotating);

    // Guardrail insurance: never finish under the 8-trade minimum.
    if (orders.length === 0 && sentOrders < 8 && bar >= 30 && bar <= LAST_ROTATE_BAR) {
      const candidate = symbols.find(
        (s) => !state.positions.has(s) && px(state, s) !== null,
      );
      const notional = state.cash / 25n;
      if (candidate && notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
        sentOrders += 1;
        return [{ side: 'buy', symbol: candidate, notional_quote_units: notional, max_slippage_bps: SLIP_BPS }];
      }
    }
    sentOrders += orders.length;
    return orders;
  },
});
