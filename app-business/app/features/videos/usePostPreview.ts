import type { VideoPreview } from "@shared/contracts/storeVideos";
import { useState } from "react";
import { isApiError } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { failureText, isStoppedPost } from "../photos/failure";
import { failureMessages } from "../photos/messages";
import { useWrite } from "../photos/useWrite";
import { videoMessages } from "./messages";

const QUIET = ["VIDEO_NOT_SUPPORTED", "VIDEO_UNAVAILABLE", "VALIDATION_FAILED"];

/** SNS の投稿の URL を、登録する前に確認する。登録できない理由は欄の下に表示する */
export function usePostPreview() {
	const t = useT(videoMessages);
	const failure = useT(failureMessages);
	const { write, isBusy } = useWrite();
	const [error, setError] = useState<string | null>(null);
	const refusal = (cause: unknown) => {
		if (!isApiError(cause)) return failureText(cause, failure);
		if (isStoppedPost(cause)) return t("stoppedPost");
		if ((cause.details as { reason?: string } | null)?.reason === "youtube_not_shorts") return t("notShorts");
		if (cause.code === "VIDEO_UNAVAILABLE") return t("unavailable");
		return QUIET.includes(cause.code ?? "") ? t("unsupported") : failureText(cause, failure);
	};
	const check = async (url: string): Promise<VideoPreview | null> => {
		setError(null);
		if (url.trim() === "") {
			setError(t("unsupported"));
			return null;
		}
		const result = await write<VideoPreview>("POST", "/videos/preview", { url: url.trim() }, QUIET);
		if (result.ok) return result.data;
		if (result.error) setError(refusal(result.error));
		return null;
	};
	return { check, isBusy, error, refuse: (cause: unknown) => setError(refusal(cause)) };
}
