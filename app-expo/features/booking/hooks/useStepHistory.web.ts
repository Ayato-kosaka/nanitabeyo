import { useNavigation } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { lastOf, type StepHistory, type StepOptions, type Trail } from "@/features/booking/hooks/stepTrail";

/** `id` は expo-router がこのルートに付けた識別子。同じ値を引き継ぎ、同じルートの中の移動であることを示す */
type Entry = { id?: string; bookingSteps?: string[] } | null;
const entryOf = () => window.history.state as Entry;
/**
 * いまの履歴へ、開いている画面の並びを書く。
 *
 * #2236 【バグ】expo-router は、戻る操作や画面の切り替えのたびに履歴の中身を `{ id }` だけに書き直し、並びを消す。
 * 消えたままだと、途中の画面へ戻る操作で最初の画面まで戻る。
 */
const stamp = (steps: readonly string[]) =>
	window.history.replaceState({ ...entryOf(), bookingSteps: steps }, "", window.location.href);
/**
 * 途中の画面で再読み込みされた場合の、再読み込みの前の履歴。
 *
 * #2236 【バグ】再読み込みの後は最初の画面を表示するが、履歴には途中の画面が残り、次の「戻る」を押しても何も変わらなかった。
 * expo-router は起動の直後に履歴の中身を書き直すため、このファイルを読み込んだ時点で控える。使うのは 1 回だけ
 */
let reloaded = typeof window === "undefined" ? null : { entry: entryOf(), href: window.location.href };
/** popstate が届かない場合に、手続きを止めない上限 */
const REWIND_MS = 500;

/**
 * 1 つのルートの中で画面を切り替える予約の手続きで、ブラウザーの戻る・スワイプを 1 画面ずつにする。
 *
 * #2236 【設計】画面を進めるたびに、同じ URL のまま履歴を 1 つ積む。URL を変えると、途中の画面を URL で直接開けてしまい、
 * 確保した席が無いのに連絡先を求める画面ができる。同じルートの中の移動は expo-router に渡さない（ルートの作り直しを防ぐ）。
 */
export function useStepHistory<S extends string>({
	initial,
	onLeave,
	onMove,
	canReopen,
}: StepOptions<S>): StepHistory<S> {
	const [trail, setTrail] = useState(initial);
	const now = useRef(trail);
	const latest = useRef({ onLeave, onMove, canReopen });
	latest.current = { onLeave, onMove, canReopen };
	const navigation = useNavigation();
	const routeId = useRef<string | undefined>(undefined);
	const isLeft = useRef(false);
	const rewound = useRef<(() => void) | null>(null);

	const show = useCallback((next: Trail<S>) => {
		latest.current.onMove?.();
		now.current = next;
		setTrail(next);
	}, []);
	const push = useCallback((before: Trail<S>, next: Trail<S>) => {
		routeId.current = entryOf()?.id;
		if (next.length > before.length) stamp(before);
		for (let depth = before.length; depth < next.length; depth++) {
			window.history.pushState({ ...entryOf(), bookingSteps: next.slice(0, depth + 1) }, "", window.location.href);
		}
	}, []);
	/** 履歴だけを戻す。表示する画面は、呼び出し側が決める */
	const rewind = useCallback((count: number): Promise<void> => {
		if (count <= 0) return Promise.resolve();
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				rewound.current = null;
				resolve();
			};
			const timer = setTimeout(done, REWIND_MS);
			rewound.current = done;
			window.history.go(-count);
		});
	}, []);

	useEffect(() => {
		isLeft.current = false;
		// 途中の画面から始める場合（通知の「キャンセルする」など）も、最初の画面へ戻れるようにする
		const begin = () => push([now.current[0]], now.current);
		const onPop = (event: PopStateEvent) => {
			// `history.state` は、先に動く expo-router の処理が書き直した後の値になる（Chrome は capture を優先しない）
			const entry = event.state as Entry;
			const next = (entry?.bookingSteps ?? [now.current[0]]) as unknown as Trail<S>;
			if (entry?.id !== routeId.current || next[0] !== now.current[0]) return;
			stamp(next);
			// 規約などの画面から戻ってきた場合は、画面を切り替えるのは expo-router。ここでは並びだけを合わせる
			if (navigation.isFocused() && (rewound.current || next.length !== now.current.length))
				event.stopImmediatePropagation();
			if (rewound.current) return rewound.current();
			if (next.length === now.current.length) return;
			if (next.length > now.current.length && latest.current.canReopen?.(lastOf(next)) === false) window.history.back();
			else show(next);
		};
		window.addEventListener("popstate", onPop, { capture: true });
		const { entry, href } = reloaded ?? {};
		reloaded = null;
		const leftover = href === window.location.href ? (entry?.bookingSteps?.length ?? 1) - 1 : 0;
		if (leftover > 0) {
			const id = entryOf()?.id;
			routeId.current = entry?.id;
			void rewind(leftover).then(() => {
				if (isLeft.current) return;
				// 移った先の履歴には、再読み込みの前の識別子が残っている
				window.history.replaceState({ ...entryOf(), id }, "", window.location.href);
				begin();
			});
		} else begin();
		return () => {
			isLeft.current = true;
			window.removeEventListener("popstate", onPop, { capture: true });
		};
	}, [navigation, push, rewind, show]);

	const open = useCallback(
		(...steps: S[]) => {
			// 通信を待つ間に、利用者がこの画面を離れていた
			if (isLeft.current) return;
			const before = now.current;
			const next: Trail<S> = [before[0], ...steps];
			show(next);
			if (next.length < before.length) void rewind(before.length - next.length);
			else push(before, next);
		},
		[push, rewind, show],
	);
	const back = useCallback(() => {
		if (now.current.length > 1) window.history.back();
		else latest.current.onLeave();
	}, []);
	const finish = useCallback(() => rewind(now.current.length - 1), [rewind]);
	return { step: lastOf(trail), open, back, finish };
}
