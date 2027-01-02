import { Navigate, Outlet, useLocation } from "react-router";
import { LineDown } from "../../features/org/LineDown";
import { useSession } from "../../lib/session";
import { ApiProvider } from "../../lib/query";
import { useMe } from "../../lib/store";
import { AccountFrame } from "../../shell/AccountFrame";
import { SecondFactorGate } from "../../shell/SecondFactorGate";
import { EmptyState, ErrorState, LinkTabs, SkeletonRows } from "../../ui";

/** 運営管理画面。店の権限とは別で、運営に登録された人だけが開ける（API も同じ判定をする） */
export default function OpsLayout() {
	const session = useSession();
	const { pathname } = useLocation();
	if (session.status === "loading") return null;
	if (session.status === "signed_out") return <Navigate to={`/login?next=${encodeURIComponent(pathname)}`} replace />;
	return (
		<ApiProvider>
			<AccountFrame>
				<OperatorOnly />
			</AccountFrame>
			<SecondFactorGate />
		</ApiProvider>
	);
}

function OperatorOnly() {
	const me = useMe();
	if (me.isPending) return <SkeletonRows />;
	if (!me.data) return <ErrorState error={me.error} onRetry={() => void me.refetch()} />;
	// 運営管理画面があることも、関係の無い人には教えない
	if (!me.data.isOperator) return <EmptyState title="ページが見つかりません" />;
	return (
		<>
			<div className="px-gutter pt-4 empty:hidden">
				<LineDown />
			</div>
			<LinkTabs
				label="運営管理画面"
				className="sticky top-0 z-10 h-tool border-b border-line bg-surface px-1"
				items={[
					{ to: "/ops", label: "本人確認" },
					{ to: "/ops/reviews", label: "店舗の申請" },
					{ to: "/ops/contents", label: "掲載内容" },
					{ to: "/ops/leads", label: "導入の申込み" },
					{ to: "/ops/ads", label: "投稿の募集" },
					{ to: "/ops/support", label: "お問い合わせ" },
					{ to: "/ops/shared", label: "画面の共有" },
					{ to: "/ops/announcements", label: "お知らせ" },
					{ to: "/ops/billing", label: "利用料" },
				]}
			/>
			<Outlet />
		</>
	);
}
