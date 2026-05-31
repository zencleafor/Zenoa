export interface WhisperCaptureDevice {
  id: number;
  label: string;
}

export interface WhisperStreamStartPayload {
  captureId?: number;
  sourceLabel?: string;
  modelId?: string;
}

export interface WhisperStreamPullResponse {
  text: string;
  running: boolean;
  status: string;
  error: string;
}

export interface OverlayWhisperBridge {
  whisperStreamListDevices: () => Promise<WhisperCaptureDevice[]>;
  whisperStreamStart: (payload?: WhisperStreamStartPayload) => Promise<{ running: boolean }>;
  whisperStreamPull: () => Promise<WhisperStreamPullResponse>;
  whisperStreamStop: () => Promise<{ running: boolean }>;
  whispercppTranscribeWav: (wavBytes: Uint8Array) => Promise<string>;
}
