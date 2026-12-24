import { useParams } from "react-router";
import { GuestView } from "../../features/guests/GuestView";

export default function GuestScreen() {
	const { guestId = "" } = useParams();
	// 人が替わったら、開いていた連絡先と窓を持ち越さない
	return <GuestView key={guestId} guestId={guestId} />;
}
