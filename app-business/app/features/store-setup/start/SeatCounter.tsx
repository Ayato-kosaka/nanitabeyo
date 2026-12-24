import { useState } from "react";
import { planFloor, SEAT_LIMITS, type SeatCounts } from "@shared/domain/storeSetup";
import { defineMessages, useT } from "../../../lib/i18n";
import { Button, Field, Stepper } from "../../../ui";
import { useStoreSend } from "../api";
import { FormError } from "../SettingsPage";

const messages = defineMessages(
	{
		counter: "カウンター",
		seats: "席",
		two: "2名の卓",
		four: "4名の卓",
		rooms: "個室",
		roomSeats: "個室1室あたりの人数",
		tables: "卓",
		roomUnit: "室",
		people: "名",
		preview: "作成される配置",
		result: "{tables}卓・{seats}席。隣り合う卓は、連結できる組み合わせとして登録します。",
		none: "席数を入力してください",
		create: "この席数で作成する",
		later: "概数で構いません。卓の名前・配置・人数は、後で1つずつ変更できます。",
	},
	{ counter: "Counter", two: "Tables for 2", four: "Tables for 4", rooms: "Private rooms", create: "Create" },
);

/** 席の数から卓と配置図を作る。はじめての設定と、卓が 1 つも無い «卓とフロア» で使う */
export function SeatCounter({ storeId, onDone }: { storeId: string; onDone: () => void }) {
	const t = useT(messages);
	const { send, isBusy } = useStoreSend(storeId);
	const [counts, setCounts] = useState<SeatCounts>({
		counterSeats: 0,
		tablesOfTwo: 0,
		tablesOfFour: 0,
		privateRooms: 0,
		privateRoomSeats: 6,
	});
	const [error, setError] = useState<string | null>(null);
	const set = (patch: Partial<SeatCounts>) => setCounts((current) => ({ ...current, ...patch }));
	const plan = planFloor(counts);
	const seats = plan.tables.reduce((sum, table) => sum + table.maxParty, 0);
	const submit = async () => {
		setError(null);
		const result = await send("POST", "/setup/seats", counts);
		// もう 1 人が同時に作っていた。作られている方をそのまま使う
		if (result.ok || result.code === "ALREADY_EXISTS") onDone();
		else setError(result.error);
	};
	const row = "flex flex-wrap items-center justify-between gap-3 py-2";
	return (
		<div className="flex flex-col gap-5">
			<FormError text={error} />
			<p className="text-body text-ink-3">{t("later")}</p>
			<div className="divide-y divide-line border-y border-line">
				<div className={row}>
					<span className="text-body font-semibold">{t("counter")}</span>
					<Stepper
						label={t("counter")}
						max={SEAT_LIMITS.counterSeats}
						unit={t("seats")}
						value={counts.counterSeats}
						onChange={(counterSeats) => set({ counterSeats })}
					/>
				</div>
				<div className={row}>
					<span className="text-body font-semibold">{t("two")}</span>
					<Stepper
						label={t("two")}
						max={SEAT_LIMITS.tablesOfTwo}
						unit={t("tables")}
						value={counts.tablesOfTwo}
						onChange={(tablesOfTwo) => set({ tablesOfTwo })}
					/>
				</div>
				<div className={row}>
					<span className="text-body font-semibold">{t("four")}</span>
					<Stepper
						label={t("four")}
						max={SEAT_LIMITS.tablesOfFour}
						unit={t("tables")}
						value={counts.tablesOfFour}
						onChange={(tablesOfFour) => set({ tablesOfFour })}
					/>
				</div>
				<div className={row}>
					<span className="text-body font-semibold">{t("rooms")}</span>
					<Stepper
						label={t("rooms")}
						max={SEAT_LIMITS.privateRooms}
						unit={t("roomUnit")}
						value={counts.privateRooms}
						onChange={(privateRooms) => set({ privateRooms })}
					/>
				</div>
				{counts.privateRooms > 0 && (
					<div className={row}>
						<span className="text-body font-semibold">{t("roomSeats")}</span>
						<Stepper
							label={t("roomSeats")}
							min={2}
							max={40}
							unit={t("people")}
							value={counts.privateRoomSeats}
							onChange={(privateRoomSeats) => set({ privateRoomSeats })}
						/>
					</div>
				)}
			</div>
			{seats > 0 && (
				<Field label={t("preview")}>
					<svg
						role="img"
						aria-label={t("result", { tables: plan.tables.length, seats })}
						viewBox={`0 0 ${plan.width} ${plan.height}`}
						className="max-h-80 w-full rounded-m border border-line-strong bg-canvas">
						{plan.tables.map((table) => (
							<g key={table.name}>
								<rect
									x={table.posX}
									y={table.posY}
									width={table.width}
									height={table.height}
									rx={14}
									strokeWidth={3}
									className="fill-surface stroke-line-input"
								/>
								<text
									x={table.posX + table.width / 2}
									y={table.posY + table.height / 2}
									dominantBaseline="central"
									textAnchor="middle"
									fontSize={30}
									className="fill-ink">
									{table.name}
								</text>
							</g>
						))}
					</svg>
					<p className="text-note text-ink-3">{t("result", { tables: plan.tables.length, seats })}</p>
				</Field>
			)}
			<Button
				variant="primary"
				size="l"
				className="self-start"
				isBusy={isBusy}
				disabledReason={seats === 0 ? t("none") : null}
				onClick={() => void submit()}>
				{t("create")}
			</Button>
		</div>
	);
}
