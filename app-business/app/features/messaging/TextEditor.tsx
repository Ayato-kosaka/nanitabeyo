import type { MessageSettings, SaveTemplateInput, TestMessageResult } from "@shared/contracts/messaging";
import {
	checkText,
	defaultText,
	PLACEHOLDERS,
	placeholdersFor,
	renderMessage,
	tokenOf,
	type MessageLanguage,
	type TextProblem,
} from "@shared/domain/messaging";
import { useMemo, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useToday } from "../../offline";
import { Badge, Button, ConfirmDialog, Field, Input, SaveBar, showToast, Textarea } from "../../ui";
import { useSend } from "../guests/request";
import { messagingMessages } from "./messages";
import { sampleVars } from "./sample";
import type { EditableKind } from "./TextsTab";

/** 1 つの文を直す所。右（スマホでは下）に、お客様に届く形をいつも出す */
export function TextEditor({
	kind,
	language,
	settings,
}: {
	kind: EditableKind;
	language: MessageLanguage;
	settings: MessageSettings;
}) {
	const t = useT(messagingMessages);
	const { store } = useStore();
	const today = useToday();
	const { send, isBusy } = useSend("messages");
	const custom = settings.templates.find((row) => row.kind === kind && row.language === language);
	const standard = useMemo(() => defaultText(kind, language), [kind, language]);
	const saved = { subject: custom?.subject ?? standard.subject ?? "", body: custom?.body ?? standard.body };
	const [draft, setDraft] = useState(saved);
	const [isTried, setIsTried] = useState(false);
	const [testTo, setTestTo] = useState("");
	const [isResetting, setIsResetting] = useState(false);
	const bodyRef = useRef<HTMLTextAreaElement>(null);
	const isDirty = draft.subject !== saved.subject || draft.body !== saved.body;
	const problems = checkText(kind, draft);
	const wordOf = (problem: TextProblem): string => {
		switch (problem.code) {
			case "empty":
				return t(problem.field === "subject" ? "emptySubject" : "emptyBody");
			case "too_long":
				return t("tooLong", { max: problem.max });
			case "missing":
				return t("missing", { name: PLACEHOLDERS[problem.placeholder] });
			case "unknown":
				return t("unknown", { name: problem.name });
		}
	};
	// 打っている途中の «空» は、保存を押すまで赤くしない
	const shown = problems.filter((problem) => isTried || problem.code !== "empty");
	const isOfSubject = (problem: TextProblem) =>
		("field" in problem && problem.field === "subject") ||
		(problem.code === "unknown" && !draft.body.includes(`{${problem.name}}`));
	const errorOf = (isSubject: boolean) =>
		shown
			.filter((problem) => isOfSubject(problem) === isSubject)
			.map(wordOf)
			.join(" / ") || null;

	const vars = useMemo(
		() => sampleVars(kind, language, settings, { timeZone: store.timeZone, today }),
		[kind, language, settings, store.timeZone, today],
	);
	const preview = renderMessage({ kind, language }, vars, draft);
	const path = `/messages/templates/${kind}/email/${language}`;
	const input: SaveTemplateInput = draft;

	const save = async () => {
		setIsTried(true);
		if (problems.length > 0) return;
		const sent = await send("PUT", path, input);
		if (sent.ok) {
			setIsTried(false);
			showToast({ message: t("saved") });
		}
	};
	const reset = async () => {
		const sent = await send("DELETE", path);
		setIsResetting(false);
		if (!sent.ok) return;
		setDraft({ subject: standard.subject ?? "", body: standard.body });
		showToast({ message: t("resetDone") });
	};
	const test = async () => {
		setIsTried(true);
		if (problems.length > 0) return;
		// 空欄なら、ログイン中の本人へ送る
		const to = testTo.trim();
		const sent = await send<TestMessageResult>(
			"POST",
			"/messages/test",
			{ kind, language, ...input, ...(to ? { to } : {}) },
			{ isReadOnly: true },
		);
		if (sent.ok) showToast({ message: t(sent.data.isPractice ? "testedPractice" : "tested", { to: sent.data.to }) });
	};
	const insert = (token: string) => {
		const area = bodyRef.current;
		// 欄を触っていなければ最後に入れる
		const at = area && document.activeElement === area ? area.selectionStart : draft.body.length;
		setDraft({ ...draft, body: draft.body.slice(0, at) + token + draft.body.slice(at) });
	};
	return (
		<div className="grid gap-x-6 gap-y-6 xl:grid-cols-2">
			<div className="flex flex-col gap-5">
				<Field label={t("subject")} error={errorOf(true)}>
					<Input
						value={draft.subject}
						lang={language}
						onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
					/>
				</Field>
				<Field label={t("body")} error={errorOf(false)} aside={custom && <Badge>{t("edited")}</Badge>}>
					<Textarea
						ref={bodyRef}
						rows={10}
						lang={language}
						value={draft.body}
						onChange={(event) => setDraft({ ...draft, body: event.target.value })}
					/>
				</Field>
				<div role="group" aria-label={t("insert")} className="flex flex-col gap-2">
					<p className="text-body font-semibold">{t("insert")}</p>
					<div className="flex flex-wrap gap-2">
						{placeholdersFor(kind).map((key) => (
							<Button
								key={key}
								className="px-3"
								// 欄から外れると、入れる場所を忘れる
								onPointerDown={(event) => event.preventDefault()}
								onClick={() => insert(tokenOf(key))}>
								{PLACEHOLDERS[key]}
							</Button>
						))}
					</div>
					<p className="text-note text-ink-3">{t("insertHint")}</p>
				</div>
			</div>
			<div className="flex flex-col gap-3">
				<h3 className="text-body font-semibold">{t("preview")}</h3>
				<div
					lang={language}
					className="flex flex-col gap-3 rounded-m border border-line bg-surface-2 p-4 [overflow-wrap:anywhere]">
					{preview.subject && <p className="border-b border-line-strong pb-3 text-body font-bold">{preview.subject}</p>}
					<p className="text-body whitespace-pre-line">{preview.body}</p>
				</div>
				<Field label={t("testTo")} hint={t("testToHint")}>
					<Input type="email" autoComplete="off" value={testTo} onChange={(event) => setTestTo(event.target.value)} />
				</Field>
				<div className="flex flex-wrap gap-2">
					<Button isBusy={isBusy} onClick={() => void test()}>
						{t("test")}
					</Button>
					{custom && (
						<Button variant="quiet" onClick={() => setIsResetting(true)}>
							{t("reset")}
						</Button>
					)}
				</div>
			</div>
			<SaveBar
				isDirty={isDirty}
				isSaving={isBusy}
				errorCount={isTried ? problems.length : 0}
				onSave={() => void save()}
				onDiscard={() => {
					setDraft(saved);
					setIsTried(false);
				}}
			/>
			<ConfirmDialog
				isOpen={isResetting}
				onClose={() => setIsResetting(false)}
				onConfirm={() => void reset()}
				isBusy={isBusy}
				title={t("resetTitle")}
				body={t("resetBody")}
				confirmLabel={t("reset")}
			/>
		</div>
	);
}
