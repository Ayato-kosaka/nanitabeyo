import { useParams } from "react-router";
import { isWaitToken, useReservation, useWait } from "../../features/guest/api";
import { useGuestT } from "../../features/guest/format";
import { GuestPageError, GuestPageSkeleton } from "../../features/guest/GuestStates";
import { ManageReservation } from "../../features/guest/ManageReservation";
import { ManageWait } from "../../features/guest/ManageWait";
import { PageTitle } from "../../ui";

/** 予約の確認・変更・取消と、キャンセル待ちの確認。届いたリンクだけで開ける */
export default function GuestManageScreen() {
	const { token = "" } = useParams();
	const t = useGuestT();
	return (
		<>
			<PageTitle>{t("pageTitleManage")}</PageTitle>
			{isWaitToken(token) ? <Wait key={token} token={token} /> : <Reservation key={token} token={token} />}
		</>
	);
}

function Reservation({ token }: { token: string }) {
	const booking = useReservation(token);
	if (booking.data) {
		return <ManageReservation token={token} booking={booking.data} onChanged={() => void booking.refetch()} />;
	}
	if (booking.isError) {
		return <GuestPageError error={booking.error} onRetry={() => void booking.refetch()} notFound="link" />;
	}
	return <GuestPageSkeleton kind="facts" />;
}
function Wait({ token }: { token: string }) {
	const wait = useWait(token);
	if (wait.data) return <ManageWait token={token} wait={wait.data} onChanged={() => void wait.refetch()} />;
	if (wait.isError) return <GuestPageError error={wait.error} onRetry={() => void wait.refetch()} notFound="link" />;
	return <GuestPageSkeleton kind="facts" />;
}
