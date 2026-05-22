import { access, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const modelFile = path.join(root, "public", "model-data.json");
const zipFile = path.join(root, "ipl_json.zip");
const extractDir = path.join(root, "ipl_json");
const archiveUrl = "https://cricsheet.org/downloads/ipl_json.zip";

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: "inherit" });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with ${code}`));
    });
  });
}

async function downloadArchive() {
  console.log("Downloading Cricsheet IPL archive...");
  const response = await fetch(archiveUrl);
  if (!response.ok) {
    throw new Error(`Could not download IPL archive: ${response.status} ${response.statusText}`);
  }

  await writeFile(zipFile, Buffer.from(await response.arrayBuffer()));
}

async function main() {
  if (await exists(modelFile)) {
    const current = await stat(modelFile);
    if (current.size > 100_000) return;
  }

  await mkdir(path.join(root, "public"), { recursive: true });
  await rm(extractDir, { recursive: true, force: true });

  if (!(await exists(zipFile))) await downloadArchive();

  console.log("Extracting IPL archive...");
  await run("unzip", ["-q", "-o", zipFile, "-d", extractDir]);

  console.log("Building IPL win predictor model...");
  await run("node", ["scripts/build-model-data.mjs"]);

  await writeFile(
    path.join(root, "public", ".model-ready"),
    `Generated ${new Date().toISOString()}\n`
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
