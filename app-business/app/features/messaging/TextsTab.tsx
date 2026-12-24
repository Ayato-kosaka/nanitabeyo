import type { MessageSettings } from "@shared/contracts/messaging";
import {
	EDITABLE_KINDS,
	MESSAGE_CHANNELS,
	MESSAGE_LANGUAGES,
	type MessageChannel,
	type MessageLanguage,
} from "@shared/domain/messaging";
import { useNavigate, useSearchParams } from "react-router";
import { cx } from "../../lib/cx";
import { useT } from "../../lib/i18n";
import { ChipGroup, Field, Select } from "../../ui";
import { languageMessages, messageKindMessages, messagingMessages, whenMessages } from "./messages";
import { TextEditor } from "./TextEditor";

export type EditableKind = (typeof EDITABLE_KINDS)[number];

/** 知らせの種類 → 送り方 → 言葉 と選んで、1 つの文を直す。選んだものは URL に残る */
export function TextsTab({ settings }: { settings: MessageSettings }) {
	const t = useT(messagingMessages);
	const kindName = useT(messageKindMessages);
	const languageName = useT(languageMessages);
	const when = useT(whenMessages);
	const [params] = useSearchParams();
	const navigate = useNavigate();
	const kind = EDITABLE_KINDS.find((name) => name === params.get("kind")) ?? EDITABLE_KINDS[0];
	const channel = MESSAGE_CHANNELS.find((name) => name === params.get("by")) ?? "email";
	const language = MESSAGE_LANGUAGES.find((name) => name === params.get("lang")) ?? "ja";
	// 直しかけの文があると、道が変わるところで SaveBar が止める。setParams ではなく道を変える
	const select = (next: { kind?: EditableKind; by?: MessageChannel; lang?: MessageLanguage }) =>
		void navigate(`?${new URLSearchParams({ kind, by: channel, lang: language, ...next })}`, { replace: true });
	const isEdited = (name: EditableKind) => settings.templates.some((row) => row.kind === name);
	return (
		<div className="grid gap-x-8 gap-y-5 lg:grid-cols-[216px_minmax(0,1fr)]">
			<nav aria-label={t("kinds")} className="max-lg:hidden">
				<ul className="flex flex-col">
					{EDITABLE_KINDS.map((name) => (
						<li key={name}>
							<button
								type="button"
								aria-current={name === kind || undefined}
								onClick={() => select({ kind: name })}
								className={cx(
									"flex min-h-tap w-full items-center rounded-m px-3 text-left text-body",
									name === kind ? "bg-surface-2 font-bold" : "text-ink-2 hover-fine:bg-surface-2",
								)}>
								<span className="flex-1">{kindName(name)}</span>
								{isEdited(name) && <span className="text-sub text-ink-3">{t("edited")}</span>}
							</button>
						</li>
					))}
				</ul>
			</nav>
			<Field label={t("kinds")} className="lg:hidden">
				<Select
					value={kind}
					onChange={(next) => select({ kind: next })}
					options={EDITABLE_KINDS.map((value) => ({
						value,
						label: isEdited(value) ? `${kindName(value)}（${t("edited")}）` : kindName(value),
					}))}
				/>
			</Field>
			<div className="flex min-w-0 flex-col gap-5">
				<div className="flex flex-col gap-1">
					<h2 className="text-section font-bold max-lg:hidden">{kindName(kind)}</h2>
					<p className="text-body text-ink-2">{when(kind)}</p>
				</div>
				<div className="flex flex-wrap items-end gap-x-8 gap-y-4">
					<div className="flex flex-col gap-1.5">
						<p className="text-body font-semibold">{t("channel")}</p>
						<ChipGroup
							label={t("channel")}
							value={channel}
							onChange={(by) => select({ by })}
							options={MESSAGE_CHANNELS.map((value) => ({ value, label: t(value) }))}
						/>
					</div>
					<Field label={t("language")} className="w-60 max-md:w-full">
						<Select
							value={language}
							onChange={(lang) => select({ lang })}
							options={MESSAGE_LANGUAGES.map((value) => ({ value, label: languageName(value) }))}
						/>
					</Field>
					<p className="w-full max-w-[45em] text-note text-ink-3">{t("deliveryHint")}</p>
				</div>
				<TextEditor
					key={`${kind}:${channel}:${language}`}
					kind={kind}
					channel={channel}
					language={language}
					settings={settings}
				/>
			</div>
		</div>
	);
}
