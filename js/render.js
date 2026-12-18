// Renders AI output safely with a real Markdown renderer (markdown-it) so
// lists, paragraphs, bold text etc. all work, plus inline/display math via
// the markdown-it-texmath plugin on top of KaTeX. markdown-it runs with
// html:false, so any literal "<" in the model's text is escaped rather than
// parsed as a tag — the AI's text is never trusted as HTML. KaTeX itself
// runs with trust:false.
const md = window.markdownit({ html: false, breaks: true, linkify: false });
md.use(window.texmath, {
  engine: window.katex,
  delimiters: "dollars",
  katexOptions: { throwOnError: false, trust: false },
});

// CommonMark's "flanking delimiter" rule for **bold** requires the closing
// ** to be followed by whitespace/punctuation when preceded by punctuation.
// Chinese text routinely writes "**標籤：**內容" — a fullwidth colon right
// before the closer, immediately followed by an ordinary Han character — so
// the standard emphasis rule silently refuses to close it, leaving literal
// asterisks on screen. This adds a lenient **...** rule (no flanking checks)
// ahead of the standard emphasis rule. The inner text is re-tokenized with
// the full inline ruler (not pushed as flat text), so math or other inline
// markup nested inside a bold span — e.g. "**算式：**$x=2$" — still renders.
md.inline.ruler.before("emphasis", "strong_cjk", (state, silent) => {
  const str = state.src;
  const start = state.pos;
  if (str.charCodeAt(start) !== 0x2a || str.charCodeAt(start + 1) !== 0x2a) return false;
  const end = str.indexOf("**", start + 2);
  if (end === -1 || end === start + 2) return false;
  const inner = str.slice(start + 2, end);
  if (inner.includes("\n\n")) return false;
  if (!silent) {
    state.push("strong_open", "strong", 1);
    const innerState = new state.md.inline.State(inner, state.md, state.env, []);
    state.md.inline.tokenize(innerState);
    for (const token of innerState.tokens) state.tokens.push(token);
    state.push("strong_close", "strong", -1);
  }
  state.pos = end + 2;
  return true;
});

export function renderSafeMarkdown(raw) {
  if (!raw) return "";
  return md.render(raw);
}

export function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
