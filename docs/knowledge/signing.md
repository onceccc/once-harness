# 签名与公证（M3-04）

目标：发布的 dmg/NSIS 有可验证的开发者签名；macOS 额外完成公证（notarization）并 staple，Windows 安装包与可执行文件有 Authenticode 签名。没有证书时仍然可以生成 **unsigned 降级构建**，但必须明确报告，不能冒充可信任发布。

> 状态：配置与流水线已实现；**实际签名需要 Apple Developer ID 与 Windows 代码签名证书的 CI secrets**。当前常规 CI 只生成 unsigned 产物（见 `npm run report:signature`）。
>
> **决策（2026-11-29，architecture D-17）**：v1 不采购证书，保持 unsigned 降级发布；M3-04 作为外部依赖保留，M4-02 自动更新一并暂缓。证书到位后按本文档恢复，无需改代码。

---

## 1. 签名来源

| 平台 | 工具 | 输入 |
| --- | --- | --- |
| macOS | electron-builder → `@electron/osx-sign` → `@electron/notarize` | Developer ID Application 证书（.p12）+ Apple ID/Team 或 App Store Connect API Key |
| Windows | electron-builder → `@electron/windows-sign` / signtool | 代码签名证书（.pfx 或硬件令牌）+ 时间戳服务 |

`apps/desktop/electron-builder.yml`：

- `hardenedRuntime: true`、`gatekeeperAssess: false`（macOS 公证前提）。
- `notarize: true`：检测到 `APPLE_*` 环境变量时自动 notarize 并 staple；没有凭据时警告并跳过。
- 不固定 `identity`；未签名构建由 `CSC_IDENTITY_AUTO_DISCOVERY=false` 显式关闭签名发现。

## 2. CI secrets

在仓库 Settings → Secrets and variables → Actions 配置：

| Secret | 平台 | 说明 |
| --- | --- | --- |
| `MAC_CSC_LINK` | macOS | Developer ID Application 证书的 base64 或 URL（electron-builder 的 `CSC_LINK`） |
| `MAC_CSC_KEY_PASSWORD` | macOS | 证书密码（`CSC_KEY_PASSWORD`） |
| `APPLE_ID` | macOS | Apple ID 邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | macOS | App 专用密码（不是账号密码） |
| `APPLE_TEAM_ID` | macOS | 10 位 Team ID |
| `WIN_CSC_LINK` | Windows | 代码签名证书 base64/URL（映射到 `CSC_LINK`） |
| `WIN_CSC_KEY_PASSWORD` | Windows | 证书密码 |

公证也支持 App Store Connect API Key：`APPLE_API_KEY`（.p8 路径或 base64）、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER`，与 Apple ID 流程二选一。

`APPLE_KEYCHAIN` + `APPLE_KEYCHAIN_PROFILE` 可用于已在本机钥匙串配置 notarytool 的场景。

**不要把证书、密码或 base64 内容写进仓库、日志或 PR。** 前置检查只输出缺失的变量名。

## 3. 流水线

`.github/workflows/release-sign.yml`（手动 `workflow_dispatch`；证书就绪后由 M3-06 接入 tag 发布）：

1. `check-signing-env.mjs mac|win`：缺凭据立即失败，并列出缺少的变量名。
2. `npm run verify`：签名产物必须来自通过测试的代码。
3. `npm run package:desktop:mac|win`：electron-builder 签名、公证、生成 dmg/NSIS。
4. `npm run report:signature -- --require-signed`：签名/公证不合格即失败。
5. 上传 `once-macos-signed` / `once-windows-signed` artifacts。

常规 `.github/workflows/ci.yml`：

- `npm ci` → `verify` → 打包 → 安装冒烟 → `npm run report:signature`（只报告，不要求签名）。
- 设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`，确保不会误用宿主机上的证书。

## 4. 本地签名构建

```bash
# macOS（p12 / 密码 / Apple ID 由环境变量提供）
export CSC_LINK=/absolute/path/developer-id.p12
export CSC_KEY_PASSWORD=...
export APPLE_ID=...
export APPLE_APP_SPECIFIC_PASSWORD=...
export APPLE_TEAM_ID=...
npm run package:desktop:mac
npm run report:signature -- --require-signed

# Windows（在 Windows 上）
set CSC_LINK=C:\path\codesign.pfx
set CSC_KEY_PASSWORD=...
npm run package:desktop:win
npm run report:signature -- --require-signed
```

## 5. 验证

`apps/desktop/scripts/report-signature.mjs`：

- macOS：`codesign -dv` 读取 Authority、`codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess`。
- Windows：PowerShell `Get-AuthenticodeSignature` 检查 `once.exe` 与安装包，输出 `Status` 与证书 Subject。
- 默认始终退出 0 并打印 `unsigned（降级构建…）`；`--require-signed` 时任何一项不合格退出 1。

## 6. 未签名降级策略

- 常规 CI 与本地开发默认 unsigned；构建日志、`report:signature` 与 release notes 必须注明。
- macOS：首次打开需在“系统设置 → 隐私与安全性”放行，或右键打开；Gatekeeper 会提示未验证开发者。
- Windows：SmartScreen 提示“未知发布者”；企业环境建议使用已签名发布。
- 不提供自动更新（M4-02）；自动更新在未签名构建上默认关闭。
- 一旦配置证书，`release-sign.yml` 的 `--require-signed` 会阻止“忘记签名就发布”。

## 7. 已知限制

- 证书申请、公证等待时间不在代码控制内；M3 阶段门需要真实 secrets 的成功运行证据。
- 硬件令牌/云签名服务需要额外 `sign` 自定义脚本；当前支持 p12 文件/URL。
- Windows 时间戳依赖网络；离线签名需自定义 timestamp server 或关闭时间戳（不推荐）。
