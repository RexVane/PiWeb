// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatWindow } from "@/components/ChatWindow";
import { buildProcessBlocks, type ProcessItem } from "@/lib/process-phases";
import type { WebMessage } from "@/lib/types";

afterEach(cleanup);
const user = { role: "user", content: [{ type: "text", text: "test" }], timestamp: 500 } as WebMessage;

describe("stopped tools and model generation time", () => {
	it("shows a stopped command without failure styling or a failure label", () => {
		const call = { role: "assistant", content: [{ type: "toolCall", id: "c", name: "bash", arguments: { command: "sleep 30" } }], stopReason: "toolUse", timestamp: 1000 } as WebMessage;
		const stopped = { role: "assistant", content: [], stopReason: "aborted", timestamp: 2000 } as WebMessage;
		const { container } = render(<ChatWindow messages={[user, call, stopped]} tools={{ c: { name: "bash", args: {}, state: "done", isError: true, result: "started\n\nCommand aborted" } }} />);
		expect(screen.queryByText("失败")).toBeNull();
		expect(container.querySelector('[data-tone="fail"], [data-failed="true"]')).toBeNull();
		expect(screen.getAllByText("已中止").length).toBeGreaterThan(0);
	});

	it("excludes the time spent waiting for an answer from the thinking summary and collapses completed turn process by default", () => {
		const ask = { role: "assistant", id: "ask", content: [{ type: "thinking", thinking: "Choose a format" }, { type: "toolCall", id: "q", name: "ask_user_question", arguments: { questions: [{ question: "Which format?", options: [{ label: "short" }] }] } }], stopReason: "toolUse", timestamp: 1000, durationMs: 4000 } as WebMessage;
		const answer = { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", timestamp: 60_000 } as WebMessage;
		const { container } = render(<ChatWindow messages={[user, ask, answer]} tools={{ q: { name: "ask_user_question", args: {}, state: "done", result: "short", startedAt: 5000, endedAt: 60_000 } }} />);
		// No countable tool activity (ask_user_question is neither inspect / run / change), so the header keeps the duration
		expect(screen.queryByRole("button", { name: /^思考\s*持续 4s$/ })).toBeNull();
		const turnToggle = screen.getByRole("button", { name: "用时 1m 0s" });
		expect(turnToggle.getAttribute("aria-expanded")).toBe("false");
		const process = container.querySelector(".pw-turn-body")!;
		expect(process.getAttribute("data-collapsed")).toBe("true");
		expect(process.getAttribute("aria-hidden")).toBe("true");
		expect(process.hasAttribute("inert")).toBe(true);
		fireEvent.click(turnToggle);
		expect(turnToggle.getAttribute("aria-expanded")).toBe("true");
		expect(process.getAttribute("data-collapsed")).toBeNull();
		expect(process.hasAttribute("aria-hidden")).toBe(false);
		expect(process.hasAttribute("inert")).toBe(false);
		// The single thinking block is timed by its own message: 4s, not the minute spent waiting for the answer
		expect(screen.getByRole("button", { name: /^思考\s*持续 4s$/ })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /^思考\s*持续 59s$/ })).toBeNull();
		fireEvent.click(turnToggle);
		expect(turnToggle.getAttribute("aria-expanded")).toBe("false");
		expect(process.getAttribute("data-collapsed")).toBe("true");
		expect(process.getAttribute("aria-hidden")).toBe("true");
		expect(process.hasAttribute("inert")).toBe(true);
		expect(screen.queryByRole("button", { name: /^思考\s*持续 4s$/ })).toBeNull();

		// A lone thinking block is not wrapped into a group any more: it renders in place (the row checked above)
		const items: ProcessItem[] = [
			{ kind: "think", key: "1-0", msgIndex: 1, text: "Choose a format", live: false },
			{ kind: "tool", key: "1-1", msgIndex: 1, call: { type: "toolCall", id: "q", name: "ask_user_question", arguments: {} }, state: { name: "ask_user_question", args: {}, state: "done", result: "short", startedAt: 5000, endedAt: 60_000 } },
		];
		const blocks = buildProcessBlocks(items, (a, b) => (a === 1 && b === 1 ? 4000 : 59_000), { turnLive: false });
		expect(blocks.map((b) => (b.kind === "item" ? b.item.kind : "run"))).toEqual(["think", "tool"]);
	});
});
