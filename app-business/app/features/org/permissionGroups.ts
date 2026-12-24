import type { BusinessPermission } from "@shared/domain/permissions";

/** 役割の表に並べる順。店の人が 「何の話か」 で探せるように、権限を用事でまとめる */
export const PERMISSION_GROUPS: readonly { label: string; permissions: readonly BusinessPermission[] }[] = [
	{
		label: "予約と台帳",
		permissions: [
			"reservation:read",
			"reservation:write",
			"reservation:cancel",
			"reservation:delete",
			"seating:write",
			"seating:freeze",
			"reception:pause",
		],
	},
	{
		label: "お客様",
		permissions: [
			"guest:read",
			"guest:read_contact",
			"guest:read_sensitive",
			"guest:write",
			"guest:block",
			"guest:merge",
			"guest:export",
			"guest:erase",
		],
	},
	{
		label: "メニューと店舗ページ",
		permissions: ["menu:sold_out", "menu:write", "store_profile:write", "store:publish", "post:reply"],
	},
	{
		label: "店舗の設定",
		permissions: [
			"booking_settings:write",
			"floor:write",
			"message_template:write",
			"staff:write",
			"device:write",
			"integration:write",
			"data:import",
		],
	},
	{ label: "電話", permissions: ["voice:read", "voice:listen", "voice:settings"] },
	{
		label: "分析と集客",
		permissions: ["analytics:read", "analytics:read_sales", "coupon:write", "ads:write", "ads:pay"],
	},
	{
		label: "決済",
		permissions: [
			"guest_payment:read",
			"guest_payment:charge",
			"guest_payment:refund",
			"payment_policy:write",
			"billing:read",
			"billing:write",
			"payout:read",
			"payout_account:write",
		],
	},
	{
		label: "会社",
		permissions: [
			"member:read",
			"member:invite",
			"member:write",
			"audit:read",
			"security:write",
			"store:create",
			"store:verify",
			"store:close",
			"organization:write",
			"organization:close",
			"owner:transfer",
			"agreement:sign",
			"ai_connection:create",
			"ai_connection:manage",
		],
	},
];
