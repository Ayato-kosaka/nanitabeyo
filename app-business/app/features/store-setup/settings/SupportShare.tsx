import { SUPPORT_GRANT_MINUTES, type SupportGrantState } from "@shared/contracts/ops";
import { useState } from "react";
import { defineMessages, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatTime } from "../../../lib/time";
import { Button, Checkbox, ChipGroup, Notice, Section, showToast } from "../../../ui";
import { useSettingsQuery, useStoreSend } from "../api";
import { FormError, Loaded } from "../SettingsPage";

const messages = defineMessages({
	title: "運営への画面の共有",
	lead: "お問い合わせの際に、この店舗の設定と予約の状況を、なに食べよ運営が確認できるようにします。運営が設定や予約を変更することはできません。",
	time: "共有する時間",
	minutes: "{n}分",
	guests: "お客様の情報を含める",
	guestsHint: "氏名・電話番号・要望・店舗のメモを表示します。予約の内容に関するお問い合わせの場合に選択してください。",
	start: "共有を開始する",
	started: "画面の共有を開始しました",
	sharing: "運営に画面を共有しています",
	until: "{time}に自動で終了します。",
	by: "開始した担当者: {name}",
	withGuests: "お客様の情報を含めて共有しています。",
	withoutGuests: "お客様の氏名と電話番号は表示されません。",
	stop: "共有を終了する",
	stopped: "画面の共有を終了しました",
	record: "運営が確認した日時は、会社の「操作履歴」に記録されます。",
});
type Minutes = `${(typeof SUPPORT_GRANT_MINUTES)[number]}`;

/** 運営への画面の共有。開始も終了も店舗が行い、終了を忘れても時間で終わる */
export function SupportShare() {
	const { store } = useStore();
	const t = useT(messages);
	const state = useSettingsQuery<SupportGrantState>(store.id, "/support-grant", { refetchMs: 60_000 });
	const { send, isBusy } = useStoreSend(store.id);
	const [minutes, setMinutes] = useState<Minutes>("30");
	const [includesGuests, setIncludesGuests] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const act = async (method: "POST" | "DELETE", message: string, body?: object) => {
		setError(null);
		const result = await send(method, "/support-grant", body);
		if (result.ok) showToast({ message });
		else setError(result.error);
	};
	return (
		<Section title={t("title")} description={t("lead")}>
			<FormError text={error} />
			<Loaded query={state}>
				{({ grant }) =>
					grant ? (
						<Notice
							tone="warn"
							title={t("sharing")}
							action={
								<Button isBusy={isBusy} onClick={() => void act("DELETE", t("stopped"))}>
									{t("stop")}
								</Button>
							}>
							<p>{t("until", { time: formatTime(grant.expiresMs, store.timeZone, 24) })}</p>
							<p>{t(grant.includesGuests ? "withGuests" : "withoutGuests")}</p>
							{grant.grantedByName && <p>{t("by", { name: grant.grantedByName })}</p>}
						</Notice>
					) : (
						<div className="flex flex-col gap-4">
							<div className="flex flex-col gap-1.5">
								<p aria-hidden className="text-note font-semibold">
									{t("time")}
								</p>
								<ChipGroup
									label={t("time")}
									value={minutes}
									onChange={setMinutes}
									options={SUPPORT_GRANT_MINUTES.map((value) => ({
										value: `${value}` as Minutes,
										label: t("minutes", { n: value }),
									}))}
								/>
							</div>
							<Checkbox
								label={t("guests")}
								description={t("guestsHint")}
								checked={includesGuests}
								onChange={setIncludesGuests}
							/>
							<Button
								className="self-start"
								isBusy={isBusy}
								onClick={() => void act("POST", t("started"), { minutes: Number(minutes), includesGuests })}>
								{t("start")}
							</Button>
						</div>
					)
				}
			</Loaded>
			<p className="text-note text-ink-3">{t("record")}</p>
		</Section>
	);
}
