import { getApiBaseUrl } from '@/lib/api';

/**
 * Public generative AI demo (server-gated, OFF by default).
 *
 * The server decides: while `GUEST_GEN_DEMO_ENABLED` is not "true",
 * status reports disabled with no prompts and the UI shows nothing
 * extra — the local no-quota demo stays the guest experience. When
 * the owner flips the env flag, the fixed prompts appear here with
 * no client change. All messages are plain English from the server;
 * failures fall back to the local demo wording below.
 */

export interface GuestGenDemoStatus {
  enabled: boolean;
  prompts: Array<{ id: string; label: string }>;
  remainingToday: number;
  message?: string;
}

export type GuestGenDemoResult =
  | { ok: true; answer: string; label: string; remainingToday: number }
  | { ok: false; message: string };

export const GUEST_GEN_DEMO_FALLBACK_MESSAGE =
  'The AI demo could not answer right now. The free demo questions above still work.';

const DISABLED: GuestGenDemoStatus = {
  enabled: false,
  prompts: [],
  remainingToday: 0,
};

/** Demo status; never throws — any failure reads as disabled. */
export async function fetchGuestGenDemoStatus(
  fetchFn: typeof fetch = fetch
): Promise<GuestGenDemoStatus> {
  try {
    const response = await fetchFn(`${getApiBaseUrl()}/guest-demo/status`, {
      credentials: 'include',
    });
    if (!response.ok) return DISABLED;
    const body = (await response.json()) as { demo?: GuestGenDemoStatus };
    const demo = body.demo;
    if (!demo || demo.enabled !== true || !Array.isArray(demo.prompts)) {
      return DISABLED;
    }
    return demo;
  } catch {
    return DISABLED;
  }
}

/** Run one fixed prompt; never throws. */
export async function runGuestGenDemo(
  input: {
    promptId: string;
    pantry: string[];
    allergies: string[];
    dietaryPreferences: string[];
  },
  fetchFn: typeof fetch = fetch
): Promise<GuestGenDemoResult> {
  try {
    const response = await fetchFn(`${getApiBaseUrl()}/guest-demo/run`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error('demo unavailable');
    const body = (await response.json()) as {
      demo?:
        | { ok: true; answer: string; label: string; remainingToday: number }
        | { ok: false; message: string };
    };
    if (!body.demo) throw new Error('demo unavailable');
    return body.demo.ok
      ? body.demo
      : { ok: false, message: body.demo.message || GUEST_GEN_DEMO_FALLBACK_MESSAGE };
  } catch {
    return { ok: false, message: GUEST_GEN_DEMO_FALLBACK_MESSAGE };
  }
}
