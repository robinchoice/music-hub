// Compiles the CLI into one file named like the app (README, „CLI“), with the
// address of the live app baked in. CLI_URL from the environment overrides it,
// CLI_VERSION names the release. Further arguments go to bun build, such as
// --target=bun-darwin-arm64.
import { $ } from 'bun';
import { LIVE_URL, SLUG } from './src/config';

const url = process.env.CLI_URL || LIVE_URL;
const version = process.env.CLI_VERSION || 'dev';
await $`bun build src/main.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --minify --outfile build/${SLUG} --define process.env.CLI_URL=${JSON.stringify(url)} --define process.env.CLI_VERSION=${JSON.stringify(version)} ${process.argv.slice(2)}`;
