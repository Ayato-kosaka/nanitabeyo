import { index, layout, prefix, route, type RouteConfig } from "@react-router/dev/routes";

/**
 * #2197 URL の表。画面のファイルは 1 つずつ分かれていて、担当者は自分のファイルだけを直す。
 * 権限・メニューの並びは app/nav/screens.ts。
 */
export default [
	// 紹介（事前に HTML にする。JS は、見本の台帳の demo だけに載せる）
	index("routes/lp/home.tsx"),
	route("features", "routes/lp/features.tsx"),
	route("demo", "routes/lp/demo.tsx"),
	route("pricing", "routes/lp/pricing.tsx"),
	route("flow", "routes/lp/flow.tsx"),
	route("terms", "routes/lp/terms.tsx"),
	route("privacy", "routes/lp/privacy.tsx"),
	route("tokushoho", "routes/lp/tokushoho.tsx"),
	route("robots.txt", "routes/lp/robots.ts"),
	route("sitemap.xml", "routes/lp/sitemap.ts"),
	route("404", "routes/not-found-static.tsx"),

	// 入る前
	route("login", "routes/auth/login.tsx"),
	route("auth/callback", "routes/auth/callback.tsx"),
	route("invite/:token", "routes/auth/invite.tsx"),
	route("account/password", "routes/auth/password.tsx"),

	// 店の人が使う画面
	layout("routes/console/session-layout.tsx", [
		route("app", "routes/console/choose-store.tsx"),
		route("app/start", "routes/console/start.tsx"),
		route("app/ai-connect", "routes/console/ai-connect.tsx"),
		layout("routes/console/account-layout.tsx", [
			route("app/me", "routes/console/me/settings.tsx"),
			route("app/help", "routes/console/me/help.tsx"),
			route("app/notifications", "routes/console/me/notifications.tsx"),
			route("app/org", "routes/console/org/layout.tsx", [
				index("routes/console/org/stores.tsx"),
				route("members", "routes/console/org/members.tsx"),
				route("roles", "routes/console/org/roles.tsx"),
				route("groups", "routes/console/org/groups.tsx"),
				route("billing", "routes/console/org/billing.tsx"),
				route("payouts", "routes/console/org/payouts.tsx"),
				route("profile", "routes/console/org/profile.tsx"),
				route("security", "routes/console/org/security.tsx"),
				route("audit", "routes/console/org/audit.tsx"),
				route("leave", "routes/console/org/leave.tsx"),
			]),
		]),
		route("app/:storeId", "routes/console/store-layout.tsx", [
			index("routes/console/home.tsx"),
			route("ledger", "routes/console/ledger/layout.tsx", [
				index("routes/console/ledger/timeline.tsx"),
				route("list", "routes/console/ledger/list.tsx"),
				route("floor", "routes/console/ledger/floor.tsx"),
				route("calendar", "routes/console/ledger/calendar.tsx"),
			]),
			route("reservations/new", "routes/console/ledger/reservation-new.tsx"),
			route("reservations/:reservationId", "routes/console/ledger/reservation.tsx"),
			route("seating", "routes/console/ledger/seating.tsx"),
			route("availability", "routes/console/ledger/availability.tsx"),
			route("waitlist", "routes/console/ledger/waitlist.tsx"),
			route("notes", "routes/console/ledger/notes.tsx"),
			route("print", "routes/console/ledger/print.tsx"),
			route("inbox", "routes/console/inbox.tsx"),
			route("calls", "routes/console/calls.tsx"),
			route("calls/try", "routes/console/calls-try.tsx"),
			route("calls/:callId", "routes/console/call.tsx"),
			route("guests", "routes/console/guests.tsx"),
			route("guests/:guestId", "routes/console/guest.tsx"),

			route("page", "routes/console/shop/page.tsx"),
			route("page/basic", "routes/console/shop/basic.tsx"),
			route("page/hours", "routes/console/shop/hours.tsx"),
			route("page/calendar", "routes/console/shop/holidays.tsx"),
			route("photos", "routes/console/shop/photos.tsx"),
			route("videos", "routes/console/shop/videos.tsx"),
			route("news", "routes/console/shop/news.tsx"),
			route("voices", "routes/console/shop/voices.tsx"),
			route("links", "routes/console/shop/links.tsx"),
			route("verify", "routes/console/shop/verify.tsx"),
			route("menus", "routes/console/shop/menus.tsx"),
			route("menus/import", "routes/console/shop/menu-import.tsx"),
			route("menus/new", "routes/console/shop/dish.tsx", { id: "dish-new" }),
			route("menus/:itemId", "routes/console/shop/dish.tsx"),
			route("courses", "routes/console/shop/courses.tsx"),

			route("analytics", "routes/console/insights/analytics.tsx"),
			route("analytics/discovery", "routes/console/insights/discovery.tsx"),
			route("analytics/reservations", "routes/console/insights/reservations.tsx"),
			route("reports/day", "routes/console/insights/day-report.tsx"),
			route("exports", "routes/console/insights/exports.tsx"),
			route("ads", "routes/console/insights/ads.tsx"),
			route("ads/new", "routes/console/insights/ad-new.tsx"),
			route("ads/:adId", "routes/console/insights/ad.tsx"),
			route("coupons", "routes/console/insights/coupons.tsx"),

			...prefix("settings", [
				index("routes/console/settings/index.tsx"),
				route("reception", "routes/console/settings/reception.tsx"),
				route("floor", "routes/console/settings/floor.tsx"),
				route("messages", "routes/console/settings/messages.tsx"),
				route("notifications", "routes/console/settings/notifications.tsx"),
				route("staff", "routes/console/settings/staff.tsx"),
				route("payments", "routes/console/settings/payments.tsx"),
				route("integrations", "routes/console/settings/integrations.tsx"),
				route("pos", "routes/console/settings/pos.tsx"),
				route("ai", "routes/console/settings/ai.tsx"),
				route("voice", "routes/console/settings/voice.tsx"),
				route("import", "routes/console/settings/import.tsx"),
			]),
		]),
	]),

	// 提携する POS の中に出す画面（1 回だけ使える合言葉で開く。左と上の枠を出さない）
	route("embed", "routes/embed/layout.tsx", [
		route("c/:connectionId", "routes/embed/launch.tsx"),
		route("ledger", "routes/embed/ledger.tsx"),
		route("reservations/new", "routes/embed/reservation-new.tsx"),
		route("reservations/:reservationId", "routes/embed/reservation.tsx"),
		route("guests/:guestId", "routes/embed/guest.tsx"),
	]),

	// 客が開くページ
	layout("routes/guest/layout.tsx", [
		route("r/:slug", "routes/guest/booking.tsx"),
		route("m/:token", "routes/guest/manage.tsx"),
		route("pay/:token", "routes/guest/pay.tsx"),
	]),

	// 運営
	route("ops", "routes/ops/layout.tsx", [
		index("routes/ops/verifications.tsx"),
		route("reviews", "routes/ops/reviews.tsx"),
		route("contents", "routes/ops/contents.tsx"),
		route("leads", "routes/ops/leads.tsx"),
		route("ads", "routes/ops/ads.tsx"),
		route("ads/:campaignId", "routes/ops/ad.tsx"),
		route("billing", "routes/ops/billing.tsx"),
		route("support", "routes/ops/support.tsx"),
		route("shared", "routes/ops/shared.tsx"),
		route("announcements", "routes/ops/announcements.tsx"),
	]),

	// 部品の見本。VITE_ENABLE_DEV_TOOLS の無いビルドでは 404 を出す
	route("dev/ui", "routes/dev/ui.tsx"),
	route("*", "routes/not-found.tsx"),
] satisfies RouteConfig;
