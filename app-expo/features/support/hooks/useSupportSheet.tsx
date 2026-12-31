import type { RewardOffer } from "@shared/contracts/rewards";
import { router } from "expo-router";
import React, { useCallback, useState, type ReactNode } from "react";
import { resolvePublicLocale } from "@/constants/seoLocales";
import { useAuth } from "@/contexts/AuthProvider";
import { SupportSheet, type SupportSheetContent } from "@/features/support/components/SupportSheet";
import { useSupportEntry } from "@/features/support/hooks/useSupportEntry";
import { useLocale } from "@/hooks/useLocale";
import { isGuestUser } from "@/lib/authGuest";
import { generateShareUrl } from "@/lib/share";

type Store = { id: string; name: string };

/**
 * 応援の操作と、下からのシート。シートは、画面が最後に描く。
 *
 * - support: ブラウザ版は応援額の入力へ進み、アプリはブラウザで開く案内を表示する。応援を出さない間は null
 * - explain: 報酬の仕組みを表示する
 */
export function useSupportSheet(): {
	support: ((store: Store) => void) | null;
	explain: (store: Store, reward: RewardOffer) => void;
	sheet: ReactNode;
} {
	const { locale } = useLocale();
	const isGuest = isGuestUser(useAuth().user);
	const entry = useSupportEntry();
	const [content, setContent] = useState<SupportSheetContent | null>(null);
	const close = useCallback(() => setContent(null), []);

	const startSupport = useCallback(
		({ id: restaurantId, name }: Store) => {
			if (entry === "guide") {
				const url = generateShareUrl(`${resolvePublicLocale(locale)}/support/${restaurantId}`);
				setContent({ kind: "guide", storeName: name, url });
				return;
			}
			setContent(null);
			router.push({ pathname: "/[locale]/support/[restaurantId]", params: { locale, restaurantId } });
		},
		[entry, locale],
	);
	const support = entry ? startSupport : null;

	const explain = useCallback(
		(store: Store, reward: RewardOffer) =>
			setContent({
				kind: "reward",
				reward,
				onRecord: () => {
					setContent(null);
					const restaurantId = store.id;
					// 記録は公開の投稿なので、ログインが要る（`add-record` と同じ）
					if (isGuest) {
						const next = `/${locale}/restaurant/${restaurantId}/review`;
						router.push({ pathname: "/[locale]/auth/login", params: { locale, next } });
						return;
					}
					router.push({ pathname: "/[locale]/restaurant/[restaurantId]/review", params: { locale, restaurantId } });
				},
				onSupport: support ? () => support(store) : null,
			}),
		[isGuest, locale, support],
	);

	return { support, explain, sheet: content ? <SupportSheet content={content} onClose={close} /> : null };
}
