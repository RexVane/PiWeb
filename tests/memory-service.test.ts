import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { MEMORY_CONFIG_DEFAULTS, type MemoryUndoRecord } from "../src/lib/contracts/memory";
import {
	buildMemoryPromptIndex, containsSecretLikeContent, forgetMemory, getMemoryConfig, listMemories, normalizeWorkspaceCwd,
	readMemory, rememberMemory, undoMemory, updateMemory, updateMemoryConfig,
} from "../src/lib/memory-service";
import { BoundaryError } from "../src/lib/path-boundary";
import { recycleGeneratedFixture } from "./fixtures/system-trash";

const draft = { layer: "global", title: "Build choice", description: "Prefer production mode", body: "# Details\nUse the launch script." } as const;
let root: string;
let cwd: string;
let store: string;

beforeAll(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "piweb-memory-")));
	cwd = path.join(root, "Sample-Workspace");
});

beforeEach(async () => {
	const agent = await fs.mkdtemp(path.join(root, "agent-"));
	vi.stubEnv("PI_CODING_AGENT_DIR", agent);
	store = path.join(agent, "piweb-memories");
});

afterAll(async () => {
	vi.unstubAllEnvs();
	await recycleGeneratedFixture(root);
});

async function history(): Promise<MemoryUndoRecord[]> {
	return JSON.parse(await fs.readFile(path.join(store, "undo-history.json"), "utf8"));
}

describe("PiWeb memory storage", () => {
	it("loads defaults without creating a store and merges concurrent config patches", async () => {
		expect(await listMemories({ cwd })).toEqual({ config: MEMORY_CONFIG_DEFAULTS, currentCwd: cwd, storageRoot: store, global: [], projects: [] });
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });
		await Promise.all([updateMemoryConfig({ enabled: false }), updateMemoryConfig({ writeMode: "confirm" })]);
		const config = { enabled: false, writeMode: "confirm", maxEntriesPerLayer: 50 };
		expect(await getMemoryConfig()).toEqual(config);
		expect(JSON.parse(await fs.readFile(path.join(store, "config.json"), "utf8"))).toEqual(config);
		for (const maxEntriesPerLayer of [0, -1, 1.5, NaN]) {
			await expect(updateMemoryConfig({ maxEntriesPerLayer })).rejects.toThrow(BoundaryError);
		}
		expect(await getMemoryConfig()).toEqual(config);
	});

	it("round-trips YAML and Markdown under one stable workspace key, including Windows case and separators", async () => {
		const rootPath = path.parse(cwd).root;
		expect(normalizeWorkspaceCwd(rootPath)).toBe(rootPath);
		const input = {
			layer: "project" as const, cwd: cwd + path.sep.repeat(2), title: 'Build: "CLI" #2', description: "true: #测试",
			body: "# Header\r\n---\n\n  code\n", updatedBy: "pi" as const,
		};
		const { entry } = await rememberMemory(input);
		expect(entry).toMatchObject({ ...input, id: "build-cli-2", cwd });
		const alias = process.platform === "win32" ? cwd.toUpperCase().replaceAll("\\", "/") : `${cwd}/./`;
		expect(await readMemory({ layer: "project", cwd: alias, id: entry.id })).toEqual({ ...entry, cwd: path.resolve(alias) });
		expect(await readMemory({ layer: "global", id: entry.id })).toBeNull();
		const canonical = process.platform === "win32" ? cwd.toLowerCase().replaceAll("\\", "/") : cwd;
		const key = `sample-workspace-${createHash("sha256").update(canonical).digest("hex").slice(0, 8)}`;
		const directory = path.join(store, "projects", key);
		const meta = JSON.parse(await fs.readFile(path.join(directory, "meta.json"), "utf8"));
		expect(meta).toEqual({ cwd, name: "Sample-Workspace", updatedAt: expect.any(String) });
		const file = await fs.readFile(path.join(directory, `${entry.id}.md`), "utf8");
		expect(file.startsWith("---\n")).toBe(true);
		expect(file.endsWith(`\n---\n${entry.body}`)).toBe(true);
		const { cwd: _cwd, layer: _layer, body: _body, ...header } = entry;
		expect(parse(file.slice(4, file.indexOf("\n---\n")))).toEqual(header);
		expect((await rememberMemory({ ...input, cwd: alias })).entry.id).toBe("build-cli-2-2");
		expect((await listMemories({ cwd })).projects).toHaveLength(1);
	});

	it("serializes duplicate creates, bounds IDs and never loses a history record", async () => {
		const created = await Promise.all(Array.from({ length: 4 }, () => rememberMemory(draft)));
		expect(created.map(({ entry }) => entry.id).sort()).toEqual(["build-choice", "build-choice-2", "build-choice-3", "build-choice-4"]);
		const long = { ...draft, title: "A".repeat(100) };
		expect((await rememberMemory(long)).entry.id).toBe("a".repeat(64));
		expect((await rememberMemory(long)).entry.id).toBe(`${"a".repeat(62)}-2`);
		expect((await rememberMemory({ ...draft, title: "编码习惯" })).entry.id).toMatch(/^m-[a-f0-9]{8}$/);
		expect(await history()).toHaveLength(7);
		expect((await fs.readdir(path.join(store, "global"))).every((name) => name.endsWith(".md"))).toBe(true);
	});

	it("sorts current workspace first, searches all indexed fields and keeps the prompt scoped and body-free", async () => {
		expect(await buildMemoryPromptIndex(cwd)).toContain("read_memory");
		await rememberMemory({ ...draft, layer: "project", cwd, title: "Current note" });
		await rememberMemory({ ...draft, layer: "project", cwd: path.join(root, "other"), title: "Private elsewhere" });
		await rememberMemory(draft);
		await rememberMemory({ ...draft, title: "UI preferences", description: "Spacing", body: "Use density markers" });
		const listed = await listMemories({ cwd });
		expect(listed.projects.map((group) => group.name)).toEqual(["Sample-Workspace", "other"]);
		expect(listed.global.map((entry) => entry.updatedAt)).toEqual(listed.global.map((entry) => entry.updatedAt).sort().reverse());
		for (const query of ["UI-PREFERENCES", "UI preferences", "spacing", "DENSITY"]) {
			const found = await listMemories({ cwd, query });
			expect(found.global.map((entry) => entry.id)).toEqual(["ui-preferences"]);
			expect(found.projects).toEqual([]);
		}
		expect((await listMemories({ query: "sample-workspace" })).projects.map((group) => group.cwd)).toEqual([cwd]);
		const prompt = await buildMemoryPromptIndex(cwd);
		expect(prompt).toMatch(/^<piweb-memory>[\s\S]*<\/piweb-memory>$/);
		expect(prompt).toMatch(/仅供参考.*AGENTS\.md.*先读代码.*不要保存密钥/);
		expect(prompt).toContain("[current-note] Current note: Prefer production mode");
		expect(prompt).toContain("[build-choice] Build choice: Prefer production mode");
		expect(prompt).not.toMatch(/Private elsewhere|launch script|density markers/);
		await updateMemoryConfig({ enabled: false });
		expect(await buildMemoryPromptIndex(cwd)).toBe("");
	});

	it("rejects traversal and invalid IDs on all target operations", async () => {
		for (const id of ["", "..", "../note", "a\\b", "/root", "x.md", "_note", "-note", "ID", "x".repeat(65)]) {
			const target = { layer: "project" as const, cwd, id };
			await expect(readMemory(target)).rejects.toThrow(BoundaryError);
			await expect(updateMemory({ ...target, body: "changed" })).rejects.toThrow(BoundaryError);
			await expect(forgetMemory(target)).rejects.toThrow(BoundaryError);
		}
		await expect(fs.stat(store)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("rejects secret-like strings before saving content or undo history", async () => {
		const { entry } = await rememberMemory(draft);
		const samples = ["sk-", "ghp_", "gho_", "github_pat_", "Bearer "].map((prefix) => prefix + "x".repeat(32));
		samples.push("AKIA" + "Y".repeat(16), "-----BEGIN RSA PRIVATE KEY-----", "-----BEGIN PRIVATE KEY-----");
		for (const sample of samples) {
			expect(containsSecretLikeContent(sample)).toBe(true);
			for (const field of ["title", "description", "body"]) {
				await expect(rememberMemory({ ...draft, [field]: sample })).rejects.toThrow(BoundaryError);
			}
		}
		await expect(updateMemory({ layer: entry.layer, id: entry.id, description: samples[0] })).rejects.toThrow(/密钥/);
		expect(await readMemory(entry)).toEqual(entry);
		expect(await history()).toHaveLength(1);
	});

	it("limits only creates, even when undo restores a previously removed entry over capacity", async () => {
		await updateMemoryConfig({ maxEntriesPerLayer: 1 });
		const { entry } = await rememberMemory(draft);
		await expect(rememberMemory(draft)).rejects.toThrow(BoundaryError);
		await rememberMemory({ ...draft, layer: "project", cwd });
		const forgotten = await forgetMemory(entry);
		expect(forgotten.removed).toEqual(entry);
		expect(await readMemory(entry)).toBeNull();
		await rememberMemory({ ...draft, title: "Another" });
		expect(await undoMemory(forgotten.undoToken)).toMatchObject({ undone: true, op: "forget", entry });
		expect((await listMemories()).global).toHaveLength(2);
		expect((await updateMemory({ layer: entry.layer, id: entry.id, body: "Changed" })).entry.body).toBe("Changed");
	});

	it("persists undo snapshots across reloads and blocks stale or repeated undo", async () => {
		const created = await rememberMemory({ ...draft, layer: "project", cwd, updatedBy: "pi" });
		const changed = await updateMemory({ layer: "project", cwd, id: created.entry.id, title: "New name" });
		expect(changed.entry).toMatchObject({ id: created.entry.id, title: "New name", createdAt: created.entry.createdAt, updatedBy: "user" });
		await expect(undoMemory(created.undoToken)).rejects.toThrow(BoundaryError);
		expect((await history()).at(-1)).toMatchObject({ token: changed.undoToken, op: "update", before: created.entry, after: changed.entry });
		vi.resetModules();
		const reloaded = await import("../src/lib/memory-service");
		expect(await reloaded.undoMemory(changed.undoToken)).toMatchObject({ undone: true, op: "update", entry: created.entry });
		await expect(undoMemory(changed.undoToken)).rejects.toThrow(BoundaryError);
		expect(await undoMemory(created.undoToken)).toEqual({
			undone: true, op: "remember", layer: "project", id: created.entry.id, title: created.entry.title, entry: null,
		});
		expect((await listMemories({ cwd })).projects).toEqual([]);
		expect((await history()).every((record) => record.undone)).toBe(true);
	});

	it("retains the latest 100 changes only", async () => {
		const { entry, undoToken } = await rememberMemory(draft);
		for (let index = 0; index < 100; index++) await updateMemory({ layer: entry.layer, id: entry.id, body: `Revision ${index}` });
		const records = await history();
		expect(records).toHaveLength(100);
		expect(records.at(-1)?.after?.body).toBe("Revision 99");
		await expect(undoMemory(undoToken)).rejects.toThrow(BoundaryError);
	});
});
