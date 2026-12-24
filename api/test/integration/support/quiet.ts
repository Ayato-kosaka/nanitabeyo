/** SQL と全部の記録を見たいときは `NB_LOG=1` を付ける */
export const isVerbose = process.env.NB_LOG === '1';

/** ふだんは、選んだ重さの構造化ログだけを出す（SQL の 1 行ずつは、読みたい結果を埋めてしまう） */
export function onlyLevels(...levels: ('error' | 'warn')[]): void {
  if (isVerbose) return;
  const print = console.log;
  console.log = (...args: unknown[]) => {
    const text = String(args[0]);
    if (levels.some((level) => text.includes(`"error_level":"${level}"`))) {
      print(...args);
    }
  };
}
