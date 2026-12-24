import { config } from "dotenv";

/** .env.local first, like Next: the first file to set a variable wins. */
config({ path: [".env.local", ".env"], quiet: true });

/** Ends with the reason alone: a stack trace says nothing to whoever runs this. */
export function fail(...lines: string[]): never {
  for (const line of lines) console.error(line);
  process.exit(1);
}
