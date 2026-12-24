import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Appearance, type StripeElementLocale } from "@stripe/stripe-js";
import { useState, type FormEvent } from "react";
import { useLocale, type Locale } from "../../../lib/i18n";
import { Button, Skeleton } from "../../../ui";
import { type CardEntry, type CardSession, payProblemOf, type PayText } from "./usePay";

const LOCALES: Record<Locale, StripeElementLocale> = {
	ja: "ja",
	en: "en",
	"zh-Hant": "zh-TW",
	"zh-Hans": "zh",
	ko: "ko",
};
type Props = {
	pay: Pick<CardEntry, "sync">;
	session: CardSession;
	submitText: string;
	onProblem: (problem: PayText | null) => void;
};

/** 入力欄は決済会社の枠の中にあり、CSS の変数が届かない。いまの値を読んで渡す */
function appearanceNow(): Appearance {
	const style = getComputedStyle(document.documentElement);
	const token = (name: string) => style.getPropertyValue(name).trim();
	return {
		theme: "stripe",
		variables: {
			colorPrimary: token("--ink"),
			colorBackground: token("--surface"),
			colorText: token("--ink"),
			colorTextSecondary: token("--ink-3"),
			colorDanger: token("--danger"),
			borderRadius: token("--r-m"),
			// 16px より小さいと、iPhone が入力のたびに画面を拡大する
			fontSizeBase: token("--fs-section"),
		},
	};
}

/** 本物のカードの入力欄。番号は決済会社へ直接送られ、こちらのサーバーもこの画面も中身を読めない */
export default function CardForm({ session, ...rest }: Props) {
	const locale = useLocale();
	const [stripe] = useState(() =>
		// 店の口座の上で直接払う。口座を渡さないと «その支払いは無い» と断られる
		loadStripe(session.publishableKey ?? "", session.accountId ? { stripeAccount: session.accountId } : undefined),
	);
	const [appearance] = useState(appearanceNow);
	return (
		<Elements stripe={stripe} options={{ clientSecret: session.clientSecret, appearance, locale: LOCALES[locale] }}>
			<Fields session={session} {...rest} />
		</Elements>
	);
}

function Fields({ pay, session, submitText, onProblem }: Props) {
	const stripe = useStripe();
	const elements = useElements();
	const [isReady, setIsReady] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (!stripe || !elements || isBusy) return;
		setIsBusy(true);
		onProblem(null);
		try {
			const options = {
				elements,
				// 本人確認で別の画面へ移るカードだけ、ここへ戻ってくる
				confirmParams: { return_url: window.location.href },
				redirect: "if_required" as const,
			};
			const { error } =
				session.mode === "setup" ? await stripe.confirmSetup(options) : await stripe.confirmPayment(options);
			// 入力の間違いは、決済会社の欄がその場で赤く出している
			if (error?.type === "validation_error") return;
			// 画面の返事は信じない。決まったかどうかは、サーバーが決済会社に聞いて決める
			const next = await pay.sync();
			if (next.state === "open") onProblem(next.problem ? `problem_${next.problem}` : "problem_try_again");
		} catch (error) {
			onProblem(payProblemOf(error));
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<form onSubmit={(event) => void submit(event)} className="flex flex-col gap-5">
			{!isReady && <Skeleton className="h-52" />}
			<PaymentElement
				options={{ layout: "tabs" }}
				onReady={() => setIsReady(true)}
				onLoadError={() => onProblem("formFailed")}
			/>
			{isReady && (
				<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
					{submitText}
				</Button>
			)}
		</form>
	);
}
