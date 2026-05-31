import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile as execFileCallback, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";

import type { WhisperCaptureDevice, WhisperStreamPullResponse } from "../shared/overlayWhisperTypes.js";

const SUPPORTED_WHISPER_MODEL_IDS = new Set([
  "whisper-tiny-en",
  "whisper-tiny",
  "whisper-base-en",
  "whisper-small-en",
  "whisper-medium-en",
  "whisper-base",
  "whisper-small",
  "whisper-medium"
]);

const execFile = promisify(execFileCallback);

export interface WhisperRuntimeOptions {
  repoRoot?: string;
  tempDir?: string;
  modelDirs?: string[];
  log?: (level: "debug" | "info" | "warn" | "error", scope: string, message: string, data?: unknown) => void;
}

export interface WhisperStreamTuningOptions {
  stepMs?: number;
  lengthMs?: number;
  keepMs?: number;
  threads?: number;
  maxTokens?: number;
  beamSize?: number;
  vadThreshold?: number;
  freqThreshold?: number;
}

export class WhisperRuntime {
  private whisperStreamProcess: ChildProcess | null = null;
  private whisperStreamOutputPath = "";
  private whisperStreamReadOffset = 0;
  private whisperStreamLastStatus = "";
  private whisperStreamLastError = "";
  private whisperStreamRecentLogs: string[] = [];
  private whisperNativeLogSampleCount = 0;
  private whisperDeltaLogSampleCount = 0;

  constructor(private readonly options: WhisperRuntimeOptions = {}) {}

  normalizeWhisperModelId(value: string | undefined | null): string | null {
    if (typeof value !== "string") {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    return SUPPORTED_WHISPER_MODEL_IDS.has(trimmed) ? trimmed : null;
  }

  resolveWhisperRuntimeRoot(): string {
    const repoRoot = this.resolveRepoRoot();
    const asRuntimeRoot = path.join(repoRoot, "whisper");
    if (this.hasWhisperRuntimeLayout(asRuntimeRoot)) {
      return asRuntimeRoot;
    }
    if (this.hasWhisperRuntimeLayout(repoRoot)) {
      return repoRoot;
    }
    return asRuntimeRoot;
  }

  resolveWhisperCliPath(): string | null {
    const runtimeRoot = this.resolveWhisperRuntimeRoot();
    const candidates = [path.join(runtimeRoot, "bin/whisper-cli.exe"), path.join(runtimeRoot, "bin/main.exe")];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  resolveWhisperUpstreamStreamPath(): string | null {
    const runtimeRoot = this.resolveWhisperRuntimeRoot();
    const candidates = [path.join(runtimeRoot, "bin/whisper-stream.exe"), path.join(runtimeRoot, "bin/stream.exe")];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  resolveWhisperOverlayStreamPath(): string | null {
    const runtimeRoot = this.resolveWhisperRuntimeRoot();
    const candidates = [path.join(runtimeRoot, "bin/whisper-overlay-stream.exe")];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  resolveWhisperStreamPath(): string | null {
    return this.resolveWhisperOverlayStreamPath() ?? this.resolveWhisperUpstreamStreamPath();
  }

  resolveWhisperModelPath(preferredModelId?: string): string | null {
    const runtimeRoot = this.resolveWhisperRuntimeRoot();
    const modelDirs = this.resolveWhisperModelDirs(runtimeRoot);
    const modelFileMap: Record<string, string[]> = {
      "whisper-tiny": ["ggml-tiny.bin", "ggml-tiny.en.bin"],
      "whisper-tiny-en": ["ggml-tiny.en.bin", "ggml-tiny.bin"],
      "whisper-medium": ["ggml-medium.bin", "ggml-medium.en.bin"],
      "whisper-medium-en": ["ggml-medium.en.bin", "ggml-medium.bin"],
      "whisper-small": ["ggml-small.bin", "ggml-small.en.bin"],
      "whisper-small-en": ["ggml-small.en.bin", "ggml-small.bin"],
      "whisper-base": ["ggml-base.bin", "ggml-base.en.bin"],
      "whisper-base-en": ["ggml-base.en.bin", "ggml-base.bin"],
      fallback: ["ggml-medium.bin", "ggml-medium.en.bin", "ggml-small.en.bin", "ggml-small.bin", "ggml-base.en.bin", "ggml-base.bin", "ggml-tiny.en.bin"]
    };
    const toPaths = (fileNames: string[]): string[] => modelDirs.flatMap((dirPath) => fileNames.map((fileName) => path.join(dirPath, fileName)));
    const candidates = [
      ...(preferredModelId ? toPaths(modelFileMap[preferredModelId] ?? []) : []),
      ...toPaths(modelFileMap.fallback ?? [])
    ];
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) {
        continue;
      }
      try {
        const stats = fs.statSync(candidate);
        if (stats.size > 10 * 1024 * 1024) {
          return candidate;
        }
      } catch {
        // keep scanning candidates
      }
    }
    return null;
  }

  private resolveWhisperModelDirs(runtimeRoot: string): string[] {
    const configuredDirs = Array.isArray(this.options.modelDirs)
      ? this.options.modelDirs.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
    const dirs = [...configuredDirs, path.join(runtimeRoot, "models")];
    const repoRoot = this.resolveRepoRoot();
    if (repoRoot.toLowerCase().endsWith(".asar")) {
      const resourcesDir = path.dirname(repoRoot);
      dirs.unshift(path.join(resourcesDir, "models"));
    }
    return Array.from(new Set(dirs.map((dirPath) => path.normalize(dirPath))));
  }

  parseWhisperCaptureDevices(raw: string): WhisperCaptureDevice[] {
    const devices: WhisperCaptureDevice[] = [];
    const regex = /Capture device #(\d+):\s+'([^']+)'/g;
    let match: RegExpExecArray | null = null;
    while ((match = regex.exec(raw)) !== null) {
      const id = Number(match[1]);
      const label = String(match[2] ?? "").trim();
      if (Number.isFinite(id) && label.length > 0 && !devices.some((item) => item.id === id)) {
        devices.push({ id, label });
      }
    }
    const playbackRegex = /Playback device #(\d+):\s+'([^']+)'/g;
    while ((match = playbackRegex.exec(raw)) !== null) {
      const playbackIndex = Number(match[1]);
      const label = String(match[2] ?? "").trim();
      if (!Number.isFinite(playbackIndex) || label.length === 0) {
        continue;
      }
      const encodedLoopbackId = -1000 - playbackIndex;
      if (!devices.some((item) => item.id === encodedLoopbackId)) {
        devices.push({ id: encodedLoopbackId, label: `${label} (System Loopback)` });
      }
    }
    return devices;
  }

  async listWhisperStreamCaptureDevices(): Promise<WhisperCaptureDevice[]> {
    const streamPath = this.resolveWhisperOverlayStreamPath() ?? this.resolveWhisperUpstreamStreamPath();
    if (!streamPath) {
      return [];
    }
    const tempMissingModelPath = path.join(this.resolveTempDir(), `aioverlay-whisper-missing-${Date.now()}.bin`);
    const args = ["-c", "-1", "-m", tempMissingModelPath, "-t", "1", "-l", "en", "--step", "800", "--length", "1200", "--keep", "100"];

    try {
      const { stdout, stderr } = await execFile(streamPath, args, {
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 1024 * 1024
      });
      return this.parseWhisperCaptureDevices(`${stdout}\n${stderr}`);
    } catch (error) {
      const output = (() => {
        if (!error || typeof error !== "object") {
          return "";
        }
        const withOutput = error as { stdout?: string | Buffer; stderr?: string | Buffer };
        const stdout = typeof withOutput.stdout === "string" ? withOutput.stdout : withOutput.stdout?.toString("utf8") ?? "";
        const stderr = typeof withOutput.stderr === "string" ? withOutput.stderr : withOutput.stderr?.toString("utf8") ?? "";
        return `${stdout}\n${stderr}`;
      })();
      return this.parseWhisperCaptureDevices(output);
    }
  }

  readWhisperStreamOutputDelta(): string {
    if (!this.whisperStreamOutputPath || !fs.existsSync(this.whisperStreamOutputPath)) {
      return "";
    }
    const stats = fs.statSync(this.whisperStreamOutputPath);
    if (stats.size < this.whisperStreamReadOffset) {
      this.whisperStreamReadOffset = 0;
    }
    if (stats.size === this.whisperStreamReadOffset) {
      return "";
    }
    const bytesToRead = stats.size - this.whisperStreamReadOffset;
    if (bytesToRead <= 0) {
      return "";
    }
    const fd = fs.openSync(this.whisperStreamOutputPath, "r");
    try {
      const buffer = Buffer.alloc(bytesToRead);
      fs.readSync(fd, buffer, 0, bytesToRead, this.whisperStreamReadOffset);
      this.whisperStreamReadOffset = stats.size;
      return buffer.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  }

  stopWhisperStreamProcess(): void {
    if (this.whisperStreamProcess && !this.whisperStreamProcess.killed) {
      try {
        this.whisperStreamProcess.kill();
      } catch {
        // no-op
      }
    }
    this.whisperStreamProcess = null;
    this.whisperStreamLastStatus = "";
  }

  async startWhisperStreamProcess(
    captureId: number,
    sourceLabel: string,
    modelId?: string,
    tuning: WhisperStreamTuningOptions = {}
  ): Promise<void> {
    const streamPath = this.resolveWhisperStreamPath();
    if (!streamPath) {
      throw new Error("whisper-stream binary not found in whisper runtime bin folder.");
    }
    const modelPath = this.resolveWhisperModelPath(modelId);
    if (!modelPath) {
      throw new Error("Whisper model not found. Install/download a model and try again.");
    }

    this.stopWhisperStreamProcess();
    this.whisperStreamLastError = "";
    this.whisperStreamLastStatus = `Starting: ${sourceLabel}`;
    this.whisperStreamRecentLogs = [];
    this.whisperNativeLogSampleCount = 0;
    this.whisperDeltaLogSampleCount = 0;

    const selectedCaptureId = Number.isFinite(captureId) ? captureId : -1;
    const tempDir = path.join(this.resolveTempDir(), "aioverlay-whisper-stream");
    fs.mkdirSync(tempDir, { recursive: true });
    this.whisperStreamOutputPath = path.join(
      tempDir,
      `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${String(selectedCaptureId).replace("-", "n")}.txt`
    );
    fs.writeFileSync(this.whisperStreamOutputPath, "", "utf8");
    this.whisperStreamReadOffset = 0;

    const stepMs = String(tuning.stepMs ?? 2000);
    const lengthMs = String(tuning.lengthMs ?? 6000);
    const keepMs = String(tuning.keepMs ?? 300);
    const threads = String(tuning.threads ?? 8);
    const maxTokens = String(tuning.maxTokens ?? 64);
    const beamSize = String(tuning.beamSize ?? 5);
    const vadThreshold = String(tuning.vadThreshold ?? 0.6);
    const freqThreshold = String(tuning.freqThreshold ?? 100);
    const args = [
      "-m",
      modelPath,
      "-t",
      threads,
      "-l",
      "en",
      "--step",
      stepMs,
      "--length",
      lengthMs,
      "--keep",
      keepMs,
      "-mt",
      maxTokens,
      "-bs",
      beamSize,
      "-vth",
      vadThreshold,
      "-fth",
      freqThreshold,
      "-f",
      this.whisperStreamOutputPath,
      "-c",
      String(selectedCaptureId)
    ];

    this.log("info", "electron.whisper.stream", "start", {
      streamPath,
      modelPath,
      captureId: selectedCaptureId,
      sourceLabel,
      modelId: modelId ?? null,
      args
    });

    const child = spawn(streamPath, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    this.whisperStreamProcess = child;

    child.stderr.on("data", (chunk: Buffer | string) => {
      const raw = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.pushWhisperStreamLogs(raw);
    });

    child.stdout.on("data", (chunk: Buffer | string) => {
      const raw = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      this.pushWhisperStreamLogs(raw);
    });

    child.on("close", (code, signal) => {
      if (code !== 0 && code !== null) {
        this.whisperStreamLastError = `whisper-stream exited (${code}${signal ? `, ${signal}` : ""})`;
      }
      this.log("info", "electron.whisper.stream", "closed", {
        code,
        signal,
        lastStatus: this.whisperStreamLastStatus,
        lastError: this.whisperStreamLastError || null
      });
      this.whisperStreamProcess = null;
    });

    const started = await new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(true);
        }
      }, 1100);

      child.once("error", () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(false);
      });
      child.once("exit", () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(false);
      });
    });

    if (started) {
      return;
    }
    this.stopWhisperStreamProcess();
    const tail = this.whisperStreamRecentLogs.slice(-8).join(" | ");
    throw new Error(`whisper-stream exited early (${selectedCaptureId})${tail ? `: ${tail}` : ""}`);
  }

  async transcribeWavWithWhisperCpp(wavBytes: Uint8Array): Promise<string> {
    const cliPath = this.resolveWhisperCliPath();
    if (!cliPath) {
      throw new Error("whisper.cpp binary not found in whisper runtime bin folder.");
    }
    const modelPath = this.resolveWhisperModelPath();
    if (!modelPath) {
      throw new Error("Whisper model not found. Install/download a model and try again.");
    }

    const tempDir = path.join(this.resolveTempDir(), "aioverlay-whisper");
    fs.mkdirSync(tempDir, { recursive: true });
    const tempWavPath = path.join(tempDir, `chunk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.wav`);
    fs.writeFileSync(tempWavPath, Buffer.from(wavBytes));

    try {
      const { stdout, stderr } = await execFile(
        cliPath,
        ["-m", modelPath, "-f", tempWavPath, "-nt", "-np", "-l", "en", "-t", "8", "-sns", "-nth", "0.55", "-lpt", "-1.0"],
        {
          windowsHide: true,
          timeout: 20000,
          maxBuffer: 1024 * 1024
        }
      );
      if (stderr && stderr.trim().length > 0) {
        this.log("debug", "electron.whisper.cli", "stderr", { stderr: stderr.trim() });
      }
      return stdout.trim();
    } finally {
      try {
        fs.unlinkSync(tempWavPath);
      } catch {
        // no-op
      }
    }
  }

  pullWhisperStream(): WhisperStreamPullResponse {
    const delta = this.readWhisperStreamOutputDelta();
    if (delta.trim().length > 0 && this.whisperDeltaLogSampleCount < 200) {
      this.whisperDeltaLogSampleCount += 1;
      this.log("debug", "electron.whisper.delta", "pull_delta", {
        sampleIndex: this.whisperDeltaLogSampleCount,
        chars: delta.length,
        preview: this.clipForLog(delta.trim(), 320),
        running: this.whisperStreamProcess !== null,
        status: this.whisperStreamLastStatus || null,
        error: this.whisperStreamLastError || null
      });
    }
    return {
      text: delta,
      running: this.whisperStreamProcess !== null,
      status: this.whisperStreamLastStatus,
      error: this.whisperStreamLastError
    };
  }

  private resolveRepoRoot(): string {
    if (this.options.repoRoot && this.options.repoRoot.trim().length > 0) {
      return this.options.repoRoot;
    }
    const fromDist = path.resolve(__dirname, "../../../../");
    const fromSource = path.resolve(__dirname, "../../..");
    const candidates = [process.cwd(), fromSource, fromDist];

    for (const candidate of candidates) {
      if (this.hasWhisperRuntimeLayout(path.join(candidate, "whisper")) || this.hasWhisperRuntimeLayout(candidate)) {
        return candidate;
      }
    }

    for (const candidate of candidates) {
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        return candidate;
      }
    }
    return process.cwd();
  }

  private hasWhisperRuntimeLayout(candidateRoot: string): boolean {
    return fs.existsSync(path.join(candidateRoot, "bin")) && fs.existsSync(path.join(candidateRoot, "models"));
  }

  private resolveTempDir(): string {
    if (this.options.tempDir && this.options.tempDir.trim().length > 0) {
      return this.options.tempDir;
    }
    return process.env.TEMP ?? process.env.TMP ?? os.tmpdir();
  }

  private clipForLog(value: string, maxLength = 220): string {
    if (value.length <= maxLength) {
      return value;
    }
    return `${value.slice(0, maxLength)}...`;
  }

  private pushWhisperStreamLogs(raw: string): void {
    const ansiRegex = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");
    const cleaned = raw.replace(ansiRegex, "").replace(/\r/g, "\n");
    const lines = cleaned
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return;
    }
    this.whisperStreamRecentLogs.push(...lines);
    if (this.whisperStreamRecentLogs.length > 80) {
      this.whisperStreamRecentLogs = this.whisperStreamRecentLogs.slice(-80);
    }
    this.whisperStreamLastStatus = lines[lines.length - 1] ?? this.whisperStreamLastStatus;
    if (this.whisperNativeLogSampleCount < 200) {
      this.whisperNativeLogSampleCount += 1;
      this.log("debug", "electron.whisper.native", "stream_log", {
        sampleIndex: this.whisperNativeLogSampleCount,
        lineCount: lines.length,
        tailLines: lines.slice(-4).map((line) => this.clipForLog(line, 260))
      });
    }
  }

  private log(level: "debug" | "info" | "warn" | "error", scope: string, message: string, data?: unknown) {
    this.options.log?.(level, scope, message, data);
  }
}
