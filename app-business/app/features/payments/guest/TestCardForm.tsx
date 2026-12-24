import { TEST_CARDS, type TestCard } from "@shared/contracts/payments";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { Button, Dialog, RadioList } from "../../../ui";
import { testCardMessages } from "./messages";
import { type CardEntry, payProblemOf, type PayText } from "./usePay";

const ASKS_IDENTITY: readonly TestCard[] = ["authentication_on_setup", "authentication_always"];

/** お試しのカード。本物の入力欄の代わりに、起きうる結果を選んで試す */
export function TestCardForm({
	pay,
	submitText,
	onProblem,
}: {
	pay: Pick<CardEntry, "enterTestCard"> & { page?: { refetch: () => unknown } };
	submitText: string;
	onProblem: (problem: PayText | null) => void;
}) {
	const t = useT(testCardMessages);
	const [card, setCard] = useState<TestCard>("success");
	const [isAsking, setIsAsking] = useState(false);
	const [isBusy, setIsBusy] = useState(false);
	const enter = async (isAuthenticationRefused: boolean) => {
		setIsAsking(false);
		setIsBusy(true);
		onProblem(null);
		try {
			const next = await pay.enterTestCard(card, isAuthenticationRefused);
			if (next.state === "open") onProblem(next.problem ? `problem_${next.problem}` : "problem_try_again");
		} catch (error) {
			onProblem(payProblemOf(error));
			void pay.page?.refetch();
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<div className="flex flex-col gap-4">
			<p className="text-note text-ink-2">{t("hint")}</p>
			<RadioList
				label={t("title")}
				value={card}
				onChange={setCard}
				options={TEST_CARDS.map((value) => ({ value, label: t(value) }))}
			/>
			<Button
				variant="primary"
				size="l"
				isFullWidth
				isBusy={isBusy}
				onClick={() => {
					if (!ASKS_IDENTITY.includes(card)) return void enter(false);
					onProblem(null);
					setIsAsking(true);
				}}>
				{submitText}
			</Button>
			<Dialog
				isOpen={isAsking}
				onClose={() => setIsAsking(false)}
				title={t("authTitle")}
				footer={
					<>
						<Button onClick={() => void enter(true)}>{t("authNg")}</Button>
						<Button variant="primary" onClick={() => void enter(false)}>
							{t("authOk")}
						</Button>
					</>
				}>
				<p>{t("authBody")}</p>
			</Dialog>
		</div>
	);
}
