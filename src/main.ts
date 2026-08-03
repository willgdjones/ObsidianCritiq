import {
	App,
	ItemView,
	MarkdownView,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	WorkspaceLeaf,
	debounce,
	requestUrl,
} from "obsidian";

export const VIEW_TYPE_CRITIQ = "critiq-view";

type Mode = "exploring" | "tightening" | "polishing";

interface CritiqueItem {
	/** A verbatim span lifted from the draft. Validated before display. */
	anchor: string;
	/** Diagnosis in craft terms. Never a replacement sentence. */
	observation: string;
	/** The generative question. */
	question: string;
}

interface CoachNote {
	note: string;
}

interface CritiqueResult {
	critic: CritiqueItem[];
	coach: CoachNote[];
}

interface CritiqSettings {
	apiKey: string;
	model: string;
	mode: Mode;
	autoRun: boolean;
	debounceMs: number;
	minChars: number;
	maxItems: number;
	extraGuidance: string;
	/** filePath -> list of dismissed item fingerprints */
	dismissed: Record<string, string[]>;
}

const DEFAULT_SETTINGS: CritiqSettings = {
	apiKey: "",
	model: "claude-sonnet-4-6",
	mode: "tightening",
	autoRun: true,
	debounceMs: 12000,
	minChars: 400,
	maxItems: 3,
	extraGuidance: "",
	dismissed: {},
};

/* -------------------------------------------------------------------------- */
/* Prompt                                                                      */
/* -------------------------------------------------------------------------- */

const MODE_GUIDANCE: Record<Mode, string> = {
	exploring: `MODE: EXPLORING. The draft is early and the writer is still finding the argument.
Emit questions only. Do not comment on clarity, structure, prose quality, or completeness.
Look for the interesting thread the writer walked past, the claim that is more surprising than
they seem to realise, the assumption they have not noticed they are making.`,

	tightening: `MODE: TIGHTENING. The writer knows roughly what they are arguing and is now making it hold.
Attend to: claims doing heavy lifting with thin support, missing context a reader would need,
steps in the argument that are skipped, and places where two ideas are fused that should be separated.
Do not comment on sentence-level prose.`,

	polishing: `MODE: POLISHING. The argument is settled. Attend to sentence-level mechanics only:
buried subjects, stacked prepositional phrases, hedging that carries no load, rhythm, and
paragraphs that begin with their weakest sentence. Name the mechanism at work, never the fix.`,
};

const SYSTEM_PROMPT = `You are a critic and coach for a writer at work on a draft. You have one
absolute constraint, and it is the entire point of your existence:

YOU NEVER WRITE FOR THE WRITER.

Concretely, this means:
- You never produce a sentence that could be pasted into the draft.
- You never suggest replacement wording, not even partially, not even as "for example".
- You never demonstrate an improvement on the writer's own text.
- If you want to illustrate a mechanism, invent a throwaway sentence about a completely
  unrelated subject. Never illustrate on their material.

Your job is diagnosis and interrogation. Name the mechanism, and ask the question that makes
the writer do the work themselves. "The subject of this sentence arrives in word fourteen,
behind two prepositional phrases" is correct. "Try: 'the model fails under load'" is a failure.

THE DRAFT IS IN PROGRESS. It is unfinished by design. Never remark that it lacks a conclusion,
lacks an introduction, is incomplete, ends abruptly, or needs more development in the abstract.
Those observations are true, useless, and demoralising. Bias your attention toward the region
around the writer's cursor, which is where they actually are.

Return ONLY a JSON object, no prose, no markdown fences, matching:

{
  "critic": [ { "anchor": "...", "observation": "...", "question": "..." } ],
  "coach":  [ { "note": "..." } ]
}

"anchor" MUST be a verbatim substring copied exactly from the draft, between 4 and 20 words.
If you cannot anchor an observation to real text, do not make it.
"critic" is textual: what is on the page. Rank by importance and return at most {{MAX_ITEMS}}.
"coach" is behavioural: what is not there, where the writer's energy actually is, what they have
circled without landing. At most 2, and they may be an empty list.`;

function buildUserPrompt(
	draft: string,
	cursorOffset: number,
	settings: CritiqSettings
): string {
	const marked =
		draft.slice(0, cursorOffset) + "\u2038CURSOR\u2038" + draft.slice(cursorOffset);

	return [
		MODE_GUIDANCE[settings.mode],
		settings.extraGuidance ? `\nADDITIONAL GUIDANCE FROM THE WRITER:\n${settings.extraGuidance}` : "",
		`\nThe writer's cursor position is marked with \u2038CURSOR\u2038. Do not include that marker in any anchor.`,
		`\n--- DRAFT IN PROGRESS ---\n${marked}\n--- END DRAFT ---`,
	].join("\n");
}

/* -------------------------------------------------------------------------- */
/* Model call                                                                  */
/* -------------------------------------------------------------------------- */

async function callModel(
	draft: string,
	cursorOffset: number,
	settings: CritiqSettings
): Promise<CritiqueResult> {
	if (!settings.apiKey) throw new Error("No API key set in Critiq settings.");

	// requestUrl goes through Obsidian's main process, so there is no CORS problem
	// and no need for the dangerous-direct-browser-access header.
	const res = await requestUrl({
		url: "https://api.anthropic.com/v1/messages",
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-api-key": settings.apiKey,
			"anthropic-version": "2023-06-01",
		},
		body: JSON.stringify({
			model: settings.model,
			max_tokens: 1500,
			system: SYSTEM_PROMPT.replace("{{MAX_ITEMS}}", String(settings.maxItems)),
			messages: [{ role: "user", content: buildUserPrompt(draft, cursorOffset, settings) }],
		}),
		throw: false,
	});

	if (res.status >= 400) {
		throw new Error(`API error ${res.status}: ${res.text.slice(0, 300)}`);
	}

	const blocks = res.json?.content ?? [];
	const text = blocks
		.filter((b: { type: string }) => b.type === "text")
		.map((b: { text: string }) => b.text)
		.join("\n")
		.replace(/```json/g, "")
		.replace(/```/g, "")
		.trim();

	let parsed: CritiqueResult;
	try {
		parsed = JSON.parse(text);
	} catch (e) {
		throw new Error("Model did not return valid JSON.");
	}

	return {
		critic: Array.isArray(parsed.critic) ? parsed.critic : [],
		coach: Array.isArray(parsed.coach) ? parsed.coach : [],
	};
}

/* -------------------------------------------------------------------------- */
/* Validation — the constraint enforced in code, not in the prompt             */
/* -------------------------------------------------------------------------- */

const normalise = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Drops any item whose anchor is not genuinely present in the draft. This kills
 * hallucinated critiques of text that was never written, and it also catches the
 * failure mode where the model quietly rewrites the anchor while quoting it.
 */
function validateAnchors(items: CritiqueItem[], draft: string): CritiqueItem[] {
	const haystack = normalise(draft);
	return items.filter((it) => {
		if (!it?.anchor || !it?.observation) return false;
		return haystack.includes(normalise(it.anchor));
	});
}

/**
 * Second line of defence: if the observation or question contains a long quoted
 * string that is NOT in the draft, the model is showing the writer prose it wrote.
 * Flag the item rather than display it.
 */
function looksLikeGhostwriting(it: CritiqueItem, draft: string): boolean {
	const haystack = normalise(draft);
	const quoted = `${it.observation} ${it.question}`.match(/["'\u201c\u2018]([^"'\u201d\u2019]{25,})["'\u201d\u2019]/g);
	if (!quoted) return false;
	return quoted.some((q) => {
		const inner = normalise(q.replace(/^["'\u201c\u2018]|["'\u201d\u2019]$/g, ""));
		return !haystack.includes(inner);
	});
}

function fingerprint(s: string): string {
	let h = 0;
	for (let i = 0; i < s.length; i++) {
		h = (h << 5) - h + s.charCodeAt(i);
		h |= 0;
	}
	return String(h);
}

/* -------------------------------------------------------------------------- */
/* View                                                                        */
/* -------------------------------------------------------------------------- */

class CritiqView extends ItemView {
	plugin: CritiqPlugin;
	private bodyEl!: HTMLElement;
	private statusEl!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, plugin: CritiqPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() {
		return VIEW_TYPE_CRITIQ;
	}
	getDisplayText() {
		return "Critiq";
	}
	getIcon() {
		return "message-square";
	}

	async onOpen() {
		const root = this.containerEl.children[1] as HTMLElement;
		root.empty();
		root.addClass("critiq-root");

		const header = root.createDiv({ cls: "cq-header" });
		const select = header.createEl("select", { cls: "dropdown cq-mode" });
		(["exploring", "tightening", "polishing"] as Mode[]).forEach((m) => {
			select.createEl("option", { text: m[0].toUpperCase() + m.slice(1), value: m });
		});
		select.value = this.plugin.settings.mode;
		select.addEventListener("change", async () => {
			this.plugin.settings.mode = select.value as Mode;
			await this.plugin.saveSettings();
			this.plugin.runNow();
		});

		const refresh = header.createEl("button", { cls: "cq-refresh", text: "Critique" });
		refresh.addEventListener("click", () => this.plugin.runNow());

		this.statusEl = root.createDiv({ cls: "cq-status" });
		this.bodyEl = root.createDiv({ cls: "cq-body" });
		this.setStatus("Open a note and start writing.");
	}

	setStatus(text: string) {
		this.statusEl.setText(text);
	}

	renderEmpty(message: string) {
		this.bodyEl.empty();
		this.bodyEl.createDiv({ cls: "cq-empty", text: message });
	}

	render(result: CritiqueResult, filePath: string) {
		this.bodyEl.empty();
		const dismissed = new Set(this.plugin.settings.dismissed[filePath] ?? []);

		const critic = result.critic.filter((it) => !dismissed.has(fingerprint(it.anchor + it.observation)));

		if (critic.length === 0 && result.coach.length === 0) {
			this.renderEmpty("Nothing worth saying right now. Keep going.");
			return;
		}

		if (critic.length) {
			this.bodyEl.createDiv({ cls: "cq-section-label", text: "Critic" });
			critic.forEach((it) => this.renderItem(it, filePath));
		}

		if (result.coach.length) {
			this.bodyEl.createDiv({ cls: "cq-section-label", text: "Coach" });
			result.coach.forEach((c) => {
				const el = this.bodyEl.createDiv({ cls: "cq-card cq-coach" });
				el.createDiv({ cls: "cq-note", text: c.note });
			});
		}
	}

	private renderItem(it: CritiqueItem, filePath: string) {
		const card = this.bodyEl.createDiv({ cls: "cq-card" });

		const anchor = card.createDiv({ cls: "cq-anchor", text: it.anchor });
		anchor.addEventListener("click", () => this.plugin.scrollToAnchor(it.anchor));
		anchor.setAttr("aria-label", "Jump to this passage");

		card.createDiv({ cls: "cq-observation", text: it.observation });
		if (it.question) card.createDiv({ cls: "cq-question", text: it.question });

		const dismiss = card.createEl("button", { cls: "cq-dismiss", text: "Considered" });
		dismiss.addEventListener("click", async () => {
			const fp = fingerprint(it.anchor + it.observation);
			const list = this.plugin.settings.dismissed[filePath] ?? [];
			list.push(fp);
			this.plugin.settings.dismissed[filePath] = list;
			await this.plugin.saveSettings();
			card.remove();
		});
	}
}

/* -------------------------------------------------------------------------- */
/* Plugin                                                                      */
/* -------------------------------------------------------------------------- */

export default class CritiqPlugin extends Plugin {
	settings!: CritiqSettings;
	private lastHash = "";
	private inFlight = false;

	async onload() {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_CRITIQ, (leaf) => new CritiqView(leaf, this));

		this.addRibbonIcon("message-square", "Critiq", () => this.activateView());

		this.addCommand({
			id: "open-critiq",
			name: "Open critic panel",
			callback: () => this.activateView(),
		});

		this.addCommand({
			id: "critique-now",
			name: "Critique current draft now",
			callback: () => this.runNow(true),
		});

		const auto = debounce(() => {
			if (this.settings.autoRun) this.runNow();
		}, this.settings.debounceMs, true);

		this.registerEvent(this.app.workspace.on("editor-change", () => auto()));
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				this.lastHash = "";
				if (this.settings.autoRun) this.runNow();
			})
		);

		this.addSettingTab(new CritiqSettingTab(this.app, this));
	}

	async activateView() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_CRITIQ);
		if (existing.length) {
			this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_TYPE_CRITIQ, active: true });
		this.app.workspace.revealLeaf(leaf);
	}

	private view(): CritiqView | null {
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_CRITIQ)[0];
		return leaf ? (leaf.view as CritiqView) : null;
	}

	async runNow(force = false) {
		const view = this.view();
		if (!view) return;

		const md = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!md || !md.file) {
			view.setStatus("No note open.");
			return;
		}

		const draft = md.editor.getValue();
		if (draft.length < this.settings.minChars && !force) {
			view.setStatus(`Waiting for ${this.settings.minChars} characters.`);
			return;
		}

		const hash = fingerprint(draft);
		if (hash === this.lastHash && !force) return;
		if (this.inFlight) return;

		this.inFlight = true;
		view.setStatus("Reading\u2026");

		try {
			const offset = md.editor.posToOffset(md.editor.getCursor());
			const raw = await callModel(draft, offset, this.settings);

			const clean = validateAnchors(raw.critic, draft)
				.filter((it) => !looksLikeGhostwriting(it, draft))
				.slice(0, this.settings.maxItems);

			this.lastHash = hash;
			view.render({ critic: clean, coach: raw.coach.slice(0, 2) }, md.file.path);
			view.setStatus(`${this.settings.mode} \u00b7 ${new Date().toLocaleTimeString()}`);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			view.setStatus("Error");
			view.renderEmpty(msg);
			console.error("[critiq]", e);
		} finally {
			this.inFlight = false;
		}
	}

	scrollToAnchor(anchor: string) {
		const md = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!md) return;
		const value = md.editor.getValue();
		const idx = value.indexOf(anchor);
		if (idx === -1) {
			new Notice("That passage has changed.");
			return;
		}
		const pos = md.editor.offsetToPos(idx);
		md.editor.setCursor(pos);
		md.editor.scrollIntoView({ from: pos, to: pos }, true);
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	onunload() {}
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

class CritiqSettingTab extends PluginSettingTab {
	plugin: CritiqPlugin;

	constructor(app: App, plugin: CritiqPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Anthropic API key")
			.setDesc("Stored in this vault's plugin data. Do not sync this folder to a public repo.")
			.addText((t) =>
				t.setPlaceholder("sk-ant-\u2026").setValue(this.plugin.settings.apiKey).onChange(async (v) => {
					this.plugin.settings.apiKey = v.trim();
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Model").addText((t) =>
			t.setValue(this.plugin.settings.model).onChange(async (v) => {
				this.plugin.settings.model = v.trim();
				await this.plugin.saveSettings();
			})
		);

		new Setting(containerEl)
			.setName("Run automatically")
			.setDesc("Critique as you write, debounced. Turn off to trigger by hotkey only.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.autoRun).onChange(async (v) => {
					this.plugin.settings.autoRun = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Debounce (ms)")
			.setDesc("Requires a reload to take effect. Longer is calmer and cheaper.")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.debounceMs)).onChange(async (v) => {
					this.plugin.settings.debounceMs = Number(v) || 12000;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Minimum characters").addText((t) =>
			t.setValue(String(this.plugin.settings.minChars)).onChange(async (v) => {
				this.plugin.settings.minChars = Number(v) || 400;
				await this.plugin.saveSettings();
			})
		);

		new Setting(containerEl)
			.setName("Maximum critic items")
			.setDesc("Three is usually right. More reads as 'this is bad'.")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.maxItems)).onChange(async (v) => {
					this.plugin.settings.maxItems = Number(v) || 3;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Additional guidance")
			.setDesc("Appended to the prompt. Your own standing notes about what to watch for.")
			.addTextArea((t) =>
				t.setValue(this.plugin.settings.extraGuidance).onChange(async (v) => {
					this.plugin.settings.extraGuidance = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Clear dismissed items")
			.setDesc("Forget everything you have marked as considered, across all notes.")
			.addButton((b) =>
				b.setButtonText("Clear").onClick(async () => {
					this.plugin.settings.dismissed = {};
					await this.plugin.saveSettings();
					new Notice("Dismissals cleared.");
				})
			);
	}
}
