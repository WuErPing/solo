import { expect, it } from "vitest";
import { readWorkerReply, workerDocument, workerRequest } from "./preview-worker-protocol";

it("keeps user text out of the renderer document and escapes it as data", () => {
  const doc = workerDocument('const s="</script>";');
  expect(doc.match(/<\/script>/g)).toHaveLength(1);
  expect(doc).toContain("default-src 'none'");
  const task = { kind: "math", tex: '");</script><img onerror="boom">', display: false } as const;
  const call = workerRequest(1, task);
  expect(call).not.toContain("<");
  expect(JSON.parse(call.slice(call.indexOf(",") + 1, call.indexOf(");true")))).toEqual(task);
});

it("rejects unexpected output and invalid geometry", () => {
  expect(readWorkerReply("oops")).toBeNull();
  expect(readWorkerReply(JSON.stringify({id: 2, result: {widthPx: -1, heightPx: 2, xml: "<svg />"}})))
    .toEqual({ id: 2, result: null });
});
