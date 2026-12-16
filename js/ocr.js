// Runs Tesseract.js only when a photo is actually picked (lazy — the
// library is large and most sessions are text-only).
const LOW_CONFIDENCE_THRESHOLD = 70;

export async function recognizeImage(file, onProgress) {
  if (!window.Tesseract) {
    throw new Error("OCR 模組尚未載入，請重新整理頁面再試一次");
  }
  const { data } = await window.Tesseract.recognize(file, "chi_tra+eng", {
    logger: (m) => {
      if (onProgress && m.status === "recognizing text") {
        onProgress(Math.round((m.progress || 0) * 100));
      }
    },
  });

  const words = (data.words || []).map((w) => ({
    text: w.text,
    confidence: w.confidence,
  }));

  return {
    text: data.text?.trim() || "",
    words,
    lowConfidenceCount: words.filter((w) => w.confidence < LOW_CONFIDENCE_THRESHOLD)
      .length,
  };
}

// Builds an HTML preview highlighting low-confidence words so the student
// knows exactly what to double-check before confirming the text.
export function buildConfidencePreview(words) {
  if (!words.length) return "";
  return words
    .map((w) => {
      const safe = w.text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      if (w.confidence < LOW_CONFIDENCE_THRESHOLD) {
        return `<mark title="辨識信心較低：${Math.round(w.confidence)}%">${safe}</mark>`;
      }
      return safe;
    })
    .join(" ");
}

export { LOW_CONFIDENCE_THRESHOLD };
