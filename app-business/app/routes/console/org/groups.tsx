import { ScreenOutline } from "../outline";

export default function GroupsScreen() {
	return (
		<ScreenOutline
			title="店のまとまり"
			lead="地域やブランドで店を束ね、まとめて人を割り当てます。"
			parts={[{ label: "まとまり", body: "店と、担当する人" }]}
		/>
	);
}
