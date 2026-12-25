/**
 * #2236 予約の途中の戻る操作が、どの経路でも 1 画面ずつになることを、本物のナビゲーターで固定する。
 * 端からのスワイプは POP、画面の左上の戻るとほかの画面からの戻るは GO_BACK として届く。
 */
import {
	NavigationContainer,
	StackActions,
	StackRouter,
	createNavigationContainerRef,
	createNavigatorFactory,
	useNavigationBuilder,
} from "@react-navigation/native";
import { act } from "react";
import TestRenderer from "react-test-renderer";
import type { StepHistory } from "@/features/booking/hooks/stepTrail";
import { useStepHistory } from "@/features/booking/hooks/useStepHistory";

type Step = "time" | "course" | "contact";
let steps: StepHistory<Step>;
const onLeave = jest.fn();
const onMove = jest.fn();
function Reserve() {
	steps = useStepHistory<Step>({ initial: ["time"], onLeave, onMove });
	return null;
}
const Other = () => null;
function Stack({ children }: { children: React.ReactNode }) {
	const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, { children });
	return <NavigationContent>{state.routes.map(({ key }) => descriptors[key]!.render())}</NavigationContent>;
}
const { Navigator, Screen } = createNavigatorFactory(Stack)() as unknown as {
	Navigator: React.ComponentType<{ children: React.ReactNode }>;
	Screen: React.ComponentType<{ name: string; component: React.ComponentType }>;
};
const ref = createNavigationContainerRef();
const names = () => ref.getRootState().routes.map(({ name }) => name);
const dispatch = (action: Parameters<typeof ref.dispatch>[0]) => act(() => ref.dispatch(action));

let tree: TestRenderer.ReactTestRenderer;
beforeEach(() => {
	(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	jest.useFakeTimers();
	act(() => {
		tree = TestRenderer.create(
			<NavigationContainer ref={ref} initialState={{ index: 1, routes: [{ name: "restaurant" }, { name: "reserve" }] }}>
				<Navigator>
					<Screen name="restaurant" component={Other} />
					<Screen name="reserve" component={Reserve} />
					<Screen name="booking" component={Other} />
				</Navigator>
			</NavigationContainer>,
		);
	});
	act(() => jest.runAllTimers());
});
afterEach(() => {
	act(() => tree.unmount());
	jest.useRealTimers();
});

it.each([
	["端からのスワイプ", () => dispatch(StackActions.pop())],
	["戻る", () => act(() => ref.goBack())],
	["画面の左上の戻る", () => act(() => steps.back())],
])("%s は、途中の画面では 1 画面だけ戻す", (_name, goBack) => {
	act(() => steps.open("course", "contact"));
	goBack();
	expect(steps.step).toBe("course");
	goBack();
	expect(steps.step).toBe("time");
	expect(names()).toEqual(["restaurant", "reserve"]);
	expect(onLeave).not.toHaveBeenCalled();
});

it("最初の画面からの戻るは、予約の画面から離れる", () => {
	act(() => steps.back());
	expect(onLeave).toHaveBeenCalledTimes(1);
	dispatch(StackActions.pop());
	expect(names()).toEqual(["restaurant"]);
});

it("途中の画面から、確定後の画面へは、そのまま移る", () => {
	act(() => steps.open("contact"));
	dispatch(StackActions.replace("booking"));
	expect(names()).toEqual(["restaurant", "booking"]);
});

it("「変更」は最初の画面まで戻る。画面が切り替わるたびに知らせる", () => {
	act(() => steps.open("course", "contact"));
	act(() => steps.open());
	expect(steps.step).toBe("time");
	expect(onMove).toHaveBeenCalledTimes(2);
});
