# Sine 中文界面语言包：排查与提交说明

Sine 从 v2.3 系列开始加入界面本地化支持。官方 v2.3 发布说明最初列出的语言是 English 和 Polski；是否识别新的语言目录还取决于当前安装版本的语言资源注册/选择逻辑，不能仅凭创建一个 `zh-CN` 文件夹就断定它会自动生效。

## 首先确认正在使用的语言代码

在 Firefox/Zen 的浏览器控制台（Ctrl+Shift+J，确保执行环境是浏览器界面）检查：

```js
Services.locale.appLocaleAsBCP47
Services.locale.requestedLocales
Services.prefs.getStringPref("intl.locale.requested", "<not set>")
```

`zh-CN` 是有效的 BCP 47 语言代码格式。若 `appLocaleAsBCP47` 返回 `en-US`，Sine 很可能仍按英文应用语言选择英文目录；仅增加 `locales/zh-CN/` 不会自动令当前应用语言切换成中文。需要确认 Sine 的当前版本如何选取 locale，以及它使用的是应用语言还是用户请求语言。

## 文件结构与目录名

Sine 的安装配置把仓库中的 `locales` 目录部署到配置文件的 `chrome/JS/locales`。但这只说明部署目标，不代表任意命名的子目录都会被当前运行版本自动扫描。要确认正确布局，应以你本机 `chrome/JS/locales` 现有语言目录的内部结构为准：中文目录必须与英文目录保持相同的文件层级、文件名、资源格式和键名，只翻译字符串值。

不要把中文文件直接覆盖英文目录作为长期方案：这会在 Sine 更新时被覆盖，也会让英文 UI 用户看到中文。

## 向官方提交

Sine 的 CONTRIBUTING.md 指引贡献者 fork 仓库、从 `cosine` 分支创建修改，并提交 Pull Request；项目要求按仓库格式化配置整理代码并测试改动。对纯语言文件，建议：

1. Fork `CosmoCreeper/Sine`。
2. 从 `cosine` 分支创建 `locale-zh-CN` 分支。
3. 按官方仓库 `locales/` 中现有语言的真实结构新增 `zh-CN` 目录，保持文件路径和键名完全对应。
4. 检查所有键都覆盖，变量占位符、HTML/Markdown 标记、换行和快捷键占位符没有被翻译破坏。
5. 在 Zen + 当前 Sine 版本下切换到中文语言环境，完整检查设置页、模组列表、提示消息和命令面板；录制简短演示。
6. 向官方 `cosine` 分支提交 Pull Request，说明语言代码、测试环境和未翻译项目。

官方贡献说明明确要求对用户可见改动提供实际功能的屏幕录制；如果只是增加翻译资源，可以用录屏展示中文界面及语言切换结果。

在没有看到你本机 `chrome/JS/locales` 现有目录树、文件名和 Sine 版本号之前，不能可靠断言此前未生效的唯一原因就是 `zh-CN` 文件夹命名。更可能的排查顺序是：当前应用 locale 不匹配、Sine 版本不扫描新增目录、子目录/文件命名结构不一致、修改后没有完整重启。
