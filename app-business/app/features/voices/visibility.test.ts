import { describe, expect, it } from "vitest";
import { replyVisibilityOf } from "./useVoices";

const voice = (isPublished: boolean | null) => ({
	reply: isPublished === null ? null : { body: "", isPublished, updatedMs: 0, lockNo: 0 },
});

describe("replyVisibilityOf", () => {
	it("店舗ページが非公開の場合は、返信の有無によらず、その理由を示す", () => {
		expect(replyVisibilityOf({ isPublished: false }, [])).toBe("page_hidden");
		expect(replyVisibilityOf({ isPublished: false }, [voice(false)])).toBe("page_hidden");
	});

	it("店舗ページが公開中で、返信を表示していない場合は、表示を始める前とする", () => {
		expect(replyVisibilityOf({ isPublished: true }, [voice(null), voice(false)])).toBe("preparing");
		expect(replyVisibilityOf({ isPublished: true }, [voice(true)])).toBe("shown");
	});

	it("応答から判断できない状態を、表示中とも非表示とも示さない", () => {
		expect(replyVisibilityOf({ isPublished: true }, [voice(null)])).toBe("unknown");
		expect(replyVisibilityOf(undefined, [])).toBe("unknown");
		expect(replyVisibilityOf(undefined, [voice(false)])).toBe("hidden");
	});
});
