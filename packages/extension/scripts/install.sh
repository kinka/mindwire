#!/usr/bin/env bash
# MindWire Chrome 插件一键本地下载与解压脚本（用于未上架或内网场景的手动安装）
# 用法：
#   curl -fsSL https://raw.githubusercontent.com/kinka/mindwire/main/packages/extension/scripts/install.sh | bash
# 或指定版本：
#   MINDWIRE_EXT_VERSION=v0.1.0 bash install.sh

set -euo pipefail

REPO="${MINDWIRE_EXT_REPO:-kinka/mindwire}"
VERSION="${MINDWIRE_EXT_VERSION:-latest}"
DEST="${MINDWIRE_EXT_DIR:-$HOME/.mindwire-extension}"

echo "▶ MindWire Chrome Extension 本地安装准备..."
mkdir -p "$DEST"

if [ "$VERSION" = "latest" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
else
  API_URL="https://api.github.com/repos/${REPO}/releases/tags/${VERSION}"
fi

ZIP_URL="$(curl -fsSL "$API_URL" | grep -Eo 'https://[^"]+mindwire-extension[^"]+\.zip' | head -n 1 || true)"

if [ -z "$ZIP_URL" ]; then
  echo "⚠️ 未在 GitHub Releases 找到预构建 zip 包。"
  echo "   若你在本地仓库中，可直接运行："
  echo "     cd packages/extension && bun run build"
  echo "   然后在 chrome://extensions 中「加载已解压的扩展程序」选择 packages/extension/dist"
  exit 1
fi

TMP_ZIP="$(mktemp -t mindwire-ext.XXXXXX.zip)"
trap 'rm -f "$TMP_ZIP"' EXIT

echo "▶ 下载: $ZIP_URL"
curl -fsSL "$ZIP_URL" -o "$TMP_ZIP"

rm -rf "${DEST:?}/dist"
mkdir -p "$DEST/dist"
unzip -qo "$TMP_ZIP" -d "$DEST/dist"

echo ""
echo "✅ 已解压到：$DEST/dist"
echo ""
echo "接下来只需 3 步完成安装："
echo "  1. 在 Chrome 地址栏打开：chrome://extensions"
echo "  2. 打开右上角「开发者模式」，点击「加载已解压的扩展程序」，选择目录："
echo "     $DEST/dist"
echo "  3. 点击该扩展的「详情」，开启「允许用户脚本」（Chrome 138+；旧版本保持开发者模式开启即可）"
echo ""

if command -v open >/dev/null 2>&1; then
  open -a "Google Chrome" "chrome://extensions" 2>/dev/null || true
  open "$DEST/dist" 2>/dev/null || true
fi
