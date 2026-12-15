import { ApiError } from "@/lib/api";

// A delta is provisional. Only the server's final thread confirms persistence.
export async function readTurn<T>(body: ReadableStream<Uint8Array>, append: (part: string) => void): Promise<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const frame = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (frame.error) throw new ApiError(frame.error);
        if (frame.thread) return frame.thread;
        if (typeof frame.delta !== "string") throw new Error("Invalid response frame.");
        append(frame.delta);
      }
    }
    throw new Error("Incomplete response.");
  } finally {
    reader.releaseLock();
  }
}
