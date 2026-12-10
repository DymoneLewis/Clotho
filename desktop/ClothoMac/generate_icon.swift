import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: generate_icon.swift <output_icns_path>\n", stderr)
    exit(1)
}
let outPath = CommandLine.arguments[1]

func renderIconPNG(size: Int) -> Data {
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
    let cg = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!

    cg.interpolationQuality = .high
    cg.setAllowsAntialiasing(true)
    cg.setShouldAntialias(true)

    // Flip to top-left origin matching SVG (0..512)
    cg.translateBy(x: 0, y: CGFloat(size))
    cg.scaleBy(x: 1, y: -1)

    let inset: CGFloat = CGFloat(size) * (88.0 / 1024.0)
    let boxSize: CGFloat = CGFloat(size) - inset * 2.0
    let scale = boxSize / 512.0

    // Outer white rounded squircle with subtle shadow
    cg.saveGState()
    cg.setShadow(
        offset: CGSize(width: 0, height: -18.0 * CGFloat(size) / 1024.0),
        blur: 32.0 * CGFloat(size) / 1024.0,
        color: CGColor(colorSpace: colorSpace, components: [0, 0, 0, 0.18])
    )
    let outerRect = CGRect(x: inset, y: inset, width: boxSize, height: boxSize)
    let outerPath = CGPath(roundedRect: outerRect, cornerWidth: 112 * scale, cornerHeight: 112 * scale, transform: nil)
    cg.setFillColor(CGColor(colorSpace: colorSpace, components: [1, 1, 1, 1])!)
    cg.addPath(outerPath)
    cg.fillPath()
    cg.restoreGState()

    // Inner 512x512 SVG coordinate space
    cg.translateBy(x: inset, y: inset)
    cg.scaleBy(x: scale, y: scale)

    let innerRect = CGRect(x: 24, y: 24, width: 464, height: 464)
    let innerPath = CGPath(roundedRect: innerRect, cornerWidth: 92, cornerHeight: 92, transform: nil)
    cg.setFillColor(CGColor(colorSpace: colorSpace, components: [0.969, 0.969, 0.961, 1.0])!)
    cg.addPath(innerPath)
    cg.fillPath()
    cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [0.216, 0.208, 0.184, 1.0])!)
    cg.setLineWidth(24)
    cg.addPath(innerPath)
    cg.strokePath()

    // Geometric "C" arc
    cg.saveGState()
    cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [0.216, 0.208, 0.184, 1.0])!)
    cg.setLineWidth(38)
    cg.setLineCap(.round)
    let startAngle = -52.0 * CGFloat.pi / 180.0
    let endAngle = 52.0 * CGFloat.pi / 180.0
    cg.addArc(center: CGPoint(x: 256, y: 256), radius: 102, startAngle: startAngle, endAngle: endAngle, clockwise: true)
    cg.strokePath()
    cg.restoreGState()

    // Blue clock badge
    cg.saveGState()
    cg.setFillColor(CGColor(colorSpace: colorSpace, components: [0.137, 0.514, 0.886, 1.0])!)
    cg.fillEllipse(in: CGRect(x: 348 - 48, y: 336 - 48, width: 96, height: 96))
    cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [1, 1, 1, 1])!)
    cg.setLineWidth(11)
    cg.setLineCap(.round)
    cg.setLineJoin(.round)
    cg.move(to: CGPoint(x: 348, y: 312))
    cg.addLine(to: CGPoint(x: 348, y: 338))
    cg.addLine(to: CGPoint(x: 367, y: 349))
    cg.strokePath()
    cg.restoreGState()

    let image = cg.makeImage()!
    let rep = NSBitmapImageRep(cgImage: image)
    return rep.representation(using: .png, properties: [:])!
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
        let d = renderIconPNG(size: sz)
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
