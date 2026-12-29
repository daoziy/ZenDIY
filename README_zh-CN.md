# ZenDIY 0.2.6

## 本版修复

1. 0.2.5 仅监听 `document-element-inserted`，没有捕获当前 HTML 文档初始化时使用的关键通知。0.2.6 同时监听 `initial-document-element-inserted` 和 `document-element-inserted`。
2. 将 Actor 名称升级为 `ZenDIYTitleGuardV026`，避免旧版本已注册的 Actor 名称在当前浏览器会话中阻止新版本加载。
3. 内容进程模块增加三阶段诊断日志：Actor 实例化、接收文档通知、成功给 `<title>` 写入标记。
4. 标题观察器改为监视 `<head>` 子树变化，以捕获标题元素的插入、替换及内部节点变化。
5. 保留设置「添加网页时使用原标题名称（不使用翻译后的）」。默认开启；关闭时不添加排除标记。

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

主脚本从以下地址加载内容进程模块：

`chrome://sine/content/ZenDIY/ZenDIYTitleGuardChild.sys.mjs`

## 更新方法

1. 在 Sine 中更新 ZenDIY 文件，确保 `ZenDIY.uc.js` 和 `ZenDIYTitleGuardChild.sys.mjs` 两个文件都在模组目录中。
2. 完全退出所有 Zen 进程，再重新启动，确保新的 Actor 注册名称生效。
3. 打开一个尚未翻译的 HTTP/HTTPS 网页，再使用 TWP 翻译正文。
4. 在网页 F12 控制台检查 `document.querySelector('title')` 的 `class`、`translate` 和 `data-zendiy-title-guard` 属性。

## 诊断日志

在浏览器控制台（Ctrl+Shift+J）中筛选 `[ZenDIY][TitleGuard]`，正常情况下应出现：

- `内容进程 Actor 已实例化。`
- `收到文档观察通知`，其中 topic 应至少出现 `initial-document-element-inserted`。
- `已开始监视网页标题`。
- `已给网页 <title> 添加排除标记`。

如果只出现主脚本的「已注册」日志，但完全没有上述内容进程日志，说明 Actor 没有被文档通知触发；如果收到通知但没有写入标记，则检查同一日志后的警告和错误。

## 设置项

- 关闭标签页后激活上方（左侧）标签页。
- 在当前标签右侧（下方）打开新标签页。
- 显示「添加网页到文件夹」右键菜单。
- 新书签在目标文件夹中的位置：底部 / 顶部。
- 添加网页时使用原标题名称（不使用翻译后的）：默认开启。

## 兼容性

目标环境：Zen 1.28b / Firefox 162.0.2。该版本有针对性修正，但仍需在实际浏览器中验证。语法检查不等于实机测试。
