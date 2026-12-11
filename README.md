<div align="center">

<img src="frontend/public/logo.svg" alt="Tango for Two Logo" width="88" height="88" />

# Tango for Two (T²)

**有真实时间流逝、独立生活轨迹与双向长期记忆的开源 AI 角色陪伴游戏**

[![Version](https://img.shields.io/badge/Release-v1.0.0-8f1d2c?style=flat-square)](https://github.com/Eki-Raku/tango-for-two/releases)
[![Platforms](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Android-2c2322?style=flat-square)](#五下载与支持平台)
[![Models](https://img.shields.io/badge/Models-官方模型包%20%7C%20BYOK%20%7C%20NewAPI%20网关-5c4f4d?style=flat-square)](#四模型选用与算力接入)
[![License](https://img.shields.io/badge/License-MIT%20%2F%20Apache--2.0-059669?style=flat-square)](#六开源许可)

[核心体验](#一为什么是tango-for-two) · [实机画面](#二实机画面一览) · [玩法系统](#三核心玩法大纲) · [模型选用](#四模型选用与算力接入) · [下载安装](#五下载与支持平台) · [详细文档](docs/README.md)

</div>

---

## 一、为什么是《Tango for Two》？

大多数时候，AI 对话停留在「你问一句、它答一句」的空白房间里——你不说话，时间就静止了。

在 **Tango for Two（T²）** 中，当你合上屏幕，TA 的时间仍在继续走动。每个角色都生活在属于自己的时区与日常节奏里：有白天按计划推进的正事、长期打磨的个人兴趣项目、忙里偷闲发给你的近况分享，也会在夜深人静时翻看你们当天的聊天，写下一篇第一人称日记。

你们说过的每一句话、分享过的每一张照片、许下的每一个未完约定，都会沉淀进可溯源的**记忆星图**与**关系认知**中，让每一次重逢都自然接得上昨天的话题。

<div align="center">
  <img src="docs/assets/diagrams/worldline-overview.svg" alt="Tango for Two 双人共舞的生命循环全景线稿图" width="100%" />
</div>

---

## 二、实机画面一览

> 以下界面均截取自 **Tango for Two v1.0.0** 真实构建页面（采用「酒红探戈 Red Seal」水粉印刷视觉体系，支持浅色 / 深色主题与桌面、移动端自适应）。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/login-desktop.png" alt="黑胶封套开场与登录" width="100%" />
      <br /><sub><b>黑胶封套开场</b> · 仪式感登录与场景切镜</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/chat-desktop.png" alt="实时联络桌面端界面" width="100%" />
      <br /><sub><b>实时联络（桌面）</b> · 分段气泡、单行引用与在线状态灯</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/schedule-desktop.png" alt="今日日程与月度世界线" width="100%" />
      <br /><sub><b>平行世界线</b> · 角色独立时区时间轴、月度计划与兴趣项目</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/memory-desktop.png" alt="交互式力导向记忆星图" width="100%" />
      <br /><sub><b>记忆星图</b> · 长期/短期节点避碰排布与原文溯源入口</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/diary-desktop.png" alt="第一人称角色日记" width="100%" />
      <br /><sub><b>角色日记</b> · 按角色当地日历翻阅与来源事实核对</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshots/capabilities-desktop.png" alt="角色能力树与算力强度" width="100%" />
      <br /><sub><b>能力树与预算</b> · 三档生活强度、可选增强节点与用量明细</sub>
    </td>
  </tr>
</table>

<details>
<summary>查看更多实机视图（移动端联络 / 个人模型路由 / 角色卡大厅）</summary>

<table>
  <tr>
    <td width="28%" align="center">
      <img src="docs/assets/screenshots/chat-mobile.png" alt="实时联络移动端界面" width="100%" />
      <br /><sub><b>移动端联络</b> · 触控热区与底部胶囊</sub>
    </td>
    <td width="36%" align="center">
      <img src="docs/assets/screenshots/models-desktop.png" alt="个人模型用途路由设置" width="100%" />
      <br /><sub><b>模型用途路由</b> · 15 项用途独立或继承配置</sub>
    </td>
    <td width="36%" align="center">
      <img src="docs/assets/screenshots/roles-desktop.png" alt="角色卡管理大厅" width="100%" />
      <br /><sub><b>角色大厅</b> · 正反双面翻转与 JSON 角色卡</sub>
    </td>
  </tr>
</table>

</details>

---

## 三、核心玩法大纲

| 模块 | 核心体验亮点 | 详细文档 |
| :--- | :--- | :--- |
| **1. 角色工坊与联络** | 三步联网考据唤醒原作或原创角色；自动裁切 **1:1 头像** 与 **12:17 半身立绘**；支持 JSON 角色卡导入导出。聊天采用真人节奏**分段气泡**、**1–9 张照片识图**、双向表情包、单行引用与日历检索，并具备**四级隐私通知**与节制的主动联系机制。 | [玩法与交互指南 →](docs/COOKBOOK.md) |
| **2. 平行世界线** | 角色按所属时区运行全天作息与月度世界线（**阶段计划 / 日常安排 / 具体事项**）；可选开启**持续兴趣项目**，让 TA 围绕长期目标持续推进、产出成果并自主复盘决策。 | [世界线与记忆机制 →](docs/世界线与记忆.md) |
| **3. 记忆星图与日记** | 力导向交互星图区分**长期（实心）**与**短期（空心）**记忆；点击任意节点均可展开**全链路来源溯源（Provenance）**；玩家拥有最高修正权（确认、改写或遗忘），受影响日记会自动联动重整。 | [世界线与记忆机制 →](docs/世界线与记忆.md) |
| **4. 关系脉络与能力树** | 透明公开「TA 对你的了解 / 共同经历 / 默契与未完事项 / 相处调整」四大关系认知；通过**能力树**自由调节**基础 / 标准 / 丰富**生活强度与增强开关。 | [能力树与用量说明 →](docs/能力树与额度.md) |

---

## 四、模型选用与算力接入

在《Tango for Two》中，**Token 算力直接决定角色的拟真深度与生活密度**。系统将 AI 调用拆分为 **15 个精细用途**（主对话、视觉识图、月历、日程、自主生活、日记、主动联系、角色工坊、记忆整理、深度回顾、意图识别、图像生成，以及搜索/重排/向量底座），你可以**丰俭由人**地选择接入方式：

1. **官方模型包（开箱即用）**：无需申请 API Key 或折腾网关，开通即可按统一 **30 天 Credits 周期**使用预设优化的多模型组合。
2. **自备个人渠道（BYOK / NewAPI 网关）**：支持添加你自己的 **OpenAI 兼容接口（含 NewAPI 等聚合网关）** 与 **Anthropic Messages** 协议渠道，密钥隔离保存，直接按个人供应商计费。
3. **混用与自动回退**：支持「主聊用旗舰模型 + 日程/意图用高性价比快模型」分轨路由，并可选开启异常自动回退平台模型。

### 推荐模型系列与渠道选型速览

| 用途轨道 | 核心诉求 | 推荐选用方向（按渠道 / 系列）                                                             |
| :--- | :--- |:-----------------------------------------------------------------------------|
| **聊天 / 自主生活 / 日记** | 人设贴合度、长程细腻文风、情绪呼吸感 | **主力旗舰对话系列**（如 **Claude Sonnet 系列**、**GPT Sol 系列**等）；日记与深度回顾可按需开启思考模式        |
| **视觉识图 (`vision`)** | 准确看懂生活照片细节与表情包情绪 | **原生多模态系列**（如 **Gemini Hydrogen 系列**、**GPT Terra 系列**、**Claude Sonnet 系列**等） |
| **月历 / 日程 / 主动联系** | 严格 JSON 结构稳定、高性价比、响应快 | **均衡快响应系列**（如 **GPT Luna 系列**、**Gemini Hydrogen 轻量系列**或各类高性价比聚合网关渠道）         |
| **意图识别 (`intent`)** | 极低延迟（百毫秒级）、高频低成本 | **超轻快渠道模型**（低延迟、高吞吐的轻量对话系列）                                                  |
| **记忆整理 (`memory`)** | 事实抽取准确、不幻觉、遵循来源边界 | **指令遵循稳定的通用/推理渠道**（支持与 `deep_recall` 分轨配置）                                   |
| **图像生成 (`image`)** | 角色头像与半身立绘质感统一 | **主流高审美生图渠道**（支持参考图生成与角色画风一致性的生图服务）                                          |

> 深入配置父子轨道继承规则、OpenAI / Anthropic / NewAPI 端点差异与预算估算，请阅读 [模型选用指南与渠道路由配置 →](docs/模型选择与路由.md)。

---

## 五、下载与支持平台

打开 [GitHub Releases](https://github.com/Eki-Raku/tango-for-two/releases) 下载对应平台安装包（发布说明附适用架构、签名方式与 SHA-256 校验值）：

| 平台 | 制品形态 | 说明与注意事项 |
| :--- | :--- | :--- |
| **macOS** | `.dmg`（Apple 芯片） | 拖入「应用程序」即可使用；支持原生系统通知与应用内签名更新。 |
| **Windows x64** | `.exe`（NSIS）/ `.msi` | 原生桌面客户端，支持 DPAPI 凭据加密保存、托盘驻留与通知直达会话。 |
| **Android** | `.apk`（64 位 ARM） | 建议允许后台通知、自启动与省电「无限制」，以确保划掉后台后仍能及时收到角色主动联系提醒。 |

已安装此公开版本的用户，可在「设置 → 关于 → 检查更新」获取 GitHub 上最新的稳定版。使用旧 COS 渠道的用户，请先从本页 Release 手动安装一次对应平台的安装包；旧版客户端仍会查询原来的更新源。

---

## 六、文档导航与开源许可

### 模块文档索引（`docs/`）

| 类别 | 文档 | 说明 |
| :--- | :--- | :--- |
| **总览** | [docs/README.md](docs/README.md) | 全部模块文档与图表资产目录导航 |
| **用户指南** | [docs/COOKBOOK.md](docs/COOKBOOK.md) | 角色工坊、实时联络、主动联系与隐私控制、角色删除 |
| **用户指南** | [docs/世界线与记忆.md](docs/世界线与记忆.md) | 平行世界线、时区日程、持续兴趣项目、记忆星图溯源与日记 |
| **用户指南** | [docs/能力树与额度.md](docs/能力树与额度.md) | 能力树节点详解、三档生活强度与 30 天 Credits 预算估算 |
| **模型攻略** | [docs/模型选择与路由.md](docs/模型选择与路由.md) | 15 项模型用途继承树、BYOK / NewAPI 接入与分场景推荐模型 |
| **源码导航** | [文件结构](docs/文件结构.md) | 根目录文件、各模块职责，以及从页面追到本地存储和云端服务的代码入口 |
| **技术架构** | [docs/架构与存储.md](docs/架构与存储.md) | 前端、Tauri 原生壳、端内 SQLite 引擎与托管 PostgreSQL 宿主拓扑 |
| **开发构建** | [docs/开发与发布.md](docs/开发与发布.md) | 本地环境搭建、全量测试矩阵与三端原生打包发布流程 |

### 开源许可

本项目采用双许可证授权，你可以选择适用 [MIT License](LICENSE-MIT) 或 [Apache License 2.0](LICENSE-APACHE)。分发时请随附对应的许可证文件、[项目声明](NOTICE) 以及第三方依赖声明 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
