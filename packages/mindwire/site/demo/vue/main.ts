// Vue 版入口。先 import './mindwire.ts'（里面调 init），再挂应用。
import { createApp } from 'vue';
import { page } from './mindwire.ts';
import App from './App.vue';
import { mountSwitcher } from '../switcher.ts';

createApp(App).mount('#root');
mountSwitcher('vue');
(window as any).demo = { mw: page }; // 端到端测试用
