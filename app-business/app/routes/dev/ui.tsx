import { useState, type ReactNode } from "react";
import type { RouteHandle } from "../../root";
import type { Reservation } from "@shared/domain/ledger/types";
import { ReservationCard, statusMessages, type VisualStatus } from "../../features/ledger";
import { ApiError } from "../../lib/api";
import { env } from "../../lib/env";
import { setTheme, useThemeChoice, type ThemeChoice } from "../../lib/theme";
import { createDemoLedger } from "@shared/domain/ledger/demo";
import {
	Badge,
	Button,
	Checkbox,
	ChipGroup,
	ChipMultiGroup,
	Combobox,
	ConfirmDialog,
	DateField,
	DemoBadge,
	Dialog,
	EmptyState,
	ErrorState,
	Facts,
	Field,
	Input,
	InputWithUnit,
	List,
	ListRow,
	Menu,
	NoPermission,
	Notice,
	Page,
	PageTitle,
	RadioList,
	SearchField,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	Stepper,
	Switch,
	Table,
	Tabs,
	Textarea,
	TimeField,
} from "../../ui";

export const handle: RouteHandle = { face: "ledger" };

const SAMPLE = [
	{ id: "1", name: "季節の炭火コース", minutes: 120, state: "公開中" },
	{ id: "2", name: "宴会コース 飲み放題つき（6名から・前日まで）", minutes: 150, state: "公開中" },
	{ id: "3", name: "お子さまの御膳", minutes: 90, state: "下書き" },
];
const STATUSES: VisualStatus[] = [
	"hold",
	"requested",
	"confirmed",
	"arrived",
	"late",
	"seated",
	"paid",
	"left",
	"no_show",
];

/** 部品の見本。新しい画面を作る前に見て、同じ役割のものを作り直さない。本番のビルドでは開けない */
export default function UiSamples() {
	if (!env.isDevToolsEnabled) return <EmptyState title="ページが見つかりません" />;
	return <Samples />;
}

function Samples() {
	const theme = useThemeChoice();
	const [party, setParty] = useState(4);
	const [date, setDate] = useState("2026-12-24");
	const [minute, setMinute] = useState<number | null>(1140);
	const [chip, setChip] = useState("table");
	const [chips, setChips] = useState<string[]>(["えび"]);
	const [tab, setTab] = useState("a");
	const [isOn, setIsOn] = useState(true);
	const [isChecked, setIsChecked] = useState(true);
	const [radio, setRadio] = useState("instant");
	const [select, setSelect] = useState("staff");
	const [search, setSearch] = useState("");
	const [guest, setGuest] = useState("");
	const [overlay, setOverlay] = useState<"sheet" | "dialog" | "confirm" | null>(null);
	const [reservations] = useState(() =>
		Object.values(
			createDemoLedger({ serviceDate: "2026-12-24", nowMs: Date.UTC(2026, 11, 24, 9, 50) }).reservations,
		).slice(0, STATUSES.length),
	);
	return (
		<main className="min-h-dvh bg-canvas">
			<PageTitle>部品の見本</PageTitle>
			<Page
				title="部品の見本"
				lead="import はすべて app/ui から。色・余白は app/tokens.css の役割の名前だけを使う。"
				actions={
					<ChipGroup<ThemeChoice>
						label="明るさ"
						value={theme}
						onChange={setTheme}
						options={[
							{ value: "light", label: "明るい" },
							{ value: "dark", label: "暗い" },
						]}
					/>
				}>
				<Section title="押すもの" description="主は 1 画面に 1 つ。押せないときは理由を書く。">
					<Row>
						<Button variant="primary">予約を登録する</Button>
						<Button>卓を変える</Button>
						<Button variant="quiet">戻る</Button>
						<Button variant="danger">取り消す</Button>
						<Button isBusy>保存する</Button>
						<Button variant="primary" disabledReason="卓を 1 つ以上登録すると押せます">
							公開する
						</Button>
					</Row>
					<Row>
						<Menu
							label="そのほか"
							trigger={<Button>そのほか</Button>}
							groups={[
								{ items: [{ key: "a", label: "この卓に固定する", onSelect: noop }] },
								{ items: [{ key: "b", label: "予約を取り消す", isDanger: true, onSelect: noop }] },
							]}
						/>
						<Button onClick={() => setOverlay("sheet")}>横から出す面</Button>
						<Button onClick={() => setOverlay("dialog")}>窓</Button>
						<Button onClick={() => setOverlay("confirm")}>取り消せない操作の確認</Button>
						<Button
							onClick={() =>
								showToast({ message: "小田切 様を T5 へ動かしました", action: { label: "元に戻す", onPress: noop } })
							}>
							知らせ
						</Button>
						<Button onClick={() => showToast({ message: "T5 は 4名までです", tone: "failed" })}>
							できなかった知らせ
						</Button>
					</Row>
				</Section>
				<Section title="入れるもの">
					<div className="grid gap-5 md:grid-cols-2">
						<Field label="お名前" isRequired>
							<Input defaultValue="長谷川 奈津子" />
						</Field>
						<Field label="電話番号" error="桁が足りません。市外局番から入れてください">
							<Input type="tel" defaultValue="090-0000-12" />
						</Field>
						<Field label="片付けの時間" hint="次の予約までに空ける時間です">
							<InputWithUnit unit="分" inputMode="numeric" defaultValue="15" />
						</Field>
						<Field label="役割">
							<Select
								value={select}
								onChange={setSelect}
								options={[
									{ value: "manager", label: "店長" },
									{ value: "staff", label: "スタッフ" },
								]}
							/>
						</Field>
						<Field label="人数">
							<Stepper value={party} onChange={setParty} min={1} max={20} unit="名" />
						</Field>
						<Field label="時刻">
							<TimeField value={minute} onChange={setMinute} from={1020} to={1380} notes={new Map([[1200, "満席"]])} />
						</Field>
						<Field label="日">
							<DateField value={date} today="2026-12-24" onChange={setDate} />
						</Field>
						<Field label="申し送り" showOptional>
							<Textarea defaultValue="奥の席をご希望。ベビーカー 1 台" />
						</Field>
						<Field label="お客様をさがす">
							<Combobox
								text={guest}
								onTextChange={setGuest}
								items={["長谷川 奈津子", "長谷部 誠一郎"]
									.filter((name) => name.includes(guest))
									.map((name) => ({ value: name, label: name, description: "来店 3 回" }))}
								onSelect={(item) => setGuest(item.label)}
								createLabel={`«${guest}» を新しく登録する`}
								onCreate={noop}
							/>
						</Field>
						<SearchField label="予約をさがす" value={search} onChange={setSearch} />
					</div>
					<ChipGroup
						label="席の種類"
						value={chip}
						onChange={setChip}
						options={[
							{ value: "table", label: "テーブル" },
							{ value: "counter", label: "カウンター" },
							{ value: "room", label: "個室" },
						]}
					/>
					<ChipMultiGroup
						label="アレルギー"
						value={chips}
						onChange={setChips}
						options={["えび", "かに", "そば", "乳"].map((item) => ({ value: item, label: item }))}
					/>
					<Switch
						label="ネットで受ける"
						description="切ると、店ページからの予約が止まります"
						checked={isOn}
						onChange={setIsOn}
					/>
					<Checkbox label="同じ番号のお客様をまとめる" checked={isChecked} onChange={setIsChecked} />
					<RadioList
						label="返事のしかた"
						value={radio}
						onChange={setRadio}
						options={[
							{ value: "instant", label: "すぐに確定する", description: "空いていれば、その場で確定します" },
							{ value: "request", label: "店が見てから返事をする", description: "返事をするまで席は仮で押さえます" },
						]}
					/>
				</Section>
				<Section title="見せるもの">
					<Tabs
						label="期間"
						value={tab}
						onChange={setTab}
						items={[
							{ value: "a", label: "今日", count: 3 },
							{ value: "b", label: "明日" },
						]}>
						<Facts
							items={[
								{ label: "時刻", value: "19:00〜21:00" },
								{ label: "電話", value: "080-0000-4821" },
								{ label: "要望", value: "できれば静かな席を。車いすで 1 名" },
							]}
						/>
					</Tabs>
					<Table
						caption="コース"
						rows={SAMPLE}
						rowKey={(row) => row.id}
						columns={[
							{ key: "name", header: "名前", cell: (row) => row.name },
							{ key: "minutes", header: "滞在", cell: (row) => `${row.minutes}分`, align: "right" },
							{
								key: "state",
								header: "状態",
								cell: (row) => <Badge tone={row.state === "公開中" ? "ok" : "neutral"}>{row.state}</Badge>,
							},
						]}
					/>
					<List label="受付管理">
						<ListRow
							title="長谷川 様から変更の希望"
							description="12月26日（土）19:00 → 19:30"
							trailing={<Badge tone="warn">承認待ち</Badge>}
							onClick={noop}
						/>
						<ListRow title="設定" description="受付の時間・卓・文面" to="/dev/ui" />
					</List>
					<Row>
						<Badge>下書き</Badge>
						<Badge tone="ok">公開中</Badge>
						<Badge tone="warn">承認待ち</Badge>
						<Badge tone="danger">届きませんでした</Badge>
						<DemoBadge />
					</Row>
				</Section>
				<Section title="台帳の札" description="色・枠・文字の 3 つで状態を示す。">
					<div className="flex flex-wrap gap-3">
						{STATUSES.map((status, index) => (
							<StatusSample key={status} status={status} reservation={reservations[index]!} />
						))}
					</div>
				</Section>
				<Section title="知らせと、中身が無いとき">
					<Notice>この店は練習用です。お客様には見えません。</Notice>
					<Notice tone="ok">T5 に入ります（19:00〜21:00）</Notice>
					<Notice tone="warn">19:00 は満席です</Notice>
					<Notice tone="danger">入金の口座が確かめられていません</Notice>
					<EmptyState
						title="返事を待っている予約はありません"
						body="新しく届くと、ここに出ます。"
						action={<Button>台帳を開く</Button>}
					/>
					<ErrorState error={new ApiError({ kind: "server", status: 503 })} onRetry={noop} />
					<NoPermission permissionLabel="入金を見る" />
					<SkeletonRows count={3} />
				</Section>
			</Page>
			<Sheet
				isOpen={overlay === "sheet"}
				onClose={() => setOverlay(null)}
				title="横から出す面"
				footer={
					<Button variant="primary" onClick={() => setOverlay(null)}>
						保存する
					</Button>
				}>
				<p>一覧を見たまま、1 件を直すときに使います。外を押しても閉じません。</p>
			</Sheet>
			<Dialog isOpen={overlay === "dialog"} onClose={() => setOverlay(null)} title="ネット受付を止める">
				<p>短い選択に使います。</p>
			</Dialog>
			<ConfirmDialog
				isOpen={overlay === "confirm"}
				onClose={() => setOverlay(null)}
				onConfirm={() => setOverlay(null)}
				title="長谷川 奈津子 様の情報を消す"
				body="来店の記録と申し送りも消えます。元には戻せません。"
				confirmLabel="消す"
			/>
		</main>
	);
}

const noop = () => undefined;
const Row = ({ children }: { children: ReactNode }) => (
	<div className="flex flex-wrap items-start gap-3">{children}</div>
);

function StatusSample({ status, reservation }: { status: VisualStatus; reservation: Reservation }) {
	return (
		<div className="relative h-11 w-52" title={statusMessages.ja[status]}>
			<ReservationCard
				reservation={reservation}
				status={status}
				lateMinutes={15}
				timeLabel="19:00"
				tableLabel=""
				left={0}
				top={0}
				width={208}
			/>
		</div>
	);
}
