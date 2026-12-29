# ZenDIY 0.2.5

## 本版修复

1. 修正网页标题保护模块的加载路径。之前主脚本错误地使用 `chrome://userscripts/content/`，该地址映射到 `chrome/JS/`；但 Sine 安装的模组实际位于 `chrome/sine-mods/`。现在改为从 Sine 自身的内容映射加载：
   `chrome://sine/content/ZenDIY/ZenDIYTitleGuardChild.sys.mjs`。
2. 主脚本正式命名为 `ZenDIY.uc.js`，标题保护模块命名为 `ZenDIYTitleGuardChild.sys.mjs`。所有运行文件统一使用 ZenDIY 名称。
3. 新增设置「添加网页时使用原标题名称（不使用翻译后的）」，默认开启。开启时内容进程会给网页 `<title>` 添加 `notranslate` 和 `translate="no"`；关闭时不添加标记，TWP 可以正常翻译标题。正文翻译不受影响。
4. 设置更改后请重新加载网页；已加载的页面不会自动补做或撤销标题保护。

## 文件结构

```text
chrome/sine-mods/ZenDIY/
  theme.json
  preferences.json
  ZenDIY.uc.js
  ZenDIYTitleGuardChild.sys.mjs
  README_zh-CN.md
  README-Localization-Notes.md
  assets/
```

`chrome/JS/` 是 Sine 引擎及 userChrome 脚本的目录，不是本模组附加文件的目标目录。Sine 的 `chrome.manifest` 映射 `content sine ../sine-mods/`，所以附属模块应从 `chrome://sine/content/` 加载。不要手动把模组文件复制到 `chrome/JS/`。

## 安装 / 从旧版迁移

本版将 Sine 内部 ID 统一改为 `ZenDIY`，因此不建议直接覆盖旧安装。请按以下顺序迁移：

1. 在 Zen 设置 → Sine Mods 中移除旧的 ZenDIY 安装。
2. 将本版 ZIP 中的全部文件更新到 GitHub 仓库根目录。
3. 在 Sine 中重新添加同一个 GitHub 仓库并安装。
4. 完全退出 Zen 后重新启动。
5. 确认文件位于 `chrome/sine-mods/ZenDIY/`，其中包含 `ZenDIY.uc.js` 和 `ZenDIYTitleGuardChild.sys.mjs`。
6. 重新加载一个尚未翻译的英文网页，再使用 TWP 翻译正文。

书签、标签行为使用的偏好键仍为 `mod.zendiy.*`，不会因为这次文件改名而改变。

## 验证模块 URL

在浏览器控制台执行：

```javascript
(await (async () => {
  const url = "chrome://sine/content/ZenDIY/ZenDIYTitleGuardChild.sys.mjs";
  const response = await fetch(url);
  const source = await response.text();
  return { status: response.status, ok: response.ok, length: source.length, hasActor: source.includes("ZenDIYTitleGuardChild") };
})())
```

预期 `status: 200`、`ok: true`、`hasActor: true`。此检查只确认模块文件可读取，不单独证明 Actor 已执行。

## 验证网页标题标记

在目标网页按 F12 打开开发者工具，确认 Console 执行上下文为当前网页，再执行：

```javascript
(() => {
  const title = document.querySelector("title");
  return {
    pageURL: location.href,
    pageTitle: document.title,
    class: title?.className,
    translate: title?.getAttribute("translate"),
    guard: title?.getAttribute("data-zendiy-title-guard")
  };
})()
```

原标题选项开启时，预期 `class` 包含 `notranslate`、`translate` 为 `no`、`guard` 为 `active`，而网页标题保持原文。

## 设置项

- 关闭标签页后激活上方（左侧）标签页。
- 在当前标签右侧（下方）打开新标签页。
- 显示「添加网页到文件夹」右键菜单。
- 新书签在目标文件夹中的位置：底部 / 顶部。
- 添加网页时使用原标题名称（不使用翻译后的）：默认开启。开启时 TWP 正文照常翻译，但标题不翻译。

## 兼容性说明

目标环境：Zen 1.28b / Firefox 162.x。脚本使用 Gecko 特权接口，Zen/Sine 更新后内部接口可能变化。语法检查不等于本机实测。
