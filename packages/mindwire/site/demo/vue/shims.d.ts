// tsc 不检查 .vue 文件（构建时用 vue/compiler-sfc 编译），这里只告诉它 import 进来的是组件。
declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent;
  export default component;
}
