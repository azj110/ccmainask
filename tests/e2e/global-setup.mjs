import { startFullStackServer } from "./full-stack-server.mjs";
import { createServer } from "vite";
import { fileURLToPath } from "node:url";

export default async function globalSetup() {
  const server = await startFullStackServer();
  let vite;
  try {
    vite = await createServer({
      root: fileURLToPath(new URL("../../apps/web/", import.meta.url)),
      server: { host: "127.0.0.1", port: 4184, strictPort: true },
    });
    await vite.listen();
  } catch (error) {
    await vite?.close();
    await server.close();
    throw error;
  }
  return async () => {
    await vite.close();
    await server.close();
  };
}
