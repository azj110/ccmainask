import { startFullStackServer } from "./full-stack-server.mjs";

export default async function globalSetup() {
  const server = await startFullStackServer();

  return async () => {
    await server.close();
  };
}
