// 以本脚本的公开地址为准，保留部署前缀，不读取服务器内网地址或 query 参数。
const consoleUrl = new URL('../', import.meta.url);
const sdkUrl     = new URL('page-sdk.js', consoleUrl);
const sdkSrc     = sdkUrl.href.replaceAll('&', '&amp;');
const scriptTag  = `<script src="${sdkSrc}"></script>`;
const snippets   = {
  'script-code' : scriptTag,
  'html-code'   : `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>我的工单页</title>
<h1>我的工单页</h1>
${scriptTag}
<script>
  const tickets = [{ title: '修复导出按钮', priority: 'P2' }];
  const skills = [{
    id: 'tickets',
    name: '工单',
    description: '查询和新建当前页面的示例工单',
    actions: {
      listOpen: {
        description: '列出未关闭的工单',
        sideEffect: 'none',
        handler: () => ({ ok: true, data: tickets }),
      },
      create: {
        description: '新建一张示例工单',
        sideEffect: 'write',
        paramsSchema: {
          type: 'object',
          required: ['title'],
          properties: { title: { type: 'string', minLength: 1 } },
        },
        confirm: ({ title }) => ({
          title: '新建 P2 工单',
          fields: [{ label: '标题', value: title }],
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
import { skills } from './skills'; // 上面的 skills，用 export 导出

const page = init({
  bizId: 'tickets-quickstart',
  agentUrl: ${JSON.stringify(consoleUrl.href)},
  skills,
});`,
  'modules-code': `import { init, addSkills } from '@kinka/mindwire/page';

// 应用外壳：只初始化一次，带上全局都在的技能（不用 npm 时是 MindWire.init / MindWire.addSkills）
init({ bizId: 'orders', agentUrl: ${JSON.stringify(consoleUrl.href)}, skills: [navSkill] });

// 订单详情：挂载时登记，卸载时注销（React 示例；Vue 在 onMounted / onUnmounted 里做同样的事）
useEffect(() => addSkills([orderDetailSkill, orderRefundSkill], { owner: 'OrderDetail' }), []);`,
  'scale-code': `init({
  bizId: 'orders',
  agentUrl: ${JSON.stringify(consoleUrl.href)},
  // 页面现在的状态：助手每轮开始时读一次。只放短信息，别放整张表
  state: () => ({ route: location.pathname, selected: store.selected?.id ?? null }),
  // 技能分组：超过 12 个技能时，带 domains 的按领域收起，用到再打开
  domains: [
    { id: 'refund', label: '退款', oneLiner: '查询、发起、撤回退款' },
  ],
  skills: [navSkill, {
    id: 'order-refund', name: '退款', description: '给订单退款', domains: ['refund'],
    actions: {
      create: {
        description: '给当前选中的订单发起退款', sideEffect: 'write',
        // 现在能不能用：返回 false 时助手看不到，返回字符串时助手能看到原因
        available: () => store.selected ? true : '先在列表里选中一张订单',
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
      status.textContent = '已复制到剪贴板。';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = '无法直接写入剪贴板，代码已选中，请手动复制。';
    }
  });
}
