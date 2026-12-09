// 新建工单表单：受控组件。智能体代填和用户手填改的是同一份 state，区别只在 filled（智能体填过、用户还没改的字段，标黄）。
import { useEffect, useRef } from 'react';
import { PRIORITIES, tx, type Draft, type DraftState } from '../data.ts';

export type { DraftState } from '../data.ts';

export function NewTicketDialog({ draft, onChange, onSubmit, onClose }: {
  draft: DraftState;
  onChange: (next: DraftState) => void;
  onSubmit: (fields: Draft) => void;
  onClose: () => void;
}) {
  const title = useRef<HTMLInputElement>(null);
  // 用户点「新建」打开的，焦点放到标题；智能体代填的不抢焦点（用户可能正在面板里打字）
  useEffect(() => { if (draft.byUser) title.current?.focus(); }, []);

  const field = (key: keyof Draft) => ({
    name: key,
    value: draft.fields[key],
    className: draft.filled.has(key) ? 'ai-filled' : undefined,
    onChange: (e: { target: { value: string } }) => {
      const filled = new Set(draft.filled); filled.delete(key); // 用户改过的字段不再算「智能体填的」
      onChange({ ...draft, fields: { ...draft.fields, [key]: e.target.value }, filled });
    },
  });

  // 非模态：<dialog open> 不加遮罩，用户可以一边开着表单一边让智能体改字段
  return (
    <dialog id="new-dialog" open aria-label={tx('新建工单', 'New ticket')} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } }}>
      <form id="new-form" onSubmit={(e) => {
        e.preventDefault();
        if (!draft.fields.title.trim()) { title.current?.focus(); return; }
        onSubmit(draft.fields);
      }}>
        <div className="row head"><b>{tx('新建工单', 'New ticket')}</b><button type="button" className="x" title={tx('关闭（Esc）', 'Close (Esc)')} onClick={onClose}>×</button></div>
        <label>{tx('标题', 'Title')}<input ref={title} required placeholder={tx('一句话描述问题', 'Describe the problem in one line')} {...field('title')} /></label>
        <label>{tx('优先级', 'Priority')}<select {...field('priority')}>{PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}</select></label>
        <label>{tx('处理人', 'Assignee')}<input placeholder={tx('不填为未指派', 'Leave empty for unassigned')} {...field('assignee')} /></label>
        {draft.filled.size > 0 && <p className="ai-note">{tx('黄框是智能体代填的，检查后由你点「提交」。', 'Fields in yellow were filled in by the agent. Check them, then click Submit yourself.')}</p>}
        <div className="row">
          <button type="submit" className="primary">{tx('提交', 'Submit')}</button>
          <button type="button" onClick={onClose}>{tx('取消', 'Cancel')}</button>
        </div>
      </form>
    </dialog>
  );
}
