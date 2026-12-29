export function IconArtifacts({ size = 16 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
			<path d="M5 4V3.4c0-.9.7-1.6 1.6-1.6h9.8c1 0 1.8.8 1.8 1.8v9.7c0 1-.8 1.8-1.8 1.8H16" />
			<rect x="1.8" y="5.1" width="13.1" height="13.1" rx="2.6" />
			<path d="m8.35 8 3.3 1.9v3.55l-3.3 1.85-3.3-1.85V9.9l3.3-1.9Zm0 3.75 3.25-1.85m-3.25 1.85L5.1 9.9m3.25 1.85v3.4" strokeWidth="1.2" />
		</svg>
	);
}
