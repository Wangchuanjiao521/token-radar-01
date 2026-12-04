// Token Launch Radar — make.fun bounty token-radar-01
//
// Reads the sealed DefiLlama snapshot, ranks protocols that record no token
// by an implied launch value derived only from the snapshot's own figures,
// and writes the gate-shaped output:
//   board.json, data.js, dashboard/, screenshots/, dossier.json
//
// Grader shape: main.ts reads /input/snapshot.json and writes /output.
// Local shape: MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
//
// The board always covers the snapshot watchlist. It adds the other
// pre-token protocols below the watchlist floor that are not wrapped,
// staked, bridged, exchange or versioned products. Live-token protocols
// are never mixed into the ranked board.
//
// Analysis only: this program reads one local file and writes local files.
// It never trades, connects a wallet, or touches the network.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";

const ROOT = dirname(fileURLToPath(import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const AIRDROP_SHARE = 0.07;

interface SnapshotProtocol {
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
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

interface ScoreBreakdown {
  liquidity: number;
  momentum: number;
  maturity: number;
  breadth: number;
  categoryPrior: number;
}

interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  token_status: "pre-token";
  score: number;
  score_breakdown: ScoreBreakdown;
  category_multiple: number;
  implied_value_usd: number;
  airdrop_pool_usd: number;
  tokenless_evidence: string;
  farm_steps: string[];
}

function arg(name: string): string | undefined {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const prefix = `${flag}=`;
  const withEquals = process.argv.find((a) => a.startsWith(prefix));
  return withEquals === undefined ? undefined : withEquals.slice(prefix.length);
}

function snapshotPath(): string {
  const named = arg("input") ?? process.env.SNAPSHOT_PATH;
  const candidates = [
    named,
    process.env.MAKEFUN_INPUT_DIR ? join(process.env.MAKEFUN_INPUT_DIR, "snapshot.json") : undefined,
    "/input/snapshot.json",
    join(ROOT, "input", "snapshot.json"),
    join(ROOT, "snapshot.json"),
  ].filter((x): x is string => typeof x === "string" && x !== "");
  for (const candidate of candidates) {
    const path = candidate.endsWith(".json") ? resolve(candidate) : join(resolve(candidate), "snapshot.json");
    if (existsSync(path)) return path;
  }
  throw new Error("No snapshot found. Pass --input <snapshot.json>, set MAKEFUN_INPUT_DIR, or mount the sealed /input.");
}

function outputDir(): string {
  const named = arg("output") ?? process.env.MAKEFUN_OUTPUT_DIR;
  if (named) return resolve(named);
  return existsSync("/output") ? "/output" : join(ROOT, "out");
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("snapshot.json is not a JSON object");
  if (typeof raw.as_of !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.as_of)) throw new Error("snapshot.json has no as_of date");
  if (typeof raw.source !== "string") throw new Error("snapshot.json has no source");
  if (typeof raw.floor_usd !== "number" || !Number.isSafeInteger(raw.floor_usd) || raw.floor_usd <= 0) throw new Error("snapshot.json has no floor_usd");
  if (!Array.isArray(raw.protocols)) throw new Error("snapshot.json has no protocols array");
  if (!Array.isArray(raw.watchlist) || raw.watchlist.some((s) => typeof s !== "string")) throw new Error("snapshot.json has no watchlist");
  const protocols = raw.protocols.map((value, i) => {
    const p = value as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error(`snapshot protocol ${i} is not an object`);
    if (typeof p.slug !== "string" || typeof p.name !== "string" || typeof p.tvl_usd !== "number" || !Number.isFinite(p.tvl_usd)) {
      throw new Error(`snapshot protocol ${i} lacks slug, name or tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === "string" ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === "string") : [],
      tvl_usd: p.tvl_usd,
      change_7d: finiteNumber(p.change_7d),
      mcap_usd: finiteNumber(p.mcap_usd),
      listed_at: typeof p.listed_at === "string" ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === "string" ? p.gecko_id : null,
      symbol: typeof p.symbol === "string" ? p.symbol : null,
    };
  });
  return { as_of: raw.as_of, source: raw.source, floor_usd: raw.floor_usd, protocols, watchlist: raw.watchlist as string[] };
}

function parseUtcDate(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = parseUtcDate(asOf);
  const b = parseUtcDate(listedAt);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / 86_400_000));
}

function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATEGORIES = new Set(["Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking", "Restaked BTC", "CEX"]);
const EXCHANGE_PREFIXES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];

function isRankableEarly(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return true;
}

const CATEGORY_MULTIPLE: Record<string, number> = {
  Dexs: 0.8,
  Lending: 0.6,
  Derivatives: 1.5,
  Yield: 0.5,
  "Yield Aggregator": 0.6,
  CDP: 0.7,
  "CDP Manager": 0.7,
  RWA: 1.1,
  "Risk Curators": 1.0,
  "Onchain Capital Allocator": 1.0,
  "Basis Trading": 1.2,
  "Leveraged Farming": 0.8,
  "Liquidity Manager": 0.8,
  Farm: 0.7,
  Chain: 1.3,
  "Prediction Market": 1.3,
  "Staking Pool": 0.7,
  "Anchor BTC": 0.9,
  "Decentralized BTC": 0.9,
  "Stablecoin Wrapper": 0.8,
  "Cross Chain Bridge": 1.1,
  "OTC Marketplace": 1.0,
};
const CATEGORY_PRIOR: Record<string, number> = {
  Derivatives: 10,
  Chain: 9,
  "Prediction Market": 9,
  Dexs: 8,
  RWA: 8,
  "Risk Curators": 8,
  "Onchain Capital Allocator": 8,
  "Basis Trading": 8,
  "Liquidity Manager": 7,
  Lending: 6,
  CDP: 6,
  "CDP Manager": 6,
  "Yield Aggregator": 6,
  "Leveraged Farming": 6,
  Yield: 5,
  Farm: 5,
};

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function scoreProtocol(p: SnapshotProtocol, age: number | null): { score: number; breakdown: ScoreBreakdown } {
  const liquidity = p.tvl_usd > 0 ? clamp(((Math.log10(p.tvl_usd) - 4) / 5) * 35, 0, 35) : 0;
  const momentum = p.change_7d === null ? 10 : clamp(10 + (clamp(p.change_7d, -60, 120) / 25) * 10, 0, 20);
  const maturity = age === null ? 5 : clamp((age / 1095) * 15, 0, 15);
  const breadth = clamp(Math.min(p.chains.length, 5) * 3 + (p.chains.length > 1 ? 5 : 0), 0, 20);
  const categoryPrior = CATEGORY_PRIOR[p.category ?? ""] ?? 5;
  const breakdown: ScoreBreakdown = {
    liquidity: round1(liquidity),
    momentum: round1(momentum),
    maturity: round1(maturity),
    breadth: round1(breadth),
    categoryPrior,
  };
  const score = round1(breakdown.liquidity + breakdown.momentum + breakdown.maturity + breakdown.breadth + breakdown.categoryPrior);
  return { score, breakdown };
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function categoryAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? "").toLowerCase();
  if (c.includes("lend") || c.includes("cdp") || c.includes("collateral")) return `Supply $${capital} of USDC to ${p.name} on ${chain} and keep the position open.`;
  if (c.includes("dex") || c.includes("yield") || c.includes("farm") || c.includes("liquidity")) return `Provide $${capital} of liquidity to ${p.name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes("derivative") || c.includes("basis")) return `Deposit $${capital} of USDC as margin on ${p.name} and open one small hedge.`;
  if (c.includes("prediction")) return `Fund $${capital} and place one market position on ${p.name}.`;
  if (c.includes("curator") || c.includes("allocator")) return `Deposit $${capital} into a ${p.name} vault on ${chain} and keep the shares.`;
  if (c.includes("rwa")) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes("chain")) return `Bridge $${capital} of USDC to ${chain} and make one real transaction in its main app.`;
  if (c.includes("staking") || c.includes("btc")) return `Stake $${capital} of the chain's staking asset through ${p.name} and keep the receipt.`;
  return `Deposit $${capital} of USDC into ${p.name} on ${chain} and keep the position open.`;
}

function truncateStep(step: string): string {
  return step.length > 600 ? `${step.slice(0, 596)}...` : step;
}

function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? "its main chain";
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 150 ? 8 : 4;
  const steps = [
    `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline. Cost: under $3 of gas for the first transaction. Time: 5 minutes.`,
    `${categoryAction(p, capital, chain)} Cost: $${capital} of capital and about $${gas} of gas. Time: 15 minutes to set up.`,
    `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot. Cost: the $${capital} stays in the position. Time: ${hold} days.`,
    `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes. Cost: no fee to check, and never pay to claim. Time: 10 minutes.`,
    `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  return steps.map(truncateStep);
}

function buildBoard(snapshot: Snapshot): BoardRow[] {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && p.tvl_usd < snapshot.floor_usd && isRankableEarly(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
  for (const p of early) chosen.set(p.slug, p);

  const rows = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { score, breakdown } = scoreProtocol(p, age);
    const multiple = CATEGORY_MULTIPLE[p.category ?? ""] ?? 0.7;
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple * (0.5 + score / 100)));
    const row: BoardRow = {
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: age,
      watchlist: watchlist.has(p.slug),
      token_status: "pre-token",
      score,
      score_breakdown: breakdown,
      category_multiple: multiple,
      implied_value_usd: implied,
      airdrop_pool_usd: Math.round(implied * AIRDROP_SHARE),
      tokenless_evidence: "snapshot records no market cap, CoinGecko id or symbol",
      farm_steps: farmSteps(p, age),
    };
    return row;
  });
  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.score - a.score || a.slug.localeCompare(b.slug));
  rows.forEach((row, i) => {
    row.rank = i + 1;
  });
  return rows;
}

function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board has ${rows.length} rows`;
  const snapshotSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of rows) {
    if (!snapshotSlugs.has(row.slug)) return `${row.slug} is not in the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} appears twice`;
    seen.add(row.slug);
    if (!row.name) return `${row.slug} has no name`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0 || row.implied_value_usd > 100_000_000_000_000) return `${row.slug} has implied value ${row.implied_value_usd}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} has ${row.farm_steps.length} farm steps`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `${row.slug} has a farm step of ${len} characters`;
    }
  }
  const missing = snapshot.watchlist.filter((slug) => !seen.has(slug));
  if (missing.length > 0) return `board misses watchlist slugs: ${missing.slice(0, 5).join(", ")}`;
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  const byRank = [...rows].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i].implied_value_usd > byRank[i - 1].implied_value_usd) return `rank ${i + 1} outranks rank ${i} on implied value`;
  }
  if (rows.length >= 2 && byRank[0].implied_value_usd === byRank[byRank.length - 1].implied_value_usd) return "all rows share the same implied value";
  return null;
}

function copyTree(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(from, rel), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      const childPath = join(from, childRel);
      if (entry.isDirectory()) {
        mkdirSync(join(to, childRel), { recursive: true });
        walk(childRel);
      } else if (entry.isFile() && statSync(childPath).isFile()) {
        copyFileSync(childPath, join(to, childRel));
        copied.push(childRel);
      }
    }
  };
  walk("");
  return copied;
}

function writeTextFile(path: string, contents: string): void {
  writeFileSync(path, contents);
}

function main(): void {
  const input = snapshotPath();
  const out = outputDir();
  const snapshot = parseSnapshot(readFileSync(input, "utf8"));
  const rows = buildBoard(snapshot);
  const issue = boardIssue(rows, snapshot);
  if (issue !== null) throw new Error(`board the gate refuses: ${issue}`);

  const earlyRows = rows.filter((r) => !r.watchlist).length;
  const board = {
    competition: "token-radar-01",
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    snapshot: {
      protocol_count: snapshot.protocols.length,
      watchlist_count: snapshot.watchlist.length,
      board_rows: rows.length,
      early_rows: earlyRows,
    },
    method: {
      score: "liquidity 35 + momentum 20 + maturity 15 + breadth 20 + category prior 10",
      implied_value_usd: "round(TVL x category multiple x (0.5 + score/100))",
      airdrop_share_assumption: AIRDROP_SHARE,
      selection: "every watchlist slug, plus pre-token protocols below the floor that are not wrapped, staked, bridged, exchange or versioned products",
    },
    rows,
  };
  const radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    protocol_count: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    early_size: earlyRows,
    rows,
  };

  mkdirSync(out, { recursive: true });
  writeTextFile(join(out, "board.json"), `${JSON.stringify(board, null, 2)}\n`);
  writeTextFile(join(out, "data.js"), `window.RADAR=${JSON.stringify(radar)};\n`);
  const dashboardFiles = copyTree(join(ROOT, "dashboard"), join(out, "dashboard"));
  if (!dashboardFiles.includes("index.html") || !dashboardFiles.some((f) => f.endsWith(".css")) || !dashboardFiles.some((f) => f.endsWith(".js"))) {
    throw new Error("dashboard/ must hold index.html and at least one .css and one .js file");
  }
  const shots = copyTree(join(ROOT, "screenshots"), join(out, "screenshots")).filter((f) => !f.includes("/"));
  if (shots.length < 3 || shots.length > 4) throw new Error(`screenshots/ holds ${shots.length} images: hand in 3 or 4`);
  for (const name of shots) {
    if (!PLAIN_NAME.test(name)) throw new Error(`screenshots/${name}: name is not a plain dossier image name`);
  }
  writeTextFile(join(out, "dossier.json"), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: DASHBOARD_CAPS }));

  console.log(`snapshot: ${input}`);
  console.log(`protocols=${snapshot.protocols.length} watchlist=${snapshot.watchlist.length} board=${rows.length} early=${earlyRows}`);
  console.log(`wrote ${join(out, "board.json")}, data.js, dashboard/ (${dashboardFiles.length} files), screenshots/ (${shots.length} images), dossier.json`);
}

main();
