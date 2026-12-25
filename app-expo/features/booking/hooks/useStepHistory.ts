import { useNavigation, usePreventRemove } from "@react-navigation/native";
import { useCallback, useRef, useState } from "react";
import { lastOf, withoutLast, type StepHistory, type StepOptions } from "@/features/booking/hooks/stepTrail";
import { useAndroidHardwareBack } from "@/hooks/useAndroidHardwareBack";

/**
 * 1 つのルートの中で画面を切り替える予約の手続きで、戻る操作をどれも 1 画面ずつにする。
 *
 * #2236 【設計】画面の左上の戻る・iOS の端からのスワイプ・Android のシステムの戻るは、それぞれ別の経路で届く。
 * 1 つでも受け取らないと、入力の途中で店舗詳細まで戻り、内容が失われる。ブラウザーの戻るは `.web.ts` が受け持つ。
 */
export function useStepHistory<S extends string>({ initial, onLeave, onMove }: StepOptions<S>): StepHistory<S> {
	const [trail, setTrail] = useState(initial);
	const latest = useRef({ trail, onLeave, onMove });
	latest.current = { trail, onLeave, onMove };
	const move = useCallback((next: typeof initial) => {
		latest.current.onMove?.();
		setTrail(next);
	}, []);
	const open = useCallback((...steps: S[]) => move([latest.current.trail[0], ...steps]), [move]);
	const back = useCallback(() => {
		if (latest.current.trail.length > 1) move(withoutLast(latest.current.trail));
		else latest.current.onLeave();
	}, [move]);
	useAndroidHardwareBack(back);
	const navigation = useNavigation();
	usePreventRemove(trail.length > 1, ({ data }) => {
		// スワイプ（POP）と戻る（GO_BACK）は 1 画面だけ戻す。確定後の移動や通知からの移動は、そのまま通す
		if (data.action.type === "POP" || data.action.type === "GO_BACK") back();
		else navigation.dispatch(data.action);
	});
	const finish = useCallback(async () => {}, []);
	return { step: lastOf(trail), open, back, finish };
}
