import type { BusinessPermission, BusinessRole } from "@shared/domain/permissions";
import { deviceAccess, PERMISSION_RULES, permissionsAfterClosing, permissionsOfRole } from "@shared/domain/permissions";
import type { LedgerActor } from "@shared/domain/ledger/types";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
	/** いまの人の役割でできるか。画面を開く・中身を見せるかはこれで決める */
	can: (permission: BusinessPermission) => boolean;
	/** ボタンを出すか。共用端末では、店長の許しを取ればできること（予約を消すなど）も入る */
	canPress: (permission: BusinessPermission) => boolean;
	/** 共用端末で、押したあとに店長の番号が要る。useSubmit と apiFetch が扱うので、画面は見なくてよい */
	needsManager: (permission: BusinessPermission) => boolean;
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
	// 選んだ人が画面に行き渡ってから返す。先に返すと、続きの操作が «だれも選んでいない» まま履歴に残る
	useEffect(() => {
		if (isAskingOperator) return;
		waiting.current?.(operator !== null);
		waiting.current = null;
	}, [isAskingOperator, operator]);
	const close = useCallback(() => setIsAskingOperator(false), []);

	const permissions = useMemo(() => {
		const all = new Set(store.permissions);
		const granted = store.status === "closed" ? permissionsAfterClosing(all) : all;
		if (!isSharedDevice) return granted;
		// 端末に許したことと、その人の役割の両方にあるものだけ。だれも選んでいない間は «見る» だけ
		const role = operator ? permissionsOfRole(operator.role) : permissionsOfRole("viewer");
		return new Set(
			[...granted].filter(
				(permission) =>
					role.has(permission) &&
					// 店長の許しは書き込み 1 回に付く。読むだけの口では取れないので、本物の端末では開けない画面になる
					(isDemo || !permission.includes(":read") || PERMISSION_RULES[permission].device === "own"),
			),
		);
	}, [store.permissions, store.status, isSharedDevice, isDemo, operator]);

	const value = useMemo<StoreAccess>(() => {
		const isClosed = store.status === "closed";
		const canWithOperator = (permission: BusinessPermission) => permissions.has(permission);
		// だれも選んでいない共用端末では、押したあとに «だれ？» を聞く。先に消すと何ができる端末か分からない
		const canAfterAsking = (permission: BusinessPermission) =>
			permissions.has(permission) ||
			(isSharedDevice &&
				!isClosed &&
				operator === null &&
				store.permissions.includes(permission) &&
				permissionsOfRole("staff").has(permission));
		const can = operator || !isSharedDevice ? canWithOperator : canAfterAsking;
		const needsManager = (permission: BusinessPermission) => {
			if (!isSharedDevice || isClosed || !operator || !store.permissions.includes(permission)) return false;
			// お試しは、店長で入っていれば二度聞かない（本物の端末では、店長でも毎回聞く）
			if (isDemo && permissions.has(permission)) return false;
			return deviceAccess(permission, operator.role, "manager") === "ask_manager";
		};
		return {
			store,
			stores,
			isDemo,
			isSharedDevice,
			operator,
			role: isSharedDevice ? (operator?.role ?? null) : store.role,
			can,
			canPress: (permission) =>
				can(permission) || (needsManager(permission) && PERMISSION_RULES[permission].device === "manager"),
			needsManager,
			actor: operator
				? { kind: "staff", id: operator.id, name: operator.name }
				: { kind: "member", id: userId, name: userName },
			setOperator: (member, sessionToken) => {
				setStaffSession(sessionToken);
				setOperatorState(member);
				if (member) close();
			},
			requireOperator: () => {
				if (!isSharedDevice || operator) return Promise.resolve(true);
				setIsAskingOperator(true);
				return new Promise((resolve) => {
					waiting.current?.(false);
					waiting.current = resolve;
				});
			},
			isAskingOperator,
			openStaffPicker: () => setIsAskingOperator(true),
			closeStaffPicker: close,
		};
	}, [store, stores, isDemo, isSharedDevice, operator, permissions, userId, userName, isAskingOperator, close]);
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
	return useStore().canPress(permission) ? children : null;
}
