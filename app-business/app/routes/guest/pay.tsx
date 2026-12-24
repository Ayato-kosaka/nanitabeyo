import { useParams } from "react-router";
import { GuestPageError, GuestPageSkeleton } from "../../features/guest/GuestStates";
import { payMessages } from "../../features/payments/guest/messages";
import { PayFlow } from "../../features/payments/guest/PayFlow";
import { usePay } from "../../features/payments/guest/usePay";
import { useT } from "../../lib/i18n";
import { PageTitle } from "../../ui";

/** カードの登録・前払い・キャンセル料の支払い。届いたリンクだけで開ける */
export default function GuestPayScreen() {
	const { token = "" } = useParams();
	const t = useT(payMessages);
	return (
		<>
			<PageTitle>{t("titleCardPay")}</PageTitle>
			<Pay key={token} token={token} />
		</>
	);
}

function Pay({ token }: { token: string }) {
	const pay = usePay(token);
	const { page } = pay;
	if (page.data) return <PayFlow pay={pay} data={page.data} />;
	if (page.isError) return <GuestPageError error={page.error} onRetry={() => void page.refetch()} notFound="link" />;
	return <GuestPageSkeleton kind="facts" />;
}
