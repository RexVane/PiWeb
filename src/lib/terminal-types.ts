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
