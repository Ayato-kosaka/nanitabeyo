import type { MyRewards, OpenCampaign, RewardItem, RewardTerms } from "@shared/contracts/ads";
import { ChevronRight } from "lucide-react-native";
import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { PrimaryButton } from "@/components/PrimaryButton";
import type { Palette } from "@/constants/Palette";
import { useAppTheme, useThemedStyles } from "@/contexts/ThemeProvider";
import { Block, Notice, SecondaryButton } from "@/features/booking/components/parts";
import { useBookingFormat, type BookingFormat } from "@/features/booking/lib/format";
import { localeTextProps } from "@/features/restaurant/lib/writingDirection";
import { SettingsToggleItem } from "@/features/settings/components/SettingsToggleItem";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

const RULES = ["rulePr", "ruleAmount", "ruleFree", "ruleInvalid", "ruleDelete"] as const;
const percent = (bp: number) => `${bp / 100}%`;
/** 条件のうち、規則の版で値が変わるもの。文言に数値を固定しない */
const termRules = (terms: RewardTerms, show: (minor: number) => string) => [
	i18n.t("Rewards.rulePoints", {
		visit: terms.weights.visit,
		reservation: terms.weights.reservation,
		map: terms.weights.map_open,
	}),
	i18n.t("Rewards.ruleShare", { rate: percent(terms.creatorRateBp) }),
	...(terms.capPerCreatorBp === null ? [] : [i18n.t("Rewards.ruleCap", { cap: percent(terms.capPerCreatorBp) })]),
	i18n.t("Rewards.ruleRest"),
	i18n.t("Rewards.schedule", { day: terms.payoutDay, amount: show(terms.minPayoutMinor) }),
	i18n.t("Rewards.ruleCarry", { amount: show(terms.minPayoutMinor) }),
	i18n.t("Rewards.ruleFee", { fixed: show(terms.payoutFeeFixedMinor), rate: percent(terms.payoutFeeRateBp) }),
];

/** 報酬の画面の中身。未払いの報酬 → 登録 → 参加した投稿 → 振込の履歴 → 募集中の店舗 → 条件 */
export function RewardsView({
	rewards,
	campaigns,
	isRegistering,
	onRegister,
	onOpenPost,
	onOpenRestaurant,
	onWritePost,
}: {
	rewards: MyRewards;
	campaigns: readonly OpenCampaign[] | null;
	isRegistering: boolean;
	/** 画面に表示した条件の、規則の版を渡す */
	onRegister: (ruleVersion: number) => void;
	onOpenPost: (dishMediaId: string) => void;
	onOpenRestaurant: (restaurantId: string) => void;
	onWritePost: (restaurantId: string) => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	const format = useBookingFormat();
	const { account, money, currency, items, payouts, terms } = rewards;
	const show = (minor: number) => format.money(minor, currency);
	const isRegistered = account === "active" || (account === "incomplete" && money === "off");
	// 開始の条件が整うまで（規則の登録と、振込の受け付け）は、登録を受け付けない
	const isPreparing = money === "off" || terms === null;
	return (
		<>
			{money === "fake" ? <Notice testID="rewards-demo">{i18n.t("Rewards.demo")}</Notice> : null}
			{account === "suspended" ? <Notice tone="danger">{i18n.t("Rewards.suspended")}</Notice> : null}
			{isPreparing ? <Notice testID="rewards-preparing">{i18n.t("Rewards.moneyOff")}</Notice> : null}
			{isRegistered || rewards.unpaidMinor !== 0 ? (
				<Block title={i18n.t("Rewards.unpaid")} testID="rewards-unpaid">
					<Text style={styles.amount}>{show(rewards.unpaidMinor)}</Text>
					{isPreparing ? null : <NextPayout rewards={rewards} format={format} show={show} />}
				</Block>
			) : null}
			{!isRegistered && !isPreparing && account !== "suspended" ? (
				<Register
					// 表示中に条件が変わったら、同意の選択を最初からにする
					key={terms.ruleVersion}
					isAgain={account === "incomplete"}
					isBusy={isRegistering}
					onRegister={() => onRegister(terms.ruleVersion)}
				/>
			) : null}
			<Block title={i18n.t("Rewards.posts")} testID="rewards-posts">
				{items.length === 0 ? (
					<Text {...localeTextProps(locale, styles.note)}>{i18n.t("Rewards.postsEmpty")}</Text>
				) : (
					<View>
						{items.map((item) => (
							<PostRow
								key={`${item.campaignId}:${item.dishMediaId}`}
								item={item}
								format={format}
								show={show}
								onPress={() => onOpenPost(item.dishMediaId)}
							/>
						))}
					</View>
				)}
			</Block>
			{payouts.length > 0 ? (
				<Block title={i18n.t("Rewards.history")} testID="rewards-history">
					<View>
						{payouts.map((payout) => (
							<View key={payout.periodStart} style={styles.row}>
								<View style={styles.text}>
									<Text style={styles.strong}>{monthOf(payout.periodStart, locale)}</Text>
									<Text {...localeTextProps(locale, styles.note)}>
										{i18n.t("Rewards.breakdown", {
											gross: show(payout.grossMinor),
											fee: show(payout.feeMinor),
											tax: show(payout.taxMinor),
										})}
									</Text>
								</View>
								<View style={styles.end}>
									<Text style={styles.strong}>{show(payout.netMinor)}</Text>
									<Text style={styles.note}>{i18n.t(`Rewards.payout_${payout.status}`)}</Text>
								</View>
							</View>
						))}
					</View>
				</Block>
			) : null}
			{campaigns && campaigns.length > 0 ? (
				<Block title={i18n.t("Rewards.open")} testID="rewards-open">
					<View>
						{campaigns.map((campaign) => (
							<View key={campaign.id} style={styles.campaign}>
								<Row
									title={campaign.restaurantName}
									lines={[
										campaign.title,
										i18n.t("Rewards.budget", {
											amount: format.money(campaign.budgetMinor, campaign.currency),
											date: format.date(campaign.endsOn),
										}),
									]}
									onPress={() => onOpenRestaurant(campaign.restaurantId)}
									style={styles.campaignRow}
									testID="rewards-campaign"
								/>
								<SecondaryButton
									label={i18n.t("Booking.review")}
									onPress={() => onWritePost(campaign.restaurantId)}
									style={styles.campaignAction}
									testID="rewards-campaign-post"
								/>
							</View>
						))}
					</View>
					<Text {...localeTextProps(locale, styles.note)}>{i18n.t("Rewards.budgetNote")}</Text>
				</Block>
			) : null}
			<Block title={i18n.t("Rewards.rules")}>
				<View style={styles.rules} testID="rewards-rules">
					{[...RULES.map((key) => i18n.t(`Rewards.${key}`)), ...(terms ? termRules(terms, show) : [])].map((rule) => (
						<Text key={rule} {...localeTextProps(locale, styles.note)}>{`・${rule}`}</Text>
					))}
				</View>
			</Block>
		</>
	);
}

/** 次回の振込の内訳。最低額に満たないときは、入金がないことと繰越を先に知らせる */
function NextPayout({
	rewards: { account, terms, unpaidMinor, nextPayout, nextPayoutOn },
	format,
	show,
}: {
	rewards: MyRewards;
	format: BookingFormat;
	show: (minor: number) => string;
}) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	if (!terms) return null;
	const about = (minor: number) => i18n.t("Rewards.about", { amount: show(minor) });
	const minimum = show(terms.minPayoutMinor);
	return (
		<>
			{!nextPayout && account === "active" && unpaidMinor > 0 ? (
				<Text {...localeTextProps(locale, styles.carry)} testID="rewards-carry">
					{i18n.t("Rewards.carry", { amount: minimum })}
				</Text>
			) : null}
			<Amounts
				items={
					nextPayout
						? [
								{ label: i18n.t("Rewards.confirmed"), value: show(nextPayout.grossMinor) },
								{ label: i18n.t("Rewards.fee"), value: about(nextPayout.feeMinor) },
								{ label: i18n.t("Rewards.net"), value: about(nextPayout.netMinor) },
								{
									label: i18n.t("Rewards.nextOn"),
									value: nextPayoutOn ? format.date(nextPayoutOn) : i18n.t("Rewards.inProgress"),
								},
							]
						: [
								{ label: i18n.t("Rewards.confirmed"), value: show(unpaidMinor) },
								{ label: i18n.t("Rewards.next"), value: show(0) },
								{ label: i18n.t("Rewards.payable"), value: i18n.t("Rewards.payableFrom", { amount: minimum }) },
							]
				}
			/>
			<Text {...localeTextProps(locale, styles.note)}>
				{[i18n.t("Rewards.schedule", { day: terms.payoutDay, amount: minimum }), i18n.t("Rewards.feeNote")].join("\n")}
			</Text>
		</>
	);
}

/** 金額の内訳。予約の画面の名前と中身の組より見出しが長いので、見出しの幅を内容に合わせる */
function Amounts({ items }: { items: readonly { label: string; value: string }[] }) {
	const styles = useThemedStyles(createStyles);
	const { locale } = useLocale();
	return (
		<View style={styles.facts}>
			{items.map(({ label, value }) => (
				<View key={label} style={styles.fact} accessible accessibilityLabel={`${label} ${value}`}>
					<Text {...localeTextProps(locale, [styles.note, styles.factLabel])}>{label}</Text>
					<Text style={styles.factValue}>{value}</Text>
				</View>
			))}
		</View>
	);
}

/** 受け取りの登録。年齢と居住地は本人の申告で、どちらも必要 */
function Register({
	isAgain,
	isBusy,
	onRegister,
}: {
	/** 登録の後に条件が変わった人 */
	isAgain: boolean;
	isBusy: boolean;
	onRegister: () => void;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	const [checks, setChecks] = useState({ isAdult: false, isResident: false, isAgreed: false });
	const isReady = Object.values(checks).every(Boolean);
	return (
		<Block title={i18n.t("Rewards.registerTitle")} testID="rewards-register">
			<Text {...localeTextProps(locale, styles.note)}>
				{i18n.t(isAgain ? "Rewards.agreeAgain" : "Rewards.registerBody")}
			</Text>
			<View>
				{(["isAdult", "isResident", "isAgreed"] as const).map((key, index) => (
					<SettingsToggleItem
						key={key}
						label={i18n.t(`Rewards.${key}`)}
						value={checks[key]}
						onValueChange={(isOn) => setChecks((now) => ({ ...now, [key]: isOn }))}
						isLast={index === 2}
						testID={`rewards-${key}`}
					/>
				))}
			</View>
			<PrimaryButton
				label={i18n.t("Rewards.register")}
				onPress={onRegister}
				loading={isBusy}
				disabled={!isReady}
				colors={isReady ? undefined : [colors.ctaBackgroundDisabled, colors.ctaBackgroundDisabled]}
				shadowColor="transparent"
				testID="rewards-register-button"
			/>
		</Block>
	);
}

function PostRow({
	item,
	format,
	show,
	onPress,
}: {
	item: RewardItem;
	format: BookingFormat;
	show: (minor: number) => string;
	onPress: () => void;
}) {
	const { counts, state, amountMinor, reversedMinor } = item;
	const status = i18n.t(`Rewards.state_${state}`, {
		amount: show(amountMinor ?? 0),
		date: format.date(item.endsOn),
	});
	const reversed = reversedMinor > 0 ? [i18n.t("Rewards.state_reversed", { amount: show(reversedMinor) })] : [];
	const results = i18n.t("Rewards.counts", {
		map: counts.map_open,
		reservation: counts.reservation,
		visit: counts.visit,
	});
	return (
		<Row
			title={`${item.dishName}${i18n.t("Booking.listSeparator")}${item.restaurantName}`}
			// 全額を取り消した投稿には、«報酬はありませんでした» ではなく、取り消した額だけを示す
			lines={[...(state === "none" && reversed.length > 0 ? [] : [status]), ...reversed, results]}
			onPress={onPress}
			testID="rewards-post"
		/>
	);
}

function Row({
	title,
	lines,
	onPress,
	style,
	testID,
}: {
	title: string;
	lines: readonly string[];
	onPress: () => void;
	style?: StyleProp<ViewStyle>;
	testID: string;
}) {
	const styles = useThemedStyles(createStyles);
	const { colors } = useAppTheme();
	const { locale } = useLocale();
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="link"
			accessibilityLabel={[title, ...lines].join(" ")}
			style={({ pressed }) => [styles.row, style, pressed && styles.pressed]}
			testID={testID}>
			<View style={styles.text}>
				<Text {...localeTextProps(locale, styles.strong)}>{title}</Text>
				{lines.map((line) => (
					<Text key={line} {...localeTextProps(locale, styles.note)}>
						{line}
					</Text>
				))}
			</View>
			<ChevronRight size={20} color={colors.textTertiary} />
		</Pressable>
	);
}

function monthOf(date: string, locale: string): string {
	try {
		return new Intl.DateTimeFormat(`${locale}-u-ca-gregory-nu-latn`, {
			timeZone: "UTC",
			year: "numeric",
			month: "long",
		}).format(Date.parse(`${date}T00:00:00Z`));
	} catch {
		return date.slice(0, 7);
	}
}

const createStyles = (c: Palette) =>
	StyleSheet.create({
		amount: { fontSize: 28, lineHeight: 36, fontWeight: "700", color: c.textPrimaryAlt },
		carry: { fontSize: 15, lineHeight: 24, color: c.textPrimaryAlt },
		strong: { fontSize: 15, lineHeight: 22, fontWeight: "600", color: c.textPrimaryAlt },
		note: { fontSize: 13, lineHeight: 20, color: c.textSecondary },
		facts: { gap: 10 },
		fact: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
		factLabel: { flexShrink: 1 },
		factValue: { fontSize: 15, lineHeight: 22, color: c.textPrimaryAlt },
		rules: { gap: 6 },
		row: {
			flexDirection: "row",
			alignItems: "center",
			gap: 12,
			minHeight: 64,
			paddingVertical: 12,
			borderBottomWidth: 1,
			borderBottomColor: c.divider,
		},
		campaign: { paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.divider },
		campaignRow: { borderBottomWidth: 0 },
		campaignAction: { alignSelf: "flex-start" },
		pressed: { opacity: 0.6 },
		text: { flex: 1, gap: 2 },
		end: { alignItems: "flex-end", gap: 2 },
	});
