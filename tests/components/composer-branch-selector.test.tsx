// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BranchSelector } from "@/components/composer/BranchSelector";
import { I18nProvider } from "@/i18n";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("BranchSelector", () => {
	it("stays hidden when workspace is not a git repository", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					success: true,
					data: { available: true, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] },
				}),
			}),
		);

		render(
			<I18nProvider initialLang="zh">
				<BranchSelector cwd="/tmp/plain" />
			</I18nProvider>,
		);

		await waitFor(() => expect(fetch).toHaveBeenCalled());
		expect(screen.queryByTestId("composer-branch-btn")).toBeNull();
	});

	it("shows current branch and supports switching and creating branches", async () => {
		const payloadAfterSwitch = {
			available: true,
			isRepo: true,
			root: "/tmp/repo",
			current: "dev",
			detached: false,
			local: [
				{ name: "dev", kind: "local", current: true },
				{ name: "main", kind: "local", current: false },
			],
			remote: [{ name: "origin/feat", kind: "remote", current: false, remote: "origin", shortName: "feat" }],
		};

		const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
			if (init?.method === "POST") {
				return {
					ok: true,
					json: async () => ({ success: true, data: { current: "dev", branches: payloadAfterSwitch } }),
				};
			}
			return {
				ok: true,
				json: async () => ({
					success: true,
					data: {
						available: true,
						isRepo: true,
						root: "/tmp/repo",
						current: "main",
						detached: false,
						local: [
							{ name: "main", kind: "local", current: true },
							{ name: "dev", kind: "local", current: false },
						],
						remote: [{ name: "origin/feat", kind: "remote", current: false, remote: "origin", shortName: "feat" }],
					},
				}),
			};
		});
		vi.stubGlobal("fetch", fetchMock);
		const onBranchChanged = vi.fn();

		render(
			<I18nProvider initialLang="zh">
				<BranchSelector cwd="/tmp/repo" onBranchChanged={onBranchChanged} />
			</I18nProvider>,
		);

		const trigger = await screen.findByTestId("composer-branch-btn");
		expect(trigger.textContent).toContain("main");

		fireEvent.click(trigger);
		const menu = await screen.findByTestId("composer-branch-menu");
		expect(menu.textContent).toContain("origin/feat");

		fireEvent.click(screen.getByText("dev"));
		await waitFor(() => {
			expect(onBranchChanged).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId("composer-branch-btn").textContent).toContain("dev");
		});
	});
});
