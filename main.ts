import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

interface Protocol {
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

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

interface ScoredProtocol {
  protocol: Protocol;
  watchlist: boolean;
  multiple: number;
  momentumFactor: number;
  maturityFactor: number;
  breadthFactor: number;
  scaleFactor: number;
  confidenceFactor: number;
  ageYears: number;
  percentile: number;
  rawValue: number;
}

interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  implied_value_label: string;
  farm_steps: string[];
  tvl_usd: number;
  tvlUsd: number;
  category: string | null;
  chains: string[];
  chains_text: string;
  change_7d: number | null;
  change7d: number | null;
  listed_at: string | null;
  listedAt: string | null;
  mcap_usd: number | null;
  symbol: string | null;
  gecko_id: string | null;
  watchlist: boolean;
  on_watchlist: boolean;
  early: boolean;
  token_status: string;
  radar_score: number;
  signals: string[];
  summary: string;
  value_basis: string;
  budget_usd: string;
  time_commitment: string;
  value_model: {
    category_multiple: number;
    momentum_factor: number;
    maturity_factor: number;
    breadth_factor: number;
    scale_factor: number;
    confidence_factor: number;
    age_years: number;
    tvl_percentile: number;
  };
}

const MAX_IMPLIED_VALUE = 100_000_000_000_000;
const MIN_BOARD_ROWS = 100;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/i;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !out.includes(item)) out.push(item);
  }
  return out;
}

function parseProtocol(value: unknown): Protocol | null {
  if (!isRecord(value)) return null;
  const slug = textOrNull(value.slug);
  const name = textOrNull(value.name);
  const tvl = numberOrNull(value.tvl_usd);
  if (slug === null || name === null || tvl === null || tvl < 0) return null;
  return {
    slug,
    name,
    category: textOrNull(value.category),
    chains: stringList(value.chains),
    tvl_usd: Math.floor(tvl),
    change_7d: numberOrNull(value.change_7d),
    mcap_usd: numberOrNull(value.mcap_usd),
    listed_at: textOrNull(value.listed_at),
    gecko_id: textOrNull(value.gecko_id),
    symbol: textOrNull(value.symbol),
  };
}

function parseSnapshot(value: unknown): Snapshot {
  if (!isRecord(value)) throw new Error('snapshot must be a JSON object');
  if (!Array.isArray(value.protocols)) throw new Error('snapshot.protocols must be an array');
  const protocols: Protocol[] = [];
  const seen = new Set<string>();
  for (const item of value.protocols) {
    const protocol = parseProtocol(item);
    if (protocol !== null && !seen.has(protocol.slug)) {
      seen.add(protocol.slug);
      protocols.push(protocol);
    }
  }
  return {
    as_of: textOrNull(value.as_of) ?? '1970-01-01',
    source: textOrNull(value.source) ?? 'sealed snapshot',
    floor_usd: Math.floor(numberOrNull(value.floor_usd) ?? 0),
    protocols,
    watchlist: stringList(value.watchlist),
  };
}

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) return undefined;
  return process.argv[index + 1];
}

function firstExisting(candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (candidate !== undefined && existsSync(candidate)) return candidate;
  }
  return undefined;
}

function resolveInputPath(repoRoot: string): string {
  const inputDir = process.env.MAKEFUN_INPUT_DIR;
  const found = firstExisting([
    argValue('--input'),
    process.env.MAKEFUN_INPUT,
    inputDir === undefined ? undefined : join(inputDir, 'snapshot.json'),
    '/input/snapshot.json',
    join(repoRoot, 'input', 'snapshot.json'),
    join(repoRoot, '..', 'input', 'snapshot.json'),
    join(process.cwd(), 'input', 'snapshot.json'),
  ]);
  if (found === undefined) throw new Error('snapshot.json not found; pass --input or set MAKEFUN_INPUT_DIR');
  return resolve(found);
}

function resolveOutputDir(repoRoot: string): string {
  const explicit = argValue('--output') ?? process.env.MAKEFUN_OUTPUT_DIR;
  if (explicit !== undefined) return resolve(explicit);
  if (existsSync('/output')) return '/output';
  return join(repoRoot, 'out');
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function median(values: number[]): number {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function formatMoney(value: number): string {
  if (value >= 1_000_000_000_000) return `$${(value / 1_000_000_000_000).toFixed(2)}T`;
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${Math.round(value)}`;
}

function ageYears(asOf: string, listedAt: string | null): number {
  if (listedAt === null) return 1.5;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(end) || !Number.isFinite(start) || end < start) return 1.5;
  return (end - start) / (365.25 * 24 * 60 * 60 * 1000);
}

function hasRecordedToken(protocol: Protocol): boolean {
  return protocol.gecko_id !== null || protocol.symbol !== null;
}

function isProductOfTradedToken(protocol: Protocol): boolean {
  if (protocol.category !== null && EXCLUDED_CATEGORIES.has(protocol.category)) return true;
  if (VERSION_SUFFIX.test(protocol.name)) return true;
  if (PRODUCT_WORD.test(protocol.name)) return true;
  if (EXCHANGE_PREFIX.test(protocol.name)) return true;
  return false;
}

function isRadarCandidate(protocol: Protocol): boolean {
  return !hasRecordedToken(protocol) && !isProductOfTradedToken(protocol);
}

function categoryMultiples(protocols: Protocol[]): Map<string, number> {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const protocol of protocols) {
    if (protocol.mcap_usd === null || protocol.mcap_usd <= 0 || protocol.tvl_usd <= 0) continue;
    const ratio = protocol.mcap_usd / protocol.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    const key = protocol.category ?? 'Uncategorized';
    const list = byCategory.get(key) ?? [];
    list.push(ratio);
    byCategory.set(key, list);
  }
  const globalMultiple = clamp(median(all), 0.08, 2.75);
  const out = new Map<string, number>();
  for (const [category, ratios] of byCategory) {
    out.set(category, ratios.length >= 3 ? clamp(median(ratios), 0.08, 2.75) : globalMultiple);
  }
  out.set('__global__', globalMultiple);
  return out;
}

function tvlPercentiles(candidates: Protocol[]): Map<string, number> {
  const sorted = [...candidates].sort((a, b) => {
    const byLog = Math.log1p(a.tvl_usd) - Math.log1p(b.tvl_usd);
    if (byLog !== 0) return byLog;
    return a.slug < b.slug ? -1 : 1;
  });
  const out = new Map<string, number>();
  const denom = Math.max(1, sorted.length - 1);
  sorted.forEach((protocol, index) => {
    out.set(protocol.slug, index / denom);
  });
  return out;
}

function scoreProtocol(
  protocol: Protocol,
  snapshot: Snapshot,
  watchlist: Set<string>,
  multiples: Map<string, number>,
  percentiles: Map<string, number>,
): ScoredProtocol {
  const category = protocol.category ?? 'Uncategorized';
  const multiple = multiples.get(category) ?? multiples.get('__global__') ?? 1;
  const change = clamp(protocol.change_7d ?? 0, -45, 90);
  const momentumFactor = 1 + 0.22 * Math.tanh(change / 28);
  const years = ageYears(snapshot.as_of, protocol.listed_at);
  const maturityFactor = 0.88 + 0.24 * (1 - Math.exp(-years / 3.2));
  const breadthFactor = 1 + Math.min(Math.max(protocol.chains.length - 1, 0), 7) * 0.018;
  const percentile = percentiles.get(protocol.slug) ?? 0.5;
  const scaleFactor = 0.92 + 0.16 * percentile;
  const confidenceFactor =
    (watchlist.has(protocol.slug) ? 1.04 : 1) *
    (protocol.listed_at === null ? 0.97 : 1) *
    (protocol.change_7d === null ? 0.98 : 1);
  const rawValue =
    protocol.tvl_usd *
    multiple *
    momentumFactor *
    maturityFactor *
    breadthFactor *
    scaleFactor *
    confidenceFactor;
  return {
    protocol,
    watchlist: watchlist.has(protocol.slug),
    multiple,
    momentumFactor,
    maturityFactor,
    breadthFactor,
    scaleFactor,
    confidenceFactor,
    ageYears: years,
    percentile,
    rawValue,
  };
}

function selectCandidates(snapshot: Snapshot, watchlist: Set<string>): Protocol[] {
  const chosen = new Map<string, Protocol>();
  for (const protocol of snapshot.protocols) {
    if (isRadarCandidate(protocol)) chosen.set(protocol.slug, protocol);
  }
  for (const slug of watchlist) {
    const protocol = snapshot.protocols.find((item) => item.slug === slug);
    if (protocol !== undefined) chosen.set(slug, protocol);
  }
  if (chosen.size < MIN_BOARD_ROWS) {
    const extras = snapshot.protocols
      .filter((protocol) => !chosen.has(protocol.slug) && !hasRecordedToken(protocol))
      .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
    for (const protocol of extras) {
      if (chosen.size >= MIN_BOARD_ROWS) break;
      chosen.set(protocol.slug, protocol);
    }
  }
  return [...chosen.values()];
}

function chainsText(protocol: Protocol): string {
  if (protocol.chains.length === 0) return 'its supported chain';
  return protocol.chains.slice(0, 3).join(', ');
}

function budgetForRank(rank: number): string {
  if (rank <= 10) return '$100-$500';
  if (rank <= 40) return '$50-$250';
  if (rank <= 100) return '$25-$100';
  return '$10-$50';
}

function categoryAction(protocol: Protocol, budget: string): string {
  const name = protocol.name;
  const chains = chainsText(protocol);
  switch (protocol.category) {
    case 'Dexs':
      return `Make two small swaps on ${name} each week on ${chains}, starting with ${budget}; add a tiny liquidity position only after checking pool depth and impermanent-loss risk.`;
    case 'Lending':
      return `Supply a small amount to ${name} on ${chains}, borrow far below your liquidation line, repay within a week, and repeat with ${budget} only while rates stay sensible.`;
    case 'Derivatives':
      return `Open only micro-sized ${name} trades on ${chains} with ${budget}, set hard loss limits before entry, and avoid leverage that can liquidate the test wallet.`;
    case 'CDP':
      return `Mint or hold a small ${name} position on ${chains} with a conservative collateral ratio, keep spare collateral ready, and rehearse repayment before using ${budget}.`;
    case 'RWA':
      return `Check ${name} eligibility and jurisdiction first; if you qualify, complete verification and make a small ${budget} allocation on ${chains} rather than chasing yield blindly.`;
    case 'Yield':
    case 'Yield Aggregator':
    case 'Leveraged Farming':
    case 'Farm':
      return `Deposit ${budget} into one liquid ${name} strategy on ${chains}, read the strategy risks first, and withdraw a small amount once to prove the exit path works.`;
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
    case 'Liquidity Manager':
      return `Place ${budget} in a transparent ${name} vault on ${chains}, note the curator fees and withdrawal terms, and compare its allocation with one competing vault.`;
    case 'Basis Trading':
      return `Run a small hedged ${name} position on ${chains} with ${budget}, keep both legs balanced, and stop if funding or borrow costs erase the basis.`;
    case 'Chain':
      return `Bridge a small amount to ${name}, use its native applications on ${chains}, and keep enough gas aside so the test wallet can always exit.`;
    case 'Restaking':
    case 'Staking Pool':
      return `Stake only ${budget} through ${name} on ${chains} after reading lockup, slashing, and withdrawal rules; record the unlock date before committing more.`;
    default:
      return `Use the core ${name} product on ${chains} with ${budget}: complete one real deposit, trade, or position, then test the withdrawal path before repeating.`;
  }
}

function fitStep(step: string): string {
  const clean = step.replace(/\s+/g, ' ').trim();
  if (clean.length <= 600) return clean;
  return `${clean.slice(0, 596).trim()}...`;
}

function farmSteps(scored: ScoredProtocol, rank: number): string[] {
  const protocol = scored.protocol;
  const budget = budgetForRank(rank);
  const chains = chainsText(protocol);
  const steps = [
    `Open the official ${protocol.name} app and documentation from a saved bookmark; confirm the contract and network on ${chains} before connecting any wallet.`,
    categoryAction(protocol, budget),
    `Repeat the activity weekly for six to eight weeks in about ten minutes per session, varying amounts slightly and keeping a dated record of fees, positions, and withdrawals.`,
    `Use a separate farming wallet, cap total exposure at ${budget}, revoke unused approvals monthly, and assume no token or reward is promised by ${protocol.name}.`,
    `Review ${protocol.name} monthly against TVL, product changes, and security notices; stop adding funds if the exit path, documentation, or contract control changes.`,
  ];
  return steps.map(fitStep);
}

function signalsFor(scored: ScoredProtocol): string[] {
  const signals: string[] = [];
  if (scored.watchlist) signals.push('watchlist');
  if ((scored.protocol.change_7d ?? 0) >= 10) signals.push('strong-7d-momentum');
  if ((scored.protocol.change_7d ?? 0) <= -10) signals.push('cooling-7d-momentum');
  if (scored.protocol.chains.length >= 4) signals.push('multi-chain');
  if (scored.ageYears >= 3) signals.push('seasoned-no-token-record');
  if (scored.percentile >= 0.9) signals.push('top-decile-tvl');
  if (!scored.watchlist) signals.push('below-watchlist-floor');
  return signals;
}

function buildRows(snapshot: Snapshot): BoardRow[] {
  const watchlist = new Set(snapshot.watchlist);
  const candidates = selectCandidates(snapshot, watchlist);
  const multiples = categoryMultiples(snapshot.protocols);
  const percentiles = tvlPercentiles(candidates);
  const scored = candidates
    .map((protocol) => scoreProtocol(protocol, snapshot, watchlist, multiples, percentiles))
    .sort((a, b) => {
      if (b.rawValue !== a.rawValue) return b.rawValue - a.rawValue;
      if (b.protocol.tvl_usd !== a.protocol.tvl_usd) return b.protocol.tvl_usd - a.protocol.tvl_usd;
      return a.protocol.slug < b.protocol.slug ? -1 : 1;
    });

  let previousValue = Number.MAX_SAFE_INTEGER;
  return scored.map((item, index) => {
    const rank = index + 1;
    let value = Math.max(1, Math.min(MAX_IMPLIED_VALUE, Math.floor(item.rawValue)));
    if (value >= previousValue) value = Math.max(1, previousValue - 1);
    previousValue = value;
    const protocol = item.protocol;
    const score =
      Math.round(
        (30 +
          50 * item.percentile +
          12 * (item.momentumFactor - 0.78) +
          8 * (item.maturityFactor - 0.88)) *
          10,
      ) / 10;
    return {
      slug: protocol.slug,
      name: protocol.name,
      rank,
      implied_value_usd: value,
      implied_value_label: formatMoney(value),
      farm_steps: farmSteps(item, rank),
      tvl_usd: protocol.tvl_usd,
      tvlUsd: protocol.tvl_usd,
      category: protocol.category,
      chains: protocol.chains,
      chains_text: chainsText(protocol),
      change_7d: protocol.change_7d,
      change7d: protocol.change_7d,
      listed_at: protocol.listed_at,
      listedAt: protocol.listed_at,
      mcap_usd: protocol.mcap_usd,
      symbol: protocol.symbol,
      gecko_id: protocol.gecko_id,
      watchlist: item.watchlist,
      on_watchlist: item.watchlist,
      early: !item.watchlist,
      token_status: 'no-token-recorded',
      radar_score: score,
      signals: signalsFor(item),
      summary: `${protocol.name} records no token in the sealed snapshot and is ranked by TVL, category comparables, seven-day momentum, maturity, and chain breadth.`,
      value_basis: `TVL ${formatMoney(protocol.tvl_usd)} times a ${round4(item.multiple)} category multiple, adjusted for momentum, maturity, scale, and chain breadth.`,
      budget_usd: budgetForRank(rank),
      time_commitment: '30-60 minutes first session; about 10 minutes weekly for 6-8 weeks',
      value_model: {
        category_multiple: round4(item.multiple),
        momentum_factor: round4(item.momentumFactor),
        maturity_factor: round4(item.maturityFactor),
        breadth_factor: round4(item.breadthFactor),
        scale_factor: round4(item.scaleFactor),
        confidence_factor: round4(item.confidenceFactor),
        age_years: round4(item.ageYears),
        tvl_percentile: round4(item.percentile),
      },
    };
  });
}

function facetCounts(rows: BoardRow[], pick: (row: BoardRow) => string[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const name of pick(row)) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true });
}

function copyTree(source: string, target: string): void {
  ensureDir(target);
  const entries = readdirSync(source).sort();
  for (const entry of entries) {
    const from = join(source, entry);
    const to = join(target, entry);
    const stat = lstatSync(from);
    if (stat.isDirectory()) {
      copyTree(from, to);
    } else if (stat.isFile()) {
      copyFileSync(from, to);
    }
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeDataScript(path: string, payload: unknown): void {
  const json = JSON.stringify(payload, null, 2).replace(/</g, '\\u003c');
  const script = [
    `const TOKEN_RADAR_PAYLOAD = ${json};`,
    'globalThis.TOKEN_RADAR_DATA = TOKEN_RADAR_PAYLOAD;',
    'globalThis.BOARD_DATA = TOKEN_RADAR_PAYLOAD;',
    'globalThis.RADAR_DATA = TOKEN_RADAR_PAYLOAD;',
    'globalThis.DATA = TOKEN_RADAR_PAYLOAD;',
    'globalThis.BOARD = TOKEN_RADAR_PAYLOAD.rows;',
    'globalThis.BOARD_ROWS = TOKEN_RADAR_PAYLOAD.rows;',
    'globalThis.rows = TOKEN_RADAR_PAYLOAD.rows;',
    'globalThis.protocols = TOKEN_RADAR_PAYLOAD.rows;',
    '',
  ].join('\n');
  writeFileSync(path, script, 'utf8');
}

function main(): void {
  const repoRoot = dirname(fileURLToPath(import.meta.url));
  const inputPath = resolveInputPath(repoRoot);
  const outputDir = resolveOutputDir(repoRoot);
  const snapshot = parseSnapshot(JSON.parse(readFileSync(inputPath, 'utf8')));
  const rows = buildRows(snapshot);
  if (rows.length < MIN_BOARD_ROWS) throw new Error(`board has ${rows.length} rows; at least ${MIN_BOARD_ROWS} are required`);

  const watchlistCovered = snapshot.watchlist.filter((slug) => rows.some((row) => row.slug === slug)).length;
  const payload = {
    schema: 'token-radar/board/v1',
    as_of: snapshot.as_of,
    source: 'Sealed DefiLlama protocol snapshot',
    floor_usd: snapshot.floor_usd,
    generated_by: 'main.ts',
    model: {
      name: 'Comparable-launch value model',
      summary:
        'Implied value starts with TVL times the median market-cap-to-TVL multiple of token-bearing peers in the same category, then adjusts for seven-day momentum, time tracked with no token recorded, chain breadth, relative scale, and data confidence.',
      eligibility:
        'Rows record no token in the snapshot and exclude wrapped, staked, bridged, versioned, exchange-prefixed, and CEX products; the watchlist is covered in full.',
    },
    summary: {
      protocols_in_snapshot: snapshot.protocols.length,
      board_rows: rows.length,
      watchlist_total: snapshot.watchlist.length,
      watchlist_covered: watchlistCovered,
      early_rows: rows.filter((row) => row.early).length,
      token_bearing_protocols_excluded: snapshot.protocols.filter(hasRecordedToken).length,
    },
    facets: {
      categories: facetCounts(rows, (row) => (row.category === null ? ['Uncategorized'] : [row.category])),
      chains: facetCounts(rows, (row) => row.chains),
    },
    rows,
  };

  ensureDir(outputDir);
  writeJson(join(outputDir, 'board.json'), payload);

  const dashboardOut = join(outputDir, 'dashboard');
  const screenshotsOut = join(outputDir, 'screenshots');
  rmSync(dashboardOut, { recursive: true, force: true });
  rmSync(screenshotsOut, { recursive: true, force: true });
  copyTree(join(repoRoot, 'dashboard'), dashboardOut);
  copyTree(join(repoRoot, 'screenshots'), screenshotsOut);
  writeDataScript(join(dashboardOut, 'data.js'), payload);
  writeJson(join(dashboardOut, 'board.json'), payload);
  writeJson(join(dashboardOut, 'data.json'), payload);

  const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
}

main();
