// The bundle's entry point (npm run build:server -> dist/server/sweeper-server.cjs). No Electron here.
import { runCli, userArgs } from './cli';

runCli(userArgs(process.argv)).then(
  (code) => {
    // `serve` never resolves until it is stopped; every other command ends here.
    process.exit(code);
  },
  (err) => {
    console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
    process.exit(1);
  }
);
