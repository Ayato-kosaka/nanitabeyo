import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { apiFetch } from "../../lib/api";
import { EmptyState, SkeletonRows } from "../../ui";

/** 60 秒で切れる 1 回だけの合言葉（#launch=…）を、この画面だけに効く鍵に替える */
export default function EmbedLaunchScreen() {
	const { connectionId = "" } = useParams();
	const navigate = useNavigate();
	const [hasFailed, setHasFailed] = useState(false);
	const isStarted = useRef(false);
	useEffect(() => {
		if (isStarted.current) return;
		isStarted.current = true;
		const launch = new URLSearchParams(location.hash.slice(1)).get("launch");
		// 合言葉を履歴と画面の住所に残さない
		history.replaceState(null, "", location.pathname);
		if (!launch) {
			setHasFailed(true);
			return;
		}
		void apiFetch<{ path: string }>(`/v1/partner/embed/connections/${encodeURIComponent(connectionId)}/exchange`, {
			method: "POST",
			isPublic: true,
			body: { launch },
		})
			.then(({ path }) => navigate(path.startsWith("/embed/") ? path : "/embed/ledger", { replace: true }))
			.catch(() => setHasFailed(true));
	}, [connectionId, navigate]);
	return hasFailed ? (
		<EmptyState title="開けませんでした" body="この画面を閉じて、レジからもう一度開いてください。" />
	) : (
		<SkeletonRows />
	);
}
