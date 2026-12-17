// AI-generated code (Claude, an AI agent): start. Review before use or submission.
// Talks to the RemoteControlServer built into the Mixxx fork
// (src/remote/remotecontrolserver.cpp): newline-delimited JSON over TCP.

import net from "node:net";

export type ControlKey = [group: string, key: string];
export type ControlSet = [group: string, key: string, value: number];

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export interface MixxxClientOptions {
  host?: string;
  port?: number;
  token?: string;
  timeoutMs?: number;
}

export class MixxxClient {
  private socket: net.Socket | null = null;
  private connecting: Promise<void> | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  readonly host: string;
  readonly port: number;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: MixxxClientOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 47800;
    this.token = options.token || undefined;
    this.timeoutMs = options.timeoutMs ?? 3000;
  }

  get connected(): boolean {
    return this.socket !== null && !this.socket.destroyed;
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setNoDelay(true);
      socket.setEncoding("utf8");
      const onError = (err: Error) => {
        socket.destroy();
        reject(
          new Error(
            `Cannot reach Mixxx at ${this.host}:${this.port} (${err.message}). ` +
              "Is the Claude-enabled Mixxx build running?",
          ),
        );
      };
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        this.socket = socket;
        socket.on("data", (chunk: string) => this.onData(chunk));
        socket.on("error", () => socket.destroy());
        socket.on("close", () => this.onClose());
        resolve();
      });
    }).finally(() => {
      this.connecting = null;
    });
    await this.connecting;
    if (this.token) {
      await this.request({ cmd: "auth", token: this.token });
    }
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message);
      else pending.reject(new Error(`Mixxx: ${message.error ?? "request failed"}`));
    }
  }

  private onClose() {
    this.socket = null;
    this.buffer = "";
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Connection to Mixxx closed"));
    }
    this.pending.clear();
  }

  async request(body: Record<string, unknown>): Promise<any> {
    if (body.cmd !== "auth") await this.ensureConnected();
    const socket = this.socket;
    if (!socket) throw new Error("Not connected to Mixxx");
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Mixxx did not answer "${String(body.cmd)}" in ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(JSON.stringify({ ...body, id }) + "\n");
    });
  }

  async ping(): Promise<{ version: string; numDecks: number }> {
    return this.request({ cmd: "ping" });
  }

  /** Read many controls at once. Missing controls come back as null. */
  async get(controls: ControlKey[]): Promise<(number | null)[]> {
    if (controls.length === 0) return [];
    const result = await this.request({ cmd: "get", controls });
    return result.values;
  }

  async getOne(group: string, key: string): Promise<number | null> {
    const [value] = await this.get([[group, key]]);
    return value;
  }

  async set(controls: ControlSet[]): Promise<{ applied: number; rejected?: ControlKey[] }> {
    if (controls.length === 0) return { applied: 0 };
    return this.request({ cmd: "set", controls });
  }

  async setOne(group: string, key: string, value: number) {
    return this.set([[group, key, value]]);
  }

  /** Momentary button: press then release, as a controller would. */
  async press(group: string, key: string) {
    await this.set([[group, key, 1]]);
    await this.set([[group, key, 0]]);
  }

  async load(group: string, location: string, play = false) {
    return this.request({ cmd: "load", group, location, play });
  }

  async track(group: string): Promise<{
    loaded: boolean;
    trackId?: number | null;
    artist?: string;
    title?: string;
    album?: string;
    genre?: string;
    location?: string;
    bpm?: number | null;
    key?: string;
    duration?: number | null;
  }> {
    return this.request({ cmd: "track", group });
  }

  async list(group?: string): Promise<ControlKey[]> {
    const result = await this.request({ cmd: "list", group: group ?? "" });
    return result.controls;
  }

  close() {
    this.socket?.destroy();
  }
}

// AI-generated code (Claude, an AI agent): end.
