/** Shared types and scope normalization for the right-drawer interactive PTY terminal. */

export interface TerminalShell {
	path: string;
	name: string;
	args: string[];
}

export type TerminalLifecycle = "starting" | "running" | "exited" | "failed";

export interface TerminalWindowsPty {
	backend: "conpty" | "winpty";
	buildNumber?: number;
}

export interface TerminalLauncher {
	kind: "user" | "agent";
	label?: string;
	provider?: string;
	modelId?: string;
}

export interface TerminalDetectedUrl {
	url: string;
	display: string;
	detectedAt: number;
}

export type TerminalPlacement = "side" | "bottom" | "floating";
export const TERMINAL_PLACEMENT_STORAGE_KEY = "piweb.terminalPlacement.v1";
export const TERMINAL_DEFAULT_SHELL_STORAGE_KEY = "piweb.terminalDefaultShell.v1";

export interface TerminalInfo {
	id: string;
	sessionPath: string;
	title: string;
	shell: TerminalShell;
	cwd: string;
	cols: number;
	rows: number;
	state: TerminalLifecycle;
	exitCode: number | null;
	error?: string;
	/** Attachment currently owning keyboard input and resize. */
	controllerId?: string;
	/** Backing shell PID, start timestamp, and live foreground command name. */
	pid?: number;
	processName?: string;
	startedAt?: number;
	/** Host Windows PTY backend metadata so browser xterm matches server reflow semantics. */
	windowsPty?: TerminalWindowsPty;
	/** Who started this terminal (manual user click vs Pi agent visible-terminal tool). */
	launchedBy?: TerminalLauncher;
	/** Local HTTP(S) URLs auto-detected from terminal output (up to 3 most recent). */
	urls?: TerminalDetectedUrl[];
	/** Latest command launched by an agent into this terminal (summary for header/board). */
	lastCommand?: string;
	/** True when output appears to be waiting for interactive user input (e.g. password prompt). */
	waitingForInput?: boolean;
}

/** 同名终端在终端条和右栏总览中始终使用相同的序号。 */
export function terminalTabLabel(terminals: readonly TerminalInfo[], index: number, fallback: string): string {
	const title = terminals[index]!.title.trim() || fallback;
	const repeated = terminals.some((term, i) => i !== index && (term.title.trim() || fallback) === title);
	return repeated ? `${title} · ${index + 1}` : title;
}

export interface TerminalEnvironment {
	cwd: string;
	maxCols: number;
	maxRows: number;
	maxInputBytes: number;
	scrollback: number;
}

export interface TerminalSnapshot {
	info: TerminalInfo;
	screen: string;
	sequence: number;
}

export interface TerminalSupport {
	available: boolean;
	reason?: string;
}

export interface TerminalCleanupFailure {
	id: string;
	sessionPath: string;
	message: string;
}

export type TerminalBusEvent =
	| {
		type: "terminal_output";
		terminalId: string;
		sessionPath: string;
		sequence: number;
		data: string;
		busSeq?: number;
	}
	| {
		type: "terminal_state";
		terminalId: string;
		sessionPath: string;
		info: TerminalInfo;
		busSeq?: number;
	}
	| {
		type: "terminal_closed";
		terminalId: string;
		sessionPath: string;
		busSeq?: number;
	}
	| {
		type: "terminal_cleanup_failed";
		terminalId: string;
		sessionPath: string;
		message: string;
		busSeq?: number;
	};

/** Canonicalize terminal owner scope: active session path, or workspace fallback in Hero view. */
export function normalizeTerminalScopeKey(sessionPath?: string | null, cwd?: string | null): string {
	const cleanSession = typeof sessionPath === "string" ? sessionPath.trim() : "";
	if (cleanSession) return cleanSession;
	const cleanCwd = typeof cwd === "string" ? cwd.trim() : "";
	return cleanCwd ? `workspace:${cleanCwd}` : "";
}
