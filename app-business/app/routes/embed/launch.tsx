import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { embedMessages } from "../../features/partner/embed/messages";
import { openEmbed, type OpenFailure } from "../../features/partner/embed/session";
import { useT } from "../../lib/i18n";
import { EmptyState, SkeletonRows } from "../../ui";

/** 60 秒・1 回だけの起動用の値（#launch=…）を、この画面だけに効く接続に替える */
export default function EmbedLaunchScreen() {
	const t = useT(embedMessages);
	const { connectionId = "" } = useParams();
	const navigate = useNavigate();
	const [failure, setFailure] = useState<OpenFailure | null>(null);
	const isStarted = useRef(false);
	useEffect(() => {
		if (isStarted.current) return;
		isStarted.current = true;
		const launch = new URLSearchParams(location.hash.slice(1)).get("launch");
		// 起動用の値を、履歴と住所の欄に残さない
		history.replaceState(history.state, "", location.pathname + location.search);
		if (!launch) {
			setFailure("expired");
			return;
		}
		void openEmbed(connectionId, launch).then((opened) => {
			if (typeof opened === "string") setFailure(opened);
			else {
				const path = opened.path.startsWith("/embed/") ? opened.path : "/embed/ledger";
				void navigate(path, { replace: true, state: { isFirst: true } });
			}
		});
	}, [connectionId, navigate]);
	return failure ? (
		<EmptyState title={t("failedTitle")} body={t(failure)} />
	) : (
		<div aria-busy aria-label={t("opening")}>
			<SkeletonRows />
		</div>
	);
}
