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

	it("stays hidden when repository has no active branch and is not detached", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				json: async () => ({
					success: true,
					data: { available: true, isRepo: true, root: "/tmp/empty-repo", current: null, detached: false, local: [], remote: [] },
				}),
			}),
		);

		render(
			<I18nProvider initialLang="zh">
				<BranchSelector cwd="/tmp/empty-repo" />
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

	it("keeps branch trigger mounted without flickering while refreshKey increments", async () => {
		let resolveSecondFetch!: (value: unknown) => void;
		const secondFetchPromise = new Promise((resolve) => {
			resolveSecondFetch = resolve;
		});
		let callCount = 0;

		vi.stubGlobal(
			"fetch",
			vi.fn().mockImplementation(async () => {
				callCount += 1;
				if (callCount === 1) {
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
								local: [{ name: "main", kind: "local", current: true }],
								remote: [],
							},
						}),
					};
				}
				return secondFetchPromise;
			}),
		);

		const { rerender } = render(
			<I18nProvider initialLang="zh">
				<BranchSelector cwd="/tmp/repo" refreshKey={0} />
			</I18nProvider>,
		);

		const btn = await screen.findByTestId("composer-branch-btn");
		expect(btn.textContent).toContain("main");

		rerender(
			<I18nProvider initialLang="zh">
				<BranchSelector cwd="/tmp/repo" refreshKey={1} />
			</I18nProvider>,
		);

		await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
		// Trigger must remain visible showing the prior branch while refresh is in flight
		expect(screen.getByTestId("composer-branch-btn").textContent).toContain("main");

		resolveSecondFetch({
			ok: true,
			json: async () => ({
				success: true,
				data: {
					available: true,
					isRepo: true,
					root: "/tmp/repo",
					current: "feat/next",
					detached: false,
					local: [{ name: "feat/next", kind: "local", current: true }],
					remote: [],
				},
			}),
		});

		await waitFor(() => {
			expect(screen.getByTestId("composer-branch-btn").textContent).toContain("feat/next");
		});
	});

	it("portals branch menu to document.body when portal=true and consumes Escape cleanly", async () => {
		const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
			if (init?.method === "POST") {
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: {
							current: "dev",
							branches: {
								available: true,
								isRepo: true,
								root: "/tmp/repo",
								current: "dev",
								detached: false,
								local: [
									{ name: "dev", kind: "local", current: true },
									{ name: "main", kind: "local", current: false },
								],
								remote: [],
							},
						},
					}),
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
						remote: [],
					},
				}),
			};
		});
		vi.stubGlobal("fetch", fetchMock);
		const onBranchChanged = vi.fn();
		const parentKeyDown = vi.fn();

		render(
			<I18nProvider initialLang="zh">
				<div onKeyDown={parentKeyDown}>
					<BranchSelector cwd="/tmp/repo" placement="down" portal onBranchChanged={onBranchChanged} />
				</div>
			</I18nProvider>,
		);

		const trigger = await screen.findByTestId("composer-branch-btn");
		fireEvent.click(trigger);

		const menu = await screen.findByTestId("composer-branch-menu");
		expect(menu.parentElement).toBe(document.body);
		expect(menu.getAttribute("data-placement")).toBe("down");
		expect(menu.getAttribute("data-overview-branch-menu")).toBe("true");

		// Pressing Escape closes the portaled branch menu without bubbling to parent handlers
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("composer-branch-menu")).toBeNull());
		expect(parentKeyDown).not.toHaveBeenCalled();
		expect(document.activeElement).toBe(trigger);

		// Re-open and click an option inside the portaled menu (mousedown outside trigger must not close before click)
		fireEvent.click(trigger);
		const devOption = await screen.findByRole("button", { name: "dev" });
		fireEvent.mouseDown(devOption);
		fireEvent.click(devOption);
		await waitFor(() => expect(onBranchChanged).toHaveBeenCalledTimes(1));
		expect(screen.getByTestId("composer-branch-btn").textContent).toContain("dev");
	});

	it("closes an open branch menu and stops intercepting Escape when switching to a non-git cwd", async () => {
		vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("no-git")) {
				return {
					ok: true,
					json: async () => ({
						success: true,
						data: { available: true, isRepo: false, root: null, current: null, detached: false, local: [], remote: [] },
					}),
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
						local: [{ name: "main", kind: "local", current: true }],
						remote: [],
					},
				}),
			};
		}));

		const windowKeyDown = vi.fn();
		window.addEventListener("keydown", windowKeyDown);
		try {
			const { rerender } = render(
				<I18nProvider initialLang="zh">
					<BranchSelector cwd="/tmp/repo" portal />
				</I18nProvider>,
			);

			const trigger = await screen.findByTestId("composer-branch-btn");
			fireEvent.click(trigger);
			await screen.findByTestId("composer-branch-menu");

			rerender(
				<I18nProvider initialLang="zh">
					<BranchSelector cwd="/tmp/no-git" portal />
				</I18nProvider>,
			);

			await waitFor(() => {
				expect(screen.queryByTestId("composer-branch-btn")).toBeNull();
				expect(screen.queryByTestId("composer-branch-menu")).toBeNull();
			});

			fireEvent.keyDown(document, { key: "Escape" });
			expect(windowKeyDown).toHaveBeenCalledTimes(1);
		} finally {
			window.removeEventListener("keydown", windowKeyDown);
		}
	});
});
