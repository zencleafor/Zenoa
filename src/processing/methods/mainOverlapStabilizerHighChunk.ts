import type { WhisperProcessingInput, WhisperProcessingMethod } from "../types.js";

export const OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID = "overlap_stabilizer_high_chunk";

const PHASES = [
  { name: "phase_10_20", minPct: 0.1, maxPct: 0.2, weight: 1.0 },
  { name: "phase_10_50", minPct: 0.1, maxPct: 0.5, weight: 0.9 },
  { name: "phase_01_50", minPct: 0.01, maxPct: 0.5, weight: 0.8 }
] as const;

const EXACT_MIN_WORDS = 3;
const EXACT_MAX_WORDS = 10;
const CONTEXT_WORDS = 8;
const EXACT_CONTEXT_THRESHOLD = 0.5;
const SIMILARITY_MIN_THRESHOLD = 0.72;
const SIMILARITY_RAW_THRESHOLD = 0.66;

interface WordStream {
  sourceWords: string[];
  canonicalWords: string[];
  sourceIndexByCanonical: number[];
}

interface MatchCandidate {
  mode: "exact" | "similarity";
  phase: string;
  previousStart: number;
  currentStart: number;
  windowSize: number;
  overlapRatio: number;
  similarity: number;
  context: number;
  combined: number;
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripWhisperTimestampCues(rawChunk: string): string {
  const lines = rawChunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const timestampRegex = /^\s*\[[0-9:.]+\s*-->\s*[0-9:.]+\]\s*(.*)$/;
  const kept: string[] = [];
  for (const line of lines) {
    const match = line.match(timestampRegex);
    const text = normalizeWhitespace(match ? match[1] ?? "" : line);
    if (text.length > 0) {
      kept.push(text);
    }
  }
  return normalizeWhitespace(kept.join(" "));
}

function normalizeWordForMatch(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .replace(/[^a-z0-9']/g, "");
}

function toWordStream(value: string): WordStream {
  const sourceWords = normalizeWhitespace(value)
    .split(" ")
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  const canonicalWords: string[] = [];
  const sourceIndexByCanonical: number[] = [];
  for (let index = 0; index < sourceWords.length; index += 1) {
    const canonical = normalizeWordForMatch(sourceWords[index]);
    if (!canonical) {
      continue;
    }
    canonicalWords.push(canonical);
    sourceIndexByCanonical.push(index);
  }
  return {
    sourceWords,
    canonicalWords,
    sourceIndexByCanonical
  };
}

function appendChunkToTranscript(baseText: string, chunkText: string): string {
  const base = normalizeWhitespace(baseText);
  const chunk = normalizeWhitespace(chunkText);
  if (!chunk) {
    return base;
  }
  return base.length > 0 ? `${base} ${chunk}` : chunk;
}

function removeLastWordsFromTranscript(value: string, removeCount: number): string {
  const words = normalizeWhitespace(value)
    .split(" ")
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  if (removeCount <= 0) {
    return normalizeWhitespace(value);
  }
  if (removeCount >= words.length) {
    return "";
  }
  return words.slice(0, words.length - removeCount).join(" ");
}

function levenshteinDistance(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  const m = left.length;
  const n = right.length;
  if (m === 0) {
    return n;
  }
  if (n === 0) {
    return m;
  }
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) {
    prev[j] = j;
  }
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j += 1) {
      prev[j] = curr[j];
    }
  }
  return prev[n];
}

function editSimilarity(left: string, right: string): number {
  if (!left && !right) {
    return 1;
  }
  if (!left || !right) {
    return 0;
  }
  const distance = levenshteinDistance(left, right);
  const length = Math.max(left.length, right.length);
  return Math.max(0, 1 - distance / Math.max(1, length));
}

function multisetDiceSimilarity(left: string[], right: string[]): number {
  if (left.length === 0 && right.length === 0) {
    return 1;
  }
  if (left.length === 0 || right.length === 0) {
    return 0;
  }
  const leftCounts = new Map<string, number>();
  const rightCounts = new Map<string, number>();
  for (const token of left) {
    leftCounts.set(token, (leftCounts.get(token) ?? 0) + 1);
  }
  for (const token of right) {
    rightCounts.set(token, (rightCounts.get(token) ?? 0) + 1);
  }
  let intersection = 0;
  for (const [token, leftCount] of leftCounts.entries()) {
    intersection += Math.min(leftCount, rightCounts.get(token) ?? 0);
  }
  return (2 * intersection) / (left.length + right.length);
}

function alignedRatio(left: string[], right: string[]): number {
  const n = Math.min(left.length, right.length);
  if (n <= 0) {
    return left.length === right.length ? 1 : 0;
  }
  let matches = 0;
  for (let index = 0; index < n; index += 1) {
    if (left[index] === right[index]) {
      matches += 1;
    }
  }
  return matches / n;
}

function sequenceSimilarity(left: string[], right: string[]): number {
  const aligned = alignedRatio(left, right);
  const dice = multisetDiceSimilarity(left, right);
  const edit = editSimilarity(left.join(" "), right.join(" "));
  return aligned * 0.5 + dice * 0.25 + edit * 0.25;
}

function contextBeforeSimilarity(previousWords: string[], currentWords: string[], previousStart: number, currentStart: number): number {
  const previousBefore = previousWords.slice(Math.max(0, previousStart - CONTEXT_WORDS), previousStart);
  const currentBefore = currentWords.slice(Math.max(0, currentStart - CONTEXT_WORDS), currentStart);
  return sequenceSimilarity(previousBefore, currentBefore);
}

function findAllExactStarts(haystack: string[], needle: string[]): number[] {
  if (needle.length === 0 || haystack.length < needle.length) {
    return [];
  }
  const starts: number[] = [];
  for (let start = haystack.length - needle.length; start >= 0; start -= 1) {
    let mismatch = false;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        mismatch = true;
        break;
      }
    }
    if (!mismatch) {
      starts.push(start);
    }
  }
  return starts;
}

function chooseBestCandidate(candidates: MatchCandidate[]): MatchCandidate | null {
  if (candidates.length === 0) {
    return null;
  }
  let best = candidates[0];
  for (let index = 1; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (candidate.combined > best.combined) {
      best = candidate;
      continue;
    }
    if (candidate.combined === best.combined && candidate.windowSize > best.windowSize) {
      best = candidate;
      continue;
    }
    if (candidate.combined === best.combined && candidate.windowSize === best.windowSize && candidate.context > best.context) {
      best = candidate;
    }
  }
  return best;
}

function toTextFromCurrentStart(currentWordStream: WordStream, currentStart: number): string {
  if (currentStart < 0 || currentStart >= currentWordStream.sourceIndexByCanonical.length) {
    return "";
  }
  const sourceStart = currentWordStream.sourceIndexByCanonical[currentStart];
  return currentWordStream.sourceWords.slice(sourceStart).join(" ");
}

export const mainOverlapStabilizerHighChunkMethod: WhisperProcessingMethod = {
  id: OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID,
  label: "Overlap Stabilizer (High Chunk)",
  process: (input: WhisperProcessingInput) => {
    const raw = stripWhisperTimestampCues(input.rawChunk);
    if (!raw) {
      return {
        transcript: normalizeWhitespace(input.currentTranscript),
        lastChunk: input.lastChunk,
        appended: false,
        debugLines: ["RESULT | action=SKIP | reason=empty-raw-chunk"]
      };
    }

    const previous = stripWhisperTimestampCues(input.lastChunk);
    if (!previous) {
      return {
        transcript: appendChunkToTranscript(input.currentTranscript, raw),
        lastChunk: raw,
        appended: true,
        debugLines: ["RESULT | action=APPEND_FULL_CURRENT | reason=no-previous-chunk"]
      };
    }

    const previousWordStream = toWordStream(previous);
    const currentWordStream = toWordStream(raw);
    const previousWords = previousWordStream.canonicalWords;
    const currentWords = currentWordStream.canonicalWords;
    const previousLength = previousWords.length;
    const currentLength = currentWords.length;
    const debugLines: string[] = [
      `COUNTS | previousWords=${previousLength} | currentWords=${currentLength}`,
      "PLAN | phases=10-20,10-50,1-50 | exact=10->3 then similarity | choose=best_global_candidate"
    ];

    if (previousLength === 0 || currentLength === 0) {
      return {
        transcript: appendChunkToTranscript(input.currentTranscript, raw),
        lastChunk: raw,
        appended: true,
        debugLines: [...debugLines, "RESULT | action=APPEND_FULL_CURRENT | reason=empty-word-stream"]
      };
    }

    const exactCandidates: MatchCandidate[] = [];
    for (const phase of PHASES) {
      const rawMin = Math.max(1, Math.floor(previousLength * phase.minPct));
      const rawMax = Math.max(rawMin, Math.floor(previousLength * phase.maxPct));
      const rangeMin = Math.max(EXACT_MIN_WORDS, rawMin);
      const rangeMax = Math.min(EXACT_MAX_WORDS, rawMax, previousLength, currentLength);
      debugLines.push(`EXACT_PHASE | name=${phase.name} | range=${rangeMin}-${rangeMax}`);
      if (rangeMin > rangeMax) {
        continue;
      }
      for (let n = rangeMax; n >= rangeMin; n -= 1) {
        const previousStart = previousLength - n;
        const tail = previousWords.slice(previousStart);
        const starts = findAllExactStarts(currentWords, tail);
        for (const currentStart of starts) {
          const context = contextBeforeSimilarity(previousWords, currentWords, previousStart, currentStart);
          if (context < EXACT_CONTEXT_THRESHOLD) {
            continue;
          }
          const overlapRatio = n / Math.max(1, previousLength);
          const combined = 1.5 + context * 0.6 + overlapRatio * 0.3 + phase.weight * 0.05;
          exactCandidates.push({
            mode: "exact",
            phase: phase.name,
            previousStart,
            currentStart,
            windowSize: n,
            overlapRatio,
            similarity: 1,
            context,
            combined
          });
        }
      }
    }

    const bestExact = chooseBestCandidate(exactCandidates);
    if (bestExact) {
      const removeWords = bestExact.windowSize;
      const trimmed = removeLastWordsFromTranscript(input.currentTranscript, removeWords);
      const replacement = toTextFromCurrentStart(currentWordStream, bestExact.currentStart);
      const nextTranscript = appendChunkToTranscript(trimmed, replacement);
      const appended = normalizeWhitespace(nextTranscript) !== normalizeWhitespace(input.currentTranscript);
      debugLines.push(
        `MATCH | mode=exact | phase=${bestExact.phase} | prevStart=${bestExact.previousStart} | currStart=${bestExact.currentStart} | n=${bestExact.windowSize} | context=${bestExact.context.toFixed(3)} | combined=${bestExact.combined.toFixed(3)}`
      );
      debugLines.push(`REPLACE | removedTailWords=${removeWords}`);
      debugLines.push(`RESULT | action=${appended ? "REPLACE_OVERLAP_WITH_CURRENT_FROM_MATCH" : "SKIP_EMPTY_REPLACE"}`);
      return {
        transcript: nextTranscript,
        lastChunk: raw,
        appended,
        debugLines
      };
    }

    const similarityCandidates: MatchCandidate[] = [];
    for (const phase of PHASES) {
      const rawMin = Math.max(1, Math.floor(previousLength * phase.minPct));
      const rawMax = Math.max(rawMin, Math.floor(previousLength * phase.maxPct));
      const rangeMin = Math.max(EXACT_MIN_WORDS, rawMin);
      const rangeMax = Math.min(rawMax, previousLength, currentLength);
      debugLines.push(`SIM_PHASE | name=${phase.name} | range=${rangeMin}-${rangeMax}`);
      if (rangeMin > rangeMax) {
        continue;
      }
      for (let n = rangeMax; n >= rangeMin; n -= 1) {
        const previousStart = previousLength - n;
        const tail = previousWords.slice(previousStart);
        for (let currentStart = 0; currentStart <= currentLength - n; currentStart += 1) {
          const currentSegment = currentWords.slice(currentStart, currentStart + n);
          const similarity = sequenceSimilarity(tail, currentSegment);
          if (similarity < SIMILARITY_RAW_THRESHOLD) {
            continue;
          }
          const context = contextBeforeSimilarity(previousWords, currentWords, previousStart, currentStart);
          const overlapRatio = n / Math.max(1, previousLength);
          const combined = similarity * 0.7 + context * 0.2 + overlapRatio * 0.1 + phase.weight * 0.02;
          similarityCandidates.push({
            mode: "similarity",
            phase: phase.name,
            previousStart,
            currentStart,
            windowSize: n,
            overlapRatio,
            similarity,
            context,
            combined
          });
        }
      }
    }

    const bestSimilarity = chooseBestCandidate(similarityCandidates);
    if (bestSimilarity && bestSimilarity.combined >= SIMILARITY_MIN_THRESHOLD) {
      const removeWords = bestSimilarity.windowSize;
      const trimmed = removeLastWordsFromTranscript(input.currentTranscript, removeWords);
      const replacement = toTextFromCurrentStart(currentWordStream, bestSimilarity.currentStart);
      const nextTranscript = appendChunkToTranscript(trimmed, replacement);
      const appended = normalizeWhitespace(nextTranscript) !== normalizeWhitespace(input.currentTranscript);
      debugLines.push(
        `MATCH | mode=similarity | phase=${bestSimilarity.phase} | prevStart=${bestSimilarity.previousStart} | currStart=${bestSimilarity.currentStart} | n=${bestSimilarity.windowSize} | sim=${bestSimilarity.similarity.toFixed(3)} | context=${bestSimilarity.context.toFixed(3)} | combined=${bestSimilarity.combined.toFixed(3)}`
      );
      debugLines.push(`REPLACE | removedTailWords=${removeWords}`);
      debugLines.push(`RESULT | action=${appended ? "REPLACE_OVERLAP_WITH_CURRENT_FROM_SIMILARITY" : "SKIP_EMPTY_REPLACE"}`);
      return {
        transcript: nextTranscript,
        lastChunk: raw,
        appended,
        debugLines
      };
    }

    if (bestSimilarity) {
      debugLines.push(`MATCH | mode=similarity | rejected_bestCombined=${bestSimilarity.combined.toFixed(3)} < ${SIMILARITY_MIN_THRESHOLD.toFixed(3)}`);
    } else {
      debugLines.push("MATCH | mode=similarity | rejected=no-candidate");
    }

    return {
      transcript: appendChunkToTranscript(input.currentTranscript, raw),
      lastChunk: raw,
      appended: true,
      debugLines: [...debugLines, `RESULT | action=APPEND_FULL_CURRENT | rawChunk="${raw.slice(0, 180)}"`]
    };
  }
};
