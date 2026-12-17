// Second Bell — a pump.fun 6h paper-trading bot.
// Wire format: newline JSON. The harness greets us with a hello line,
// then sends batch messages (events, marks, fills, account) slot by
// slot; each batch gets one reply carrying our orders for that slot.
// Idea: most launches die within minutes, so we only pay up for coins
// where a crowd — not one wallet — is already buying, we keep tickets
// small against pool depth, and we exit on a ladder, a trailing stop,
// distribution, or boredom, whichever arrives first. Rotating through
// many coins is deliberate: the guardrail wants 20 distinct round
// trips, and the right tail only shows up if we take many shots.

type Msg = Record<string, any>;

const SOL = 1_000_000_000;
const SLOTS_IN_RUN = 54_000;         // six hours at roughly 0.4s a slot
const DISTINCT_GOAL = 26;
const MAX_HELD = 5;

interface Track {
  mint: string;
  creator: string;
  createdSlot: number;
  openPrice: number;
  price: number;
  poolSol: number;
  recent: Array<{ at: number; buy: boolean; sol: number; who: string }>;
  creatorDumped: boolean;
  graduated: boolean;
  lastSeenSlot: number;
}

interface Position {
  sinceSlot: number;
  entryPrice: number;
  bestPrice: number;
  rungsDone: number;
  orderAtSlot: number;
}

const tracks = new Map<string, Track>();
const positions = new Map<string, Position>();
const tradedMints = new Set<string>();
let startSlot = -1;
let cash = 10 * SOL;
let lastEntrySlot = -9999;
let seqOfOrders = 0;

const asNumber = (v: any): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

function trackFor(mint: string, slot: number): Track {
  let t = tracks.get(mint);
  if (!t) {
    t = {
      mint, creator: "", createdSlot: slot, openPrice: 0, price: 0,
      poolSol: 0, recent: [], creatorDumped: false, graduated: false,
      lastSeenSlot: slot,
    };
    tracks.set(mint, t);
  }
  return t;
}

function refreshPrice(t: Track, quoteReserves: any, tokenReserves: any): void {
  const q = asNumber(quoteReserves);
  const tok = asNumber(tokenReserves);
  if (q > 0 && tok > 0) {
    t.price = q / tok;
    if (t.openPrice === 0) t.openPrice = t.price;
  }
}

function onEvent(ev: Msg, batchSlot: number): void {
  const slot = typeof ev.slot === "number" ? ev.slot : batchSlot;
  if (!ev.mint) return;
  const t = trackFor(ev.mint, slot);
  if (ev.event === "CreateEvent") {
    t.creator = String(ev.creator ?? ev.user ?? "");
    t.createdSlot = slot;
    refreshPrice(t, ev.virtual_sol_reserves ?? ev.virtual_quote_reserves,
      ev.virtual_token_reserves);
  } else if (ev.event === "CompleteEvent") {
    t.graduated = true;
  } else if (ev.event === "TradeEvent") {
    if (!t.creator && ev.creator) t.creator = String(ev.creator);
    refreshPrice(t, ev.virtual_quote_reserves ?? ev.virtual_sol_reserves,
      ev.virtual_token_reserves);
    const real = asNumber(ev.real_quote_reserves ?? ev.real_sol_reserves);
    if (real > 0) t.poolSol = real / SOL;
    const sol = asNumber(ev.quote_amount ?? ev.sol_amount) / SOL;
    const who = String(ev.user ?? "");
    t.recent.push({ at: slot, buy: ev.is_buy === true, sol, who });
    if (t.recent.length > 500) t.recent.splice(0, t.recent.length - 500);
    t.lastSeenSlot = slot;
    if (ev.is_buy !== true && who !== "" && who === t.creator) {
      t.creatorDumped = true;
    }
  }
}

function onMark(mark: Msg, batchSlot: number): void {
  if (!mark.mint) return;
  const t = trackFor(mark.mint, batchSlot);
  refreshPrice(t, mark.virtual_quote_reserves, mark.virtual_token_reserves);
  const real = asNumber(mark.real_quote_reserves);
  if (real > 0) t.poolSol = real / SOL;
}

interface Flow {
  buySol: number;
  sellSol: number;
  buyCount: number;
  buyers: Map<string, number>;
}

function flowOver(t: Track, slot: number, span: number): Flow {
  const flow: Flow = { buySol: 0, sellSol: 0, buyCount: 0, buyers: new Map() };
  for (const r of t.recent) {
    if (slot - r.at > span) continue;
    if (r.buy) {
      flow.buySol += r.sol;
      flow.buyCount++;
      flow.buyers.set(r.who, (flow.buyers.get(r.who) ?? 0) + r.sol);
    } else {
      flow.sellSol += r.sol;
    }
  }
  return flow;
}

// Returns a quality score, or -1 when the coin is not buyable now.
// `urgency` (0..1) loosens the gates when rotation pace falls behind.
function quality(t: Track, slot: number, urgency: number): number {
  if (t.graduated || t.creatorDumped || t.price <= 0) return -1;
  if (tradedMints.has(t.mint) || positions.has(t.mint)) return -1;
  const age = slot - t.createdSlot;
  if (age < 8 || age > 2000 + urgency * 3400) return -1;
  if (t.poolSol < 1.2 || t.poolSol > 68) return -1;
  if (slot - t.lastSeenSlot > 45) return -1;
  const flow = flowOver(t, slot, 120);
  const total = flow.buySol + flow.sellSol;
  if (total <= 0) return -1;
  const buyShare = flow.buySol / total;
  if (flow.buySol < 1.1 - urgency * 0.6) return -1;
  if (flow.buyCount < 6) return -1;
  if (flow.buyers.size < Math.max(3, 6 - Math.floor(urgency * 3))) return -1;
  if (buyShare < 0.7 - urgency * 0.1) return -1;
  let whale = 0;
  for (const v of flow.buyers.values()) whale = Math.max(whale, v);
  if (whale > flow.buySol * 0.45) return -1;
  const lift = t.openPrice > 0 ? t.price / t.openPrice - 1 : 0;
  if (lift < 0.18 - urgency * 0.14 || lift > 2.6) return -1;
  // Prefer broad crowds, deep pools, young coins, moderate lift.
  return Math.min(flow.buyers.size, 16) * 0.16
    + buyShare * 1.9
    + Math.min(flow.buySol, 7) * 0.22
    + Math.min(t.poolSol, 36) / 36 * 0.8
    + (1 - Math.min(age, 2000) / 2000) * 0.6
    - Math.max(0, lift - 1.2) * 0.35;
}

const RUNGS: Array<{ gain: number; fraction: number }> = [
  { gain: 0.55, fraction: 0.3 },
  { gain: 1.4, fraction: 0.4 },
  { gain: 3.2, fraction: 0.5 },
];

function exitOrders(batch: Msg, slot: number): Msg[] {
  const orders: Msg[] = [];
  const heldList: Msg[] = batch.account?.positions ?? [];
  for (const heldPos of heldList) {
    const t = tracks.get(heldPos.mint);
    const pos = positions.get(heldPos.mint);
    if (!t || !pos || t.price <= 0) continue;
    if (pos.entryPrice <= 0) pos.entryPrice = t.price;
    pos.bestPrice = Math.max(pos.bestPrice, t.price);
    if (pos.orderAtSlot >= 0 && slot - pos.orderAtSlot < 12) continue;
    const gain = t.price / pos.entryPrice - 1;
    const heldFor = slot - pos.sinceSlot;
    const flow = flowOver(t, slot, 75);
    const dumping = flow.sellSol > 0.8 && flow.sellSol > flow.buySol * 2.4
      && t.price < pos.bestPrice * 0.88;
    let fraction = 0;
    if (t.graduated || t.creatorDumped || dumping) fraction = 1;
    else if (gain <= -0.3) fraction = 1;
    else if (gain >= 0.4 && t.price <= pos.bestPrice * 0.7) fraction = 1;
    else if (heldFor > 4200) fraction = 1;
    else if (heldFor > 850 && gain < 0.22) fraction = 1;
    else if (pos.rungsDone < RUNGS.length
        && gain >= RUNGS[pos.rungsDone].gain) {
      fraction = RUNGS[pos.rungsDone].fraction;
      pos.rungsDone++;
    }
    if (fraction <= 0) continue;
    const total = BigInt(heldPos.token_amount ?? "0");
    if (total <= 0n) continue;
    const amount = fraction >= 1
      ? total
      : (total * BigInt(Math.round(fraction * 1000))) / 1000n;
    if (amount <= 0n) continue;
    orders.push({
      side: "sell",
      client_id: `s${++seqOfOrders}`,
      mint: heldPos.mint,
      token_amount: amount.toString(),
      max_slippage_bps: 2600,
    });
    pos.orderAtSlot = slot;
  }
  return orders;
}

function entryOrders(batch: Msg, slot: number, room: number): Msg[] {
  if (room <= 0 || slot - lastEntrySlot < 30) return [];
  const progress = Math.min(1, (slot - startSlot) / SLOTS_IN_RUN);
  const behindBy = DISTINCT_GOAL * progress - tradedMints.size;
  const urgency = Math.min(1,
    Math.max(0, behindBy) / 7 + Math.max(0, progress - 0.7) * 1.8);
  const candidates: Array<{ score: number; t: Track }> = [];
  for (const t of tracks.values()) {
    const score = quality(t, slot, urgency);
    if (score > 0) candidates.push({ score, t });
  }
  candidates.sort((a, b) => b.score - a.score
    || (a.t.mint < b.t.mint ? -1 : 1));
  const orders: Msg[] = [];
  for (const { score, t } of candidates) {
    if (orders.length >= room) break;
    // 100 bps of real reserves is the cap; 85 bps leaves latency room.
    // Stronger crowds earn a bigger ticket, weak ones stay exploratory.
    const conviction = score >= 4.6 ? 0.42 : score >= 3.8 ? 0.3 : 0.2;
    const byDepth = Math.floor(t.poolSol * 0.0085 * SOL);
    const byCash = Math.floor(cash * 0.2);
    const ticket = Math.min(Math.floor(conviction * SOL), byDepth, byCash);
    if (ticket < Math.floor(0.035 * SOL)) continue;
    orders.push({
      side: "buy",
      client_id: `e${++seqOfOrders}`,
      mint: t.mint,
      quote_lamports: String(ticket),
      max_slippage_bps: 2000,
    });
    tradedMints.add(t.mint);
    positions.set(t.mint, {
      sinceSlot: slot, entryPrice: t.price, bestPrice: t.price,
      rungsDone: 0, orderAtSlot: slot,
    });
    cash -= ticket;
    lastEntrySlot = slot;
    if (urgency < 0.8) break;   // stagger entries across slots
  }
  return orders;
}

function handleBatch(batch: Msg): Msg[] {
  const slot: number = batch.slot ?? 0;
  if (startSlot < 0) startSlot = slot;
  cash = asNumber(batch.account?.cash_lamports) || cash;
  const heldList: Msg[] = batch.account?.positions ?? [];
  const heldMints = new Set(heldList.map((p) => p.mint));
  for (const mint of [...positions.keys()]) {
    if (!heldMints.has(mint)) positions.delete(mint);
  }
  for (const p of heldList) {
    if (!positions.has(p.mint)) {
      const t = tracks.get(p.mint);
      positions.set(p.mint, {
        sinceSlot: slot,
        entryPrice: t ? t.price : 0,
        bestPrice: t ? t.price : 0,
        rungsDone: 0,
        orderAtSlot: -1,
      });
    }
    tradedMints.add(p.mint);
  }
  for (const fill of batch.fills ?? []) {
    const pos = positions.get(fill.mint);
    if (pos) pos.orderAtSlot = -1;
    if (fill.side === "buy" && fill.status === "filled") {
      tradedMints.add(fill.mint);
    }
  }
  const exits = exitOrders(batch, slot);
  const room = MAX_HELD - heldList.length + exits.length;
  const entries = entryOrders(batch, slot, room);
  return [...exits, ...entries].slice(0, 16);
}

let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  pending += chunk;
  let cut = pending.indexOf("\n");
  while (cut >= 0) {
    const line = pending.slice(0, cut).trim();
    pending = pending.slice(cut + 1);
    cut = pending.indexOf("\n");
    if (line === "") continue;
    let msg: Msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === "hello") {
      cash = asNumber(msg.capital?.lamports) || cash;
      continue;
    }
    if (msg.type !== "batch") continue;
    const slot: number = msg.slot ?? 0;
    for (const ev of msg.events ?? []) onEvent(ev, slot);
    for (const mark of msg.marks ?? []) onMark(mark, slot);
    let orders: Msg[] = [];
    try { orders = handleBatch(msg); } catch { orders = []; }
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    if (tracks.size > 7000) {
      for (const [mint, t] of tracks) {
        if (!positions.has(mint) && slot - t.lastSeenSlot > 5000) {
          tracks.delete(mint);
        }
      }
    }
  }
});
