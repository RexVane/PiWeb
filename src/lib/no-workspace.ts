/**
 * 「不在文件夹中工作」占位标识（前后端共用，纯字符串无 Node 依赖）。
 * 选此模式时，前端把该标识传给 /api/agent/new、/api/models/defaults、/api/agent/resources，
 * 服务端将其解析为独立的受管空目录（~/.pi/agent/scratch），不会污染任何项目目录，
 * 也不会把 scratch 目录加入侧栏工作区列表。
 */
export const NO_WORKSPACE_CWD = "__no_workspace__";

export function isNoWorkspaceSentinel(cwd: string | null | undefined): boolean {
	return cwd === NO_WORKSPACE_CWD;
}
