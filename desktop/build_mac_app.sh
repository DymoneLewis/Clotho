#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_NAME="Clotho"
APP_BUNDLE="$PROJECT_DIR/${APP_NAME}.app"

echo "🔨 Building native macOS app: $APP_BUNDLE"
rm -rf "$APP_BUNDLE" "$SCRIPT_DIR/.build"
mkdir -p "$APP_BUNDLE/Contents/MacOS" \
         "$APP_BUNDLE/Contents/Resources"

# 1. Generate high-DPI Retina AppIcon.icns directly via CoreGraphics
echo "🎨 Generating Retina AppIcon.icns..."
swift "$SCRIPT_DIR/ClothoMac/generate_icon.swift" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"

# 2. Compile native Swift desktop app (AppKit + WebKit)
echo "⚙️  Compiling Swift binary (AppKit + WebKit)..."
swiftc -O \
  -framework AppKit \
  -framework WebKit \
  "$SCRIPT_DIR/ClothoMac/main.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/$APP_NAME"

# 3. Write Info.plist (embeds ClothoProjectPath so moving Clotho.app to /Applications still finds the backend!)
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
    <key>ClothoProjectPath</key>
    <string>${PROJECT_DIR}</string>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
</dict>
</plist>
EOF

# 4. Ad-hoc sign so macOS runs cleanly without Gatekeeper warnings
codesign --force --deep --sign - "$APP_BUNDLE" >/dev/null 2>&1 || true

# 5. If /Applications/Clotho.app already exists and is writable, sync it so Dock/Launchpad always runs the latest build
APPLICATIONS_APP="/Applications/${APP_NAME}.app"
if [ -d "$APPLICATIONS_APP" ] && [ -w "/Applications" ]; then
  rm -rf "$APPLICATIONS_APP"
  cp -R "$APP_BUNDLE" "$APPLICATIONS_APP"
  echo "📦 Updated $APPLICATIONS_APP"
fi

echo "✅ Built successfully: $APP_BUNDLE"
echo "   双击 Clotho.app 即可打开桌面端，也可拖入 /Applications 放入启动台/程序坞！"
