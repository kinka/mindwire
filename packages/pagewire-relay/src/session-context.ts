// MCP 会话上下文：工具处理函数经 getCurrentSessionId() 知道自己在哪个会话里（配对、绑定都按会话记）。
import { AsyncLocalStorage } from 'node:async_hooks';

const sessionContext = new AsyncLocalStorage<string>();

export const getCurrentSessionId = (): string | undefined => sessionContext.getStore();
export const runInSessionContext = <T>(sessionId: string, fn: () => T): T => sessionContext.run(sessionId, fn);
