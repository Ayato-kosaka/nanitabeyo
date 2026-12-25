/** 1 つのルートの中で開いた画面の並び。先頭は最初の画面で、末尾がいま表示している画面 */
export type Trail<S extends string> = readonly [S, ...S[]];

export type StepHistory<S extends string> = {
	step: S;
	/** 最初の画面の上に、この順で画面を開いた状態にする。いまより短くすると、その画面まで戻る */
	open: (...steps: S[]) => void;
	/** 1 つ前の画面へ戻る。最初の画面では、この予約の画面から離れる */
	back: () => void;
	/** 手続きを終えて別の画面へ移る前に呼ぶ。途中の画面を、戻る操作で開けないようにする */
	finish: () => Promise<void>;
};
export type StepOptions<S extends string> = {
	initial: Trail<S>;
	/** 最初の画面から戻った */
	onLeave: () => void;
	/** 画面が切り替わる直前 */
	onMove?: () => void;
	/** ブラウザーの「進む」で開き直してよいか（確保した席が無くなっている場合など） */
	canReopen?: (step: S) => boolean;
};

export const lastOf = <S extends string>(trail: Trail<S>): S => trail[trail.length - 1]!;
export const withoutLast = <S extends string>([first, ...rest]: Trail<S>): Trail<S> => [first, ...rest.slice(0, -1)];
