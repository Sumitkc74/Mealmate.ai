import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { AiUsageCounter } from '../models/AiUsageCounter';
import { findAllergyConflict } from '../utils/allergens';
import { findDietaryConflict } from '../utils/dietary';

/**
 * Public generative AI demo for guests — built, but OFF by default.
 *
 * Enabling spends the owner's Gemini quota on anonymous visitors, so
 * the kill switch (`GUEST_GEN_DEMO_ENABLED`, default false) is the
 * owner's decision; see docs/GENERATIVE_DEMO_PROPOSAL.md. While off,
 * every entry point answers plainly and the generator is never
 * called, so no quota is spent. Turning it on is an env flip only.
 *
 * Bounds when on (all fail-closed):
 * - 3 fixed prompts only; no free-form guest text reaches the model.
 *   The only guest input forwarded is pantry names that match the
 *   fixed allowlist below, plus allergy/diet labels from fixed lists.
 * - Per-IP and global daily caps (env-tunable), 1 concurrent call.
 * - Output length-capped, links stripped, and screened against the
 *   guest's allergies/diets with the same checks as authenticated
 *   generation; a screened-out or failed answer falls back plainly
 *   to the local (no-quota) demo instead of showing unsafe text.
 */

export interface GuestGenDemoConfig {
  enabled: boolean;
  perIpDailyLimit: number;
  globalDailyLimit: number;
}

export const GUEST_GEN_DEMO_DEFAULTS: GuestGenDemoConfig = {
  enabled: false,
  perIpDailyLimit: 3,
  globalDailyLimit: 30,
};

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Read config from env; anything but an explicit "true" stays off. */
export function guestGenDemoConfig(
  env: NodeJS.ProcessEnv = process.env
): GuestGenDemoConfig {
  return {
    enabled: env.GUEST_GEN_DEMO_ENABLED === 'true',
    perIpDailyLimit: positiveInt(
      env.GUEST_GEN_DEMO_PER_IP_DAILY,
      GUEST_GEN_DEMO_DEFAULTS.perIpDailyLimit
    ),
    globalDailyLimit: positiveInt(
      env.GUEST_GEN_DEMO_GLOBAL_DAILY,
      GUEST_GEN_DEMO_DEFAULTS.globalDailyLimit
    ),
  };
}

export interface GuestGenDemoPrompt {
  id: string;
  label: string;
  /** Fixed instruction sent to the model; never guest-supplied. */
  instruction: string;
  usesPantry: boolean;
}

export const GUEST_GEN_DEMO_PROMPTS: readonly GuestGenDemoPrompt[] = [
  {
    id: 'pantry-dinner',
    label: 'Turn my pantry items into a dinner idea',
    instruction:
      'Suggest one simple dinner idea using mainly the listed pantry items. ' +
      'Keep it under 120 words. Do not include links.',
    usesPantry: true,
  },
  {
    id: 'quick-vegetarian',
    label: 'Give me a quick vegetarian dinner idea',
    instruction:
      'Suggest one quick vegetarian dinner idea that takes 30 minutes or less. ' +
      'Keep it under 120 words. Do not include links.',
    usesPantry: false,
  },
  {
    id: 'high-protein',
    label: 'Explain a high-protein dinner that fits my diet',
    instruction:
      'Suggest one high-protein dinner idea and briefly say why it is high in ' +
      'protein. Keep it under 120 words. Do not include links.',
    usesPantry: false,
  },
];

/**
 * Pantry names that may be forwarded to the model. Anything else the
 * guest saved is dropped (never forwarded verbatim), which bounds
 * prompt-injection and abuse through pantry item names.
 */
export const GUEST_GEN_DEMO_PANTRY_ALLOWLIST: readonly string[] = [
  'rice', 'egg', 'eggs', 'pasta', 'flour', 'bread', 'potato', 'potatoes',
  'onion', 'garlic', 'tomato', 'tomatoes', 'carrot', 'carrots', 'peas',
  'beans', 'black beans', 'kidney beans', 'chickpeas', 'lentils', 'tofu',
  'chicken', 'beef', 'pork', 'fish', 'tuna', 'milk', 'cheese', 'yogurt',
  'butter', 'olive oil', 'vegetable oil', 'soy sauce', 'spinach',
  'broccoli', 'cauliflower', 'cabbage', 'bell pepper', 'mushroom',
  'mushrooms', 'zucchini', 'cucumber', 'lemon', 'lime', 'banana',
  'apple', 'oats', 'peanut butter', 'peanuts', 'almonds', 'walnuts',
  'sesame oil', 'coconut milk', 'curry powder', 'cumin', 'turmeric',
  'chili', 'ginger', 'cilantro', 'parsley', 'basil', 'salt', 'sugar',
  'honey', 'corn', 'sweet potato', 'quinoa', 'couscous', 'noodles',
  'tortilla', 'avocado', 'shrimp', 'salmon', 'sausage', 'bacon', 'ham',
  'paneer', 'ghee', 'mustard oil', 'dal', 'atta', 'semolina',
];

const ALLOWLIST = new Set(GUEST_GEN_DEMO_PANTRY_ALLOWLIST);

/** Keep only allowlisted pantry names (case-insensitive, deduped, max 12). */
export function filterDemoPantry(names: readonly string[]): string[] {
  const kept: string[] = [];
  for (const name of names) {
    const normalized = name.trim().toLowerCase();
    if (ALLOWLIST.has(normalized) && !kept.includes(normalized)) {
      kept.push(normalized);
      if (kept.length >= 12) break;
    }
  }
  return kept;
}

export const GUEST_GEN_DEMO_MESSAGES = {
  disabled:
    'The AI demo is not turned on. The free demo questions above still work, or sign in to chat with AI for real.',
  cappedIp:
    'You have used today\u2019s AI demo answers. They reset tomorrow, or sign in to chat with AI for real.',
  cappedGlobal:
    'Today\u2019s AI demo answers are all used up. Please try again tomorrow, or sign in to chat with AI for real.',
  busy: 'The AI demo is busy right now. Please try again in a moment.',
  failed:
    'The AI demo could not answer right now. The free demo questions above still work.',
  screened:
    'That answer did not fit your saved allergies or diet, so we did not show it. Please try another demo question.',
  unknownPrompt: 'Please pick one of the demo questions.',
} as const;

export type GuestGenDemoOutcome =
  | {
      ok: true;
      promptId: string;
      answer: string;
      label: string;
      remainingToday: number;
    }
  | { ok: false; reason: keyof typeof GUEST_GEN_DEMO_MESSAGES; message: string };

/** Generates one answer; injected so tests never spend quota. */
export type GuestGenDemoGenerator = (input: {
  instruction: string;
  pantry: string[];
  allergies: string[];
  dietaryPreferences: string[];
}) => Promise<string>;

const MAX_ANSWER_CHARS = 900;

/** Strip links/markdown link syntax and cap length. */
export function cleanDemoAnswer(raw: string): string {
  return raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+\n/g, '\n')
    .trim()
    .slice(0, MAX_ANSWER_CHARS)
    .trim();
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** Daily cap storage. Production uses Mongo; tests use memory. */
export interface GuestGenDemoCounterStore {
  counts(day: string, ip: string): Promise<{ global: number; perIp: number }>;
  reserve(
    day: string,
    ip: string,
    limits: { perIp: number; global: number }
  ): Promise<
    | { ok: true; global: number; perIp: number }
    | { ok: false; reason: 'cappedIp' | 'cappedGlobal' }
  >;
}

export class MemoryGuestGenDemoCounterStore implements GuestGenDemoCounterStore {
  private day = '';
  private global = 0;
  private perIp = new Map<string, number>();

  private roll(day: string): void {
    if (this.day !== day) {
      this.day = day;
      this.global = 0;
      this.perIp = new Map();
    }
  }

  async counts(day: string, ip: string) {
    this.roll(day);
    return { global: this.global, perIp: this.perIp.get(ip) ?? 0 };
  }

  async reserve(day: string, ip: string, limits: { perIp: number; global: number }) {
    this.roll(day);
    const perIp = this.perIp.get(ip) ?? 0;
    if (perIp >= limits.perIp) return { ok: false as const, reason: 'cappedIp' as const };
    if (this.global >= limits.global) return { ok: false as const, reason: 'cappedGlobal' as const };
    this.perIp.set(ip, perIp + 1);
    this.global += 1;
    return { ok: true as const, global: this.global, perIp: perIp + 1 };
  }
}

/**
 * Mongo-backed caps: restarts and extra instances share the same
 * daily counts. IPs are hashed, never stored plain. Reservation is
 * conditional-increment on both counters (per-IP first, rolled
 * back if the global cap is full), so concurrent instances cannot
 * both slip past a cap. Fail-closed: if Mongo is unreachable the
 * reservation throws and the runner answers plainly without
 * spending quota.
 */
export class MongoGuestGenDemoCounterStore implements GuestGenDemoCounterStore {
  private keys(day: string, ip: string) {
    const hash = createHash('sha256').update(ip).digest('hex');
    return {
      global: `guest-demo:${day}:global`,
      perIp: `guest-demo:${day}:ip:${hash}`,
      expiresAt: new Date(`${day}T00:00:00Z`).getTime() + 2 * 86_400_000,
    };
  }

  private assertConnected(): void {
    if (mongoose.connection.readyState !== 1) throw new Error('counter store unavailable');
  }

  async counts(day: string, ip: string) {
    this.assertConnected();
    const keys = this.keys(day, ip);
    const docs = await AiUsageCounter.find({ key: { $in: [keys.global, keys.perIp] } }).lean();
    const byKey = new Map(docs.map((d) => [d.key, d.count]));
    return { global: byKey.get(keys.global) ?? 0, perIp: byKey.get(keys.perIp) ?? 0 };
  }

  private async reserveOne(key: string, limit: number, expiresAt: number): Promise<number | null> {
    await AiUsageCounter.updateOne(
      { key },
      { $setOnInsert: { count: 0, expiresAt: new Date(expiresAt) } },
      { upsert: true }
    );
    const doc = await AiUsageCounter.findOneAndUpdate(
      { key, count: { $lt: limit } },
      { $inc: { count: 1 } },
      { new: true }
    ).lean();
    return doc?.count ?? null;
  }

  async reserve(day: string, ip: string, limits: { perIp: number; global: number }) {
    this.assertConnected();
    const keys = this.keys(day, ip);
    const perIp = await this.reserveOne(keys.perIp, limits.perIp, keys.expiresAt);
    if (perIp === null) return { ok: false as const, reason: 'cappedIp' as const };
    const global = await this.reserveOne(keys.global, limits.global, keys.expiresAt);
    if (global === null) {
      await AiUsageCounter.updateOne(
        { key: keys.perIp, count: { $gt: 0 } },
        { $inc: { count: -1 } }
      );
      return { ok: false as const, reason: 'cappedGlobal' as const };
    }
    return { ok: true as const, global, perIp };
  }
}

/**
 * Runner: daily caps (persistent in production) + single
 * concurrency per process. Concurrency stays in-process; with
 * multiple instances each allows one, which the shared caps
 * still bound in total.
 */
export class GuestGenDemoRunner {
  private inFlight = false;

  constructor(
    private readonly config: () => GuestGenDemoConfig,
    private readonly generate: GuestGenDemoGenerator,
    private readonly now: () => Date = () => new Date(),
    private readonly store: GuestGenDemoCounterStore = new MemoryGuestGenDemoCounterStore()
  ) {}

  async status(ip: string): Promise<{
    enabled: boolean;
    prompts: Array<{ id: string; label: string }>;
    remainingToday: number;
    message?: string;
  }> {
    const config = this.config();
    if (!config.enabled) {
      return { enabled: false, prompts: [], remainingToday: 0, message: GUEST_GEN_DEMO_MESSAGES.disabled };
    }
    let remainingToday = 0;
    try {
      const counts = await this.store.counts(utcDay(this.now()), ip);
      remainingToday = Math.max(0, Math.min(config.perIpDailyLimit - counts.perIp, config.globalDailyLimit - counts.global));
    } catch {
      remainingToday = 0;
    }
    return {
      enabled: true,
      prompts: GUEST_GEN_DEMO_PROMPTS.map(({ id, label }) => ({ id, label })),
      remainingToday,
    };
  }

  async run(input: {
    ip: string;
    promptId: string;
    pantry?: readonly string[];
    allergies?: readonly string[];
    dietaryPreferences?: readonly string[];
  }): Promise<GuestGenDemoOutcome> {
    const config = this.config();
    if (!config.enabled) return fail('disabled');
    const prompt = GUEST_GEN_DEMO_PROMPTS.find((p) => p.id === input.promptId);
    if (!prompt) return fail('unknownPrompt');
    if (this.inFlight) return fail('busy');

    const pantry = prompt.usesPantry ? filterDemoPantry(input.pantry ?? []) : [];
    const allergies = [...(input.allergies ?? [])].slice(0, 20);
    const dietaryPreferences = [...(input.dietaryPreferences ?? [])].slice(0, 20);

    // Claim the single slot before the async reservation, or two
    // concurrent runs could both pass the busy check.
    this.inFlight = true;
    let reserved: Awaited<ReturnType<GuestGenDemoCounterStore['reserve']>>;
    let raw: string;
    try {
      // Count before generating: a failed/slow call still spent quota.
      reserved = await this.store.reserve(utcDay(this.now()), input.ip, {
        perIp: config.perIpDailyLimit,
        global: config.globalDailyLimit,
      });
      if (!reserved.ok) return fail(reserved.reason);
      raw = await this.generate({ instruction: prompt.instruction, pantry, allergies, dietaryPreferences });
    } catch {
      return fail('failed');
    } finally {
      this.inFlight = false;
    }

    const answer = cleanDemoAnswer(raw ?? '');
    if (!answer) return fail('failed');
    if (findAllergyConflict([answer], allergies) || findDietaryConflict([answer], dietaryPreferences)) {
      return fail('screened');
    }
    return {
      ok: true,
      promptId: prompt.id,
      answer,
      label: 'Demo · live Gemini answer, limited daily',
      remainingToday: Math.max(0, Math.min(config.perIpDailyLimit - reserved.perIp, config.globalDailyLimit - reserved.global)),
    };
  }
}

function fail(reason: keyof typeof GUEST_GEN_DEMO_MESSAGES): GuestGenDemoOutcome {
  return { ok: false, reason, message: GUEST_GEN_DEMO_MESSAGES[reason] };
}
