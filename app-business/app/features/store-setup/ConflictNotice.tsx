import { defineMessages, useT } from "../../lib/i18n";
import { Button, Notice } from "../../ui";

const messages = defineMessages(
	{
		title: "ほかの方が、先にこの内容を変更しました",
		body: "入力した内容はまだ保存されていません。残す内容を選択してください。",
		takeTheirs: "最新の内容を読み込む",
		keepMine: "入力した内容で保存する",
	},
	{ title: "Someone else saved this screen first", takeTheirs: "Load theirs", keepMine: "Save mine" },
);

/** 2 人が同じ設定を直したとき。どちらを残すかは人が決める */
export function ConflictNotice({ onTakeTheirs, onKeepMine }: { onTakeTheirs: () => void; onKeepMine: () => void }) {
	const t = useT(messages);
	return (
		<div role="alert" className="pb-5">
			<Notice tone="warn" title={t("title")}>
				<p>{t("body")}</p>
				<div className="flex flex-wrap gap-2 pt-2">
					<Button onClick={onTakeTheirs}>{t("takeTheirs")}</Button>
					<Button onClick={onKeepMine}>{t("keepMine")}</Button>
				</div>
			</Notice>
		</div>
	);
}
