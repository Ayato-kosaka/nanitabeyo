/**
 * 台帳に行を作らず «空いていた» とだけ確かめた枠の ID。
 * 予約の変更（元の席を持ったまま新しい枠を見る）と、書かないお試しで使う
 */
export const virtualHoldOf = (id: string) => `check:${id}`;
export const isVirtual = (holdId: string) => holdId.startsWith('check:');
