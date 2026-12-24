import { defineMessages, useT } from "../../lib/i18n";
import { Button, Notice } from "../../ui";

const messages = defineMessages(
	{
		title: "ほかの人が、先にこの画面を直していました",
		body: "あなたの変更は、まだ保存していません。どちらにするかを選んでください。",
		takeTheirs: "新しい内容にする",
		keepMine: "自分の内容で保存する",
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
