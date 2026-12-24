import { unavailable } from '../../../../core/business';
import { env } from '../../../../core/config/env';
import type { AppLoggerService } from '../../../../core/logger/logger.service';
import { ClaudeMenuAssistant } from './claude-menu-assistant';
import { MenuAssistant } from './menu-assistant';
import { SampleMenuAssistant } from './sample-menu-assistant';

/** 鍵の無い本番。見本の品目を、店舗が自分のメニューだと思って公開してしまわないようにする */
class NoMenuAssistant extends MenuAssistant {
  readonly isSample = false;
  readMenu(): Promise<never> {
    return Promise.reject(unavailable('NOT_CONFIGURED'));
  }
  translate(): Promise<never> {
    return Promise.reject(unavailable('NOT_CONFIGURED'));
  }
}

export function chooseAssistant(
  settings: Pick<typeof env, 'API_NODE_ENV' | 'CLAUDE_API_KEY'>,
  logger: AppLoggerService,
): MenuAssistant {
  if (settings.CLAUDE_API_KEY.startsWith('sk-ant-'))
    return new ClaudeMenuAssistant(settings.CLAUDE_API_KEY, logger);
  return settings.API_NODE_ENV === 'production'
    ? new NoMenuAssistant()
    : new SampleMenuAssistant();
}
