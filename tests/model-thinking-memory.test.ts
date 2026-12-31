import { describe, expect, it } from "vitest";
import { formatCompactModelLabel, formatContextWindowShort } from "@/lib/model-label";
import {
	modelThinkingKey,
	readRememberedModelThinking,
	writeRememberedModelThinking,
} from "@/lib/model-thinking-memory";

function createMemoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { data.set(key, value); },
		raw: data,
	};
}

describe("model-thinking-memory", () => {
	it("roundtrips per-model thinking levels and recovers from malformed JSON", () => {
		const storage = createMemoryStorage();
		expect(readRememberedModelThinking(storage, "openai", "gpt-5")).toBeNull();

		writeRememberedModelThinking(storage, "openai", "gpt-5", "high");
		writeRememberedModelThinking(storage, "anthropic", "claude-4", "low");
		expect(readRememberedModelThinking(storage, "openai", "gpt-5")).toBe("high");
		expect(readRememberedModelThinking(storage, "anthropic", "claude-4")).toBe("low");

		storage.setItem("piweb.modelThinkingLevels.v1", "{not valid json");
		expect(readRememberedModelThinking(storage, "openai", "gpt-5")).toBeNull();
		writeRememberedModelThinking(storage, "openai", "gpt-5", "medium");
		expect(readRememberedModelThinking(storage, "openai", "gpt-5")).toBe("medium");
	});

	it("evicts oldest entries beyond 200 using LRU order", () => {
		const storage = createMemoryStorage();
		for (let i = 0; i < 205; i += 1) {
			writeRememberedModelThinking(storage, "p", `m-${i}`, "high");
		}
		expect(readRememberedModelThinking(storage, "p", "m-0")).toBeNull();
		expect(readRememberedModelThinking(storage, "p", "m-4")).toBeNull();
		expect(readRememberedModelThinking(storage, "p", "m-5")).toBe("high");
		expect(readRememberedModelThinking(storage, "p", "m-204")).toBe("high");

		// Touching m-5 moves it to most recent, so inserting m-205 evicts m-6 instead.
		writeRememberedModelThinking(storage, "p", "m-5", "max");
		writeRememberedModelThinking(storage, "p", "m-205", "low");
		expect(readRememberedModelThinking(storage, "p", "m-5")).toBe("max");
		expect(readRememberedModelThinking(storage, "p", "m-6")).toBeNull();
		expect(modelThinkingKey("p", "m-5")).toBe("p/m-5");
	});
});

describe("model-label", () => {
	it("shortens gateway-prefixed names and duplicate provider suffixes", () => {
		expect(formatCompactModelLabel({ provider: "magpie", id: "agentrouter-plugin/deepseek-v4.1-flash", name: "agentrouter-plugin/deepseek-v4.1-flash" })).toBe("deepseek-v4.1-flash");
		expect(formatCompactModelLabel({ provider: "WorkBuddy", id: "hy4.1-flash", name: "Hy4.1 flash · WorkBuddy" })).toBe("Hy4.1 flash");
		expect(formatCompactModelLabel({ provider: "openai", id: "gpt-4o", name: "GPT-4o" })).toBe("GPT-4o");
		expect(formatCompactModelLabel({ provider: "custom", id: "model/123", name: "model/123" })).toBe("model/123");
		expect(formatCompactModelLabel({ provider: "custom", id: "model/a", name: "model/a" })).toBe("model/a");
	});

	it("formats context window sizes compactly", () => {
		expect(formatContextWindowShort(undefined)).toBeNull();
		expect(formatContextWindowShort(0)).toBeNull();
		expect(formatContextWindowShort(-100)).toBeNull();
		expect(formatContextWindowShort(512)).toBe("512");
		expect(formatContextWindowShort(128_000)).toBe("128K");
		expect(formatContextWindowShort(200_000)).toBe("200K");
		expect(formatContextWindowShort(1_000_000)).toBe("1M");
		expect(formatContextWindowShort(1_500_000)).toBe("1.5M");
	});
});
