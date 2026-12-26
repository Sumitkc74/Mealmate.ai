import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/authStore';
import { useGuestStore } from '@/stores/guestStore';
import { isSubstitutionSafe } from '@/lib/substitutions';
import ReactMarkdown from 'react-markdown';

import {
  useAssistantChat,
  streamAssistantChat,
  type AppliedAction,
  type ChatMessage,
  type RecipeReference,
} from '@/hooks/useAiPlanner';
import { useAiStatus } from '@/hooks/useAiStatus';
import { api, extractErrorMessage, resolveImageUrl } from '@/lib/api';
import {
  GUEST_AI_DEMO_PROMPTS,
  answerGuestDemoQuestion,
  consumeGuestDemoUse,
  guestDemoUsage,
  type GuestAiDemoPrompt,
  type GuestDemoAnswer,
} from '@/lib/guestAiDemo';
import type { Recipe } from '@/types';
import { GuestGenDemo } from './GuestGenDemo';

/**
 * Floating cooking-assistant chat widget. Renders a sparkly FAB in the
 * bottom-right that expands into a chat panel. Backed by the AI service's
 * `/chat` endpoint (Google Gemini when `GEMINI_API_KEY` is configured;
 * graceful fallback otherwise).
 *
 * Conversation state is held in component memory only — refreshing the page
 * starts a fresh chat.
 */

/** A single rendered chat turn — assistant turns may carry applied actions. */
interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  appliedActions?: AppliedAction[];
  /** Library recipes named in the reply, linked under the message. */
  recipeReferences?: RecipeReference[];
}

/** A recipe reference returned with a recipe-QA answer (only the title is rendered). */
interface QaRecipeRef {
  title: string;
}

export function AiAssistant() {
  const [tab, setTab] = useState<'assistant' | 'recipe-qa' | 'substitutes'>('assistant');
  const [qaQuestion, setQaDraft] = useState('');
  const [qaHistory, setQaHistory] = useState<{ question: string; answer: string; recipes: QaRecipeRef[] }[]>([]);
  const [qaLoading, setQaLoading] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  const [subQuery, setSubQuery] = useState('');
  const [subResults, setSubResults] = useState<{ target: string; substitute: string; ratio: string; context: string; notes: string }[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);
  const isAuthed = useAuthStore((s) => Boolean(s.user));
  const userAllergies = useAuthStore((s) => s.user?.allergies);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const userDietary = useAuthStore((s) => s.user?.dietaryPreferences);
  const guestDietaryPrefs = useGuestStore((s) => s.dietaryPreferences);

  async function searchSubstitutes(ing: string) {
    const clean = ing.trim();
    if (!clean) return;
    setSubLoading(true);
    setSubError(null);
    try {
      // Routed through the shared api client (baseURL = VITE_API_URL) so this
      // works in production: a relative /api path only works behind Vite's
      // dev/preview proxy and returns the SPA HTML on Vercel.
      const res = await api.get<{ substitutions?: Array<{ target: string; substitute: string; ratio: string; context: string; notes: string }> }>(
        '/ai/knowledge/substitutes',
        {
          // Guests send local allergies and dietary rules so swaps
          // are screened the same way a signed-in profile's are
          // (server merges profile ones).
          params: {
            ingredient: clean,
            ...(!isAuthed && guestAllergies.length > 0
              ? { allergies: guestAllergies.join(',') }
              : {}),
            ...(!isAuthed && guestDietaryPrefs.length > 0
              ? { dietary_preferences: guestDietaryPrefs.join(',') }
              : {}),
          },
          // 30s so the call can outlast a sleeping free-tier AI service waking up.
          timeout: 30_000,
        },
      );
      const data = res.data;
      // Hard-exclude any swap conflicting with saved allergies or
      // hard dietary rules (including instructions in its notes),
      // whatever the service returned.
      const savedAllergies = isAuthed ? (userAllergies ?? []) : guestAllergies;
      const savedDietary = isAuthed ? (userDietary ?? []) : guestDietaryPrefs;
      const screened = (data.substitutions || []).filter((sub) =>
        isSubstitutionSafe(sub, savedAllergies, savedDietary)
      );
      setSubResults(screened);
      if (screened.length === 0) {
        setSubError(`No swaps found for "${clean}". Try a common ingredient like buttermilk, egg, butter, or soy sauce.`);
      }
    } catch (err) {
      setSubError(extractErrorMessage(err, 'Could not find swaps. Please try again.'));
      setSubResults([]);
    } finally {
      setSubLoading(false);
    }
  }

  async function sendQA(question: string) {
    const trimmed = question.trim();
    if (!trimmed) return;
    setQaLoading(true);
    setQaError(null);
    setQaDraft('');
    try {
      // Routed through the shared api client (baseURL = VITE_API_URL) so this
      // works in production: a relative /api path only works behind Vite's
      // dev/preview proxy and returns the SPA HTML on Vercel.
      const res = await api.post<{ answer: string; recipes?: QaRecipeRef[] }>(
        '/ai/rag/query',
        { question: trimmed, top_k: 5 },
        { timeout: 30_000 },
      );
      const data = res.data;
      setQaHistory((h) => [...h, {
        question: trimmed,
        answer: data.answer,
        recipes: data.recipes ?? [],
      }]);
    } catch (err) {
      setQaError(extractErrorMessage(err, 'Could not answer that. Please try again.'));
    } finally {
      setQaLoading(false);
    }
  }

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{ label: string; prompt: string }[]>([
    { label: 'Suggest a 30-min dinner', prompt: "Suggest a 30-minute dinner from what's in my pantry." },
    { label: 'Substitute an ingredient', prompt: 'What can I substitute for buttermilk?' },
    { label: 'Plan a healthy lunch', prompt: 'Plan a healthy lunch under 600 calories.' },
  ]);

  const queryClient = useQueryClient();
  const chat = useAssistantChat();
  const aiStatus = useAiStatus();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, chat.isPending, isStreaming]);

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || isStreaming || chat.isPending) return;
    setError(null);
    const nextTurns: ChatTurn[] = [...turns, { role: 'user', content: trimmed }];
    setTurns([...nextTurns, { role: 'assistant', content: '', appliedActions: [] }]);
    setDraft('');

    const wireMessages: ChatMessage[] = nextTurns.map((t) => ({
      role: t.role,
      content: t.content,
    }));

    setIsStreaming(true);

    try {
      await streamAssistantChat(
        { messages: wireMessages },
        {
          onToken: (chunk) => {
            setTurns((curr) => {
              const last = curr[curr.length - 1];
              if (!last || last.role !== 'assistant') return curr;
              return [
                ...curr.slice(0, -1),
                { ...last, content: last.content + chunk },
              ];
            });
          },
          onDone: (data) => {
            setIsStreaming(false);
            setTurns((curr) => {
              const last = curr[curr.length - 1];
              return [
                ...curr.slice(0, -1),
                {
                  role: 'assistant',
                  content: data.reply || last?.content || 'Done.',
                  appliedActions: data.applied_actions ?? [],
                  recipeReferences: data.recipe_references ?? [],
                },
              ];
            });
            if (data.suggestions?.length) setSuggestions(data.suggestions);
            if (data.applied_actions?.some((a) => a.status === 'applied')) {
              queryClient.invalidateQueries({ queryKey: ['mealplans'] });
              queryClient.invalidateQueries({ queryKey: ['mealplan'] });
              queryClient.invalidateQueries({ queryKey: ['grocery'] });
              if (data.applied_actions.some((a) => a.recipe?.generated)) {
                queryClient.invalidateQueries({ queryKey: ['recipes'] });
              }
            }
          },
          onError: async () => {
            // Fallback to standard HTTP mutateAsync
            try {
              const res = await chat.mutateAsync({ messages: wireMessages });
              setTurns((curr) => [
                ...curr.slice(0, -1),
                {
                  role: 'assistant',
                  content: res.reply,
                  appliedActions: res.applied_actions ?? [],
                  recipeReferences: res.recipe_references ?? [],
                },
              ]);
              if (res.suggestions?.length) setSuggestions(res.suggestions);
            } catch (fallbackErr) {
              setError(extractErrorMessage(fallbackErr, 'The assistant is unavailable right now. Please try again in a moment.'));
              setTurns((curr) => curr.slice(0, -1));
            } finally {
              setIsStreaming(false);
            }
          },
        }
      );
    } catch {
      // Fallback if streamAssistantChat itself throws synchronously
      try {
        const res = await chat.mutateAsync({ messages: wireMessages });
        setTurns((curr) => [
          ...curr.slice(0, -1),
          {
            role: 'assistant',
            content: res.reply,
            appliedActions: res.applied_actions ?? [],
            recipeReferences: res.recipe_references ?? [],
          },
        ]);
        if (res.suggestions?.length) setSuggestions(res.suggestions);
      } catch (fallbackErr) {
        setError(extractErrorMessage(fallbackErr, 'The assistant is unavailable right now. Please try again in a moment.'));
        setTurns((curr) => curr.slice(0, -1));
      } finally {
        setIsStreaming(false);
      }
    }
  }

  const llmAvailable = aiStatus.llmOnline;

  return (
    <>
      {/* Floating action button */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={open ? 'Close cooking assistant' : isAuthed ? 'Assistant — open cooking assistant' : 'AI demo — open cooking assistant'}
        className="fixed bottom-[5.25rem] right-3 z-40 flex h-11 px-3.5 md:h-12 md:bottom-6 md:right-6 md:px-4 items-center justify-center gap-1.5 rounded-full bg-brand-600 text-sm font-semibold text-white border border-brand-700 shadow-sm hover:bg-brand-700 transition"
      >
        <span aria-hidden>{open ? 'Close' : isAuthed ? 'Assistant' : 'AI demo'}</span>
      </button>

      <AnimatePresence>
        {open && (
          <motion.aside
            key="assistant-panel"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={{ duration: 0.18 }}
            className="fixed bottom-[8.5rem] right-3 z-40 flex w-[min(92vw,380px)] md:bottom-20 md:right-6 flex-col overflow-hidden rounded-lg border border-line bg-card shadow-lg"
            role="dialog"
            aria-label="Cooking assistant"
          >

            <header className="border-b border-line bg-canvas px-4 py-3 text-ink">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-ink">MealMate Assistant</p>
                  <p className="text-[11px] text-ink-soft">
                    {!isAuthed
                      ? 'Live local demo'
                      : llmAvailable
                        ? 'AI assistant'
                        : 'Limited answers'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded p-1 text-sm text-ink-soft hover:bg-canvas-soft hover:text-ink"
                  aria-label="Close"
                >
                  Close
                </button>
              </div>
              {/* Tab switcher */}
              <div className="mt-3 flex gap-2 rounded bg-canvas-soft border border-line p-1.5">
                <button
                  type="button"
                  onClick={() => setTab('assistant')}
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium transition ${
                    tab === 'assistant' ? 'bg-card text-brand-700 border border-line font-semibold' : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => setTab('recipe-qa')}
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium transition ${
                    tab === 'recipe-qa' ? 'bg-card text-brand-700 border border-line font-semibold' : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  Q&amp;A
                </button>
                <button
                  type="button"
                  onClick={() => setTab('substitutes')}
                  className={`flex-1 rounded px-2 py-1 text-xs font-medium transition ${
                    tab === 'substitutes' ? 'bg-card text-brand-700 border border-line font-semibold' : 'text-ink-soft hover:text-ink'
                  }`}
                >
                  Swaps
                </button>
              </div>
            </header>

            {/* Guest demo answers are ranked locally in the browser, so
                they work even if the AI service is down; only warn where
                a live AI call is needed. */}
            {!aiStatus.serviceOnline && !aiStatus.loading && (isAuthed || tab === 'substitutes') && (
              <div className="mx-4 mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                The AI assistant is unavailable right now. Please try again later.
                <br />
                You can still browse your{' '}
                <a href="/recipes" className="underline font-medium">saved recipes</a>{' '}
                or check your{' '}
                <a href="/pantry" className="underline font-medium">pantry</a>.
              </div>
            )}

            {tab === 'assistant' ? (
              !isAuthed ? (
                <GuestAiDemo />
              ) : (
              <>
                <div
                  ref={scrollRef}
                  className="flex max-h-[55vh] min-h-[260px] flex-1 flex-col gap-2 overflow-y-auto bg-gray-50 p-4"
                >
                  {turns.length === 0 && (
                    <div className="rounded-md bg-white p-3 text-sm text-gray-600 shadow-sm space-y-2">
                      <p>
                        Ask anything about cooking, substitutions, scaling recipes, or
                        what to make with what's in your pantry. You can also say
                        "add chicken stir fry to Friday dinner" and I'll update your
                        weekly plan.
                      </p>
                      <div className="rounded border border-amber-200 bg-amber-50/70 p-2 text-[11px] text-amber-900 leading-normal">
                        <strong>Notice:</strong> Assistant answers are estimates, not medical advice. Always check food labels for allergens.
                      </div>
                    </div>
                  )}
                  {turns.map((m, i) => (
                    <motion.div
                      key={i}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.18 }}
                      className={`flex max-w-[85%] flex-col gap-1 ${
                        m.role === 'user' ? 'self-end items-end' : 'self-start items-start'
                      }`}
                    >
                      <div
                        className={`rounded-2xl px-3 py-2 text-sm shadow-sm ${
                          m.role === 'user'
                            ? 'bg-brand-600 text-white'
                            : 'bg-white text-gray-800'
                        }`}
                      >
                        {m.content ? (
                          m.content.split('\n').map((line, j) => (
                            <p key={j} className={j > 0 ? 'mt-1' : undefined}>
                              {line}
                            </p>
                          ))
                        ) : (
                          <TypingDots />
                        )}
                      </div>
                      {m.role === 'assistant' &&
                        m.appliedActions?.map((action, k) => (
                          <AppliedActionCard key={k} action={action} />
                        ))}
                      {m.role === 'assistant' &&
                        (m.recipeReferences?.length ?? 0) > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {m.recipeReferences!.map((ref) => (
                              <Link
                                key={ref.id}
                                to={`/recipes/${ref.id}`}
                                className="rounded-full border border-line bg-white px-2.5 py-1 text-[11px] font-medium text-brand-700 shadow-sm hover:border-brand-400"
                              >
                                {ref.title}
                              </Link>
                            ))}
                          </div>
                        )}
                    </motion.div>
                  ))}
                  {(chat.isPending || isStreaming) && turns[turns.length - 1]?.role !== 'assistant' && (
                    <div className="self-start rounded-2xl bg-white px-3 py-2 text-sm text-gray-500 shadow-sm">
                      <TypingDots />
                    </div>
                  )}
                </div>


                {error && (
                  <p role="alert" className="border-t border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {error}
                  </p>
                )}

                {suggestions.length > 0 && turns.length === 0 && (
                  <div className="flex flex-wrap gap-2 border-t border-gray-100 bg-white px-3 py-2">
                    {suggestions.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        onClick={() => send(s.prompt)}
                        className="rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 transition hover:bg-brand-100"
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    send(draft);
                  }}
                  className="flex items-center gap-2 border-t border-gray-100 bg-white p-3"
                >
                  <input
          name="assistant-message"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    maxLength={500}
                    placeholder="Ask the assistant…"
                    aria-label="Chat message"
                    disabled={!aiStatus.serviceOnline}
                    className="flex-1 h-11 rounded-full border border-gray-200 px-3.5 text-base sm:text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200"
                  />
                  <button
                    type="submit"
                    disabled={!aiStatus.serviceOnline || chat.isPending || isStreaming || !draft.trim()}
                    className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50 enabled:hover:bg-brand-700"
                  >
                    Send
                  </button>
                </form>
              </>
              )
            ) : tab === 'recipe-qa' ? (
              !isAuthed ? (
                <GuestAiDemo />
              ) : (
              <>
                {/* Recipe Q&A tab */}
                <div
                  ref={scrollRef}
                  className="flex max-h-[55vh] min-h-[260px] flex-1 flex-col gap-3 overflow-y-auto bg-gray-50 p-4"
                >
                  {qaHistory.length === 0 && (
                    <div className="rounded-md bg-white p-3 text-sm text-gray-600 shadow-sm">
                      <p className="font-medium text-gray-800 mb-1">Recipe Q&A</p>
                      <p>Ask anything about recipes - ingredients, substitutes, cooking methods. Answers use general cooking knowledge, not only your saved recipes.</p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {[
                          'What can I substitute for eggs?',
                          'Which recipes use coconut milk?',
                          'What vegan recipes can I make?',
                        ].map((q) => (
                          <button
                            key={q}
                            type="button"
                            onClick={() => sendQA(q)}
                            className="rounded-full bg-brand-50 px-2 py-1 text-xs text-brand-700 hover:bg-brand-100"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {qaHistory.map((item, i) => (
                    <div key={i} className="flex flex-col gap-2">
                      <div className="self-end rounded-2xl bg-brand-600 px-3 py-2 text-sm text-white shadow-sm max-w-[85%]">
                        {item.question}
                      </div>
                      <div className="self-start rounded-2xl bg-white px-3 py-2 text-sm text-gray-800 shadow-sm max-w-[90%]">
                        <div className="prose prose-sm max-w-none">
                          <ReactMarkdown>{item.answer}</ReactMarkdown>
                        </div>
                        {item.recipes.length > 0 && (
                          <div className="mt-2 border-t border-gray-100 pt-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-500 mb-1">
                              Related recipes
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {item.recipes.slice(0, 3).map((r: QaRecipeRef, j: number) => (
                                <span
                                  key={j}
                                  className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] text-violet-700 ring-1 ring-violet-200"
                                >
                                  {r.title}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                  {qaLoading && (
                    <div className="self-start rounded-2xl bg-white px-3 py-2 text-sm text-gray-500 shadow-sm">
                      <TypingDots />
                    </div>
                  )}
                </div>
                {qaError && (
                  <p role="alert" className="border-t border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {qaError}
                  </p>
                )}
                <form
                  onSubmit={(e) => { e.preventDefault(); sendQA(qaQuestion); }}
                  className="flex items-center gap-2 border-t border-gray-100 bg-white p-3"
                >
                  <input
          name="assistant-question"
                    value={qaQuestion}
                    onChange={(e) => setQaDraft(e.target.value)}
                    maxLength={500}
                    placeholder="Ask about our recipes…"
                    aria-label="Recipe question"
                    className="flex-1 h-11 rounded-full border border-gray-200 px-3.5 text-base sm:text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200"
                  />
                  <button
                    type="submit"
                    disabled={qaLoading || !qaQuestion.trim()}
                    className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50 enabled:hover:bg-brand-700"
                  >
                    Ask
                  </button>
                </form>
              </>
              )
            ) : (
              <>
                {/* Knowledge Graph Substitutes tab */}
                <div className="flex max-h-[55vh] min-h-[260px] flex-1 flex-col gap-2 overflow-y-auto bg-gray-50 p-4">
                  <div className="rounded-md bg-white p-3 text-sm text-gray-600 shadow-sm">
                    <p className="font-medium text-gray-800 mb-1">Ingredient swaps</p>
                    <p className="text-xs text-gray-500 mb-2">
                      Find substitutes and how much to use instead.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {['Buttermilk', 'Egg', 'Butter', 'Heavy Cream', 'Soy Sauce', 'All-Purpose Flour'].map((item) => (
                        <button
                          key={item}
                          type="button"
                          onClick={() => {
                            setSubQuery(item);
                            searchSubstitutes(item);
                          }}
                          className="rounded-full bg-brand-50 px-2 py-1 text-xs text-brand-700 hover:bg-brand-100 transition"
                        >
                          {item}
                        </button>
                      ))}
                    </div>
                  </div>

                  {subLoading && (
                    <div className="self-start rounded-2xl bg-white px-3 py-2 text-sm text-gray-500 shadow-sm">
                      <TypingDots />
                    </div>
                  )}

                  {subResults.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {subResults.map((sub, idx) => (
                        <div key={idx} className="rounded-xl border border-gray-200 bg-white p-3 shadow-sm">
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-gray-900 text-sm">{sub.substitute}</span>
                            <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">
                              Ratio: {sub.ratio}
                            </span>
                          </div>
                          {sub.context && (
                            <span className="mt-1 inline-block rounded bg-gray-100 px-1.5 py-0.5 text-[10px] uppercase font-bold text-gray-600">
                              {sub.context}
                            </span>
                          )}
                          {sub.notes && (
                            <p className="mt-1.5 text-xs text-gray-600 italic">
                              "{sub.notes}"
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {subError && (
                  <p role="alert" className="border-t border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    {subError}
                  </p>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    searchSubstitutes(subQuery);
                  }}
                  className="flex items-center gap-2 border-t border-gray-100 bg-white p-3"
                >
                  <input
          name="substitute-query"
                    value={subQuery}
                    onChange={(e) => setSubQuery(e.target.value)}
                    placeholder="Search ingredient (e.g. buttermilk)…"
                    aria-label="Substitute search"
                    className="flex-1 h-11 rounded-full border border-gray-200 px-3.5 text-base sm:text-sm focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-200"
                  />
                  <button
                    type="submit"
                    disabled={subLoading || !subQuery.trim()}
                    className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition disabled:opacity-50 enabled:hover:bg-brand-700"
                  >
                    Find
                  </button>
                </form>
              </>
            )}
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * Shown to guests instead of the live chat and Q&A tabs. The questions
 * are fixed, but answers are computed live in this browser: a local
 * TF-IDF recommender ranks the real public recipes (fetched once and
 * cached for the session, plus any recipes the guest added locally)
 * against the question and the guest's local pantry. No Gemini or
 * other hosted AI model is called, so no AI quota is used. Answers are
 * capped per browser per day; there is no free-form guest chat.
 */
let guestDemoRecipeCache: Recipe[] | null = null;

async function loadGuestDemoRecipes(): Promise<Recipe[]> {
  if (guestDemoRecipeCache) return guestDemoRecipeCache;
  const items: Recipe[] = [];
  let total = Number.POSITIVE_INFINITY;
  // Bound the fetch: two pages (200 recipes) is plenty to rank a demo.
  for (let page = 1; items.length < total && page <= 2; page += 1) {
    const { data } = await api.get<{
      items: Array<Recipe & { _id?: string }>;
      total: number;
    }>('/recipes', { params: { page, limit: 100 }, timeout: 30_000 });
    total = data.total;
    if (data.items.length === 0) break;
    items.push(
      ...data.items.map((item) => ({ ...item, id: item.id ?? item._id ?? '' }))
    );
  }
  guestDemoRecipeCache = items;
  return items;
}

function GuestAiDemo() {
  const navigate = useNavigate();
  const location = useLocation();
  const guestPantry = useGuestStore((s) => s.pantry);
  const guestAllergies = useGuestStore((s) => s.allergies);
  const guestDietary = useGuestStore((s) => s.dietaryPreferences);
  const guestRecipes = useGuestStore((s) => s.recipes);
  const [selected, setSelected] = useState<GuestAiDemoPrompt | null>(null);
  const [answer, setAnswer] = useState<GuestDemoAnswer | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usage, setUsage] = useState(() => guestDemoUsage());

  async function ask(prompt: GuestAiDemoPrompt) {
    if (loading) return;
    setSelected(prompt);
    setAnswer(null);
    setError(null);
    if (guestDemoUsage().remaining <= 0) {
      setUsage(guestDemoUsage());
      setError(
        'You have used today\u2019s demo answers. They reset tomorrow, or sign in to chat with AI for real.'
      );
      return;
    }
    setLoading(true);
    try {
      const library = await loadGuestDemoRecipes();
      const result = answerGuestDemoQuestion(
        prompt,
        [...guestRecipes, ...library],
        {
          pantryIngredients: guestPantry.map((item) => item.ingredient),
          allergies: guestAllergies,
          dietaryPreferences: guestDietary,
        }
      );
      // Only a successfully produced answer counts against the cap.
      const consumed = consumeGuestDemoUse();
      setUsage(consumed);
      if (!consumed.allowed) {
        setError(
          'You have used today\u2019s demo answers. They reset tomorrow, or sign in to chat with AI for real.'
        );
        return;
      }
      setAnswer(result);
    } catch {
      setError(
        'The demo could not load the recipe list right now. Please try again in a moment.'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex max-h-[55vh] min-h-[260px] flex-1 flex-col gap-3 overflow-y-auto bg-gray-50 p-4">
      <div className="rounded-md bg-white p-3 text-sm text-gray-600 shadow-sm">
        <p className="font-medium text-gray-800 mb-1">Try a demo question</p>
        <p className="text-xs text-gray-500">
          Fixed demo questions, answered live in your browser: a local
          TF-IDF recommender ranks real MealMate recipes, using your
          saved pantry where it fits. Nothing is sent to Gemini or any
          AI model. {usage.remaining} of {usage.limit} demo answers
          left today.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {GUEST_AI_DEMO_PROMPTS.map((prompt) => (
            <button
              key={prompt.id}
              type="button"
              aria-pressed={selected?.id === prompt.id}
              disabled={loading}
              onClick={() => void ask(prompt)}
              className={`rounded-full px-2 py-1 text-xs transition disabled:opacity-50 ${
                selected?.id === prompt.id
                  ? 'bg-brand-600 font-semibold text-white'
                  : 'bg-brand-50 text-brand-700 hover:bg-brand-100'
              }`}
            >
              {prompt.question}
            </button>
          ))}
        </div>
      </div>

      <GuestGenDemo
        pantryIngredients={guestPantry.map((item) => item.ingredient)}
        allergies={guestAllergies}
        dietaryPreferences={guestDietary}
      />

      {selected && (
        <div aria-live="polite" className="flex flex-col gap-2">
          <div className="self-end rounded-2xl bg-brand-600 px-3 py-2 text-sm text-white shadow-sm max-w-[85%]">
            {selected.question}
          </div>
          <div className="self-start rounded-2xl bg-white px-3 py-2 text-sm text-gray-800 shadow-sm max-w-[90%]">
            <span className="mb-1 inline-block rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-amber-200">
              Demo · live local ranking
            </span>
            {loading && <p>Ranking real recipes in your browser…</p>}
            {error && (
              <p role="alert">{error}</p>
            )}
            {answer && !loading && (
              <>
                <p>{answer.intro}</p>
                {answer.picks.length === 0 ? (
                  <p className="mt-1">
                    No recipe in the list matched well enough. Sign in to
                    ask the AI assistant instead.
                  </p>
                ) : (
                  <ul className="mt-2 flex flex-col gap-2">
                    {answer.picks.map((pick) => {
                      const minutes =
                        pick.recipe.totalTime ??
                        (pick.recipe.prepTime ?? 0) + (pick.recipe.cookTime ?? 0);
                      return (
                        <li key={pick.recipe.id}>
                          <Link
                            to={`/recipes/${pick.recipe.id}`}
                            className="font-semibold text-brand-700 underline-offset-2 hover:underline"
                          >
                            {pick.recipe.title}
                          </Link>
                          <span className="text-xs text-gray-500">
                            {minutes > 0 ? ` · ${minutes} min` : ''}
                            {pick.matchedTerms.length > 0
                              ? ` · matches ${pick.matchedTerms.slice(0, 4).join(', ')}`
                              : ''}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="mt-2 text-[11px] text-gray-500">
                  Ranked {answer.rankedCount} real recipes locally with
                  TF-IDF. This demo cannot change your plan.
                </p>
              </>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col items-center gap-2 text-center">
        <p className="max-w-[280px] text-xs leading-relaxed text-gray-600">
          Sign in to chat with AI for real, ask your own questions, and let it update your plan.
          Ingredient swaps are open to everyone — see the Swaps tab.
        </p>
        <button
          type="button"
          onClick={() =>
            navigate('/login', {
              state: { from: location.pathname, message: 'Sign in to use the AI chat.' },
            })
          }
          className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
        >
          Sign in
        </button>
      </div>
    </div>
  );
}

function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-label="Assistant is typing">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className="block h-1.5 w-1.5 rounded-full bg-gray-400"
          animate={{ opacity: [0.2, 1, 0.2], y: [0, -2, 0] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15 }}
        />
      ))}
    </span>
  );
}

/**
 * Compact confirmation card rendered under an assistant turn when the
 * server actually applied a plan mutation. Shows the resolved recipe title,
 * the target day/slot, calories, and a collapsible ingredient list.
 */
function AppliedActionCard({ action }: { action: AppliedAction }) {
  const [showIngredients, setShowIngredients] = useState(false);

  if (action.status !== 'applied' || !action.recipe) {
    // Surface failure cases so the user knows nothing was saved.
    const statusLabel =
      action.status === 'recipe_not_found'
        ? 'Recipe not found'
        : action.status === 'invalid'
          ? 'Invalid request'
          : 'Could not add';
    return (
      <div className="w-full max-w-[280px] rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 shadow-sm">
        <p className="font-semibold">{statusLabel}</p>
        {action.message && <p className="mt-0.5 opacity-90">{action.message}</p>}
      </div>
    );
  }

  const { recipe } = action;
  const dayLabel = action.requested.day;
  const slotLabel = action.requested.slot;
  const weekLabel =
    action.requested.week_offset === 0
      ? 'this week'
      : action.requested.week_offset === 1
        ? 'next week'
        : `in ${action.requested.week_offset} weeks`;

  return (
    <div className="w-full max-w-[300px] overflow-hidden rounded-lg border border-line bg-card text-xs text-ink shadow-sm">
      {recipe.imageUrl && (
        <img
          src={resolveImageUrl(recipe.imageUrl)}
          alt={recipe.title}
          width={300}
          height={112}
          loading="lazy"
          decoding="async"
          className="h-28 w-full object-cover"
          onError={(e) => {
            // Hide gracefully if the URL is broken or blocked - we don't have
            // local state in this card so just remove the element.
            (e.currentTarget as HTMLImageElement).style.display = 'none';
          }}
        />
      )}
      <div className="px-3 py-2">
        <p className="flex flex-wrap items-center gap-1 font-semibold text-ink">
          Added <span className="font-bold">{recipe.title}</span>
          {recipe.generated && (
            <span className="ml-1 rounded bg-canvas-soft border border-line px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-soft">
              Generated
            </span>
          )}
        </p>
        <p className="mt-0.5 opacity-90">
          {dayLabel} {slotLabel} ({weekLabel})
          {recipe.calories != null && (
            <>
              {' · '}
              <span className="font-semibold">{Math.round(recipe.calories)} kcal</span>
            </>
          )}
        </p>
        {recipe.ingredients.length > 0 && (
          <button
            type="button"
            onClick={() => setShowIngredients((v) => !v)}
            className="mt-1 text-[11px] font-medium text-emerald-700 underline-offset-2 hover:underline"
          >
            {showIngredients ? 'Hide' : `Show ${recipe.ingredients.length} ingredients`}
          </button>
        )}
        {showIngredients && (
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] opacity-90">
            {recipe.ingredients.map((ing, i) => (
              <li key={i}>
                {ing.quantity != null && ing.quantity > 0 ? `${ing.quantity} ` : ''}
                {ing.unit ? `${ing.unit} ` : ''}
                {ing.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
