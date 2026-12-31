import { Redirect, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { useLoad } from "@/features/booking/hooks/useLoad";
import { useRewardsEnabled } from "@/features/rewards/hooks/useRewards";
import { SupportFormView } from "@/features/support/components/SupportFormView";
import { RewardsFrame, RewardsLoaded } from "@/features/rewards/components/RewardsFrame";
import { useSupportEntry } from "@/features/support/hooks/useSupportEntry";
import { useSupportsApi } from "@/features/support/hooks/useSupportsApi";
import { useLocale } from "@/hooks/useLocale";
import i18n from "@/lib/i18n";

/**
 * #2280 応援額の入力。アプリの案内からコピーしたリンクも、ブラウザでこの画面を開く。
 *
 * アプリでこのリンクを開いた場合は、店舗詳細へ移り、その店舗の案内（リンクをコピー）を開く。支払いを受け付けるのは
 * ブラウザ版だけのため。iOS は、このリンクをアプリで開く対象から外している（public/apple-app-site-association）。
 */
export default function SupportScreen() {
	const { locale } = useLocale();
	const { restaurantId } = useLocalSearchParams<{ restaurantId: string }>();
	const isEnabled = useRewardsEnabled();
	const entry = useSupportEntry();
	const store = { pathname: "/[locale]/restaurant/[restaurantId]", params: { locale, restaurantId } } as const;
	if (isEnabled && entry !== "pay") {
		return <Redirect href={{ ...store, params: { ...store.params, support: "1" } }} />;
	}
	return (
		<RewardsFrame title={i18n.t("Support.title")} parent={store} testID="support-screen">
			{() => <SupportForm key={restaurantId} restaurantId={restaurantId} />}
		</RewardsFrame>
	);
}

function SupportForm({ restaurantId }: { restaurantId: string }) {
	const { locale } = useLocale();
	const api = useSupportsApi();
	const loaded = useLoad(`support-form:${restaurantId}`, (signal) => api.form(restaurantId, signal));
	const [isBusy, setIsBusy] = useState(false);
	const [hasFailed, setHasFailed] = useState(false);
	const isStarting = useRef(false);

	// 支払いのページからブラウザの «戻る» で戻ると、離れたときの状態のまま表示される。もう一度押せるようにする
	useEffect(() => {
		const release = () => {
			isStarting.current = false;
			setIsBusy(false);
		};
		window.addEventListener?.("pageshow", release);
		return () => window.removeEventListener?.("pageshow", release);
	}, []);

	const pay = async (amountMinor: number, currency: string) => {
		// 連続で押しても、支払いを 2 件始めない
		if (isStarting.current) return;
		isStarting.current = true;
		setIsBusy(true);
		setHasFailed(false);
		try {
			const { paymentUrl } = await api.start(restaurantId, { amountMinor, currency, locale });
			// 同じタブで開く。支払いが終わると、決済会社のページからこの画面の続きへ戻る
			window.location.assign(paymentUrl);
		} catch {
			isStarting.current = false;
			setIsBusy(false);
			setHasFailed(true);
		}
	};

	return (
		<RewardsLoaded loaded={loaded} testID="support">
			{(form) => (
				<SupportFormView
					form={form}
					isBusy={isBusy}
					hasFailed={hasFailed}
					onChangeAmount={() => setHasFailed(false)}
					onPay={(amount) => void pay(amount, form.currency)}
				/>
			)}
		</RewardsLoaded>
	);
}
