import { UserBlocks } from '../src/v1/user-blocks/user-blocks.service';

/** #2402 ブロックの関係にある人が居ない利用者として試験する。ブロックの試験は integration/user-blocks.int-spec.ts */
export const noUserBlocks = {
  of: () => Promise.resolve([]),
} as unknown as UserBlocks;
export const NO_USER_BLOCKS = { provide: UserBlocks, useValue: noUserBlocks };
