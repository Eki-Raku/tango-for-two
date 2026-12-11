# 第三方声明

Tango for Two 的项目许可证见 [MIT](LICENSE-MIT) 和 [Apache-2.0](LICENSE-APACHE)。构建所用第三方软件沿用各自的许可证。

| 组件 | 许可证与声明位置 |
| --- | --- |
| Tauri 原生壳及插件 | 相应 Rust 包中的 `LICENSE-APACHE` 和 `LICENSE-MIT` |
| React、React Router | 相应 npm 包中的 `LICENSE` |
| Lucide 图标 | ISC 许可。相应 npm 包中的 `LICENSE` 保留 Lucide 及 Feather 的版权与许可声明 |
| SQLite | [SQLite 公共领域声明](https://sqlite.org/copyright.html) |

Rust 依赖版本记录在 [Cargo.lock](Cargo.lock)，JavaScript 依赖版本分别记录在 [前端锁文件](frontend/package-lock.json) 与 [原生构建锁文件](app/package-lock.json)。各包随附的许可文本和版权声明是对应版本的依据。分发构建产物时须保留其中适用的第三方声明。
