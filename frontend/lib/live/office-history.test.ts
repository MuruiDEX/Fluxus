import { expect, it, vi } from "vitest";
import { ApiError, type OfficeObservation } from "@/lib/api";
import { OfficeHistory } from "./office-history";

const event = (n: number) => ({id: String(n), occurredAt: new Date(n * 1000).toISOString()} as OfficeObservation);

it("keeps a continuous server-ordered window over a reconnect burst and a tail retry", async () => {
  let top = 128;
  let fail = false;
  const read = vi.fn(async (cursor: string | null) => {
    if (fail) throw new Error("offline");
    const start = cursor ? Number(cursor) : top;
    const items = Array.from({length: Math.min(50, start)}, (_, i) => event(start - i));
    return {items: [items[0], ...items], nextCursor: start > 50 ? String(start - 50) : null};
  });
  const history = new OfficeHistory(read);
  await history.refresh();
  await history.older();
  expect(history.snapshot().items).toHaveLength(100);
  top += 62;
  await history.refresh();
  expect(history.snapshot().items).toHaveLength(162);
  fail = true;
  await history.older();
  expect(history.snapshot()).toMatchObject({nextCursor: "28", olderError: true});
  fail = false;
  await history.older();
  expect(history.snapshot().items.map(item => item.id)).toEqual(Array.from({length:190}, (_, i) => String(190 - i)));
  expect(history.snapshot().nextCursor).toBeNull();
  const count = read.mock.calls.length;
  await history.older();
  expect(read).toHaveBeenCalledTimes(count);
});

it("ignores an abandoned request and clears retained data on authorization failure", async () => {
  let resolve!: (page: {items: OfficeObservation[]; nextCursor: null}) => void;
  const pending = new Promise<{items: OfficeObservation[]; nextCursor: null}>(r => { resolve = r; });
  const read = vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValueOnce({items:[event(2)], nextCursor:null, attempts:[{generation:2, confirmedCost:"0.13"}]})
    .mockRejectedValueOnce(new ApiError({status:403,code:"forbidden",message:"Forbidden"}));
  const history = new OfficeHistory(read);
  const abandoned = history.refresh();
  history.abort();
  await history.refresh();
  resolve({items:[event(1)], nextCursor:null});
  await abandoned;
  expect(history.snapshot().items).toEqual([event(2)]);
  expect(history.snapshot().attempts).toHaveLength(1);
  await history.refresh();
  expect(history.snapshot().items).toEqual([]);
  expect(history.snapshot().attempts).toBeNull();
});

it("publishes a reconnect gap only after it reaches the retained window", async () => {
  const read = vi.fn()
    .mockResolvedValueOnce({items: [event(2), event(1)], nextCursor: "tail", attempts:[{generation:1}]})
    .mockResolvedValueOnce({items: [event(6), event(5)], nextCursor: "bridge"})
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({items: [event(6), event(5)], nextCursor: "bridge", attempts:[{generation:2}]})
    .mockResolvedValueOnce({items: [event(4), event(3)], nextCursor: "more"})
    .mockResolvedValueOnce({items: [event(2), event(1)], nextCursor: "tail"});
  const history = new OfficeHistory(read);
  await history.refresh();
  await history.refresh();
  expect(history.snapshot()).toMatchObject({items: [event(2), event(1)], refreshError: true, nextCursor: "tail"});
  await history.refresh();
  expect(history.snapshot().items.map(item => item.id)).toEqual(["6", "5", "4", "3", "2", "1"]);
  expect(history.snapshot().attempts).toEqual([{generation:2}]);
});

it("uses the server order and updates a moved approval projection only once", async () => {
  const approval = {...event(1), kind: "approval_decided", status: "approved"};
  const moved = {...approval, occurredAt: event(5).occurredAt};
  const read = vi.fn()
    .mockResolvedValueOnce({items: [event(3), event(2), approval], nextCursor: "older"})
    .mockResolvedValueOnce({items: [moved, event(3)], nextCursor: "head"});
  const history = new OfficeHistory(read);
  await history.refresh();
  await history.refresh();
  expect(history.snapshot()).toMatchObject({items: [moved, event(3), event(2)], nextCursor: "older"});
});

it("can retry an initial read and stops at an empty end of history", async () => {
  const read = vi.fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({items: [], nextCursor: null});
  const history = new OfficeHistory(read);
  await history.refresh();
  expect(history.snapshot()).toMatchObject({loaded: false, refreshError: true});
  await history.refresh();
  await history.older();
  expect(read).toHaveBeenCalledTimes(2);
  expect(history.snapshot()).toMatchObject({loaded: true, refreshError: false, items: [], nextCursor: null});
});
