import type { BusinessPermission, BusinessRole } from "@shared/domain/permissions";

/** `GET /v1/business/me` の返事。画面が «何を出すか» を決める材料はこれだけ */
export type Me = {
	user: { id: string; email: string | null; name: string | null };
	secondFactor: { isEnrolled: boolean; isRequired: boolean };
	organizations: readonly { id: string; name: string; permissions: readonly BusinessPermission[] }[];
	stores: readonly StoreSummary[];
	/** 運営の人だけ true。/ops を開ける */
	isOperator: boolean;
};

export type StoreStatus = "active" | "unverified" | "practice" | "paused" | "closed";
export type StoreSummary = {
	id: string;
	name: string;
	organizationId: string;
	organizationName: string;
	status: StoreStatus;
	/** この店での一番上の役割（表示用）。判定は permissions */
	role: BusinessRole | null;
	permissions: readonly BusinessPermission[];
	timeZone: string;
	/** 営業日が切り替わる時刻。29 なら翌朝 5 時より前は前の日 */
	dayEndHour: number;
	/** 受付箱の «まだ見ていない» 件数。店の切替の一覧にも出す */
	openInboxCount: number;
};

/** 店の名簿の 1 人（`GET /v1/business/stores/:id/staff-roster`） */
export type StaffMember = { id: string; name: string; role: BusinessRole; pinLength: 4 | 6 };
