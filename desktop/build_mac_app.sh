#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_NAME="Clotho"
APP_BUNDLE="$PROJECT_DIR/${APP_NAME}.app"
BUILD_DIR="$SCRIPT_DIR/.build"
BUILD_VENV="$SCRIPT_DIR/.build_venv"
DIST_DIR="$SCRIPT_DIR/dist"
ARCH="$(uname -m)"

STANDALONE=1
BUILD_DMG=1
for arg in "$@"; do
  case "$arg" in
    --dev) STANDALONE=0 ;;
    --no-dmg) BUILD_DMG=0 ;;
  esac
done

echo "🔨 Building native macOS app: $APP_BUNDLE (arch=$ARCH, standalone=$STANDALONE)"
rm -rf "$APP_BUNDLE" "$BUILD_DIR"
mkdir -p "$APP_BUNDLE/Contents/MacOS" \
         "$APP_BUNDLE/Contents/Resources" \
         "$BUILD_DIR"

# 1. Generate high-DPI Retina AppIcon.icns from the latest ClothoLogo SVG
echo "🎨 Generating Retina AppIcon.icns from frontend/icons/icon.svg..."
swift "$SCRIPT_DIR/ClothoMac/generate_icon.swift" \
  "$APP_BUNDLE/Contents/Resources/AppIcon.icns" \
  "$PROJECT_DIR/frontend/icons/icon.svg"

# 2. Bundle frontend static SPA assets inside Clotho.app/Contents/Resources/frontend
echo "📦 Bundling frontend SPA assets..."
mkdir -p "$APP_BUNDLE/Contents/Resources/frontend"
rsync -a --exclude ".DS_Store" "$PROJECT_DIR/frontend/" "$APP_BUNDLE/Contents/Resources/frontend/"

# 3. Build self-contained backend binary via PyInstaller (standalone mode)
if [ "$STANDALONE" -eq 1 ]; then
  if [ ! -x "$BUILD_VENV/bin/pyinstaller" ]; then
    echo "🐍 Initializing dedicated desktop build venv at $BUILD_VENV..."
    if [ ! -d "$BUILD_VENV" ]; then
      python3 -m venv "$BUILD_VENV"
    fi
    "$BUILD_VENV/bin/pip" install --upgrade pip >/dev/null
    "$BUILD_VENV/bin/pip" install -r "$PROJECT_DIR/requirements.txt" pyinstaller
  fi

  echo "⚙️  Packaging standalone FastAPI backend via PyInstaller..."
  export PYINSTALLER_CONFIG_DIR="$BUILD_DIR/pyi-cache"
  mkdir -p "$PYINSTALLER_CONFIG_DIR"
  "$BUILD_VENV/bin/pyinstaller" \
    --noconfirm \
    --clean \
    --onedir \
    --name clotho-server \
    --distpath "$BUILD_DIR/pyi-dist" \
    --workpath "$BUILD_DIR/pyi-work" \
    --specpath "$BUILD_DIR" \
    --paths "$PROJECT_DIR" \
    --collect-submodules backend \
    --collect-submodules uvicorn \
    --collect-submodules fastapi \
    --collect-submodules starlette \
    --collect-submodules pydantic \
    --collect-submodules apscheduler \
    --collect-submodules cryptography \
    --collect-submodules pywebpush \
    --collect-submodules http_ece \
    --collect-submodules py_vapid \
    --collect-data certifi \
    --collect-data tzlocal \
    --hidden-import sqlite3 \
    --hidden-import email.mime.text \
    --hidden-import email.mime.multipart \
    --hidden-import jwt \
    --hidden-import dotenv \
    --hidden-import httpx \
    --hidden-import anyio._backends._asyncio \
    "$SCRIPT_DIR/ClothoMac/server_entry.py"

  mv "$BUILD_DIR/pyi-dist/clotho-server" "$APP_BUNDLE/Contents/Resources/backend-server"
fi

# 4. Compile native Swift desktop app (AppKit + WebKit + UserNotifications)
echo "⚙️  Compiling Swift binary (AppKit + WebKit + UserNotifications)..."
swiftc -O \
  -framework AppKit \
  -framework WebKit \
  -framework UserNotifications \
  "$SCRIPT_DIR/ClothoMac/main.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/$APP_NAME"

# 5. Write Info.plist
cat > "$APP_BUNDLE/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>Clotho</string>
    <key>CFBundleDisplayName</key>
    <string>Clotho</string>
    <key>CFBundleIdentifier</key>
    <string>com.clotho.desktop</string>
    <key>CFBundleVersion</key>
    <string>1.0.0</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0.0</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleExecutable</key>
    <string>Clotho</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
</dict>
</plist>
EOF

# 6. Ad-hoc sign nested Mach-O libraries/binaries first, then the outer .app bundle
echo "🔏 Signing Clotho.app (ad-hoc)..."
if [ -d "$APP_BUNDLE/Contents/Resources/backend-server" ]; then
  find "$APP_BUNDLE/Contents/Resources/backend-server" -type f \( -name "*.dylib" -o -name "*.so" -o -perm -111 \) -print0 \
    | while IFS= read -r -d '' bin; do
        if file "$bin" | grep -q "Mach-O"; then
          codesign --force --sign - "$bin" >/dev/null 2>&1 || true
        fi
      done
fi
codesign --force --deep --sign - "$APP_BUNDLE"
codesign --verify --deep --strict "$APP_BUNDLE"

# 7. Create drag-to-Applications DMG installer
if [ "$BUILD_DMG" -eq 1 ]; then
  mkdir -p "$DIST_DIR"
  DMG_PATH="$DIST_DIR/${APP_NAME}-macOS-${ARCH}.dmg"
  DMG_STAGE="$BUILD_DIR/dmg-stage"
  rm -rf "$DMG_STAGE" "$DMG_PATH"
  mkdir -p "$DMG_STAGE"
  cp -R "$APP_BUNDLE" "$DMG_STAGE/"
  ln -s /Applications "$DMG_STAGE/Applications"
  echo "💿 Creating macOS disk image: $DMG_PATH..."
  hdiutil create \
    -volname "$APP_NAME" \
    -srcfolder "$DMG_STAGE" \
    -ov \
    -format UDZO \
    "$DMG_PATH" >/dev/null
  echo "✅ DMG ready: $DMG_PATH"
fi

# 8. Sync to /Applications/Clotho.app if writable
APPLICATIONS_APP="/Applications/${APP_NAME}.app"
if [ -w "/Applications" ]; then
  rm -rf "$APPLICATIONS_APP"
  cp -R "$APP_BUNDLE" "$APPLICATIONS_APP"
  echo "📦 Installed latest app to $APPLICATIONS_APP"
fi

echo "✅ Built successfully: $APP_BUNDLE"
echo "   双击 Clotho.app 即可直接运行（已内置完整后端与前端，不依赖源码目录或 Python 环境）。"
