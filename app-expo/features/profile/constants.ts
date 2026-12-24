export interface BidItem {
	id: string;
	restaurantName: string;
	bidAmount: number;
	remainingDays: number;
	status: "active" | "completed" | "refunded";
	restaurantImageUrl: string;
	imageUrl: string;
}

export interface EarningItem {
	id: string;
	dishName: string;
	earnings: number;
	status: "paid" | "pending";
	imageUrl: string;
}
