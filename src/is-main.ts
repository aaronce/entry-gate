import * as path from "node:path";
import { fileURLToPath } from "node:url";

/** Portable `import.meta.main` (which only exists from Node 24.2). */
export const isMain = (metaUrl: string) => !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(metaUrl);
