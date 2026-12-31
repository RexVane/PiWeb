"use client";

/** Self-contained inline SVG brand marks for the 28 built-in official MCP servers. */

export function McpBrandIcon({ id, size = 20 }: { id: string; size?: number }) {
	const common = { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true as const };

	switch (id) {
		case "github":
			return (
				<svg {...common} fill="currentColor">
					<path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.46-1.11-1.46-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.64-1.34-2.22-.25-4.56-1.11-4.56-4.95 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03a9.5 9.5 0 0 1 5 0c1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.85-2.34 4.7-4.57 4.94.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" />
				</svg>
			);
		case "chrome-devtools":
			return (
				<svg {...common} fill="none">
					<circle cx="12" cy="12" r="9" stroke="#4285F4" strokeWidth="2.2" />
					<path d="M12 7h8.2" stroke="#EA4335" strokeWidth="2.6" strokeLinecap="round" />
					<path d="M7.7 14.5 3.6 7.4" stroke="#34A853" strokeWidth="2.6" strokeLinecap="round" />
					<path d="M16.3 14.5 12.2 21.6" stroke="#FBBC05" strokeWidth="2.6" strokeLinecap="round" />
					<circle cx="12" cy="12" r="3.4" fill="#4285F4" />
				</svg>
			);
		case "context7":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M8 5H5v4c0 1.7-1 3-2 3 1 0 2 1.3 2 3v4h3" />
					<path d="M16 5h3v4c0 1.7 1 3 2 3-1 0-2 1.3-2 3v4h-3" />
					<path d="M10 9h4l-2.5 7" />
				</svg>
			);
		case "exa":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M12 3 4 19h16L12 3Z" />
					<path d="M8.5 12.5h7" />
					<path d="M12 3v16" />
				</svg>
			);
		case "playwright":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
					<path d="M4 6.5c3-.8 5.2-.8 8 0v8c-2 2.4-6 2.4-8 0v-8Z" />
					<path d="M12 8.5c3-.8 5.2-.8 8 0v7.5c-2 2.5-6 2.5-8 0" />
					<circle cx="7" cy="10.2" r="0.8" fill="currentColor" stroke="none" />
					<circle cx="16.5" cy="11.5" r="0.8" fill="currentColor" stroke="none" />
					<path d="M6.4 13.4c1 .8 2.2.8 3.2 0" />
					<path d="M14.8 14.8c1 .7 2.2.7 3.2 0" />
				</svg>
			);
		case "cloudflare":
		case "cloudflare-docs":
			return (
				<svg {...common} fill="currentColor">
					<path d="M17.7 17.5a3.3 3.3 0 0 0 .2-6.6 5.2 5.2 0 0 0-9.9-1.5A4.2 4.2 0 0 0 4 13.6a4 4 0 0 0 4 3.9h9.7Z" />
				</svg>
			);
		case "notion":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round">
					<rect x="4" y="4" width="16" height="16" rx="2.5" />
					<path d="M8.5 16.5v-9l7 9v-9" strokeLinecap="round" />
				</svg>
			);
		case "tavily":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<circle cx="10.5" cy="10.5" r="5.5" />
					<path d="m14.8 14.8 4.7 4.7" />
					<path d="M10.5 7.5v6M7.5 10.5h6" />
				</svg>
			);
		case "firecrawl":
			return (
				<svg {...common} fill="currentColor">
					<path d="M12.6 2.8c.5 3.1-1.3 5-2.8 6.8-.9 1.1-1.7 2.2-1.7 3.9a3.9 3.9 0 0 0 7.8 0c0-1.4-.6-2.8-1.6-3.9 2.4 1.3 4.2 3.8 4.2 6.6A6.5 6.5 0 0 1 5.5 16c0-4.2 2.9-7.1 5.1-9.6.8-.9 1.5-2 2-3.6Z" />
				</svg>
			);
		case "microsoft-learn":
			return (
				<svg {...common} fill="currentColor">
					<rect x="4" y="4" width="7.2" height="7.2" rx="1" fill="#F25022" />
					<rect x="12.8" y="4" width="7.2" height="7.2" rx="1" fill="#7FBA00" />
					<rect x="4" y="12.8" width="7.2" height="7.2" rx="1" fill="#00A4EF" />
					<rect x="12.8" y="12.8" width="7.2" height="7.2" rx="1" fill="#FFB900" />
				</svg>
			);
		case "huggingface":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
					<circle cx="12" cy="12" r="8.2" />
					<circle cx="9.2" cy="10.2" r="0.9" fill="currentColor" stroke="none" />
					<circle cx="14.8" cy="10.2" r="0.9" fill="currentColor" stroke="none" />
					<path d="M8.6 13.7c1.1 1.6 5.7 1.6 6.8 0" />
				</svg>
			);
		case "vercel":
			return (
				<svg {...common} fill="currentColor">
					<path d="M12 4.5 21 19.5H3L12 4.5Z" />
				</svg>
			);
		case "figma":
			return (
				<svg {...common} fill="none">
					<path d="M8.5 3h3.5v6H8.5a3 3 0 0 1 0-6Z" fill="#F24E1E" />
					<path d="M12 3h3.5a3 3 0 0 1 0 6H12V3Z" fill="#FF7262" />
					<path d="M12 9h3.5a3 3 0 0 1 0 6H12V9Z" fill="#1ABCFE" />
					<path d="M8.5 9H12v6H8.5a3 3 0 0 1 0-6Z" fill="#A259FF" />
					<path d="M8.5 15H12v3a3 3 0 1 1-3.5-3Z" fill="#0ACF83" />
				</svg>
			);
		case "cloudbase":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M17.5 16.5H7a4 4 0 0 1-.8-7.9A5.5 5.5 0 0 1 16.9 9a3.8 3.8 0 0 1 .6 7.5Z" />
					<path d="m10 13 2-2 2 2" />
				</svg>
			);
		case "supabase":
			return (
				<svg {...common} fill="currentColor">
					<path d="M13.2 2.7c.5-.6 1.5-.2 1.5.6V10h5.4c.8 0 1.3 1 .7 1.6L10.8 21.3c-.5.6-1.5.2-1.5-.6V14H3.9c-.8 0-1.3-1-.7-1.6l10-9.7Z" />
				</svg>
			);
		case "canva":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
					<circle cx="12" cy="12" r="8.5" opacity="0.3" />
					<path d="M15.8 9.2a4.6 4.6 0 1 0 0 5.6" />
				</svg>
			);
		case "linear":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
					<circle cx="12" cy="12" r="8.5" />
					<path d="M5.4 13.8 10.2 18.6M4.4 10.5 13.5 19.6M7.2 6.8 17.2 16.8" />
				</svg>
			);
		case "sentry":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M12.7 4.2a1 1 0 0 0-1.7 0l-7.2 12.6A1 1 0 0 0 4.7 18h3.1a5.5 5.5 0 0 1 5.5-5.5" />
					<path d="M11.6 18h8.1a1 1 0 0 0 .9-1.5L15.4 7.4" />
				</svg>
			);
		case "stripe":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
					<path d="M15.8 8.3c-.7-.8-2.2-1.3-3.8-1.3-2.2 0-3.7 1-3.7 2.5 0 3.1 7.6 1.7 7.6 5.2 0 1.6-1.5 2.7-4 2.7-1.9 0-3.4-.6-4.2-1.5" />
				</svg>
			);
		case "neon":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
					<path d="M6 19V5l9 10V5h3v14l-9-10v10H6Z" />
				</svg>
			);
		case "atlassian":
			return (
				<svg {...common} fill="currentColor">
					<path d="M8.7 11.4c-.3-.4-.9-.3-1.1.1L3.4 19a.7.7 0 0 0 .6 1h5.6c.3 0 .6-.2.7-.5.9-2.2.4-5.7-1.6-8.1Z" />
					<path d="M11.6 4.2a11.3 11.3 0 0 0-.6 10.6l2.3 4.7c.1.3.4.5.7.5h5.8a.7.7 0 0 0 .6-1L12.9 4.2c-.3-.5-1-.5-1.3 0Z" />
				</svg>
			);
		case "gitlab":
			return (
				<svg {...common} fill="currentColor">
					<path d="m12 20.5 3.6-11H8.4L12 20.5Zm0 0L8.4 9.5H3.3L12 20.5Zm0 0 3.6-11h5.1L12 20.5ZM3.3 9.5l1.6-5a.4.4 0 0 1 .8 0L8.4 9.5H3.3Zm17.4 0-1.6-5a.4.4 0 0 0-.8 0L15.6 9.5h5.1Z" />
				</svg>
			);
		case "firebase":
			return (
				<svg {...common} fill="currentColor">
					<path d="M6 17.5 8 4.4c.1-.5.8-.6 1-.1l2.2 4.2 3.3-3.4c.4-.4 1-.2 1.1.3L18 17.5 12 21l-6-3.5Z" />
				</svg>
			);
		case "miro":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
					<path d="M5 19V9l3.5 10V7l4.5 12V5l5.5 14" />
				</svg>
			);
		case "clerk":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
					<path d="M16.5 7.5a6.5 6.5 0 1 0 0 9" />
					<circle cx="12.5" cy="12" r="2.2" fill="currentColor" stroke="none" />
				</svg>
			);
		case "sequential-thinking":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
					<circle cx="6" cy="6" r="2.2" />
					<circle cx="18" cy="12" r="2.2" />
					<circle cx="6" cy="18" r="2.2" />
					<path d="M8.1 6.9 15.9 11.1M15.9 12.9 8.1 17.1" />
				</svg>
			);
		case "filesystem":
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
					<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9Z" />
				</svg>
			);
		default:
			return (
				<svg {...common} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
					<path d="M12 22v-5" />
					<path d="M9 8V2" />
					<path d="M15 8V2" />
					<path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
				</svg>
			);
	}
}
