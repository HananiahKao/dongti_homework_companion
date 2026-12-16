// Renders AI output safely: all text is escaped before insertion. Only
// KaTeX's own generated markup (never the raw model text) is inserted as
// HTML, and KaTeX runs with trust:false.
function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderMathSegment(src, displayMode) {
  try {
    return window.katex.renderToString(src, {
      throwOnError: false,
      trust: false,
      displayMode,
    });
  } catch {
    return `<code>${escapeHtml(src)}</code>`;
  }
}

// Splits on $$...$$ and $...$ math, escapes everything else, applies a very
// small markdown subset (**bold**, - bullets, line breaks) to the non-math
// text, and returns an HTML string safe to assign to innerHTML.
export function renderSafeMarkdown(raw) {
  if (!raw) return "";
  const parts = raw.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);
  let html = "";
  for (const part of parts) {
    if (part.startsWith("$$") && part.endsWith("$$")) {
      html += renderMathSegment(part.slice(2, -2), true);
      continue;
    }
    if (part.startsWith("$") && part.endsWith("$") && part.length > 1) {
      html += renderMathSegment(part.slice(1, -1), false);
      continue;
    }
    html += textToHtml(part);
  }
  return html;
}

function textToHtml(text) {
  const lines = escapeHtml(text).split("\n");
  const out = [];
  let inList = false;
  for (const line of lines) {
    const bulletMatch = line.match(/^\s*[-*]\s+(.*)/);
    if (bulletMatch) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${applyInline(bulletMatch[1])}</li>`);
      continue;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
    if (line.trim() === "") {
      out.push("<br>");
    } else {
      out.push(`<p>${applyInline(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("");
}

function applyInline(escapedLine) {
  return escapedLine.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

export { escapeHtml };
