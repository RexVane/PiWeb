import type { AgentToolResult, InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { resolveModelPath, resolveWorkspacePath } from "./path-security";
import { redactSecrets } from "./secret-redaction";
import { getTerminalManager, type TerminalManager, withTerminalEnter } from "./terminal-manager";
import type { TerminalInfo } from "./terminal-types";
import type { WebEvent } from "./types";

type TerminalActivity = Omit<Extract<WebEvent, { type: "terminal_activity" }>, "type" | "ts">;

interface TerminalExtensionOptions {
	scopeKey: string;
	cwd: string;
	onActivity: (activity: TerminalActivity) => void;
}

const terminalId = Type.String({ minLength: 1, description: "ID returned by terminal_run or terminal_list" });
const lines = Type.Optional(Type.Integer({ minimum: 1, default: 200 }));
const readOnly = { readOnlyHint: true };

// The cold tool catalog can describe these without starting a session or a PTY.
export const PI_TERMINAL_TOOLS = {
	run: {
		name: "terminal_run",
		label: "Run in terminal",
		description: "Start a command in a visible terminal and return its ID immediately. Supply terminalId to reuse a shell. name and cwd apply to new terminals.",
		parameters: Type.Object({
			command: Type.String({ minLength: 1 }),
			name: Type.Optional(Type.String()),
			terminalId: Type.Optional(terminalId),
			cwd: Type.Optional(Type.String({ description: "Working directory relative to this session, or an absolute path" })),
		}),
	},
	wait: {
		name: "terminal_wait",
		label: "Wait for terminal",
		description: "Wait for input, shell exit, or three seconds of quiet and return recent output. Quiet does not imply completion.",
		annotations: readOnly,
		parameters: Type.Object({ terminalId, lines, timeoutMs: Type.Optional(Type.Integer({ minimum: 0, default: 20_000 })) }),
	},
	read: {
		name: "terminal_read",
		label: "Read terminal",
		description: "Read the latest lines of the visible terminal screen without sending input.",
		annotations: readOnly,
		parameters: Type.Object({ terminalId, lines }),
	},
	input: {
		name: "terminal_input",
		label: "Send terminal input",
		description: "Send non-secret input to a terminal. Appends Enter by default. Leave passwords and PINs to the user.",
		parameters: Type.Object({ terminalId, data: Type.String(), enter: Type.Optional(Type.Boolean({ default: true })) }),
	},
	stop: {
		name: "terminal_stop",
		label: "Stop terminal command",
		description: "Send Ctrl+C and keep the shell open. Set close to true to close the tab and terminate the shell.",
		parameters: Type.Object({ terminalId, close: Type.Optional(Type.Boolean({ default: false })) }),
	},
	list: {
		name: "terminal_list",
		label: "List terminals",
		description: "List this session's visible terminals, their status and detected local URLs.",
		annotations: readOnly,
		parameters: Type.Object({}),
	},
};

const guidance = [
	"Use the built-in bash or powershell tool for ordinary one-shot commands.",
	"Use terminal_run for dev servers, watchers, long builds and interactive commands so the user can see them live.",
	"Read or wait for the terminal before sending input. Respect active user typing.",
	"Never guess or type passwords, passphrases or PINs. Ask the user to enter them directly in the terminal.",
].join("\n");

function status(info: TerminalInfo) {
	return {
		terminalId: info.id,
		title: info.title,
		shell: info.shell.name,
		cwd: info.cwd,
		state: info.state,
		exitCode: info.exitCode,
		launchedBy: info.launchedBy,
		lastCommand: info.lastCommand,
		urls: info.urls?.map(({ url }) => redactSecrets(url)),
		waitingForInput: info.waitingForInput,
	};
}

function result(details: Record<string, unknown>, output?: string): AgentToolResult<Record<string, unknown>> {
	const text = JSON.stringify(details) + (output ? "\n" + redactSecrets(output) : "");
	return { content: [{ type: "text", text }], details, isError: details.ok === false || details.closed === false };
}

function observeActivity(manager: TerminalManager, { scopeKey, onActivity }: TerminalExtensionOptions) {
	// Seed on session start/reload so reconnecting to a running server doesn't open it again.
	// An agent can also run a command in a user-opened tab without changing its launcher.
	const usedByAgent = (info: TerminalInfo) => info.launchedBy?.kind === "agent" || info.lastCommand !== undefined;
	const seen = new Map(manager.list(scopeKey).filter(usedByAgent).map((info) => [info.id, info]));
	return manager.subscribe((_seq, event) => {
		if (event.type !== "terminal_state" && event.type !== "terminal_closed") return;
		const { terminalId } = event;
		const previous = seen.get(terminalId);
		const notify = (action: TerminalActivity["action"], url?: string) => onActivity({ terminalId, scopeKey, action, url });
		if (event.type === "terminal_closed") {
			seen.delete(terminalId);
			if (previous?.state === "running") notify("exited");
			return;
		}
		if (!usedByAgent(event.info)) return;
		const info = event.info;
		seen.set(terminalId, info);
		if (!previous) notify("opened");
		for (const item of info.urls ?? []) {
			if (!previous?.urls?.some(({ url }) => url === item.url)) notify("url_detected", item.url);
		}
		if (info.waitingForInput && !previous?.waitingForInput) notify("waiting_input");
		if (info.state === "exited" && previous?.state !== "exited") notify("exited");
	}, undefined, scopeKey).unsubscribe;
}

export function createPiTerminalExtension(options: TerminalExtensionOptions) {
	const { scopeKey, cwd } = options;
	return {
		name: "piweb-terminal",
		factory(api) {
			const manager = getTerminalManager();
			let unsubscribe: (() => void) | undefined;
			api.on("session_start", () => { unsubscribe ??= observeActivity(manager, options); });
			api.on("session_shutdown", () => { unsubscribe?.(); unsubscribe = undefined; });
			api.on("before_agent_start", (event) => ({ systemPrompt: event.systemPrompt + "\n\n" + guidance }));

			api.registerTool({
				...PI_TERMINAL_TOOLS.run,
				async execute(_call, args, signal, _update, ctx) {
					signal?.throwIfAborted();
					if (!args.command.trim()) throw new Error("Missing terminal command");
					if (args.terminalId !== undefined) {
						manager.assertScope(args.terminalId, scopeKey);
						return result({ terminalId: args.terminalId, ...manager.writeFromAgent(args.terminalId, args.command, { command: true }) });
					}
					const realCwd = await resolveWorkspacePath(args.cwd ? resolveModelPath(args.cwd, cwd) : cwd);
					signal?.throwIfAborted();
					const model = ctx.model;
					const info = manager.create({
						sessionPath: scopeKey, cwd: realCwd, cols: 120, rows: 30, title: args.name, initialCommand: args.command,
						launchedBy: { kind: "agent", label: model?.name || "Pi", provider: model?.provider, modelId: model?.id },
					});
					return result(status(info));
				},
			});
			api.registerTool({
				...PI_TERMINAL_TOOLS.wait,
				async execute(_call, { terminalId, lines, timeoutMs }, signal) {
					manager.assertScope(terminalId, scopeKey);
					const { reason, info, output } = await manager.waitForTerminal(terminalId, { lines, timeoutMs, signal });
					return result({ ...status(info), reason }, output);
				},
			});
			api.registerTool({
				...PI_TERMINAL_TOOLS.read,
				async execute(_call, { terminalId, lines }) {
					manager.assertScope(terminalId, scopeKey);
					const { info, output } = await manager.readPlainOutput(terminalId, lines);
					return result(status(info), output);
				},
			});
			api.registerTool({
				...PI_TERMINAL_TOOLS.input,
				async execute(_call, { terminalId, data, enter = true }, signal) {
					signal?.throwIfAborted();
					manager.assertScope(terminalId, scopeKey);
					return result({ terminalId, ...manager.writeFromAgent(terminalId, enter ? withTerminalEnter(data) : data) });
				},
			});
			api.registerTool({
				...PI_TERMINAL_TOOLS.stop,
				async execute(_call, { terminalId, close = false }, signal) {
					signal?.throwIfAborted();
					manager.assertScope(terminalId, scopeKey);
					if (close) return result({ terminalId, closed: manager.close(terminalId) });
					return result(status(manager.interrupt(terminalId)));
				},
			});
			api.registerTool({
				...PI_TERMINAL_TOOLS.list,
				async execute() {
					return result({ terminals: manager.list(scopeKey).map(status) });
				},
			});
		},
	} satisfies InlineExtension;
}
