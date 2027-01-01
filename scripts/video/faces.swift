// Faces in pictures, with macOS's own detector: one JSON line per picture.
//   swiftc -O faces.swift -o faces && ./faces a.jpg b.jpg
// roll: radians the head is turned (about -1.57 or 1.57 when the clip was filmed sideways).
import Foundation
import ImageIO
import Vision

for path in CommandLine.arguments.dropFirst() {
  var faces: [[String: Double]] = []
  if let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) {
    let request = VNDetectFaceRectanglesRequest()
    try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    faces = (request.results ?? []).map { f in
      let b = f.boundingBox
      return ["confidence": Double(f.confidence), "roll": f.roll?.doubleValue ?? 0, "x": b.minX, "y": 1 - b.maxY, "w": b.width, "h": b.height]
    }
  }
  print(String(data: try! JSONSerialization.data(withJSONObject: faces), encoding: .utf8)!)
}
