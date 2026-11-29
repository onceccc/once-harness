'use strict';
/*
 * Electron utilityProcess.fork 以 CommonJS 加载入口，而宿主实现是 ESM。
 * 这里只做一层动态 import 引导，不包含业务逻辑。
 */
import('../dist/host-main.js').catch((error) => {
  console.error('[once-host] 启动失败', error);
  process.exit(1);
});
