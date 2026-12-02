/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { db, KeyRow } from './db';
import { AMsg } from './stream';
import { ToolDef } from './tools';
import { useKeysStore } from '@/store/keys';

/**
 * One entry in the fallback pool: a specific key + model pair that
 * streamResilient() may switch to when the current key/model is
 * rate limited, out of quota, overloaded, or unreachable.
 */
export interface FallbackEntry {
  keyId: string;
  model: string;
}

export interface PoolConfig {
  enabled: boolean;
  fallbacks: FallbackEntry[];
}

export const DEFAULT_POOL_CONFIG: PoolConfig = {
  enabled: false,
  fallbacks: [],
};

const POOL_CONFIG_META_KEY = 'failoverPool';
const FAILOVER_COUNT_META_KEY = 'failoverEventsCount';

/** Options accepted by streamResilient() in lib/resilience.ts. */
export interface StreamWithFailoverOptions {
  keyId?: string;
  provider: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
  thinkingLevel?: 'off' | 'auto' | 'high';
  tools?: ToolDef[];
  messages: AMsg[];
  signal?: AbortSignal;
}

/** Emitted by streamResilient() whenever it switches to a fallback key/model. */
export type SwitchEvent = {
  type: 'switch';
  from: string;
  to: string;
  reason: string;
  keyId: string;
};

// ---------------------------------------------------------------------------
// Pool config persistence (Dexie `meta` key-value table)
// ---------------------------------------------------------------------------

export async function getPoolConfig(): Promise<PoolConfig> {
  try {
    const row = await db.meta.get(POOL_CONFIG_META_KEY);
    if (row && row.value && typeof row.value === 'object') {
      const val = row.value as Partial<PoolConfig>;
      return {
        enabled: Boolean(val.enabled),
        fallbacks: Array.isArray(val.fallbacks) ? val.fallbacks : [],
      };
    }
  } catch {}
  return { ...DEFAULT_POOL_CONFIG };
}

export async function savePoolConfig(cfg: PoolConfig): Promise<PoolConfig> {
  try {
    await db.meta.put({ key: POOL_CONFIG_META_KEY, value: cfg });
  } catch {}
  return cfg;
}

// ---------------------------------------------------------------------------
// Cooldowns: in-memory, per browser tab. A key+model pair that just failed
// (or is being simulated as failed, for testing in Settings) is parked here
// for a short window so findNextCandidate() skips it on the next attempt.
// ---------------------------------------------------------------------------

interface Cooldown {
  until: number;
  reason: string;
}

const cooldowns = new Map<string, Cooldown>();
const simulated429s = new Map<string, number>(); // keyId -> expiry timestamp

const DEFAULT_COOLDOWN_MS = 60_000;

function cooldownKey(keyId: string, model?: string): string {
  return model ? `${keyId}:${model}` : keyId;
}

/** Marks a key (optionally scoped to a model) as cooling down. */
export function setCooldown(keyId: string, reason = 'Rate limited', durationMs = DEFAULT_COOLDOWN_MS, model?: string): void {
  cooldowns.set(cooldownKey(keyId, model), { until: Date.now() + Math.max(1000, durationMs), reason });
}

/** Returns the active cooldown for a key (ignoring model scoping), or null if it is ready. */
export function getCooldown(keyId: string): Cooldown | null {
  const now = Date.now();
  let soonest: Cooldown | null = null;
  for (const [k, c] of cooldowns) {
    if (k !== keyId && !k.startsWith(`${keyId}:`)) continue;
    if (c.until <= now) {
      cooldowns.delete(k);
      continue;
    }
    if (!soonest || c.until > soonest.until) soonest = c;
  }
  return soonest;
}

export function isKeyOnCooldown(keyId: string, model?: string): boolean {
  const now = Date.now();
  if (model) {
    const c = cooldowns.get(cooldownKey(keyId, model));
    if (c && c.until > now) return true;
  }
  const c = cooldowns.get(keyId);
  if (c && c.until > now) return true;
  return Boolean(getCooldown(keyId));
}

export function clearCooldown(keyId: string, model?: string): void {
  if (model) {
    cooldowns.delete(cooldownKey(keyId, model));
  }
  cooldowns.delete(keyId);
  for (const k of Array.from(cooldowns.keys())) {
    if (k.startsWith(`${keyId}:`)) cooldowns.delete(k);
  }
  simulated429s.delete(keyId);
}

/**
 * Dev/testing helper surfaced in Settings ("Test Failover"): pretends a key
 * just received a 429 so the pool/cooldown UI (and findNextCandidate) can be
 * exercised without actually hitting a provider's rate limit.
 */
export function setSimulated429(keyId: string, durationSec = 60): void {
  simulated429s.set(keyId, Date.now() + Math.max(1, durationSec) * 1000);
  setCooldown(keyId, 'Simulated 429', durationSec * 1000);
}

export function isSimulated429(keyId: string): boolean {
  const expiry = simulated429s.get(keyId);
  if (expiry === undefined) return false;
  if (expiry <= Date.now()) {
    simulated429s.delete(keyId);
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Failover event bookkeeping (shown in Settings > Usage as "Failover Events")
// ---------------------------------------------------------------------------

export async function recordFailoverEvent(): Promise<void> {
  try {
    const row = await db.meta.get(FAILOVER_COUNT_META_KEY);
    const count = Number(row?.value || 0) + 1;
    await db.meta.put({ key: FAILOVER_COUNT_META_KEY, value: count });
  } catch {}
}

// ---------------------------------------------------------------------------
// Candidate selection
// ---------------------------------------------------------------------------

export interface FailoverCandidate {
  key: KeyRow;
  model: string;
}

/**
 * Given the key/model currently in use, finds the next untried, non-cooldown
 * fallback from the pool config. Also puts the *current* key+model on
 * cooldown, since reaching this point means it just failed (rate limit,
 * quota, overload, timeout, or network error).
 */
export function findNextCandidate(
  currentKeyId: string,
  currentProvider: string,
  currentModel: string,
  poolConfig: PoolConfig
): FailoverCandidate | null {
  if (currentKeyId) {
    setCooldown(currentKeyId, 'Failed over', DEFAULT_COOLDOWN_MS, currentModel);
  }

  if (!poolConfig?.fallbacks?.length) return null;

  const allKeys: KeyRow[] = useKeysStore.getState().keys || [];

  for (const fb of poolConfig.fallbacks) {
    if (!fb?.keyId || !fb?.model) continue;
    if (fb.keyId === currentKeyId && fb.model === currentModel) continue;

    if (isSimulated429(fb.keyId)) continue;
    if (isKeyOnCooldown(fb.keyId, fb.model)) continue;

    const key = allKeys.find((k) => k.id === fb.keyId);
    if (!key) continue;
    if (key.status === 'invalid') continue;

    return { key, model: fb.model };
  }

  return null;
}
