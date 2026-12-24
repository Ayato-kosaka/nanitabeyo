import type { ChannelMapping, ChannelMappings, MappingKind } from "@shared/contracts/channels";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { Badge, ErrorState, Notice, Section, Select, showToast, SkeletonRows } from "../../ui";
import { useRead, useSend } from "../guests/request";
import { mappingMessages } from "./messages";

const KINDS = ["seat_type", "course"] as const satisfies readonly MappingKind[];
/** 対応させないと決めたこと。空の文字は選択肢に使えない */
const NONE = "none";

/** サイトの席・コースと、店舗の席・コースの対応表 */
export function MappingSection() {
	const t = useT(mappingMessages);
	const { can } = useStore();
	const query = useRead<ChannelMappings>("channels", "/channels/site-controller/mappings");
	const { send, isBusy } = useSend("channels");
	const { data } = query;
	const save = async (item: ChannelMapping, internalId: string | null) => {
		const sent = await send("PUT", `/channels/site-controller/mappings/${item.id}`, { internalId });
		if (sent.ok) showToast({ message: t("saved", { name: item.externalName ?? item.externalId }) });
	};
	const unset = data?.items.filter(isUnset).length ?? 0;
	return (
		<Section title={t("title")} description={t("lead")}>
			{!data ? (
				query.isError ? (
					<ErrorState error={query.error} onRetry={() => void query.refetch()} />
				) : (
					<SkeletonRows count={3} />
				)
			) : (
				<>
					{unset > 0 && (
						<Notice tone="warn" title={t("unsetTitle", { n: unset })}>
							<p>{t("unsetBody")}</p>
						</Notice>
					)}
					{KINDS.map((kind) => (
						<Group
							key={kind}
							kind={kind}
							data={data}
							isLocked={!can("integration:write") || isBusy}
							onSave={(item, internalId) => void save(item, internalId)}
						/>
					))}
				</>
			)}
		</Section>
	);
}

/** 名前が一致する相手が見つからず、まだ誰も選んでいない */
const isUnset = (item: ChannelMapping) => item.internalId === null && item.mappedBy === "auto";

function Group({
	kind,
	data,
	isLocked,
	onSave,
}: {
	kind: MappingKind;
	data: ChannelMappings;
	isLocked: boolean;
	onSave: (item: ChannelMapping, internalId: string | null) => void;
}) {
	const t = useT(mappingMessages);
	const items = data.items.filter((item) => item.kind === kind);
	const options = data.options[kind];
	return (
		<div className="flex flex-col gap-1">
			<h3 className="text-body font-bold">{t(kind)}</h3>
			{items.length === 0 ? (
				<p className="text-body text-ink-3">{t(kind === "seat_type" ? "noSeatType" : "noCourse")}</p>
			) : (
				<ul className="divide-y divide-line border-y border-line">
					{items.map((item) => {
						const name = item.externalName ?? item.externalId;
						// 提供をやめたコースは選択肢に無い。空欄に見せず、選び直しを求める
						const isGone = item.internalId !== null && !options.some(({ id }) => id === item.internalId);
						return (
							<li
								key={item.id}
								className="grid gap-x-6 gap-y-1.5 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] sm:items-center">
								<p className="flex min-w-0 flex-wrap items-center gap-x-2 text-body font-semibold [overflow-wrap:anywhere]">
									{name}
									{(isUnset(item) || isGone) && <Badge tone="warn">{t(isGone ? "gone" : "unset")}</Badge>}
								</p>
								<Select
									aria-label={t("choose", { name })}
									disabled={isLocked}
									value={isUnset(item) || isGone ? null : (item.internalId ?? NONE)}
									placeholder={isUnset(item) || isGone ? t("placeholder") : undefined}
									onChange={(value) => onSave(item, value === NONE ? null : value)}
									options={[
										...options.map(({ id, name: label }) => ({ value: id, label })),
										{ value: NONE, label: t("none") },
									]}
								/>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
