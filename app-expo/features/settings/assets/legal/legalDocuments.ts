// #317 【設計】Legal ドキュメントの内容を文字列として export
// Metro bundler は .md ファイルを直接文字列として読み込めないため、各ドキュメントの内容をここに定義する

import { adsRevision, applyRevision, IS_ADS_REVISION_PUBLISHED } from "./adsRevision";
import { copyrightEnUs } from "./en-US/copyright";
import { guidelinesEnUs } from "./en-US/guidelines";
import { privacyEnUS } from "./en-US/privacy";
import { termsEnUs } from "./en-US/terms";
import { copyrightJaJp } from "./ja-JP/copyright";
import { guidelinesJaJp } from "./ja-JP/guidelines";
import { privacyJaJp } from "./ja-JP/privacy";
import { termsJaJp } from "./ja-JP/terms";

const revise = (locale: keyof typeof adsRevision, name: "guidelines" | "terms", text: string): string =>
	IS_ADS_REVISION_PUBLISHED ? applyRevision(text, adsRevision[locale][name]) : text;

export const legalDocuments = {
	"ja-JP": {
		guidelines: revise("ja-JP", "guidelines", guidelinesJaJp),
		terms: revise("ja-JP", "terms", termsJaJp),
		privacy: privacyJaJp,
		copyright: copyrightJaJp,
	},
	"en-US": {
		guidelines: revise("en-US", "guidelines", guidelinesEnUs),
		privacy: privacyEnUS,
		terms: revise("en-US", "terms", termsEnUs),
		copyright: copyrightEnUs,
	},
};
