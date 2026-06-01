import { app, BrowserWindow, Menu, Tray, clipboard, dialog, globalShortcut, ipcMain, nativeImage, screen, shell } from "electron";
import type { MenuItemConstructorOptions } from "electron";
import { execFile as execFileCallback } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { promisify } from "node:util";

import { WhisperRuntime } from "../electron/whisperRuntime.js";
import { WhisperProcessingManager, WHISPER_PROCESSING_METHOD_OPTIONS } from "../processing/whisperProcessingManager.js";
import { OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID } from "../processing/methods/mainOverlapStabilizerHighChunk.js";
import type { WhisperCaptureDevice } from "../shared/overlayWhisperTypes.js";

const execFile = promisify(execFileCallback);

type OverlayMode = "idle" | "listening" | "processing" | "error";
type OverlayViewMode = "full" | "mini";
type AudioSourceMode = "global-input" | "global-output" | "exact";
type ModelMode = "fast" | "balanced" | "accurate" | "low-ram";

interface AppSettings {
  hotkey: string;
  audioSourceMode: AudioSourceMode;
  captureId: number;
  modelMode: ModelMode;
  modelId: string;
  keepOverlayVisible: boolean;
  autoTypeOutput: boolean;
  removeExpressions: boolean;
  uiFontSize: number;
  devMode: boolean;
  overlayViewMode: OverlayViewMode;
  overlayFullWidth: number;
  overlayFullHeight: number;
  overlayX: number | null;
  overlayY: number | null;
  settingsWindowWidth: number;
  settingsWindowHeight: number;
  settingsWindowX: number | null;
  settingsWindowY: number | null;
  whisperStepMs: number;
  whisperLengthMs: number;
  whisperKeepMs: number;
  whisperThreads: number;
  whisperMaxTokens: number;
  whisperBeamSize: number;
  whisperVadThreshold: number;
  whisperFreqThreshold: number;
  processingMethodId: string;
  whisperPresetId: string;
  whisperCustomPresets: WhisperCustomPreset[];
}

interface WhisperPresetValues {
  whisperStepMs: number;
  whisperLengthMs: number;
  whisperKeepMs: number;
  whisperThreads: number;
  whisperMaxTokens: number;
  whisperBeamSize: number;
  whisperVadThreshold: number;
  whisperFreqThreshold: number;
}

interface WhisperCustomPreset {
  id: string;
  name: string;
  values: WhisperPresetValues;
}

interface WhisperPresetOption {
  id: string;
  name: string;
  builtIn: boolean;
  values: WhisperPresetValues;
}

interface ModelOption {
  id: string;
  label: string;
  description: string;
  modelId: string;
}

interface DevModelOption {
  id: string;
  label: string;
  fileName: string;
}

interface OverlayUiState {
  mode: OverlayMode;
  message: string;
  partialText: string;
}

const MODEL_MODE_OPTIONS: ModelOption[] = [
  { id: "fast", label: "Speed", description: "Lowest latency.", modelId: "whisper-tiny-en" },
  { id: "balanced", label: "Balanced", description: "Good speed and quality.", modelId: "whisper-small-en" },
  { id: "accurate", label: "Accuracy", description: "Best quality, higher RAM.", modelId: "whisper-medium-en" }
];

const DEV_MODEL_OPTIONS: DevModelOption[] = [
  { id: "whisper-tiny-en", label: "Tiny (EN)", fileName: "ggml-tiny.en.bin" },
  { id: "whisper-base-en", label: "Base (EN)", fileName: "ggml-base.en.bin" },
  { id: "whisper-small-en", label: "Small (EN)", fileName: "ggml-small.en.bin" },
  { id: "whisper-medium-en", label: "Medium (EN)", fileName: "ggml-medium.en.bin" },
  { id: "whisper-tiny", label: "Tiny (Multi)", fileName: "ggml-tiny.bin" },
  { id: "whisper-base", label: "Base (Multi)", fileName: "ggml-base.bin" },
  { id: "whisper-small", label: "Small (Multi)", fileName: "ggml-small.bin" },
  { id: "whisper-medium", label: "Medium (Multi)", fileName: "ggml-medium.bin" }
];

const COMMON_AUDIO_SOURCES = [
  { id: "global-input", label: "Global Input (Microphone)" },
  { id: "global-output", label: "Global Output (System Audio)" }
];

const DEFAULT_WHISPER_STEP_MS = 2000;
const DEFAULT_WHISPER_LENGTH_MS = 6000;
const DEFAULT_WHISPER_KEEP_MS = 300;
const DEFAULT_WHISPER_THREADS = 8;
const DEFAULT_WHISPER_MAX_TOKENS = 64;
const DEFAULT_WHISPER_BEAM_SIZE = 5;
const DEFAULT_WHISPER_VAD_THRESHOLD = 0.6;
const DEFAULT_WHISPER_FREQ_THRESHOLD = 100;
const HIGH_CHUNK_PROCESSING_METHOD_ID = OVERLAP_STABILIZER_HIGH_CHUNK_METHOD_ID;
const DEFAULT_PROCESSING_METHOD_ID = HIGH_CHUNK_PROCESSING_METHOD_ID;
const DEFAULT_MODEL_MODE: ModelMode = "balanced";
const DEFAULT_MODEL_ID = "whisper-small-en";

const WHISPER_PRESET_DEFAULT = "preset_high_chunk";

const BUILTIN_WHISPER_PRESETS: WhisperPresetOption[] = [
  {
    id: WHISPER_PRESET_DEFAULT,
    name: "High Chunk (Stability)",
    builtIn: true,
    values: {
      whisperStepMs: 2600,
      whisperLengthMs: 8400,
      whisperKeepMs: 350,
      whisperThreads: 8,
      whisperMaxTokens: 96,
      whisperBeamSize: 5,
      whisperVadThreshold: 0.6,
      whisperFreqThreshold: 100
    }
  }
];

const DEFAULT_SETTINGS: AppSettings = {
  hotkey: "Control+Shift+Space",
  audioSourceMode: "global-input",
  captureId: -1,
  modelMode: DEFAULT_MODEL_MODE,
  modelId: DEFAULT_MODEL_ID,
  keepOverlayVisible: true,
  autoTypeOutput: true,
  removeExpressions: true,
  uiFontSize: 14,
  devMode: false,
  overlayViewMode: "mini",
  overlayFullWidth: 520,
  overlayFullHeight: 230,
  overlayX: null,
  overlayY: null,
  settingsWindowWidth: 560,
  settingsWindowHeight: 690,
  settingsWindowX: null,
  settingsWindowY: null,
  whisperStepMs: DEFAULT_WHISPER_STEP_MS,
  whisperLengthMs: DEFAULT_WHISPER_LENGTH_MS,
  whisperKeepMs: DEFAULT_WHISPER_KEEP_MS,
  whisperThreads: DEFAULT_WHISPER_THREADS,
  whisperMaxTokens: DEFAULT_WHISPER_MAX_TOKENS,
  whisperBeamSize: DEFAULT_WHISPER_BEAM_SIZE,
  whisperVadThreshold: DEFAULT_WHISPER_VAD_THRESHOLD,
  whisperFreqThreshold: DEFAULT_WHISPER_FREQ_THRESHOLD,
  processingMethodId: DEFAULT_PROCESSING_METHOD_ID,
  whisperPresetId: WHISPER_PRESET_DEFAULT,
  whisperCustomPresets: []
};
const MINI_OVERLAY_SIZE = { width: 190, height: 54 };
const FULL_OVERLAY_MIN_HEIGHT = 220;
const LOGS_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const LOGS_MAX_FIELD_CHARS = 4000;
const PROCESSING_LOGS_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const APP_RUNTIME_ROOT_NAME = "Zenoa";

let tray: import("electron").Tray | null = null;
let overlayWindow: import("electron").BrowserWindow | null = null;
let settingsWindow: import("electron").BrowserWindow | null = null;
let whisperRuntime: WhisperRuntime | null = null;
let whisperPollInterval: NodeJS.Timeout | null = null;
let settingsWriteTimer: NodeJS.Timeout | null = null;
let registeredHotkey = "";
let settings: AppSettings = { ...DEFAULT_SETTINGS };
let transcript = "";
let isListening = false;
let latestOverlayText = "";
let overlayViewMode: OverlayViewMode = "mini";
let overlayFullSize = { width: 520, height: 230 };
let overlayState: OverlayUiState = {
  mode: "idle",
  message: "Ready.",
  partialText: ""
};
let activeDictationSessionId = "";
let activeDictationLogFilePath = "";
let activeMethodLogFilePaths = new Map<string, string>();
let whisperProcessingManager = new WhisperProcessingManager(DEFAULT_PROCESSING_METHOD_ID);
let realtimeTypedTranscript = "";
let realtimeTypingInFlight = false;
let realtimeValuePatternMode = false;
let realtimeValuePatternBaseText: string | null = null;

function getPreferredRuntimeRootPath(): string {
  return path.join(app.getPath("appData"), APP_RUNTIME_ROOT_NAME);
}

function ensureLocalRuntimePaths(): void {
  const runtimeRoot = getPreferredRuntimeRootPath();
  const userDataDir = path.join(runtimeRoot, "user-data");
  const sessionDataDir = path.join(runtimeRoot, "session-data");
  const cacheDir = path.join(runtimeRoot, "cache");
  const gpuCacheDir = path.join(cacheDir, "gpu");
  const tempDir = path.join(runtimeRoot, "tmp");
  const logsDir = path.join(runtimeRoot, "logs");
  const outputDir = path.join(runtimeRoot, "output");
  const modelsDir = path.join(runtimeRoot, "models");
  fs.mkdirSync(runtimeRoot, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(sessionDataDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(gpuCacheDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });
  fs.mkdirSync(modelsDir, { recursive: true });
  app.setPath("userData", userDataDir);
  app.setPath("sessionData", sessionDataDir);
  app.setPath("cache", cacheDir);
  app.commandLine.appendSwitch("disk-cache-dir", cacheDir);
  app.commandLine.appendSwitch("gpu-shader-disk-cache-dir", gpuCacheDir);
}

function getRuntimeRootPath(): string {
  return path.dirname(app.getPath("userData"));
}

function getUiPath(fileName: string): string {
  return path.join(app.getAppPath(), "src", "zenoa", fileName);
}

function getAppIconPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath, "zenoa.ico"),
    path.join(app.getAppPath(), "src", "zenoa", "zenoa.ico"),
    path.join(app.getAppPath(), "src", "zenoa", "tray-icon.png")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getUserWhisperModelsDir(): string {
  return path.join(getRuntimeRootPath(), "models");
}

function getBundledWhisperModelsDir(): string {
  const appPath = app.getAppPath();
  if (appPath.toLowerCase().endsWith(".asar")) {
    return path.join(path.dirname(appPath), "models");
  }
  return path.join(appPath, "whisper", "models");
}

function getWhisperModelSearchDirs(): string[] {
  const dirs = [getUserWhisperModelsDir(), getBundledWhisperModelsDir()];
  return Array.from(new Set(dirs.map((item) => path.normalize(item))));
}

function getWhisperModelsDir(): string {
  return getUserWhisperModelsDir();
}

function modelFileExists(fileName: string): boolean {
  return getWhisperModelSearchDirs().some((dirPath) => fs.existsSync(path.join(dirPath, fileName)));
}

function getSettingsPath(): string {
  return path.join(app.getPath("userData"), "settings.json");
}

function getLogsDirPath(): string {
  return path.join(path.dirname(app.getPath("userData")), "logs");
}

function getProcessingLogsDirPath(): string {
  return path.join(getRuntimeRootPath(), "processing-logs");
}

function getOutputDirPath(): string {
  return path.join(getRuntimeRootPath(), "output");
}

function clearDirectoryContents(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    return;
  }
  const entries = fs.readdirSync(dirPath);
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry);
    try {
      fs.rmSync(fullPath, { recursive: true, force: true });
    } catch {
      // no-op
    }
  }
}

function cleanupEphemeralRuntimeData(): void {
  const runtimeRoot = getRuntimeRootPath();
  const cacheDir = path.join(runtimeRoot, "cache");
  const sessionDataDir = app.getPath("sessionData");
  const targets = [cacheDir, sessionDataDir];
  for (const target of targets) {
    const relative = path.relative(runtimeRoot, target);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      continue;
    }
    clearDirectoryContents(target);
  }
}

function cleanupProcessingLogsWhenNotInDevMode(): void {
  if (settings.devMode) {
    return;
  }
  const processingLogsDir = getProcessingLogsDirPath();
  if (!fs.existsSync(processingLogsDir)) {
    return;
  }
  try {
    fs.rmSync(processingLogsDir, { recursive: true, force: true });
  } catch {
    // no-op
  }
}

function appendDailyOutputEntry(finalOutput: string): void {
  try {
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const timestamp = now.toISOString();
    const outputDir = getOutputDirPath();
    fs.mkdirSync(outputDir, { recursive: true });
    const outputFile = path.join(outputDir, `${dayKey}.txt`);
    const singleLineOutput = finalOutput.replace(/\r?\n/g, " ").trim();
    fs.appendFileSync(outputFile, `${timestamp}\t${singleLineOutput}\n`, "utf8");
  } catch {
    // no-op
  }
}

function truncateLogString(value: string): string {
  if (value.length <= LOGS_MAX_FIELD_CHARS) {
    return value;
  }
  const clipped = value.slice(0, LOGS_MAX_FIELD_CHARS);
  const hidden = value.length - LOGS_MAX_FIELD_CHARS;
  return `${clipped}...[truncated:${hidden}]`;
}

function sanitizeForLog(value: unknown): unknown {
  if (typeof value === "string") {
    return truncateLogString(value);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 200).map((item) => sanitizeForLog(item));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = sanitizeForLog(entry);
    }
    return out;
  }
  return value;
}

function summarizeTranscriptDelta(before: string, after: string): string {
  if (before === after) {
    return "unchanged";
  }
  if (!before && after) {
    return "created_initial_transcript";
  }
  if (after.startsWith(before)) {
    return "appended_new_text";
  }
  if (before.startsWith(after)) {
    return "trimmed_or_replaced_tail";
  }
  return "recomputed_with_overlap_stabilization";
}

function enforceLogsSizeLimit(): void {
  const logsDir = getLogsDirPath();
  if (!fs.existsSync(logsDir)) {
    return;
  }
  const files = fs
    .readdirSync(logsDir)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => {
      const fullPath = path.join(logsDir, name);
      const stat = fs.statSync(fullPath);
      return { fullPath, size: stat.size, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
  let totalBytes = files.reduce((sum, item) => sum + item.size, 0);
  for (const item of files) {
    if (totalBytes <= LOGS_MAX_TOTAL_BYTES) {
      break;
    }
    if (item.fullPath === activeDictationLogFilePath) {
      continue;
    }
    try {
      fs.unlinkSync(item.fullPath);
      totalBytes -= item.size;
    } catch {
      // no-op
    }
  }
}

function collectJsonlFilesRecursively(rootDir: string): Array<{ fullPath: string; size: number; mtimeMs: number }> {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const out: Array<{ fullPath: string; size: number; mtimeMs: number }> = [];
  const visit = (dirPath: string) => {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) {
        continue;
      }
      const stat = fs.statSync(fullPath);
      out.push({
        fullPath,
        size: stat.size,
        mtimeMs: stat.mtimeMs
      });
    }
  };
  visit(rootDir);
  return out;
}

function enforceProcessingLogsSizeLimit(): void {
  const files = collectJsonlFilesRecursively(getProcessingLogsDirPath()).sort((a, b) => a.mtimeMs - b.mtimeMs);
  let totalBytes = files.reduce((sum, item) => sum + item.size, 0);
  for (const item of files) {
    if (totalBytes <= PROCESSING_LOGS_MAX_TOTAL_BYTES) {
      break;
    }
    if (Array.from(activeMethodLogFilePaths.values()).includes(item.fullPath)) {
      continue;
    }
    try {
      fs.unlinkSync(item.fullPath);
      totalBytes -= item.size;
    } catch {
      // no-op
    }
  }
}

function appendDictationLog(event: string, payload: Record<string, unknown> = {}): void {
  if (!activeDictationSessionId || !activeDictationLogFilePath) {
    return;
  }
  try {
    const entry = {
      timestamp: new Date().toISOString(),
      sessionId: activeDictationSessionId,
      event,
      payload: sanitizeForLog(payload)
    };
    fs.appendFileSync(activeDictationLogFilePath, `${JSON.stringify(entry)}\n`, "utf8");
    enforceLogsSizeLimit();
  } catch {
    // no-op
  }
}

function appendProcessingMethodLog(methodId: string, event: string, payload: unknown): void {
  if (!settings.devMode) {
    return;
  }
  const filePath = activeMethodLogFilePaths.get(methodId);
  if (!filePath || !activeDictationSessionId) {
    return;
  }
  try {
    const entry = {
      timestamp: new Date().toISOString(),
      sessionId: activeDictationSessionId,
      methodId,
      event,
      payload: sanitizeForLog(payload)
    };
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
    enforceProcessingLogsSizeLimit();
  } catch {
    // no-op
  }
}

function appendHighChunkReadableLog(lastChunk: string, currentChunk: string, finalOutput: string): void {
  if (!settings.devMode) {
    return;
  }
  const filePath = activeMethodLogFilePaths.get(HIGH_CHUNK_PROCESSING_METHOD_ID);
  if (!filePath || !activeDictationSessionId) {
    return;
  }
  try {
    const readablePath = filePath.replace(/\.jsonl$/i, "-readable.log");
    const toSingleLine = (value: string): string => {
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        return "(empty)";
      }
      return trimmed.replace(/\r?\n/g, "\\n");
    };
    const block = [
      "ENTRY_START",
      `TIMESTAMP=${new Date().toISOString()}`,
      `LAST_CHUNK=${toSingleLine(lastChunk)}`,
      `CURRENT_CHUNK=${toSingleLine(currentChunk)}`,
      `FINAL_OUTPUT=${toSingleLine(finalOutput)}`,
      "ENTRY_END",
      ""
    ].join("\n");
    fs.appendFileSync(readablePath, block, "utf8");
  } catch {
    // no-op
  }
}

function beginDictationLogSession(): void {
  const now = new Date().toISOString().replace(/[:.]/g, "-");
  const suffix = Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(6, "0");
  activeDictationSessionId = `${now}-${suffix}`;
  const logsDir = getLogsDirPath();
  fs.mkdirSync(logsDir, { recursive: true });
  activeDictationLogFilePath = path.join(logsDir, `dictation-${activeDictationSessionId}.jsonl`);
  appendDictationLog("session_started", {
    appSettings: {
      modelMode: settings.modelMode,
      modelId: settings.modelId,
      removeExpressions: settings.removeExpressions,
      autoTypeOutput: settings.autoTypeOutput,
      audioSourceMode: settings.audioSourceMode,
      processingMethodId: settings.processingMethodId,
      whisperPresetId: settings.whisperPresetId
    }
  });

  activeMethodLogFilePaths = new Map<string, string>();
  if (settings.devMode) {
    const processingRoot = getProcessingLogsDirPath();
    fs.mkdirSync(processingRoot, { recursive: true });
    for (const methodId of whisperProcessingManager.getMethodIds()) {
      const methodDir = path.join(processingRoot, methodId);
      fs.mkdirSync(methodDir, { recursive: true });
      const methodLogPath = path.join(methodDir, `session-${activeDictationSessionId}.jsonl`);
      activeMethodLogFilePaths.set(methodId, methodLogPath);
      appendProcessingMethodLog(methodId, "session_started", {
        methodState: whisperProcessingManager.getState(methodId)
      });
    }
  }
}

function endDictationLogSession(reason: string): void {
  for (const methodId of whisperProcessingManager.getMethodIds()) {
    appendProcessingMethodLog(methodId, "session_ended", { reason });
  }
  appendDictationLog("session_ended", { reason });
  activeDictationSessionId = "";
  activeDictationLogFilePath = "";
  activeMethodLogFilePaths = new Map<string, string>();
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampInteger(input: unknown, fallback: number, min: number, max: number): number {
  if (typeof input !== "number" || !Number.isFinite(input)) {
    return fallback;
  }
  return clampNumber(Math.round(input), min, max);
}

function clampDecimal(input: unknown, fallback: number, min: number, max: number, digits = 2): number {
  if (typeof input !== "number" || !Number.isFinite(input)) {
    return fallback;
  }
  const clamped = clampNumber(input, min, max);
  return Number(clamped.toFixed(digits));
}

function normalizeWhisperDevSettings(
  input: Partial<AppSettings> | AppSettings,
  fallbackSource: Pick<
    AppSettings,
    | "whisperStepMs"
    | "whisperLengthMs"
    | "whisperKeepMs"
    | "whisperThreads"
    | "whisperMaxTokens"
    | "whisperBeamSize"
    | "whisperVadThreshold"
    | "whisperFreqThreshold"
  > = DEFAULT_SETTINGS
): {
  whisperStepMs: number;
  whisperLengthMs: number;
  whisperKeepMs: number;
  whisperThreads: number;
  whisperMaxTokens: number;
  whisperBeamSize: number;
  whisperVadThreshold: number;
  whisperFreqThreshold: number;
} {
  const whisperStepMs = clampInteger(input.whisperStepMs, fallbackSource.whisperStepMs, 200, 10000);
  const whisperLengthMs = clampInteger(input.whisperLengthMs, fallbackSource.whisperLengthMs, 500, 20000);
  const whisperKeepMsRaw = clampInteger(input.whisperKeepMs, fallbackSource.whisperKeepMs, 0, 10000);
  const whisperKeepMs = Math.min(whisperKeepMsRaw, whisperLengthMs);
  const whisperThreads = clampInteger(input.whisperThreads, fallbackSource.whisperThreads, 1, 32);
  const whisperMaxTokens = clampInteger(input.whisperMaxTokens, fallbackSource.whisperMaxTokens, 1, 512);
  const whisperBeamSize = clampInteger(input.whisperBeamSize, fallbackSource.whisperBeamSize, 1, 10);
  const whisperVadThreshold = clampDecimal(input.whisperVadThreshold, fallbackSource.whisperVadThreshold, 0, 1, 2);
  const whisperFreqThreshold = clampDecimal(input.whisperFreqThreshold, fallbackSource.whisperFreqThreshold, 0, 1000, 2);
  return {
    whisperStepMs,
    whisperLengthMs,
    whisperKeepMs,
    whisperThreads,
    whisperMaxTokens,
    whisperBeamSize,
    whisperVadThreshold,
    whisperFreqThreshold
  };
}

function normalizeProcessingMethodId(input: unknown): string {
  const raw = typeof input === "string" ? input : "";
  const allowed = new Set(WHISPER_PROCESSING_METHOD_OPTIONS.map((item) => item.id));
  if (allowed.has(raw)) {
    return raw;
  }
  return DEFAULT_PROCESSING_METHOD_ID;
}

function toWhisperPresetValues(values: Partial<WhisperPresetValues> | undefined, fallback: WhisperPresetValues): WhisperPresetValues {
  return normalizeWhisperDevSettings(
    {
      whisperStepMs: values?.whisperStepMs,
      whisperLengthMs: values?.whisperLengthMs,
      whisperKeepMs: values?.whisperKeepMs,
      whisperThreads: values?.whisperThreads,
      whisperMaxTokens: values?.whisperMaxTokens,
      whisperBeamSize: values?.whisperBeamSize,
      whisperVadThreshold: values?.whisperVadThreshold,
      whisperFreqThreshold: values?.whisperFreqThreshold
    },
    fallback
  );
}

function normalizeWhisperCustomPresets(input: unknown): WhisperCustomPreset[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const output: WhisperCustomPreset[] = [];
  for (const entry of input) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const candidate = entry as Partial<WhisperCustomPreset>;
    const id = typeof candidate.id === "string" && candidate.id.trim().length > 0 ? candidate.id.trim() : "";
    const name = typeof candidate.name === "string" && candidate.name.trim().length > 0 ? candidate.name.trim() : "";
    if (!id || !name || seen.has(id) || BUILTIN_WHISPER_PRESETS.some((item) => item.id === id)) {
      continue;
    }
    const values = toWhisperPresetValues(candidate.values, {
      whisperStepMs: DEFAULT_WHISPER_STEP_MS,
      whisperLengthMs: DEFAULT_WHISPER_LENGTH_MS,
      whisperKeepMs: DEFAULT_WHISPER_KEEP_MS,
      whisperThreads: DEFAULT_WHISPER_THREADS,
      whisperMaxTokens: DEFAULT_WHISPER_MAX_TOKENS,
      whisperBeamSize: DEFAULT_WHISPER_BEAM_SIZE,
      whisperVadThreshold: DEFAULT_WHISPER_VAD_THRESHOLD,
      whisperFreqThreshold: DEFAULT_WHISPER_FREQ_THRESHOLD
    });
    seen.add(id);
    output.push({
      id,
      name,
      values
    });
  }
  return output.slice(0, 48);
}

function getWhisperPresetOptions(_customPresets: WhisperCustomPreset[]): WhisperPresetOption[] {
  return [...BUILTIN_WHISPER_PRESETS];
}

function normalizeWhisperPresetId(input: unknown, customPresets: WhisperCustomPreset[]): string {
  const raw = typeof input === "string" ? input : "";
  const options = getWhisperPresetOptions(customPresets);
  if (options.some((item) => item.id === raw)) {
    return raw;
  }
  return WHISPER_PRESET_DEFAULT;
}

function normalizeModelMode(input: unknown): ModelMode {
  const raw = String(input ?? "").trim().toLowerCase();
  if (raw === "fast" || raw === "balanced" || raw === "accurate" || raw === "low-ram") {
    return raw;
  }
  return DEFAULT_SETTINGS.modelMode;
}

function modelModeToModelId(mode: ModelMode): string {
  const option = MODEL_MODE_OPTIONS.find((item) => item.id === mode);
  return option?.modelId ?? DEFAULT_SETTINGS.modelId;
}

function normalizeAudioSourceMode(input: unknown): AudioSourceMode {
  const raw = String(input ?? "").trim().toLowerCase();
  if (raw === "global-input" || raw === "global-output" || raw === "exact") {
    return raw;
  }
  return DEFAULT_SETTINGS.audioSourceMode;
}

function readSettings(): AppSettings {
  const filePath = getSettingsPath();
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<AppSettings>;
    const modelMode = normalizeModelMode(parsed.modelMode);
    const fallbackModelId = modelModeToModelId(modelMode);
    const overlayViewMode: OverlayViewMode = parsed.overlayViewMode === "full" ? "full" : "mini";
    const overlayFullWidth =
      typeof parsed.overlayFullWidth === "number" ? clampNumber(Math.round(parsed.overlayFullWidth), 420, 3000) : DEFAULT_SETTINGS.overlayFullWidth;
    const overlayFullHeight =
      typeof parsed.overlayFullHeight === "number" ? clampNumber(Math.round(parsed.overlayFullHeight), 170, 2000) : DEFAULT_SETTINGS.overlayFullHeight;
    const settingsWindowWidth =
      typeof parsed.settingsWindowWidth === "number"
        ? clampNumber(Math.round(parsed.settingsWindowWidth), 520, 3000)
        : DEFAULT_SETTINGS.settingsWindowWidth;
    const settingsWindowHeight =
      typeof parsed.settingsWindowHeight === "number"
        ? clampNumber(Math.round(parsed.settingsWindowHeight), 560, 2200)
        : DEFAULT_SETTINGS.settingsWindowHeight;
    const whisperCustomPresets: WhisperCustomPreset[] = [];
    const whisperPresetId = normalizeWhisperPresetId((parsed as { whisperPresetId?: unknown }).whisperPresetId, whisperCustomPresets);
    const whisperDevSettings = normalizeWhisperDevSettings(parsed);
    const processingMethodId = normalizeProcessingMethodId((parsed as { processingMethodId?: unknown }).processingMethodId);
    return {
      hotkey: typeof parsed.hotkey === "string" && parsed.hotkey.trim().length > 0 ? parsed.hotkey : DEFAULT_SETTINGS.hotkey,
      audioSourceMode: normalizeAudioSourceMode(parsed.audioSourceMode),
      captureId: typeof parsed.captureId === "number" ? parsed.captureId : DEFAULT_SETTINGS.captureId,
      modelMode,
      modelId: typeof parsed.modelId === "string" && parsed.modelId.trim().length > 0 ? parsed.modelId : fallbackModelId,
      keepOverlayVisible: parsed.keepOverlayVisible === true,
      autoTypeOutput: parsed.autoTypeOutput === true,
      removeExpressions: parsed.removeExpressions === true,
      uiFontSize:
        typeof parsed.uiFontSize === "number" && parsed.uiFontSize >= 12 && parsed.uiFontSize <= 18
          ? Math.round(parsed.uiFontSize)
          : DEFAULT_SETTINGS.uiFontSize,
      devMode: parsed.devMode === true,
      overlayViewMode,
      overlayFullWidth,
      overlayFullHeight,
      overlayX: typeof parsed.overlayX === "number" ? Math.round(parsed.overlayX) : DEFAULT_SETTINGS.overlayX,
      overlayY: typeof parsed.overlayY === "number" ? Math.round(parsed.overlayY) : DEFAULT_SETTINGS.overlayY,
      settingsWindowWidth,
      settingsWindowHeight,
      settingsWindowX: typeof parsed.settingsWindowX === "number" ? Math.round(parsed.settingsWindowX) : DEFAULT_SETTINGS.settingsWindowX,
      settingsWindowY: typeof parsed.settingsWindowY === "number" ? Math.round(parsed.settingsWindowY) : DEFAULT_SETTINGS.settingsWindowY,
      whisperStepMs: whisperDevSettings.whisperStepMs,
      whisperLengthMs: whisperDevSettings.whisperLengthMs,
      whisperKeepMs: whisperDevSettings.whisperKeepMs,
      whisperThreads: whisperDevSettings.whisperThreads,
      whisperMaxTokens: whisperDevSettings.whisperMaxTokens,
      whisperBeamSize: whisperDevSettings.whisperBeamSize,
      whisperVadThreshold: whisperDevSettings.whisperVadThreshold,
      whisperFreqThreshold: whisperDevSettings.whisperFreqThreshold,
      processingMethodId,
      whisperPresetId,
      whisperCustomPresets
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(): void {
  const filePath = getSettingsPath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(settings, null, 2), "utf8");
  } catch {
    // no-op
  }
}

function scheduleWriteSettings(delayMs = 220): void {
  if (settingsWriteTimer) {
    clearTimeout(settingsWriteTimer);
  }
  settingsWriteTimer = setTimeout(() => {
    settingsWriteTimer = null;
    writeSettings();
  }, delayMs);
}

function normalizeHotkey(raw: string): string | null {
  const compact = raw.replace(/\s+/g, "");
  if (!compact.includes("+")) {
    return null;
  }
  const parts = compact.split("+").filter((item) => item.length > 0);
  if (parts.length < 2) {
    return null;
  }
  const keyToken = parts[parts.length - 1] ?? "";
  const modifiers = parts.slice(0, -1);
  const normalizedModifiers = modifiers.map((modifier) => {
    const lower = modifier.toLowerCase();
    if (lower === "ctrl" || lower === "control") {
      return "Control";
    }
    if (lower === "cmdorctrl" || lower === "commandorcontrol") {
      return "CommandOrControl";
    }
    if (lower === "alt" || lower === "option") {
      return "Alt";
    }
    if (lower === "shift") {
      return "Shift";
    }
    if (lower === "win" || lower === "super" || lower === "meta" || lower === "cmd" || lower === "command") {
      return "Super";
    }
    return "";
  });
  if (normalizedModifiers.some((item) => item.length === 0)) {
    return null;
  }
  let normalizedKey = keyToken;
  if (keyToken.length === 1) {
    normalizedKey = keyToken.toUpperCase();
  } else if (/^f\d{1,2}$/i.test(keyToken)) {
    normalizedKey = keyToken.toUpperCase();
  } else if (keyToken.toLowerCase() === "space") {
    normalizedKey = "Space";
  } else if (/^[a-z]+$/i.test(keyToken)) {
    normalizedKey = keyToken[0].toUpperCase() + keyToken.slice(1).toLowerCase();
  }
  return [...normalizedModifiers, normalizedKey].join("+");
}

function createTrayIcon() {
  const iconPath = getAppIconPath();
  if (iconPath) {
    const fromDisk = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    if (!fromDisk.isEmpty()) {
      return fromDisk;
    }
  }
  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">
  <rect x="4" y="4" width="56" height="56" rx="14" fill="#1d4ed8"/>
  <circle cx="32" cy="32" r="22" fill="#0b1220"/>
  <rect x="28.5" y="19" width="7" height="18" rx="3.5" fill="#f8fbff"/>
  <path d="M20.5 31c0 7 5.3 12.5 11.5 12.5S43.5 38 43.5 31" stroke="#f8fbff" stroke-width="4.5" fill="none" stroke-linecap="round"/>
  <path d="M32 43.5v6.5" stroke="#f8fbff" stroke-width="4.5" stroke-linecap="round"/>
  <path d="M25 50h14" stroke="#f8fbff" stroke-width="4.5" stroke-linecap="round"/>
</svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml,${encodeURIComponent(svg)}`).resize({ width: 16, height: 16 });
}

function createOverlayWindow(): import("electron").BrowserWindow {
  const appIconPath = getAppIconPath() ?? undefined;
  const window = new BrowserWindow({
    width: settings.overlayFullWidth,
    height: settings.overlayFullHeight,
    x: settings.overlayX ?? undefined,
    y: settings.overlayY ?? undefined,
    show: false,
    frame: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: "Zenoa Overlay",
    icon: appIconPath,
    backgroundColor: "#0f1622",
    webPreferences: {
      preload: getUiPath("preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  window.setMenuBarVisibility(false);
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.on("resize", () => {
    if (overlayViewMode === "mini") {
      const [width, height] = window.getSize();
      if (width !== MINI_OVERLAY_SIZE.width || height !== MINI_OVERLAY_SIZE.height) {
        window.setSize(MINI_OVERLAY_SIZE.width, MINI_OVERLAY_SIZE.height);
      }
      return;
    }
    if (overlayViewMode !== "full") {
      return;
    }
    const [width, height] = window.getSize();
    overlayFullSize = {
      width: Math.max(420, width),
      height: Math.max(FULL_OVERLAY_MIN_HEIGHT, height)
    };
    settings.overlayFullWidth = overlayFullSize.width;
    settings.overlayFullHeight = overlayFullSize.height;
    scheduleWriteSettings();
  });
  window.on("move", () => {
    const [x, y] = window.getPosition();
    settings.overlayX = x;
    settings.overlayY = y;
    scheduleWriteSettings();
  });
  window.loadFile(getUiPath("overlay.html")).catch(() => {
    // no-op
  });
  return window;
}

function createSettingsWindow(): import("electron").BrowserWindow {
  const appIconPath = getAppIconPath() ?? undefined;
  const window = new BrowserWindow({
    width: settings.settingsWindowWidth,
    height: settings.settingsWindowHeight,
    x: settings.settingsWindowX ?? undefined,
    y: settings.settingsWindowY ?? undefined,
    show: false,
    resizable: true,
    minWidth: 520,
    minHeight: 560,
    title: "Zenoa Settings",
    icon: appIconPath,
    autoHideMenuBar: true,
    backgroundColor: "#10151d",
    webPreferences: {
      preload: getUiPath("preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  window.loadFile(getUiPath("settings.html")).catch(() => {
    // no-op
  });
  const persistSettingsWindowBounds = () => {
    const bounds = window.getBounds();
    settings.settingsWindowWidth = clampNumber(Math.round(bounds.width), 520, 3000);
    settings.settingsWindowHeight = clampNumber(Math.round(bounds.height), 560, 2200);
    settings.settingsWindowX = Math.round(bounds.x);
    settings.settingsWindowY = Math.round(bounds.y);
    scheduleWriteSettings();
  };
  window.on("resize", persistSettingsWindowBounds);
  window.on("move", persistSettingsWindowBounds);
  window.on("close", persistSettingsWindowBounds);
  window.on("closed", () => {
    settingsWindow = null;
  });
  return window;
}

function applyOverlayWindowSize(): void {
  if (!overlayWindow) {
    return;
  }
  if (overlayViewMode === "mini") {
    overlayWindow.setResizable(false);
    overlayWindow.setMinimumSize(MINI_OVERLAY_SIZE.width, MINI_OVERLAY_SIZE.height);
    overlayWindow.setMaximumSize(MINI_OVERLAY_SIZE.width, MINI_OVERLAY_SIZE.height);
    overlayWindow.setBounds({
      width: MINI_OVERLAY_SIZE.width,
      height: MINI_OVERLAY_SIZE.height
    });
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const centeredX = Math.round(display.workArea.x + (display.workArea.width - MINI_OVERLAY_SIZE.width) / 2);
    const centeredY = Math.round(display.workArea.y + (display.workArea.height - MINI_OVERLAY_SIZE.height) / 2);
    overlayWindow.setPosition(centeredX, centeredY);
    return;
  }
  overlayWindow.setMaximumSize(10000, 10000);
  overlayWindow.setResizable(true);
  overlayWindow.setMinimumSize(420, FULL_OVERLAY_MIN_HEIGHT);
  overlayWindow.setSize(overlayFullSize.width, overlayFullSize.height);
}

function emitOverlayState(): void {
  if (!overlayWindow) {
    return;
  }
  latestOverlayText = overlayState.partialText;
  overlayWindow.webContents.send("zenoa:overlay-state", {
    ...overlayState,
    overlayViewMode,
    uiFontSize: settings.uiFontSize,
    listening: isListening
  });
}

function sendOverlayState(mode: OverlayMode, message: string, partialText = ""): void {
  overlayState = { mode, message, partialText };
  emitOverlayState();
}

function setOverlayViewMode(mode: OverlayViewMode): void {
  overlayViewMode = mode;
  settings.overlayViewMode = overlayViewMode;
  scheduleWriteSettings();
  applyOverlayWindowSize();
  emitOverlayState();
}

function showOverlay(options?: { activate?: boolean }): void {
  if (!overlayWindow) {
    return;
  }
  const activate = options?.activate ?? true;
  applyOverlayWindowSize();
  if (activate) {
    overlayWindow.show();
    overlayWindow.focus();
  } else {
    // Keep typing focus in the currently active app while still showing overlay state.
    overlayWindow.showInactive();
  }
  emitOverlayState();
}

function hideOverlay(): void {
  overlayWindow?.hide();
}

async function listCaptureDevices(): Promise<WhisperCaptureDevice[]> {
  if (!whisperRuntime) {
    return [{ id: -1, label: "Default Microphone" }];
  }
  const devices = await whisperRuntime.listWhisperStreamCaptureDevices();
  const hasDefault = devices.some((item) => item.id === -1);
  if (hasDefault) {
    return devices;
  }
  return [{ id: -1, label: "Default Microphone" }, ...devices];
}

function isLoopbackDevice(device: WhisperCaptureDevice): boolean {
  return Number.isFinite(device.id) && device.id <= -1000;
}

async function resolveCaptureTarget(): Promise<{ captureId: number; sourceLabel: string; warning?: string }> {
  const devices = await listCaptureDevices();
  if (!settings.devMode) {
    if (settings.audioSourceMode === "global-output") {
      const loopback = devices.find((item) => isLoopbackDevice(item));
      if (loopback) {
        return { captureId: loopback.id, sourceLabel: "Global Output (System Audio)" };
      }
      return {
        captureId: -1,
        sourceLabel: "Global Input (Fallback)",
        warning: "Global output unavailable. Falling back to mic input."
      };
    }
    return { captureId: -1, sourceLabel: "Global Input (Microphone)" };
  }

  if (settings.audioSourceMode === "exact") {
    const exact = devices.find((item) => item.id === settings.captureId);
    if (exact) {
      return { captureId: exact.id, sourceLabel: exact.label };
    }
  }

  if (settings.audioSourceMode === "global-output") {
    const loopback = devices.find((item) => isLoopbackDevice(item));
    if (loopback) {
      return { captureId: loopback.id, sourceLabel: "Global Output (System Audio)" };
    }
  }

  return { captureId: -1, sourceLabel: "Global Input (Microphone)" };
}

function resolveEffectiveModelId(): string {
  if (settings.devMode) {
    const exact = DEV_MODEL_OPTIONS.find((item) => item.id === settings.modelId);
    if (exact) {
      return exact.id;
    }
  }
  return modelModeToModelId(settings.modelMode);
}

async function getSettingsPayload() {
  const exactAudioSources = await listCaptureDevices();
  const modelsWithState = getDevModelsWithState();
  const whisperPresetOptions = getWhisperPresetOptions(settings.whisperCustomPresets);
  return {
    settings,
    overlayViewMode,
    modelModes: MODEL_MODE_OPTIONS,
    devModels: modelsWithState,
    commonAudioSources: COMMON_AUDIO_SOURCES,
    exactAudioSources,
    processingMethods: WHISPER_PROCESSING_METHOD_OPTIONS,
    whisperPresetOptions
  };
}

function getDevModelsWithState() {
  return DEV_MODEL_OPTIONS.map((item) => ({
    ...item,
    isDownloaded: modelFileExists(item.fileName)
  }));
}

async function updateSettingsWindows(): Promise<void> {
  if (!settingsWindow) {
    return;
  }
  settingsWindow.webContents.send("zenoa:settings-updated", await getSettingsPayload());
}

function refreshTrayMenu(): void {
  if (!tray) {
    return;
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: isListening ? "Stop Listening" : "Start Listening",
      click: () => {
        void toggleDictation();
      }
    },
    {
      label: overlayWindow?.isVisible() ? "Hide Overlay" : "Show Overlay",
      click: () => {
        if (!overlayWindow) {
          return;
        }
        if (overlayWindow.isVisible()) {
          hideOverlay();
        } else {
          showOverlay();
        }
        refreshTrayMenu();
      }
    },
    { type: "separator" },
    { label: `Hotkey: ${settings.hotkey}`, enabled: false },
    { label: `Auto type: ${settings.autoTypeOutput ? "On" : "Off"}`, enabled: false },
    { label: `Dev mode: ${settings.devMode ? "On" : "Off"}`, enabled: false },
    {
      label: "Settings",
      click: () => {
        if (!settingsWindow) {
          settingsWindow = createSettingsWindow();
        }
        settingsWindow.show();
        settingsWindow.focus();
        void updateSettingsWindows();
      }
    },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() }
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip(isListening ? "Zenoa (Listening)" : "Zenoa");
}

function registerHotkey(accelerator: string): boolean {
  if (registeredHotkey) {
    globalShortcut.unregister(registeredHotkey);
    registeredHotkey = "";
  }
  const ok = globalShortcut.register(accelerator, () => {
    void toggleDictation();
  });
  if (ok) {
    registeredHotkey = accelerator;
  }
  return ok;
}

function clearWhisperPoller(): void {
  if (whisperPollInterval) {
    clearInterval(whisperPollInterval);
    whisperPollInterval = null;
  }
}

async function detectFocusedEditableControl(): Promise<boolean> {
  const script = `
try {
  Add-Type -AssemblyName UIAutomationClient | Out-Null
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($null -eq $focused) { "0"; exit 0 }
  $valuePattern = $null
  $textPattern = $null
  $isValue = $focused.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)
  $isText = $focused.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$textPattern)
  $isEnabled = $focused.Current.IsEnabled
  $controlType = $focused.Current.ControlType.ProgrammaticName
  $isEditLike = ($controlType -match "Edit" -or $controlType -match "Document")
  $isReadOnly = $false
  if ($isValue -and $null -ne $valuePattern) { $isReadOnly = $valuePattern.Current.IsReadOnly }
  if ($isEnabled -and (($isValue -and -not $isReadOnly) -or $isText -or $isEditLike)) { "1" } else { "0" }
} catch { "0" }`;
  try {
    const { stdout } = await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      timeout: 2000
    });
    return stdout.trim() === "1";
  } catch {
    return false;
  }
}

async function trySetFocusedValuePatternText(text: string): Promise<boolean> {
  const script = `
try {
  Add-Type -AssemblyName UIAutomationClient | Out-Null
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($null -eq $focused) { "0"; exit 0 }
  $valuePattern = $null
  $ok = $focused.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)
  if (-not $ok -or $null -eq $valuePattern) { "0"; exit 0 }
  if (-not $focused.Current.IsEnabled) { "0"; exit 0 }
  if ($valuePattern.Current.IsReadOnly) { "0"; exit 0 }
  $valuePattern.SetValue($args[0])
  "1"
} catch {
  "0"
}`;
  try {
    const { stdout } = await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script, text], {
      windowsHide: true,
      timeout: 2500
    });
    return stdout.trim() === "1";
  } catch {
    return false;
  }
}

async function tryReadFocusedValuePatternText(): Promise<string | null> {
  const script = `
try {
  Add-Type -AssemblyName UIAutomationClient | Out-Null
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($null -eq $focused) { "__NO_VALUE__"; exit 0 }
  $valuePattern = $null
  $ok = $focused.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valuePattern)
  if (-not $ok -or $null -eq $valuePattern) { "__NO_VALUE__"; exit 0 }
  if (-not $focused.Current.IsEnabled) { "__NO_VALUE__"; exit 0 }
  if ($valuePattern.Current.IsReadOnly) { "__NO_VALUE__"; exit 0 }
  $value = [string]$valuePattern.Current.Value
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($value)
  $base64 = [Convert]::ToBase64String($bytes)
  "OK:$base64"
} catch {
  "__NO_VALUE__"
}`;
  try {
    const { stdout } = await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      timeout: 2500
    });
    const out = stdout.trim();
    if (!out.startsWith("OK:")) {
      return null;
    }
    const base64 = out.slice(3);
    if (base64.length === 0) {
      return "";
    }
    return Buffer.from(base64, "base64").toString("utf8");
  } catch {
    return null;
  }
}

async function sendCtrlVPaste(): Promise<boolean> {
  const command = "$wshell = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 40; $wshell.SendKeys('^v')";
  try {
    await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 2000
    });
    return true;
  } catch {
    return false;
  }
}

async function sendCtrlVPasteWinForms(): Promise<boolean> {
  const command =
    "Add-Type -AssemblyName System.Windows.Forms | Out-Null; Start-Sleep -Milliseconds 40; [System.Windows.Forms.SendKeys]::SendWait('^v')";
  try {
    await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 2000
    });
    return true;
  } catch {
    return false;
  }
}

async function sendShiftInsertPaste(): Promise<boolean> {
  const command = "$wshell = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 40; $wshell.SendKeys('+{INSERT}')";
  try {
    await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 2000
    });
    return true;
  } catch {
    return false;
  }
}

async function sendCtrlShiftVPaste(): Promise<boolean> {
  const command = "$wshell = New-Object -ComObject WScript.Shell; Start-Sleep -Milliseconds 40; $wshell.SendKeys('^+v')";
  try {
    await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      windowsHide: true,
      timeout: 2000
    });
    return true;
  } catch {
    return false;
  }
}

async function setClipboardTextViaPowerShell(text: string): Promise<boolean> {
  const command = `
try {
  $value = $args[0]
  Set-Clipboard -Value $value
  Start-Sleep -Milliseconds 20
  $current = Get-Clipboard -Raw
  if ($current -eq $value) { "1" } else { "0" }
} catch { "0" }`;
  try {
    const { stdout } = await execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command, text], {
      windowsHide: true,
      timeout: 2500
    });
    return stdout.trim() === "1";
  } catch {
    return false;
  }
}

async function ensureClipboardText(text: string): Promise<boolean> {
  try {
    clipboard.writeText(text);
    await new Promise((resolve) => setTimeout(resolve, 60));
    if (clipboard.readText() === text) {
      return true;
    }
  } catch {
    // no-op
  }
  if (text.length <= 6000) {
    const fallback = await setClipboardTextViaPowerShell(text);
    if (fallback) {
      return true;
    }
  }
  try {
    return clipboard.readText() === text;
  } catch {
    return false;
  }
}

async function tryPasteWithRetries(maxAttempts = 3): Promise<boolean> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    const first = await sendCtrlVPaste();
    if (first) {
      return true;
    }
    const fallback = await sendCtrlVPasteWinForms();
    if (fallback) {
      return true;
    }
    const shiftInsert = await sendShiftInsertPaste();
    if (shiftInsert) {
      return true;
    }
    const ctrlShiftV = await sendCtrlShiftVPaste();
    if (ctrlShiftV) {
      return true;
    }
  }
  return false;
}

function splitWords(value: string): string[] {
  return value
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

function normalizeOverlapWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
}

function getRealtimeAppendDelta(alreadyTyped: string, currentTranscript: string): string {
  if (!alreadyTyped) {
    return currentTranscript;
  }
  if (currentTranscript.startsWith(alreadyTyped)) {
    return currentTranscript.slice(alreadyTyped.length);
  }
  const typedWords = splitWords(alreadyTyped);
  const currentWords = splitWords(currentTranscript);
  if (typedWords.length === 0 || currentWords.length === 0) {
    return "";
  }
  const typedNormalized = typedWords.map(normalizeOverlapWord);
  const currentNormalized = currentWords.map(normalizeOverlapWord);
  let commonPrefixWords = 0;
  while (commonPrefixWords < typedNormalized.length && commonPrefixWords < currentNormalized.length) {
    const left = typedNormalized[commonPrefixWords];
    const right = currentNormalized[commonPrefixWords];
    if (!left || !right || left !== right) {
      break;
    }
    commonPrefixWords += 1;
  }
  if (currentWords.length <= commonPrefixWords) {
    return "";
  }
  const strongPrefixMatch = commonPrefixWords >= Math.max(3, Math.floor(typedWords.length * 0.75));
  const fullTypedPrefixMatch = commonPrefixWords === typedWords.length;
  if (!strongPrefixMatch && !fullTypedPrefixMatch) {
    return "";
  }
  const remainder = currentWords.slice(commonPrefixWords).join(" ");
  if (!remainder) {
    return "";
  }
  return alreadyTyped.endsWith(" ") ? remainder : ` ${remainder}`;
}

async function typeRealtimeTranscriptDelta(currentTranscript: string): Promise<void> {
  if (!isListening || !settings.autoTypeOutput) {
    return;
  }
  if (realtimeTypingInFlight) {
    return;
  }
  realtimeTypingInFlight = true;
  try {
    if (realtimeValuePatternMode && realtimeValuePatternBaseText !== null) {
      const currentFieldValue = await tryReadFocusedValuePatternText();
      const expectedTypedValue = `${realtimeValuePatternBaseText}${realtimeTypedTranscript}`;
      const sameFieldContext =
        currentFieldValue !== null &&
        currentFieldValue.startsWith(realtimeValuePatternBaseText) &&
        currentFieldValue.startsWith(expectedTypedValue);
      if (sameFieldContext) {
        const fullValue = `${realtimeValuePatternBaseText}${currentTranscript}`;
        const setResult = await trySetFocusedValuePatternText(fullValue);
        appendDictationLog("realtime_insert_attempt", {
          mode: "value_pattern_replace",
          result: setResult ? "inserted" : "copied",
          typedSoFarLength: realtimeTypedTranscript.length,
          currentTranscriptLength: currentTranscript.length
        });
        if (setResult) {
          realtimeTypedTranscript = currentTranscript;
          return;
        }
      }
      // Focus or field context changed, or set failed: fall back to paste-delta mode.
      realtimeValuePatternMode = false;
      realtimeValuePatternBaseText = null;
    }

    if (!realtimeValuePatternMode && realtimeValuePatternBaseText === null) {
      const initialFieldText = await tryReadFocusedValuePatternText();
      // Only enable value-pattern mode for empty fields. Non-empty fields can be overwritten.
      if (initialFieldText === "") {
        const fullValue = `${initialFieldText}${currentTranscript}`;
        const setResult = await trySetFocusedValuePatternText(fullValue);
        appendDictationLog("realtime_insert_attempt", {
          mode: "value_pattern_replace",
          result: setResult ? "inserted" : "copied",
          typedSoFarLength: realtimeTypedTranscript.length,
          currentTranscriptLength: currentTranscript.length
        });
        if (setResult) {
          realtimeValuePatternMode = true;
          realtimeValuePatternBaseText = initialFieldText;
          realtimeTypedTranscript = currentTranscript;
          return;
        }
      }
    }

    const delta = getRealtimeAppendDelta(realtimeTypedTranscript, currentTranscript);
    if (delta.length === 0) {
      appendDictationLog("realtime_insert_skipped_no_delta", {
        typedSoFarLength: realtimeTypedTranscript.length,
        currentTranscriptLength: currentTranscript.length
      });
      return;
    }
    const result = await insertTextIntoActiveApp(delta, { allowValuePatternReplace: false });
    appendDictationLog("realtime_insert_attempt", {
      mode: "paste_delta_fallback",
      delta,
      result,
      typedSoFarLength: realtimeTypedTranscript.length,
      currentTranscriptLength: currentTranscript.length
    });
    if (result === "inserted") {
      realtimeTypedTranscript += delta;
    }
  } finally {
    realtimeTypingInFlight = false;
  }
}

async function insertTextIntoActiveApp(
  text: string,
  options?: { allowValuePatternReplace?: boolean }
): Promise<"inserted" | "copied" | "not-editable"> {
  const clipboardReady = await ensureClipboardText(text);
  if (!clipboardReady) {
    return "copied";
  }
  await new Promise((resolve) => setTimeout(resolve, 140));

  let sawEditableField = false;
  // Re-check focused field before each paste attempt so we don't paste to the wrong target.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const looksEditable = await detectFocusedEditableControl();
    if (looksEditable) {
      sawEditableField = true;
      if (options?.allowValuePatternReplace !== false) {
        const setByValuePattern = await trySetFocusedValuePatternText(text);
        if (setByValuePattern) {
          return "inserted";
        }
      }
      const pasted = await tryPasteWithRetries(1);
      if (pasted) {
        return "inserted";
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
  // UIAutomation detect can be false for some apps/controls; try a last paste sweep anyway.
  const lastChancePaste = await tryPasteWithRetries(2);
  if (lastChancePaste) {
    return "inserted";
  }
  return sawEditableField ? "copied" : "not-editable";
}

function attachWhisperPollingLoop(): void {
  clearWhisperPoller();
  whisperPollInterval = setInterval(() => {
    if (!isListening || !whisperRuntime) {
      return;
    }
    try {
      const pullResult = whisperRuntime.pullWhisperStream();
      if (pullResult.text.trim().length > 0) {
        const statesBefore = whisperProcessingManager.getAllStates();
        const primaryBefore = whisperProcessingManager.getState(settings.processingMethodId);
        const processed = whisperProcessingManager.processRawChunk(pullResult.text, {
          stripNonSpeechTags: settings.removeExpressions
        });
        const primaryAfter = whisperProcessingManager.getState(processed.activeMethodId);
        transcript = primaryAfter.transcript;
        appendDictationLog("whisper_chunk_processed", {
          whisperOutput: {
            text: pullResult.text,
            running: pullResult.running,
            status: pullResult.status,
            error: pullResult.error
          },
          activeMethodId: processed.activeMethodId,
          activeMethodResult: {
            transcript: processed.activeResult.transcript,
            lastChunk: processed.activeResult.lastChunk,
            appended: processed.activeResult.appended,
            debugLines: processed.activeResult.debugLines,
            deltaSummary: summarizeTranscriptDelta(primaryBefore.transcript, primaryAfter.transcript)
          }
        });
        for (const methodResult of processed.allMethodResults) {
          const beforeState = statesBefore.find((item) => item.methodId === methodResult.methodId);
          const outputState = whisperProcessingManager.getState(methodResult.methodId);
          appendProcessingMethodLog(methodResult.methodId, "chunk_processed", {
            rawChunk: pullResult.text,
            methodLabel: methodResult.methodLabel,
            inputState: beforeState,
            outputState,
            result: methodResult.result,
            deltaSummary: summarizeTranscriptDelta(beforeState?.transcript ?? "", methodResult.result.transcript)
          });
          if (methodResult.methodId === HIGH_CHUNK_PROCESSING_METHOD_ID) {
            appendHighChunkReadableLog(beforeState?.lastChunk ?? "", pullResult.text, outputState.transcript);
          }
        }
        sendOverlayState("listening", "Listening...", transcript);
        void typeRealtimeTranscriptDelta(transcript);
      }
      if (pullResult.error.trim().length > 0) {
        appendDictationLog("whisper_runtime_error", {
          error: pullResult.error,
          status: pullResult.status,
          running: pullResult.running
        });
        throw new Error(pullResult.error);
      }
      if (!pullResult.running) {
        appendDictationLog("whisper_runtime_stopped_unexpectedly", {
          status: pullResult.status,
          running: pullResult.running
        });
        throw new Error(pullResult.status || "Whisper stream stopped unexpectedly.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Dictation error.";
      appendDictationLog("polling_loop_exception", { message });
      void stopDictation(message, true);
    }
  }, 220);
}

async function startDictation(): Promise<void> {
  if (isListening || !whisperRuntime) {
    return;
  }

  whisperProcessingManager = new WhisperProcessingManager(settings.processingMethodId);
  whisperProcessingManager.reset();
  beginDictationLogSession();
  transcript = "";
  latestOverlayText = "";
  realtimeTypedTranscript = "";
  realtimeTypingInFlight = false;
  realtimeValuePatternMode = false;
  realtimeValuePatternBaseText = null;
  isListening = true;
  showOverlay({ activate: false });
  sendOverlayState("listening", "Preparing audio source...", "");
  refreshTrayMenu();
  appendDictationLog("dictation_start_requested");

  try {
    const source = await resolveCaptureTarget();
    const modelId = resolveEffectiveModelId();
    appendDictationLog("dictation_source_and_model_resolved", {
      source,
      modelId
    });
    if (source.warning) {
      sendOverlayState("processing", source.warning, "");
      appendDictationLog("dictation_source_warning", { warning: source.warning });
    }
    await whisperRuntime.startWhisperStreamProcess(source.captureId, source.sourceLabel, modelId, {
      stepMs: settings.whisperStepMs,
      lengthMs: settings.whisperLengthMs,
      keepMs: settings.whisperKeepMs,
      threads: settings.whisperThreads,
      maxTokens: settings.whisperMaxTokens,
      beamSize: settings.whisperBeamSize,
      vadThreshold: settings.whisperVadThreshold,
      freqThreshold: settings.whisperFreqThreshold
    });
    sendOverlayState("listening", `Listening (${source.sourceLabel})`, "");
    appendDictationLog("dictation_stream_started", {
      captureId: source.captureId,
      sourceLabel: source.sourceLabel,
      modelId,
      whisperStreamArgs: {
        stepMs: settings.whisperStepMs,
        lengthMs: settings.whisperLengthMs,
        keepMs: settings.whisperKeepMs,
        threads: settings.whisperThreads,
        maxTokens: settings.whisperMaxTokens,
        beamSize: settings.whisperBeamSize,
        vadThreshold: settings.whisperVadThreshold,
        freqThreshold: settings.whisperFreqThreshold
      }
    });
    attachWhisperPollingLoop();
  } catch (error) {
    isListening = false;
    const message = error instanceof Error ? error.message : "Could not start dictation.";
    sendOverlayState("error", message, "");
    appendDictationLog("dictation_start_failed", { message });
    refreshTrayMenu();
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1800);
    }
    endDictationLogSession("start_failed");
  }
}

async function stopDictation(errorMessage?: string, fromFailure = false): Promise<void> {
  if (!whisperRuntime) {
    return;
  }
  const hadListeningState = isListening;
  isListening = false;
  clearWhisperPoller();
  whisperRuntime.stopWhisperStreamProcess();
  refreshTrayMenu();

  if (!hadListeningState && !fromFailure) {
    endDictationLogSession("stop_requested_without_active_session");
    return;
  }
  if (errorMessage) {
    sendOverlayState("error", errorMessage, "");
    appendDictationLog("dictation_stopped_with_error", { errorMessage, fromFailure });
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 2100);
    }
    endDictationLogSession(fromFailure ? "runtime_failure" : "stop_with_error");
    return;
  }

  const finalizedByMethod = whisperProcessingManager.finalizeAll(settings.removeExpressions);
  for (const methodOutput of finalizedByMethod) {
    appendProcessingMethodLog(methodOutput.methodId, "finalized_output", methodOutput);
  }
  const primaryOutput = finalizedByMethod.find((item) => item.methodId === settings.processingMethodId) ?? finalizedByMethod[0];
  const normalizedOutput = primaryOutput?.normalizedOutput ?? "";
  const finalText = primaryOutput?.finalOutput ?? "";
  transcript = primaryOutput?.rawTranscript ?? transcript;
  appendDailyOutputEntry(finalText);
  appendDictationLog("dictation_finalize_output", {
    rawTranscript: transcript,
    normalizedOutput,
    finalOutput: finalText,
    removeExpressionsEnabled: settings.removeExpressions,
    changedByExpressionCleanup: normalizedOutput !== finalText
  });
  if (finalText.length === 0) {
    sendOverlayState("idle", "No speech detected.", "");
    appendDictationLog("dictation_no_speech_detected");
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1300);
    }
    endDictationLogSession("no_speech_detected");
    return;
  }

  if (!settings.autoTypeOutput) {
    clipboard.writeText(finalText);
    sendOverlayState("idle", "Copied to clipboard. Auto type is off.", finalText);
    appendDictationLog("dictation_copied_to_clipboard_only", { finalOutput: finalText });
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1800);
    }
    endDictationLogSession("clipboard_only");
    return;
  }

  const hasRealtimeText = realtimeTypedTranscript.length > 0;
  let textToInsert = "";
  if (hasRealtimeText && finalText.startsWith(realtimeTypedTranscript)) {
    textToInsert = finalText.slice(realtimeTypedTranscript.length);
  } else if (hasRealtimeText && !finalText.startsWith(realtimeTypedTranscript)) {
    clipboard.writeText(finalText);
    sendOverlayState("idle", "Live typing diverged. Final text copied to clipboard.", finalText);
    appendDictationLog("dictation_live_typing_diverged", {
      typedSoFar: realtimeTypedTranscript,
      finalOutput: finalText
    });
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1800);
    }
    endDictationLogSession("completed_live_diverged");
    return;
  } else if (!hasRealtimeText) {
    clipboard.writeText(finalText);
    sendOverlayState("idle", "Live typing did not run. Final text copied to clipboard.", finalText);
    appendDictationLog("dictation_finalize_skipped_full_insert_no_realtime", {
      finalOutput: finalText
    });
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1800);
    }
    endDictationLogSession("completed_no_realtime_insert");
    return;
  }

  if (textToInsert.length === 0) {
    sendOverlayState("idle", "Inserted into focused field.", finalText);
    appendDictationLog("dictation_insert_skipped_no_remaining_delta", {
      finalOutput: finalText,
      realtimeTypedLength: realtimeTypedTranscript.length
    });
    if (!settings.keepOverlayVisible) {
      setTimeout(() => hideOverlay(), 1800);
    }
    endDictationLogSession("completed");
    return;
  }

  sendOverlayState("processing", "Checking focused field...", finalText);
  const result = await insertTextIntoActiveApp(textToInsert, { allowValuePatternReplace: false });
  appendDictationLog("dictation_insert_attempt", {
    finalOutput: finalText,
    attemptedInsertText: textToInsert,
    realtimeTypedLength: realtimeTypedTranscript.length,
    result
  });
  if (result === "inserted") {
    sendOverlayState("idle", "Inserted into focused field.", finalText);
  } else if (result === "not-editable") {
    sendOverlayState("idle", "No writable field focused. Copied to clipboard.", finalText);
  } else {
    sendOverlayState("idle", "Paste failed. Copied to clipboard.", finalText);
  }
  if (!settings.keepOverlayVisible) {
    setTimeout(() => hideOverlay(), 1800);
  }
  endDictationLogSession("completed");
}

async function toggleDictation(): Promise<void> {
  if (isListening) {
    await stopDictation();
  } else {
    await startDictation();
  }
}

function notifyModelDownloadProgress(payload: { modelId: string; phase: "downloading" | "done" | "error"; percent?: number; message?: string }) {
  settingsWindow?.webContents.send("zenoa:model-download-progress", payload);
}

function downloadModelFile(
  url: string,
  outPath: string,
  onProgress?: (bytesDone: number, bytesTotal: number | null) => void,
  redirectsLeft = 5
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (response) => {
      const status = response.statusCode ?? 0;
      if ((status === 301 || status === 302 || status === 307 || status === 308) && response.headers.location) {
        response.resume();
        if (redirectsLeft <= 0) {
          reject(new Error("Too many redirects while downloading model."));
          return;
        }
        const nextUrl = response.headers.location.startsWith("http")
          ? response.headers.location
          : new URL(response.headers.location, url).toString();
        void downloadModelFile(nextUrl, outPath, onProgress, redirectsLeft - 1).then(resolve).catch(reject);
        return;
      }

      if (status < 200 || status >= 300) {
        response.resume();
        reject(new Error(`Model download failed with status ${status}.`));
        return;
      }

      const tempPath = `${outPath}.downloading`;
      const writer = fs.createWriteStream(tempPath);
      const contentLength = Number(response.headers["content-length"] ?? "");
      const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;
      let doneBytes = 0;
      response.on("data", (chunk: Buffer) => {
        doneBytes += chunk.length;
        onProgress?.(doneBytes, totalBytes);
      });
      response.pipe(writer);
      writer.on("finish", () => {
        writer.close();
        fs.renameSync(tempPath, outPath);
        resolve();
      });
      writer.on("error", (error) => {
        writer.close();
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // no-op
        }
        reject(error);
      });
    });

    request.on("error", (error) => reject(error));
  });
}

async function downloadModel(modelId: string): Promise<{ ok: boolean; message: string }> {
  const model = DEV_MODEL_OPTIONS.find((item) => item.id === modelId);
  if (!model) {
    return { ok: false, message: "Unknown model." };
  }
  const modelsDir = getWhisperModelsDir();
  const outputPath = path.join(modelsDir, model.fileName);
  if (modelFileExists(model.fileName)) {
    notifyModelDownloadProgress({ modelId, phase: "done", percent: 100, message: "Already installed." });
    return { ok: true, message: "Model already downloaded." };
  }

  fs.mkdirSync(modelsDir, { recursive: true });
  const url = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${model.fileName}`;
  notifyModelDownloadProgress({ modelId, phase: "downloading", percent: 0, message: "Starting download..." });
  try {
    await downloadModelFile(url, outputPath, (done, total) => {
      const percent = total ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : undefined;
      notifyModelDownloadProgress({
        modelId,
        phase: "downloading",
        percent,
        message: total ? `Downloading... ${percent}%` : `Downloading... ${Math.round(done / (1024 * 1024))} MB`
      });
    });
    notifyModelDownloadProgress({ modelId, phase: "done", percent: 100, message: "Download complete." });
    return { ok: true, message: `Downloaded ${model.fileName}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Download failed.";
    notifyModelDownloadProgress({ modelId, phase: "error", message });
    return { ok: false, message };
  }
}

async function ensureDefaultModelReadyAtLaunch(): Promise<void> {
  if (!whisperRuntime) {
    return;
  }
  const existingPath = whisperRuntime.resolveWhisperModelPath(DEFAULT_MODEL_ID);
  if (existingPath) {
    return;
  }

  await dialog.showMessageBox({
    type: "info",
    title: "Zenoa Setup",
    message: "Default speech model not found.",
    detail: "Zenoa will now download the default model. This can take a few minutes depending on your internet speed."
  });

  sendOverlayState("processing", "Downloading default speech model...", "");
  const result = await downloadModel(DEFAULT_MODEL_ID);
  settingsWindow?.webContents.send("zenoa:dev-models-updated", { devModels: getDevModelsWithState() });

  if (result.ok) {
    sendOverlayState("idle", "Default speech model downloaded.", "");
    await dialog.showMessageBox({
      type: "info",
      title: "Zenoa Setup",
      message: "Default speech model is ready.",
      detail: "You can now start dictation."
    });
    return;
  }

  sendOverlayState("error", "Could not download default speech model.", "");
  await dialog.showMessageBox({
    type: "error",
    title: "Zenoa Setup",
    message: "Default speech model download failed.",
    detail: result.message || "Please check your internet connection and try again."
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle("zenoa:get-settings-payload", async () => getSettingsPayload());
  ipcMain.handle("zenoa:save-settings", async (_event: unknown, next: Partial<AppSettings>) => {
    const candidateHotkey = normalizeHotkey(String(next.hotkey ?? settings.hotkey));
    if (!candidateHotkey) {
      return { ok: false, error: "Invalid hotkey combination." };
    }

    const devMode = next.devMode === true;
    const requestedAudioSourceMode = normalizeAudioSourceMode(next.audioSourceMode ?? settings.audioSourceMode);
    const audioSourceMode = devMode ? requestedAudioSourceMode : requestedAudioSourceMode === "global-output" ? "global-output" : "global-input";
    const modelMode = normalizeModelMode(next.modelMode ?? settings.modelMode);
    const modelIdCandidate = typeof next.modelId === "string" && next.modelId.trim().length > 0 ? next.modelId : settings.modelId;
    const modelId = devMode ? modelIdCandidate : modelModeToModelId(modelMode);
    const captureId = typeof next.captureId === "number" ? next.captureId : settings.captureId;
    const keepOverlayVisible = next.keepOverlayVisible === true;
    const autoTypeOutput = next.autoTypeOutput === true;
    const removeExpressions = next.removeExpressions === true;
    const uiFontSize =
      typeof next.uiFontSize === "number" && next.uiFontSize >= 12 && next.uiFontSize <= 18
        ? Math.round(next.uiFontSize)
        : settings.uiFontSize;
    const whisperCustomPresets: WhisperCustomPreset[] = [];
    const whisperPresetId = normalizeWhisperPresetId(
      (next as { whisperPresetId?: unknown }).whisperPresetId ?? settings.whisperPresetId,
      whisperCustomPresets
    );
    const processingMethodId = normalizeProcessingMethodId((next as { processingMethodId?: unknown }).processingMethodId ?? settings.processingMethodId);
    const whisperPresetOptions = getWhisperPresetOptions(whisperCustomPresets);
    const selectedPreset = whisperPresetOptions.find((item) => item.id === whisperPresetId);
    const whisperDevSettings = normalizeWhisperDevSettings(
      {
        ...settings,
        ...(selectedPreset?.values ?? {}),
        ...next
      },
      settings
    );

    const previousHotkey = settings.hotkey;
    settings = {
      hotkey: candidateHotkey,
      audioSourceMode: devMode ? audioSourceMode : audioSourceMode === "global-output" ? "global-output" : "global-input",
      captureId,
      modelMode,
      modelId,
      keepOverlayVisible,
      autoTypeOutput,
      removeExpressions,
      uiFontSize,
      devMode,
      overlayViewMode: settings.overlayViewMode,
      overlayFullWidth: settings.overlayFullWidth,
      overlayFullHeight: settings.overlayFullHeight,
      overlayX: settings.overlayX,
      overlayY: settings.overlayY,
      settingsWindowWidth: settings.settingsWindowWidth,
      settingsWindowHeight: settings.settingsWindowHeight,
      settingsWindowX: settings.settingsWindowX,
      settingsWindowY: settings.settingsWindowY,
      whisperStepMs: whisperDevSettings.whisperStepMs,
      whisperLengthMs: whisperDevSettings.whisperLengthMs,
      whisperKeepMs: whisperDevSettings.whisperKeepMs,
      whisperThreads: whisperDevSettings.whisperThreads,
      whisperMaxTokens: whisperDevSettings.whisperMaxTokens,
      whisperBeamSize: whisperDevSettings.whisperBeamSize,
      whisperVadThreshold: whisperDevSettings.whisperVadThreshold,
      whisperFreqThreshold: whisperDevSettings.whisperFreqThreshold,
      processingMethodId,
      whisperPresetId,
      whisperCustomPresets
    };

    const registered = registerHotkey(candidateHotkey);
    if (!registered) {
      settings.hotkey = previousHotkey;
      registerHotkey(previousHotkey);
      return { ok: false, error: "Hotkey could not be registered. Try another combination." };
    }

    writeSettings();
    refreshTrayMenu();
    emitOverlayState();
    await updateSettingsWindows();
    return { ok: true, settings };
  });

  ipcMain.handle("zenoa:copy-overlay-text", () => {
    if (latestOverlayText.trim().length > 0) {
      clipboard.writeText(latestOverlayText);
      return { ok: true, copied: true };
    }
    return { ok: true, copied: false };
  });

  ipcMain.handle("zenoa:toggle-dictation", async () => {
    await toggleDictation();
    return { ok: true, listening: isListening };
  });

  ipcMain.handle("zenoa:set-overlay-view-mode", (_event: unknown, mode: OverlayViewMode) => {
    if (mode === "full" || mode === "mini") {
      setOverlayViewMode(mode);
    }
    return { ok: true, mode: overlayViewMode };
  });

  ipcMain.handle("zenoa:open-settings", async () => {
    if (!settingsWindow) {
      settingsWindow = createSettingsWindow();
    }
    settingsWindow.show();
    settingsWindow.focus();
    await updateSettingsWindows();
    return { ok: true };
  });

  ipcMain.handle("zenoa:open-overlay", () => {
    showOverlay();
    refreshTrayMenu();
    return { ok: true };
  });

  ipcMain.handle("zenoa:hide-overlay", () => {
    hideOverlay();
    refreshTrayMenu();
    return { ok: true };
  });

  ipcMain.handle("zenoa:open-output-folder", async () => {
    const outputDir = getOutputDirPath();
    fs.mkdirSync(outputDir, { recursive: true });
    const error = await shell.openPath(outputDir);
    return { ok: error.length === 0, error };
  });

  ipcMain.handle("zenoa:close-settings", () => {
    settingsWindow?.close();
    return { ok: true };
  });

  ipcMain.handle("zenoa:download-model", async (_event: unknown, modelId: string) => {
    const result = await downloadModel(modelId);
    settingsWindow?.webContents.send("zenoa:dev-models-updated", { devModels: getDevModelsWithState() });
    return result;
  });
}

async function bootstrap(): Promise<void> {
  app.setAppUserModelId("Zenoa");
  settings = readSettings();
  cleanupEphemeralRuntimeData();
  cleanupProcessingLogsWhenNotInDevMode();
  overlayViewMode = "mini";
  settings.overlayViewMode = "mini";
  overlayFullSize = {
    width: settings.overlayFullWidth,
    height: settings.overlayFullHeight
  };
  whisperRuntime = new WhisperRuntime({
    repoRoot: app.getAppPath(),
    tempDir: path.join(getRuntimeRootPath(), "tmp"),
    modelDirs: getWhisperModelSearchDirs()
  });

  overlayWindow = createOverlayWindow();
  emitOverlayState();
  await ensureDefaultModelReadyAtLaunch();

  tray = new Tray(createTrayIcon());
  tray.on("double-click", () => {
    if (!overlayWindow) {
      return;
    }
    if (overlayWindow.isVisible()) {
      hideOverlay();
    } else {
      showOverlay();
    }
    refreshTrayMenu();
  });

  const registered = registerHotkey(settings.hotkey);
  if (!registered) {
    settings.hotkey = DEFAULT_SETTINGS.hotkey;
    registerHotkey(settings.hotkey);
    writeSettings();
  }

  refreshTrayMenu();
  registerIpcHandlers();
}

app.on("window-all-closed", () => {
  // Keep tray utility running.
});

app.on("before-quit", () => {
  if (settingsWriteTimer) {
    clearTimeout(settingsWriteTimer);
    settingsWriteTimer = null;
    writeSettings();
  }
  clearWhisperPoller();
  globalShortcut.unregisterAll();
  if (activeDictationSessionId) {
    endDictationLogSession("app_quit");
  }
});

ensureLocalRuntimePaths();
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (overlayWindow) {
      showOverlay();
      refreshTrayMenu();
      return;
    }
    if (settingsWindow) {
      settingsWindow.show();
      settingsWindow.focus();
    }
  });
  app.whenReady().then(() => bootstrap());
}

