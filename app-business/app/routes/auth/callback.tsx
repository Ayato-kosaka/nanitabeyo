import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useT } from "../../lib/i18n";
import { exchangeCode, resolveNextPath } from "../../lib/session";
import { LinkButton, Notice } from "../../ui";
import { AuthFrame } from "./frame";
import { authMessages } from "./messages";

/** Google・会社のアカウント・メールのリンクから戻る所 */
export default function AuthCallback() {
	const t = useT(authMessages);
	const navigate = useNavigate();
	const [params] = useSearchParams();
	const [hasFailed, setHasFailed] = useState(false);
	// code は 1 回しか使えない。effect が 2 回動いても 2 回目を送らない
	const isStarted = useRef(false);
	useEffect(() => {
		if (isStarted.current) return;
		isStarted.current = true;
		const code = params.get("code");
		if (!code) {
			setHasFailed(true);
			return;
		}
		void exchangeCode(code)
			.then((result) => {
				if (result.ok) void navigate(resolveNextPath(params.get("next")), { replace: true });
				else setHasFailed(true);
			})
			.catch(() => setHasFailed(true));
	}, [params, navigate]);
	return (
		<AuthFrame title={hasFailed ? t("signInTitle") : t("callbackWorking")}>
			{hasFailed && (
				<>
					<Notice tone="danger">{t("callbackFailed")}</Notice>
					<LinkButton variant="primary" to="/login">
						{t("tryAgain")}
					</LinkButton>
				</>
			)}
		</AuthFrame>
	);
}
