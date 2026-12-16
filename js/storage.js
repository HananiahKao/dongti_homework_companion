// localStorage helpers for settings + history. No server, no accounts.
const SETTINGS_KEY = "dongti:settings:v1";
const HISTORY_KEY = "dongti:history:v1";
const DRAFT_KEY = "dongti:draft:v1";

const DEFAULT_SETTINGS = {
  provider: "pollinations",
  apiKey: "",
  baseUrl: "",
  model: "",
};

function safeParse(json, fallback) {
  try {
    const v = JSON.parse(json);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

export function getSettings() {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  return { ...DEFAULT_SETTINGS, ...safeParse(raw, {}) };
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function getHistory() {
  const raw = localStorage.getItem(HISTORY_KEY);
  return safeParse(raw, []);
}

export function addHistoryEntry(entry) {
  const list = getHistory();
  list.unshift(entry);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 100)));
  return list;
}

export function updateHistoryEntry(id, patch) {
  const list = getHistory();
  const idx = list.findIndex((e) => e.id === id);
  if (idx === -1) return list;
  list[idx] = { ...list[idx], ...patch };
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  return list;
}

export function deleteHistoryEntry(id) {
  const list = getHistory().filter((e) => e.id !== id);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
  return list;
}

export function clearHistory() {
  localStorage.removeItem(HISTORY_KEY);
}

export function saveDraft(draft) {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // storage full or unavailable — draft is a convenience, not critical
  }
}

export function getDraft() {
  const raw = localStorage.getItem(DRAFT_KEY);
  return safeParse(raw, null);
}

export function clearDraft() {
  localStorage.removeItem(DRAFT_KEY);
}

export function newId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}
