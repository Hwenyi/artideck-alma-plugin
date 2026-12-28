# Artideck for Alma

在 Alma 对话里创建和检查本地 Artideck 作品。文档批注、回答和画板反馈可以回到关联的原对话。此仓库独立维护 Alma 适配层。

## 安装与更新

在 Alma 的「设置 → 插件」中选择从 GitHub 安装，粘贴下面的仓库地址并启用。

```text
https://github.com/Hwenyi/artideck-alma-plugin
```

在 macOS 上准备 Node.js 20.12 或更高版本及 npm。插件优先复用协议兼容的本机 `adeck`。没有可用版本时，首次准备需要联网，私有运行时放在 `~/.config/alma/artideck-alma/runtime/`。不用全局安装，也不用改 shell 配置。

- **Artifacts Only** 加载 `artifacts` 和 `interface-craft`。
- **Full**（默认）加载全部配套技能，并为会话提供工作流程指引。
- 在插件设置里关闭「自动处理评论」可改为只通知。停用插件会撤销技能入口、监听和本插件的 Hub 注册。用户作品与批注会保留。

运行「检查 Artideck」核对插件、CLI 和技能版本。使用「Artideck · 评论回传状态」确认回传。后续在插件设置中点「更新」，由 Alma 下载和重新激活。

如果更新下载中断，检查 GitHub 连接后重试。插件条目消失时，重新用上面的地址安装。若运行时准备失败，检查 Node.js、npm、网络与目录权限后重新启用。技能或 Integration 同名时先核实归属，保留用户自己的文件。

Alma 0.4.3135 在后端重启后可能丢失内存中的 GitHub 更新来源。如果「检查 Artideck」提示未加载来源，请对照仓库清单确认是否有新版。需要升级时，记下当前模式和评论设置，卸载后从同一地址安装并恢复设置。卸载后私有运行时缓存可能保留，宿主没有单独的卸载回调。

## 维护

[上游 Artideck](https://github.com/Innei/artideck) 的技能和启动器保存在 `upstream/`，版本及原始提交见 [来源记录](upstream/package.json)，授权见 [MIT 许可](upstream/LICENSE)。插件版本由 `manifest.json` 独立管理，发布时同步调整 `integration/integration.json`。

使用已登录的 GitHub CLI、Node.js 22 和 Bun 执行以下检查。

```sh
node scripts/upstream.mjs verify
bun test
```

GitHub Actions 每天检查正式版，也可手动触发。兼容的变化进入 `sync/artideck-v*` 候选分支。许可、资源清单、启动器、Hook 或 Integration 协议变化需要维护者复核。先在 `release/*` 分支通过校验，再把验证过的提交推进 `main`。Alma 读取 `main` 的清单和源码归档，发布前请确认版本已提升。
