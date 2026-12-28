// AI provider abstraction. All calls run from the browser (static site, no
// backend), so a user-supplied key never leaves localStorage except in the
// request to the provider they chose.
import { getSettings } from "./storage.js";

const PROVIDERS = {
  pollinations: {
    label: "Pollinations（免金鑰，流量有限）",
    endpoint: () => "https://text.pollinations.ai/openai",
    model: () => "openai",
    headers: () => ({ "Content-Type": "application/json" }),
  },
  puter: {
    label: "Puter.js（免金鑰，第一次使用需要免費登入視窗）",
    // Puter has no REST endpoint for this — it's called through its own
    // browser SDK (window.puter), handled separately in callOnce().
  },
  openrouter: {
    label: "OpenRouter",
    endpoint: () => "https://openrouter.ai/api/v1/chat/completions",
    model: (s) => s.model || "mistralai/mistral-7b-instruct:free",
    headers: (s) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${s.apiKey}`,
    }),
  },
  groq: {
    label: "Groq",
    endpoint: () => "https://api.groq.com/openai/v1/chat/completions",
    model: (s) => s.model || "llama-3.1-8b-instant",
    headers: (s) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${s.apiKey}`,
    }),
  },
  gemini: {
    label: "Google Gemini（OpenAI 相容端點）",
    endpoint: () =>
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: (s) => s.model || "gemini-1.5-flash",
    headers: (s) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${s.apiKey}`,
    }),
  },
  custom: {
    label: "自訂 OpenAI 相容端點",
    endpoint: (s) => s.baseUrl,
    model: (s) => s.model,
    headers: (s) => ({
      "Content-Type": "application/json",
      ...(s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {}),
    }),
  },
};

export function listProviders() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label }));
}

export class AiError extends Error {
  constructor(message, { retryable = false, needsOwnKey = false } = {}) {
    super(message);
    this.retryable = retryable;
    this.needsOwnKey = needsOwnKey;
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function puterChat(settings) {
  if (!window.puter?.ai?.chat) {
    throw new AiError(
      "Puter.js 服務尚未載入，請檢查網路連線後重新整理頁面",
      { retryable: false }
    );
  }
  let result;
  try {
    // The first call for a visitor with no existing Puter session opens a
    // sign-in popup (free account, no card) — it must be user-triggered,
    // which is already the case here since this only runs from a button
    // click handler.
    result = await window.puter.ai.chat(settings.messages, {
      model: settings.model || undefined,
      normalize: true,
    });
  } catch (err) {
    console.error("Puter AI error", err);
    throw new AiError(
      "Puter AI 發生錯誤，如果這是第一次使用，請先完成跳出視窗裡的免費登入，再試一次",
      { retryable: true }
    );
  }
  const content = result?.message?.content;
  if (!content) {
    throw new AiError("Puter AI 回應內容是空的，請再試一次", { retryable: true });
  }
  return typeof content === "string" ? content : JSON.stringify(content);
}

// Puter's documented signature for image input is
// chat(prompt, media, testMode, options) — a plain string prompt plus the
// image, with no separate "messages" form that also carries a system role.
// So the caller is expected to fold its system instructions into `prompt`.
async function puterChatWithImage(prompt, imageFile, settings) {
  if (!window.puter?.ai?.chat) {
    throw new AiError(
      "Puter.js 服務尚未載入，請檢查網路連線後重新整理頁面",
      { retryable: false }
    );
  }
  let result;
  try {
    result = await window.puter.ai.chat(prompt, imageFile, false, {
      model: settings.model || undefined,
      normalize: true,
    });
  } catch (err) {
    console.error("Puter AI vision error", err);
    throw new AiError(
      "Puter AI（圖片辨識）發生錯誤，如果這是第一次使用，請先完成跳出視窗裡的免費登入，再試一次",
      { retryable: true }
    );
  }
  const content = result?.message?.content;
  if (!content) {
    throw new AiError("Puter AI 回應內容是空的，請再試一次", { retryable: true });
  }
  return typeof content === "string" ? content : JSON.stringify(content);
}

async function callOnce(settings) {
  if (settings.provider === "puter") {
    return await puterChat(settings);
  }
  const provider = PROVIDERS[settings.provider] || PROVIDERS.pollinations;
  const endpoint = provider.endpoint(settings);
  if (!endpoint) {
    throw new AiError("尚未設定 AI 服務端點，請到設定裡選擇或填寫", {
      retryable: false,
    });
  }
  const body = {
    model: provider.model(settings),
    messages: settings.messages,
    temperature: 0.4,
  };
  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: provider.headers(settings),
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new AiError("連線失敗，請檢查網路後再試一次", { retryable: true });
  }

  if (res.status === 429 || res.status === 402 || res.status === 503) {
    const retryAfter = Number(res.headers.get("retry-after")) || 0;
    throw new AiError(
      `AI 服務目前忙碌或已達使用上限${
        retryAfter ? `，建議 ${retryAfter} 秒後再試` : ""
      }`,
      { retryable: true }
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error("AI provider error", settings.provider, res.status, text);

    // Pollinations' anonymous "openai" alias has been rejecting fresh
    // (uncached) completions outright on their side — confirmed against
    // their raw API with varied content, independent of this app's code.
    // It's not reliably transient, but retrying is cheap and harmless if it
    // ever does clear up, so keep trying rather than failing in one shot.
    const upstreamAliasBug =
      settings.provider === "pollinations" && /invalid model or alias/i.test(text);
    if (upstreamAliasBug) {
      throw new AiError(
        "免金鑰的 AI 服務目前沒有正常運作，不是我們網站本身壞掉。建議到右上角「設定」填入你自己的免費金鑰（例如 OpenRouter）。",
        { retryable: true, needsOwnKey: true }
      );
    }
    throw new AiError(`AI 服務回應錯誤（${res.status}），請稍後再試一次。`, {
      retryable: res.status >= 500,
    });
  }
  const data = await res.json().catch(() => null);
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new AiError("AI 服務回應內容是空的，請再試一次", {
      retryable: true,
    });
  }
  return content;
}

export async function chat(messages, { maxRetries = 3 } = {}) {
  const settings = { ...getSettings(), messages };
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await callOnce(settings);
    } catch (err) {
      lastErr = err;
      if (!(err instanceof AiError) || !err.retryable || attempt === maxRetries) {
        throw err;
      }
      await sleep(600 * Math.pow(2, attempt));
    }
  }
  throw lastErr;
}

// Only Puter.js has a documented way to accept an image in this app's
// provider list — the others (Pollinations, OpenRouter, Groq, Gemini via
// its OpenAI-compatible endpoint, custom) are wired here as text-only.
export function supportsVision(settings = getSettings()) {
  return settings.provider === "puter";
}

export async function chatWithImage(prompt, imageFile, { maxRetries = 2 } = {}) {
  const settings = getSettings();
  if (settings.provider !== "puter") {
    throw new AiError(
      "目前只有使用 Puter.js 服務時，才能把照片直接提供給 AI 辨識，請到設定切換服務。",
      { retryable: false }
    );
  }
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await puterChatWithImage(prompt, imageFile, settings);
    } catch (err) {
      lastErr = err;
      if (!(err instanceof AiError) || !err.retryable || attempt === maxRetries) {
        throw err;
      }
      await sleep(600 * Math.pow(2, attempt));
    }
  }
  throw lastErr;
}

export function parseJsonLoose(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

export const SYSTEM_PROMPT = `你是「懂題」網站的陪伴助手，協助台灣的國高中與大專學生理解作業題目。
規則：
- 一律使用繁體中文與台灣慣用詞彙，不要使用簡體字或中國大陸用語。
- 語氣友善、直接、尊重學生，絕對不要說「這很簡單」「這很基本」或任何可能讓學生感到被責備的話。
- 絕對不要直接給出最終答案或完整解法，即使學生要求也一樣；永遠引導思考方向，最後一步留給學生自己完成。
- 每一個建議或提示都要附上理由，不要只給結論。
- 對自己不確定的內容，要明確提醒學生「這部分我不確定，請再確認」。
- 數學式請用 $...$（行內）或 $$...$$（整行）包起來，使用 LaTeX 語法。
- 若需要舉例輔助說明觀念，必須清楚標示「這是舉例，和原題不同」。
- 回覆盡量簡短、分段清楚，不要寫冗長的大段文字。`;
