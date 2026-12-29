import type { CallReply, CallRequest } from "./protocol";

type Implementations<Calls> = { [Method in keyof Calls]: (...args: never[]) => Promise<unknown> };

/** One direction of request/reply calls over a worker message channel. */
export function createCaller<Calls>(send: (request: CallRequest<Calls>) => void) {
  let nextId = 0;
  let closedReason: string | null = null;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  return {
    call<Method extends keyof Calls>(
      method: Method,
      ...args: Calls[Method] extends (...args: infer Args) => Promise<unknown> ? Args : never
    ): Calls[Method] extends (...args: never[]) => infer Result ? Result : never {
      const id = nextId++;
      const { promise, resolve, reject } = Promise.withResolvers<unknown>();
      if (closedReason === null) {
        pending.set(id, { resolve, reject });
        send({ type: "call", id, method, args } as unknown as CallRequest<Calls>);
      } else reject(new Error(closedReason));
      return promise as never;
    },
    receive(reply: CallReply): void {
      const request = pending.get(reply.id);
      pending.delete(reply.id);
      if ("error" in reply) request?.reject(new Error(reply.error));
      else request?.resolve(reply.value);
    },
    close(reason: string): void {
      closedReason = reason;
      for (const { reject } of pending.values()) reject(new Error(reason));
      pending.clear();
    },
  };
}

export async function answerCall<Calls>(
  implementations: Calls,
  request: CallRequest<Calls>,
  send: (reply: CallReply) => void,
): Promise<void> {
  const { id, method, args } = request as unknown as { id: number; method: keyof Calls; args: never[] };
  try {
    send({ type: "reply", id, value: await (implementations as Implementations<Calls>)[method](...args) });
  } catch (error) {
    send({ type: "reply", id, error: error instanceof Error ? error.message : String(error) });
  }
}
