# 本地语音识别（SenseVoice Vulkan） / Local speech recognition

这是独立的 DSH 主机插件。它把官方「语音输入」接到 **DSH 主机上已授权的离线 GPU 识别引擎**，不需要其他第三方插件。浏览器或 WebView 仍使用官方输入框的麦克风、波形、停止和取消控件。插件不附带引擎、模型或下载器。

## 安装和迁移

1. 先按下文准备并授权 Linux 主机的引擎。若此前使用「语音输入兼容助手」2.x，**先升级助手到 3.x 并确认旧识别器已卸载**。2.x 已经注册同一识别器，不要同时启用。可复用原有引擎、授权和识别器 ID，迁移期间暂勿录音。仅同步仓库不会自动安装本插件。
2. 在 DSH「插件」中先启用官方「语音输入」，再通过「添加插件」安装本目录。需要原位错误提示和仅在当前页生效的语言设置时，可另装兼容助手 3.x；它不再提供识别引擎。
3. 在官方语音设置里核对**只显示一个识别器** `SenseVoiceSmall (Vulkan GPU)`。若不符，请先停止录音，检查组合顺序和优先级更高的个人或部署配置。插件不会修改这些配置。请勿启用额外的云端或 CPU 识别器。
4. 远程使用设备信任的 HTTPS 地址；在主机上也可用 `localhost` 或 `127.0.0.1`。点输入框旁的麦克风并授权。点「停止并识别」把文字插入可编辑草稿，不会自动发送。点「取消」或按 Esc 丢弃录音。

### 离线限制和停用

本插件通过 `speechToText.register` 注册 `local-voice-input-compat-sensevoice-vulkan`，保留旧 ID 以兼容现有部署。插件包将 `defaultProvider` 和 `autoOrder` 限定为此识别器，同时停用官方 CPU 和云端识别行。在没有更高优先级覆盖的配置中，即使没有兼容助手，默认、自动及指定 GPU 请求也只会使用主机 GPU。GPU 缺失、超时、授权撤销、内存不足或识别失败时不转往其他服务。

若只想停止转写，请保留插件包，将本机授权文件中的 `enabled` 设为 `false` 并重载插件行。停用单独的 `local-voice` 行会撤销识别器，包内的离线限制仍生效；**停用或移除整个插件包会撤销其配置，可能恢复云端识别**。如果需要在插件缺失时也禁止云端，应保留现有的主机部署限制。

## Linux 主机部署

仅授权已核验的可信离线 SenseVoice Vulkan 引擎。不要为来源不明的程序计算摘要并直接授权。请以运行 DSH 的普通账号（非 root）配置：

- 引擎入口 `~/.local/share/dsh-local-ai/voice/recognize` 和 `voice/` 目录的权限都为 `0700`。从用户主目录开始，路径必须属于当前账号，不得含符号链接或允许其他用户写入。启动器也应独立校验实际加载的程序、库和模型。
- 同目录下的 `acceleration.json` 权限为 `0600`。将下例中的占位符改为已核验入口的小写 SHA-256。首次启用或更换摘要后重载本插件。授权无效时不会注册可用的识别器。

```json
{
  "enabled": true,
  "sha256": "<64 lowercase hex characters>",
  "timeoutMs": 45000,
  "idleMs": 120000
}
```

`timeoutMs` 可选，范围 1000–60000 毫秒，默认 45000；`idleMs` 可选，范围 1000–300000 毫秒，默认 30000。引擎按需启动，一次识别一条，最多再排队三条。首次启动需至少 1 GiB 可用内存，复用进程需 512 MiB。不同录音时长使用同一引擎，空结果不会触发重试。

远程听写时，设备会将录音发送给 DSH 主机。插件在每次请求前重验本地授权，通过核验的文件描述符启动进程。使用内存管道逐行传递 JSON，不把录音或文字写入文件、命令参数或日志；引擎也必须遵守此约定。输入为 `audio`（Base64 的 16 kHz 单声道 PCM16 WAV）和 `language`（`auto`、`zh`、`en`、`yue`、`ja`、`ko`）。成功输出 `{"text":"…","backend":"vulkan"}`，失败输出 `{"error":"…"}`，响应上限 128 KiB。识别完成后，草稿及发送行为由 DSH 管理。

## English

This host-only plugin uses the official **Voice input** recorder with a trusted offline SenseVoice Vulkan worker on the DSH host. No other third-party plugin is required. No model, worker or downloader is included. If you have Voice input compatibility 2.x, first upgrade it to 3.x and unload its old provider to avoid duplicate registration. Keep the original authorization, worker and provider ID. Do not dictate while migrating.

As the non-root Linux user running DSH, deploy the audited launcher at `~/.local/share/dsh-local-ai/voice/recognize`. Use `0700` for the `voice` directory and launcher. The path from the user's home must belong to this user and have no symlinks or directories writable by others. The launcher must also verify its dependencies. Put `acceleration.json` (`0600`) beside it using the example above and the trusted launcher's verified lowercase SHA-256. Reload this plugin after initial authorization or a digest change.

Enable **Voice input**, then add this directory in **Plugins**. Verify that the only recognizer is `SenseVoiceSmall (Vulkan GPU)` before recording. If it is not, check bundle order and personal or deployment overrides. The optional Voice input compatibility 3.x UI adds local-only messaging and page-local language preferences. Connect via trusted HTTPS or host loopback, allow the microphone beside the draft, and stop to insert editable text or cancel to discard it.

Remote recordings travel to the DSH host. This plugin sends audio and receives text through memory-only pipes. Workers must not log either. Use one JSON line per request with `audio` (Base64 PCM16 mono WAV at 16 kHz) and `language`, and return `{"text":"…","backend":"vulkan"}` (at most 128 KiB). Errors, timeouts, low memory or invalid authorization stop transcription, never triggering a CPU or cloud retry. To stop recognition without removing the routing guards, set `enabled` to `false` and reload the provider row. Disabling the entire bundle may restore cloud recognition. Keep a host deployment policy if offline-only operation must survive removal of all local bundles.

## 验证 / Verification

`npm test` uses generated WAV data and temporary workers, never personal samples. Set `DSH_INSTALL_DIR` to the CLI package directory to test the official registry and bundle composition. No DSH release allowlist is enforced.

可选的真实引擎检查：将公开的测试 WAV 放在引擎目录下的 `samples/zh.wav`、`samples/en.wav` 后，显式运行 `node test/local-asr-smoke.mjs --long`，另有公开的 `samples/control.wav` 时可加 `--control`。该脚本需要 `DSH_INSTALL_DIR`，只报告时长、路由和耗时，不显示转写内容。常规测试不运行此脚本。
