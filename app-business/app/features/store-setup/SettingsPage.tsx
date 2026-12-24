import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ErrorState, SkeletonRows } from "../../ui";

/** 読み込み中 → 失敗 → 中身。設定の画面はどれも同じ順で出す */
export function Loaded<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
	// 読み直しに失敗しても、いま見えている中身は残す
	if (query.data !== undefined) return <>{children(query.data)}</>;
	return query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows />;
}

/** 保存できなかった理由。帯は下にあるので、読める所（画面の上）に出す */
export function FormError({ text }: { text: string | null }) {
	return text ? (
		<p role="alert" className="mb-5 rounded-m border border-danger bg-danger-tint px-3.5 py-3 text-body text-danger">
			{text}
		</p>
	) : null;
}
