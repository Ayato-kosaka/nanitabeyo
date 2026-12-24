import { useParams } from "react-router";
import { BookingClosed } from "../../features/guest/BookingClosed";
import { BookingFlow } from "../../features/guest/BookingFlow";
import { useBookingPage } from "../../features/guest/api";
import { useGuestT } from "../../features/guest/format";
import { GuestPageError, GuestPageSkeleton } from "../../features/guest/GuestStates";
import { PageTitle } from "../../ui";

/** アプリを持たない客が、店のリンクや QR から開く予約ページ */
export default function GuestBookingScreen() {
	const { slug = "" } = useParams();
	const t = useGuestT();
	const page = useBookingPage(slug);
	if (page.data) {
		return (
			<>
				<PageTitle>{t("pageTitleBook", { store: page.data.storeName })}</PageTitle>
				{page.data.state === "open" ? <BookingFlow page={page.data} /> : <BookingClosed page={page.data} />}
			</>
		);
	}
	if (page.isError) return <GuestPageError error={page.error} onRetry={() => void page.refetch()} notFound="store" />;
	return <GuestPageSkeleton />;
}
