/** 一般向けサイトの英語の文。見出しと紹介文は、アプリの共有画像（scripts/og/build.mjs）と同じ言い方に揃える */
export default {
	appName: "CraveCatch",
	title: "CraveCatch | Pick a dish, find where to eat in Japan",
	description:
		"Choose one dish photo that looks good and see restaurants nearby that serve it. Get ideas for who you are with, or vote with friends. Free, for restaurants in Japan.",
	ogImageAlt:
		"CraveCatch. Skip the comparing, just pick a dish. Next to it, the app screen for choosing a place and a time of day.",
	skip: "Skip to content",
	nav: { label: "On this page", how: "How it works", faq: "FAQ", business: "For restaurants", language: "Language" },
	get: {
		header: "Get the app",
		appStore: "Download on the App Store",
		appStoreSize: [144, 48],
		googlePlay: "Get it on Google Play",
		web: "Search in your browser, no app needed",
		qr: "Scan with your phone camera to open the store.",
	},
	hero: {
		title: ["Skip the comparing,", "just pick a dish."],
		lead: "Choose one dish photo and see restaurants nearby that serve it.",
		note: "Free. For restaurants in Japan.",
		pick: "Choose a dish to change the app screen",
		screen: (dish) =>
			`The recommended dishes screen, showing a photo card for ${dish.toLowerCase()} and a “Choose this!” button`,
	},
	dishes: { nabe: "Hot pot", yakitori: "Yakitori", pasta: "Pasta", sashimi: "Sashimi", "steak-frites": "Steak" },
	how: {
		title: ["From a photo to a restaurant."],
		steps: [
			{
				title: "Say where, when and with whom",
				body: "Use your current location or enter a station. Then choose breakfast, lunch, dinner or late night.",
				alt: "The search screen, with “Current location” and “Dinner” selected",
			},
			{
				title: "Pick the dish you want",
				body: "Photos of dishes that fit your plans appear. Swipe left or right and choose one.",
				alt: "A dish card that says “Grilled skewers, a few at a time”, with a “Choose this!” button",
			},
			{
				title: "Find a restaurant and go",
				body: "Nearby restaurants appear with photos of the food. When you like one, open the map and head over.",
				alt: "A nearby restaurant, shown with its name and a photo of yakitori",
			},
		],
	},
	scene: {
		title: ["For the nights when", "“anything is fine.”"],
		body: "Tell the app who you are with, and it suggests dishes that suit the occasion, from a quick meal alone to dinner with the family.",
		list: ["Solo", "Date", "With friends", "With family", "Drinks or a party"],
		more: "You can also filter by budget and type of food.",
		alt: "On a street at dusk, one person holds a phone while another points at a dish on the screen",
	},
	vote: {
		title: ["Can’t decide?", "Put it to a vote."],
		body: [
			"Send your shortlist as a link. Friends choose “Like” or “Pass” for each dish in their browser, without installing the app.",
			"Dishes are ranked by likes, and you can look for nearby restaurants right from the results.",
		],
		alt: "The voting screen, showing a photo of sashimi with “Pass” and “Like” buttons",
		resultAlt: "The voting results, with sashimi first and steak second",
	},
	saved: {
		title: ["Keep a list of", "what to eat next."],
		body: [
			"Save any dish that catches your eye. You can also save a restaurant and its dish from the link to a video you saw on social media.",
			"Look back at your dishes as a list, on a map or on a calendar. Mark them as “Eaten” to keep a record.",
		],
		alt: "Saved dishes in three columns of photos, marked “Want to eat” or “Eaten”",
	},
	order: {
		title: ["Money does not", "change the order."],
		body: "We do not take payment from restaurants to move them up in the search results. The order depends on distance, whether the restaurant is open, and how people rate and respond to its dishes.",
	},
	languages: {
		title: ["Available in", "eight languages."],
		body: "Choose dishes together with friends from abroad, each in your own language. The restaurants are all in Japan.",
		alt: "Seen from above, two people reach with chopsticks for bowls and small plates on a wooden table",
	},
	faq: {
		title: "Frequently asked questions",
		items: [
			["free", "Is it free?", "Yes. Both the app and the browser version are free."],
			[
				"account",
				"Do I need an account?",
				"Not to look for dishes and restaurants. You need to log in to look back at the dishes you saved.",
			],
			["area", "Which areas are covered?", "Restaurants in Japan. Restaurants in other countries are not covered."],
			[
				"report",
				"What if the information about a restaurant is wrong?",
				"Choose “Report incorrect info” on the restaurant page. We review every report before making a correction.",
			],
		],
		business: "I run a restaurant in Japan. Can I be listed?",
		businessAnswer: (link) => `Yes. Please apply from the ${link("page for restaurants")} (in Japanese).`,
	},
	business: {
		title: "For restaurants in Japan",
		body: "Add your menu and photos, and accept reservations online.",
		link: "Information for restaurants (in Japanese)",
	},
	last: {
		title: "What will you eat today?",
		alt: "A narrow street of restaurants with lanterns and shop curtains lit at dusk after rain",
	},
	footer: {
		label: "Legal",
		terms: "Terms of Service",
		privacy: "Privacy Policy",
		sample: "Photos are for illustration. The restaurants and dishes in the app screens are samples.",
		trademarks:
			"Apple and the Apple logo are trademarks of Apple Inc., registered in the U.S. and other countries and regions. App Store is a service mark of Apple Inc. Google Play and the Google Play logo are trademarks of Google LLC.",
	},
	notFound: {
		title: "Page not found",
		body: "The address may have changed, or the page may have been removed.",
		link: "Go to the home page",
	},
};
