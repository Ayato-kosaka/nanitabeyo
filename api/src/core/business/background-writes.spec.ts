import type { AppLoggerService } from '../logger/logger.service';
import { BackgroundWrites } from './background-writes';

const setUp = () => {
  const warn = jest.fn();
  return {
    warn,
    writes: new BackgroundWrites({ warn } as unknown as AppLoggerService),
  };
};

describe('BackgroundWrites', () => {
  it('停止するときは、始めた書き込みがすべて終わるのを待つ', async () => {
    const { writes } = setUp();
    let finish = () => {};
    writes.start(
      'WriteFailed',
      new Promise<void>((resolve) => (finish = resolve)),
    );
    let isStopped = false;
    const stopping = writes.onModuleDestroy().then(() => (isStopped = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(isStopped).toBe(false);
    finish();
    await stopping;
    expect(isStopped).toBe(true);
  });

  it('失敗は記録に残し、停止を妨げない', async () => {
    const { writes, warn } = setUp();
    writes.start('WriteFailed', Promise.reject(new TypeError('値は残さない')));
    await writes.onModuleDestroy();
    expect(warn).toHaveBeenCalledWith('WriteFailed', 'BackgroundWrites', {
      name: 'TypeError',
    });
  });
});
