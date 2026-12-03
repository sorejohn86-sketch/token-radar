// Token Radar — scoring model, second revision of the radar.
//
// The job of this file is small to state and easy to get wrong: turn one
// sealed snapshot into a ranked board of protocols that have no token yet.
// Everything below is derived from the snapshot itself. There is no list of
// favourite names, no hand-tuned bump for any protocol, and no outside data.
//
// A protocol earns its place from four numbers only:
//   * how big it is (TVL),
//   * whether it is growing or shrinking this week,
//   * how long it has existed without launching a token, and
//   * how many chains it runs on.
// Those four numbers are combined by scoreOne() below. The dashboard in
// dashboard/app.js repeats the same arithmetic in plain JavaScript, so a
// reader can check any row by hand and get the same answer the board has.
//
// The board itself has two parts. The watchlist is the floor: every slug on
// it is ranked, no matter what. Under the floor, the early radar adds the
// strongest pre-token protocols by TVL that pass the launch test in
// isLaunchCandidate(). Protocols that already trade are never ranked; they
// are listed separately, with their market caps, in liveRows().

/** One protocol record from the sealed snapshot — the ten fields it carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The snapshot document as a whole. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The tunable numbers of the model, exactly as the dashboard prints them. */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_cap: number;
}

/** radar-2's constants. Change a number here and the whole board moves. */
export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.8,
  growth_floor: -80,
  growth_cap: 150,
  maturity_floor: 0.5,
  maturity_range: 0.5,
  maturity_days: 1460,
  unknown_age_days: 180,
  chain_step: 0.04,
  chain_cap: 3,
};

/** The version string the dashboard shows next to the model name. */
export const MODEL_VERSION = 'radar-2';

/** Early-radar capacity: how many sub-floor pre-token rows we carry, by TVL. */
export const EARLY_ROWS = 260;

/** Live view capacity: how many already-trading protocols we list, by mcap. */
export const LIVE_ROWS = 24;

/** One step of a farm plan: what to do, what it costs, how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A single row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_usd: number;
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chains_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The compact row the dashboard renders; the farm plan is built in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  base_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chains_multiplier: number;
}

/** A protocol that already trades: the market prices it, not the model. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs in one object. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist: string[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Thrown when the snapshot file is not shaped the way the model expects. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** Milliseconds in one day, for turning date gaps into day counts. */
const DAY_MS = 86_400_000;

/** Keep a number inside [lo, hi]. */
function clampNum(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

/** A finite number, or `fallback` when the value is missing or not a number. */
function toFiniteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Round to four decimal places, for the multipliers the board prints. */
function roundTo4(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

/**
 * Whole days from `listedAt` up to `asOf`, never negative.
 * Returns null when either date is missing or does not parse.
 */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const end = Date.parse(asOf + 'T00:00:00Z');
  const start = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  const gap = Math.floor((end - start) / DAY_MS);
  return gap < 0 ? 0 : gap;
}

/**
 * Score one protocol. The formula, in words:
 *   base      = TVL x 0.25 — the size of the business a token would price.
 *   growth    = the 7-day change, clamped to [-80, 150], so one wild week
 *               can neither crown a protocol nor bury a large one.
 *   growthMul = 1 + growth% x 0.8.
 *   maturity  = 0.5 + 0.5 x min(age, 1460) / 1460 — the pent-up wait. A
 *               protocol with no listing date is treated as 180 days old.
 *   chainsMul = 1 + 0.04 x min(chains - 1, 3) — reach, capped so it nudges.
 *   implied   = max(1, round(base x growthMul x maturity x chainsMul)).
 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
): {
  implied: number;
  base: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainsMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const growthPct = clampNum(toFiniteOr(protocol.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageUsed = age === null ? model.unknown_age_days : age;
  const maturedDays = clampNum(ageUsed, 0, model.maturity_days);
  const maturityMult = model.maturity_floor + (maturedDays / model.maturity_days) * model.maturity_range;
  const chainList = Array.isArray(protocol.chains) ? protocol.chains : [];
  const extraChains = clampNum(chainList.length - 1, 0, model.chain_cap);
  const chainsMult = 1 + model.chain_step * extraChains;
  const base = protocol.tvl_usd * model.base_multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainsMult));
  return { implied, base, growthPct, growthMult, maturityMult, chainsMult, age };
}

/** A name ending in a version number is a pool of another protocol. */
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word that marks a wrapped or staked product of a traded token. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** An exchange name at the start of a protocol name. */
const EXCHANGE_NAME = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/**
 * Categories that are a product of a token that already trades, never a
 * launch of their own — so they can never be an early-radar row.
 */
const BLOCKED_CATEGORIES = new Set([
  'CEX',
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
]);

/** True when the snapshot records no token at all for this protocol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * True when a protocol may be ranked by the early radar: it has no token,
 * and it is not a wrapped, staked, bridged or versioned repackaging of a
 * token that already trades. Watchlist rows are not filtered this way — the
 * watchlist is the floor, and the gate's coverage row is never gambled.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && BLOCKED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED_NAME.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_NAME.test(p.name)) return false;
  return true;
}

/** Index the snapshot's protocols by slug for O(1) watchlist lookups. */
function buildSlugIndex(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  const index = new Map<string, SnapshotProtocol>();
  for (const p of protocols) index.set(p.slug, p);
  return index;
}

/** Compare two protocols by TVL, strongest first, slug as the tie-break. */
function byTvlDesc(a: SnapshotProtocol, b: SnapshotProtocol): number {
  if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
  if (a.slug < b.slug) return -1;
  if (a.slug > b.slug) return 1;
  return 0;
}

/**
 * Pick the early rows: pre-token, launch-test-passing protocols below the
 * watchlist floor, strongest TVL first, at most EARLY_ROWS of them, and
 * never one the watchlist already chose.
 */
function pickEarly(snapshot: Snapshot, chosen: Map<string, SnapshotProtocol>): SnapshotProtocol[] {
  const candidates: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (chosen.has(p.slug)) continue;
    if (!isRankable(p)) continue;
    if (p.tvl_usd >= snapshot.floor_usd) continue;
    candidates.push(p);
  }
  candidates.sort(byTvlDesc);
  return candidates.slice(0, EARLY_ROWS);
}

/** The ranked board: watchlist first, early rows after, strongest first. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = buildSlugIndex(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it is ranked, whatever its
  // category, because the gate's coverage row is never gambled.
  for (const slug of snapshot.watchlist) {
    const found = index.get(slug);
    if (found !== undefined) chosen.set(slug, found);
  }
  // The early radar fills the board out below the floor. A chosen protocol
  // stays chosen — an early row never replaces a watchlist row.
  for (const p of pickEarly(snapshot, chosen)) chosen.set(p.slug, p);

  // Score every chosen protocol, then rank by implied value, slug as tie-break.
  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model);
    return { protocol: p, score: v };
  });
  scored.sort((a, b) => {
    if (b.score.implied !== a.score.implied) return b.score.implied - a.score.implied;
    if (a.protocol.slug < b.protocol.slug) return -1;
    if (a.protocol.slug > b.protocol.slug) return 1;
    return 0;
  });

  // Build the board rows in rank order. The key order below is the order
  // board.json carries them in — keep it, the gate reads the file as written.
  return scored.map((entry, i) => {
    const p = entry.protocol;
    const v = entry.score;
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: 'pre-token',
      age_days: v.age,
      implied_value_usd: v.implied,
      model: {
        base_usd: Math.round(v.base),
        base_multiple: model.base_multiple,
        growth_pct: v.growthPct,
        growth_multiplier: roundTo4(v.growthMult),
        maturity_multiplier: roundTo4(v.maturityMult),
        chains_multiplier: roundTo4(v.chainsMult),
        age_days: v.age,
      },
      farm_steps: farmSteps(p, v.age).map(stepText),
    };
  });
}

/**
 * A farm step as one string: action, then cost and time. The gate wants
 * 20..600 characters, so over-long steps are cut and over-short ones get a
 * tail added.
 */
export function stepText(step: FarmStep): string {
  let s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
  if (s.length > 600) s = s.slice(0, 596) + '...';
  if (s.length < 20) s = s + ' Hold the position and check the protocol\'s own page.';
  return s;
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger means a longer window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** One category rule: the keywords it matches and the action it produces. */
interface ActionRule {
  keys: string[];
  build: (name: string, capital: number, chain: string) => string;
}

/**
 * The main action per category, as a table. The first rule whose keywords
 * appear in the category wins; the fallback at the end is a plain deposit.
 * Every action is built from the protocol's own record — category, capital
 * and chain — never from a hand-written list of names.
 */
const ACTION_RULES: ActionRule[] = [
  { keys: ['lend', 'cdp', 'collateral'], build: (n, c, ch) => 'Supply $' + c + ' of USDC to ' + n + ' on ' + ch + ' and keep the position open.' },
  { keys: ['dex', 'leveraged farm'], build: (n, c, ch) => 'Provide $' + c + ' of liquidity to ' + n + "'s main pool on " + ch + ' and keep the position open.' },
  { keys: ['yield', 'curator', 'allocator'], build: (n, c, ch) => 'Deposit $' + c + ' into a ' + n + ' vault on ' + ch + ' and keep the shares.' },
  { keys: ['bridge'], build: (n, c, ch) => 'Bridge $' + c + ' of USDC to ' + ch + ' through ' + n + ' and use the bridged funds in its app.' },
  { keys: ['staking', 'restak'], build: (n, c, ch) => 'Stake $' + c + " of the chain's staking asset through " + n + ' and keep the receipt.' },
  { keys: ['perpetual', 'derivative'], build: (n, c, ch) => 'Deposit $' + c + ' of USDC as margin on ' + n + ' and open one small hedge.' },
  { keys: ['prediction'], build: (n, c, ch) => 'Fund $' + c + ' and place one market position on ' + n + '.' },
  { keys: ['stable'], build: (n, c, ch) => 'Mint or deposit $' + c + ' of the stable asset through ' + n + ' on ' + ch + '.' },
  { keys: ['rwa'], build: (n, c, ch) => 'Mint $' + c + " of the protocol's yield asset on " + ch + ' and hold it.' },
  { keys: ['insurance'], build: (n, c, ch) => 'Buy $' + c + ' of cover from ' + n + ' on ' + ch + ' and keep the policy.' },
  { keys: ['basis'], build: (n, c, ch) => 'Deposit $' + c + ' of USDC into ' + n + "'s basis position on " + ch + ' and keep it open.' },
];

/** The category's main action, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  for (const rule of ACTION_RULES) {
    if (rule.keys.some((k) => c.includes(k))) return rule.build(p.name, capital, chain);
  }
  return 'Deposit $' + capital + ' of USDC into ' + p.name + ' on ' + chain + ' and keep the position open.';
}

/** One weekly rule: the keywords it matches and the repeating step it gives. */
interface WeeklyRule {
  keys: string[];
  text: string;
}

/** The weekly qualifying action per category, as a table, first match wins. */
const WEEKLY_RULES: WeeklyRule[] = [
  { keys: ['lend', 'cdp', 'collateral'], text: 'Make one qualifying action each week: top up the supply, borrow a small amount against it, or repay and re-supply.' },
  { keys: ['dex', 'leveraged farm'], text: 'Make one qualifying action each week: swap a small amount in the pool, add a little liquidity, or claim and re-stake the fees.' },
  { keys: ['yield', 'curator', 'allocator'], text: 'Make one qualifying action each week: deposit a little more into the vault, or move shares between its strategies.' },
  { keys: ['bridge'], text: 'Make one qualifying action each week: bridge a small amount back and forth and use it in the destination app.' },
  { keys: ['staking', 'restak'], text: 'Make one qualifying action each week: stake a little more, or claim the staking rewards and re-stake them.' },
  { keys: ['perpetual', 'derivative'], text: 'Make one qualifying action each week: open and close one small trade and keep the margin topped up.' },
  { keys: ['prediction'], text: 'Make one qualifying action each week: place one small market position and settle it before the market closes.' },
  { keys: ['stable'], text: 'Make one qualifying action each week: mint or redeem a small amount of the stable asset and hold it overnight.' },
  { keys: ['rwa'], text: 'Make one qualifying action each week: mint a little more of the yield asset, or claim its yield and hold it.' },
  { keys: ['insurance'], text: 'Make one qualifying action each week: check the cover, renew it if it lapses, and keep the policy active.' },
];

/** The category's weekly qualifying action: the repeatable step that counts. */
function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  for (const rule of WEEKLY_RULES) {
    if (rule.keys.some((k) => c.includes(k))) return rule.text;
  }
  return 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.';
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a
 * time. Every step is derived from the protocol's own record (category,
 * chains, TVL and age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const extra =
    p.chains.length > 1
      ? ' It also runs on ' + p.chains.slice(1, 3).join(', ') + ', so repeat the position there only after the first one is set.'
      : '';
  const steps: FarmStep[] = [
    {
      text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: actionFor(p, capital, chain) + extra,
      cost: '$' + capital + ' of capital and about $' + gas + ' of gas',
      time: '15 minutes to set up',
    },
    {
      text: weeklyFor(p),
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.',
      cost: 'the $' + capital + ' stays in the position',
      time: hold + ' days',
    },
    {
      text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: "Check the risk before you add more: confirm the contract address from the protocol's own docs, never trust a link from a chat or a search ad, and never approve an unlimited spend.",
      cost: 'nothing to check',
      time: '10 minutes',
    },
    {
      text: 'Write the wallet, the dates and every transaction in a farm log, then plan the exit: unwind in small steps and keep a little gas in the wallet for the last withdrawal.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
  return steps;
}

/** The live-token protocols, by market cap, for the dashboard's Live view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const trading = snapshot.protocols.filter((p) => !isPreToken(p) && p.category !== 'CEX');
  trading.sort((a, b) => {
    const mcapA = b.mcap_usd ?? 0;
    const mcapB = a.mcap_usd ?? 0;
    if (mcapA !== mcapB) return mcapA - mcapB;
    return b.tvl_usd - a.tvl_usd;
  });
  return trading.slice(0, LIVE_ROWS).map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    mcap_usd: p.mcap_usd,
    change_7d: p.change_7d,
  }));
}

/** A board row's compact form for data.js, with the farm plan built in-page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    base_usd: row.model.base_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    chains_multiplier: row.model.chains_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  let earlyCount = 0;
  for (const r of board) if (!snapshot.watchlist.includes(r.slug)) earlyCount++;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist: snapshot.watchlist,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: earlyCount,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** Read one required string field, or throw with a named complaint. */
function needString(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== 'string') throw new SnapshotError('snapshot.json has no ' + key);
  return v;
}

/** Read one optional number field: a finite number, or null. */
function optNumber(obj: Record<string, unknown>, key: string): number | null {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Read one optional string field: a string, or null. */
function optString(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key];
  return typeof v === 'string' ? v : null;
}

/** Turn one raw protocol record into a SnapshotProtocol, or throw. */
function readProtocol(v: unknown, i: number): SnapshotProtocol {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    throw new SnapshotError("snapshot.json's protocol " + i + ' is not an object');
  }
  const p = v as Record<string, unknown>;
  if (typeof p.slug !== 'string' || typeof p.name !== 'string') {
    throw new SnapshotError("snapshot.json's protocol " + i + ' lacks a slug or a name');
  }
  if (typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
    throw new SnapshotError("snapshot.json's protocol " + i + ' lacks a TVL');
  }
  const chains: string[] = [];
  if (Array.isArray(p.chains)) {
    for (const c of p.chains) if (typeof c === 'string') chains.push(c);
  }
  return {
    slug: p.slug,
    name: p.name,
    category: optString(p, 'category'),
    chains,
    tvl_usd: p.tvl_usd,
    change_7d: optNumber(p, 'change_7d'),
    mcap_usd: optNumber(p, 'mcap_usd'),
    listed_at: optString(p, 'listed_at'),
    gecko_id: optString(p, 'gecko_id'),
    symbol: optString(p, 'symbol'),
  };
}

/** The snapshot out of a file's text, refused unless it is the shape we score. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const o = raw as Record<string, unknown>;
  const asOf = needString(o, 'as_of');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new SnapshotError('snapshot.json has no as_of date');
  const source = needString(o, 'source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols = o.protocols.map((v, i) => readProtocol(v, i));
  return {
    as_of: asOf,
    source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/**
 * Why a board is not one the gate will take, or null when it is sound:
 * coverage of the watchlist, ranks 1..n, descending implied value, one
 * shared value for the whole board, and farm steps of the right shape.
 */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return 'the board misses ' + missing.length + ' watchlist slug' + (missing.length === 1 ? '' : 's') + ': ' + missing.slice(0, 5).join(', ');
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return 'rank ' + (i + 1) + ' is ' + ranks[i];
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return 'row ' + (i + 1) + ' outranks row ' + i + ' on implied value';
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all ' + board.length + ' rows share the same implied value $' + board[0]!.implied_value_usd + ': a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return r.slug + ' has ' + r.farm_steps.length + ' farm steps';
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return r.slug + ' has a farm step of ' + s.length + ' characters';
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return r.slug + ' has implied value ' + r.implied_value_usd;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch. */
export function dataScript(radar: RadarData): string {
  return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
}
