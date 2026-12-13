# 功能分支协作资料

这个目录用于在不同设备间接续实验。当前公开同步目标为 [feature_storymode](https://github.com/Eki-Raku/tango-for-two/tree/feature_storymode/DO-NOT-MERGE)。任何推送到这里的内容都对公众可见。目录名只是提醒，Git 合并时不会自动排除它。

## 从哪里开始

- [故事模式实验](experiments/storymode/README.md) 介绍设计背景、模型准备、选声台和离线测试。
- [检索对照](experiments/storymode/coverage/README.md) 说明如何生成三套查询、记录候选并复核结果。
- 在仓库根目录执行以下 Git 命令。运行工具时切换到其说明指定的目录。换机后自行准备虚拟环境、模型和有权使用的样本。

## 推送规则

| 内容 | 处理方式 |
| --- | --- |
| `README.md`、`experiments/storymode/` 中经审查的设计文档、方法、汇总结论、工具源码、测试、依赖说明和固定测试名单 | 仅在功能分支按文件提交，提交前核对脱敏和可复现性 |
| `storymode/` 等本地工作目录 | 仅本机使用。需要共享的结论或工具先整理到 `experiments/`，再逐项审查 |
| 原声、切片、生成音频、转写、试听页、检索回执、原始数据、模型权重、环境、缓存和日志 | 留在本地。实验产物不随工具提交 |
| 真实聊天与存档、凭据、签名材料、内部运维信息、设备型号、用户名和本机绝对路径 | 禁止推送。示例使用占位符、相对路径或环境变量 |

新实验先设置忽略规则，再运行工具。保留复现所需的输入格式、版本和命令。汇总数据要说明样本、分母、人工参与及未验证的部分。不要从公开玩法文档链接本地工作路径。

## 提交前检查

```powershell
git status -sb
git branch --show-current
git check-ignore -v DO-NOT-MERGE/storymode/README.md DO-NOT-MERGE/experiments/storymode/coverage/control_raw.json
git ls-files -- DO-NOT-MERGE/storymode
git ls-files -ci --exclude-standard -- DO-NOT-MERGE
```

确认当前分支为 `feature_storymode`。两个示例路径应命中忽略规则，两条 `git ls-files` 应为空。忽略规则对已经跟踪的文件不生效。

```powershell
git add -- DO-NOT-MERGE/README.md
git diff --cached --name-status
git diff --cached --check
git diff --cached -- DO-NOT-MERGE
```

按需补充明确的文件路径。不要用 `git add -f` 绕过忽略规则。检查完整暂存区，发现原始素材、个人信息或无关文件时先取消对应文件的暂存。提交后只向已获准的功能分支推送。

## 合回主线

主线只接收准备发布的改动。优先把产品改动与实验资料拆成不同提交，在干净的集成分支选择需要的产品提交。若一个提交混有两类内容，在集成分支整理出仅含产品文件的提交。保留功能分支上的协作资料。

提合并请求前将下方占位符换成实际目标分支。第一条命令应无输出，第二条用于检查根目录忽略规则及其他路径是否夹带实验配置。不要依靠目录名称、`.gitignore` 或合并时自动过滤来隔离资料。

```powershell
git diff --name-status 'origin/<目标分支>...HEAD' -- DO-NOT-MERGE
git diff --stat 'origin/<目标分支>...HEAD'
```
