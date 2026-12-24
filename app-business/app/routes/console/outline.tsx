import { useMatches } from "react-router";
import { findScreen } from "../../nav/screens";
import { List, ListRow, Page } from "../../ui";

/**
 * 担当者が中身に置き換えるまでの仮の画面。«ここで何ができる画面か» を、実際の題と並びで見せる。
 * 置き換えるときは、このファイルを使わずに Page から組み立てる。
 */
export function ScreenOutline({
	title,
	lead,
	parts,
}: {
	title: string;
	lead: string;
	parts: readonly { label: string; body: string }[];
}) {
	const pathname = useMatches().at(-1)?.pathname ?? "";
	return (
		<Page title={title} lead={lead}>
			<div data-screen-outline={findScreen(pathname)?.path ?? ""} className="max-w-form">
				<List label={title}>
					{parts.map((part) => (
						<ListRow key={part.label} title={part.label} description={part.body} />
					))}
				</List>
			</div>
		</Page>
	);
}
