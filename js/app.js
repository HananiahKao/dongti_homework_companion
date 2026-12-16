import { chat, parseJsonLoose, listProviders, SYSTEM_PROMPT, AiError } from "./ai.js";
import { recognizeImage, buildConfidencePreview } from "./ocr.js";
import { renderSafeMarkdown, escapeHtml } from "./render.js";
import {
  getSettings,
  saveSettings,
  getHistory,
  addHistoryEntry,
  updateHistoryEntry,
  deleteHistoryEntry,
  clearHistory,
  saveDraft,
  getDraft,
  clearDraft,
  newId,
} from "./storage.js";

const $ = (id) => document.getElementById(id);

const screens = {
  input: $("screen-input"),
  ocr: $("screen-ocr"),
  breakdown: $("screen-breakdown"),
  hint: $("screen-hint"),
  check: $("screen-check"),
  history: $("screen-history"),
};

function showScreen(name) {
  for (const [key, el] of Object.entries(screens)) {
    el.hidden = key !== name;
  }
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

// ---- central state for the problem currently being worked on ----
let state = {
  id: null,
  rawText: "",
  grade: "",
  subject: "",
  level: "",
  breakdown: null, // { asking, known: [], goal, relations }
  hintLevel: 0,
  hints: [], // text per level reached so far
  notes: [], // student's own ideas typed along the way
};

function resetState() {
  state = {
    id: null,
    rawText: "",
    grade: "",
    subject: "",
    level: "",
    breakdown: null,
    hintLevel: 0,
    hints: [],
    notes: [],
  };
}

function persistToHistory() {
  if (!state.id) {
    state.id = newId();
    addHistoryEntry({
      id: state.id,
      createdAt: Date.now(),
      rawText: state.rawText,
      grade: state.grade,
      subject: state.subject,
      breakdown: state.breakdown,
      hintLevel: state.hintLevel,
      hints: state.hints,
      notes: state.notes,
    });
  } else {
    updateHistoryEntry(state.id, {
      breakdown: state.breakdown,
      hintLevel: state.hintLevel,
      hints: state.hints,
      notes: state.notes,
    });
  }
}

function contextSummary() {
  const lines = [`題目原文：\n${state.rawText}`];
  if (state.grade) lines.push(`學生年級：${state.grade}`);
  if (state.subject) lines.push(`科目：${state.subject}`);
  if (state.level === "simple") lines.push("學生希望盡量白話、多舉例。");
  if (state.level === "advanced") lines.push("學生可以接受比較正式的說法。");
  if (state.breakdown) {
    lines.push(
      `已整理的題意：\n題目在問什麼：${state.breakdown.asking}\n已知條件：${(
        state.breakdown.known || []
      ).join("；")}\n需要求出：${state.breakdown.goal}`
    );
  }
  return lines.join("\n");
}

function showError(el, message, onRetry) {
  el.hidden = false;
  el.innerHTML = "";
  const p = document.createElement("p");
  p.textContent = message;
  el.appendChild(p);
  if (onRetry) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "重試";
    btn.addEventListener("click", () => {
      el.hidden = true;
      onRetry();
    });
    el.appendChild(btn);
  }
}

function hideError(el) {
  el.hidden = true;
  el.innerHTML = "";
}

function errorMessage(err) {
  if (err instanceof AiError) {
    if (err.needsOwnKey) openSettings();
    return err.message;
  }
  return "發生未預期的錯誤，請再試一次。";
}

// ---------------- Screen 1: input ----------------
const inputText = $("input-text");
const inputPhoto = $("input-photo");
const ocrProgress = $("ocr-progress");
const inputGrade = $("input-grade");
const inputSubject = $("input-subject");
const inputLevel = $("input-level");
const inputError = $("input-error");

let pendingOcr = null;

function restoreDraftIfAny() {
  const draft = getDraft();
  if (draft) {
    inputText.value = draft.rawText || "";
    inputGrade.value = draft.grade || "";
    inputSubject.value = draft.subject || "";
    inputLevel.value = draft.level || "";
  }
}

function autosaveDraft() {
  saveDraft({
    rawText: inputText.value,
    grade: inputGrade.value,
    subject: inputSubject.value,
    level: inputLevel.value,
  });
}
[inputText, inputGrade, inputSubject, inputLevel].forEach((el) =>
  el.addEventListener("input", autosaveDraft)
);

inputPhoto.addEventListener("change", async () => {
  const file = inputPhoto.files?.[0];
  if (!file) return;
  hideError(inputError);
  ocrProgress.textContent = "辨識中… 0%";
  try {
    const result = await recognizeImage(file, (pct) => {
      ocrProgress.textContent = `辨識中… ${pct}%`;
    });
    pendingOcr = result;
    ocrProgress.textContent = "辨識完成，請到下一步確認文字";
    $("ocr-preview").innerHTML = buildConfidencePreview(result.words);
    $("ocr-text").value = result.text;
    showScreen("ocr");
  } catch (err) {
    ocrProgress.textContent = "";
    showError(inputError, `照片辨識失敗：${err.message || err}。你也可以直接輸入文字。`);
  } finally {
    inputPhoto.value = "";
  }
});

$("btn-ocr-back").addEventListener("click", () => {
  showScreen("input");
});

$("btn-ocr-confirm").addEventListener("click", () => {
  inputText.value = $("ocr-text").value.trim();
  autosaveDraft();
  showScreen("input");
  submitProblem();
});

$("btn-submit").addEventListener("click", () => submitProblem());

async function submitProblem() {
  const text = inputText.value.trim();
  hideError(inputError);
  if (!text) {
    showError(inputError, "請先貼上或輸入題目內容。");
    return;
  }
  resetState();
  state.rawText = text;
  state.grade = inputGrade.value.trim();
  state.subject = inputSubject.value.trim();
  state.level = inputLevel.value;

  showScreen("breakdown");
  await requestBreakdown();
}

// ---------------- Screen 3: breakdown ----------------
const breakdownLoading = $("breakdown-loading");
const breakdownContent = $("breakdown-content");
const breakdownError = $("breakdown-error");

async function requestBreakdown() {
  breakdownContent.hidden = true;
  breakdownLoading.hidden = false;
  hideError(breakdownError);
  try {
    const prompt = `請幫忙拆解以下題目，只回傳 JSON（不要多餘文字），格式：
{"asking": "題目在問什麼的一句話摘要", "known": ["已知條件1", "已知條件2"], "goal": "需要求出什麼", "relations": "如果有多個小題，說明彼此關係；沒有的話留空字串"}
請保留原題的數值、單位、限制條件與專有名詞。

${contextSummary()}`;
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    const parsed = parseJsonLoose(reply);
    if (!parsed || !parsed.asking) {
      state.breakdown = { asking: reply, known: [], goal: "", relations: "" };
    } else {
      state.breakdown = {
        asking: parsed.asking || "",
        known: Array.isArray(parsed.known) ? parsed.known : [],
        goal: parsed.goal || "",
        relations: parsed.relations || "",
      };
    }
    renderBreakdown();
    persistToHistory();
    breakdownLoading.hidden = true;
    breakdownContent.hidden = false;
  } catch (err) {
    breakdownLoading.hidden = true;
    showError(breakdownError, errorMessage(err), requestBreakdown);
  }
}

function renderBreakdown() {
  const b = state.breakdown;
  $("breakdown-asking").innerHTML = renderSafeMarkdown(b.asking || "（沒有內容）");
  $("breakdown-goal").innerHTML = renderSafeMarkdown(b.goal || "（沒有內容）");

  const knownList = $("breakdown-known");
  knownList.innerHTML = "";
  (b.known || []).forEach((cond) => {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.innerHTML = renderSafeMarkdown(cond);
    btn.addEventListener("click", () => explainConcept(cond));
    li.appendChild(btn);
    knownList.appendChild(li);
  });
  if (!b.known || b.known.length === 0) {
    const li = document.createElement("li");
    li.textContent = "（沒有列出已知條件）";
    knownList.appendChild(li);
  }

  const relCard = $("breakdown-relations-card");
  if (b.relations) {
    relCard.hidden = false;
    $("breakdown-relations").innerHTML = renderSafeMarkdown(b.relations);
  } else {
    relCard.hidden = true;
  }
}

$("btn-go-hint").addEventListener("click", () => {
  showScreen("hint");
  if (state.hints.length === 0) {
    state.hintLevel = 1;
    requestHint();
  } else {
    renderCurrentHint();
  }
});
$("btn-go-check").addEventListener("click", () => {
  showScreen("check");
});
$("btn-back-input").addEventListener("click", () => {
  showScreen("input");
});

// ---------------- Screen 4: hints ----------------
const hintLoading = $("hint-loading");
const hintContent = $("hint-content");
const hintError = $("hint-error");
const hintLevelLabel = $("hint-level-label");

function levelText(n) {
  return { 1: "（第一層：先觀察）", 2: "（第二層：解題策略）", 3: "（第三層：推導步驟）" }[n] || "";
}

async function requestHint({ plain = false, concept = false, full = false } = {}) {
  hintContent.innerHTML = "";
  hintLoading.hidden = false;
  hideError(hintError);
  hintLevelLabel.textContent = full ? "（完整解說）" : levelText(state.hintLevel);

  const ownIdea = $("hint-own-idea").value.trim();
  if (ownIdea) state.notes.push(ownIdea);

  let instruction;
  if (full) {
    instruction = "學生想直接看完整的解題步驟說明，請完整但簡潔地說明怎麼解，附上每一步的理由。";
  } else if (concept) {
    instruction = `學生覺得還是卡住，想先補充跟這題最相關的先備觀念（不是直接給提示），請說明那個觀念，並清楚標示任何舉例都和原題不同。`;
  } else if (plain) {
    instruction = `請用更白話、更口語的方式換一種說法解釋第 ${state.hintLevel} 層提示，可以用簡單例子輔助，但要標示例子和原題不同。`;
  } else if (state.hintLevel === 1) {
    instruction = "請給第一層提示：指出題目中可以先觀察的條件或關鍵概念，不要直接說解法。";
  } else if (state.hintLevel === 2) {
    instruction = "請給第二層提示：說明可能的解題策略方向，仍不要寫出完整算式或最終答案。";
  } else {
    instruction = "請給第三層提示：提供較完整的推導步驟，但保留最後一步讓學生自己完成。";
  }

  const notesText = state.notes.length
    ? `\n學生目前寫下的想法：${state.notes.join(" / ")}`
    : "";

  const prompt = `${contextSummary()}${notesText}\n\n${instruction}`;

  try {
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    hintContent.innerHTML = renderSafeMarkdown(reply);
    if (!full) state.hints[state.hintLevel - 1] = reply;
    persistToHistory();
  } catch (err) {
    showError(hintError, errorMessage(err), () => requestHint({ plain, concept, full }));
  } finally {
    hintLoading.hidden = true;
  }
}

function renderCurrentHint() {
  hintLevelLabel.textContent = levelText(state.hintLevel);
  const text = state.hints[state.hintLevel - 1];
  hintContent.innerHTML = text ? renderSafeMarkdown(text) : "";
}

$("btn-hint-next").addEventListener("click", () => {
  if (state.hintLevel < 3) {
    state.hintLevel += 1;
    requestHint();
  } else {
    requestHint({ full: true });
  }
});
$("btn-hint-plain").addEventListener("click", () => requestHint({ plain: true }));
$("btn-hint-concept").addEventListener("click", () => requestHint({ concept: true }));
$("btn-hint-full").addEventListener("click", () => requestHint({ full: true }));
$("btn-hint-back").addEventListener("click", () => showScreen("breakdown"));

// ---------------- Screen 5: check my reasoning ----------------
const checkLoading = $("check-loading");
const checkError = $("check-error");
const checkResult = $("check-result");

$("btn-check-submit").addEventListener("click", async () => {
  const idea = $("check-input").value.trim();
  hideError(checkError);
  if (!idea) {
    showError(checkError, "請先寫下你的推理或算式，我才能幫你看看。");
    return;
  }
  checkResult.innerHTML = "";
  checkLoading.hidden = false;
  try {
    const prompt = `${contextSummary()}\n\n學生的推理或算式：\n${idea}\n\n請指出學生推理中「正確的地方」，以及「需要重新檢查的地方」，兩者都要說明原因。不要只給結論，也不要直接公布最終答案數字（除非學生的算法已經完全正確）。`;
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    checkResult.innerHTML = renderSafeMarkdown(reply);
    state.notes.push(idea);
    persistToHistory();
  } catch (err) {
    showError(checkError, errorMessage(err), () => $("btn-check-submit").click());
  } finally {
    checkLoading.hidden = true;
  }
});
$("btn-check-back").addEventListener("click", () => showScreen("breakdown"));

// ---------------- Concept modal ----------------
const modalConcept = $("modal-concept");
const conceptLoading = $("concept-loading");
const conceptBody = $("concept-body");

async function explainConcept(term) {
  modalConcept.hidden = false;
  conceptBody.innerHTML = "";
  conceptLoading.hidden = false;
  try {
    const prompt = `${contextSummary()}\n\n學生點了這個已知條件，想知道它的意思：「${term}」。請簡短解釋這個條件或詞彙在這題裡代表什麼，如果舉例要清楚標示例子和原題不同。`;
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    conceptBody.innerHTML = renderSafeMarkdown(reply);
  } catch (err) {
    conceptBody.innerHTML = `<p>${escapeHtml(errorMessage(err))}</p>`;
  } finally {
    conceptLoading.hidden = true;
  }
}
$("btn-concept-close").addEventListener("click", () => {
  modalConcept.hidden = true;
});

// ---------------- History ----------------
function renderHistory() {
  const list = getHistory();
  const ul = $("history-list");
  ul.innerHTML = "";
  $("history-empty").hidden = list.length > 0;
  for (const entry of list) {
    const li = document.createElement("li");
    li.className = "history-item";
    const btn = document.createElement("button");
    btn.className = "resume";
    btn.type = "button";
    const date = new Date(entry.createdAt).toLocaleString("zh-TW");
    const snippet = (entry.rawText || "").slice(0, 40);
    btn.innerHTML = `<div>${escapeHtml(snippet)}${
      entry.rawText.length > 40 ? "…" : ""
    }</div><div class="meta">${escapeHtml(date)}</div>`;
    btn.addEventListener("click", () => resumeEntry(entry));
    const del = document.createElement("button");
    del.textContent = "刪除";
    del.type = "button";
    del.addEventListener("click", () => {
      deleteHistoryEntry(entry.id);
      renderHistory();
    });
    li.appendChild(btn);
    li.appendChild(del);
    ul.appendChild(li);
  }
}

function resumeEntry(entry) {
  state = {
    id: entry.id,
    rawText: entry.rawText,
    grade: entry.grade || "",
    subject: entry.subject || "",
    level: "",
    breakdown: entry.breakdown || null,
    hintLevel: entry.hintLevel || 0,
    hints: entry.hints || [],
    notes: entry.notes || [],
  };
  if (state.breakdown) {
    renderBreakdown();
    breakdownLoading.hidden = true;
    breakdownContent.hidden = false;
    showScreen("breakdown");
  } else {
    inputText.value = state.rawText;
    showScreen("input");
  }
}

$("btn-history").addEventListener("click", () => {
  renderHistory();
  showScreen("history");
});
$("btn-history-clear").addEventListener("click", () => {
  if (confirm("確定要清除所有歷史紀錄嗎？這無法復原。")) {
    clearHistory();
    renderHistory();
  }
});
$("btn-home").addEventListener("click", () => showScreen("input"));

// ---------------- Settings ----------------
const modalSettings = $("modal-settings");
const settingsProvider = $("settings-provider");
const settingsApiKey = $("settings-apikey");
const settingsBaseUrl = $("settings-baseurl");
const settingsBaseUrlField = $("settings-baseurl-field");
const settingsModel = $("settings-model");

function populateProviderSelect() {
  settingsProvider.innerHTML = "";
  for (const p of listProviders()) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.label;
    settingsProvider.appendChild(opt);
  }
}

function openSettings() {
  const s = getSettings();
  populateProviderSelect();
  settingsProvider.value = s.provider;
  settingsApiKey.value = s.apiKey;
  settingsBaseUrl.value = s.baseUrl;
  settingsModel.value = s.model;
  settingsBaseUrlField.hidden = s.provider !== "custom";
  modalSettings.hidden = false;
}

settingsProvider.addEventListener("change", () => {
  settingsBaseUrlField.hidden = settingsProvider.value !== "custom";
});

$("btn-settings").addEventListener("click", openSettings);
$("btn-settings-close").addEventListener("click", () => {
  modalSettings.hidden = true;
});
$("btn-settings-save").addEventListener("click", () => {
  saveSettings({
    provider: settingsProvider.value,
    apiKey: settingsApiKey.value.trim(),
    baseUrl: settingsBaseUrl.value.trim(),
    model: settingsModel.value.trim(),
  });
  modalSettings.hidden = true;
});

// ---------------- init ----------------
restoreDraftIfAny();
showScreen("input");
