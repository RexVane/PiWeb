"use client";

import { IconCloseOutline14 } from "@/components/icons";
import { useI18n } from "@/i18n";
import { fileIconSrc } from "@/lib/file-icons";
import { fmtBytes } from "@/lib/format";

export interface UploadFileItem {
	name: string;
	path: string;
	size?: number;
}

export function ComposerFiles({ files, disabled, onRemove, onOpen }: {
	files: UploadFileItem[];
	disabled?: boolean;
	onRemove: (index: number) => void;
	onOpen?: (file: UploadFileItem) => void;
}) {
	const { t } = useI18n();
	return (
		<div className="pw-attachment-group" data-testid="composer-uploads">
			{files.map((file, index) => {
				const ext = /\.([a-z0-9]{1,10})$/i.exec(file.name)?.[1]?.toUpperCase();
				const info = [ext, file.size !== undefined ? fmtBytes(file.size) : null].filter(Boolean).join(" · ");
				return (
					<div key={file.path} className="pw-attachment-item">
						<button type="button" className="pw-file-card" disabled={!onOpen}
							title={onOpen ? `${file.path}\n${t.previewInViewer}` : file.path} onClick={() => onOpen?.(file)}>
							<span className="pw-file-symbol" aria-hidden="true" style={{ backgroundImage: `url("${fileIconSrc(file.name)}")` }} />
							<span className="min-w-0">
								<span className="block truncate">{file.name}</span>
								{info && <span className="pw-file-detail">{info}</span>}
							</span>
						</button>
						<button type="button" className="pw-attachment-remove" disabled={disabled}
							aria-label={`${t.delete} ${file.name}`} onClick={() => onRemove(index)}>
							<IconCloseOutline14 size={12} aria-hidden="true" />
						</button>
					</div>
				);
			})}
		</div>
	);
}
