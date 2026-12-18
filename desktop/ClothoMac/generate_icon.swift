import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: generate_icon.swift <output_icns_path> [source_logo_path]\n", stderr)
    exit(1)
}

let outPath = CommandLine.arguments[1]
let scriptURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
let defaultLogoURL = scriptURL
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .deletingLastPathComponent()
    .appendingPathComponent("frontend/icons/icon.svg")

let sourceLogoPath = CommandLine.arguments.count >= 3 ? CommandLine.arguments[2] : defaultLogoURL.path

guard let sourceImage = NSImage(contentsOfFile: sourceLogoPath) else {
    fputs("Error: failed to load Clotho logo from \(sourceLogoPath)\n", stderr)
    exit(1)
}

func renderIconPNG(size: Int, logoImage: NSImage) -> Data {
    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: size,
        pixelsHigh: size,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else {
        fatalError("Failed to allocate NSBitmapImageRep")
    }
    rep.size = NSSize(width: size, height: size)

    NSGraphicsContext.saveGraphicsState()
    guard let nsCtx = NSGraphicsContext(bitmapImageRep: rep) else {
        fatalError("Failed to create NSGraphicsContext")
    }
    NSGraphicsContext.current = nsCtx
    nsCtx.imageInterpolation = .high
    let cg = nsCtx.cgContext
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

    cg.setAllowsAntialiasing(true)
    cg.setShouldAntialias(true)
    cg.interpolationQuality = .high

    let s = CGFloat(size)
    // Apple macOS icon grid: ~9.8% outer margin (100px at 1024px) + 22.5% squircle radius
    let inset = s * (96.0 / 1024.0)
    let boxSize = s - inset * 2.0
    let cornerRadius = boxSize * 0.225
    let outerRect = CGRect(x: inset, y: inset, width: boxSize, height: boxSize)
    let squirclePath = CGPath(
        roundedRect: outerRect,
        cornerWidth: cornerRadius,
        cornerHeight: cornerRadius,
        transform: nil
    )

    // 1. Soft macOS drop shadow
    cg.saveGState()
    cg.setShadow(
        offset: CGSize(width: 0, height: -14.0 * s / 1024.0),
        blur: 28.0 * s / 1024.0,
        color: CGColor(colorSpace: colorSpace, components: [0, 0, 0, 0.22])
    )
    cg.setFillColor(CGColor(colorSpace: colorSpace, components: [1, 1, 1, 1])!)
    cg.addPath(squirclePath)
    cg.fillPath()
    cg.restoreGState()

    // 2. Subtle pearl-white vertical gradient inside squircle
    cg.saveGState()
    cg.addPath(squirclePath)
    cg.clip()
    let gradColors = [
        CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 1.0])!,
        CGColor(colorSpace: colorSpace, components: [0.955, 0.960, 0.972, 1.0])!,
    ] as CFArray
    if let gradient = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0.0, 1.0]) {
        cg.drawLinearGradient(
            gradient,
            start: CGPoint(x: s / 2.0, y: outerRect.maxY),
            end: CGPoint(x: s / 2.0, y: outerRect.minY),
            options: []
        )
    }

    // 3. Draw Clotho calligraphic artwork centered inside the squircle (.multiply blends away any white SVG backdrop seamlessly)
    let logoPad = boxSize * 0.06
    let logoRect = NSRect(
        x: outerRect.minX + logoPad,
        y: outerRect.minY + logoPad,
        width: outerRect.width - logoPad * 2.0,
        height: outerRect.height - logoPad * 2.0
    )
    logoImage.draw(in: logoRect, from: .zero, operation: .multiply, fraction: 1.0)
    cg.restoreGState()

    // 4. Delicate 1.5px inner rim highlight/stroke for crispness on both light & dark Docks
    cg.saveGState()
    let strokeWidth = max(1.0, 2.0 * s / 1024.0)
    let rimRect = outerRect.insetBy(dx: strokeWidth / 2.0, dy: strokeWidth / 2.0)
    let rimPath = CGPath(
        roundedRect: rimRect,
        cornerWidth: max(0, cornerRadius - strokeWidth / 2.0),
        cornerHeight: max(0, cornerRadius - strokeWidth / 2.0),
        transform: nil
    )
    cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [0, 0, 0, 0.08])!)
    cg.setLineWidth(strokeWidth)
    cg.addPath(rimPath)
    cg.strokePath()
    cg.restoreGState()

    NSGraphicsContext.restoreGraphicsState()

    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        fatalError("Failed to encode PNG for size \(size)")
    }
    return pngData
}

func appendBigEndianUInt32(_ data: inout Data, _ value: UInt32) {
    var be = value.bigEndian
    withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
}

// Standard Apple ICNS PNG chunks (16 -> 1024 Retina)
let iconEntries: [(String, Int)] = [
    ("icp4", 16),
    ("icp5", 32),
    ("icp6", 64),
    ("ic07", 128),
    ("ic08", 256),
    ("ic09", 512),
    ("ic10", 1024),
    ("ic11", 32),
    ("ic12", 64),
    ("ic13", 256),
    ("ic14", 512),
]

var body = Data()
var cache: [Int: Data] = [:]
for (ostype, sz) in iconEntries {
    let png = cache[sz] ?? {
        let d = renderIconPNG(size: sz, logoImage: sourceImage)
        cache[sz] = d
        return d
    }()
    body.append(ostype.data(using: .ascii)!)
    appendBigEndianUInt32(&body, UInt32(8 + png.count))
    body.append(png)
}

var icns = Data()
icns.append("icns".data(using: .ascii)!)
appendBigEndianUInt32(&icns, UInt32(8 + body.count))
icns.append(body)

try icns.write(to: URL(fileURLWithPath: outPath))
