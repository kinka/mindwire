// 设置表单里的「MCP 服务器」一段：增删服务器、填地址和请求头、选确认方式、测试连接。
// 自己保存（改动即时生效，和模型设置一样），不进模型设置那份数据。
import type { Settings } from '../agent/model.ts';
import { urlProblem, type McpApproval, type McpHub, type McpServer, type McpStore } from '../agent/mcp.ts';
import { h } from './dom.ts';
import type { SettingsSection } from './settings.ts';

const APPROVALS: [McpApproval, string][] = [
  ['writes', '只读工具直接调用，其余先确认'],
  ['all', '每次调用都先确认'],
  ['none', '都不确认（只用于可信服务器）'],
];

const newId = () => 'mcp-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');

export function mcpSection<S extends Settings>(options: { store: McpStore; hub: McpHub; title?: string }): SettingsSection<S> {
  const { store, hub } = options;
  const list = h('div', { class: 'mw-mcp-list' });
  const remember = h('input', { type: 'checkbox' });
  const add = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: '添加服务器' });
  const locked = !!store.locked;
  add.hidden = locked;
  const node = h('fieldset', { class: 'mw-mcp' },
    h('legend', { textContent: options.title ?? 'MCP 服务器' }),
    h('p', { class: 'mw-hint', textContent: locked
      ? '本部署统一管理 MCP 服务器：只能用下面列出的，地址和调用确认方式由部署方设定；你可以填自己的令牌、选择是否启用。'
      : '浏览器直接连接（Streamable HTTP），服务器须允许本站跨域。启用后，服务器上的工具会出现在下一轮对话里。' }),
    list,
    h('div', { class: 'mw-row' }, add, h('label', { class: 'mw-check' }, remember, ' 记住请求头（含令牌；否则关闭标签页即清除）')));
  let shown = '';

  const rows = () => [...list.querySelectorAll<HTMLElement>('.mw-mcp-server')];
  const field = (row: HTMLElement, name: string) => row.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const read = (): McpServer[] => rows().map((row) => ({
    id: row.dataset.id!,
    name: field(row, 'mcpName').value.trim(),
    url: field(row, 'mcpUrl').value.trim(),
    headers: field(row, 'mcpHeaders').value,
    enabled: field(row, 'mcpEnabled').checked,
    approval: field(row, 'mcpApproval').value as McpApproval,
  }));
  const save = () => { const servers = read(); store.save(servers); shown = JSON.stringify(servers); for (const row of rows()) check(row); };
  const check = (row: HTMLElement) => {
    const url = field(row, 'mcpUrl').value.trim();
    const status = row.querySelector<HTMLElement>('.mw-mcp-status')!;
    if (!status.dataset.tested) { status.textContent = url ? urlProblem(url) : '请填写地址'; status.classList.remove('ok'); }
  };

  const row = (s: McpServer) => {
    const test = h('button', { type: 'button', class: 'mw-btn mw-small', textContent: '测试连接' });
    const remove = h('button', { type: 'button', class: 'mw-btn mw-small mw-quiet', textContent: '删除', hidden: locked });
    const status = h('p', { class: 'mw-msg mw-mcp-status', role: 'status' });
    const el = h('div', { class: 'mw-mcp-server', 'data-id': s.id },
      h('div', { class: 'mw-row' },
        h('label', { class: 'mw-check' }, h('input', { type: 'checkbox', name: 'mcpEnabled', checked: s.enabled }), ' 启用'),
        h('input', { name: 'mcpName', value: s.name, placeholder: '名称，例如 docs', autocomplete: 'off', 'aria-label': 'MCP 服务器名称', readOnly: locked }),
        remove),
      h('label', {}, h('span', { textContent: '地址' }), h('input', { name: 'mcpUrl', value: s.url, placeholder: 'https://mcp.example.com/mcp', autocomplete: 'off', spellcheck: false, readOnly: locked })),
      h('label', {}, h('span', { textContent: '请求头（每行 Name: value）' }),
        h('textarea', { name: 'mcpHeaders', class: 'mw-secret', rows: 2, value: s.headers, placeholder: 'Authorization: Bearer …', spellcheck: false, autocomplete: 'off', 'data-1p-ignore': '', 'data-lpignore': 'true' })),
      h('label', {}, h('span', { textContent: '调用确认' }),
        h('select', { name: 'mcpApproval', disabled: locked }, ...APPROVALS.map(([value, text]) => h('option', { value, textContent: text, selected: value === s.approval })))),
      h('div', { class: 'mw-row' }, test, status));
    el.addEventListener('input', () => { delete status.dataset.tested; });
    remove.onclick = () => {
      const name = field(el, 'mcpName').value.trim() || '这台服务器';
      if (!confirm(`删除 MCP 服务器「${name}」？它的请求头也会一起删除。`)) return;
      el.remove(); save();
    };
    test.onclick = async () => {
      save();
      const server = read().find((x) => x.id === s.id)!;
      test.disabled = true; status.dataset.tested = '1'; status.textContent = '正在连接…'; status.classList.add('ok');
      try {
        const tools = await hub.list(server, { fresh: true });
        const names = tools.map((t) => t.name);
        status.textContent = `已连接，${tools.length} 个工具` + (names.length ? `：${names.slice(0, 8).join('、')}${names.length > 8 ? ' 等' : ''}` : '') + (server.enabled ? '' : '。勾选「启用」后才会交给智能体');
      } catch (error) { status.textContent = `连接失败：${(error as Error).message}`; status.classList.remove('ok'); }
      finally { test.disabled = false; }
    };
    check(el);
    return el;
  };

  const render = () => {
    const servers = store.load();
    shown = JSON.stringify(servers);
    list.replaceChildren(...(servers.length ? servers.map(row) : [h('p', { class: 'mw-hint mw-mcp-empty', textContent: locked ? '本部署没有开放 MCP 服务器。' : '还没有服务器。' })]));
    remember.checked = store.remember();
  };

  // 自己处理改动，不经模型设置的 apply：事件到这里就停
  node.addEventListener('change', (e) => { e.stopPropagation(); if (e.target === remember) store.setRemember(remember.checked); else save(); });
  add.onclick = () => {
    list.querySelector('.mw-mcp-empty')?.remove();
    const el = row({ id: newId(), name: '', url: '', headers: '', enabled: true, approval: 'writes' });
    list.append(el); save();
    field(el, 'mcpName').focus();
  };
  render();

  return {
    node,
    // 表单打开、设置生效时会调用：只在存储和显示的不一样时重画，免得打断正在填写的内容
    fill() { if (JSON.stringify(store.load()) !== shown) render(); },
  };
}
