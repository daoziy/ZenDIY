# ZenDIY 0.2.4

Zen 浏览器个人定制模组，目标环境为 Zen 1.28b / Firefox 162.x，由 Sine 加载。

## 本次更新：修复 TWP 标题保护（JSProcessActor 内容进程方案）

0.2.3 的实现从浏览器父进程观察并尝试修改网页 DOM。在 Zen/Firefox 的 Fission 多进程环境中，网页 DOM 位于内容进程；父进程的 `document-element-inserted` 观察器不会可靠收到内容进程的文档对象，因此旧版没有把标记写入真实网页的 `<title>`。

0.2.4 改为使用 Firefox 的 `JSProcessActorChild`：

- 主脚本在浏览器父进程注册 `ZenDIYTitleGuard` 进程 Actor。
- 新增 `ZenDIYTitleGuardChild.sys.mjs`，由 Gecko 在网页所在的内容进程执行。
- 在内容进程监听 `document-element-inserted`，收到真正的 `Document` 对象后直接修改本地 DOM。
- `<title>` 出现后立即添加 `class="notranslate"`、`translate="no"` 和诊断属性 `data-zendiy-title-guard="active"`。
- 如果网站替换整个 `<head>` 或 `<title>`，观察器会重新找到新标题并添加标记。
- 观察器只监视 `<html>` 的直接子节点和 `<head>` 的直接子节点，不扫描整张网页的所有 DOM 变化。

使用 JSProcessActor 而不是 JSWindowActor 是有原因的：`document-element-inserted` 通知传递的是 `Document`，而 JSWindowActor 的 observer 注册要求通知 subject 能对应到 Window；JSProcessActorChild 的 observer 则可以接收内容进程中的该通知。Firefox 的 JSActors 文档明确区分了这两种行为。

TWP 10.2.1.0 的 Firefox manifest 将 `pageTranslator.js` 放在 `document_end` 阶段；TWP 标题翻译逻辑会检查 `<title>` 是否包含 `notranslate` 或 `translate="no"`。本版在 HTML 解析早期完成标记，目标是让 TWP 跳过标题翻译，正文仍照常翻译。

**关键：新增文件必须安装到正确位置。** `ZenDIYTitleGuardChild.sys.mjs` 必须与 `ZenWorkflowKit.uc.js` 一起放在用户配置文件的 `chrome/JS/` 目录。用户的 `chrome.manifest` 中 `content userscripts ../JS/` 将该目录映射为 `chrome://userscripts/content/`。如果 Sine 更新后没有自动把这个额外资源文件复制到 `chrome/JS/`，需要手动复制；仅更新 `.uc.js` 不够。

## 如何验证标题标记

请按 F12 打开**当前网页的开发者工具**，切换到 Console，并确认执行上下文是当前网页，而不是 `browser.xhtml`。之前在独立浏览器控制台看到的 `<global>: ChromeWindow chrome://browser/content/browser.xhtml` 表示 `document` 指向浏览器界面，不是网页 DOM。

在重新加载过的英文网页执行：

```javascript
(() => {
  const title = document.querySelector("title");
  return {
    pageTitle: document.title,
    class: title?.className,
    translate: title?.getAttribute("translate"),
    guard: title?.getAttribute("data-zendiy-title-guard"),
  };
})()
```

预期：`class` 包含 `notranslate`，`translate` 为 `no`，`guard` 为 `active`。随后使用 TWP 翻译正文，`document.title` 应保持原文。

如果没有这些值，请在浏览器控制台（Ctrl+Shift+J）搜索 `[ZenDIY]`，检查是否显示“已注册网页内容进程标题保护器”，以及是否有无法加载 `.sys.mjs` 的错误。

## 功能

- 关闭当前标签后优先激活上方（左侧）可见标签；若当前标签位于最上方，则选择下方标签。
- 从文件夹内标签、独立置顶标签或普通标签打开关联新标签时，将新标签放到来源标签右侧（垂直标签栏中即下方）。
  - 文件夹中的新标签加入同一文件夹。
  - 独立置顶标签打开的新标签也会置顶，以便留在置顶区域中。
  - 普通标签的新标签也会明确移动到来源标签之后。
- 在书签文件夹上右键，选择“添加网页到文件夹”。
- 每次收藏前均显示标题编辑窗口；成功后窗口直接关闭，不显示成功提示。
- 新书签默认添加到目标文件夹底部，可在设置中改为顶部。
- TWP 标题保护通过内容进程 JSProcessActor 实现：正文照常翻译，网页 `<title>` 保持原文。

## 设置

Zen 设置 → Sine Mods → ZenDIY。

| 设置 | 默认值 | 作用 |
|---|---|---|
| 关闭标签页后激活上方（左侧）标签页 | 开启 | 关闭当前标签后优先激活上方标签 |
| 在当前标签右侧（下方）打开新标签页 | 开启 | 统一控制文件夹、置顶区和普通标签的关联标签位置 |
| 显示“添加网页到文件夹”右键菜单 | 开启 | 控制书签文件夹右键命令是否显示 |
| 新书签在目标文件夹中的位置 | 底部 | 可选择底部或顶部 |

标题编辑窗口始终启用，不再提供开关。

## 更新方法

将以下文件更新到原 GitHub 仓库根目录：

- `theme.json`
- `preferences.json`
- `ZenWorkflowKit.uc.js`
- `ZenDIYTitleGuardChild.sys.mjs`（新增）
- `README_zh-CN.md`
- `README-Localization-Notes.md`
- `assets/`

更新后在 Sine 中刷新 ZenDIY，然后完全退出并重启 Zen。重启后检查配置文件 `chrome/JS/ZenDIYTitleGuardChild.sys.mjs` 是否实际存在。如果不存在，请把 ZIP 中同名文件手动复制到该目录。然后重新加载英文网页再测试。

## 兼容性

目标环境为 Zen 1.28b / Firefox 162.x。使用 `ChromeUtils.registerProcessActor`、`JSProcessActorChild` 和内容进程 `document-element-inserted` 通知。TWP 兼容逻辑依据其公开源码中的 `notranslate` / `translate="no"` 判断实现。

这是浏览器特权模组，只应从可信仓库安装。Zen 或 Firefox 更新后，内部接口可能变化。
