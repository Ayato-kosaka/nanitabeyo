import type { GuestDetail } from "@shared/contracts/guests";
import { Navigate, useParams } from "react-router";
import { GuestView } from "../../features/guests/GuestView";
import { useRead } from "../../features/guests/request";

export default function EmbedGuestScreen() {
	const { guestId = "" } = useParams();
	// 統合されたお客様は、統合先を開く（店舗の画面の住所へ移らないように、ここで先に替える）
	const { data } = useRead<GuestDetail>("guests", `/guests/${guestId}`);
	if (data && data.id !== guestId) return <Navigate to={`/embed/guests/${data.id}`} replace />;
	return <GuestView key={guestId} guestId={guestId} />;
}
