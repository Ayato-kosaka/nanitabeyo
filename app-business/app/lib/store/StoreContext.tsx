import type { BusinessPermission, BusinessRole } from "@shared/domain/permissions";
import { permissionsOfRole } from "@shared/domain/permissions";
import type { LedgerActor } from "@shared/domain/ledger/types";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { setStaffSession } from "../session";
import type { StaffMember, StoreSummary } from "./types";

export type StoreAccess = {
	store: StoreSummary;
	/** 切り替えられる店（自分に役割のある店） */
	stores: readonly StoreSummary[];
	isDemo: boolean;
	/** 店に置く共用の端末。押す人が番号で切り替わる */
	isSharedDevice: boolean;
	/** いま押している人。共用端末でだれも選んでいなければ null */
	operator: StaffMember | null;
	role: BusinessRole | null;
	can: (permission: BusinessPermission) => boolean;
	/** 台帳の履歴に残る «だれが» */
	actor: LedgerActor;
	setOperator: (member: StaffMember | null, sessionToken: string | null) => void;
	/**
	 * 共用端末で «だれ？» を出し、選び終わったら true。自分のログインなら、すぐ true。
	 * 書き込みを押したときだけ聞く（見るだけなら聞かない。混んでいるときに台帳が隠れるため）。
	 */
	requireOperator: () => Promise<boolean>;
	/** StaffGate が使う */
	isAskingOperator: boolean;
	openStaffPicker: () => void;
	closeStaffPicker: () => void;
};

const Context = createContext<StoreAccess | null>(null);

export function StoreProvider({
	store,
	stores,
	userName,
	userId,
	isDemo = false,
	isSharedDevice = false,
	initialOperator = null,
	children,
}: {
	store: StoreSummary;
	stores: readonly StoreSummary[];
	userId: string | null;
	userName: string | null;
	isDemo?: boolean;
	isSharedDevice?: boolean;
	initialOperator?: StaffMember | null;
	children: ReactNode;
}) {
	const [operator, setOperatorState] = useState<StaffMember | null>(initialOperator);
	const [isAskingOperator, setIsAskingOperator] = useState(false);
	const waiting = useRef<((isChosen: boolean) => void) | null>(null);
	const finish = useCallback((isChosen: boolean) => {
		setIsAskingOperator(false);
		waiting.current?.(isChosen);
		waiting.current = null;
	}, []);

	const permissions = useMemo(() => {
		const granted = new Set(store.permissions);
		if (!isSharedDevice) return granted;
		// 端末に許したことと、その人の役割の両方にあるものだけ。だれも選んでいない間は «見る» だけ
		const role = operator ? permissionsOfRole(operator.role) : permissionsOfRole("viewer");
		return new Set([...granted].filter((permission) => role.has(permission)));
	}, [store.permissions, isSharedDevice, operator]);

	const value = useMemo<StoreAccess>(() => {
		const canWithOperator = (permission: BusinessPermission) => permissions.has(permission);
		// だれも選んでいない共用端末では、押したあとに «だれ？» を聞く。先に消すと何ができる端末か分からない
		const canAfterAsking = (permission: BusinessPermission) =>
			permissions.has(permission) ||
			(isSharedDevice &&
				operator === null &&
				store.permissions.includes(permission) &&
				permissionsOfRole("staff").has(permission));
		return {
			store,
			stores,
			isDemo,
			isSharedDevice,
			operator,
			role: isSharedDevice ? (operator?.role ?? null) : store.role,
			can: operator || !isSharedDevice ? canWithOperator : canAfterAsking,
			actor: operator
				? { kind: "staff", id: operator.id, name: operator.name }
				: { kind: "member", id: userId, name: userName },
			setOperator: (member, sessionToken) => {
				setStaffSession(sessionToken);
				setOperatorState(member);
				if (member) finish(true);
			},
			requireOperator: () => {
				if (!isSharedDevice || operator) return Promise.resolve(true);
				waiting.current?.(false);
				setIsAskingOperator(true);
				return new Promise((resolve) => {
					waiting.current = resolve;
				});
			},
			isAskingOperator,
			openStaffPicker: () => setIsAskingOperator(true),
			closeStaffPicker: () => finish(false),
		};
	}, [store, stores, isDemo, isSharedDevice, operator, permissions, userId, userName, isAskingOperator, finish]);
	return <Context value={value}>{children}</Context>;
}

/** 現在の店と、できること。`const { store, can } = useStore();` */
export function useStore(): StoreAccess {
	const value = useContext(Context);
	if (!value) throw new Error("useStore は /app/:storeId の中でだけ使えます");
	return value;
}
export const useOptionalStore = () => useContext(Context);

/** 権限が無ければ何も出さない。押せないボタンを並べないために使う */
export function Can({ permission, children }: { permission: BusinessPermission; children: ReactNode }) {
	return useStore().can(permission) ? children : null;
}
