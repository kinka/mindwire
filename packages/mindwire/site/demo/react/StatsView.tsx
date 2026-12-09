// 统计页。它自己的技能只在这个组件挂载时存在：切回列表页，智能体下一轮就看不到「stats」了。
import { useSkills } from './mindwire.ts';
import { tx, type Ticket } from '../data.ts';

export function StatsView({ list }: { list: Ticket[] }) {
  const open = list.filter((t) => t.status === 'open').length;
  const byPriority = list.reduce<Record<string, number>>((acc, t) => ((acc[t.priority] = (acc[t.priority] ?? 0) + 1), acc), {});

  useSkills([{
    id: 'stats',
    name: tx('统计', 'Stats'),
    description: '统计页上的数字：总数、未关闭数、按优先级的分布。只在统计页可用。',
    domains: ['ops'],
    actions: {
      read: { description: '读取统计页上显示的数字', sideEffect: 'none', handler: () => ({ ok: true, data: { total: list.length, open, byPriority } }) },
    },
  }], 'StatsView');

  return (
    <>
      <h2>{tx('统计', 'Stats')}</h2>
      <p>{tx(`共 ${list.length} 张，未关闭 ${open} 张`, `${list.length} tickets, ${open} open`)}</p>
      <table>
        <tbody>
          <tr><th>{tx('优先级', 'Priority')}</th><th>{tx('数量', 'Count')}</th></tr>
          {Object.entries(byPriority).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
        </tbody>
      </table>
    </>
  );
}
