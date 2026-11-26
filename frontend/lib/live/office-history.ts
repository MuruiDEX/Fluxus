import { ApiError, type ObservationPage, type OfficeObservation } from "@/lib/api";

interface WindowState extends ObservationPage {
  loaded: boolean;
  busy: "older" | "refresh" | null;
  olderError: boolean;
  refreshError: boolean;
}

const initial: WindowState = {
  items: [], nextCursor: null, attempts: null, loaded: false, busy: null, olderError: false, refreshError: false,
};

/** One stream per immutable business/project/filter. Server order includes
 * sub-millisecond timestamps and database tie-breaks. Cursors stay opaque. */
export class OfficeHistory {
  private state = initial;
  private listeners = new Set<() => void>();
  private flight: AbortController | null = null;

  constructor(private read: (cursor: string | null, signal: AbortSignal) => Promise<ObservationPage>) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<WindowState>) {
    this.state = {...this.state, ...patch};
    this.listeners.forEach(listener => listener());
  }

  abort = () => {
    this.flight?.abort();
    this.flight = null;
    if (this.state.busy) this.update({busy: null});
  };
  refresh = () => this.load("refresh");
  older = () => this.load("older");

  private async load(direction: "refresh" | "older") {
    const previous = this.state;
    if (this.flight || (direction === "older" && !previous.nextCursor)) return;
    const controller = new AbortController();
    this.flight = controller;
    this.update({busy: direction});
    try {
      const tail = direction === "older";
      let cursor = tail ? previous.nextCursor : null;
      const oldPositions = new Map(previous.items.map((item, index) => [item.id, index]));
      const fresh = new Map<string, OfficeObservation>();
      const visited = new Set<string | null>();
      let overlap = -1;
      let attempts = previous.attempts;
      do {
        if (visited.has(cursor)) throw new Error("History cursor did not advance");
        visited.add(cursor);
        const page = await this.read(cursor, controller.signal);
        if (controller.signal.aborted) return;
        if (cursor === null) attempts = page.attempts;
        for (const item of page.items) {
          const index = oldPositions.get(item.id);
          if (tail && index !== undefined) continue;
          fresh.set(item.id, item);
          if (index !== undefined && previous.items[index].occurredAt === item.occurredAt) {
            overlap = Math.max(overlap, index);
          }
        }
        cursor = page.nextCursor;
        // A burst may push the previous head off the first page. Bridge the
        // gap before publishing, stopping at an unchanged server position.
      } while (!tail && previous.items.length && overlap < 0 && cursor !== null);

      if (cursor !== null && visited.has(cursor)) throw new Error("Repeated history cursor");
      if (tail) {
        this.update({items: [...previous.items, ...fresh.values()], nextCursor: cursor, olderError: false});
      } else {
        const retained = cursor !== null && overlap >= 0 ? previous.items.slice(overlap + 1) : [];
        this.update({
          items: [...fresh.values(), ...retained.filter(item => !fresh.has(item.id))],
          nextCursor: retained.length ? previous.nextCursor : cursor,
          loaded: true, refreshError: false, attempts,
        });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
        this.update({...initial, refreshError: true});
      } else {
        this.update(direction === "older" ? {olderError: true} : {refreshError: true});
      }
    } finally {
      if (this.flight === controller) {
        this.flight = null;
        this.update({busy: null});
      }
    }
  }
}
