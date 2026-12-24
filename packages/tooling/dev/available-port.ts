import { createServer } from "node:net";

export async function availableHttpPort(): Promise<number> {
  const server = createServer();
  try {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address !== "string") resolve(address.port);
      else reject(new Error("Could not allocate HTTP port"));
    });
    return await promise;
  } finally {
    server.close();
  }
}
