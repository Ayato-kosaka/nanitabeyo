import { useSearchParams } from "react-router";
import { AiConsent } from "../../features/ai-access/AiConsent";

/** AI サービスの画面から移動して開く。URL は api の mcp.config.ts（consentPage）が決めている */
export default function AiConnectScreen() {
	const [params] = useSearchParams();
	return <AiConsent requestId={params.get("request") ?? ""} />;
}
