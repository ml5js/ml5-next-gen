import * as tf from "@tensorflow/tfjs";
import bodySegmentation from "../../src/BodySegmentation";

// Swap the network for one that marks the left half of every frame as "person",
// so the real SelfieSegmentation post-processing runs without a model download.
jest.mock("@tensorflow/tfjs-converter", () => ({
  ...jest.requireActual("@tensorflow/tfjs-converter"),
  loadGraphModel: async () => {
    const tfjs = jest.requireActual("@tensorflow/tfjs");
    return {
      predict: (input) => {
        const [, height, width] = input.shape;
        const half = Math.floor(width / 2);
        const person = tfjs.concat(
          [
            tfjs.ones([1, height, half, 1]),
            tfjs.zeros([1, height, width - half, 1]),
          ],
          2
        );
        return tfjs.concat([tfjs.sub(1, person), person], 3);
      },
      dispose: () => {},
    };
  },
}));

// jsdom implements neither ImageData nor OffscreenCanvas.
class ImageDataPolyfill {
  constructor(data, width, height) {
    // Browsers reject a missing width the same way.
    if (!(width > 0)) {
      throw new Error("The source width is zero or not a number.");
    }
    this.data = data;
    this.width = width;
    this.height = height;
  }
}
class OffscreenCanvasPolyfill {}

const WIDTH = 8;
const HEIGHT = 4;
const PERSON = 255;
const BACKGROUND = 0;

describe("bodySegmentation", () => {
  let originalImageData;
  let originalOffscreenCanvas;
  let frame;

  beforeAll(async () => {
    originalImageData = global.ImageData;
    originalOffscreenCanvas = global.OffscreenCanvas;
    global.ImageData = ImageDataPolyfill;
    global.OffscreenCanvas = OffscreenCanvasPolyfill;
    await tf.setBackend("cpu");
  });

  afterAll(() => {
    global.ImageData = originalImageData;
    global.OffscreenCanvas = originalOffscreenCanvas;
  });

  beforeEach(() => {
    frame = tf.zeros([HEIGHT, WIDTH, 3], "int32");
  });

  afterEach(() => {
    frame.dispose();
  });

  // The value of every pixel in the first row, read from the red channel.
  const firstRow = (imageData) =>
    Array.from({ length: WIDTH }, (_, x) => imageData.data[x * 4]);

  // The alpha of every pixel in the first row.
  const firstRowAlpha = (imageData) =>
    Array.from({ length: WIDTH }, (_, x) => imageData.data[x * 4 + 3]);

  describe("SelfieSegmentation", () => {
    it("returns the mask as detected by default", async () => {
      const segmenter = bodySegmentation("SelfieSegmentation");
      await segmenter.ready;

      const result = await segmenter.detect(frame);

      expect(result.imageData.width).toBe(WIDTH);
      expect(result.imageData.height).toBe(HEIGHT);
      expect(result.data.slice(0, WIDTH)).toEqual([
        PERSON,
        PERSON,
        PERSON,
        PERSON,
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
      ]);
      expect(firstRowAlpha(result.maskImageData)).toEqual([
        255, 255, 255, 255, 0, 0, 0, 0,
      ]);
    });

    it("mirrors the mask when flipped is true", async () => {
      const segmenter = bodySegmentation("SelfieSegmentation", {
        flipped: true,
      });
      await segmenter.ready;

      const result = await segmenter.detect(frame);

      expect(result.imageData.width).toBe(WIDTH);
      expect(result.imageData.height).toBe(HEIGHT);
      expect(firstRow(result.imageData)).toEqual([
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
        PERSON,
        PERSON,
        PERSON,
        PERSON,
      ]);
      expect(result.data.slice(0, WIDTH)).toEqual(firstRow(result.imageData));
      expect(firstRowAlpha(result.maskImageData)).toEqual([
        0, 0, 0, 0, 255, 255, 255, 255,
      ]);
    });

    it("mirrors the mask in detectStart() when flipped is true", async () => {
      const segmenter = bodySegmentation("SelfieSegmentation", {
        flipped: true,
      });
      await segmenter.ready;

      const result = await new Promise((resolve) => {
        segmenter.detectStart(frame, (detected) => {
          segmenter.detectStop();
          resolve(detected);
        });
      });

      expect(firstRow(result.imageData)).toEqual([
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
        BACKGROUND,
        PERSON,
        PERSON,
        PERSON,
        PERSON,
      ]);
      expect(firstRowAlpha(result.maskImageData)).toEqual([
        0, 0, 0, 0, 255, 255, 255, 255,
      ]);
    });

    it("does not leak tensors when flipped is true", async () => {
      const segmenter = bodySegmentation("SelfieSegmentation", {
        flipped: true,
      });
      await segmenter.ready;
      // The mask tensors are disposed in a promise callback.
      const detect = async () => {
        const input = tf.zeros([HEIGHT, WIDTH, 3], "int32");
        await segmenter.detect(input);
        await new Promise((resolve) => setTimeout(resolve, 0));
        input.dispose();
      };

      await detect();
      const before = tf.memory().numTensors;
      await detect();

      expect(tf.memory().numTensors).toBe(before);
    });
  });
});
