import type { WhisperProcessingInput, WhisperProcessingMethod } from "../types.js";
function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isJunkWhisperText(text: string): boolean {
  const normalized = normalizeWhitespace(text);
  if (normalized.length === 0) {
    return true;
  }
  const lower = normalized.toLowerCase();
  const cueOnly = lower.replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (
    /^(music|upbeat|light music|soft music|outro music|intro music|music playing|silence|blank audio|blank_audio|inaudible|applause|laughter)+$/.test(
      cueOnly
    )
  ) {
    return true;
  }
  return (
    lower === "[blank_audio]" ||
    lower === "[silence]" ||
    lower === "(silence)" ||
    lower === "(music)" ||
    lower === "(light music)" ||
    lower === "[music]" ||
    lower === "(upbeat music)" ||
    lower === "[upbeat music]" ||
    lower === "(inaudible)" ||
    lower === "(applause)" ||
    lower === "(laughter)"
  );
}

function stripWhisperCueAnnotations(text: string): string {
  let cleaned = text;
  cleaned = cleaned.replace(/\[[^\]]+\]|\([^)]+\)/g, " ");
  cleaned = cleaned.replace(
    /\b(music|upbeat music|light music|soft music|outro music|intro music|music playing|silence|blank_audio|inaudible|applause|laughter)\b/gi,
    " "
  );
  return normalizeWhitespace(cleaned);
}

function appendChunkToTranscript(baseText: string, chunkText: string): string {
  const base = normalizeWhitespace(baseText);
  const chunk = normalizeWhitespace(chunkText);
  if (!chunk) {
    return base;
  }
  return base.length > 0 ? `${base} ${chunk}` : chunk;
}

function cleanWhisperChunk(rawChunk: string): string {
  const lines = rawChunk.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const timestampRegex = /^\s*\[([0-9:.]+)\s*-->\s*([0-9:.]+)\]\s*(.*)$/;
  const kept: string[] = [];
  for (const line of lines) {
    const tsMatch = line.match(timestampRegex);
    const candidate = tsMatch ? tsMatch[3] ?? "" : line;
    const text = normalizeWhitespace(candidate);
    if (!text) {
      continue;
    }
    kept.push(text);
  }
  return normalizeWhitespace(kept.join(" "));
}

function normalizeForSimilarity(value: string): string {
  const lower = value.toLowerCase();
  const noPunctuation = lower.replace(/[^a-z0-9\s]/g, " ");
  return normalizeWhitespace(noPunctuation);
}

function splitChunkSentences(value: string): string[] {
  const normalizedLineBreaks = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const hasSeparators = /[.!?\n]/.test(normalizedLineBreaks);
  if (!hasSeparators) {
    const single = normalizeWhitespace(normalizedLineBreaks);
    return single ? [single] : [];
  }

  const parts = normalizedLineBreaks
    .split(/[.!?\n]+/)
    .map((part) => normalizeWhitespace(part))
    .filter((part) => part.length > 0);
  if (parts.length > 0) {
    return parts;
  }

  const fallback = normalizeWhitespace(normalizedLineBreaks);
  if (!fallback) {
    return [];
  }
  return [fallback];
}

function toWordArray(value: string): string[] {
  const normalized = normalizeForSimilarity(value);
  if (!normalized) {
    return [];
  }
  return normalized.split(" ").filter((word) => word.length > 0);
}

interface WordComparisonTrace {
  n: number;
  oldTail: string;
  newHead: string;
  match: boolean;
  score: number;
  lcsRatio: number;
  tokenDice: number;
  bigramDice: number;
  editScore: number;
  reason: string;
}

interface WordOverlapTraceResult {
  overlapWords: number;
  traces: WordComparisonTrace[];
}

function levenshteinDistance(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  if (left.length === 0) {
    return right.length;
  }
  if (right.length === 0) {
    return left.length;
  }
  const prev = new Array<number>(right.length + 1);
  const curr = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) {
    prev[j] = j;
  }
  for (let i = 1; i <= left.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    for (let j = 0; j <= right.length; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[right.length] ?? right.length;
}

function editSimilarity(left: string, right: string): number {
  const maxLen = Math.max(left.length, right.length);
  if (maxLen === 0) {
    return 1;
  }
  const dist = levenshteinDistance(left, right);
  return 1 - dist / maxLen;
}

interface WordSequenceSimilarityResult {
  similar: boolean;
  score: number;
  lcsRatio: number;
  tokenDice: number;
  bigramDice: number;
  editScore: number;
  reason: string;
}

function multisetDiceSimilarity(left: string[], right: string[]): number {
  if (left.length === 0 && right.length === 0) {
    return 1;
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
    const rightCount = rightCounts.get(token) ?? 0;
    intersection += Math.min(leftCount, rightCount);
  }
  return (2 * intersection) / (left.length + right.length);
}

function toWordBigrams(words: string[]): string[] {
  if (words.length < 2) {
    return [];
  }
  const bigrams: string[] = [];
  for (let index = 0; index < words.length - 1; index += 1) {
    bigrams.push(`${words[index]} ${words[index + 1]}`);
  }
  return bigrams;
}

function longestCommonSubsequenceLength(left: string[], right: string[]): number {
  const m = left.length;
  const n = right.length;
  if (m === 0 || n === 0) {
    return 0;
  }
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i += 1) {
    const row = dp[i];
    const prevRow = dp[i - 1];
    if (!row || !prevRow) {
      continue;
    }
    for (let j = 1; j <= n; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        row[j] = (prevRow[j - 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(prevRow[j] ?? 0, row[j - 1] ?? 0);
      }
    }
  }
  return dp[m]?.[n] ?? 0;
}

function overlapThresholdForWordCount(n: number): number {
  if (n <= 4) {
    return 0.62;
  }
  if (n <= 7) {
    return 0.66;
  }
  return 0.7;
}

interface SlidingWindowSimilarityResult {
  matched: boolean;
  score: number;
  threshold: number;
  shortLength: number;
  windowLength: number;
  windowStart: number;
  shortText: string;
  windowText: string;
}

function slidingWindowTokenSimilarity(shortWords: string[], longWords: string[]): SlidingWindowSimilarityResult {
  if (shortWords.length < 3 || longWords.length < shortWords.length) {
    return {
      matched: false,
      score: 0,
      threshold: 0.78,
      shortLength: shortWords.length,
      windowLength: shortWords.length,
      windowStart: -1,
      shortText: shortWords.join(" "),
      windowText: ""
    };
  }
  const shortText = shortWords.join(" ");
  const minWindowLength = shortWords.length;
  const maxWindowLength = Math.min(longWords.length, minWindowLength + Math.ceil(minWindowLength * 0.5));
  let bestScore = 0;
  let bestThreshold = 0.75;
  let bestStart = -1;
  let bestWindowLength = minWindowLength;
  let bestWindowText = "";
  let matchedCandidate: { score: number; threshold: number; start: number; windowLength: number; windowText: string } | null =
    null;
  const thresholdForWindowLength = (windowLength: number): number => {
    if (maxWindowLength <= minWindowLength) {
      return 0.75;
    }
    const progress = (windowLength - minWindowLength) / (maxWindowLength - minWindowLength);
    return 0.75 - progress * 0.15;
  };
  for (let windowLength = minWindowLength; windowLength <= maxWindowLength; windowLength += 1) {
    const threshold = thresholdForWindowLength(windowLength);
    for (let start = 0; start <= longWords.length - windowLength; start += 1) {
      const windowWords = longWords.slice(start, start + windowLength);
      const windowText = windowWords.join(" ");
      const editScore = editSimilarity(shortText, windowText);
      const tokenDice = multisetDiceSimilarity(shortWords, windowWords);
      const lcsDenominator = Math.max(shortWords.length, windowWords.length);
      const lcsRatio = lcsDenominator > 0 ? longestCommonSubsequenceLength(shortWords, windowWords) / lcsDenominator : 0;
      const score = editScore * 0.5 + tokenDice * 0.3 + lcsRatio * 0.2;
      if (score > bestScore) {
        bestScore = score;
        bestThreshold = threshold;
        bestStart = start;
        bestWindowLength = windowLength;
        bestWindowText = windowText;
      }
      if (score >= threshold) {
        if (
          matchedCandidate === null ||
          score - threshold > matchedCandidate.score - matchedCandidate.threshold ||
          (score - threshold === matchedCandidate.score - matchedCandidate.threshold && score > matchedCandidate.score)
        ) {
          matchedCandidate = {
            score,
            threshold,
            start,
            windowLength,
            windowText
          };
        }
      }
    }
  }
  const chosen = matchedCandidate ?? {
    score: bestScore,
    threshold: bestThreshold,
    start: bestStart,
    windowLength: bestWindowLength,
    windowText: bestWindowText
  };
  return {
    matched: matchedCandidate !== null,
    score: chosen.score,
    threshold: chosen.threshold,
    shortLength: shortWords.length,
    windowLength: chosen.windowLength,
    windowStart: chosen.start,
    shortText,
    windowText: chosen.windowText
  };
}

function countLeadingMatchingWords(left: string[], right: string[]): number {
  const limit = Math.min(left.length, right.length);
  let count = 0;
  for (let index = 0; index < limit; index += 1) {
    if ((left[index] ?? "") !== (right[index] ?? "")) {
      break;
    }
    count += 1;
  }
  return count;
}

function wordSequencesSimilar(oldTail: string[], newHead: string[]): WordSequenceSimilarityResult {
  const n = Math.min(oldTail.length, newHead.length);
  if (n < 3) {
    return {
      similar: false,
      score: 0,
      lcsRatio: 0,
      tokenDice: 0,
      bigramDice: 0,
      editScore: 0,
      reason: "overlap<3"
    };
  }
  const oldTailText = oldTail.join(" ");
  const newHeadText = newHead.join(" ");
  const lcs = longestCommonSubsequenceLength(oldTail, newHead);
  const lcsRatio = lcs / n;
  const tokenDice = multisetDiceSimilarity(oldTail, newHead);
  const bigramDice = multisetDiceSimilarity(toWordBigrams(oldTail), toWordBigrams(newHead));
  const editScore = editSimilarity(oldTailText, newHeadText);
  const oneContainsOther = oldTailText.includes(newHeadText) || newHeadText.includes(oldTailText);
  const containmentBoost = oneContainsOther ? 0.06 : 0;
  const score = Math.min(1, lcsRatio * 0.45 + tokenDice * 0.35 + bigramDice * 0.2 + containmentBoost);
  const threshold = overlapThresholdForWordCount(n);
  const hasStrongSignal = lcsRatio >= 0.66 || tokenDice >= 0.78 || editScore >= 0.62;
  const similar = score >= threshold && hasStrongSignal;
  return {
    similar,
    score,
    lcsRatio,
    tokenDice,
    bigramDice,
    editScore,
    reason: similar
      ? `score>=${threshold.toFixed(2)}(${score.toFixed(2)}) + strong-signal`
      : !hasStrongSignal
        ? `weak-signal(lcs=${lcsRatio.toFixed(2)},dice=${tokenDice.toFixed(2)},edit=${editScore.toFixed(2)})`
        : `score<${threshold.toFixed(2)}(${score.toFixed(2)})`
  };
}

function findWordTailHeadOverlapWithTrace(
  oldChunk: string,
  currentChunk: string,
  minOverlap = 3,
  maxOverlapCap = 30
): WordOverlapTraceResult {
  const oldWords = toWordArray(oldChunk);
  const newWords = toWordArray(currentChunk);
  const traces: WordComparisonTrace[] = [];
  const maxOverlap = Math.min(oldWords.length, newWords.length, maxOverlapCap);
  for (let n = maxOverlap; n >= minOverlap; n -= 1) {
    const oldTailWords = oldWords.slice(oldWords.length - n);
    const newHeadWords = newWords.slice(0, n);
    const seq = wordSequencesSimilar(oldTailWords, newHeadWords);
    const match = seq.similar;
    traces.push({
      n,
      oldTail: oldTailWords.join(" "),
      newHead: newHeadWords.join(" "),
      match,
      score: seq.score,
      lcsRatio: seq.lcsRatio,
      tokenDice: seq.tokenDice,
      bigramDice: seq.bigramDice,
      editScore: seq.editScore,
      reason: seq.reason
    });
    if (match) {
      return {
        overlapWords: n,
        traces
      };
    }
  }
  return {
    overlapWords: 0,
    traces
  };
}

interface TranscriptWordUnit {
  start: number;
  end: number;
}

function splitTranscriptWordUnits(value: string): TranscriptWordUnit[] {
  const regex = /[a-z0-9]+/gi;
  const units: TranscriptWordUnit[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(value)) !== null) {
    units.push({
      start: match.index,
      end: match.index + match[0].length
    });
  }
  return units;
}

function removeLastWordsFromTranscript(finalTranscript: string, count: number): string {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount <= 0) {
    return normalizeWhitespace(finalTranscript);
  }
  const words = splitTranscriptWordUnits(finalTranscript);
  if (words.length === 0) {
    return "";
  }
  if (safeCount >= words.length) {
    return "";
  }
  const cutoffIndex = words[words.length - safeCount]?.start ?? 0;
  return normalizeWhitespace(finalTranscript.slice(0, cutoffIndex));
}

export interface WhisperFormattingResult {
  transcript: string;
  lastChunk: string;
  appended: boolean;
  debugLines: string[];
}

export function applyWhisperSentenceOverlapStabilizer(
  currentTranscript: string,
  lastChunk: string,
  rawChunk: string
): WhisperFormattingResult {
  const debugLines: string[] = [];
  const compactRaw = normalizeWhitespace(rawChunk);
  const rawPreview = compactRaw.length > 180 ? `${compactRaw.slice(0, 180)}...` : compactRaw;
  const cleanedChunk = cleanWhisperChunk(rawChunk);
  const cleanedPreview = cleanedChunk.length > 180 ? `${cleanedChunk.slice(0, 180)}...` : cleanedChunk;
  debugLines.push(`OUTPUT | raw="${rawPreview}" | cleaned="${cleanedPreview}"`);

  if (!cleanedChunk) {
    debugLines.push("RESULT | action=SKIP | reason=empty-or-nonspeech");
    return {
      transcript: normalizeWhitespace(currentTranscript),
      lastChunk,
      appended: false,
      debugLines
    };
  }

  const currentSentences = splitChunkSentences(cleanedChunk);
  const currentWords = toWordArray(cleanedChunk);
  debugLines.push(`COUNTS | currentSentenceCount=${currentSentences.length} | currentWordCount=${currentWords.length}`);
  if (currentSentences.length === 0) {
    debugLines.push("RESULT | action=SKIP | reason=no-sentences");
    return {
      transcript: normalizeWhitespace(currentTranscript),
      lastChunk,
      appended: false,
      debugLines
    };
  }

  const normalizedLastChunk = normalizeWhitespace(lastChunk);
  const oldWords = toWordArray(normalizedLastChunk);
  debugLines.push(`COUNTS | lastSentenceCount=${splitChunkSentences(normalizedLastChunk).length} | lastWordCount=${oldWords.length}`);
  if (!normalizedLastChunk) {
    debugLines.push("COMPARE | none | reason=initial-chunk-no-lastChunk");
    debugLines.push(`RESULT | action=APPEND_FULL_CURRENT | appendedSentenceCount=${currentSentences.length} | reason=initial-chunk`);
    return {
      transcript: appendChunkToTranscript(currentTranscript, cleanedChunk),
      lastChunk: cleanedChunk,
      appended: true,
      debugLines
    };
  }

  const shorterWords = oldWords.length <= currentWords.length ? oldWords : currentWords;
  const longerWords = oldWords.length <= currentWords.length ? currentWords : oldWords;
  const slidingSimilarity = slidingWindowTokenSimilarity(shorterWords, longerWords);
  if (slidingSimilarity.matched) {
    const trimmedTranscript = removeLastWordsFromTranscript(currentTranscript, oldWords.length);
    debugLines.push(
      `CHUNK_SIMILARITY_SLIDING | matched=true | score=${slidingSimilarity.score.toFixed(2)} | threshold=${slidingSimilarity.threshold.toFixed(2)} | shortLen=${slidingSimilarity.shortLength} | windowLen=${slidingSimilarity.windowLength} | windowStart=${slidingSimilarity.windowStart} | short="${slidingSimilarity.shortText}" | window="${slidingSimilarity.windowText}"`
    );
    debugLines.push(
      `RESULT | action=REPLACE_WHOLE_LAST_CHUNK | removedTailWordCount=${oldWords.length} | appendedSentenceCount=${currentSentences.length} | appendedWordCount=${currentWords.length}`
    );
    return {
      transcript: appendChunkToTranscript(trimmedTranscript, cleanedChunk),
      lastChunk: cleanedChunk,
      appended: true,
      debugLines
    };
  }

  const leadingWordMatches = countLeadingMatchingWords(oldWords, currentWords);
  const minChunkWordCount = Math.min(oldWords.length, currentWords.length);
  const shouldReplaceWholeLastChunk =
    oldWords.length >= 3 &&
    currentWords.length >= 3 &&
    minChunkWordCount >= 3 &&
    leadingWordMatches >= Math.max(3, minChunkWordCount - 1);
  if (shouldReplaceWholeLastChunk) {
    const trimmedTranscript = removeLastWordsFromTranscript(currentTranscript, oldWords.length);
    debugLines.push(
      `CHUNK_SIMILARITY | replaceWholeLastChunk=true | leadingWordMatches=${leadingWordMatches} | lastWordCount=${oldWords.length} | currentWordCount=${currentWords.length}`
    );
    debugLines.push(
      `RESULT | action=REPLACE_WHOLE_LAST_CHUNK | removedTailWordCount=${oldWords.length} | appendedSentenceCount=${currentSentences.length} | appendedWordCount=${currentWords.length}`
    );
    return {
      transcript: appendChunkToTranscript(trimmedTranscript, cleanedChunk),
      lastChunk: cleanedChunk,
      appended: true,
      debugLines
    };
  }

  const overlapTrace = findWordTailHeadOverlapWithTrace(normalizedLastChunk, cleanedChunk, 3, 30);
  const overlapWords = overlapTrace.overlapWords;
  if (overlapTrace.traces.length === 0) {
    debugLines.push("COMPARE | none | reason=insufficient-words-for-minOverlap(3)");
  } else {
    for (const trace of overlapTrace.traces) {
      debugLines.push(
        `COMPARE | nWords=${trace.n} | match=${trace.match ? "true" : "false"} | score=${trace.score.toFixed(2)} | lcs=${trace.lcsRatio.toFixed(2)} | tokenDice=${trace.tokenDice.toFixed(2)} | bigramDice=${trace.bigramDice.toFixed(2)} | edit=${trace.editScore.toFixed(2)} | oldTail="${trace.oldTail}" | newHead="${trace.newHead}" | reason=${trace.reason}`
      );
    }
  }

  const tinyCurrentAgainstLongPrevious = currentWords.length < 4 && oldWords.length > 6;
  const currentShorterThanOverlap = currentWords.length < overlapWords;
  const replaceAllowed = overlapWords >= 3 && !tinyCurrentAgainstLongPrevious && !currentShorterThanOverlap;

  if (replaceAllowed) {
    const trimmedTranscript = removeLastWordsFromTranscript(currentTranscript, overlapWords);
    const oldTailWords = oldWords.slice(Math.max(0, oldWords.length - overlapWords));
    const newHeadWords = currentWords.slice(0, overlapWords);
    debugLines.push(`OVERLAP | wordCount=${overlapWords} | minOverlap=3`);
    debugLines.push(`REMOVE_OLD_TAIL_WORDS | count=${overlapWords} | removed="${oldTailWords.join(" ")}"`);
    debugLines.push(`KEEP_NEW_HEAD_WORDS | count=${overlapWords} | kept="${newHeadWords.join(" ")}"`);
    debugLines.push(
      `RESULT | action=REPLACE_TAIL_APPEND_FULL_CURRENT | removedTailWordCount=${overlapWords} | appendedSentenceCount=${currentSentences.length} | appendedWordCount=${currentWords.length}`
    );
    return {
      transcript: appendChunkToTranscript(trimmedTranscript, cleanedChunk),
      lastChunk: cleanedChunk,
      appended: true,
      debugLines
    };
  }

  if (overlapWords >= 3 && tinyCurrentAgainstLongPrevious) {
    debugLines.push(
      `OVERLAP | wordCount=${overlapWords} | reason=blocked-by-safety(currentWordCount<4 && lastWordCount>6) | currentWordCount=${currentWords.length} | lastWordCount=${oldWords.length}`
    );
  } else if (overlapWords >= 3 && currentShorterThanOverlap) {
    debugLines.push(
      `OVERLAP | wordCount=${overlapWords} | reason=blocked-by-safety(currentWordCount<overlapWords) | currentWordCount=${currentWords.length}`
    );
  } else {
    debugLines.push("OVERLAP | wordCount=0 | reason=no-min-3-word-tail-head-match");
  }

  if (currentWords.length < 3) {
    debugLines.push(`RESULT | action=SKIP | reason=tiny-fragment-under-3-words | currentWordCount=${currentWords.length}`);
    return {
      transcript: normalizeWhitespace(currentTranscript),
      lastChunk: cleanedChunk,
      appended: false,
      debugLines
    };
  }

  debugLines.push(
    `RESULT | action=APPEND_FULL_CURRENT | appendedSentenceCount=${currentSentences.length} | appendedWordCount=${currentWords.length} | reason=no-replace`
  );

  return {
    transcript: appendChunkToTranscript(currentTranscript, cleanedChunk),
    lastChunk: cleanedChunk,
    appended: true,
    debugLines
  };
}
export const MAIN_OVERLAP_STABILIZER_METHOD_ID = "main_overlap_stabilizer";

export const mainOverlapStabilizerMethod: WhisperProcessingMethod = {
  id: MAIN_OVERLAP_STABILIZER_METHOD_ID,
  label: "Overlap Stabilizer (Low Chunk)",
  process: (input: WhisperProcessingInput) => {
    const result = applyWhisperSentenceOverlapStabilizer(input.currentTranscript, input.lastChunk, input.rawChunk);
    return {
      transcript: result.transcript,
      lastChunk: result.lastChunk,
      appended: result.appended,
      debugLines: result.debugLines
    };
  }
};
