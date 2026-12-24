import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Notice, showToast } from "../../ui";
import { guestProblem, tokenPathOf, useGuestApi } from "./api";
import { Block } from "./Block";
import { useGuestT } from "./format";
import { manageMessages } from "./manageMessages";

/** 来店の予定に変わりがないことを、店へ伝える。変更とキャンセルは、同じ画面の下にある */
export function VisitForm({ token, onSent }: { token: string; onSent: () => void }) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const call = useGuestApi();
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const send = async () => {
		setIsBusy(true);
		setProblem(null);
		try {
			await call(tokenPathOf(token, "/reconfirm"), { method: "POST" });
			showToast({ message: t("visitSent") });
			onSent();
		} catch (error) {
			setProblem(error);
			setIsBusy(false);
		}
	};
	return (
		<Block title={t("visitTitle")}>
			<p className="text-note text-ink-2">{t("visitBody")}</p>
			<Button size="l" isFullWidth isBusy={isBusy} onClick={() => void send()}>
				{t("visitSubmit")}
			</Button>
			{problem !== null && (
				<div role="alert">
					<Notice tone="danger">
						<p>{common(guestProblem(problem))}</p>
					</Notice>
				</div>
			)}
		</Block>
	);
}
