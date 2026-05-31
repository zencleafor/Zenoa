import {
  OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID,
  mainOverlapStabilizerHighChunkMethod
} from "./methods/mainOverlapStabilizerHighChunk.js";
import type { FinalizedMethodOutput, WhisperProcessingInput, WhisperProcessingMethod, WhisperProcessingResult, WhisperProcessingState } from "./types.js";

const CUE_WORDS_REGEX =
  /\b(music|upbeat music|light music|soft music|outro music|intro music|music playing|silence|blank_audio|inaudible|applause|laughter)\b/gi;
const ANNOTATION_HINT_REGEX =
  /\b(music|upbeat|intro|outro|silence|inaudible|applause|laughter|laughs?|chuckles?|sighs?|background|noise|crosstalk|not sure|unclear)\b/i;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function appendChunkToTranscript(baseText: string, chunkText: string): string {
  const base = normalizeWhitespace(baseText);
  const chunk = normalizeWhitespace(chunkText);
  if (!chunk) {
    return base;
  }
  return base.length > 0 ? `${base} ${chunk}` : chunk;
}

function stripSimpleCueAnnotations(rawChunk: string): string {
  const lineFlattened = rawChunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n+/g, " ");
  const noBrackets = lineFlattened.replace(/\[[^\]]+\]|\([^)]+\)/g, " ");
  const noCueWords = noBrackets.replace(CUE_WORDS_REGEX, " ");
  return normalizeWhitespace(noCueWords);
}

function normalizeOutputWhitespace(value: string): string {
  return value
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([,.!?;:])([^\s])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function shouldDropBracketedAnnotation(innerText: string): boolean {
  const compactOriginal = normalizeWhitespace(innerText);
  const normalized = compactOriginal.toLowerCase();
  if (!compactOriginal) {
    return true;
  }
  if (ANNOTATION_HINT_REGEX.test(normalized)) {
    return true;
  }
  // Common ASR tags like [MUSIC], [LAUGHTER], [NOISE]
  const alphaOnly = compactOriginal.replace(/[^A-Za-z]/g, "");
  if (alphaOnly.length > 0 && alphaOnly.length <= 24 && compactOriginal === compactOriginal.toUpperCase()) {
    return true;
  }
  return false;
}

function stripNonSpeechAnnotations(value: string): string {
  const removeSquare = value.replace(/\[([^\]]{0,120})\]/g, (_match, inner: string) =>
    shouldDropBracketedAnnotation(inner) ? " " : `[${inner}]`
  );
  const removeParen = removeSquare.replace(/\(([^)]{0,120})\)/g, (_match, inner: string) =>
    shouldDropBracketedAnnotation(inner) ? " " : `(${inner})`
  );
  return normalizeOutputWhitespace(removeParen);
}

function removeExpressionStyleText(value: string): string {
  let out = value;
  out = out.replace(/[!]+/g, ".");
  out = out.replace(/\b(uh+|um+|hmm+|ah+|oh+|wow+|oops+|haha+|hehe+|lol+)\b/gi, " ");
  out = out.replace(/\(\s*(laughs?|chuckles?|sighs?|music|applause)\s*\)/gi, " ");
  out = out.replace(/\[\s*(laughs?|chuckles?|sighs?|music|applause)\s*\]/gi, " ");
  out = out.replace(/\.{2,}/g, ".");
  return normalizeOutputWhitespace(out);
}

function finalizeTranscriptOutput(rawTranscript: string, removeExpressions: boolean): { normalizedOutput: string; finalOutput: string } {
  const normalizedOutput = normalizeOutputWhitespace(rawTranscript);
  if (!removeExpressions) {
    return { normalizedOutput, finalOutput: normalizedOutput };
  }
  const preCleaned = stripNonSpeechAnnotations(normalizedOutput);
  return {
    normalizedOutput: preCleaned,
    finalOutput: removeExpressionStyleText(preCleaned)
  };
}

const rawAppendMethod: WhisperProcessingMethod = {
  id: "raw_append",
  label: "Raw Append",
  process: (input: WhisperProcessingInput): WhisperProcessingResult => {
    const chunk = normalizeWhitespace(input.rawChunk);
    if (!chunk) {
      return {
        transcript: normalizeWhitespace(input.currentTranscript),
        lastChunk: input.lastChunk,
        appended: false,
        debugLines: ["RESULT | action=SKIP | reason=empty-raw-chunk"]
      };
    }
    return {
      transcript: appendChunkToTranscript(input.currentTranscript, chunk),
      lastChunk: chunk,
      appended: true,
      debugLines: [`RESULT | action=APPEND_RAW | rawChunk="${chunk.slice(0, 180)}"`]
    };
  }
};

const cueStrippedAppendMethod: WhisperProcessingMethod = {
  id: "cue_stripped_append",
  label: "Cue-Stripped Append",
  process: (input: WhisperProcessingInput): WhisperProcessingResult => {
    const cleaned = stripSimpleCueAnnotations(input.rawChunk);
    if (!cleaned) {
      return {
        transcript: normalizeWhitespace(input.currentTranscript),
        lastChunk: input.lastChunk,
        appended: false,
        debugLines: ["RESULT | action=SKIP | reason=empty-after-cue-strip"]
      };
    }
    return {
      transcript: appendChunkToTranscript(input.currentTranscript, cleaned),
      lastChunk: cleaned,
      appended: true,
      debugLines: [`RESULT | action=APPEND_CLEANED | cleanedChunk="${cleaned.slice(0, 180)}"`]
    };
  }
};

export const DEFAULT_WHISPER_PROCESSING_METHODS: WhisperProcessingMethod[] = [
  mainOverlapStabilizerHighChunkMethod
];

export interface WhisperProcessingMethodOption {
  id: string;
  label: string;
}

export const WHISPER_PROCESSING_METHOD_OPTIONS: WhisperProcessingMethodOption[] = DEFAULT_WHISPER_PROCESSING_METHODS.map((method) => ({
  id: method.id,
  label: method.label
}));

export class WhisperProcessingManager {
  private readonly methods: WhisperProcessingMethod[];
  private readonly methodById = new Map<string, WhisperProcessingMethod>();
  private readonly stateByMethodId = new Map<string, { transcript: string; lastChunk: string }>();
  private readonly activeMethodId: string;

  constructor(
    activeMethodId = OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID,
    methods: WhisperProcessingMethod[] = DEFAULT_WHISPER_PROCESSING_METHODS
  ) {
    this.methods = methods;
    for (const method of methods) {
      this.methodById.set(method.id, method);
      this.stateByMethodId.set(method.id, { transcript: "", lastChunk: "" });
    }
    this.activeMethodId = this.methodById.has(activeMethodId) ? activeMethodId : methods[0]?.id ?? OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID;
  }

  getMethodIds(): string[] {
    return this.methods.map((method) => method.id);
  }

  getMethods(): WhisperProcessingMethodOption[] {
    return this.methods.map((method) => ({
      id: method.id,
      label: method.label
    }));
  }

  reset(): void {
    for (const method of this.methods) {
      this.stateByMethodId.set(method.id, { transcript: "", lastChunk: "" });
    }
  }

  processRawChunk(rawChunk: string, options?: { stripNonSpeechTags?: boolean }): {
    activeMethodId: string;
    activeResult: WhisperProcessingResult;
    allMethodResults: Array<{ methodId: string; methodLabel: string; result: WhisperProcessingResult }>;
  } {
    const methodInputChunk = options?.stripNonSpeechTags === true ? stripNonSpeechAnnotations(rawChunk) : rawChunk;
    const allMethodResults: Array<{ methodId: string; methodLabel: string; result: WhisperProcessingResult }> = [];
    for (const method of this.methods) {
      const prior = this.stateByMethodId.get(method.id) ?? { transcript: "", lastChunk: "" };
      const result = method.process({
        currentTranscript: prior.transcript,
        lastChunk: prior.lastChunk,
        rawChunk: methodInputChunk
      });
      this.stateByMethodId.set(method.id, {
        transcript: result.transcript,
        lastChunk: result.lastChunk
      });
      allMethodResults.push({
        methodId: method.id,
        methodLabel: method.label,
        result
      });
    }
    const activeEntry = allMethodResults.find((item) => item.methodId === this.activeMethodId) ?? allMethodResults[0];
    if (!activeEntry) {
      return {
        activeMethodId: this.activeMethodId,
        activeResult: {
          transcript: "",
          lastChunk: "",
          appended: false,
          debugLines: ["RESULT | action=SKIP | reason=no-methods-configured"]
        },
        allMethodResults
      };
    }
    return {
      activeMethodId: activeEntry.methodId,
      activeResult: activeEntry.result,
      allMethodResults
    };
  }

  getState(methodId: string): WhisperProcessingState {
    const method = this.methodById.get(methodId);
    const state = this.stateByMethodId.get(methodId) ?? { transcript: "", lastChunk: "" };
    return {
      methodId,
      methodLabel: method?.label ?? methodId,
      transcript: state.transcript,
      lastChunk: state.lastChunk
    };
  }

  getAllStates(): WhisperProcessingState[] {
    return this.methods.map((method) => this.getState(method.id));
  }

  finalizeAll(removeExpressions: boolean): FinalizedMethodOutput[] {
    return this.getAllStates().map((state) => {
      const finalized = finalizeTranscriptOutput(state.transcript, removeExpressions);
      return {
        methodId: state.methodId,
        methodLabel: state.methodLabel,
        rawTranscript: state.transcript,
        normalizedOutput: finalized.normalizedOutput,
        finalOutput: finalized.finalOutput,
        changedByExpressionCleanup: finalized.normalizedOutput !== finalized.finalOutput
      };
    });
  }
}

export { OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID, finalizeTranscriptOutput };
