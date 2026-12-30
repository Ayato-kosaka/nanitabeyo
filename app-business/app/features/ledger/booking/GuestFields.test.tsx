import { emptyDemoStore } from "@shared/domain/ledger/demo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import type { GuestMatch } from "../../../offline";
import { emptyDraft, guestPatch, releasePatch, type BookingDraft } from "./draft";
import { GuestFields } from "./GuestFields";

const GUEST: GuestMatch = {
	id: "g1",
	name: "鈴木 一郎",
	phoneE164: "+819000001234",
	phoneLast4: "1234",
	email: "ichiro@example.com",
	visitCount: 3,
	noShowCount: 0,
	lastVisitMs: null,
	allergies: [],
	tags: [],
	isVip: false,
	isBlocked: false,
	preferences: null,
	note: null,
};
vi.mock("../../../offline", () => ({ useLedgerReads: () => ({ findGuests: async () => [GUEST] }) }));
vi.mock("../../../lib/store", () => ({ useStore: () => ({ store: { id: "s1" }, can: () => true }) }));

function Screen() {
	const [guest, setGuest] = useState<GuestMatch | null>(null);
	const [patch, setPatch] = useState<Partial<BookingDraft>>({});
	return (
		<GuestFields
			state={emptyDemoStore({ serviceDate: "2027-01-06" })}
			draft={{ ...emptyDraft({ partySize: 2, minute: 1020, tableId: null }), ...patch }}
			guest={guest}
			onChange={(next) => setPatch((now) => ({ ...now, ...next }))}
			onPick={(next) => {
				setGuest(next);
				setPatch((now) => ({ ...now, ...(next ? guestPatch(now, next) : releasePatch(now, guest)) }));
			}}
			errors={{}}
		/>
	);
}

const email = () => screen.getByLabelText(/^メールアドレス/);
it("#2267 選択したお客様のメールアドレスを初期値にする。解除すると、別のお客様に通知が届かないように消す", async () => {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Screen />
		</QueryClientProvider>,
	);
	expect(email()).toHaveAccessibleName(/任意/);
	fireEvent.change(screen.getByLabelText(/^電話番号/), { target: { value: "090-0000-1234" } });
	await screen.findByTestId("guest-card");
	expect(email()).toHaveValue("ichiro@example.com");
	fireEvent.click(screen.getByRole("button", { name: "別の顧客を選択する" }));
	expect(email()).toHaveValue("");
	// 担当者が入力したメールアドレスは消さない
	const typed = { email: "new@example.com" };
	expect(releasePatch(typed, GUEST)).not.toHaveProperty("email");
	expect(guestPatch(typed, { ...GUEST, email: null })).toMatchObject(typed);
});

it("電話番号から選択したお客様を「別の方」で解除した後に、同じお客様を選択し直さない", async () => {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<Screen />
		</QueryClientProvider>,
	);
	fireEvent.change(screen.getByLabelText(/^電話番号/), { target: { value: "090-0000-1234" } });
	await screen.findByTestId("guest-card");
	fireEvent.click(screen.getByRole("button", { name: "別の顧客を選択する" }));
	await new Promise((resolve) => setTimeout(resolve, 600));
	expect(screen.queryByTestId("guest-card")).toBeNull();
	await waitFor(() => expect(screen.getByLabelText(/^電話番号/)).toHaveValue("090-0000-1234"));
});
