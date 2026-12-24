const KEY = "nb-business-last-store";
/** 次に開いたとき、店を選ばせずに前の店から始める */
export const readLastStore = () => {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return null;
	}
};
export const writeLastStore = (storeId: string) => {
	try {
		localStorage.setItem(KEY, storeId);
	} catch {
		// 覚えられなければ毎回選んでもらう
	}
};
