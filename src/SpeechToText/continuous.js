// Use a worklet so inference on the main thread cannot move window boundaries.
// Keep the module inline so sketches only need to load the ml5 bundle.
export const processorSource = `
class SpeechWindows extends AudioWorkletProcessor {
  constructor({ processorOptions: { size, overlap } }) {
    super();
    this.samples = new Float32Array(size);
    this.used = 0;
    this.overlap = overlap;
    this.fresh = false;
    this.port.onmessage = () => {
      this.stopped = true;
      if (this.fresh) this.port.postMessage(this.samples.slice(0, this.used));
      this.port.postMessage(null);
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = inputs[0][0];
    if (!input) return true;
    let offset = 0;
    while (offset < input.length) {
      const count = Math.min(input.length - offset, this.samples.length - this.used);
      this.samples.set(input.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      this.fresh = true;
      if (this.used === this.samples.length) {
        this.port.postMessage(this.samples);
        this.samples.copyWithin(0, this.used - this.overlap);
        this.used = this.overlap;
        this.fresh = false;
      }
    }
    return true;
  }
}
registerProcessor("ml5-speech-windows", SpeechWindows);
`;

// Only trim exact matches at word boundaries. Keep the original window text
// available to sketches since intentional repetitions can also match.
export function newText(previous, current) {
  if (!previous || !current || typeof Intl.Segmenter !== "function")
    return current;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  const left = previous.trimEnd();
  const right = current.trimStart();
  const starts = new Set(Array.from(segmenter.segment(left), (s) => s.index));
  const parts = Array.from(segmenter.segment(right));
  let matched = 0;
  for (const { index, segment, isWordLike } of parts) {
    const end = index + segment.length;
    if (end > left.length) break;
    if (
      (isWordLike || matched) &&
      starts.has(left.length - end) &&
      left.endsWith(right.slice(0, end))
    ) {
      matched = end;
    }
  }
  return matched ? right.slice(matched) : current;
}

const rate = 16000;

export async function listen(transcribe, options, onClose) {
  const {
    chunkDuration = 10,
    overlapDuration = 2,
    onResult,
    onError = console.error,
  } = options;
  if (
    !Number.isFinite(chunkDuration) ||
    chunkDuration < 1 ||
    chunkDuration > 30 ||
    !Number.isFinite(overlapDuration) ||
    overlapDuration < 0 ||
    overlapDuration > chunkDuration / 2
  ) {
    throw new RangeError(
      "Use 1–30 second chunks with at most half a chunk of overlap."
    );
  }
  if (typeof onResult !== "function" || typeof onError !== "function") {
    throw new TypeError("Expected onResult and optional onError functions.");
  }

  const size = Math.round(chunkDuration * rate);
  const overlap = Math.round(overlapDuration * rate);
  const context = new AudioContext({ sampleRate: rate });
  let stream, node, finish;
  let pending = Promise.resolve();
  let queued = 0;
  let previous = "";
  let closed = false;
  let stopping = false;
  let flushTimeout;
  const done = new Promise((resolve) => {
    finish = resolve;
  });

  function close(error) {
    if (closed) return;
    closed = true;
    clearTimeout(flushTimeout);
    node?.disconnect();
    node?.port.close();
    stream?.getTracks().forEach((track) => track.stop());
    context
      .close()
      .catch(onError)
      .finally(() => {
        onClose();
        finish();
      });
    if (error) onError(error);
  }

  function receive({ data }) {
    if (closed) return;
    if (data === null) {
      clearTimeout(flushTimeout);
      stream.getTracks().forEach((track) => track.stop());
      pending.then(() => close());
      return;
    }
    // Bound memory when transcription cannot keep up with recording.
    if (queued >= (stopping ? 4 : 3)) {
      close(
        new Error(
          "Transcription fell behind. Try longer chunks or a smaller model."
        )
      );
      return;
    }
    queued++;
    pending = pending
      .then(async () => {
        if (closed) return;
        const { text } = await transcribe(data);
        if (closed) return;
        queued--;
        onResult({
          text: overlap ? newText(previous, text) : text,
          rawText: text,
        });
        previous = text;
      })
      .catch(close);
  }

  try {
    await context.resume();
    const url = URL.createObjectURL(
      new Blob([processorSource], { type: "text/javascript" })
    );
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    node = new AudioWorkletNode(context, "ml5-speech-windows", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
      processorOptions: { size, overlap },
    });
    node.port.onmessage = receive;
    node.onprocessorerror = () =>
      close(new Error("Speech audio processor failed."));
    context.createMediaStreamSource(stream).connect(node);
  } catch (error) {
    close();
    await done;
    throw error;
  }

  function stop() {
    if (!stopping && !closed) {
      stopping = true;
      // A suspended audio context may never acknowledge the flush.
      flushTimeout = setTimeout(
        () => close(new Error("Speech audio flush timed out.")),
        2000
      );
      node.port.postMessage("flush");
    }
    return done;
  }
  stream.getAudioTracks()[0].onended = stop;
  return stop;
}
