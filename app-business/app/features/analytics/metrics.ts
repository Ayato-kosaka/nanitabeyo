import type { DayFacts, DiscoveryCounts, DiscoveryDay } from "@shared/contracts/analytics";
import { FACT_METRICS, totalFacts, type FactMetric } from "@shared/domain/analytics";
import type { MetricStyle } from "./format";

/** 予約・来店の指標。計算式は domain/analytics（API と同じもの）、見せ方はここ */
export const FACT_STYLES: Record<FactMetric, MetricStyle & { isSparse?: boolean }> = {
	people: { unit: "people", isGoodUp: true },
	groups: { unit: "groups", isGoodUp: true },
	sales: { unit: "money", isGoodUp: true },
	spend: { unit: "money", isGoodUp: true },
	booked: { unit: "groups", isGoodUp: true },
	cancelRate: { unit: "percent", isGoodUp: false, isSparse: true },
	noShowRate: { unit: "percent", isGoodUp: false, isSparse: true },
	declined: { unit: "groups", isGoodUp: false, isSparse: true },
	occupancy: { unit: "percent", isGoodUp: true },
};
export const factOf = (metric: FactMetric, days: readonly DayFacts[]) => FACT_METRICS[metric](totalFacts(days));

export const DISCOVERY_METRICS = ["impressions", "pageViews", "contacts", "discoveryReservations"] as const;
export type DiscoveryMetric = (typeof DISCOVERY_METRICS)[number];
export const DISCOVERY_STYLES: Record<DiscoveryMetric, MetricStyle & { isSparse?: boolean }> = {
	impressions: { unit: "times", isGoodUp: true },
	pageViews: { unit: "times", isGoodUp: true },
	contacts: { unit: "times", isGoodUp: true },
	discoveryReservations: { unit: "groups", isGoodUp: true },
};
export const sumOf = (days: readonly DiscoveryDay[], key: keyof DiscoveryCounts) =>
	days.reduce((total, day) => total + day[key], 0);
export function discoveryOf(metric: DiscoveryMetric, days: readonly DiscoveryDay[]): number {
	switch (metric) {
		case "contacts":
			return sumOf(days, "mapOpens") + sumOf(days, "phoneCalls") + sumOf(days, "siteOpens");
		case "discoveryReservations":
			return sumOf(days, "reservations");
		case "impressions":
		case "pageViews":
			return sumOf(days, metric);
	}
}
