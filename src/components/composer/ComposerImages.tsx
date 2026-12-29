"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { ImageViewer } from "@/components/ImageViewer";
import { IconCloseOutline14 } from "@/components/icons";
import { useI18n } from "@/i18n";
import type { ImageAttachment } from "@/lib/types";

/** 同格式的图片常有相同的 base64 前缀。用附件对象保持预览和焦点的身份。 */
const imageKeys = new WeakMap<ImageAttachment, number>();
let nextImageKey = 0;
function keyOf(image: ImageAttachment) {
	if (!imageKeys.has(image)) imageKeys.set(image, ++nextImageKey);
	return imageKeys.get(image);
}

export function ComposerImages({ images, disabled, onRemove }: {
	images: ImageAttachment[];
	disabled?: boolean;
	onRemove: (index: number) => void;
}) {
	const { t } = useI18n();
	const [preview, setPreview] = useState<number | null>(null);
	const remove = (index: number) => {
		onRemove(index);
		// 预览中移除当前图片后接着看下一张，删到末尾则看上一张。
		setPreview((current) => current === null || images.length <= 1 ? null : Math.min(current, images.length - 2));
	};

	return (
		<>
			<div className="pw-attachment-group" data-testid="composer-images">
				{images.map((image, index) => (
					<div className="pw-attachment-item" key={keyOf(image)}>
						<button type="button" className="pw-image-thumb" title={t.imagePreview} aria-label={t.imagePreview}
							aria-haspopup="dialog" onClick={() => setPreview(index)}>
							<img src={`data:${image.mimeType};base64,${image.data}`} alt="" className="object-contain" draggable={false} />
						</button>
						<button type="button" className="pw-attachment-remove" disabled={disabled}
							aria-label={`${t.delete} ${index + 1}`} onClick={() => remove(index)}>
							<IconCloseOutline14 size={12} aria-hidden="true" />
						</button>
					</div>
				))}
			</div>
			{preview !== null && images[preview] && createPortal(
				<ImageViewer images={images} index={preview} disabled={disabled} onIndex={setPreview} onRemove={remove} onClose={() => setPreview(null)} />,
				document.body,
			)}
		</>
	);
}
