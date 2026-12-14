// Copyright (c) 2019 ml5
//
// This software is released under the MIT License.
// https://opensource.org/licenses/MIT

/*
  ObjectDetection
*/

import * as cocoSsd from "./cocossd.js";
import handleOptions, { handleModelName } from "../utils/handleOptions";
import handleArguments from "../utils/handleArguments";
import callCallback from "../utils/callcallback";
import { mediaReady } from "../utils/imageUtilities";

const MODEL_OPTIONS = ["cocossd"]; // Expandable for other models like YOLO

/**
 * Schema for runtime configuration, used by `handleOptions` to
 * validate the user's options object.
 */
const RuntimeConfigSchema = {
  flipHorizontal: {
    type: "boolean",
    alias: "flipped",
    default: false,
  },
};

class ObjectDetection {
  
  /**
   * Create ObjectDetection model. Works on video and images.
   * @param {string} modelNameOrUrl - The name or the URL of the model to use.
   * @param {Object} options - Optional. A set of options.
   * @param {boolean} [options.flipHorizontal=false] - Whether to mirror the detection results horizontally, to match a flipped video. Alias: `flipped`.
   * @param {function} callback - Optional. A callback function that is called once the model has loaded.
   */
  constructor(modelNameOrUrl, options = {}, callback) {
    this.model = null;
    this.modelName = null;
    this.modelToUse = null;

    // flags for detectStart() and detectStop()
    this.isDetecting = false;
    this.signalStop = false;
    this.prevCall = "";

    // options applied to the detection results
    this.runtimeConfig = handleOptions(
      options,
      RuntimeConfigSchema,
      "objectDetection"
    );

    this.modelName = handleModelName(
      modelNameOrUrl,
      MODEL_OPTIONS,
      "cocossd",
      "objectDetection"
    );

    switch (this.modelName) {
      case "cocossd":
        this.modelToUse = cocoSsd;
        break;
      // more models... currently only cocossd is supported
      default:
        console.warn(`Unknown model: ${this.modelName}, defaulting to CocoSsd`);
        this.modelToUse = cocoSsd;
    }

    // load model and assign ready promise
    this.ready = callCallback(this.loadModel(options), callback);
  }

  async loadModel(options) {
    if (!this.modelToUse || !this.modelToUse.load) {
      throw new Error(`Model loader is missing or invalid for: ${this.modelName}`);
    }

    this.model = await this.modelToUse.load(options);

    return this;
  }
  
  /**
   * Detect objects once from the input image/video/canvas.
   * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|ImageData} input - Target element.
   * @param {function} cb - Optional callback.
   * @returns {ObjectDetectionPrediction}
   */
  async detect(input, cb) {
    const args = handleArguments(input, cb).require("image", "No valid image input.");
    await this.ready;
    return callCallback(this.detectAndFormat(args.image), args.callback);
  }

  /**
   * Start continuous detection on video/canvas input
   * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|ImageData} input - Target element.
   * @param {function} callback - Callback function called with each detection result.
   */
  async detectStart(input, callback) {
    const args = handleArguments(input, callback).require("image", "No input provided.");

    const detectFrame = async () => {
      await mediaReady(args.image, true);
      await callCallback(this.detectAndFormat(args.image), args.callback);

      if (!this.signalStop) {
        requestAnimationFrame(detectFrame);
      } else {
        this.isDetecting = false;
      }
    };

    this.signalStop = false;
    if (!this.isDetecting) {
      this.isDetecting = true;
      detectFrame();
    }

    if (this.prevCall === "start") {
      console.warn(
        "detectStart() called again without detectStop(). Only the latest call is running."
      );
    }

    this.prevCall = "start";
  }

  /**
   * Run the underlying model and apply the runtime options to its results.
   * @param {HTMLVideoElement|HTMLImageElement|HTMLCanvasElement|ImageData} image - Target element.
   * @returns {Promise<Array>} The detections.
   * @private
   */
  async detectAndFormat(image) {
    const detections = await this.model.detect(image);
    if (this.runtimeConfig.flipHorizontal) {
      this.mirrorDetections(detections, image.width);
    }
    return detections;
  }

  /**
   * Mirror the bounding boxes horizontally, so they line up with a flipped image.
   * @param {Array} detections - The detections to mirror, changed in place.
   * @param {number} imageWidth - The width of the image the detections came from.
   * @private
   */
  mirrorDetections(detections, imageWidth) {
    detections.forEach((detection) => {
      detection.x = imageWidth - detection.x - detection.width;
      if (detection.normalized) {
        detection.normalized.x =
          1 - detection.normalized.x - detection.normalized.width;
      }
    });
  }

  detectStop() {
    if (this.isDetecting) {
      this.signalStop = true;
    }
    this.prevCall = "stop";
  }
}

const objectDetection = (modelNameOrUrl, optionsOrCallback, cb) => {
  const { string, options = {}, callback } = handleArguments(modelNameOrUrl, optionsOrCallback, cb);
  const instance = new ObjectDetection(string, options, callback);
  return instance;
};

export default objectDetection;
