import type { CourseList } from "@shared/contracts/courses";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, storePath } from "../../lib/api";
import { useStore } from "../../lib/store";
import { useWrite } from "../photos/useWrite";

export function useCourses() {
	const { store } = useStore();
	const client = useQueryClient();
	const { write, isBusy } = useWrite();
	const key = ["courses", store.id] as const;
	const query = useQuery({
		queryKey: key,
		queryFn: ({ signal }) => apiFetch<CourseList>(storePath(store.id, "/courses"), { signal }),
	});
	const send = async (...args: Parameters<typeof write>) => {
		const result = await write(...args);
		await client.invalidateQueries({ queryKey: key });
		return result;
	};
	return { ...query, send, isBusy };
}
