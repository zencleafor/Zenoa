export interface WhisperProcessingInput {
  currentTranscript: string;
  lastChunk: string;
  rawChunk: string;
}

export interface WhisperProcessingResult {
  transcript: string;
  lastChunk: string;
  appended: boolean;
  debugLines: string[];
}

export interface WhisperProcessingMethod {
  id: string;
  label: string;
  process: (input: WhisperProcessingInput) => WhisperProcessingResult;
}

export interface WhisperProcessingState {
  methodId: string;
  methodLabel: string;
  transcript: string;
  lastChunk: string;
}

export interface FinalizedMethodOutput {
  methodId: string;
  methodLabel: string;
  rawTranscript: string;
  normalizedOutput: string;
  finalOutput: string;
  changedByExpressionCleanup: boolean;
}
