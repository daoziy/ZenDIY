# Zen Workflow Kit 0.1.1

面向 Zen Browser 1.28b（Firefox 162.0.2）的实验性 JavaScript 模组。

## 功能

1. **文件夹内打开新标签**：从 Zen 原生文件夹中的标签打开关联标签时，将新标签归入同一文件夹，并尽量移动到来源标签紧邻的右侧（纵向侧栏中即下方）。此功能保留自 0.1.0，用户已确认有效。
2. **关闭后回到上方标签**：在调用 Firefox/Zen 的 `gBrowser.removeTab()` 之前，先记录当前标签上方最近的可见标签；原生关闭流程结束后再次选中该标签，并在关闭动画后复核。`TabClose` 事件作为未覆盖关闭路径的备用处理。
3. **书签文件夹右键快速收藏**：在书签文件夹上右键，选择「收藏当前网页到此文件夹」，当前页面直接插入该目录顶部，不弹出编辑对话框。通过 `PlacesUtils.getConcreteItemGuid()` 解析真实文件夹 GUID；优先使用 Places 事务接口，失败或不可用时回退到 `PlacesUtils.bookmarks.insert()`。

## 本次修复（0.1.1）

- 修复关闭标签时旧逻辑可能错过 `TabClose` 的问题：不再只依赖事件发生时 `gBrowser.selectedTab` 是否仍指向关闭中的标签，而是在 `removeTab()` 执行前捕获上方标签。
- 对原生关闭结果进行多次短延迟复核，降低 Zen 自己的标签选择逻辑覆盖模组选择结果的概率。
- 将 `PlacesUtils`、`PlacesTransactions`、`PlacesUIUtils` 分开导入，避免某一个模块导入失败导致整个书签服务变量被清空。
- 用 `PlacesUtils.getConcreteItemGuid()` 获取文件夹 GUID，兼容 Places 文件夹快捷方式；再通过 `bookmarks.fetch()` 确认目标确实是文件夹。
- 书签事务不可用时回退到书签数据库 API，避免因为事务模块导入或接口异常而完全无法收藏。

## 兼容性与限制

- 目标环境：Zen 1.28b / Firefox 162.0.2 / Windows 10。
- 使用 Zen 的 `zen-folder`、`addTabs()` 等内部接口；这不是 Zen 官方稳定 API，浏览器升级后可能需要调整。
- 需要具备浏览器界面脚本权限的加载器（例如 Sine 的 JavaScript 模组，或 fx-autoconfig）。Zen 原生 CSS Mod 和普通网页脚本不能完成这些浏览器界面操作。
- 书签命令针对主浏览器窗口中的原生 Places 书签上下文菜单（书签栏、书签菜单、书签侧栏）。独立 Library 窗口未纳入本版本。
- 书签插入位置为目标文件夹最上方；允许同一网址重复收藏。
- 优先使用 PlacesTransactions 时，收藏可参与撤销/重做；如果事务模块不可用并触发直接 API 回退，书签本身会成功保存，但该次操作不一定进入 Firefox 的撤销历史。
- 关闭标签行为通过包装 `gBrowser.removeTab()` 实现。若 Zen 后续改为完全绕过该方法的自定义关闭路径，需根据新版本调整；`TabClose` 备用处理仍会尝试接管。
- 本文件已通过静态 JavaScript 语法检查，并用模拟的标签栏与 Places 书签服务验证了核心分支（关闭 B 后选择上方 A；向目标文件夹顶部插入书签）。这不等同于在用户机器上的 Zen 实例进行真实交互验证。请先保留原扩展和配置备份，测试通过后再决定是否卸载旧扩展。

## Sine 更新

如果此前已通过 Sine 安装 0.1.0：

1. 将本版本中的 `ZenWorkflowKit.uc.js`、`theme.json` 和 `README_zh-CN.md` 更新到你自己的 GitHub 仓库根目录。
2. 确认 `theme.json` 中的 `version` 已变成 `0.1.1`，提交 GitHub。
3. 在 Zen 的 Sine Mods 页面检查更新；如 Sine 未自动刷新，先移除旧版模组，再从自己的仓库重新安装。
4. 完全退出并重新启动 Zen，避免旧脚本仍驻留在当前浏览器窗口。

如果你使用 fx-autoconfig，则将新版 `ZenWorkflowKit.uc.js` 覆盖配置文件目录中的 `chrome/JS/ZenWorkflowKit.uc.js`，然后完全重启 Zen。

## 排错

- 打开浏览器控制台（Ctrl+Shift+J），搜索 `[ZenWorkflowKit]`。
- 启动时会输出 `placesUtils`、`placesTransactions`、`placesUIUtils` 三个服务的加载状态。
- 收藏失败时，新版本会尽可能显示具体原因，而不是笼统提示「服务不可用或目标文件夹无效」。
- 如果收藏菜单不出现，先在书签栏中的普通文件夹图标/名称上右键测试，再查看控制台中是否出现「已添加书签文件夹右键命令」。
- 暂停/禁用模组即可恢复原生行为。
