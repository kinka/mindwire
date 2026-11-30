import { describe, expect, mock, test } from 'bun:test';
import { Agent, type AgentEvent, type ShouldStopAfterTurnContext, type StreamFn } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream, Type, type AssistantMessage, type Context, type Model } from '@earendil-works/pi-ai';
import { LengthGuard, LENGTH_NOTICE, LENGTH_STOP } from '../src/agent/limits.ts';

const model: Model<'openai-completions'> = {
  id: 'limits-test', name: 'Offline limits fixture', api: 'openai-completions', provider: 'openai',
  baseUrl: 'https://model.invalid', reasoning: false, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 4096, maxTokens: 128,
};

function reply(stopReason: 'length' | 'toolUse' | 'stop', id?: string): AssistantMessage {
  return {
    role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: 0,
    content: id ? [{ type: 'toolCall', id, name: 'write', arguments: { text: 'complete, valid arguments' } }] : [],
    stopReason,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
}

function setup(replies: AssistantMessage[]) {
  const guard = new LengthGuard();
  const requests: Context[] = [];
  const events: AgentEvent[] = [];
  const turns: ShouldStopAfterTurnContext[] = [];
  const decisions: boolean[] = [];
  const execute = mock(async () => ({ content: [{ type: 'text' as const, text: 'written' }], details: {} }));
  const streamFn: StreamFn = (_model, context) => {
    requests.push({ systemPrompt: context.systemPrompt, messages: structuredClone(context.messages) });
    // An unexpected retry fails locally instead of ever falling back to a provider.
    const message = replies[requests.length - 1];
    if (!message) throw new Error('Unexpected model request');
    const stream = createAssistantMessageEventStream();
    stream.push({ type: 'start', partial: { ...message, content: [], stopReason: 'pending' } });
    message.content.forEach((part, contentIndex) => {
      if (part.type !== 'toolCall') throw new Error('Fixture only streams tool calls');
      const partial = { ...message, stopReason: 'pending' as const, content: message.content.slice(0, contentIndex + 1) };
      stream.push({ type: 'toolcall_start', contentIndex, partial: {
        ...partial, content: [...message.content.slice(0, contentIndex), { ...part, arguments: {} }],
      } });
      stream.push({ type: 'toolcall_delta', contentIndex, delta: JSON.stringify(part.arguments), partial });
      stream.push({ type: 'toolcall_end', contentIndex, toolCall: part, partial });
    });
    stream.push({ type: 'done', reason: message.stopReason as 'length' | 'toolUse' | 'stop', message });
    stream.end();
    return stream;
  };
  const agent = new Agent({
    streamFn,
    initialState: { model, tools: [{
      name: 'write', label: 'Write spy', description: 'Must not execute truncated calls',
      parameters: Type.Object({ text: Type.String() }), execute,
    }] },
    toolExecution: 'sequential',
    shouldStopAfterTurn: (context) => {
      turns.push(structuredClone({ ...context, context: { ...context.context, tools: [] } }));
      const stop = guard.after(context.message);
      decisions.push(stop);
      return stop;
    },
  });
  agent.subscribe((event) => { events.push(structuredClone(event)); });
  return { agent, guard, requests, events, turns, decisions, execute };
}

describe('LengthGuard', () => {
  test('only two consecutive length stops trip the guard', () => {
    const guard = new LengthGuard();
    expect(guard.stopped).toBe(false);
    expect(guard.after({ stopReason: 'length' })).toBe(false);
    expect(guard.stopped).toBe(false);
    expect(guard.after({ stopReason: 'length' })).toBe(true);
    expect(guard.stopped).toBe(true);
  });

  test('every non-length reason, including a missing reason, resets the streak', () => {
    for (const stopReason of ['stop', 'toolUse', 'error', 'aborted', 'deferred', undefined]) {
      const guard = new LengthGuard();
      guard.after({ stopReason: 'length' });
      guard.after({ stopReason: 'length' });
      expect(guard.after({ stopReason })).toBe(false);
      expect(guard.stopped).toBe(false);
      expect(guard.after({ stopReason: 'length' })).toBe(false);
      expect(guard.after({ stopReason: 'length' })).toBe(true);
    }
  });

  test('reset clears both a partial streak and a stopped guard for a new run', () => {
    for (const count of [1, 2]) {
      const guard = new LengthGuard();
      for (let i = 0; i < count; i++) guard.after({ stopReason: 'length' });
      guard.reset();
      expect(guard.stopped).toBe(false);
      expect(guard.after({ stopReason: 'length' })).toBe(false);
      expect(guard.after({ stopReason: 'length' })).toBe(true);
    }
  });
});

describe('SDK Agent shouldStopAfterTurn + LengthGuard (offline)', () => {
  test('two length turns never execute tools, pair every call before the hook, and make exactly two requests', async () => {
    const first = reply('length', 'call-1');
    // Even a second call with valid arguments must be failed, not executed.
    first.content.push({ type: 'toolCall', id: 'call-1b', name: 'write', arguments: { text: 'also valid' } });
    const { agent, guard, requests, events, turns, decisions, execute } = setup([first, reply('length', 'call-2')]);
    await agent.prompt('Run the offline length fixture');

    expect(execute).toHaveBeenCalledTimes(0);
    expect(requests).toHaveLength(2);
    expect(decisions).toEqual([false, true]);
    expect(guard.stopped).toBe(true);
    expect(agent.state.errorMessage).toBeUndefined();
    expect(agent.state.isStreaming).toBe(false);
    expect(events.filter((event) => event.type === 'turn_end')).toHaveLength(2);
    expect(events.at(-1)?.type).toBe('agent_end');
    expect(agent.state.messages.map((message) => message.role)).toEqual([
      'user', 'assistant', 'toolResult', 'toolResult', 'assistant', 'toolResult',
    ]);
    for (const [index, ids] of [['call-1', 'call-1b'], ['call-2']].entries()) {
      const turn = turns[index]!;
      expect(turn.message.stopReason).toBe('length');
      expect(turn.toolResults.map((result) => result.toolCallId)).toEqual(ids);
      for (const result of turn.toolResults) {
        expect(result.toolName).toBe('write');
        expect(result.isError).toBe(true);
        expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('not executed') }]);
        expect(turn.context.messages).toContainEqual(result);
        expect(turn.newMessages).toContainEqual(result);
        expect(agent.state.messages).toContainEqual(result);
      }
    }
    // The retry sees the first turn's paired error results, not dangling calls.
    expect(turns[0]!.context.messages).toEqual(requests[1]!.messages);
  });

  test('a non-length tool turn resets the streak in the real SDK loop', async () => {
    const { agent, guard, requests, decisions, execute } = setup([
      reply('length', 'a'), reply('toolUse', 'b'), reply('length', 'c'), reply('length', 'd'),
    ]);
    await agent.prompt('Run the reset fixture');
    expect(requests).toHaveLength(4);
    expect(decisions).toEqual([false, false, false, true]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(guard.stopped).toBe(true);
    expect(agent.state.messages.filter((message) => message.role === 'assistant')
      .map((message) => message.stopReason)).toEqual(['length', 'toolUse', 'length', 'length']);
  });

  test('an empty-body length response remains visible as a length stop and has standalone notice constants', async () => {
    const { agent, guard, requests, events, decisions, execute } = setup([reply('length')]);
    await agent.prompt('Run the empty response fixture');
    expect(requests).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(0);
    expect(decisions).toEqual([false]);
    expect(guard.stopped).toBe(false);
    expect(events).toContainEqual({ type: 'message_end', message: reply('length') });
    expect(agent.state.messages.at(-1)).toEqual(reply('length'));
    expect(LENGTH_NOTICE).toContain('达到输出上限');
    expect(LENGTH_NOTICE).toContain('工具调用未执行');
    expect(LENGTH_STOP).toContain('连续两次');
    expect(LENGTH_STOP).toContain('停止自动重试');
    expect(LENGTH_STOP).not.toBe(LENGTH_NOTICE);
  });
});
