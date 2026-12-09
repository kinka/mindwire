import { describe, expect, test } from 'bun:test';
import type { Context } from '@earendil-works/pi-ai';
import { plan } from '../site/scripted.ts';

const tools = [{ name: 'tickets__tickets' }, { name: 'tickets__view' }] as Context['tools'];
const ask = (text: string, extra: any[] = [], withTools = true, page = '…'): Context =>
  ({ messages: [{ role: 'user', content: [{ type: 'text', text }, { type: 'text', text: `<page-context>${page}</page-context>` }] }, ...extra], tools: withTools ? tools : [] }) as any;
const called = (action: string, params: object) => ({ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'tickets__tickets', arguments: { action, params } }] });
const result = (data: unknown, isError = false) => ({ role: 'toolResult', toolCallId: 'c1', isError, content: [{ type: 'text', text: JSON.stringify(data) }], details: data });

describe('scripted demo model', () => {
  test('picks the skill call from what the user said', () => {
    expect(plan(ask('有哪些未关闭的工单？')).call).toEqual({ name: 'tickets__tickets', arguments: { action: 'list', params: { status: 'open' } } });
    expect(plan(ask('建一张标题为『检查导出』的 P1 工单')).call?.arguments).toEqual({ action: 'create', params: { title: '检查导出', priority: 'P1' } });
    expect(plan(ask('Create a ticket titled "Fix login"')).call?.arguments).toEqual({ action: 'create', params: { title: 'Fix login', priority: 'P2' } });
    expect(plan(ask('关闭 t-102')).call?.arguments).toEqual({ action: 'close', params: { id: 'T-102' } });
    expect(plan(ask('看看统计页')).call).toEqual({ name: 'tickets__view', arguments: { action: 'goto', params: { view: 'stats' } } });
  });
  test('after a result: list is summarized, a created ticket is highlighted, then confirmed', () => {
    const listed = plan(ask('Which tickets are open?', [called('list', {}), result([{ id: 'T-101', title: 'Login', priority: 'P0', assignee: 'Ann' }])]));
    expect(listed.text).toContain('**T-101** Login');
    expect(listed.text).toStartWith('1 ticket(s)');
    const created = plan(ask('新建工单', [called('create', {}), result({ id: 'T-105', title: '检查导出' })]));
    expect(created.call).toEqual({ name: 'tickets__view', arguments: { action: 'highlight', params: { id: 'T-105' } } });
    const after = { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'tickets__view', arguments: { action: 'highlight', params: { id: 'T-105' } } }] };
    expect(plan(ask('新建工单', [called('create', {}), result({ id: 'T-105' }), after, result({ highlighted: 'T-105' })])).text).toContain('T-105');
  });
  test('a rejected or already-done close is not reported as closed', () => {
    const rejected = { ok: false, outcome: 'not_submitted', error: 'rejected' };
    expect(plan(ask('关闭 T-102', [called('close', { id: 'T-102' }), result(rejected)])).text).toContain('没有执行');
    expect(plan(ask('close T-102', [called('close', { id: 'T-102' }), result(rejected)])).text).toContain('nothing was done');
    expect(plan(ask('关闭 T-103', [called('close', { id: 'T-103' }), result({ id: 'T-103', already: true })])).text).toContain('本来就是关闭的');
  });

  test('drives the page UI: fill the form without submitting, select a row, close "this one"', () => {
    expect(plan(ask('帮我填一张标题为『日志丢失』的 P1 工单，先别提交')).call).toEqual({ name: 'tickets__view', arguments: { action: 'fill', params: { title: '日志丢失', priority: 'P1' } } });
    expect(plan(ask('Draft a ticket titled "Logs go missing"')).call?.arguments).toEqual({ action: 'fill', params: { title: 'Logs go missing' } });
    expect(plan(ask('Fill in a P1 ticket titled ‘Logs go missing’, don’t submit it')).call?.arguments).toEqual({ action: 'fill', params: { title: 'Logs go missing', priority: 'P1' } });
    expect(plan(ask('Create a P2 ticket titled ‘Check export’')).call?.arguments).toEqual({ action: 'create', params: { title: 'Check export', priority: 'P2' } });
    expect(plan(ask('打开 T-102')).call).toEqual({ name: 'tickets__view', arguments: { action: 'select', params: { id: 'T-102' } } });
    const selected = JSON.stringify({ page: { view: 'list', selected: { id: 'T-102', title: 'x' } } });
    expect(plan(ask('关闭这张', [], true, selected)).call?.arguments).toEqual({ action: 'close', params: { id: 'T-102' } });
    expect(plan(ask('close this one', [], true, JSON.stringify({ page: { selected: null } }))).text).toContain('No ticket is selected');
    const filled = { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'tickets__view', arguments: { action: 'fill', params: {} } }] };
    expect(plan(ask('帮我填', [filled, result({ submitted: false })])).text).toContain('不会替你点');
  });
  test('a rejected or failed call is reported, not retried', () => {
    const reply = plan(ask('新建工单', [called('create', {}), result('用户拒绝', true)]));
    expect(reply.call).toBeUndefined();
    expect(reply.text).toContain('没有完成');
  });
  test('without the tickets page, or for anything else, it explains itself', () => {
    expect(plan(ask('有哪些工单', [], false)).text).toContain('工单 Demo');
    expect(plan(ask('hello')).text).toContain('demo mode');
  });
});
