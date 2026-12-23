/**
 * Personal notes for a recipe, saved in this browser only
 * (localStorage), one note per recipe id. Works for guest and
 * signed-in viewers alike; nothing is sent to the server.
 */

export const RECIPE_NOTES_STORAGE_KEY = 'mealmate.recipeNotes';

function readAll(): Record<string, string> {
  try {
    const raw = localStorage.getItem(RECIPE_NOTES_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const notes: Record<string, string> = {};
    for (const [id, note] of Object.entries(parsed)) {
      if (typeof note === 'string') notes[id] = note;
    }
    return notes;
  } catch {
    return {};
  }
}

export function loadRecipeNote(recipeId: string): string {
  return readAll()[recipeId] ?? '';
}

/** Save a note; an empty note removes the entry. */
export function saveRecipeNote(recipeId: string, note: string): void {
  try {
    const notes = readAll();
    if (note.trim()) notes[recipeId] = note;
    else delete notes[recipeId];
    localStorage.setItem(RECIPE_NOTES_STORAGE_KEY, JSON.stringify(notes));
  } catch {
    // Storage unavailable (private mode, quota) — the note simply
    // will not persist.
  }
}
