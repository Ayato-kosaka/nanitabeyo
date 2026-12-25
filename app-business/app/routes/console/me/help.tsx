import { useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import type { SupportThread, SupportThreadDetail } from "@shared/contracts/alerts";
import { usePeopleQuery } from "../../../features/org/api";
import { LineDown } from "../../../features/org/LineDown";
import { useWhen } from "../../../features/org/when";
import { AskSheet } from "../../../features/support/AskSheet";
import { Messages } from "../../../features/support/Messages";
import { faqMessages, supportMessages } from "../../../features/support/messages";
import { ReplyForm } from "../../../features/support/ReplyForm";
import { isApiError } from "../../../lib/api";
import { useT } from "../../../lib/i18n";
import { useSession } from "../../../lib/session";
import { useMe } from "../../../lib/store";
import { AccountFrame } from "../../../shell/AccountFrame";
import {
	Badge,
	Button,
	EmptyState,
	ErrorState,
	LinkButton,
	List,
	ListRow,
	Page,
	Section,
	SkeletonRows,
} from "../../../ui";

const PATH = "/v1/business/me/support-threads";
const QUESTIONS = ["offline", "login", "pin", "stopWeb", "retired", "lost"] as const;
const useMyWhen = () => useWhen(Intl.DateTimeFormat().resolvedOptions().timeZone);

export default function HelpScreen() {
	const [params, setParams] = useSearchParams();
	const threadId = params.get("thread");
	return (
		<AccountFrame hasNav>
			{threadId ? <Thread id={threadId} /> : <Help onOpen={(id) => setParams({ thread: id })} />}
		</AccountFrame>
	);
}

function Help({ onOpen }: { onOpen: (id: string) => void }) {
	const t = useT(supportMessages);
	const faq = useT(faqMessages);
	const session = useSession();
	const me = useMe();
	const [isAsking, setIsAsking] = useState(false);
	// 店舗の画面から開いたときに、どの画面で困ったのかを添える（道だけ。検索の文字や ID の付く部分は送らない）
	const from = (useLocation().state as { from?: string } | null)?.from ?? null;
	// 共用端末には返信を受け取る本人がいない。質問だけを出す
	const canAsk = session.status === "signed_in" && session.via !== "device" && (me.data?.organizations.length ?? 0) > 0;
	return (
		<Page
			title={t("title")}
			lead={t("lead")}
			width="form"
			actions={
				canAsk && (
					<Button variant="primary" onClick={() => setIsAsking(true)}>
						{t("ask")}
					</Button>
				)
			}>
			<LineDown />
			{canAsk && <Threads />}
			<Section title={t("faq")}>
				<div className="divide-y divide-line border-y border-line">
					{QUESTIONS.map((key) => (
						<details key={key} className="group">
							<summary className="flex min-h-14 cursor-pointer items-center justify-between gap-3 py-2 text-body font-semibold">
								{faq(key)}
								<span aria-hidden className="text-ink-3 group-open:rotate-90">
									›
								</span>
							</summary>
							<p className="max-w-read pb-4 text-body text-ink-2">{faq(`${key}A`)}</p>
						</details>
					))}
				</div>
			</Section>
			{isAsking && <AskSheet from={from} onClose={() => setIsAsking(false)} onSent={onOpen} />}
		</Page>
	);
}

const TONE = { open: "neutral", waiting: "warn", closed: "ok" } as const;

function Threads() {
	const t = useT(supportMessages);
	const when = useMyWhen();
	const threads = usePeopleQuery<SupportThread[]>(PATH);
	return (
		<Section title={t("threads")} description={t("threadsHint")}>
			{threads.isPending ? (
				<SkeletonRows count={2} />
			) : !threads.data ? (
				<ErrorState error={threads.error} onRetry={() => void threads.refetch()} />
			) : threads.data.length === 0 ? (
				<p className="text-body text-ink-3">{t("none")}</p>
			) : (
				<List label={t("threads")}>
					{threads.data.map((thread) => (
						<ListRow
							key={thread.id}
							to={`/app/help?thread=${thread.id}`}
							title={
								<span className="flex flex-wrap items-center gap-2">
									{thread.subject}
									<Badge tone={TONE[thread.status]}>{t(thread.status)}</Badge>
								</span>
							}
							description={[
								when.dateTime(thread.lastMessageAt),
								thread.storeName ?? thread.organizationName,
								t("number", { code: thread.code }),
							].join("・")}
						/>
					))}
				</List>
			)}
		</Section>
	);
}

function Thread({ id }: { id: string }) {
	const t = useT(supportMessages);
	const when = useMyWhen();
	const path = `${PATH}/${encodeURIComponent(id)}`;
	// 開いている間に届いた返信を、読み直さずに見せる
	const thread = usePeopleQuery<SupportThreadDetail>(path, { refetchMs: 30_000 });
	const isMissing = isApiError(thread.error) && ["not_found", "validation"].includes(thread.error.kind);
	return (
		<Page
			title={thread.data?.subject ?? t("threads")}
			lead={
				thread.data &&
				[t("number", { code: thread.data.code }), thread.data.storeName ?? thread.data.organizationName].join("・")
			}
			backTo={{ to: "/app/help", label: t("back") }}
			width="form"
			actions={thread.data && <Badge tone={TONE[thread.data.status]}>{t(thread.data.status)}</Badge>}>
			<LineDown />
			{thread.data ? (
				<>
					<Messages messages={thread.data.messages} when={when} />
					<ReplyForm
						path={`${path}/messages`}
						label={t("reply")}
						hint={thread.data.status === "closed" ? t("replyHint") : t("bodyHint")}
						sendLabel={t("send")}
						sentLabel={t("replySent")}
						needBody={t("needBody")}
					/>
				</>
			) : isMissing ? (
				<EmptyState
					title={t("notFound")}
					body={t("notFoundBody")}
					action={<LinkButton to="/app/help">{t("back")}</LinkButton>}
				/>
			) : thread.isError ? (
				<ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
			) : (
				<SkeletonRows />
			)}
		</Page>
	);
}
