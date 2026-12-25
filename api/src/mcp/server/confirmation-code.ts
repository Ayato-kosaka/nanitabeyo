import { aiConfirmationCode, isSameText } from '../../core/business/secrets';
import { ToolRefusal } from './tool-kit';

/** 料金と予約の状態は時間で変わるため、提示から実行までの時間を区切る */
const LIFETIME = 5 * 60_000;

/**
 * #2281 取り消せない操作の確認用コード。内容を提示する道具が発行し、実行する道具が確かめる。
 *
 * 【設計】提示した内容と有効期限から作る（DB には保存しない）。内容・金額・期限のどれが変わっても一致しない。
 * 予約の確定のコードは、仮押さえの期限で無効になるため、これを使わない。
 */
export function issueCode(summary: readonly unknown[]): string {
  const until = Date.now() + LIFETIME;
  return `${until.toString(36)}-${digest(summary, until)}`;
}

/** `previewTool`: 内容を提示し直す道具の名前 */
export function requireCode(
  code: string,
  summary: readonly unknown[],
  previewTool: string,
): void {
  const until = parseInt(code.split('-', 1)[0], 36);
  if (
    !Number.isSafeInteger(until) ||
    !isSameText(`${until.toString(36)}-${digest(summary, until)}`, code)
  ) {
    throw new ToolRefusal(
      'confirmation_mismatch',
      `確認用コードが、提示した内容と一致しません。${previewTool} で内容を確認し直してください。`,
    );
  }
  if (until < Date.now()) {
    throw new ToolRefusal(
      'confirmation_expired',
      `確認用コードの有効期限（5 分）が過ぎました。${previewTool} で内容を確認し直してください。`,
    );
  }
}

const digest = (summary: readonly unknown[], until: number) =>
  aiConfirmationCode(JSON.stringify([...summary, until]));
