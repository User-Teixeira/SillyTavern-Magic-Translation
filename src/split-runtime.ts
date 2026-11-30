import { SplitOptions, SplitTranslation, SplitPreview } from './split-translation.js';
import { ProtectedRange } from './split-protection.js';

export interface SplitMessage {
  mes: string;
  is_user?: boolean;
  is_system?: boolean;
  swipe_id?: number;
}

export interface SplitHost {
  enabled: () => boolean;
  automatic: () => boolean;
  options: () => SplitOptions;
  chatId: () => unknown;
  message: (id: number) => SplitMessage | undefined;
  source: (message: SplitMessage) => string;
  protection?: () => ProtectedRange[];
  translator: (id: number) => (source: string, previous: string, signal: AbortSignal) => Promise<string | null>;
  started: (id: number, controller: AbortController) => void;
  ended: (id: number, controller: AbortController) => void;
  preview: (id: number, text: string, status: string, view?: SplitPreview) => void;
  clearPreview: (id: number) => void;
  save: (id: number, text: string) => Promise<void>;
  done: (id: number, automatic: boolean) => void;
  error: (error: unknown) => void;
}

interface Job {
  id: number;
  chatId: unknown;
  message: SplitMessage;
  swipeId: number | undefined;
  queue: SplitTranslation;
  source?: string;
  displaySnapshot?: string;
  result: Promise<boolean>;
}

/** Owns message/chat identity, event deduplication and cancellation; has no DOM dependency. */
export class SplitRuntime {
  private jobs = new Map<number, Job>();
  private handled = new WeakMap<SplitMessage, { source: string; swipeId: number | undefined }>();
  private generation?: { type: string; cancelled: boolean; deferred: boolean; message?: SplitMessage };

  constructor(private host: SplitHost) {}

  generationStarted(type: string, dryRun = false): void {
    if (dryRun || !['normal', 'regenerate', 'swipe', 'continue'].includes(type)) return;
    this.cancelAll();
    this.generation = { type, cancelled: false, deferred: false };
  }

  stream(text: string, id: number, type: string): void {
    if (
      !this.host.enabled() ||
      !this.host.automatic() ||
      !this.generation ||
      this.generation.cancelled ||
      this.generation.deferred ||
      this.generation.type !== type
    )
      return;
    const message = this.host.message(id);
    if (!message || message.is_user || message.is_system) return;
    this.generation.message = message;
    let job = this.jobs.get(id);
    if (!job) job = this.start(id, true);
    if (!job) return;
    if (!this.owns(job) || !job.queue.update(text)) {
      // A genuine source rewrite invalidates that job, not the rest of the stream.
      // Start from the newest snapshot immediately; cancelled replies cannot commit.
      this.cancelJob(job);
      const replacement = this.start(id, true);
      replacement?.queue.update(text);
    }
  }

  rendered(id: number): boolean {
    if (!this.host.enabled() || !this.host.automatic()) return false;
    const message = this.host.message(id);
    if (!message || message.is_user || message.is_system) return false;
    if (this.generation?.cancelled && (!this.generation.message || this.generation.message === message)) return true;
    const source = this.host.source(message);
    const handled = this.handled.get(message);
    if (!this.jobs.has(id) && handled?.source === source && handled.swipeId === message.swipe_id) return true;
    void this.finish(id, true);
    return true;
  }

  translate(id: number): Promise<boolean> {
    return this.finish(id, false);
  }

  wait(id: number): Promise<boolean> {
    return this.jobs.get(id)?.result ?? Promise.resolve(false);
  }

  stop(id: number): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (this.generation && job.source === undefined) this.generation.cancelled = true;
    this.handled.set(job.message, { source: this.host.source(job.message), swipeId: job.swipeId });
    this.cancelJob(job);
    return true;
  }

  stopGeneration(id?: number): void {
    if (this.generation) {
      this.generation.cancelled = true;
      if (id !== undefined) this.generation.message = this.host.message(id);
    }
    for (const job of [...this.jobs.values()]) this.stop(job.id);
  }

  cancelAll(): void {
    for (const job of [...this.jobs.values()]) this.cancelJob(job);
    this.generation = undefined;
  }

  invalidate(id: number): void {
    const message = this.host.message(id);
    if (this.generation?.cancelled && (!this.generation.message || this.generation.message === message))
      this.generation = undefined;
    if (message) this.handled.delete(message);
    const job = this.jobs.get(id);
    if (job) this.cancelJob(job);
  }

  private owns(job: Job): boolean {
    return (
      this.jobs.get(job.id) === job &&
      this.host.chatId() === job.chatId &&
      this.host.message(job.id) === job.message &&
      job.message.swipe_id === job.swipeId
    );
  }

  private cancelJob(job: Job): void {
    job.queue.abort();
    if (this.jobs.get(job.id) !== job) return;
    this.jobs.delete(job.id);
    this.host.clearPreview(job.id);
    this.host.ended(job.id, job.queue.controller);
  }

  private start(id: number, automatic: boolean): Job | undefined {
    const message = this.host.message(id);
    if (!message) return;
    const translate = this.host.translator(id);
    const queue = new SplitTranslation(
      this.host.options(),
      {
        translate,
        progress: (text, _completed, total, view) => {
          if (this.owns(job) && (message as any).extra?.display_text === job.displaySnapshot)
            this.host.preview(id, text, `Translated ${view.translatedParts}/${total} parts`, view);
        },
        error: (error) => {
          if (!this.owns(job)) return;
          if (job.source === undefined && this.generation) this.generation.deferred = true;
          if (job.source !== undefined) {
            this.handled.set(message, { source: job.source, swipeId: job.swipeId });
          }
          this.host.error(error);
        },
      },
      this.host.protection?.(),
    );
    const job: Job = {
      id,
      chatId: this.host.chatId(),
      message,
      swipeId: message.swipe_id,
      queue,
      displaySnapshot: (message as any).extra?.display_text,
      result: Promise.resolve(false),
    };
    this.jobs.set(id, job);
    this.host.started(id, queue.controller);
    job.result = queue.completion.then(async (text) => {
      try {
        if (
          text === null ||
          !this.owns(job) ||
          job.source === undefined ||
          this.host.source(message) !== job.source ||
          (message as any).extra?.display_text !== job.displaySnapshot ||
          queue.controller.signal.aborted
        )
          return false;
        await this.host.save(id, text);
        if (!this.owns(job) || queue.controller.signal.aborted) return false;
        this.handled.set(message, { source: job.source, swipeId: job.swipeId });
        this.host.done(id, automatic);
        return true;
      } catch (error) {
        this.host.error(error);
        return false;
      } finally {
        if (this.jobs.get(id) === job) {
          this.jobs.delete(id);
          this.host.clearPreview(id);
          this.host.ended(id, queue.controller);
        }
      }
    });
    return job;
  }

  private async finish(id: number, automatic: boolean): Promise<boolean> {
    const message = this.host.message(id);
    if (!message) return false;
    const source = this.host.source(message);
    let job = this.jobs.get(id);
    if (job?.source === source && this.owns(job)) return job.result;
    if (job && (!this.owns(job) || (job.source !== undefined && job.source !== source) || !job.queue.accepts(source))) {
      this.cancelJob(job);
      job = undefined;
    }
    if (!job) job = this.start(id, automatic);
    if (!job) return false;
    job.source = source;
    job.queue.update(source, true);
    return job.result;
  }
}
