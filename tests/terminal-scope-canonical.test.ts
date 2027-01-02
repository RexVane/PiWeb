import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as listTerminals, POST as createTerminal } from "@/app/api/terminal/route";
import { GET as getTerminalEvents } from "@/app/api/terminal/events/route";
import { DELETE as deleteTerminal, GET as getTerminal, PATCH as renameTerminal } from "@/app/api/terminal/[id]/route";
import { POST as attachTerminalRoute } from "@/app/api/terminal/[id]/attach/route";
import { POST as detachTerminalRoute } from "@/app/api/terminal/[id]/detach/route";
import { POST as heartbeatTerminalRoute } from "@/app/api/terminal/[id]/heartbeat/route";
import { POST as inputTerminalRoute } from "@/app/api/terminal/[id]/input/route";
import { POST as interruptTerminalRoute } from "@/app/api/terminal/[id]/interrupt/route";
import { POST as resizeTerminalRoute } from "@/app/api/terminal/[id]/resize/route";
import { GET as snapshotTerminalRoute } from "@/app/api/terminal/[id]/snapshot/route";
import { POST as retryCleanupRoute } from "@/app/api/terminal/cleanup/[id]/retry/route";
import {
	activeTerminalIdForScope,
	attachTerminal,
	closeTerminalTab,
	createTerminalTab,
	detachTerminal,
	getTerminalClientState,
	heartbeatTerminal,
	interruptTerminal,
	refreshTerminalState,
	renameTerminalTab,
	resetTerminalClientState,
	resizeTerminal,
	resolveClientScope,
	retainTerminalStream,
	setActiveTerminalId,
	terminalsForScope,
	writeTerminalInput,
} from "@/lib/terminal-client";
import { assertTerminalRequestScope, resolveTerminalRequestScope } from "@/lib/terminal-http";
import { TerminalManager, type PtyModule, type PtyProcess } from "@/lib/terminal-manager";
import { canonicalizeTerminalScopeKey, normalizeTerminalScopeKey } from "@/lib/terminal-types";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

class FakePtyProcess implements PtyProcess {
	readonly pid: number;
	cols: number;
	rows: number;
	private dataListeners: Array<(data: string) => void> = [];
	private exitListeners: Array<(evt: { exitCode: number; signal?: number }) => void> = [];
	written: string[] = [];
	throwOnKill = false;

	constructor(pid: number, cols: number, rows: number) {
		this.pid = pid;
		this.cols = cols;
		this.rows = rows;
	}

	onData(listener: (data: string) => void) {
		this.dataListeners.push(listener);
		return { dispose: () => { this.dataListeners = this.dataListeners.filter((item) => item !== listener); } };
	}

	onExit(listener: (evt: { exitCode: number; signal?: number }) => void) {
		this.exitListeners.push(listener);
		return { dispose: () => { this.exitListeners = this.exitListeners.filter((item) => item !== listener); } };
	}

	write(data: string) {
		this.written.push(data);
	}

	resize(cols: number, rows: number) {
		this.cols = cols;
		this.rows = rows;
	}

	kill() {
		if (this.throwOnKill) throw new Error("mock kill failure");
	}

	emitData(data: string) {
		for (const listener of [...this.dataListeners]) listener(data);
	}
}

function toLowerDrivePath(input: string): string {
	return /^[A-Za-z]:[\\/]/.test(input) ? input[0]!.toLowerCase() + input.slice(1) : input;
}

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
	if (!headers) return null;
	const target = name.toLowerCase();
	if (headers instanceof Headers) return headers.get(name);
	if (Array.isArray(headers)) {
		const hit = headers.find(([key]) => key.toLowerCase() === target);
		return hit ? hit[1] : null;
	}
	const record = headers as Record<string, string>;
	for (const key of Object.keys(record)) {
		if (key.toLowerCase() === target) return record[key] ?? null;
	}
	return null;
}

describe("canonicalizeTerminalScopeKey & normalizeTerminalScopeKey", () => {
	it("normalizes Windows drive casing, separators, trailing slashes, and roots idempotently", () => {
		const cases: Array<[string, string]> = [
			["d:\\proj\\", "D:\\proj"],
			["d:/proj/", "D:\\proj"],
			["D:\\proj", "D:\\proj"],
			["d:\\AIApp\\PiWeb\\\\", "D:\\AIApp\\PiWeb"],
			["workspace:d:\\AIApp\\PiWeb\\", "workspace:D:\\AIApp\\PiWeb"],
			["workspace:d:/AIApp/PiWeb/", "workspace:D:\\AIApp\\PiWeb"],
			["workspace:c:\\", "workspace:C:\\"],
			["workspace:c:/", "workspace:C:\\"],
			["workspace:c:\\\\\\", "workspace:C:\\"],
			["c:\\", "C:\\"],
			["c:/", "C:\\"],
			["/", "/"],
			["///", "/"],
			["workspace:/", "workspace:/"],
			["workspace:///", "workspace:/"],
			["workspace:/tmp/demo/", "workspace:/tmp/demo"],
			["/session-1/", "/session-1"],
			["  d:/sessions/demo.jsonl/  ", "D:\\sessions\\demo.jsonl"],
			["workspace:__no_workspace__", "workspace:__no_workspace__"],
			["workspace:   ", ""],
			["   ", ""],
		];
		for (const [input, expected] of cases) {
			const actual = canonicalizeTerminalScopeKey(input);
			expect(actual, input).toBe(expected);
			expect(canonicalizeTerminalScopeKey(actual), `idempotent(${input})`).toBe(expected);
		}

		expect(normalizeTerminalScopeKey("", "d:\\AIApp\\PiWeb\\")).toBe("workspace:D:\\AIApp\\PiWeb");
		expect(normalizeTerminalScopeKey("  ", "c:/")).toBe("workspace:C:\\");
		expect(normalizeTerminalScopeKey(null, "/")).toBe("workspace:/");
		expect(normalizeTerminalScopeKey("d:/sessions/s1.jsonl/", "d:/unused")).toBe("D:\\sessions\\s1.jsonl");
		expect(normalizeTerminalScopeKey(null, null)).toBe("");
	});
});

describe("server terminal scope canonicalization with real junction/symlink paths", () => {
	const managerKey = Symbol.for("piweb.terminalManager");
	const store = globalThis as Record<PropertyKey, unknown>;
	let previousManager: unknown;
	let root: string;
	let realWorkspace: string;
	let linkWorkspace: string;
	let unrelatedWorkspace: string;
	let agentDir: string;
	let realSessionFile: string;
	let linkSessionFile: string;
	let unrelatedSessionFile: string;
	const activeManagers: TerminalManager[] = [];

	beforeAll(async () => {
		previousManager = store[managerKey];
		root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-term-canon-")));
		realWorkspace = path.join(root, "RealWorkspace");
		linkWorkspace = path.join(root, "LinkWorkspace");
		unrelatedWorkspace = path.join(root, "OtherWorkspace");
		await fs.mkdir(realWorkspace, { recursive: true });
		await fs.mkdir(unrelatedWorkspace, { recursive: true });
		await fs.symlink(realWorkspace, linkWorkspace, process.platform === "win32" ? "junction" : "dir");

		agentDir = path.join(root, "agent");
		const realSessDir = path.join(agentDir, "sessions", "real-proj");
		const linkSessDir = path.join(agentDir, "sessions", "link-proj");
		const otherSessDir = path.join(agentDir, "sessions", "other-proj");
		await fs.mkdir(realSessDir, { recursive: true });
		await fs.mkdir(otherSessDir, { recursive: true });
		await fs.symlink(realSessDir, linkSessDir, process.platform === "win32" ? "junction" : "dir");
		realSessionFile = path.join(realSessDir, "sess-1.jsonl");
		linkSessionFile = path.join(linkSessDir, "sess-1.jsonl");
		unrelatedSessionFile = path.join(otherSessDir, "sess-2.jsonl");
		await fs.writeFile(realSessionFile, "");
		await fs.writeFile(unrelatedSessionFile, "");
	});

	afterEach(() => {
		for (const m of activeManagers.splice(0)) m.stop();
		store[managerKey] = previousManager;
		vi.unstubAllEnvs();
	});

	afterAll(async () => {
		await recycleGeneratedFixture(root);
	});

	function mountManager(options?: { failKill?: boolean }) {
		const procs: FakePtyProcess[] = [];
		const manager = new TerminalManager({
			reapIntervalMs: 0,
			shells: () => [{ path: "/bin/sh", name: "sh", args: [] }],
			loadModule: (): PtyModule => ({
				spawn: (_file, _args, opts) => {
					const proc = new FakePtyProcess(81_000 + procs.length + 1, opts.cols, opts.rows);
					proc.throwOnKill = Boolean(options?.failKill);
					procs.push(proc);
					return proc;
				},
			}),
		});
		activeManagers.push(manager);
		store[managerKey] = manager;
		return { manager, procs };
	}

	it("returns canonical scopeKey from GET /api/terminal and accepts junction & lowercase-drive requests across all routes", async () => {
		const { procs } = mountManager();

		// GET /api/terminal with junction + lowercase drive returns canonical scopeKey
		const lowerLinkWithSlash = `${toLowerDrivePath(linkWorkspace)}${path.sep}`.replace(/\\/g, "/");
		const listRes = await listTerminals(new Request(`http://localhost/api/terminal?${new URLSearchParams({ cwd: lowerLinkWithSlash })}`));
		expect(listRes.status).toBe(200);
		const listBody = await listRes.json();
		const expectedScope = `workspace:${canonicalizeTerminalScopeKey(realWorkspace)}`;
		expect(listBody.data.scopeKey).toBe(expectedScope);

		// Create terminal using the real workspace directory
		const createRes = await createTerminal(new Request("http://localhost/api/terminal", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "canon-1", sessionPath: "", cwd: realWorkspace, cols: 80, rows: 24 }),
		}));
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()).data.terminal;
		expect(created.sessionPath).toBe(expectedScope);

		// Variants representing the exact same workspace through junction + lowercase drive + trailing slashes
		const linkScope = `workspace:${linkWorkspace}${path.sep}`;
		const lowerRealScope = `workspace:${toLowerDrivePath(realWorkspace)}${path.sep}`;
		const lowerLinkScope = `workspace:${toLowerDrivePath(linkWorkspace).replace(/\\/g, "/")}/`;
		const unrelatedScope = `workspace:${unrelatedWorkspace}`;
		const ctx = { params: Promise.resolve({ id: "canon-1" }) };

		for (const variant of [linkScope, lowerRealScope, lowerLinkScope]) {
			const req = new Request("http://localhost/api/terminal/canon-1", {
				headers: { "x-piweb-terminal-scope": encodeURIComponent(variant) },
			});
			expect(await resolveTerminalRequestScope(req)).toBe(expectedScope);
			await expect(assertTerminalRequestScope(req, "canon-1")).resolves.toBeUndefined();
		}

		// SSE events stream subscribed with junction/lowercase scope receives live output, while unrelated scope does not
		const linkController = new AbortController();
		const otherController = new AbortController();
		const linkStreamRes = await getTerminalEvents(new Request(
			`http://localhost/api/terminal/events?${new URLSearchParams({ scope: lowerLinkScope })}`,
			{ signal: linkController.signal },
		));
		const otherStreamRes = await getTerminalEvents(new Request(
			`http://localhost/api/terminal/events?${new URLSearchParams({ scope: unrelatedScope })}`,
			{ signal: otherController.signal },
		));
		expect(linkStreamRes.status).toBe(200);
		expect(otherStreamRes.status).toBe(200);
		const linkReader = linkStreamRes.body!.getReader();
		const otherReader = otherStreamRes.body!.getReader();
		await linkReader.read(); // retry frame
		await otherReader.read(); // retry frame

		procs[0]!.emitData("CANONICAL_SSE_OK\r\n");

		// Attach & snapshot via junction scope
		const attachRes = await attachTerminalRoute(new Request("http://localhost/api/terminal/canon-1/attach", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(linkScope) },
			body: JSON.stringify({ attachmentId: "att-canon" }),
		}), ctx);
		expect(attachRes.status).toBe(200);

		const snapGetRes = await getTerminal(new Request("http://localhost/api/terminal/canon-1", {
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkScope) },
		}), ctx);
		expect(snapGetRes.status).toBe(200);

		const snapRouteRes = await snapshotTerminalRoute(new Request("http://localhost/api/terminal/canon-1/snapshot", {
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerRealScope) },
		}), ctx);
		expect(snapRouteRes.status).toBe(200);

		const inputRes = await inputTerminalRoute(new Request("http://localhost/api/terminal/canon-1/input", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkScope) },
			body: JSON.stringify({ attachmentId: "att-canon", data: "echo ok\r" }),
		}), ctx);
		expect(inputRes.status).toBe(200);

		const resizeRes = await resizeTerminalRoute(new Request("http://localhost/api/terminal/canon-1/resize", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(linkScope) },
			body: JSON.stringify({ attachmentId: "att-canon", cols: 100, rows: 30 }),
		}), ctx);
		expect(resizeRes.status).toBe(200);

		const hbRes = await heartbeatTerminalRoute(new Request("http://localhost/api/terminal/canon-1/heartbeat", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerRealScope) },
			body: JSON.stringify({ attachmentId: "att-canon" }),
		}), ctx);
		expect(hbRes.status).toBe(200);

		const intRes = await interruptTerminalRoute(new Request("http://localhost/api/terminal/canon-1/interrupt", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkScope) },
		}), ctx);
		expect(intRes.status).toBe(200);

		const patchRes = await renameTerminal(new Request("http://localhost/api/terminal/canon-1", {
			method: "PATCH",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(linkScope) },
			body: JSON.stringify({ title: "renamed" }),
		}), ctx);
		expect(patchRes.status).toBe(200);

		const detachRes = await detachTerminalRoute(new Request("http://localhost/api/terminal/canon-1/detach", {
			method: "POST",
			body: JSON.stringify({ attachmentId: "att-canon", scopeKey: lowerLinkScope }),
		}), ctx);
		expect(detachRes.status).toBe(200);

		// Verify live SSE stream received the output while unrelated SSE stream got nothing
		const chunk = await Promise.race([
			linkReader.read().then((r) => new TextDecoder().decode(r.value)),
			new Promise<string>((resolve) => setTimeout(() => resolve(""), 500)),
		]);
		expect(chunk).toContain("CANONICAL_SSE_OK");
		const unrelatedChunk = await Promise.race([
			otherReader.read().then((r) => new TextDecoder().decode(r.value)),
			new Promise<string>((resolve) => setTimeout(() => resolve("NONE"), 40)),
		]);
		expect(unrelatedChunk).toBe("NONE");
		linkController.abort();
		otherController.abort();
		await linkReader.cancel();
		await otherReader.cancel();

		// Unrelated workspace MUST strictly return 403 on every [id] route
		for (const call of [
			getTerminal(new Request("http://localhost/api/terminal/canon-1", { headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) } }), ctx),
			snapshotTerminalRoute(new Request("http://localhost/api/terminal/canon-1/snapshot", { headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) } }), ctx),
			attachTerminalRoute(new Request("http://localhost/api/terminal/canon-1/attach", { method: "POST", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) }, body: JSON.stringify({ attachmentId: "x" }) }), ctx),
			inputTerminalRoute(new Request("http://localhost/api/terminal/canon-1/input", { method: "POST", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) }, body: JSON.stringify({ attachmentId: "x", data: "ls" }) }), ctx),
			resizeTerminalRoute(new Request("http://localhost/api/terminal/canon-1/resize", { method: "POST", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) }, body: JSON.stringify({ attachmentId: "x", cols: 80, rows: 24 }) }), ctx),
			heartbeatTerminalRoute(new Request("http://localhost/api/terminal/canon-1/heartbeat", { method: "POST", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) }, body: JSON.stringify({ attachmentId: "x" }) }), ctx),
			interruptTerminalRoute(new Request("http://localhost/api/terminal/canon-1/interrupt", { method: "POST", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) } }), ctx),
			renameTerminal(new Request("http://localhost/api/terminal/canon-1", { method: "PATCH", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) }, body: JSON.stringify({ title: "x" }) }), ctx),
			detachTerminalRoute(new Request("http://localhost/api/terminal/canon-1/detach", { method: "POST", body: JSON.stringify({ attachmentId: "x", scopeKey: unrelatedScope }) }), ctx),
			deleteTerminal(new Request("http://localhost/api/terminal/canon-1", { method: "DELETE", headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedScope) } }), ctx),
		]) {
			expect((await call).status).toBe(403);
		}

		// Close via lowercase junction scope succeeds
		const closeRes = await deleteTerminal(new Request("http://localhost/api/terminal/canon-1", {
			method: "DELETE",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkScope) },
		}), ctx);
		expect(closeRes.status).toBe(200);
		expect((await closeRes.json()).data.closed).toBe(true);
	});

	it("canonicalizes real session paths across junction/drive casing and keeps cleanup/retry scoped", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		mountManager({ failKill: true });

		const lowerLinkSession = toLowerDrivePath(linkSessionFile).replace(/\\/g, "/");
		const listRes = await listTerminals(new Request(`http://localhost/api/terminal?${new URLSearchParams({ sessionPath: lowerLinkSession })}`));
		expect(listRes.status).toBe(200);
		const listBody = await listRes.json();
		const expectedSessionScope = canonicalizeTerminalScopeKey(realSessionFile);
		expect(listBody.data.scopeKey).toBe(expectedSessionScope);

		const createRes = await createTerminal(new Request("http://localhost/api/terminal", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "sess-term", sessionPath: lowerLinkSession, cwd: realWorkspace, cols: 80, rows: 24 }),
		}));
		expect(createRes.status).toBe(201);
		expect((await createRes.json()).data.terminal.sessionPath).toBe(expectedSessionScope);

		const ctx = { params: Promise.resolve({ id: "sess-term" }) };
		expect((await attachTerminalRoute(new Request("http://localhost/api/terminal/sess-term/attach", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(realSessionFile) },
			body: JSON.stringify({ attachmentId: "a1" }),
		}), ctx)).status).toBe(200);

		// Unrelated session is rejected with 403
		expect((await attachTerminalRoute(new Request("http://localhost/api/terminal/sess-term/attach", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedSessionFile) },
			body: JSON.stringify({ attachmentId: "a2" }),
		}), ctx)).status).toBe(403);

		// Close with failKill=true produces a cleanup failure, which retry honors via junction scope & blocks via unrelated scope
		expect((await deleteTerminal(new Request("http://localhost/api/terminal/sess-term", {
			method: "DELETE",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkSession) },
		}), ctx)).status).toBe(200);
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect((await retryCleanupRoute(new Request("http://localhost/api/terminal/cleanup/sess-term/retry", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(unrelatedSessionFile) },
		}), ctx)).status).toBe(403);

		const retryRes = await retryCleanupRoute(new Request("http://localhost/api/terminal/cleanup/sess-term/retry", {
			method: "POST",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(lowerLinkSession) },
		}), ctx);
		expect(retryRes.status).toBe(200);
		expect((await retryRes.json()).data.retried).toBe(true);
	});

	it("allows deleting a terminal whose workspace was deleted, preserves synthetic test scopes, and rejects traversal/escape/bad inputs with 400", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
		mountManager();

		// Create a subdirectory inside realWorkspace, open a terminal, then remove the subdirectory
		const deletedSub = path.join(realWorkspace, "ephemeral");
		await fs.mkdir(deletedSub, { recursive: true });
		const createRes = await createTerminal(new Request("http://localhost/api/terminal", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "ephemeral-1", sessionPath: "", cwd: deletedSub, cols: 80, rows: 24 }),
		}));
		expect(createRes.status).toBe(201);
		await fs.rmdir(deletedSub);

		// Deleting via linkWorkspace/ephemeral (even though deletedSub no longer exists) resolves ancestor junction -> realWorkspace/ephemeral
		const deletedViaLink = `workspace:${toLowerDrivePath(path.join(linkWorkspace, "ephemeral"))}`;
		const closeRes = await deleteTerminal(new Request("http://localhost/api/terminal/ephemeral-1", {
			method: "DELETE",
			headers: { "x-piweb-terminal-scope": encodeURIComponent(deletedViaLink) },
		}), { params: Promise.resolve({ id: "ephemeral-1" }) });
		expect(closeRes.status).toBe(200);

		// Synthetic test scopes remain usable
		for (const synthetic of ["workspace:/tmp/demo/", "/session-1", "/a.jsonl"]) {
			const req = new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: synthetic })}`);
			expect(await resolveTerminalRequestScope(req)).toBe(canonicalizeTerminalScopeKey(synthetic));
		}

		// Security boundary: traversal, NUL bytes, bad encoding, relative paths, non-dir workspace, and session junction escape fail with 400
		const outsideDir = path.join(root, "outside-sessions");
		await fs.mkdir(outsideDir, { recursive: true });
		await fs.writeFile(path.join(outsideDir, "outside.jsonl"), "");
		const escapeDirLink = path.join(agentDir, "sessions", "escape-dir");
		await fs.symlink(outsideDir, escapeDirLink, process.platform === "win32" ? "junction" : "dir");
		const escapeLink = path.join(escapeDirLink, "outside.jsonl");

		const badRequests = [
			new Request("http://localhost/api/terminal/events"),
			new Request("http://localhost/api/terminal/events", { headers: { "x-piweb-terminal-scope": "%E0%A4%A" } }),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${realWorkspace}\0evil` })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${realWorkspace}/../OtherWorkspace` })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${realWorkspace}/../missing` })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: "workspace:relative/nonexistent" })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${realSessionFile}` })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `${agentDir}/sessions/real-proj/../outside.jsonl` })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: "relative.jsonl" })}`),
			new Request(`http://localhost/api/terminal/events?${new URLSearchParams({ scope: escapeLink })}`),
		];
		for (const req of badRequests) {
			const res = await getTerminalEvents(req);
			expect(res.status, req.url).toBe(400);
		}

		// Strict workspace mode rejects existing unregistered directories with 400
		vi.stubEnv("PIWEB_FS_STRICT_WORKSPACES", "1");
		vi.stubEnv("PIWEB_FS_ALLOWED_ROOTS", realWorkspace);
		const strictBlocked = await getTerminalEvents(new Request(
			`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${unrelatedWorkspace}` })}`,
		));
		expect(strictBlocked.status).toBe(400);
		const strictAllowed = await getTerminalEvents(new Request(
			`http://localhost/api/terminal/events?${new URLSearchParams({ scope: `workspace:${linkWorkspace}` })}`,
			{ signal: AbortSignal.abort() },
		));
		expect(strictAllowed.status).toBe(200);
	});
});

describe("terminal-client canonical scopeKey alias tracking", () => {
	let esInstances: Array<{
		url: string;
		onopen: (() => void) | null;
		onmessage: ((evt: { data: string }) => void) | null;
		closed: boolean;
	}>;
	let sentHeaders: Array<{ url: string; method: string; scopeHeader: string | null; body: unknown }>;

	afterEach(() => {
		resetTerminalClientState();
		vi.unstubAllGlobals();
	});

	it("maps raw junction scope to server canonical scopeKey, migrates state & SSE stream, and sends canonical headers", async () => {
		resetTerminalClientState();
		esInstances = [];
		sentHeaders = [];

		const rawCwd = "d:\\LinkRoot\\proj\\";
		const rawScope = normalizeTerminalScopeKey("", rawCwd); // workspace:D:\LinkRoot\proj
		const serverScope = "workspace:D:\\RealRoot\\proj";

		const serverTerminal = {
			id: "t-canon-client",
			sessionPath: serverScope,
			title: "pwsh",
			shell: { path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", name: "powershell", args: [] },
			cwd: "D:\\RealRoot\\proj",
			cols: 80,
			rows: 24,
			state: "running" as const,
			exitCode: null,
			controllerId: "att-1",
		};

		vi.stubGlobal("window", { location: { hostname: "localhost" } });
		vi.stubGlobal(
			"EventSource",
			class {
				url: string;
				onopen: (() => void) | null = null;
				onmessage: ((evt: { data: string }) => void) | null = null;
				closed = false;
				constructor(url: string) {
					this.url = url;
					esInstances.push(this);
				}
				addEventListener() {}
				close() {
					this.closed = true;
				}
			},
		);

		let serverList = [serverTerminal];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const method = init?.method ?? "GET";
				const parsedBody = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
				sentHeaders.push({
					url,
					method,
					scopeHeader: headerValue(init?.headers, "X-PiWeb-Terminal-Scope"),
					body: parsedBody,
				});
				if (url.startsWith("/api/terminal?") && method === "GET") {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							success: true,
							data: {
								scopeKey: serverScope,
								support: { available: true },
								environment: { cwd: "D:\\RealRoot\\proj", maxCols: 500, maxRows: 200, maxInputBytes: 65536, scrollback: 1000 },
								shells: [serverTerminal.shell],
								defaultShell: serverTerminal.shell,
								terminals: serverList,
								cleanup: [],
							},
						}),
					};
				}
				if (url.endsWith("/attach") || url.endsWith("/snapshot")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { info: serverTerminal, screen: "", sequence: 0 } }),
					};
				}
				if (url.endsWith("/interrupt")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { terminal: serverTerminal } }),
					};
				}
				if (method === "PATCH") {
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { terminal: { ...serverTerminal, title: parsedBody.title } } }),
					};
				}
				if (method === "DELETE") {
					serverList = [];
					return {
						ok: true,
						status: 200,
						json: async () => ({ success: true, data: { closed: true } }),
					};
				}
				return { ok: true, status: 200, json: async () => ({ success: true, data: { ok: true } }) };
			}),
		);

		// Start retaining SSE stream and setting active id under raw junction scope BEFORE refresh returns
		const releaseRaw = retainTerminalStream(rawScope);
		setActiveTerminalId(rawScope, "t-canon-client");
		expect(esInstances).toHaveLength(1);

		await refreshTerminalState({ sessionPath: "", cwd: rawCwd, scopeKey: rawScope });

		const stateAfterRefresh = getTerminalClientState();
		// Old raw key is migrated into server canonical scopeKey
		expect(stateAfterRefresh.byScope[rawScope]).toBeUndefined();
		expect(stateAfterRefresh.activeIdByScope[rawScope]).toBeUndefined();
		expect(resolveClientScope(rawScope)).toBe(serverScope);
		expect(resolveClientScope("workspace:d:/LinkRoot/proj/")).toBe(serverScope);
		expect(terminalsForScope(stateAfterRefresh, rawScope)).toEqual([serverTerminal]);
		expect(terminalsForScope(stateAfterRefresh, "workspace:d:/LinkRoot/proj/")).toEqual([serverTerminal]);
		expect(activeTerminalIdForScope(stateAfterRefresh, rawScope)).toBe("t-canon-client");

		// Retaining with server canonical scope reuses the migrated stream instead of opening a duplicate EventSource
		const releaseCanonical = retainTerminalStream(serverScope);
		expect(esInstances).toHaveLength(1);

		// Migrated SSE stream accepts events emitted with server canonical sessionPath
		esInstances[0]!.onmessage?.({
			data: JSON.stringify({
				type: "terminal_state",
				terminalId: "t-canon-client",
				sessionPath: serverScope,
				info: { ...serverTerminal, title: "live-updated" },
			}),
		});
		expect(terminalsForScope(getTerminalClientState(), rawScope)[0]?.title).toBe("live-updated");

		// Foreign scope events on the stream remain ignored
		esInstances[0]!.onmessage?.({
			data: JSON.stringify({
				type: "terminal_state",
				terminalId: "t-canon-client",
				sessionPath: "workspace:D:\\OtherRoot",
				info: { ...serverTerminal, title: "hijacked" },
			}),
		});
		expect(terminalsForScope(getTerminalClientState(), rawScope)[0]?.title).toBe("live-updated");

		// Subsequent input / resize / heartbeat / attach / interrupt / rename / close send canonical scope header
		sentHeaders.length = 0;
		await attachTerminal("t-canon-client", "att-1");
		await writeTerminalInput("t-canon-client", "att-1", "pwd\r");
		await resizeTerminal("t-canon-client", "att-1", 120, 40);
		await heartbeatTerminal("t-canon-client", "att-1");
		await interruptTerminal(rawScope, "t-canon-client");
		await renameTerminalTab("t-canon-client", "renamed");
		detachTerminal("t-canon-client", "att-1", rawScope);
		await closeTerminalTab(rawScope, "t-canon-client");

		const scopedHeaders = sentHeaders.filter((item) => item.scopeHeader !== null);
		expect(scopedHeaders.length).toBeGreaterThanOrEqual(7);
		for (const call of scopedHeaders) {
			expect(decodeURIComponent(call.scopeHeader!), `${call.method} ${call.url}`).toBe(serverScope);
		}
		const detachCall = sentHeaders.find((item) => item.url.endsWith("/detach"));
		expect(detachCall?.body).toMatchObject({ scopeKey: serverScope });
		expect(terminalsForScope(getTerminalClientState(), rawScope)).toEqual([]);

		// Releasing one of two retainers keeps stream alive; releasing both closes it
		releaseRaw();
		expect(esInstances[0]!.closed).toBe(false);
		releaseCanonical();
		expect(esInstances[0]!.closed).toBe(true);

		// resetTerminalClientState clears alias mappings
		resetTerminalClientState();
		expect(resolveClientScope(rawScope)).toBe(rawScope);
	});

	it("registers alias from createTerminalTab when POST returns canonical sessionPath", async () => {
		resetTerminalClientState();
		const rawScope = "workspace:D:\\LinkOnly\\proj";
		const serverScope = "workspace:D:\\RealOnly\\proj";
		const createdTerminal = {
			id: "t-created",
			sessionPath: serverScope,
			title: "cmd",
			shell: { path: "C:\\Windows\\System32\\cmd.exe", name: "cmd", args: [] },
			cwd: "D:\\RealOnly\\proj",
			cols: 80,
			rows: 24,
			state: "running" as const,
			exitCode: null,
		};

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				status: 201,
				json: async () => ({ success: true, data: { terminal: createdTerminal } }),
			})),
		);

		await createTerminalTab({
			scopeKey: rawScope,
			sessionPath: "",
			cwd: "d:\\LinkOnly\\proj\\",
			cols: 80,
			rows: 24,
		});

		expect(resolveClientScope(rawScope)).toBe(serverScope);
		expect(terminalsForScope(getTerminalClientState(), rawScope)).toEqual([createdTerminal]);
		expect(activeTerminalIdForScope(getTerminalClientState(), rawScope)).toBe("t-created");
	});
});
