import { createContext } from "react";
import type { BoardPanelProps } from "@/lib/contracts/kettu-refresh";

/** 由 AppShell 提供的看板上下文数据（避免多层 props 穿透 DrawerPanel） */
export type BoardExtraContextData = Pick<
	BoardPanelProps,
	"messages" | "tools" | "contextUsage" | "contextModel" | "contextSource" | "attentionDialogs" | "gitRefreshKey"
>;

export const BoardExtraContext = createContext<Partial<BoardExtraContextData>>({});
