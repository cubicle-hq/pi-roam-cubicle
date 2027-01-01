export const providers: Record<string, [string, "bearer" | "x-api-key"]> = {
	OPENAI_API_KEY: ["api.openai.com", "bearer"],
	ANTHROPIC_API_KEY: ["api.anthropic.com", "x-api-key"],
	FIREWORKS_API_KEY: ["api.fireworks.ai", "bearer"],
	GITHUB_TOKEN: ["api.github.com", "bearer"],
	GH_TOKEN: ["api.github.com", "bearer"],
	OPENROUTER_API_KEY: ["openrouter.ai", "bearer"],
	GROQ_API_KEY: ["api.groq.com", "bearer"],
};

export const validName = (s: string) => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(s) && !Object.hasOwn(Object.prototype, s);
export const validValue = (s: string) => s.length > 0 && s.length <= 32768 && !/[\p{Cc}]/u.test(s);
export const splitList = (s: string) =>
	s
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

// Deliberately literal. Refuse ambiguous lines instead of evaluating shell syntax or guessing a credential.
export function parseEnv(text: string) {
	const entries = new Map<string, string>();
	if (text.length > 131072) throw new Error("size");
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const match = /^(?:export\s+)?(\w+)\s*=\s*(.*)$/.exec(line);
		if (!match || !validName(match[1]!) || entries.has(match[1]!)) throw new Error("name");
		const quoted = /^(?:"([^"\\]*)"|'([^']*)')\s*(?:#.*)?$/.exec(match[2]!);
		const value = quoted ? (quoted[1] ?? quoted[2]!) : /^([^\s"'#\\]+)(?:\s+#.*)?$/.exec(match[2]!)?.[1];
		if (!value || !validValue(value) || /[\x60$]/.test(value)) throw new Error("literal");
		entries.set(match[1]!, value);
	}
	if (!entries.size) throw new Error("empty");
	return entries;
}
