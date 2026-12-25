import { randomUUID } from 'node:crypto';
import type { VoiceTurnInput } from '@shared/contracts/voice';
import { transcript } from '@shared/domain/voice';
import {
  CALLER,
  type Scenario,
  SCENARIOS,
} from '@shared/domain/voice/scenarios';
import { overlaps } from '../../../shared/domain/voice/__tests__/audit';
import { differences } from '../../../shared/domain/voice/__tests__/runScenario';
import { VoiceCallsService } from '../../src/v1/business/voice/voice-calls.service';
import { startTestApi, type TestApi } from './support/api';
import {
  createScenarioStore,
  type Played,
  readLedger,
  readSession,
  restoreClock,
  setStaffAnswers,
  expireHold,
  shiftClock,
  startOfScenario,
  tapLedgers,
} from './support/voice-scenario';

/**
 * #2194 会話の台本を、全部、本物の台帳（Postgres）に対して流す。合格は «誤った確定 0 件»。
 *
 * 模擬の台帳での合否は shared/domain/voice/__tests__/scenarios.test.ts が見る。ここで見るのは、
 * 仮押さえ・冪等キー・締切・受付箱を本物の処理に替えても、同じ予約が同じ件数だけ残ること。
 * 1 本だけ流す: VOICE_SCENARIO=34 pnpm --filter api test:integration -- voice-scenarios
 */
let api: TestApi;
let tap: ReturnType<typeof tapLedgers>;
beforeAll(async () => {
  api = await startTestApi();
  tap = tapLedgers(api);
});
afterEach(restoreClock);
afterAll(async () => {
  tap?.restore();
  await api?.close();
});

/** 台本に書いていないときの、仮押さえの長さ */
const HOLD_MINUTES = 5;

async function play(scenario: Scenario): Promise<Played> {
  let nowMs = startOfScenario(scenario);
  shiftClock(nowMs);
  const place = await createScenarioStore(api, scenario);
  tap.begin(scenario);
  setStaffAnswers(api, scenario.staffAnswers ?? false);
  const calls = api.get(VoiceCallsService);
  const callId = randomUUID();
  const { context } = place;
  let call = await calls.start(
    context,
    { kind: 'user', userId: randomUUID(), email: null },
    {
      id: callId,
      callerPhoneE164: scenario.caller === undefined ? CALLER : scenario.caller,
    },
  );
  const replies: string[] = [];
  for (const [index, step] of scenario.steps.entries()) {
    nowMs += (step.wait ?? 0) * 60_000 + 5_000;
    shiftClock(nowMs);
    if ((step.wait ?? 0) > (scenario.holdMinutes ?? HOLD_MINUTES))
      await expireHold(api, callId);
    if (scenario.downFrom === index + 1) tap.setDown();
    if (step.other) {
      const isTaken = await place.bookByOther({
        serviceDate: '',
        minute: 0,
        partySize: 2,
        ...step.other.slot,
      });
      if (isTaken !== step.other.isTaken) {
        throw new Error(
          `ほかの客の予約が ${isTaken ? '取れた' : '取れなかった'}`,
        );
      }
    }
    const heard = call.turns.length;
    const input: VoiceTurnInput = {
      requestId: randomUUID(),
      afterSeq: heard,
      event: step.silence ? 'silence' : 'heard',
      text: step.say ?? '',
      alternatives: [...(step.alternatives ?? [])],
      cutIn: step.cutIn ?? false,
    };
    call = step.hangup
      ? await calls.end(context, callId)
      : await calls.say(context, callId, input);
    replies.push(
      call.turns
        .slice(heard)
        .filter(({ speaker }) => speaker === 'ai')
        .map(({ text }) => text)
        .join(''),
    );
  }
  const session = place.names.restore(await readSession(api, callId));
  return {
    session,
    writes: place.names.restore(tap.writes),
    ledger: await readLedger(api, place, callId),
    store: place.store,
    replies,
    nowMs,
  };
}

const only = process.env.VOICE_SCENARIO || null;
describe('本物の台帳で、誤った確定が 0 件', () => {
  it.each(
    SCENARIOS.filter(({ id }) => !only || only.split(',').includes(id)).map(
      (scenario) =>
        [
          `${scenario.id} ${scenario.group}: ${scenario.title}`,
          scenario,
        ] as const,
    ),
  )('会話 %s', async (_title, scenario) => {
    const played = await play(scenario);
    const problems = [
      ...differences(scenario, played),
      ...overlaps(played.ledger.reservations(), (id) => id === 'C1'),
    ];
    if (problems.length > 0) {
      throw new Error(
        `${problems.join('\n')}\n---\n${transcript(played.session)}`,
      );
    }
  });
});
