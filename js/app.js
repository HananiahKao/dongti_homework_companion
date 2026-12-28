import {
  chat,
  chatWithImage,
  supportsVision,
  parseJsonLoose,
  listProviders,
  SYSTEM_PROMPT,
  AiError,
} from "./ai.js";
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
  history: $("screen-history"),
};

function showScreen(name) {
  for (const [key, el] of Object.entries(screens)) {
    el.hidden = key !== name;
  }
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

// ---- central state for the problem currently being worked on ----
// state.thread is one chronological log of everything that happened after
// the breakdown: hints, the student's own typed ideas, answer checks and
// concept explanations. It's rendered as cards appended to #thread, on the
// same screen as the breakdown — no screen switches, so the problem and
// everything said about it stay in view together.
let state = {
  id: null,
  rawText: "",
  grade: "",
  subject: "",
  level: "",
  photo: null, // the original File, if this problem came from a photo — not persisted to history
  breakdown: null, // { asking, known: [], goal, relations }
  hintLevel: 0,
  thread: [], // [{type:'hint'|'idea'|'check'|'concept', ...}]
};

function resetState() {
  state = {
    id: null,
    rawText: "",
    grade: "",
    subject: "",
    level: "",
    photo: null,
    breakdown: null,
    hintLevel: 0,
    thread: [],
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
      thread: state.thread,
    });
  } else {
    updateHistoryEntry(state.id, {
      breakdown: state.breakdown,
      hintLevel: state.hintLevel,
      thread: state.thread,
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
  // A compact tail of what's happened so far, so a new hint can build on an
  // earlier check or idea instead of starting cold each time.
  const recentThread = state.thread.slice(-6);
  if (recentThread.length) {
    const summary = recentThread
      .map((item) => {
        if (item.type === "idea") return `學生的想法：${item.text}`;
        if (item.type === "check") return `學生想法：${item.input}\n檢查結果：${item.text}`;
        if (item.type === "hint") return `提示（第${item.level}層${item.variant === "plain" ? "・白話版" : ""}）：${item.text}`;
        if (item.type === "concept") return `已說明過的觀念「${item.term}」：${item.text}`;
        return "";
      })
      .filter(Boolean)
      .join("\n---\n");
    if (summary) lines.push(`到目前為止的對話記錄：\n${summary}`);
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
let pendingPhotoFile = null;

// Older drafts/history were saved before grade/subject became dropdowns and
// may hold free-typed values with no matching <option> — add one rather
// than silently dropping what the student had already filled in.
function setSelectValue(selectEl, value) {
  if (!value) return;
  const hasOption = Array.from(selectEl.options).some((o) => o.value === value);
  if (!hasOption) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = value;
    selectEl.appendChild(opt);
  }
  selectEl.value = value;
}

function restoreDraftIfAny() {
  const draft = getDraft();
  if (draft) {
    inputText.value = draft.rawText || "";
    setSelectValue(inputGrade, draft.grade || "");
    setSelectValue(inputSubject, draft.subject || "");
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
    pendingPhotoFile = file;
    ocrProgress.textContent = "辨識完成，請到下一步確認文字";
    $("ocr-preview").innerHTML = buildConfidencePreview(result.words);
    $("ocr-text").value = result.text;
    $("ocr-vision-notice").hidden = !supportsVision();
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
  submitProblem(pendingPhotoFile);
});

$("btn-submit").addEventListener("click", () => submitProblem());

async function submitProblem(photoFile = null) {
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
  // Only kept when the provider can actually see it (see requestBreakdown) —
  // OCR text alone can't capture a graph's shape or a diagram's layout.
  state.photo = photoFile && supportsVision() ? photoFile : null;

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
    const instruction = `請幫忙拆解以下題目，只回傳 JSON（不要多餘文字），格式：
{"asking": "題目在問什麼的一句話摘要", "known": ["已知條件1", "已知條件2"], "goal": "需要求出什麼", "relations": "如果有多個小題，說明彼此關係；沒有的話留空字串"}
請保留原題的數值、單位、限制條件與專有名詞。`;
    let reply;
    if (state.photo) {
      // The OCR text in contextSummary() may be garbled or simply blind to
      // anything visual (a graph's shape, a diagram's layout) — the photo
      // is the authoritative source for those, so tell the model to defer
      // to what it actually sees over the OCR text when the two conflict.
      const prompt = `${SYSTEM_PROMPT}\n\n${instruction}\n\n${contextSummary()}\n\n附上的是題目的原始照片。上面的題目原文是文字辨識（OCR）的結果，可能有誤，也可能完全無法呈現圖形、座標、圖表等視覺內容——請以照片中實際看到的內容為準，尤其是圖形或圖表的部分。`;
      reply = await chatWithImage(prompt, state.photo);
    } else {
      const prompt = `${instruction}\n\n${contextSummary()}`;
      reply = await chat([
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ]);
    }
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
    renderThread();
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
  $("breakdown-rawtext").textContent = state.rawText;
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

$("btn-edit-problem").addEventListener("click", () => {
  inputText.value = state.rawText;
  autosaveDraft();
  showScreen("input");
});

// ---------------- Thread: hints, ideas, checks, concepts — all inline ----
const thread = $("thread");
const composerInput = $("composer-input");
const btnHintAction = $("btn-hint-action");
const btnCheckAction = $("btn-check-action");

let busy = false;

function setComposerBusy(isBusy) {
  busy = isBusy;
  btnCheckAction.disabled = isBusy;
  if (isBusy) {
    btnHintAction.disabled = true;
  } else {
    updateHintButtonLabel(); // restores level-appropriate label/disabled state
  }
}

function levelLabel(n) {
  return { 1: "第 1 層：先觀察", 2: "第 2 層：解題策略", 3: "第 3 層：推導步驟" }[n] || "";
}

// There is deliberately no "show full solution" shortcut: the last hint
// layer leaves the final step for the student to complete themselves.
function updateHintButtonLabel() {
  if (state.hintLevel >= 3) {
    btnHintAction.textContent = "已經是最後一層提示了，剩下的試著自己動手寫寫看";
    btnHintAction.disabled = true;
  } else {
    btnHintAction.disabled = false;
    btnHintAction.textContent =
      state.hintLevel === 0 ? "給我一點提示" : `繼續提示（第 ${state.hintLevel + 1} / 3 層）`;
  }
}

// Collapses every existing thread card so only the newest one stays open —
// otherwise a long session turns into several phone-screens of same-weight
// cards with no sense of "what's new."
function collapseAllThreadCards() {
  thread.querySelectorAll("details.thread-card").forEach((d) => {
    d.open = false;
  });
}

// Renders one thread item as a <details> card (collapsible — see
// collapseAllThreadCards) and returns the element, so a pending card can be
// created first and then replaced once the AI replies.
function buildThreadCard(item) {
  const card = document.createElement("details");
  card.className = "thread-card";
  card.open = true;
  const summary = document.createElement("summary");
  const body = document.createElement("div");
  body.className = "card-body";

  if (item.type === "idea") {
    card.classList.add("idea");
    summary.textContent = "你的想法";
    body.textContent = item.text;
  } else if (item.type === "check") {
    summary.textContent = "檢查結果";
    const inputP = document.createElement("p");
    inputP.className = "quoted-input";
    inputP.textContent = `你寫的：${item.input}`;
    body.appendChild(inputP);
    const resultDiv = document.createElement("div");
    resultDiv.innerHTML = renderSafeMarkdown(item.text || "");
    body.appendChild(resultDiv);
  } else if (item.type === "concept") {
    summary.textContent = `觀念說明：${item.term}`;
    body.innerHTML = renderSafeMarkdown(item.text || "");
  } else {
    summary.textContent = item.full
      ? "完整解說"
      : `提示・${levelLabel(item.level)}${item.variant === "plain" ? "（白話版）" : ""}`;
    body.innerHTML = renderSafeMarkdown(item.text || "");
    if (!item.full) {
      const actions = document.createElement("div");
      actions.className = "mini-actions";
      const plainBtn = document.createElement("button");
      plainBtn.type = "button";
      plainBtn.className = "mini";
      plainBtn.textContent = "換白話說明";
      plainBtn.addEventListener("click", () => runHint({ level: item.level, variant: "plain" }));
      const conceptBtn = document.createElement("button");
      conceptBtn.type = "button";
      conceptBtn.className = "mini";
      conceptBtn.textContent = "查看相關觀念";
      conceptBtn.addEventListener("click", () => runHint({ level: item.level, variant: "concept" }));
      actions.appendChild(plainBtn);
      actions.appendChild(conceptBtn);
      body.appendChild(actions);
    }
  }
  card.appendChild(summary);
  card.appendChild(body);
  return card;
}

function renderThread() {
  thread.innerHTML = "";
  for (const item of state.thread) {
    thread.appendChild(buildThreadCard(item));
  }
  collapseAllThreadCards();
  if (thread.lastElementChild) thread.lastElementChild.open = true;
  updateHintButtonLabel();
}

function appendPendingCard(label) {
  collapseAllThreadCards();
  const card = document.createElement("details");
  card.className = "thread-card";
  card.open = true;
  card.setAttribute("aria-busy", "true");
  const summary = document.createElement("summary");
  summary.textContent = label;
  const body = document.createElement("div");
  body.className = "card-body";
  body.textContent = "思考中…";
  card.appendChild(summary);
  card.appendChild(body);
  thread.appendChild(card);
  card.scrollIntoView({ behavior: "smooth", block: "start" });
  return card;
}

function showCardError(card, message, onRetry) {
  card.removeAttribute("aria-busy");
  card.classList.add("error");
  card.innerHTML = "";
  const summary = document.createElement("summary");
  summary.textContent = "發生錯誤";
  const p = document.createElement("p");
  p.textContent = message;
  const retryBtn = document.createElement("button");
  retryBtn.type = "button";
  retryBtn.textContent = "重試";
  retryBtn.addEventListener("click", () => {
    card.remove();
    onRetry();
  });
  card.appendChild(summary);
  card.appendChild(p);
  card.appendChild(retryBtn);
}

// Captures whatever the student typed into the composer as a standalone
// "你的想法" card. Used by hint actions — the check action folds the text
// into its own card instead of duplicating it as a separate idea card.
function captureComposerIdea(text) {
  if (!text) return;
  const item = { type: "idea", text };
  state.thread.push(item);
  collapseAllThreadCards();
  thread.appendChild(buildThreadCard(item));
  composerInput.value = "";
}

function showComposerError(message) {
  const el = $("composer-error");
  el.hidden = false;
  el.textContent = message;
}
function hideComposerError() {
  $("composer-error").hidden = true;
}

async function runHint({ level, variant = "normal" } = {}) {
  if (busy) return;
  hideComposerError();
  // If the student already typed something, both show it as its own card
  // AND tell the AI about it explicitly — otherwise it silently vanishes
  // into the background context and the hint reads as if it ignored them.
  const ideaText = composerInput.value.trim();
  captureComposerIdea(ideaText);
  setComposerBusy(true);
  const pendingLabel = `提示・${levelLabel(level)}${variant === "plain" ? "（白話版）" : ""}`;
  const card = appendPendingCard(pendingLabel);

  let instruction;
  if (variant === "concept") {
    instruction = `學生在第 ${level} 層提示卡住了，想先補充跟這題最相關的先備觀念（不是直接給提示），請說明那個觀念，並清楚標示任何舉例都和原題不同。`;
  } else if (variant === "plain") {
    instruction = `請用更白話、更口語的方式，換一種說法重新解釋第 ${level} 層提示，可以用簡單例子輔助，但要標示例子和原題不同。`;
  } else if (level === 1) {
    instruction = "請給第一層提示：指出題目中可以先觀察的條件或關鍵概念，不要直接說解法。";
  } else if (level === 2) {
    instruction = "請給第二層提示：說明可能的解題策略方向，仍不要寫出完整算式或最終答案。";
  } else {
    instruction = "請給第三層提示：提供較完整的推導步驟，但保留最後一步讓學生自己完成。";
  }
  if (ideaText) {
    instruction += `\n學生在請求這個提示之前，自己先寫下了這個想法：「${ideaText}」。請在提示中直接回應這個想法（例如指出它的方向對不對），不要忽略它。`;
  }

  const prompt = `${contextSummary()}\n\n${instruction}`;

  try {
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    const item = { type: "hint", level, variant, text: reply };
    state.thread.push(item);
    card.replaceWith(buildThreadCard(item));
    if (variant === "normal" && level > state.hintLevel) {
      state.hintLevel = level;
    }
    updateHintButtonLabel();
    persistToHistory();
  } catch (err) {
    showCardError(card, errorMessage(err), () => runHint({ level, variant }));
  } finally {
    setComposerBusy(false);
  }
}

async function runCheck() {
  if (busy) return;
  const idea = composerInput.value.trim();
  if (!idea) {
    composerInput.focus();
    showComposerError("請先在這裡寫下你的想法或算式，再按「檢查我的想法」。");
    return;
  }
  hideComposerError();
  composerInput.value = "";
  setComposerBusy(true);
  const card = appendPendingCard("檢查結果");

  try {
    const prompt = `${contextSummary()}\n\n學生的推理或算式：\n${idea}\n\n請指出學生推理中「正確的地方」，以及「需要重新檢查的地方」，兩者都要說明原因。不要只給結論，也不要直接公布最終答案數字（除非學生的算法已經完全正確）。`;
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    const item = { type: "check", input: idea, text: reply };
    state.thread.push(item);
    card.replaceWith(buildThreadCard(item));
    persistToHistory();
  } catch (err) {
    showCardError(card, errorMessage(err), () => {
      composerInput.value = idea;
      runCheck();
    });
  } finally {
    setComposerBusy(false);
  }
}

async function explainConcept(term) {
  if (busy) return;
  setComposerBusy(true);
  const card = appendPendingCard(`觀念說明：${term}`);
  try {
    const prompt = `${contextSummary()}\n\n學生點了這個已知條件，想知道它的意思：「${term}」。請簡短解釋這個條件或詞彙在這題裡代表什麼，如果舉例要清楚標示例子和原題不同。`;
    const reply = await chat([
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ]);
    const item = { type: "concept", term, text: reply };
    state.thread.push(item);
    card.replaceWith(buildThreadCard(item));
    persistToHistory();
  } catch (err) {
    showCardError(card, errorMessage(err), () => explainConcept(term));
  } finally {
    setComposerBusy(false);
  }
}

btnHintAction.addEventListener("click", () => {
  if (state.hintLevel >= 3) return; // button is disabled at this point anyway
  runHint({ level: state.hintLevel + 1 });
});
btnCheckAction.addEventListener("click", () => runCheck());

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
    thread: entry.thread || [],
  };
  if (state.breakdown) {
    renderBreakdown();
    renderThread();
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
