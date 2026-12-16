import {
  listen,
  newText,
  processorSource,
} from "../../src/SpeechToText/continuous";

function windows(size, overlap) {
  const output = [];
  let Processor;
  class Worklet {
    constructor() {
      this.port = {
        postMessage: (data) => output.push(data && Array.from(data)),
      };
    }
  }
  // Run the same self-contained source the browser loads as a worklet.
  const register = new Function(
    "AudioWorkletProcessor",
    "registerProcessor",
    processorSource
  );
  register(Worklet, (_, ctor) => {
    Processor = ctor;
  });
  const node = new Processor({ processorOptions: { size, overlap } });
  return {
    push: (samples) => node.process([[Float32Array.from(samples)]]),
    stop: () => {
      node.port.onmessage();
      return output;
    },
  };
}

test("overlap is sample-exact across render blocks and the tail is flushed", () => {
  const recorder = windows(4, 1);
  recorder.push([1, 2]);
  recorder.push([3, 4, 5, 6, 7, 8]);
  expect(recorder.stop()).toEqual([[1, 2, 3, 4], [4, 5, 6, 7], [7, 8], null]);
});

test("stopping exactly on a boundary never sends the overlap alone", () => {
  const recorder = windows(4, 2);
  recorder.push([1, 2, 3, 4]);
  expect(recorder.stop()).toEqual([[1, 2, 3, 4], null]);
});

test("a short recording is sent once", () => {
  const recorder = windows(4, 2);
  recorder.push([1]);
  expect(recorder.stop()).toEqual([[1], null]);
});

test("zero overlap preserves all samples", () => {
  const recorder = windows(2, 0);
  recorder.push([1, 2, 3, 4]);
  expect(recorder.stop()).toEqual([[1, 2], [3, 4], null]);
});

test.each([
  ["I am here", " am here today", " today"],
  ["hello world", "worldwide", "worldwide"],
  ["cart", "art class", "art class"],
  ["東京都の天気", "天気です", "です"],
  ["go", "go go", " go"],
])("compares whole boundaries of %s and %s", (previous, current, expected) => {
  expect(newText(previous, current)).toBe(expected);
});

test.each([
  [0, 0],
  [31, 1],
  [5, -1],
  [4, 3],
  [NaN, 1],
])(
  "rejects invalid chunk/overlap %s/%s before recording",
  async (chunkDuration, overlapDuration) => {
    await expect(
      listen(
        jest.fn(),
        { chunkDuration, overlapDuration, onResult: jest.fn() },
        jest.fn()
      )
    ).rejects.toThrow(RangeError);
  }
);

describe("continuous microphone lifecycle", () => {
  let port, track, onResult, onError, onClose;
  const original = {
    context: global.AudioContext,
    worklet: global.AudioWorkletNode,
    devices: navigator.mediaDevices,
    create: URL.createObjectURL,
    revoke: URL.revokeObjectURL,
  };

  beforeEach(() => {
    track = { stop: jest.fn() };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    navigator.mediaDevices = { getUserMedia: async () => stream };
    URL.createObjectURL = () => "blob:test";
    URL.revokeObjectURL = jest.fn();
    port = {
      close: jest.fn(),
      postMessage: () => port.onmessage({ data: null }),
    };
    global.AudioContext = jest.fn(() => ({
      resume: async () => {},
      close: async () => {},
      audioWorklet: { addModule: async () => {} },
      createMediaStreamSource: () => ({ connect: jest.fn() }),
    }));
    global.AudioWorkletNode = jest.fn(() => ({ port, disconnect: jest.fn() }));
    onResult = jest.fn();
    onError = jest.fn();
    onClose = jest.fn();
  });

  afterEach(() => {
    global.AudioContext = original.context;
    global.AudioWorkletNode = original.worklet;
    navigator.mediaDevices = original.devices;
    URL.createObjectURL = original.create;
    URL.revokeObjectURL = original.revoke;
  });

  test("releases the mic before draining serial inference, even on repeated stop", async () => {
    let resolve;
    const first = new Promise((r) => {
      resolve = r;
    });
    const transcribe = jest
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValueOnce({ text: "world again" });
    const stop = await listen(transcribe, { onResult, onError }, onClose);
    port.onmessage({ data: new Float32Array(16) });
    port.onmessage({ data: new Float32Array(10) });
    const done = stop();
    expect(stop()).toBe(done);
    await Promise.resolve();
    expect(track.stop).toHaveBeenCalled();
    expect(transcribe).toHaveBeenCalledTimes(1);
    resolve({ text: "Hello world" });
    await done;
    expect(onResult.mock.calls.map(([r]) => r.text)).toEqual([
      "Hello world",
      " again",
    ]);
    expect(onResult.mock.calls[1][0].rawText).toBe("world again");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("transcription errors end capture and are reported once", async () => {
    const error = new Error("decoder failed");
    const stop = await listen(
      async () => {
        throw error;
      },
      { onResult, onError },
      onClose
    );
    port.onmessage({ data: new Float32Array(100) });
    await stop();
    expect(onError).toHaveBeenCalledWith(error);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });
});
