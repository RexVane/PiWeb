/**
 * 会话岛边框流光动画控制器：沿按钮圆角矩形周长构造恒定线速度的顺时针轨迹，
 * 通过合成层 Web Animations 驱动实心头部光珠与多枚渐变拖尾光珠（占周长 30%），
 * 在按钮由方图标展开/收起为胶囊时自动按边段比例重映射进度，无跳跃无卡顿。
 */

export const GLOW_SPEED_PX_PER_SECOND = 48;
export const GLOW_MIN_DURATION_MS = 3600;
export const GLOW_MAX_DURATION_MS = 6750;
export const GLOW_ARC_SHARE = 0.3;
export const GLOW_MIN_ARC_LENGTH_PX = 30;

const GLOW_HEAD_SHARE = 0.2;
const GLOW_MIN_HEAD_PX = 6;
const GLOW_MAX_HEAD_PX = 12;
const GLOW_TAIL_MIN_RADIUS_RATIO = 0.92;
const GLOW_TAIL_OPPOSITE_CLEARANCE_PX = 4;
const GLOW_TAIL_LAG_RADIUS_RATIO = 0.72;
const GLOW_TAIL_STEP_RATIO = 0.82;
const GLOW_TAIL_FINAL_MERGE_RATIO = 0.35;
const GLOW_TAIL_DECAY_SPAN = 0.92;
const GLOW_TAIL_DECAY_EXPONENT = 1.5;
const GLOW_TAIL_DECAY_SCALE = 0.92;
const GLOW_TAIL_OPACITY_FIT_STEPS = 8;
const GLOW_TAIL_MIN_OPACITY = 0.02;
const CORNER_SEGMENTS = 3;
const RESIZE_EPSILON_PX = 0.05;
const FADE_FALLBACK_EXTRA_MS = 50;

export interface GlowBeadClasses {
	readonly head: string | undefined;
	readonly tail: string | undefined;
}

export interface GlowBeadSpec {
	readonly kind: "head" | "tail";
	readonly lag: number;
	readonly diameter: number;
	readonly opacity: number;
}

export interface GlowTrack {
	readonly width: number;
	readonly height: number;
	readonly radius: number;
	readonly top: number;
	readonly side: number;
	readonly arc: number;
	readonly perimeter: number;
	readonly duration: number;
	readonly keyframes: Keyframe[];
}

export interface BorderGlowController {
	setActive(active: boolean, immediate: boolean): void;
	dispose(): void;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function wrapDistance(distance: number, perimeter: number): number {
	return ((distance % perimeter) + perimeter) % perimeter;
}

/** 计算绘制顺序的光珠规格：由尾至头的渐变拖尾光珠 + 顶层实心头部光珠。 */
export function glowBeadSpecs(perimeter: number, minSide: number): readonly GlowBeadSpec[] {
	const totalLength = Math.max(GLOW_MIN_ARC_LENGTH_PX, perimeter * GLOW_ARC_SHARE);
	const headDiameter = clamp(totalLength * GLOW_HEAD_SHARE, GLOW_MIN_HEAD_PX, GLOW_MAX_HEAD_PX);
	const minTailRadius = headDiameter * GLOW_TAIL_MIN_RADIUS_RATIO;
	const maxTailRadius = Math.max(minTailRadius, minSide - GLOW_TAIL_OPPOSITE_CLEARANCE_PX);
	const tailSpan = Math.max(1, totalLength - headDiameter);

	let previous = { lag: headDiameter, radius: minTailRadius, target: 1, opacity: 1 };
	const tails = [previous];

	const makeTail = (beadLag: number, beadRadius: number): typeof previous => {
		const t = clamp((beadLag - headDiameter) / tailSpan, 0, 1);
		const target = (1 - t * GLOW_TAIL_DECAY_SPAN) ** GLOW_TAIL_DECAY_EXPONENT * GLOW_TAIL_DECAY_SCALE;
		return { lag: beadLag, radius: beadRadius, target, opacity: target };
	};

	let lag = headDiameter + minTailRadius * GLOW_TAIL_STEP_RATIO;
	while (true) {
		const radius = Math.min(maxTailRadius, Math.max(minTailRadius, lag * GLOW_TAIL_LAG_RADIUS_RATIO));
		if (lag + radius >= totalLength - 0.5) {
			const finalRadius = clamp(
				totalLength * (GLOW_TAIL_LAG_RADIUS_RATIO / (1 + GLOW_TAIL_LAG_RADIUS_RATIO)),
				minTailRadius,
				maxTailRadius,
			);
			const finalLag = totalLength - finalRadius;
			const cap = makeTail(finalLag, finalRadius);
			if (finalLag - previous.lag > finalRadius * GLOW_TAIL_FINAL_MERGE_RATIO) {
				tails.push(cap);
			} else {
				previous.lag = cap.lag;
				previous.radius = cap.radius;
				previous.target = cap.target;
				previous.opacity = cap.opacity;
			}
			break;
		}
		previous = makeTail(lag, radius);
		tails.push(previous);
		lag += radius * GLOW_TAIL_STEP_RATIO;
	}

	const backToFront = [...tails].reverse();
	for (let iter = 0; iter < GLOW_TAIL_OPACITY_FIT_STEPS; iter += 1) {
		for (let index = 1; index < tails.length; index += 1) {
			const bead = tails[index]!;
			let alpha = 0;
			for (const other of backToFront) {
				const weight = Math.max(0, 1 - Math.abs(bead.lag - other.lag) / other.radius);
				if (weight > 0) alpha += other.opacity * weight * (1 - alpha);
			}
			if (alpha > 0) {
				bead.opacity = clamp(bead.opacity * (bead.target / alpha), GLOW_TAIL_MIN_OPACITY, 1);
			}
		}
	}

	const specs: GlowBeadSpec[] = backToFront.map((bead) => ({
		kind: "tail",
		lag: bead.lag,
		diameter: bead.radius * 2,
		opacity: bead.opacity,
	}));
	specs.push({
		kind: "head",
		lag: headDiameter / 2,
		diameter: headDiameter,
		opacity: 1,
	});
	return specs;
}

/** 根据边框尺寸和圆角生成顺时针圆角矩形关键帧轨迹。 */
export function buildGlowTrack(width: number, height: number, radius: number): GlowTrack | null {
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
	const r = Number.isFinite(radius) ? clamp(radius, 0, Math.min(width, height) / 2) : 0;
	const top = Math.max(0, width - 2 * r);
	const side = Math.max(0, height - 2 * r);
	const arc = (Math.PI / 2) * r;
	const perimeter = 2 * top + 2 * side + 4 * arc;
	if (perimeter <= 0) return null;

	const keyframes: Keyframe[] = [];
	let distance = 0;

	const push = (x: number, y: number, at: number): void => {
		keyframes.push({
			offset: at / perimeter,
			transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`,
		});
	};

	const pushArc = (cx: number, cy: number, startAngle: number, endAngle: number, isFinal = false): void => {
		if (arc === 0) return;
		const limit = isFinal ? CORNER_SEGMENTS - 1 : CORNER_SEGMENTS;
		for (let step = 1; step <= limit; step += 1) {
			const fraction = step / CORNER_SEGMENTS;
			const angle = startAngle + (endAngle - startAngle) * fraction;
			push(cx + r * Math.cos(angle), cy + r * Math.sin(angle), distance + arc * fraction);
		}
		distance += arc;
	};

	push(r, 0, 0);
	if (top > 0) {
		distance += top;
		push(width - r, 0, distance);
	}
	pushArc(width - r, r, -Math.PI / 2, 0);
	if (side > 0) {
		distance += side;
		push(width, height - r, distance);
	}
	pushArc(width - r, height - r, 0, Math.PI / 2);
	if (top > 0) {
		distance += top;
		push(r, height, distance);
	}
	pushArc(r, height - r, Math.PI / 2, Math.PI);
	if (side > 0) {
		distance += side;
		if (arc > 0) push(0, r, distance);
	}
	pushArc(r, r, Math.PI, Math.PI * 1.5, true);
	keyframes.push({
		offset: 1,
		transform: `translate3d(${r.toFixed(2)}px, 0.00px, 0)`,
	});

	return {
		width,
		height,
		radius: r,
		top,
		side,
		arc,
		perimeter,
		duration: clamp((perimeter / GLOW_SPEED_PX_PER_SECOND) * 1000, GLOW_MIN_DURATION_MS, GLOW_MAX_DURATION_MS),
		keyframes,
	};
}

/** 尺寸变化时，按 8 段（4 直线边 + 4 圆角弧）保持归一化位置重映射周长距离。 */
export function remapGlowDistance(previous: GlowTrack, distance: number, next: GlowTrack): number {
	const s = wrapDistance(distance, previous.perimeter);

	if (previous.top > 0 && s < previous.top) {
		return (s / previous.top) * next.top;
	}
	let base = previous.top;
	if (previous.arc > 0 && s < base + previous.arc) {
		return next.top + ((s - base) / previous.arc) * next.arc;
	}
	base += previous.arc;
	if (previous.side > 0 && s < base + previous.side) {
		return next.top + next.arc + ((s - base) / previous.side) * next.side;
	}
	base += previous.side;
	if (previous.arc > 0 && s < base + previous.arc) {
		return next.top + next.arc + next.side + ((s - base) / previous.arc) * next.arc;
	}
	base += previous.arc;
	if (previous.top > 0 && s < base + previous.top) {
		return next.top + 2 * next.arc + next.side + ((s - base) / previous.top) * next.top;
	}
	base += previous.top;
	if (previous.arc > 0 && s < base + previous.arc) {
		return 2 * next.top + 2 * next.arc + next.side + ((s - base) / previous.arc) * next.arc;
	}
	base += previous.arc;
	if (previous.side > 0 && s < base + previous.side) {
		return 2 * next.top + 3 * next.arc + next.side + ((s - base) / previous.side) * next.side;
	}
	base += previous.side;
	const fraction = previous.arc > 0 ? (s - base) / previous.arc : 0;
	return 2 * next.top + 3 * next.arc + 2 * next.side + fraction * next.arc;
}

function readTransitionDurationMs(element: HTMLElement): number {
	const match = /^\s*([0-9]*\.?[0-9]+)\s*(m?s)/.exec(getComputedStyle(element).transitionDuration);
	if (!match) return 0;
	const value = Number(match[1]);
	return match[2] === "ms" ? value : value * 1000;
}

function applyBeadSpec(element: HTMLSpanElement, spec: GlowBeadSpec, classes: GlowBeadClasses): void {
	element.className = (spec.kind === "head" ? classes.head : classes.tail) ?? "";
	const radius = spec.diameter / 2;
	element.style.width = `${spec.diameter.toFixed(2)}px`;
	element.style.margin = `${(-radius).toFixed(2)}px`;
	element.style.opacity = spec.opacity === 1 ? "" : spec.opacity.toFixed(3);
}

/** 创建边框流光控制器：空闲时不保留任何光珠 DOM、动画或观察器。 */
export function createBorderGlowController(
	glow: HTMLElement,
	track: HTMLElement,
	beadClasses: GlowBeadClasses,
): BorderGlowController {
	let entries: Array<{ readonly element: HTMLSpanElement; readonly animation: Animation }> = [];
	let currentTrack: GlowTrack | null = null;
	let currentHeadLag = 0;
	let observer: ResizeObserver | null = null;
	let active = false;
	let clearFadeWait: (() => void) | null = null;
	let clearVisibility: (() => void) | null = null;

	const clearPendingFade = (): void => {
		clearFadeWait?.();
		clearFadeWait = null;
	};

	const detachVisibility = (): void => {
		clearVisibility?.();
		clearVisibility = null;
	};

	const syncPlayback = (): void => {
		const doc = track.ownerDocument;
		const shouldRun = active && !doc.hidden;
		for (const entry of entries) {
			if (shouldRun) entry.animation.play();
			else entry.animation.pause();
		}
	};

	const attachVisibility = (): void => {
		if (clearVisibility !== null) return;
		const doc = track.ownerDocument;
		const onVisibility = (): void => {
			syncPlayback();
		};
		doc.addEventListener("visibilitychange", onVisibility);
		clearVisibility = () => doc.removeEventListener("visibilitychange", onVisibility);
	};

	const cancel = (): void => {
		clearPendingFade();
		detachVisibility();
		for (const entry of entries) {
			entry.animation.cancel();
			entry.element.remove();
		}
		entries = [];
		observer?.disconnect();
		observer = null;
		track.removeAttribute("data-active");
		currentTrack = null;
		currentHeadLag = 0;
	};

	const sync = (): void => {
		const rect = glow.getBoundingClientRect();
		const radius = parseFloat(getComputedStyle(glow).borderTopLeftRadius) || 0;
		const next = buildGlowTrack(rect.width, rect.height, radius);
		if (!next) return;
		if (
			currentTrack !== null
			&& Math.abs(next.width - currentTrack.width) < RESIZE_EPSILON_PX
			&& Math.abs(next.height - currentTrack.height) < RESIZE_EPSILON_PX
			&& Math.abs(next.radius - currentTrack.radius) < RESIZE_EPSILON_PX
		) {
			return;
		}
		const specs = glowBeadSpecs(next.perimeter, Math.min(next.width, next.height));
		let tipDistance = 0;
		const headEntry = entries[entries.length - 1];
		if (!headEntry || currentTrack === null) {
			if (typeof track.animate !== "function") return;
			track.setAttribute("data-active", "");
		} else {
			const rawTime = typeof headEntry.animation.currentTime === "number" ? headEntry.animation.currentTime : 0;
			const oldHeadCenter = ((rawTime % currentTrack.duration) / currentTrack.duration) * currentTrack.perimeter;
			const oldTip = wrapDistance(oldHeadCenter + currentHeadLag, currentTrack.perimeter);
			tipDistance = remapGlowDistance(currentTrack, oldTip, next);
		}
		for (const removed of entries.splice(specs.length)) {
			removed.animation.cancel();
			removed.element.remove();
		}
		const doc = track.ownerDocument;
		for (let index = 0; index < specs.length; index += 1) {
			const spec = specs[index]!;
			const beadTime = (wrapDistance(tipDistance - spec.lag, next.perimeter) / next.perimeter) * next.duration;
			const existing = entries[index];
			if (existing) {
				applyBeadSpec(existing.element, spec, beadClasses);
				const effect = existing.animation.effect as KeyframeEffect | null;
				if (effect && typeof effect.setKeyframes === "function") {
					effect.setKeyframes(next.keyframes);
					effect.updateTiming({ duration: next.duration });
				}
				existing.animation.currentTime = beadTime;
			} else {
				const element = doc.createElement("span");
				applyBeadSpec(element, spec, beadClasses);
				track.append(element);
				if (typeof element.animate !== "function") {
					element.remove();
					cancel();
					return;
				}
				const animation = element.animate(next.keyframes, {
					duration: next.duration,
					iterations: Infinity,
					easing: "linear",
				});
				animation.currentTime = beadTime;
				if (!active || doc.hidden) animation.pause();
				entries.push({ element, animation });
			}
			currentHeadLag = spec.lag;
		}
		currentTrack = next;
	};

	return {
		setActive(nextActive: boolean, immediate: boolean): void {
			active = nextActive;
			clearPendingFade();
			if (nextActive) {
				attachVisibility();
				syncPlayback();
				sync();
				if (observer === null && typeof ResizeObserver === "function") {
					observer = new ResizeObserver(() => {
						sync();
					});
					observer.observe(glow);
				}
				return;
			}
			if (entries.length === 0) {
				cancel();
				return;
			}
			const fadeMs = immediate ? 0 : readTransitionDurationMs(glow);
			if (fadeMs <= 0 || getComputedStyle(glow).opacity === "0") {
				cancel();
				return;
			}
			for (const entry of entries) entry.animation.pause();
			const onTransitionEnd = (event: TransitionEvent): void => {
				if (event.target === glow && event.propertyName === "opacity" && !active) cancel();
			};
			const timer = setTimeout(() => {
				if (!active) cancel();
			}, fadeMs + FADE_FALLBACK_EXTRA_MS);
			glow.addEventListener("transitionend", onTransitionEnd);
			clearFadeWait = (): void => {
				glow.removeEventListener("transitionend", onTransitionEnd);
				clearTimeout(timer);
			};
		},
		dispose(): void {
			active = false;
			cancel();
		},
	};
}
