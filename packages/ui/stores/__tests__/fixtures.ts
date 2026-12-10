/**
 * Sanitized, de-identified fixtures for the proxies store tests.
 *
 * Names are synthetic ASCII stand-ins mirroring the shape of a real mihomo
 * `/proxies` payload (groups that reference other groups and leaf nodes) with
 * no real server or provider identifiers. Shapes match what the store consumes:
 * - `extra` is keyed by test url, each value `{ history: [...] }`;
 * - `history` is the flat fallback series (used when the default url has no
 *   entry in `extra`);
 * - both may be empty — exactly the state the #2287 regression surfaced.
 *
 * Topology (a group's `now` is its currently-selected member):
 * - GLOBAL (Selector)     -> PROXY | DIRECT        now: PROXY
 * - PROXY  (Selector)     -> SG | JP | HK | US | CN  now: SG
 * - BLOCK  (Selector)     -> DIRECT | REJECT        now: DIRECT (no reading)
 * - SG (URLTest)          -> SG 01 | SG 02          now: SG 02
 * - JP (URLTest)          -> JP 01
 * - HK (URLTest)          -> HK 01
 * - US (URLTest)          -> US 01   (group itself has no reading)
 * - CN (URLTest)          -> CN 01
 * - FB (Fallback)         -> SG 01 | SG 02          now: SG 01
 * - LB (LoadBalance)      -> SG 01 | SG 02          (no single current member)
 * - SG 01 .. CN 01 (leaf nodes)
 * - DIRECT, REJECT
 */
import type { Proxy } from '~/types'

/** The latency-test url the config layer falls back to. */
export const TEST_URL = 'https://latency.test/default'

interface Point {
  time: string
  delay: number
}

/** `extra` entry for one test url: `{ history: series }`. */
const withExtra = (delay: number): Record<string, unknown> => ({
  [TEST_URL]: { history: [{ time: 't0', delay }] },
})
const withFlatHistory = (delays: number[]): Point[] =>
  delays.map((d, i) => ({ time: `t${i}`, delay: d }))

interface Seed extends Partial<Omit<Proxy, 'extra' | 'history'>> {
  name: string
  type: string
  /** Current delay under TEST_URL (nested `extra` shape). */
  extraDelay?: number
  /** Flat fallback series. */
  flatHistory?: number[]
}

const seedProxy = ({ extraDelay, flatHistory, ...rest }: Seed): Proxy => ({
  all: [],
  icon: '',
  extra: extraDelay != null ? withExtra(extraDelay) : {},
  history: flatHistory ? withFlatHistory(flatHistory) : [],
  hidden: false,
  udp: true,
  xudp: true,
  tfo: true,
  now: '',
  ...rest,
})

export const seedProxies: Proxy[] = [
  seedProxy({
    name: 'GLOBAL',
    type: 'Selector',
    now: 'PROXY',
    all: ['PROXY', 'DIRECT'],
  }),
  seedProxy({
    name: 'PROXY',
    type: 'Selector',
    now: 'SG',
    all: ['SG', 'JP', 'HK', 'US', 'CN'],
  }),
  // A group whose member has no recorded reading -> NOT_CONNECTED.
  seedProxy({
    name: 'BLOCK',
    type: 'Selector',
    now: 'DIRECT',
    all: ['DIRECT', 'REJECT'],
  }),

  seedProxy({
    name: 'SG',
    type: 'URLTest',
    now: 'SG 02',
    all: ['SG 01', 'SG 02'],
    extraDelay: 57,
    flatHistory: [60, 55, 57],
  }),
  seedProxy({
    name: 'JP',
    type: 'URLTest',
    now: 'JP 01',
    all: ['JP 01'],
    extraDelay: 128,
    flatHistory: [130, 125, 128],
  }),
  seedProxy({
    name: 'HK',
    type: 'URLTest',
    now: 'HK 01',
    all: ['HK 01'],
    extraDelay: 45,
    flatHistory: [48, 44, 45],
  }),
  // No extra/history on the group itself — the #2287 regression case.
  seedProxy({ name: 'US', type: 'URLTest', now: 'US 01', all: ['US 01'] }),
  seedProxy({
    name: 'CN',
    type: 'URLTest',
    now: 'CN 01',
    all: ['CN 01'],
    extraDelay: 6,
    flatHistory: [8, 5, 6],
  }),

  seedProxy({
    name: 'FB',
    type: 'Fallback',
    now: 'SG 01',
    all: ['SG 01', 'SG 02'],
    extraDelay: 32,
    flatHistory: [35, 30, 32],
  }),
  // Load-balance: no single current member, so latency is the member average.
  seedProxy({
    name: 'LB',
    type: 'LoadBalance',
    all: ['SG 01', 'SG 02'],
    flatHistory: [46, 44, 44],
  }),

  seedProxy({
    name: 'SG 01',
    type: 'Shadowsocks',
    extraDelay: 32,
    flatHistory: [35, 30, 32],
  }),
  seedProxy({
    name: 'SG 02',
    type: 'Shadowsocks',
    extraDelay: 57,
    flatHistory: [60, 55, 57],
  }),
  seedProxy({
    name: 'JP 01',
    type: 'Shadowsocks',
    extraDelay: 128,
    flatHistory: [130, 125, 128],
  }),
  seedProxy({
    name: 'HK 01',
    type: 'Shadowsocks',
    extraDelay: 45,
    flatHistory: [48, 44, 45],
  }),
  seedProxy({
    name: 'US 01',
    type: 'Shadowsocks',
    extraDelay: 198,
    flatHistory: [210, 195, 198],
  }),
  seedProxy({
    name: 'CN 01',
    type: 'Shadowsocks',
    extraDelay: 6,
    flatHistory: [8, 5, 6],
  }),

  seedProxy({ name: 'DIRECT', type: 'Direct' }),
  seedProxy({ name: 'REJECT', type: 'Reject' }),
]

/** Current delay each leaf shows (its `extra` TEST_URL reading). */
export const LEAF_DELAY: Record<string, number> = {
  'SG 01': 32,
  'SG 02': 57,
  'JP 01': 128,
  'HK 01': 45,
  'US 01': 198,
  'CN 01': 6,
}

/**
 * Expected group latency with no interactive probe:
 * - Selector / URLTest / Fallback: the currently-selected member's delay.
 * - LoadBalance: the average of its members' delays.
 */
export const GROUP_EXPECTED: Record<string, number> = {
  PROXY: 57, // now: SG -> SG 02 = 57
  GLOBAL: 57, // now: PROXY -> SG 02 = 57
  SG: 57, // now: SG 02 = 57
  JP: 128, // now: JP 01 = 128
  HK: 45, // now: HK 01 = 45
  US: 198, // now: US 01 = 198 (group itself has no reading)
  CN: 6, // now: CN 01 = 6
  FB: 32, // now: SG 01 = 32
  LB: 45, // avg(SG 01 = 32, SG 02 = 57) = 45
}

/** The mock `/proxies` payload the store's fetch path consumes (keyed). */
export const mockProxies = {
  proxies: Object.fromEntries(seedProxies.map((p) => [p.name, p])),
}
