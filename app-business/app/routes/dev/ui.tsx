import { useState, type ReactNode } from "react";
import type { RouteHandle } from "../../root";
import type { Reservation } from "@shared/domain/ledger/types";
import { ReservationCard, statusMessages, type VisualStatus } from "../../features/ledger";
import { ApiError } from "../../lib/api";
import { env } from "../../lib/env";
import { setTheme, useThemeChoice, type ThemeChoice } from "../../lib/theme";
import { createDemoLedger } from "@shared/domain/ledger/demo";
import {
	Activity,
	Arrow,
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
	FilterBar,
	FilterButton,
	Input,
	InputWithUnit,
	KeyFigures,
	List,
	ListRow,
	MainAndSide,
	Menu,
	MetricCard,
	MetricCards,
	NoPermission,
	Notice,
	Page,
	PageTitle,
	Panel,
	Pill,
	RadioList,
	SearchField,
	Section,
	Select,
	Sheet,
	showToast,
	SkeletonRows,
	Stepper,
	Suggestion,
	Switch,
	Table,
	Tabs,
	Textarea,
	TextLink,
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

/** 部品の見本。新しい画面を作る前に確認し、同じ役割の部品を作り直さない。本番のビルドでは開けない */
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
	const [metric, setMetric] = useState("covers");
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
				lead="部品は app/ui から読み込みます。色と余白は、app/tokens.css の変数だけを使用します。"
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
				<FilterBar onClear={noop}>
					<FilterButton label="期間" value="直近4週間" />
					<FilterButton label="比較" value="前の期間" isSet />
				</FilterBar>
				<MetricCards label="指標のカード">
					<MetricCard
						label="本日の予約"
						value="47"
						unit="組"
						pill={<Pill>158名</Pill>}
						note="来店済み 12組・未配席 2組"
						link={{ to: "/dev/ui", label: "予約台帳を開く" }}
					/>
					<MetricCard
						label="要対応"
						value="3"
						unit="件"
						tone="alert"
						pill={<Pill tone="alert">要対応</Pill>}
						note="うち 2件が本日期限"
						link={{ to: "/dev/ui", label: "受付管理を開く" }}
					/>
					{(["covers", "sales"] as const).map((key) => (
						<MetricCard
							key={key}
							label={key === "covers" ? "来店人数" : "売上"}
							value={key === "covers" ? "543" : "1,204,000"}
							unit={key === "covers" ? "名" : "円"}
							pill={
								<Pill>
									<Arrow isUp={key === "covers"} />
									4.2%
								</Pill>
							}
							note="前の期間 521名"
							trend={[62, 71, 68, 80, 74, 92, 96]}
							onSelect={() => setMetric(key)}
							isSelected={metric === key}
						/>
					))}
				</MetricCards>
				<MainAndSide
					main={
						<Panel title="予約の変更履歴" description="本日の変更" aside={<TextLink to="/dev/ui">すべて表示</TextLink>}>
							<Activity
								label="予約の変更履歴"
								items={[
									{
										key: "1",
										at: "12/24 10:42",
										tone: "ok",
										subject: "長谷川 奈津子 様",
										text: "の予約を登録しました",
										note: "12/27（日）19:00・4名・電話",
										by: "田中",
									},
									{
										key: "2",
										at: "12/24 9:15",
										tone: "alert",
										subject: "小田切 誠 様",
										text: "の予約をキャンセルしました",
										note: "12/24（木）18:30・2名",
										by: "店舗ページ",
									},
								]}
							/>
						</Panel>
					}
					side={
						<Suggestion
							title="おすすめの操作"
							lead="12/27（日）の予約は"
							figure="33名"
							items={[{ key: "1", label: "12/27（日）", value: "−21名", isMarked: true }]}
							actions={<Button variant="action">クーポンを登録する</Button>}>
							です。過去4週の同時点の平均より <strong>21名</strong> 少なくなっています。
						</Suggestion>
					}
				/>
				<Panel title="グラフの下の要点">
					<KeyFigures
						items={[
							{ label: "最初の来店", value: "17:00", note: "2組 5名" },
							{ label: "最も混む時間帯", value: "19時台", note: "62名" },
							{ label: "最後の退店予定", value: "23:30" },
						]}
					/>
				</Panel>
				<Section title="ボタンと通知" description="主ボタンは 1画面に1つ。操作できないときは理由を表示します。">
					<Row>
						<Button variant="primary">予約を登録する</Button>
						<Button>卓を変更する</Button>
						<Button variant="quiet">戻る</Button>
						<Button variant="danger">予約をキャンセルする</Button>
						<Button isBusy>保存する</Button>
						<Button variant="primary" disabledReason="卓を 1つ以上登録すると公開できます">
							公開する
						</Button>
					</Row>
					<Row>
						<Menu
							label="その他"
							trigger={<Button>その他</Button>}
							groups={[
								{ items: [{ key: "a", label: "卓を固定する", onSelect: noop }] },
								{ items: [{ key: "b", label: "予約をキャンセルする", isDanger: true, onSelect: noop }] },
							]}
						/>
						<Button onClick={() => setOverlay("sheet")}>入力の面を開く</Button>
						<Button onClick={() => setOverlay("dialog")}>ダイアログを開く</Button>
						<Button onClick={() => setOverlay("confirm")}>削除の確認を開く</Button>
						<Button
							onClick={() =>
								showToast({
									message: "小田切 様の卓を T5 に変更しました",
									action: { label: "元に戻す", onPress: noop },
								})
							}>
							完了の通知を表示する
						</Button>
						<Button onClick={() => showToast({ message: "T5 の定員は 4名です", tone: "failed" })}>
							失敗の通知を表示する
						</Button>
					</Row>
				</Section>
				<Section title="入力欄">
					<div className="grid gap-5 md:grid-cols-2">
						<Field label="お名前" isRequired>
							<Input defaultValue="長谷川 奈津子" />
						</Field>
						<Field label="電話番号" error="桁数が不足しています。市外局番から入力してください">
							<Input type="tel" defaultValue="090-0000-12" />
						</Field>
						<Field label="入れ替え時間" hint="次の予約までに空ける時間です">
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
						<Field label="日付">
							<DateField value={date} today="2026-12-24" onChange={setDate} />
						</Field>
						<Field label="予約メモ" showOptional>
							<Textarea defaultValue="奥の席をご希望。ベビーカー 1台" />
						</Field>
						<Field label="顧客の検索">
							<Combobox
								text={guest}
								onTextChange={setGuest}
								items={["長谷川 奈津子", "長谷部 誠一郎"]
									.filter((name) => name.includes(guest))
									.map((name) => ({ value: name, label: name, description: "来店 3回" }))}
								onSelect={(item) => setGuest(item.label)}
								createLabel={`${guest} を新規の顧客として登録する`}
								onCreate={noop}
							/>
						</Field>
						<SearchField label="予約を検索" value={search} onChange={setSearch} />
					</div>
					<ChipGroup
						label="席種"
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
						label="ネット予約を受け付ける"
						description="オフにすると、店舗ページからの予約を停止します"
						checked={isOn}
						onChange={setIsOn}
					/>
					<Checkbox label="電話番号が同じ顧客を統合する" checked={isChecked} onChange={setIsChecked} />
					<RadioList
						label="予約の確定"
						value={radio}
						onChange={setRadio}
						options={[
							{ value: "instant", label: "自動で確定する", description: "空席があれば、その場で確定します" },
							{ value: "request", label: "店舗が承認して確定する", description: "承認するまで、席を仮押さえします" },
						]}
					/>
				</Section>
				<Section title="一覧・表・ラベル">
					<Tabs
						label="期間"
						value={tab}
						onChange={setTab}
						items={[
							{ value: "a", label: "本日", count: 3 },
							{ value: "b", label: "明日" },
						]}>
						<Facts
							items={[
								{ label: "時刻", value: "19:00〜21:00" },
								{ label: "電話", value: "080-0000-4821" },
								{ label: "ご要望", value: "できれば静かな席を。車いすで 1名" },
							]}
						/>
					</Tabs>
					<Table
						caption="コース"
						rows={SAMPLE}
						rowKey={(row) => row.id}
						columns={[
							{ key: "name", header: "コース名", cell: (row) => row.name },
							{ key: "minutes", header: "滞在時間", cell: (row) => `${row.minutes}分`, align: "right" },
							{
								key: "state",
								header: "ステータス",
								cell: (row) => <Badge tone={row.state === "公開中" ? "ok" : "neutral"}>{row.state}</Badge>,
							},
						]}
					/>
					<List label="受付管理">
						<ListRow
							title="長谷川 様の変更依頼"
							description="12月26日（土）19:00 → 19:30"
							trailing={<Badge tone="warn">承認待ち</Badge>}
							onClick={noop}
						/>
						<ListRow title="店舗の設定" description="受付時間・卓・通知文" to="/dev/ui" />
					</List>
					<Row>
						<Badge>下書き</Badge>
						<Badge tone="ok">公開中</Badge>
						<Badge tone="warn">承認待ち</Badge>
						<Badge tone="danger">送信できませんでした</Badge>
						<DemoBadge />
					</Row>
				</Section>
				<Section title="予約のカード" description="ステータスを、色・枠・文字の 3つで示します。">
					<div className="flex flex-wrap gap-3">
						{STATUSES.map((status, index) => (
							<StatusSample key={status} status={status} reservation={reservations[index]!} />
						))}
					</div>
				</Section>
				<Section title="お知らせと、0件・エラー・読み込み">
					<Notice>練習用の店舗です。お客様には公開されません。</Notice>
					<Notice tone="ok">T5 に配席できます（19:00〜21:00）</Notice>
					<Notice tone="warn">19:00 は満席です</Notice>
					<Notice tone="danger">受取口座の確認が完了していません</Notice>
					<EmptyState
						title="承認待ちの予約はありません"
						body="新しい予約を受信すると、ここに表示します。"
						action={<Button>予約台帳を開く</Button>}
					/>
					<ErrorState error={new ApiError({ kind: "server", status: 503 })} onRetry={noop} />
					<NoPermission permissionLabel="入金の閲覧" />
					<SkeletonRows count={3} />
				</Section>
			</Page>
			<Sheet
				isOpen={overlay === "sheet"}
				onClose={() => setOverlay(null)}
				title="予約の変更"
				footer={
					<Button variant="primary" onClick={() => setOverlay(null)}>
						保存する
					</Button>
				}>
				<p>一覧を表示したまま、1 件を編集するときに使用します。面の外を選択しても閉じません。</p>
			</Sheet>
			<Dialog isOpen={overlay === "dialog"} onClose={() => setOverlay(null)} title="ネット予約の停止">
				<p>短い選択に使用します。</p>
			</Dialog>
			<ConfirmDialog
				isOpen={overlay === "confirm"}
				onClose={() => setOverlay(null)}
				onConfirm={() => setOverlay(null)}
				title="長谷川 奈津子 様の情報を削除しますか"
				body="来店履歴と顧客メモも削除されます。この操作は取り消せません。"
				confirmLabel="削除する"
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
