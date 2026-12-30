import { Outlet } from "react-router";
import { AccountFrame } from "../../shell/AccountFrame";

/** 会社・個人設定・通知・ヘルプ。画面を移っても、上部バーと左の移動を作り直さない */
export default function AccountLayout() {
	return (
		<AccountFrame hasNav>
			<Outlet />
		</AccountFrame>
	);
}
