// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TrajInspector } from "@/components/TrajectoryView";
import { TRANSLATIONS } from "@/i18n";
import type { TrajEntry } from "@/lib/types";

afterEach(cleanup);

const t = TRANSLATIONS.zh;

function selectTab(name: string) {
	const tab = screen.getByRole("tab", { name });
	fireEvent.click(tab);
	expect(tab.getAttribute("aria-selected")).toBe("true");
}

describe("TrajInspector 轨迹详情", () => {
	it.each([
		{ kind: "custom", title: "plan-mode", detail: "已进入计划模式", tag: "EXTENSION", source: "Pi extension · sendMessage · plan-mode" },
		{ kind: "bash", title: "! git status --short", detail: "git status --short\n\n---\n\n M src/a.ts", tag: "SHELL", source: "Pi AgentSession · user shell command" },
	] as const)("$kind 展示类型、原文和来源，切换标签后可关闭", ({ kind, title, detail, tag, source }) => {
		const entry: TrajEntry = { seq: 2, ts: 1100, kind, title, detail };
		const onClose = vi.fn();
		const { container } = render(<TrajInspector entry={entry} onClose={onClose} />);
		const payload = () => container.querySelector("pre")?.textContent;

		expect(screen.getByRole("tab", { name: t.trajSummary, selected: true })).toBeTruthy();
		expect(screen.getByText(tag).getAttribute("data-kind")).toBe(kind);
		expect(screen.getByText(source)).toBeTruthy();
		expect(payload()).toBe(detail);

		selectTab(t.trajPreview);
		expect(payload()).toBe(detail);
		selectTab(t.trajRaw);
		expect(JSON.parse(payload()!)).toEqual(entry);
		selectTab(t.trajSource);
		expect(payload()).toBe(`${source}\n\nseq: 2\ntimestamp: 1970-01-01T00:00:01.100Z`);
		selectTab(t.trajSummary);
		expect(screen.getByText(t.trajCompleted)).toBeTruthy();
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: t.close }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("上下文预览按路径读取快照全文，缺失时回退到轨迹片段，原始记录保持不变", () => {
		const entry: TrajEntry = { seq: 3, ts: 1200, kind: "context", title: "/repo/AGENTS.md", detail: "片段" };
		const contextLookup = vi.fn(() => "完整项目规则");
		const props = { entry, onClose: vi.fn() };
		const { container, rerender } = render(<TrajInspector {...props} contextLookup={contextLookup} />);
		expect(contextLookup).toHaveBeenCalledWith(entry.title);
		expect(screen.getByText("完整项目规则")).toBeTruthy();
		selectTab(t.trajRaw);
		expect(JSON.parse(container.querySelector("pre")!.textContent!)).toEqual(entry);
		selectTab(t.trajPreview);
		expect(screen.getByText("完整项目规则")).toBeTruthy();
		rerender(<TrajInspector {...props} contextLookup={() => undefined} />);
		expect(screen.getByText("片段")).toBeTruthy();
	});

	it("工具失败保留调用 ID 和编码告警，空预览提供提示", () => {
		const entry: TrajEntry = { seq: 4, ts: 1300, kind: "tool", toolName: "read", toolCallId: "c1", isError: true, encodingLoss: true };
		render(<TrajInspector entry={entry} onClose={vi.fn()} />);
		expect(screen.getByText("read")).toBeTruthy();
		expect(screen.getByText("c1")).toBeTruthy();
		expect(screen.getByText(t.trajFailed).getAttribute("data-error")).toBe("true");
		selectTab(t.trajPreview);
		expect(screen.getByRole("status").textContent).toBe(t.encodingLossWarning);
		expect(screen.getByText(t.trajNoContent)).toBeTruthy();
	});

	it("模型摘要合计耗时，预览按顺序展示思考和回复", () => {
		const entry: TrajEntry = { seq: 5, ts: 1400, kind: "message", turn: 2, thinking: "先检查", detail: "已完成检查", timing: { ttftMs: 250, decodeMs: 1000 } };
		const { container } = render(<TrajInspector entry={entry} onClose={vi.fn()} />);
		expect(screen.getByText(`${t.trajTurn} 2 · ${t.trajModel}`)).toBeTruthy();
		expect(screen.getByText("1.25s")).toBeTruthy();
		expect(container.querySelector("pre")?.textContent).toBe("已完成检查");
		selectTab(t.trajPreview);
		expect(container.querySelector("pre")?.textContent).toBe("先检查\n\n已完成检查");
	});
});
