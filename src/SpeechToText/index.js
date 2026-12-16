import { pipeline } from "@huggingface/transformers";
import { listen } from "./continuous";
import handleArguments from "../utils/handleArguments";
import { chooseDevice, chooseDtypeForDevice } from "../utils/transformersUtilities";
import { handleModelName } from "../utils/handleOptions";
/**
 * Maps ml5-friendly model names to their Hugging Face model ids.
 * Add new transformer-based speech recognizers here.
 */
const TRANSFORMER_MODELS = {
  Whisper: "Xenova/whisper-base",
  WhisperTiny: "Xenova/whisper-tiny",
  WhisperBase: "Xenova/whisper-base",
  WhisperSmall: "Xenova/whisper-small",
};

/**
 * Speech to text transcriber using a Whisper model from Hugging Face Transformers.js
 * @reference https://huggingface.co/docs/transformers.js/en/api/pipelines#module_pipelines.AutomaticSpeechRecognitionPipeline
 */
export class SpeechToTextTransformer {
  /**
   * @param {string} modelName - Key into TRANSFORMER_MODELS (e.g. "WhisperTiny")
   * @param {Object} options
   * @param {function} callback
   */
  constructor(modelName = "Whisper", options = {}, callback) {
    this.language = options.language;
    this.transcriber = null;
    this.continuous = null;
    this.mediaRecorder = null;
    this.audioChunks = [];
    this.device = options.device || chooseDevice();
    this.dtype = options.dtype || chooseDtypeForDevice(this.device);
    this.isListening = false;

    const hfModelId = TRANSFORMER_MODELS[modelName];
    if (!hfModelId) {
      throw new Error(`Unknown transformer model "${modelName}". Options: ${Object.keys(
          TRANSFORMER_MODELS
        ).join(", ")}`);
    }

    // Print which underlying HF model is being loaded
    console.log(
      `ml5.speechToText: loading "${modelName}" → Hugging Face model "${hfModelId}"`
    );

    this.ready = pipeline("automatic-speech-recognition", hfModelId, {
      ...options,
      device: this.device,
      dtype: this.dtype,
    }).then((transcriber) => {
      this.transcriber = transcriber;
      callback?.(this);
      return this;
    });
  }

  /**
   * Transcribes an audio file or url and returns the recognized text.
   * @param {string} url - A url (or object url) pointing to the audio to transcribe.
   * @returns {Promise<Object>} An object containing the transcribed text.
   * @public
   */
  async transcribe(url, options = {}) {
    await this.ready;
    // Give the browser a moment to update before the heavy work begins
    await new Promise((r) => setTimeout(r, 10));
    return await this.transcriber(url, {
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(this.language && { language: this.language }),
      ...options,
    });
  }

  /**
   * Transcribe overlapping microphone windows until transcribeStop() is called.
   * Start from a user gesture on HTTPS or localhost. Requires AudioWorklet.
   * @param {Object} options
   * @param {number} [options.chunkDuration=10] Window in seconds (1–30).
   * @param {number} [options.overlapDuration=2] Shared seconds (0 to half a window).
   * @param {function} options.onResult Receives { text, rawText } for each window.
   *   text omits exact repeated boundary words when Intl.Segmenter is available.
   *   Use rawText for the full window, including possible intentional repetitions.
   * @param {function} [options.onError] Runtime errors stop capture. Startup errors reject.
   * @example
   * await model.startContinuousListening({ onResult: ({ text }) => console.log(text) });
   * // Later, e.g. from a stop button, flush the last partial window.
   * await model.transcribeStop();
   * @public
   */
  async startContinuousListening(options = {}) {
    if (this.isListening) throw new Error("ml5.speechToText: already listening.");
    this.isListening = true;
    const reset = () => {
      this.isListening = false;
      this.continuous = null;
    };
    try {
      this.continuous = listen((audio) => this.transcribe(audio), options, reset);
      await this.continuous;
    } catch (error) {
      reset();
      throw error;
    }
  }

  /**
   * Starts recording audio from the microphone.
   * @public
   */
  async transcribeStart() {
    await this.ready;

    if (this.isListening) {
      console.warn(
        "ml5.speechToText: already listening. Call transcribeStop() before starting again."
      );
      return;
    }

    this.isListening = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaRecorder = new MediaRecorder(stream);
      this.audioChunks = [];
      this.mediaRecorder.ondataavailable = (e) => this.audioChunks.push(e.data);
      this.mediaRecorder.start();
    } catch (err) {
      this.isListening = false;
      throw err;
    }

  }

  /**
   * Stops recording and transcribes what was recorded. For continuous listening,
   * waits for remaining results via onResult and resolves without a value.
   * @param {function} [callback] - A callback function to handle the transcription result.
   * @returns {Promise<Object|void>} The single recording result, if applicable.
   * @public
   */
  async transcribeStop(optionsOrCallback, cb) {
    if (this.continuous) {
      const stop = await this.continuous;
      return stop();
    }
    const { options = {}, callback } = handleArguments(optionsOrCallback, cb);
    if (!this.mediaRecorder) return;
    // Keep a reference to the recorder
    const recorder = this.mediaRecorder;
    this.mediaRecorder = null;
    this.isListening = false;
    return new Promise((resolve) => {
      recorder.onstop = async () => {
        // Release the microphone so the browser's recording indicator turns off
        recorder.stream.getTracks().forEach((track) => track.stop());

        const audioBlob = new Blob(this.audioChunks, { type: recorder.mimeType });
        const audioUrl = URL.createObjectURL(audioBlob);
        const result = await this.transcribe(audioUrl, options);
        URL.revokeObjectURL(audioUrl);

        // Output the result via callback and/or promise
        if (callback) callback(result);
        resolve(result);
      };
      recorder.stop();
    });
  }
}

/**
 * Factory function exposed to users as ml5.speechToText.
 * @param {string} modelName - Key into TRANSFORMER_MODELS (e.g. "WhisperTiny")
 * @param {Object | function} [optionsOrCallback] - Options for the model, or a callback function.
 * @param {function} [cb] - A callback function called when the model has loaded.
 * @returns {SpeechToTextTransformer}
 * @public
 */
const speechToText = (modelName, optionsOrCallback, cb) => {
  const {
    string,
    options = {},
    callback,
  } = handleArguments(modelName, optionsOrCallback, cb);
  // Match the model name ignoring case, e.g. "whisper" → "Whisper"
  const name = handleModelName(
    string,
    Object.keys(TRANSFORMER_MODELS),
    "Whisper",
    "speechToText"
  );
  return new SpeechToTextTransformer(name, options, callback);
};

export default speechToText;
