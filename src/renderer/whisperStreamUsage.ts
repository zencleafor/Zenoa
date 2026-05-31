import type { OverlayWhisperBridge, WhisperStreamPullResponse } from "../shared/overlayWhisperTypes.js";
import { applyWhisperSentenceOverlapStabilizer } from "../processing/methods/mainOverlapStabilizer.js";

export interface WhisperStreamUsageState {
  keepListening: boolean;
  lastChunk: string;
  transcript: string;
}

export interface WhisperStreamUsageDeps {
  bridge: OverlayWhisperBridge;
  onTranscript: (value: string) => void;
  onLog?: (scope: string, message: string, data?: unknown) => void;
  onError?: (error: Error) => void;
}

export function createWhisperStreamUsage(
  deps: WhisperStreamUsageDeps,
  initialTranscript = ""
): {
  state: WhisperStreamUsageState;
  start: (payload?: { captureId?: number; sourceLabel?: string; modelId?: string }) => Promise<void>;
  pollOnce: () => Promise<boolean>;
  stop: () => Promise<void>;
} {
  const state: WhisperStreamUsageState = {
    keepListening: false,
    lastChunk: "",
    transcript: initialTranscript
  };

  const appendAudioText = (rawText: string): boolean => {
    if (rawText.trim().length === 0) {
      return false;
    }
    const result = applyWhisperSentenceOverlapStabilizer(state.transcript, state.lastChunk, rawText);
    state.lastChunk = result.lastChunk;
    state.transcript = result.transcript;
    deps.onLog?.("renderer.whisper.pipeline", "chunk_processed", {
      rawChars: rawText.length,
      transcriptAfterChars: result.transcript.length,
      appended: result.appended,
      debugLineCount: result.debugLines.length,
      debugLines: result.debugLines.slice(0, 40)
    });
    if (result.appended) {
      deps.onTranscript(result.transcript);
    }
    return result.appended;
  };

  const pollOnce = async (): Promise<boolean> => {
    if (!state.keepListening) {
      return false;
    }
    const result: WhisperStreamPullResponse = await deps.bridge.whisperStreamPull();
    if (result.status?.trim() || result.error?.trim() || result.text.trim().length > 0) {
      deps.onLog?.("renderer.whisper.pull", "pull_result", {
        running: result.running,
        status: result.status?.trim() || null,
        error: result.error?.trim() || null,
        textChars: result.text.length
      });
    }
    if (typeof result.text === "string" && result.text.trim().length > 0) {
      appendAudioText(result.text);
    }
    if (result.error?.trim()) {
      throw new Error(result.error.trim());
    }
    if (!result.running) {
      throw new Error(result.status?.trim() || "whisper-stream stopped unexpectedly.");
    }
    return true;
  };

  const start = async (payload?: { captureId?: number; sourceLabel?: string; modelId?: string }) => {
    state.keepListening = true;
    state.lastChunk = "";
    await deps.bridge.whisperStreamStart(payload);
  };

  const stop = async () => {
    state.keepListening = false;
    try {
      await deps.bridge.whisperStreamStop();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      deps.onError?.(err);
    }
  };

  return {
    state,
    start,
    pollOnce,
    stop
  };
}
