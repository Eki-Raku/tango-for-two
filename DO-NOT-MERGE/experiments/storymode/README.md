# T² 故事模式实验

[三视角与书架](故事模式调研.md) · [前置能力与验收](故事模式前置工程.md) · [18 个角色的语料覆盖率与选声实验](语料实验记录.md)

这是功能分支上的独立实验。正式客户端不加载本目录。首版验证同一章的三个视角，玩家可以自由行动，达到里程碑后获得对应的书。三本书集齐后才开放共同回顾。离线时游戏时间暂停。

[三组检索对照与社区调研](coverage/README.md) · [目录使用与推送规则](../../README.md)

## 换机启动

以下命令从本目录运行。推荐 Python 3.12。离线测试不需要模型和游戏账号。

```powershell
python -m venv .venv
$py = '.\.venv\Scripts\python.exe'
& $py -m pip install numpy scipy soundfile av==19.0.2
& $py voice-studio/test_studio.py
& $py coverage/test_match_control.py
```

预期选声台 6 项、检索匹配 10 项测试通过。Linux 和 macOS 的虚拟环境解释器位于 `.venv/bin/python`。其它平台的 GPU、音频解码及依赖安装尚待验证。

## 本地选声

1. 联网查询需自行安装并登录带原生联网搜索的 Codex CLI，确保 `codex` 在 PATH 上。搜索使用当前 CLI 的模型与额度，向模型发送作品和角色名。网页候选必须再通过站点、作品和角色核对。当前适配部分游戏资料页、猎空与吉安娜的指定游戏目录，支持中文、日文、英文单语试音，未找到合格原声时不会伪造结果。
2. 生成试音前准备下述本地推理环境及 Base 模型。从本目录运行 `& $py voice-studio/serve.py --open`，服务只监听 [本机](http://127.0.0.1:17842/)。按 Ctrl+C 关闭。
3. 「创建角色」中输入角色名和来源作品。先逐条试听，再选择任一条带动整组生成。分组显示语言，隐藏站点。每条候选以同等权重参与该组声音的计算。不同语言单独生成，不拼接混读。选择「管理角色」可重新绑定。
4. 音频与来源元数据保存在 `voice-studio/private/`，绑定保存在当前浏览器。切换设备后需要重新检索和绑定。只使用有权处理的素材，不随分支分发录音、模型或个人数据。网页可访问性不证明具备合成或分发许可。

## 本地推理

`voice-lab/inference.txt` 是 Windows x64、Python 3.12 的推理依赖快照。使用独立虚拟环境。下面以 CUDA 12.8 为例，PyTorch 与音频包须匹配。推理环境只安装所需组件，未包含模型厂商的 Web 演示服务。默认模型目录为用户主目录下的 `.cache/t2-voice`，设置 `T2_VOICE_CACHE` 可复用其他磁盘的已有模型。下载前预留数 GB 空间。

```powershell
& $py -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cu128
& $py -m pip install --no-deps -r voice-lab/inference.txt
& $py voice-lab/fetch.py Qwen3-TTS-12Hz-0.6B-Base
& $py voice-lab/fetch.py --check Qwen3-TTS-12Hz-0.6B-Base
```

[模型清单](voice-lab/models.json) 固定了各文件的 SHA-256。下载器从 ModelScope 取得公开模型，发现内容更改时停止。核对上游版本后再更新清单。

## 可选的三声线实验

[Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS) 生成日常、情绪、耳语与独白片段。Base 使用合成的日常语音做参考。[Qwen3-ASR](https://github.com/QwenLM/Qwen3-ASR) 用单独的 Transformers 版本反向转写。对比合成与转写仅用于找出可疑片段。使用 CPU 时给每条 `run.py` 命令增加 `--device cpu`。

```powershell
if (!$env:T2_VOICE_CACHE) { $env:T2_VOICE_CACHE = Join-Path $HOME '.cache/t2-voice' }
& $py -m pip install --no-deps --target "$env:T2_VOICE_CACHE/asr-overlay" transformers==4.57.6
& $py voice-lab/fetch.py Qwen3-TTS-12Hz-0.6B-CustomVoice Qwen3-TTS-12Hz-1.7B-CustomVoice Qwen3-ASR-0.6B
& $py voice-lab/run.py small
& $py voice-lab/run.py base
& $py voice-lab/run.py large
& $py voice-lab/run.py asr
& $py voice-lab/listen.py
```

打开生成的 `voice-lab/listen.html` 对比结果。录音、回执和试听页均在本机生成，Git 默认忽略。日常语音的正式交付规则是整条生成并校验成功后一次发送。实时通话另行验证。
