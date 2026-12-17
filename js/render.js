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
