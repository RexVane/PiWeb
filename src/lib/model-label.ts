/**
 * Compact display helpers for model labels and context window sizes in the composer trigger and tooltips.
 */

export function formatCompactModelLabel(model: { provider?: string; id?: string; name?: string }): string {
	let text = (model.name || model.id || "").trim();
	if (!text) return "";
	if (model.provider) {
		const suffix = ` · ${model.provider}`;
		if (text.toLowerCase().endsWith(suffix.toLowerCase())) {
			const stripped = text.slice(0, text.length - suffix.length).trim();
			if (stripped) text = stripped;
		}
	}
	if (text.includes("/")) {
		const segments = text.split("/").map((part) => part.trim()).filter(Boolean);
		const tail = segments[segments.length - 1];
		if (tail && tail.length >= 2 && !/^\d+$/.test(tail)) {
			return tail;
		}
	}
	return text;
}

export function formatContextWindowShort(contextWindow?: number): string | null {
	if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return null;
	if (contextWindow >= 1_000_000) {
		const value = contextWindow / 1_000_000;
		return `${Number.isInteger(value) ? value : Number(value.toFixed(1))}M`;
	}
	if (contextWindow >= 1_000) {
		const value = contextWindow / 1_000;
		return `${Number.isInteger(value) ? value : Number(value.toFixed(1))}K`;
	}
	return String(Math.round(contextWindow));
}
