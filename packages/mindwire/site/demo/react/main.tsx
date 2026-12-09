// React 版入口。先 import './mindwire.ts'（里面调 init），再渲染应用。
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { page } from './mindwire.ts';
import { App } from './App.tsx';
import { mountSwitcher } from '../switcher.ts';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
mountSwitcher('react');
(window as any).demo = { mw: page }; // 端到端测试用
