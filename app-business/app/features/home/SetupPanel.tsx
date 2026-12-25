import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, LinkButton, List, ListRow, Panel } from "../../ui";
import { homeMessages } from "./messages";

/**
 * 利用開始までに必要な設定。完了していない項目があるときだけ、行う順に並べる。
 * 数が 0 のカードだけでは、最初に何を行えばよいかが分からない。
 */
export function SetupPanel({ hasTables, isWebOpen }: { hasTables: boolean; isWebOpen: boolean }) {
	const t = useT(homeMessages);
	const { store, can } = useStore();
	const isVerified = store.status !== "unverified";
	const root = `/app/${store.id}`;
	const steps = [
		{ key: "tables", isDone: hasTables, to: can("floor:write") && `${root}/settings/floor` },
		{ key: "verify", isDone: isVerified, to: can("store:verify") && `${root}/verify` },
		{ key: "web", isDone: isWebOpen, to: can("booking_settings:write") && `${root}/settings/reception` },
	] as const;
	const left = steps.filter((step) => !step.isDone);
	return (
		<Panel title={t("setup")} description={t("setupLeft", { n: left.length })}>
			<List as="ol">
				{steps.map((step, index) => (
					<ListRow
						key={step.key}
						title={`${index + 1}. ${t(`setup_${step.key}`)}`}
						description={t(`setup_${step.key}_body`)}
						trailing={
							step.isDone ? (
								<Badge tone="ok">{t("setupDone")}</Badge>
							) : step.to ? (
								<LinkButton to={step.to} variant={step === left[0] ? "action" : "secondary"} size="s">
									{t(`setup_${step.key}_go`)}
								</LinkButton>
							) : (
								<Badge>{t("setupTodo")}</Badge>
							)
						}
					/>
				))}
			</List>
		</Panel>
	);
}
