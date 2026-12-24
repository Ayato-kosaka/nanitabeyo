import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { useT } from "../../lib/i18n";
import { updatePassword, useSession } from "../../lib/session";
import { Button, Field, Input, showToast } from "../../ui";
import { AuthFrame } from "./frame";
import { authMessages, failureMessages } from "./messages";

/** パスワードを決め直す（メールのリンクを開いたあと） */
export default function PasswordScreen() {
	const t = useT(authMessages);
	const failure = useT(failureMessages);
	const session = useSession();
	const navigate = useNavigate();
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	if (session.status === "loading") return null;
	if (session.status === "signed_out") return <Navigate to="/login" replace />;
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (password.length < 12) return setError(t("shortPassword"));
		setIsBusy(true);
		const result = await updatePassword(password);
		setIsBusy(false);
		if (!result.ok) return setError(failure(result.reason));
		showToast({ message: t("passwordSaved") });
		void navigate("/app", { replace: true });
	};
	return (
		<AuthFrame title={t("newPassword")}>
			<form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
				<Field label={t("newPassword")} hint={t("passwordHint")} error={error}>
					<Input
						type="password"
						name="password"
						autoComplete="new-password"
						value={password}
						onChange={(event) => {
							setPassword(event.target.value);
							setError(null);
						}}
					/>
				</Field>
				<Button type="submit" variant="primary" size="l" isFullWidth isBusy={isBusy}>
					{t("savePassword")}
				</Button>
			</form>
		</AuthFrame>
	);
}
