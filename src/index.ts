import { app } from "./app.js";
import { config, validateConfig } from "./config/index.js";
import { DB } from "./db/index.js";

validateConfig();

const PORT = config.port || 3000;

DB()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server is running: http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Failed to start server:", err);
    process.exit(1);
  });
