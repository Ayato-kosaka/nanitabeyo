/**
 * #2194 電話の予約受付の頭脳。画面の試用・API・評価の道具は、ここから import する。
 *
 * 会話を進める入口は 2 つ。どちらも状態（VoiceSession）を受け取り、次の状態を返す。
 * - converse … 規則の会話。音声モデルの鍵が無くても、文字起こしだけで最後まで進む
 * - runVoiceTool / noteCallerTurn / noteAiTurn … 音声モデルが呼ぶ道具の受け側
 *
 * 台帳へ書けるのは desk.ts の commitReadback だけで、必ず gate.ts の関所を通る。
 * 外から直接は呼べないよう、ここには出していない。台本（scenarios.ts）は試験用なので、使う側が直に読む。
 */
export { createVoiceSession } from "./desk";
export { converse, transcript, type ConverseResult, type VoiceEvent } from "./dialogue";
export { GATE_REASONS, type GateReason } from "./gate";
export { findSameVisit, sameVisitKey, voiceIdempotencyKey } from "./identity";
export { createMockLedger, type MockLedger, type MockLedgerInput } from "./mockLedger";
export { MAX_OFFERS, pickAlternatives } from "./offers";
export { SAMPLE_STORE, SAMPLE_TABLES } from "./sampleStore";
export {
	noteAiTurn,
	noteCallerTurn,
	runVoiceTool,
	VOICE_TOOL_NAMES,
	voiceToolDefinitions,
	type VoiceToolDefinition,
	type VoiceToolName,
	type VoiceToolResult,
	type VoiceToolRun,
} from "./tools";
export type * from "./types";
