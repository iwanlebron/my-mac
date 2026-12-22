#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${MYMACPULSE_SIGNING_ENV:-$HOME/.config/my-mac-pulse/signing.env}"
CHECK_ONLY=false

if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=true
fi

if [[ -f "$ENV_FILE" ]]; then
  PERM="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || true)"
  if [[ -n "$PERM" && "$PERM" != "600" && "$PERM" != "400" ]]; then
    echo "警告：$ENV_FILE 权限为 $PERM，建议执行 chmod 600 \"$ENV_FILE\" 收紧权限。" >&2
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

fail() {
  echo "错误：$1" >&2
  exit 1
}

# 1. 校验签名证书配置
if [[ -z "${APPLE_SIGNING_IDENTITY:-}" || "$APPLE_SIGNING_IDENTITY" == "-" ]]; then
  fail "未配置真实的 APPLE_SIGNING_IDENTITY。请参考 scripts/signing.env.example 创建 ${ENV_FILE}。"
fi

IDENTITIES="$(security find-identity -v -p codesigning 2>/dev/null || true)"
if ! grep -Fq "$APPLE_SIGNING_IDENTITY" <<<"$IDENTITIES"; then
  echo "$IDENTITIES" >&2
  fail "本机钥匙串中未找到证书：${APPLE_SIGNING_IDENTITY}。请确认已导入带私钥的 Developer ID Application 证书。"
fi

# 2. 校验公证凭据（匹配 Tauri 2 内置自动公证支持的两种方式）
NOTARY_MODE=""
if [[ -n "${APPLE_API_KEY:-}" && -n "${APPLE_API_ISSUER:-}" && -n "${APPLE_API_KEY_PATH:-}" ]]; then
  [[ -f "$APPLE_API_KEY_PATH" ]] || fail "找不到 APPLE_API_KEY_PATH 指向的文件：$APPLE_API_KEY_PATH"
  NOTARY_MODE="api-key"
elif [[ -n "${APPLE_ID:-}" && -n "${APPLE_PASSWORD:-}" && -n "${APPLE_TEAM_ID:-}" ]]; then
  NOTARY_MODE="apple-id"
else
  fail "未配置完整的 Apple 公证凭据。请配置 (APPLE_API_KEY + APPLE_API_ISSUER + APPLE_API_KEY_PATH) 或 (APPLE_ID + APPLE_PASSWORD + APPLE_TEAM_ID)。"
fi

# 3. 校验 Universal 2 Rust 目标
INSTALLED_TARGETS="$(rustup target list --installed 2>/dev/null || true)"
for target in aarch64-apple-darwin x86_64-apple-darwin; do
  if ! grep -qx "$target" <<<"$INSTALLED_TARGETS"; then
    fail "缺少 Rust 目标 ${target}，请先运行：rustup target add aarch64-apple-darwin x86_64-apple-darwin"
  fi
done

echo "✓ 签名证书已就绪：${APPLE_SIGNING_IDENTITY}"
echo "✓ 公证模式已就绪：${NOTARY_MODE}（Tauri 2 内置自动公证）"
echo "✓ Universal 2 编译目标已就绪：aarch64-apple-darwin + x86_64-apple-darwin"

if [[ "$CHECK_ONLY" == true ]]; then
  echo "预检通过，可以执行 bun run build:release 进行正式签名公证打包。"
  exit 0
fi

cd "$ROOT_DIR"

VERSION="$(bun -e 'const cfg = await Bun.file("./src-tauri/tauri.conf.json").json(); console.log(cfg.version);')"
DMG_DIR="$ROOT_DIR/src-tauri/target/universal-apple-darwin/release/bundle/dmg"
DMG_NAME="MyMacPulse_${VERSION}_universal.dmg"
DMG_PATH="$DMG_DIR/$DMG_NAME"

echo "==> 开始使用 Tauri 2 内置签名与自动公证构建 MyMacPulse v${VERSION} (Universal 2)..."
bun run tauri build --target universal-apple-darwin --bundles dmg --ci

[[ -f "$DMG_PATH" ]] || fail "未找到生成的安装包：$DMG_PATH"

echo "==> 对 DMG 外壳进行签名、公证并装订票据..."
codesign --force --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$DMG_PATH"

if [[ "$NOTARY_MODE" == "api-key" ]]; then
  xcrun notarytool submit "$DMG_PATH" \
    --key "$APPLE_API_KEY_PATH" \
    --key-id "$APPLE_API_KEY" \
    --issuer "$APPLE_API_ISSUER" \
    --wait
else
  xcrun notarytool submit "$DMG_PATH" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait
fi

xcrun stapler staple "$DMG_PATH"

echo "==> 验证 DMG 签名与公证票据..."
codesign --verify --verbose=2 "$DMG_PATH"
xcrun stapler validate "$DMG_PATH"
spctl -a -vvv -t open --context context:primary-signature "$DMG_PATH"

echo "==> 生成 SHA256SUMS.txt..."
(
  cd "$DMG_DIR"
  shasum -a 256 "$DMG_NAME" > SHA256SUMS.txt
  cat SHA256SUMS.txt
  shasum -a 256 -c SHA256SUMS.txt
)

echo "✓ 正式签名与公证完成：$DMG_PATH"
