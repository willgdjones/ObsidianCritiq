# Critiq

An Obsidian plugin: an always-on critic and coach in the right sidebar, for drafts in progress.

## The constraint

**Critiq never writes for the user.** This is not a preference, a default, or a setting. It is the
entire product. Everything else is negotiable.

Concretely, output must never contain:

- a sentence that could be pasted into the draft
- suggested replacement wording, partial or complete, however hedged
- a demonstration of an improvement performed on the user's own text
- an "apply", "insert", "accept", or "copy" affordance of any kind

Illustrating a *mechanism* is permitted only on invented throwaway text about an unrelated subject.
The moment it demonstrates on the user's material, it has written for them, and the fact that the
user retypes it changes nothing.

The reasoning, so you can extend it correctly: pasting a sentence you did not write means skipping
the thinking that would have produced it. Writer's block is usually information — it means the
writer does not yet know what they think. Prose supplied by a model removes the symptom and leaves
a claim the writer never reasoned their way to. A question makes them do the work, and the work is
the point.

### Where the constraint lives

Three independent layers. If you touch one, check the other two still hold.

1. **Prompt** — `SYSTEM_PROMPT` in `src/main.ts` states it in prose.
2. **Schema + validation** — `CritiqueItem` has `anchor`, `observation`, `question`. There is no
   `suggestion` field, deliberately: the model has nowhere to put a rewrite. `validateAnchors()`
   drops items whose anchor is not verbatim in the draft. `looksLikeGhostwriting()` drops items
   containing long quoted strings absent from the draft — this is what catches
   "compare: *…*" slipping past the prompt.
3. **CSS** — `user-select: none` on `.cq-body` in `styles.css`. Load-bearing, not cosmetic. If the
   text cannot be lifted, the rule cannot erode on a tired Tuesday.

### Things not to build

Do not add any of these, even if they seem like obvious improvements:

- a `suggestion` / `replacement` / `rewrite` field on `CritiqueItem`
- an apply-edit or one-click-fix flow (that is Smart Composer's product, not this one)
- inline autocomplete or ghost text
- a copy button, or selectable critique text
- "here's how I'd phrase it" behaviour under any label

If a change would make it easier to move model-authored prose into the draft, it is wrong.

## Critic vs coach

Two functions, deliberately separated in the UI, because they fail differently and need different
inputs.

- **Critic** — textual. What is on the page. Unsupported claims, buried subjects, load-free hedging.
  Anchored to a verbatim span.
- **Coach** — behavioural. What is *not* there and where the writer is in the process. Ideas circled
  three times without landing, energy sitting in paragraph six rather than paragraph one, the point
  where they stopped. Needs cursor position, and eventually edit history and timing signals.

Keep them as separate stacked sections. A coach observation lands very differently when it is not
sandwiched between line-level complaints.

## Modes

`MODE_GUIDANCE` in `src/main.ts`. A single critique voice is wrong at both ends of a draft.

- **exploring** — questions only. No clarity, prose, or structure notes at all.
- **tightening** — argument structure, thin support, missing context. No sentence-level notes.
- **polishing** — sentence mechanics only. Name the mechanism, never the fix.

Running polishing mode on a first draft is a reliable way to make someone stop writing.

## Drafts are unfinished by design

The model must never remark that the draft lacks a conclusion, is incomplete, or ends abruptly.
True, useless, and demoralising at exactly the wrong moment. This is stated in `SYSTEM_PROMPT` and
must survive any prompt rewrite. Cursor offset is passed in marked with `⁸CURSOR⁸` so attention
biases toward where the writer actually is.

## Output volume

Cap at three critic items, ranked, and two coach notes. An unbounded list of everything imperfect
reads as "this is bad" regardless of tone. Dismissal ("Considered") is the only way to close a loop
here, since there is no accept action — without it the panel just accumulates.

## Architecture

Single file, `src/main.ts`, ~500 lines. Split it only when it genuinely stops fitting in a head.

```
src/main.ts
  SYSTEM_PROMPT, MODE_GUIDANCE, buildUserPrompt   prompt construction
  callModel()                                      Anthropic via requestUrl
  validateAnchors(), looksLikeGhostwriting()       constraint enforcement
  CritiqView (ItemView)                            right-sidebar panel
  CritiqPlugin                                     lifecycle, debounce, triggers
  CritiqSettingTab                                 settings
styles.css                                         cq- prefixed, Obsidian CSS vars only
```

Conventions:

- Tabs, not spaces. Matches the Obsidian sample plugin.
- Use `requestUrl` from `obsidian`, never `fetch` — it routes through the main process, so no CORS
  and no `anthropic-dangerous-direct-browser-access` header.
- Style with Obsidian CSS variables (`--text-muted`, `--background-modifier-border`, …) so the panel
  tracks the user's theme. Never hardcode colours.
- Build DOM with `createDiv` / `createEl`, not `innerHTML`.
- Plain text nodes in the panel, not `MarkdownRenderer` — a rendered markdown tree gives selection
  more surface to leak through.

## Dev loop

```bash
npm install
npm run dev        # esbuild watch → main.js
npm run typecheck  # tsc -noEmit
npm run build      # typecheck + minified build
```

The source must live where Obsidian reads it: clone into `<vault>/.obsidian/plugins/critiq/` or
symlink it there. Obsidian does not notice a rebuilt `main.js` — pjeby's Hot Reload plugin handles
it, otherwise toggle the plugin off and on.

**You cannot verify this plugin yourself.** Typecheck and build are the limit of what an agent can
confirm. Anything touching the panel, the trigger cadence, or the feel of the critique needs the
user to look at it in Obsidian. Say so rather than claiming a change works.

Do not commit `data.json` — it holds the API key in plaintext.

## Roadmap

See `ROADMAP.md`.
