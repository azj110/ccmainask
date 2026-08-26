import { createApp, validateEnv } from "./app.js";

const config = validateEnv(process.env);
const app = createApp(config);

app.listen(config.port, () => {
  console.log(`aster-command-center-api listening on ${config.port}`);
});
