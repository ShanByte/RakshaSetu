import { createApp } from "./app.js";
import { env } from "./config/env.js";

const app = createApp();

app.listen(env.PORT, () => {
  console.info(`Raksha-Setu backend listening on port ${env.PORT}`);
});

