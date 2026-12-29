# ZenDIY 0.2.9

Zen 浏览器个人定制模组，面向 Zen 1.28b / Firefox 162。

## 本版调整

1. 移除此前尝试通过 JSProcessActor / JSWindowActor 保护 TWP 网页标题的代码。该功能已经由独立的 Tampermonkey 用户脚本「TWP 网页标题保护（保留原标题）」负责。
2. 删除 `ZenDIYTitleGuardChild.sys.mjs`，不再注册任何内容进程或窗口 Actor，也不再需要把额外模块部署到 Sine 目录。
3. 删除 ZenDIY 中已经失去独立意义的「添加网页时使用原标题名称」选项。启用或停用原标题保护，直接在 Tampermonkey 中启用或停用对应用户脚本即可。
4. 保留并整理原有标签页和书签功能：关闭后优先激活上方标签、关联新标签紧跟来源标签、右键书签文件夹添加网页、添加前编辑标题、书签可插入目标文件夹顶部或底部。
5. 将遗留的内部包装标记从旧项目名称改为 ZenDIY。

## 设置项

- 关闭标签页后激活上方（左侧）标签页
- 在当前标签右侧（下方）打开新标签页
- 显示「添加网页到文件夹」右键菜单
- 新书签在目标文件夹中的位置：底部 / 顶部

添加书签时的标题编辑窗口始终显示。

## 安装目录

由 Sine 管理，目录通常为：

```text
chrome/sine-mods/ZenDIY/
  theme.json
  preferences.json
  ZenDIY.uc.js
  README_zh-CN.md
  assets/
    ZenDIY-Bookmark.png
    ZenDIY-Bookmark.svg
```

不需要将脚本复制到 `chrome/JS`，也不需要额外的 `.sys.mjs` 文件。

## 关于网页原标题

ZenDIY 不再直接操作网页 DOM。请单独安装并启用 Tampermonkey 用户脚本「TWP 网页标题保护（保留原标题）」。该脚本在网页 `document-start` 阶段为 `<title>` 添加 `notranslate` 和 `translate="no"`，使 TWP 继续翻译正文但跳过网页标题。

如果希望 TWP 也翻译标题，在 Tampermonkey 中暂时停用该用户脚本并重新加载网页。

## 更新

1. 更新 GitHub 仓库中的 `theme.json`、`preferences.json`、`ZenDIY.uc.js`、`README_zh-CN.md` 和 `assets/`。
2. 在 Sine 中更新 ZenDIY。
3. 完全退出并重新启动 Zen。
4. 可删除旧目录中遗留的 `ZenDIYTitleGuardChild.sys.mjs`；新版不再引用它。

## 注意

Zen 的内部标签和书签接口可能随版本变化。升级 Zen 或 Sine 后，建议先检查标签定位和书签右键添加功能。
