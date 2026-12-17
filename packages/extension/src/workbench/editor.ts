// 代码编辑器：CodeMirror 6。每个技能一份 EditorState，切换技能时光标、撤销历史都还在。
import { javascript } from '@codemirror/lang-javascript';
import { syntaxHighlighting } from '@codemirror/language';
import { linter } from '@codemirror/lint';
import { getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from '@codemirror/merge';
import { search } from '@codemirror/search';
import { Compartment, EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { findError } from '../shared/verify.ts';

const compare = new Compartment();
const readOnly = new Compartment();

/** 编辑器自带界面（查找替换、跳转行号等）的中文 */
const zh = EditorState.phrases.of({
  Find: '查找', Replace: '替换为', next: '下一个', previous: '上一个', all: '全选', 'match case': '区分大小写', regexp: '正则', 'by word': '整词匹配',
  replace: '替换', 'replace all': '全部替换', close: '关闭', 'current match': '当前匹配', 'on line': '所在行',
  'replaced $ matches': '已替换 $ 处', 'replaced match on line $': '已替换第 $ 行的匹配', 'Go to line': '跳转到行', go: '跳转',
  'Selection deleted': '已删除选中内容', 'Folded lines': '已折叠', 'Unfolded lines': '已展开', to: '到', 'folded code': '已折叠的代码', unfold: '展开',
  'Fold line': '折叠', 'Unfold line': '展开', Diagnostics: '问题', 'No diagnostics': '没有问题',
});

/** 高亮和配色都走 workbench.css 的变量，自动跟随系统深浅色。 */
const extensions = (onSave: () => void) => [
  keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { onSave(); return true; } }]),
  zh,
  search({ top: true }),
  basicSetup,
  javascript(),
  syntaxHighlighting(classHighlighter),
  EditorView.lineWrapping,
  linter((view) => {
    const code = view.state.doc.toString();
    const error = code.trim() ? findError(code) : null;
    return error ? [{ from: error.pos, to: Math.min(code.length, error.pos + 1), severity: 'error', message: error.message }] : [];
  }, { delay: 400 }),
  compare.of([]),
  readOnly.of([]),
];

export const newState = (code: string, onSave: () => void) => EditorState.create({ doc: code, extensions: extensions(onSave) });

export const createView = (parent: HTMLElement, onChange: () => void) => new EditorView({
  parent,
  dispatchTransactions(trs, view) {
    view.update(trs);
    if (trs.some((tr) => tr.docChanged)) onChange();
  },
});

/** 只替换变化的中间一段，光标和滚动位置不跳。 */
export function replaceCode(state: EditorState, code: string): TransactionSpec {
  const old = state.doc.toString();
  let from = 0;
  while (from < old.length && from < code.length && old[from] === code[from]) from++;
  let end = 0;
  while (end < old.length - from && end < code.length - from && old[old.length - 1 - end] === code[code.length - 1 - end]) end++;
  return { changes: { from, to: old.length - end, insert: code.slice(from, code.length - end) } };
}

export const setReadOnly = (on: boolean): TransactionSpec => ({ effects: readOnly.reconfigure(on ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []) });

/** 在当前代码里标出和 base 相比的改动；null 关闭。 */
export const setCompare = (base: string | null): TransactionSpec => ({
  effects: compare.reconfigure(base === null ? [] : unifiedMergeView({ original: base, mergeControls: false })),
});

export const countChunks = (state: EditorState) => getChunks(state)?.chunks.length ?? 0;
export { goToNextChunk, goToPreviousChunk };
