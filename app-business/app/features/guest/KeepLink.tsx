import { Copy } from "lucide-react";
import { useRef } from "react";
import { useT } from "../../lib/i18n";
import { Button, Input, showToast } from "../../ui";
import { Block } from "./Block";
import { manageMessages } from "./manageMessages";

/** 確認ページの URL。会員登録が無いため、通知を受信できないと、この URL が予約を確認する唯一の方法になる */
export function KeepLink({ url }: { url: string }) {
	const t = useT(manageMessages);
	const field = useRef<HTMLInputElement>(null);
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(url);
			showToast({ message: t("copied") });
		} catch {
			// アプリ内のブラウザなど、コピーが許可されない環境。選択した状態にして、端末の操作でコピーできるようにする
			field.current?.focus();
			field.current?.select();
			showToast({ message: t("copyFailed"), tone: "failed" });
		}
	};
	return (
		<Block title={t("keepTitle")}>
			<p className="text-note text-ink-2">{t("keepLink")}</p>
			<div className="flex gap-2">
				<Input
					ref={field}
					readOnly
					aria-label={t("keepTitle")}
					value={url}
					onFocus={(event) => event.target.select()}
					className="min-w-0 flex-1"
				/>
				<Button icon={<Copy aria-hidden className="size-5" strokeWidth={1.75} />} onClick={() => void copy()}>
					{t("copyLink")}
				</Button>
			</div>
		</Block>
	);
}
