import { loadPackageAssets } from "../adapters/node-assets";
import { createNodeFilePort } from "../adapters/node-fs";
import { createNodeJxaOcrPort } from "../adapters/node-ocr-bridge";
import { createAnyDocConverter } from "../core/engine";
import { processInputs } from "../core/processor";

try {
  const args = process.argv.slice(2);
  const converter = createAnyDocConverter(loadPackageAssets());
  const result = processInputs(
    args,
    createNodeFilePort(),
    converter,
    "Node",
    createNodeJxaOcrPort()
  );
  console.log(JSON.stringify(result, null, 2));
  if (result.failureCount) process.exitCode = 1;
} catch (error) {
  console.error("Node AnyDoc conversion failed:", error);
  process.exitCode = 1;
}
