# Critiq

An always-on critic and coach panel for Obsidian. It diagnoses and interrogates. It never writes.

## Fastest path: just run it

The zip already contains a built `main.js`, so you don't need Node to try it.

1. Make a **scratch vault** (Obsidian → vault switcher → *Create new vault*). Do not do this in your
   real vault until you trust it.
2. Copy `manifest.json`, `main.js`, and `styles.css` into:
   ```
   <vault>/.obsidian/plugins/critiq/
   ```
   The `.obsidian` folder is hidden — `Cmd+Shift+.` in Finder, or use the terminal.
3. Obsidian → Settings → **Community plugins** → *Turn on community plugins* if you haven't, then
   hit the reload icon next to *Installed plugins* and toggle **Critiq** on.
4. Settings → **Critiq** → paste an Anthropic API key.
5. Open a note, click the speech-bubble icon in the left ribbon.

Nothing fires until the note passes 400 characters. Command palette → *Critique current draft now*
forces it.

## Dev loop

```bash
npm install
npm run dev      # esbuild watch, rewrites main.js on save
```

Develop **inside** the plugin folder so the build lands where Obsidian reads it — either clone
directly into `<vault>/.obsidian/plugins/critiq/`, or symlink:

```bash
ln -s ~/code/critiq "<vault>/.obsidian/plugins/critiq"
```

Obsidian doesn't pick up a rebuilt `main.js` on its own. Install **Hot Reload**
(github.com/pjeby/hot-reload) via BRAT and it reloads on every write; otherwise toggle the plugin
off and on, or `Cmd+P` → *Reload app without saving*.

`Cmd+Opt+I` opens devtools. `console.error` output is tagged `[critiq]`.

## What's where

- `src/main.ts` — everything: view, model call, validation, settings
- `SYSTEM_PROMPT` — the no-writing constraint, in prose
- `validateAnchors` / `looksLikeGhostwriting` — the same constraint, in code
- `MODE_GUIDANCE` — exploring / tightening / polishing
- `styles.css` — `user-select: none` on `.cq-body` is load-bearing, not cosmetic

## Notes

- Desktop only. Uses `requestUrl`, which routes through Obsidian's main process, so there's no CORS
  problem and no need for the browser-access header.
- The API key lives in plaintext in `.obsidian/plugins/critiq/data.json`. Don't commit it.
- Dismissals ("Considered") are stored per file path and survive restarts.
- No streaming yet. Responses take a few seconds and arrive all at once.
