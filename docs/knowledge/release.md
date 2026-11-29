# 发布流水线（M3-06）

目标：推送 `v*` tag 后自动产出可复现的双平台安装包、安装冒烟结果、checksum 与 **draft** GitHub Release。发布是否可信任由签名状态决定；没有证书时明确标注 unsigned。

> 状态：流水线与脚本已实现；`v0.3.0` tag 已端到端跑通并自动产出 draft release。签名依赖 [signing.md](signing.md) 的 secrets。
>
> **决策（2026-11-29，architecture D-17）**：v1 不采购证书，发布继续标注 unsigned；M4-02 自动更新暂缓。

---

## 1. 触发与流程

```text
git tag v0.3.0 && git push origin v0.3.0
        │
        ▼
.github/workflows/release.yml
├─ mac：verify → package:desktop:mac → smoke:installer → [签名校验] → 上传 dmg + signature-mac.txt
├─ win：verify → package:desktop:win → smoke:installer → [签名校验] → 上传 setup + signature-win.txt
└─ release：download artifacts → release-notes → SHA256SUMS → gh release create --draft
```

- 每个平台都先跑完整 `npm run verify`，再打包并运行安装后的端到端冒烟；测试不通过不会生成发布。
- 打包统一经 `apps/desktop/scripts/pack.mjs`：不会把 `""` 形式的未配置 secret 当作证书路径，并显式 `--publish never`，避免 tag 触发 electron-builder 隐式发布。
- 发布任务只创建 **draft**，需要人工检查后发布。

## 2. 版本注入

tag 版本通过 `ONCE_DESKTOP_VERSION` 传给 staging：

- `scripts/stage.mjs` 去掉前缀 `v` 后写入 staged `package.json`，electron-builder 用它命名产物与 `app.getVersion()`。
- 本地默认使用 `apps/desktop/package.json` 的 `0.0.0`。
- 例：tag `v0.3.0` → `once-0.3.0-*.dmg`、`once-0.3.0-setup.exe`、应用版本 `0.3.0`。

本地模拟：

```bash
ONCE_DESKTOP_VERSION=v0.3.0 npm run package:desktop:dir
node -e "console.log(require('./apps/desktop/.stage/app/package.json').version)"  # 0.3.0
```

## 3. 产物与校验

| 文件 | 说明 |
| --- | --- |
| `once-<version>-<arch>.dmg` | macOS 安装镜像 |
| `once-<version>-setup.exe` | Windows NSIS 安装包 |
| `signature-mac.txt` / `signature-win.txt` | `report:signature` 输出，进入 release notes |
| `SHA256SUMS.txt` | 所有 dmg/exe 的 SHA-256 |

CI 先运行 `scripts/collect-artifacts.mjs` 把 dmg/setup 与签名摘要复制到扁平的 `release-artifacts/`；upload-artifact 不再保留 `.stage/out` 的目录层级，release job 才能用 `dist/*.dmg`、`dist/*.exe` 直接上传。

```bash
shasum -a 256 -c SHA256SUMS.txt   # macOS
certutil -hashfile once-0.3.0-setup.exe SHA256  # Windows
```

`scripts/checksums.mjs` 只纳入 dmg/exe，排序稳定；`scripts/release-notes.mjs` 生成：

- 版本与安装说明；
- 签名状态（全部产物 signed 才写“已签名”，否则明确 unsigned）与原始签名报告；
- 相对上一个 tag 的变更列表（`git log --no-merges`）；
- 产物清单、校验命令与 commit。

## 4. 签名条件

- `release.yml` 从 secrets 读取 `MAC_CSC_LINK`/`MAC_CSC_KEY_PASSWORD`/`APPLE_*` 与 `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD`。
- 未配置：`check-signing-env --optional` 打印 unsigned 模式，构建继续；release notes 标注未签名。
- 配置了任一签名变量：`check-signing-env` 要求完整凭据；构建后 `report:signature -- --require-signed` 强制签名/公证有效。
- 因此“忘记签名”不会悄悄进入 release；要么明确 unsigned，要么验证通过。

## 5. 本地演练

```bash
# 1. 构建当前版本
npm run package:desktop:mac   # 或 :win
npm run smoke:installer

# 2. 生成说明与 checksum（用临时目录模拟 release 资产）
mkdir -p /tmp/once-release
cp apps/desktop/.stage/out/*.dmg /tmp/once-release/
npm run report:signature > /tmp/once-release/signature-mac.txt
node scripts/release-notes.mjs v0.3.0 /tmp/once-release/release-notes.md /tmp/once-release
node scripts/checksums.mjs /tmp/once-release
```

## 6. 故障回退：release job 未启动

> 2026-11-29 起仓库公开，公开仓库的标准 runner 不占用分钟额度；同日复跑 `v0.3.0` 已确认自动路径可用（[run 46233658580](https://github.com/onceccc/once-harness/actions/runs/46233658580)）。本节保留作为计费/额度异常时的应急步骤。

私有仓库的 Actions 分钟/花费限制可能让最后的 release job **直接未启动**（日志中只有 billing/spending limit 提示），而两个打包 job 已经成功并上传 artifacts。此时可以本地完成等效步骤：

```bash
mkdir -p dist
gh run download <run-id> -n mac-artifacts -D dist
gh run download <run-id> -n win-artifacts -D dist
node scripts/release-notes.mjs v0.3.0 dist/release-notes.md dist
node scripts/checksums.mjs dist
gh release create v0.3.0 --draft --title "once 0.3.0" \
  --notes-file dist/release-notes.md \
  dist/*.dmg dist/*.exe dist/SHA256SUMS.txt
```

- 产物仍来自 tag 对应的 CI 构建；draft 需要人工检查后再发布。
- 这不是代码回退；恢复 Actions 额度后应重新跑一次完整 workflow，确认自动化释放路径可用。

## 7. 已知限制

- 发布 job 只创建 draft；正式发布会通知关注者，需人工点击。
- macOS CI runner 当前是 arm64，只生成 arm64 dmg；如需 x64/universal，需要在 matrix 中显式指定 arch 并验证。
- Windows 只生成 x64；ARM64 未覆盖。
- release notes 使用 git 提交标题，未接入 issue/PR 分类。
- 自动更新清单（latest.yml 等）属于 M4-02，不在本流水线。
