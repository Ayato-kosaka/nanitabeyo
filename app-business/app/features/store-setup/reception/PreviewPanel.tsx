import { useEffect, useRef, useState } from "react";
import type { ReceptionInput, ReceptionPreview } from "@shared/contracts/stores";
import { cx } from "../../../lib/cx";
import { useLocale, useT } from "../../../lib/i18n";
import { formatDate, formatMinute } from "../../../lib/time";
import { Skeleton, useDebounced } from "../../../ui";
import { useStoreSend } from "../api";
import { receptionMessages } from "./messages";

/** 直した規則で、客にどの時刻が出るか。保存する前に、いまと見比べる */
export function PreviewPanel({ storeId, input }: { storeId: string; input: ReceptionInput | null }) {
	const t = useT(receptionMessages);
	const locale = useLocale();
	const { send } = useStoreSend(storeId);
	const key = useDebounced(input ? JSON.stringify(input) : null, 500);
	const [preview, setPreview] = useState<ReceptionPreview | null>(null);
	const [isFailed, setIsFailed] = useState(false);
	const latest = useRef(0);
	useEffect(() => {
		if (key === null) return;
		const turn = ++latest.current;
		void send<ReceptionPreview>("POST", "/reception/preview", JSON.parse(key), { isReadOnly: true }).then((result) => {
			// 後から打った方の答えだけを出す
			if (turn !== latest.current) return;
			setIsFailed(!result.ok);
			if (result.ok) setPreview(result.data);
		});
	}, [key, send]);
	if (isFailed) return <p className="text-body text-ink-3">{t("previewFailed")}</p>;
	if (!preview) return <Skeleton className="h-60" />;
	return (
		<div aria-live="polite" className="flex flex-col gap-4">
			<p className="text-note text-ink-3">{t("previewNote")}</p>
			{preview.days.map((day) => {
				const before = new Set(day.before);
				const diff = day.after.length - day.before.length;
				const lost = day.before.filter((minute) => !day.after.includes(minute));
				return (
					<section key={`${day.serviceDate}-${day.partySize}`} className="flex flex-col gap-1.5">
						<h3 className="text-body font-semibold">
							{t("previewLine", { date: formatDate(day.serviceDate, locale), party: day.partySize })}
						</h3>
						<p className="text-note text-ink-3">
							{day.after.length === 0 ? t("previewNone") : t("previewCount", { n: day.after.length })}
							{"　"}
							<span className={cx(diff !== 0 && "font-semibold text-ink")}>
								{diff > 0
									? t("previewMore", { n: diff })
									: diff < 0
										? t("previewLess", { n: -diff })
										: lost.length === 0 && t("previewSame")}
							</span>
						</p>
						<ul className="flex flex-wrap gap-1">
							{[...new Set([...day.after, ...lost])]
								.sort((a, b) => a - b)
								.map((minute) => {
									const isLost = !day.after.includes(minute);
									const isAdded = !before.has(minute);
									return (
										<li
											key={minute}
											className={cx(
												"rounded-s border px-1.5 py-0.5 text-note",
												isLost
													? "border-line text-ink-3 line-through"
													: isAdded
														? "border-ok bg-ok-tint font-semibold text-ok"
														: "border-line-strong text-ink",
											)}>
											{isAdded && !isLost && "+"}
											{formatMinute(minute)}
										</li>
									);
								})}
						</ul>
					</section>
				);
			})}
		</div>
	);
}
