import { useState } from "react";
import type { ChangeRequestReview } from "@shared/contracts/stores";
import { useT } from "../../../lib/i18n";
import { formatDate } from "../../../lib/time";
import { formatPhone } from "../../../lib/phone";
import { Badge, Facts, Field, Input, RadioList } from "../../../ui";
import { useWhen } from "../../org/when";
import { requestKindNames } from "../page/messages";
import { opsMessages, rejectNames } from "./messages";
import { DecisionForm, StoreFacts, useHandledFact, waitedText } from "./parts";

const NEW = "new";
/** «35.68, 139.76» を緯度と経度に。地図から写した形のまま貼れるようにする */
export function parsePoint(text: string): { latitude: number; longitude: number } | null {
	const match = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,、]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/.exec(
		text.normalize("NFKC"),
	);
	if (!match) return null;
	const latitude = Number(match[1]);
	const longitude = Number(match[2]);
	return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}

export function RequestCard({ item }: { item: ChangeRequestReview }) {
	const t = useT(opsMessages);
	const kind = useT(requestKindNames);
	const reject = useT(rejectNames);
	const handled = useHandledFact();
	const when = useWhen("Asia/Tokyo");
	const after = item.after as Record<string, string | number | null | undefined>;
	const before = item.before as Record<string, string | null | undefined>;
	const [target, setTarget] = useState(item.similar[0]?.id ?? NEW);
	const [point, setPoint] = useState(
		after.latitude != null && after.longitude != null ? `${after.latitude}, ${after.longitude}` : "",
	);
	const [hasTried, setHasTried] = useState(false);
	const isPending = item.status === "pending";
	const isNew = item.kind === "new_restaurant";
	const needsPoint = isNew && target === NEW;
	const parsed = parsePoint(point);
	const isBadPoint = needsPoint ? !parsed : point.trim() !== "" && !parsed;
	const approval = () => {
		setHasTried(true);
		if (isBadPoint) return null;
		return { restaurantId: isNew && target !== NEW ? target : null, ...parsed };
	};
	const row = (label: string, value: string | number | null | undefined) =>
		value === null || value === undefined || value === ""
			? []
			: [{ label, value: <span className="[overflow-wrap:anywhere]">{value}</span> }];
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="flex flex-wrap items-center gap-2 text-section font-bold">
					{item.store.name}
					<Badge>{kind(item.kind)}</Badge>
				</h2>
				{isPending ? (
					<span className="text-note font-semibold">{t("waited", { text: waitedText(item.createdAt, t) })}</span>
				) : (
					<Badge tone={item.status === "approved" ? "ok" : item.status === "rejected" ? "danger" : "neutral"}>
						{t(item.status as "approved")}
					</Badge>
				)}
			</div>
			<StoreFacts store={item.store}>
				<Facts
					items={[
						...row(t("before"), before.name ?? before.address),
						...row(isNew ? t("name") : t("after"), after.name),
						...row(isNew ? t("address") : t("after"), after.address),
						...row(t("phone"), typeof after.phone === "string" ? formatPhone(after.phone) : null),
						...row(t("website"), after.website),
						...row(t("closedOn"), typeof after.closedOn === "string" ? formatDate(after.closedOn) : null),
						...row(isNew ? t("memo") : t("why"), item.reason),
						...row(t("reason"), item.rejectCode && reject(item.rejectCode as "other")),
						...row(t("withdrawnWhy"), item.withdrawn?.reason && t(item.withdrawn.reason)),
						...row(t("withdrawnAt"), item.withdrawn && when.dateTime(item.withdrawn.at)),
						...handled(item.reviewedByName, item.reviewedAt),
					]}
				/>
			</StoreFacts>
			{isPending && (
				<DecisionForm
					path={`change-requests/${item.id}`}
					storeName={item.store.name}
					approval={approval}
					approvalFields={
						<>
							{isNew && item.similar.length > 0 && (
								<Field label={t("similar")} hint={t("similarHint")}>
									<RadioList
										label={t("similar")}
										value={target}
										onChange={setTarget}
										options={[
											...item.similar.map((store) => ({
												value: store.id,
												label: store.name,
												description: store.address ?? undefined,
											})),
											{ value: NEW, label: t("newOne") },
										]}
									/>
								</Field>
							)}
							{(needsPoint || item.kind === "location") && (
								<Field
									label={t("point")}
									hint={t("pointHint")}
									error={hasTried && isBadPoint ? t("badPoint") : null}
									showOptional={!needsPoint}>
									<Input value={point} maxLength={60} onChange={(event) => setPoint(event.target.value)} />
								</Field>
							)}
						</>
					}
				/>
			)}
		</>
	);
}
