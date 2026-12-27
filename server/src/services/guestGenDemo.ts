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

interface DayCounters {
  day: string;
  global: number;
  perIp: Map<string, number>;
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Stateful runner: daily caps + single concurrency. One instance per
 * server process (in-memory; a restart resets the day, which only
 * ever errs toward the global cap being re-counted from zero — the
 * per-IP cap and the kill switch still bound abuse, and the owner
 * can flip the switch off at any time).
 */
export class GuestGenDemoRunner {
  private counters: DayCounters = { day: '', global: 0, perIp: new Map() };
  private inFlight = false;

  constructor(
    private readonly config: () => GuestGenDemoConfig,
    private readonly generate: GuestGenDemoGenerator,
    private readonly now: () => Date = () => new Date()
  ) {}

  status(ip: string): {
    enabled: boolean;
    prompts: Array<{ id: string; label: string }>;
    remainingToday: number;
    message?: string;
  } {
    const config = this.config();
    this.rollDay();
    const used = this.counters.perIp.get(ip) ?? 0;
    return {
      enabled: config.enabled,
      prompts: config.enabled
        ? GUEST_GEN_DEMO_PROMPTS.map(({ id, label }) => ({ id, label }))
        : [],
      remainingToday: config.enabled
        ? Math.max(
            0,
            Math.min(
              config.perIpDailyLimit - used,
              config.globalDailyLimit - this.counters.global
            )
          )
        : 0,
      ...(config.enabled ? {} : { message: GUEST_GEN_DEMO_MESSAGES.disabled }),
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
    this.rollDay();
    const usedByIp = this.counters.perIp.get(input.ip) ?? 0;
    if (usedByIp >= config.perIpDailyLimit) return fail('cappedIp');
    if (this.counters.global >= config.globalDailyLimit) {
      return fail('cappedGlobal');
    }
    if (this.inFlight) return fail('busy');

    const pantry = prompt.usesPantry ? filterDemoPantry(input.pantry ?? []) : [];
    const allergies = [...(input.allergies ?? [])].slice(0, 20);
    const dietaryPreferences = [...(input.dietaryPreferences ?? [])].slice(0, 20);

    // Count before generating: a failed/slow call still spent quota,
    // so it still counts against both caps (fail-closed).
    this.counters.perIp.set(input.ip, usedByIp + 1);
    this.counters.global += 1;
    this.inFlight = true;
    let raw: string;
    try {
      raw = await this.generate({
        instruction: prompt.instruction,
        pantry,
        allergies,
        dietaryPreferences,
      });
    } catch {
      return fail('failed');
    } finally {
      this.inFlight = false;
    }

    const answer = cleanDemoAnswer(raw ?? '');
    if (!answer) return fail('failed');
    // Same screening as authenticated generation: never show an answer
    // that names a conflicting allergen/diet ingredient.
    if (
      findAllergyConflict([answer], allergies) ||
      findDietaryConflict([answer], dietaryPreferences)
    ) {
      return fail('screened');
    }
    return {
      ok: true,
      promptId: prompt.id,
      answer,
      label: 'Demo \u00b7 live Gemini answer, limited daily',
      remainingToday: Math.max(
        0,
        Math.min(
          config.perIpDailyLimit - (usedByIp + 1),
          config.globalDailyLimit - this.counters.global
        )
      ),
    };
  }

  private rollDay(): void {
    const day = utcDay(this.now());
    if (this.counters.day !== day) {
      this.counters = { day, global: 0, perIp: new Map() };
    }
  }
}

function fail(reason: keyof typeof GUEST_GEN_DEMO_MESSAGES): GuestGenDemoOutcome {
  return { ok: false, reason, message: GUEST_GEN_DEMO_MESSAGES[reason] };
}
