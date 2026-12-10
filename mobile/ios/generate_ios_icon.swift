import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: generate_ios_icon.swift <output_1024_png>\n", stderr)
    exit(1)
}
let outPath = CommandLine.arguments[1]

let size = 1024
let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!
// iOS App Icons must be opaque (no alpha transparency) — iOS applies its own squircle mask!
let cg = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
)!

cg.interpolationQuality = .high
cg.setAllowsAntialiasing(true)
cg.setShouldAntialias(true)

// Flip to top-left origin matching 512x512 SVG
cg.translateBy(x: 0, y: CGFloat(size))
cg.scaleBy(x: 2.0, y: -2.0)

// Full-bleed Notion warm-stone background
cg.setFillColor(CGColor(colorSpace: colorSpace, components: [0.969, 0.969, 0.961, 1.0])!) // #F7F7F5
cg.fill(CGRect(x: 0, y: 0, width: 512, height: 512))

// Subtle inner architectural border
let innerRect = CGRect(x: 42, y: 42, width: 428, height: 428)
let innerPath = CGPath(roundedRect: innerRect, cornerWidth: 84, cornerHeight: 84, transform: nil)
cg.setFillColor(CGColor(colorSpace: colorSpace, components: [1.0, 1.0, 1.0, 1.0])!)
cg.addPath(innerPath)
cg.fillPath()
cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [0.216, 0.208, 0.184, 1.0])!) // #37352F
cg.setLineWidth(22)
cg.addPath(innerPath)
cg.strokePath()

// Bold geometric "C" arc
cg.saveGState()
cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [0.216, 0.208, 0.184, 1.0])!)
cg.setLineWidth(38)
cg.setLineCap(.round)
let startAngle = -52.0 * CGFloat.pi / 180.0
let endAngle = 52.0 * CGFloat.pi / 180.0
cg.addArc(center: CGPoint(x: 256, y: 256), radius: 98, startAngle: startAngle, endAngle: endAngle, clockwise: true)
cg.strokePath()
cg.restoreGState()

// Blue clock badge
cg.saveGState()
cg.setFillColor(CGColor(colorSpace: colorSpace, components: [0.137, 0.514, 0.886, 1.0])!) // #2383E2
cg.fillEllipse(in: CGRect(x: 344 - 48, y: 332 - 48, width: 96, height: 96))
cg.setStrokeColor(CGColor(colorSpace: colorSpace, components: [1, 1, 1, 1])!)
cg.setLineWidth(11)
cg.setLineCap(.round)
cg.setLineJoin(.round)
cg.move(to: CGPoint(x: 344, y: 308))
cg.addLine(to: CGPoint(x: 344, y: 334))
cg.addLine(to: CGPoint(x: 363, y: 345))
cg.strokePath()
cg.restoreGState()

let image = cg.makeImage()!
let rep = NSBitmapImageRep(cgImage: image)
let pngData = rep.representation(using: .png, properties: [:])!
try pngData.write(to: URL(fileURLWithPath: outPath))
