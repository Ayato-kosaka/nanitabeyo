import type { PayoutAccountStatus } from "@shared/contracts/rewards";
import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Section } from "@/components/Section";
import { BottomAction, FactRows, Txt } from "@/features/rewards/components/parts";
import { useRewardFormat } from "@/features/rewards/lib/format";
import i18n from "@/lib/i18n";

/**
 * 振込先。未登録のときだけ、登録へ進む操作を出す。手数料を報酬から差し引くことは、登録の前に示す。
 *
 * 【設計】口座番号の入力欄を、この画面に作らない。決済会社のページだけで入力し、当社は末尾の 4 桁だけを受け取る。
 */
export function PayoutAccountView({
	status: { account, payoutTerms: terms },
	isStarting,
	onRegister,
}: {
	status: PayoutAccountStatus;
	isStarting: boolean;
	onRegister: () => void;
}) {
	const format = useRewardFormat();
	const conditions = [
		{
			label: i18n.t("Rewards.paysOn"),
			value: i18n.t("Rewards.paysOnEveryMonth", { day: terms.payoutDay }),
		},
		{
			label: i18n.t("Rewards.minimum"),
			value: i18n.t("Rewards.paysAfterMinimum", {
				amount: format.money(terms.minPayoutMinor, terms.currency),
			}),
		},
		{
			label: i18n.t("Rewards.payoutFee"),
			value: i18n.t("Rewards.payoutFeeExample", {
				fee: format.money(terms.minPayoutFeeMinor, terms.currency),
				amount: format.money(terms.minPayoutMinor, terms.currency),
			}),
		},
	];
	const feeNote = (
		<Txt tone="note" style={styles.feeNote} testID="payout-account-fee-note">
			{i18n.t("Rewards.payoutFeeNote")}
		</Txt>
	);
	return (
		<View style={styles.screen}>
			<ScrollView testID="payout-account">
				{account ? (
					<Section rows>
						<FactRows
							items={[
								{ label: i18n.t("Rewards.bank"), value: account.bankName },
								{ label: i18n.t("Rewards.accountNumber"), value: `••••${account.last4}` },
								...conditions,
							]}
						/>
						{feeNote}
					</Section>
				) : (
					<>
						<Section divider>
							<Txt tone="strong">{i18n.t("Rewards.accountLead")}</Txt>
							<Txt style={styles.note}>{i18n.t("Rewards.accountNote")}</Txt>
						</Section>
						<Section rows>
							<FactRows items={conditions} />
							{feeNote}
						</Section>
					</>
				)}
			</ScrollView>
			{account ? null : (
				<BottomAction
					label={i18n.t("Rewards.startRegistration")}
					onPress={onRegister}
					isBusy={isStarting}
					testID="payout-account-register"
				/>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	note: { marginTop: 4 },
	feeNote: { paddingHorizontal: 16, paddingBottom: 14 },
});
