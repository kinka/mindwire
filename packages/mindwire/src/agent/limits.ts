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

export const LENGTH_NOTICE = '本次响应达到输出上限，答复可能不完整；此响应中的工具调用未执行。可整理上下文或缩小任务后重试。';
export const LENGTH_STOP = '连续两次达到输出上限，已停止自动重试，避免重复消耗。建议先整理上下文，再发送未完成的任务。';
