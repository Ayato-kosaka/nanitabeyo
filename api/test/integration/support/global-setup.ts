import { runDb } from './db';

/** 雛形の DB は最初に 1 回だけ作る（migration が同じなら前のものを使う） */
export default function globalSetup(): void {
  runDb('template');
}
