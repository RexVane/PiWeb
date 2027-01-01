"use client";

import { IconGlobeOutline14, IconTerminalOutline16 } from "@/components/icons";
import { IconGitHubMark16 } from "@/components/icons-kettu";
import type { McpServerView } from "@/lib/contracts/marketplace-settings";
import { isGitHubMcp } from "@/lib/mcp-catalog";
import styles from "./Marketplace.module.css";

export function McpBrandIcon({ server }: { server: Pick<McpServerView, "name" | "url" | "transport"> }) {
	if (isGitHubMcp(server)) {
		return (
			<span className={styles.brandTile} aria-hidden="true">
				<IconGitHubMark16 size={20} />
			</span>
		);
	}
	const http = server.transport === "http";
	return (
		<span className={`${styles.iconTile} ${http ? styles.toneTeal : styles.toneBlue}`} aria-hidden="true">
			{http ? <IconGlobeOutline14 size={17} /> : <IconTerminalOutline16 size={17} />}
		</span>
	);
}
