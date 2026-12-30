import { useIsFocused } from "@react-navigation/native";
import { useLoad, type Loaded } from "@/features/booking/hooks/useLoad";

/** 画面へ戻るたびに取り直す。取り直している間は、前の内容を表示したままにする */
export function useFocusedLoad<T>(key: string, load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
	return useLoad(useIsFocused() ? key : null, load);
}
