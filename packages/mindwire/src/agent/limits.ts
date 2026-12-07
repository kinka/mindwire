// 输出上限：模型回复被 maxTokens 截断（stopReason=length）时，这条回复里的工具调用不会执行。
// 连续两次就停，在工具结果已补齐的 turn 边界止损，不在半个工具调用中 abort。
export class LengthGuard {
  private consecutive = 0;
  stopped = false;
  reset() { this.consecutive = 0; this.stopped = false; }
  after(message: { stopReason?: string }) {
    this.consecutive = message.stopReason === 'length' ? this.consecutive + 1 : 0;
    this.stopped = this.consecutive >= 2;
    return this.stopped;
  }
}

import { t } from '../core/i18n.ts';

export const LENGTH_NOTICE = t('本次响应达到输出上限，答复可能不完整；此响应中的工具调用未执行。可整理上下文或缩小任务后重试。', 'This response hit the output limit and may be incomplete; tool calls in it were not run. Compact the context or narrow the task and try again.');
export const LENGTH_STOP = t('连续两次达到输出上限，已停止自动重试，避免重复消耗。建议先整理上下文，再发送未完成的任务。', 'Hit the output limit twice in a row, so automatic retries stopped to avoid wasted spend. Compact the context, then send the unfinished task.');
