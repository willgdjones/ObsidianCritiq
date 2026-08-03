# Roadmap

Ordered roughly by value per unit of work. Nothing here overrides the constraint in `CLAUDE.md`.

## Next

- **Streaming.** Currently a multi-second silence then everything at once. Watching critique appear
  beats a spinner. Anthropic SSE; `requestUrl` does not stream, so this needs the Electron `net`
  module or a chunked `fetch` with the browser-access header.
- **Smarter trigger policy.** A flat debounce on `editor-change` is naggy — critique arriving
  mid-sentence is actively hostile to drafting. Better: fire on paragraph-boundary pauses, or only
  when the diff since the last critique exceeds a threshold. Currently only a whole-draft hash guard.
- **Per-note mode in frontmatter.** `critiq-mode: exploring` should override the dropdown, so mode
  travels with the piece.

## Coach inputs

The coach section is the weakest part, because it only receives cursor offset. It wants:

- edit history within the session — which paragraphs were rewritten repeatedly
- time since last keystroke, and where the writer stalled
- which region grew most in this session versus which has been untouched

None of this needs to leave the machine before being summarised into the prompt.

## Presentation

- **CriticMarkup gutter.** Anchored annotations in a right-hand gutter next to the relevant span,
  as Commentator does, rather than only a summary panel. Bigger job; would likely mean a CodeMirror
  extension. Keep the panel as well — they answer different questions.
- **Anchor highlighting.** Hovering a card should highlight the span in the editor. Cheaper than the
  gutter and gets most of the benefit.

## Hygiene

- Dismissals are keyed by file path, so renaming a note orphans them. Key on file, or migrate on
  rename.
- Cache the last critique per file in plugin data so switching notes does not re-bill.
- Cost display: tokens and rough spend per session in the panel footer.
- Provider abstraction — currently Anthropic only. Worth doing before adding a second, not after.

## Open questions

- Should the model ever be allowed an invented illustrative sentence, or is a strict no-examples
  rule better? Started strict. Loosen only if the diagnoses prove too abstract to act on.
- Is `looksLikeGhostwriting` catching real violations or mostly firing on legitimate paraphrase of
  the writer's own argument? Needs logging before tuning.
- Does the coach section earn its place, or does it read as horoscope? Judge after a few real drafts.
