import opencv from '@techstark/opencv-js'
import { ByteReader, ffmpegPipe } from './media.mjs'
import { height, width } from './config.mjs'

export async function createFeatures(thresholds) {
  const cv = await opencv
  const color = new cv.Mat(height, width, cv.CV_8UC3)
  const gray = new cv.Mat()
  const blurred = new cv.Mat()
  const binary = new cv.Mat()
  const kernel = new cv.Size(5, 5)
  const size = width * height
  const packedHeight = thresholds.length * height
  const packSize = thresholds.length * size
  const pipe = ffmpegPipe([
    '-v', 'error', '-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', `${width}x${packedHeight * 2}`,
    '-framerate', '1', '-probesize', '32', '-analyzeduration', '1', '-i', 'pipe:0',
    '-filter_complex', `[0:v]split=2[a][b];[a]crop=iw:${packedHeight}:0:0[s];[b]crop=iw:${packedHeight}:0:${packedHeight}[m];[s][m]blend=all_mode=difference[out]`,
    '-map', '[out]', '-c:v', 'rawvideo', '-threads', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1',
  ], { stdin: true })
  const reader = new ByteReader(pipe.child.stdout)
  const input = Buffer.allocUnsafe(packSize * 2)
  const source = input.subarray(0, packSize)
  const model = input.subarray(packSize)

  function masks(pixels, output) {
    color.data.set(pixels)
    cv.cvtColor(color, gray, cv.COLOR_RGB2GRAY)
    cv.GaussianBlur(gray, blurred, kernel, 0, 0, cv.BORDER_DEFAULT)
    thresholds.forEach((threshold, index) => {
      cv.threshold(blurred, binary, threshold, 255, cv.THRESH_BINARY)
      output.set(binary.data, index * size)
    })
  }

  return {
    async compare(original, whiteModel) {
      masks(original, source)
      masks(whiteModel, model)
      const write = new Promise((resolve, reject) =>
        pipe.child.stdin.write(input, error => error ? reject(error) : resolve()))
      let difference
      try {
        ;[, difference] = await Promise.all([write, reader.read(packSize)])
      } catch (error) {
        if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') throw error
        await pipe.check('FFmpeg 二值掩码差分失败')
        throw error
      }
      if (difference?.length !== packSize) {
        await pipe.check('FFmpeg 二值掩码差分失败')
        throw new Error('FFmpeg 输出了不完整的差分帧')
      }
      return { source, model, difference }
    },
    async close() {
      color.delete()
      gray.delete()
      blurred.delete()
      binary.delete()
      await pipe.close()
    },
  }
}
