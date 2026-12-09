// 中英文两份指南（index.html / en.html）共用本脚本：按 <html lang> 选示例里的文案。
const en = document.documentElement.lang.startsWith('en');
const t = (zh, english) => (en ? english : zh);

// 以本脚本的公开地址为准，保留部署前缀，不读取服务器内网地址或 query 参数。
const consoleUrl = new URL('../', import.meta.url);
const sdkUrl     = new URL('page-sdk.js', consoleUrl);
const sdkSrc     = sdkUrl.href.replaceAll('&', '&amp;');
const scriptTag  = `<script src="${sdkSrc}"></script>`;
const snippets   = {
  'script-code' : scriptTag,
  'html-code'   : `<!doctype html>
<html lang="${t('zh-CN', 'en')}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t('我的工单页', 'My tickets page')}</title>
<h1>${t('我的工单页', 'My tickets page')}</h1>
${scriptTag}
<script>
  const tickets = [{ title: '${t('修复导出按钮', 'Fix the export button')}', priority: 'P2' }];
  const skills = [{
    id: 'tickets',
    name: '${t('工单', 'Tickets')}',
    description: '${t('查询和新建当前页面的示例工单', 'List and create the sample tickets on this page')}',
    actions: {
      listOpen: {
        description: '${t('列出未关闭的工单', 'List open tickets')}',
        sideEffect: 'none',
        handler: () => ({ ok: true, data: tickets }),
      },
      create: {
        description: '${t('新建一张示例工单', 'Create a sample ticket')}',
        sideEffect: 'write',
        paramsSchema: {
          type: 'object',
          required: ['title'],
          properties: { title: { type: 'string', minLength: 1 } },
        },
        confirm: ({ title }) => ({
          title: '${t('新建 P2 工单', 'New P2 ticket')}',
          fields: [{ label: '${t('标题', 'Title')}', value: title }],
        }),
        handler: ({ title }) => {
          const ticket = { title, priority: 'P2' };
          tickets.push(ticket);
          return { ok: true, outcome: 'committed', data: ticket };
        },
      },
    },
  }];
  MindWire.init({ bizId: 'tickets-quickstart', skills });
</script>
</html>`,
  'npm-code'    : `// npm install @kinka/mindwire
import { init } from '@kinka/mindwire/page';
import { skills } from './skills'; // ${t('上面的 skills，用 export 导出', 'the skills array above, exported')}

const page = init({
  bizId: 'tickets-quickstart',
  agentUrl: ${JSON.stringify(consoleUrl.href)},
  skills,
});`,
  'modules-code': `import { init, addSkills } from '@kinka/mindwire/page';

// ${t('应用外壳：只初始化一次，带上全局都在的技能（不用 npm 时是 MindWire.init / MindWire.addSkills）', 'App shell: init once, with the skills that are always there (without npm: MindWire.init / MindWire.addSkills)')}
init({ bizId: 'orders', agentUrl: ${JSON.stringify(consoleUrl.href)}, skills: [navSkill] });

// ${t('订单详情：挂载时登记，卸载时注销（React 示例；handler 要读 state 见下面「和 React / Vue 一起用」）', 'Order detail: register on mount, unregister on unmount (React; if handlers read state, see "Using it with React / Vue" below)')}
useEffect(() => addSkills([orderDetailSkill, orderRefundSkill], { owner: 'OrderDetail' }), []);`,
  'scale-code': `init({
  bizId: 'orders',
  agentUrl: ${JSON.stringify(consoleUrl.href)},
  // ${t('页面现在的状态：助手每轮开始时读一次。只放短信息，别放整张表', 'What the page is showing now: read once at the start of each turn. Keep it short, not the whole table')}
  state: () => ({ route: location.pathname, selected: store.selected?.id ?? null }),
  // ${t('技能分组：超过 12 个技能时，带 domains 的按领域收起，用到再打开', 'Skill groups: past 12 skills, those with domains are collapsed by domain and opened on demand')}
  domains: [
    { id: 'refund', label: '${t('退款', 'Refunds')}', oneLiner: '${t('查询、发起、撤回退款', 'Look up, issue and withdraw refunds')}' },
  ],
  skills: [navSkill, {
    id: 'order-refund', name: '${t('退款', 'Refund')}', description: '${t('给订单退款', 'Refund an order')}', domains: ['refund'],
    actions: {
      create: {
        description: '${t('给当前选中的订单发起退款', 'Refund the selected order')}', sideEffect: 'write',
        // ${t('现在能不能用：返回 false 时助手看不到，返回字符串时助手能看到原因', 'Usable right now? false hides it from the agent; a string shows the agent why not')}
        available: () => store.selected ? true : '${t('先在列表里选中一张订单', 'Select an order in the list first')}',
        handler: async () => ({ ok: true, outcome: 'committed' }),
      },
    },
  }],
});`,
};

for (const [id, snippet] of Object.entries(snippets)) {
  document.getElementById(id).textContent = snippet;
}

const status = document.getElementById('copy-status');
for (const button of document.querySelectorAll('[data-copy]')) {
  button.disabled = false;
  button.addEventListener('click', async () => {
    const code = document.getElementById(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = t('已复制到剪贴板。', 'Copied to the clipboard.');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = t('无法直接写入剪贴板，代码已选中，请手动复制。', 'Could not write to the clipboard; the code is selected, copy it by hand.');
    }
  });
}
