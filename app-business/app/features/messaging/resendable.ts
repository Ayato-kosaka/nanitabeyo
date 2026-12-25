import type { MessageKind } from "@shared/domain/messaging";

/** 再送は «いまの予約の姿» を送り直すので、予約の内容を伝える種類だけ。支払いのリンクや順番の知らせは別の用件になる */
const RESENDABLE: readonly MessageKind[] = [
	"confirmed",
	"requested",
	"request_declined",
	"changed",
	"cancelled",
	"reminder",
];
export const isResendable = (kind: unknown): boolean => RESENDABLE.includes(kind as MessageKind);
/** 再送する種類の指定（`POST .../messages/send`）。来店前の確認だけは、予約の状態から決まらないため指定する */
export const resendKindOf = (kind: unknown): { kind?: "reminder" } => (kind === "reminder" ? { kind } : {});
