import { useParams } from "react-router";
import { CallDetail } from "../../features/voice/CallDetail";

export default function CallScreen() {
	const { callId = "" } = useParams();
	return <CallDetail callId={callId} />;
}
